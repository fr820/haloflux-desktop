// Loopback frame only. Replace the transport and foreground ID, while
// preserving the actual projection, reducer, visual link, Host and Worker.
function isolatedManager(connectVisualSource, profiles, version) {
  if (location.href !== 'about:srcdoc' || parent !== top || parent.location.hostname !== '127.0.0.1') throw Error('Synthetic driver requires a local preview frame');
  const profile = profiles.find(p => p.appVersion === version);
  if (!profile) throw Error('Unknown desktop fixture version');
  const owner = window.__HALOFLUX_TEST__ ??= { active: 0, peak: 0, opens: 0 };
  const listeners = new Map();
  const threadId = 'synthetic';
  let index = 0, item = null, current = null, request = null, forward;
  const lease = (value, release = () => {}) => Object.assign(Promise.resolve(value), { [Symbol.dispose]: release });
  const manager = {
    [Symbol.dispose]() {},
    getThreadExecutionState(id) {
      if (id !== threadId) throw Error('Wrong synthetic thread');
      return lease({ inProgress: current !== null, activeTurnId: current });
    },
    subscribe({ type, event, listener }) {
      const name = event ?? type;
      if (listeners.has(name)) throw Error('Duplicate listener');
      listeners.set(name, listener);
      if (name === 'notification') owner.peak = Math.max(owner.peak, ++owner.active);
      return lease({}, () => { if (listeners.delete(name) && name === 'notification') --owner.active; });
    },
  };
  const registry = {
    open() { owner.opens++; return lease({ status: 'ready', manager }); },
    subscribe() { return lease({}); },
  };
  const url = 'app://-' + profile.bootstrap;
  const modules = {
    c: { [profile.manager]: { exports: { appServices: { appServerManagers: registry } } } },
    u(id) { return id === profile.consumerChunk ? profile.consumer : profile.services; },
  };
  const next = () => 'x' + (++index);
  const notify = (method, fields) => listeners.get('notification')({ method, params: { threadId, turnId: current, ...fields } });
  function endItem() {
    if (request !== null) listeners.get('approval-resolved')({ conversationId: threadId, requestId: request });
    if (item) notify('item/completed', { item });
    item = request = null;
  }
  function start() {
    if (current) return;
    current = next();
    notify('turn/started', { turn: { id: current, status: 'inProgress' } });
  }
  function finish(status) {
    const id = current;
    current = null;
    notify('turn/completed', { turn: { id, status } });
  }

  owner.state = async (state, scoped = true) => {
    const api = window.__HALOFLUX_RADAR_DEBUG__;
    for (let i = 0; i < 64 && (!listeners.has('turn-interrupt-started') ||
        api.status().snapshotPending || api.status().source !== 'AppServerManager'); i++) await Promise.resolve();
    if (!listeners.has('turn-interrupt-started') || owner.active !== 1) throw Error('Synthetic source not active');
    if (state !== api.status().liveState || state === 'ERROR') {
      endItem();
      start();
      if (state === 'IDLE' || state === 'ERROR') finish(state === 'ERROR' ? 'failed' : 'completed');
      else if (state === 'WAITING_APPROVAL') {
        request = ++index;
        listeners.get('approval-request')({ conversationId: threadId, requestId: request, kind: 'commandExecution' });
        // The current desktop wire lacks a turn ID on this callback. A
        // separate, explicitly synthetic context covers sustained approvals.
        if (scoped) forward({ kind: 'approval-context', method: 'item/commandExecution/requestApproval',
          threadId, requestId: request, turnId: current });
      } else if (state !== 'UNKNOWN') {
        const type = { THINKING: 'reasoning', TOOL_EXEC: 'commandExecution', STREAMING: 'agentMessage' }[state];
        if (!type) throw Error('Unexpected synthetic state');
        item = { id: next(), type };
        if (state === 'STREAMING') notify('item/agentMessage/delta', { itemId: item.id });
        else notify('item/started', { item });
      }
    }
    const visual = api.status();
    if (visual.liveState !== state || (visual.mode === 'live' && visual.state !== state)) {
      throw Error('Synthetic state did not reach visual-radar');
    }
    return { state: visual.state, seq: visual.seq, stream: visual.stream, active: owner.active };
  };
  return {
    watch(select) { select(threadId); },
    connect(options) {
      forward = options.onEvent;
      return connectVisualSource({ ...options, scripts: [{ type: 'module', src: url }],
        load: async () => ({ __webpack_require__: modules }) });
    },
  };
}

export function syntheticDesktop(source) {
  const call = /createRadarHost: args => createVisualRadar\(args, (\{[^\n]+?\})\),/g;
  const token = '"desktop":true,"workerSource":';
  if ([...source.matchAll(call)].length !== 1 || source.split(token).length !== 2) {
    throw Error('Not a unique desktop visual injection');
  }
  const fixture = source.replace(call, (_, settings) => 'createRadarHost: args => createVisualRadar(args, ' +
    settings + ', (' + isolatedManager + ')(connectVisualSource, desktopSourceProfiles, ' +
    JSON.stringify(JSON.parse(settings).appVersion) + ')),');
  const local = fixture.replace(token, '"desktop":false,"workerSource":');
  // Fail before evaluating any Host code (especially before prior disposal).
  return '(location.href==="about:srcdoc" && parent===top && parent.location.hostname==="127.0.0.1") && (' +
    local + '\n)';
}
