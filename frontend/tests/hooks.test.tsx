import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useCameraShare, handleRemoteCommand } from '../src/hooks/useCameraShare';
import { useHubConnection, MAX_EVENTS } from '../src/hooks/useHubConnection';
import { usePreferences } from '../src/hooks/usePreferences';
import { CameraPublisher } from '../src/lib/publisher';
import { HubClient } from '../src/lib/hub-client';
import { encodeFrame } from '../src/lib/protocol';
import { DEFAULT_PREFERENCES, STORAGE_KEY } from '../src/lib/storage';
import { FakeCaptureSurface, FakeWebSocket, JPEG_BYTES, fakeStream, makeCamera, toArrayBuffer } from './helpers';

function hubOptions() {
  return {
    url: 'ws://test/ws',
    socketFactory: (url: string) => new FakeWebSocket(url) as unknown as WebSocket,
    autoReconnect: false,
    pingIntervalMs: 100_000,
  };
}

describe('usePreferences', () => {
  it('starts from stored defaults', () => {
    const { result } = renderHook(() => usePreferences());
    expect(result.current.prefs).toEqual(DEFAULT_PREFERENCES);
  });

  it('applies an initial override', () => {
    const { result } = renderHook(() => usePreferences({ lang: 'en' }));
    expect(result.current.prefs.lang).toBe('en');
  });

  it('persists updates', () => {
    const { result } = renderHook(() => usePreferences());
    act(() => result.current.update({ fps: 12, cameraName: 'Front' }));
    expect(result.current.prefs.fps).toBe(12);
    expect(localStorage.getItem(STORAGE_KEY)).toContain('Front');
  });

  it('merges successive updates', () => {
    const { result } = renderHook(() => usePreferences());
    act(() => result.current.update({ fps: 12 }));
    act(() => result.current.update({ quality: 80 }));
    expect(result.current.prefs).toMatchObject({ fps: 12, quality: 80 });
  });

  it('resets to the defaults', () => {
    const { result } = renderHook(() => usePreferences());
    act(() => result.current.update({ fps: 25, theme: 'sunset' }));
    act(() => result.current.reset());
    expect(result.current.prefs).toEqual(DEFAULT_PREFERENCES);
  });
});

describe('useHubConnection', () => {
  it('stays idle when disabled', () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection({ enabled: false, ...hubOptions() }));
    expect(result.current.status).toBe('idle');
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('connects as a viewer and stores the config', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitJson({
        type: 'welcome',
        peerId: 'v1',
        role: 'viewer',
        config: { maxFps: 9 },
      });
    });
    expect(result.current.status).toBe('open');
    expect(result.current.config?.maxFps).toBe(9);
  });

  it('tracks the roster', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'a' })],
        viewerCount: 4,
        peerCount: 5,
      });
    });
    expect(result.current.cameras).toHaveLength(1);
    expect(result.current.viewerCount).toBe(4);
  });

  it('exposes frames as object URLs', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitBinary(toArrayBuffer(encodeFrame('a', JPEG_BYTES)));
    });
    expect(result.current.frames.a).toMatch(/^blob:/);
  });

  it('drops frames for cameras that left', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitBinary(toArrayBuffer(encodeFrame('a', JPEG_BYTES)));
      FakeWebSocket.last.emitJson({ type: 'roster', cameras: [], viewerCount: 1, peerCount: 1 });
    });
    expect(result.current.frames.a).toBeUndefined();
  });

  it('caps the detection log', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    const events = Array.from({ length: MAX_EVENTS + 10 }, (_, index) => ({
      cameraId: 'a',
      kind: 'motion',
      score: 0.5,
      at: index,
      detail: {},
    }));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitJson({ type: 'analysis', cameraId: 'a', events });
    });
    expect(result.current.events).toHaveLength(MAX_EVENTS);
  });

  it('sends commands and subscriptions', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
    });
    act(() => {
      result.current.sendCommand('cam', 'torch', true);
      result.current.subscribe(['cam']);
    });
    expect(FakeWebSocket.last.sentJson).toEqual([
      { type: 'command', target: 'cam', action: 'torch', value: true },
      { type: 'subscribe', cameraIds: ['cam'] },
    ]);
  });

  it('reports a fatal close and rebuilds on reconnect', async () => {
    FakeWebSocket.reset();
    const { result } = renderHook(() => useHubConnection(hubOptions()));
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitClose(4401, 'login required');
    });
    expect(result.current.fatal?.code).toBe(4401);
    await act(async () => {
      result.current.reconnect();
    });
    expect(result.current.fatal).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('closes the socket on unmount', async () => {
    FakeWebSocket.reset();
    const { unmount } = renderHook(() => useHubConnection(hubOptions()));
    const socket = FakeWebSocket.last;
    await act(async () => {
      socket.open();
    });
    unmount();
    expect(socket.closeCalls.length).toBeGreaterThan(0);
  });
});

