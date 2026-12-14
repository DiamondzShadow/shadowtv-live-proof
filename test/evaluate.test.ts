import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, maxSwing, typicalSwing, V, type Challenge, type Series } from '../src/evaluate.ts';
import { pickChallenge, nextCheckDelay, promptKinds, CHECK, SCHEDULE } from '../src/challenge.ts';

const HZ = 15; // frames per second the verifier feeds the SDK
const LEN = 45_000;
const ts = (every = 1000 / HZ) => Array.from({ length: Math.floor(LEN / every) }, (_, i) => Math.round(i * every));

/** Synthetic recording of one check. breathAmp(t) shapes the chest trace; happy(t) the smile score. */
function series(o: { faceCode?: (t: number) => number; pulseConf?: number; breathAmp?: (t: number) => number; happy?: (t: number) => number } = {}): Series {
  const t15 = ts();
  return {
    validation: t15.map((t) => ({ t, code: o.faceCode ? o.faceCode(t) : V.ok })),
    pulse: ts(1000).filter((t) => t > 12_000).map((t) => ({ t, value: 72, confidence: o.pulseConf ?? 70 })),
    breath: t15.map((t) => ({ t, value: (o.breathAmp ? o.breathAmp(t) : 1) * Math.sin((2 * Math.PI * t) / 4000) })),
    happy: ts(500).map((t) => ({ t, score: o.happy ? o.happy(t) : 0.1 })),
  };
}

const breathC: Challenge = { id: 'c1', kind: 'deep_breath', issuedAt: 18_000, windowMs: 10_000 };
const smileC: Challenge = { id: 'c2', kind: 'smile', issuedAt: 18_000, windowMs: 10_000 };
const inWindow = (c: Challenge) => (t: number) => t >= c.issuedAt + 2000 && t < c.issuedAt + 6000;

test('swing helpers measure the chest trace', () => {
  const tr = Array.from({ length: 200 }, (_, i) => ({ t: i * 100, value: Math.sin((2 * Math.PI * i * 100) / 4000) }));
  assert.ok(Math.abs(maxSwing(tr, 0, 20_000, 4000) - 2) < 0.05);
  assert.ok(Math.abs(typicalSwing(tr, 0, 12_000, 4000) - 2) < 0.1);
});

test('a live person who takes the deep breath passes', () => {
  const v = evaluate(series({ breathAmp: (t) => (inWindow(breathC)(t) ? 3 : 1) }), breathC);
  assert.equal(v.result, 'pass', v.reasons.join(' '));
});

test('a live person who smiles passes', () => {
  const v = evaluate(series({ happy: (t) => (inWindow(smileC)(t) ? 0.85 : 0.1) }), smileC);
  assert.equal(v.result, 'pass', v.reasons.join(' '));
});

test('a replay that ignores the prompt fails', () => {
  const v = evaluate(series(), breathC); // steady breathing, never a deep breath
  assert.equal(v.result, 'fail');
  assert.match(v.reasons.join(' '), /No deep breath/);
});

test('a big breath BEFORE the prompt does not count', () => {
  const early = (t: number) => (t >= 4000 && t < 8000 ? 3 : 1);
  assert.equal(evaluate(series({ breathAmp: early }), breathC).result, 'fail');
});

test('a smile that was already there does not count as an answer', () => {
  const v = evaluate(series({ happy: () => 0.8 }), smileC);
  assert.equal(v.result, 'fail');
});

test('two people on camera fails', () => {
  const v = evaluate(series({ faceCode: () => V.multipleFaces, breathAmp: (t) => (inWindow(breathC)(t) ? 3 : 1) }), breathC);
  assert.equal(v.result, 'fail');
  assert.match(v.reasons.join(' '), /More than one face/);
});

test('nobody on camera fails', () => {
  assert.equal(evaluate(series({ faceCode: () => V.noFace }), breathC).result, 'fail');
});

test('no readable pulse is inconclusive, never a pass', () => {
  const v = evaluate(series({ pulseConf: 10, breathAmp: (t) => (inWindow(breathC)(t) ? 3 : 1) }), breathC);
  assert.equal(v.result, 'inconclusive');
  assert.match(v.reasons.join(' '), /pulse/);
});

test('an unreadable picture is inconclusive', () => {
  const v = evaluate({ validation: [], pulse: [], breath: [], happy: [] }, breathC);
  assert.equal(v.result, 'inconclusive');
});

test('verdicts carry no vitals', () => {
  const v = evaluate(series({ breathAmp: (t) => (inWindow(breathC)(t) ? 3 : 1) }), breathC);
  assert.deepEqual(Object.keys(v.scores).sort(), ['face', 'pulse', 'response']);
  for (const x of Object.values(v.scores)) assert.ok(x >= 0 && x <= 1);
});

test('prompts land inside the check with a baseline before them', () => {
  let s = 1;
  const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 200; i++) {
    const c = pickChallenge(rng, String(i));
    assert.ok(c.issuedAt >= CHECK.promptFromMs && c.issuedAt <= CHECK.promptToMs);
    assert.ok(c.issuedAt + c.windowMs <= CHECK.lengthMs);
    const d = nextCheckDelay(rng, i === 0);
    assert.ok(d >= (i === 0 ? SCHEDULE.firstFromMs : SCHEDULE.nextFromMs));
  }
});

test('prompt kinds can be limited to the deep breath', () => {
  assert.deepEqual(promptKinds('deep_breath'), ['deep_breath']);
  assert.deepEqual(promptKinds('nonsense'), ['deep_breath', 'smile']);
  for (let i = 0; i < 20; i++) assert.equal(pickChallenge(() => i / 20, 'x', ['deep_breath']).kind, 'deep_breath');
  assert.equal(pickChallenge(() => 0.1, 'x').kind, 'deep_breath');
  assert.equal(pickChallenge(() => 0.9, 'x').kind, 'smile');
});
