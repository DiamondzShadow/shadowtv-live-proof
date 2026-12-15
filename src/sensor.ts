// Feeds frames to Presage SmartSpectra and records the signals one check needs, as a Series (evaluate.ts).
//
// What is kept: per-frame validation codes, pulse confidence, the chest-movement trace and the HAPPY expression
// score, in memory, for the 45 seconds of one check. They are thrown away as soon as the check is decided.
// No frame is stored or forwarded. SDK telemetry is turned off.

import { SmartSpectraSDK, MetricType, PixelFormat, ProcessingStatus, SmartSpectraLogLevel, decodeMetrics } from '@smartspectra/node-sdk';
import type { Series } from './evaluate.ts';
import { FRAME } from './frames.ts';

type Num = number | { toNumber(): number } | null | undefined;
const num = (x: Num) => (x == null ? 0 : typeof x === 'number' ? x : x.toNumber());

interface Metrics {
  breathing?: { upperTrace?: { value?: number | null; timestamp?: Num }[] | null } | null;
  cardio?: { pulseRate?: { value?: number | null; confidence?: number | null; timestamp?: Num }[] | null } | null;
  face?: { expression?: { timestamp?: Num; scores?: { type?: number | null; confidence?: number | null }[] | null }[] | null } | null;
}

const HAPPY = 5; // presage.smartspectra.ExpressionType.HAPPY

/** Only what Live Proof needs. With breathing and pulse both on, the SDK sends buffered vitals (incl. HRV) to Presage for AI Insights; see docs/CONSENT.md. */
export const REQUESTED = [MetricType.CHEST_BREATHING, MetricType.PULSE_RATE, MetricType.EXPRESSIONS];

export class Recorder {
  readonly series: Series = { validation: [], pulse: [], breath: [], happy: [] };
  private sdk: SmartSpectraSDK;
  private errors: string[] = [];
  /** set on an error the SDK can't recover from (bad key, no credits): stop sending frames */
  private failed = false;
  private seen = new Set<string>(); // de-duplicates samples repeated across metric packets

  constructor(apiKey: string) {
    this.sdk = new SmartSpectraSDK({ apiKey, requestedMetrics: REQUESTED, enableTelemetry: false, logLevel: SmartSpectraLogLevel.kError });
    this.sdk.on('validationStatus', (code, tsUs) => this.series.validation.push({ t: Math.round(tsUs / 1000), code }));
    this.sdk.on('metrics', (buf) => this.take(decodeMetrics(buf) as Metrics));
    this.sdk.on('error', (code, message, retryable) => {
      this.errors.push(`${code}: ${message}`);
      if (!retryable) this.failed = true;
    });
    // kError ends the session (e.g. a sustained low frame rate): stop sending frames into it.
    this.sdk.on('processingStatus', (status) => { if (status === ProcessingStatus.kError) this.failed = true; });
  }

  private once(key: string) {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }

  private take(m: Metrics) {
    for (const p of m.cardio?.pulseRate ?? []) {
      const t = Math.round(num(p.timestamp) / 1000);
      if (this.once(`p${t}`)) this.series.pulse.push({ t, value: p.value ?? 0, confidence: p.confidence ?? 0 });
    }
    for (const b of m.breathing?.upperTrace ?? []) {
      const t = Math.round(num(b.timestamp) / 1000);
      if (this.once(`b${t}`)) this.series.breath.push({ t, value: b.value ?? 0 });
    }
    for (const e of m.face?.expression ?? []) {
      const t = Math.round(num(e.timestamp) / 1000);
      const happy = e.scores?.find((s) => s.type === HAPPY)?.confidence ?? 0;
      if (this.once(`h${t}`)) this.series.happy.push({ t, score: happy > 1 ? happy / 100 : happy });
    }
  }

  start() {
    this.sdk.useCustomInput();
    this.sdk.start();
  }

  push(rgb: Buffer, tsUs: number) {
    if (this.failed) return;
    try {
      this.sdk.sendFrame(rgb, FRAME.width, FRAME.height, FRAME.width * 3, PixelFormat.kRGB, tsUs);
    } catch (e) {
      const err = e as Error & { retryable?: boolean };
      if (this.errors.length < 20) this.errors.push(`sendFrame: ${err.message}`);
      if (err.retryable === false) this.failed = true;
    }
  }

  /** Stops the session and returns what was recorded, plus any SDK errors (e.g. an invalid key or no credits). */
  async stop(): Promise<{ series: Series; errors: string[] }> {
    await this.sdk.stopAsync().catch(() => {});
    await this.sdk.destroy().catch(() => {});
    for (const k of ['validation', 'pulse', 'breath', 'happy'] as const) (this.series[k] as { t: number }[]).sort((a, b) => a.t - b.t);
    return { series: this.series, errors: this.errors };
  }
}
