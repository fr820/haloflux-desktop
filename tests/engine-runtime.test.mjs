// Deterministic runtime regression tests. These doubles do not measure Chromium, the GPU,
// device refresh rate, Worker CPU utilization, or the performance of the HALOFLUX renderer.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm, { Script } from 'node:vm';
import { assemble, buildWorkerBundle } from '../engine/index.mjs';
import { desktopSourceProfiles } from '../engine/desktop/native-source.mjs';

const runtimeFile = name => readFile(new URL('../engine/runtime/' + name, import.meta.url), 'utf8');
const [protocol, registry, worker] = await Promise.all(
  ['protocol.js', 'renderer-registry.js', 'worker.js'].map(runtimeFile),
);

function harness({ initial = {}, context = {}, registrySource = registry, rendererId = 'haloflux',
  contextType = '2d', initHook } = {}) {
  const replies = [], renders = [], states = [], configs = [], contexts = [], resizes = [];
  let callback = null, now = 0, stopped = 0, disposed = 0, lastDt = null, schedule = null;
  let renderError = false;
  class FakeCanvas extends EventTarget {
    width = 1;
    height = 1;
    getContext(type) {
      contexts.push(type);
      return context;
    }
  }
  const canvas = new FakeCanvas();
  const self = {
    postMessage: value => replies.push(value),
    requestAnimationFrame(fn) {
      assert.equal(callback, null, 'only one RAF can be pending');
      callback = fn;
      return 1;
    },
    cancelAnimationFrame(id) {
      assert.equal(id, 1);
      callback = null;
      stopped++;
    },
    addEventListener() {},
  };
  function factory() {
    return {
      id: rendererId, contextType,
      init(canvas, ctx, options) {
        schedule = options.schedule;
        return initHook?.();
      },
      resize: (...size) => resizes.push(size),
      setState: state => states.push(state),
      setConfig: config => configs.push(config),
      update: dt => { lastDt = dt; },
      render() {
        if (renderError) throw new Error('test render failure');
        renders.push({ now, dt: lastDt });
      },
      dispose: () => { disposed++; },
      status: () => ({ ringAccent: [3, 5, 7] }),
    };
  }
  vm.runInNewContext([protocol, registrySource, worker].join('\n'), {
    self, OffscreenCanvas: FakeCanvas, performance: { now: () => now },
    setTimeout: () => assert.fail('Worker rendering must not schedule a wall-clock timer'),
    setInterval: () => assert.fail('Worker rendering must not schedule a wall-clock timer'),
    createHaloFluxRenderer: factory, testFactory: factory,
  });
  async function send(type, fields = {}) {
    self.onmessage({ data: { type, generationId: 1, ...fields } });
    await new Promise(resolve => setImmediate(resolve));
  }
  function start() {
    return send('INIT', { canvas, rendererId, width: 600, height: 380, dpr: 3, config: {}, ...initial });
  }
  async function stats() {
    await send('STATUS', { requestId: 10 });
    const reply = replies.at(-1);
    assert.equal(reply.type, 'STATUS');
    assert.equal(reply.requestId, 10);
    return reply.stats;
  }
  function tick(timestamp) {
    now = timestamp;
    const current = callback;
    callback = null;
    current?.(now);
  }
  return { start, stats, send, tick, renders, replies, canvas, contexts, states, configs, resizes, self,
    schedule: (delay, fn) => schedule(delay, fn), failRender: () => { renderError = true; },
    get callback() { return callback; },
    get pending() { return callback !== null; },
    get canceled() { return stopped; },
    get disposed() { return disposed; },
  };
}

// Quantize to 0.1 ms to reproduce alternating 4.1/4.2 ms values at 240 Hz.
function quantized(i, interval) {
  return Math.floor(i * interval * 10) / 10;
}

for (const [hz, target, p, q] of [
  [240, 120, 1, 2], [240, 80, 1, 3], [240, 60, 1, 4], [144, 120, 5, 6],
  [165, 120, 8, 11], [60, 120, 1, 1], [360, 120, 1, 3],
]) {
  test(hz + ' Hz with target ' + target + ' draws ' + p + '/' + q + ' of VSync slots', async () => {
    const h = harness({ initial: { config: { targetFps: target } } });
    await h.start();
    const times = Array.from({ length: 900 }, (_, i) => quantized(i, 1000 / hz));
    for (const time of times) h.tick(time);
    const { scheduler, callbacks } = await h.stats();
    assert.equal(scheduler.mode, 'vsync');
    assert.equal(scheduler.samples, 24);
    assert.equal(scheduler.snappedHz, hz);
    assert.equal(scheduler.step, p === 1 ? q : null);
    assert.equal(scheduler.ratio.p, p);
    assert.equal(scheduler.ratio.q, q);
    assert.equal(callbacks, 900);
    const anchor = times.indexOf(h.renders[1].now);
    const drawTimes = new Set(h.renders.slice(1).map(draw => draw.now));
    let frames = 0;
    for (let i = anchor + 1; i < times.length; i++) {
      frames += Number(drawTimes.has(times[i]));
      assert.equal(frames, Math.floor((i - anchor) * p / q));
    }
    const steady = h.renders.filter(({ now }) => now > 1000);
    for (let i = 1; i < steady.length; i++) {
      const elapsed = steady[i].now - steady[i - 1].now;
      const slots = Math.round(elapsed * hz / 1000);
      assert.ok(slots === Math.floor(q / p) || slots === Math.ceil(q / p));
      assert.ok(Math.abs(elapsed - slots * 1000 / hz) <= 0.101);
    }
  });
}

