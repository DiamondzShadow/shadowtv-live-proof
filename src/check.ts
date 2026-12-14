// Runs one Live Proof check: watch ~45 s of the broadcast, prompt the streamer privately at a random moment,
// then decide from what SmartSpectra saw. The prompt time is measured on the broadcast's own frame clock, so the
// answer window lines up with the picture viewers saw, not with this server's wall clock.

import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { evaluate, type Challenge, type Verdict } from './evaluate.ts';
import { CHECK, PROMPTS, pickChallenge, promptKinds, type Rng } from './challenge.ts';
import { fromFile, fromRtp, type FrameStream } from './frames.ts';
import { Recorder } from './sensor.ts';
import { watch } from './whep.ts';

export interface Prompt {
  checkId: string;
  kind: Challenge['kind'];
  prompt: string;
  hint: string;
  /** epoch ms when the answer window closes */
  endsAt: number;
}

export interface CheckOutcome extends Verdict {
  id: string;
  kind: Challenge['kind'];
  at: string;
  frames: number;
  /** SDK problems (bad key, no credits); never shown to viewers */
  errors: string[];
}

export interface Source {
  frames: FrameStream;
  close(): Promise<void>;
}

/** A free local UDP port for the RTP hand-off. */
async function freePort(): Promise<number> {
  const s = createSocket('udp4');
  await new Promise<void>((r) => s.bind(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

export async function liveSource(whepUrl: string): Promise<Source> {
  const port = await freePort();
  const session = await watch(whepUrl, port);
  const frames = fromRtp(session.codec, port);
  return { frames, close: async () => { frames.stop(); await session.close(); } };
}

export async function fileSource(path: string): Promise<Source> {
  const frames = fromFile(path);
  return { frames, close: async () => frames.stop() };
}

export async function runCheck(opts: {
  apiKey: string;
  source: () => Promise<Source>;
  rng: Rng;
  /** called when the prompt should appear in the studio, and with null when the window closes */
  onPrompt: (p: Prompt | null) => void;
  now?: () => number;
}): Promise<CheckOutcome> {
  const now = opts.now ?? Date.now;
  const id = randomUUID();
  const challenge = pickChallenge(opts.rng, id, promptKinds());
  const at = new Date(now()).toISOString();
  const rec = new Recorder(opts.apiKey);
  rec.start(); // reaches Running once frames arrive; refused frames are caught in push()
  const src = await opts.source();
  let frames = 0;
  let prompted = false;
  let promptClosed = false;
  let closed = false;

  await new Promise<void>((resolve) => {
    const finish = () => { if (!closed) { closed = true; resolve(); } };
    const guard = setTimeout(finish, CHECK.lengthMs + 20_000); // the stream stalled: decide on what we have
    src.frames.onFrame((rgb, tsUs) => {
      if (closed) return;
      frames++;
      rec.push(rgb, tsUs);
      const ms = tsUs / 1000;
      if (!prompted && ms >= challenge.issuedAt) {
        prompted = true;
        const p = PROMPTS[challenge.kind];
        opts.onPrompt({ checkId: id, kind: challenge.kind, prompt: p.prompt, hint: p.hint, endsAt: now() + challenge.windowMs });
      }
      if (prompted && !promptClosed && ms >= challenge.issuedAt + challenge.windowMs) { promptClosed = true; opts.onPrompt(null); }
      if (ms >= CHECK.lengthMs) { clearTimeout(guard); finish(); }
    });
    src.frames.onEnd(() => { clearTimeout(guard); finish(); });
  });
  if (!promptClosed) opts.onPrompt(null);
  await src.close();
  const { series, errors } = await rec.stop();
  const verdict: Verdict = prompted
    ? evaluate(series, challenge)
    : { result: 'inconclusive', reasons: ['The broadcast ended before the prompt.'], scores: { face: 0, pulse: 0, response: 0 } };
  if (errors.length && verdict.result === 'pass') {
    return { id, kind: challenge.kind, at, frames, errors, result: 'inconclusive', reasons: ['The checker had a problem; this check does not count.'], scores: verdict.scores };
  }
  return { id, kind: challenge.kind, at, frames, errors, ...verdict };
}
