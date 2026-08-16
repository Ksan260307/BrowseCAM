/**
 * Split a pairing code across several small QR codes.
 *
 * A reply compresses to roughly a kilobyte, which needs a QR code around 105
 * modules across. Held at arm's length in front of a laptop webcam, those
 * modules land on barely more than one camera pixel each and the decode
 * fails -- which is exactly the "the PC never reads it" complaint.
 *
 * Cutting the payload into a few pieces and cycling through them turns one
 * hard read into several easy ones: each piece is a much coarser code, and the
 * scanner only has to catch each piece once across a couple of seconds.
 */

export const CHUNK_PREFIX = 'BC1';
export const CHUNK_SEPARATOR = '|';

/**
 * Characters per piece.
 *
 * Chosen so a piece stays inside a version-12 QR (65 modules) at error
 * correction level L -- coarse enough for a webcam, few enough pieces that the
 * cycle completes in about two seconds.
 */
export const CHUNK_SIZE = 260;

/** Refuse to assemble more pieces than any real payload needs. */
export const MAX_CHUNKS = 32;

export interface Chunk {
  id: string;
  index: number;
  total: number;
  data: string;
}

export class ChunkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkError';
  }
}

/** `BC1|id|index|total|data` — deliberately unlike a blob or a URL. */
export function formatChunk(chunk: Chunk): string {
  return [CHUNK_PREFIX, chunk.id, String(chunk.index), String(chunk.total), chunk.data].join(CHUNK_SEPARATOR);
}

export function parseChunk(text: string): Chunk | null {
  if (typeof text !== 'string' || !text.startsWith(`${CHUNK_PREFIX}${CHUNK_SEPARATOR}`)) return null;
  // Only split the header: the payload itself may contain anything.
  const parts = text.split(CHUNK_SEPARATOR);
  if (parts.length < 5) return null;
  const [, id, indexRaw, totalRaw] = parts;
  const data = parts.slice(4).join(CHUNK_SEPARATOR);

  const index = Number.parseInt(indexRaw, 10);
  const total = Number.parseInt(totalRaw, 10);
  if (!Number.isInteger(index) || !Number.isInteger(total)) return null;
  if (total < 1 || total > MAX_CHUNKS) return null;
  if (index < 0 || index >= total) return null;
  if (!id || id.length > 16) return null;
  if (!data) return null;

  return { id, index, total, data };
}

/**
 * Cut `payload` into displayable pieces.
 *
 * A payload that already fits is returned as a single piece with no header,
 * so short codes stay directly scannable and pasteable.
 */
export function splitChunks(payload: string, id: string, size = CHUNK_SIZE): string[] {
  if (payload.length <= size) return [payload];

  const total = Math.ceil(payload.length / size);
  if (total > MAX_CHUNKS) {
    throw new ChunkError('payload needs more pieces than the format allows');
  }
  const pieces: string[] = [];
  for (let index = 0; index < total; index += 1) {
    pieces.push(
      formatChunk({ id, index, total, data: payload.slice(index * size, (index + 1) * size) }),
    );
  }
  return pieces;
}

export interface CollectorProgress {
  received: number;
  total: number;
}

/**
 * Accumulates scanned pieces until the whole payload is present.
 *
 * Pieces may arrive in any order and repeat freely, which is what happens when
 * a camera reads the same frame several times.
 */
export class ChunkCollector {
  private id: string | null = null;
  private total = 0;
  private pieces = new Map<number, string>();

  /**
   * Feed one scan result.
   *
   * Returns the assembled payload once complete, or null while still waiting.
   * A scan that is not a chunk at all is passed straight back, so a plain
   * single-code payload needs no special handling by the caller.
   */
  accept(text: string): string | null {
    const chunk = parseChunk(text);
    if (!chunk) return text;

    // A piece from a different transfer means the user restarted; start over
    // rather than splicing two payloads together.
    if (this.id !== null && chunk.id !== this.id) this.reset();

    this.id = chunk.id;
    this.total = chunk.total;
    this.pieces.set(chunk.index, chunk.data);

    if (this.pieces.size < this.total) return null;

    const ordered: string[] = [];
    for (let index = 0; index < this.total; index += 1) {
      const piece = this.pieces.get(index);
      if (piece === undefined) return null;
      ordered.push(piece);
    }
    this.reset();
    return ordered.join('');
  }

  get progress(): CollectorProgress {
    return { received: this.pieces.size, total: this.total };
  }

  reset(): void {
    this.id = null;
    this.total = 0;
    this.pieces.clear();
  }
}
