import { createHmac } from 'node:crypto';
// Live Proof service. Env:
//   SMARTSPECTRA_API_KEY  Presage SmartSpectra developer key
//   LIVE_PROOF_SECRET     shared with the ShadowTV server, for signed calls
//   LIVE_PROOF_PORT       default 8787 (bind to 127.0.0.1; put a TLS proxy in front)
//   LIVE_PROOF_DATA       default ./data/live-proof.json
//   WHEP_HOSTS            comma-separated playback hosts allowed, default cloudflarestream.com
//   SCREENING_SDK_KEY     SmartSpectra key handed to Screening Room viewers' apps (best a separate, revocable key);
//                         unset = viewers can watch but not share reactions

import { makeServer } from './api.ts';
import { liveSource, runCheck } from './check.ts';
import { Scheduler } from './scheduler.ts';
import { Store } from './store.ts';
import { ScreeningStore } from './screeningStore.ts';

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is not set`); return v; };
const apiKey = need('SMARTSPECTRA_API_KEY');
const secret = need('LIVE_PROOF_SECRET');
if (secret.length < 32) throw new Error('LIVE_PROOF_SECRET must be at least 32 characters');
const port = Number(process.env.LIVE_PROOF_PORT ?? 8787);
const whepHosts = (process.env.WHEP_HOSTS ?? 'cloudflarestream.com').split(',').map((s) => s.trim()).filter(Boolean);

const store = new Store(process.env.LIVE_PROOF_DATA ?? 'data/live-proof.json');
const scheduler = new Scheduler(store, (_slug, whepUrl, onPrompt) => runCheck({ apiKey, source: () => liveSource(whepUrl), rng: Math.random, onPrompt }));
// The key for viewers' network tags is derived from the service secret, so it is never in the screenings file and
// a copy of that file alone can't be matched against network prefixes.
const screenings = new ScreeningStore(process.env.SCREENING_DATA ?? 'data/screenings.json', Date.now, createHmac('sha256', secret).update('screening-net').digest('hex'));
// The key the Screening Room app uses on viewers' computers. It is handed to anyone holding a screening's link, so it is
// only ever SCREENING_SDK_KEY, set on purpose (ideally a separate key, revocable on its own); never a silent fallback. Without one, viewers can watch but not share.
const screeningSdkKey = process.env.SCREENING_SDK_KEY || undefined;
if (!screeningSdkKey) console.log(JSON.stringify({ ts: new Date().toISOString(), msg: 'SCREENING_SDK_KEY not set: Screening Room viewers can watch but not share reactions' }));
const server = makeServer({ store, screenings, screeningSdkKey, secret, whepHosts, onLive: () => scheduler.sync() });

server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), msg: 'live-proof listening', port, live: store.liveChannels().length }));
  scheduler.sync();
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { scheduler.stop(); screenings.flush(); server.close(() => process.exit(0)); });
