import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { makeServer, sign } from '../src/api.ts';
import { Store } from '../src/store.ts';
import { ScreeningStore } from '../src/screeningStore.ts';

const SECRET = 'z'.repeat(40);

async function setup() {
  let t = 1_000_000;
  const dir = mkdtempSync(join(tmpdir(), 'sr-'));
  const screenings = new ScreeningStore(join(dir, 'sc.json'), () => t);
  const server = makeServer({ store: new Store(join(dir, 's.json')), screenings, secret: SECRET, whepHosts: ['cloudflarestream.com'] });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: object, signed = false) => {
    const b = body ? JSON.stringify(body) : '';
    const headers: Record<string, string> = { 'content-type': 'application/json' };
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
    assert.equal((await call('GET', `/v1/join/${id}?code=wrong`)).status, 404);
    const j = await call('GET', `/v1/join/${id}?code=${code}`);
    assert.equal(j.json.title, 'First cut');
    assert.equal(j.cors, '*', 'the desktop app can call it');
    const samples = Array.from({ length: 60 }, (_, s) => ({ s, dp: s > 30 ? 12 : 0, a: 1, h: 0.2 }));
    for (const v of ['viewer_aaaaaaaaaaaaaaaa', 'viewer_bbbbbbbbbbbbbbbb']) {
      const r = await call('POST', `/v1/join/${id}/reactions`, { code, viewer: v, samples });
      assert.equal(r.json.counted, 60);
    }
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_bbbbbbbbbbbbbbbb', samples })).status, 429, 'too fast');
    tick(5000);
    assert.equal((await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_bbbbbbbbbbbbbbbb', samples })).json.counted, 0, 'no double counting');
    const locked = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(locked.json.locked, true);
    assert.equal(locked.json.curve, undefined, 'no numbers while locked');
    await call('POST', `/v1/join/${id}/reactions`, { code, viewer: 'viewer_cccccccccccccccc', samples });
    const open = await call('GET', `/v1/screenings/${id}/results?channel=kai`, undefined, true);
    assert.equal(open.json.locked, false);
    assert.equal(open.json.viewers, 3);
    assert.equal(open.json.curve.length, 10);
    assert.equal((await call('GET', `/v1/screenings/${id}/results?channel=someone-else`, undefined, true)).status, 404, 'only the owner channel');
    assert.equal((await call('GET', `/v1/screenings?channel=kai`, undefined, true)).json.screenings.length, 1);
    assert.equal((await call('POST', `/v1/screenings/${id}/delete`, { channel: 'someone-else' }, true)).status, 404, 'only the owner deletes');
    assert.equal((await call('POST', `/v1/screenings/${id}/delete`, { channel: 'kai' }, true)).json.deleted, true);
    assert.equal((await call('GET', `/v1/join/${id}?code=${code}`)).status, 404, 'gone');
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