describe('useCameraShare', () => {
  function setup(enabled = true) {
    FakeWebSocket.reset();
    const surface = new FakeCaptureSurface();
    const stream = fakeStream();
    const deps = {
      surface,
      getUserMedia: vi.fn(async () => stream),
      enumerateDevices: async () => [],
      setIntervalFn: (() => 1) as unknown as typeof setInterval,
      clearIntervalFn: (() => undefined) as unknown as typeof clearInterval,
    };
    const view = renderHook(() =>
      useCameraShare({
        name: 'Front',
        enabled,
        publisherDeps: deps,
        clientOptions: hubOptions(),
        clientFactory: (options) => new HubClient(options),
      }),
    );
    return { view, surface, deps };
  }

  it('opens a camera-role socket', async () => {
    const { view } = setup();
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    expect(FakeWebSocket.last.url).toBe('ws://test/ws');
    expect(view.result.current.status).toBe('connecting');
  });

  it('does not connect while disabled', () => {
    const { view } = setup(false);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(view.result.current.status).toBe('idle');
  });

  it('records its own peer id', async () => {
    const { view } = setup();
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitJson({ type: 'welcome', peerId: 'cam-77', role: 'camera', config: {} });
    });
    expect(view.result.current.peerId).toBe('cam-77');
  });

  it('reports its status to the hub once open', async () => {
    const { view } = setup();
    await act(async () => {
      FakeWebSocket.last.open();
    });
    await act(async () => {
      await view.result.current.start();
    });
    const statuses = FakeWebSocket.last.sentJson.filter((message) => message.type === 'status');
    expect(statuses.at(-1)).toMatchObject({ name: 'Front', width: 640, videoEnabled: true });
  });

  it('publishes captured frames onto the socket', async () => {
    const { view } = setup();
    await act(async () => {
      FakeWebSocket.last.open();
    });
    await act(async () => {
      await view.result.current.start();
      await view.result.current.publisher.tick();
    });
    expect(FakeWebSocket.last.sentBinary).toHaveLength(1);
  });

  it('tracks the audience count', async () => {
    const { view } = setup();
    await act(async () => {
      FakeWebSocket.last.open();
      FakeWebSocket.last.emitJson({ type: 'audience', viewers: 3, total: 4 });
    });
    expect(view.result.current.audience).toBe(3);
  });

  it('applies a remote pause command', async () => {
    const { view } = setup();
    await act(async () => {
      FakeWebSocket.last.open();
    });
    await act(async () => {
      await view.result.current.start();
    });
    await act(async () => {
      FakeWebSocket.last.emitJson({ type: 'command', from: 'v', action: 'pause', value: null });
    });
    await waitFor(() => expect(view.result.current.state.paused).toBe(true));
  });

  it('stops the camera on unmount', async () => {
    const { view, surface } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    view.unmount();
    expect(surface.detached).toBeGreaterThan(0);
  });
});

describe('handleRemoteCommand', () => {
  function publisher() {
    return new CameraPublisher({
      surface: new FakeCaptureSurface(),
      getUserMedia: async () => fakeStream({ capabilities: { torch: true } as never }),
      setIntervalFn: (() => 1) as unknown as typeof setInterval,
      clearIntervalFn: (() => undefined) as unknown as typeof clearInterval,
    });
  }

  it('pauses and resumes', async () => {
    const camera = publisher();
    await camera.start();
    await handleRemoteCommand(camera, { type: 'command', action: 'pause' });
    expect(camera.state.paused).toBe(true);
    await handleRemoteCommand(camera, { type: 'command', action: 'resume' });
    expect(camera.state.paused).toBe(false);
  });

  it('sets fps and quality', async () => {
    const camera = publisher();
    await camera.start();
    await handleRemoteCommand(camera, { type: 'command', action: 'fps', value: 3 });
    await handleRemoteCommand(camera, { type: 'command', action: 'quality', value: 90 });
    expect(camera.state.fps).toBe(3);
    expect(camera.state.quality).toBe(90);
  });

  it('flips the facing mode', async () => {
    const camera = publisher();
    await camera.start({ facing: 'environment' });
    await handleRemoteCommand(camera, { type: 'command', action: 'flip' });
    expect(camera.state.facing).toBe('user');
  });

  it('turns the torch on', async () => {
    const camera = publisher();
    await camera.start();
    await handleRemoteCommand(camera, { type: 'command', action: 'torch', value: true });
    expect(camera.state.torch).toBe(true);
  });

  it('hands a snapshot to the callback', async () => {
    const camera = publisher();
    await camera.start();
    const onSnapshot = vi.fn();
    await handleRemoteCommand(camera, { type: 'command', action: 'snapshot' }, onSnapshot);
    expect(onSnapshot).toHaveBeenCalledTimes(1);
  });

  it('ignores actions it does not implement', async () => {
    const camera = publisher();
    await camera.start();
    await expect(handleRemoteCommand(camera, { type: 'command', action: 'rename', value: 'x' })).resolves.toBeUndefined();
  });
});
