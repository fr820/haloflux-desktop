const defaults = Object.freeze({
  resolution: '4k', fps: 120, sceneProfile: 'WALLPAPER_MINE', opacity: 0.48,
  gradient: true, strength: 1, followCodex: true,
});
function check(valid) {
  if (!valid) throw Object.assign(Error('Invalid setting'), {code: 'INVALID_SETTINGS'});
}
export function normalize(input = {}) {
  check(input && typeof input === 'object' && !Array.isArray(input));
  check(Object.keys(input).every(k => Object.hasOwn(defaults, k)));
  const options = { ...defaults, ...input };
  if (options.resolution === '2k') options.resolution = '2.5k';
  check(['4k','2.5k','1080p','off'].includes(options.resolution));
  check([60,120].includes(options.fps));
  check(['WALLPAPER_MINE','LAB_MINE'].includes(options.sceneProfile));
  for (const key of ['opacity','strength']) check(Number.isFinite(options[key]) && options[key]>=0 && options[key]<=1);
  for (const key of ['gradient','followCodex']) check(typeof options[key] === 'boolean');
  return options;
}
