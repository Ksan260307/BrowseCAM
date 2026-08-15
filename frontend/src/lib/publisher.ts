/**
 * Camera publisher: getUserMedia -> canvas -> JPEG -> WebSocket.
 *
 * Grabbing JPEGs (rather than negotiating WebRTC) means every frame passes
 * through the Python hub, which is exactly what the analysis pipeline needs.
 */

import {
  DEFAULT_FPS,
  DEFAULT_QUALITY,
  DEFAULT_RESOLUTION,
  buildConstraints,
  clampFps,
  clampQuality,
  frameInterval,
  jpegQualityFraction,
  type Facing,
} from './capture';

export interface CaptureSurface {
  /** Attach a stream and resolve once dimensions are known. */
  attach(stream: MediaStream): Promise<{ width: number; height: number }>;
  /** Grab one JPEG. Resolves null when the frame is not ready. */
  grab(quality: number): Promise<Blob | null>;
  detach(): void;
}

export interface PublisherDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  surface?: CaptureSurface;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

export interface PublisherSettings {
  fps: number;
  quality: number;
  resolution: string;
  facing: Facing;
  deviceId: string | null;
}

export interface PublisherState extends PublisherSettings {
  active: boolean;
  paused: boolean;
  width: number;
  height: number;
  torch: boolean;
  torchSupported: boolean;
  framesSent: number;
  error: string | null;
}

export const DEFAULT_SETTINGS: PublisherSettings = {
  fps: DEFAULT_FPS,
  quality: DEFAULT_QUALITY,
  resolution: DEFAULT_RESOLUTION,
  facing: 'environment',
  deviceId: null,
};

/** Canvas-backed capture surface (the real browser implementation). */
export class CanvasCaptureSurface implements CaptureSurface {
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;

  async attach(stream: MediaStream): Promise<{ width: number; height: number }> {
    const video = document.createElement('video');
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    video.srcObject = stream;
    this.video = video;
    await video.play().catch(() => undefined);
    const [track] = stream.getVideoTracks();
    const settings = track?.getSettings?.() ?? {};
    const width = video.videoWidth || settings.width || 640;
    const height = video.videoHeight || settings.height || 480;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    this.canvas = canvas;
    return { width, height };
  }

  async grab(quality: number): Promise<Blob | null> {
    const video = this.video;
    const canvas = this.canvas;
    if (!video || !canvas) return null;
    const context = canvas.getContext('2d');
    if (!context) return null;
    if (video.videoWidth && video.videoWidth !== canvas.width) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', jpegQualityFraction(quality));
    });
  }

  detach(): void {
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.canvas = null;
  }

  get element(): HTMLVideoElement | null {
    return this.video;
  }
}

type Listener = (state: PublisherState) => void;

export class CameraPublisher {
  private readonly getUserMediaFn: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly enumerateDevicesFn: () => Promise<MediaDeviceInfo[]>;
  private readonly surface: CaptureSurface;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;

  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private grabbing = false;
  private listeners = new Set<Listener>();

  onFrame: ((data: ArrayBuffer) => void) | null = null;

  state: PublisherState = {
    ...DEFAULT_SETTINGS,
    active: false,
    paused: false,
    width: 0,
    height: 0,
    torch: false,
    torchSupported: false,
    framesSent: 0,
    error: null,
  };

