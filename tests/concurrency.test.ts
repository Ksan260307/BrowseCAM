/**
 * Races and lifecycle overlaps.
 *
 * These are the failures a user creates by double-tapping a button or closing
 * a panel mid-handshake, and they are invisible to sequential tests.
 */

import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useCameraSession } from '../src/hooks/useCameraSession';
import { useMonitor } from '../src/hooks/useMonitor';
import { useQrScanner } from '../src/hooks/useQrScanner';
import { LocalCamera } from '../src/lib/camera';
import { encodePairing } from '../src/lib/pairing';
import { PeerLink, type PeerLinkOptions } from '../src/lib/peer';
import { FakeRTCPeerConnection, fakeConnectionFactory, fakeStream, makeSdp } from './helpers';

function linkFactory() {
  return (options: PeerLinkOptions) =>
    new PeerLink({ ...options, createConnection: fakeConnectionFactory(), gatherTimeoutMs: 20 });
}

/** A getUserMedia that resolves only when the test says so. */
function deferredMedia() {
  const pending: { resolve: (stream: MediaStream) => void; stream: MediaStream }[] = [];
  const getUserMedia = vi.fn(
    () =>
      new Promise<MediaStream>((resolve) => {
        const stream = fakeStream();
        pending.push({ resolve, stream });
      }),
  );
  return { getUserMedia, pending, release: (index = 0) => pending[index].resolve(pending[index].stream) };
}

// --------------------------------------------------------------------------- //
// LocalCamera
// --------------------------------------------------------------------------- //
describe('LocalCamera concurrent starts', () => {
  it('serialises overlapping starts', async () => {
    const streams = [fakeStream(), fakeStream(), fakeStream()];
    let index = 0;
    const getUserMedia = vi.fn(async () => streams[index++]);
    const camera = new LocalCamera({ getUserMedia, enumerateDevices: async () => [] });

    await Promise.all([camera.start(), camera.start(), camera.start()]);

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    // Only the last stream survives; the earlier ones were released.
    expect(camera.mediaStream).toBe(streams[2]);
    expect(streams[0].getTracks()[0].stop).toHaveBeenCalled();
    expect(streams[1].getTracks()[0].stop).toHaveBeenCalled();
    expect(streams[2].getTracks()[0].stop).not.toHaveBeenCalled();
  });

  it('leaves exactly one live stream after a burst of switches', async () => {
    const created: MediaStream[] = [];
    const getUserMedia = vi.fn(async () => {
      const stream = fakeStream();
      created.push(stream);
      return stream;
    });
    const camera = new LocalCamera({ getUserMedia, enumerateDevices: async () => [] });
    await camera.start();
    await Promise.all([camera.flip(), camera.flip(), camera.flip(), camera.setResolution('hd')]);

    const alive = created.filter((stream) => !(stream.getTracks()[0].stop as ReturnType<typeof vi.fn>).mock.calls.length);
    expect(alive).toHaveLength(1);
    expect(camera.mediaStream).toBe(alive[0]);
  });

  it('releases a stream that arrives after stop()', async () => {
    const media = deferredMedia();
    const camera = new LocalCamera({ getUserMedia: media.getUserMedia, enumerateDevices: async () => [] });
    const starting = camera.start();
    // start() queues onto a microtask, so let getUserMedia actually be called.
    await Promise.resolve();
    await Promise.resolve();
    camera.stop();
    media.release();
    await starting;

    expect(camera.state.active).toBe(false);
    expect(camera.mediaStream).toBeNull();
    expect(media.pending[0].stream.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('reports the outcome of every overlapping caller', async () => {
    const getUserMedia = vi.fn(async () => fakeStream());
    const camera = new LocalCamera({ getUserMedia, enumerateDevices: async () => [] });
    const results = await Promise.all([camera.start(), camera.start()]);
    expect(results).toEqual([true, true]);
  });

  it('recovers after a rejected start', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotReadableError' }))
      .mockResolvedValueOnce(fakeStream());
    const camera = new LocalCamera({ getUserMedia, enumerateDevices: async () => [] });
    await expect(camera.start()).resolves.toBe(false);
    expect(camera.state.error).toBe('camera.error.busy');
    await expect(camera.start()).resolves.toBe(true);
    expect(camera.state.error).toBeNull();
  });

  it('a rejected start does not block the queue for the next caller', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(fakeStream());
    const camera = new LocalCamera({ getUserMedia, enumerateDevices: async () => [] });
    const [first, second] = await Promise.all([camera.start(), camera.start()]);
    expect(first).toBe(false);
    expect(second).toBe(true);
  });

  it('stop is idempotent', async () => {
    const camera = new LocalCamera({ getUserMedia: async () => fakeStream(), enumerateDevices: async () => [] });
    await camera.start();
    camera.stop();
    expect(() => camera.stop()).not.toThrow();
    expect(camera.state.active).toBe(false);
  });

  it('pause and resume are safe in any order', async () => {
    const camera = new LocalCamera({ getUserMedia: async () => fakeStream(), enumerateDevices: async () => [] });
    await camera.start();
    camera.resume();
    camera.pause();
    camera.pause();
    camera.resume();
    camera.resume();
    expect(camera.state.paused).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// PeerLink
// --------------------------------------------------------------------------- //
describe('PeerLink lifecycle races', () => {
  it('closing before gathering starts resolves rather than arming a long timer', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({
      id: 'x',
      role: 'monitor',
      createConnection: fakeConnectionFactory({ gatherImmediately: false }),
      gatherTimeoutMs: 60_000,
    });
    const pending = link.createInvite();
    link.close();
    await expect(pending).resolves.toContain('v=0');
  });

  it('closing during ICE gathering resolves rather than hanging', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({
      id: 'y',
      role: 'monitor',
      createConnection: fakeConnectionFactory({ gatherImmediately: false }),
      gatherTimeoutMs: 60_000,
    });
    const pending = link.createInvite();
    // Let the offer settle so the wait is genuinely in progress.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    link.close();
    await expect(pending).resolves.toContain('v=0');
  });

  it('closing twice is harmless', () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    link.close();
    expect(() => link.close()).not.toThrow();
  });

  it('sending after close reports failure instead of throwing', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    await link.createInvite();
    FakeRTCPeerConnection.last.channels[0].open();
    link.close();
    expect(link.send({ type: 'ping', t: 1 })).toBe(false);
  });

  it('state events stop after close', () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    const seen: string[] = [];
    link.on('state', (state) => seen.push(state));
    link.close();
    const before = seen.length;
    FakeRTCPeerConnection.last.setConnectionState('connected');
    expect(seen.length).toBe(before);
  });

  it('a second negotiation attempt is refused, not silently duplicated', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    await link.createInvite();
    await expect(link.createInvite()).rejects.toThrow();
    // Exactly one control channel exists.
    expect(FakeRTCPeerConnection.last.channels).toHaveLength(1);
    link.close();
  });

  it('quality reporting after close does not throw', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    link.close();
    await expect(link.quality()).resolves.toBeDefined();
  });
});

