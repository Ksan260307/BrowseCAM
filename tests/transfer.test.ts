/**
 * The phone -> PC return path: delta coding and multi-code transfer.
 *
 * This is the hardest hop in the whole app, so it gets its own suite: the
 * reply has to survive being cut up, shown as a cycle of QR codes, read back
 * out of order with repeats, and reassembled byte for byte.
 */

import { describe, expect, it } from 'vitest';

import {
  CHUNK_PREFIX,
  CHUNK_SIZE,
  ChunkCollector,
  ChunkError,
  MAX_CHUNKS,
  formatChunk,
  parseChunk,
  splitChunks,
} from '../src/lib/chunk';
import { DeltaError, applyDelta, deltaSaving, encodeDelta } from '../src/lib/delta';
import { decodePairing, encodePairing } from '../src/lib/pairing';
import { buildQrMatrix, decodeQrFromImageData, drawQrMatrix } from '../src/lib/qr';
import { minifySdp } from '../src/lib/sdp';
import { hostileStrings, makeRandom, nonStrings, randomString } from './fixtures';
import { makeSdp } from './helpers';

const OFFER = makeSdp({ ufrag: 'oFFr' });
const ANSWER = makeSdp({
  ufrag: 'aNSw',
  candidates: [
    'a=candidate:9 1 udp 2113937151 11111111-2222-3333-4444-555555555555.local 60000 typ host',
  ],
});

// --------------------------------------------------------------------------- //
// Delta coding
// --------------------------------------------------------------------------- //
describe('encodeDelta / applyDelta', () => {
  it('round-trips an answer against its offer', () => {
    const delta = encodeDelta(minifySdp(OFFER), minifySdp(ANSWER));
    expect(applyDelta(minifySdp(OFFER), delta).trim()).toBe(minifySdp(ANSWER).trim());
  });

  it('round-trips identical texts', () => {
    const lines = OFFER.split(/\r\n|\n/).filter((line) => line.length > 0);
    expect(applyDelta(OFFER, encodeDelta(OFFER, OFFER)).trim()).toBe(lines.join('\r\n'));
  });

  it('collapses a run of shared lines into one instruction', () => {
    const base = ['a', 'b', 'c', 'd', 'e'].join('\n');
    expect(encodeDelta(base, base)).toBe('@0:5');
  });

  it('emits a literal for a line the base lacks', () => {
    const delta = encodeDelta('a\nb', 'a\nZ\nb');
    expect(delta.split('\n')).toEqual(['@0', '+Z', '@1']);
  });

  it('handles a target with nothing in common with the base', () => {
    const delta = encodeDelta('a\nb\nc', 'x\ny\nz');
    expect(applyDelta('a\nb\nc', delta).trim()).toBe('x\r\ny\r\nz');
  });

  it('reorders lines correctly', () => {
    const base = 'one\ntwo\nthree';
    expect(applyDelta(base, encodeDelta(base, 'three\none\ntwo')).trim()).toBe('three\r\none\r\ntwo');
  });

  it('repeats a base line as many times as the target does', () => {
    const base = 'x\ny';
    expect(applyDelta(base, encodeDelta(base, 'x\nx\nx')).trim()).toBe('x\r\nx\r\nx');
  });

  it('ignores blank lines on both sides', () => {
    expect(applyDelta('a\n\n\nb', encodeDelta('a\n\n\nb', 'a\n\nb')).trim()).toBe('a\r\nb');
  });

  it('treats CRLF and LF alike', () => {
    expect(applyDelta('a\r\nb', encodeDelta('a\r\nb', 'a\nb')).trim()).toBe('a\r\nb');
  });

  it('saves a meaningful fraction on a realistic pair', () => {
    expect(deltaSaving(minifySdp(OFFER), minifySdp(ANSWER))).toBeGreaterThan(0.5);
  });

  it('reports no saving for an empty target', () => {
    expect(deltaSaving(OFFER, '')).toBe(0);
  });

  it.each([
    ['an unknown instruction', '?nonsense'],
    ['a non-numeric reference', '@zz:'],
    ['a negative reference', '@-1'],
    ['a zero-length run', '@0:0'],
  ])('rejects %s', (_label, delta) => {
    expect(() => applyDelta('a\nb\nc', delta)).toThrow(DeltaError);
  });

  it('rejects a reference past the end of the base', () => {
    expect(() => applyDelta('a\nb', '@5')).toThrow(/does not have/);
  });

  it('rejects a run that overruns the base', () => {
    expect(() => applyDelta('a\nb', '@1:5')).toThrow(/does not have/);
  });

  it('rejects a delta that would expand without bound', () => {
    const base = Array.from({ length: 100 }, (_, index) => `line${index}`).join('\n');
    // Counts are base36, so "2s" means 100 lines; ten of those overrun the cap.
    const delta = Array.from({ length: 10 }, () => '@0:2s').join('\n');
    expect(() => applyDelta(base, delta)).toThrow(/expands beyond/);
  });

  it('rejects an empty delta', () => {
    expect(() => applyDelta('a\nb', '')).toThrow(DeltaError);
  });

  it('rejects an implausibly long literal', () => {
    expect(() => applyDelta('a', `+${'x'.repeat(5000)}`)).toThrow(DeltaError);
  });

  it.each(hostileStrings())('never mis-applies $label as a delta', ({ value }) => {
    try {
      const result = applyDelta('a\nb\nc', value);
      expect(typeof result).toBe('string');
    } catch (error) {
      expect(error).toBeInstanceOf(DeltaError);
    }
  });

  it.each([1, 2, 3, 5, 8])('round-trips random line sets (seed %i)', (seed) => {
    const random = makeRandom(seed);
    for (let round = 0; round < 20; round += 1) {
      // Bracketed so a generated leading space cannot confuse the comparison.
      const line = () => `L${randomString(random, 10, 'ascii').trim()}L`;
      const baseLines = Array.from({ length: 12 }, line);
      const base = baseLines.join('\n');
      const target = Array.from({ length: 12 }, () =>
        random() > 0.5 ? baseLines[Math.floor(random() * 12)] : line(),
      ).join('\n');
      expect(applyDelta(base, encodeDelta(base, target))).toBe(`${target.replace(/\n/g, '\r\n')}\r\n`);
    }
  });
});

