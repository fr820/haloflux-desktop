import { attachRestoredScene } from './restored-scene-build.mjs';

function replaceRadarAnchor(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('HALOFLUX Radar scene anchor missing or ambiguous: ' + anchor);
  return source.replace(anchor, () => replacement);
}

const sceneEnd = "  return { id: 'haloflux', contextType: '2d', init, resize, setState, setConfig, update, render, status, dispose };";

export function radarMaterialAngularRate(rulerSpeedDelta) {
  // Up through full STREAMING (1.45x), preserve the existing material clock.
  // TOOL_EXEC moves the ruler at 1.65x. Keep its faster geometry independent
  // of the calibrated 2.116 rad/s texture motion that positions the silver core.
  const t = Math.min(1, Math.max(0, (rulerSpeedDelta - 0.45) / 0.20));
  const materialSpeed = rulerSpeedDelta + (0.38 - rulerSpeedDelta) * t * t * (3 - 2 * t);
  return Math.max(0.05, 0.9 + 3.2 * materialSpeed);
}

// Advance the original scene exactly once. Its mechanical angle controls
// card visibility, cache fills, and random draws as well as the moving ruler.
const radarRuler = `  let radarRulerOffset = 0, radarRulerScale = 1;
  function resetRadarRuler() {
    radarRulerOffset = 0;
    radarRulerScale = 1;
  }
  function updateRadarRuler(dt, motion) {
    const previous = ringRot;
    updateRing(dt);
    if (dt === 0) return;
    const speedDelta = motion?.[3] || 0;
    if (speedDelta !== 0) {
      radarRulerOffset += (ringRot - previous) * speedDelta;
    } else if (radarRulerOffset !== 0) {
      const remaining = normA(radarRulerOffset);
      radarRulerOffset -= remaining * (1 - Math.exp(-dt / 0.28));
      if (Math.abs(remaining) < 1e-7) radarRulerOffset = 0;
    }
    // Only the existing ruler marks move radially. Keep the texture sample,
    // card atlas and the radii of the silver rim at their calibrated values.
    const tension = motion?.[6] || 0;
    const targetScale = 1 + 0.24 * Math.min(0, tension) + 0.50 * Math.max(0, tension - 0.025);
    if (targetScale !== radarRulerScale) {
      const residual = (radarRulerScale - targetScale) * Math.exp(-dt / 0.10);
      radarRulerScale = Math.abs(residual) < 1e-7 ? targetScale : targetScale + residual;
    }
  }
`;

const canvasRadarRim = `    S.globalCompositeOperation = 'lighter';
    if (radarVisual?.[0]) {
      const cool = radarVisual[1];
      const approval = radarVisual[7], burst = radarVisual[8], warn = radarVisual[9], done = radarVisual[10], error = radarVisual[11];
      const wave = 0.5 + 0.5 * Math.sin(radarPhase);
      const breath = radarVisual[4] * (0.5 + 0.5 * Math.sin(radarBreath));
      const sweep = 0.49 * Math.sin(radarPhase);
      const r = RO * (1 + radarVisual[6] * 0.22);
      S.lineWidth = 3.5;
      S.strokeStyle = '#e8ebf2';
      S.globalAlpha = Math.min(1, 0.1 + radarVisual[2] + breath);
      let left = -thV, right = thV, radius = r;
      if (approval > 0.01) {
        S.strokeStyle = '#ffc571';
        S.globalAlpha = 0.14 + approval * (0.36 + breath) + warn * 0.12;
        left = sweep - 0.23; right = sweep + 0.23;
      } else if (error > 0.01) {
        S.strokeStyle = '#ed7167';
        S.globalAlpha = error * (0.48 + 0.18 * Math.sin(radarPhase * 17)) + breath;
        left = -0.42; right = 0.02;
      } else if (warn > 0.01) {
        S.strokeStyle = '#efb76d'; S.globalAlpha = warn * (0.4 + 0.2 * Math.sin(radarPhase * 17));
        left = 0.06; right = 0.42;
      } else if (burst > 0.01) {
        S.strokeStyle = '#c5ebff'; S.globalAlpha = burst * 0.65;
        left = -0.44; right = -0.12; radius += RO * 0.02 * (1 - burst);
      } else if (done > 0.01) {
        S.strokeStyle = '#f3f7ff'; S.globalAlpha = done * 0.4;
        radius += RO * 0.075 * (1 - done);
      } else {
        if (cool < 0) S.strokeStyle = '#bebaff';
        else if (cool > 0 && sceneProfile) {
          // Match the WebGL workingHalo threshold. Both signed palette values
          // and transient amber/coral overrides come from the existing mapper.
          const mix = Math.max(0, Math.min(1, (cool - 0.30) / 0.04));
          const tool = mix * mix * (3 - 2 * mix);
          S.strokeStyle = 'rgb(6,' + Math.round(54 + 201 * tool) + ',' + Math.round(255 - 235 * tool) + ')';
        } else if (cool > 0) S.strokeStyle = '#a8ecfa';
        S.globalAlpha = Math.min(1, S.globalAlpha + Math.abs(cool) * (0.32 + 0.3 * wave));
      }
      S.beginPath(); S.arc(0, 0, radius, left, right); S.stroke();
      S.globalAlpha = 1;
    } else arc(RO, 3.5, 0.1);
    S.globalCompositeOperation = 'source-over';`;

