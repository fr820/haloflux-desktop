// Isolated host for HALOFLUX by Ryder191, with a synthetic event source.
// PolyForm Noncommercial 1.0.0. See LICENSE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { connect, connectBrowser, discovery } from '../desktop/cdp.mjs';

import { tmpdir } from 'node:os';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// All module resolution stays in one local HTML file. The browser imports a
// data: module supplied by this fixture, never any code from a desktop ASAR.
function shell(profile) {
  assert(/^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(profile.bootstrap));
  const imports = { ['app://-' + profile.bootstrap]:
    'data:text/javascript,' + encodeURIComponent('export const __webpack_require__=window.lab.modules') };
  return '<!doctype html><html data-theme="dark" data-codex-window-type="electron"><meta charset="utf-8">' +
    '<title>HALOFLUX local test</title><script type="importmap">' + JSON.stringify({ imports }) + '</script>' +
    '<style>html,body{margin:0;overflow:hidden;background:#08090b;--color-surface:#08090b}</style>' +
    '<body><div id="root"><div data-app-shell-frame><div data-app-shell-workspace>' +
    '<div data-rail-home-surface="local-thread" data-app-shell-active-page="true" style="display:contents">' +
    '<main data-app-shell-main-surface class="bg-surface"><div data-codex-composer-root style="height:24px"></div>' +
    '</main></div></div></div><div style="height:20px" data-app-action-sidebar-thread-row ' +
    'data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-active="true"></div></div>';
}

// Installs only the external capabilities expected by the native adapter.
// The actual watcher reads attributes. The actual reducer receives native events.
function transport(p) {
  if (location.protocol !== 'file:' || window.lab) throw Error();
  const row = document.querySelector('[data-app-action-sidebar-thread-row]');
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  let threadId, activeTurnId = null, serial = 0, stale;
  const choose = id => {
    threadId = id;
    row.dataset.appActionSidebarThreadId = 'local:' + id;
    row.dataset.sidebarArchiveThreadId = id;
    activeTurnId = null;
  };
  choose(first);
  // Inert script element. Dynamic import in the candidate uses the import map.
  document.head.insertAdjacentHTML('beforeend', '<script type="module" src="app://-' + p.bootstrap + '"></script>');
  const script = document.scripts[document.scripts.length - 1];
  const listeners = new Map(), workers = new Set();
  let workerPeak = 0, subscriptionPeak = 0, opens = 0, snapshots = 0;
  // Observe construction and disposal without changing worker bytes or scheduling.
  class ObservedWorker extends Worker {
    constructor(url, options) {
      super(url, options);
      workers.add(this);
      workerPeak = Math.max(workerPeak, workers.size);
    }
    terminate() { super.terminate(); workers.delete(this); }
  }
  window.Worker = ObservedWorker;

  const lease = (result, release = () => {}) => Object.assign(Promise.resolve(result), { [Symbol.dispose]: release });
  function listen(event, callback) {
    if (listeners.has(event)) {
      subscriptionPeak = 2;
      throw Error('duplicate listener');
    }
    listeners.set(event, callback);
    if (event === 'notification') subscriptionPeak = Math.max(subscriptionPeak, 1);
    return lease({}, () => listeners.delete(event));
  }
  const manager = {
    [Symbol.dispose]() {},
    getThreadExecutionState(id) {
      if (id !== threadId) throw Error('unexpected foreground thread');
      snapshots++;
      return lease({ activeTurnId, inProgress: activeTurnId !== null });
    },
    subscribe({ key, type, event, methods, listener }) {
      if (key.hostId !== 'local') throw Error();
      return listen(event ?? type, message => {
        if (type === 'notification' && !methods.includes(message.method)) throw Error('missing method');
        listener(message);
      });
    },
  };
  const registry = {
    open(host) {
      if (host !== 'local') throw Error();
      opens++;
      return lease({ status: 'ready', manager });
    },
    subscribe(host, listener) {
      if (host !== 'local') throw Error();
      return listen('status', listener);
    },
  };
  const modules = {
    c: { [p.manager]: { exports: { appServices: { appServerManagers: registry } } } },
    u: n => n === p.consumerChunk ? p.consumer : p.servicesChunk && n === p.servicesChunk ? p.services : null,
  };
  if (p.scope && p.cache) {
    modules.c[p.scope] = { exports: { lv: () => ({ scope: {} }) } };
    modules.c[p.cache] = { exports: { Vy: () => ({ requests: [] }) } };
  }
  const notify = (method, params) => listeners.get('notification')({
    method, params: { threadId, turnId: activeTurnId, ...params },
  });
  const approval = (event, requestId) => listeners.get(event)({ conversationId: threadId, requestId, kind: 'commandExecution' });
  const shortcut = () => dispatchEvent(new KeyboardEvent('keydown', {
    code: 'KeyR', ctrlKey: true, altKey: true, shiftKey: true, cancelable: true,
  }));
  const actions = {
    start() {
      activeTurnId = 't' + ++serial;
      notify('turn/started', { turn: { id: activeTurnId, status: 'inProgress' } });
    },
    think() { notify('item/started', { item: { id: 'r', type: 'reasoning' } }); },
    stream() { notify('item/agentMessage/delta', { itemId: 'm' }); },
    tool() { notify('item/started', { item: { id: 'c', type: 'commandExecution' } }); },
    approve() { approval('approval-request', 1); approval('approval-request', '1'); },
    closeNumber() { approval('approval-resolved', 1); },
    closeString() { notify('serverRequest/resolved', { requestId: '1' }); },
    fail() {
      const id = activeTurnId;
      activeTurnId = null;
      notify('turn/completed', { turn: { id, status: 'failed' } });
    },
    changeThread() { stale = listeners.get('notification'); choose(threadId === first ? second : first); },
    replay() {
      stale({ method: 'turn/started', params: { threadId: first, turnId: 'stale' } });
      notify('turn/started', { threadId: first, turnId: 'late' });
    },
    disconnect() { listeners.get('status')({ status: 'disconnected' }); },
    async mismatch() {
      script.type = 'text/plain';
      await window.__HALOFLUX_RADAR_DEBUG__.reconnect();
    },
    async reconnect() {
      script.type = 'module';
      await window.__HALOFLUX_RADAR_DEBUG__.reconnect();
    },
    shortcut,
  };
  window.lab = {
    actions, modules, version: p.appVersion,
    stats: () => ({ opens, snapshots, listeners: listeners.size, subscriptions: Number(listeners.has('notification')),
      subscriptionPeak, workers: workers.size, workerPeak }),
  };
  return document.scripts.length === 2 && document.hasFocus() && !document.hidden;
}

