import { initialVisual, reduceVisual, visualOf, nextVisualExpiry } from './visual-state.mjs';
import { connectVisualSource } from './native-source.mjs';

// A connection is scoped to ONE selected thread, even though the native
// notification stream itself is host-wide. No thread/resume or unsubscribe RPC.
export function createVisualLink({ appVersion, publish, now, connect = connectVisualSource }) {
  let epoch = 0, selected = null, lifetime, link, deadline, expiry;
  let model = initialVisual(0, null), revision = 0, pending, queued = [], again = false;
  let reason = '未识别前台本地会话', disposed = false, snapshotReady = false;
  const active = generation => generation === epoch && !disposed && !lifetime?.signal.aborted;

  function clear(message) {
    ++epoch;
    lifetime?.abort();
    link?.dispose();
    lifetime = link = pending = null;
    clearTimeout(deadline);
    clearTimeout(expiry);
    queued = [];
    again = false;
    snapshotReady = false;
    reason = message;
    model = initialVisual(epoch, selected);
    publish('UNKNOWN', null, 'reset', true);
  }

  function render(trigger, impulse, turnBoundary = false) {
    clearTimeout(expiry);
    const at = now(), due = nextVisualExpiry(model, at);
    publish(visualOf(model, at), impulse, trigger, turnBoundary);
    if (due !== null) {
      const generation = epoch;
      expiry = setTimeout(() => { if (active(generation)) render('expiry', null); }, Math.ceil(due - at));
    }
  }

  function apply(event) {
    const next = reduceVisual(model, { ...event, epoch }, now());
    if (next === model) return false;
    const boundary = model.turnId !== next.turnId;
    model = next;
    reason = null;
    ++revision;
    render(event.method ?? event.kind, next.impulse, boundary);
    return true;
  }

  function uncertain(message) {
    ++revision;
    snapshotReady = false;
    queued = [];
    reason = message;
    clearTimeout(expiry);
    model = { ...initialVisual(epoch, selected), endedTurns: model.endedTurns };
    publish('UNKNOWN', null, 'reset', true);
  }

  function replay() {
    const deferred = queued;
    queued = [];
    if (!model.turnId) return;
    for (const event of deferred) {
      if (!model.turnId) break;
      if (event.turnId === model.turnId || (!event.turnId && (event.method === 'serverRequest/resolved' ||
          event.method === 'approval-resolved'))) apply(event);
    }
  }

  // Only attach, switch, reconnect, conflicting events and turn boundaries request a snapshot.
  function sync() {
    if (!link || pending) return;
    const generation = epoch, before = revision;
    const read = pending = link.snapshot(selected);
    deadline = setTimeout(() => {
      if (active(generation) && pending === read) clear('会话快照超时');
    }, 4000);
    read.then(snapshot => {
      if (!active(generation) || pending !== read) return;
      clearTimeout(deadline);
      pending = null;
      if (before === revision) {
        if (snapshot?.kind !== 'snapshot' || snapshot.threadId !== selected ||
            typeof snapshot.inProgress !== 'boolean' || (snapshot.inProgress && !snapshot.activeTurnId)) {
          uncertain('本地会话快照暂不可确认');
        } else {
          snapshotReady = true;
          reason = null;
          apply(snapshot);
          replay();
        }
      } else if (queued.length) again = true;
      if (again) {
        again = false;
        sync();
      }
    }).catch(() => { if (active(generation)) clear('会话快照不可用'); });
  }

  function receive(event) {
    if (event.threadId !== selected) return;
    const { method, turnId } = event;
    if (method === 'thread/status/changed' && ['notLoaded', 'systemError'].includes(event.status)) {
      uncertain('会话暂不可用');
      return;
    }
    if (method === 'turn-interrupt-started' || (method === 'thread/status/changed' &&
        (event.status === 'idle' && !model.idle || event.status === 'active' && !model.turnId))) {
      if (pending) again = true;
      else sync();
      return;
    }
    const closing = method === 'serverRequest/resolved' || method === 'approval-resolved';
    const unbound = !model.turnId && !model.idle;
    const conflict = turnId && turnId !== model.turnId;
    const needsConfirmation = method === 'turn/started' ? !!model.turnId :
      method === 'turn/completed' ? unbound : true;
    if ((conflict && needsConfirmation) || (closing && unbound)) {
      if (model.endedTurns.has(turnId)) return;
      // A conflicting turn start must not replace the active turn by itself.
      // Metadata that arrives during attach must be corroborated before replay.
      const last = queued.at(-1);
      if (!last || last.method !== method || last.itemId !== event.itemId ||
          last.turnId !== turnId || last.requestId !== event.requestId) {
        if (queued.length === 64) uncertain('待核实会话事件过多');
        else queued.push(event);
      }
      sync();
      return;
    }
    // Even when a delta is coalesced, its arrival makes an earlier read stale.
    // Skip allocating or publishing another visual packet for the same item.
    if (turnId && method.startsWith('item/') && method !== 'item/completed' &&
        event.kind === 'notification' && model.items.has(event.itemId)) {
      ++revision;
      return;
    }
    if (!apply(event)) return;
    if (method === 'turn/started') replay();
    if (method === 'turn/completed') {
      if (pending) again = true;
      else sync();
    }
  }

  async function select(thread, force = false) {
    if (disposed || (!force && thread === selected)) return;
    selected = thread;
    clear(thread ? '正在连接本地会话' : '未识别前台本地会话');
    if (!thread) return;
    const generation = epoch;
    lifetime = new AbortController();
    deadline = setTimeout(() => { if (active(generation)) clear('订阅超时'); }, 6000);
    try {
      const source = await connect({ appVersion, selected, signal: lifetime.signal,
        onEvent: event => { if (active(generation)) receive(event); },
        onLost: why => { if (active(generation)) clear(why); } });
      if (!active(generation)) return source.dispose();
      clearTimeout(deadline);
      link = source;
      reason = null;
      sync();
    } catch (error) {
      if (active(generation)) clear(error.message);
    }
  }

  return {
    select, reconnect: () => select(selected, true),
    status: () => ({ source: link ? 'AppServerManager' : 'none', reason, subscriptions: link?.subscriptions ?? 0,
      snapshotReady, snapshotPending: !!pending,
      foreground: Boolean(selected), activeTurn: Boolean(model.turnId), epoch, liveState: visualOf(model, now()) }),
    dispose() {
      if (disposed) return;
      disposed = true;
      selected = null;
      clear('已关闭');
    },
  };
}
