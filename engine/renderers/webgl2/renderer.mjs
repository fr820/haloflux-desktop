import { HaloGpuDevice } from './gpu-device.mjs';
import { HaloPaintContext } from './paint-context.mjs';
import { GpuPath } from './path.mjs';
import { radarMaterialAngularRate } from '../radar-scene-build.mjs';

const phase2bWhite = [1, 1, 1, 1];
const phase2bGlyphFont = 'ui-monospace,"Cascadia Mono","SF Mono",Consolas,"Liberation Mono",monospace';
const phase2bGlyphSize = 24;
const phase2bQuerySlots = 16;
const phase2bTrailFrames = 384;

// The trail canvas normally receives one fade quad and up to 900 Runner
// segments. Save batch boundaries as bytes and shape arguments as doubles.
// Any additional operation starts a verbatim suffix, preserving total order.
class TrailFrame {
  constructor() {
    this.ops = new Uint8Array(2 * 901);
    this.data = new Float64Array(16 * 901);
    this.reset();
  }
  reset() {
    this.size = 0;
    this.offset = 0;
    this.target = null;
    this.suffix = null;
    return this;
  }
  push(action) {
    (this.suffix ??= []).push(action);
  }
  start(target, blend) {
    if (this.suffix || this.size === this.ops.length || (this.target && this.target !== target)) return false;
    const op = blend === 'destination-out' ? 1 : blend === 'source-over' ? 2 : 0;
    if (!op) return false;
    this.target = target;
    this.ops[this.size++] = op;
    return true;
  }
  add(cx,cy,ux,uy,vx,vy,hx,hy,kind,x,y,inner,color) {
    if (this.suffix || !this.target || this.size === this.ops.length || this.offset === this.data.length) return false;
    this.ops[this.size++] = 3;
    const t = this.data;
    let i = this.offset;
    t[i++] = cx; t[i++] = cy; t[i++] = ux; t[i++] = uy;
    t[i++] = vx; t[i++] = vy; t[i++] = hx; t[i++] = hy;
    t[i++] = kind; t[i++] = x; t[i++] = y; t[i++] = inner;
    t[i++] = color[0]; t[i++] = color[1]; t[i++] = color[2]; t[i++] = color[3];
    this.offset = i;
    return true;
  }
  replay(device, fallback) {
    const d = this.data;
    const color = [0,0,0,0];
    let i = 0;
    for (let j = 0; j < this.size; j++) {
      const op = this.ops[j];
      if (op !== 3) {
        device.startBatch(this.target, op === 1 ? 'destination-out' : 'source-over');
        continue;
      }
      color[0] = d[i+12]; color[1] = d[i+13]; color[2] = d[i+14]; color[3] = d[i+15];
      device.shape(d[i],d[i+1],d[i+2],d[i+3],d[i+4],d[i+5],d[i+6],d[i+7],
        d[i+8],d[i+9],d[i+10],d[i+11],color,null,null,null);
      i += 16;
    }
    if (this.suffix) for (const command of this.suffix) fallback(command);
  }
}

const radarTurn = 2 * Math.PI;

// Adapt the existing asynchronous timer to preallocated WebGL query names.
// A timed-out or disjoint object must become available before being reused.
export function createPhase2BQueryPool(gl, count = phase2bQuerySlots) {
  const objects = [], free = [], retired = [], ready = new Set();
  let reservations = 0;
  function reserve() {
    if (!gl.getExtension('EXT_disjoint_timer_query_webgl2')) return;
    for (let i = 0; i < count; i++) {
      const query = gl.createQuery();
      if (!query) break;
      objects.push(query);
      free.push(query);
      reservations++;
    }
  }
  function clear(lost) {
    if (!lost) for (const query of objects) gl.deleteQuery(query);
    objects.length = free.length = retired.length = 0;
    ready.clear();
  }
  const adapter = {
    QUERY_RESULT_AVAILABLE: gl.QUERY_RESULT_AVAILABLE,
    QUERY_RESULT: gl.QUERY_RESULT,
    getExtension: name => gl.getExtension(name),
    getParameter: parameter => gl.getParameter(parameter),
    beginQuery: (target, query) => gl.beginQuery(target, query),
    endQuery: target => gl.endQuery(target),
    getQueryParameter(query, parameter) {
      const value = gl.getQueryParameter(query, parameter);
      if (parameter === gl.QUERY_RESULT_AVAILABLE && value) ready.add(query);
      return value;
    },
    createQuery() {
      if (retired.length && gl.getQueryParameter(retired[0], gl.QUERY_RESULT_AVAILABLE)) free.push(retired.shift());
      return free.pop() ?? null;
    },
    deleteQuery(query) {
      if (ready.delete(query)) free.push(query);
      else retired.push(query);
    },
  };
  reserve();
  return { adapter, reserve, clear,
    status: () => ({ preallocated: objects.length, free: free.length, retired: retired.length, reservations }) };
}

