// Plans checks for every live channel: the first a few minutes after going live, then at random intervals.
// Runs one check at a time across all channels (each check decodes video and runs the SDK; the server is small).
// A channel whose turn comes while another check runs simply waits in line.

import { nextCheckDelay, type Rng } from './challenge.ts';
import type { CheckOutcome, Prompt } from './check.ts';
import type { Store } from './store.ts';

export class Scheduler {
  private timers = new Map<string, NodeJS.Timeout>();
  private queue: string[] = [];
  private running = false;

  constructor(
    private store: Store,
    private run: (channel: string, whepUrl: string, onPrompt: (p: Prompt | null) => void) => Promise<CheckOutcome>,
    private rng: Rng = Math.random,
    private log: (line: object) => void = (l) => console.log(JSON.stringify(l)),
  ) {}

  /** Call on start-up and whenever a channel goes live or ends. */
  sync() {
    const live = new Set(this.store.liveChannels().map((c) => c.slug));
    for (const slug of live) if (!this.timers.has(slug) && !this.queue.includes(slug)) this.plan(slug, true);
    for (const slug of [...this.timers.keys()]) if (!live.has(slug)) { clearTimeout(this.timers.get(slug)); this.timers.delete(slug); }
    this.queue = this.queue.filter((s) => live.has(s));
  }

  private plan(slug: string, first: boolean) {
    const delay = nextCheckDelay(this.rng, first);
    this.timers.set(slug, setTimeout(() => { this.timers.delete(slug); this.queue.push(slug); this.pump(); }, delay));
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const slug = this.queue.shift();
    if (!slug) return;
    const ch = this.store.liveChannels().find((c) => c.slug === slug);
    if (!ch) return this.pump();
    this.running = true;
    try {
      const out = await this.run(slug, ch.whepUrl, (p) => this.store.setPrompt(slug, p));
      this.store.addCheck(slug, out);
      this.log({ ts: new Date().toISOString(), channel: slug, check: out.id, kind: out.kind, result: out.result, frames: out.frames, errors: out.errors });
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      this.log({ ts: new Date().toISOString(), channel: slug, error: msg.slice(0, 200) });
      // The playback endpoint refuses (the show stopped without an end signal, e.g. a closed tab): treat it as ended.
      if (/refused to play \(HTTP 4\d\d\)/.test(msg)) this.store.setLive(slug, null);
    } finally {
      this.store.setPrompt(slug, null);
      this.running = false;
      if (this.store.liveChannels().some((c) => c.slug === slug)) this.plan(slug, false);
      this.pump();
    }
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.queue = [];
  }
}
