/**
 * The local camera: acquiring a stream and the everyday controls on it.
 *
 * With WebRTC there is no JPEG loop to run — the browser encodes and sends the
 * track for us — so this class is about `getUserMedia`, track constraints and
 * reporting state to whoever is watching.
 */

import {
  DEFAULT_FPS,
  DEFAULT_QUALITY,
  DEFAULT_RESOLUTION,
  buildConstraints,
  clampFps,
  clampQuality,
  resolutionById,
  type Facing,
} from './capture';

export interface CameraDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
}

export interface CameraState {
  active: boolean;
  paused: boolean;
  width: number;
  height: number;
  frameRate: number;
  fps: number;
  quality: number;
  resolution: string;
  facing: Facing;
  deviceId: string | null;
  torch: boolean;
  torchSupported: boolean;
  error: string | null;
}

export const INITIAL_CAMERA_STATE: CameraState = {
  active: false,
  paused: false,
  width: 0,
  height: 0,
  frameRate: 0,
  fps: DEFAULT_FPS,
  quality: DEFAULT_QUALITY,
  resolution: DEFAULT_RESOLUTION,
  facing: 'environment',
  deviceId: null,
  torch: false,
  torchSupported: false,
  error: null,
};

type Listener = (state: CameraState) => void;

export class LocalCamera {
  private readonly getUserMediaFn: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly enumerateDevicesFn: () => Promise<MediaDeviceInfo[]>;
  private listeners = new Set<Listener>();
  private stream: MediaStream | null = null;
  /** In-flight acquisition, so overlapping starts cannot leak a stream. */
  private starting: Promise<boolean> | null = null;
  private stopped = false;

  state: CameraState = { ...INITIAL_CAMERA_STATE };

  /** Fires when the underlying video track is swapped (camera switch). */
  onTrackReplaced: ((track: MediaStreamTrack | null) => void) | null = null;

