import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { makeServer, sign } from '../src/api.ts';
import { Store } from '../src/store.ts';
import { ScreeningStore } from '../src/screeningStore.ts';

const SECRET = 'z'.repeat(40);

async function setup() {
  let t = 1_000_000;
  const dir = mkdtempSync(join(tmpdir(), 'sr-'));
  const screenings = new ScreeningStore(join(dir, 'sc.json'), () => t);
  const server = makeServer({ store: new Store(join(dir, 's.json')), screenings, screeningSdkKey: 'test-sdk-key', secret: SECRET, whepHosts: ['cloudflarestream.com'] });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: object, signed = false, extra: Record<string, string> = {}) => {
    const b = body ? JSON.stringify(body) : '';
    const headers: Record<string, string> = { 'content-type': 'application/json', ...extra };
    if (signed) { const ts = Date.now(); headers['x-lp-ts'] = String(ts); headers['x-lp-sig'] = sign(SECRET, ts, method, path, b); }
    const r = await fetch(base + path, { method, headers, body: method === 'POST' ? b : undefined });
    return { status: r.status, json: (await r.json()) as any, cors: r.headers.get('access-control-allow-origin') };
  };
  return { server, call, tick: (ms: number) => { t += ms; }, screenings };
}

test('screening: create (signed), join with code, react, stay locked under 3 viewers, then open', async () => {
  const { server, call, tick, screenings } = await setup();
  try {
    const bad = await call('POST', '/v1/screenings', { channel: 'kai', title: 'Cut', videoUrl: 'http://x/cut.mp4', runtimeSec: 600 }, true);
    assert.equal(bad.status, 400, 'https only');
    assert.equal((await call('POST', '/v1/screenings', { channel: 'kai', title: 'Cut', videoUrl: 'https://x/cut.mp4', runtimeSec: 600 })).status, 401, 'unsigned');
    const c = await call('POST', '/v1/screenings', { channel: 'kai', title: 'First cut', videoUrl: 'https://x/cut.mp4', runtimeSec: 600 }, true);
    assert.equal(c.status, 200);
    const { id, code } = c.json;
    assert.equal((await call('POST', `/v1/join/${id}`, { code: 'wrong' })).status, 404);
    assert.equal((await call('GET', `/v1/join/${id}?code=${code}`)).status, 401, 'no code in URLs');
    const j = await call('POST', `/v1/join/${id}`, { code });
    assert.equal(j.json.title, 'First cut');
    assert.equal(j.json.sdkKey, 'test-sdk-key', 'the app gets its key from the screening');
    assert.equal(j.cors, '*', 'the desktop app can call it');
    const samples = Array.from({ length: 60 }, (_, s) => ({ s, dp: s > 30 ? 12 : 0, a: 1, h: 0.2, q: s < 10 ? 'light' : 'ok' }));
    for (const [v, ip] of [['viewer_aaaaaaaaaaaaaaaa', '198.51.100.7'], ['viewer_bbbbbbbbbbbbbbbb', '203.0.113.9']]) {
      const r = await call('POST', `/v1/join/${id}/reactions`, { code, viewer: v, samples }, false, { 'x-lp-edge': ip });
      assert.equal(r.json.counted, 60);
    }
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_bbbbbbbbbbbbbbbb', samples }, false, { 'x-lp-edge': '203.0.113.9' })).status, 429, 'too fast');
    tick(5000);
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_bbbbbbbbbbbbbbbb', samples }, false, { 'x-lp-edge': '203.0.113.9' })).json.counted, 0, 'no double counting');
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_bbbbbbbbbbbbbbbb', samples }, false, { 'x-lp-edge': '192.0.2.200' })).status, 409, 'a viewer stays on its network');
    const locked = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(locked.json.locked, true);
    assert.equal(locked.json.curve, undefined, 'no numbers while locked');
    assert.equal(locked.json.readiness, undefined, 'no camera tips while locked');
    assert.equal(locked.json.cameraIssues, undefined, 'no camera tips while locked');
    await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_cccccccccccccccc', samples }, false, { 'x-lp-edge': '192.0.2.44' });
    const open = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(open.json.locked, false);
    assert.deepEqual(open.json.cameraIssues, { light: 0.2 }, 'camera tips with results: shares, no ok');
    assert.equal(open.json.viewers, 3);
    assert.equal((await call('GET', '/v1/channel/kai/attention')).status, 401, 'the dashboard needs a signature');
    const dash = (await call('GET', '/v1/channel/kai/attention', undefined, true)).json;
    assert.equal(dash.summary.tested, 1);
    assert.equal(dash.videos[0].locked, false);
    assert.deepEqual(dash.videos[0].retention, [1, null, null, null, null, null, null, null, null, null], 'everyone watched the first minute of ten, then left');
    assert.equal(dash.videos[0].losesAt, 60);
    assert.equal(dash.videos[0].eyesOn, 1);
    assert.equal(open.json.curve.length, 10);
    assert.equal((await call('GET', `/v1/screenings/${id}/results?channel=someone-else`, undefined, true)).status, 404, 'only the owner channel');
    assert.equal((await call('GET', `/v1/screenings?channel=kai`, undefined, true)).json.screenings.length, 1);
    assert.equal((await call('POST', `/v1/screenings/${id}/delete`, { channel: 'someone-else' }, true)).status, 404, 'only the owner deletes');
    assert.equal((await call('POST', `/v1/screenings/${id}/delete`, { channel: 'kai' }, true)).json.deleted, true);
    assert.equal((await call('POST', `/v1/join/${id}`, { code })).status, 404, 'gone');
    screenings.flush();
  } finally { server.close(); }
});

