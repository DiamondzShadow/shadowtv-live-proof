// What a check asks of the streamer, and when checks happen. Randomness is injected so tests are repeatable.

import type { Challenge, ChallengeKind } from './evaluate.ts';

export type Rng = () => number; // 0 <= x < 1

export const PROMPTS: Record<ChallengeKind, { prompt: string; hint: string }> = {
  deep_breath: { prompt: 'Take one slow, deep breath now.', hint: 'Let your chest rise. Any time in the window counts.' },
  smile: { prompt: 'Give your viewers a smile now.', hint: 'A real one. Any time in the window counts.' },
};

/** Timing of one check (ms). The prompt lands at a random point so a pre-made response can't be lined up with it. */
export const CHECK = {
  /** whole check: baseline + window + tail */
  lengthMs: 45_000,
  /** earliest and latest moment the prompt can appear (needs a baseline before it) */
  promptFromMs: 14_000,
  promptToMs: 24_000,
  windowMs: 10_000,
};

/** Between checks on one live channel: first one soon after going live, then at random intervals. */
export const SCHEDULE = {
  firstFromMs: 2 * 60_000,
  firstToMs: 5 * 60_000,
  nextFromMs: 8 * 60_000,
  nextToMs: 20 * 60_000,
  /** a verified badge is shown this long after the last passed check */
  verifiedForMs: 25 * 60_000,
};

const between = (rng: Rng, lo: number, hi: number) => Math.round(lo + rng() * (hi - lo));

/** Prompt kinds this deployment uses. LIVE_PROOF_PROMPTS=deep_breath when the SmartSpectra key has no expressions
 *  (metrics a key isn't authorized for are silently left out, which would make every smile check "couldn't tell"). */
export function promptKinds(env = process.env.LIVE_PROOF_PROMPTS): ChallengeKind[] {
  const kinds = (env ?? 'deep_breath,smile').split(',').map((s) => s.trim()).filter((s): s is ChallengeKind => s === 'deep_breath' || s === 'smile');
  return kinds.length ? kinds : ['deep_breath', 'smile'];
}

export function pickChallenge(rng: Rng, id: string, kinds: ChallengeKind[] = ['deep_breath', 'smile']): Challenge {
  const r = rng();
  const kind: ChallengeKind = kinds[Math.min(kinds.length - 1, Math.floor(r * kinds.length))];
  return { id, kind, issuedAt: between(rng, CHECK.promptFromMs, CHECK.promptToMs), windowMs: CHECK.windowMs };
}

export function nextCheckDelay(rng: Rng, first: boolean): number {
  return first ? between(rng, SCHEDULE.firstFromMs, SCHEDULE.firstToMs) : between(rng, SCHEDULE.nextFromMs, SCHEDULE.nextToMs);
}