// Resolve the source of the running Worker, independent of the expected bundle.
async function inspectWorker(c, sessions) {
  const stats = await c.evaluate('lab.stats()');
  assert(stats.workerPeak <= 1 && stats.subscriptionPeak <= 1, 'overlapping HALOFLUX instances');
  for (let i = 0; i < 15 && sessions.size !== stats.workers; i++) await wait(20);
  assert.equal(sessions.size, stats.workers, 'isolated worker inventory');
  if (!sessions.size) return null;
  const child = { sessionId: sessions.values().next().value };
  const [name, timeOrigin] = await c.evaluate('[self.name, performance.timeOrigin]', child);
  assert(['HALOFLUX:haloflux-webgl2','HALOFLUX:haloflux'].includes(name));
  const objectGroup = 'compat-lab';
  try {
    await c.call('Debugger.enable', {}, child);
    const { result } = await c.call('Runtime.evaluate', { expression: 'self.onmessageerror', objectGroup }, child);
    const props = await c.call('Runtime.getProperties', { objectId: result.objectId, ownProperties: true }, child);
    const scriptId = props.internalProperties.find(x => x.name === '[[FunctionLocation]]')?.value?.value?.scriptId;
    assert(scriptId);
    const { scriptSource } = await c.call('Debugger.getScriptSource', { scriptId }, child);
    return { timeOrigin, sha256: sha(scriptSource) };
  } finally {
    await c.call('Runtime.releaseObjectGroup', { objectGroup }, child).catch(() => {});
    await c.call('Debugger.disable', {}, child).catch(() => {});
  }
}

