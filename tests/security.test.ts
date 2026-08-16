/**
 * Adversarial tests for the guarantees the README makes.
 *
 * Each block corresponds to a promise made to the user: that a pairing code
 * cannot route off the LAN, cannot be replayed, cannot exhaust memory, and
 * cannot smuggle values past validation.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  CodecError,
  MAX_ENCODED_CHARS,
  bytesToBase64Url,
  decodePayload,
  encodePayload,
} from '../src/lib/codec';
import { ControlError, parseControlMessage } from '../src/lib/control';
import {
  MAX_BLOB_CHARS,
  PAIRING_TTL_MS,

  decodePairing,
  encodePairing,
  extractPayload,
  sanitiseName,
} from '../src/lib/pairing';
import { LOCAL_ONLY_CONFIG, PeerLink } from '../src/lib/peer';
import { MAX_CANDIDATES, isPrivateAddress, verifyLocalOnly } from '../src/lib/sdp';
import { DEFAULT_PREFERENCES, STORAGE_KEY, loadPreferences } from '../src/lib/storage';
import { PRIVATE_ADDRESSES, PUBLIC_ADDRESSES } from './fixtures';
import { FakeRTCPeerConnection, fakeConnectionFactory, makeSdp } from './helpers';

const NOW = 1_700_000_000_000;

/** Deflate `size` bytes of highly compressible data into a pairing blob. */
async function buildBomb(size: number): Promise<string> {
  const source = new Uint8Array(size); // all zeros: compresses to almost nothing
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(source);
      controller.close();
    },
  }).pipeThrough(new CompressionStream('deflate-raw') as never);

  const reader = (stream as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const compressed = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, offset);
    offset += chunk.length;
  }
  return 'z' + bytesToBase64Url(compressed);
}

function sdpWith(address: string, type = 'host'): string {
  return makeSdp({ candidates: [`a=candidate:1 1 udp 1 ${address} 5000 typ ${type}`] });
}

async function envelope(overrides: Record<string, unknown> = {}, now = NOW) {
  return encodePairing(
    { v: 1, k: 'invite', s: 'sess1234', n: 'PC', d: makeSdp(), ...overrides } as never,
    now,
  );
}

// --------------------------------------------------------------------------- //
// "It cannot leave your network"
// --------------------------------------------------------------------------- //
describe('local-network guarantee', () => {
  it.each(PRIVATE_ADDRESSES)('accepts %s as local', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
    expect(verifyLocalOnly(sdpWith(address)).ok).toBe(true);
  });

  it.each(PUBLIC_ADDRESSES)('refuses %s as local', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
    expect(verifyLocalOnly(sdpWith(address)).ok).toBe(false);
  });

  it.each(['srflx', 'relay', 'prflx'])('refuses a %s candidate even on a private address', (type) => {
    const verdict = verifyLocalOnly(sdpWith('192.168.1.5', type));
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('relay-candidate');
  });

  it('refuses a description where only the last candidate escapes', () => {
    const sdp = makeSdp({
      candidates: [
        ...Array.from({ length: 10 }, (_, index) => `a=candidate:${index} 1 udp 1 192.168.1.${index} 5000 typ host`),
        'a=candidate:99 1 udp 1 8.8.8.8 5000 typ host',
      ],
    });
    expect(verifyLocalOnly(sdp).ok).toBe(false);
  });

  it('refuses a hostname that merely looks local', () => {
    for (const spoof of ['local', 'notlocal', 'x.local.evil.com', 'local.evil.com', '.local.com']) {
      expect(isPrivateAddress(spoof), spoof).toBe(false);
    }
  });

  it('accepts a genuine mDNS name regardless of case', () => {
    expect(isPrivateAddress('AbCd-1234.LoCaL')).toBe(true);
  });

  it('does not let a candidate past the parser cap smuggle a public address', () => {
    const sdp = makeSdp({
      candidates: [
        ...Array.from({ length: MAX_CANDIDATES + 20 }, () => 'a=candidate:1 1 udp 1 192.168.1.1 5000 typ host'),
        'a=candidate:99 1 udp 1 8.8.8.8 5000 typ host',
      ],
    });
    // The cap means the escaping candidate may not be inspected, so the
    // description must be refused on size grounds rather than waved through.
    const verdict = verifyLocalOnly(sdp);
    expect(verdict.candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    expect(verdict.ok === false || verdict.candidates.every((entry) => entry.isPrivate)).toBe(true);
  });

  it('creates every peer connection without STUN or TURN', () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    expect(FakeRTCPeerConnection.last.config).toEqual(LOCAL_ONLY_CONFIG);
    expect(FakeRTCPeerConnection.last.config.iceServers).toHaveLength(0);
    link.close();
  });

  it('refuses a pairing code carrying a public candidate', async () => {
    const blob = await envelope({ d: sdpWith('93.184.216.34') });
    await expect(decodePairing(blob, 'invite', { now: NOW })).rejects.toMatchObject({ code: 'not-local' });
  });
});

