import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { attachRadarScene } from '../renderers/radar-scene-build.mjs';

const sourceHash = 'bb27a78a0021fdef5dc699c62631c21e9fa056159ce368b95cbee62b0eb592ae';
const gpuSource = name => readFile(new URL('../renderers/webgl2/' + name + '.mjs', import.meta.url), 'utf8').then(code => code.replaceAll('\r\n', '\n'));

export function replaceSceneAnchor(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Scene source anchor missing or ambiguous: ' + before);
  return source.replace(before, () => after);
}

export function portCanvasCalls(source) {
  const rewrites = [
    ['function createHaloFluxRenderer() {',
      'function createHaloFluxVisual(makeSurface, makeCardSurface, reserveCards, random, GpuPath) {'],
    ['const rnd = Math.random;', 'const rnd = random;'],
    ['function mkd(w, h, d) {', 'function mkd(w, h, d, name) {'],
    ['new OffscreenCanvas(Math.max(1, Math.ceil(w * d)), Math.max(1, Math.ceil(h * d)))',
      'makeSurface(name, Math.max(1, Math.ceil(w * d)), Math.max(1, Math.ceil(h * d)))'],
    ["c.x = c.getContext('2d'); c.x.setTransform", 'c.x.setTransform'],
    ['2 * R + 4)));\n    farC =', "2 * R + 4)), 'trail');\n    farC ="],
    ["new OffscreenCanvas(Math.ceil(W * FS), Math.ceil(H * FS));\n    farC.x = farC.getContext('2d');",
      "makeSurface('far', Math.ceil(W * FS), Math.ceil(H * FS));"],
    ["new OffscreenCanvas(Math.ceil(W / GS), Math.ceil(H / GS));\n    glowC.x = glowC.getContext('2d');",
      "makeSurface('glow', Math.ceil(W / GS), Math.ceil(H / GS));\n    if (C.bokeh && !bokehSpr) bokehSpr = mkBokehSprite();"],
    ['webBase = mkd(size, size, d);', "webBase = mkd(size, size, d, 'web-base');"],
    ['[0, 1, 2].map(() => mkd(size, size, d))', "[0, 1, 2].map(i => mkd(size, size, d, 'web-layer-' + i))"],
    ["new OffscreenCanvas(c.width, c.height);\n        orig.getContext('2d').drawImage(c, 0, 0);",
      "makeSurface('web-original-' + i, c.width, c.height);\n        orig.x.drawImage(c, 0, 0);"],
    ['laneC = mkd(W, H, DPR);', "laneC = mkd(W, H, DPR, 'lanes');"],
    ['[new Path2D(), new Path2D(), new Path2D()]', '[new GpuPath(), new GpuPath(), new GpuPath()]'],
    ["new OffscreenCanvas(128, 128);\n    const x = c.getContext('2d'),", "makeSurface('bokeh', 128, 128);\n    const x = c.x,"],
    ['slots.push({ a: a + da / 2, da, hpx, c: null, flash: 0 });',
      'slots.push({ index: slots.length, a: a + da / 2, da, hpx, c: null, flash: 0 });'],
    ['Object.assign(rot, { from: 0, to: 0, t: 1, dur: 1, hold: 0 });',
      'reserveCards(slots.map(slot => ({width: Math.ceil(band * RING_SC), height: Math.ceil((slot.hpx + 2) * RING_SC)})));\n    Object.assign(rot, { from: 0, to: 0, t: 1, dur: 1, hold: 0 });'],
    ["new OffscreenCanvas(Math.ceil(band * RING_SC), Math.ceil((h + 2) * RING_SC));\n    const x = c.getContext('2d');",
      'makeCardSurface(s.index, Math.ceil(band * RING_SC), Math.ceil((h + 2) * RING_SC));\n    const x = c.x;'],
    ["new OffscreenCanvas(width, height).getContext('2d')", "makeSurface('blur-half', width, height).x"],
  ];
  let candidate = source;
  for (const [before, after] of rewrites) candidate = replaceSceneAnchor(candidate, before, after);
  if (/\b(?:OffscreenCanvas|Path2D|getContext)\b/.test(candidate)) throw Error('A native Canvas API remained in the GPU scene');
  return candidate;
}

export function stripModule(source) {
  return source.replace(/^import [\s\S]*? from ['"][^'"]+['"];\r?\n/gm, '')
    .replace(/^export (?=class|function|const)/gm, '');
}

export async function buildWebGL2Renderer(original) {
  if (createHash('sha256').update(original).digest('hex') !== sourceHash) {
    throw Error('The local HALOFLUX scene SHA-256 differs from the audited Canvas scene');
  }
  const files = ['path', 'shaders', 'radar-shader', 'gpu-device', 'paint-context', 'gpu-timer', 'renderer'];
  const modules = await Promise.all(files.map(gpuSource));
  const scene = attachRadarScene(portCanvasCalls(original.replaceAll('\r\n', '\n')), { webgl: true });
  return "const createReleaseWebGL2Renderer = (() => {\n" +
    modules.map(stripModule).join('\n') + '\n' + scene + '\nreturn createPhase2BRenderer;\n})();';
}
