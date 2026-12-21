import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, clean, curve, emptyTotals, engagement, moments, publish, videoAttention } from '../src/screening.ts';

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
  assert.deepEqual(publish({ s: 0, pulse: 11.4, attention: 0.83, happy: 0.42 }), { s: 0, pulse: 11, attention: 0.85, happy: 0.4, breath: null, held: null, movement: null, likes: 0, shares: 0, engagement: null });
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
  assert.deepEqual(videoAttention(few, 120), { retention: null, eyesOn: null, pulseLift: null, losesAt: null, engagement: null, likes: 0, shares: 0 });
});

test('new signals: breathing, held breath, movement, likes, shares and watch pulse are cleaned and clamped', () => {
  assert.deepEqual(clean({ s: 2, a: 1, dp: 3, h: 0.2, db: 99, bh: 1, mv: 0.44, lk: 9, sh: 4, w: 1 }, RUNTIME), { s: 2, dp: 3, a: 1, h: 0.2, db: 60, bh: 1, mv: 0.4, lk: 1, sh: 1, w: 1 });
  assert.deepEqual(clean({ s: 2, a: 0, dp: null, h: null, db: 'x', bh: 7, mv: -3, lk: -2, sh: 'y', w: 5 }, RUNTIME), { s: 2, dp: null, a: 0, h: null, mv: 0 });
});

test('engagement weighs eyes on, pulse, breathing, held breath, smiles, likes and shares', () => {
  assert.equal(engagement({ attention: null, pulse: 10, breath: 20, held: 1, happy: 1, likesPerViewer: 1, sharesPerViewer: 1 }), null, 'no one watching, no score');
  assert.equal(engagement({ attention: 1, pulse: 10, breath: -20, held: 1, happy: 1, likesPerViewer: 3, sharesPerViewer: 3 }), 100);
  assert.equal(engagement({ attention: 0.5, pulse: null, breath: null, held: null, happy: null, likesPerViewer: 0, sharesPerViewer: 0 }), 18);
  assert.equal(engagement({ attention: 1, pulse: -5, breath: 0, held: 0, happy: 0, likesPerViewer: 0, sharesPerViewer: 0 }), 35, 'a falling pulse adds nothing');
});

test('the room holding its breath and a burst of likes become moments; likes need 3 watching', () => {
  const t = emptyTotals();
  for (let v = 0; v < 4; v++) {
    for (let s = 0; s < 600; s++) {
      add(t, clean({ s, a: 1, dp: 0, h: 0, db: 0, bh: s >= 300 && s < 306 ? 1 : 0, mv: 0.1, lk: s === 100 ? 1 : 0, sh: s === 100 && v === 0 ? 1 : 0 }, 600)!);
    }
  }
  const m = moments(t, 600);
  assert.ok(m.some((x) => x.kind === 'held' && Math.abs(x.s - 302) <= 4), 'held breath near 5:00');
  assert.ok(m.some((x) => x.kind === 'liked' && Math.abs(x.s - 100) <= 5), 'likes near 1:40');
  const c = curve(t, 600, 60);
  assert.equal(c[1].likes, 4);
  assert.equal(c[1].shares, 1);
  assert.ok((c[5].held ?? 0) > 0);
  // the same likes from only 2 viewers are not counted
  const few = emptyTotals();
  for (let v = 0; v < 2; v++) for (let s = 0; s < 120; s++) add(few, clean({ s, a: 1, lk: s === 30 ? 3 : 0 }, 120)!);
  assert.equal(curve(few, 120, 60)[0].likes, 0);
  const va = videoAttention(t, 600);
  assert.equal(va.likes, 4);
  assert.ok((va.engagement ?? 0) >= 35);
});