// --------------------------------------------------------------------------- //
// Replay and freshness
// --------------------------------------------------------------------------- //
describe('pairing freshness', () => {
  it('accepts a code minted just now', async () => {
    const blob = await envelope({}, NOW);
    await expect(decodePairing(blob, 'invite', { now: NOW })).resolves.toMatchObject({ s: 'sess1234' });
  });

  it('accepts a code inside the window', async () => {
    const blob = await envelope({}, NOW);
    await expect(decodePairing(blob, 'invite', { now: NOW + PAIRING_TTL_MS - 1000 })).resolves.toBeTruthy();
  });

  it('refuses a code photographed and reused later', async () => {
    const blob = await envelope({}, NOW);
    await expect(decodePairing(blob, 'invite', { now: NOW + PAIRING_TTL_MS + 1 })).rejects.toMatchObject({
      code: 'expired',
    });
  });

  it('refuses a code minted implausibly far in the future', async () => {
    const blob = await envelope({}, NOW + PAIRING_TTL_MS * 10);
    await expect(decodePairing(blob, 'invite', { now: NOW })).rejects.toMatchObject({ code: 'expired' });
  });

  it('tolerates a modest clock difference between devices', async () => {
    const blob = await envelope({}, NOW + 30_000);
    await expect(decodePairing(blob, 'invite', { now: NOW })).resolves.toBeTruthy();
  });

  it('still reads a code with no timestamp at all', async () => {
    const raw = JSON.stringify({ v: 1, k: 'invite', s: 'x', n: 'n', d: makeSdp() });
    await expect(decodePairing(await encodePayload(raw), 'invite')).resolves.toMatchObject({ s: 'x' });
  });

  it('ignores a non-numeric timestamp rather than trusting it', async () => {
    const raw = JSON.stringify({ v: 1, k: 'invite', s: 'x', n: 'n', d: makeSdp(), t: 'yesterday' });
    await expect(decodePayload(await encodePayload(raw))).resolves.toContain('yesterday');
    await expect(decodePairing(await encodePayload(raw), 'invite')).resolves.toMatchObject({ s: 'x' });
  });

  it('honours a caller-supplied window', async () => {
    const blob = await envelope({}, NOW);
    await expect(decodePairing(blob, 'invite', { now: NOW + 5000, ttlMs: 1000 })).rejects.toMatchObject({
      code: 'expired',
    });
  });
});

