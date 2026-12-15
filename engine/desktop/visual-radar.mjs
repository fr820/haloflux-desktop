import { watchLocalThread } from './foreground.mjs';
import { createVisualLink } from './visual-link.mjs';
import { AGENT_SEMANTIC_STATES } from '../telemetry/telemetry-protocol.mjs';

// Simulation and the live link share a single renderer dispatch channel.
export function createVisualRadar({ now, onChange, isActive, followCodex = true }, { appVersion, restore },
    { watch = watchLocalThread, connect, win = window, doc = document } = {}) {
  const life = new AbortController();
  const key = '__HALOFLUX_RADAR_DEBUG__';
  const transitions = [];
  let stream = 0, seq = 0, telemetry = null, demo = null, timer, badge, disposed = false;
  let startedApproval, watcher, following;
  const send = (state, impulse, trigger, reset = false) => {
    if (disposed) return;
    if (!reset && telemetry?.state === state && !impulse) return;
    // A stream boundary erases all retained Worker state. Reserve it for a
    // source change or preview exit. Ordinary turn/demo steps retarget in place.
    if (trigger === 'reset' || trigger === 'return') stream++;
    const at = now(), active = isActive();
    if (!active) impulse = null;
    if (state === 'WAITING_APPROVAL' && (reset || telemetry?.state !== state)) startedApproval = at;
    const source = demo ? 'synthetic' : 'protocol';
    telemetry = { sessionId: 'foreground', generationId: String(stream), source,
      eventType: impulse ? 'impulse' : 'state', eventTimestamp: at, receivedAt: at, dispatchSeq: ++seq,
      state, activityLevel: state === 'STREAMING' ? 0.82 : 0, confidence: 1, rateKind: 'none', continuous: true,
      impulse: impulse || 'NONE', approvalElapsedMs: state === 'WAITING_APPROVAL' ? at - startedApproval : 0 };
    if (transitions.length >= 64) transitions.shift();
    transitions.push({ time: Date.now(), mode: demo ? 'simulation' : 'live', state, trigger,
      seq, active });
    onChange({ visual: true });
  };

  function cancel() {
    if (!demo) return;
    clearTimeout(timer);
    demo = null;
    badge?.remove();
    badge = null;
    send(link.status().liveState, null, 'return', true);
  }

  function runDemo() {
    if (disposed || !isActive()) return false;
    cancel();
    demo = [...AGENT_SEMANTIC_STATES];
    badge = doc.createElement('div');
    badge.id = 'haloflux-simulation';
    Object.assign(badge.style, { position: 'fixed', right: '18px', bottom: '16px', zIndex: '2147483647',
      color: '#edf2ff', background: '#121827ed', border: '1px solid #ffffff36', padding: '8px 14px',
      pointerEvents: 'none', font: '13px/1.6 system-ui', borderRadius: '10px' });
    doc.body.append(badge);
    function step() {
      if (!demo?.length || !isActive()) return cancel();
      const state = demo.shift();
      badge.textContent = 'HALOFLUX  ·  模拟预览  /  ' + state + '    ·    Ctrl + Alt + Shift + R 结束';
      send(state, state === 'TOOL_EXEC' ? 'TOOL_BURST' : null, 'demo', true);
      timer = setTimeout(step, state === 'ERROR' ? 4000 : 2500);
    }
    step();
    return true;
  }

  const link = createVisualLink({ appVersion, now, connect, publish(state, impulse, trigger, reset) {
    if (reset && trigger === 'reset' && demo) cancel();
    else if (!demo) send(state, impulse, trigger, reset);
  } });
  function setFollow(value) {
    if (disposed || value === following) return;
    following = value === true;
    watcher?.abort();
    watcher = undefined;
    if (following) {
      watcher = new AbortController();
      watch(link.select, watcher.signal);
      if (!telemetry) send('UNKNOWN', null, 'reset', true);
    } else link.select(null, true);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    life.abort();
    watcher?.abort();
    cancel();
    link.dispose();
    if (win[key] === api) delete win[key];
  }
  const api = Object.freeze({
    desktopMvp: true, restore, runDemo, stopDemo: cancel, reconnect: link.reconnect,
    status: () => ({ ...link.status(), ...(!following && { reason: '真实跟随已关闭 / Following disabled' }), appVersion, following, state: telemetry?.state ?? 'UNKNOWN',
      mode: demo ? 'simulation' : 'live', seq, stream, transitions: transitions.slice() }),
  });
  win[key] = api;
  win.addEventListener('keydown', e => {
    if (!e.repeat && e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      if (demo) cancel();
      else runDemo();
    }
  }, { signal: life.signal });
  win.addEventListener('pagehide', dispose, { once: true, signal: life.signal });
  setFollow(followCodex);
  return {
    get stream() { return stream; }, getSnapshot: () => telemetry, debugOpen: false, dispose,
    setFollow,
  };
}
