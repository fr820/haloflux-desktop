export const AGENT_SEMANTIC_STATES = Object.freeze(/** @type {const} */ ([
  'IDLE', 'THINKING', 'TOOL_EXEC', 'STREAMING', 'WAITING_APPROVAL', 'ERROR', 'UNKNOWN',
]));
export const TELEMETRY_IMPULSES = Object.freeze(/** @type {const} */ ([
  'NONE', 'TOOL_BURST', 'TOOL_WARN', 'TURN_DONE',
]));
export const TELEMETRY_SOURCES = Object.freeze(/** @type {const} */ (['protocol', 'synthetic']));
export const TELEMETRY_EVENT_TYPES = Object.freeze(/** @type {const} */ ([
  'state', 'heartbeat', 'impulse', 'approval_resolved', 'session_reset',
]));
export const APPROVAL_OUTCOMES = Object.freeze(/** @type {const} */ (['approved', 'rejected', 'cancelled']));
export const RATE_KINDS = Object.freeze(/** @type {const} */ (['token', 'chunk', 'event', 'none']));

/** @param {unknown} approvalElapsedMs @returns {0 | 1 | 2 | null} */
export function getApprovalStage(approvalElapsedMs) {
  if (typeof approvalElapsedMs !== 'number' || !Number.isFinite(approvalElapsedMs) || approvalElapsedMs < 0) return null;
  if (approvalElapsedMs >= 120_000) return 2;
  if (approvalElapsedMs >= 30_000) return 1;
  return 0;
}

/** @typedef {(typeof AGENT_SEMANTIC_STATES)[number]} AgentSemanticState */
/** @typedef {(typeof TELEMETRY_IMPULSES)[number]} TelemetryImpulse */
/** @typedef {(typeof TELEMETRY_SOURCES)[number]} TelemetrySource */
/** @typedef {(typeof TELEMETRY_EVENT_TYPES)[number]} TelemetryEventType */
/** @typedef {(typeof APPROVAL_OUTCOMES)[number]} ApprovalOutcome */
/** @typedef {(typeof RATE_KINDS)[number]} RateKind */
/** @typedef {{ toolName?: string }} TelemetryMeta */

/**
 * @typedef {object} AgentTelemetryEnvelope
 * @property {string} sessionId
 * @property {string} generationId
 * @property {TelemetrySource} source
 * @property {TelemetryEventType} eventType
 * @property {number} eventTimestamp - Probe occurrence time in ms, scoped to its source and generation.
 * @property {number} receivedAt - Receipt time in ms on the Host monotonic clock used by tick.
 * @property {TelemetryMeta} [meta]
 */

/**
 * @typedef {AgentTelemetryEnvelope & {
 *   dispatchSeq: number,
 *   state: AgentSemanticState,
 *   confidence: number,
 *   activityLevel: number,
 *   rateKind: RateKind,
 *   impulse: TelemetryImpulse,
 *   approvalElapsedMs: number,
 *   lastApprovalOutcome?: ApprovalOutcome,
 * }} AgentTelemetryOutput
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value @param {readonly string[]} choices */
function isOneOf(value, choices) {
  return typeof value === 'string' && choices.includes(value);
}

/** @param {unknown} value */
function isSequence(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** @param {unknown} value */
function isUnitNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** @param {Record<string, unknown>} packet */
function invalidEnvelopeField(packet) {
  for (const key of ['sessionId', 'generationId']) {
    const id = packet[key];
    if (typeof id !== 'string' || id.trim().length === 0) return key;
  }
  if (!isOneOf(packet.source, TELEMETRY_SOURCES)) return 'source';
  if (!isOneOf(packet.eventType, TELEMETRY_EVENT_TYPES)) return 'eventType';
  for (const key of ['eventTimestamp', 'receivedAt']) {
    if (!Number.isFinite(packet[key])) return key;
  }
  if (packet.meta !== undefined) {
    if (!isRecord(packet.meta)) return 'meta';
    if (packet.meta.toolName !== undefined && typeof packet.meta.toolName !== 'string') return 'meta.toolName';
  }
  return null;
}

/** @param {unknown} packet @returns {packet is AgentTelemetryOutput} */
export function isAgentTelemetryOutput(packet) {
  return isRecord(packet) && invalidEnvelopeField(packet) === null &&
    isSequence(packet.dispatchSeq) && isOneOf(packet.state, AGENT_SEMANTIC_STATES) &&
    (packet.continuous === undefined || typeof packet.continuous === 'boolean') &&
    isUnitNumber(packet.confidence) && isUnitNumber(packet.activityLevel) &&
    isOneOf(packet.rateKind, RATE_KINDS) && isOneOf(packet.impulse, TELEMETRY_IMPULSES) &&
    typeof packet.approvalElapsedMs === 'number' && Number.isFinite(packet.approvalElapsedMs) &&
    packet.approvalElapsedMs >= 0 && (packet.state === 'WAITING_APPROVAL' || packet.approvalElapsedMs === 0) &&
    (packet.lastApprovalOutcome === undefined || isOneOf(packet.lastApprovalOutcome, APPROVAL_OUTCOMES));
}