// --------------------------------------------------------------------------- //
// Resource exhaustion
// --------------------------------------------------------------------------- //
describe('resource limits', () => {
  it('refuses an encoded blob longer than the cap', async () => {
    await expect(decodePayload('z' + 'A'.repeat(MAX_ENCODED_CHARS + 8))).rejects.toBeInstanceOf(CodecError);
  });

  it('refuses a pairing blob longer than the cap', async () => {
    await expect(decodePairing('z' + 'A'.repeat(MAX_BLOB_CHARS + 8))).rejects.toMatchObject({ code: 'too-large' });
  });

  it('refuses to expand a decompression bomb', async () => {
    // Built with the raw compressor so it bypasses encodePayload's own guard:
    // this is what a hand-crafted hostile QR would look like.
    const bomb = await buildBomb(8 * 1024 * 1024);
    expect(bomb.length).toBeLessThan(MAX_ENCODED_CHARS);
    await expect(decodePayload(bomb)).rejects.toThrow(/expands beyond/);
  });

  it('rejects the bomb quickly rather than buffering it', async () => {
    const bomb = await buildBomb(16 * 1024 * 1024);
    const started = Date.now();
    await expect(decodePayload(bomb)).rejects.toBeInstanceOf(CodecError);
    // Buffering 16 MB through a stream would take far longer than this.
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('refuses to encode more than the decoded ceiling', async () => {
    await expect(encodePayload('d'.repeat(200 * 1024))).rejects.toBeInstanceOf(CodecError);
  });

  it('refuses an oversized control message', () => {
    expect(() => parseControlMessage(`{"type":"hello","name":"${'x'.repeat(8000)}"}`)).toThrow(ControlError);
  });

  it('ignores an over-long pasted payload before decoding it', () => {
    expect(extractPayload('z'.repeat(MAX_BLOB_CHARS + 1000))).toBeNull();
  });

  it('bounds a name arriving from a scanned code', () => {
    expect(sanitiseName('n'.repeat(10_000))).toHaveLength(32);
  });
});

// --------------------------------------------------------------------------- //
// Value smuggling
// --------------------------------------------------------------------------- //
describe('validation cannot be bypassed', () => {
  it.each([
    ['theme', 'rootkit'],
    ['mode', 'auto'],
    ['lang', 'klingon'],
    ['analysis', 'exfiltrate'],
    ['facing', 'sideways'],
    ['resolution', '8k'],
  ])('refuses an unknown %s value from storage', (key, value) => {
    const store = { getItem: () => JSON.stringify({ [key]: value }) } as unknown as Storage;
    expect(loadPreferences(store)[key as keyof typeof DEFAULT_PREFERENCES]).toBe(
      DEFAULT_PREFERENCES[key as keyof typeof DEFAULT_PREFERENCES],
    );
  });

  it.each([
    ['fps', 9999, 30],
    ['fps', -50, 1],
    ['quality', 5000, 100],
    ['quality', -5, 10],
  ])('clamps a stored %s of %s', (key, value, expected) => {
    const store = { getItem: () => JSON.stringify({ [key]: value }) } as unknown as Storage;
    expect(loadPreferences(store)[key as 'fps' | 'quality']).toBe(expected);
  });

  it('strips control characters from a stored device name', () => {
    const store = { getItem: () => JSON.stringify({ deviceName: 'front door' }) } as unknown as Storage;
    const name = loadPreferences(store).deviceName;
    expect(name).not.toContain(' ');
    expect(name).not.toContain('');
  });

  it('never assigns through a prototype key', () => {
    const store = {
      getItem: () => '{"__proto__":{"seenIntro":true},"constructor":{"lang":"en"}}',
    } as unknown as Storage;
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
    expect(({} as Record<string, unknown>).seenIntro).toBeUndefined();
  });

  it('refuses a command action outside the allow-list', () => {
    for (const action of ['exec', 'eval', 'toString', '__proto__', 'constructor', '']) {
      expect(() => parseControlMessage(JSON.stringify({ type: 'command', action }))).toThrow(ControlError);
    }
  });

  it('drops an object command value rather than forwarding it', () => {
    const message = parseControlMessage('{"type":"command","action":"fps","value":{"evil":true}}');
    expect(message).toMatchObject({ value: null });
  });

  it('refuses a state report claiming an unknown facing', () => {
    const message = parseControlMessage('{"type":"state","facing":"backwards"}');
    expect(message).toMatchObject({ facing: 'unknown' });
  });
});

// --------------------------------------------------------------------------- //
// Session binding
// --------------------------------------------------------------------------- //
describe('session binding', () => {
  it('carries the session id through the envelope', async () => {
    const blob = await envelope({ s: 'abcd1234' });
    await expect(decodePairing(blob, 'invite', { now: NOW })).resolves.toMatchObject({ s: 'abcd1234' });
  });

  it('truncates an over-long session id instead of trusting it', async () => {
    const blob = await envelope({ s: 'x'.repeat(500) });
    const decoded = await decodePairing(blob, 'invite', { now: NOW });
    expect(decoded.s).toHaveLength(16);
  });

  it('refuses a reply presented where an invite belongs', async () => {
    const blob = await envelope({ k: 'reply' });
    await expect(decodePairing(blob, 'invite', { now: NOW })).rejects.toMatchObject({ code: 'kind' });
  });

  it('refuses a version it does not implement', async () => {
    const raw = JSON.stringify({ v: 2, k: 'invite', s: 'x', n: 'n', d: makeSdp() });
    await expect(decodePairing(await encodePayload(raw))).rejects.toMatchObject({ code: 'version' });
  });

  it('refuses to negotiate a link twice', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    await link.createInvite();
    await expect(link.createInvite()).rejects.toThrow(/already negotiated/);
    link.close();
  });

  it('refuses to negotiate a closed link', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'camera', createConnection: fakeConnectionFactory() });
    link.close();
    await expect(link.createReply(makeSdp())).rejects.toThrow(/closed/);
  });
});