export function packPhase2BCards(cards, limit) {
  if (!cards.length) return { width: 1, height: 1, slots: [] };
  const cellSizes = cards.map(({ width, height }) => [Math.ceil(width), Math.ceil(height)]);
  const minimum = 2 + Math.max(...cellSizes.map(([width]) => width));
  if (minimum > limit) throw Error('A HALOFLUX card slot exceeds MAX_TEXTURE_SIZE');
  let best;
  const atlasWidths = new Set([minimum, Math.min(limit, Math.max(1024, minimum)),
    Math.min(limit, Math.max(2048, minimum)), Math.min(limit, Math.max(4096, minimum)), limit]);
  for (const width of atlasWidths) {
    let left = 0, top = 0, rowHeight = 0;
    const slots = [];
    for (const [w, h] of cellSizes) {
      if (left + w + 2 > width) { left = 0; top += rowHeight; rowHeight = 0; }
      slots.push({ name: 'haloflux-card-atlas', left: left + 1, top: top + 1, width: w, height: h });
      left += w + 2;
      rowHeight = Math.max(rowHeight, h + 2);
    }
    const height = top + rowHeight;
    if (height <= limit && (!best || width * height < best.width * best.height)) best = { width, height, slots };
  }
  if (!best) throw Error('The HALOFLUX card atlas exceeds MAX_TEXTURE_SIZE');
  return best;
}

function bootstrapPhase2BGlyphs() {
  const keys = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  const weights = ['400', '500', '600', '700'];
  const cell = 42, width = 840, columns = width / cell;
  const height = Math.ceil(keys.length * weights.length / columns) * cell;
  const source = new OffscreenCanvas(width, height);
  const context = source.getContext('2d');
  context.textBaseline = 'alphabetic';
  context.textAlign = 'left';
  context.fillStyle = '#fff';
  const sets = new Map();
  let index = 0;
  for (const weight of weights) {
    context.font = `${weight} ${phase2bGlyphSize}px ${phase2bGlyphFont}`;
    const reference = context.measureText('Mg');
    const fontAscent = reference.fontBoundingBoxAscent ?? phase2bGlyphSize * 0.8;
    const fontDescent = reference.fontBoundingBoxDescent ?? phase2bGlyphSize * 0.2;
    const glyphs = new Map();
    for (const key of keys) {
      const left = index % columns * cell, top = Math.floor(index++ / columns) * cell;
      const x = left + 7, y = top + 32;
      const measured = context.measureText(key);
      const { width: advance, actualBoundingBoxLeft, actualBoundingBoxRight,
        actualBoundingBoxAscent, actualBoundingBoxDescent } = measured;
      if (key === ' ') { glyphs.set(key, { advance }); continue; }
      const cropLeft = Math.max(left, Math.floor(x - actualBoundingBoxLeft) - 1);
      const cropTop = Math.max(top, Math.floor(y - actualBoundingBoxAscent) - 1);
      const cropRight = Math.min(left + cell, Math.ceil(x + actualBoundingBoxRight) + 1);
      const cropBottom = Math.min(top + cell, Math.ceil(y + actualBoundingBoxDescent) + 1);
      context.fillText(key, x, y);
      glyphs.set(key, { advance, x: cropLeft - x, y: cropTop - y,
        view: { name: 'glyphs', left: cropLeft, top: cropTop, width: cropRight - cropLeft, height: cropBottom - cropTop } });
    }
    sets.set(weight, { glyphs, fontAscent, fontDescent });
  }
  return { width, height, source, sets };
}

