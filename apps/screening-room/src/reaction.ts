// Turns what SmartSpectra reports on this computer into one anonymous sample per second of the film.
// Pulse becomes a CHANGE against this viewer's own first minute (never the rate itself); attention is whether one
// face was steadily in view; the smile score is rounded. Plus which camera tip was showing (q), counted for the whole room only.
// Breathing becomes a CHANGE against this viewer's own first minute too (db), plus whether their breathing went still
// for a moment (bh, holding their breath). Movement (mv) is how much their face moved in the picture, 0..1. Likes (lk)
// and "I'd share this" taps (sh) are buttons they press. When their own watch or strap sends heart rate over Bluetooth,
// that is used for the pulse change instead (w = 1). These are the only readings this app sends. The SDK itself
// contacts Presage for its key, model and usage reporting, and, because breathing and pulse are both read, it also
// sends Presage the buffered pulse and breathing readings (not video) for Presage's own AI Insights.

export type Readiness = 'ok' | 'no_face' | 'many_faces' | 'framing' | 'light' | 'motion' | 'camera' | 'other';
export interface Sample { s: number; dp: number | null; a: 0 | 1; h: number | null; q: Readiness; db: number | null; bh: 0 | 1 | null; mv: number | null; lk?: 1; sh?: 1; w?: 1 }

/** SmartSpectra ValidationCode → the group of camera tip it falls under (what is counted for the room). */
export function readinessOf(code: number | null): Readiness {
  if (code == null) return 'camera';
  if (code === 0) return 'ok';
  if (code === 1) return 'no_face';
  if (code === 2) return 'many_faces';
  if ([3, 4, 7, 13, 14, 15, 16, 17].includes(code)) return 'framing';
  if (code === 5 || code === 6) return 'light';
  if (code === 12) return 'motion';
  if (code === 10 || code === 11) return 'camera';
  return 'other';
}
export interface Guidance { tone: 'ok' | 'fix' | 'wait'; text: string }

// SmartSpectra ValidationCode → what the viewer can do about it.
const FIX: Record<number, string> = {
  1: 'No face found · sit in front of the camera',
  2: 'More than one face · only you in the picture',
  3: 'Center your face in the picture',
  4: 'Move a little closer or farther from the screen',
  5: 'Too dark · face a window or a lamp',
  6: 'Too bright · move out of direct light',
  7: 'Sit back a little so your shoulders show',
  10: 'Camera adjusting…',
  11: 'Camera too slow · add light or close other apps using it',
  12: 'Hold still a moment',
  13: 'Move back a little',
  14: 'Move a little closer',
  15: 'Move down a little so your face is in the middle',
  16: 'Move up a little so your face is in the middle',
  17: 'Face the screen',
};

const OK = 0; // SmartSpectra ValidationCode.kOk
const CONFIDENT = 40; // pulse confidence SmartSpectra treats as stable
const BASELINE_MS = 60_000;
const FRESH_MS = 5_000;
const BREATH_STABLE = 45; // breathing-rate confidence SmartSpectra treats as stable
const HOLD_WINDOW_MS = 5_000; // a breath held this long (trace nearly flat) counts as holding it
const HOLD_RATIO = 0.3; // flat = under 30% of this viewer's own usual breathing swing
const MOVE_FULL = 0.25; // face moving a quarter of its own width in a second = 1.0 movement
const LIKE_GAP_MS = 5_000; // one like per 5 s (the server enforces the same on the film's seconds)

/** Median of a list (empty → null). */
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

/** Learns one reading's normal over the first minute, then reports changes against it. Keeps no readings after. */
class Baseline {
  private vals: number[] = [];
  private start: number | null = null;
  base: number | null = null;
  last: { v: number; t: number } | null = null;
  push(v: number, t: number) {
    this.last = { v, t };
    if (this.base != null) return;
    this.start ??= t;
    this.vals.push(v);
    if (t - this.start >= BASELINE_MS && this.vals.length >= 10) { this.base = median(this.vals); this.vals = []; }
  }
  change(now: number, clamp: number): number | null {
    if (this.base == null || !this.last || now - this.last.t > FRESH_MS) return null;
    return Math.max(-clamp, Math.min(clamp, Math.round(((this.last.v - this.base) / this.base) * 100)));
  }
}