test('4.16 ms ticks stay near 120 Hz while respecting the cumulative frame quota', async () => {
  const h = harness();
  await h.start();
  for (let i = 0; i < 18000; i++) h.tick(quantized(i, 4.16));
  const { scheduler } = await h.stats();
  assert.equal(scheduler.snappedHz, 240);
  // Frame 0 is the first paint. The rate-limited epoch starts immediately after sampling.
  const steady = h.renders.slice(1);
  let longGaps = 0;
  for (let i = 1; i < steady.length; i++) {
    const elapsed = steady[i].now - steady[0].now;
    assert.ok(i <= elapsed * 120 / 1000 + 1e-7, 'frame quota exceeded');
    const gap = steady[i].now - steady[i - 1].now;
    assert.ok(gap >= 8.2 && gap <= 12.6);
    if (gap > 9) longGaps++;
  }
  assert.ok(longGaps > 0 && longGaps < steady.length * 0.005);
  const actual = (steady.length - 1) * 1000 / (steady.at(-1).now - steady[0].now);
  assert.ok(actual > 119.95 && actual <= 120);
});

for (const [name, period] of [['unlisted 100 Hz', () => 10], ['unstable clock', i => i % 2 ? 9 : 13]]) {
  test(name + ' uses the timestamp cap', async () => {
    const h = harness({ initial: { config: { targetFps: 60 } } });
    await h.start();
    let timestamp = 0;
    for (let i = 0; i < 300; i++) {
      h.tick(timestamp);
      timestamp += period(i);
    }
    const { scheduler } = await h.stats();
    assert.equal(scheduler.mode, 'timestamp');
    assert.equal(scheduler.snappedHz, null);
    for (let i = 1; i < h.renders.length; i++) {
      assert.ok(h.renders[i].now - h.renders[i - 1].now >= 1000 / 60);
    }
  });
}

test('pause cancels RAF and freezes pending events, resume starts with dt=0', async () => {
  const h = harness();
  await h.start();
  let hits = 0;
  h.schedule(0.2, () => hits++);
  for (let i = 0; i < 30; i++) h.tick(i * 1000 / 240);
  await h.send('SET_ACTIVE', { active: false });
  const paused = await h.stats();
  assert.equal(h.pending, false);
  assert.equal(h.canceled, 1);
  assert.equal(paused.running, false);
  assert.equal(paused.pendingEvents, 1);
  h.tick(100000);
  const still = await h.stats();
  assert.equal(still.simulationTime, paused.simulationTime);
  assert.equal(still.callbacks, paused.callbacks);
  await h.send('SET_ACTIVE', { active: true });
  h.tick(100000);
  assert.equal(h.renders.at(-1).dt, 0);
  assert.equal(hits, 0);
  for (let i = 1; i < 100; i++) h.tick(100000 + i * 1000 / 240);
  assert.equal(hits, 1);
  h.tick(110000);
  assert.equal(h.renders.at(-1).dt, 0.05);
});

test('legacy non-desktop messages honor an explicit idle cap across pause', async () => {
  const h = harness({
    initial: { config: { targetFps: 120, idleFps: 60 }, state: { base: 'idle', done: false, seq: 0 } },
  });
  await h.start();
  assert.equal(h.replies[0].stats.fpsLimit, 60);
  let slot = 0;
  const tick = n => { for (let i = 0; i < n; i++) h.tick(quantized(slot++, 1000 / 120)); };
  async function checkRate(base, fps) {
    tick(30); // Exclude refresh-rate calibration and the transition boundary.
    const before = await h.stats();
    tick(120);
    const after = await h.stats();
    assert.equal(after.scheduler.base, base);
    assert.equal(after.fpsLimit, fps);
    assert.equal(after.scheduler.step, 120 / fps);
    assert.ok(Math.abs(after.frames - before.frames - fps) <= 1);
  }

  await checkRate('idle', 60);
  await h.send('SET_STATE', { state: { base: 'thinking', done: false, seq: 1 } });
  await checkRate('thinking', 120);
  await h.send('SET_STATE', { state: { base: 'command', done: false, seq: 2 } });
  await checkRate('command', 120);
  await h.send('SET_STATE', { state: { base: 'idle', done: true, seq: 1 } });
  assert.equal((await h.stats()).scheduler.base, 'command');

  await h.send('SET_ACTIVE', { active: false });
  await h.send('SET_STATE', { state: { base: 'idle', done: true, seq: 3 } });
  const paused = await h.stats();
  assert.equal(h.pending, false);
  assert.equal(paused.fpsLimit, 60);
  assert.equal(h.states.at(-1).done, true);
  slot += 1200;
  tick(120);
  assert.equal((await h.stats()).callbacks, paused.callbacks);

  await h.send('SET_ACTIVE', { active: true });
  tick(1);
  assert.equal(h.renders.at(-1).dt, 0);
  await checkRate('idle', 60);
  await h.send('SET_CONFIG', { config: { targetFps: 50, idleFps: 60 }, replace: true });
  assert.equal((await h.stats()).fpsLimit, 50);
  await h.send('SET_CONFIG', { config: { targetFps: 120 }, replace: true });
  await checkRate('idle', 120);
});

test('fixed 4K pixels, state, config and disposal use one generation and context', async () => {
  const h = harness();
  await h.start();
  assert.equal(h.replies[0].type, 'READY');
  assert.equal(h.canvas.width, 1200);
  assert.equal(h.canvas.height, 760);
  await h.send('SET_STATE', { state: { base: 'command', done: false, seq: 3 } });
  await h.send('SET_STATE', { generationId: 0, state: { base: 'idle', done: true, seq: 4 } });
  assert.equal(h.states.length, 1);
  await h.send('RESIZE', { width: 800, height: 600, dpr: 2, pixelWidth: 3840, pixelHeight: 2160 });
  await h.send('SET_CONFIG', { config: { targetFps: 60, dprCap: 1 } });
  const stats = await h.stats();
  assert.equal(stats.fpsLimit, 60);
  assert.equal(stats.dpr, 1);
  assert.deepEqual(h.resizes, [[800, 600, 2], [800, 600, 1]]);
  assert.equal(h.canvas.width, 3840);
  assert.equal(h.canvas.height, 2160);
  assert.deepEqual(h.contexts, ['2d']);
  assert.equal(h.configs.length, 1);
  await h.send('DISPOSE');
  assert.equal(h.replies.at(-1).type, 'DISPOSED');
  assert.equal(h.disposed, 1);
  assert.equal(h.pending, false);
  await h.send('STATUS', { requestId: 12 });
  assert.equal(h.replies.at(-1).type, 'DISPOSED');
});