async function readReceipt(scene) {
  const h = window.__HALOFLUX_BG__, s = await h.status(), v = window.__HALOFLUX_RADAR_DEBUG__.status();
  const r = s.radar, stats = window.lab.stats();
  const host = document.getElementById('haloflux-bg-host');
  const stable = s.mounted && s.contextType === 'webgl2' && s.rendererId === 'haloflux-webgl2' &&
    s.generationId === 1 && s.canvas === 1 && s.styles === 1 && !s.hostDiagnostics.workerRestarts &&
    !s.hostDiagnostics.fallbacks.length && !s.contextLostCount && s.running && s.currentState === 'ACTIVE_120' &&
    s.fpsLimit === 120 && s.pixels.join('x') === '3840x2160' && s.drawingBufferPixels.join('x') === '3840x2160' &&
    s.config.followCodex && s.diagnostics.config.followCodex && s.config.enableGpuTimerQuery === false &&
    s.blurResolution === 'half' && s.sceneProfile === scene && s.sceneGeometry.runners === 788 &&
    s.sceneGeometry.flyers === 2250 && s.sceneGeometry.curves === 2600 && getComputedStyle(host).opacity === '0.48' &&
    v.following && v.appVersion === window.lab.version && document.hasFocus() && !document.hidden &&
    stats.workers === 1 && stats.workerPeak === 1 && stats.subscriptionPeak === 1;
  return { state: v.state, epoch: v.epoch, seq: v.seq, stream: v.stream, mode: v.mode, live: v.liveState,
    preview: !!document.getElementById('haloflux-simulation'), frames: s.frames, timeOrigin: s.scheduler.cadence.timeOrigin,
    subscriptions: v.subscriptions, source: v.source, ready: v.snapshotReady, strength: s.gradientStrength,
    ack: r?.stream === v.stream && r.dispatchSeq === v.seq && r.state === v.state,
    stable, stats };
}

async function exerciseGradient(c, worker, gpu, scene) {
  const before = await worker();
  assert(before);
  const receipts = [];
  async function step(action, state, { disconnected = false, preview = false, strength = 1 } = {}) {
    if (typeof action === 'number') {
      await c.evaluate('window.__HALOFLUX_BG__.setConfig({gradientStrength:' + action + '}); true');
    } else if (action) {
      await c.evaluate('lab.actions.' + action + '()');
    }
    const deadline = Date.now() + 3000;
    for (;;) {
      const s = await c.evaluate('(' + readReceipt + ')(' + JSON.stringify(scene) + ')');
      const connected = !disconnected;
      if (s.stable && s.ack && s.timeOrigin === before.timeOrigin && s.state === state &&
          s.preview === preview && s.mode === (preview ? 'simulation' : 'live') &&
          s.strength === strength && s.ready === connected &&
          s.source === (connected ? 'AppServerManager' : 'none') &&
          s.subscriptions === Number(connected) && s.stats.subscriptions === s.subscriptions &&
          s.stats.listeners === (connected ? 5 : 0) && s.frames > (receipts.at(-1)?.frames ?? 0)) {
        const { seq, stream, epoch, frames, live } = s;
        receipts.push({ action: action ?? 'initial', state, live, seq, stream, epoch, frames, preview,
          strength, subscriptions: s.subscriptions });
        return s;
      }
      if (Date.now() > deadline) throw Error('isolated receipt ' + action + ' ' + JSON.stringify(s));
      await wait(20);
    }
  }
  const initial = await step(null, 'IDLE');
  await step('start', 'UNKNOWN');
  await step('think', 'THINKING');
  await step('stream', 'STREAMING');
  await step('tool', 'TOOL_EXEC');
  await step('approve', 'WAITING_APPROVAL');
  await step('closeNumber', 'WAITING_APPROVAL');
  await step('closeString', 'TOOL_EXEC');
  await step('fail', 'ERROR');
  const changed = await step('changeThread', 'IDLE');
  assert(changed.epoch > initial.epoch && changed.stream > initial.stream);
  const late = await step('replay', 'IDLE');
  assert.equal(late.seq, changed.seq);
  const lost = await step('disconnect', 'UNKNOWN', { disconnected: true });
  const mismatch = await step('mismatch', 'UNKNOWN', { disconnected: true });
  assert.equal(mismatch.stats.opens, lost.stats.opens);
  const fresh = await step('reconnect', 'IDLE');
  assert(fresh.epoch > lost.epoch && fresh.stream > lost.stream);
  await step('start', 'UNKNOWN');
  await step('tool', 'TOOL_EXEC');
  const demo = await step('shortcut', 'IDLE', { preview: true });
  const returned = await step('shortcut', 'TOOL_EXEC');
  assert(returned.stream > demo.stream && demo.live === returned.state);
  for (const strength of [0, 0.35, 1]) await step(strength, 'TOOL_EXEC', { strength });
  const last = await step('changeThread', 'IDLE');
  assert(last.frames > initial.frames);
  assert.deepEqual(await worker(), before);
  return { worker: before.sha256, gpu, renderer: 'webgl2', buffer: [3840, 2160], targetFps: 120,
    settings: { profile: scene, opacity: 0.48, blur: 'half', query: false },
    ...last.stats, receipts };
}

