/**
 * Pairing payloads: the only thing that ever leaves a device out-of-band.
 *
 * The monitor produces an *invite* (an SDP offer). The camera scans it and
 * produces a *reply* (an SDP answer). Both are wrapped in a tiny envelope so a
 * scanned code can be identified before anything is fed to WebRTC.
 */

import { CodecError, decodePayload, encodePayload } from './codec';
import { DeltaError, applyDelta, encodeDelta, fingerprintBase } from './delta';
import { candidateAddresses, minifySdp, sanitiseLocalOnly, type SanitiseResult } from './sdp';

/** Bumped when the envelope shape changes incompatibly. */
export const PAIRING_VERSION = 1;

export const INVITE_PARAM = 'i';
export const REPLY_PARAM = 'a';

/**
 * How long a pairing code stays usable.
 *
 * A QR photographed off someone's screen should not still work tomorrow, and
 * the ICE credentials inside it are stale long before that anyway.
 */
export const PAIRING_TTL_MS = 10 * 60 * 1000;

/** Refuse to even decode anything longer than this. */
export const MAX_BLOB_CHARS = 16_384;

export type PairingKind = 'invite' | 'reply';

export interface PairingEnvelope {
  v: number;
  k: PairingKind;
  /** Session id, so a stale code cannot be replayed into a fresh link. */
  s: string;
  /** Display name of the sender. */
  n: string;
  /** The SDP itself. Absent when `x` carries a delta instead. */
  d?: string;
  /**
   * The SDP as a diff against the offer, which both devices already hold.
   *
   * This is what keeps the reply QR small enough for a laptop webcam to read;
   * `d` remains the fallback when no base is available.
   */
  x?: string;
  /** Fingerprint of the base a delta was built against. */
  h?: string;
  /** Milliseconds since the epoch when this code was minted. */
  t?: number;
  /**
   * The description exactly as it travelled, before any local filtering.
   *
   * Set on decode only. Both devices must diff against byte-identical text, so
   * this -- not the filtered `d` -- is what a reply uses as its delta base.
   */
  wire?: string;
}

export class PairingError extends Error {
  readonly code: 'malformed' | 'version' | 'kind' | 'not-local' | 'expired' | 'too-large';

  constructor(code: PairingError['code'], message: string) {
    super(message);
    this.name = 'PairingError';
    this.code = code;
  }
}

export function newSessionId(random: () => number = Math.random): string {
  // 8 chars of base36 is plenty to tell two pairing attempts apart.
  return Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, '0')
    .slice(0, 8);
}

export interface EncodeOptions {
  now?: number;
  /**
   * The offer both devices already hold. When supplied, the description is
   * sent as a diff against it, which is dramatically smaller.
   */
  base?: string;
}

export async function encodePairing(
  envelope: PairingEnvelope,
  options: EncodeOptions | number = {},
): Promise<string> {
  const settings: EncodeOptions = typeof options === 'number' ? { now: options } : options;
  const sdp = minifySdp(envelope.d ?? '');
  const compact: PairingEnvelope = { ...envelope, t: envelope.t ?? settings.now ?? Date.now() };
  delete compact.d;
  delete compact.x;
  delete compact.h;
  delete compact.wire;

  if (settings.base) {
    const base = minifySdp(settings.base);
    const delta = encodeDelta(base, sdp);
    // Only worth it if it actually wins; a pathological diff falls back.
    if (delta.length < sdp.length) {
      compact.x = delta;
      // Travels with the delta so the far side can prove it holds the same
      // base rather than reconstructing something plausible but wrong.
      compact.h = fingerprintBase(base);
      return encodePayload(JSON.stringify(compact));
    }
  }
  compact.d = sdp;
  return encodePayload(JSON.stringify(compact));
}

export interface DecodeOptions {
  now?: number;
  ttlMs?: number;
  /** The offer both devices hold, needed to expand a diffed description. */
  base?: string;
  /**
   * Our own description. Its candidate addresses tell us which of the remote
   * addresses share our link -- the difference between a phone's Wi-Fi address
   * and its cellular one.
   */
  ours?: string;
}