test('a WebGL2 factory selects its context before renderer initialization', async () => {
  const h = harness({ initial: { active: false }, rendererId: 'shader', contextType: 'webgl2',
    registrySource: "function getRendererRegistry() { return { shader: { id: 'shader', contextType: 'webgl2', factory: testFactory } }; }" });
  await h.start();
  assert.equal(h.replies[0].type, 'READY');
  assert.equal(h.replies[0].contextType, 'webgl2');
  assert.deepEqual(h.contexts, ['webgl2']);
  assert.equal(h.pending, false);
});

test('state and disposal wait for asynchronous renderer initialization', async () => {
  let finishInit;
  const h = harness({ initHook: () => new Promise(resolve => { finishInit = resolve; }) });
  await h.start();
  await h.send('SET_STATE', { state: { base: 'thinking', done: false, seq: 1 } });
  await h.send('DISPOSE');
  assert.equal(h.states.length, 0);
  assert.equal(h.replies.length, 0);
  assert.equal(h.pending, false);
  finishInit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.replies.map(reply => reply.type), ['READY', 'DISPOSED']);
  assert.equal(h.states.length, 1);
  assert.equal(h.disposed, 1);
  assert.equal(h.pending, false);
});

const scheduleState = (state, seq, reason = 'fixture') => ({ state, seq, reason });
const newHarness = (state = 'ACTIVE_120') => harness({ initial: {
  scheduleState: scheduleState(state, 0, 'init'), config: { targetFps: 120, idleFps: 60 },
  state: { base: 'idle', done: false, seq: 0 }, pixelWidth: 3840, pixelHeight: 2160,
} });
const transition = (h, state, seq, fields = {}) =>
  h.send('SET_SCHEDULE_STATE', { scheduleState: scheduleState(state, seq), ...fields });

test('sequenced active cadence is 120, frozen is silent and resume excludes 60 seconds of wall time', async () => {
  const h = newHarness();
  await h.start();
  for (let i = 0; i < 40; i++) h.tick(quantized(i, 1000 / 120));
  const warmed = await h.stats();
  for (let i = 40; i < 160; i++) h.tick(quantized(i, 1000 / 120));
  const active = await h.stats();
  assert.equal(active.fpsLimit, 120);
  assert.equal(active.rafCallbacks - warmed.rafCallbacks, 120);
  assert.ok(Math.abs(active.drawCount - warmed.drawCount - 120) <= 1);
  assert.equal(h.canvas.width, 3840);
  assert.equal(h.canvas.height, 2160);

  await transition(h, 'FROZEN_0', 1);
  const before = await h.stats();
  for (let i = 160; i < 7360; i++) h.tick(quantized(i, 1000 / 120));
  const after = await h.stats();
  for (const metric of ['rafCallbacks', 'drawCount', 'timerCallbacks', 'messagesReceived', 'simulationTime']) {
    assert.equal(after[metric], before[metric], metric);
  }
  assert.equal(after.statusRequests - before.statusRequests, 1);
  assert.equal(after.rafPending, false);
  assert.equal(after.drawingTimerPending, false);
  assert.equal(after.staticRedrawCount, 0);

  await transition(h, 'ACTIVE_120', 2);
  assert.equal(h.pending, true);
  h.tick(quantized(7360, 1000 / 120));
  const resumed = await h.stats();
  assert.equal(resumed.lastFrameDt, 0);
  assert.equal(resumed.simulationTime, before.simulationTime);
  h.tick(quantized(7361, 1000 / 120));
  const second = await h.stats();
  assert.equal(second.drawCount, resumed.drawCount + 1);
  assert.ok(Math.abs(second.lastFrameDt - 0.0083) < 1e-9);
  assert.ok(Math.abs(second.simulationTime - resumed.simulationTime - 0.0083) < 1e-9);
  assert.deepEqual(Array.from(resumed.transitionLog, entry => entry.newState), ['ACTIVE_120', 'FROZEN_0', 'ACTIVE_120']);
  assert.ok(resumed.transitionLog.every(entry => Number.isFinite(entry.timestamp) && entry.reason));
});

test('frozen defers paired geometry until one static paint and distinguishes context restore', async () => {
  const h = newHarness();
  await h.start();
  h.tick(0);
  await transition(h, 'FROZEN_0', 1);
  const before = await h.stats();
  await h.send('SET_CONFIG', { config: { dprCap: 1 }, deferStatic: true });
  assert.equal((await h.stats()).drawCount, before.drawCount);
  const resized = { width: 800, height: 500, dpr: 3, pixelWidth: 3840, pixelHeight: 2160 };
  await h.send('RESIZE', resized);
  const after = await h.stats();
  assert.deepEqual(h.resizes, [[800, 500, 1]]);
  assert.equal(after.currentState, 'FROZEN_0');
  assert.equal(after.rafPending, false);
  assert.equal(after.rafCallbacks, before.rafCallbacks);
  assert.equal(after.simulationTime, before.simulationTime);
  assert.equal(after.drawCount, before.drawCount + 1);
  assert.equal(after.staticRedrawCount, 1);
  assert.deepEqual(Array.from(after.staticRedrawLog[0].reasons), ['config', 'resize']);

  await h.send('RESIZE', resized);
  assert.equal((await h.stats()).drawCount, after.drawCount);
  await h.send('CONTEXT_RESTORED');
  const restored = await h.stats();
  assert.equal(restored.staticRedrawCount, 2);
  assert.deepEqual(Array.from(restored.staticRedrawLog.at(-1).reasons), ['context-restored']);
});

