// Shared by the page's sensor and the controller's independent readback.
export function measureBackground(resolution, {width, height, dpr: devicePixelRatio, fullscreen}) {
  const presets = { '4k': [3840, 2160], '2.5k': [2560, 1440], '1080p': [1920, 1080], off: null };
  if (!Object.hasOwn(presets, resolution) || typeof fullscreen !== 'boolean' ||
      ![width, height, devicePixelRatio].every(x => Number.isFinite(x) && x > 0)) {
    throw new RangeError('Invalid render geometry');
  }
  const limit = presets[resolution];
  const fixedWindowPixels = fullscreen ? null : limit;
  const fullscreenLimit = fullscreen ? limit : null;
  const dpr = Math.min(devicePixelRatio, 2, ...(limit ? [limit[0] / width, limit[1] / height] : []));
  const [pixelWidth, pixelHeight] = fixedWindowPixels ??
    [Math.max(1, Math.floor(width * dpr)), Math.max(1, Math.floor(height * dpr))];
  return { width, height, pixelWidth, pixelHeight, dpr, devicePixelRatio, fullscreen, fixedWindowPixels, fullscreenLimit };
}
