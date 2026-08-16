import { describe, expect, it, vi } from 'vitest';

import {
  CodecError,
  PREFIX_DEFLATE,
  PREFIX_PLAIN,
  base64UrlToBytes,
  bytesToBase64Url,
  decodePayload,
  encodePayload,
  payloadWeight,
} from '../src/lib/codec';
import { makeSdp } from './helpers';

describe('base64url', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63]);
    expect(Array.from(base64UrlToBytes(bytesToBase64Url(bytes)))).toEqual(Array.from(bytes));
  });

  it('produces URL-safe output with no padding', () => {
    const encoded = bytesToBase64Url(new Uint8Array([255, 254, 253, 252, 251]));
    expect(encoded).not.toMatch(/[+/=]/);
  });

  it('handles an empty buffer', () => {
    expect(bytesToBase64Url(new Uint8Array())).toBe('');
  });

  it('handles a payload larger than one chunk', () => {
    const bytes = new Uint8Array(70000).map((_, index) => index % 256);
    expect(base64UrlToBytes(bytesToBase64Url(bytes)).length).toBe(bytes.length);
  });

  it('rejects input that is not base64', () => {
    expect(() => base64UrlToBytes('***not base64***')).toThrow(CodecError);
  });
});

describe('encodePayload / decodePayload', () => {
  it('round-trips text', async () => {
    const text = JSON.stringify({ hello: 'world', sdp: makeSdp() });
    expect(await decodePayload(await encodePayload(text))).toBe(text);
  });

  it('round-trips non-ASCII text', async () => {
    const text = '玄関カメラ — 日本語テスト';
    expect(await decodePayload(await encodePayload(text))).toBe(text);
  });

  it('compresses a realistic SDP substantially', async () => {
    const sdp = makeSdp();
    const encoded = await encodePayload(sdp);
    expect(encoded[0]).toBe(PREFIX_DEFLATE);
    expect(encoded.length).toBeLessThan(sdp.length);
  });

  it('keeps tiny payloads uncompressed rather than growing them', async () => {
    const encoded = await encodePayload('hi');
    expect(encoded[0]).toBe(PREFIX_PLAIN);
    expect(await decodePayload(encoded)).toBe('hi');
  });

  it('falls back to plain encoding when compression is unavailable', async () => {
    const original = globalThis.CompressionStream;
    // @ts-expect-error deliberately removing the global for this test
    delete globalThis.CompressionStream;
    try {
      const encoded = await encodePayload(makeSdp());
      expect(encoded[0]).toBe(PREFIX_PLAIN);
      expect(await decodePayload(encoded)).toBe(makeSdp());
    } finally {
      globalThis.CompressionStream = original;
    }
  });

  it('reports when a deflated code cannot be read', async () => {
    const encoded = await encodePayload(makeSdp());
    const original = globalThis.DecompressionStream;
    // @ts-expect-error deliberately removing the global for this test
    delete globalThis.DecompressionStream;
    try {
      await expect(decodePayload(encoded)).rejects.toThrow(/cannot decompress/);
    } finally {
      globalThis.DecompressionStream = original;
    }
  });

  it('falls back when the compressor itself throws', async () => {
    const spy = vi.spyOn(globalThis, 'CompressionStream').mockImplementation(() => {
      throw new Error('nope');
    });
    const encoded = await encodePayload(makeSdp());
    expect(encoded[0]).toBe(PREFIX_PLAIN);
    spy.mockRestore();
  });

  it.each([
    ['empty', ''],
    ['one character', 'z'],
    ['unknown prefix', 'xAAAA'],
    ['corrupt body', `${PREFIX_DEFLATE}AAAAAAAA`],
  ])('rejects a %s payload', async (_label, blob) => {
    await expect(decodePayload(blob)).rejects.toThrow(CodecError);
  });

  it('tolerates surrounding whitespace', async () => {
    const encoded = await encodePayload('padded');
    expect(await decodePayload(`  ${encoded}\n`)).toBe('padded');
  });
});

describe('payloadWeight', () => {
  it('grades by length', () => {
    expect(payloadWeight('a'.repeat(400))).toBe('light');
    expect(payloadWeight('a'.repeat(1000))).toBe('medium');
    // A real Chrome offer compresses to roughly this size.
    expect(payloadWeight('a'.repeat(1550))).toBe('heavy');
  });
});
