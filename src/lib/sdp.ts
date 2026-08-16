/**
 * SDP inspection and the local-network guarantee.
 *
 * BrowseCAM creates every `RTCPeerConnection` with an empty `iceServers` list.
 * With no STUN and no TURN, the browser can only offer *host* candidates --
 * addresses that already sit on one of its own interfaces. There is no relay
 * to bounce through and no reflexive address to learn.
 *
 * That is not quite enough on its own. Once camera permission is granted the
 * browser stops hiding host candidates behind mDNS names and publishes the
 * real ones, which on an IPv6-native home network includes a globally routable
 * address -- and on a phone may include a cellular interface that is nowhere
 * near the Wi-Fi. So a received description is *sanitised* rather than merely
 * inspected: routes that could leave the local network are removed, and what
 * survives can only reach our own link.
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
const CANDIDATE_PREFIX = 'a=candidate:';

/**
 * True for addresses that cannot be routed across the public internet.
 *
 * Note what is deliberately *not* here: a global IPv6 address. Most homes on
 * an IPv6-native connection give every device a globally routable address, so
 * a phone on the same Wi-Fi legitimately advertises one. Those are handled by
 * {@link sameSubnet} instead -- kept when they share our link, stripped when
 * they do not.
 */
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
    // RFC 6598 shared address space. Carrier NAT and a number of consumer
    // routers hand this out on the LAN side; it is not globally routable.
    if (a === 100 && b >= 64 && b <= 127) return true;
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

/** Expand an IPv6 address into its eight 16-bit groups; null if unparseable. */
export function expandIpv6(address: string): number[] | null {
  const value = address.trim().toLowerCase().split('%')[0];
  if (!value.includes(':')) return null;

  const halves = value.split('::');
  if (halves.length > 2) return null;

  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const groups: number[] = [];
    for (const piece of part.split(':')) {
      if (piece.includes('.')) {
        const octets = piece.split('.').map(Number);
        if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet > 255)) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
      groups.push(Number.parseInt(piece, 16));
    }
    return groups;
  };

  const left = parse(halves[0]);
  if (left === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const right = parse(halves[1]);
  if (right === null) return null;
  const fill = 8 - left.length - right.length;
  if (fill < 0) return null;
  return [...left, ...new Array<number>(fill).fill(0), ...right];
}

/**
 * True when two addresses sit on the same link.
 *
 * A shared IPv6 /64 is the definition of "same link" in IPv6 addressing, so a
 * global address matching one of our own is reachable without a router. IPv4
 * uses /24 as a deliberately conservative stand-in for the real netmask, which
 * the browser never tells us.
 */
export function sameSubnet(a: string, b: string): boolean {
  const left = (a ?? '').trim().toLowerCase();
  const right = (b ?? '').trim().toLowerCase();
  if (!left || !right) return false;

  const leftV6 = expandIpv6(left);
  const rightV6 = expandIpv6(right);
  if (leftV6 && rightV6) {
    return leftV6.slice(0, 4).every((group, index) => group === rightV6[index]);
  }

  const quad = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const leftV4 = quad.exec(left);
  const rightV4 = quad.exec(right);
  if (leftV4 && rightV4) {
    return leftV4[1] === rightV4[1] && leftV4[2] === rightV4[2] && leftV4[3] === rightV4[3];
  }
  return false;
}

/** Candidate types that can only exist because something outside helped. */
const OFF_LAN_TYPES = new Set(['relay', 'srflx', 'prflx']);

