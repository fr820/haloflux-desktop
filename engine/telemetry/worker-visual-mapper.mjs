import { getApprovalStage, isAgentTelemetryOutput } from './telemetry-protocol.mjs';

// Uniform layout, shared by the WebGL2 and Canvas 2D paths:
// [enabled, cool tint, luminance, ruler speed delta, breath, breath Hz, radial tension, amber scan,
//  tool burst, tool warn, turn done, error tremor]. Every zero is neutral.
const radarThinking = Object.freeze([-0.24, 0.01, -0.32, 0.09, 0.30, -0.035, 0, 0]);
const radarTool = Object.freeze([0.34, 0.04, 0.65, 0.075, 2.1, 0.025, 0, 0]);
const radarStreaming = Object.freeze([0.18, 0.03, 0.12, 0.045, 0.72, 0.03, 0, 0]);
const radarApproval = Object.freeze([0, 0.015, -0.2, 0.105, 0.55, 0.012, 0.78, 0]);
const radarApprovalPace = Object.freeze([1, 0.60, 0.35]);
const radarError = Object.freeze([0, -0.025, 0.04, 0.032, 3.6, 0.02, 0, 0.65]);
const radarNeutral = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0]);
const radarProfiles = Object.freeze({
  IDLE: radarNeutral,
  THINKING: radarThinking,
  TOOL_EXEC: radarTool,
  STREAMING: radarStreaming,
  WAITING_APPROVAL: radarApproval,
  ERROR: radarError,
  UNKNOWN: radarNeutral,
});
const radarTuningSlots = Object.freeze([1, 2, 3, 4, 5, 6, 7, 11]);
const radarMinDelta = 1e-5;
const radarBurstDuration = 1.08;
const radarWarnDuration = 0.96;
const radarDoneDuration = 1.32;

/** @param {number} previous @param {number} target @param {number} alpha */
function dampRadarParameter(previous, target, alpha) {
  const result = previous + (target - previous) * alpha;
  return Math.abs(target - result) < radarMinDelta ? target : result;
}

/**
 * Dedicated Worker visual state. Advance only during active rendering.
 * update always returns the same twelve floats in the same storage.
 */
