import { describe, expect, it, vi } from 'vitest';

import { ControlError, parseControlMessage, serialiseControlMessage } from '../src/lib/control';
import { DATA_CHANNEL_LABEL, LOCAL_ONLY_CONFIG, PeerLink, webrtcSupported } from '../src/lib/peer';
import { FakeDataChannel, FakeRTCPeerConnection, fakeConnectionFactory, fakeStream, makeSdp } from './helpers';

function makeLink(role: 'monitor' | 'camera' = 'monitor', options: { gatherImmediately?: boolean } = {}) {
  FakeRTCPeerConnection.reset();
  const link = new PeerLink({
    id: 'link-1',
    role,
    name: 'Test',
    createConnection: fakeConnectionFactory(options),
    gatherTimeoutMs: 50,
  });
  return { link, peer: FakeRTCPeerConnection.last };
}

// --------------------------------------------------------------------------- //
// Control message schema
// --------------------------------------------------------------------------- //
describe('parseControlMessage', () => {
  it('parses a hello', () => {
    expect(parseControlMessage('{"type":"hello","name":"Door","role":"camera"}')).toEqual({
      type: 'hello',
      name: 'Door',
      role: 'camera',
    });
  });

  it('defaults an unknown role to camera', () => {
    expect(parseControlMessage('{"type":"hello","name":"x","role":"admin"}')).toMatchObject({ role: 'camera' });
  });

  it('normalises a state report', () => {
    const message = parseControlMessage(
      JSON.stringify({
        type: 'state',
        name: 'Kitchen',
        width: 99999,
        height: -5,
        frameRate: 15.6,
        videoEnabled: 1,
        torch: 0,
        torchSupported: true,
        facing: 'sideways',
      }),
    );
    expect(message).toEqual({
      type: 'state',
      name: 'Kitchen',
      width: 8192,
      height: 0,
      frameRate: 16,
      videoEnabled: true,
      torch: false,
      torchSupported: true,
      facing: 'unknown',
    });
  });

  it('strips control characters from names', () => {
    const message = parseControlMessage(JSON.stringify({ type: 'hello', name: '  FrontDoor  ', role: 'camera' }));
    expect(message).toMatchObject({ name: 'FrontDoor' });
  });

  it('accepts every documented command', () => {
    for (const action of ['pause', 'resume', 'torch', 'flip', 'fps', 'quality', 'snapshot']) {
      expect(parseControlMessage(JSON.stringify({ type: 'command', action }))).toMatchObject({ action });
    }
  });

  it('normalises command values', () => {
    expect(parseControlMessage('{"type":"command","action":"torch","value":true}')).toMatchObject({ value: true });
    expect(parseControlMessage('{"type":"command","action":"fps","value":10}')).toMatchObject({ value: 10 });
    expect(parseControlMessage('{"type":"command","action":"fps","value":"ten"}')).toMatchObject({ value: null });
  });

  it.each([
    ['a non-string', 42],
    ['invalid JSON', '{oops'],
    ['an array', '[1,2]'],
    ['null', 'null'],
    ['an unknown type', '{"type":"exec"}'],
    ['an unknown action', '{"type":"command","action":"rm -rf"}'],
    ['an oversized message', `{"type":"hello","name":"${'x'.repeat(5000)}"}`],
  ])('rejects %s', (_label, input) => {
    expect(() => parseControlMessage(input)).toThrow(ControlError);
  });

  it('round-trips through serialise', () => {
    const message = { type: 'ping', t: 1234 } as const;
    expect(parseControlMessage(serialiseControlMessage(message))).toEqual(message);
  });
});

