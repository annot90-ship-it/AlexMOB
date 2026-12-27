import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCallConnectionHint,
  buildCameraConstraintCandidates,
  extractCandidateIp,
  filterVpnCandidatesInSdp,
  isIpv4InSameSubnet24,
  isValidIpv4,
  replaceMdnsInCandidate,
  replaceMdnsInSdp,
  shouldAcceptCallControlPacket,
  shouldKeepIceCandidate,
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

describe('wifiRtc VPN candidate filtering & connection hints', () => {
  it('extracts candidate IP and compares /24 subnets', () => {
    assert.equal(
      extractCandidateIp('a=candidate:1 1 udp 2122260223 10.8.0.2 54321 typ host'),
      '10.8.0.2'
    );
    assert.equal(extractCandidateIp('invalid line'), null);
    assert.equal(isIpv4InSameSubnet24('192.168.0.100', '192.168.0.102'), true);
    assert.equal(isIpv4InSameSubnet24('192.168.0.100', '10.8.0.2'), false);
  });

  it('drops mismatched VPN/tunnel candidates when LAN IP is known, while keeping LAN & direct peer candidates', () => {
    const lan = 'candidate:1 1 udp 2122260223 192.168.0.100 50000 typ host';
    const vpn = 'candidate:2 1 udp 2122194687 10.8.0.2 50001 typ host';
    const tailscale = 'candidate:3 1 udp 2122129151 100.64.1.9 50002 typ host';
    assert.equal(shouldKeepIceCandidate(lan, '192.168.0.100', '192.168.0.102'), true);
    assert.equal(shouldKeepIceCandidate(vpn, '192.168.0.100', '192.168.0.102'), false);
    assert.equal(shouldKeepIceCandidate(tailscale, '192.168.0.100', '192.168.0.102'), false);
    // Если локальная сеть сама 10.x.x.x — оставляем её кандидаты.
    assert.equal(shouldKeepIceCandidate(vpn, '10.8.0.1', '10.8.0.2'), true);
  });

  it('filters VPN candidates out of SDP without touching non-candidate lines', () => {
    const sdp = [
      'v=0',
      'a=candidate:1 1 udp 2122260223 192.168.0.100 40000 typ host',
      'a=candidate:2 1 udp 2122194687 172.16.0.5 40001 typ host',
      'm=audio 40000 UDP/TLS/RTP/SAVPF 111',
    ].join('\r\n');
    const filtered = filterVpnCandidatesInSdp(sdp, '192.168.0.100', '192.168.0.102');
    assert.ok(filtered.includes('192.168.0.100'));
    assert.ok(!filtered.includes('172.16.0.5'));
    assert.ok(filtered.includes('m=audio 40000'));
  });

  it('builds actionable Russian hints when VPN is active', () => {
    assert.equal(buildCallConnectionHint('connected', true), null);
    assert.match(buildCallConnectionHint('connecting', true) ?? '', /VPN/);
    assert.match(buildCallConnectionHint('failed', true) ?? '', /Выключите VPN/);
    assert.equal(buildCallConnectionHint('connecting', false), 'Соединяю звук…');
  });
});
