// Turns what SmartSpectra reports on this computer into one anonymous sample per second of the film.
// Pulse becomes a CHANGE against this viewer's own first minute (never the rate itself); attention is whether one
// face was steadily in view; the smile score is rounded. This is all that ever leaves the computer.

export interface Sample { s: number; dp: number | null; a: 0 | 1; h: number | null }

const OK = 0; // SmartSpectra ValidationCode.kOk
const CONFIDENT = 40; // pulse confidence SmartSpectra treats as stable
const BASELINE_MS = 60_000;
const FRESH_MS = 5_000;

export class ReactionMeter {
  private baseVals: number[] = [];
  private baseStart: number | null = null;
  private base: number | null = null;
  private pulse: { v: number; t: number } | null = null;
  private valid: { ok: boolean; t: number } | null = null;
  private happy: { v: number; t: number } | null = null;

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
  }

  onHappy(score: number, t: number) {
    this.happy = { v: score > 1 ? score / 100 : score, t };
  }

  get baselineReady() {
    return this.base != null;
  }

  /** The sample for second `s` of the film, measured at time `now` (ms). */
  sample(s: number, now: number): Sample {
    const fresh = (x: { t: number } | null) => !!x && now - x.t <= FRESH_MS;
    const dp = this.base != null && fresh(this.pulse) ? Math.max(-50, Math.min(50, Math.round(((this.pulse!.v - this.base) / this.base) * 100))) : null;
    const a: 0 | 1 = fresh(this.valid) && this.valid!.ok ? 1 : 0;
    const h = fresh(this.happy) ? Math.round(Math.max(0, Math.min(1, this.happy!.v)) * 10) / 10 : null;
    return { s, dp, a, h };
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