// --------------------------------------------------------------------------- //
// PeerLink
// --------------------------------------------------------------------------- //
describe('PeerLink configuration', () => {
  it('creates the connection with no ICE servers, which is what keeps it local', () => {
    const { peer } = makeLink();
    expect(peer.config).toEqual(LOCAL_ONLY_CONFIG);
    expect(peer.config.iceServers).toEqual([]);
  });

  it('reports WebRTC support from the global', () => {
    expect(typeof webrtcSupported()).toBe('boolean');
  });

  it('calls the default timers with the global as receiver', async () => {
    // Browsers throw "Illegal invocation" when setTimeout is called with any
    // other receiver; jsdom is lenient, so the rule is enforced here instead.
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const receivers: unknown[] = [];
    globalThis.setTimeout = function (this: unknown, ...args: Parameters<typeof setTimeout>) {
      receivers.push(this);
      if (this !== globalThis && this !== undefined) throw new TypeError('Illegal invocation');
      return realSetTimeout(...args);
    } as typeof setTimeout;

    FakeRTCPeerConnection.reset();
    // No injected timers: this exercises the bound defaults.
    const link = new PeerLink({
      id: 'timers',
      role: 'monitor',
      createConnection: fakeConnectionFactory({ gatherImmediately: false }),
      gatherTimeoutMs: 5,
    });
    try {
      await expect(link.createInvite()).resolves.toContain('v=0');
      expect(receivers.every((receiver) => receiver === globalThis)).toBe(true);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      link.close();
    }
  });
});

describe('PeerLink invite flow', () => {
  it('produces an offer and opens the control channel', async () => {
    const { link, peer } = makeLink('monitor');
    const sdp = await link.createInvite();
    expect(sdp).toContain('a=ice-ufrag:');
    expect(peer.channels[0].label).toBe(DATA_CHANNEL_LABEL);
    expect(link.state).toBe('awaiting');
  });

  it('declares itself receive-only', () => {
    const { link, peer } = makeLink('monitor');
    link.addReceiveOnlyVideo();
    expect(peer.transceivers).toEqual([{ kind: 'video', direction: 'recvonly' }]);
  });

  it('waits for ICE gathering before handing out the description', async () => {
    const { link, peer } = makeLink('monitor', { gatherImmediately: false });
    const pending = link.createInvite();
    await Promise.resolve();
    peer.finishGathering();
    await expect(pending).resolves.toContain('v=0');
  });

  it('also accepts the null-candidate signal that Safari sends', async () => {
    const { link, peer } = makeLink('monitor', { gatherImmediately: false });
    const pending = link.createInvite();
    await Promise.resolve();
    peer.emitNullCandidate();
    await expect(pending).resolves.toContain('v=0');
  });

  it('gives up waiting after the timeout rather than hanging', async () => {
    vi.useFakeTimers();
    try {
      const { link } = makeLink('monitor', { gatherImmediately: false });
      const pending = link.createInvite();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);
      await expect(pending).resolves.toContain('v=0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts the reply and moves to connecting', async () => {
    const { link } = makeLink('monitor');
    await link.createInvite();
    await link.acceptReply(makeSdp());
    expect(link.state).toBe('connecting');
  });
});

describe('PeerLink reply flow', () => {
  it('answers an invite', async () => {
    const { link, peer } = makeLink('camera');
    const sdp = await link.createReply(makeSdp());
    expect(peer.remoteDescription?.type).toBe('offer');
    expect(peer.localDescription?.type).toBe('answer');
    expect(sdp).toContain('v=0');
    expect(link.state).toBe('connecting');
  });

  it('publishes every track of the local stream', () => {
    const { link, peer } = makeLink('camera');
    link.addStream(fakeStream());
    expect(peer.tracks).toHaveLength(1);
  });

  it('replaces the outgoing track on a camera switch', async () => {
    const { link, peer } = makeLink('camera');
    link.addStream(fakeStream());
    const replacement = fakeStream().getVideoTracks()[0];
    await expect(link.replaceVideoTrack(replacement)).resolves.toBe(true);
    expect(peer.senders[0].replaceTrack).toHaveBeenCalledWith(replacement);
  });

  it('reports failure when there is no sender to replace', async () => {
    const { link } = makeLink('camera');
    await expect(link.replaceVideoTrack(null)).resolves.toBe(false);
  });

  it('caps the outgoing bitrate', async () => {
    const { link, peer } = makeLink('camera');
    link.addStream(fakeStream());
    await expect(link.setMaxBitrate(400000)).resolves.toBe(true);
    expect(peer.senders[0].setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [{ maxBitrate: 400000 }] }),
    );
  });

  it('reports failure when there is no sender to cap', async () => {
    const { link } = makeLink('camera');
    await expect(link.setMaxBitrate(1)).resolves.toBe(false);
  });
});