export async function decodePairing(
  blob: string,
  expected?: PairingKind,
  options: DecodeOptions = {},
): Promise<PairingEnvelope> {
  if (typeof blob !== 'string' || blob.length === 0) {
    throw new PairingError('malformed', 'pairing code is empty');
  }
  if (blob.length > MAX_BLOB_CHARS) {
    throw new PairingError('too-large', 'pairing code is far larger than any real one');
  }
  let text: string;
  try {
    text = await decodePayload(blob);
  } catch (error) {
    throw new PairingError('malformed', error instanceof CodecError ? error.message : 'unreadable pairing code');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PairingError('malformed', 'pairing code is not valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PairingError('malformed', 'pairing code has the wrong shape');
  }
  const envelope = parsed as Partial<PairingEnvelope>;
  if (typeof envelope.v !== 'number') {
    throw new PairingError('malformed', 'pairing code has no version');
  }
  if (envelope.v !== PAIRING_VERSION) {
    throw new PairingError('version', `pairing code version ${envelope.v} is not supported`);
  }
  if (envelope.k !== 'invite' && envelope.k !== 'reply') {
    throw new PairingError('kind', 'pairing code has an unknown kind');
  }
  if (expected && envelope.k !== expected) {
    throw new PairingError('kind', `expected ${expected} but received ${envelope.k}`);
  }
  // A delta is expanded against the offer before anything else looks at it,
  // so every later check -- including the local-only verdict -- runs on the
  // reconstructed description rather than on the instructions that built it.
  let description: string;
  if (typeof envelope.x === 'string' && envelope.x) {
    if (!options.base) {
      throw new PairingError('malformed', 'pairing code needs the original offer to be read');
    }
    const base = minifySdp(options.base);
    if (typeof envelope.h === 'string' && envelope.h !== fingerprintBase(base)) {
      throw new PairingError(
        'malformed',
        'the two devices are working from different codes; start the pairing again',
      );
    }
    try {
      description = applyDelta(base, envelope.x);
    } catch (error) {
      throw new PairingError(
        'malformed',
        error instanceof DeltaError ? error.message : 'pairing code could not be reconstructed',
      );
    }
  } else if (typeof envelope.d === 'string' && envelope.d) {
    description = envelope.d;
  } else {
    throw new PairingError('malformed', 'pairing code carries no session description');
  }

  // Off-LAN routes are stripped rather than treated as fatal: a phone offers
  // its Wi-Fi address, its global IPv6 and sometimes a cellular address all at
  // once, and only the ones that cannot reach us need to go.
  const ourAddresses = options.ours ? candidateAddresses(options.ours) : [];
  const sanitised: SanitiseResult = sanitiseLocalOnly(description, { ourAddresses });
  if (!sanitised.ok) {
    throw new PairingError('not-local', reasonMessage(sanitised));
  }
  // Keep both: `d` is what WebRTC should use, `wire` is what the far side
  // saw and therefore the only safe base for a reply's delta.
  const wire = description;
  description = sanitised.sdp;

  // A timestamp is optional so older codes stay readable, but a present and
  // stale one is refused: that is a photographed screen, not a live pairing.
  const issued = typeof envelope.t === 'number' && Number.isFinite(envelope.t) ? envelope.t : null;
  if (issued !== null) {
    const now = options.now ?? Date.now();
    const ttl = options.ttlMs ?? PAIRING_TTL_MS;
    // A little slack forward covers clocks that disagree between devices.
    if (now - issued > ttl || issued - now > ttl) {
      throw new PairingError('expired', 'pairing code has expired; start again');
    }
  }

  return {
    v: envelope.v,
    k: envelope.k,
    s: typeof envelope.s === 'string' ? envelope.s.slice(0, 16) : '',
    n: typeof envelope.n === 'string' ? sanitiseName(envelope.n) : '',
    d: description,
    wire,
    ...(issued !== null ? { t: issued } : {}),
  };
}

function reasonMessage(result: SanitiseResult): string {
  switch (result.reason) {
    case 'not-sdp':
      return 'pairing code does not contain a session description';
    case 'no-candidates':
      return 'pairing code contains no network route';
    case 'too-large':
      return 'session description is implausibly large';
    default: {
      const addresses = result.removed.map((candidate) => candidate.address || candidate.type).slice(0, 3);
      return `no route on this network (${addresses.join(', ') || 'no usable address'})`;
    }
  }
}

/** Strip control characters so a scanned name cannot corrupt the UI. */
export function sanitiseName(value: string): string {
  return Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, 32);
}

/**
 * Build the URL a camera device opens after scanning the monitor's QR code.
 *
 * The payload rides in the hash fragment on purpose: fragments are never sent
 * to a server, so even though the page itself is served from GitHub Pages, the
 * pairing data never leaves the two devices.
 */
export function buildInviteUrl(base: string, blob: string): string {
  const url = new URL(base);
  url.hash = `${INVITE_PARAM}=${blob}`;
  url.search = '';
  return url.toString();
}

export function buildReplyUrl(base: string, blob: string): string {
  const url = new URL(base);
  url.hash = `${REPLY_PARAM}=${blob}`;
  url.search = '';
  return url.toString();
}

export interface ScannedPayload {
  kind: PairingKind;
  blob: string;
}

/**
 * Pull a pairing blob out of whatever was scanned or pasted.
 *
 * Accepts a full invite URL, a bare `i=...` fragment, or the raw blob, so the
 * paste-as-fallback path is forgiving about what the user hands it.
 */
export function extractPayload(input: string): ScannedPayload | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || text.length > MAX_BLOB_CHARS + 512) return null;

  const hashIndex = text.indexOf('#');
  const fragment = hashIndex >= 0 ? text.slice(hashIndex + 1) : text;

  const match = /^([ia])=(.+)$/s.exec(fragment.trim());
  if (match) {
    return {
      kind: match[1] === INVITE_PARAM ? 'invite' : 'reply',
      blob: match[2].trim(),
    };
  }
  // A bare blob: the caller decides what it expected.
  if (/^[a-zA-Z0-9\-_]+$/.test(fragment.trim()) && fragment.trim().length > 8) {
    return { kind: 'invite', blob: fragment.trim() };
  }
  return null;
}

/** Read the invite out of `location.hash` on first load. */
export function readInviteFromHash(hash: string): string | null {
  const payload = extractPayload(hash);
  if (!payload || payload.kind !== 'invite') return null;
  return payload.blob;
}