test('hidden coalesces geometry and config for frozen restoration, and active restoration has one RAF', async () => {
  const h = newHarness();
  await h.start();
  h.tick(0);
  await transition(h, 'HIDDEN_SLEEP', 1);
  const hidden = await h.stats();
  await h.send('RESIZE', { width: 700, height: 460, dpr: 2, pixelWidth: 3840, pixelHeight: 2160 });
  await h.send('RESIZE', { width: 800, height: 490, dpr: 2, pixelWidth: 3840, pixelHeight: 2160 });
  await h.send('SET_CONFIG', { config: { dprCap: 1.5 } });
  h.tick(20000);
  const still = await h.stats();
  assert.equal(still.drawCount, hidden.drawCount);
  assert.equal(still.rafCallbacks, hidden.rafCallbacks);
  assert.deepEqual(h.resizes, []);

  await transition(h, 'FROZEN_0', 2);
  const restored = await h.stats();
  assert.deepEqual(h.resizes, [[800, 490, 1.5]]);
  assert.equal(restored.drawCount, hidden.drawCount + 1);
  assert.equal(restored.staticRedrawCount, 1);
  assert.equal(restored.simulationTime, hidden.simulationTime);
  assert.equal(h.pending, false);

  await transition(h, 'HIDDEN_SLEEP', 3);
  await transition(h, 'ACTIVE_120', 4);
  assert.equal(h.pending, true);
  h.tick(30000);
  assert.equal((await h.stats()).lastFrameDt, 0);
});

test('rapid scheduling changes ignore stale generations, sequence conflicts and legacy overrides', async () => {
  const h = newHarness();
  await h.start();
  const retired = h.callback;
  await transition(h, 'HIDDEN_SLEEP', 2);
  await transition(h, 'ACTIVE_120', 1);
  await transition(h, 'ACTIVE_120', 3, { generationId: 2 });
  await transition(h, 'ACTIVE_120', 2);
  await transition(h, 'HIDDEN_SLEEP', 2);
  await transition(h, 'DECEL_STOP', 3);
  await h.send('SET_ACTIVE', { active: true });
  const still = await h.stats();
  assert.equal(still.currentState, 'HIDDEN_SLEEP');
  assert.equal(still.duplicateTransitions, 1);
  assert.equal(still.staleMessagesRejected, 4);
  assert.equal(still.disabledTransitions, 1);
  assert.equal(h.pending, false);

  await transition(h, 'ACTIVE_120', 4);
  await transition(h, 'ACTIVE_120', 5);
  const resumed = h.callback;
  retired(40000); // An obsolete callback cannot draw or clear the new loop.
  assert.equal(h.callback, resumed);
  assert.equal(h.renders.length, 0);
  h.tick(40000);
  assert.equal(h.renders.length, 1);
  assert.equal((await h.stats()).duplicateTransitions, 2);
});

test('initial frozen paints once and loss of the 2D context reports a fatal error without a loop', async () => {
  const h = newHarness('FROZEN_0');
  await h.start();
  const before = await h.stats();
  assert.equal(before.staticRedrawCount, 1);
  assert.equal(before.rafCallbacks, 0);
  assert.equal(before.simulationTime, 0);
  assert.equal(h.pending, false);
  h.canvas.dispatchEvent(new Event('contextlost'));
  assert.equal(h.replies.at(-1).type, 'ERROR');
  assert.equal(h.replies.at(-1).phase, 'contextlost');
  assert.equal(h.disposed, 1);
  assert.equal(h.pending, false);
});

for (const kind of ['unknown renderer', 'missing context', 'bad size', 'draw', 'messageerror']) {
  test(kind + ' reports an error and cleans up', async () => {
    const initial = kind === 'unknown renderer' ? { rendererId: 'missing' } : {};
    if (kind === 'bad size') initial.dpr = -1;
    const h = harness({ initial, context: kind === 'missing context' ? null : {} });
    await h.start();
    if (kind === 'draw') { h.failRender(); h.tick(0); }
    if (kind === 'messageerror') h.self.onmessageerror();
    assert.equal(h.replies.at(-1).type, 'ERROR');
    assert.equal(h.replies.at(-1).generationId, 1);
    assert.equal(h.pending, false);
    if (kind === 'draw' || kind === 'messageerror') assert.equal(h.disposed, 1);
  });
}

const displayRates = [
  [60, 1, 1], [75, 1, 1], [90, 1, 1], [120, 1, 1],
  [144, 5, 6], [165, 8, 11], [240, 1, 2], [360, 1, 3],
];
const quantize = time => Math.floor(time * 10) / 10;
const fps = draws => (draws.length - 1) * 1000 / (draws.at(-1).now - draws[0].now);
const drawsAfter = (h, start) => h.renders.filter(draw => draw.now >= start);
const sum = values => values.reduce((total, value) => total + value, 0);
const ratio = scheduler => [scheduler.ratio?.p, scheduler.ratio?.q];
const nominal = hz => 1000 / hz;

function ticks(h, start, period, count, clock = quantize) {
  const times = Array.from({ length: count }, (_, slot) => clock(start + slot * period));
  for (const time of times) h.tick(time);
  return times;
}

