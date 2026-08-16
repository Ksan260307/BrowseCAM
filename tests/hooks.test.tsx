import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef } from 'react';

import { useCameraSession } from '../src/hooks/useCameraSession';
import { useMonitor, pairingErrorKey, MAX_EVENTS } from '../src/hooks/useMonitor';
import { useMotionWatch } from '../src/hooks/useMotionWatch';
import { usePreferences } from '../src/hooks/usePreferences';
import { AnalysisPipeline, MotionDetector } from '../src/lib/analysis';
import { LocalCamera } from '../src/lib/camera';
import { PairingError, encodePairing } from '../src/lib/pairing';
import { PeerLink, type PeerLinkOptions } from '../src/lib/peer';
import { DEFAULT_PREFERENCES, STORAGE_KEY } from '../src/lib/storage';
import { FakeRTCPeerConnection, fakeConnectionFactory, fakeStream, makeSdp } from './helpers';

function linkFactory() {
  return (options: PeerLinkOptions) =>
    new PeerLink({ ...options, createConnection: fakeConnectionFactory(), gatherTimeoutMs: 20 });
}

async function inviteBlob(session = 'sess1234') {
  return encodePairing({ v: 1, k: 'invite', s: session, n: 'Monitor', d: makeSdp() });
}

async function replyBlob(session = 'sess1234') {
  return encodePairing({ v: 1, k: 'reply', s: session, n: '玄関', d: makeSdp() });
}

// --------------------------------------------------------------------------- //
// usePreferences
// --------------------------------------------------------------------------- //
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
    act(() => result.current.update({ fps: 12, deviceName: 'Front' }));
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

// --------------------------------------------------------------------------- //
// useMonitor
// --------------------------------------------------------------------------- //
describe('useMonitor pairing', () => {
  function setup(overrides: Partial<Parameters<typeof useMonitor>[0]> = {}) {
    FakeRTCPeerConnection.reset();
    return renderHook(() =>
      useMonitor({ deviceName: 'Living room', analysis: 'off', createLink: linkFactory(), ...overrides }),
    );
  }

  it('starts with nothing paired', () => {
    const { result } = setup();
    expect(result.current.cameras).toEqual([]);
    expect(result.current.pending).toBeNull();
  });

  it('produces an invite blob that decodes as an invite', async () => {
    const { result } = setup();
    let pending: Awaited<ReturnType<typeof result.current.beginPairing>> = null;
    await act(async () => {
      pending = await result.current.beginPairing();
    });
    expect(pending).not.toBeNull();
    expect(result.current.pending?.blob).toBe(pending!.blob);
    expect(pending!.blob.length).toBeGreaterThan(20);
  });

  it('asks only to receive video', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    expect(FakeRTCPeerConnection.last.transceivers).toEqual([{ kind: 'video', direction: 'recvonly' }]);
  });

  it('adds the camera once the reply is accepted', async () => {
    const { result } = setup();
    let pending: { id: string } | null = null;
    await act(async () => {
      pending = await result.current.beginPairing();
    });
    await act(async () => {
      await result.current.completePairing(await replyBlob(pending!.id));
    });
    expect(result.current.cameras).toHaveLength(1);
    expect(result.current.cameras[0].name).toBe('玄関');
    expect(result.current.pending).toBeNull();
  });

  it('refuses a reply from a different pairing', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    await act(async () => {
      await result.current.completePairing(await replyBlob('someone-else'));
    });
    expect(result.current.cameras).toHaveLength(0);
    expect(result.current.pairingError).toBe('pairing.error.mismatch');
  });

  it('refuses a reply before an invite exists', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.completePairing(await replyBlob());
    });
    expect(result.current.pairingError).toBe('pairing.error.expired');
  });

  it('refuses an invite where a reply was expected', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    await act(async () => {
      await result.current.completePairing(await inviteBlob());
    });
    expect(result.current.pairingError).toBe('pairing.error.kind');
  });

  it('refuses garbage', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    await act(async () => {
      await result.current.completePairing('total nonsense');
    });
    expect(result.current.pairingError).toBe('pairing.error.malformed');
  });

  it('enforces the camera limit', async () => {
    const { result } = setup({ maxCameras: 1 });
    let pending: { id: string } | null = null;
    await act(async () => {
      pending = await result.current.beginPairing();
    });
    await act(async () => {
      await result.current.completePairing(await replyBlob(pending!.id));
    });
    await act(async () => {
      await result.current.beginPairing();
    });
    expect(result.current.pairingError).toBe('pairing.error.full');
  });

  it('cancels a pending pairing', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    act(() => result.current.cancelPairing());
    expect(result.current.pending).toBeNull();
    expect(FakeRTCPeerConnection.last.closed).toBe(true);
  });
});

