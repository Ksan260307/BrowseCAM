import { describe, expect, it } from 'vitest';

import {
  FrameDecodeError,
  HEADER_SIZE,
  MAGIC,
  decodeFrame,
  encodeFrame,
  frameToBlob,
} from '../src/lib/protocol';
import { JPEG_BYTES, toArrayBuffer } from './helpers';

describe('binary frame codec', () => {
  it('round-trips a frame', () => {
    const frame = decodeFrame(encodeFrame('abc123', JPEG_BYTES));
    expect(frame.peerId).toBe('abc123');
    expect(Array.from(frame.payload)).toEqual(Array.from(JPEG_BYTES));
  });

  it('writes the documented header layout', () => {
    const wire = encodeFrame('ab', JPEG_BYTES);
    expect(wire[0]).toBe(MAGIC);
    expect(wire[1]).toBe(1);
    expect(wire[2]).toBe(2);
    expect(new TextDecoder().decode(wire.subarray(HEADER_SIZE, HEADER_SIZE + 2))).toBe('ab');
  });

  it('keeps the overhead to the header plus the id', () => {
    const wire = encodeFrame('0123456789abcdef', JPEG_BYTES);
    expect(wire.length - JPEG_BYTES.length).toBe(HEADER_SIZE + 16);
  });

  it('accepts an ArrayBuffer as well as a view', () => {
    const wire = encodeFrame('x', JPEG_BYTES);
    expect(decodeFrame(toArrayBuffer(wire)).peerId).toBe('x');
  });

  it('rejects an over-long peer id', () => {
    expect(() => encodeFrame('x'.repeat(200), JPEG_BYTES)).toThrow(FrameDecodeError);
  });

  it.each([
    ['empty', new Uint8Array([])],
    ['header only', new Uint8Array([MAGIC])],
    ['wrong magic', new Uint8Array([0, 1, 0, 1, 2])],
    ['unknown version', new Uint8Array([MAGIC, 99, 0, 1, 2])],
    ['truncated id', new Uint8Array([MAGIC, 1, 40, 1, 2])],
    ['no payload', new Uint8Array([MAGIC, 1, 1, 65])],
  ])('rejects a %s frame', (_label, data) => {
    expect(() => decodeFrame(data)).toThrow(FrameDecodeError);
  });

  it('decodes an empty peer id', () => {
    const frame = decodeFrame(encodeFrame('', JPEG_BYTES));
    expect(frame.peerId).toBe('');
  });
});

describe('frameToBlob', () => {
  it('produces a JPEG blob of the right size', () => {
    const blob = frameToBlob(JPEG_BYTES);
    expect(blob.type).toBe('image/jpeg');
    expect(blob.size).toBe(JPEG_BYTES.length);
  });

  it('copies the payload so the socket buffer can be reused', () => {
    const wire = encodeFrame('id', JPEG_BYTES);
    const { payload } = decodeFrame(wire);
    const blob = frameToBlob(payload);
    wire.fill(0);
    expect(blob.size).toBe(JPEG_BYTES.length);
  });
});
