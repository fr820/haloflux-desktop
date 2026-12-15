import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';
import { assemble, buildWorkerBundle } from '../engine/index.mjs';
import { AGENT_SEMANTIC_STATES } from '../engine/telemetry/telemetry-protocol.mjs';
import { desktopSourceProfiles } from '../engine/desktop/native-source.mjs';

const cpu = 'haloflux', gpu = 'haloflux-webgl2';
const dualHandleKey = '__HALOFLUX_BG__';

async function makeReleaseBundle({ fault, ...settings } = {}) {
  const [{ source }, { workerSource }] = await Promise.all([
    assemble(settings, desktopSourceProfiles.at(-1)), buildWorkerBundle(),
  ]);
  return { source, worker: workerSource, fault };
}

function fixture(t, bundle, { failCanvas2D = false } = {}) {
  const workers = [], nodes = new Set();
  const bounds = { width: 1920, height: 1080 };
  let now = 0;
  const shaderSources = [];
  const runtime = new vm.Script(bundle.worker
    .replace('return createPhase2BRenderer;', 'return makeFakeGpu;')
    .replace('factory: () => createHaloFluxRenderer(),', 'factory: () => makeFakeCanvas2D(),'));

  class OffscreenCanvas {
    width = 1;
    height = 1;
    acquired = [];
    listeners = new Map();
    lost = false;
    getContext(type) {
      assert.equal(this.acquired.length, 0, 'The same transferred canvas cannot acquire another context');
      this.acquired.push(type);
      if (type === '2d') return {};
      return { shaderSource: (_shader, source) => shaderSources.push(source), isContextLost: () => this.lost };
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    fire(type, isTrusted = true) {
      for (const listener of this.listeners.get(type) ?? []) listener({ isTrusted, preventDefault() {} });
    }
  }

  function element(tag) {
    const node = {
      style: {}, dataset: { codexWindowType: 'electron' }, attributes: new Set(), children: [],
      setAttribute(key) { this.attributes.add(key); },
      hasAttribute(key) { return this.attributes.has(key); },
      removeAttribute(key) { this.attributes.delete(key); },
      getBoundingClientRect() { return bounds; },
      append(child) { this.children.push(child); child.isConnected = true; nodes.add(child); },
      prepend(child) { this.append(child); },
      remove() { this.isConnected = false; nodes.delete(this); for (const child of this.children) child.remove(); },
    };
    if (tag === 'style') node.sheet = {};
    if (tag === 'canvas') node.transferControlToOffscreen = () => {
      assert.equal(node.offscreen, undefined);
      return node.offscreen = new OffscreenCanvas();
    };
    return node;
  }

  function makeRenderer(worker, id, options = {}) {
    let surface, lost, restore;
    const contextType = id === gpu ? 'webgl2' : '2d';
    return {
      id, contextType,
      init(canvas, gl) {
        if (failCanvas2D && id === cpu) throw Error('fixture Canvas 2D startup failed');
        surface = canvas;
        if (id !== gpu) return;
        if (bundle.fault && workers.length === 1) {
          if (bundle.fault === 'shader-compile') gl.shaderSource({}, 'intentional lab compile error');
          throw Object.assign(new Error('Synthetic renderer failure'), {
            code: bundle.fault === 'shader-compile' ? 'LAB_SHADER_COMPILE' : 'LAB_INIT_AFTER_BIND',
          });
        }
        gl.shaderSource({}, 'original shader');
        if (shaderSources.at(-1).includes('intentional lab compile error')) throw Error('fixture shader compiler rejected input');
        lost = () => { surface.lost = true; };
        restore = () => { surface.lost = false; options.onContextRestored(surface); };
        canvas.addEventListener('webglcontextlost', lost);
        canvas.addEventListener('webglcontextrestored', restore);
      },
      resize() {}, setState() {}, update() {},
      render() { if (worker.failRender) throw Error('fixture render failed'); },
      status() { return { blurResolution: 'half' }; },
      dispose() {
        worker.rendererDisposals++;
        surface?.removeEventListener('webglcontextlost', lost);
        surface?.removeEventListener('webglcontextrestored', restore);
      },
    };
  }

  class Worker {
    rendererDisposals = 0;
    messages = [];
    constructor(url, { name }) {
      this.name = name;
      workers.push(this);
      this.self = {
        postMessage: data => {
          this.messages.push(data);
          queueMicrotask(() => this.onmessage?.({ data }));
        },
        requestAnimationFrame: callback => {
          assert.equal(this.raf, undefined, 'Only one RAF may be pending');
          this.raf = callback;
          return 1;
        },
        cancelAnimationFrame: () => { this.raf = undefined; },
        addEventListener() {},
      };
      runtime.runInNewContext({ self: this.self, OffscreenCanvas, performance: { now: () => now },
        makeFakeCanvas2D: () => makeRenderer(this, cpu), makeFakeGpu: opts => makeRenderer(this, gpu, opts) });
    }
    postMessage(message, transfer) {
      if (message.type === 'INIT') {
        this.init = message;
        assert.equal(transfer.length, 1);
        assert.equal(transfer[0], message.canvas);
      }
      this.self.onmessage({ data: message });
    }
    terminate() { this.terminated = true; }
    tick() {
      const callback = this.raf;
      this.raf = undefined;
      now += 1000 / 120;
      callback?.(now);
    }
  }

  const document = Object.assign(new EventTarget(), {
    createElement: element, documentElement: element('html'), head: element('head'), body: element('body'),
    adoptedStyleSheets: [], visibilityState: 'visible', hasFocus: () => true,
    querySelector: selector => selector === '#root [data-app-shell-frame] [data-app-shell-workspace]' ? {} : null,
    querySelectorAll: selector => [...nodes].filter(node => selector === '#' + node.id),
  });
  const window = Object.assign(new EventTarget(), { outerWidth: 1900, outerHeight: 1060, devicePixelRatio: 2 });
  window.top = window;
  class Observer { observe() {} disconnect() {} }
  const context = vm.createContext({ window, document, location: { protocol: 'app:', hostname: '-', pathname: '/index.html' },
    Worker, URL, Blob, AbortController, MutationObserver: Observer, ResizeObserver: Observer,
    performance: { now: () => now }, screen: { width: 1920, height: 1080 },
    getComputedStyle: () => ({ visibility: 'visible' }), matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    setTimeout, clearTimeout, console: { error() {}, warn() {} } });
  const getHandle = () => window[dualHandleKey];
  t.after(() => getHandle()?.destroy());
  return { workers, window, document, bounds, shaderSources, getHandle, mount: () => vm.runInContext(bundle.source, context),
    headCount: () => document.querySelectorAll('#haloflux-bg-canvas').length };
}

function verifyFallback(f, status, { phase, code, fps = 60 }, index = 0) {
  const from = f.workers[index];
  const to = f.workers[index + 1];
  const { fallbacks } = status.hostDiagnostics;
  assert.equal(status.rendererId, cpu);
  assert.equal(status.contextType, '2d');
  assert.equal(status.generationId, to.init.generationId);
  assert.equal(status.canvas, 1);
  assert.equal(status.styles, 1);
  assert.equal(f.headCount(), 1);
  assert.equal(status.fpsLimit, fps);
  assert.equal(status.config.opacity, 0.48);
  assert.deepEqual([...status.pixels], [3840, 2160]);
  assert.equal(status.dpr, f.window.devicePixelRatio);
  assert.equal(status.diagnostics.blurResolution, 'half');
  assert.deepEqual(from.init.canvas.acquired, ['webgl2']);
  assert.deepEqual(to.init.canvas.acquired, ['2d']);
  assert.notEqual(from.init.canvas, to.init.canvas);
  assert.equal(from.terminated, true);
  assert.equal(from.raf, undefined);
  assert.equal(to.init.config.rendererOptions.gpuTimerSampleEvery, undefined);
  assert.equal(fallbacks.at(-1).failedGenerationId, from.init.generationId);
  assert.equal(fallbacks.at(-1).replacementGenerationId, to.init.generationId);
  assert.equal(fallbacks.at(-1).status, 'ready');
  assert.equal(fallbacks.at(-1).phase, phase);
  assert.equal(fallbacks.at(-1).code, code);
  assert.equal(fallbacks.at(-1).contextType, 'webgl2');
}

test('release defaults to WebGL and Canvas 2D uses a separate context', async t => {
  const normal = await makeReleaseBundle();
  assert.doesNotMatch(normal.worker, /LAB_CONTEXT_TEST|releaseLabFault|WEBGL_lose_context/);
  assert.doesNotMatch(normal.source, /releaseLabFault|HALOFLUX_PHASE2B_DUAL/);
  const webgl = fixture(t, normal);
  assert.equal((await webgl.mount()).contextType, 'webgl2');
  assert.deepEqual(webgl.workers[0].init.canvas.acquired, ['webgl2']);
  assert.equal(webgl.workers[0].init.config.enableGpuTimerQuery, false);

  const canvas = fixture(t, normal);
  await canvas.mount();
  const status = await canvas.getHandle().switchRenderer(cpu);
  assert.equal(status.rendererId, cpu);
  assert.equal(status.contextType, '2d');
  assert.equal(status.hostDiagnostics.fallbacks.length, 0);
  assert.deepEqual(canvas.workers[1].init.canvas.acquired, ['2d']);
  const manual = await canvas.getHandle().switchRenderer('webgl2');
  assert.equal(manual.rendererId, gpu);
  assert.equal(manual.contextType, 'webgl2');
});

for (const [fault, code] of [['shader-compile', 'LAB_SHADER_COMPILE'], ['init-after-bind', 'LAB_INIT_AFTER_BIND']]) {
  test(`${fault} during startup retires the WebGL canvas before a one-time Canvas 2D initialization`, async t => {
    const f = fixture(t, await makeReleaseBundle({ fault }));
    verifyFallback(f, await f.mount(), { phase: 'INIT', code });
    assert.equal(f.workers.length, 2);
    if (fault === 'shader-compile') {
      assert.equal(f.shaderSources.length, 1);
      assert.match(f.shaderSources[0], /intentional lab compile error/);
    }
    const manuallyRetried = await f.getHandle().switchRenderer(gpu);
    assert.equal(manuallyRetried.contextType, 'webgl2');
    assert.equal(f.workers[2].init.releaseLabFault, undefined);
    assert.equal(manuallyRetried.hostDiagnostics.fallbacks.length, 1);
  });
}

test('an explicit 4K/120 selection survives startup fallback on a smaller screen', async t => {
  const f = fixture(t, await makeReleaseBundle({ fault: 'shader-compile', resolution: '4k', fps: 120 }));
  f.window.devicePixelRatio = 1;
  f.bounds.width = 1280;
  f.bounds.height = 720;
  verifyFallback(f, await f.mount(), { phase: 'INIT', code: 'LAB_SHADER_COMPILE', fps: 120 });
});

test('one loss restores in place, duplicate or synthetic loss cannot retire it, and the next real loss falls back frozen', async t => {
  const f = fixture(t, await makeReleaseBundle());
  await f.mount();
  const handle = f.getHandle();
  const original = f.workers[0];
  const surface = original.init.canvas;
  const generationId = original.init.generationId;
  const staleControllerCallback = original.onmessage;
  surface.fire('webglcontextlost', false);
  surface.fire('webglcontextlost');
  surface.fire('webglcontextlost');
  assert.equal((await handle.status()).contextType, 'webgl2');
  surface.fire('webglcontextrestored');
  assert.equal(surface.lost, false);

  handle.pause();
  const queuedBeforeFatal = handle.switchRenderer(gpu);
  surface.fire('webglcontextlost');
  const fallback = await queuedBeforeFatal;
  verifyFallback(f, fallback, { phase: 'webglcontextlost', code: 'WEBGL_CONTEXT_REPEATED_LOSS' });
  assert.equal(f.workers[1].init.scheduleState.state, 'FROZEN_0');
  assert.equal(fallback.currentState, 'FROZEN_0');
  assert.equal(fallback.staticRedrawCount, 1);
  assert.equal(fallback.rafCallbacks, 0);
  const stale = { type: 'ERROR', generationId, message: 'old fatal error' };
  staleControllerCallback({ data: stale });
  const replacement = f.workers[1];
  replacement.onmessage({ data: stale });
  replacement.postMessage({ type: 'CONTEXT_RESTORED', generationId });
  const quiet = await handle.status();
  assert.equal(quiet.staleMessagesRejected, fallback.staleMessagesRejected + 1);
  assert.equal(quiet.staticRedrawCount, fallback.staticRedrawCount);
  assert.equal(quiet.hostDiagnostics.fallbacks.length, 1);
  assert.equal(f.workers.length, 2);
  const manual = await handle.switchRenderer(gpu);
  assert.equal(manual.contextType, 'webgl2');
  assert.equal(f.workers.length, 3);
});

test('a frame exception falls back and a failed fallback leaves no canvas or automatic retry', async t => {
  const dual = await makeReleaseBundle();
  const recovered = fixture(t, dual);
  await recovered.mount();
  recovered.workers[0].failRender = true;
  recovered.workers[0].tick();
  await flush();
  const status = await recovered.getHandle().status();
  verifyFallback(recovered, status, { phase: 'frame', code: null });
  assert.equal(status.currentState, 'ACTIVE_120');
  recovered.workers[1].tick();
  assert.equal((await recovered.getHandle().status()).rafCallbacks, 1);

  const broken = fixture(t, dual, { failCanvas2D: true });
  await broken.mount();
  broken.workers[0].failRender = true;
  broken.workers[0].tick();
  await flush();
  assert.equal(broken.getHandle(), undefined);
  assert.equal(broken.headCount(), 0);
  assert.equal(broken.workers.length, 2);
  assert.equal(broken.workers[1].terminated, true);
});

test('a fallback generation installed while hidden stays parked until the Host becomes visible', async t => {
  const f = fixture(t, await makeReleaseBundle());
  await f.mount();
  const handle = f.getHandle();
  const surface = f.workers[0].init.canvas;
  surface.fire('webglcontextlost');
  surface.fire('webglcontextrestored');
  handle.setNativeBlocked(true);
  surface.fire('webglcontextlost');
  await flush();
  const hidden = await handle.status();
  verifyFallback(f, hidden, { phase: 'webglcontextlost', code: 'WEBGL_CONTEXT_REPEATED_LOSS' });
  assert.equal(hidden.currentState, 'HIDDEN_SLEEP');
  assert.equal(hidden.staticRedrawCount, 0);
  assert.equal(f.workers[1].raf, undefined);
  handle.setNativeBlocked(false);
  const active = await handle.status();
  assert.equal(active.currentState, 'ACTIVE_120');
  assert.equal(active.generationId, hidden.generationId);
  assert.equal(typeof f.workers[1].raf, 'function');
});

// The following exercise the actual Host and Worker against fake renderers.
// Drawing-buffer and device checks are performed separately in the browser.
for (const [resolution, fixed, fitted] of [
  ['4k', [3840, 2160], [3200, 1800]],
  ['2.5k', [2560, 1440], [2560, 1440]],
  ['1080p', [1920, 1080], [1920, 1080]],
  ['off', [2000, 1125], [3200, 1800]],
]) for (const fps of [60,120]) {
  test(resolution + ' / ' + fps + ' FPS in all seven states, fullscreen and after wake', async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const f = fixture(t, await makeReleaseBundle({resolution, fps, followCodex: false}));
    f.bounds.width = 1600;
    f.bounds.height = 900;
    f.window.devicePixelRatio = 1.25;
    const initial = await f.mount();
    assert.deepEqual([...initial.pixels], fixed);
    assert.equal(initial.diagnostics.config.targetFps, fps);
    assert.equal(initial.diagnostics.config.followCodex, false);
    const api = f.window.__HALOFLUX_RADAR_DEBUG__;
    const host = f.getHandle(), worker = f.workers[0];
    for (let i = 0; i < 80; i++) worker.tick();
    assert.equal(api.runDemo(), true);
    for (const state of AGENT_SEMANTIC_STATES) {
      const before = await host.status();
      assert.equal(before.radar.state, state);
      assert.equal(before.radar.dispatchSeq, api.status().seq);
      assert.equal(before.fpsLimit, fps);
      for (let i = 0; i < 120; i++) worker.tick();
      const after = await host.status();
      assert.equal(after.scheduler.snappedHz, 120);
      assert.equal(after.rafCallbacks - before.rafCallbacks, 120);
      assert.equal(after.frames - before.frames, fps);
      t.mock.timers.tick(state === 'ERROR' ? 4000 : 2500);
    }
    assert.equal(api.status().mode, 'live');
    f.window.devicePixelRatio = 2;
    f.document.fullscreenElement = f.document.body;
    f.document.dispatchEvent(new Event('fullscreenchange'));
    t.mock.timers.tick(100);
    const full = await host.status();
    assert.deepEqual([...full.pixels], fitted);
    assert.equal(full.fpsLimit, fps);
    host.setNativeBlocked(true);
    const asleep = await host.status();
    assert.equal(asleep.currentState, 'HIDDEN_SLEEP');
    for (let i = 0; i < 120; i++) worker.tick();
    f.document.fullscreenElement = null;
    f.window.devicePixelRatio = 1.25;
    f.window.dispatchEvent(new Event('resize'));
    t.mock.timers.tick(100);
    assert.equal((await host.status()).frames, asleep.frames);
    host.setNativeBlocked(false);
    const awake = await host.status();
    assert.deepEqual([...awake.pixels], fixed);
    assert.equal(awake.fpsLimit, fps);
    assert.equal(awake.generationId, 1);
    assert.equal(f.workers.length, 1);
    await host.destroy();
    assert.equal(f.headCount(), 0);
    assert.equal(f.getHandle(), undefined);
    assert.equal(f.window.__HALOFLUX_RADAR_DEBUG__, undefined);
    assert.equal(worker.terminated, true);
  });
}

test('invalid live changes fail before updating either side', async t => {
  const f = fixture(t, await makeReleaseBundle({resolution: '1080p', fps: 60}));
  const before = await f.mount();
  const host = f.getHandle();
  for (const edit of [
    {opacity: 0.1, maxFps: 90}, {windowedResolution: 'other'}, {fullscreenResolution: '4K'},
    {gradientStrength: 2}, {sceneParams: {}}, {fullScreenMaxFps: 120}, {rendererOptions: {}},
  ]) assert.throws(() => host.setConfig(edit), /Unsupported/);
  const after = await host.status();
  assert.deepEqual(before.config, after.config);
  assert.deepEqual(before.diagnostics.config, after.diagnostics.config);
  assert.deepEqual([...after.pixels], [1920,1080]);
  assert.equal(after.fpsLimit, 60);
  assert.equal(f.workers.length, 1);
});
