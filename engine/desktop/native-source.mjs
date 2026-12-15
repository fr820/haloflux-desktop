// Never search the module cache for alternatives. The bundler supplies the
// single verified profile at runtime. Module tests use the catalog directly.
import { readFileSync } from 'node:fs';
export const desktopSourceProfiles = JSON.parse(readFileSync(new URL('../../desktop/profiles.json', import.meta.url), 'utf8')).entries.map(entry => entry.profile);

export const connectVisualSource = async ({
  onEvent, onLost, signal, appVersion, selected, scripts = document.scripts, load = url => import(url),
}) => {
  const hostId = 'local';
  const profile = desktopSourceProfiles.find(p => appVersion === p.appVersion &&
    Array.from(scripts).some(s => s.type === 'module' && s.src === 'app://-' + p.bootstrap));
  if (!profile) throw Error('Codex Desktop 版本不匹配，已停用会话联动');
  const id = value => typeof value === 'string' && /^[\w.:-]{1,256}$/.test(value) ? value : null;
  const request = value => Number.isSafeInteger(value) ||
    (typeof value === 'string' && value.length <= 256 && /\S/.test(value)) ? value : null;
  const approvalMethods = {
    commandExecution: 'item/commandExecution/requestApproval',
    fileChange: 'item/fileChange/requestApproval',
    permissionRequest: 'item/permissions/requestApproval',
  };
  const deltaTypes = {
    'item/reasoning/summaryPartAdded': 'reasoning',
    'item/reasoning/summaryTextDelta': 'reasoning',
    'item/reasoning/textDelta': 'reasoning',
    'item/agentMessage/delta': 'agentMessage',
    'item/commandExecution/outputDelta': 'commandExecution',
    'item/fileChange/outputDelta': 'fileChange',
    'item/mcpToolCall/progress': 'mcpToolCall',
  };
  const methods = ['turn/started', 'turn/completed', 'thread/status/changed', 'item/started',
    'item/completed', 'serverRequest/resolved', 'error', ...Object.keys(deltaTypes)];
  const items = new Set(['reasoning', 'agentMessage', 'commandExecution', 'fileChange', 'mcpToolCall',
    'dynamicToolCall', 'collabAgentToolCall', 'webSearch', 'webSearchCall', 'imageGeneration',
    'imageView', 'internalToolCall']);
  const statuses = new Set(['active', 'idle', 'inProgress', 'failed', 'completed', 'declined', 'interrupted',
    'cancelled', 'canceled', 'systemError', 'notLoaded', 'succeeded', 'incomplete', 'started', 'running']);
  const leases = new Set();
  let live = true, manager, readPending;
  const release = handle => {
    try { handle?.[Symbol.dispose]?.(); } catch { /* A broken transport must not block other releases. */ }
  };
  function dispose() {
    if (!live) return;
    live = false;
    signal?.removeEventListener('abort', dispose);
    for (const lease of [...leases].reverse()) release(lease);
    leases.clear();
  }
  function lost(reason) {
    if (!live) return;
    dispose();
    onLost(reason);
  }
  function own(handle) {
    if (!live) { release(handle); throw Error(); }
    if (typeof handle?.[Symbol.dispose] !== 'function') throw Error();
    // The Cap'n Web promise and the resolved capability share a lease.
    leases.add(handle);
    return handle;
  }
  function guarded(listener) {
    return value => {
      if (!live) return;
      try { listener(value); }
      catch { lost('会话通知不可用'); }
    };
  }
  function notice({ method, params: p }) {
    if (!methods.includes(method)) return;
    const threadId = id(p?.threadId);
    if (!threadId || (selected && selected !== threadId)) return;
    const event = { kind: 'notification', method, threadId };
    if (method === 'serverRequest/resolved') {
      event.requestId = request(p.requestId);
      if (event.requestId === null) return;
    } else if (method !== 'thread/status/changed') {
      event.turnId = id(p.turnId ?? p.turn?.id);
      if (!event.turnId) return;
    }
    if (method.startsWith('item/')) {
      event.itemType = deltaTypes[method] ?? p.item?.type;
      event.itemId = id(p.itemId ?? p.item?.id);
      if (!event.itemId || !items.has(event.itemType)) return;
    }
    const status = p.turn?.status ?? p.item?.status ?? p.status?.type;
    if (statuses.has(status)) event.status = status;
    if (method === 'error' && typeof p.willRetry === 'boolean') event.willRetry = p.willRetry;
    onEvent(event);
  }
  function approval(value, resolved) {
    const threadId = id(value?.conversationId);
    if (!threadId || (selected && selected !== threadId)) return;
    const requestId = request(value?.requestId);
    if (requestId === null) return;
    if (resolved) return onEvent({ kind: 'response', method: 'approval-resolved', threadId, requestId });
    if (!Object.hasOwn(approvalMethods, value.kind)) return;
    const method = approvalMethods[value.kind];
    let context;
    try {
      const requests = readPending?.(threadId)?.requests;
      if (Array.isArray(requests)) context = requests.find(r => r?.id === requestId &&
        r.method === method && r.params?.threadId === threadId)?.params;
    } catch { /* No scoped cache entry means only a short hint is possible. */ }
    onEvent({ kind: 'request', method, threadId, requestId, turnId: id(context?.turnId), itemId: id(context?.itemId) });
  }
  async function snapshot(threadId) {
    if (!live || !id(threadId) || (selected && selected !== threadId)) return null;
    let pending, result;
    try {
      const call = manager.getThreadExecutionState(threadId);
      if (typeof call?.[Symbol.dispose] === 'function') pending = own(call);
      result = await call;
      if (!live || typeof result?.inProgress !== 'boolean') return null;
      return { kind: 'snapshot', threadId, inProgress: result.inProgress, activeTurnId: id(result.activeTurnId) };
    } catch {
      lost('当前会话快照读取失败');
      return null;
    } finally {
      if (!pending) release(result);
      else if (leases.delete(pending)) release(pending);
    }
  }

  let reason = 'Codex Desktop 模块版本不匹配';
  signal?.addEventListener('abort', dispose, { once: true });
  try {
    if (signal?.aborted) throw Error();
    const r = (await load('app://-' + profile.bootstrap)).__webpack_require__;
    if (!live || r?.u?.(profile.consumerChunk) !== profile.consumer ||
        (profile.servicesChunk && r.u(profile.servicesChunk) !== profile.services)) throw Error();
    const registry = r.c?.[profile.manager]?.exports?.appServices?.appServerManagers;
    if (!registry) throw Error();
    if (profile.scope && profile.cache) {
      const scope = r.c[profile.scope]?.exports?.lv?.()?.scope;
      const cachedList = r.c[profile.cache]?.exports?.Vy;
      if (scope && typeof cachedList === 'function') readPending = threadId => cachedList(scope, { hostId, threadId });
    }
    reason = '本地 AppServerManager 未就绪';
    const opened = await own(registry.open(hostId));
    if (opened?.status !== 'ready') throw Error();
    manager = own(opened.manager);
    reason = '本地会话事件订阅失败';
    let sawReady = false;
    const watch = own(registry.subscribe(hostId, guarded(status => {
      if (status?.status === 'disconnected') lost('本地 AppServerManager 已断开');
      if (status?.status === 'ready') {
        if (sawReady) lost('本地 AppServerManager 已替换');
        sawReady = true;
      }
    })));
    const broken = () => lost('本地会话订阅连接失效');
    watch.onRpcBroken?.(broken);
    const subscription = await watch;
    if (live && subscription !== watch) subscription?.onRpcBroken?.(broken);
    const subscribe = async settings => {
      if (!live) throw Error();
      const pending = own(manager.subscribe({ key: { hostId }, ...settings }));
      pending.onRpcBroken?.(broken);
      const ready = await pending;
      if (!live) throw Error();
      if (ready !== pending) ready?.onRpcBroken?.(broken);
    };
    await subscribe({ type: 'notification', methods, listener: guarded(notice) });
    const listen = (event, fn) => subscribe({ type: 'event', event, listener: guarded(fn) });
    await listen('approval-resolved', value => approval(value, true));
    await listen('approval-request', value => approval(value, false));
    await listen('turn-interrupt-started', threadId => {
      if (id(threadId) && (!selected || selected === threadId)) {
        onEvent({ kind: 'host-event', method: 'turn-interrupt-started', threadId });
      }
    });
    if (!live) throw Error();
    return { snapshot, dispose, get subscriptions() { return live ? 1 : 0; } };
  } catch {
    dispose();
    throw Error(signal?.aborted ? '会话联动已关闭' : reason);
  }
};
