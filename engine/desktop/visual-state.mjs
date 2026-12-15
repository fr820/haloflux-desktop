// Foreground only. IDs never leave this reducer for the Worker.
const desktopToolTypes = new Set([
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
  'webSearch', 'webSearchCall', 'imageGeneration', 'imageView', 'internalToolCall',
]);
const desktopDeltas = {
  'item/reasoning/summaryPartAdded': 'reasoning',
  'item/reasoning/summaryTextDelta': 'reasoning',
  'item/reasoning/textDelta': 'reasoning',
  'item/agentMessage/delta': 'agentMessage',
  'item/commandExecution/outputDelta': 'commandExecution',
  'item/fileChange/outputDelta': 'fileChange',
  'item/mcpToolCall/progress': 'mcpToolCall',
};
const desktopApprovalMethods = new Set([
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
]);
const desktopTurnEnds = new Set(['completed', 'interrupted', 'cancelled', 'canceled', 'failed']);

export function initialVisual(epoch, threadId) {
  return {
    epoch, threadId, turnId: null, idle: false, errorUntil: null, nextExpiry: null, impulse: null,
    items: new Map(), endedItems: new Set(), requests: new Map(), resolved: new Set(),
    endedTurns: new Set(), awaitingFinal: null, warned: false,
  };
}

export function visualOf(state, now) {
  if (state.errorUntil > now) return 'ERROR';
  for (const request of state.requests.values()) {
    if (request.until === null || request.until > now) return 'WAITING_APPROVAL';
  }
  let current = state.idle ? 'IDLE' : 'UNKNOWN';
  for (const item of state.items.values()) {
    if (item === 'TOOL_EXEC') return item;
    if (item === 'STREAMING' || current === 'UNKNOWN') current = item;
  }
  return current;
}

export function nextVisualExpiry(state, now) {
  let at = state.errorUntil > now ? state.errorUntil : null;
  for (const { until } of state.requests.values()) {
    if (until > now && (at === null || until < at)) at = until;
  }
  return at;
}

function desktopTurn(state, turnId, completedId = state.turnId) {
  const next = initialVisual(state.epoch, state.threadId);
  next.turnId = turnId;
  next.idle = turnId === null;
  next.endedTurns = new Set(state.endedTurns);
  if (completedId) next.endedTurns.add(completedId);
  if (next.endedTurns.size > 256) next.endedTurns.delete(next.endedTurns.values().next().value);
  return next;
}

// A Map preserves the wire type of a request ID (e.g. 1 and "1" are distinct).
function desktopApproval(state, event, now) {
  const { method, kind, requestId, turnId, itemId } = event;
  if (!state.turnId || (turnId && turnId !== state.turnId) ||
      !(Number.isSafeInteger(requestId) || (typeof requestId === 'string' && requestId.length))) return state;
  const old = state.requests.get(requestId);
  if (old?.itemId && itemId && old.itemId !== itemId) return state;
  const requests = new Map(state.requests);
  if (method === 'serverRequest/resolved' || method === 'approval-resolved') {
    // Host and server can race the request. Record the first close even
    // if no request has arrived yet. Tombstones expire at the turn boundary.
    if (state.resolved.has(requestId)) return state;
    requests.delete(requestId);
    return { ...state, requests, resolved: new Set(state.resolved).add(requestId) };
  }
  if (!desktopApprovalMethods.has(method) || state.resolved.has(requestId) || state.endedItems.has(itemId)) return state;
  if (kind === 'approval-context') {
    if (!old || old.method !== method || !turnId) return state;
  } else if (kind !== 'request' || old) return state;
  const trackable = event.trackable !== false && old?.trackable !== false;
  requests.set(requestId, {
    method, itemId: itemId ?? old?.itemId, trackable,
    until: trackable && turnId ? null : old?.until ?? now + 1600,
  });
  return { ...state, requests };
}

function desktopItem(state, event) {
  const { method, itemId } = event;
  if (!itemId || state.endedItems.has(itemId)) return state;
  const delta = Object.hasOwn(desktopDeltas, method);
  const type = delta ? desktopDeltas[method] : event.itemType;
  const tool = desktopToolTypes.has(type);
  if (!tool && type !== 'reasoning' && type !== 'agentMessage') return state;
  if (method === 'item/completed') {
    const items = new Map(state.items);
    items.delete(itemId);
    const endedItems = new Set(state.endedItems).add(itemId);
    const requests = new Map(state.requests);
    const resolved = new Set(state.resolved);
    for (const [id, request] of requests) {
      if (request.itemId !== itemId) continue;
      requests.delete(id);
      resolved.add(id);
    }
    return { ...state, items, endedItems, requests, resolved,
      warned: state.warned || (tool && event.status === 'failed') };
  }
  if ((!delta && method !== 'item/started') || (!delta && type === 'agentMessage') ||
      state.items.has(itemId)) return state;
  const visual = tool ? 'TOOL_EXEC' : type === 'reasoning' ? 'THINKING' : 'STREAMING';
  return { ...state, items: new Map(state.items).set(itemId, visual) };
}

// Returning the same reference means no output, including for repeated token deltas.
export function reduceVisual(state, event, now) {
  if (!state.threadId || state.epoch !== event.epoch || state.threadId !== event.threadId) return state;
  const { kind, method, turnId, status } = event;
  if (kind === 'snapshot') {
    if (event.inProgress === false) {
      if (state.idle) return state; // Preserve a running failure fade.
      // The execution snapshot can settle before turn/completed conveys
      // the outcome. Accept only that outcome, never more items for it.
      const idle = desktopTurn(state, null);
      idle.awaitingFinal = state.turnId;
      return idle;
    }
    if (event.inProgress !== true || !event.activeTurnId || state.endedTurns.has(event.activeTurnId) ||
        state.turnId === event.activeTurnId) return state;
    return desktopTurn(state, event.activeTurnId);
  }
  if (kind === 'notification' && method === 'turn/completed' && turnId && desktopTurnEnds.has(status)) {
    if (state.turnId !== turnId && state.awaitingFinal !== turnId) return state;
    const next = desktopTurn(state, null, turnId);
    if (status === 'failed') next.errorUntil = next.nextExpiry = now + 4000;
    if (status === 'completed') next.impulse = 'TURN_DONE';
    return next;
  }
  if (turnId && state.endedTurns.has(turnId)) return state;
  if (kind === 'notification' && method === 'turn/started' && turnId) {
    return state.turnId ? state : desktopTurn(state, turnId);
  }

  let next;
  if (kind === 'request' || kind === 'approval-context' ||
      method === 'serverRequest/resolved' || method === 'approval-resolved') {
    next = desktopApproval(state, event, now);
  } else {
    if (kind !== 'notification' || !turnId || turnId !== state.turnId) return state;
    if (method === 'error' && event.willRetry === true && !state.warned) {
      next = { ...state, warned: true };
    } else {
      next = desktopItem(state, event);
    }
  }
  if (next === state) return state;
  next.impulse = next.warned && !state.warned ? 'TOOL_WARN' :
    next.items.size > state.items.size && next.items.get(event.itemId) === 'TOOL_EXEC' ? 'TOOL_BURST' : null;
  next.nextExpiry = nextVisualExpiry(next, now);
  return next;
}
