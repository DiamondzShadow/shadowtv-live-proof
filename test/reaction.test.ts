import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReactionMeter, parseJoinLink, readinessOf, viewerToken } from '../apps/screening-room/src/reaction.ts';

test('pulse is sent only as a change against the viewer’s own first minute', () => {
  const m = new ReactionMeter();
  let t = 0;
  for (; t <= 60_000; t += 2000) m.onPulse(70, 60, t);
  assert.equal(m.baselineReady, true);
  m.onValidation(0, t);
  m.onPulse(77, 60, t);
  const s = m.sample(100, t);
  assert.equal(s.dp, 10, '+10% vs baseline');
  assert.equal(s.a, 1);
  assert.equal(JSON.stringify(s).includes('77'), false, 'the rate itself never appears');
});

test('no pulse change before the baseline, nothing from low-confidence or stale readings', () => {
  const m = new ReactionMeter();
  m.onPulse(70, 60, 0);
  assert.equal(m.sample(1, 1000).dp, null, 'still calibrating');
  for (let t = 0; t <= 62_000; t += 2000) m.onPulse(70, 60, t);
  m.onPulse(140, 10, 63_000); // not confident: ignored
  assert.equal(m.sample(2, 63_500).dp, 0);
  assert.equal(m.sample(3, 80_000).dp, null, 'stale after 5 s');
});

test('attention and smile', () => {
  const m = new ReactionMeter();
  m.onValidation(1, 0); // no face
  m.onHappy(87, 0); // percent → 0.9
  const s = m.sample(0, 500);
  assert.equal(s.a, 0);
  assert.equal(s.h, 0.9);
  assert.equal(m.sample(0, 10_000).a, 0, 'stale validation counts as away');
});

test('join links: https, id, and the code in the fragment', () => {
  assert.deepEqual(parseJoinLink('https://liveproof.diamondz.one/screening/0123456789abcdef#AbCdEf123456'), { api: 'https://liveproof.diamondz.one', id: '0123456789abcdef', code: 'AbCdEf123456' });
  assert.equal(parseJoinLink('http://liveproof.diamondz.one/screening/0123456789abcdef#AbCdEf123456'), null);
  assert.equal(parseJoinLink('https://x/screening/0123456789abcdef'), null, 'no code');
  assert.equal(parseJoinLink('nonsense'), null);
  assert.match(viewerToken(), /^[A-Za-z0-9_-]{24}$/);
});

test('guidance under the camera follows SmartSpectra readiness', () => {
  const m = new ReactionMeter();
  assert.equal(m.guidance(0).text, 'Starting the camera…');
  m.onValidation(5, 1000);
  assert.deepEqual(m.guidance(1500), { tone: 'fix', text: 'Too dark · face a window or a lamp' });
  m.onValidation(0, 2000);
  assert.equal(m.guidance(2500).tone, 'wait'); // face OK, no confident pulse yet
  m.onPulse(70, 20, 3000); // low confidence: still waiting
  assert.equal(m.guidance(3500).tone, 'wait');
  m.onPulse(70, 80, 4000);
  m.onValidation(0, 4000);
  assert.deepEqual(m.guidance(4000), { tone: 'ok', text: 'Reading you ✓ · learning your normal, 60s left' });
  m.onValidation(99, 5000);
  assert.equal(m.guidance(5000).tone, 'fix'); // unknown code still asks to adjust
  assert.equal(m.guidance(20_000).text, 'Starting the camera…'); // stale status
});

test('each second carries which camera tip group was showing', () => {
  assert.equal(readinessOf(5), 'light');
  assert.equal(readinessOf(15), 'framing');
  assert.equal(readinessOf(0), 'ok');
  assert.equal(readinessOf(null), 'camera');
  assert.equal(readinessOf(99), 'other');
  const m = new ReactionMeter();
  m.onValidation(1, 1000);
  assert.equal(m.sample(0, 1500).q, 'no_face');
  assert.equal(m.sample(1, 60_000).q, 'camera'); // no fresh status
});
