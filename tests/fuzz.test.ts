/**
 * Fuzz coverage for every parser that touches untrusted input.
 *
 * The contract under test is uniform: a parser either returns a well-formed
 * result or throws its own declared error type. It must never throw something
 * unexpected, never hang, and never return a half-built object.
 */

import { describe, expect, it } from 'vitest';

import { CodecError, base64UrlToBytes, decodePayload, encodePayload } from '../src/lib/codec';
import { ControlError, parseControlMessage } from '../src/lib/control';
import { PairingError, decodePairing, extractPayload } from '../src/lib/pairing';
import { isPrivateAddress, minifySdp, parseCandidates, verifyLocalOnly } from '../src/lib/sdp';
import { DEFAULT_PREFERENCES, STORAGE_KEY, loadPreferences } from '../src/lib/storage';
import { clampFps, clampQuality, qualityToBitrate, resolutionById } from '../src/lib/capture';
import {
  hostileStrings,
  makeRandom,
  nastyNumbers,
  nonStrings,
  randomBase64Url,
  randomString,
} from './fixtures';

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];

class MemoryStore implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

// --------------------------------------------------------------------------- //
// decodePayload
// --------------------------------------------------------------------------- //
describe('decodePayload fuzz', () => {
  it.each(hostileStrings())('rejects or decodes $label without an unexpected throw', async ({ value }) => {
    await expect(decodePayload(value).catch((error) => Promise.reject(error))).rejects.toBeInstanceOf(CodecError);
  });

  it.each(SEEDS)('never turns a random deflate body into a usable code (seed %i)', async (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 40; round += 1) {
      const blob = 'z' + randomBase64Url(random, 1 + round);
      let decoded: string;
      try {
        decoded = await decodePayload(blob);
      } catch (error) {
        expect(error).toBeInstanceOf(CodecError);
        continue;
      }
      // A short random byte string is occasionally a valid deflate stream --
      // a stored block decodes to a byte or two. The codec is right to decode
      // it; what matters is that the pairing layer still refuses the result.
      expect(typeof decoded).toBe('string');
      await expect(decodePairing(blob)).rejects.toBeInstanceOf(PairingError);
    }
  });

  it('refuses a well-formed blob that is not a pairing envelope', async () => {
    // Deterministic counterpart to the fuzz loop above: this body decodes
    // cleanly on every platform, so the "decoded but rejected" path is
    // covered regardless of how a given zlib treats random bytes.
    const blob = await encodePayload('perfectly valid text, not an envelope');
    await expect(decodePayload(blob)).resolves.toBe('perfectly valid text, not an envelope');
    await expect(decodePairing(blob)).rejects.toBeInstanceOf(PairingError);
  });

  it.each(SEEDS)('either decodes or throws CodecError on random text (seed %i)', async (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 30; round += 1) {
      const blob = randomString(random, 8 + round, 'ascii');
      try {
        expect(typeof (await decodePayload(blob))).toBe('string');
      } catch (error) {
        expect(error).toBeInstanceOf(CodecError);
      }
    }
  });

  it.each(SEEDS)('round-trips random text unchanged (seed %i)', async (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 12; round += 1) {
      const text = randomString(random, 20 + round * 40, round % 2 ? 'unicode' : 'ascii');
      expect(await decodePayload(await encodePayload(text))).toBe(text);
    }
  });
});

// --------------------------------------------------------------------------- //
// base64UrlToBytes
// --------------------------------------------------------------------------- //
describe('base64UrlToBytes fuzz', () => {
  it.each(SEEDS)('accepts only the base64url alphabet (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 40; round += 1) {
      const clean = randomBase64Url(random, 1 + round);
      expect(() => base64UrlToBytes(clean)).not.toThrow();
      expect(() => base64UrlToBytes(`${clean}!`)).toThrow(CodecError);
      // One character over a group boundary is not a representable length.
      expect(() => base64UrlToBytes(`${clean}A`)).toThrow(CodecError);
    }
  });
});

