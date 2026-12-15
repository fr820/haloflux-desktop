import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerVisualMapper } from '../engine/telemetry/worker-visual-mapper.mjs';

function snapshot(dispatchSeq, state, overrides = {}) {
  return {
    dispatchSeq,
    source: 'synthetic',
    sessionId: 'radar-test',
    generationId: 'radar-probe',
    eventType: 'state',
    eventTimestamp: 0,
    receivedAt: 0,
    state,
    confidence: 1,
    activityLevel: 0,
    rateKind: 'none',
    impulse: 'NONE',
    approvalElapsedMs: 0,
    ...overrides,
  };
}

function runAtRate(snapshot, rate, duration) {
  const mapper = createWorkerVisualMapper();
  const output = mapper.visual;
  assert.equal(mapper.accept(snapshot), true);
  for (let i = 0; i <= rate * duration; i++) assert.strictEqual(mapper.update(i * 1000 / rate), output);
  return output;
}

test('radar damping is frame-rate independent at 120 and 30 FPS with reused storage', () => {
  for (const state of ['THINKING', 'TOOL_EXEC', 'STREAMING', 'WAITING_APPROVAL', 'ERROR']) {
    const telemetry = snapshot(1, state, { activityLevel: 0.65 });
    const fast = runAtRate(telemetry, 120, 0.5);
    const slow = runAtRate(telemetry, 30, 0.5);
    assert.equal(fast[0], 1, state);
    for (let slot = 0; slot < fast.length; slot++) {
      assert.ok(Math.abs(fast[slot] - slow[slot]) < 1e-4, state + ', slot ' + slot);
    }
  }
});

test('a NONE heartbeat at 100 ms preserves the decaying pulse until session reset', () => {
  const mapper = createWorkerVisualMapper();
  mapper.update(0);
  mapper.accept(snapshot(10, 'IDLE', { eventType: 'impulse', impulse: 'TURN_DONE' }));
  assert.equal(mapper.visual[10], 1);
  const at100 = mapper.update(100)[10];
  mapper.accept(snapshot(11, 'IDLE', { eventType: 'heartbeat', receivedAt: 100 }));
  assert.equal(mapper.visual[10], at100);
  mapper.update(200);
  mapper.update(300);
  const at400 = mapper.update(400)[10];
  assert.ok(at400 < at100 && at400 > 0);
  mapper.accept(snapshot(12, 'UNKNOWN', { eventType: 'session_reset', receivedAt: 400 }));
  assert.deepEqual(Array.from(mapper.visual), Array(12).fill(0));
});

test('distinct overlapping pulses retain their own bounded active-time envelopes', () => {
  const mapper = createWorkerVisualMapper();
  mapper.update(0);
  mapper.accept(snapshot(1, 'IDLE', { eventType: 'impulse', impulse: 'TOOL_WARN' }));
  mapper.accept(snapshot(2, 'IDLE', { eventType: 'impulse', impulse: 'TOOL_BURST' }));
  mapper.accept(snapshot(3, 'IDLE', { eventType: 'impulse', impulse: 'TURN_DONE' }));
  for (let ms = 100; ms <= 900; ms += 100) mapper.update(ms);
  assert.ok(mapper.visual[8] > mapper.visual[9] && mapper.visual[9] > 0);
  assert.ok(mapper.visual[10] > mapper.visual[8]);
  mapper.update(1000);
  assert.equal(mapper.visual[9], 0);
  assert.ok(mapper.visual[8] > 0);
  mapper.update(1100);
  assert.equal(mapper.visual[8], 0);
  assert.ok(mapper.visual[10] > 0);
  for (let ms = 1200; ms <= 1400; ms += 100) mapper.update(ms);
  assert.deepEqual(Array.from(mapper.visual), Array(12).fill(0));
});

