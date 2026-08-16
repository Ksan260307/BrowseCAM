import { describe, expect, it, vi } from 'vitest';

import { LocalCamera, describeMediaError, isInsecureContext } from '../src/lib/camera';
import {
  DEFAULT_RESOLUTION,
  MAX_FPS,
  MAX_QUALITY,
  MIN_FPS,
  MIN_QUALITY,
  RESOLUTIONS,
  buildConstraints,
  clamp,
  clampFps,
  clampQuality,
  deviceLabel,
  fitSize,
  flipFacing,
  qualityToBitrate,
  resolutionById,
} from '../src/lib/capture';
import { fakeStream } from './helpers';

function makeCamera(options: { getUserMedia?: ReturnType<typeof vi.fn>; stream?: MediaStream } = {}) {
  const stream = options.stream ?? fakeStream();
  const getUserMedia = options.getUserMedia ?? vi.fn(async () => stream);
  const camera = new LocalCamera({
    getUserMedia,
    enumerateDevices: async () => [
      { deviceId: 'a', kind: 'videoinput', label: 'Back', groupId: '' } as MediaDeviceInfo,
      { deviceId: 'm', kind: 'audioinput', label: 'Mic', groupId: '' } as MediaDeviceInfo,
    ],
  });
  return { camera, getUserMedia, stream };
}

// --------------------------------------------------------------------------- //
// Pure capture helpers
// --------------------------------------------------------------------------- //
describe('capture helpers', () => {
  it('orders the resolution presets', () => {
    const widths = RESOLUTIONS.map((preset) => preset.width);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
  });

  it('falls back to 480p for an unknown preset', () => {
    expect(resolutionById('nope').id).toBe(DEFAULT_RESOLUTION);
    expect(resolutionById('hd').width).toBe(1280);
  });

  it('clamps and rounds', () => {
    expect(clamp(5, 1, 10)).toBe(5);
    expect(clamp(-4, 1, 10)).toBe(1);
    expect(clamp(4.6, 1, 10)).toBe(5);
    expect(clamp(Number.NaN, 3, 10)).toBe(3);
  });

  it('clamps fps and quality to their ranges', () => {
    expect(clampFps(0)).toBe(MIN_FPS);
    expect(clampFps(999)).toBe(MAX_FPS);
    expect(clampQuality(0)).toBe(MIN_QUALITY);
    expect(clampQuality(500)).toBe(MAX_QUALITY);
  });

  it('never requests audio', () => {
    expect(buildConstraints().audio).toBe(false);
  });

  it('passes the resolution as an ideal', () => {
    const video = buildConstraints({ resolution: 'hd' }).video as MediaTrackConstraints;
    expect(video.width).toEqual({ ideal: 1280 });
    expect(video.height).toEqual({ ideal: 720 });
  });

  it('includes a frame rate when asked', () => {
    const video = buildConstraints({ frameRate: 10 }).video as MediaTrackConstraints;
    expect(video.frameRate).toEqual({ ideal: 10 });
  });

  it('prefers an exact device id over facing mode', () => {
    const video = buildConstraints({ deviceId: 'cam-a', facing: 'user' }).video as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: 'cam-a' });
    expect(video.facingMode).toBeUndefined();
  });

  it('uses facing mode when no device is pinned', () => {
    const video = buildConstraints({ facing: 'user' }).video as MediaTrackConstraints;
    expect(video.facingMode).toEqual({ ideal: 'user' });
  });

  it('flips the facing mode', () => {
    expect(flipFacing('user')).toBe('environment');
    expect(flipFacing('environment')).toBe('user');
  });

  it('scales bitrate with quality and resolution', () => {
    expect(qualityToBitrate(100, 'hd')).toBeGreaterThan(qualityToBitrate(50, 'hd'));
    expect(qualityToBitrate(100, 'hd')).toBeGreaterThan(qualityToBitrate(100, 'vga'));
    expect(qualityToBitrate(0, 'vga')).toBeGreaterThan(0);
  });

  it('fits sizes without upscaling', () => {
    expect(fitSize(1920, 1080, 640, 640)).toEqual({ width: 640, height: 360 });
    expect(fitSize(320, 240, 1920, 1080)).toEqual({ width: 320, height: 240 });
    expect(fitSize(0, 100, 640, 480)).toEqual({ width: 0, height: 0 });
  });

  it('labels devices, numbering the unnamed ones', () => {
    expect(deviceLabel({ label: 'FaceTime HD', deviceId: 'a' }, 0, 'Camera')).toBe('FaceTime HD');
    expect(deviceLabel({ label: '', deviceId: 'a' }, 1, 'Camera')).toBe('Camera 2');
  });
});

