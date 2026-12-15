(() => {
  'use strict';
  const rates = [60, 75, 90, 120, 144, 165, 240, 360];
  const sampleCount = 24;
  const microsecondsPerSecond = 1_000_000;
  const microhertzPerHertz = 1_000_000;
  const frameCredit = microsecondsPerSecond * microhertzPerHertz;
  const quantizationUs = 102;
  const maxContinuousGapUs = 250_000;
  const calibrationCooldownUs = 250_000;
  const unstableLimitUs = 1_000_000;
  const intervalOverflowBin = 1001;
  const skippedOverflowBin = 64;
  const registry = getRendererRegistry();
  let generationId = null, terminal = false;
  let canvas = null, renderer = null, rendererId = null;
  let acquiredContext = null, acquiredContextType = null;
  let webglLossPending = false, webglLossEpisodes = 0;
  let config = {}, size = null, dpr = 1, targetFps = 120;
  let state = { base: 'idle', seq: -1 };
  const radarMapper = typeof createWorkerVisualMapper === 'function' ? createWorkerVisualMapper() : null;
  let radarStream = -1, radarCap = null, radarDebugFps = false, radarHasTelemetry = false;
  let radarFpsStart = null, radarFpsFrames = 0;
  let currentState = null, scheduleSeq = -1;
  let raf = null, loopGeneration = 0, previousFrame = null;
  let frames = 0, callbacks = 0, firstFrame = null, latestFrame = null;
  let firstDt = null, dt = 0, frameCostMs = 0, totalFrameCostMs = 0;
  let mode = 'sampling', estimatedHz = null, snappedHz = null, medianPeriodMs = null;
  let quotaRate = targetFps * microhertzPerHertz, numerator = 0, denominator = 0;
  let phase = 0, quotaBalance = 0, deferred = false, strictQuota = false;
  let lastCallbackT = null, latestRaf = null, quotaAnchorTimestamp = null, quotaAnchorFrames = 0;
  let sampleLength = 0, evaluatedSamples = 0, resumeSampling = false, coldAnchorPending = false;
  const sampleTimes = new Float64Array(sampleCount + 1);
  const intervals = new Float64Array(sampleCount), sortedIntervals = new Float64Array(sampleCount);
  const residuals = new Float64Array(5);
  let candidateHz = null, candidateWindows = 0, candidateFirstT = null;
  let lastFastHz = null, lastFastStartT = null, lastFastEndT = null, lastFastStartResidual = 0;
  let nominalWindows = 0, unstableSinceT = null, cooldownUntilT = null;
  let observedHz = null, observedSinceT = null;
  let recalibrations = 0, calibrationT = null, calibratedFromHz = null, calibratedSinceT = null;
  let calibrationReason = null, quotaDeferrals = 0, gapCount = 0, discontinuities = 0;
  let invalidTimestamps = 0, skipCount = 0, drawReason = 'phase';
  const callbackIntervals = new Uint32Array(intervalOverflowBin + 1);
  const drawIntervals = new Uint32Array(intervalOverflowBin + 1);
  const skippedSlots = new Uint32Array(skippedOverflowBin + 1);
  const wakeTimestamps = new Float64Array(4), wakeDt = new Float64Array(4);
  const wakeDraws = new Uint8Array(4), wakeReasons = new Array(4);
  let wakeSlotCount = 0;
  let simulationTime = 0;
  let pendingSize = null, staticRedrawCount = 0;
  let messagesReceived = 0, statusRequests = 0, staleMessagesRejected = 0;
  let stateTransitions = 0, duplicateTransitions = 0, disabledTransitions = 0;
  const events = [];
  const pendingStaticReasons = new Set();
  const transitionLog = [], staticRedrawLog = [];

  function send(type, fields = {}) {
    self.postMessage({ type, generationId, ...fields });
  }

  function log(entries, fields) {
    if (entries.length === 64) entries.shift();
    entries.push({ timestamp: performance.now(), ...fields });
  }

  function stopAllLoops() {
    loopGeneration++;
    if (raf !== null) self.cancelAnimationFrame(raf);
    raf = previousFrame = lastCallbackT = null;
    radarFpsStart = null;
    if (mode === 'sampling') resumeSampling = true;
    coldAnchorPending = false;
    resetCadenceBaseline();
    clearSampling();
  }

  function enterActive() {
    applyDeferredResize();
    pendingStaticReasons.clear();
    if (raf !== null) return;
    wakeSlotCount = 0;
    radarMapper?.resetClockBaseline();
    radarFpsStart = null;
    const generation = loopGeneration;
    const animate = timestamp => frame(timestamp, generation, animate);
    raf = self.requestAnimationFrame(animate);
  }

  function enterFrozen() {
    stopAllLoops();
    if (scheduleSeq === -1) return;
    if (frames === 0 && staticRedrawCount === 0) pendingStaticReasons.add('initial-frame');
    renderSingleStaticFrame();
  }

  function enterHidden() {
    stopAllLoops();
  }

  function transitionState(next, reason) {
    if (next === currentState) {
      duplicateTransitions++;
      return;
    }
    const oldState = currentState;
    currentState = next;
    refreshLimit();
    stateTransitions++;
    log(transitionLog, { oldState, newState: next, reason, seq: scheduleSeq });
    switch (next) {
      case 'ACTIVE_120': enterActive(); break;
      case 'FROZEN_0': enterFrozen(); break;
      case 'HIDDEN_SLEEP': enterHidden(); break;
    }
  }

  function setScheduleState(next) {
    if (!backgroundScheduleStates[next.state]) {
      disabledTransitions++;
      return;
    }
    if (next.seq < scheduleSeq || next.seq === scheduleSeq && next.state !== currentState) {
      staleMessagesRejected++;
      return;
    }
    const wasLegacy = scheduleSeq === -1;
    scheduleSeq = next.seq;
    if (wasLegacy) refreshLimit();
    transitionState(next.state, next.reason);
  }

  function setLegacyActive(active, reason) {
    if (scheduleSeq !== -1) {
      staleMessagesRejected++;
      return;
    }
    transitionState(active ? 'ACTIVE_120' : 'FROZEN_0', reason);
  }

  function release() {
    stopAllLoops();
    events.length = 0;
    pendingStaticReasons.clear();
    pendingSize = null;
    try {
      canvas?.removeEventListener?.('contextlost', onContextLost);
      canvas?.removeEventListener?.('webglcontextlost', onWebGLContextLost);
      renderer?.dispose();
    } finally {
      events.length = 0;
      renderer = canvas = size = null;
      acquiredContext = null;
      config = {};
    }
  }

  function fail(error, phase) {
    if (terminal) return;
    terminal = true;
    let message = error instanceof Error ? error.message : String(error);
    try { release(); }
    catch (cleanupError) { message += ' (cleanup: ' + cleanupError.message + ')'; }
    send('ERROR', { phase, message, code: error?.code ?? null, contextType: acquiredContextType });
  }

  function onWebGLContextLost(event) {
    if (!event.isTrusted || terminal || webglLossPending) return;
    webglLossPending = true;
    if (++webglLossEpisodes === 1) return;
    const error = new Error('WebGL context lost again after recovery');
    error.code = 'WEBGL_CONTEXT_REPEATED_LOSS';
    fail(error, 'webglcontextlost');
  }

  function onContextRestored(restoredCanvas) {
    if (terminal || restoredCanvas !== canvas || acquiredContext?.isContextLost()) return;
    webglLossPending = false;
    try { requestStaticRedraw('context-restored'); }
    catch (error) { fail(error, 'CONTEXT_RESTORED'); }
  }

  function schedule(delaySeconds, callback) {
    if (!Number.isFinite(delaySeconds) || delaySeconds < 0 || typeof callback !== 'function') {
      throw new TypeError('schedule requires a nonnegative delay in seconds and a callback');
    }
    const due = simulationTime + delaySeconds;
    const index = events.findIndex(event => event.due > due);
    events.splice(index === -1 ? events.length : index, 0, { due, callback });
  }

  function advance(dt) {
    simulationTime += dt;
    // Take a snapshot so a callback scheduling a zero-delay event cannot spin this frame.
    let count = 0;
    while (count < events.length && events[count].due <= simulationTime) count++;
    for (const event of events.splice(0, count)) event.callback();
    renderer.update(dt);
    renderer.render();
  }

  function refreshLimit() {
    const limit = config.targetFps ?? (size.fullscreen ? config.fullscreenMaxFps : undefined) ??
      config.maxFps ?? 120;
    const base = scheduleSeq === -1 && state.base === 'idle' ? Math.min(limit, config.idleFps ?? limit) : limit;
    const next = Math.min(120, base, currentState === 'ACTIVE_120' ? radarCap ?? 120 : 120);
    if (next === targetFps) return;
    const nextRate = Math.floor(next * microhertzPerHertz);
    if (quotaBalance < 0 && quotaRate !== 0) {
      quotaBalance = Math.floor(quotaBalance * nextRate / quotaRate);
    }
    targetFps = next;
    quotaRate = nextRate;
    resetPhase();
    quotaAnchorTimestamp = latestRaf;
    quotaAnchorFrames = frames;
    refreshRatio();
  }

  function resetPhase() {
    phase = 0;
    quotaBalance = Math.min(quotaBalance, 0);
    deferred = false;
  }

  function resetCadenceBaseline() {
    quotaBalance = skipCount = 0;
    quotaAnchorTimestamp = null;
    quotaAnchorFrames = frames;
    resetPhase();
  }

  function refreshRatio() {
    if (snappedHz === null || quotaRate === 0) {
      numerator = denominator = 0;
      return;
    }
    const hz = snappedHz * microhertzPerHertz;
    const limit = Math.min(quotaRate, hz);
    let divisor = hz, remainder = limit;
    while (remainder !== 0) {
      const next = divisor % remainder;
      divisor = remainder;
      remainder = next;
    }
    numerator = limit / divisor;
    denominator = hz / divisor;
  }

  function setRadar(packet) {
    if (!radarMapper) return;
    if (packet.stream < radarStream ||
        (packet.stream === radarStream && packet.telemetry && packet.telemetry.dispatchSeq < radarMapper.dispatchSeq)) {
      staleMessagesRejected++;
      return;
    }
    if (packet.stream !== radarStream) {
      radarStream = packet.stream;
      radarHasTelemetry = false;
      radarMapper.reset();
      renderer.resetRadarVisual?.();
      radarFpsStart = null;
    }
    if (packet.telemetry && packet.telemetry.dispatchSeq > radarMapper.dispatchSeq) {
      radarHasTelemetry = radarMapper.accept(packet.telemetry);
      if (radarHasTelemetry) renderer.setRadarVisual?.(radarMapper.visual, radarMapper.weights);
    }
    if (radarCap !== packet.targetFpsCap || radarDebugFps !== packet.debugFps) radarFpsStart = null;
    radarCap = packet.targetFpsCap;
    radarDebugFps = typeof RADAR_DEBUG_ENABLED !== 'undefined' && RADAR_DEBUG_ENABLED && packet.debugFps;
    refreshLimit();
  }

  function reportRadarFps(now) {
    if (radarFpsStart === null) {
      radarFpsStart = now;
      radarFpsFrames = 0;
      return;
    }
    radarFpsFrames++;
    if (now - radarFpsStart >= 750) {
      send('RADAR_FPS', { fps: radarFpsFrames * 1000 / (now - radarFpsStart), stream: radarStream });
      radarFpsStart = now;
      radarFpsFrames = 0;
    }
  }

  function setState(next) {
    if (next.seq < state.seq || next.seq === state.seq && (next.base !== state.base || next.done !== state.done)) {
      staleMessagesRejected++;
      return;
    }
    if (next.seq === state.seq) return;
    state = next;
    renderer.setState(next);
    refreshLimit();
  }

  function clearSampling() {
    sampleLength = candidateWindows = nominalWindows = 0;
    observedHz = lastFastHz = null;
    unstableSinceT = null;
  }

  function nearestRate(hz) {
    let nearest = rates[0];
    for (const rate of rates) {
      if (Math.abs(rate - hz) < Math.abs(nearest - hz)) nearest = rate;
    }
    return Math.abs(nearest - hz) <= nearest * 0.035 ? nearest : null;
  }

  function medianResidual(first, hz) {
    for (let i = 0; i < residuals.length; i++) {
      const slot = first + i;
      residuals[i] = (sampleTimes[slot] - sampleTimes[0]) * hz - slot * microsecondsPerSecond;
    }
    residuals.sort();
    return residuals[2];
  }

  function classifyFastClock(hz, consistent, t) {
    if (hz === null || consistent !== sampleCount) {
      lastFastHz = null;
      return false;
    }
    const first = medianResidual(0, hz);
    const last = medianResidual(sampleCount - 4, hz);
    const start = sampleTimes[0];
    const fastWindow = last - first < -quantizationUs * hz;
    const consensus = fastWindow && lastFastHz === hz && lastFastEndT === start &&
      (start - lastFastStartT) * hz - sampleCount * microsecondsPerSecond + last - lastFastStartResidual <
      -2 * quantizationUs * hz;
    lastFastHz = fastWindow ? hz : null;
    lastFastStartT = start;
    lastFastEndT = t;
    lastFastStartResidual = first;
    return consensus;
  }

  function commitCalibration(hz, strict, t, firstT, reason) {
    if (mode === 'sampling') coldAnchorPending = !resumeSampling;
    else recalibrations++;
    calibratedFromHz = snappedHz;
    snappedHz = hz;
    mode = hz === null ? 'timestamp' : 'vsync';
    strictQuota = hz !== null && strict;
    if (calibratedFromHz !== hz) {
      resetPhase();
      refreshRatio();
    }
    calibrationT = t;
    calibratedSinceT = firstT;
    calibrationReason = reason;
    cooldownUntilT = t + calibrationCooldownUs;
    clearSampling();
  }

  function observeClock(t, elapsedUs) {
    // Track the first callback at the new cadence for readback. Only window medians authorize a change.
    if (observedHz === null || Math.abs(elapsedUs * observedHz - microsecondsPerSecond) > 40_000) {
      const hz = nearestRate(microsecondsPerSecond / elapsedUs);
      if (hz !== observedHz || observedSinceT === null) observedSinceT = t;
      observedHz = hz;
    }
    if (sampleLength === 0) sampleTimes[0] = t - elapsedUs;
    intervals[sampleLength] = elapsedUs;
    sampleTimes[++sampleLength] = t;
    if (sampleLength < sampleCount) return;

    evaluatedSamples = sampleLength;
    sampleLength = 0;
    sortedIntervals.set(intervals);
    sortedIntervals.sort();
    const period = (sortedIntervals[11] + sortedIntervals[12]) / 2;
    medianPeriodMs = period / 1000;
    estimatedHz = microsecondsPerSecond / period;
    let consistent = 0;
    for (const interval of intervals) {
      if (Math.abs(interval - period) <= period * 0.09) consistent++;
    }
    const stable = consistent >= 20;
    const hz = stable ? nearestRate(estimatedHz) : null;
    const strictConsensus = classifyFastClock(hz, consistent, t);
    if (mode === 'sampling') {
      commitCalibration(hz, lastFastHz !== null, t, observedHz === hz ? observedSinceT : sampleTimes[1], 'initial');
      return;
    }
    const cooldownElapsed = cooldownUntilT === null || t >= cooldownUntilT;
    if (!stable) {
      candidateWindows = nominalWindows = 0;
      // A partially old window identifies instability but cannot backdate its duration.
      unstableSinceT ??= t;
      if (mode === 'vsync' && cooldownElapsed && t - unstableSinceT >= unstableLimitUs) {
        commitCalibration(null, false, t, unstableSinceT, 'unstable');
      }
      return;
    }

    unstableSinceT = null;
    const outsideBucket = snappedHz === null || Math.abs(period * snappedHz - microsecondsPerSecond) > 50_000;
    if (hz !== snappedHz && outsideBucket) {
      nominalWindows = 0;
      if (candidateWindows === 0 || candidateHz !== hz) {
        candidateHz = hz;
        candidateWindows = 0;
        candidateFirstT = observedHz === hz ? observedSinceT : sampleTimes[1];
      }
      if (++candidateWindows >= 2 && cooldownElapsed) {
        commitCalibration(hz, strictConsensus, t, candidateFirstT, 'cadence-change');
      }
      return;
    }

    candidateWindows = 0;
    if (mode !== 'vsync' || hz !== snappedHz || consistent !== sampleCount) {
      nominalWindows = 0;
      return;
    }
    if (lastFastHz !== null) {
      nominalWindows = 0;
      if (strictConsensus) strictQuota = true;
    } else if (strictQuota && ++nominalWindows >= 2) {
      strictQuota = false;
      nominalWindows = 0;
    }
  }

  function addInterval(histogram, elapsedUs) {
    const bin = elapsedUs > 100_000 ? intervalOverflowBin : Math.floor(elapsedUs / 100);
    histogram[bin]++;
  }

  function acceptTimestamp(now) {
    const t = Math.round(now * 1000);
    if (!Number.isSafeInteger(t) || t === lastCallbackT) {
      invalidTimestamps++;
      drawReason = 'invalid-time';
      return false;
    }
    if (lastCallbackT !== null && t < lastCallbackT) {
      invalidTimestamps++;
      discontinuities++;
      lastCallbackT = t;
      previousFrame = null;
      coldAnchorPending = false;
      cooldownUntilT = null;
      resetCadenceBaseline();
      clearSampling();
      drawReason = 'clock-retreat';
      return false;
    }
    const elapsedUs = lastCallbackT === null ? 0 : t - lastCallbackT;
    lastCallbackT = t;
    latestRaf = now;
    if (elapsedUs > 0 && previousFrame !== null) addInterval(callbackIntervals, elapsedUs);
    if (previousFrame === null) {
      drawReason = 'first-frame';
      return true;
    }
    return shouldRender(now, t, elapsedUs);
  }

  function shouldRender(now, t, elapsedUs) {
    const longGap = elapsedUs > maxContinuousGapUs;
    if (longGap) {
      gapCount++;
      clearSampling();
      resetPhase();
      if (quotaRate > 0) {
        const creditTime = Math.min(elapsedUs, Math.ceil(2 * frameCredit / quotaRate));
        quotaBalance = Math.min(frameCredit, quotaBalance + creditTime * quotaRate);
      }
    } else {
      quotaBalance = Math.min(2 * frameCredit, quotaBalance + elapsedUs * quotaRate);
      observeClock(t, elapsedUs);
    }

    const useSlots = mode === 'vsync' && denominator !== 0;
    const elapsedSinceDraw = now - previousFrame;
    const minPeriod = 1000 / targetFps;
    const tolerance = useSlots && !strictQuota ? quantizationUs * quotaRate : 0;
    if (coldAnchorPending && !longGap) {
      // The first post-sampling draw starts a fresh, explicitly reported quota epoch.
      const earlyMs = useSlots && !strictQuota ? quantizationUs / 1000 : 0;
      drawReason = 'sampling';
      if (elapsedSinceDraw + earlyMs < minPeriod) return false;
      coldAnchorPending = false;
      quotaBalance = 0;
      drawReason = 'calibrated';
      return true;
    }
    if (mode === 'sampling' && !resumeSampling && !longGap) {
      drawReason = 'sampling';
      return false;
    }

    let proposed = longGap || deferred;
    if (!proposed && useSlots) {
      phase += numerator;
      if (phase >= denominator) {
        phase -= denominator;
        proposed = true;
      }
    } else if (!useSlots && elapsedSinceDraw >= minPeriod) proposed = true;
    drawReason = 'phase';
    if (!proposed) return false;

    if (quotaRate !== 0 && quotaBalance + tolerance < frameCredit) {
      if (!deferred) quotaDeferrals++;
      deferred = true;
      drawReason = 'quota-deferred';
      return false;
    }
    if (!useSlots && elapsedSinceDraw < minPeriod) return false;

    drawReason = longGap ? 'long-gap' : deferred ? 'quota-release' : 'scheduled';
    if (deferred) phase = 0;
    deferred = false;
    coldAnchorPending = false;
    if (quotaRate !== 0) quotaBalance = longGap ? 0 : quotaBalance - frameCredit;
    return true;
  }

  let audit = null;
  if (self.name === 'HALOFLUX:haloflux-webgl2') Object.defineProperty(self, '__HALOFLUX_TIMING__', {
    value: Object.freeze({
      begin() {
        if (audit) return false;
        audit = { n:0, data:new Float64Array(4*48000) };
        return true;
      },
      end() {
        if (!audit) return null;
        const source = audit;
        audit = null;
        return { count:source.n, overflow:source.n>48000, data:Array.from(source.data.subarray(0,4*source.n)) };
      },
    }),
  });

  function frame(now, generation, animate) {
    if (audit && audit.n < 48000) {
      const index = audit.n++ * 4;
      audit.data[index] = performance.now();
      audit.data[index+1] = now;
      audit.data[index+2] = radarMapper?.dispatchSeq ?? -1;
      audit.data[index+3] = frames;
    } else if (audit && audit.n === 48000) audit.n++;
    callbacks++;
    if (generation !== loopGeneration || currentState !== 'ACTIVE_120' || terminal) return;
    raf = null;
    try {
      const draw = acceptTimestamp(now);
      const validTime = drawReason !== 'invalid-time' && drawReason !== 'clock-retreat';
      if (validTime && radarHasTelemetry) radarMapper.update(now);
      if (draw) {
        const start = performance.now();
        dt = previousFrame === null ? 0 : Math.min(Math.max(0, (now - previousFrame) / 1000), 0.05);
        if (previousFrame === null) firstDt = dt;
        else {
          addInterval(drawIntervals, Math.round(now * 1000) - Math.round(previousFrame * 1000));
          skippedSlots[Math.min(skipCount, skippedOverflowBin)]++;
        }
        advance(dt);
        frameCostMs = performance.now() - start;
        totalFrameCostMs += frameCostMs;
        frames++;
        if (drawReason === 'first-frame' || drawReason === 'calibrated' || drawReason === 'long-gap') {
          quotaAnchorTimestamp = now;
          quotaAnchorFrames = frames;
        }
        skipCount = 0;
        if (radarDebugFps) reportRadarFps(now);
        firstFrame ??= now;
        latestFrame = previousFrame = now;
      } else if (validTime) skipCount++;
      if (wakeSlotCount < wakeTimestamps.length) {
        wakeTimestamps[wakeSlotCount] = now;
        wakeDraws[wakeSlotCount] = Number(draw);
        wakeDt[wakeSlotCount] = draw ? dt : 0;
        wakeReasons[wakeSlotCount++] = drawReason;
      }
      raf = self.requestAnimationFrame(animate);
    } catch (error) { fail(error, 'frame'); }
  }

  function resize(message) {
    const { width, height, pixelWidth, pixelHeight, fullscreen = false } = message;
    const oldSize = size, oldDpr = dpr;
    size = { width, height, dpr: message.dpr, pixelWidth, pixelHeight, fullscreen };
    dpr = Math.min(size.dpr, config.dprCap ?? 2);
    const pixelsX = pixelWidth ?? Math.max(1, Math.floor(width * dpr));
    const pixelsY = pixelHeight ?? Math.max(1, Math.floor(height * dpr));
    const changed = oldSize?.width !== width || oldSize?.height !== height || oldDpr !== dpr ||
      canvas.width !== pixelsX || canvas.height !== pixelsY;
    if (canvas.width !== pixelsX) canvas.width = pixelsX;
    if (canvas.height !== pixelsY) canvas.height = pixelsY;
    refreshLimit();
    return changed;
  }

  function resizeRenderer(message) {
    const changed = resize(message);
    if (changed || scheduleSeq === -1) renderer.resize(size.width, size.height, dpr);
    return changed;
  }

  function applyDeferredResize() {
    if (!pendingSize) return;
    const deferredSize = pendingSize;
    pendingSize = null;
    if (resizeRenderer(deferredSize)) pendingStaticReasons.add('resize');
  }

  function receiveResize(message) {
    // Resizing the backing surface can clear it. Keep the last frame while hidden.
    if (currentState === 'HIDDEN_SLEEP') {
      pendingSize = message;
      return;
    }
    pendingSize = null;
    if (resizeRenderer(message) && currentState === 'FROZEN_0' && scheduleSeq !== -1) {
      pendingStaticReasons.add('resize');
    }
    renderSingleStaticFrame();
  }

  function renderSingleStaticFrame() {
    if (currentState !== 'FROZEN_0') return;
    applyDeferredResize();
    if (pendingStaticReasons.size === 0) return;
    // Repaint without update() or advancing the simulated effect queue.
    renderer.render();
    dt = 0;
    staticRedrawCount++;
    log(staticRedrawLog, { reasons: [...pendingStaticReasons] });
    pendingStaticReasons.clear();
  }

  function requestStaticRedraw(reason, defer = false) {
    if (scheduleSeq === -1 || currentState === 'ACTIVE_120') return;
    pendingStaticReasons.add(reason);
    if (!defer) renderSingleStaticFrame();
  }

  function setConfig(message) {
    const priorCap = config.dprCap;
    config = message.replace === true ? { ...message.config } : { ...config, ...message.config };
    renderer.setConfig?.(config);
    if (priorCap !== config.dprCap) {
      if (currentState === 'HIDDEN_SLEEP' || currentState === 'FROZEN_0' && message.deferStatic) {
        pendingSize ??= size;
      } else resizeRenderer(size);
    } else refreshLimit();
    requestStaticRedraw('config', message.deferStatic);
  }

  function onContextLost() {
    fail(new Error('The background canvas lost its rendering context'), 'contextlost');
  }

  function stats(includeHistograms = false) {
    const hasRatio = denominator !== 0;
    const scheduleMode = mode === 'vsync' && !hasRatio ? 'timestamp' : mode;
    const quotaMode = hasRatio ? strictQuota ? 'strict' : 'nominal' :
      mode === 'sampling' && !resumeSampling ? 'sampling' : 'timestamp';
    const lastWakeSlots = [];
    for (let index = 0; index < wakeSlotCount; index++) {
      const draw = wakeDraws[index] !== 0;
      lastWakeSlots.push({ slotIndex: index,
        timestamp: Number.isFinite(wakeTimestamps[index]) ? wakeTimestamps[index] : null,
        draw, dt: draw ? wakeDt[index] : null, reason: wakeReasons[index] });
    }
    return {
      ...renderer.status?.(), rendererId, frames, callbacks, firstFrame, latestFrame,
      firstDt, dt, frameCostMs, totalFrameCostMs, running: currentState === 'ACTIVE_120' && raf !== null,
      currentState, scheduleSeq, rafCallbacks: callbacks, drawCount: frames + staticRedrawCount,
      // Rendering has no wall-clock timer. pendingEvents below are simulated effects.
      timerCallbacks: 0, drawingTimerPending: false, rafPending: raf !== null,
      messagesReceived, statusRequests, staleMessagesRejected, duplicateTransitions, disabledTransitions,
      stateTransitions, transitionLog: [...transitionLog], staticRedrawCount, staticRedrawLog: [...staticRedrawLog],
      lastFrameDt: dt,
      radar: radarMapper ? { stream: radarStream, dispatchSeq: radarMapper.dispatchSeq,
        state: radarMapper.state, weights: radarMapper.weights && Array.from(radarMapper.weights),
        lastDt: radarMapper.lastDt, activeVisual: radarMapper.visual[0] !== 0 } : null,
      simulationTime, pendingEvents: events.length,
      cssPixels: [size.width, size.height], pixels: [canvas.width, canvas.height],
      dpr, fullscreen: size.fullscreen, config: { ...config }, fpsLimit: targetFps,
      scheduler: {
        mode: scheduleMode, base: state.base, samples: evaluatedSamples || sampleLength, pendingSamples: sampleLength,
        estimatedHz, snappedHz: hasRatio ? snappedHz : null, step: numerator === 1 ? denominator : null, targetFps,
        effectiveFps: hasRatio ? snappedHz * numerator / denominator : null,
        ratio: hasRatio ? { p: numerator, q: denominator } : null, medianPeriodMs, recalibrations,
        quotaMode, quotaBalance, phase, deferred, quotaDeferrals, lastWakeSlots,
        lastCalibration: calibrationT === null ? null : {
          timestamp: calibrationT / 1000, fromHz: calibratedFromHz, toHz: snappedHz, reason: calibrationReason,
          firstNewRafTimestamp: calibratedSinceT / 1000,
        },
        cadence: {
          latestRaf, timeOrigin: Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : null,
          gapCount, discontinuities, invalidTimestamps, intervalBinMs: 0.1,
          quotaDebtUs: quotaBalance < 0 && quotaRate !== 0 ? -quotaBalance / quotaRate : 0,
          quotaAnchorTimestamp, quotaAnchorFrames,
          ...(includeHistograms ? {
            callbackIntervals: Array.from(callbackIntervals), drawIntervals: Array.from(drawIntervals),
            skippedSlots: Array.from(skippedSlots),
          } : {}),
        },
      },
    };
  }

  async function initialize(message) {
    rendererId = message.rendererId;
    if (!Object.hasOwn(registry, rendererId)) throw new Error('Unknown renderer: ' + rendererId);
    const entry = registry[rendererId];
    if (entry.id !== rendererId || !['2d', 'webgl2'].includes(entry.contextType)) {
      throw new Error('Invalid renderer metadata: ' + rendererId);
    }
    if (typeof self.requestAnimationFrame !== 'function' || typeof self.cancelAnimationFrame !== 'function') {
      throw new Error('Dedicated Worker animation frames are unavailable');
    }
    config = { ...message.config };
    canvas = message.canvas;
    resize(message);
    const context = canvas.getContext(entry.contextType, entry.contextOptions);
    if (!context) throw new Error('Cannot create ' + entry.contextType + ' context for ' + rendererId);
    acquiredContext = context;
    acquiredContextType = entry.contextType;
    if (entry.contextType === 'webgl2') canvas.addEventListener?.('webglcontextlost', onWebGLContextLost);
    renderer = entry.factory({ onContextRestored });
    if (renderer.id !== rendererId || renderer.contextType !== entry.contextType) {
      throw new Error('Renderer metadata does not match registry: ' + rendererId);
    }
    for (const name of ['init', 'resize', 'setState', 'update', 'render', 'dispose']) {
      if (typeof renderer[name] !== 'function') throw new Error('Missing renderer method: ' + name);
    }
    await renderer.init(canvas, context, { width: size.width, height: size.height, dpr, config, schedule });
    if (terminal) return;
    if (radarMapper) renderer.setRadarVisual?.(radarMapper.visual);
    canvas.addEventListener?.('contextlost', onContextLost);
    if (message.state) setState(message.state);
    if (message.radar) setRadar(message.radar);
    if (message.scheduleState && backgroundScheduleStates[message.scheduleState.state]) {
      setScheduleState(message.scheduleState);
    } else if (message.scheduleState) {
      disabledTransitions++;
      setScheduleState({ ...message.scheduleState, state: 'FROZEN_0', reason: 'deceleration-disabled' });
    } else setLegacyActive(message.active ?? true, 'legacy-init');
    send('READY', { rendererId, contextType: entry.contextType, stats: stats() });
  }

  async function receive(message) {
    if (terminal) return;
    if (message?.type === 'STATUS') statusRequests++;
    else messagesReceived++;
    if (generationId !== null && message?.generationId !== generationId) {
      staleMessagesRejected++;
      return;
    }
    try {
      if (generationId === null) {
        if (message?.type !== 'INIT' || !validBackgroundGeneration(message.generationId)) return;
        generationId = message.generationId;
        checkBackgroundCommand(message);
        await initialize(message);
        return;
      }
      checkBackgroundCommand(message);
      switch (message.type) {
        case 'INIT': throw new Error('A Worker can initialize only one canvas');
        case 'RESIZE': receiveResize(message); break;
        case 'SET_CONFIG': setConfig(message); break;
        case 'SET_STATE': setState(message.state); break;
        case 'SET_ACTIVE': setLegacyActive(message.active, 'legacy-active-command'); break;
        case 'SET_SCHEDULE_STATE': setScheduleState(message.scheduleState); break;
        case 'SET_RADAR': setRadar(message.radar); break;
        case 'CONTEXT_RESTORED': requestStaticRedraw('context-restored'); break;
        case 'STATUS': send('STATUS', { requestId: message.requestId, stats: stats(true) }); break;
        case 'DISPOSE':
          release();
          terminal = true;
          send('DISPOSED');
          break;
      }
    } catch (error) { fail(error, message?.type ?? 'protocol'); }
  }

  // Serialize commands across asynchronous plugin initialization.
  let pending = Promise.resolve();
  self.onmessage = event => { pending = pending.then(() => receive(event.data)); };
  self.onmessageerror = () => {
    const error = new Error('Unable to deserialize Host message');
    if (generationId === null) throw error; // Surface an unreadable INIT via the native Worker error event.
    fail(error, 'messageerror');
  };
  self.addEventListener('unhandledrejection', event => { fail(event.reason, 'unhandledrejection'); });
})();