// --------------------------------------------------------------------------- //
// parseControlMessage
// --------------------------------------------------------------------------- //
describe('parseControlMessage fuzz', () => {
  it.each(hostileStrings())('rejects $label', ({ value }) => {
    expect(() => parseControlMessage(value)).toThrow(ControlError);
  });

  it.each(nonStrings())('rejects a $label input', ({ value }) => {
    expect(() => parseControlMessage(value)).toThrow(ControlError);
  });

  it.each(SEEDS)('rejects random JSON-ish text (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 50; round += 1) {
      const text = randomString(random, 5 + round, 'json');
      let threw = false;
      let result: unknown;
      try {
        result = parseControlMessage(text);
      } catch (error) {
        threw = true;
        expect(error).toBeInstanceOf(ControlError);
      }
      // Anything that parses must be a known, tagged message.
      if (!threw) {
        expect(['hello', 'state', 'command', 'ping', 'pong']).toContain((result as { type: string }).type);
      }
    }
  });

  it.each(nastyNumbers())('clamps a $label frame rate in a state report', ({ value }) => {
    const message = parseControlMessage(JSON.stringify({ type: 'state', frameRate: value }));
    expect(message).toMatchObject({ type: 'state' });
    const { frameRate } = message as { frameRate: number };
    expect(Number.isFinite(frameRate)).toBe(true);
    expect(frameRate).toBeGreaterThanOrEqual(0);
    expect(frameRate).toBeLessThanOrEqual(120);
  });

  it.each(nastyNumbers())('clamps a $label width in a state report', ({ value }) => {
    const message = parseControlMessage(JSON.stringify({ type: 'state', width: value })) as { width: number };
    expect(message.width).toBeGreaterThanOrEqual(0);
    expect(message.width).toBeLessThanOrEqual(8192);
  });

  it('never lets a prototype key through', () => {
    const message = parseControlMessage('{"type":"hello","name":"x","__proto__":{"polluted":true}}');
    expect(message).toMatchObject({ type: 'hello' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores a constructor key', () => {
    expect(() => parseControlMessage('{"type":"ping","t":1,"constructor":{"x":1}}')).not.toThrow();
  });
});

// --------------------------------------------------------------------------- //
// decodePairing
// --------------------------------------------------------------------------- //
describe('decodePairing fuzz', () => {
  it.each(hostileStrings())('rejects $label', async ({ value }) => {
    await expect(decodePairing(value)).rejects.toBeInstanceOf(PairingError);
  });

  it.each(SEEDS)('rejects random blobs (seed %i)', async (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 25; round += 1) {
      const blob = 'z' + randomBase64Url(random, 3 + round);
      await expect(decodePairing(blob)).rejects.toBeInstanceOf(PairingError);
    }
  });

  it.each(SEEDS)('rejects arbitrary JSON envelopes (seed %i)', async (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 15; round += 1) {
      const envelope = JSON.stringify({
        v: Math.floor(random() * 5),
        k: randomString(random, 6, 'ascii'),
        s: randomString(random, 8, 'ascii'),
        n: randomString(random, 10, 'unicode'),
        d: randomString(random, 60, 'ascii'),
      });
      await expect(decodePairing(await encodePayload(envelope))).rejects.toBeInstanceOf(PairingError);
    }
  });
});

// --------------------------------------------------------------------------- //
// extractPayload
// --------------------------------------------------------------------------- //
describe('extractPayload fuzz', () => {
  it.each(nonStrings())('returns null for a $label input', ({ value }) => {
    expect(extractPayload(value as string)).toBeNull();
  });

  it.each(SEEDS)('always returns null or a well-formed payload (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 60; round += 1) {
      const input = randomString(random, 1 + round, round % 3 === 0 ? 'base64url' : 'ascii');
      const result = extractPayload(input);
      if (result === null) continue;
      expect(['invite', 'reply']).toContain(result.kind);
      expect(typeof result.blob).toBe('string');
      expect(result.blob.length).toBeGreaterThan(0);
    }
  });
});

// --------------------------------------------------------------------------- //
// SDP helpers
// --------------------------------------------------------------------------- //
describe('SDP fuzz', () => {
  it.each(hostileStrings())('verifyLocalOnly refuses $label', ({ value }) => {
    const verdict = verifyLocalOnly(value);
    expect(verdict.ok).toBe(false);
    expect(typeof verdict.reason).toBe('string');
  });

  it.each(SEEDS)('parseCandidates never throws on random text (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 40; round += 1) {
      const text = `a=candidate:${randomString(random, 10 + round, 'ascii')}`;
      const candidates = parseCandidates(text);
      for (const candidate of candidates) {
        expect(typeof candidate.address).toBe('string');
        expect(typeof candidate.type).toBe('string');
        expect(typeof candidate.isPrivate).toBe('boolean');
      }
    }
  });

  it.each(SEEDS)('isPrivateAddress never throws (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 60; round += 1) {
      const address = randomString(random, 1 + (round % 40), round % 2 ? 'ascii' : 'unicode');
      expect(typeof isPrivateAddress(address)).toBe('boolean');
    }
  });

  it('bounds the candidate list rather than parsing forever', () => {
    const line = 'a=candidate:1 1 udp 1 192.168.1.1 5000 typ host';
    const sdp = ['v=0', 'm=video 9 x', ...Array.from({ length: 500 }, () => line)].join('\r\n');
    expect(parseCandidates(sdp).length).toBeLessThanOrEqual(64);
  });

  it('refuses an implausibly large description', () => {
    const huge = `v=0\r\nm=video 9 x\r\n${'a=x\r\n'.repeat(20000)}`;
    expect(verifyLocalOnly(huge).reason).toBe('too-large');
    expect(() => minifySdp(huge)).toThrow();
  });
});