export class ReactionMeter {
  private baseVals: number[] = [];
  private baseStart: number | null = null;
  private base: number | null = null;
  private pulse: { v: number; t: number } | null = null;
  private valid: { ok: boolean; t: number } | null = null;
  private lastCode: { code: number; t: number } | null = null;
  private happy: { v: number; t: number } | null = null;
  private breath = new Baseline();
  private watch = new Baseline();
  /** chest breathing trace, last ~30 s (values only, on this computer) */
  private trace: { v: number; t: number }[] = [];
  private swings: number[] = [];
  private lastSwingAt = 0;
  private face: { x: number; y: number; w: number; t: number } | null = null;
  private moveSum = 0;
  private moveN = 0;
  private liked = false;
  private lastLike = -Infinity;
  private shared = false;

  onPulse(value: number, confidence: number, t: number) {
    if (confidence < CONFIDENT || value < 35 || value > 200) return;
    this.pulse = { v: value, t };
    if (this.base == null) {
      this.baseStart ??= t;
      this.baseVals.push(value);
      if (t - this.baseStart >= BASELINE_MS && this.baseVals.length >= 10) {
        const xs = [...this.baseVals].sort((a, b) => a - b);
        this.base = xs[Math.floor(xs.length / 2)];
        this.baseVals = []; // the rates themselves are not kept once the baseline is set
      }
    }
  }

  onValidation(code: number, t: number) {
    this.valid = { ok: code === OK, t };
    this.lastCode = { code, t };
  }

  /** What to tell the viewer under their camera right now, from SmartSpectra's own readiness codes. */
  guidance(now: number): Guidance {
    const code = this.lastCode && now - this.lastCode.t <= FRESH_MS ? this.lastCode.code : null;
    if (code == null) return { tone: 'wait', text: 'Starting the camera…' };
    if (code !== OK) return { tone: 'fix', text: FIX[code] ?? 'Adjusting… keep your face in the picture' };
    const pulseFresh = !!this.pulse && now - this.pulse.t <= FRESH_MS;
    if (!pulseFresh) return { tone: 'wait', text: 'Face found · hold still, the pulse reading takes a few seconds' };
    if (this.base == null && this.baseStart != null) {
      const left = Math.max(1, Math.ceil((BASELINE_MS - (now - this.baseStart)) / 1000));
      return { tone: 'ok', text: `Reading you ✓ · learning your normal, ${left}s left` };
    }
    return { tone: 'ok', text: 'Reading you ✓' };
  }

  /** Breathing rate (breaths a minute) with SmartSpectra's confidence; only stable readings count. */
  onBreathRate(value: number, confidence: number, t: number) {
    if (confidence < BREATH_STABLE || value < 3 || value > 60) return;
    this.breath.push(value, t);
  }

  /** Chest breathing trace points. Used only to tell when breathing goes still; never sent. */
  onBreathTrace(points: { v: number; t: number }[]) {
    for (const p of points) if (Number.isFinite(p.v) && Number.isFinite(p.t)) this.trace.push(p);
    const end = this.trace.at(-1)?.t ?? 0;
    this.trace = this.trace.filter((p) => end - p.t <= 30_000);
    // every 5 s, remember how much the chest moved in the last 5 s: the viewer's usual swing
    if (end - this.lastSwingAt >= HOLD_WINDOW_MS) {
      this.lastSwingAt = end;
      const sw = this.swing(end);
      if (sw != null) { this.swings.push(sw); if (this.swings.length > 24) this.swings.shift(); }
    }
  }

  private swing(end: number): number | null {
    const w = this.trace.filter((p) => end - p.t <= HOLD_WINDOW_MS);
    if (w.length < 10) return null;
    let lo = Infinity, hi = -Infinity;
    for (const p of w) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
    return hi - lo;
  }

