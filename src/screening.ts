// Screening Room: how a test audience reacted to a cut, second by second.
//
// Each opted-in viewer's app measures on their own computer and sends, for each second of the film it played:
//   dp  pulse change vs that viewer's own baseline, in percent (rounded, clamped to ±50)
//   a   eyes on screen: 1 if one face was steadily in view, else 0
//   h   HAPPY expression score, 0..1 (rounded to 0.1)
//   q   which camera tip was showing (a reason from READINESS, e.g. 'light'); kept only as room-level counts
// No pulse rate, no face, no name. The server keeps only running totals per second (no per-viewer rows), and the
// creator sees results only once at least MIN_VIEWERS different viewers have contributed.

export const MIN_VIEWERS = 3;
export const MAX_RUNTIME_SEC = 4 * 3600;

/** Why a face could or couldn't be read, as SmartSpectra's readiness codes grouped into what the viewer can fix. */
export const READINESS = ['ok', 'no_face', 'many_faces', 'framing', 'light', 'motion', 'camera', 'other'] as const;
export type Readiness = typeof READINESS[number];

export interface Sample { s: number; dp: number | null; a: 0 | 1; h: number | null; q?: Readiness }

/** Per-second running totals. Arrays indexed by second of the film. */
export interface Totals {
  dpSum: number[]; dpN: number[];
  aSum: number[]; aN: number[];
  hSum: number[]; hN: number[];
  /** seconds of the whole room per readiness reason (no per-second or per-viewer split) */
  why?: Partial<Record<Readiness, number>>;
}

export const emptyTotals = (): Totals => ({ dpSum: [], dpN: [], aSum: [], aN: [], hSum: [], hN: [] });

/** Validates and normalizes one viewer sample; null when it can't be trusted. */
export function clean(x: unknown, runtimeSec: number): Sample | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const s = Number(o.s);
  if (!Number.isInteger(s) || s < 0 || s >= Math.min(runtimeSec, MAX_RUNTIME_SEC)) return null;
  const a = o.a === 1 ? 1 : o.a === 0 ? 0 : null;
  if (a === null) return null;
  const dpRaw = o.dp == null ? null : Number(o.dp);
  const hRaw = o.h == null ? null : Number(o.h);
  const dp = dpRaw == null || !Number.isFinite(dpRaw) ? null : Math.max(-50, Math.min(50, Math.round(dpRaw)));
  const h = hRaw == null || !Number.isFinite(hRaw) ? null : Math.max(0, Math.min(1, Math.round(hRaw * 10) / 10));
  const q = typeof o.q === 'string' && (READINESS as readonly string[]).includes(o.q) ? (o.q as Readiness) : undefined;
  return q ? { s, dp, a, h, q } : { s, dp, a, h };
}

/**
 * The room's camera problems, as each group's share of all the room's seconds, rounded to 10%, without 'ok' (which
 * would equal eyes-on-screen time). Shown only with unlocked results; groups under 5% are left out.
 */
export function cameraIssues(t: Totals): Partial<Record<Readiness, number>> {
  const why = t.why ?? {};
  const total = Object.values(why).reduce((a, b) => a + (b ?? 0), 0);
  const out: Partial<Record<Readiness, number>> = {};
  if (!total) return out;
  for (const q of READINESS) {
    if (q === 'ok') continue;
    const share = Math.round(((why[q] ?? 0) / total) * 10) / 10;
    if (share > 0) out[q] = share;
  }
  return out;
}

export function add(t: Totals, x: Sample) {
  const inc = (sum: number[], n: number[], v: number) => { sum[x.s] = (sum[x.s] ?? 0) + v; n[x.s] = (n[x.s] ?? 0) + 1; };
  if (x.dp != null) inc(t.dpSum, t.dpN, x.dp);
  inc(t.aSum, t.aN, x.a);
  if (x.h != null) inc(t.hSum, t.hN, x.h);
  if (x.q) { t.why ??= {}; t.why[x.q] = (t.why[x.q] ?? 0) + 1; }
}

export interface Point { s: number; pulse: number | null; attention: number | null; happy: number | null }

/**
 * Averages per bucket of `bucketSec` seconds (60 for the minute-by-minute chart). A second only counts toward a value
 * when at least `min` viewers contributed to it, so no published number ever rests on fewer than `min` people.
 */
export function curve(t: Totals, runtimeSec: number, bucketSec = 60, min = MIN_VIEWERS): Point[] {
  const out: Point[] = [];
  for (let start = 0; start < runtimeSec; start += bucketSec) {
    let dS = 0, dN = 0, aS = 0, aN = 0, hS = 0, hN = 0;
    for (let s = start; s < Math.min(runtimeSec, start + bucketSec); s++) {
      if ((t.dpN[s] ?? 0) >= min) { dS += t.dpSum[s]; dN += t.dpN[s]; }
      if ((t.aN[s] ?? 0) >= min) { aS += t.aSum[s]; aN += t.aN[s]; }
      if ((t.hN[s] ?? 0) >= min) { hS += t.hSum[s]; hN += t.hN[s]; }
    }
    out.push({ s: start, pulse: dN ? dS / dN : null, attention: aN ? aS / aN : null, happy: hN ? hS / hN : null });
  }
  return out;
}

