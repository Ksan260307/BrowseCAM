/**
 * Line-level delta coding for session descriptions.
 *
 * The reply is the single hardest thing to move between devices: it has to
 * travel phone -> PC, and the PC's webcam is the worst camera in the room.
 *
 * The saving grace is that both devices already hold the *offer*. An answer
 * repeats most of the offer verbatim -- the codec list, rtpmap, fmtp and
 * extmap lines are identical -- and only the ICE credentials, the DTLS
 * fingerprint and the candidates actually differ. Encoding the answer as a
 * diff against the offer therefore removes most of the payload, which shrinks
 * the QR code by several versions and makes it scannable at arm's length.
 *
 * The format is deliberately dumb: it knows nothing about SDP semantics, so a
 * browser that emits an unexpected line shape still round-trips correctly.
 */

export const DELTA_VERSION = 1;

/** Refuse to reconstruct anything larger than a plausible description. */
export const MAX_DELTA_LINES = 512;
export const MAX_LINE_LENGTH = 4096;

export class DeltaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeltaError';
  }
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|\n/).filter((line) => line.length > 0);
}

/**
 * Encode `target` as a diff against `base`.
 *
 * Runs of consecutive shared lines collapse into a single `@start:count`
 * token, which is where most of the saving comes from: an answer typically
 * copies twenty-odd codec lines straight through.
 */
export function encodeDelta(base: string, target: string): string {
  const baseLines = splitLines(base);
  const targetLines = splitLines(target);

  // First occurrence wins: duplicates are rare and the index only has to be
  // valid, not unique.
  const index = new Map<string, number>();
  baseLines.forEach((line, position) => {
    if (!index.has(line)) index.set(line, position);
  });

  const tokens: string[] = [];
  let runStart = -1;
  let runLength = 0;

  const flushRun = () => {
    if (runLength === 0) return;
    tokens.push(runLength === 1 ? `@${runStart.toString(36)}` : `@${runStart.toString(36)}:${runLength.toString(36)}`);
    runStart = -1;
    runLength = 0;
  };

  for (const line of targetLines) {
    const position = index.get(line);
    if (position === undefined) {
      flushRun();
      tokens.push(`+${line}`);
      continue;
    }
    if (runLength > 0 && position === runStart + runLength) {
      runLength += 1;
    } else {
      flushRun();
      runStart = position;
      runLength = 1;
    }
  }
  flushRun();

  return tokens.join('\n');
}

/** Rebuild the original text from `base` and a delta produced above. */
export function applyDelta(base: string, delta: string): string {
  const baseLines = splitLines(base);
  const tokens = delta.split('\n');
  if (tokens.length > MAX_DELTA_LINES) {
    throw new DeltaError('delta has too many instructions');
  }

  const out: string[] = [];
  for (const token of tokens) {
    if (token.length === 0) continue;
    if (token.length > MAX_LINE_LENGTH) {
      throw new DeltaError('delta contains an implausibly long line');
    }

    if (token[0] === '+') {
      out.push(token.slice(1));
      continue;
    }
    if (token[0] !== '@') {
      throw new DeltaError(`unknown delta instruction "${token[0]}"`);
    }

    const [startRaw, countRaw] = token.slice(1).split(':');
    const start = Number.parseInt(startRaw, 36);
    const count = countRaw === undefined ? 1 : Number.parseInt(countRaw, 36);
    if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1) {
      throw new DeltaError('delta reference is malformed');
    }
    if (start + count > baseLines.length) {
      throw new DeltaError('delta references a line the base does not have');
    }
    if (out.length + count > MAX_DELTA_LINES) {
      throw new DeltaError('delta expands beyond the allowed size');
    }
    for (let offset = 0; offset < count; offset += 1) {
      out.push(baseLines[start + offset]);
    }
  }

  if (out.length === 0) {
    throw new DeltaError('delta produced an empty description');
  }
  return out.join('\r\n').concat('\r\n');
}

/** How much smaller the delta is than the raw text, as a fraction. */
export function deltaSaving(base: string, target: string): number {
  const encoded = encodeDelta(base, target);
  if (target.length === 0) return 0;
  return 1 - encoded.length / target.length;
}

/**
 * A short fingerprint of the text a delta was built against.
 *
 * Both devices must diff against byte-identical text. When they do not, the
 * reconstruction silently produces a plausible-looking but wrong description,
 * and the connection fails with nothing to explain it. Carrying the
 * fingerprint alongside the delta turns that into an immediate, clear failure.
 */
export function fingerprintBase(text: string): string {
  // FNV-1a, 32-bit: tiny, dependency-free, and more than enough to catch a
  // base that differs by a line.
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}