async function fixed(hz, target, phase, clock, p, q) {
  const h = harness({ initial: { config: { targetFps: target } } });
  await h.start();
  const length = 96 + q * 3;
  const times = ticks(h, 1379 + phase, nominal(hz), length, clock);
  const { scheduler } = await h.stats();
  assert.equal(scheduler.mode, 'vsync');
  assert.equal(scheduler.snappedHz, hz);
  assert.equal(scheduler.step, p === 1 ? q : null);
  assert.equal(scheduler.samples, 24);
  assert.deepEqual(ratio(scheduler), [p, q]);
  const expectedFps = hz * p / q;
  assert.ok(Math.abs(scheduler.effectiveFps - expectedFps) < 1e-9);

  const timedDraws = new Set(h.renders.slice(1).map(draw => draw.now));
  const anchor = times.indexOf(h.renders[1]?.now);
  assert.ok(anchor >= 24 && anchor <= 26, 'first paced draw follows the cold calibration window');
  let drawn = 0;
  for (let slot = 1; slot < times.length - anchor; slot++) {
    drawn += Number(timedDraws.has(times[anchor + slot]));
    assert.equal(drawn, Math.floor(slot * p / q), 'rational prefix at slot ' + slot);
  }
  const completeCycles = Math.floor((times.length - 1 - anchor) / q);
  const steady = h.renders.slice(1, 2 + completeCycles * p);
  assert.ok(Math.abs(fps(steady) - expectedFps) < 0.05);
  return scheduler;
}

for (const [hz, p, q] of displayRates) {
  test('' + hz + ' Hz fixed VSync is balanced at ideal and quantized initial phases', async () => {
    await fixed(hz, 120, 0, time => time, p, q);
    for (const phase of [0, 0.017, 0.049, 0.099]) await fixed(hz, 120, phase, quantize, p, q);
  });
}

test('119.88 Hz uses 1:1, while 80/60/50 and fractional targets use reduced ratios', async () => {
  const h = harness();
  await h.start();
  const times = ticks(h, 0.037, nominal(119.88), 500);
  const { scheduler } = await h.stats();
  assert.equal(scheduler.snappedHz, 120);
  assert.deepEqual(ratio(scheduler), [1, 1]);
  const anchor = times.indexOf(h.renders[1].now);
  assert.equal(h.renders.length - 1, times.length - anchor);
  assert.ok(Math.abs(fps(h.renders.slice(1)) - 119.88) < 0.01);
  for (const [hz, target, p, q] of [[144, 80, 5, 9], [240, 60, 1, 4], [165, 50, 10, 33], [144, 72.5, 145, 288]]) {
    await fixed(hz, target, 0.049, quantize, p, q);
  }
});

test('extreme protocol targets stay bounded and the Worker clamps requests above 120', async () => {
  const clamped = await fixed(240, 360, 0.017, quantize, 1, 2);
  assert.equal(clamped.targetFps, 120);
  const target = 0.00000025;
  const tiny = harness({ initial: { config: { targetFps: target } } });
  await tiny.start();
  ticks(tiny, 0, nominal(240), 400);
  const stats = await tiny.stats();
  assert.equal(stats.scheduler.mode, 'timestamp');
  assert.equal(stats.scheduler.targetFps, target);
  assert.equal(tiny.renders.length, 1);
  tiny.tick(1000 / target - 1);
  assert.equal(tiny.renders.length, 1);
  tiny.tick(1000 / target);
  assert.equal(tiny.renders.length, 2);
});

test('4.16 ms has a strict prefix quota across 18,000 slots', async () => {
  const h = harness();
  await h.start();
  ticks(h, 0, 4.16, 18000);
  const { scheduler } = await h.stats();
  assert.equal(scheduler.snappedHz, 240);
  assert.equal(scheduler.quotaMode, 'strict');
  assert.ok(scheduler.quotaDeferrals > 0);
  const steady = h.renders.slice(1);
  let deferrals = 0;
  for (let draw = 1; draw < steady.length; draw++) {
    const gap = steady[draw].now - steady[draw - 1].now;
    assert.ok(gap >= 8.2 && gap <= 12.6);
    deferrals += Number(gap > 9);
    assert.ok(draw <= (steady[draw].now - steady[0].now) * 0.120 + 1e-7);
  }
  assert.ok(deferrals > 0 && deferrals / steady.length < 0.005);
  assert.ok(fps(steady) > 119.95 && fps(steady) <= 120);
});

test('simulated EDID 240.00083 Hz never accumulates nominal quota drift', async () => {
  const h = harness();
  await h.start();
  const period = nominal(240.00083);
  const durationMs = 30 * 60 * 1000;
  for (let slot = 0; slot <= Math.ceil(durationMs / period); slot++) h.tick(quantize(slot * period));
  const steady = h.renders.slice(1);
  const { scheduler } = await h.stats();
  assert.equal(scheduler.snappedHz, 240);
  assert.equal(scheduler.quotaMode, 'nominal');
  assert.ok(scheduler.quotaDeferrals > 0, 'the tiny overspeed must eventually spend its tolerance');
  for (let draw = 1; draw < steady.length; draw++) {
    assert.ok(draw <= (steady[draw].now - steady[0].now + 0.102) * 0.120 + 1e-7);
  }
  assert.ok(Math.abs(fps(steady) - 120) < 0.001);
});

test('a cap decrease rescales time debt and unrelated edits preserve phase and balance', async () => {
  const h = newHarness();
  await h.start();
  ticks(h, 0, nominal(120), 96);
  await transition(h, 'FROZEN_0', 1);
  await transition(h, 'ACTIVE_120', 2);
  h.tick(61000);
  h.tick(61008.3);
  const before = (await h.stats()).scheduler;
  assert.equal(before.quotaBalance, -4e9);
  await h.send('SET_CONFIG', { config: { opacity: 0.47, glow: 0.46 } });
  assert.equal((await h.stats()).scheduler.quotaBalance, before.quotaBalance);
  const targetFps = 51.137911;
  await h.send('SET_CONFIG', { config: { targetFps } });
  const after = (await h.stats()).scheduler;
  assert.equal(after.quotaBalance, Math.floor(before.quotaBalance * 51137911 / 120000000));

  const fractional = newHarness();
  await fractional.start();
  ticks(fractional, 0, nominal(144), 96);
  await transition(fractional, 'FROZEN_0', 1);
  await transition(fractional, 'ACTIVE_120', 2);
  fractional.tick(61000);
  fractional.tick(61006.9);
  const original = (await fractional.stats()).scheduler;
  assert.equal(original.phase, 5);
  assert.ok(original.quotaBalance > 0);
  await fractional.send('SET_CONFIG', { config: { glow: 0.43 } });
  const edited = (await fractional.stats()).scheduler;
  assert.equal(edited.phase, original.phase);
  assert.equal(edited.quotaBalance, original.quotaBalance);
  fractional.tick(61013.8);
  assert.equal(fractional.renders.at(-1).now, 61013.8);
});