  constructor(deps: CameraDeps = {}) {
    this.getUserMediaFn =
      deps.getUserMedia ??
      ((constraints) => {
        if (!navigator.mediaDevices?.getUserMedia) {
          return Promise.reject(Object.assign(new Error('unsupported'), { name: 'NotSupportedError' }));
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });
    this.enumerateDevicesFn =
      deps.enumerateDevices ?? (() => navigator.mediaDevices?.enumerateDevices?.() ?? Promise.resolve([]));
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<CameraState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  get videoTrack(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null;
  }

  // -- lifecycle --------------------------------------------------------- //
  /**
   * Acquire a stream.
   *
   * Overlapping calls are serialised: tapping "switch camera" twice used to
   * leave the first `getUserMedia` result orphaned with its LED still on.
   */
  async start(settings: Partial<CameraState> = {}): Promise<boolean> {
    const queue = this.starting ?? Promise.resolve(true);
    const run = () => this.acquire(settings);
    // acquire() never rejects, so both arms are the same continuation.
    const attempt = queue.then(run, run);
    this.starting = attempt;
    try {
      return await attempt;
    } finally {
      if (this.starting === attempt) this.starting = null;
    }
  }

  private async acquire(settings: Partial<CameraState> = {}): Promise<boolean> {
    const next = {
      ...this.state,
      ...settings,
      fps: clampFps(settings.fps ?? this.state.fps),
      quality: clampQuality(settings.quality ?? this.state.quality),
    };
    const previous = this.stream;
    this.stopped = false;
    try {
      const stream = await this.getUserMediaFn(
        buildConstraints({
          deviceId: next.deviceId,
          facing: next.facing,
          resolution: next.resolution,
          frameRate: next.fps,
        }),
      );
      // A stop() that landed while getUserMedia was in flight wins.
      if (this.stopped) {
        stopTracks(stream);
        return false;
      }
      this.stream = stream;
      if (previous && previous !== stream) stopTracks(previous);

      const track = stream.getVideoTracks()[0];
      const trackSettings = track?.getSettings?.() ?? {};
      const preset = resolutionById(next.resolution);
      this.update({
        ...next,
        active: true,
        paused: false,
        width: Number(trackSettings.width ?? preset.width),
        height: Number(trackSettings.height ?? preset.height),
        frameRate: Math.round(Number(trackSettings.frameRate ?? next.fps)),
        torch: false,
        torchSupported: hasTorch(track),
        error: null,
      });
      this.onTrackReplaced?.(track ?? null);
      return true;
    } catch (error) {
      this.update({ ...next, active: false, error: describeMediaError(error) });
      return false;
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.stream) stopTracks(this.stream);
    this.stream = null;
    this.onTrackReplaced?.(null);
    this.update({ active: false, paused: false, torch: false, width: 0, height: 0, frameRate: 0 });
  }

  // -- controls ---------------------------------------------------------- //
  /** Pausing disables the track: the peer keeps the link but sees black. */
  pause(): void {
    if (!this.state.active || this.state.paused) return;
    setTrackEnabled(this.stream, false);
    this.update({ paused: true });
  }

  resume(): void {
    if (!this.state.active || !this.state.paused) return;
    setTrackEnabled(this.stream, true);
    this.update({ paused: false });
  }

  togglePause(): void {
    if (this.state.paused) this.resume();
    else this.pause();
  }

  async setFacing(facing: Facing): Promise<boolean> {
    if (!this.state.active) {
      this.update({ facing, deviceId: null });
      return true;
    }
    return this.start({ facing, deviceId: null });
  }

  async flip(): Promise<boolean> {
    return this.setFacing(this.state.facing === 'user' ? 'environment' : 'user');
  }

  async setDevice(deviceId: string | null): Promise<boolean> {
    if (!this.state.active) {
      this.update({ deviceId });
      return true;
    }
    return this.start({ deviceId });
  }

  async setResolution(resolution: string): Promise<boolean> {
    if (!this.state.active) {
      this.update({ resolution });
      return true;
    }
    return this.start({ resolution });
  }

  /**
   * Adjust the frame rate on the live track when possible.
   *
   * `applyConstraints` avoids the black flash of a full restart, so it is
   * tried first and a restart is only the fallback.
   */
  async setFps(fps: number): Promise<boolean> {
    const value = clampFps(fps);
    this.update({ fps: value });
    const track = this.videoTrack;
    if (!this.state.active || !track?.applyConstraints) return true;
    try {
      await track.applyConstraints({ frameRate: { ideal: value } });
      const settings = track.getSettings?.() ?? {};
      this.update({ frameRate: Math.round(Number(settings.frameRate ?? value)) });
      return true;
    } catch {
      return this.start({ fps: value });
    }
  }

  setQuality(quality: number): void {
    this.update({ quality: clampQuality(quality) });
  }

  async setTorch(on: boolean): Promise<boolean> {
    const track = this.videoTrack;
    if (!track || !this.state.torchSupported || typeof track.applyConstraints !== 'function') return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.update({ torch: on });
      return true;
    } catch {
      return false;
    }
  }

  async listCameras(): Promise<MediaDeviceInfo[]> {
    try {
      const devices = await this.enumerateDevicesFn();
      return devices.filter((device) => device.kind === 'videoinput');
    } catch {
      return [];
    }
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Track already ended.
    }
  }
}

function setTrackEnabled(stream: MediaStream | null, enabled: boolean): void {
  for (const track of stream?.getVideoTracks() ?? []) {
    track.enabled = enabled;
  }
}

function hasTorch(track: MediaStreamTrack | undefined): boolean {
  if (!track || typeof track.getCapabilities !== 'function') return false;
  try {
    return 'torch' in (track.getCapabilities() ?? {});
  } catch {
    return false;
  }
}

/** Map a `getUserMedia` rejection onto a translation key. */
export function describeMediaError(error: unknown): string {
  const name = (error as { name?: string })?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'camera.error.denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'camera.error.notFound';
    case 'NotReadableError':
      return 'camera.error.busy';
    case 'NotSupportedError':
      return 'camera.error.unsupported';
    default:
      return isInsecureContext() ? 'camera.error.insecure' : 'camera.error.unknown';
  }
}

export function isInsecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext === false;
}