// --------------------------------------------------------------------------- //
// LocalCamera
// --------------------------------------------------------------------------- //
describe('LocalCamera.start', () => {
  it('activates and records the track geometry', async () => {
    const { camera } = makeCamera();
    await expect(camera.start()).resolves.toBe(true);
    expect(camera.state.active).toBe(true);
    expect(camera.state.width).toBe(640);
    expect(camera.state.frameRate).toBe(15);
  });

  it('never asks for audio', async () => {
    const { camera, getUserMedia } = makeCamera();
    await camera.start();
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({ audio: false });
  });

  it('clamps the requested settings', async () => {
    const { camera } = makeCamera();
    await camera.start({ fps: 999, quality: 0 });
    expect(camera.state.fps).toBe(MAX_FPS);
    expect(camera.state.quality).toBe(MIN_QUALITY);
  });

  it('detects torch support', async () => {
    const { camera } = makeCamera({ stream: fakeStream({ capabilities: { torch: true } }) });
    await camera.start();
    expect(camera.state.torchSupported).toBe(true);
  });

  it('reports no torch when capabilities are unavailable', async () => {
    const { camera } = makeCamera({ stream: fakeStream({ capabilities: null }) });
    await camera.start();
    expect(camera.state.torchSupported).toBe(false);
  });

  it('stops the previous stream when restarted', async () => {
    const first = fakeStream();
    const second = fakeStream();
    const getUserMedia = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { camera } = makeCamera({ getUserMedia });
    await camera.start();
    await camera.start({ resolution: 'hd' });
    expect(first.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('announces the new track so links can swap it', async () => {
    const { camera, stream } = makeCamera();
    const seen: (MediaStreamTrack | null)[] = [];
    camera.onTrackReplaced = (track) => seen.push(track);
    await camera.start();
    expect(seen).toEqual([stream.getVideoTracks()[0]]);
  });

  it.each([
    ['NotAllowedError', 'camera.error.denied'],
    ['NotFoundError', 'camera.error.notFound'],
    ['NotReadableError', 'camera.error.busy'],
    ['NotSupportedError', 'camera.error.unsupported'],
  ])('maps a %s rejection', async (name, key) => {
    const getUserMedia = vi.fn(async () => Promise.reject(Object.assign(new Error('x'), { name })));
    const { camera } = makeCamera({ getUserMedia });
    await expect(camera.start()).resolves.toBe(false);
    expect(camera.state.error).toBe(key);
  });
});

describe('LocalCamera controls', () => {
  it('pauses by disabling the track, not by dropping it', async () => {
    const { camera, stream } = makeCamera();
    await camera.start();
    camera.pause();
    expect(camera.state.paused).toBe(true);
    expect(stream.getVideoTracks()[0].enabled).toBe(false);
    camera.resume();
    expect(stream.getVideoTracks()[0].enabled).toBe(true);
  });

  it('toggles pause', async () => {
    const { camera } = makeCamera();
    await camera.start();
    camera.togglePause();
    expect(camera.state.paused).toBe(true);
    camera.togglePause();
    expect(camera.state.paused).toBe(false);
  });

  it('ignores pause while inactive', () => {
    const { camera } = makeCamera();
    camera.pause();
    expect(camera.state.paused).toBe(false);
  });

  it('stores settings without restarting while inactive', async () => {
    const { camera, getUserMedia } = makeCamera();
    await camera.setResolution('hd');
    await camera.setFacing('user');
    await camera.setDevice('cam-b');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(camera.state.resolution).toBe('hd');
    expect(camera.state.deviceId).toBe('cam-b');
  });

  it('restarts the stream when flipping while live', async () => {
    const { camera, getUserMedia } = makeCamera();
    await camera.start({ facing: 'environment' });
    await camera.flip();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(camera.state.facing).toBe('user');
    expect(camera.state.deviceId).toBeNull();
  });

  it('adjusts the live frame rate without restarting', async () => {
    const { camera, getUserMedia, stream } = makeCamera();
    await camera.start();
    await expect(camera.setFps(8)).resolves.toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stream.getVideoTracks()[0].applyConstraints).toHaveBeenCalledWith({ frameRate: { ideal: 8 } });
  });

  it('falls back to a restart when the constraint is refused', async () => {
    const stream = fakeStream({ applyConstraintsFails: true });
    const getUserMedia = vi.fn(async () => stream);
    const { camera } = makeCamera({ getUserMedia, stream });
    await camera.start();
    await camera.setFps(5);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('stores fps while inactive', async () => {
    const { camera } = makeCamera();
    await camera.setFps(9);
    expect(camera.state.fps).toBe(9);
  });

  it('applies the torch when supported', async () => {
    const stream = fakeStream({ capabilities: { torch: true } });
    const { camera } = makeCamera({ stream });
    await camera.start();
    await expect(camera.setTorch(true)).resolves.toBe(true);
    expect(camera.state.torch).toBe(true);
  });

  it('refuses the torch when unsupported', async () => {
    const { camera } = makeCamera();
    await camera.start();
    await expect(camera.setTorch(true)).resolves.toBe(false);
  });

  it('reports a torch failure without changing state', async () => {
    const stream = fakeStream({ capabilities: { torch: true }, applyConstraintsFails: true });
    const { camera } = makeCamera({ stream });
    await camera.start();
    await expect(camera.setTorch(true)).resolves.toBe(false);
    expect(camera.state.torch).toBe(false);
  });

  it('lists only video inputs', async () => {
    const { camera } = makeCamera();
    await expect(camera.listCameras()).resolves.toHaveLength(1);
  });

  it('returns an empty device list when enumeration fails', async () => {
    const camera = new LocalCamera({ enumerateDevices: async () => Promise.reject(new Error('nope')) });
    await expect(camera.listCameras()).resolves.toEqual([]);
  });
});

describe('LocalCamera.stop', () => {
  it('releases the tracks and clears the geometry', async () => {
    const { camera, stream } = makeCamera();
    await camera.start();
    camera.stop();
    expect(camera.state.active).toBe(false);
    expect(camera.state.width).toBe(0);
    expect(stream.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('notifies subscribers on every change', async () => {
    const { camera } = makeCamera();
    const seen: boolean[] = [];
    const off = camera.subscribe((state) => seen.push(state.active));
    await camera.start();
    expect(seen).toContain(true);
    off();
    const before = seen.length;
    camera.stop();
    expect(seen.length).toBe(before);
  });
});

describe('describeMediaError', () => {
  it('falls back to a generic key', () => {
    expect(describeMediaError(new Error('who knows'))).toBe('camera.error.unknown');
    expect(describeMediaError(null)).toBe('camera.error.unknown');
  });

  it('blames the insecure context when the page is not secure', () => {
    const original = window.isSecureContext;
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    expect(describeMediaError(new Error('?'))).toBe('camera.error.insecure');
    expect(isInsecureContext()).toBe(true);
    Object.defineProperty(window, 'isSecureContext', { value: original, configurable: true });
  });
});
