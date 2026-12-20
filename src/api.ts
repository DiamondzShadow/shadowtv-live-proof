// HTTP API.
//   Public (anyone, CORS open):  GET /v1/status/:channel    → is this channel verified live right now
//   ShadowTV only (signed):      POST /v1/live              → { channel, whepUrl | null }  the channel went live / ended
//                                GET  /v1/prompt/:channel   → the private prompt for the studio, if one is open
//                                POST /v1/enable            → { channel, on }  the streamer turned Live Proof on or off
//                                GET  /v1/studio/:channel   → { status, prompt } in one call, for the studio panel
//                                GET  /v1/history/:channel  → recent checks, for the streamer
// Screening Room:
//   Signed:  POST /v1/screenings {channel, title, videoUrl, runtimeSec} → {id, code}
//            GET  /v1/screenings?channel=…                 → the channel's screenings
//            GET  /v1/screenings/:id/results?channel=…     → curve + moments (locked under 3 viewers)
//            POST /v1/screenings/:id/delete {channel}      → deletes it and everything collected for it
//            GET  /v1/channel/:ch/attention                → every tested video, ranked by how well it held people
//   Public, with the join code (the viewer app):
//            POST /v1/join/:id {code}                      → title, video URL, runtime
//            POST /v1/join/:id/reactions {code, viewer, samples}
// ShadowTV signs each call with a shared secret: x-lp-ts (epoch ms) and
// x-lp-sig = hex HMAC-SHA256(secret, `${ts}\n${method}\n${path+query}\n${sha256hex(body)}`), valid for 5 minutes.

import { clientIp, viewerNet } from './screeningNet.ts';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Store } from './store.ts';
import type { ScreeningStore } from './screeningStore.ts';

const MAX_SKEW_MS = 5 * 60_000;