// --------------------------------------------------------------------------- //
// useMonitor
// --------------------------------------------------------------------------- //
describe('useMonitor races', () => {
  function setup() {
    FakeRTCPeerConnection.reset();
    return renderHook(() => useMonitor({ deviceName: 'PC', analysis: 'off', createLink: linkFactory() }));
  }

  it('a double tap on "add camera" opens one connection, not two', async () => {
    const { result } = setup();
    await act(async () => {
      await Promise.all([result.current.beginPairing(), result.current.beginPairing()]);
    });
    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    expect(result.current.pending).not.toBeNull();
  });

  it('cancelling mid-pairing closes the connection', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    act(() => result.current.cancelPairing());
    expect(FakeRTCPeerConnection.last.closed).toBe(true);
    expect(result.current.pending).toBeNull();
  });

  it('starting a second pairing closes the first', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    const first = FakeRTCPeerConnection.last;
    await act(async () => {
      await result.current.beginPairing();
    });
    expect(first.closed).toBe(true);
    expect(FakeRTCPeerConnection.instances).toHaveLength(2);
  });

  it('two replies submitted at once add a single camera', async () => {
    const { result } = setup();
    let session = '';
    await act(async () => {
      session = (await result.current.beginPairing())!.id;
    });
    const reply = await encodePairing({ v: 1, k: 'reply', s: session, n: 'Cam', d: makeSdp() });
    await act(async () => {
      await Promise.all([result.current.completePairing(reply), result.current.completePairing(reply)]);
    });
    expect(result.current.cameras).toHaveLength(1);
  });

  it('removing a camera twice is harmless', async () => {
    const { result } = setup();
    let session = '';
    await act(async () => {
      session = (await result.current.beginPairing())!.id;
    });
    await act(async () => {
      await result.current.completePairing(
        await encodePairing({ v: 1, k: 'reply', s: session, n: 'Cam', d: makeSdp() }),
      );
    });
    act(() => {
      result.current.removeCamera(session);
      result.current.removeCamera(session);
    });
    expect(result.current.cameras).toHaveLength(0);
  });

  it('unmounting mid-pairing closes the pending connection', async () => {
    const { result, unmount } = setup();
    await act(async () => {
      await result.current.beginPairing();
    });
    const pending = FakeRTCPeerConnection.last;
    unmount();
    expect(pending.closed).toBe(true);
  });
});

