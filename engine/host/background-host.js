/* HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT).
 * Copyright (c) 2026 Ryder191. Personal noncommercial adaptation. See LICENSE.
 */
function installBackgroundHost(options) {
  if (options.desktop && window !== window.top) return;
  if (options.desktop && (location.protocol !== 'app:' || location.hostname !== '-' || location.pathname !== '/index.html')) return;

  const handleKey = options.handleKey ?? '__HALOFLUX_BG__';
  const marker = 'data-haloflux-bg';
  const existing = window[handleKey];
  const version = options.engineVersion;
  const initialId = options.rendererId ?? options.config?.rendererId ?? 'haloflux';
  const ids = new Set(options.rendererIds);
  const preset = options.config?.sceneParams && Object.freeze({ ...options.config.sceneParams });
  const defaults = options.config;
  let config = mergeConfig(defaults, options.config);
  if (existing?.engineVersion === version) {
    if (typeof options.nativeBlocked === 'boolean') existing.setNativeBlocked(options.nativeBlocked);
    return existing.applyConfigSnapshot(initialId, config);
  }
  const priorDisposal = existing?.destroy();
  let container, styleNode, styleSheet, sensors, waiting, current, last, disposal;
  let destroyed = false, mounted = false, claiming = false, manualPause = false;
  let nativeBlocked = options.nativeBlocked === true;
  let generation = 0;
  let queue = Promise.resolve();
  let hostMessagesSent = 0, hostStatusRequests = 0, workerRestarts = 0;
  const workerFailures = [];
  const fallbacks = [];
  let fallbackEpoch = 0, pendingFallback, starting;
  let resolveStartup, rejectStartup;
  const startup = new Promise((resolve, reject) => { resolveStartup = resolve; rejectStartup = reject; });
  startup.catch(() => {});

  const radar = options.createRadarHost({
    now: () => performance.now(),
    followCodex: config.followCodex,
    isActive: () => mounted && sensors?.snapshot().active === true,
    onChange() {
      if (!destroyed && sensors?.snapshot().active) refreshWorker();
    },
  });

  function radarFrame(snapshot) {
    if (!snapshot.active) return null;
    return { stream: radar.stream, telemetry: radar.getSnapshot(), targetFpsCap: null, debugFps: false };
  }

  function workerConfig(geometry, id = current?.rendererId ?? initialId) {
    const { unsafeDomOnlyFreeze, ...renderConfig } = config;
    return { ...renderConfig, rendererId: id,
      targetFps: geometry.fullscreen ? config.fullscreenMaxFps : config.maxFps };
  }

  function refreshWorker() {
    if (!mounted || !sensors || !current) return;
    const instance = current;
    const snapshot = sensors.snapshot();
    const { geometry, state, scheduleState } = snapshot;
    const effectiveConfig = workerConfig(geometry);
    const configKey = JSON.stringify(effectiveConfig);
    const sizeKey = JSON.stringify(geometry);
    const sizeChanged = last.size !== sizeKey;
    const scheduleChanged = last.schedule !== scheduleState.seq;
    const sleeping = scheduleState.state !== 'ACTIVE_120';
    const stopFirst = sleeping && last.scheduleState !== 'HIDDEN_SLEEP';
    const send = (type, fields) => {
      if (current === instance) instance.send(type, fields);
    };
    function syncSchedule() {
      send('SET_SCHEDULE_STATE', { scheduleState });
      last.schedule = scheduleState.seq;
      last.scheduleState = scheduleState.state;
    }
    if (scheduleChanged && stopFirst) syncSchedule();
    if (last.state !== state.seq) {
      last.state = state.seq;
      send('SET_STATE', { state });
    }
    if (last.config !== configKey) {
      last.config = configKey;
      send('SET_CONFIG', { config: effectiveConfig, replace: true, deferStatic: sizeChanged });
    }
    if (sizeChanged) {
      last.size = sizeKey;
      send('RESIZE', geometry);
    }
    const packet = radarFrame(snapshot);
    if (packet && (last.radar?.stream !== packet.stream || last.radar.telemetry !== packet.telemetry ||
        last.radar.targetFpsCap !== packet.targetFpsCap || last.radar.debugFps !== packet.debugFps)) {
      last.radar = packet;
      send('SET_RADAR', { radar: packet });
    }
    if (scheduleChanged && !stopFirst) syncSchedule();
  }

  function countMessage(type) {
    if (type === 'STATUS') hostStatusRequests++;
    else hostMessagesSent++;
  }

  function installStyle() {
    if (!options.css) return;
    const inlineAllowed = [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')].every(meta => {
      const rules = meta.content.toLowerCase().split(';').map(rule => rule.trim().split(/\s+/));
      const style = ['style-src-elem', 'style-src', 'default-src'].map(name => rules.find(rule => rule[0] === name)).find(Boolean);
      return !style || style.includes("'unsafe-inline'") && !style.some(part => /^'(?:nonce|sha\d+)-/.test(part));
    });
    if (inlineAllowed) {
      styleNode = document.createElement('style');
      styleNode.id = 'haloflux-bg-style';
      styleNode.textContent = options.css;
      document.head.append(styleNode);
      if (styleNode.sheet) return;
      styleNode.remove();
      styleNode = null;
    }
    styleSheet = new CSSStyleSheet();
    styleSheet.replaceSync(options.css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, styleSheet];
  }

  function validateConfig(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new TypeError('Expected settings');
    for (const [key, value] of Object.entries(values)) {
      let valid = false;
      switch (key) {
        case 'opacity': case 'gradientStrength': valid = Number.isFinite(value) && value >= 0 && value <= 1; break;
        case 'windowedResolution': case 'fullscreenResolution': valid = ['4k','2.5k','1080p','off'].includes(value); break;
        case 'maxFps': case 'fullscreenMaxFps': valid = value === 60 || value === 120; break;
        case 'followCodex': valid = typeof value === 'boolean'; break;
        default: valid = Object.hasOwn(defaults, key) && JSON.stringify(defaults[key]) === JSON.stringify(value);
      }
      if (!valid) throw new TypeError('Unsupported HALOFLUX setting: ' + key);
    }
  }

  function mergeConfig(base, values) {
    validateConfig(values);
    return JSON.parse(JSON.stringify({ ...base, ...values, sceneParams: preset }));
  }

  function applyConfig(values, snapshot = false) {
    config = mergeConfig(snapshot ? defaults : config, values);
    radar?.setFollow?.(config.followCodex);
    if (preset) container.style.opacity = String(config.opacity);
    else current?.setOpacity(config.opacity);
    sensors?.refresh();
    refreshWorker();
  }

  function destroy() {
    if (destroyed) return disposal ?? Promise.resolve();
    destroyed = true;
    mounted = false;
    waiting?.disconnect();
    radar?.dispose();
    sensors?.stop();
    const old = current;
    current = null;
    disposal = old?.dispose() ?? Promise.resolve();
    container?.remove();
    styleNode?.remove();
    if (styleSheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== styleSheet);
    if (window[handleKey] === handle) {
      document.documentElement?.removeAttribute(marker);
      delete window[handleKey];
    }
    rejectStartup(new Error('Background host disposed before startup completed'));
    return disposal;
  }

  function fail(error) {
    if (destroyed) return;
    console.error('[HALOFLUX] Background engine stopped:', error);
    rejectStartup(error);
    destroy();
  }

  function rendererFailed(error, id, failedGeneration) {
    if (destroyed || current?.generationId !== failedGeneration) return;
    const fault = { at: Date.now(), generationId: failedGeneration, rendererId: id,
      phase: error.phase ?? 'worker-controller', code: error.code ?? null, message: error.message,
      contextType: error.contextType ?? null };
    if (workerFailures.length === 32) workerFailures.shift();
    workerFailures.push(fault);
    const duringStart = starting?.generationId === failedGeneration;
    if (duringStart) starting.error = error;
    if (id === "haloflux-webgl2") {
      fallbackEpoch++;
      pendingFallback = { at: fault.at, from: id, to: "haloflux", failedGenerationId: failedGeneration,
        replacementGenerationId: null, phase: fault.phase, code: fault.code, message: fault.message,
        contextType: fault.contextType, status: 'pending' };
      if (fallbacks.length === 32) fallbacks.shift();
      fallbacks.push(pendingFallback);
      if (!duringStart) {
        current = null;
        mounted = false;
        enqueue("haloflux", {}).catch(fail);
      }
      return;
    }
    if (duringStart) return;
    if (!mounted || workerRestarts >= 1 || fallbacks.at(-1)?.replacementGenerationId === failedGeneration) {
      fail(error);
      return;
    }
    console.warn('[HALOFLUX] Restarting background Worker:', error);
    workerRestarts++;
    current = null;
    mounted = false;
    enqueue(id, {}).catch(fail);
  }

  async function replace(id, values, snapshot, selection) {
    if (destroyed) throw new Error('Background host is disposed');
    validateConfig(values);
    if (id === 'canvas2d') id = 'haloflux';
    if (id === 'webgl2') id = 'haloflux-webgl2';
    if (!ids.has(id)) throw new Error('Unknown renderer: ' + id);
    if (pendingFallback || id === "haloflux-webgl2" && (selection.pending || selection.epoch !== fallbackEpoch)) id = "haloflux";
    if (current?.rendererId === id && mounted) {
      applyConfig(values, snapshot);
      return;
    }
    if (current) {
      mounted = false;
      await current.dispose();
      if (destroyed) throw new Error('Renderer switch cancelled');
      current = null;
    }
    try {
      applyConfig(values, snapshot);
      // Starting a new backend is serialized with user selections. A startup fault retries
      // here because enqueuing and waiting on ourselves would deadlock the Host.
      while (true) {
        const fallback = pendingFallback;
        const sensorSnapshot = sensors.snapshot();
        const { geometry, state, active, scheduleState } = sensorSnapshot;
        const effectiveConfig = workerConfig(geometry, id);
        const packet = radarFrame(sensorSnapshot);
        last = { schedule: scheduleState.seq, scheduleState: scheduleState.state, state: state.seq,
          size: JSON.stringify(geometry), config: JSON.stringify(effectiveConfig), radar: packet };
        const rendererGeneration = ++generation;
        const instance = createBackgroundRendererController(container, options.workerSource, id, rendererGeneration,
          error => rendererFailed(error, id, rendererGeneration), countMessage);
        current = instance;
        const attempt = starting = { generationId: rendererGeneration, error: null };
        if (fallback) fallback.replacementGenerationId = rendererGeneration;
        try {
          const init = { ...geometry, state, active, scheduleState, config: effectiveConfig };
          if (packet) init.radar = packet;
          await instance.start(init);
          if (attempt.error) throw attempt.error;
          if (destroyed || current !== instance) throw new Error('Renderer switch cancelled');
        } catch (error) {
          if (fallback) fallback.status = 'failed';
          if (destroyed || id !== "haloflux-webgl2" || pendingFallback?.failedGenerationId !== rendererGeneration) throw error;
          current = null;
          id = "haloflux";
          continue;
        } finally {
          starting = undefined;
        }
        if (fallback) {
          fallback.status = 'ready';
          pendingFallback = undefined;
        }
        if (!document.documentElement.hasAttribute(marker)) document.documentElement.setAttribute(marker, '');
        container.style.visibility = 'visible';
        mounted = true;
        refreshWorker();
        break;
      }
    } catch (error) {
      fail(error);
      throw error;
    }
  }

  function selectionStamp() {
    return { pending: Boolean(pendingFallback), epoch: fallbackEpoch };
  }

  function enqueue(id, values, snapshot = false, selection = selectionStamp()) {
    const result = queue.then(async () => {
      await replace(id, values, snapshot, selection);
      return status();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function status() {
    const observed = current;
    const stats = await (observed?.stats() ?? Promise.resolve({})).catch(error => {
      if (observed === current) throw error;
      return {};
    });
    if (observed !== current) return status();
    const { geometry, focused } = sensors?.snapshot() ?? {};
    return {
      ...stats, diagnostics: stats, engineVersion: version, rendererId: mounted ? observed?.rendererId : null, generationId: observed?.generationId,
      hostDiagnostics: { ...sensors?.diagnostics(), hostMessagesSent, hostStatusRequests, workerRestarts,
        workerFailures: [...workerFailures], fallbacks: fallbacks.map(entry => ({ ...entry })),
        radarTickPending: false, radarWakePending: false },
      mounted, contextType: mounted ? observed?.contextType : null, canvas: document.querySelectorAll('#haloflux-bg-canvas').length,
      styles: Number(Boolean(styleNode?.isConnected || styleSheet && document.adoptedStyleSheets.includes(styleSheet))),
      styleNodes: document.querySelectorAll('#haloflux-bg-style').length,
      sheetType: styleSheet ? 'adoptedStyleSheets' : styleNode ? 'style' : null,
      running: stats.running ?? false, focused, nativeBlocked, visibility: document.visibilityState,
      frames: stats.frames ?? 0, firstFrame: stats.firstFrame ?? null, latestFrame: stats.latestFrame ?? null,
      cssPixels: geometry && [geometry.width, geometry.height], pixels: stats.pixels ?? null,
      renderScale: geometry && [geometry.pixelWidth / geometry.width, geometry.pixelHeight / geometry.height],
      fullscreen: geometry?.fullscreen, fullscreenLimit: geometry?.fullscreenLimit, fixedWindowPixels: geometry?.fixedWindowPixels,
      devicePixelRatio: window.devicePixelRatio, dpr: geometry?.dpr, config: { ...config },
      fpsLimit: stats.fpsLimit ?? (geometry && workerConfig(geometry).targetFps),
    };
  }

  async function mount() {
    if (destroyed || claiming || !document.head || !document.body) return;
    if (options.desktop && (document.documentElement?.dataset.codexWindowType !== 'electron' ||
      !document.querySelector('#root [data-app-shell-frame] [data-app-shell-workspace]'))) return;
    claiming = true;
    waiting.disconnect();
    try {
      await priorDisposal;
      if (destroyed) return;
      container = document.createElement('div');
      container.id = 'haloflux-bg-host';
      if (preset?.scan === 1) container.setAttribute('data-haloflux-scan', '1');
      container.setAttribute('aria-hidden', 'true');
      Object.assign(container.style, {
        position: 'fixed', inset: '0', zIndex: '0', pointerEvents: 'none', visibility: 'hidden',
      });
      document.body.prepend(container);
      installStyle();
      sensors = createBackgroundSensors(container, () => config, refreshWorker, nativeBlocked);
      sensors.pause(manualPause);
      resolveStartup(await enqueue(initialId, {}));
    } catch (error) { fail(error); }
  }

  const handle = {
    engineVersion: version,
    setNativeBlocked(value) {
      if (typeof value !== 'boolean') throw new TypeError('Expected a boolean native window state');
      if (destroyed || value === nativeBlocked) return;
      nativeBlocked = value;
      sensors?.setNativeBlocked(value);
    },
    pause() { manualPause = true; sensors?.pause(true); },
    resume() { manualPause = false; sensors?.pause(false); },
    setConfig(values) { applyConfig(values); },
    switchRenderer(id, values = {}) {
      // Capture the request epoch now, even if startup or replacement defers its execution.
      const selection = selectionStamp();
      return startup.then(() => enqueue(id, values, false, selection));
    },
    applyConfigSnapshot(id, values = {}) {
      const selection = selectionStamp();
      return startup.then(() => enqueue(id, values, true, selection));
    },
    status, destroy,
  };
  window[handleKey] = handle;
  waiting = new MutationObserver(mount);
  waiting.observe(document, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-codex-window-type', 'data-app-shell-frame', 'data-app-shell-workspace'] });
  mount();
  return startup;
}
