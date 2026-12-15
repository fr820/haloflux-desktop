import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { assemble, expectedPixels } from '../engine/index.mjs';
import { desktopSourceProfiles } from '../engine/desktop/native-source.mjs';
import { radarTextureFragment, gradientTextureFragment } from '../engine/renderers/webgl2/radar-shader.mjs';
import { HaloGpuDevice } from '../engine/renderers/webgl2/gpu-device.mjs';

const hash = source => createHash('sha256').update(source).digest('hex');
const latest = desktopSourceProfiles.at(-1);

test('the two compiled shader inputs stay byte-exact and zero uses the separate plain program', () => {
  assert.equal(hash(radarTextureFragment), 'c1a8ec8778f9156ae0e74820da2f09cf843954a39fd663a84a4e53314141ee20');
  assert.equal(hash(gradientTextureFragment), 'dbed4b95f575f4e17f221f522685293de04f0c4a9d5a915d99c0c9e7c21cb7be');
  const programs = [], strengths = [];
  const device = {
    flush() {}, bind() {}, blend() {},
    radarBlit: {program: 'plain', u: {}}, gradientBlit: {program: 'gradient', u: {}},
    resources: new Map([['source', {texture: 1}]]),
    gl: {
      bindVertexArray() {}, bindTexture() {}, uniform2f() {}, uniform4f() {}, uniform4fv() {}, drawArrays() {},
      uniform1f(_, value) { strengths.push(value); }, useProgram(program) { programs.push(program); },
    },
  };
  const surface = {name: 'source', width: 3840, height: 2160};
  for (const k of [1, 1, 0.5, 0, 0, 0.5, 1]) {
    HaloGpuDevice.prototype.radarComposite.call(device, surface, surface, [], [], [], [], k);
  }
  assert.deepEqual(programs, ['gradient', 'plain', 'gradient']);
  assert.deepEqual(strengths, [1, 0.5, 1]);
});

test('both presets retain full beam density, motion and distinct illumination', async () => {
  const wallpaper = await assemble({}, latest);
  const lab = await assemble({sceneProfile: 'LAB_MINE'}, latest);
  assert.equal(wallpaper.worker, lab.worker);
  assert.notEqual(wallpaper.engine, lab.engine);
  for (const {params, config} of [wallpaper, lab]) {
    assert.equal(Object.keys(params).length, 56);
    assert.equal(params.runnerCount, 788);
    assert.equal(params.flyerCount, 3);
    assert.equal(params.beamBright, 1.8);
    assert.equal(params.beamLen, 1.8);
    assert.equal(params.beamWidth, 0.7);
    assert.equal(config.opacity, 0.48);
    assert.equal(config.rendererOptions.blurResolution, 'half');
    assert.equal(config.enableGpuTimerQuery, false);
    assert.equal(config.followCodex, true);
    assert.equal(config.gradientStrength, 1);
  }
  for (const [key, labValue, wallpaperValue] of [
    ['tempo', 2.5, 0.6], ['ringSpeed', 3, 0.6], ['beamGlow', 3.5, 2.6],
  ]) {
    assert.equal(lab.params[key], labValue);
    assert.equal(wallpaper.params[key], wallpaperValue);
  }
});

test('identity covers render, follow and gradient options while the Worker remains reusable', async () => {
  const baseline = await assemble({}, latest);
  const engines = new Set([baseline.engine]);
  assert.equal(baseline.engine, (await assemble({}, latest)).engine);
  for (const change of [
    {strength: 0}, {gradient: false}, {gradient: false, strength: 0.3}, {resolution: '1080p'}, {opacity: 0.2},
    {fps: 120}, {followCodex: false}, {strength: 0.4}, {sceneProfile: 'LAB_MINE'},
  ]) {
    const variant = await assemble(change, latest);
    assert.equal(variant.config.gradientStrength, change.gradient === false ? 0 : change.strength ?? 1);
    assert.equal(variant.worker, baseline.worker);
    assert(!engines.has(variant.engine));
    engines.add(variant.engine);
  }
  for (const profile of desktopSourceProfiles) {
    const variant = await assemble({}, profile);
    assert.equal(variant.appVersion, profile.appVersion);
    assert.equal(variant.worker, baseline.worker);
    if (profile !== latest) assert.notEqual(variant.engine, baseline.engine);
    await assert.rejects(assemble({}, {...profile, bootstrap: '/assets/foreign.js'}), /catalog/);
  }
});

test('fixed window pixels, fullscreen fit and adaptive mode respect aspect ratio and fractional DPR', () => {
  const compute = (resolution, width, height, dpr, fullscreen) =>
    expectedPixels({ resolution }, {width, height, dpr, fullscreen});
  for (const [name, w, h] of [
    ['4k', 3840, 2160], ['2.5k', 2560, 1440], ['2k', 2560, 1440], ['1080p', 1920, 1080],
  ]) {
    assert.deepEqual(compute(name, 709, 613, 1.25, false), [w, h]);
    assert.deepEqual(compute(name, 4096, 1080, 2, true), [w, Math.floor(1080 * (w / 4096))]);
    assert.deepEqual(compute(name, 1080, 2400, 1.5, true), [Math.floor(1080 * (h / 2400)), h]);
    assert.deepEqual(compute(name, 640, 360, 1.25, true), [800, 450]);
  }
  for (const fullscreen of [false, true]) {
    assert.deepEqual(compute('off', 1001, 721, 1.25, fullscreen), [1251, 901]);
    assert.deepEqual(compute('off', 1001, 721, 3, fullscreen), [2002, 1442]);
  }
  assert.throws(() => compute('off', 0, 721, 2, true));
  assert.throws(() => compute('off', 1001, 721, NaN, true));
});

test('unrecognized options are refused before bundling', async () => {
  for (const change of [
    {fps: 90}, {fps: 240}, {fps: '60'}, {resolution: '720p'}, {resolution: '4K'},
    {sceneProfile: 'LAB'}, {strength: -0.2}, {gradient: 1}, {followCodex: 'true'},
    {opacity: Infinity}, {opacity: 1.01}, {sceneParams: {}}, {enableGpuTimerQuery: true},
  ]) await assert.rejects(assemble(change, latest), {code: 'INVALID_SETTINGS'});
});