test('clock rebase discards the sleep gap while keeping visual progress and pulse age', () => {
  const mapper = createWorkerVisualMapper();
  mapper.accept(snapshot(1, 'TOOL_EXEC', { eventType: 'impulse', impulse: 'TOOL_BURST' }));
  mapper.update(0);
  mapper.update(100);
  const early = mapper.visual.slice();
  mapper.resetClockBaseline();
  assert.equal(mapper.lastDt, 0);
  assert.deepEqual(mapper.update(60_100), early);
  assert.equal(mapper.lastDt, 0);
  mapper.update(65_100);
  assert.equal(mapper.lastDt, 0.1);
  const later = mapper.visual.slice();
  assert.ok(later[3] > early[3] && later[8] < early[8]);
  assert.deepEqual(mapper.update(64_000), later);
  assert.equal(mapper.lastDt, 0);
  assert.deepEqual(mapper.update(NaN), later);
  assert.equal(mapper.lastDt, 0);
});

test('malformed and non-increasing dispatches cannot alter the current visual or clear a pulse', () => {
  const mapper = createWorkerVisualMapper();
  assert.equal(mapper.accept(snapshot(20, 'IDLE', { impulse: 'TOOL_WARN' })), true);
  assert.equal(mapper.accept(snapshot(20, 'UNKNOWN', { eventType: 'session_reset' })), false);
  assert.equal(mapper.accept(snapshot(19, 'IDLE', { impulse: 'TURN_DONE' })), false);
  assert.equal(mapper.accept(snapshot(21, 'ERROR', { confidence: Infinity })), false);
  assert.equal(mapper.dispatchSeq, 20);
  assert.equal(mapper.visual[9], 1);
  assert.equal(mapper.visual[10], 0);
  mapper.reset();
  assert.equal(mapper.dispatchSeq, -1);
  assert.deepEqual(Array.from(mapper.visual), Array(12).fill(0));
  assert.equal(mapper.accept(snapshot(1, 'IDLE')), true);
});

test('idle is exact identity and low-confidence ordinary states approach neutral', () => {
  const mapper = createWorkerVisualMapper();
  assert.deepEqual(Array.from(mapper.update(0)), Array(12).fill(0));
  mapper.accept(snapshot(1, 'STREAMING', { activityLevel: 1 }));
  mapper.update(100);
  assert.ok(mapper.visual[3] > 0);
  mapper.accept(snapshot(2, 'IDLE'));
  assert.deepEqual(Array.from(mapper.update(200)), Array(12).fill(0));
  assert.deepEqual(Array.from(runAtRate(snapshot(1, 'ERROR', { confidence: 0.25 }), 120, 0.5)), Array(12).fill(0));
  const faint = runAtRate(snapshot(1, 'TOOL_EXEC', { confidence: 0.5 }), 120, 0.5);
  const clear = runAtRate(snapshot(1, 'TOOL_EXEC'), 120, 0.5);
  assert.ok(faint[3] > 0 && faint[3] < clear[3]);
});

test('approval keeps its amber scan at low confidence and streaming responds continuously to activity', () => {
  const approval = runAtRate(snapshot(1, 'WAITING_APPROVAL', { confidence: 0 }), 120, 0.5);
  const strong = runAtRate(snapshot(1, 'WAITING_APPROVAL'), 120, 0.5);
  const quietStream = runAtRate(snapshot(1, 'STREAMING'), 120, 0.5);
  const activeStream = runAtRate(snapshot(1, 'STREAMING', { activityLevel: 1 }), 120, 0.5);
  assert.ok(approval[7] > 0.5);
  assert.equal(approval[7], strong[7]);
  assert.equal(activeStream[7], 0);
  assert.ok(activeStream[3] > quietStream[3]);
  assert.ok(activeStream[4] > quietStream[4]);
  assert.ok(activeStream[5] > quietStream[5]);
});

test('unknown eases continuously from the current visual and converges to exact identity', () => {
  const mapper = createWorkerVisualMapper();
  mapper.update(0);
  mapper.accept(snapshot(1, 'THINKING'));
  const tint = mapper.update(100)[1];
  assert.ok(tint < 0);
  mapper.accept(snapshot(2, 'UNKNOWN', { confidence: 0 }));
  assert.equal(mapper.visual[1], tint);
  const eased = mapper.update(200)[1];
  assert.ok(eased > tint && eased < 0);
  for (let ms = 300; ms <= 6000; ms += 100) mapper.update(ms);
  assert.deepEqual(Array.from(mapper.visual), Array(12).fill(0));
});

