import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { allowedWhep, makeServer, sign, verify } from '../src/api.ts';
import { Store } from '../src/store.ts';

const SECRET = 'x'.repeat(40);
const WHEP = 'https://customer-abc.cloudflarestream.com/123/webRTC/play';

async function setup(now = () => Date.now()) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'lp-')), 's.json'), now);
  const server = makeServer({ store, secret: SECRET, whepHosts: ['cloudflarestream.com'], now });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body = '', signed = true, ts = Date.now()) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (signed) { headers['x-lp-ts'] = String(ts); headers['x-lp-sig'] = sign(SECRET, ts, method, path, body); }
    const r = await fetch(base() + path, { method, headers, body: method === 'POST' ? body : undefined });
    return { status: r.status, json: await r.json() as any };
  };
  return { store, server, call };
}

test('signatures: right secret, right body, fresh', () => {
  const ts = 1_800_000_000_000;
  const sig = sign(SECRET, ts, 'POST', '/v1/live', '{"a":1}');
  assert.ok(verify(SECRET, { method: 'POST', path: '/v1/live', body: '{"a":1}', ts: String(ts), sig }, ts));
  assert.ok(!verify(SECRET, { method: 'POST', path: '/v1/live', body: '{"a":2}', ts: String(ts), sig }, ts), 'changed body');
  assert.ok(!verify('y'.repeat(40), { method: 'POST', path: '/v1/live', body: '{"a":1}', ts: String(ts), sig }, ts), 'wrong secret');
  assert.ok(!verify(SECRET, { method: 'POST', path: '/v1/live', body: '{"a":1}', ts: String(ts), sig }, ts + 6 * 60_000), 'stale');
  assert.ok(!verify(SECRET, { method: 'POST', path: '/v1/live', body: '{"a":1}', ts: String(ts), sig: 'zz' }, ts), 'garbage');
});

test('only https playback on allowed hosts', () => {
  assert.ok(allowedWhep(WHEP, ['cloudflarestream.com']));
  assert.ok(!allowedWhep('http://customer-abc.cloudflarestream.com/x', ['cloudflarestream.com']));
  assert.ok(!allowedWhep('https://evil.example/cloudflarestream.com', ['cloudflarestream.com']));
  assert.ok(!allowedWhep('https://cloudflarestream.com.evil.example/x', ['cloudflarestream.com']));
  assert.ok(!allowedWhep('not a url', ['cloudflarestream.com']));
});

test('API: unsigned calls are refused; status is public', async () => {
  const { server, call } = await setup();
  try {
    assert.equal((await call('POST', '/v1/live', JSON.stringify({ channel: 'kai', whepUrl: WHEP }), false)).status, 401);
    assert.equal((await call('GET', '/v1/prompt/kai', '', false)).status, 401);
    const s = await call('GET', '/v1/status/kai', '', false);
    assert.equal(s.status, 200);
    assert.equal(s.json.verified, false);
    assert.equal((await call('GET', '/v1/status/..%2Fetc', '', false)).status, 400);
  } finally { server.close(); }
});

test('API: going live, refusing foreign hosts, ending', async () => {
  const { server, call, store } = await setup();
  try {
    assert.equal((await call('POST', '/v1/live', JSON.stringify({ channel: 'kai', whepUrl: 'https://attacker.example/play' }))).status, 400);
    const on = await call('POST', '/v1/live', JSON.stringify({ channel: 'kai', whepUrl: WHEP }));
    assert.equal(on.status, 200);
    assert.equal(on.json.live, false, 'not turned on: the playback address is not even kept');
    assert.deepEqual(store.liveChannels(), [], 'live but not turned on: never checked');
    assert.equal((await call('POST', '/v1/enable', JSON.stringify({ channel: 'kai', on: 'yes' }))).status, 400);
    const en = await call('POST', '/v1/enable', JSON.stringify({ channel: 'kai', on: true }));
    assert.equal(en.json.enabled, true);
    // ShadowTV sends the playback again when the creator turns it on mid-show.
    assert.equal((await call('POST', '/v1/live', JSON.stringify({ channel: 'kai', whepUrl: WHEP }))).json.live, true);
    assert.deepEqual(store.liveChannels(), [{ slug: 'kai', whepUrl: WHEP }]);
    const st = await call('GET', '/v1/studio/kai');
    assert.equal(st.json.status.enabled, true);
    assert.equal(st.json.prompt, null);
    assert.equal((await call('GET', '/v1/studio/kai', '', false)).status, 401, 'studio view is private');
    const off = await call('POST', '/v1/live', JSON.stringify({ channel: 'kai', whepUrl: null }));
    assert.equal(off.json.live, false);
    assert.equal((await call('GET', '/v1/prompt/kai')).json.prompt, null);
  } finally { server.close(); }
});

test('badge: a recent pass while live verifies; a later fail removes it; inconclusive does not', () => {
  let t = Date.parse('2026-12-20T12:00:00Z');
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'lp-')), 's.json'), () => t);
  const rec = (result: 'pass' | 'fail' | 'inconclusive') => ({ id: String(t), kind: 'smile' as const, at: new Date(t).toISOString(), result, reasons: [], scores: { face: 1, pulse: 1, response: 1 } });
  store.setLive('kai', WHEP);
  assert.equal(store.status('kai').live, false, 'not turned on: playback not kept');
  store.setEnabled('kai', true);
  store.setLive('kai', WHEP);
  store.addCheck('kai', rec('pass'));
  assert.equal(store.status('kai').verified, true);
  store.setEnabled('kai', false);
  assert.equal(store.status('kai').verified, false, 'not while turned off');
  assert.equal(store.status('kai').live, false, 'turning it off drops the playback');
  store.setEnabled('kai', true);
  store.setLive('kai', WHEP);
  assert.equal(store.status('kai').verified, true);
  t += 60_000; store.addCheck('kai', rec('inconclusive'));
  assert.equal(store.status('kai').verified, true, 'inconclusive keeps the badge');
  t += 60_000; store.addCheck('kai', rec('fail'));
  assert.equal(store.status('kai').verified, false, 'a fail removes it');
  t += 60_000; store.addCheck('kai', rec('pass'));
  assert.equal(store.status('kai').verified, true);
  t += 26 * 60_000;
  assert.equal(store.status('kai').verified, false, 'expires without a fresh check');
  t -= 26 * 60_000; store.setLive('kai', null);
  assert.equal(store.status('kai').verified, false, 'never while offline');
  assert.equal(store.status('kai').checksToday, 4);
  assert.equal(store.status('kai').passedToday, 2);
});

test('check records older than 30 days are deleted', () => {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'lp-')), 's.json'), () => t);
  const rec = () => ({ id: String(t), kind: 'smile' as const, at: new Date(t).toISOString(), result: 'pass' as const, reasons: [], scores: { face: 1, pulse: 1, response: 1 } });
  store.addCheck('kai', rec());
  t += 31 * 86_400_000;
  store.addCheck('kai', rec());
  assert.equal(store.history('kai').length, 1);
});

test('prompts expire with their window', () => {
  let t = 1_000;
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'lp-')), 's.json'), () => t);
  store.setPrompt('kai', { checkId: 'c', kind: 'smile', prompt: 'p', hint: 'h', endsAt: 11_000 });
  assert.ok(store.prompt('kai'));
  t = 11_001;
  assert.equal(store.prompt('kai'), null);
});
