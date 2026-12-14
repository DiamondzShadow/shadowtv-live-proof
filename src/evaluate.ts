// Decides one Live Proof check from what SmartSpectra saw in the broadcast.
//
// A check is about 45 seconds of the live picture. Partway through, the streamer gets a private prompt in their studio
// (take one deep breath, or smile). A real person on camera produces three things a replay or a generated face
// struggles to fake together:
//   1. one face, steadily in view (SmartSpectra's validation status)
//   2. a pulse SmartSpectra can read from the skin, with real confidence
//   3. a visible answer to a prompt the broadcast could not have known in advance, inside the answer window
//
// Pure functions only: no SDK, no network, no clock. The caller passes the recorded series.

/** SmartSpectra ValidationCode values used here (see @smartspectra/node-sdk). */
export const V = { ok: 0, noFace: 1, multipleFaces: 2 } as const;

export type ChallengeKind = 'deep_breath' | 'smile';

export interface Challenge {
  id: string;
  kind: ChallengeKind;
  /** ms from the start of the check when the prompt appeared in the studio */
  issuedAt: number;
  /** how long the streamer has to answer, in ms */
  windowMs: number;
}

/** Everything recorded during one check. Times are ms from the start of the check. */
export interface Series {
  validation: { t: number; code: number }[];
  pulse: { t: number; value: number; confidence: number }[];
  /** chest movement trace (breathing.upperTrace) */
  breath: { t: number; value: number }[];
  /** HAPPY expression score, 0..1 */
  happy: { t: number; score: number }[];
}

export type Result = 'pass' | 'fail' | 'inconclusive';

export interface Verdict {
  result: Result;
  /** plain-language reasons, safe to show the streamer */
  reasons: string[];
  /** 0..1 signals behind the verdict; no vitals (no pulse rate, no breathing rate) */
  scores: { face: number; pulse: number; response: number };
}

export interface Thresholds {
  /** share of validation reports that must be kOk */
  faceShare: number;
  /** pulse confidence SmartSpectra calls stable (its docs: >= 40) */
  pulseConfidence: number;
  /** deep breath: biggest chest swing in the window vs the usual swing before the prompt */
  breathRatio: number;
  /** smile: HAPPY score that counts as a smile, and how far it must rise above the streamer's own baseline */
  smileScore: number;
  smileRise: number;
  /** baseline length before the prompt */
  baselineMs: number;
  /** length of the rolling window used to measure a breath's swing */
  swingMs: number;
}

export const DEFAULTS: Thresholds = {
  faceShare: 0.7,
  pulseConfidence: 40,
  breathRatio: 1.8,
  smileScore: 0.6,
  smileRise: 0.3,
  baselineMs: 12_000,
  swingMs: 4_000,
};

const between = <T extends { t: number }>(xs: T[], from: number, to: number) => xs.filter((x) => x.t >= from && x.t < to);

/** Largest (max - min) of the trace over any `swingMs` window inside [from, to). */
export function maxSwing(trace: { t: number; value: number }[], from: number, to: number, swingMs: number): number {
  const xs = between(trace, from, to);
  let best = 0;
  for (let i = 0; i < xs.length; i++) {
    let lo = xs[i].value;
    let hi = xs[i].value;
    for (let j = i; j < xs.length && xs[j].t - xs[i].t <= swingMs; j++) {
      lo = Math.min(lo, xs[j].value);
      hi = Math.max(hi, xs[j].value);
    }
    best = Math.max(best, hi - lo);
  }
  return best;
}

/** Median of the per-window swings: the streamer's ordinary breathing before the prompt. */
export function typicalSwing(trace: { t: number; value: number }[], from: number, to: number, swingMs: number): number {
  const swings: number[] = [];
  for (let start = from; start + swingMs <= to; start += swingMs / 2) swings.push(maxSwing(trace, start, start + swingMs, swingMs));
  if (!swings.length) return 0;
  swings.sort((a, b) => a - b);
  return swings[Math.floor(swings.length / 2)];
}

export function evaluate(s: Series, c: Challenge, th: Thresholds = DEFAULTS): Verdict {
  const reasons: string[] = [];

  // 1. one face, steadily in view
  const total = s.validation.length;
  const okShare = total ? s.validation.filter((v) => v.code === V.ok).length / total : 0;
  const multiShare = total ? s.validation.filter((v) => v.code === V.multipleFaces).length / total : 0;
  const face = okShare;

  // 2. a pulse with real confidence
  const bestPulse = s.pulse.reduce((m, p) => Math.max(m, p.confidence), 0);
  const pulse = Math.min(1, bestPulse / 100);
  const pulseOk = bestPulse >= th.pulseConfidence;

  // 3. the answer to the prompt, inside its window
  const winFrom = c.issuedAt;
  const winTo = c.issuedAt + c.windowMs;
  let response = 0;
  let responseOk = false;
  let responseKnown = true;
  if (c.kind === 'deep_breath') {
    const base = typicalSwing(s.breath, c.issuedAt - th.baselineMs, c.issuedAt, th.swingMs);
    const peak = maxSwing(s.breath, winFrom, winTo, th.swingMs);
    if (base <= 0 || between(s.breath, winFrom, winTo).length < 3) responseKnown = false;
    else {
      const ratio = peak / base;
      response = Math.min(1, ratio / (th.breathRatio * 1.5));
      responseOk = ratio >= th.breathRatio;
    }
  } else {
    const before = between(s.happy, c.issuedAt - th.baselineMs, c.issuedAt);
    const during = between(s.happy, winFrom, winTo);
    if (!during.length) responseKnown = false;
    else {
      const base = before.length ? before.reduce((a, x) => a + x.score, 0) / before.length : 0;
      const peak = during.reduce((m, x) => Math.max(m, x.score), 0);
      response = Math.max(0, Math.min(1, peak));
      responseOk = peak >= th.smileScore && peak - base >= th.smileRise;
    }
  }

  // Decide. A clear sign of a different person or nobody on camera fails; missing signal is inconclusive, never a pass.
  if (multiShare > 0.3) reasons.push('More than one face was on camera.');
  if (total && okShare < 0.5) reasons.push('No face was steadily in view.');
  if (reasons.length) return { result: 'fail', reasons, scores: { face, pulse, response } };

  if (!total) reasons.push('The broadcast picture could not be read.');
  if (total && okShare < th.faceShare) reasons.push('The face was only in view part of the time.');
  if (!pulseOk) reasons.push('No steady pulse could be read from the picture (low light or heavy compression can cause this).');
  if (!responseKnown) reasons.push('There was not enough picture during the answer window to judge the prompt.');
  else if (!responseOk) reasons.push(c.kind === 'deep_breath' ? 'No deep breath was seen after the prompt.' : 'No smile was seen after the prompt.');

  if (!reasons.length) return { result: 'pass', reasons: ['One face, a real pulse, and the prompt answered on time.'], scores: { face, pulse, response } };
  // The prompt went unanswered while everything else was clear: that is what a replay looks like.
  if (total && okShare >= th.faceShare && responseKnown && !responseOk) return { result: 'fail', reasons, scores: { face, pulse, response } };
  return { result: 'inconclusive', reasons, scores: { face, pulse, response } };
}