// --------------------------------------------------------------------------- //
// Pairing with a delta
// --------------------------------------------------------------------------- //
describe('pairing over a delta', () => {
  it('sends the reply as a diff and reconstructs it exactly', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER }, { base: OFFER });
    const decoded = await decodePairing(blob, 'reply', { base: OFFER });
    expect(decoded.d?.trim()).toBe(minifySdp(ANSWER).trim());
  });

  it('produces a smaller code than sending the whole description', async () => {
    const full = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER });
    const diffed = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER }, { base: OFFER });
    expect(diffed.length).toBeLessThan(full.length);
  });

  it('still verifies the reconstructed description is local-only', async () => {
    const hostile = makeSdp({ candidates: ['a=candidate:1 1 udp 1 8.8.8.8 5000 typ host'] });
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: hostile }, { base: OFFER });
    await expect(decodePairing(blob, 'reply', { base: OFFER })).rejects.toMatchObject({ code: 'not-local' });
  });

  it('refuses a diffed code when the base is missing', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER }, { base: OFFER });
    await expect(decodePairing(blob, 'reply')).rejects.toThrow(/original offer/);
  });

  it('refuses a diffed code applied to the wrong base', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER }, { base: OFFER });
    await expect(decodePairing(blob, 'reply', { base: 'v=0\r\nm=video 9 x\r\n' })).rejects.toBeTruthy();
  });

  it('falls back to the full description when no base is given', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: ANSWER });
    const decoded = await decodePairing(blob, 'reply');
    expect(decoded.d?.trim()).toBe(minifySdp(ANSWER).trim());
  });

  it('still accepts the legacy full-description form', async () => {
    const blob = await encodePairing({ v: 1, k: 'invite', s: 'x', n: 'PC', d: OFFER });
    await expect(decodePairing(blob, 'invite', { base: OFFER })).resolves.toMatchObject({ s: 'x' });
  });
});

