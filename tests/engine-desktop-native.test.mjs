import assert from 'node:assert/strict';
import test from 'node:test';
import { connectVisualSource, desktopSourceProfiles } from '../engine/desktop/native-source.mjs';

// Synthetic capabilities. No browser, account or server is contacted.
function nativeFixture(profile = desktopSourceProfiles[0]) {
  const aborted = new AbortController();
  const events = [], losses = [], releases = [], listeners = new Map(), requests = [];
  const lease = (label, value = {}) => Object.assign(Promise.resolve(value), {
    [Symbol.dispose]: () => releases.push(label),
  });
  const manager = {
    [Symbol.dispose]: () => releases.push('manager'),
    subscribe({ key, type, event, listener, methods }) {
      assert.deepEqual(key, { hostId: 'local' });
      if (type === 'notification') assert.ok(methods.includes('item/agentMessage/delta'));
      listeners.set(event ?? type, listener);
      return lease(event ?? type);
    },
    getThreadExecutionState: async () => ({
      inProgress: true, activeTurnId: 't1', [Symbol.dispose]: () => releases.push('snapshot'),
    }),
  };
  const registry = {
    open(host) {
      assert.equal(host, 'local');
      return lease('open', { status: 'ready', manager });
    },
    subscribe(host, listener) {
      assert.equal(host, 'local');
      listeners.set('status', listener);
      return lease('status');
    },
  };
  const modules = {
    c: { [profile.manager]: { exports: { appServices: { appServerManagers: registry } } } },
    u: n => {
      if (n === profile.consumerChunk) return profile.consumer;
      if (profile.servicesChunk && n === profile.servicesChunk) return profile.services;
      assert.fail('Unexpected chunk lookup');
    },
  };
  if (profile.scope) modules.c[profile.scope] = { exports: { lv: () => ({ scope: {} }) } };
  if (profile.cache) modules.c[profile.cache] = { exports: { Vy: () => ({ requests }) } };
  const url = 'app://-' + profile.bootstrap;
  const options = {
    scripts: [{ type: 'module', src: url }], appVersion: profile.appVersion,
    signal: aborted.signal, onEvent: e => events.push(e), onLost: reason => losses.push(reason),
    load: async src => { assert.equal(src, url); return { __webpack_require__: modules }; },
  };
  return { modules, manager, registry, options, requests, listeners, events, losses, releases, aborted };
}

test('native projection only reads identifiers, event type and lifecycle facts', async () => {
  const { options, listeners, events, releases } = nativeFixture();
  const adapter = await connectVisualSource(options);
  const notify = listeners.get('notification');
  const forbidden = () => assert.fail('Unexpected content access');
  const base = { threadId: 'thread', turnId: 't1', itemId: 'item' };
  notify({ method: 'turn/started', params: { threadId: 'thread', turn: {
    id: 't1', status: 'inProgress', get items() { return forbidden(); },
  } } });
  notify({ method: 'item/reasoning/summaryTextDelta', params: { ...base, get delta() { return forbidden(); } } });
  notify({ method: 'item/agentMessage/delta', params: { ...base, get delta() { return forbidden(); } } });
  notify({ method: 'item/completed', params: { ...base, item: {
    id: 'item', type: 'commandExecution', status: 'failed', get command() { return forbidden(); },
  } } });
  notify({ method: 'error', params: { ...base, willRetry: true, get error() { return forbidden(); } } });
  notify({ method: 'item/started', params: { ...base, item: { type: 'unsupported' } } });
  notify({ method: 'unrecognized', params: base });
  notify({ method: 'item/agentMessage/delta', params: { ...base, threadId: null } });
  listeners.get('turn-interrupt-started')('thread');
  assert.deepEqual(events, [
    { kind: 'notification', method: 'turn/started', threadId: 'thread', turnId: 't1', status: 'inProgress' },
    { kind: 'notification', method: 'item/reasoning/summaryTextDelta', ...base, itemType: 'reasoning' },
    { kind: 'notification', method: 'item/agentMessage/delta', ...base, itemType: 'agentMessage' },
    { kind: 'notification', method: 'item/completed', ...base, itemType: 'commandExecution', status: 'failed' },
    { kind: 'notification', method: 'error', threadId: 'thread', turnId: 't1', willRetry: true },
    { kind: 'host-event', method: 'turn-interrupt-started', threadId: 'thread' },
  ]);
  assert.deepEqual(await adapter.snapshot('thread'), {
    kind: 'snapshot', threadId: 'thread', activeTurnId: 't1', inProgress: true,
  });
  assert.deepEqual(releases, ['snapshot']);
  adapter.dispose();
});