  /** Face landmark points (x, y in pixels). Only the face's center and width are used, for movement. */
  onLandmarks(points: { x: number; y: number }[], t: number) {
    if (points.length < 5) return;
    let sx = 0, sy = 0, lo = Infinity, hi = -Infinity;
    for (const p of points) { sx += p.x; sy += p.y; lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
    const f = { x: sx / points.length, y: sy / points.length, w: Math.max(1, hi - lo), t };
    if (this.face && t - this.face.t <= 1_000) {
      const d = Math.hypot(f.x - this.face.x, f.y - this.face.y) / f.w;
      const perSec = d / Math.max(0.05, (t - this.face.t) / 1000);
      this.moveSum += Math.min(1, perSec / MOVE_FULL);
      this.moveN++;
    }
    this.face = f;
  }

  /** Heart rate from the viewer's own watch or chest strap (Bluetooth). Takes over the pulse change while fresh. */
  onWatchPulse(bpm: number, t: number) {
    if (bpm < 35 || bpm > 220) return;
    this.watch.push(bpm, t);
  }

  get watchOn() {
    return !!this.watch.last && Date.now() - this.watch.last.t <= FRESH_MS;
  }

  /** The viewer pressed Like / "I'd share this": goes with the current second, then resets. */
  like(now = performance.now()) {
    // at most one like per 5 seconds from one viewer, so a single person can't make "the room liked this"
    if (now - this.lastLike < LIKE_GAP_MS) return false;
    this.lastLike = now;
    this.liked = true;
    return true;
  }
  share() { this.shared = true; }

  onHappy(score: number, t: number) {
    this.happy = { v: score > 1 ? score / 100 : score, t };
  }

  get baselineReady() {
    return this.base != null || this.watch.base != null;
  }

  /** The sample for second `s` of the film, measured at time `now` (ms). */
  sample(s: number, now: number): Sample {
    const fresh = (x: { t: number } | null) => !!x && now - x.t <= FRESH_MS;
    const dp = this.base != null && fresh(this.pulse) ? Math.max(-50, Math.min(50, Math.round(((this.pulse!.v - this.base) / this.base) * 100))) : null;
    const a: 0 | 1 = fresh(this.valid) && this.valid!.ok ? 1 : 0;
    const h = fresh(this.happy) ? Math.round(Math.max(0, Math.min(1, this.happy!.v)) * 10) / 10 : null;
    const q = readinessOf(fresh(this.lastCode) ? this.lastCode!.code : null);
    // the viewer's own watch, once it has learned their normal, takes over the pulse change
    const wdp = this.watch.change(now, 50);
    const db = this.breath.change(now, 60);
    const end = this.trace.at(-1)?.t;
    let bh: 0 | 1 | null = null;
    const usual = median(this.swings);
    if (end != null && now - end <= FRESH_MS && usual != null && usual > 0 && this.swings.length >= 6) {
      const sw = this.swing(end);
      bh = sw != null && a === 1 && sw < usual * HOLD_RATIO ? 1 : 0;
    }
    const mv = this.moveN ? Math.round((this.moveSum / this.moveN) * 10) / 10 : a ? 0 : null;
    this.moveSum = 0; this.moveN = 0;
    const out: Sample = { s, dp: wdp ?? dp, a, h, q, db, bh, mv };
    if (wdp != null) out.w = 1;
    if (this.liked) out.lk = 1;
    if (this.shared) out.sh = 1;
    this.liked = false; this.shared = false;
    return out;
  }
}

/** Parses a join link: https://<server>/screening/<id>#<code> (the code stays in the fragment, out of server logs). */
export function parseJoinLink(link: string): { api: string; id: string; code: string } | null {
  try {
    const u = new URL(link.trim());
    const m = u.pathname.match(/\/screening\/([a-f0-9]{16})$/);
    const code = u.hash.slice(1);
    if (u.protocol !== 'https:' || !m || !/^[A-Za-z0-9_-]{8,64}$/.test(code)) return null;
    return { api: u.origin, id: m[1], code };
  } catch {
    return null;
  }
}

/** A random token for this one screening on this computer. Not tied to any account. */
export function viewerToken(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
