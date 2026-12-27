import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeScaledVideoSize, stripDataUrlPrefix } from './wifiVideoRelay';

describe('wifiVideoRelay helpers', () => {
  it('scales landscape and portrait video dimensions within maxDim using even numbers', () => {
    assert.deepEqual(computeScaledVideoSize(640, 480, 320), { width: 320, height: 240 });
    assert.deepEqual(computeScaledVideoSize(480, 640, 320), { width: 240, height: 320 });
    assert.deepEqual(computeScaledVideoSize(241, 181, 320), { width: 242, height: 182 });
    assert.deepEqual(computeScaledVideoSize(0, -1, 320), { width: 320, height: 240 });
  });

  it('strips data URL prefix cleanly before sending base64 JPEG to ALEXVIDEO', () => {
    assert.equal(stripDataUrlPrefix('data:image/jpeg;base64,/9j/4AAQ'), '/9j/4AAQ');
    assert.equal(stripDataUrlPrefix('rawbase64'), 'rawbase64');
    assert.equal(stripDataUrlPrefix(''), '');
  });
});