describe('PeerLink state and media', () => {
  it('emits state transitions', () => {
    const { link, peer } = makeLink();
    const seen: string[] = [];
    link.on('state', (state) => seen.push(state));
    peer.setConnectionState('connected');
    peer.setConnectionState('failed');
    expect(seen).toEqual(['live', 'failed']);
  });

  it('treats a closed connection as closed', () => {
    const { link, peer } = makeLink();
    peer.setConnectionState('closed');
    expect(link.state).toBe('closed');
  });

  it('surfaces the remote stream', () => {
    const { link, peer } = makeLink();
    const stream = fakeStream();
    const seen: (MediaStream | null)[] = [];
    link.on('stream', (value) => seen.push(value));
    peer.emitTrack(stream);
    expect(link.remoteStream).toBe(stream);
    expect(seen).toEqual([stream]);
  });

  it('keeps other handlers running when one throws', () => {
    const { link, peer } = makeLink();
    const seen: string[] = [];
    link.on('state', () => {
      throw new Error('boom');
    });
    link.on('state', (state) => seen.push(state));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    peer.setConnectionState('connected');
    expect(seen).toEqual(['live']);
  });

  it('stops delivering after unsubscribe', () => {
    const { link, peer } = makeLink();
    const seen: string[] = [];
    const off = link.on('state', (state) => seen.push(state));
    off();
    peer.setConnectionState('connected');
    expect(seen).toEqual([]);
  });
});

describe('PeerLink control channel', () => {
  it('announces itself when the channel opens', async () => {
    const { link, peer } = makeLink('monitor');
    await link.createInvite();
    peer.channels[0].open();
    expect(peer.channels[0].parsed[0]).toEqual({ type: 'hello', name: 'Test', role: 'monitor' });
  });

  it('adopts a channel opened by the other side', () => {
    const { link, peer } = makeLink('camera');
    const channel = new FakeDataChannel(DATA_CHANNEL_LABEL);
    peer.emitDataChannel(channel);
    channel.open();
    expect(link.controlReady).toBe(true);
  });

  it('refuses to send before the channel is open', async () => {
    const { link } = makeLink('monitor');
    await link.createInvite();
    expect(link.send({ type: 'ping', t: 1 })).toBe(false);
  });

  it('emits parsed inbound messages', async () => {
    const { link, peer } = makeLink('monitor');
    await link.createInvite();
    const seen: unknown[] = [];
    link.on('message', (message) => seen.push(message));
    peer.channels[0].open();
    peer.channels[0].emit({ type: 'ping', t: 7 });
    expect(seen).toEqual([{ type: 'ping', t: 7 }]);
  });

  it('reports a malformed inbound message without throwing', async () => {
    const { link, peer } = makeLink('monitor');
    await link.createInvite();
    const errors: string[] = [];
    link.on('error', (message) => errors.push(message));
    peer.channels[0].open();
    peer.channels[0].emit('{not json');
    expect(errors).toHaveLength(1);
  });

  it('marks the link closed when the channel closes', async () => {
    const { link, peer } = makeLink('monitor');
    await link.createInvite();
    peer.channels[0].open();
    peer.channels[0].close();
    expect(link.state).toBe('closed');
  });
});

describe('PeerLink diagnostics and teardown', () => {
  it('summarises connection quality', async () => {
    const { link } = makeLink();
    await expect(link.quality()).resolves.toEqual({
      bitrateKbps: 1000,
      framesPerSecond: 24,
      packetsLost: 2,
      roundTripMs: 12,
    });
  });

  it('closes the connection and the channel', async () => {
    const { link, peer } = makeLink('monitor');
    await link.createInvite();
    link.close();
    expect(peer.closed).toBe(true);
    expect(peer.channels[0].closed).toBe(true);
    expect(link.state).toBe('closed');
  });

  it('is safe to close twice', () => {
    const { link } = makeLink();
    link.close();
    expect(() => link.close()).not.toThrow();
  });

  it('stops emitting state after close', () => {
    const { link, peer } = makeLink();
    link.close();
    const seen: string[] = [];
    link.on('state', (state) => seen.push(state));
    peer.setConnectionState('connected');
    expect(seen).toEqual([]);
  });
});
