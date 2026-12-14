// Runs one Live Proof check from the command line, against a live WHEP URL or a video file.
//   SMARTSPECTRA_API_KEY=... npm run check -- --file demo.mp4 [--prompt-at 15]
//   SMARTSPECTRA_API_KEY=... npm run check -- --whep https://customer-xxx.cloudflarestream.com/.../webRTC/play
// With --file there is no studio to show the prompt in, so it is printed; record the clip answering it at that second.

import { fileSource, liveSource, runCheck } from './check.ts';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const apiKey = process.env.SMARTSPECTRA_API_KEY;
if (!apiKey) throw new Error('SMARTSPECTRA_API_KEY is not set');
const file = arg('--file');
const whep = arg('--whep');
if (!file === !whep) throw new Error('give exactly one of --file or --whep');

// --prompt-at fixes the prompt time (seconds) so a pre-recorded test clip can answer it; --kind picks the prompt.
const promptAt = arg('--prompt-at');
const kind = arg('--kind');
let draws = 0;
const rng = () => {
  draws++;
  if (draws === 1 && kind) return kind === 'smile' ? 0.9 : 0.1;
  if (draws === 2 && promptAt) return Math.min(1, Math.max(0, (Number(promptAt) * 1000 - 14_000) / 10_000));
  return Math.random();
};

const out = await runCheck({
  apiKey,
  source: () => (file ? fileSource(file) : liveSource(whep!)),
  rng,
  onPrompt: (p) => console.log(JSON.stringify(p ? { prompt: p.prompt, kind: p.kind, until: new Date(p.endsAt).toISOString() } : { prompt: 'closed' })),
});
console.log(JSON.stringify({ result: out.result, reasons: out.reasons, scores: out.scores, frames: out.frames, errors: out.errors }, null, 2));
