import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, clean, curve, emptyTotals, moments, publish, videoAttention } from '../src/screening.ts';

const RUNTIME = 42 * 60;

test('clean refuses bad samples and clamps the rest', () => {
  assert.equal(clean(null, RUNTIME), null);
  assert.equal(clean({ s: -1, a: 1 }, RUNTIME), null);
  assert.equal(clean({ s: RUNTIME, a: 1 }, RUNTIME), null, 'past the end');
  assert.equal(clean({ s: 1.5, a: 1 }, RUNTIME), null);
  assert.equal(clean({ s: 3, a: 2 }, RUNTIME), null);
  assert.deepEqual(clean({ s: 3, a: 1, dp: 999, h: 0.86 }, RUNTIME), { s: 3, dp: 50, a: 1, h: 0.9 });
  assert.deepEqual(clean({ s: 3, a: 0, dp: 'x', h: null }, RUNTIME), { s: 3, dp: null, a: 0, h: null });
});

/** Three viewers: everyone's pulse jumps at 11:20, eyes drift away around 24:30, and again a rise at 38:40. */
function room(viewers = 3) {
  const t = emptyTotals();
  for (let v = 0; v < viewers; v++) {
    for (let s = 0; s < RUNTIME; s++) {
      const near = (c: number, w: number) => Math.max(0, 1 - Math.abs(s - c) / w);
      const dp = 2 + 18 * near(680, 40) + 22 * near(2320, 40) + (v - 1);
      const a: 0 | 1 = Math.abs(s - 1470) < 90 && (s + v) % 2 === 0 ? 0 : 1;
      add(t, { s, dp, a, h: 0.1 + 0.6 * near(2320, 30) });
    }
  }
  return t;
}

test('curve averages per minute', () => {
  const c = curve(room(), RUNTIME);
  assert.equal(c.length, 42);
  assert.ok(c[11].pulse! > c[5].pulse!, 'minute 11 is hotter than minute 5');
  assert.ok(c[24].attention! < 0.8, 'eyes drift in minute 24');
});

test('moments find the drop, the drift and the encore', () => {
  const m = moments(room(), RUNTIME);
  const landed = m.filter((x) => x.kind === 'landed').map((x) => x.s);
  const drifted = m.filter((x) => x.kind === 'drifted').map((x) => x.s);
  assert.ok(landed.some((s) => Math.abs(s - 680) <= 20), `landed ${landed}`);
  assert.ok(landed.some((s) => Math.abs(s - 2320) <= 20), `landed ${landed}`);
  assert.ok(drifted.some((s) => Math.abs(s - 1470) <= 60), `drifted ${drifted}`);
  for (let i = 1; i < m.length; i++) assert.ok(m[i].s >= m[i - 1].s, 'in time order');
});

test('a flat room has no moments', () => {
  const t = emptyTotals();
  for (let s = 0; s < 600; s++) add(t, { s, dp: 1, a: 1, h: 0.1 });
  assert.deepEqual(moments(t, 600), []);
});

test('a second with fewer than 3 contributors is never published', () => {
  const t = emptyTotals();
  for (let s = 0; s < 120; s++) {
    for (let v = 0; v < (s < 60 ? 2 : 3); v++) add(t, { s, dp: 10 + v, a: 1, h: 0.5 });
  }
  const c = curve(t, 120);
  assert.equal(c[0].pulse, null, 'minute 1 had only 2 people');
  assert.equal(c[0].attention, null);
  assert.ok(c[1].pulse != null, 'minute 2 had 3');
  assert.deepEqual(publish({ s: 0, pulse: 11.4, attention: 0.83, happy: 0.42 }), { s: 0, pulse: 11, attention: 0.85, happy: 0.4 });
});

test('camera tips are kept only as room-level counts', () => {
  const t = emptyTotals();
  for (const q of ['light', 'light', 'ok', 'bogus', undefined]) {
    const x = clean({ s: 1, a: 0, dp: null, h: null, q }, 60);
    if (x) add(t, x);
  }
  assert.deepEqual(t.why, { light: 2, ok: 1 }); // unknown reasons are dropped, nothing kept per second
  assert.equal(clean({ s: 1, a: 0, q: 'light' }, 60)!.q, 'light');
  assert.equal('q' in clean({ s: 1, a: 0 }, 60)!, false);
});

test('video attention: retention by minute, eyes on, pulse lift, where it loses people', () => {
  const t = emptyTotals();
  // 4 viewers; two leave after minute 2; everyone watching has eyes on 3 seconds in 4 and pulse +4
  for (let v = 0; v < 4; v++) for (let s = 0; s < (v < 2 ? 300 : 120); s++) add(t, { s, dp: 4, a: s % 4 === 0 ? 0 : 1, h: null });
  const r = videoAttention(t, 300);
  assert.deepEqual(r.retention, [1, 1, null, null, null], 'under 3 still watching: not shown');
  assert.equal(r.losesAt, 120);
  assert.equal(r.eyesOn, 0.75);
  assert.equal(r.pulseLift, 4);
  // under 3 viewers: nothing
  const few = emptyTotals();
  for (let v = 0; v < 2; v++) for (let s = 0; s < 120; s++) add(few, { s, dp: 4, a: 1, h: null });
  assert.deepEqual(videoAttention(few, 120), { retention: null, eyesOn: null, pulseLift: null, losesAt: null });
});
