// HTTP API.
//   Public (anyone, CORS open):  GET /v1/status/:channel    → is this channel verified live right now
//   ShadowTV only (signed):      POST /v1/live              → { channel, whepUrl | null }  the channel went live / ended
//                                GET  /v1/prompt/:channel   → the private prompt for the studio, if one is open
//                                POST /v1/enable            → { channel, on }  the streamer turned Live Proof on or off
//                                GET  /v1/studio/:channel   → { status, prompt } in one call, for the studio panel
//                                GET  /v1/history/:channel  → recent checks, for the streamer
// ShadowTV signs each call with a shared secret: x-lp-ts (epoch ms) and
// x-lp-sig = hex HMAC-SHA256(secret, `${ts}\n${method}\n${path}\n${sha256hex(body)}`), valid for 5 minutes.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Store } from './store.ts';

const MAX_SKEW_MS = 5 * 60_000;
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
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(cors ? { 'access-control-allow-origin': '*' } : {}) });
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

export function makeServer(opts: { store: Store; secret: string; whepHosts: string[]; onLive?: (channel: string, whepUrl: string | null) => void; now?: () => number }) {
  const changed = (channel: string) => opts.onLive?.(channel, null);
  const now = opts.now ?? Date.now;
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      const method = req.method ?? 'GET';
      if (method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' }); return res.end(); }

      const status = path.match(/^\/v1\/status\/([^/]+)$/);
      if (method === 'GET' && status) {
        if (!SLUG.test(status[1])) return send(res, 400, { error: 'bad channel' }, true);
        return send(res, 200, opts.store.status(status[1]), true);
      }
      if (method === 'GET' && path === '/health') return send(res, 200, { ok: true });

      const body = method === 'POST' ? await readBody(req) : '';
      const signed = verify(opts.secret, { method, path, body, ts: req.headers['x-lp-ts'] as string, sig: req.headers['x-lp-sig'] as string }, now());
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
      const hist = path.match(/^\/v1\/history\/([^/]+)$/);
      if (method === 'GET' && hist && SLUG.test(hist[1])) return send(res, 200, { checks: opts.store.history(hist[1]) });
      return send(res, 404, { error: 'not found' });
    } catch {
      return send(res, 400, { error: 'bad request' });
    }
  });
}