describe('useMonitor cameras', () => {
  async function withCamera() {
    FakeRTCPeerConnection.reset();
    const view = renderHook(() =>
      useMonitor({ deviceName: 'Living room', analysis: 'motion', createLink: linkFactory() }),
    );
    let pending: { id: string } | null = null;
    await act(async () => {
      pending = await view.result.current.beginPairing();
    });
    const peer = FakeRTCPeerConnection.last;
    await act(async () => {
      await view.result.current.completePairing(await replyBlob(pending!.id));
    });
    return { view, peer, id: pending!.id };
  }

  it('tracks the link state', async () => {
    const { view, peer } = await withCamera();
    act(() => peer.setConnectionState('connected'));
    await waitFor(() => expect(view.result.current.cameras[0].state).toBe('live'));
  });

  it('surfaces the remote stream', async () => {
    const { view, peer } = await withCamera();
    const stream = fakeStream();
    act(() => peer.emitTrack(stream));
    await waitFor(() => expect(view.result.current.cameras[0].stream).toBe(stream));
  });

  it('applies a state report from the camera', async () => {
    const { view, peer } = await withCamera();
    act(() => {
      peer.channels[0].open();
      peer.channels[0].emit({
        type: 'state',
        name: 'Kitchen',
        width: 1280,
        height: 720,
        frameRate: 24,
        videoEnabled: false,
        torch: true,
        torchSupported: true,
        facing: 'user',
      });
    });
    await waitFor(() => expect(view.result.current.cameras[0].name).toBe('Kitchen'));
    expect(view.result.current.cameras[0].width).toBe(1280);
    expect(view.result.current.cameras[0].videoEnabled).toBe(false);
    expect(view.result.current.cameras[0].torchSupported).toBe(true);
  });

  it('sends a command down the data channel', async () => {
    const { view, peer, id } = await withCamera();
    act(() => peer.channels[0].open());
    act(() => {
      expect(view.result.current.sendCommand(id, 'torch', true)).toBe(true);
    });
    expect(peer.channels[0].parsed.at(-1)).toEqual({ type: 'command', action: 'torch', value: true });
  });

  it('reports failure for a command to an unknown camera', async () => {
    const { view } = await withCamera();
    expect(view.result.current.sendCommand('nobody', 'pause')).toBe(false);
  });

  it('removes a camera and closes its link', async () => {
    const { view, peer, id } = await withCamera();
    act(() => view.result.current.removeCamera(id));
    expect(view.result.current.cameras).toHaveLength(0);
    expect(peer.closed).toBe(true);
  });

  it('caps the event log', async () => {
    const { view } = await withCamera();
    const events = Array.from({ length: MAX_EVENTS + 20 }, (_, index) => ({
      cameraId: 'cam',
      kind: 'motion',
      score: 0.5,
      at: index,
      detail: {},
    }));
    act(() => view.result.current.pushEvents(events));
    expect(view.result.current.events).toHaveLength(MAX_EVENTS);
  });

  it('ignores an empty batch of events', async () => {
    const { view } = await withCamera();
    act(() => view.result.current.pushEvents([]));
    expect(view.result.current.events).toEqual([]);
  });

  it('builds a pipeline that matches the analysis setting', async () => {
    const { view } = await withCamera();
    expect(view.result.current.pipeline.enabled).toBe(true);
  });

  it('closes every link on unmount', async () => {
    const { view, peer } = await withCamera();
    view.unmount();
    expect(peer.closed).toBe(true);
  });
});