test('settled work profiles separate ring speed, breathing and radial displacement from tint', () => {
  const settled = (state, fields) => runAtRate(snapshot(1, state, fields), 120, 8);
  const thinking = settled('THINKING');
  const tool = settled('TOOL_EXEC');
  assert.ok(Math.abs(1 + thinking[3] - 0.68) < 1e-4);
  assert.ok(Math.abs(1 + tool[3] - 1.65) < 1e-4);
  assert.ok(thinking[4] > 0 && thinking[5] > 0 && thinking[5] < 0.6);
  assert.ok(tool[5] > 2 * thinking[5]);
  assert.ok(thinking[6] < 0);
  assert.ok(Math.abs(thinking[1] + 0.24) < 1e-6 && Math.abs(tool[1] - 0.34) < 1e-6);

  let previous;
  for (const activityLevel of [0, 0.25, 0.5, 0.75, 1]) {
    const stream = settled('STREAMING', { activityLevel });
    assert.ok(stream[6] > 0 && stream[6] < 0.1, 'slight outward displacement');
    assert.ok(Math.abs(stream[1] - (0.18 + activityLevel * 0.12)) < 1e-6);
    if (previous) {
      assert.ok(stream[3] > previous[3] && stream[5] > previous[5]);
      assert.ok(stream[6] >= previous[6]);
      assert.ok(stream[3] - previous[3] < 0.25);
    }
    previous = stream;
  }
  for (const state of ['IDLE', 'UNKNOWN']) assert.deepEqual(Array.from(settled(state)), Array(12).fill(0));
  const error = settled('ERROR');
  assert.ok(error[11] > 0 && error[5] > tool[5]);
});

test('rapid interrupted color ramps preserve visible values and never target a third state', () => {
  const mapper = createWorkerVisualMapper();
  let seq = 0, frame = 0;
  const set = (state, impulse = 'NONE') => mapper.accept(snapshot(++seq, state,
    { continuous: true, activityLevel: 0.82, impulse }));
  const step = () => mapper.update(1000 * ++frame / 120);
  set('THINKING');
  mapper.update(0);
  for (let i = 0; i < 720; ++i) step();
  const weights = mapper.weights;
  assert.deepEqual([...weights], [1, 0, 0, 0]);
  for (let i = 0; i < 50; ++i) {
    const before = [...weights], v = [...mapper.visual];
    assert.ok(i % 2 ? set('THINKING') : set('TOOL_EXEC', 'TOOL_BURST'));
    assert.equal(mapper.weights, weights);
    assert.deepEqual([...weights], before);
    assert.deepEqual([...mapper.visual], v);
    for (let j = 0; j < 5; ++j) {
      const old = weights[0];
      step();
      assert.ok(Math.abs(weights[0] + weights[1] - 1) < 1e-5);
      assert.ok(Math.abs(weights[0] - old) <= 0.041);
      assert.equal(weights[2], 0);
      assert.equal(weights[3], 0);
    }
  }
  for (const [state, expected] of [
    ['ERROR', [0, 0, 0, 1]], ['STREAMING', [0, 0, 1, 0]], ['TOOL_EXEC', [0, 1, 0, 0]],
    ['WAITING_APPROVAL', [0, 0, 0, 0]], ['THINKING', [1, 0, 0, 0]], ['IDLE', [0, 0, 0, 0]],
    ['STREAMING', [0, 0, 1, 0]], ['UNKNOWN', [0, 0, 0, 0]],
  ]) {
    const before = [...weights], visual = [...mapper.visual];
    assert.ok(set(state));
    assert.deepEqual([...weights], before);
    assert.deepEqual([...mapper.visual], visual);
    for (let i = 0; i < 720; ++i) step();
    assert.deepEqual([...weights], expected);
    if (state === 'WAITING_APPROVAL') assert.ok(mapper.visual[7] > 0.7);
    if (state === 'IDLE' || state === 'UNKNOWN') assert.deepEqual([...mapper.visual], Array(12).fill(0));
  }
  assert.equal(mapper.accept(snapshot(++seq, 'TOOL_EXEC', { continuous: 'true' })), false);
  mapper.reset();
  assert.equal(mapper.weights, null);
});
