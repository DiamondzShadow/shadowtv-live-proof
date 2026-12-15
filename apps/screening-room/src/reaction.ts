// Turns what SmartSpectra reports on this computer into one anonymous sample per second of the film.
// Pulse becomes a CHANGE against this viewer's own first minute (never the rate itself); attention is whether one
// face was steadily in view; the smile score is rounded. Plus which camera tip was showing (q), counted for the whole room only. These are the only readings this app sends; the SDK itself contacts Presage only for its key, model and usage reporting.

export type Readiness = 'ok' | 'no_face' | 'many_faces' | 'framing' | 'light' | 'motion' | 'camera' | 'other';
export interface Sample { s: number; dp: number | null; a: 0 | 1; h: number | null; q: Readiness }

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

export class ReactionMeter {
  private baseVals: number[] = [];
  private baseStart: number | null = null;
  private base: number | null = null;
  private pulse: { v: number; t: number } | null = null;
  private valid: { ok: boolean; t: number } | null = null;
  private lastCode: { code: number; t: number } | null = null;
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
    const q = readinessOf(fresh(this.lastCode) ? this.lastCode!.code : null);
    return { s, dp, a, h, q };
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
