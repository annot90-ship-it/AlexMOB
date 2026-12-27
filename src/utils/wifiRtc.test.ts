import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCallConnectionHint,
  buildCameraConstraintCandidates,
  extractCandidateIp,
  isIpv4InSameSubnet24,
  isValidIpv4,
  normalizeIpv4,
  prepareLocalSdp,
  replaceMdnsInCandidate,
  replaceMdnsInSdp,
  sdpHasCandidates,
  shouldAcceptCallControlPacket,
} from './wifiRtc';

describe('wifiRtc mDNS & IPv4 normalization', () => {
  it('normalizes IPv6-mapped IPv4 addresses and validates strictly', () => {
    assert.equal(normalizeIpv4('::ffff:192.168.0.100'), '192.168.0.100');
    assert.equal(isValidIpv4('192.168.0.100'), true);
    assert.equal(isValidIpv4('::ffff:192.168.0.101'), true);
    assert.equal(isValidIpv4('192.168.49.1'), true);
    assert.equal(isValidIpv4('999.168.0.1'), false);
    assert.equal(isValidIpv4('abc.local'), false);
    assert.equal(isValidIpv4(''), false);
  });

  it('replaces Chromium *.local mDNS hostname with real Wi-Fi IPv4 in ICE candidates', () => {
    const raw =
      'candidate:123456 1 udp 2122260223 3f7e8a9b-1234-5678-9abc-def012345678.local 54321 typ host generation 0';
    const patched = replaceMdnsInCandidate(raw, '::ffff:192.168.0.101');
    assert.equal(
      patched,
      'candidate:123456 1 udp 2122260223 192.168.0.101 54321 typ host generation 0'
    );
    assert.equal(replaceMdnsInCandidate(raw, 'not-an-ip'), raw);
  });

  it('rewrites *.local only on candidate and c=IN IP4 lines in SDP and detects gathered candidates', () => {
    const sdp = [
      'v=0',
      'o=- 123 2 IN IP4 127.0.0.1',
      's=alex.local',
      'c=IN IP4 a1b2c3.local',
      'a=candidate:1 1 udp 2122260223 a1b2c3.local 40000 typ host',
    ].join('\r\n');
    const patched = prepareLocalSdp(sdp, '192.168.0.100');
    assert.ok(patched.includes('s=alex.local'));
    assert.ok(patched.includes('c=IN IP4 192.168.0.100'));
    assert.ok(
      patched.includes('a=candidate:1 1 udp 2122260223 192.168.0.100 40000 typ host')
    );
    assert.equal(sdpHasCandidates(patched), true);
    assert.equal(sdpHasCandidates('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111'), false);
    assert.equal(replaceMdnsInSdp(sdp, '192.168.0.100'), patched);
  });
});

describe('wifiRtc call control & camera selection', () => {
  it('accepts call control packets only for the active callId', () => {
    assert.equal(shouldAcceptCallControlPacket(null, 'call-1'), false);
    assert.equal(shouldAcceptCallControlPacket('call-2', 'call-1'), false);
    assert.equal(shouldAcceptCallControlPacket('call-2', 'call-2'), true);
    assert.equal(shouldAcceptCallControlPacket('call-2', undefined), true);
  });

  it('prefers facingMode over blind index guessing when camera labels are empty', () => {
    const list = buildCameraConstraintCandidates('user', [
      { deviceId: 'cam-0', label: '' },
      { deviceId: 'cam-1', label: '' },
    ]);
    assert.deepEqual(list[0], { facingMode: { exact: 'user' } });
    assert.deepEqual(list[1], { facingMode: { ideal: 'user' } });
    assert.deepEqual(list[2], { deviceId: { exact: 'cam-1' } });
  });

  it('matches labeled front camera while skipping auxiliary depth/macro sensors', () => {
    const list = buildCameraConstraintCandidates('user', [
      { deviceId: 'cam-depth', label: 'Depth sensor front' },
      { deviceId: 'cam-back', label: 'camera2 0, facing back' },
      { deviceId: 'cam-front', label: 'camera2 1, facing front' },
    ]);
    assert.deepEqual(list[0], { deviceId: { exact: 'cam-front' } });
    assert.deepEqual(list[1], { facingMode: { exact: 'user' } });
  });
});

describe('wifiRtc helpers & clean connection hints', () => {
  it('extracts candidate IP and compares /24 subnets', () => {
    assert.equal(
      extractCandidateIp('a=candidate:1 1 udp 2122260223 192.168.0.100 54321 typ host'),
      '192.168.0.100'
    );
    assert.equal(extractCandidateIp('invalid line'), null);
    assert.equal(isIpv4InSameSubnet24('::ffff:192.168.0.100', '192.168.0.102'), true);
    assert.equal(isIpv4InSameSubnet24('192.168.0.100', '10.8.0.2'), false);
  });

  it('builds clean Russian connection hints without VPN nagging and hides hint when ALEXCALL is active', () => {
    assert.equal(buildCallConnectionHint('connected', false), null);
    assert.equal(buildCallConnectionHint('connecting', true), null);
    assert.equal(buildCallConnectionHint('connecting', false), 'Соединяю звук…');
    assert.equal(buildCallConnectionHint('failed', false), 'Связь звука/видео прервалась');
    assert.ok(!(buildCallConnectionHint('failed', false) ?? '').includes('VPN'));
  });
});