// Lexically emulate the Electron URL only. Candidate bytes and desktop:true,
// including module lookup, selector code and the entire Worker, remain intact.
export function adapt(source) {
  return '(location.protocol==="file:" && window.lab && ((location)=>(' + source +
    '\n))({protocol:"app:",hostname:"-",pathname:"/index.html"}))';
}

export async function withLab(profile, fn) {
  const exe = join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
  await access(exe);
  const root = await realpath(tmpdir());
  const temp = await mkdtemp(join(root, 'lab-'));
  const data = join(temp, 'profile'), page = join(temp, 'shell.html'), url = pathToFileURL(page).href;
  let proc, exited, c, browser, owned = false;
  try {
    await writeFile(page, shell(profile), { flag: 'wx' });
    proc = spawn(exe, [
      '--user-data-dir=' + data, '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--disable-extensions', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--remote-debugging-port=0', '--headless=new', '--enable-gpu', '--use-angle=d3d11',
      '--window-size=1920,1080', '--force-device-scale-factor=2', url,
    ], { stdio: 'ignore', windowsHide: true, env: { ...process.env, TMP: temp, TEMP: temp } });
    exited = new Promise(resolve => { proc.once('exit', resolve); proc.once('error', resolve); });
    let target, port;
    for (let i = 0; i < 100 && proc.exitCode === null && proc.pid; i++) {
      await wait(100);
      try {
        const [number, socket] = (await readFile(join(data, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
        port = Number(number);
        if (!Number.isSafeInteger(port) || port <= 1024 || port > 65535 ||
            port === 9222 || port === Number(process.env.HALOFLUX_CDP_PORT)) continue;
        const version = await discovery(port, 'version');
        if (version.webSocketDebuggerUrl !== 'ws://127.0.0.1:' + port + socket) continue;
        target = (await discovery(port)).find(t => t.type === 'page' && t.url === url);
        if (target) break;
      } catch { /* Chrome still starting. */ }
    }
    assert(target && proc.exitCode === null, 'missing isolated Chrome');
    browser = await connectBrowser(port);
    const isOwner = async () => proc.exitCode === null &&
      (await browser.call('SystemInfo.getProcessInfo')).processInfo.some(p => p.type === 'browser' && p.id === proc.pid);
    owned = await isOwner();
    assert(owned, 'isolated process ownership');
    const { gpu: info } = await browser.call('SystemInfo.getInfo');
    const renderer = info.auxAttributes?.glRenderer ?? '';
    const gpu = { renderer, hardware: !!renderer && !/swiftshader|software|warp|basic render/i.test(renderer) };
    c = await connect(target, port);
    assert.equal(await c.evaluate('location.href'), url);
    const origin = await c.evaluate('performance.timeOrigin');
    const check = async () => {
      const pages = (await discovery(port)).filter(t => t.type === 'page');
      assert(await isOwner() && pages.length === 1 && pages[0].id === target.id && pages[0].url === url &&
        await c.evaluate('performance.timeOrigin') === origin, 'isolated document changed');
    };
    await check();
    await c.call('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, mobile: false, deviceScaleFactor: 2 });
    await c.call('Emulation.setFocusEmulationEnabled', { enabled: true });
    const sessions = new Set();
    c.onEvent = (event, args) => {
      if (event === 'Target.attachedToTarget' && args.targetInfo.type === 'worker') sessions.add(args.sessionId);
      if (event === 'Target.detachedFromTarget') sessions.delete(args.sessionId);
    };
    await c.call('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false,
      filter: [{ type: 'worker' }, { exclude: true }] });
    assert(await c.evaluate('(' + transport + ')(' + JSON.stringify(profile) + ')'), 'isolated shell');
    const worker = () => inspectWorker(c, sessions);
    const result = await fn({ c, check, worker, origin, adapt, gpu, sessions, exercise: (scene = "WALLPAPER_MINE") => exerciseGradient(c, worker, gpu, scene) });
    await check();
    const stats = await c.evaluate('lab.stats()');
    assert(stats.workerPeak <= 1 && stats.subscriptionPeak <= 1, 'overlapping workers or subscriptions');
    return result;
  } finally {
    c?.close();
    if (owned && proc.exitCode === null) await browser.call('Browser.close').catch(() => {});
    browser?.close();
    if (proc?.pid && proc.exitCode === null) {
      await Promise.race([exited, wait(3000, null, { ref: false })]);
      assert(proc.exitCode !== null, 'Close the isolated Chrome before cleaning its profile');
    }
    const resolved = await realpath(temp);
    assert(resolved === temp && dirname(resolved) === root && /^lab-[\w-]{6}$/.test(basename(resolved)));
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 350 });
  }
}
