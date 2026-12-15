// This function is serialized into the classic Dedicated Worker experiment bundle.
export function createWebGL2GpuTimer(gl, options = {}) {
  function positiveInteger(value, fallback, upper) {
    return Number.isSafeInteger(value) && value > 0 && value <= upper ? value : fallback;
  }

  const sampleEvery = positiveInteger(options.sampleEvery, 8, 240);
  const maxPending = positiveInteger(options.maxPending, 8, 64);
  const timeoutDraws = positiveInteger(options.timeoutDraws, 120, 7200);
  const sampleCapacity = positiveInteger(options.sampleCapacity, 8192, 32768);
  const frameRing = new Float64Array(sampleCapacity);
  const durationRing = new Float64Array(sampleCapacity);
  const pending = [];
  let extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let epoch = 1, lost = false, disposed = false, start = 0, size = 0;
  const counts = {
    issued: 0, totalValid: 0, unavailablePolls: 0, timedOut: 0,
    disjointEvents: 0, discardedDisjoint: 0, discardedContextLoss: 0,
    invalidResults: 0, skippedAtCapacity: 0, allocationFailures: 0,
  };

  function record(frame, nanoseconds) {
    if (!Number.isSafeInteger(nanoseconds) || nanoseconds <= 0) {
      counts.invalidResults++;
      return;
    }
    const index = (start + size) % sampleCapacity;
    frameRing[index] = frame;
    durationRing[index] = nanoseconds;
    if (size === sampleCapacity) start = (start + 1) % sampleCapacity;
    else size++;
    counts.totalValid++;
  }

  function removePending(canDelete) {
    const count = pending.length;
    if (canDelete) for (const item of pending) gl.deleteQuery(item.query);
    pending.length = 0;
    return count;
  }

  function collect(frame) {
    if (!pending.length) return;
    const { query, frame: issuedAt } = pending[0];
    const ready = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
    if (gl.getParameter(extension.GPU_DISJOINT_EXT)) {
      counts.disjointEvents++;
      counts.discardedDisjoint += removePending(true);
      return;
    }
    if (ready) {
      record(issuedAt, gl.getQueryParameter(query, gl.QUERY_RESULT));
    } else {
      counts.unavailablePolls++;
      if (frame - issuedAt < timeoutDraws) return;
      counts.timedOut++;
    }
    pending.shift();
    gl.deleteQuery(query);
  }

  function measure(frame, draw, sample = true) {
    if (!extension || lost || disposed) return draw();
    // Only an ordinary render call can poll, and only older submitted work is read.
    collect(frame);
    if (!sample || (frame - 1) % sampleEvery !== 0) return draw();
    if (pending.length >= maxPending) {
      counts.skippedAtCapacity++;
      return draw();
    }
    const query = gl.createQuery();
    if (!query) {
      counts.allocationFailures++;
      return draw();
    }
    gl.beginQuery(extension.TIME_ELAPSED_EXT, query);
    counts.issued++;
    try { return draw(); }
    finally {
      gl.endQuery(extension.TIME_ELAPSED_EXT);
      pending.push({ query, frame });
    }
  }

  function contextLost() {
    if (lost || disposed) return;
    lost = true;
    // Query names in a lost context cannot be reused or resolved.
    counts.discardedContextLoss += removePending(false);
  }

  function contextRestored() {
    if (!lost || disposed) return;
    extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    epoch++;
    start = size = 0;
    lost = false;
  }

  function dispose() {
    if (disposed) return;
    removePending(!lost);
    disposed = true;
  }

  function samples() {
    return Array.from({ length: size }, (_, offset) => {
      const index = (start + offset) % sampleCapacity;
      return { frame: frameRing[index], nanoseconds: durationRing[index], epoch };
    });
  }

  function status() {
    const data = Array.from({ length: size }, (_, offset) => durationRing[(start + offset) % sampleCapacity] / 1e6);
    data.sort((a, b) => a - b);
    function percentile(fraction) {
      if (!size) return null;
      const index = fraction * (size - 1);
      const lower = Math.floor(index);
      return data[lower] + (data[Math.ceil(index)] - data[lower]) * (index - lower);
    }
    return {
      extension: 'EXT_disjoint_timer_query_webgl2', supported: Boolean(extension),
      status: lost ? 'CONTEXT LOST' : !extension ? 'NOT OBSERVABLE' : size ? 'MEASURED' : 'NO VALID SAMPLES',
      epoch, n: size, meanMs: size ? data.reduce((sum, value) => sum + value, 0) / size : null,
      medianMs: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
      sampleEvery, maxPending, timeoutDraws, sampleCapacity, pending: pending.length, ...counts,
    };
  }

  return { measure, contextLost, contextRestored, dispose, status, samples };
}