async function waitForLock(h, start, period, hz, label) {
  for (let slot = 0; slot <= Math.floor(2000 / period); slot++) {
    const time = quantize(start + slot * period);
    h.tick(time);
    if (slot % 4 !== 0) continue;
    const { scheduler } = await h.stats();
    if (scheduler.mode !== 'vsync' || scheduler.snappedHz !== hz) continue;
    assert.ok(scheduler.lastCalibration.timestamp - start <= 2000, label);
    return { time, scheduler };
  }
  assert.fail(label + ' did not re-lock within two seconds');
}

const transitions = [
  [60, 120], [120, 60], [120, 240], [240, 120], [240, 120, 240], [144, 120],
  [144, 240], [240, 144], [165, 240], [240, 165],
];

for (const sleepState of [null, 'FROZEN_0', 'HIDDEN_SLEEP']) {
  for (const [initialHz, ...destinations] of transitions) {
    const label = [initialHz, ...destinations].join('→') + ' / ' + (sleepState ?? 'active');
    test('' + label + ', five offset trials keep the generation and re-lock', async () => {
      for (const phase of [0, 0.017, 0.037, 0.059, 0.091]) {
        const h = newHarness();
        await h.start();
        let hz = initialHz;
        let seq = 0;
        let previous = ticks(h, 17 + phase, nominal(hz), 100).at(-1);
        for (const nextHz of destinations) {
          const before = await h.stats();
          assert.equal(before.scheduler.snappedHz, hz);
          let start = previous + nominal(nextHz);
          if (sleepState) {
            await transition(h, sleepState, ++seq);
            const quiet = await h.stats();
            assert.equal(h.pending, false);
            h.tick(previous + 60_000);
            const still = await h.stats();
            for (const field of ['drawCount', 'rafCallbacks', 'timerCallbacks', 'simulationTime']) {
              assert.equal(still[field], quiet[field], field);
            }
            await transition(h, 'ACTIVE_120', ++seq);
            start += 60_000;
          }

          const locked = await waitForLock(h, start, nominal(nextHz), nextHz, label);
          assert.equal(locked.scheduler.recalibrations, before.scheduler.recalibrations + 1);
          assert.equal(locked.scheduler.lastCalibration.fromHz, hz);
          assert.equal(locked.scheduler.lastCalibration.toHz, nextHz);
          previous = ticks(h, locked.time + nominal(nextHz), nominal(nextHz), 72).at(-1);
          const during = drawsAfter(h, quantize(start));
          assert.ok(during.length >= 30);
          if (sleepState) {
            assert.equal(during[0].now, quantize(start));
            assert.equal(during[0].dt, 0);
          }
          for (let i = 1; i < during.length; i++) {
            assert.ok(during[i].now - during[i - 1].now <= 35, 'drawing continued through sampling');
          }
          const steady = during.filter(draw => draw.now > locked.time + 50);
          assert.ok(Math.abs(fps(steady) - Math.min(120, nextHz)) < 3.5);
          assert.equal(h.pending, true);
          assert.equal(h.disposed, 0);
          assert.ok(h.replies.every(reply => reply.generationId === 1 && reply.type !== 'ERROR'));
          hz = nextHz;
        }
      }
    });
  }
}

test('240→120→240 inside cool-down commits a second time after 250 ms', async () => {
  const h = newHarness();
  await h.start();
  const last = ticks(h, 0, nominal(240), 96).at(-1);
  const at120 = await waitForLock(h, last + nominal(120), nominal(120), 120, '240→120');
  assert.ok(at120.time - at120.scheduler.lastCalibration.timestamp < 40);
  const at240 = await waitForLock(h, at120.time + nominal(240), nominal(240), 240, '120→240');
  assert.equal(at240.scheduler.recalibrations, at120.scheduler.recalibrations + 1);
  assert.ok(at240.scheduler.lastCalibration.timestamp - at120.scheduler.lastCalibration.timestamp >= 250);
});

test('each new bucket derives strictness from its own confirmation windows', async () => {
  const h = newHarness();
  await h.start();
  const last = ticks(h, 0, 4.16, 96).at(-1);
  assert.equal((await h.stats()).scheduler.quotaMode, 'strict');
  const at120 = await waitForLock(h, last + nominal(120), nominal(120), 120, 'strict 240→nominal 120');
  assert.equal(at120.scheduler.quotaMode, 'nominal');
  const at240 = await waitForLock(h, at120.time + 4.16, 4.16, 240, 'nominal 120→strict 240');
  assert.equal(at240.scheduler.quotaMode, 'strict');
});

for (const sleepState of ['FROZEN_0', 'HIDDEN_SLEEP']) {
  test('cold ' + sleepState + ' resumes with temporary timestamp quota and one initial window', async () => {
    const h = newHarness();
    await h.start();
    ticks(h, 0, nominal(120), 8);
    assert.equal(h.renders.length, 1);
    await transition(h, sleepState, 1);
    h.tick(60_000);
    assert.equal(h.pending, false);
    await transition(h, 'ACTIVE_120', 2);
    ticks(h, 61_000, nominal(240), 24);
    const early = (await h.stats()).scheduler;
    assert.equal(early.mode, 'sampling');
    assert.equal(early.quotaMode, 'timestamp');
    const resumed = drawsAfter(h, 61_000);
    assert.ok(resumed.length >= 8, 'the resumed worker paints during initial calibration');
    assert.equal(resumed[0].dt, 0);
    h.tick(61_100);
    const locked = (await h.stats()).scheduler;
    assert.equal(locked.mode, 'vsync');
    assert.equal(locked.snappedHz, 240);
    assert.equal(locked.samples, 24);
  });
}