  constructor(deps: PublisherDeps = {}) {
    this.getUserMediaFn =
      deps.getUserMedia ?? ((constraints) => navigator.mediaDevices.getUserMedia(constraints));
    this.enumerateDevicesFn = deps.enumerateDevices ?? (() => navigator.mediaDevices.enumerateDevices());
    this.surface = deps.surface ?? new CanvasCaptureSurface();
    this.setIntervalFn = deps.setIntervalFn ?? setInterval;
    this.clearIntervalFn = deps.clearIntervalFn ?? clearInterval;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<PublisherState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  // -- lifecycle --------------------------------------------------------- //
  async start(settings: Partial<PublisherSettings> = {}): Promise<boolean> {
    const next: PublisherSettings = {
      ...this.state,
      ...settings,
      fps: clampFps(settings.fps ?? this.state.fps),
      quality: clampQuality(settings.quality ?? this.state.quality),
    };
    this.stopStream();
    try {
      const stream = await this.getUserMediaFn(
        buildConstraints({
          deviceId: next.deviceId,
          facing: next.facing,
          resolution: next.resolution,
        }),
      );
      this.stream = stream;
      const { width, height } = await this.surface.attach(stream);
      const capabilities = this.trackCapabilities();
      this.update({
        ...next,
        active: true,
        paused: false,
        width,
        height,
        error: null,
        torch: false,
        torchSupported: Boolean(capabilities && 'torch' in capabilities),
      });
      this.startTimer();
      return true;
    } catch (error) {
      this.update({
        ...next,
        active: false,
        error: describeMediaError(error),
      });
      return false;
    }
  }

  stop(): void {
    this.stopStream();
    this.update({ active: false, paused: false, torch: false, width: 0, height: 0 });
  }

  private stopStream(): void {
    this.stopTimer();
    this.surface.detach();
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  private startTimer(): void {
    this.stopTimer();
    this.timer = this.setIntervalFn(() => {
      void this.tick();
    }, frameInterval(this.state.fps));
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
  }

  /** Capture and emit a single frame. Exposed for tests and manual snapshots. */
  async tick(): Promise<boolean> {
    if (!this.state.active || this.state.paused || this.grabbing) return false;
    this.grabbing = true;
    try {
      const blob = await this.surface.grab(this.state.quality);
      if (!blob) return false;
      const buffer = await blob.arrayBuffer();
      this.onFrame?.(buffer);
      this.update({ framesSent: this.state.framesSent + 1 });
      return true;
    } catch {
      return false;
    } finally {
      this.grabbing = false;
    }
  }

  // -- controls ---------------------------------------------------------- //
  pause(): void {
    if (!this.state.active) return;
    this.update({ paused: true });
  }

  resume(): void {
    if (!this.state.active) return;
    this.update({ paused: false });
  }

  togglePause(): void {
    if (this.state.paused) this.resume();
    else this.pause();
  }

  setFps(fps: number): void {
    this.update({ fps: clampFps(fps) });
    if (this.state.active) this.startTimer();
  }

  setQuality(quality: number): void {
    this.update({ quality: clampQuality(quality) });
  }

  async setResolution(resolution: string): Promise<boolean> {
    if (!this.state.active) {
      this.update({ resolution });
      return true;
    }
    return this.start({ resolution });
  }

  async setFacing(facing: Facing): Promise<boolean> {
    if (!this.state.active) {
      this.update({ facing, deviceId: null });
      return true;
    }
    return this.start({ facing, deviceId: null });
  }

  async setDevice(deviceId: string | null): Promise<boolean> {
    if (!this.state.active) {
      this.update({ deviceId });
      return true;
    }
    return this.start({ deviceId });
  }

  async listCameras(): Promise<MediaDeviceInfo[]> {
    try {
      const devices = await this.enumerateDevicesFn();
      return devices.filter((device) => device.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  private trackCapabilities(): MediaTrackCapabilities | null {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return null;
    try {
      return track.getCapabilities();
    } catch {
      return null;
    }
  }

  async setTorch(on: boolean): Promise<boolean> {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || !this.state.torchSupported) return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.update({ torch: on });
      return true;
    } catch {
      return false;
    }
  }

  /** One-off high-quality still, independent of the streaming quality. */
  async snapshot(): Promise<Blob | null> {
    if (!this.state.active) return null;
    return this.surface.grab(95);
  }

  get videoElement(): HTMLVideoElement | null {
    return this.surface instanceof CanvasCaptureSurface ? this.surface.element : null;
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }
}

/** Map a getUserMedia rejection onto a translation key. */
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
    default:
      return isInsecureContext() ? 'camera.error.insecure' : 'camera.error.unknown';
  }
}

export function isInsecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext === false;
}