// --------------------------------------------------------------------------- //
// Chunking
// --------------------------------------------------------------------------- //
describe('splitChunks', () => {
  it('leaves a short payload as a single bare piece', () => {
    expect(splitChunks('short', 'id1')).toEqual(['short']);
  });

  it('splits a long payload into headed pieces', () => {
    const payload = 'x'.repeat(CHUNK_SIZE * 3);
    const pieces = splitChunks(payload, 'id1');
    expect(pieces).toHaveLength(3);
    for (const piece of pieces) expect(piece.startsWith(`${CHUNK_PREFIX}|`)).toBe(true);
  });

  it('covers the payload exactly once', () => {
    const payload = Array.from({ length: 900 }, (_, index) => String(index % 10)).join('');
    const joined = splitChunks(payload, 'id1')
      .map((piece) => parseChunk(piece)!.data)
      .join('');
    expect(joined).toBe(payload);
  });

  it('numbers the pieces in order', () => {
    const pieces = splitChunks('y'.repeat(CHUNK_SIZE * 4), 'id1');
    expect(pieces.map((piece) => parseChunk(piece)!.index)).toEqual([0, 1, 2, 3]);
    expect(pieces.every((piece) => parseChunk(piece)!.total === 4)).toBe(true);
  });

  it('honours a custom piece size', () => {
    expect(splitChunks('z'.repeat(100), 'id1', 25)).toHaveLength(4);
  });

  it('refuses a payload needing more pieces than the format allows', () => {
    expect(() => splitChunks('a'.repeat(CHUNK_SIZE * (MAX_CHUNKS + 2)), 'id1')).toThrow(ChunkError);
  });

  it('keeps each piece small enough for a coarse QR code', () => {
    const pieces = splitChunks('q'.repeat(1200), 'id1');
    for (const piece of pieces) {
      expect(buildQrMatrix(piece).size).toBeLessThanOrEqual(65);
    }
  });
});

describe('parseChunk', () => {
  it('round-trips a formatted chunk', () => {
    const chunk = { id: 'abc', index: 2, total: 5, data: 'payload' };
    expect(parseChunk(formatChunk(chunk))).toEqual(chunk);
  });

  it('keeps separators that appear inside the data', () => {
    const chunk = { id: 'abc', index: 0, total: 1, data: 'a|b|c' };
    expect(parseChunk(formatChunk(chunk))?.data).toBe('a|b|c');
  });

  it.each(nonStrings())('returns null for a $label input', ({ value }) => {
    expect(parseChunk(value as string)).toBeNull();
  });

  it.each([
    ['no prefix', 'plain text'],
    ['a URL', 'https://example.test/#i=zABC'],
    ['too few fields', 'BC1|id|0'],
    ['a non-numeric index', 'BC1|id|x|2|data'],
    ['an index past the total', 'BC1|id|5|2|data'],
    ['a zero total', 'BC1|id|0|0|data'],
    ['too many pieces', 'BC1|id|0|999|data'],
    ['an empty id', 'BC1||0|1|data'],
    ['an over-long id', `BC1|${'i'.repeat(40)}|0|1|data`],
    ['no data', 'BC1|id|0|1|'],
  ])('returns null for %s', (_label, text) => {
    expect(parseChunk(text)).toBeNull();
  });
});

