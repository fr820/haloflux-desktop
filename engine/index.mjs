// HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT). See LICENSE.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { normalize } from '../settings.mjs';
import { buildWebGL2Renderer, stripModule } from './build/webgl2.mjs';
import { resolveScenePreset } from './build/scene-presets.mjs';
import { attachRadarScene } from './renderers/radar-scene-build.mjs';
import { desktopSourceProfiles } from './desktop/native-source.mjs';
import { measureBackground } from './host/geometry.mjs';

const sha = source => createHash('sha256').update(source).digest('hex');
const read = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');

export function expectedPixels(settings, viewport) {
  const { pixelWidth, pixelHeight } = measureBackground(normalize(settings).resolution, viewport);
  return [pixelWidth, pixelHeight];
}

// Both presets and both color modes share a Worker. The validated options travel
// with INIT and must be checked against the live Host and Worker readbacks.
export async function buildWorkerBundle() {
  const [registry, protocol, cpuScene, runtime, packets, mapper, presets] = await Promise.all([
    'runtime/renderer-registry.js', 'runtime/protocol.js', 'renderers/haloflux.js', 'runtime/worker.js',
    'telemetry/telemetry-protocol.mjs', 'telemetry/worker-visual-mapper.mjs', 'build/scene-presets.mjs',
  ].map(read));
  const webgl = await buildWebGL2Renderer(cpuScene);
  const workerSource = [
    "'use strict';", 'const RADAR_DEBUG_ENABLED = false;', registry, stripModule(presets), protocol,
    stripModule(packets), stripModule(mapper), attachRadarScene(cpuScene), webgl, runtime,
    '//# sourceURL=haloflux-worker-bundle.js',
  ].join('\n');
  new Script(workerSource);
  return { workerSource, registry };
}

export async function assemble(settings, profile) {
  const options = normalize(settings);
  const { resolution, fps, opacity, sceneProfile, gradient, strength, followCodex } = options;
  const { appVersion } = profile;
  const known = desktopSourceProfiles.find(p => p.appVersion === appVersion);
  if (known) assert.deepEqual(profile, known, 'Profile disagrees with the catalog');
  const params = resolveScenePreset(sceneProfile);
  const config = {
    opacity, sceneProfile, maxFps: fps, maxDpr: 2, followCodex,
    windowedResolution: resolution, fullscreenResolution: resolution, fullscreenMaxFps: fps,
    rendererOptions: { blurResolution: 'half' }, enableGpuTimerQuery: false, dprCap: 2,
    gradientStrength: gradient ? strength : 0, sceneParams: params, unsafeDomOnlyFreeze: false,
  };
  const { workerSource, registry } = await buildWorkerBundle();
  // Materialize exactly the profile selected by the external compatibility check.
  const native = await read('desktop/native-source.mjs');
  assert.equal(native.split('export const connectVisualSource =').length, 2);
  const nativeAdapter = native.slice(native.indexOf('export const connectVisualSource ='));
  const modules = await Promise.all([
    'telemetry/telemetry-protocol.mjs', 'desktop/foreground.mjs', 'desktop/visual-state.mjs',
    'desktop/visual-link.mjs', 'desktop/visual-radar.mjs', 'host/geometry.mjs',
    'host/state-sensor.js', 'host/renderer-controller.js', 'host/background-host.js',
  ].map(read));
  const css = await read('theme-overlay.css');
  const desktop = JSON.stringify({ appVersion, restore: 'release' });
  const script = [
    "'use strict';", registry, 'const desktopSourceProfiles = ' + JSON.stringify([profile]) + ';',
    ...[nativeAdapter, ...modules].map(stripModule),
  ].join('\n');
  const engine = sha([script, workerSource, css, desktop, JSON.stringify(config), JSON.stringify(options)].join('\0'));
  const injection = { config, css, desktop: true, workerSource, engineVersion: engine, rendererId: 'haloflux-webgl2' };
  const source = `(() => {
    ${script}
    return installBackgroundHost({... ${JSON.stringify(injection)}, rendererIds:Object.keys(getRendererRegistry()),
      createRadarHost: args => createVisualRadar(args, ${desktop}),
    });
  })()
//# sourceURL=haloflux-bg-injected.js`;
  new Script(source);
  assert(!source.includes('__HALOFLUX_TEST__') && source.includes(JSON.stringify(workerSource)));
  return { source, engine, worker: sha(workerSource), config, params, appVersion };
}