test('the server caps each viewer: likes 5 s apart and 3 a minute, shares 30 s apart and 1 a minute, whatever the app sends', async () => {
  const { ScreeningStore } = await import('../src/screeningStore.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  let t = 1_000_000;
  const st = new ScreeningStore(join(mkdtempSync(join(tmpdir(), 'lk-')), 'sc.json'), () => t, 'k'.repeat(32));
  const { id, code } = st.create('chan', 'Cut', 'https://example.com/v.mp4', 600);
  const samples = Array.from({ length: 60 }, (_, s) => ({ s, a: 1, dp: 0, lk: 1, sh: 1 }));
  const r = st.react(id, code, 'v'.repeat(20), samples, { prefix: '10.0.0', family: 'v4' });
  assert.ok('counted' in r && r.counted === 60);
  const tot = (st as unknown as { data: Record<string, { totals: { lk?: number[]; sh?: number[] } }> }).data[id].totals;
  assert.equal((tot.lk ?? []).reduce((a, b) => a + (b ?? 0), 0), 3, 'at most 3 likes a minute, 5 s apart');
  assert.equal((tot.sh ?? []).reduce((a, b) => a + (b ?? 0), 0), 1, 'at most 1 share a minute');
  // a later post, out of order, can't slip a like in next to a counted one or past the minute's cap
  t += 5000;
  const r2 = st.react(id, code, 'v'.repeat(20), [{ s: 61, a: 1, lk: 1 }, { s: 63, a: 1, lk: 1 }, { s: 120, a: 1, lk: 1 }], { prefix: '10.0.0', family: 'v4' });
  assert.ok('counted' in r2 && r2.counted === 3);
  assert.equal((tot.lk ?? []).reduce((a, b) => a + (b ?? 0), 0), 5, 's=61 and s=120 count; s=63 is within 5 s of 61');
  t += 5000;
  st.react(id, code, 'v'.repeat(20), [{ s: 30, a: 1, lk: 1 }], { prefix: '10.0.0', family: 'v4' }); // minute 0 is full (already-seen second, too)
  t += 5000;
  st.react(id, code, 'v'.repeat(20), [{ s: 200, a: 1, lk: 1 }], { prefix: '10.0.0', family: 'v4' });
  assert.equal((tot.lk ?? []).reduce((a, b) => a + (b ?? 0), 0), 6);
});

test('one liker in a room of 3 adds only their own share of the likes score', () => {
  const t = emptyTotals();
  // what the server lets through for one viewer liking all minute: 3 likes
  for (let v = 0; v < 3; v++) for (let s = 0; s < 60; s++) add(t, clean({ s, a: 1, dp: 0, lk: v === 0 && (s === 0 || s === 5 || s === 10) ? 1 : 0 }, 60)!);
  const base = engagement({ attention: 1, pulse: 0, breath: null, held: null, happy: null, likesPerViewer: 0, sharesPerViewer: 0 });
  const e = curve(t, 60, 60)[0].engagement!;
  assert.ok(e - base! <= 4, `one liker added ${e - base!} points`);
});

test('one viewer alone cannot make a liked moment; most of the room can', () => {
  const room = (likers: number, viewers: number) => {
    const t = emptyTotals();
    for (let v = 0; v < viewers; v++) for (let s = 0; s < 300; s++) add(t, clean({ s, a: 1, lk: v < likers && (s === 98 || s === 103 || s === 108) ? 1 : 0 }, 300)!);
    return moments(t, 300).some((m) => m.kind === 'liked');
  };
  assert.equal(room(1, 4), false);
  assert.equal(room(1, 6), false);
  assert.equal(room(3, 4), true);
});

test('watch share counts only seconds with 3+ pulse readings', async () => {
  const { watchPulseShare } = await import('../src/screening.ts');
  const t = emptyTotals();
  for (let s = 0; s < 10; s++) add(t, clean({ s, a: 1, dp: 1, w: 1 }, 100)!); // one watch viewer alone
  assert.equal(watchPulseShare(t), 0);
  for (let v = 0; v < 2; v++) for (let s = 0; s < 10; s++) add(t, clean({ s, a: 1, dp: 1 }, 100)!);
  assert.equal(watchPulseShare(t), 0.3);
});
