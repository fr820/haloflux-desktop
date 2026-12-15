// Apply after the Canvas source and Canvas-to-WebGL port have passed their
// integrity checks. Both backends use the very same scene and preset binding.
// The native Radar path operates on a separate material/ruler vector.
export function attachRestoredScene(source, replace) {
  const bind = (before, after) => { source = replace(source, before, after); };
  bind('  const C = {', `  let sceneProfile = null, sceneDraws = 0;
  const sceneActivity = { arcBundles: 0, convergingBundles: 0, burstPackets: 0, burstStreaks: 0, flares: 0 };
  const webCurveCounts = [0, 0, 0, 0];
  let nodeMarkers = 0, dottedChains = 0, lanes = 0;
  let C = {`);
  bind('    setConfig(config);\n    Object.assign(C, { tempo: CONFIG.tempo, ringSpeed: CONFIG.ringSpeed, glow: CONFIG.glow });',
    `    // The validated preset replaces the entire low-density table before
    // any RNG draws, caches or geometry. Keep the original path for control runs.
    if (config.sceneParams) {
      sceneProfile = config.sceneProfile;
      C = Object.freeze({ ...config.sceneParams });
    }
    setConfig(config);
    if (!sceneProfile) Object.assign(C, { tempo: CONFIG.tempo, ringSpeed: CONFIG.ringSpeed, glow: CONFIG.glow });`);
  bind('    for (const [key, [min, max]] of Object.entries(LIMITS)) {',
    `    if (sceneProfile && ((values.sceneProfile !== undefined && values.sceneProfile !== sceneProfile) ||
        (values.sceneParams !== undefined && (!values.sceneParams ||
          Object.keys(values.sceneParams).length !== Object.keys(C).length ||
          Object.keys(C).some(key => C[key] !== values.sceneParams[key]))))) {
      throw new TypeError('A different HALOFLUX scene preset requires a new installation');
    }
    if (!sceneProfile) for (const [key, [min, max]] of Object.entries(LIMITS)) {`);
  bind('    const profile = activityProfiles[activity()] ?? neutral;',
    `    if (sceneProfile) return;
    const profile = activityProfiles[activity()] ?? neutral;`);

  // The upstream web and trail use the same DPR (up to 1.5). Only the legacy
  // control used an additional 2400-pixel edge cap on both internal buffers.
  const cap = 'Math.min(DPR, 1.5, 2400 / (2 * R + 4))';
  if (source.split(cap).length !== 3) throw Error('Expected exactly two HALOFLUX buffer caps');
  source = source.replaceAll(cap, '(sceneProfile ? Math.min(DPR, 1.5) : ' + cap + ')');

  // Count at the existing emit sites. Never consume random numbers for
  // diagnostics, nor run a second simulation to approximate the draw state.
  bind('    curves = [];', `    curves = [];
    webCurveCounts.fill(0);
    nodeMarkers = dottedChains = lanes = 0;`);
  bind('      const x = layer < 0 ? b : webLayers[layer].x;',
    `      webCurveCounts[layer + 1]++;
      const x = layer < 0 ? b : webLayers[layer].x;`);
  bind('    for (let i = 0; i < 70; i++) {', '    for (let i = 0; i < 70; i++) {\n      nodeMarkers++;');
  bind('      const rad = R * rr(0.45, 0.85),', '      dottedChains++;\n      const rad = R * rr(0.45, 0.85),');
  bind('    for (let i = 0; i < 700; i++) {', '    for (let i = 0; i < 700; i++) {\n      lanes++;');
  bind('    comets.push({ lines, life:', `    if (lines[0].arc) sceneActivity.arcBundles++;
    else sceneActivity.convergingBundles++;
    comets.push({ lines, life:`);
  bind('    flares.push({ a:', '    sceneActivity.flares++;\n    flares.push({ a:');
  bind('    for (let i = 0; i < n; i++) {\n      flyers.push({',
    '    sceneActivity.burstPackets++; sceneActivity.burstStreaks += n;\n    for (let i = 0; i < n; i++) {\n      flyers.push({');
  bind('    drawStage(frameDt);', '    drawStage(frameDt);\n    sceneDraws++;');
  bind('  function status() {\n    return {', `  function status() {
    const runnerModes = [0, 0, 0];
    for (const r of runners) runnerModes[r.mode]++;
    let bursts = 0;
    for (const f of flyers) if (f.burst) bursts++;
    return {
      sceneProfile, sceneParams: { ...C }, sceneDraws,
      sceneCamera: { x: cam.x, y: cam.y, z: cam.z, shot: shotI, phase: camPhase },
      sceneActivity: { ...sceneActivity, beats: beatN },
      sceneGeometry: {
        version: geometryVersion, curves: curves.length, webLayers: webLayers.length,
        webCurves: [...webCurveCounts], nodeMarkers, dottedChains, lanes, runners: runners.length, runnerModes,
        strands: strandLayers.map(layer => layer.wedges.reduce((sum, w) => sum + w.n, 0)),
        flyers: flyers.length - bursts, bursts, comets: comets.length, hazes: hazes.length,
        flares: flares.length, cards: slots.length, bokeh: bokehs.length,
        webPixels: webBase?.width, trailPixels: trailC?.width, innerRadius: R, outerRadius: RO,
      },`);
  return source;
}
