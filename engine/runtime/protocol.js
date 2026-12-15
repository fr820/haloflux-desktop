function validBackgroundGeneration(value) {
  return (typeof value === 'string' && value.length > 0) ||
    (Number.isSafeInteger(value) && value >= 0);
}

const backgroundScheduleStates = Object.freeze({
  ACTIVE_120: true,
  DECEL_STOP: false,
  FROZEN_0: true,
  HIDDEN_SLEEP: true,
});

function checkBackgroundCommand(message) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const positive = value => Number.isFinite(value) && value > 0;
  function requireField(condition, field) {
    if (!condition) throw new TypeError('Invalid background message field: ' + field);
  }
  function checkSize() {
    for (const key of ['width', 'height', 'dpr']) requireField(positive(message[key]), key);
    if (message.pixelWidth !== undefined || message.pixelHeight !== undefined) {
      for (const key of ['pixelWidth', 'pixelHeight']) {
        requireField(Number.isSafeInteger(message[key]) && message[key] > 0, key);
      }
    }
    requireField(message.fullscreen === undefined || typeof message.fullscreen === 'boolean', 'fullscreen');
  }
  function checkState() {
    const state = message.state;
    requireField(record(state) && ['idle', 'thinking', 'command'].includes(state.base) &&
      typeof state.done === 'boolean' && Number.isSafeInteger(state.seq) && state.seq >= 0, 'state');
  }
  function checkScheduleState() {
    const next = message.scheduleState;
    requireField(record(next) && Object.hasOwn(backgroundScheduleStates, next.state) &&
      Number.isSafeInteger(next.seq) && next.seq >= 0 &&
      typeof next.reason === 'string' && next.reason.length > 0, 'scheduleState');
  }
  function checkConfig() {
    requireField(record(message.config), 'config');
    const { sceneProfile, sceneParams } = message.config;
    if (sceneProfile !== undefined || sceneParams !== undefined) {
      requireField(typeof sceneProfile === 'string', 'sceneProfile');
      const expected = resolveScenePreset(sceneProfile);
      requireField(record(sceneParams), 'sceneParams');
      // Inspect only owned descriptors, including for cross-realm Worker fixtures.
      const actual = validateSceneParams(Object.create(null, Object.getOwnPropertyDescriptors(sceneParams)));
      for (const key of Object.keys(expected)) {
        requireField(actual[key] === expected[key] && !Object.hasOwn(message.config, key), 'sceneParams.' + key);
      }
    }
    for (const key of ['targetFps', 'idleFps', 'dprCap', 'maxFps', 'fullscreenMaxFps', 'maxDpr']) {
      if (message.config[key] !== undefined) requireField(positive(message.config[key]), 'config.' + key);
    }
  }
  function checkRadar() {
    const radar = message.radar;
    requireField(record(radar) && Number.isSafeInteger(radar.stream) && radar.stream >= 0 &&
      (radar.telemetry === null || typeof isAgentTelemetryOutput === 'function' && isAgentTelemetryOutput(radar.telemetry)) &&
      (radar.targetFpsCap === null || positive(radar.targetFpsCap)) &&
      typeof radar.debugFps === 'boolean', 'radar');
  }
  requireField(record(message) && validBackgroundGeneration(message.generationId), 'generationId');
  switch (message.type) {
    case 'INIT':
      requireField(typeof message.rendererId === 'string' && message.rendererId.length > 0, 'rendererId');
      requireField(message.canvas instanceof OffscreenCanvas, 'canvas');
      requireField(message.active === undefined || typeof message.active === 'boolean', 'active');
      checkConfig();
      checkSize();
      if (message.state !== undefined) checkState();
      if (message.scheduleState !== undefined) checkScheduleState();
      if (message.radar !== undefined) checkRadar();
      break;
    case 'RESIZE': checkSize(); break;
    case 'SET_CONFIG':
      requireField(message.replace === undefined || typeof message.replace === 'boolean', 'replace');
      requireField(message.deferStatic === undefined || typeof message.deferStatic === 'boolean', 'deferStatic');
      checkConfig();
      break;
    case 'SET_STATE': checkState(); break;
    case 'SET_ACTIVE': requireField(typeof message.active === 'boolean', 'active'); break;
    case 'SET_SCHEDULE_STATE': checkScheduleState(); break;
    case 'SET_RADAR': checkRadar(); break;
    case 'CONTEXT_RESTORED': break;
    case 'STATUS': requireField(validBackgroundGeneration(message.requestId), 'requestId'); break;
    case 'DISPOSE': break;
    default: throw new TypeError('Unknown background message: ' + String(message.type));
  }
}