export function createWorkerVisualMapper() {
  const visual = new Float32Array(12);
  const targets = new Float32Array(12);
  // Interpolate state contributions directly. A signed scalar can pass
  // through the streaming-blue interval on its way from purple to green.
  const weights = new Float32Array(4), weightTargets = new Float32Array(4);
  let continuous = false, state = null;
  let dispatchSeq = -1;
  /** @type {number | null} */
  let previousTime = null;
  let lastDt = 0;
  let settling = false;
  let burstAge = Infinity;
  let warnAge = Infinity;
  let doneAge = Infinity;

  function refreshGate() {
    visual[0] = visual[1] || visual[2] || visual[3] || visual[4] || visual[5] ||
      visual[6] || visual[7] || visual[8] || visual[9] || visual[10] || visual[11] ||
      weights[0] || weights[1] || weights[2] || weights[3] ? 1 : 0;
  }

  function clearPulses() {
    burstAge = warnAge = doneAge = Infinity;
    visual.fill(0, 8, 11);
  }

  function resetClockBaseline() {
    previousTime = null;
    lastDt = 0;
  }

  function reset() {
    targets.fill(0);
    visual.fill(0);
    weights.fill(0);
    weightTargets.fill(0);
    continuous = false;
    state = null;
    settling = false;
    dispatchSeq = -1;
    clearPulses();
    resetClockBaseline();
  }

  /** @param {unknown} packet */
  function accept(packet) {
    if (!isAgentTelemetryOutput(packet) || packet.dispatchSeq <= dispatchSeq) return false;
    dispatchSeq = packet.dispatchSeq;
    state = packet.state;
    continuous = packet.continuous === true;
    if (!continuous) weights.fill(0);

    if (packet.state === 'IDLE' && !continuous) {
      // Idle is the uncolored scene, with any still-running pulse layered over it.
      targets.fill(0);
      visual.fill(0, 1, 8);
      visual[11] = 0;
      settling = false;
    } else {
      const profile = radarProfiles[packet.state];
      const trust = packet.state === 'WAITING_APPROVAL' ? 1 : Math.max(0, (packet.confidence - 0.25) / 0.75);
      const blend = trust * trust * (3 - 2 * trust);
      if (continuous) {
        weightTargets[0] = state === 'THINKING' ? blend : 0;
        weightTargets[1] = state === 'TOOL_EXEC' ? blend : 0;
        weightTargets[2] = state === 'STREAMING' ? blend : 0;
        weightTargets[3] = state === 'ERROR' ? blend : 0;
      }
      for (let i = 0; i < radarTuningSlots.length; i++) targets[radarTuningSlots[i]] = profile[i] * blend;

      if (packet.state === 'STREAMING') {
        const strength = packet.activityLevel * blend;
        targets[1] += 0.12 * strength;
        targets[2] += 0.06 * strength;
        targets[3] += 0.33 * strength;
        targets[4] += 0.035 * strength;
        targets[5] += 1.05 * strength;
        targets[6] += 0.016 * strength;
      } else if (packet.state === 'WAITING_APPROVAL') {
        const pace = radarApprovalPace[getApprovalStage(packet.approvalElapsedMs)];
        // The existing scan runs at 0.9 + 3.2 * speedDelta radians/s.
        // Its stage-zero rate is 0.26 radians/s; scale that rate, not its phase.
        targets[3] = (0.26 * pace - 0.9) / 3.2;
        targets[5] *= pace;
      }
      settling = continuous;
      for (let i = 0; i < radarTuningSlots.length; i++) {
        const slot = radarTuningSlots[i];
        if (visual[slot] !== targets[slot]) {
          settling = true;
          break;
        }
      }
    }

    if (packet.eventType === 'session_reset') {
      clearPulses();
    } else if (packet.impulse === 'TOOL_BURST') {
      burstAge = 0;
      if (!continuous) visual[8] = 1;
    } else if (packet.impulse === 'TOOL_WARN') {
      warnAge = 0;
      if (!continuous) visual[9] = 1;
    } else if (packet.impulse === 'TURN_DONE') {
      doneAge = 0;
      if (!continuous) visual[10] = 1;
    }
    refreshGate();
    return true;
  }

  /** @param {number} dt */
  function advanceTuning(dt) {
    const color = 1 - Math.exp(-dt / 0.34);
    const motion = 1 - Math.exp(-dt / 0.28);
    const rhythm = 1 - Math.exp(-dt / 0.42);
    const alert = 1 - Math.exp(-dt / 0.15);
    visual[1] = dampRadarParameter(visual[1], targets[1], color);
    visual[2] = dampRadarParameter(visual[2], targets[2], color);
    visual[3] = dampRadarParameter(visual[3], targets[3], motion);
    visual[4] = dampRadarParameter(visual[4], targets[4], rhythm);
    visual[5] = dampRadarParameter(visual[5], targets[5], rhythm);
    visual[6] = dampRadarParameter(visual[6], targets[6], motion);
    visual[7] = dampRadarParameter(visual[7], targets[7], alert);
    visual[11] = dampRadarParameter(visual[11], targets[11], alert);
    settling = false;
    if (continuous) {
      const tint = 1 - Math.exp(-dt / 0.20);
      for (let i = 0; i < weights.length; i++) {
        weights[i] = dampRadarParameter(weights[i], weightTargets[i], tint);
        if (weights[i] !== weightTargets[i]) settling = true;
      }
    }
    for (let i = 0; i < radarTuningSlots.length; i++) {
      const slot = radarTuningSlots[i];
      if (visual[slot] !== targets[slot]) {
        settling = true;
        break;
      }
    }
  }

  /** @param {number} slot @param {number} dt @param {number} age @param {number} duration */
  function advancePulse(slot, dt, age, duration) {
    if (age >= duration) return age;
    const elapsed = Math.min(age + dt, duration);
    const remaining = 1 - elapsed / duration;
    const envelope = remaining * remaining;
    if (continuous && elapsed < 0.08) {
      visual[slot] += (envelope - visual[slot]) * dt / (0.08 - age);
    } else visual[slot] = envelope;
    return elapsed;
  }

  /** @param {number} timestampMs */
  function update(timestampMs) {
    if (!Number.isFinite(timestampMs)) {
      lastDt = 0;
      return visual;
    }
    const rawDt = previousTime === null ? 0 : (timestampMs - previousTime) / 1000;
    if (previousTime === null || timestampMs > previousTime) previousTime = timestampMs;
    lastDt = Math.min(Math.max(rawDt, 0), 0.1);
    if (lastDt === 0 || !settling && burstAge >= radarBurstDuration &&
        warnAge >= radarWarnDuration && doneAge >= radarDoneDuration) return visual;

    if (settling) advanceTuning(lastDt);
    burstAge = advancePulse(8, lastDt, burstAge, radarBurstDuration);
    warnAge = advancePulse(9, lastDt, warnAge, radarWarnDuration);
    doneAge = advancePulse(10, lastDt, doneAge, radarDoneDuration);
    refreshGate();
    return visual;
  }

  return { visual, accept, update, resetClockBaseline, reset,
    get weights() { return continuous ? weights : null; }, get state() { return state; },
    get lastDt() { return lastDt; }, get dispatchSeq() { return dispatchSeq; } };
}
