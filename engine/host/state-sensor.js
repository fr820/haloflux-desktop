// HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT). See LICENSE.
// Only visibility, accessibility, layout and explicit pause affect scheduling.
// No conversation text or DOM heuristics are involved in activity detection.
function createBackgroundSensors(container, getConfig, onChange, initiallyBlocked = false) {
  const controller = new AbortController();
  const listen = { signal: controller.signal };
  const forcedColors = matchMedia('(forced-colors: active)');
  const transitions = [];
  let scheduleState, geometry, freezeCause = null, dprQuery, timer;
  let pageHidden = false, manualPause = false, nativeBlocked = initiallyBlocked;
  let stateTransitions = 0;
  // Neutral input to the underlying scene. All color events use the native link.
  const state = { base: 'idle', done: false, seq: 0 };
  function measure() {
    const rect = container.getBoundingClientRect();
    const fullscreen = Boolean(document.fullscreenElement) ||
      Math.abs(window.outerWidth - screen.width) <= 2 && Math.abs(window.outerHeight - screen.height) <= 2;
    const config = getConfig();
    return measureBackground(fullscreen ? config.fullscreenResolution : config.windowedResolution, {
      width: Math.max(1, rect.width), height: Math.max(1, rect.height), dpr: window.devicePixelRatio || 1, fullscreen,
    });
  }

  function refresh(reason = 'config') {
    if (listen.signal.aborted) return;
    clearTimeout(timer);
    timer = undefined;
    const hidden = nativeBlocked || pageHidden || document.visibilityState === 'hidden' || document.hidden === true;
    container.hidden = forcedColors.matches;
    if (!geometry || !hidden) geometry = measure();
    const blocked = manualPause || forcedColors.matches || geometry.width < 32 || geometry.height < 32;
    freezeCause = !hidden && blocked ? 'blocked' : null;
    // ACTIVE_120 is the historical scheduler enum. fpsLimit is the actual selected draw cap.
    const next = hidden ? 'HIDDEN_SLEEP' : blocked ? 'FROZEN_0' : 'ACTIVE_120';
    if (scheduleState?.state !== next) {
      const from = scheduleState?.state ?? null;
      scheduleState = { state: next, seq: ++stateTransitions, reason };
      if (transitions.length === 128) transitions.shift();
      transitions.push({ at: Date.now(), monotonicMs: performance.now(), from, to: next, seq: stateTransitions, reason });
    }
    onChange();
  }

  function resize() {
    if (listen.signal.aborted || timer !== undefined) return;
    timer = setTimeout(() => refresh('resize'), 80);
  }
  function watchDpr() {
    dprQuery?.removeEventListener('change', watchDpr);
    dprQuery = matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    dprQuery.addEventListener('change', watchDpr, { once: true, ...listen });
    if (geometry) resize();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  watchDpr();
  window.addEventListener('resize', resize, listen);
  window.addEventListener('focus', resize, listen);
  window.visualViewport?.addEventListener('resize', resize, listen);
  screen.orientation?.addEventListener('change', resize, listen);
  document.addEventListener('fullscreenchange', resize, listen);
  window.addEventListener('pagehide', () => { pageHidden = true; refresh('pagehide'); }, listen);
  window.addEventListener('pageshow', () => { pageHidden = false; refresh('pageshow'); }, listen);
  document.addEventListener('visibilitychange', () => refresh('visibilitychange'), listen);
  forcedColors.addEventListener('change', () => refresh('forced-colors'), listen);
  refresh('initialize');
  return {
    snapshot: () => ({ geometry, state, scheduleState, active: scheduleState.state === 'ACTIVE_120',
      focused: document.hasFocus(), nativeBlocked, freezeCause }),
    diagnostics: () => ({ currentState: scheduleState.state, transitionLog: [...transitions],
      stateTransitions, freezeCause, resizeTimerPending: timer !== undefined }),
    refresh,
    pause(value) { if (value !== manualPause) { manualPause = value; refresh(value ? 'pause' : 'resume'); } },
    setNativeBlocked(value) { if (value !== nativeBlocked) { nativeBlocked = value; refresh('native-visibility'); } },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      observer.disconnect();
      controller.abort();
      dprQuery?.removeEventListener('change', watchDpr);
    },
  };
}
