// Screening Room: how a test audience reacted to a cut, second by second.
//
// Each opted-in viewer's app measures on their own computer and sends, for each second of the film it played:
//   dp  pulse change vs that viewer's own baseline, in percent (rounded, clamped to ±50)
//   a   eyes on screen: 1 if one face was steadily in view, else 0
//   h   HAPPY expression score, 0..1 (rounded to 0.1)
//   q   which camera tip was showing (a reason from READINESS, e.g. 'light'); kept only as room-level counts
//   db  breathing-rate change vs that viewer's own first minute, in percent (rounded, clamped to ±60)
//   bh  1 if the viewer was holding their breath that second (their breathing trace went flat), else 0
//   mv  how much they moved, 0..1 (face position change, rounded to 0.1)
//   lk  a like tapped that second (0..1); sh  an "I'd share this" tap that second (0..1)
//   w   1 when the pulse came from the viewer's own watch or strap (Bluetooth heart rate), else 0
// No pulse rate, no breathing rate, no face, no name. The server keeps only running totals per second (no per-viewer rows), and the
// creator sees results only once at least MIN_VIEWERS different viewers have contributed.

export const MIN_VIEWERS = 3;
export const MAX_RUNTIME_SEC = 4 * 3600;

/** Why a face could or couldn't be read, as SmartSpectra's readiness codes grouped into what the viewer can fix. */
export const READINESS = ['ok', 'no_face', 'many_faces', 'framing', 'light', 'motion', 'camera', 'other'] as const;
export type Readiness = typeof READINESS[number];

export interface Sample { s: number; dp: number | null; a: 0 | 1; h: number | null; q?: Readiness; db?: number | null; bh?: 0 | 1 | null; mv?: number | null; lk?: number; sh?: number; w?: 0 | 1 }