describe('pairingErrorKey', () => {
  it.each([
    ['not-local', 'pairing.error.notLocal'],
    ['version', 'pairing.error.version'],
    ['kind', 'pairing.error.kind'],
    ['malformed', 'pairing.error.malformed'],
  ] as const)('maps %s', (code, key) => {
    expect(pairingErrorKey(new PairingError(code, 'x'))).toBe(key);
  });
});

// --------------------------------------------------------------------------- //
// useCameraSession
// --------------------------------------------------------------------------- //
describe('useCameraSession', () => {
  function setup(options: { stream?: MediaStream; getUserMedia?: ReturnType<typeof vi.fn> } = {}) {
    FakeRTCPeerConnection.reset();
    const stream = options.stream ?? fakeStream();
    const getUserMedia = options.getUserMedia ?? vi.fn(async () => stream);
    const view = renderHook(() =>
      useCameraSession({
        deviceName: '玄関',
        cameraDeps: { getUserMedia, enumerateDevices: async () => [] },
        createLink: linkFactory(),
      }),
    );
    return { view, getUserMedia, stream };
  }

  it('starts idle', () => {
    const { view } = setup();
    expect(view.result.current.state.active).toBe(false);
    expect(view.result.current.reply).toBeNull();
    expect(view.result.current.viewers).toEqual([]);
  });

  it('starts the camera on demand', async () => {
    const { view, getUserMedia } = setup();
    await act(async () => {
      await view.result.current.start();
    });
    expect(view.result.current.state.active).toBe(true);
    expect(getUserMedia).toHaveBeenCalled();
  });

  it('accepts an invite and returns a reply blob', async () => {
    const { view } = setup();
    let blob: string | null = null;
    await act(async () => {
      blob = await view.result.current.acceptInvite(await inviteBlob());
    });
    expect(blob).toBeTruthy();
    expect(view.result.current.reply).toBe(blob);
    expect(view.result.current.viewers).toHaveLength(1);
  });

  it('starts the camera automatically when an invite arrives first', async () => {
    const { view, getUserMedia } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(view.result.current.state.active).toBe(true);
  });

  it('publishes the local stream onto the link', async () => {
    const { view, stream } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    expect(FakeRTCPeerConnection.last.tracks[0].stream).toBe(stream);
  });

  it('caps the outgoing bitrate from the quality setting', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    expect(FakeRTCPeerConnection.last.senders[0].setParameters).toHaveBeenCalled();
  });

  it('reports a camera failure instead of pairing', async () => {
    const getUserMedia = vi.fn(async () =>
      Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })),
    );
    const { view } = setup({ getUserMedia });
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    expect(view.result.current.reply).toBeNull();
    expect(view.result.current.pairingError).toBe('camera.error.denied');
  });

  it('refuses a reply where an invite was expected', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await replyBlob());
    });
    expect(view.result.current.pairingError).toBe('pairing.error.kind');
  });

  it('refuses an invite that routes off the network', async () => {
    const { view } = setup();
    const hostile = await encodePairing({
      v: 1,
      k: 'invite',
      s: 'x',
      n: 'evil',
      d: makeSdp({ candidates: ['a=candidate:1 1 udp 1 8.8.8.8 5000 typ host'] }),
    });
    await act(async () => {
      await view.result.current.acceptInvite(hostile);
    });
    expect(view.result.current.pairingError).toBe('pairing.error.notLocal');
    expect(view.result.current.reply).toBeNull();
  });

  it('dismisses the reply', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    act(() => view.result.current.dismissReply());
    expect(view.result.current.reply).toBeNull();
  });

  it('obeys a remote pause command', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    const peer = FakeRTCPeerConnection.last;
    act(() => {
      peer.emitDataChannel(peer.createDataChannel('browsecam-control'));
    });
    await act(async () => {
      peer.channels.at(-1)!.emit({ type: 'command', action: 'pause' });
    });
    await waitFor(() => expect(view.result.current.state.paused).toBe(true));
  });

  it('obeys a remote snapshot request', async () => {
    FakeRTCPeerConnection.reset();
    const onSnapshotRequest = vi.fn();
    const view = renderHook(() =>
      useCameraSession({
        deviceName: 'x',
        cameraDeps: { getUserMedia: async () => fakeStream(), enumerateDevices: async () => [] },
        createLink: linkFactory(),
        onSnapshotRequest,
      }),
    );
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    const peer = FakeRTCPeerConnection.last;
    act(() => peer.emitDataChannel(peer.createDataChannel('browsecam-control')));
    await act(async () => {
      peer.channels.at(-1)!.emit({ type: 'command', action: 'snapshot' });
    });
    await waitFor(() => expect(onSnapshotRequest).toHaveBeenCalled());
  });

  it('stops the camera and drops every viewer', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    act(() => view.result.current.stop());
    expect(view.result.current.viewers).toEqual([]);
    expect(view.result.current.state.active).toBe(false);
  });

  it('closes everything on unmount', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await inviteBlob());
    });
    const peer = FakeRTCPeerConnection.last;
    view.unmount();
    expect(peer.closed).toBe(true);
  });

  it('creates the camera through the injected factory', () => {
    const createCamera = vi.fn((deps) => new LocalCamera(deps));
    renderHook(() =>
      useCameraSession({ deviceName: 'x', createCamera, cameraDeps: {}, createLink: linkFactory() }),
    );
    expect(createCamera).toHaveBeenCalledTimes(1);
  });
});

