/**
 * SDP inspection and the local-network guarantee.
 *
 * BrowseCAM creates every `RTCPeerConnection` with an empty `iceServers` list.
 * With no STUN and no TURN, the browser can only offer *host* candidates --
 * either a raw private address or an mDNS `.local` name that resolves only on
 * the local segment. A connection therefore cannot traverse a router, which is
 * what makes "same Wi-Fi only" a structural property rather than a policy.
 *
 * The helpers below verify that property on a received description as well,
 * so a hand-edited pairing code cannot smuggle in a relay candidate.
 */

/** Longest description we will parse. A verbose Chrome offer is ~7 KB. */
export const MAX_SDP_CHARS = 64 * 1024;

/** More routes than this means something is wrong, not a rich network. */
export const MAX_CANDIDATES = 64;

export interface IceCandidateInfo {
  raw: string;
  type: string;
  address: string;
  isMdns: boolean;
  isPrivate: boolean;
}

export class SdpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SdpError';
  }
}

const CANDIDATE_LINE = /^a=candidate:(.+)$/gm;

/** True for addresses that only exist inside a local network. */
export function isPrivateAddress(address: string): boolean {
  const value = address.trim().toLowerCase();
  if (!value) return false;
  if (value === 'localhost') return true;
  if (value.endsWith('.local')) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }

  if (value.includes(':')) {
    if (value === '::1') return true;
    if (value.startsWith('fe80:')) return true; // link-local
    // Unique local addresses: fc00::/7
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true;
    const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(value);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }
  return false;
}

/** Parse the `a=candidate:` lines out of an SDP, stopping at the cap. */
export function parseCandidates(sdp: string, limit = MAX_CANDIDATES): IceCandidateInfo[] {
  const found: IceCandidateInfo[] = [];
  CANDIDATE_LINE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while (found.length < limit && (match = CANDIDATE_LINE.exec(sdp)) !== null) {
    const raw = match[1].trim();
    const fields = raw.split(/\s+/);
    // foundation component transport priority address port typ <type> ...
    const address = fields[4] ?? '';
    const typeIndex = fields.indexOf('typ');
    const type = typeIndex >= 0 ? (fields[typeIndex + 1] ?? 'unknown') : 'unknown';
    found.push({
      raw,
      type,
      address,
      isMdns: address.toLowerCase().endsWith('.local'),
      isPrivate: isPrivateAddress(address),
    });
  }
  return found;
}

export interface SdpVerdict {
  ok: boolean;
  reason?: 'not-sdp' | 'no-candidates' | 'public-candidate' | 'relay-candidate' | 'too-large';
  offending?: IceCandidateInfo;
  candidates: IceCandidateInfo[];
}

/**
 * Confirm a remote description can only connect over the local network.
 *
 * Rejects relay/srflx candidates and any candidate pointing at a routable
 * address, so accepting a pairing code from an untrusted QR cannot open a
 * path off the LAN.
 */
export function verifyLocalOnly(sdp: string): SdpVerdict {
  if (typeof sdp !== 'string' || sdp.length === 0) {
    return { ok: false, reason: 'not-sdp', candidates: [] };
  }
  // Bound the work before touching the regex: this is untrusted input.
  if (sdp.length > MAX_SDP_CHARS) {
    return { ok: false, reason: 'too-large', candidates: [] };
  }
  if (!sdp.includes('v=0') || !sdp.includes('m=')) {
    return { ok: false, reason: 'not-sdp', candidates: [] };
  }
  const candidates = parseCandidates(sdp);
  if (candidates.length === 0) {
    return { ok: false, reason: 'no-candidates', candidates };
  }
  for (const candidate of candidates) {
    if (candidate.type === 'relay' || candidate.type === 'srflx' || candidate.type === 'prflx') {
      return { ok: false, reason: 'relay-candidate', offending: candidate, candidates };
    }
    if (!candidate.isPrivate) {
      return { ok: false, reason: 'public-candidate', offending: candidate, candidates };
    }
  }
  return { ok: true, candidates };
}

/**
 * Shrink an SDP for transport inside a QR code.
 *
 * Only lines the remote peer genuinely needs survive. Everything dropped here
 * is either a default the receiving browser re-applies, or session metadata
 * with no effect on the media path.
 */
const DROPPABLE = [
  /^a=extmap:/,
  /^a=rtcp-fb:/,
  /^a=ssrc-group:/,
  /^a=msid-semantic:/,
  /^a=rtcp:/,
  /^a=ice-options:/,
  /^a=candidate:.* typ (srflx|relay|prflx)/,
];

export function minifySdp(sdp: string): string {
  if (sdp.length > MAX_SDP_CHARS) {
    throw new SdpError('session description is too large to send');
  }
  return sdp
    .split(/\r\n|\n/)
    .filter((line) => line.length > 0 && !DROPPABLE.some((pattern) => pattern.test(line)))
    .join('\r\n')
    .concat('\r\n');
}

/** Human-readable one-liner about where a description can reach. */
export function describeReach(sdp: string): string {
  const candidates = parseCandidates(sdp);
  if (candidates.length === 0) return 'no route';
  const mdns = candidates.filter((candidate) => candidate.isMdns).length;
  return `${candidates.length} local route${candidates.length === 1 ? '' : 's'}${mdns ? ` (${mdns} mDNS)` : ''}`;
}