// --------------------------------------------------------------------------- //
// useCameraSession
// --------------------------------------------------------------------------- //
describe('useCameraSession races', () => {
  function setup() {
    FakeRTCPeerConnection.reset();
    const getUserMedia = vi.fn(async () => fakeStream());
    const view = renderHook(() =>
      useCameraSession({
        deviceName: 'Cam',
        cameraDeps: { getUserMedia, enumerateDevices: async () => [] },
        createLink: linkFactory(),
      }),
    );
    return { view, getUserMedia };
  }

  it('two invites accepted at once acquire the camera once', async () => {
    const { view, getUserMedia } = setup();
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'a', n: 'PC', d: makeSdp() });
    const other = await encodePairing({ v: 1, k: 'invite', s: 'b', n: 'PC2', d: makeSdp() });
    await act(async () => {
      await Promise.all([view.result.current.acceptInvite(invite), view.result.current.acceptInvite(other)]);
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(view.result.current.viewers).toHaveLength(2);
  });

  it('stopping mid-accept leaves no live links', async () => {
    const { view } = setup();
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'a', n: 'PC', d: makeSdp() });
    await act(async () => {
      await view.result.current.acceptInvite(invite);
    });
    act(() => view.result.current.stop());
    expect(view.result.current.viewers).toEqual([]);
    expect(FakeRTCPeerConnection.instances.every((peer) => peer.closed)).toBe(true);
  });

  it('accepting the same invite twice replaces rather than duplicates the viewer', async () => {
    const { view } = setup();
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'same', n: 'PC', d: makeSdp() });
    await act(async () => {
      await view.result.current.acceptInvite(invite);
    });
    await act(async () => {
      await view.result.current.acceptInvite(invite);
    });
    expect(view.result.current.viewers.filter((viewer) => viewer.id === 'same')).toHaveLength(1);
  });

  it('unmounting closes every link and the camera', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(
        await encodePairing({ v: 1, k: 'invite', s: 'a', n: 'PC', d: makeSdp() }),
      );
    });
    view.unmount();
    expect(FakeRTCPeerConnection.instances.every((peer) => peer.closed)).toBe(true);
  });
});

// --------------------------------------------------------------------------- //
// useQrScanner
// --------------------------------------------------------------------------- //
describe('useQrScanner races', () => {
  it('a second start reuses the running camera', async () => {
    const getUserMedia = vi.fn(async () => fakeStream());
    const { result } = renderHook(() => useQrScanner({ onResult: vi.fn(), getUserMedia, intervalMs: 1000 }));
    await act(async () => {
      await result.current.start();
      await result.current.start();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    act(() => result.current.stop());
  });

  it('stop before start is harmless', () => {
    const { result } = renderHook(() => useQrScanner({ onResult: vi.fn(), getUserMedia: vi.fn(), intervalMs: 10 }));
    expect(() => result.current.stop()).not.toThrow();
  });

  it('start after stop acquires a fresh camera', async () => {
    const getUserMedia = vi.fn(async () => fakeStream());
    const { result } = renderHook(() => useQrScanner({ onResult: vi.fn(), getUserMedia, intervalMs: 1000 }));
    await act(async () => {
      await result.current.start();
    });
    act(() => result.current.stop());
    await act(async () => {
      await result.current.start();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    act(() => result.current.stop());
  });

  it('unmount during an active scan releases the camera', async () => {
    const stream = fakeStream();
    const { result, unmount } = renderHook(() =>
      useQrScanner({ onResult: vi.fn(), getUserMedia: vi.fn(async () => stream), intervalMs: 1000 }),
    );
    await act(async () => {
      await result.current.start();
    });
    unmount();
    expect(stream.getTracks()[0].stop).toHaveBeenCalled();
  });
});