test('long and short isolated intervals, dropped slots and ±3–4% jitter stay locked', async () => {
  const h = newHarness();
  await h.start();
  const period = nominal(240);
  let now = ticks(h, 0, period, 100).at(-1);
  const prior = await h.stats();
  for (const delta of [period * 2.5, 0.4, 2 * period, period, 3 * period, period]) {
    now += delta;
    h.tick(now);
  }
  for (let slot = 0; slot < 360; slot++) {
    now += period * (slot % 2 ? 1.039 : 0.961);
    h.tick(quantize(now));
  }
  const after = await h.stats();
  assert.equal(after.scheduler.snappedHz, 240);
  assert.equal(after.scheduler.quotaMode, 'nominal');
  assert.equal(after.scheduler.recalibrations, prior.scheduler.recalibrations);
});

async function warmedThenResume240() {
  const h = newHarness();
  await h.start();
  ticks(h, 0, nominal(240), 100);
  await transition(h, 'FROZEN_0', 1);
  await transition(h, 'ACTIVE_120', 2);
  return h;
}

test('DWM-like 0.1–0.2 ms offsets cannot spoof the two-window 44-slot criterion', async () => {
  const h = await warmedThenResume240();
  const offsets = Array.from({ length: 49 }, (_, i) => {
    if (i < 5) return 0.11;
    if (i < 20) return 0.11 - (i - 4) * 0.015;
    if (i <= 24) return -0.11;
    if (i < 29) return 0.14;
    if (i < 44) return 0.14 - (i - 28) * 0.015;
    return -0.08;
  });
  const median = values => values.toSorted((a, b) => a - b)[2];
  const first = median(offsets.slice(0, 5));
  const last = median(offsets.slice(-5));
  assert.ok(median(offsets.slice(20, 25)) - first < -0.102);
  assert.ok(last - median(offsets.slice(24, 29)) < -0.102);
  assert.ok(last - first >= -0.204);
  for (const [i, offset] of offsets.entries()) h.tick(61_000 + i * nominal(240) + offset);
  const stats = await h.stats();
  assert.equal(stats.scheduler.snappedHz, 240);
  assert.equal(stats.scheduler.quotaMode, 'nominal');
  assert.equal(stats.scheduler.recalibrations, 0);
});

test('actual coherent 4.16 ms needs both complete confirmation windows in active mode', async () => {
  const h = await warmedThenResume240();
  ticks(h, 61_000, 4.16, 25);
  assert.equal((await h.stats()).scheduler.quotaMode, 'nominal');
  ticks(h, 61_000 + 25 * 4.16, 4.16, 24);
  assert.equal((await h.stats()).scheduler.quotaMode, 'strict');
});

test('one outlying interval vetoes a fast vote although 23 intervals meet the coarse gate', async () => {
  const h = harness();
  await h.start();
  const start = 61_000;
  for (let slot = 0; slot <= 25; slot++) {
    // The isolated early edge is paired with a normal fast rate, so multiple
    // subsequent timestamps stay offset. A median slope alone still votes fast.
    h.tick(start + slot * 4.16 - (slot >= 12 ? 0.6 : 0));
  }
  const { scheduler } = await h.stats();
  assert.equal(scheduler.snappedHz, 240);
  assert.equal(scheduler.quotaMode, 'nominal');
});

test('a clock that stays backwards re-baselines, while repeated and non-finite ticks never draw', async () => {
  const h = newHarness();
  await h.start();
  const previous = ticks(h, 1000, nominal(240), 97).at(-1);
  const frames = h.renders.length;
  for (const value of [previous, NaN, Infinity, -Infinity, 700, 600, 500, 500]) {
    h.tick(value);
    assert.equal(h.renders.length, frames);
    assert.equal(h.pending, true);
  }
  h.tick(501);
  assert.equal(h.renders.length, frames + 1);
  assert.deepEqual(h.renders.at(-1), { now: 501, dt: 0 });
  assert.ok((await h.stats()).scheduler.pendingSamples <= 1);
});

test('a negative clock origin does not delay recalibration until timestamp zero', async () => {
  const h = newHarness();
  await h.start();
  ticks(h, 1000, nominal(240), 97);
  const before = await h.stats();
  h.tick(-10_000);
  assert.equal(h.renders.length, before.frames);
  const locked = await waitForLock(h, -10_000 + nominal(120), nominal(120), 120, 'negative clock restart');
  assert.ok(locked.time < 0);
  assert.ok(locked.scheduler.lastCalibration.timestamp < 0);
  assert.equal(locked.scheduler.recalibrations, before.scheduler.recalibrations + 1);
  assert.equal(h.disposed, 0);
  assert.equal(h.pending, true);
  assert.ok(h.replies.every(reply => reply.generationId === 1));
});

test('long-gap candidate immediately paints one frame and starts a clean anchor', async () => {
  const h = newHarness();
  await h.start();
  const beforeGap = ticks(h, 0, nominal(240), 100).at(-1);
  const frames = h.renders.length;
  const time = beforeGap + 10000;
  h.tick(time);
  assert.equal(h.renders.length, frames + 1);
  assert.equal(h.renders.at(-1).dt, 0.05);
  const { scheduler } = await h.stats();
  assert.equal(scheduler.quotaBalance, 0);
  assert.equal(scheduler.deferred, false);
  assert.equal(scheduler.phase, 0);
  h.tick(time + 4.1);
  assert.equal(h.renders.length, frames + 1);
  h.tick(time + 8.3);
  assert.equal(h.renders.length, frames + 2);

  await h.send('SET_CONFIG', { config: { targetFps: 1 } });
  h.tick(time + 308.3);
  assert.equal(h.renders.length, frames + 2);
  assert.equal((await h.stats()).scheduler.deferred, true);
});

