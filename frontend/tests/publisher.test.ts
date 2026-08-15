import { describe, expect, it, vi } from 'vitest';

import { CameraPublisher, describeMediaError, type PublisherState } from '../src/lib/publisher';
import { FakeCaptureSurface, fakeStream } from './helpers';

function makePublisher(options: { getUserMedia?: ReturnType<typeof vi.fn>; stream?: MediaStream } = {}) {
  const surface = new FakeCaptureSurface();
  const stream = options.stream ?? fakeStream();
  const getUserMedia = options.getUserMedia ?? vi.fn(async () => stream);
  const publisher = new CameraPublisher({
    surface,
    getUserMedia,
    enumerateDevices: async () => [
      { deviceId: 'a', kind: 'videoinput', label: 'Back', groupId: '' } as MediaDeviceInfo,
      { deviceId: 'm', kind: 'audioinput', label: 'Mic', groupId: '' } as MediaDeviceInfo,
    ],
    setIntervalFn: (() => 1) as unknown as typeof setInterval,
    clearIntervalFn: (() => undefined) as unknown as typeof clearInterval,
  });
  return { publisher, surface, getUserMedia, stream };
}

describe('CameraPublisher.start', () => {
  it('activates and records the frame size', async () => {
    const { publisher, surface } = makePublisher();
    await expect(publisher.start()).resolves.toBe(true);
    expect(publisher.state.active).toBe(true);
    expect(publisher.state.width).toBe(640);
    expect(publisher.state.height).toBe(480);
    expect(surface.attached).not.toBeNull();
  });

  it('never requests audio', async () => {
    const { publisher, getUserMedia } = makePublisher();
    await publisher.start();
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({ audio: false });
  });

  it('applies and clamps the requested settings', async () => {
    const { publisher } = makePublisher();
    await publisher.start({ fps: 999, quality: 1, resolution: 'hd' });
    expect(publisher.state.fps).toBe(30);
    expect(publisher.state.quality).toBe(20);
    expect(publisher.state.resolution).toBe('hd');
  });

  it('reports a denial as a translation key', async () => {
    const error = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const { publisher } = makePublisher({ getUserMedia: vi.fn(async () => Promise.reject(error)) });
    await expect(publisher.start()).resolves.toBe(false);
    expect(publisher.state.active).toBe(false);
    expect(publisher.state.error).toBe('camera.error.denied');
  });

  it('detects torch support from the track capabilities', async () => {
    const { publisher } = makePublisher({ stream: fakeStream({ capabilities: { torch: true } as never }) });
    await publisher.start();
    expect(publisher.state.torchSupported).toBe(true);
  });

  it('reports no torch support when capabilities are unavailable', async () => {
    const { publisher } = makePublisher({ stream: fakeStream({ capabilities: null }) });
    await publisher.start();
    expect(publisher.state.torchSupported).toBe(false);
  });

  it('stops the previous stream when restarted', async () => {
    const first = fakeStream();
    const second = fakeStream();
    const getUserMedia = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { publisher } = makePublisher({ getUserMedia });
    await publisher.start();
    await publisher.start({ resolution: 'hd' });
    expect(first.getTracks()[0].stop).toHaveBeenCalled();
  });
});

describe('CameraPublisher.tick', () => {
  it('emits a frame buffer', async () => {
    const { publisher } = makePublisher();
    const frames: ArrayBuffer[] = [];
    publisher.onFrame = (buffer) => frames.push(buffer);
    await publisher.start();
    await expect(publisher.tick()).resolves.toBe(true);
    expect(frames).toHaveLength(1);
    expect(publisher.state.framesSent).toBe(1);
  });

  it('does nothing while inactive', async () => {
    const { publisher } = makePublisher();
    await expect(publisher.tick()).resolves.toBe(false);
  });

  it('does nothing while paused', async () => {
    const { publisher } = makePublisher();
    await publisher.start();
    publisher.pause();
    await expect(publisher.tick()).resolves.toBe(false);
    expect(publisher.state.framesSent).toBe(0);
  });

  it('grabs at the configured quality', async () => {
    const { publisher, surface } = makePublisher();
    await publisher.start({ quality: 40 });
    await publisher.tick();
    expect(surface.grabs).toEqual([40]);
  });

  it('survives a surface that returns nothing', async () => {
    const { publisher, surface } = makePublisher();
    await publisher.start();
    surface.blob = null;
    await expect(publisher.tick()).resolves.toBe(false);
    expect(publisher.state.framesSent).toBe(0);
  });
});

