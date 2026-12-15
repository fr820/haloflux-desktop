// Attribute-only identity. No URL guesses, page text or React internals.
export function readLocalThread(doc = document) {
  const visible = el => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"],[inert]') &&
    getComputedStyle(el).visibility === 'visible';
  // A rail page may be a display:contents parent of the main surface.
  // Require its own visible main and composer, never an unrelated global editor.
  const marker = '[data-rail-home-surface="local-thread"][data-app-shell-active-page="true"]';
  const main = 'main[data-app-shell-main-surface]';
  const candidates = doc.querySelectorAll('#root ' + main + ' ' + marker +
    ',#root [data-app-shell-workspace] ' + marker);
  let page = null;
  for (const candidate of candidates) {
    if (candidate.closest('[aria-hidden="true"],[inert],[hidden]')) continue;
    let surface = candidate;
    if (!candidate.closest(main) && candidate.closest('[data-app-shell-workspace]')) {
      if (getComputedStyle(candidate).visibility !== 'visible' ||
          (!visible(candidate) && getComputedStyle(candidate).display !== 'contents')) continue;
      const children = [...candidate.querySelectorAll(main)].filter(visible);
      if (children.length > 1) return null;
      if (!children.length) continue;
      surface = children[0];
    } else if (!visible(candidate)) continue;
    if (page) return null;
    page = surface;
  }
  if (!page || ![...page.querySelectorAll('[data-codex-composer-root]')].some(visible)) return null;
  const rows = [...doc.querySelectorAll('#root [data-app-action-sidebar-thread-row]' +
    '[data-app-action-sidebar-thread-active="true"]')].filter(visible);
  if (rows.length !== 1 || rows[0].getAttribute('data-app-action-sidebar-thread-host-id') !== 'local') return null;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const id = rows[0].getAttribute('data-app-action-sidebar-thread-id')?.replace(/^local:/, '');
  // New conversations can keep their client-side row key. The same local
  // row exposes the actual server thread ID separately for archive actions.
  const serverId = rows[0].getAttribute('data-sidebar-archive-thread-id');
  if (uuid.test(id)) return !serverId || id === serverId ? id : null;
  const temporary = 'client-new-thread:';
  return id?.startsWith(temporary) && uuid.test(id.slice(temporary.length)) && uuid.test(serverId) ? serverId : null;
}

export function watchLocalThread(callback, signal) {
  const attributes = ['data-app-shell-active-page', 'data-app-action-sidebar-thread-active',
    'data-app-action-sidebar-thread-host-id', 'data-app-action-sidebar-thread-id', 'data-rail-home-surface',
    'data-sidebar-archive-thread-id', 'data-codex-composer-root', 'data-app-shell-main-surface',
    'data-app-action-sidebar-thread-row'];
  const markers = '[data-app-action-sidebar-thread-active="true"],[data-app-shell-active-page="true"],' +
    '[data-codex-composer-root],#app-shell-sidebar';
  const containsMarker = node => node.nodeType === 1 && (node.matches(markers) || node.querySelector(markers));
  const update = () => { if (!signal.aborted) callback(readLocalThread()); };
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes' ? attributes.includes(r.attributeName) || containsMarker(r.target) ||
          r.target.closest(markers) :
          Array.prototype.some.call(r.addedNodes, containsMarker) || Array.prototype.some.call(r.removedNodes, containsMarker)) {
        update();
        break;
      }
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
    attributeFilter: [...attributes, 'aria-hidden', 'inert', 'hidden'] });
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  for (const type of ['focus', 'resize', 'pageshow', 'visibilitychange']) {
    window.addEventListener(type, update, { signal, capture: true });
  }
  update();
}