test('approval attribution keeps request ID types and infers no decision', async () => {
  const { options, listeners, events, requests } = nativeFixture();
  const adapter = await connectVisualSource(options);
  const method = 'item/commandExecution/requestApproval';
  requests.push({ method, id: '1', params: { threadId: 'A', turnId: 't1', itemId: 'item' } });
  for (const requestId of ['1', 1, Number.MAX_SAFE_INTEGER + 1, null, '', ' ']) {
    listeners.get('approval-request')({ kind: 'commandExecution', requestId, conversationId: 'A' });
  }
  listeners.get('approval-resolved')({ conversationId: 'A', requestId: 1, decision: 'ignored' });
  listeners.get('notification')({ method: 'serverRequest/resolved', params: { threadId: 'A', requestId: '1' } });
  assert.deepEqual(events, [
    { kind: 'request', method, threadId: 'A', requestId: '1', turnId: 't1', itemId: 'item' },
    { kind: 'request', method, threadId: 'A', requestId: 1, turnId: null, itemId: null },
    { kind: 'response', method: 'approval-resolved', threadId: 'A', requestId: 1 },
    { kind: 'notification', method: 'serverRequest/resolved', threadId: 'A', requestId: '1' },
  ]);
  adapter.dispose();
});

test('unknown bootstrap, version, or chunk disables the source before open', async () => {
  const { options, modules, registry } = nativeFixture();
  let opened = 0, loaded = 0;
  const load = options.load;
  options.load = url => { loaded++; return load(url); };
  registry.open = () => { opened++; };
  await assert.rejects(connectVisualSource({ ...options, appVersion: 'unknown' }), /版本不匹配/);
  await assert.rejects(connectVisualSource({ ...options, scripts: [] }), /版本不匹配/);
  assert.equal(loaded, 0);
  modules.u = () => 'wrong.js';
  await assert.rejects(connectVisualSource(options), /模块版本不匹配/);
  assert.equal(opened, 0);
});

test('26.1209 profile uses no legacy scope, reports unscoped requests and retires on replacement', async () => {
  const profile = desktopSourceProfiles.find(p => p.appVersion === '26.1209.22210');
  const { options, modules, events, listeners, losses } = nativeFixture(profile);
  modules.c = new Proxy(modules.c, { get(target, key) {
    assert.equal(key, 'GaA7');
    return target[key];
  } });
  const adapter = await connectVisualSource(options);
  listeners.get('status')({ status: 'ready' });
  listeners.get('approval-request')({ conversationId: 'thread', requestId: '1', kind: 'commandExecution' });
  assert.deepEqual(events, [{ kind: 'request', method: 'item/commandExecution/requestApproval',
    threadId: 'thread', requestId: '1', itemId: null, turnId: null }]);
  assert.equal(losses.length, 0);
  listeners.get('status')({ status: 'ready' });
  assert.deepEqual(losses, ['本地 AppServerManager 已替换']);
  assert.equal(await adapter.snapshot('thread'), null);
});

test('RPC break on the owned watch is handled once, with no raw transport payload', async () => {
  const { options, registry, listeners, releases, losses } = nativeFixture(desktopSourceProfiles[1]);
  registry.subscribe = () => Object.assign(Promise.resolve({
    onRpcBroken: fn => listeners.set('resolved', fn),
  }), {
    [Symbol.dispose]: () => releases.push('status'),
    onRpcBroken: fn => listeners.set('pending', fn),
  });
  const adapter = await connectVisualSource(options);
  listeners.get('resolved')(Error('arbitrary transport detail'));
  listeners.get('pending')(Error('arbitrary transport detail'));
  adapter.dispose();
  assert.deepEqual(losses, ['本地会话订阅连接失效']);
  assert.equal(releases.filter(x => x === 'status').length, 1);
});

test('partial setup, stale callbacks, disconnect, abort and repeated disposal release only local leases', async () => {
  const first = nativeFixture();
  first.manager.subscribe = () => { throw Error('arbitrary transport detail'); };
  await assert.rejects(connectVisualSource(first.options), { message: '本地会话事件订阅失败' });
  assert.deepEqual(first.releases, ['status', 'manager', 'open']);
  for (const profile of desktopSourceProfiles) {
    const { options, listeners, releases, losses, events, aborted } = nativeFixture(profile);
    const adapter = await connectVisualSource(options);
    listeners.get('status')({ status: 'disconnected' });
    listeners.get('status')({ status: 'disconnected' });
    listeners.get('turn-interrupt-started')('thread');
    aborted.abort();
    adapter.dispose();
    assert.equal(await adapter.snapshot('thread'), null);
    assert.equal(losses.length, 1);
    assert.deepEqual(events, []);
    assert.deepEqual(releases, ['turn-interrupt-started', 'approval-request', 'approval-resolved',
      'notification', 'status', 'manager', 'open']);
  }
});

