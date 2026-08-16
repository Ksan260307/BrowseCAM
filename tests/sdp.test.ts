import { describe, expect, it } from 'vitest';

import { describeReach, isPrivateAddress, minifySdp, parseCandidates, verifyLocalOnly } from '../src/lib/sdp';
import { PUBLIC_SDP, makeSdp } from './helpers';

describe('isPrivateAddress', () => {
  it.each([
    '10.0.0.1',
    '10.255.255.254',
    '192.168.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '169.254.1.1',
    '127.0.0.1',
    'localhost',
    'abc-def.local',
    '::1',
    'fe80::1',
    'fd12:3456::1',
    '::ffff:192.168.1.9',
  ])('accepts %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '203.0.113.7',
    '172.32.0.1',
    '172.15.0.1',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    '999.1.1.1',
    'example.com',
    '',
  ])('rejects %s', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  it('is case insensitive for mDNS names', () => {
    expect(isPrivateAddress('ABC.LOCAL')).toBe(true);
  });
});

describe('parseCandidates', () => {
  it('extracts every candidate line', () => {
    const candidates = parseCandidates(makeSdp());
    expect(candidates).toHaveLength(2);
    expect(candidates[0].type).toBe('host');
    expect(candidates[0].isMdns).toBe(true);
    expect(candidates[1].address).toBe('192.168.1.42');
    expect(candidates[1].isPrivate).toBe(true);
  });

  it('returns nothing for an SDP with no candidates', () => {
    expect(parseCandidates('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n')).toEqual([]);
  });

  it('can be called repeatedly without the regex going stale', () => {
    const sdp = makeSdp();
    expect(parseCandidates(sdp)).toHaveLength(2);
    expect(parseCandidates(sdp)).toHaveLength(2);
  });

  it('marks an unlabelled candidate type as unknown', () => {
    const sdp = 'v=0\r\nm=video 9 x\r\na=candidate:1 1 udp 1 192.168.1.1 5000\r\n';
    expect(parseCandidates(sdp)[0].type).toBe('unknown');
  });
});

describe('verifyLocalOnly', () => {
  it('accepts a LAN-only description', () => {
    const verdict = verifyLocalOnly(makeSdp());
    expect(verdict.ok).toBe(true);
    expect(verdict.candidates).toHaveLength(2);
  });

  it('rejects a reflexive candidate', () => {
    const verdict = verifyLocalOnly(PUBLIC_SDP);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('relay-candidate');
  });

  it('rejects a relay candidate', () => {
    const sdp = makeSdp({
      candidates: ['a=candidate:1 1 udp 1 192.0.2.9 3478 typ relay raddr 0.0.0.0 rport 0'],
    });
    expect(verifyLocalOnly(sdp).reason).toBe('relay-candidate');
  });

  it('rejects a routable host candidate', () => {
    const sdp = makeSdp({ candidates: ['a=candidate:1 1 udp 1 8.8.8.8 5000 typ host'] });
    const verdict = verifyLocalOnly(sdp);
    expect(verdict.reason).toBe('public-candidate');
    expect(verdict.offending?.address).toBe('8.8.8.8');
  });

  it('rejects a description with no route at all', () => {
    expect(verifyLocalOnly('v=0\r\nm=video 9 x\r\n').reason).toBe('no-candidates');
  });

  it.each([['plain text', 'hello there'], ['json', '{"a":1}'], ['empty', '']])(
    'rejects %s as not an SDP',
    (_label, input) => {
      expect(verifyLocalOnly(input).reason).toBe('not-sdp');
    },
  );

  it('rejects when even one candidate leaves the network', () => {
    const sdp = makeSdp({
      candidates: [
        'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        'a=candidate:2 1 udp 1 93.184.216.34 5000 typ host',
      ],
    });
    expect(verifyLocalOnly(sdp).ok).toBe(false);
  });
});

describe('minifySdp', () => {
  it('drops lines the peer re-derives', () => {
    const minified = minifySdp(makeSdp());
    expect(minified).not.toContain('a=extmap:');
    expect(minified).not.toContain('a=rtcp-fb:');
    expect(minified).not.toContain('a=msid-semantic:');
  });

  it('keeps everything the media path needs', () => {
    const minified = minifySdp(makeSdp());
    for (const needed of ['v=0', 'm=video', 'a=ice-ufrag:', 'a=ice-pwd:', 'a=fingerprint:', 'a=setup:', 'a=mid:0']) {
      expect(minified).toContain(needed);
    }
  });

  it('keeps host candidates but drops reflexive ones', () => {
    const sdp = makeSdp({
      candidates: [
        'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        'a=candidate:2 1 udp 1 203.0.113.7 5000 typ srflx raddr 192.168.1.5 rport 5000',
      ],
    });
    const minified = minifySdp(sdp);
    expect(minified).toContain('192.168.1.5');
    expect(minified).not.toContain('203.0.113.7');
  });

  it('actually makes the payload smaller', () => {
    const sdp = makeSdp();
    expect(minifySdp(sdp).length).toBeLessThan(sdp.length);
  });

  it('leaves a minified SDP still verifiable', () => {
    expect(verifyLocalOnly(minifySdp(makeSdp())).ok).toBe(true);
  });

  it('normalises line endings', () => {
    expect(minifySdp('v=0\nm=video 9 x\n')).toBe('v=0\r\nm=video 9 x\r\n');
  });
});

describe('describeReach', () => {
  it('counts routes and mDNS names', () => {
    expect(describeReach(makeSdp())).toBe('2 local routes (1 mDNS)');
  });

  it('reports the absence of a route', () => {
    expect(describeReach('v=0')).toBe('no route');
  });

  it('uses the singular for one route', () => {
    const sdp = makeSdp({ candidates: ['a=candidate:1 1 udp 1 192.168.1.5 5000 typ host'] });
    expect(describeReach(sdp)).toBe('1 local route');
  });
});