// --------------------------------------------------------------------------- //
// Preferences
// --------------------------------------------------------------------------- //
describe('loadPreferences fuzz', () => {
  it.each(hostileStrings())('falls back to defaults for $label in storage', ({ value }) => {
    const store = new MemoryStore();
    store.setItem(STORAGE_KEY, value);
    expect(loadPreferences(store)).toEqual(DEFAULT_PREFERENCES);
  });

  it.each(SEEDS)('always returns a valid preference set (seed %i)', (seed) => {
    const random = makeRandom(seed);
    const store = new MemoryStore();
    for (let round = 0; round < 25; round += 1) {
      store.setItem(
        STORAGE_KEY,
        JSON.stringify({
          lang: randomString(random, 4, 'ascii'),
          theme: randomString(random, 6, 'ascii'),
          mode: randomString(random, 5, 'ascii'),
          fps: random() * 1000 - 500,
          quality: random() * 1000 - 500,
          resolution: randomString(random, 4, 'ascii'),
          facing: randomString(random, 6, 'ascii'),
          mirror: random() > 0.5 ? 'yes' : 1,
          analysis: randomString(random, 5, 'ascii'),
          seenIntro: random(),
          deviceName: randomString(random, 60, 'unicode'),
        }),
      );
      const prefs = loadPreferences(store);
      expect(['ja', 'en']).toContain(prefs.lang);
      expect(['ocean', 'forest', 'sunset', 'violet', 'mono']).toContain(prefs.theme);
      expect(['light', 'dark', 'system']).toContain(prefs.mode);
      expect(['off', 'motion']).toContain(prefs.analysis);
      expect(['user', 'environment']).toContain(prefs.facing);
      expect(prefs.fps).toBe(clampFps(prefs.fps));
      expect(prefs.quality).toBe(clampQuality(prefs.quality));
      expect(resolutionById(prefs.resolution).id).toBe(prefs.resolution);
      expect(typeof prefs.mirror).toBe('boolean');
      expect(typeof prefs.seenIntro).toBe('boolean');
      expect(prefs.deviceName.length).toBeLessThanOrEqual(32);
    }
  });

  it('ignores a prototype-polluting payload', () => {
    const store = new MemoryStore();
    store.setItem(STORAGE_KEY, '{"__proto__":{"polluted":true},"lang":"en"}');
    const prefs = loadPreferences(store);
    expect(prefs.lang).toBe('en');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

// --------------------------------------------------------------------------- //
// Numeric helpers
// --------------------------------------------------------------------------- //
describe('numeric helper fuzz', () => {
  it.each(nastyNumbers())('clampFps keeps a $label input in range', ({ value }) => {
    const result = clampFps(value);
    expect(Number.isInteger(result)).toBe(true);
    expect(result).toBeGreaterThanOrEqual(1);
    expect(result).toBeLessThanOrEqual(30);
  });

  it.each(nastyNumbers())('clampQuality keeps a $label input in range', ({ value }) => {
    const result = clampQuality(value);
    expect(Number.isInteger(result)).toBe(true);
    expect(result).toBeGreaterThanOrEqual(10);
    expect(result).toBeLessThanOrEqual(100);
  });

  it.each(nastyNumbers())('qualityToBitrate stays finite for a $label quality', ({ value }) => {
    const result = qualityToBitrate(value, 'hd');
    expect(Number.isFinite(result)).toBe(true);
    expect(result).toBeGreaterThan(0);
  });

  it.each(SEEDS)('clamps are idempotent (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 50; round += 1) {
      const value = random() * 200 - 50;
      expect(clampFps(clampFps(value))).toBe(clampFps(value));
      expect(clampQuality(clampQuality(value))).toBe(clampQuality(value));
    }
  });
});