function phase2BGpuInfo(gl) {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const limits = {};
  for (const name of ['MAX_TEXTURE_SIZE', 'MAX_VIEWPORT_DIMS', 'MAX_RENDERBUFFER_SIZE', 'MAX_FRAGMENT_UNIFORM_VECTORS']) {
    const value = gl.getParameter(gl[name]);
    limits[name] = ArrayBuffer.isView(value) ? Array.from(value) : value;
  }
  return {
    version: gl.getParameter(gl.VERSION), shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    vendor: gl.getParameter(gl.VENDOR), renderer: gl.getParameter(gl.RENDERER), attributes: gl.getContextAttributes(), limits,
    debugRenderer: debug ? { status: 'AVAILABLE', vendor: gl.getParameter(debug.UNMASKED_VENDOR_WEBGL),
      renderer: gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) } : { status: 'NOT OBSERVABLE', vendor: null, renderer: null },
    extensions: gl.getSupportedExtensions() ?? [],
  };
}

function phase2bFullQuad(surface) { return [0, 0, surface.width, 0, 0, surface.height]; }

export function createPhase2BRenderer({ random = Math.random, onContextRestored = () => {},
  visualFactory, gpuTimerFactory } = {}) {
  let canvas, gl, device, stage, screen, visual, glyphAtlas, info, pool, timer, geometry, visualGeometry, halfTarget;
  let gpuTimingEnabled = false, gpuTimingSampleEvery;
  let slots = [], updated = false, disposed = false, contextLost = false, replaying = false;
  let contextLostCount = 0, contextRestoredCount = 0, submittedFrames = 0, skippedContextLossDraws = 0;
  let glyphMissing = 0, deviceEpoch = 0, blurPasses = 0;
  let useHalfBlur = true;
  let rendererTime = 0;
  let radarVisual, radarWeights, radarPhase = 0, radarBreath = 0;
  let gradientStrength = 1;
  function configureGradient({ gradientStrength: value }) {
    gradientStrength = Number.isFinite(value) ? Math.max(0, Math.min(value, 1)) : 1;
  }
  const radarMotion = new Float32Array(4), radarRing = new Float32Array(4), radarEnergy = new Float32Array(4);
  const screenQuad = [0, 0, 0, 0, 0, 0];
  const sceneEvents = [];
  let trailHead = 0, trailCount = 0, trailEvicted = 0, lastTrailReplayFrames = 0, lastTrailReplayEvicted = 0;
  let activeTrailCommands, spareTrail;
  const trailHistory = new Array(phase2bTrailFrames);
  const surfaceSpecifications = new Map(), staticCommands = new Map(), cardCommands = new Map();
  const fontCache = new Map();
  const workspaces = new Map();

  function reserveTarget(name, width, height) {
    width = Math.max(1, Math.ceil(width));
    height = Math.max(1, Math.ceil(height));
    surfaceSpecifications.set(name, { width, height });
    return device.surface(name, width, height);
  }

  function forgetTarget(name) {
    const target = device.resources.get(name);
    if (!target) return;
    device.flush();
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteTexture(target.texture);
    device.resources.delete(name);
    device.current = undefined;
    surfaceSpecifications.delete(name);
  }

  function attachContext(target) {
    target.x = new HaloPaintContext(device, target, backend);
    return target;
  }

  function reserveBlur(target) {
    const key = `${target.width}x${target.height}`;
    if (!workspaces.has(key)) {
      workspaces.set(key, { horizontal: reserveTarget('blur-h-' + key, target.width, target.height) });
    }
    return workspaces.get(key);
  }

  function makeSurface(name, width, height) {
    if (name === 'blur-half' && halfTarget?.width === width && halfTarget.height === height) return halfTarget;
    const target = attachContext(reserveTarget(name, width, height));
    staticCommands.delete(name);
    // A Canvas rebuilt for new geometry starts blank even if its backing dimensions happen to match.
    device.clear(target);
    if (name === 'trail') {
      trailHistory.fill(undefined); spareTrail = undefined;
      trailHead = trailCount = trailEvicted = 0;
    }
    return target;
  }

  function reserveCards(cards) {
    const atlas = packPhase2BCards(cards, info.limits.MAX_TEXTURE_SIZE);
    const target = reserveTarget('haloflux-card-atlas', atlas.width, atlas.height);
    slots = atlas.slots;
    cardCommands.clear();
    device.clear(target);
  }

  function makeCardSurface(index, width, height) {
    const slot = slots[index];
    if (!slot || slot.width !== Math.ceil(width) || slot.height !== Math.ceil(height)) {
      throw Error('The card slot was not reserved for the exact HALOFLUX geometry: ' + index);
    }
    const target = slot.target ??= attachContext({ ...slot, cardIndex: index });
    target.x.reset?.();
    cardCommands.set(index, { target, actions: [] });
    device.clear(target);
    return target;
  }

  function record(target, action) {
    if (target.cardIndex !== undefined) cardCommands.get(target.cardIndex)?.actions.push(action);
    else if (target.name === 'trail' && activeTrailCommands) activeTrailCommands.push(action);
    else {
      if (!staticCommands.has(target.name)) staticCommands.set(target.name, []);
      staticCommands.get(target.name).push(action);
    }
  }

  function replayable(target) {
    return !replaying && (target.cardIndex !== undefined || target.name === 'trail' && Boolean(activeTrailCommands) ||
      !device.inFrame && target !== stage && target !== screen);
  }

  function blur(source, target, quad, operation, tint, clip, circle, sigma) {
    if (replayable(target)) record(target, ['blur', [source, target, quad, operation, tint, clip, circle, sigma]]);
    const workspace = workspaces.get(`${target.width}x${target.height}`)
      ?? (!device.inFrame ? reserveBlur(target) : null);
    if (!workspace) throw Error(`Blur scratch was not reserved for ${target.name} (${target.width}x${target.height})`);
    const { horizontal } = workspace;
    const sourceResource = device.resources.get(source.name);
    const kernel = device.gaussian(sigma);
    // The Canvas pass samples source into the destination geometry before blur.
    // For the axis-aligned HALOFLUX draws, resampling and the horizontal convolution share a pass.
    const step = source.width / (sourceResource.width * Math.max(1, Math.hypot(quad[2], quad[3])));
    if (quad[0] !== 0 || quad[1] !== 0 || quad[2] < target.width || quad[5] < target.height || quad[3] || quad[4]) device.clear(horizontal);
    device.texture(source, horizontal, quad, 'replace', phase2bWhite, undefined, undefined, 0, { kernel, dx: step, dy: 0 });
    device.texture(horizontal, target, phase2bFullQuad(target), operation, tint, clip, circle, 0,
      { kernel, dx: 0, dy: 1 / horizontal.height });
    if (device.inFrame) blurPasses += 2;
  }

  function text(ctx, value, x, y) {
    const font = ctx.font || `10px ${phase2bGlyphFont}`;
    let parsed = fontCache.get(font);
    if (!parsed) {
      const match = /^(?:(\d+)\s+)?([\d.]+)px/.exec(font);
      const weight = match?.[1] ?? '400';
      parsed = { scale: Number(match?.[2] ?? 10) / phase2bGlyphSize, set: glyphAtlas.sets.get(weight) ?? glyphAtlas.sets.get('400') };
      if (fontCache.size === 128) fontCache.delete(fontCache.keys().next().value);
      fontCache.set(font, parsed);
    }
    const { set, scale } = parsed;
    const run = [];
    let width = 0;
    for (const key of String(value)) {
      let glyph = set.glyphs.get(key);
      if (!glyph) { glyphMissing++; glyph = set.glyphs.get('?'); }
      run.push(glyph);
      width += glyph.advance * scale;
    }
    if (ctx.textAlign === 'center') x -= width / 2;
    else if (ctx.textAlign === 'right' || ctx.textAlign === 'end') x -= width;
    if (ctx.textBaseline === 'top') y += set.fontAscent * scale;
    else if (ctx.textBaseline === 'middle') y += (set.fontAscent - set.fontDescent) * scale / 2;
    else if (ctx.textBaseline === 'bottom') y -= set.fontDescent * scale;
    const [tint] = ctx.paint();
    for (const glyph of run) {
      if (glyph.view) {
        const quad = ctx.quad(x + glyph.x * scale, y + glyph.y * scale, glyph.view.width * scale, glyph.view.height * scale);
        ctx.emit('texture', [glyph.view, ctx.canvas, quad, ctx.globalCompositeOperation, tint, ctx.bounds, ctx.circle, 1]);
      }
      x += glyph.advance * scale;
    }
  }

  const backend = { blur, text, record, replayable,
    trail: () => replaying ? undefined : activeTrailCommands };

  function prepareBlurTargets() {
    if (useHalfBlur) {
      const width = Math.max(1, Math.round(canvas.width / 2));
      const height = Math.max(1, Math.round(canvas.height / 2));
      if (halfTarget?.width !== width || halfTarget.height !== height) {
        halfTarget = attachContext(reserveTarget('blur-half', width, height));
      }
      reserveBlur(halfTarget);
    } else reserveBlur(stage);
    device.gaussian(useHalfBlur ? 3 : 6);
  }

  function resizeTargets() {
    for (const work of workspaces.values()) forgetTarget(work.horizontal.name);
    workspaces.clear();
    Object.assign(stage, reserveTarget('haloflux-stage', canvas.width, canvas.height));
    screen = { name: 'default-framebuffer', width: canvas.width, height: canvas.height, left: 0, top: 0 };
    screenQuad[2] = stage.width;
    screenQuad[5] = stage.height;
    prepareBlurTargets();
  }

  function resize(width, height, dpr) {
    const next = { width, height, dpr, pixelWidth: canvas.width, pixelHeight: canvas.height };
    const changed = !geometry || Object.keys(next).some(key => geometry[key] !== next[key]);
    if (!changed) return;
    geometry = next;
    if (contextLost || gl.isContextLost()) return;
    resizeTargets();
    visual.resize(width, height, dpr);
    visualGeometry = next;
  }

  function onLost(event) {
    event.preventDefault();
    if (disposed || contextLost) return;
    contextLost = true;
    contextLostCount++;
    updated = false;
    timer?.contextLost();
    pool?.clear(true);
    device.contextLost();
  }

  function onRestored() {
    if (disposed || !contextLost) return;
    info = phase2BGpuInfo(gl);
    device.setup();
    deviceEpoch++;
    pool?.reserve();
    timer?.contextRestored();
    for (const [name, size] of surfaceSpecifications) device.surface(name, size.width, size.height);
    device.uploadGlyphs(glyphAtlas.source);
    replaying = true;
    try {
      const replay = ([method, args]) => method === 'blur' ? blur(...args) : device[method](...args);
      for (const actions of staticCommands.values()) for (const command of actions) replay(command);
      for (const { target, actions } of cardCommands.values()) {
        device.clear(target);
        for (const command of actions) replay(command);
      }
      for (let i = 0; i < trailCount; i++) {
        trailHistory[(trailHead + i) % phase2bTrailFrames].replay(device, replay);
      }
      lastTrailReplayFrames = trailCount;
      lastTrailReplayEvicted = trailEvicted;
      device.flush();
    } finally { replaying = false; }
    contextLost = false;
    contextRestoredCount++;
    ensureGpuTiming();
    if (geometry !== visualGeometry) {
      const { width, height, dpr } = geometry;
      geometry = null;
      resize(width, height, dpr);
    } else prepareBlurTargets();
    onContextRestored(canvas);
  }

  function scheduleSceneEffect(delaySeconds, callback) {
    if (!Number.isFinite(delaySeconds) || delaySeconds < 0 || typeof callback !== 'function') {
      throw new TypeError('schedule requires a nonnegative delay in seconds and a callback');
    }
    const due = rendererTime + delaySeconds;
    const next = sceneEvents.findIndex(event => event.due > due);
    sceneEvents.splice(next < 0 ? sceneEvents.length : next, 0, { due, callback });
  }

  function ensureGpuTiming() {
    if (!gpuTimingEnabled || timer || contextLost || gl.isContextLost()) return;
    pool = createPhase2BQueryPool(gl);
    timer = (gpuTimerFactory ?? createWebGL2GpuTimer)(pool.adapter, { sampleEvery: gpuTimingSampleEvery });
  }

  function stopGpuTiming(lost) {
    if (lost) timer?.contextLost();
    timer?.dispose();
    pool?.clear(lost);
    pool = timer = undefined;
  }

  function configureGpuTiming(config) {
    const enabled = config.enableGpuTimerQuery === true;
    const sampleEvery = enabled ? config.rendererOptions?.gpuTimerSampleEvery : undefined;
    if (gpuTimingEnabled === enabled && gpuTimingSampleEvery === sampleEvery) return;
    if (timer || pool) stopGpuTiming(contextLost || gl.isContextLost());
    gpuTimingEnabled = enabled;
    gpuTimingSampleEvery = sampleEvery;
    ensureGpuTiming();
  }

  function gpuTimingStatus() {
    const queryPool = pool?.status() ?? { preallocated: 0, free: 0, retired: 0, reservations: 0 };
    const timing = timer?.status() ?? {
      extension: 'EXT_disjoint_timer_query_webgl2', status: gpuTimingEnabled ? 'CONTEXT LOST' : 'DISABLED',
      supported: null, n: 0, issued: 0, pending: 0, meanMs: null, medianMs: null, p95Ms: null, p99Ms: null,
    };
    return { ...timing, enabled: gpuTimingEnabled, queryPool };
  }

  function init(surface, context, { width, height, dpr, config }) {
    canvas = surface;
    gl = context;
    info = phase2BGpuInfo(gl);
    device = new HaloGpuDevice(gl);
    deviceEpoch++;
    configureGpuTiming(config);
    configureGradient(config);
    useHalfBlur = config.rendererOptions?.blurResolution === 'half';
    glyphAtlas = bootstrapPhase2BGlyphs();
    reserveTarget('glyphs', glyphAtlas.width, glyphAtlas.height);
    device.uploadGlyphs(glyphAtlas.source);
    stage = attachContext({});
    resizeTargets();
    visual = (visualFactory ?? createHaloFluxVisual)(makeSurface, makeCardSurface, reserveCards, random, GpuPath);
    visual.init(stage, stage.x, { width, height, dpr, config, schedule: scheduleSceneEffect });
    geometry = { width, height, dpr, pixelWidth: canvas.width, pixelHeight: canvas.height };
    visualGeometry = geometry;
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
  }

  function update(dt) {
    if (contextLost || gl.isContextLost()) return;
    rendererTime += dt;
    // Match the Phase 1 Worker: additions made by due callbacks wait for the next update.
    let count = 0;
    while (count < sceneEvents.length && sceneEvents[count].due <= rendererTime) count++;
    if (count > 0) for (const event of sceneEvents.splice(0, count)) event.callback();
    if (radarVisual?.[0]) {
      visual.update(dt, radarVisual);
      radarPhase = (radarPhase + dt * radarMaterialAngularRate(radarVisual[3])) % radarTurn;
      radarBreath = (radarBreath + dt * radarTurn * radarVisual[5]) % radarTurn;
    } else {
      visual.update(dt);
    }
    updated = true;
  }

  function renderRadarComposite() {
    visual.writeRadarGeometry(radarRing);
    radarMotion[0] = radarWeights ? 0 : radarVisual[1] - 2 * radarVisual[11];
    radarMotion[1] = radarVisual[2] + radarVisual[4] * (0.5 + 0.5 * Math.sin(radarBreath));
    // Desktop: animate the ruler in visual.update, never displace the finished
    // image. Outward sampling used to stretch the frame edges and bend lines.
    // Preserve legacy signed packets that have no continuous state weights.
    radarMotion[2] = radarWeights ? 0 : radarVisual[6];
    radarMotion[3] = radarPhase;
    radarEnergy[0] = radarVisual[7];
    radarEnergy[1] = radarVisual[8];
    radarEnergy[2] = radarVisual[9];
    radarEnergy[3] = radarVisual[10];
    device.radarComposite(stage, screen, radarMotion, radarRing, radarEnergy, radarWeights, gradientStrength);
  }

  function submit() {
    device.startFrame();
    blurPasses = 0;
    // Scratch is separate from the committed ring until completeFrame succeeds.
    activeTrailCommands = spareTrail ? spareTrail.reset() : new TrailFrame();
    spareTrail = undefined;
    try {
      visual.render();
      if (radarVisual?.[0] && visual.writeRadarGeometry) renderRadarComposite();
      else device.texture(stage, screen, screenQuad, 'replace', phase2bWhite, undefined, undefined, 2);
      device.completeFrame();
      const slot = (trailHead + trailCount) % phase2bTrailFrames;
      spareTrail = trailHistory[slot]?.reset();
      trailHistory[slot] = activeTrailCommands;
      if (trailCount < phase2bTrailFrames) trailCount++;
      else {
        trailHead = (trailHead + 1) % phase2bTrailFrames;
        trailEvicted++;
      }
      submittedFrames++;
    } catch (error) {
      device.inFrame = false;
      throw error;
    } finally { activeTrailCommands = undefined; }
  }

  function render() {
    const sample = updated;
    updated = false;
    if (contextLost || gl.isContextLost()) { skippedContextLossDraws++; return; }
    if (timer) timer.measure(submittedFrames + 1, submit, sample);
    else submit();
  }

  function status() {
    const resources = [...device.resources].map(([name, { width, height }]) => ({ name, width, height, bytes: width * height * 4 }));
    const scene = visual.status();
    return {
      ...scene, webglDrawCount: submittedFrames, submittedDraws: submittedFrames, submittedFrames, skippedContextLossDraws,
      rendererTime, rendererPendingEvents: sceneEvents.length,
      contextLost: contextLost || gl.isContextLost(), contextLostCount, contextRestoredCount, deviceEpoch,
      trailReplay: { capacityFrames: phase2bTrailFrames, retainedFrames: trailCount, evictedFrames: trailEvicted,
        lastRestoredFrames: lastTrailReplayFrames, lastRestoredEvictedFrames: lastTrailReplayEvicted },
      drawingBufferPixels: [gl.drawingBufferWidth, gl.drawingBufferHeight], webgl: info,
      gpuTiming: gpuTimingStatus(), gradientStrength,
      gpuResources: { count: resources.length, textureBytes: resources.reduce((sum, target) => sum + target.bytes, 0), targets: resources },
      gpu: { ...device.stats, lastBlurPasses: blurPasses, cardSlots: slots.length, glyphMissing },
    };
  }

  function setConfig(value) {
    visual.setConfig(value);
    configureGpuTiming(value);
    configureGradient(value);
    const nextHalfBlur = value.rendererOptions?.blurResolution === 'half';
    if (nextHalfBlur !== useHalfBlur) {
      useHalfBlur = nextHalfBlur;
      if (!contextLost && !gl.isContextLost()) prepareBlurTargets();
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    canvas?.removeEventListener('webglcontextlost', onLost);
    canvas?.removeEventListener('webglcontextrestored', onRestored);
    const isLost = gl?.isContextLost();
    stopGpuTiming(isLost);
    visual?.dispose();
    if (!isLost) device?.dispose();
    staticCommands.clear();
    cardCommands.clear();
    surfaceSpecifications.clear();
    workspaces.clear();
    fontCache.clear();
    trailHistory.fill(undefined); spareTrail = undefined;
    sceneEvents.length = 0;
  }

  return { id: 'haloflux-webgl2', contextType: 'webgl2', init, resize,
    setState: value => visual.setState(value), setConfig,
    setRadarVisual(value, weights) { radarVisual = value; radarWeights = weights; },
    resetRadarVisual: () => { radarPhase = radarBreath = 0; visual?.resetRadarRuler?.(); },
    update, render, dispose, status,
  };
}