/** Per-second running totals. Arrays indexed by second of the film. */
export interface Totals {
  dpSum: number[]; dpN: number[];
  aSum: number[]; aN: number[];
  hSum: number[]; hN: number[];
  dbSum?: number[]; dbN?: number[];
  bhSum?: number[]; bhN?: number[];
  mvSum?: number[]; mvN?: number[];
  /** likes and share taps per second (counts) */
  lk?: number[]; sh?: number[];
  /** seconds of pulse that came from watches (room count only) */
  watchSec?: number;
  /** per second: how many of that second's pulse readings came from watches */
  wN?: number[];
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
  const num = (v: unknown) => (v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  const dbRaw = num(o.db), mvRaw = num(o.mv)
  const out: Sample = { s, dp, a, h }
  if (q) out.q = q
  // newer app fields: kept only when the app sent them, so older apps' samples stay exactly as before
  if (dbRaw != null) out.db = Math.max(-60, Math.min(60, Math.round(dbRaw)))
  if (o.bh === 1 || o.bh === 0) out.bh = o.bh
  if (mvRaw != null) out.mv = Math.max(0, Math.min(1, Math.round(mvRaw * 10) / 10))
  const lk = Math.max(0, Math.min(1, Math.floor(num(o.lk) ?? 0)))
  const sh = Math.max(0, Math.min(1, Math.floor(num(o.sh) ?? 0)))
  if (lk) out.lk = lk
  if (sh) out.sh = sh
  if (o.w === 1) out.w = 1
  return out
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
  if (x.db != null) { t.dbSum ??= []; t.dbN ??= []; inc(t.dbSum, t.dbN, x.db); }
  if (x.bh != null) { t.bhSum ??= []; t.bhN ??= []; inc(t.bhSum, t.bhN, x.bh); }
  if (x.mv != null) { t.mvSum ??= []; t.mvN ??= []; inc(t.mvSum, t.mvN, x.mv); }
  if (x.lk) { t.lk ??= []; t.lk[x.s] = (t.lk[x.s] ?? 0) + x.lk; }
  if (x.sh) { t.sh ??= []; t.sh[x.s] = (t.sh[x.s] ?? 0) + x.sh; }
  if (x.w && x.dp != null) { t.wN ??= []; t.wN[x.s] = (t.wN[x.s] ?? 0) + 1; }
}

/**
 * One engagement number per stretch of the film, 0..100, from what the room did: eyes on screen (35), pulse rising
 * (15, full at +10%), breathing changing (15, full at ±20%), holding their breath (10), smiling (10), likes (10, full
 * at three likes per viewer that minute) and "I'd share this" taps (5, full at one per viewer). Movement is reported, not scored:
 * still can mean gripped and moving can mean dancing.
 */
export function engagement(p: { attention: number | null; pulse: number | null; breath: number | null; held: number | null; happy: number | null; likesPerViewer: number; sharesPerViewer: number }): number | null {
  if (p.attention == null) return null;
  const c = (v: number) => Math.max(0, Math.min(1, v));
  const score =
    35 * p.attention +
    15 * c((p.pulse ?? 0) / 10) +
    15 * c(Math.abs(p.breath ?? 0) / 20) +
    10 * c(p.held ?? 0) +
    10 * c(p.happy ?? 0) +
    10 * c(p.likesPerViewer / 3) +
    5 * c(p.sharesPerViewer);
  return Math.round(score);
}

export interface Point { s: number; pulse: number | null; attention: number | null; happy: number | null; breath?: number | null; held?: number | null; movement?: number | null; likes?: number; shares?: number; engagement?: number | null }

/**
 * Averages per bucket of `bucketSec` seconds (60 for the minute-by-minute chart). A second only counts toward a value
 * when at least `min` viewers contributed to it, so no published number ever rests on fewer than `min` people.
 */
export function curve(t: Totals, runtimeSec: number, bucketSec = 60, min = MIN_VIEWERS): Point[] {
  const out: Point[] = [];
  for (let start = 0; start < runtimeSec; start += bucketSec) {
    let dS = 0, dN = 0, aS = 0, aN = 0, hS = 0, hN = 0, bS = 0, bN = 0, bhS = 0, bhN = 0, mS = 0, mN = 0, likes = 0, shares = 0, viewerSec = 0, secs = 0;
    for (let s = start; s < Math.min(runtimeSec, start + bucketSec); s++) {
      if ((t.dpN[s] ?? 0) >= min) { dS += t.dpSum[s]; dN += t.dpN[s]; }
      if ((t.aN[s] ?? 0) >= min) { aS += t.aSum[s]; aN += t.aN[s]; viewerSec += t.aN[s]; secs++; likes += t.lk?.[s] ?? 0; shares += t.sh?.[s] ?? 0; }
      if ((t.hN[s] ?? 0) >= min) { hS += t.hSum[s]; hN += t.hN[s]; }
      if ((t.dbN?.[s] ?? 0) >= min) { bS += t.dbSum![s]; bN += t.dbN![s]; }
      if ((t.bhN?.[s] ?? 0) >= min) { bhS += t.bhSum![s]; bhN += t.bhN![s]; }
      if ((t.mvN?.[s] ?? 0) >= min) { mS += t.mvSum![s]; mN += t.mvN![s]; }
    }
    const viewers = secs ? viewerSec / secs : 0;
    const attention = aN ? aS / aN : null, pulse = dN ? dS / dN : null, happy = hN ? hS / hN : null;
    const breath = bN ? bS / bN : null, held = bhN ? bhS / bhN : null, movement = mN ? mS / mN : null;
    const likesPerViewer = viewers ? likes / viewers : 0, sharesPerViewer = viewers ? shares / viewers : 0;
    out.push({ s: start, pulse, attention, happy, breath, held, movement, likes, shares, engagement: engagement({ attention, pulse, breath, held, happy, likesPerViewer, sharesPerViewer }) });
  }
  return out;
}

/** What the creator sees: rounded, so comparing results before and after one person watched reveals little. */
export function publish(p: Point): Point {
  const r = (v: number | null, step: number) => (v == null ? null : Number((Math.round(v / step) * step).toFixed(2)));
  return {
    s: p.s, pulse: r(p.pulse, 1), attention: r(p.attention, 0.05), happy: r(p.happy, 0.05),
    breath: r(p.breath ?? null, 1), held: r(p.held ?? null, 0.05), movement: r(p.movement ?? null, 0.05),
    likes: p.likes ?? 0, shares: p.shares ?? 0, engagement: p.engagement == null ? null : Math.round(p.engagement / 5) * 5,
  };
}

export interface Moment { s: number; kind: 'landed' | 'drifted' | 'held' | 'liked'; pulse: number | null; attention: number | null }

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
  // the room held its breath: 40% or more of the room's breathing went flat around this second
  const heldRoll = per.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(per.length - 1, i + 3); j++) { const v = per[j].held; if (v != null) { sum += v; n++; } }
    return n ? sum / n : null;
  });
  const held = pick(heldRoll, (x, y) => x > y, (v) => v >= 0.4).slice(0, 2);
  // the most liked seconds (likes only count where 3+ were watching), 3 or more likes within 10 seconds
  // the most liked seconds: at least 3 likes, and from at least half the room (one viewer can like once per 5 s)
  const likeRoll = per.map((_, i) => { let sum = 0; for (let j = Math.max(0, i - 5); j <= Math.min(per.length - 1, i + 5); j++) sum += per[j].likes ?? 0; return sum; });
  const liked = pick(likeRoll.map((v, i) => (v >= Math.max(3, Math.ceil(0.5 * (t.aN[i] ?? 0))) ? v : null)), (x, y) => x > y, () => true).slice(0, 2);
  const drifted = pick(a, (x, y) => x < y, (v) => v <= meanA - 0.15); // eyes on screen 15 points under the film's own average
  return [
    ...landed.map((s) => ({ s, kind: 'landed' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
    ...drifted.slice(0, 2).map((s) => ({ s, kind: 'drifted' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
    ...held.map((s) => ({ s, kind: 'held' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
    ...liked.map((s) => ({ s, kind: 'liked' as const, pulse: p[s] == null ? null : Math.round(p[s]!), attention: a[s] == null ? null : Math.round(a[s]! * 20) / 20 })),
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
  /** average engagement across the video, 0..100 rounded to 5; likes and share taps (seconds with 3+ viewers) */
  engagement?: number | null;
  likes?: number;
  shares?: number;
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
  const mins = curve(t, runtimeSec, 60, min).filter((x) => x.engagement != null);
  const engagementAvg = mins.length ? Math.round(mins.reduce((acc, x) => acc + (x.engagement ?? 0), 0) / mins.length / 5) * 5 : null;
  const likes = mins.reduce((acc, x) => acc + (x.likes ?? 0), 0), shares = mins.reduce((acc, x) => acc + (x.shares ?? 0), 0);
  return { retention, eyesOn: aN ? Math.round((aS / aN) * 20) / 20 : null, pulseLift: dN ? Math.round(dS / dN) : null, losesAt, engagement: engagementAvg, likes, shares };
}

/** Share of the room's pulse readings that came from viewers' own watches or straps, rounded to 10%. */
export function watchPulseShare(t: Totals, min = MIN_VIEWERS): number {
  // only seconds with 3+ pulse readings, like every other published number
  let all = 0, w = 0;
  t.dpN.forEach((n, s) => { if ((n ?? 0) >= min) { all += n; w += t.wN?.[s] ?? 0; } });
  return all ? Math.round((w / all) * 10) / 10 : 0;
}