export function attachRadarScene(original, { webgl = false } = {}) {
  let source = radarMaterialAngularRate.toString().replaceAll('\r\n', '\n') + '\n' + original.replaceAll('\r\n', '\n');
  source = attachRestoredScene(source, replaceRadarAnchor);
  source = replaceRadarAnchor(source, '  function updateRing(dt) {', radarRuler + '  function updateRing(dt) {');
  source = replaceRadarAnchor(source, '    const tick = (step, fn) => {', `    const rulerRot = ringRot + radarRulerOffset;
    const tick = (step, fn) => {`);
  source = replaceRadarAnchor(source, '(-thV - 0.05 - ringRot) / step', '(-thV - 0.05 - rulerRot) / step');
  source = replaceRadarAnchor(source, '(thV + 0.05 - ringRot) / step', '(thV + 0.05 - rulerRot) / step');
  source = replaceRadarAnchor(source, 'n * step + ringRot; fn(Math.cos(a), Math.sin(a), n);',
    'n * step + rulerRot; fn(Math.cos(a) * radarRulerScale, Math.sin(a) * radarRulerScale, n);');
  if (webgl) {
    let scene = replaceRadarAnchor(source, '  function update(dt) {', '  function update(dt, motion) {');
    scene = replaceRadarAnchor(scene, '    updateRing(dt);\n    for (let k', '    updateRadarRuler(dt, motion);\n    for (let k');
    return replaceRadarAnchor(scene, sceneEnd, `
  // Coordinates of the existing rim, after the same camera/view transform.
  function writeRadarGeometry(target) {
    target[0] = ((cx - cam.x) * cam.z + W / 2) * scaleX;
    target[1] = ((cy - cam.y) * cam.z + H / 2) * scaleY;
    target[2] = Math.max(1, RO * cam.z * scaleX);
    target[3] = Math.max(1, RO * cam.z * scaleY);
  }

${sceneEnd.replace('render, status', 'render, writeRadarGeometry, resetRadarRuler, status')}`);
  }
  let scene = replaceRadarAnchor(source, '  let particleSpeed = 1;',
    `  let particleSpeed = 1;
  let radarVisual, radarPhase = 0, radarBreath = 0;
  const radarVioletRim = [195, 191, 243], radarIcyRim = [164, 222, 244], radarSilverRim = [218, 224, 241];`);
  scene = replaceRadarAnchor(scene, '    updateRing(dt);\n    for (let k', `    if (radarVisual?.[0]) {
      radarPhase = (radarPhase + dt * radarMaterialAngularRate(radarVisual[3])) % TAU;
      radarBreath = (radarBreath + dt * TAU * radarVisual[5]) % TAU;
    }
    updateRadarRuler(dt, radarVisual);
    for (let k`);
  scene = replaceRadarAnchor(scene,
    "    S.globalCompositeOperation = 'lighter'; arc(RO, 3.5, 0.1); S.globalCompositeOperation = 'source-over';", canvasRadarRim);
  scene = replaceRadarAnchor(scene, '      const [red, green, blue] = rimColor.map(Math.round);', `      const [red, green, blue] = radarVisual?.[0]
        ? (radarVisual[1] < 0 ? radarVioletRim : radarVisual[1] > 0 ? radarIcyRim : radarSilverRim)
        : rimColor.map(Math.round);`);
  return replaceRadarAnchor(scene, sceneEnd, sceneEnd.replace('render, status', `render,
    setRadarVisual: value => { radarVisual = value; },
    resetRadarVisual: () => { radarPhase = radarBreath = 0; resetRadarRuler(); },
    status`));
}