describe('CameraPublisher controls', () => {
  it('pauses and resumes', async () => {
    const { publisher } = makePublisher();
    await publisher.start();
    publisher.togglePause();
    expect(publisher.state.paused).toBe(true);
    publisher.togglePause();
    expect(publisher.state.paused).toBe(false);
  });

  it('ignores pause while inactive', () => {
    const { publisher } = makePublisher();
    publisher.pause();
    expect(publisher.state.paused).toBe(false);
  });

  it('clamps fps and quality changes', async () => {
    const { publisher } = makePublisher();
    await publisher.start();
    publisher.setFps(1000);
    publisher.setQuality(0);
    expect(publisher.state.fps).toBe(30);
    expect(publisher.state.quality).toBe(20);
  });

  it('stores settings without restarting while inactive', async () => {
    const { publisher, getUserMedia } = makePublisher();
    await publisher.setResolution('hd');
    await publisher.setFacing('user');
    await publisher.setDevice('cam-b');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(publisher.state.resolution).toBe('hd');
    expect(publisher.state.deviceId).toBe('cam-b');
  });

  it('restarts the stream when switching camera while live', async () => {
    const { publisher, getUserMedia } = makePublisher();
    await publisher.start();
    await publisher.setFacing('user');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(publisher.state.facing).toBe('user');
    expect(publisher.state.deviceId).toBeNull();
  });

  it('applies the torch constraint when supported', async () => {
    const stream = fakeStream({ capabilities: { torch: true } as never });
    const { publisher } = makePublisher({ stream });
    await publisher.start();
    await expect(publisher.setTorch(true)).resolves.toBe(true);
    expect(publisher.state.torch).toBe(true);
    expect(stream.getVideoTracks()[0].applyConstraints).toHaveBeenCalled();
  });

  it('refuses the torch when unsupported', async () => {
    const { publisher } = makePublisher();
    await publisher.start();
    await expect(publisher.setTorch(true)).resolves.toBe(false);
    expect(publisher.state.torch).toBe(false);
  });

  it('reports a torch failure without changing state', async () => {
    const stream = fakeStream({ capabilities: { torch: true } as never, applyConstraintsFails: true });
    const { publisher } = makePublisher({ stream });
    await publisher.start();
    await expect(publisher.setTorch(true)).resolves.toBe(false);
    expect(publisher.state.torch).toBe(false);
  });

  it('takes a high-quality snapshot', async () => {
    const { publisher, surface } = makePublisher();
    await publisher.start();
    await publisher.snapshot();
    expect(surface.grabs.at(-1)).toBe(95);
  });

  it('returns no snapshot while inactive', async () => {
    const { publisher } = makePublisher();
    await expect(publisher.snapshot()).resolves.toBeNull();
  });

  it('lists only video input devices', async () => {
    const { publisher } = makePublisher();
    const devices = await publisher.listCameras();
    expect(devices.map((device) => device.deviceId)).toEqual(['a']);
  });

  it('returns an empty device list when enumeration fails', async () => {
    const publisher = new CameraPublisher({
      surface: new FakeCaptureSurface(),
      enumerateDevices: async () => Promise.reject(new Error('nope')),
    });
    await expect(publisher.listCameras()).resolves.toEqual([]);
  });
});

describe('CameraPublisher.stop', () => {
  it('releases the tracks and detaches the surface', async () => {
    const { publisher, surface, stream } = makePublisher();
    await publisher.start();
    publisher.stop();
    expect(publisher.state.active).toBe(false);
    expect(surface.detached).toBeGreaterThan(0);
    expect(stream.getTracks()[0].stop).toHaveBeenCalled();
  });
});

describe('CameraPublisher.subscribe', () => {
  it('notifies subscribers on every state change', async () => {
    const { publisher } = makePublisher();
    const seen: PublisherState[] = [];
    const off = publisher.subscribe((state) => seen.push(state));
    await publisher.start();
    expect(seen.length).toBeGreaterThan(0);
    off();
    const before = seen.length;
    publisher.setQuality(50);
    expect(seen.length).toBe(before);
  });
});

describe('describeMediaError', () => {
  it.each([
    ['NotAllowedError', 'camera.error.denied'],
    ['SecurityError', 'camera.error.denied'],
    ['NotFoundError', 'camera.error.notFound'],
    ['OverconstrainedError', 'camera.error.notFound'],
    ['NotReadableError', 'camera.error.busy'],
  ])('maps %s', (name, key) => {
    expect(describeMediaError({ name })).toBe(key);
  });

  it('falls back to a generic key', () => {
    expect(describeMediaError(new Error('who knows'))).toBe('camera.error.unknown');
    expect(describeMediaError(null)).toBe('camera.error.unknown');
  });

  it('blames the insecure context when the page is not secure', () => {
    const original = window.isSecureContext;
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    expect(describeMediaError(new Error('?'))).toBe('camera.error.insecure');
    Object.defineProperty(window, 'isSecureContext', { value: original, configurable: true });
  });
});