test('signatures cover the query string', async () => {
  const { server, call } = await setup();
  try {
    const ts = Date.now();
    const sig = sign(SECRET, ts, 'GET', '/v1/screenings?channel=kai', '');
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/screenings?channel=other`, { headers: { 'x-lp-ts': String(ts), 'x-lp-sig': sig } });
    assert.equal(r.status, 401);
  } finally { server.close(); }
});

test('fake viewers with no real readings never unlock results', async () => {
  const { server, call, tick } = await setup();
  try {
    const { id, code } = (await call('POST', '/v1/screenings', { channel: 'kai', title: 'Cut', videoUrl: 'https://x/cut.mp4', runtimeSec: 600 }, true)).json;
    for (let i = 0; i < 5; i++) await call('POST', `/v1/join/${id}/reactions`, { code, viewer: `phantom_${String(i).padStart(12, '0')}`, samples: [] }, false, { 'x-lp-edge': `198.51.${i}.1` });
    // one more fake that sends attention only, never a pulse reading
    await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'phantom_attention_only', samples: Array.from({ length: 100 }, (_, s) => ({ s, a: 1, dp: null })) }, false, { 'x-lp-edge': '198.51.9.1' });
    tick(5000);
    const real = Array.from({ length: 90 }, (_, s) => ({ s, dp: 5, a: 1, h: 0.3 }));
    await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'one_real_viewer_0001', samples: real }, false, { 'x-lp-edge': '203.0.113.77' });
    const r = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(r.json.locked, true, 'one real viewer plus fakes stays locked');
    assert.equal(r.json.viewers, 1);
  } finally { server.close(); }
});

test('one viewer per network; a viewer stays on its network; spoofed headers and backslash paths are refused', async () => {
  const { server, call, tick } = await setup();
  try {
    const { id, code } = (await call('POST', '/v1/screenings', { channel: 'kai', title: 'Cut', videoUrl: 'https://x/cut.mp4', runtimeSec: 600 }, true)).json;
    const samples = Array.from({ length: 60 }, (_, s) => ({ s, dp: 4, a: 1, h: 0.2 }));
    const post = (viewer: string, h: Record<string, string>) => call('POST', `/v1/join/${id}/reactions`, { code, viewer, samples }, false, h);
    // Straight at the origin (not Cloudflare) with made-up CF-Connecting-IPs: all one network, so one viewer.
    assert.equal((await post('fake_aaaaaaaaaaaaaaaa', { 'x-lp-edge': '203.0.113.50', 'cf-connecting-ip': '1.1.1.1' })).json.counted, 60);
    assert.equal((await post('fake_bbbbbbbbbbbbbbbb', { 'x-lp-edge': '203.0.113.50', 'cf-connecting-ip': '8.8.8.8' })).status, 409, 'network taken');
    assert.equal((await post('fake_cccccccccccccccc', { 'x-lp-edge': '203.0.113.51' })).status, 409, 'same /24 is the same network');
    // An empty post claims nothing, so it can't block a real viewer's network.
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'squat_gggggggggggggggg', samples: [] }, false, { 'x-lp-edge': '192.0.2.150' })).status, 200);
    // Join through one network, then post from another: refused.
    assert.equal((await post('hop_dddddddddddddddd', { 'x-lp-edge': '172.64.1.2', 'cf-connecting-ip': '198.51.100.20' })).json.counted, 60);
    tick(5000);
    assert.equal((await post('hop_dddddddddddddddd', { 'x-lp-edge': '172.64.1.2', 'cf-connecting-ip': '192.0.2.9' })).status, 409, 'network changed');
    // The same viewer may add its other address family (dual stack) without counting twice.
    assert.equal((await post('hop_dddddddddddddddd', { 'x-lp-edge': '2606:4700::1', 'cf-connecting-ip': '2001:db8:abcd:12::5' })).status, 200);
    let r = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(r.json.locked, true);
    assert.equal(r.json.viewers, 2);
    // A path with backslashes never reaches a route.
    // (fetch would rewrite the backslashes, so send the raw request line.)
    const port = (server.address() as AddressInfo).port;
    const status = await new Promise<number>((done, fail) => {
      const rq = request({ host: '127.0.0.1', port, method: 'POST', path: `/v1\\join\\${id}\\reactions`, headers: { 'content-type': 'application/json', 'x-lp-edge': '172.64.1.9', 'cf-connecting-ip': '192.0.2.99' } }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      rq.on('error', fail);
      rq.end(JSON.stringify({ code, viewer: 'bs_eeeeeeeeeeeeeeee', samples }));
    });
    assert.equal(status, 400);
    assert.equal((await post('real_ffffffffffffffff', { 'x-lp-edge': '172.64.1.3', 'cf-connecting-ip': '192.0.2.44' })).json.counted, 60);
    r = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(r.json.locked, false, 'three networks, three viewers');
    assert.equal(r.json.viewers, 3);
  } finally { server.close(); }
});