test('sustained irregular cadence enters timestamp and re-locks when stable', async () => {
  const h = newHarness();
  await h.start();
  let now = ticks(h, 0, nominal(240), 100).at(-1);
  const firstIrregular = now;
  for (let slot = 0; slot < 95; slot++) {
    now += slot % 2 ? 11 : 6;
    h.tick(now);
  }
  assert.equal((await h.stats()).scheduler.mode, 'vsync', 'brief instability should retain the previous mode');
  for (let slot = 95; slot < 200; slot++) {
    now += slot % 2 ? 11 : 6;
    h.tick(now);
  }
  const before = (await h.stats()).scheduler;
  assert.equal(before.mode, 'timestamp');
  assert.ok(before.lastCalibration.timestamp - firstIrregular >= 1000);
  assert.ok(before.lastCalibration.timestamp - firstIrregular <= 1700);
  const resumed = await waitForLock(h, now + nominal(240), nominal(240), 240, 'timestamp→240');
  assert.ok(resumed.scheduler.recalibrations > before.recalibrations);
});

for (const [hz, expected] of [[120, [true, true, true, true]], [240, [true, false, true, false]]]) {
  for (const phase of [0, 0.017, 0.049, 0.099]) {
    test('wake first four slots at ' + hz + ' Hz (phase ' + phase + ')', async () => {
      const h = newHarness();
      await h.start();
      ticks(h, 0, nominal(hz), 100);
      await transition(h, 'FROZEN_0', 1);
      const before = await h.stats();
      await transition(h, 'ACTIVE_120', 2);
      let previousDrawTime;
      let elapsed = 0;
      const times = [];
      for (let slot = 0; slot < expected.length; slot++) {
        const time = quantize(61_000 + phase + slot * nominal(hz));
        times.push(time);
        const count = h.renders.length;
        h.tick(time);
        assert.equal(h.renders.length, count + Number(expected[slot]), 'slot ' + slot);
        if (!expected[slot]) continue;
        const dt = previousDrawTime === undefined ? 0 : (time - previousDrawTime) / 1000;
        assert.ok(Math.abs(h.renders.at(-1).dt - dt) < 1e-9);
        if (slot > 0) assert.ok(h.renders.at(-1).dt > 0);
        previousDrawTime = time;
        elapsed += dt;
      }
      const after = await h.stats();
      assert.ok(Math.abs(after.simulationTime - before.simulationTime - elapsed) < 1e-9);
      assert.deepEqual(Array.from(after.scheduler.lastWakeSlots, row => row.draw), expected);
      assert.deepEqual(Array.from(after.scheduler.lastWakeSlots, row => row.timestamp), times);
    });
  }
}

test('refresh diagnostics are stationary during 60 s frozen and hidden with stale traffic', async () => {
  const h = newHarness();
  await h.start();
  ticks(h, 0, nominal(240), 100);
  for (const [i, state] of ['FROZEN_0', 'HIDDEN_SLEEP'].entries()) {
    await transition(h, state, i * 2 + 1);
    const before = await h.stats();
    for (let packet = 0; packet < 100; packet++) {
      await transition(h, 'ACTIVE_120', i * 2, { generationId: packet % 2 ? 2 : 1 });
      h.tick(1000 + i * 61_000 + packet * 600);
    }
    h.tick(61_000 + i * 61_000);
    const after = await h.stats();
    for (const field of ['drawCount', 'rafCallbacks', 'timerCallbacks', 'simulationTime', 'staticRedrawCount']) {
      assert.equal(after[field], before[field], field);
    }
    assert.equal(after.rafPending, false);
    assert.equal(after.drawingTimerPending, false);
    assert.deepEqual(after.scheduler.cadence, before.scheduler.cadence);
    await transition(h, 'ACTIVE_120', i * 2 + 2);
    h.tick(61_010 + i * 61_000);
    assert.equal(h.renders.at(-1).dt, 0);
  }
});

test('release assemblies carry bounded diagnostics without a second activity adapter', async () => {
  const { workerSource } = await buildWorkerBundle();
  new Script(workerSource);
  for (const sceneProfile of ['WALLPAPER_MINE', 'LAB_MINE']) {
    const {source} = await assemble({sceneProfile}, desktopSourceProfiles.at(-1));
    new Script(source);
    assert.doesNotMatch(source, /installRadarDebugAdapter|createCodexActivityMonitor|__HALOFLUX_TEST__/);
    assert.match(source, /createVisualRadar/);
    assert.match(source, /const RADAR_DEBUG_ENABLED = false/);
    assert.ok(source.includes('"workerSource":' + JSON.stringify(workerSource)));
  }

  const h = newHarness();
  await h.start();
  ticks(h, 0, nominal(240), 1000);
  const stats = await h.stats();
  const { cadence } = JSON.parse(JSON.stringify(stats.scheduler));
  for (const [name, length] of [['callbackIntervals', 1002], ['drawIntervals', 1002], ['skippedSlots', 65]]) {
    assert.ok(Array.isArray(cadence[name]), name);
    assert.equal(cadence[name].length, length);
    assert.ok(cadence[name].every(value => Number.isSafeInteger(value) && value >= 0), name);
    assert.ok(sum(cadence[name]) > 0, name);
  }
  assert.ok(sum(cadence.callbackIntervals) <= stats.rafCallbacks);
  assert.ok(sum(cadence.drawIntervals) < stats.frames);
  assert.ok(sum(cadence.skippedSlots) <= stats.frames);
});

for (const [hz, p, q] of [[60,1,1], [75,4,5], [90,2,3], [120,1,2], [144,5,12], [165,4,11], [240,1,4], [360,1,6]]) {
  test('60 FPS cap follows ' + hz + ' Hz with a quantized clock', async () => {
    const stats = await fixed(hz, 60, 0.017, quantize, p, q);
    assert.equal(stats.targetFps, 60);
  });
}
