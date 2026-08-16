/**
 * Real-world network shapes.
 *
 * The reported failure was "same Wi-Fi, but it says the route leaves the
 * network". These cases encode the networks that actually cause that: an
 * IPv6-native home connection, a phone with mobile data still on, and a router
 * handing out shared address space.
 */

import { describe, expect, it } from 'vitest';

import { decodePairing, encodePairing } from '../src/lib/pairing';
import {
  candidateAddresses,
  minifySdp,
  expandIpv6,
  isLocalCandidate,
  isPrivateAddress,
  parseCandidates,
  sameSubnet,
  sanitiseLocalOnly,
} from '../src/lib/sdp';
import { makeSdp } from './helpers';

function sdpWith(...addresses: string[]): string {
  return makeSdp({
    candidates: addresses.map(
      (address, index) => `a=candidate:${index + 1} 1 udp 2113937151 ${address} ${50000 + index} typ host generation 0`,
    ),
  });
}

// --------------------------------------------------------------------------- //
// IPv6 parsing
// --------------------------------------------------------------------------- //
describe('expandIpv6', () => {
  it.each([
    ['::1', [0, 0, 0, 0, 0, 0, 0, 1]],
    ['fe80::1', [0xfe80, 0, 0, 0, 0, 0, 0, 1]],
    ['2001:db8::', [0x2001, 0x0db8, 0, 0, 0, 0, 0, 0]],
    ['2001:0db8:0000:0000:0000:0000:0000:0001', [0x2001, 0x0db8, 0, 0, 0, 0, 0, 1]],
    ['::ffff:192.168.1.1', [0, 0, 0, 0, 0, 0xffff, 0xc0a8, 0x0101]],
  ])('expands %s', (address, expected) => {
    expect(expandIpv6(address)).toEqual(expected);
  });

  it('drops a zone index', () => {
    expect(expandIpv6('fe80::1%eth0')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
  });

  it.each(['192.168.1.1', 'not-an-address', '', '::1::2', 'gggg::1', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9'])(
    'returns null for %s',
    (address) => {
      expect(expandIpv6(address)).toBeNull();
    },
  );
});

describe('sameSubnet', () => {
  it('matches two addresses in one IPv6 /64', () => {
    expect(sameSubnet('2400:4050:1234:5678::1', '2400:4050:1234:5678:abcd:ef01:2345:6789')).toBe(true);
  });

  it('separates two different IPv6 /64s', () => {
    expect(sameSubnet('2400:4050:1234:5678::1', '2400:4050:1234:9999::1')).toBe(false);
  });

  it('separates a home prefix from a carrier prefix', () => {
    expect(sameSubnet('2400:4050:1111:2222::5', '2001:0268:9999:8888::9')).toBe(false);
  });

  it('matches two addresses in one IPv4 /24', () => {
    expect(sameSubnet('192.168.1.10', '192.168.1.99')).toBe(true);
  });

  it('separates two IPv4 /24s', () => {
    expect(sameSubnet('192.168.1.10', '192.168.2.10')).toBe(false);
  });

  it.each([
    ['mixed families', '192.168.1.1', '2400::1'],
    ['an mDNS name', 'abc.local', '192.168.1.1'],
    ['an empty address', '', '192.168.1.1'],
  ])('returns false for %s', (_label, a, b) => {
    expect(sameSubnet(a, b)).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// Address classification
// --------------------------------------------------------------------------- //
describe('shared address space', () => {
  it.each(['100.64.0.1', '100.100.50.20', '100.127.255.255'])('treats %s as local', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['100.63.255.255', '100.128.0.1'])('leaves %s outside the shared range', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe('isLocalCandidate', () => {
  const candidate = (address: string, type = 'host') => parseCandidates(sdpWith(address))[0] && { ...parseCandidates(sdpWith(address))[0], type };

  it('accepts a private address with no context', () => {
    expect(isLocalCandidate(candidate('192.168.1.5'))).toBe(true);
  });

  it('rejects a global address with no context', () => {
    expect(isLocalCandidate(candidate('2400:4050:1234:5678::1'))).toBe(false);
  });

  it('accepts a global address that shares our /64', () => {
    expect(isLocalCandidate(candidate('2400:4050:1234:5678::1'), ['2400:4050:1234:5678::99'])).toBe(true);
  });

  it('still rejects a relay on our own subnet', () => {
    expect(isLocalCandidate(candidate('192.168.1.5', 'relay'), ['192.168.1.9'])).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// The reported networks
// --------------------------------------------------------------------------- //
describe('an IPv6-native home network', () => {
  // What a phone with camera permission actually offers on a Japanese IPoE
  // connection: private IPv4 plus a globally routable IPv6 on the same link.
  const phone = sdpWith('192.168.1.23', '2400:4050:1234:5678:aaaa:bbbb:cccc:dddd');

  it('used to be refused outright, and now pairs', () => {
    const result = sanitiseLocalOnly(phone);
    expect(result.ok).toBe(true);
    expect(result.kept.map((entry) => entry.address)).toContain('192.168.1.23');
  });

  it('keeps the IPv6 route when the monitor shares the prefix', () => {
    const monitor = sdpWith('192.168.1.9', '2400:4050:1234:5678:1111:2222:3333:4444');
    const result = sanitiseLocalOnly(phone, { ourAddresses: candidateAddresses(monitor) });
    expect(result.removed).toHaveLength(0);
    expect(result.kept).toHaveLength(2);
  });

  it('strips the IPv6 route when the prefixes differ', () => {
    const monitor = sdpWith('192.168.1.9', '2400:4050:9999:0000:1111:2222:3333:4444');
    const result = sanitiseLocalOnly(phone, { ourAddresses: candidateAddresses(monitor) });
    expect(result.ok).toBe(true);
    expect(result.removed.map((entry) => entry.address)).toEqual(['2400:4050:1234:5678:aaaa:bbbb:cccc:dddd']);
    expect(result.sdp).not.toContain('2400:4050:1234:5678');
    expect(result.sdp).toContain('192.168.1.23');
  });

  it('works on an IPv6-only link once the prefix matches', () => {
    const only = sdpWith('2400:4050:1234:5678:aaaa::1');
    const monitor = sdpWith('2400:4050:1234:5678:bbbb::2');
    expect(sanitiseLocalOnly(only, { ourAddresses: candidateAddresses(monitor) }).ok).toBe(true);
  });
});

describe('a phone with mobile data still on', () => {
  // The cellular interface is a real host address that simply cannot reach us.
  const phone = sdpWith('192.168.1.23', '2001:0268:5555:6666:7777:8888:9999:aaaa');

  it('pairs over Wi-Fi and quietly drops the cellular route', () => {
    const monitor = sdpWith('192.168.1.9');
    const result = sanitiseLocalOnly(phone, { ourAddresses: candidateAddresses(monitor) });
    expect(result.ok).toBe(true);
    expect(result.kept.map((entry) => entry.address)).toEqual(['192.168.1.23']);
    expect(result.removed.map((entry) => entry.address)).toEqual(['2001:0268:5555:6666:7777:8888:9999:aaaa']);
  });

  it('fails clearly when only the cellular route is offered', () => {
    const result = sanitiseLocalOnly(sdpWith('2001:0268:5555:6666::1'));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('no-local-candidates');
  });
});

describe('a router using shared address space', () => {
  it('pairs on a 100.64.0.0/10 LAN', () => {
    expect(sanitiseLocalOnly(sdpWith('100.96.12.34')).ok).toBe(true);
  });
});

describe('mDNS and raw addresses mixed', () => {
  it('accepts a description that mixes an mDNS name with a real address', () => {
    const result = sanitiseLocalOnly(sdpWith('abc-123.local', '192.168.0.7'));
    expect(result.ok).toBe(true);
    expect(result.kept).toHaveLength(2);
  });
});

// --------------------------------------------------------------------------- //
// The guarantee still holds
// --------------------------------------------------------------------------- //
describe('stripping never opens a way out', () => {
  it('removes a relay even when a good route exists alongside it', () => {
    const sdp = makeSdp({
      candidates: [
        'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        'a=candidate:2 1 udp 1 203.0.113.9 3478 typ relay raddr 0.0.0.0 rport 0',
      ],
    });
    const result = sanitiseLocalOnly(sdp);
    expect(result.ok).toBe(true);
    expect(result.sdp).not.toContain('203.0.113.9');
    expect(result.sdp).not.toContain('typ relay');
  });

  it('removes a reflexive candidate alongside a good route', () => {
    const sdp = makeSdp({
      candidates: [
        'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        'a=candidate:2 1 udp 1 203.0.113.9 5000 typ srflx raddr 192.168.1.5 rport 5000',
      ],
    });
    expect(sanitiseLocalOnly(sdp).sdp).not.toContain('typ srflx');
  });

  it('refuses outright when every route leaves the network', () => {
    const sdp = makeSdp({
      candidates: [
        'a=candidate:1 1 udp 1 8.8.8.8 5000 typ host',
        'a=candidate:2 1 udp 1 203.0.113.9 3478 typ relay raddr 0.0.0.0 rport 0',
      ],
    });
    const result = sanitiseLocalOnly(sdp);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('no-local-candidates');
  });

  it('does not accept a public address just because we also have one', () => {
    // Our own address being global must not turn every global address local.
    const monitor = sdpWith('2400:4050:1111:2222::1');
    const hostile = sdpWith('8.8.8.8');
    expect(sanitiseLocalOnly(hostile, { ourAddresses: candidateAddresses(monitor) }).ok).toBe(false);
  });

  it('leaves everything else in the description untouched', () => {
    const sdp = sdpWith('192.168.1.5', '8.8.8.8');
    const result = sanitiseLocalOnly(sdp);
    for (const needed of ['v=0', 'm=video', 'a=ice-ufrag:', 'a=fingerprint:', 'a=setup:', 'a=mid:0']) {
      expect(result.sdp).toContain(needed);
    }
  });
});

// --------------------------------------------------------------------------- //
// Through the pairing layer
// --------------------------------------------------------------------------- //
describe('pairing on a real home network', () => {
  it('accepts a reply that mixes a Wi-Fi address with a global IPv6', async () => {
    const offer = sdpWith('192.168.1.9');
    const answer = sdpWith('192.168.1.23', '2400:4050:1234:5678::1');
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: answer }, { base: offer });
    const decoded = await decodePairing(blob, 'reply', { base: offer, ours: offer });
    expect(decoded.d).toContain('192.168.1.23');
    expect(decoded.d).not.toContain('2400:4050');
  });

  it('keeps the IPv6 route when both sides share the prefix', async () => {
    const offer = sdpWith('192.168.1.9', '2400:4050:1234:5678::9');
    const answer = sdpWith('192.168.1.23', '2400:4050:1234:5678::1');
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: answer }, { base: offer });
    const decoded = await decodePairing(blob, 'reply', { base: offer, ours: offer });
    expect(decoded.d).toContain('2400:4050:1234:5678::1');
  });

  it('reports the offending addresses when nothing local remains', async () => {
    const offer = sdpWith('192.168.1.9');
    const answer = sdpWith('2001:0268:1111:2222::1');
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: answer }, { base: offer });
    await expect(decodePairing(blob, 'reply', { base: offer, ours: offer })).rejects.toThrow(/2001:0268/);
  });

  it('still refuses a relay-only reply', async () => {
    const offer = sdpWith('192.168.1.9');
    const answer = makeSdp({
      candidates: ['a=candidate:1 1 udp 1 192.168.1.5 3478 typ relay raddr 0.0.0.0 rport 0'],
    });
    const blob = await encodePairing({ v: 1, k: 'reply', s: 'x', n: 'C', d: answer }, { base: offer });
    await expect(decodePairing(blob, 'reply', { base: offer, ours: offer })).rejects.toMatchObject({
      code: 'not-local',
    });
  });
});

// --------------------------------------------------------------------------- //
// The delta base must survive candidate filtering
// --------------------------------------------------------------------------- //
describe('a filtered offer still pairs', () => {
  // Regression: the monitor used to diff against its raw offer while the
  // camera diffed against the filtered copy it received. When filtering
  // removed even one candidate the line numbers shifted and the reply was
  // reconstructed into a plausible-looking but wrong description -- no error,
  // no connection, and no way for the user to tell why.
  const rawOffer = sdpWith('192.168.1.9', '2001:0268:9999:8888::5');
  const answer = sdpWith('192.168.1.23');

  it('gives the camera the text as transmitted, not just the filtered copy', async () => {
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'x', n: 'PC', d: rawOffer });
    const decoded = await decodePairing(invite, 'invite');
    expect(decoded.wire).toBeTruthy();
    // The filtered copy is what WebRTC uses; the wire copy still has the route
    // that was removed, and is what both sides can diff against.
    expect(decoded.d).not.toContain('2001:0268');
    expect(decoded.wire).toContain('2001:0268');
  });

  it('round-trips a reply when the offer had a route filtered out', async () => {
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'x', n: 'PC', d: rawOffer });
    const seen = await decodePairing(invite, 'invite');

    const reply = await encodePairing(
      { v: 1, k: 'reply', s: 'x', n: 'C', d: answer },
      { base: seen.wire },
    );
    const back = await decodePairing(reply, 'reply', {
      base: minifySdp(rawOffer),
      ours: rawOffer,
    });
    expect(back.wire?.trim()).toBe(minifySdp(answer).trim());
  });

  it('refuses loudly when the two sides hold different bases', async () => {
    const reply = await encodePairing(
      { v: 1, k: 'reply', s: 'x', n: 'C', d: answer },
      { base: minifySdp(sdpWith('192.168.1.9')) },
    );
    await expect(
      decodePairing(reply, 'reply', { base: minifySdp(rawOffer), ours: rawOffer }),
    ).rejects.toThrow(/different codes/);
  });

  it('never silently reconstructs something wrong', async () => {
    // Two bases that differ only by a line: the fingerprint has to catch it.
    const reply = await encodePairing(
      { v: 1, k: 'reply', s: 'x', n: 'C', d: answer },
      { base: minifySdp(sdpWith('192.168.1.9', '10.0.0.5')) },
    );
    await expect(
      decodePairing(reply, 'reply', { base: minifySdp(sdpWith('192.168.1.9')), ours: rawOffer }),
    ).rejects.toBeTruthy();
  });

  it('still reads a code that carries no fingerprint', async () => {
    // Full-description codes have no base at all and must keep working.
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'x', n: 'PC', d: rawOffer });
    await expect(decodePairing(invite, 'invite')).resolves.toMatchObject({ s: 'x' });
  });
});