describe('ChunkCollector', () => {
  const payload = 'p'.repeat(CHUNK_SIZE * 3 + 40);

  it('passes a non-chunk scan straight through', () => {
    expect(new ChunkCollector().accept('https://example.test/#i=zABC')).toBe('https://example.test/#i=zABC');
  });

  it('assembles pieces arriving in order', () => {
    const collector = new ChunkCollector();
    const pieces = splitChunks(payload, 'r1');
    const results = pieces.map((piece) => collector.accept(piece));
    expect(results.slice(0, -1).every((value) => value === null)).toBe(true);
    expect(results.at(-1)).toBe(payload);
  });

  it('assembles pieces arriving out of order', () => {
    const collector = new ChunkCollector();
    const pieces = splitChunks(payload, 'r1');
    const shuffled = [pieces[2], pieces[0], pieces[3], pieces[1]];
    let assembled: string | null = null;
    for (const piece of shuffled) assembled = collector.accept(piece) ?? assembled;
    expect(assembled).toBe(payload);
  });

  it('tolerates the same piece being read many times', () => {
    const collector = new ChunkCollector();
    const pieces = splitChunks(payload, 'r1');
    for (let repeat = 0; repeat < 5; repeat += 1) collector.accept(pieces[0]);
    expect(collector.progress).toEqual({ received: 1, total: 4 });
    let assembled: string | null = null;
    for (const piece of pieces) assembled = collector.accept(piece) ?? assembled;
    expect(assembled).toBe(payload);
  });

  it('reports progress as pieces arrive', () => {
    const collector = new ChunkCollector();
    const pieces = splitChunks(payload, 'r1');
    expect(collector.progress).toEqual({ received: 0, total: 0 });
    collector.accept(pieces[0]);
    expect(collector.progress).toEqual({ received: 1, total: 4 });
    collector.accept(pieces[1]);
    expect(collector.progress).toEqual({ received: 2, total: 4 });
  });

  it('starts over when pieces from another transfer appear', () => {
    const collector = new ChunkCollector();
    collector.accept(splitChunks(payload, 'r1')[0]);
    const second = splitChunks(payload, 'r2');
    collector.accept(second[0]);
    expect(collector.progress).toEqual({ received: 1, total: 4 });
    let assembled: string | null = null;
    for (const piece of second) assembled = collector.accept(piece) ?? assembled;
    expect(assembled).toBe(payload);
  });

  it('clears itself after a successful assembly', () => {
    const collector = new ChunkCollector();
    for (const piece of splitChunks(payload, 'r1')) collector.accept(piece);
    expect(collector.progress).toEqual({ received: 0, total: 0 });
  });

  it('can be reset mid-transfer', () => {
    const collector = new ChunkCollector();
    collector.accept(splitChunks(payload, 'r1')[0]);
    collector.reset();
    expect(collector.progress).toEqual({ received: 0, total: 0 });
  });

  it('never returns a partial payload', () => {
    const collector = new ChunkCollector();
    const pieces = splitChunks(payload, 'r1');
    for (const piece of pieces.slice(0, 3)) {
      expect(collector.accept(piece)).toBeNull();
    }
  });
});

// --------------------------------------------------------------------------- //
// The whole return path
// --------------------------------------------------------------------------- //
describe('reply transfer end to end', () => {
  /** Render a piece to a canvas and read it back, as the webcam would. */
  function throughCamera(text: string): string | null {
    const matrix = buildQrMatrix(text);
    const quiet = 4;
    const scale = 5;
    const total = (matrix.size + quiet * 2) * scale;
    const data = new Uint8ClampedArray(total * total * 4).fill(255);
    for (let row = 0; row < matrix.size; row += 1) {
      for (let col = 0; col < matrix.size; col += 1) {
        if (!matrix.modules[row * matrix.size + col]) continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            const offset = (((row + quiet) * scale + dy) * total + (col + quiet) * scale + dx) * 4;
            data[offset] = 0;
            data[offset + 1] = 0;
            data[offset + 2] = 0;
          }
        }
      }
    }
    return decodeQrFromImageData(data, total, total)?.text ?? null;
  }

  it('survives being cut up, rendered, scanned and reassembled', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'sess', n: '玄関', d: ANSWER }, { base: OFFER });
    const collector = new ChunkCollector();
    let assembled: string | null = null;
    for (const piece of splitChunks(blob, 'r1')) {
      const scanned = throughCamera(piece);
      expect(scanned, 'every piece must be readable').not.toBeNull();
      assembled = collector.accept(scanned!) ?? assembled;
    }
    expect(assembled).toBe(blob);

    const decoded = await decodePairing(assembled!, 'reply', { base: OFFER });
    expect(decoded.d?.trim()).toBe(minifySdp(ANSWER).trim());
  });

  it('each rendered piece is coarser than the single code would be', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'sess', n: '玄関', d: ANSWER }, { base: OFFER });
    const single = buildQrMatrix(blob).size;
    for (const piece of splitChunks(blob, 'r1')) {
      expect(buildQrMatrix(piece).size).toBeLessThanOrEqual(single);
    }
  });

  it('draws every piece without overflowing the canvas', async () => {
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'sess', n: 'C', d: ANSWER }, { base: OFFER });
    for (const piece of splitChunks(blob, 'r1')) {
      const canvas = document.createElement('canvas');
      expect(() => drawQrMatrix(canvas, buildQrMatrix(piece), 420)).not.toThrow();
      expect(canvas.width).toBeGreaterThan(0);
      expect(canvas.width).toBe(canvas.height);
    }
  });
});
