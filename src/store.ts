// What Live Proof remembers: which channels are live, and the outcome of each check (pass/fail/inconclusive, the time,
// plain reasons and three 0..1 scores). Nothing else: no video, no faces, no pulse or breathing numbers.
// Kept in one JSON file, written atomically.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CheckOutcome, Prompt } from './check.ts';
import { SCHEDULE } from './challenge.ts';

export type CheckRecord = Pick<CheckOutcome, 'id' | 'kind' | 'at' | 'result' | 'reasons' | 'scores'>;

interface Channel {
  /** the streamer turned Live Proof on (LP3); checks run only while on and live */
  enabled?: boolean;
  live?: { whepUrl: string; since: string };
  checks: CheckRecord[];
}

export interface Status {
  channel: string;
  enabled: boolean;
  live: boolean;
  verified: boolean;
  lastCheckAt: string | null;
  lastResult: CheckRecord['result'] | null;
  checksToday: number;
  passedToday: number;
}

const KEEP = 200; // checks kept per channel
export const RETAIN_DAYS = 30; // and none older than this

export class Store {
  private data: Record<string, Channel> = {};
  private prompts = new Map<string, Prompt>(); // in memory only: a prompt lives 10 seconds

  constructor(private file: string, private now: () => number = Date.now) {
    if (existsSync(file)) this.data = JSON.parse(readFileSync(file, 'utf8'));
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data));
    renameSync(tmp, this.file);
  }

  private ch(slug: string): Channel {
    return (this.data[slug] ??= { checks: [] });
  }

  setLive(slug: string, whepUrl: string | null) {
    // A channel that hasn't turned Live Proof on never has its playback kept (opt-in). ShadowTV sends it again when
    // the creator turns Live Proof on mid-show.
    if (whepUrl && !this.data[slug]?.enabled) return;
    const c = this.ch(slug);
    if (whepUrl) c.live = { whepUrl, since: new Date(this.now()).toISOString() };
    else { delete c.live; this.prompts.delete(slug); }
    this.save();
  }

  setEnabled(slug: string, on: boolean) {
    const c = this.ch(slug);
    c.enabled = on;
    if (!on) { delete c.live; this.prompts.delete(slug); }
    this.save();
  }

  /** Channels to check: live AND turned on by their streamer. */
  liveChannels(): { slug: string; whepUrl: string }[] {
    return Object.entries(this.data).filter(([, c]) => c.live && c.enabled).map(([slug, c]) => ({ slug, whepUrl: c.live!.whepUrl }));
  }

  addCheck(slug: string, r: CheckRecord) {
    const c = this.ch(slug);
    c.checks.push({ id: r.id, kind: r.kind, at: r.at, result: r.result, reasons: r.reasons, scores: r.scores });
    if (c.checks.length > KEEP) c.checks.splice(0, c.checks.length - KEEP);
    const cutoff = this.now() - RETAIN_DAYS * 86_400_000;
    c.checks = c.checks.filter((x) => Date.parse(x.at) >= cutoff);
    this.save();
  }

  setPrompt(slug: string, p: Prompt | null) {
    if (p) this.prompts.set(slug, p);
    else this.prompts.delete(slug);
  }

  prompt(slug: string): Prompt | null {
    const p = this.prompts.get(slug);
    return p && p.endsAt > this.now() ? p : null;
  }

  status(slug: string): Status {
    const c = this.data[slug] ?? { checks: [] };
    const last = c.checks.at(-1) ?? null;
    const lastPass = [...c.checks].reverse().find((x) => x.result === 'pass');
    const dayStart = new Date(this.now()); dayStart.setUTCHours(0, 0, 0, 0);
    const today = c.checks.filter((x) => Date.parse(x.at) >= dayStart.getTime());
    // Verified while live, if the latest decided check passed and it was recent. An inconclusive check
    // (bad light, a stall) does not take the badge away; a failed one does.
    const lastDecided = [...c.checks].reverse().find((x) => x.result !== 'inconclusive');
    const verified = !!c.enabled && !!c.live && !!lastPass && lastDecided?.result === 'pass' && this.now() - Date.parse(lastPass.at) < SCHEDULE.verifiedForMs;
    return {
      channel: slug,
      enabled: !!c.enabled,
      live: !!c.live,
      verified,
      lastCheckAt: last?.at ?? null,
      lastResult: last?.result ?? null,
      checksToday: today.length,
      passedToday: today.filter((x) => x.result === 'pass').length,
    };
  }

  history(slug: string, n = 20): CheckRecord[] {
    return (this.data[slug]?.checks ?? []).slice(-n).reverse();
  }
}
