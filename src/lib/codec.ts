/**
 * Compact text codec for pairing payloads.
 *
 * An SDP offer is 1.5-7 KB of highly repetitive text. Deflating it before
 * base64url encoding cuts it to roughly a fifth, which is the difference
 * between a QR code that scans instantly and one that does not.
 *
 * `CompressionStream` is unavailable on a few older browsers, so the encoded
 * blob carries a one-character prefix telling the decoder what it is looking
 * at. That keeps old and new clients able to pair with each other.
 *
 * Both directions are bounded. A pairing code arrives from a QR scan -- that
 * is untrusted input, and a few hundred bytes of deflate can expand into
 * hundreds of megabytes if nothing stops it.
 */

export const PREFIX_DEFLATE = 'z';
export const PREFIX_PLAIN = 'u';

/** Longest encoded blob we will even look at. Well past any real SDP. */
export const MAX_ENCODED_CHARS = 16_384;

/** Ceiling on what a blob may expand into. A real envelope is under 8 KB. */
export const MAX_DECODED_BYTES = 128 * 1024;

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // Chunked to avoid blowing the argument limit on large payloads.
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  if (/[^A-Za-z0-9\-_=]/.test(value)) {
    throw new CodecError('payload contains characters that are not base64url');
  }
  // A base64 body can never leave a single character over: four input
  // characters carry three bytes, so length % 4 === 1 is unrepresentable.
  if (value.replace(/=+$/, '').length % 4 === 1) {
    throw new CodecError('payload length is not a valid base64url length');
  }
  const normalised = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalised + '='.repeat((4 - (normalised.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new CodecError('payload is not valid base64url');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function compressionAvailable(): boolean {
  return typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function';
}

/**
 * Drain a byte stream, refusing to buffer more than `limit`.
 *
 * The reader is cancelled as soon as the limit is passed, so a decompression
 * bomb costs one chunk rather than the whole expansion.
 */
async function collect(stream: ReadableStream<Uint8Array>, limit = MAX_DECODED_BYTES): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new CodecError('payload expands beyond the allowed size');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Wrap bytes in a one-chunk stream; avoids Blob's stricter typing. */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

// The DOM lib types the compression transforms as accepting BufferSource,
// which does not line up with a Uint8Array stream; the cast is the narrow fix.
type ByteTransform = ReadableWritablePair<Uint8Array, Uint8Array>;

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const transform = new CompressionStream('deflate-raw') as unknown as ByteTransform;
  return collect(streamOf(bytes).pipeThrough(transform));
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const transform = new DecompressionStream('deflate-raw') as unknown as ByteTransform;
  return collect(streamOf(bytes).pipeThrough(transform));
}

/** Encode UTF-8 text into a prefixed, URL-safe blob. */
export async function encodePayload(text: string): Promise<string> {
  const raw = new TextEncoder().encode(text);
  if (raw.length > MAX_DECODED_BYTES) {
    throw new CodecError('payload is too large to encode');
  }
  if (!compressionAvailable()) {
    return PREFIX_PLAIN + bytesToBase64Url(raw);
  }
  try {
    const compressed = await deflate(raw);
    // Compression can lose on tiny inputs; keep whichever is smaller.
    if (compressed.length < raw.length) {
      return PREFIX_DEFLATE + bytesToBase64Url(compressed);
    }
  } catch (error) {
    if (error instanceof CodecError) throw error;
    // Any other failure falls through to the uncompressed form.
  }
  return PREFIX_PLAIN + bytesToBase64Url(raw);
}

/** Decode a blob produced by {@link encodePayload}. */
export async function decodePayload(blob: string): Promise<string> {
  const trimmed = blob.trim();
  if (trimmed.length < 2) {
    throw new CodecError('payload is too short');
  }
  if (trimmed.length > MAX_ENCODED_CHARS) {
    throw new CodecError('payload is too long');
  }
  const prefix = trimmed[0];
  const body = base64UrlToBytes(trimmed.slice(1));

  if (prefix === PREFIX_PLAIN) {
    if (body.length > MAX_DECODED_BYTES) {
      throw new CodecError('payload expands beyond the allowed size');
    }
    return new TextDecoder().decode(body);
  }
  if (prefix === PREFIX_DEFLATE) {
    if (!compressionAvailable()) {
      throw new CodecError('this browser cannot decompress the pairing code');
    }
    let inflated: Uint8Array;
    try {
      inflated = await inflate(body);
    } catch (error) {
      if (error instanceof CodecError) throw error;
      throw new CodecError('pairing code is corrupt');
    }
    return new TextDecoder().decode(inflated);
  }
  throw new CodecError(`unknown payload prefix "${prefix}"`);
}

/**
 * Rough QR difficulty, used to warn before showing a hard-to-scan code.
 *
 * Thresholds are calibrated against real browser output: a Chrome offer
 * compresses to roughly 1500 characters, which lands in "heavy" and earns the
 * brightness hint.
 */
export function payloadWeight(blob: string): 'light' | 'medium' | 'heavy' {
  if (blob.length <= 700) return 'light';
  if (blob.length <= 1400) return 'medium';
  return 'heavy';
}
