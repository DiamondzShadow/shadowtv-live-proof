// ShadowTV Screening Room window (Figma SR1): join → consent → watch → done.
import { SmartSpectraSDK, MetricType } from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { ReactionMeter, parseJoinLink, viewerToken, type Sample } from './reaction';

declare global {
  interface Window {
    screeningRoom: {
      config(): Promise<{ apiKey: string; startLink: string }>;
      onWatchList(cb: (devices: { id: string; name: string }[]) => void): void;
      pickWatch(id: string): void;
    };
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (screen: 'join' | 'consent' | 'watch' | 'done') => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-screen]')) el.hidden = el.dataset.screen !== screen;
};
const HAPPY = 5; // ExpressionType.HAPPY

type Num = number | { toNumber(): number } | null | undefined;
type Metrics = {
  cardio?: { pulseRate?: { value?: number | null; confidence?: number | null }[] | null } | null;
  breathing?: {
    rate?: { value?: number | null; confidence?: number | null }[] | null;
    upperTrace?: { value?: number | null; timestamp?: Num }[] | null;
  } | null;
  face?: {
    expression?: { scores?: { type?: number | null; confidence?: number | null }[] | null }[] | null;
    landmarks?: { value?: { x?: number | null; y?: number | null }[] | null }[] | null;
  } | null;
};
const num = (x: Num) => (x == null ? NaN : typeof x === 'number' ? x : x.toNumber());
let traceLast = -Infinity;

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
    sdk = new SmartSpectraSDK({
      apiKey,
      requestedMetrics: [MetricType.PULSE_RATE, MetricType.EXPRESSIONS, MetricType.BREATHING_RATE, MetricType.CHEST_BREATHING, MetricType.FACE_LANDMARKS],
      enableTelemetry: false,
    });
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
      const br = m.breathing?.rate?.at(-1);
      if (br?.value != null) meter.onBreathRate(br.value, br.confidence ?? 0, now);
      // trace times are the SDK's; anchor the newest point to now and keep the spacing, skipping points already seen
      const tr = (m.breathing?.upperTrace ?? []).map((p) => ({ v: p.value ?? NaN, t: num(p.timestamp) / 1000 })).filter((p) => Number.isFinite(p.v) && Number.isFinite(p.t));
      if (tr.length) {
        const off = now - tr[tr.length - 1].t;
        const fresh = tr.filter((p) => p.t > traceLast);
        traceLast = tr[tr.length - 1].t;
        meter.onBreathTrace(fresh.map((p) => ({ v: p.v, t: p.t + off })));
      }
      const lm = m.face?.landmarks?.at(-1)?.value;
      if (lm?.length) meter.onLandmarks(lm.map((p) => ({ x: p.x ?? 0, y: p.y ?? 0 })), now);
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
  $('like').onclick = () => tap('like');
  $('share').onclick = () => tap('share');
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'l' || e.key === 'L') tap('like');
    if (e.key === 's' || e.key === 'S') tap('share');
  });
  $('watch-connect').onclick = () => void connectWatch();
  void video.play().catch(() => {});
}

/** Like / "I'd share this": counted with the second of the film it was pressed in. */
function tap(kind: 'like' | 'share') {
  if (!sharing) return;
  if (kind === 'like') { if (!meter.like()) return; } else meter.share();
  const b = $(kind);
  b.classList.remove('pop');
  void b.offsetWidth;
  b.classList.add('pop');
}

// Heart rate from the viewer's own watch or chest strap, over the standard Bluetooth heart-rate service.
// Only the beats per minute are read, on this computer; they become the same pulse change as the camera's.
type BtChar = { startNotifications(): Promise<unknown>; addEventListener(t: string, cb: (e: { target: { value: DataView } }) => void): void };
type BtDevice = { name?: string; gatt?: { connect(): Promise<{ getPrimaryService(s: string): Promise<{ getCharacteristic(c: string): Promise<BtChar> }> }> }; addEventListener(t: string, cb: () => void): void };
const bluetooth = (navigator as unknown as { bluetooth?: { requestDevice(o: unknown): Promise<BtDevice> } }).bluetooth;

export function heartRate(v: DataView): number | null {
  if (v.byteLength < 2) return null;
  const sixteen = (v.getUint8(0) & 1) === 1;
  if (sixteen && v.byteLength < 3) return null;
  return sixteen ? v.getUint16(1, true) : v.getUint8(1);
}

async function connectWatch() {
  const note = $('watch-state');
  if (!bluetooth) { note.textContent = 'Bluetooth isn’t available on this computer.'; return; }
  window.screeningRoom.onWatchList((devices) => {
    const list = $('watch-list');
    list.hidden = false;
    list.replaceChildren(...devices.map((d) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'text-btn label';
      b.textContent = d.name || 'Heart-rate device';
      b.onclick = () => { list.hidden = true; window.screeningRoom.pickWatch(d.id); };
      return b;
    }));
    if (!devices.length) {
      const p = document.createElement('p');
      p.className = 'label mute';
      p.textContent = 'Looking… turn on heart-rate broadcast on your watch.';
      list.append(p);
    }
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'text-btn label';
    cancel.textContent = 'Not now';
    cancel.onclick = () => { list.hidden = true; window.screeningRoom.pickWatch(''); };
    list.append(cancel);
  });
  note.textContent = 'Looking for watches and heart straps…';
  try {
    const dev = await bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    const svc = await (await dev.gatt!.connect()).getPrimaryService('heart_rate');
    const ch = await svc.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', (e) => { const bpm = heartRate(e.target.value); if (bpm) meter.onWatchPulse(bpm, Date.now()); });
    await ch.startNotifications();
    dev.addEventListener('gattserverdisconnected', () => { note.textContent = 'Watch disconnected · using the camera'; });
    note.textContent = `${dev.name || 'Watch'} connected · stays on this computer`;
    $('watch-connect').hidden = true;
  } catch {
    $('watch-list').hidden = true;
    note.textContent = 'No watch connected · using the camera';
  }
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
  $('reacts').hidden = !sharing;
  $('watch-wrap').hidden = !sharing;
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