/** What the creator sees: rounded, so comparing results before and after one person watched reveals little. */
export function publish(p: Point): Point {
  const r = (v: number | null, step: number) => (v == null ? null : Number((Math.round(v / step) * step).toFixed(2)));
  return { s: p.s, pulse: r(p.pulse, 1), attention: r(p.attention, 0.05), happy: r(p.happy, 0.05) };
}

export interface Moment { s: number; kind: 'landed' | 'drifted'; pulse: number | null; attention: number | null }

/**
 * Where the room reacted: the biggest pulse rises (landed) and the deepest drops in eyes-on-screen (drifted),
 * at least `gapSec` apart, from a `smoothSec` rolling average so one twitchy second doesn't count.
 */
export function moments(t: Totals, runtimeSec: number, opts = { smoothSec: 15, gapSec: 120, max: 3, min: MIN_VIEWERS }): Moment[] {
  const per = curve(t, runtimeSec, 1, opts.min);
  const roll = (k: 'pulse' | 'attention') => per.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - opts.smoothSec); j <= Math.min(per.length - 1, i + opts.smoothSec); j++) {
      const v = per[j][k];
      if (v != null) { sum += v; n++; }
    }
    return n ? sum / n : null;
  });
  const p = roll('pulse');
  const a = roll('attention');
  const pick = (vals: (number | null)[], better: (x: number, y: number) => boolean, ok: (v: number) => boolean) => {
    const idx = vals.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v != null && ok(x.v)).sort((x, y) => (better(x.v, y.v) ? -1 : 1));
    const chosen: number[] = [];
    for (const { i } of idx) if (chosen.every((c) => Math.abs(c - i) >= opts.gapSec)) { chosen.push(i); if (chosen.length >= opts.max) break; }
    return chosen;
  };
  const meanA = (() => { const xs = a.filter((v): v is number => v != null); return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : 1; })();
  const landed = pick(p, (x, y) => x > y, (v) => v >= 5); // the room's pulse up 5% or more
  const drifted = pick(a, (x, y) => x < y, (v) => v <= meanA - 0.15); // eyes on screen 15 points under the film's own average
  return [
    ...landed.map((s) => ({ s, kind: 'landed' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
    ...drifted.slice(0, 2).map((s) => ({ s, kind: 'drifted' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
  ].sort((x, y) => x.s - y.s);
}

export interface VideoAttention {
  /**
   * share of the starting audience still watching, per minute, rounded to 10%; a minute with fewer than MIN_VIEWERS
   * still watching is null (shown as "under 3"); the whole list is null when fewer than MIN_VIEWERS started
   */
  retention: (number | null)[] | null;
  /** eyes on screen across the whole video (seconds with 3+ viewers), rounded to 5 points */
  eyesOn: number | null;
  /** average pulse change across the video (seconds with 3+ viewers), whole percent */
  pulseLift: number | null;
  /** first minute where under 70% of the starting audience (or under MIN_VIEWERS) is still watching, in seconds; null if never */
  losesAt: number | null;
}

/** One video's attention summary for the channel dashboard: shown only when 3+ viewers started, every value rounded. */
export function videoAttention(t: Totals, runtimeSec: number, min = MIN_VIEWERS): VideoAttention {
  const minutes = Math.max(1, Math.ceil(runtimeSec / 60));
  const present = Array.from({ length: minutes }, (_, m) => {
    let most = 0;
    for (let s = m * 60; s < Math.min(runtimeSec, (m + 1) * 60); s++) most = Math.max(most, t.aN[s] ?? 0);
    return most;
  });
  const start = present[0];
  const retention = start >= min ? present.map((n) => (n >= min ? Math.min(1, Math.round((n / start) * 10) / 10) : null)) : null;
  const losesAt = retention ? (() => { const i = retention.findIndex((r) => r === null || r < 0.7); return i < 0 ? null : i * 60; })() : null;
  let aS = 0, aN = 0, dS = 0, dN = 0;
  for (let s = 0; s < runtimeSec; s++) {
    if ((t.aN[s] ?? 0) >= min) { aS += t.aSum[s]; aN += t.aN[s]; }
    if ((t.dpN[s] ?? 0) >= min) { dS += t.dpSum[s]; dN += t.dpN[s]; }
  }
  return { retention, eyesOn: aN ? Math.round((aS / aN) * 20) / 20 : null, pulseLift: dN ? Math.round(dS / dN) : null, losesAt };
}
