import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp, network } from '../src/screeningNet.ts';

test('clientIp trusts CF-Connecting-IP only from a Cloudflare edge', () => {
  assert.equal(clientIp({ 'x-lp-edge': '172.70.1.1', 'cf-connecting-ip': '198.51.100.3' }, '127.0.0.1'), '198.51.100.3');
  assert.equal(clientIp({ 'x-lp-edge': '203.0.113.9', 'cf-connecting-ip': '198.51.100.3' }, '127.0.0.1'), '203.0.113.9');
  assert.equal(clientIp({}, '::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(clientIp({ 'x-lp-edge': '172.70.1.1', 'cf-connecting-ip': '::FFFF:198.51.100.3' }, undefined), '198.51.100.3');
  assert.equal(clientIp({ 'x-lp-edge': 'nonsense' }, undefined), null);
});

test('network is a coarse prefix', () => {
  assert.equal(network('198.51.100.77'), '198.51.100.0/24');
  assert.equal(network('2001:db8:abcd:12::5'), '2001:db8:abcd::/48');
  assert.equal(network('2001:db8::1'), '2001:db8:0::/48');
});