test('a retired connection cannot publish late snapshots or retain its manager', async () => {
  const { manager, options, aborted, releases, losses } = nativeFixture();
  const pending = Promise.withResolvers();
  manager.getThreadExecutionState = () => pending.promise;
  const adapter = await connectVisualSource(options);
  const result = adapter.snapshot('A');
  aborted.abort();
  pending.resolve({ inProgress: false, [Symbol.dispose]: () => releases.push('snapshot') });
  assert.equal(await result, null);
  assert.equal(releases.at(-1), 'snapshot');
  assert.equal(releases.filter(x => x === 'manager').length, 1);
  assert.deepEqual(losses, []);
});

test('abort during open releases both the outstanding lease and a late manager', async () => {
  const { registry, manager, options, aborted, releases, listeners } = nativeFixture();
  const started = Promise.withResolvers(), opened = Promise.withResolvers();
  registry.open = () => {
    started.resolve();
    return Object.assign(opened.promise, { [Symbol.dispose]: () => releases.push('open') });
  };
  const setup = connectVisualSource(options);
  await started.promise;
  aborted.abort();
  assert.deepEqual(releases, ['open']);
  opened.resolve({ status: 'ready', manager });
  await assert.rejects(setup, /已关闭/);
  assert.deepEqual(releases, ['open', 'manager']);
  assert.equal(listeners.size, 0);
});

test('a broken snapshot capability releases all leases once and reports no server error body', async () => {
  const { manager, options, releases, losses } = nativeFixture();
  const snapshot = Promise.withResolvers();
  manager.getThreadExecutionState = () => Object.assign(snapshot.promise, {
    [Symbol.dispose]: () => releases.push('snapshot'),
  });
  const adapter = await connectVisualSource(options);
  const result = adapter.snapshot('A');
  snapshot.reject(Error('arbitrary transport detail'));
  assert.equal(await result, null);
  adapter.dispose();
  assert.deepEqual(losses, ['当前会话快照读取失败']);
  assert.deepEqual(releases, ['snapshot', 'turn-interrupt-started', 'approval-request', 'approval-resolved',
    'notification', 'status', 'manager', 'open']);
});

test('26.1209.41427 discards unrelated metadata before projection and observes RPC subscription loss', async () => {
  const profile = desktopSourceProfiles.find(p => p.appVersion === '26.1209.41427');
  assert.ok(profile);
  const { options, manager, listeners, events, losses, releases } = nativeFixture(profile);
  const subscribe = manager.subscribe;
  const broken = [];
  manager.subscribe = settings => Object.assign(subscribe(settings), { onRpcBroken: fn => broken.push(fn) });
  await assert.rejects(connectVisualSource({ ...options, appVersion: undefined }), /版本不匹配/);
  const adapter = await connectVisualSource({ ...options, selected: 'A' });
  assert.equal(adapter.subscriptions, 1);
  assert.equal(broken.length, 4);
  listeners.get('notification')({ method: 'turn/started', params: { threadId: 'B',
    get turn() { assert.fail('unselected thread'); } } });
  listeners.get('approval-request')({ conversationId: 'B',
    get requestId() { assert.fail('unselected approval'); } });
  listeners.get('turn-interrupt-started')('B');
  assert.equal(await adapter.snapshot('B'), null);
  assert.deepEqual(events, []);
  listeners.get('approval-request')({ conversationId: 'A', kind: 'commandExecution', requestId: 1,
    get reason() { assert.fail('approval content'); } });
  assert.deepEqual(events, [{ kind: 'request', method: 'item/commandExecution/requestApproval',
    threadId: 'A', requestId: 1, turnId: null, itemId: null }]);
  for (const close of broken) close(Error('not exported'));
  assert.deepEqual(losses, ['本地会话订阅连接失效']);
  assert.equal(adapter.subscriptions, 0);
  assert.equal(releases.filter(name => name === 'notification').length, 1);
  assert.equal(releases.length, 7);
});
