// ShadowTV Screening Room window (Figma SR1): join → consent → watch → done.
import { SmartSpectraSDK, MetricType } from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { ReactionMeter, parseJoinLink, viewerToken, type Sample } from './reaction';

declare global {
  interface Window { screeningRoom: { config(): Promise<{ apiKey: string; startLink: string }> } }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (screen: 'join' | 'consent' | 'watch' | 'done') => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-screen]')) el.hidden = el.dataset.screen !== screen;
};
const HAPPY = 5; // ExpressionType.HAPPY

type Metrics = {
  cardio?: { pulseRate?: { value?: number | null; confidence?: number | null }[] | null } | null;
  face?: { expression?: { scores?: { type?: number | null; confidence?: number | null }[] | null }[] | null } | null;
};

let join: { api: string; id: string; code: string } | null = null;
let film: { title: string; videoUrl: string; runtimeSec: number; sdkKey?: string } | null = null;
let sdk: SmartSpectraSDK | null = null;
const meter = new ReactionMeter();
const viewer = viewerToken();
const pending: Sample[] = [];
const sentSeconds = new Set<number>();
let sharing = false;
let timers: number[] = [];

async function main() {
  const cfg = await window.screeningRoom.config();
  $<HTMLInputElement>('join-link').value = cfg.startLink;
  $('join-form').addEventListener('submit', (e) => { e.preventDefault(); void openScreening(cfg.apiKey); });
  if (cfg.startLink) void openScreening(cfg.apiKey);
  show('join');
}

async function openScreening(apiKey: string) {
  const err = $('join-error');
  err.textContent = '';
  join = parseJoinLink($<HTMLInputElement>('join-link').value);
  if (!join) { err.textContent = 'That link doesn’t look like a Screening Room link.'; return; }
  // The code goes in the body, not the URL, so it never lands in a server log.
  const r = await fetch(`${join.api}/v1/join/${join.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: join.code }) }).catch(() => null);
  if (!r?.ok) { err.textContent = 'This screening wasn’t found. Check the link with the creator.'; return; }
  film = await r.json();
  for (const el of document.querySelectorAll('[data-title]')) el.textContent = film!.title;
  // The screening supplies the key; a key set on this computer (developers) takes precedence.
  const key = apiKey || film!.sdkKey || '';
  if (!key) {
    // This screening can't measure (no key on the server yet): offer watching only.
    $('consent-start').hidden = true;
    $('consent-watch-only').textContent = 'Watch (sharing isn’t available for this screening yet)';
  }
  $('consent-start').onclick = () => void start(key);
  $('consent-watch-only').onclick = () => void start(key, false);
  show('consent');
}

async function start(apiKey: string, share = true) {
  const video = $<HTMLVideoElement>('film');
  video.src = film!.videoUrl;
  show('watch');
  if (share && apiKey) {
    sdk = new SmartSpectraSDK({ apiKey, requestedMetrics: [MetricType.PULSE_RATE, MetricType.EXPRESSIONS], enableTelemetry: false });
    sdk.on('streamAvailable', (stream: MediaStream) => { $<HTMLVideoElement>('self').srcObject = stream; });
    sdk.on('validationStatus', (code: number) => meter.onValidation(code, Date.now()));
    sdk.on('metrics', (buf: Uint8Array) => {
      const m = decodeMetrics(buf as Buffer) as unknown as Metrics;
      const now = Date.now();
      const p = m.cardio?.pulseRate?.at(-1);
      if (p?.value != null) meter.onPulse(p.value, p.confidence ?? 0, now);
      const e = m.face?.expression?.at(-1);
      const happy = e?.scores?.find((s) => s.type === HAPPY)?.confidence;
      if (happy != null) meter.onHappy(happy, now);
    });
    sdk.on('error', (_code: number, message: string) => { $('watch-note').textContent = `Camera reading stopped: ${message}`; });
    try {
      await sdk.start();
      sharing = true;
    } catch {
      $('watch-note').textContent = 'The camera couldn’t start. You can still watch; nothing is shared.';
    }
  }
  setSharingUi();
  // Live guidance under the camera, from SmartSpectra's readiness codes (stays on this computer).
  timers.push(window.setInterval(() => {
    const g = $('guide');
    g.hidden = !sharing;
    if (!sharing) return;
    const { tone, text } = meter.guidance(Date.now());
    if (g.textContent !== text) g.textContent = text;
    g.dataset.tone = tone;
  }, 500));
  // One sample per second of the film while it plays; sent every 10 s.
  timers.push(window.setInterval(() => {
    if (!sharing || video.paused || video.ended) return;
    const s = Math.floor(video.currentTime);
    if (sentSeconds.has(s) || s >= film!.runtimeSec) return;
    sentSeconds.add(s);
    pending.push(meter.sample(s, Date.now()));
    $('calibrating').hidden = meter.baselineReady;
  }, 1000));
  timers.push(window.setInterval(() => void flush(), 10_000));
  video.addEventListener('timeupdate', () => {
    const left = Math.max(0, (video.duration || film!.runtimeSec) - video.currentTime);
    $('clock').textContent = `${fmt(video.currentTime)} / ${fmt(video.duration || film!.runtimeSec)}`;
    $<HTMLSpanElement>('played').style.width = `${Math.min(100, (video.currentTime / (video.duration || film!.runtimeSec)) * 100)}%`;
    if (left < 1 && video.ended) void finish();
  });
  video.addEventListener('ended', () => void finish());
  $('stop-sharing').onclick = () => void stopSharing();
  void video.play().catch(() => {});
}

function fmt(sec: number) {
  const s = Math.floor(sec || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function setSharingUi() {
  $('cam-state').textContent = sharing ? 'Camera on · stays on this computer' : 'Camera off · nothing shared';
  $('cam-state').classList.toggle('live', sharing);
  $('stop-sharing').hidden = !sharing;
  $('self-wrap').hidden = !sharing;
  $('guide').hidden = !sharing;
}

async function flush() {
  if (!join || !pending.length) return;
  const batch = pending.splice(0, 120);
  const r = await fetch(`${join.api}/v1/join/${join.id}/reactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: join.code, viewer, samples: batch }),
  }).catch(() => null);
  if (!r || r.status === 429 || r.status >= 500) pending.unshift(...batch); // try again on the next round
}

async function stopSharing() {
  sharing = false;
  pending.length = 0; // unsent seconds are dropped, not sent later
  await sdk?.stop().catch(() => {});
  sdk?.destroy();
  sdk = null;
  setSharingUi();
}

async function finish() {
  for (const t of timers) clearInterval(t);
  timers = [];
  await flush();
  await stopSharing();
  show('done');
}

void main();