/** True when this candidate can only reach devices on our own network. */
export function isLocalCandidate(candidate: IceCandidateInfo, ourAddresses: readonly string[] = []): boolean {
  if (OFF_LAN_TYPES.has(candidate.type)) return false;
  if (candidate.isPrivate) return true;
  return ourAddresses.some((address) => sameSubnet(address, candidate.address));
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

/** Every candidate address in a description, for use as "our addresses". */
export function candidateAddresses(sdp: string): string[] {
  return [...new Set(parseCandidates(sdp).map((candidate) => candidate.address).filter(Boolean))];
}

export interface SanitiseOptions {
  /**
   * Addresses of our own interfaces, used to recognise a global address that
   * nonetheless sits on our link. Usually taken from our own description.
   */
  ourAddresses?: readonly string[];
}

export type SanitiseReason = 'not-sdp' | 'too-large' | 'no-candidates' | 'no-local-candidates';

export interface SanitiseResult {
  ok: boolean;
  /** The description with every off-LAN route removed. */
  sdp: string;
  kept: IceCandidateInfo[];
  removed: IceCandidateInfo[];
  reason?: SanitiseReason;
}

/**
 * Strip every route that could leave the local network.
 *
 * Removing the offending candidates rather than refusing the whole description
 * is what makes this usable: a phone on an IPv6-native home network offers its
 * private IPv4, its global IPv6 and possibly a cellular address all at once,
 * and rejecting the lot would fail a perfectly good pairing. What survives can
 * only reach our own link.
 */
export function sanitiseLocalOnly(sdp: string, options: SanitiseOptions = {}): SanitiseResult {
  if (typeof sdp !== 'string' || sdp.length === 0) {
    return { ok: false, sdp: '', kept: [], removed: [], reason: 'not-sdp' };
  }
  if (sdp.length > MAX_SDP_CHARS) {
    return { ok: false, sdp: '', kept: [], removed: [], reason: 'too-large' };
  }
  if (!sdp.includes('v=0') || !sdp.includes('m=')) {
    return { ok: false, sdp: '', kept: [], removed: [], reason: 'not-sdp' };
  }

  const candidates = parseCandidates(sdp);
  if (candidates.length === 0) {
    return { ok: false, sdp, kept: [], removed: [], reason: 'no-candidates' };
  }

  const ours = options.ourAddresses ?? [];
  const kept: IceCandidateInfo[] = [];
  const removed: IceCandidateInfo[] = [];
  for (const candidate of candidates) {
    (isLocalCandidate(candidate, ours) ? kept : removed).push(candidate);
  }

  if (kept.length === 0) {
    return { ok: false, sdp, kept, removed, reason: 'no-local-candidates' };
  }

  const dropped = new Set(removed.map((candidate) => candidate.raw));
  const cleaned = sdp
    .split(/\r\n|\n/)
    .filter((line) => {
      if (!line.startsWith(CANDIDATE_PREFIX)) return true;
      return !dropped.has(line.slice(CANDIDATE_PREFIX.length).trim());
    })
    .filter((line) => line.length > 0)
    .join('\r\n')
    .concat('\r\n');

  return { ok: true, sdp: cleaned, kept, removed };
}

export type VerdictReason = SanitiseReason | 'relay-candidate' | 'public-candidate';

export interface SdpVerdict {
  ok: boolean;
  reason?: VerdictReason;
  offending?: IceCandidateInfo;
  candidates: IceCandidateInfo[];
}

/**
 * Report whether a description can reach anything outside the local network.
 *
 * This is the strict, read-only view of {@link sanitiseLocalOnly}: it fails on
 * the presence of any off-LAN route rather than removing it, and names what
 * kind of route it was. Used for diagnostics and by tests that assert the
 * guarantee; the pairing path sanitises instead.
 */
export function verifyLocalOnly(sdp: string, options: SanitiseOptions = {}): SdpVerdict {
  const result = sanitiseLocalOnly(sdp, options);
  if (result.removed.length === 0) {
    return { ok: result.ok, reason: result.reason, offending: undefined, candidates: result.kept };
  }
  // Name the first offender by kind: a relay is a very different problem from
  // a host address that simply is not on this network.
  const offending = result.removed[0];
  const relayed = OFF_LAN_TYPES.has(offending.type);
  return {
    ok: false,
    reason: relayed ? 'relay-candidate' : 'public-candidate',
    offending,
    candidates: result.kept.concat(result.removed),
  };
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
