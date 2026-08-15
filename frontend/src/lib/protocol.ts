/**
 * Binary frame codec, mirroring `backend/browsecam/protocol.py`.
 *
 * Layout: [0xBC][version][idLen][id bytes][JPEG payload]
 */

import type { DecodedFrame } from './types';

export const MAGIC = 0xbc;
export const VERSION = 1;
export const HEADER_SIZE = 3;
export const MAX_PEER_ID = 64;

export class FrameDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameDecodeError';
  }
}

export function encodeFrame(peerId: string, payload: Uint8Array): Uint8Array {
  const ident = new TextEncoder().encode(peerId);
  if (ident.length > MAX_PEER_ID) {
    throw new FrameDecodeError(`peer id too long: ${ident.length} bytes`);
  }
  const out = new Uint8Array(HEADER_SIZE + ident.length + payload.length);
  out[0] = MAGIC;
  out[1] = VERSION;
  out[2] = ident.length;
  out.set(ident, HEADER_SIZE);
  out.set(payload, HEADER_SIZE + ident.length);
  return out;
}

export function decodeFrame(buffer: ArrayBuffer | Uint8Array): DecodedFrame {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (data.length < HEADER_SIZE) {
    throw new FrameDecodeError('frame shorter than header');
  }
  if (data[0] !== MAGIC) {
    throw new FrameDecodeError('bad magic byte');
  }
  if (data[1] !== VERSION) {
    throw new FrameDecodeError(`unsupported protocol version ${data[1]}`);
  }
  const idLength = data[2];
  if (data.length < HEADER_SIZE + idLength) {
    throw new FrameDecodeError('frame truncated inside peer id');
  }
  const peerId = new TextDecoder().decode(data.subarray(HEADER_SIZE, HEADER_SIZE + idLength));
  const payload = data.subarray(HEADER_SIZE + idLength);
  if (payload.length === 0) {
    throw new FrameDecodeError('frame carries no payload');
  }
  return { peerId, payload };
}

/** Wrap a decoded frame in a blob URL the `<img>` element can render. */
export function frameToBlob(payload: Uint8Array): Blob {
  // Copy into a standalone buffer: subarray views share the socket buffer.
  return new Blob([payload.slice()], { type: 'image/jpeg' });
}
