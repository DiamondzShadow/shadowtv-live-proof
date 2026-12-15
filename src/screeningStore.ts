// Screenings and their per-second running totals. No per-viewer rows are ever written to disk: a viewer is a random
// token their app makes up for one screening, kept only as a salted hash so distinct viewers can be counted.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { add, cameraIssues, clean, curve, emptyTotals, moments, publish, MIN_VIEWERS, type Totals } from './screening.ts';

export interface Screening {
  id: string;
  channel: string;
  title: string;
  videoUrl: string;
  runtimeSec: number;
  createdAt: string;
  codeHash: string;
  salt: string;
  /** salted hashes of viewers who really watched (gave QUALIFY_SECONDS of pulse readings): only these count toward 3 */
  viewers: string[];
  /** per salted viewer hash: how many seconds of pulse readings they gave so far (a count only, no values) */
  contrib?: Record<string, number>;
  totals: Totals;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const MAX_SAMPLES_PER_POST = 120;
const MIN_POST_GAP_MS = 4000;
const MAX_VIEWERS = 500;
/** A viewer counts toward the 3-viewer minimum only after a full minute of real pulse readings. */
export const QUALIFY_SECONDS = 60;

export class ScreeningStore {
  private data: Record<string, Screening> = {};
  // In memory only: which seconds each viewer already sent (so replays don't double count) and when they last posted.
  private sent = new Map<string, Set<number>>();
  private lastPost = new Map<string, number>();
  private dirty = false;

  constructor(private file: string, private now: () => number = Date.now) {
    if (existsSync(file)) this.data = JSON.parse(readFileSync(file, 'utf8'));
    setInterval(() => this.flush(), 5000).unref();
  }

  flush() {
    if (!this.dirty) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
    renameSync(`${this.file}.tmp`, this.file);
    this.dirty = false;
  }

  create(channel: string, title: string, videoUrl: string, runtimeSec: number): { id: string; code: string } {
    const id = randomBytes(8).toString('hex');
    const code = randomBytes(9).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    this.data[id] = { id, channel, title, videoUrl, runtimeSec, createdAt: new Date(this.now()).toISOString(), codeHash: sha(salt + code), salt, viewers: [], totals: emptyTotals() };
    this.dirty = true;
    this.flush();
    return { id, code };
  }

  /** The screening, if the join code is right. */
  join(id: string, code: string): Screening | null {
    const s = this.data[id];
    if (!s || typeof code !== 'string') return null;
    const a = Buffer.from(sha(s.salt + code), 'hex');
    const b = Buffer.from(s.codeHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b) ? s : null;
  }

  /** Adds one viewer's samples. Returns how many were counted, or an error the app can show. */
  react(id: string, code: string, viewer: string, samples: unknown[]): { counted: number } | { error: string } {
    const s = this.join(id, code);
    if (!s) return { error: 'not found' };
    if (typeof viewer !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(viewer)) return { error: 'bad viewer' };
    if (!Array.isArray(samples) || samples.length > MAX_SAMPLES_PER_POST) return { error: 'bad samples' };
    const vh = sha(s.salt + viewer);
    const key = `${id}:${vh}`;
    const last = this.lastPost.get(key) ?? 0;
    if (this.now() - last < MIN_POST_GAP_MS) return { error: 'slow down' };
    const contrib = (s.contrib ??= {});
    if (!(vh in contrib)) {
      if (Object.keys(contrib).length >= MAX_VIEWERS) return { error: 'screening full' };
      contrib[vh] = 0;
    }
    this.lastPost.set(key, this.now());
    const seen = this.sent.get(key) ?? new Set<number>();
    this.sent.set(key, seen);
    let counted = 0;
    for (const raw of samples) {
      const x = clean(raw, s.runtimeSec);
      if (!x || seen.has(x.s)) continue;
      seen.add(x.s);
      add(s.totals, x);
      if (x.dp != null) contrib[vh]++;
      counted++;
    }
    if (contrib[vh] >= QUALIFY_SECONDS && !s.viewers.includes(vh)) s.viewers.push(vh);
    if (counted) this.dirty = true;
    return { counted };
  }

  /** The creator deletes a screening: its totals and viewer hashes are gone. */
  remove(id: string, channel: string): boolean {
    const s = this.data[id];
    if (!s || s.channel !== channel) return false;
    delete this.data[id];
    for (const k of [...this.sent.keys()]) if (k.startsWith(`${id}:`)) { this.sent.delete(k); this.lastPost.delete(k); }
    this.dirty = true;
    this.flush();
    return true;
  }

  list(channel: string) {
    return Object.values(this.data)
      .filter((s) => s.channel === channel)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((s) => ({ id: s.id, title: s.title, createdAt: s.createdAt, runtimeSec: s.runtimeSec, viewers: s.viewers.length }));
  }

  /** Results for the creator; locked (no numbers at all) until MIN_VIEWERS have contributed. */
  results(id: string, channel: string) {
    const s = this.data[id];
    if (!s || s.channel !== channel) return null;
    const base = { id: s.id, title: s.title, runtimeSec: s.runtimeSec, createdAt: s.createdAt, viewers: s.viewers.length, minViewers: MIN_VIEWERS };
    if (s.viewers.length < MIN_VIEWERS) return { ...base, locked: true as const };
    return { ...base, locked: false as const, curve: curve(s.totals, s.runtimeSec, 60).map(publish), moments: moments(s.totals, s.runtimeSec), cameraIssues: cameraIssues(s.totals) };
  }
}