// --------------------------------------------------------------------------- //
// useMotionWatch
// --------------------------------------------------------------------------- //
describe('useMotionWatch', () => {
  function harness(pipeline: AnalysisPipeline, video: HTMLVideoElement | null, enabled = true) {
    const onEvents = vi.fn();
    const view = renderHook(() => {
      const videos = useRef(new Map<string, HTMLVideoElement>());
      if (video) videos.current.set('cam', video);
      useMotionWatch({ pipeline, videos, onEvents, enabled, intervalMs: 10 });
      return videos;
    });
    return { onEvents, view };
  }

  function makeVideo(readyState: number): HTMLVideoElement {
    return { readyState, videoWidth: 0, videoHeight: 0 } as HTMLVideoElement;
  }

  it('does nothing when analysis is disabled', () => {
    vi.useFakeTimers();
    try {
      const { onEvents } = harness(new AnalysisPipeline(null), makeVideo(4));
      vi.advanceTimersByTime(100);
      expect(onEvents).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing when the watch is switched off', () => {
    vi.useFakeTimers();
    try {
      const { onEvents } = harness(new AnalysisPipeline(new MotionDetector()), makeVideo(4), false);
      vi.advanceTimersByTime(100);
      expect(onEvents).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a video that has no data yet', () => {
    vi.useFakeTimers();
    try {
      const { onEvents } = harness(new AnalysisPipeline(new MotionDetector()), makeVideo(0));
      vi.advanceTimersByTime(100);
      expect(onEvents).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops sampling on unmount', () => {
    vi.useFakeTimers();
    const clear = vi.spyOn(globalThis, 'clearInterval');
    try {
      const { view } = harness(new AnalysisPipeline(new MotionDetector()), makeVideo(4));
      view.unmount();
      expect(clear).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
