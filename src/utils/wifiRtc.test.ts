import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidIpv4,
  replaceMdnsInCandidate,
  replaceMdnsInSdp,
} from './wifiRtc';

describe('wifiRtc mDNS rewriting', () => {
  it('validates IPv4 addresses strictly', () => {
    assert.equal(isValidIpv4('192.168.0.100'), true);
    assert.equal(isValidIpv4('192.168.49.1'), true);
    assert.equal(isValidIpv4('999.168.0.1'), false);
    assert.equal(isValidIpv4('abc.local'), false);
    assert.equal(isValidIpv4(''), false);
  });

  it('replaces Chromium *.local mDNS hostname with real Wi-Fi IPv4 in ICE candidates', () => {
    const raw =
      'candidate:123456 1 udp 2122260223 3f7e8a9b-1234-5678-9abc-def012345678.local 54321 typ host generation 0';
    const patched = replaceMdnsInCandidate(raw, '192.168.0.101');
    assert.equal(
      patched,
      'candidate:123456 1 udp 2122260223 192.168.0.101 54321 typ host generation 0'
    );
    // Invalid real IP leaves candidate untouched.
    assert.equal(replaceMdnsInCandidate(raw, 'not-an-ip'), raw);
  });

  it('rewrites *.local only on candidate and c=IN IP4 lines in SDP', () => {
    const sdp = [
      'v=0',
      'o=- 123 2 IN IP4 127.0.0.1',
      's=alex.local',
      'c=IN IP4 a1b2c3.local',
      'a=candidate:1 1 udp 2122260223 a1b2c3.local 40000 typ host',
    ].join('\r\n');
    const patched = replaceMdnsInSdp(sdp, '192.168.0.100');
    assert.ok(patched.includes('s=alex.local'));
    assert.ok(patched.includes('c=IN IP4 192.168.0.100'));
    assert.ok(
      patched.includes('a=candidate:1 1 udp 2122260223 192.168.0.100 40000 typ host')
    );
  });
});
