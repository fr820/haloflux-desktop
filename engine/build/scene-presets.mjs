/*
 * HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT), adapted for personal noncommercial use.
 * Required Notice: Copyright (c) 2026 Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT) - https://github.com/Ryder191/haloflux
 * Required Notice: Noncommercial use only. Any commercial use is strictly prohibited. No commercial licenses are offered.
 * PolyForm Noncommercial License 1.0.0. See LICENSE.
 */

// HALOFLUX preset values from upstream 46c8a0a5ccc11e8d815508696d282474fbd70fb2.
// [min, max, step, LAB_MINE, WALLPAPER_MINE when different]
const scenePresetFields = {
  tempo: [0.4, 2.5, 0.05, 2.5, 0.6],
  camera: [0, 1, 1, 1],
  camZoom: [0, 2, 0.05, 1],
  glow: [0, 1.5, 0.05, 1.1],
  scan: [0, 1, 1, 1],
  ringSpeed: [0, 3, 0.05, 3, 0.6],
  ringPause: [0, 3, 0.05, 1.2],
  ringWidth: [0.6, 1.6, 0.02, 1.3],
  rimBright: [0, 2, 0.05, 1.8],
  rimWidth: [0.3, 2.5, 0.05, 1.3],
  dataFlicker: [0, 4, 0.1, 1],
  webBright: [0.1, 3, 0.05, 0.9],
  webPulseBase: [0, 1, 0.02, 0.1],
  webPulseAmp: [0, 1, 0.02, 0.8],
  webSpin: [0, 5, 0.1, 1],
  runnerCount: [0, 900, 1, 788],
  runnerBright: [0, 2, 0.05, 0.5],
  runnerWidth: [0.3, 3, 0.05, 1],
  runnerSpeed: [0.1, 4, 0.05, 0.6],
  runnerVariety: [0, 1, 0.05, 0.4],
  cometPerBeat: [0, 6, 0.1, 2.3],
  cometBurst: [0, 12, 0.5, 9],
  cometTrickle: [0, 6, 0.1, 1.5],
  cometLines: [0.3, 3, 0.05, 1],
  cometWidth: [0.3, 3, 0.05, 1],
  cometBright: [0.1, 2.5, 0.05, 1],
  cometGlow: [0, 3, 0.05, 1.1],
  cometSpeed: [0.3, 3, 0.05, 0.8],
  cometFollow: [0, 1, 1, 1],
  beamBright: [0, 2.5, 0.05, 1.8],
  beamLen: [0.2, 1.8, 0.05, 1.8],
  beamWidth: [0.3, 3, 0.05, 0.7],
  beamBounce: [0, 2, 0.05, 2],
  beamGlow: [0, 6, 0.1, 3.5, 2.6],
  dashBright: [0, 2, 0.05, 1.9],
  hazeCount: [0, 30, 1, 22],
  hazeBright: [0, 3, 0.05, 1.5],
  flyerCount: [0, 3, 0.05, 3],
  flyerBright: [0, 3, 0.05, 3],
  flyerWidth: [0.3, 3, 0.05, 1.4],
  flyerSpeed: [0.2, 3, 0.05, 2.2],
  burstRate: [0, 5, 0.1, 3.5],
  burstSize: [0.2, 3, 0.05, 3],
  burstBright: [0, 2.5, 0.05, 2.5],
  flareRate: [0, 5, 0.1, 3.5],
  flareBright: [0, 2, 0.05, 2],
  rimDensity: [0.3, 3, 0.05, 1.2],
  depthBlur: [0, 5, 0.1, 0],
  depthDim: [0, 1.5, 0.05, 0.1],
  webBlur: [0, 4, 0.1, 0],
  parallax: [0, 1.5, 0.05, 0],
  bokeh: [0, 80, 1, 0],
  bokehBright: [0, 3, 0.05, 0],
  atmos: [0, 3, 0.05, 0],
  ringShadow: [0, 2, 0.05, 0],
  vignette: [0, 1.5, 0.05, 0],
};
for (const field of Object.values(scenePresetFields)) Object.freeze(field);
Object.freeze(scenePresetFields);

export function validateSceneParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(params)) || Reflect.ownKeys(params).length !== 56) {
    throw new TypeError('Expected exactly 56 HALOFLUX scene parameters');
  }
  const checked = {};
  for (const [key, [min, max, step]] of Object.entries(scenePresetFields)) {
    const descriptor = Object.getOwnPropertyDescriptor(params, key);
    if (!descriptor?.enumerable || !Number.isFinite(descriptor.value)) {
      throw new TypeError('Missing or invalid numeric scene parameter: ' + key);
    }
    const value = descriptor.value;
    const units = (value - min) / step;
    if (value < min || value > max || Math.abs(units - Math.round(units)) > 1e-9) {
      throw new RangeError('Scene parameter outside upstream limits or step: ' + key);
    }
    checked[key] = value;
  }
  return Object.freeze(checked);
}

export function resolveScenePreset(name = 'WALLPAPER_MINE') {
  if (name !== 'WALLPAPER_MINE' && name !== 'LAB_MINE') throw new TypeError('Unknown HALOFLUX scene preset');
  const params = {};
  for (const [key, [, , , lab, wallpaper = lab]] of Object.entries(scenePresetFields)) {
    params[key] = name === 'WALLPAPER_MINE' ? wallpaper : lab;
  }
  return validateSceneParams(params);
}
