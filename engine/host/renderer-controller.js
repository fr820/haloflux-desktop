// One worker, transferable canvas and message generation per renderer instance.
function createBackgroundRendererController(container, workerSource, rendererId, generationId, onFatal,
    onSend = () => {}, onRadarFps = () => {}) {
  const canvas = document.createElement('canvas');
  canvas.id = 'haloflux-bg-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: '0', pointerEvents: 'none',
  });
  let worker;
  let blobURL;
  let ready = false;
  let contextType = null;
  let retiring = false;
  let disposal;
  let requestId = 0;
  const pending = new Map();

  function revoke() {
    if (blobURL) URL.revokeObjectURL(blobURL);
    blobURL = undefined;
  }

  function settle(key, value, error) {
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve(value);
  }

  function exchange(key, payload, timeout, transfer = []) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(key, null, new Error(rendererId + ' ' + key + ' timeout')), timeout);
      pending.set(key, { resolve, reject, timer });
      try { worker.postMessage({ ...payload, generationId }, transfer); onSend(payload.type); }
      catch (error) { settle(key, null, error); }
    });
  }

  function terminate(reason = new Error('Renderer disposed')) {
    retiring = true;
    ready = false;
    document.removeEventListener('securitypolicyviolation', onPolicyViolation);
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      worker = undefined;
    }
    revoke();
    canvas.remove();
    for (const key of pending.keys()) settle(key, null, reason);
  }

  function fail(error) {
    const notify = !retiring;
    error.contextType ??= contextType;
    terminate(error);
    if (notify) onFatal(error);
  }

  function onPolicyViolation(event) {
    if (event.disposition === 'report' || event.effectiveDirective !== 'worker-src') return;
    if (blobURL && (event.blockedURI === blobURL || ['blob', 'blob:'].includes(event.blockedURI))) {
      fail(new Error('Content-Security-Policy rejected the background Worker (' + event.effectiveDirective + ')'));
    }
  }

  function onMessage({ data }) {
    if (!data || data.generationId !== generationId) return;
    if (retiring) {
      if (data.type === 'DISPOSED') settle('DISPOSED');
      return;
    }
    switch (data.type) {
      case 'READY':
        contextType = data.contextType;
        ready = true;
        revoke();
        settle('READY');
        break;
      case 'STATUS':
        settle(data.requestId, data.stats);
        break;
      case 'RADAR_FPS':
        if (Number.isFinite(data.fps) && data.fps >= 0 && Number.isSafeInteger(data.stream)) onRadarFps(data.fps, data.stream);
        break;
      case 'ERROR': {
        const error = new Error(String(data.message ?? data.error?.message ?? data.error ?? 'Unknown Worker error'));
        error.phase = data.phase ?? 'worker-message';
        error.code = data.code ?? null;
        error.contextType = data.contextType ?? contextType;
        fail(error);
        break;
      }
      default:
        fail(new Error('Unexpected Worker message ' + String(data.type)));
    }
  }

  return {
    rendererId, generationId, get contextType() { return contextType; },
    async start(init) {
      try {
        if (typeof Worker !== 'function') throw new Error('Dedicated Worker unavailable');
        if (typeof canvas.transferControlToOffscreen !== 'function') throw new Error('OffscreenCanvas transfer unavailable');
        // The scan layer and canvas are composited together by the restored Host.
        canvas.style.opacity = init.config.sceneParams ? '1' : String(init.config.opacity);
        container.append(canvas);
        const offscreen = canvas.transferControlToOffscreen();
        blobURL = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
        document.addEventListener('securitypolicyviolation', onPolicyViolation);
        worker = new Worker(blobURL, { name: 'HALOFLUX:' + rendererId });
        worker.onmessage = onMessage;
        worker.onerror = event => { fail(new Error(event.message || 'Background Worker loading or execution failed')); };
        worker.onmessageerror = () => fail(new Error('Background Worker message deserialization failed'));
        await exchange('READY', { ...init, type: 'INIT', rendererId, canvas: offscreen }, 8000, [offscreen]);
      } catch (error) {
        if (!retiring) fail(error);
        throw error;
      }
    },
    send(type, fields) {
      if (!ready || retiring) return;
      try { worker.postMessage({ type, generationId, ...fields }); onSend(type); }
      catch (error) { fail(error); }
    },
    setOpacity(value) { canvas.style.opacity = String(value); },
    async stats() {
      if (!ready || retiring) return {};
      const id = ++requestId;
      try { return await exchange(id, { type: 'STATUS', requestId: id }, 2500); }
      catch (error) {
        if (retiring) return {};
        fail(error);
        throw error;
      }
    },
    dispose() {
      if (disposal) return disposal;
      retiring = true;
      ready = false;
      settle('READY', null, new Error('Renderer installation cancelled'));
      if (!worker) { terminate(); return Promise.resolve(); }
      disposal = exchange('DISPOSED', { type: 'DISPOSE' }, 900)
        .catch(error => console.warn('[HALOFLUX] Forced Worker termination:', error.message))
        .finally(() => terminate());
      return disposal;
    },
  };
}