const SCREENING_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Screening Room · Shadow Live</title>
<body style="margin:0;background:#0c0b0a;color:#ede6da;font:15px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh">
<main style="max-width:540px;padding:32px"><p style="font:500 11px ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase;color:#c4902a">Screening Room · Shadow Live</p>
<h1 style="font:italic 400 30px/1.2 Georgia,serif;margin:0 0 16px">You’re invited to watch a cut before it premieres.</h1>
<ol style="padding-left:20px">
<li><a style="color:#c4902a" href="https://github.com/DiamondzShadow/shadowtv-live-proof/releases/latest">Download the Screening Room app</a> for Mac (Apple Silicon) or Windows, and open it.</li>
<li>Copy this page’s whole address from your browser’s address bar, including everything after the #.</li>
<li>Paste it into the app and press Open the screening.</li>
</ol>
<p style="color:rgba(237,230,218,.6)">First time on a Mac: if macOS says it can’t check the app, open System Settings → Privacy &amp; Security, scroll down and click Open Anyway. On Windows, click More info → Run anyway.</p>
<p style="color:rgba(237,230,218,.6)">Your reactions are read on your own computer. Only anonymous, second-by-second changes are shared, and the creator sees only the room’s average once 3 or more people have watched.</p></main></body></html>`;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function sign(secret: string, ts: number, method: string, path: string, body: string): string {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', secret).update(`${ts}\n${method}\n${path}\n${bodyHash}`).digest('hex');
}

export function verify(secret: string, req: { method: string; path: string; body: string; ts?: string; sig?: string }, now = Date.now()): boolean {
  const ts = Number(req.ts);
  if (!req.sig || !Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_MS) return false;
  const want = Buffer.from(sign(secret, ts, req.method, req.path, req.body), 'hex');
  const got = Buffer.from(req.sig, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Only playback URLs on hosts we trust are watched, so a leaked secret can't point the checker at an arbitrary server. */
export function allowedWhep(url: string, hosts: string[]): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function send(res: ServerResponse, code: number, body: unknown, cors = false) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(cors ? { 'access-control-allow-origin': '*' } : {}) });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, limit = 16_384): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function makeServer(opts: { store: Store; screenings?: ScreeningStore; screeningSdkKey?: string; secret: string; whepHosts: string[]; onLive?: (channel: string, whepUrl: string | null) => void; now?: () => number }) {
  const changed = (channel: string) => opts.onLive?.(channel, null);
  const now = opts.now ?? Date.now;
  return createServer(async (req, res) => {
    try {
      // URL parsing turns \ into /, which would let a request reach a route through a path the web proxy's rules don't
      // match (and so skip the headers it sets there). No real client sends one.
      if ((req.url ?? '').includes('\\')) return send(res, 400, { error: 'bad path' });
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      const method = req.method ?? 'GET';
      if (method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }

      const status = path.match(/^\/v1\/status\/([^/]+)$/);
      if (method === 'GET' && status) {
        if (!SLUG.test(status[1])) return send(res, 400, { error: 'bad channel' }, true);
        return send(res, 200, opts.store.status(status[1]), true);
      }
      if (method === 'GET' && path === '/health') return send(res, 200, { ok: true });
      // A join link opened in a browser: explain where it goes. Browsers never send the #fragment (the code) to a server.
      if (method === 'GET' && /^\/screening\/[a-f0-9]{16}$/.test(path)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff' });
        return res.end(SCREENING_PAGE);
      }

      // Screening Room, viewer side: the join code is the key.
      const join = path.match(/^\/v1\/join\/([a-f0-9]{16})(\/reactions)?$/);
      if (join && opts.screenings) {
        if (method === 'POST' && !join[2]) {
          // The code travels in the body, never in the URL, so it can't end up in an access log.
          const j = JSON.parse(await readBody(req, 4_096)) as { code?: unknown };
          const sc = opts.screenings.join(join[1], typeof j.code === 'string' ? j.code : '');
          // The SmartSpectra key the viewer's app measures with, so invited viewers set nothing up. Only someone holding
          // this screening's code gets it.
          return sc ? send(res, 200, { title: sc.title, videoUrl: sc.videoUrl, runtimeSec: sc.runtimeSec, sdkKey: opts.screeningSdkKey ?? '' }, true) : send(res, 404, { error: 'not found' }, true);
        }
        if (method === 'POST' && join[2]) {
          const j = JSON.parse(await readBody(req, 64_000)) as { code?: string; viewer?: string; samples?: unknown[] };
          const ip = clientIp(req.headers, req.socket.remoteAddress);
          const r = opts.screenings.react(join[1], j.code ?? '', j.viewer ?? '', j.samples ?? [], viewerNet(ip));
          return 'error' in r ? send(res, r.error === 'not found' ? 404 : r.error === 'slow down' ? 429 : r.error.startsWith('network') ? 409 : 400, r, true) : send(res, 200, r, true);
        }
      }

      const body = method === 'POST' ? await readBody(req) : '';
      const signed = verify(opts.secret, { method, path: path + url.search, body, ts: req.headers['x-lp-ts'] as string, sig: req.headers['x-lp-sig'] as string }, now());
      if (!signed) return send(res, 401, { error: 'unsigned' });

      if (method === 'POST' && path === '/v1/live') {
        const j = JSON.parse(body) as { channel?: string; whepUrl?: string | null };
        if (!j.channel || !SLUG.test(j.channel)) return send(res, 400, { error: 'bad channel' });
        if (j.whepUrl != null && !allowedWhep(j.whepUrl, opts.whepHosts)) return send(res, 400, { error: 'playback host not allowed' });
        opts.store.setLive(j.channel, j.whepUrl ?? null);
        opts.onLive?.(j.channel, j.whepUrl ?? null);
        return send(res, 200, opts.store.status(j.channel));
      }
      if (method === 'POST' && path === '/v1/enable') {
        const j = JSON.parse(body) as { channel?: string; on?: boolean };
        if (!j.channel || !SLUG.test(j.channel) || typeof j.on !== 'boolean') return send(res, 400, { error: 'bad request' });
        opts.store.setEnabled(j.channel, j.on);
        changed(j.channel);
        return send(res, 200, opts.store.status(j.channel));
      }
      const studio = path.match(/^\/v1\/studio\/([^/]+)$/);
      if (method === 'GET' && studio && SLUG.test(studio[1])) return send(res, 200, { status: opts.store.status(studio[1]), prompt: opts.store.prompt(studio[1]) });
      const prompt = path.match(/^\/v1\/prompt\/([^/]+)$/);
      if (method === 'GET' && prompt && SLUG.test(prompt[1])) return send(res, 200, { prompt: opts.store.prompt(prompt[1]) });
      if (opts.screenings && path === '/v1/screenings') {
        if (method === 'POST') {
          const j = JSON.parse(body) as { channel?: string; title?: string; videoUrl?: string; runtimeSec?: number };
          const ok = j.channel && SLUG.test(j.channel) && typeof j.title === 'string' && j.title.trim().length >= 1 && j.title.length <= 80
            && typeof j.videoUrl === 'string' && /^https:\/\//.test(j.videoUrl) && j.videoUrl.length <= 2000
            && Number.isInteger(j.runtimeSec) && j.runtimeSec! > 0 && j.runtimeSec! <= 4 * 3600;
          if (!ok) return send(res, 400, { error: 'bad screening' });
          return send(res, 200, opts.screenings.create(j.channel!, j.title!.trim(), j.videoUrl!, j.runtimeSec!));
        }
        if (method === 'GET') {
          const ch = url.searchParams.get('channel') ?? '';
          return SLUG.test(ch) ? send(res, 200, { screenings: opts.screenings.list(ch) }) : send(res, 400, { error: 'bad channel' });
        }
      }
      const del = path.match(/^\/v1\/screenings\/([a-f0-9]{16})\/delete$/);
      if (opts.screenings && method === 'POST' && del) {
        const j = JSON.parse(body) as { channel?: string };
        return opts.screenings.remove(del[1], j.channel ?? '') ? send(res, 200, { deleted: true }) : send(res, 404, { error: 'not found' });
      }
      const resu = path.match(/^\/v1\/screenings\/([a-f0-9]{16})\/results$/);
      if (opts.screenings && method === 'GET' && resu) {
        const r = opts.screenings.results(resu[1], url.searchParams.get('channel') ?? '');
        return r ? send(res, 200, r) : send(res, 404, { error: 'not found' });
      }
      const att = path.match(/^\/v1\/channel\/([^/]+)\/attention$/);
      if (opts.screenings && method === 'GET' && att) return SLUG.test(att[1]) ? send(res, 200, opts.screenings.channelAttention(att[1])) : send(res, 400, { error: 'bad channel' });
      const hist = path.match(/^\/v1\/history\/([^/]+)$/);
      if (method === 'GET' && hist && SLUG.test(hist[1])) return send(res, 200, { checks: opts.store.history(hist[1]) });
      return send(res, 404, { error: 'not found' });
    } catch {
      return send(res, 400, { error: 'bad request' });
    }
  });
}