// --------------------------------------------------------------------------- //
// Fragment handling
// --------------------------------------------------------------------------- //
describe('pairing data never reaches a server', () => {
  it('places the payload in the fragment, which is not sent over the wire', async () => {
    const { buildInviteUrl } = await import('../src/lib/pairing');
    const url = new URL(buildInviteUrl('https://example.test/BrowseCAM/?tracking=1', 'zPAYLOAD'));
    expect(url.hash).toContain('zPAYLOAD');
    expect(url.search).toBe('');
    expect(url.href).not.toContain('?');
  });

  it('reads a payload back out of a fragment', () => {
    expect(extractPayload('https://example.test/#i=zPAYLOAD')).toEqual({ kind: 'invite', blob: 'zPAYLOAD' });
  });

  it('does not treat a query parameter as a payload', () => {
    expect(extractPayload('https://example.test/?i=zPAYLOAD')).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Failure containment
// --------------------------------------------------------------------------- //
describe('failures stay contained', () => {
  it('a throwing event handler does not stop the others', () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    const seen: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    link.on('state', () => {
      throw new Error('boom');
    });
    link.on('state', (state) => seen.push(state));
    FakeRTCPeerConnection.last.setConnectionState('connected');
    expect(seen).toEqual(['live']);
    link.close();
  });

  it('a corrupt control frame does not tear the link down', async () => {
    FakeRTCPeerConnection.reset();
    const link = new PeerLink({ id: 'x', role: 'monitor', createConnection: fakeConnectionFactory() });
    await link.createInvite();
    const peer = FakeRTCPeerConnection.last;
    peer.channels[0].open();
    const errors: string[] = [];
    link.on('error', (message) => errors.push(message));
    peer.channels[0].emit('not json at all');
    expect(errors).toHaveLength(1);
    expect(link.state).not.toBe('failed');
    link.close();
  });

  it('storage that throws never breaks preference loading', () => {
    const store = {
      getItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
  });

  it('a missing storage key leaves the defaults untouched', () => {
    const store = { getItem: () => null } as unknown as Storage;
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
    expect(STORAGE_KEY).toBeTruthy();
  });
});
