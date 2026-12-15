// HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT). See LICENSE.
const $ = id => document.getElementById(id);
const ticket = location.hash.slice(1);
// Keep the one-use window URL out of screenshots and browser history.
if (ticket) history.replaceState(null, '', location.pathname);
const copy = [...document.querySelectorAll('[data-en]')].map(node => [node, node.textContent]);
const states = {
  IDLE: ['空闲', 'Idle', '#dedfe4'],
  THINKING: ['思考', 'Thinking', '#bf97ff'],
  TOOL_EXEC: ['工具', 'Tools', '#60d997'],
  STREAMING: ['输出', 'Streaming', '#66a7ff'],
  WAITING_APPROVAL: ['待审批', 'Approval', '#ffcc69'],
  ERROR: ['错误', 'Error', '#ff8285'],
  UNKNOWN: ['未知', 'Unknown', '#898f9c'],
};
let en = false, busy = false, closed = false;
let defaults, saved, live, lastMessage, frame, sample, pollTimer, editTimer, cycleTimer;
let state = 'THINKING', cycling = false, generation = 0;
let preview = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'stopped' : 'loading';
const t = (zh, english) => en ? english : zh;
const label = code => states[code]?.[Number(en)] ?? code;
const format = number => Number.isFinite(number) ? number.toFixed(1) : '—';

function send(path, payload, keepalive = false) {
  return fetch(path, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', keepalive,
    headers: { 'Content-Type': 'application/json', 'X-Session': ticket },
    body: JSON.stringify(payload),
  });
}

const read = () => ({
  resolution: $('resolution').value, fps: Number(document.querySelector('input[name="fps"]:checked').value),
  sceneProfile: $('sceneProfile').value, opacity: $('opacity').valueAsNumber,
  gradient: $('gradient').checked, strength: $('strength').valueAsNumber, followCodex: $('followCodex').checked,
});

function fill(settings) {
  for (const key of ['resolution', 'sceneProfile', 'opacity', 'strength']) $(key).value = settings[key];
  for (const key of ['gradient', 'followCodex']) $(key).checked = settings[key];
  for (const radio of document.getElementsByName('fps')) radio.checked = Number(radio.value) === settings.fps;
  controls();
}

function controls() {
  const draft = read();
  const locked = busy || !saved || closed;
  const dirty = saved && Object.keys(draft).some(k => saved[k] !== draft[k]);
  $('alpha').value = Math.round(draft.opacity * 100) + '%';
  $('intensity').value = Math.round(draft.strength * 100) + '%';
  $('strength').disabled = !draft.gradient;
  $('options').disabled = locked;
  for (const id of ['startDebug', 'activate', 'doctor', 'disable', 'rollback', 'uninstall', 'reset']) $(id).disabled = locked;
  $('save').disabled = $('cancel').disabled = locked || !dirty;
  $('toggle').disabled = !saved || closed;
  $('cycle').disabled = $('zoom').disabled = preview !== 'playing';
  for (const button of $('states').children) {
    button.disabled = preview !== 'playing';
    button.setAttribute('aria-pressed', String(button.dataset.state === state && preview === 'playing'));
  }
  function playback(id, running, on, off) {
    const button = $(id);
    button.querySelector('use').setAttribute('href', running ? '#stop' : '#start');
    button.querySelector('span').textContent = running ? on : off;
  }
  playback('toggle', ['playing', 'loading'].includes(preview), t('取消预览', 'Stop preview'), t('开始预览', 'Preview'));
  playback('cycle', cycling, t('停止轮播', 'Stop cycle'), t('轮播', 'Play all'));
  $('placeholder').textContent = ({
    playing: '', stopped: t('预览已关闭', 'Preview off'), loading: t('正在准备渲染…', 'Preparing renderer…'),
    failed: t('预览不可用。请检查浏览器硬件加速和本地服务后重试。', 'Preview unavailable. Check graphics acceleration and the local service, then retry.'),
  })[preview];
}

function connection() {
  $('connected').textContent = live?.connected ? t('已连接', 'Connected') :
    live ? t('未连接', 'Offline') : t('未诊断', 'Unchecked');
  $('connection').classList.toggle('active', !!live?.connected);
  $('clientState').textContent = [
    $('version').textContent,
    [live?.store && 'Store ' + live.store, live?.internal && 'App ' + live.internal].filter(Boolean).join('  /  '),
    [live?.compatibility, live?.detail].filter(Boolean).join(' · '),
    [$('connected').textContent, live?.state && label(live.state), live?.reason,
      live?.fallback && t('渲染回退 ', 'Renderer fallback ') + live.fallback].filter(Boolean).join(' · '),
    live?.blockers?.filter(code => code !== live.reason).join(' · '),
    [live?.buffer?.join(' × '), live?.targetFps && t('目标 ', 'Target ') + live.targetFps + ' FPS',
      Number.isFinite(live?.callbackHz) && t('回调 ', 'Callback ') + format(live.callbackHz) + ' Hz',
      Number.isFinite(live?.drawFps) && 'Draw FPS ' + format(live.drawFps)].filter(Boolean).join(' · '),
  ].filter(Boolean).join('\n');
}

const focusMessage = () => t('请在 17 秒内切回客户端并保持前台，等待验证。', 'Switch back to the client within 17 seconds and wait there for verification.');
const firstStep = () => t('首次使用请打开“连接与恢复”，按步骤启动调试。', 'First time? Open Connect & restore to start debugging.');
function notice(message, error = false) {
  lastMessage = { message, error };
  for (const id of ['result', 'operation']) {
    $(id).textContent = message();
    $(id).classList.toggle('error', error);
  }
}

function translate() {
  document.documentElement.lang = en ? 'en' : 'zh-CN';
  for (const [node, zh] of copy) node.textContent = t(zh, node.dataset.en);
  $('language').textContent = t('EN', '中文');
  $('states').setAttribute('aria-label', t('模拟状态', 'Simulated states'));
  $('aboutButton').setAttribute('aria-label', t('关于', 'About'));
  for (const button of document.querySelectorAll('.dismiss')) button.setAttribute('aria-label', t('关闭', 'Close'));
  $('zoom').title = t('切换全屏预览', 'Toggle full screen');
  $('zoom').setAttribute('aria-label', $('zoom').title);
  for (const button of $('states').children) button.lastChild.textContent = label(button.dataset.state);
  connection();
  controls();
  if (lastMessage) notice(lastMessage.message, lastMessage.error);
}

async function action(name) {
  if (busy || closed) return;
  if (name === 'uninstall' && !confirm(t('如果背景仍在运行，请先取消并停用背景。继续卸载并移除已保存的设置？',
    'If the background is still running, cancel and disable it first. Uninstall and remove saved settings?'))) return;
  busy = true;
  controls();
  const switching = ['activate', 'disable', 'rollback'].includes(name);
  $('result').classList.toggle('alert', switching);
  notice(switching ? focusMessage : () => t('正在处理…', 'Working…'));
  try {
    const settings = ['activate', 'save'].includes(name) ? read() : undefined;
    const response = await send('/api', { action: name, settings });
    const result = await response.json();
    if (result.version) $('version').textContent = 'v' + result.version;
    if (result.status) live = result.status;
    else if (switching || ['doctor', 'start'].includes(name)) live = undefined;
    connection();
    if (!response.ok || !result.ok) {
      const code = [result.code, result.message, result.status?.reason, result.recovery].filter(Boolean).join(' · ');
      notice(() => t('未完成。', 'Not completed. ') + code, true);
      return;
    }
    if (result.settings && ['init', 'activate', 'save', 'rollback'].includes(name)) {
      saved = result.settings;
      defaults = result.defaults ?? defaults;
      fill(saved);
      if (preview !== 'stopped' && ['init', 'rollback'].includes(name)) restart();
    }
    if (name === 'uninstall') {
      closed = true;
      stop();
      clearInterval(heartbeat);
    }
    const messages = {
      init: firstStep, start: () => t('已请求启动。展开侧栏并选择一个本地会话。', 'Launch requested. Open the sidebar and select a local thread.'),
      save: () => t('已保存。客户端当前画面未更改。', 'Saved. The client background is unchanged.'),
      activate: () => t('启用已验证，设置已保存。', 'Activation verified. Settings saved.'),
      rollback: () => t('已撤回上一步。', 'Last change undone.'),
      disable: () => t('背景已停用。完全退出后正常启动可关闭调试。', 'Disabled. Quit fully and launch normally to close debugging.'),
      uninstall: () => t('已卸载。可以关闭此页。', 'Uninstalled. You can close this page.'),
      doctor: () => t('诊断完成。', 'Diagnostics complete. ') + [result.code, result.status?.reason].filter(Boolean).join(' · '),
    };
    notice(messages[name]);
  } catch {
    notice(() => t('本地连接中断，请重新打开设置并诊断。', 'Local connection lost. Reopen settings and run diagnostics.'), true);
  } finally {
    $('result').classList.remove('alert');
    busy = false;
    controls();
  }
}

function endCycle() {
  clearTimeout(cycleTimer);
  cycling = false;
}

function stop(next = 'stopped') {
  generation++;
  endCycle();
  clearTimeout(editTimer);
  clearTimeout(pollTimer);
  const old = frame;
  frame = sample = undefined;
  // Discarding the child document also releases the Worker on interrupted startup.
  try { old?.contentWindow?.__HALOFLUX_BG__?.destroy()?.catch(() => {}); }
  finally { old?.remove(); }
  preview = next;
  for (const id of ['target', 'callback', 'draw', 'buffer']) $(id).textContent = '—';
  $('renderNote').textContent = '';
  controls();
}

async function selectState(next, id = generation) {
  if (id !== generation || preview !== 'playing') return;
  try {
    await frame.contentWindow.__HALOFLUX_TEST__.state(next);
    if (id !== generation) return;
    state = next;
    controls();
  } catch {
    if (id === generation) stop('failed');
  }
}

async function cycle(index, id) {
  const list = Object.keys(states);
  await selectState(list[index], id);
  if (id !== generation || !cycling) return;
  if (index === list.length - 1) {
    endCycle();
    controls();
  } else cycleTimer = setTimeout(() => cycle(index + 1, id), 2750);
}

async function poll(id) {
  if (id !== generation) return;
  try {
    const status = await frame.contentWindow.__HALOFLUX_BG__.status();
    if (id !== generation) return;
    const { frames, callbacks, fpsLimit, scheduler, pixels, drawingBufferPixels, contextType, hostDiagnostics } = status;
    const { latestRaf, timeOrigin } = scheduler.cadence;
    $('buffer').textContent = (drawingBufferPixels ?? pixels).join(' × ');
    $('target').textContent = fpsLimit + ' FPS';
    const elapsed = (latestRaf - sample?.latestRaf) / 1000;
    const measured = sample?.timeOrigin === timeOrigin && elapsed > 0;
    $('callback').textContent = measured ? format((callbacks - sample.callbacks) / elapsed) + ' Hz' : '—';
    $('draw').textContent = measured ? format((frames - sample.frames) / elapsed) : '—';
    sample = { frames, callbacks, latestRaf, timeOrigin };
    const fallback = hostDiagnostics.fallbacks?.at(-1);
    $('renderNote').textContent = [contextType, fallback && (fallback.reason || fallback.message || t('已回退', 'Fallback')),
      status.config.opacity === 0 && t('不透明度为零，背景不可见。', 'The background is invisible at zero opacity.'),
      t('仅为预览窗口的测量值。', 'Measured in this preview only.')].filter(Boolean).join(' · ');
    const current = frame.contentWindow.__HALOFLUX_RADAR_DEBUG__.status().state;
    if (current !== state && Object.hasOwn(states, current)) {
      state = current;
      controls();
    }
    pollTimer = setTimeout(() => poll(id), 1000);
  } catch {
    if (id === generation) stop('failed');
  }
}

// Only the loopback service assembles the preview. Run its expression in an
// otherwise empty child document so the real engine cannot restyle the manager.
async function restart() {
  stop('loading');
  const id = generation;
  try {
    const response = await send('/preview', { settings: read() });
    if (!response.ok) throw Error('Preview unavailable');
    const source = await response.text();
    if (id !== generation) return;
    const child = document.createElement('iframe');
    frame = child;
    child.title = t('本地模拟预览', 'Local simulation');
    child.tabIndex = -1;
    child.srcdoc = '<!doctype html><html data-theme="dark"><style>html,body{margin:0;overflow:hidden;background:#08090b;--color-surface:#08090b}</style><body><div id="root"></div>';
    await new Promise(resolve => {
      child.onload = resolve;
      $('viewport').append(child);
    });
    if (id !== generation) return;
    const url = URL.createObjectURL(new Blob(['window.ready = (', source, '\n);'], { type: 'text/javascript' }));
    try {
      await new Promise((resolve, reject) => {
        const script = child.contentDocument.createElement('script');
        script.onload = resolve;
        script.onerror = reject;
        script.src = url;
        child.contentDocument.head.append(script);
      });
    } finally { URL.revokeObjectURL(url); }
    if (id !== generation) return;
    const mounted = await child.contentWindow.ready;
    if (id !== generation) return;
    if (!mounted?.mounted) throw Error('Preview not mounted');
    preview = 'playing';
    await selectState(state, id);
    await poll(id);
  } catch {
    if (id === generation) stop('failed');
  }
}

function edit() {
  controls();
  notice(() => t('更改仅用于模拟预览，尚未保存。', 'Preview only. Changes are not saved.'));
  clearTimeout(editTimer);
  if (preview !== 'stopped') editTimer = setTimeout(restart, 260);
}

for (const [code, [, , color]] of Object.entries(states)) {
  const button = document.createElement('button');
  button.dataset.state = code;
  button.style.setProperty('--state', color);
  button.title = code;
  button.append(document.createElement('i'), document.createTextNode(label(code)));
  button.onclick = () => { endCycle(); selectState(code); };
  $('states').append(button);
}
$('cycle').onclick = () => {
  if (cycling) endCycle();
  else {
    cycling = true;
    cycle(0, generation);
  }
  controls();
};
$('zoom').onclick = async () => {
  try { await (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen()); }
  catch { notice(() => t('全屏不可用。', 'Full screen unavailable.'), true); }
};
$('toggle').onclick = () => ['playing', 'loading'].includes(preview) ? stop() : restart();
$('options').oninput = edit;
$('reset').onclick = () => { fill(defaults); edit(); };
$('cancel').onclick = () => {
  fill(saved);
  edit();
  notice(() => t('已还原保存的设置。', 'Saved settings restored.'));
};
$('language').onclick = () => { en = !en; translate(); };
$('aboutButton').onclick = () => $('about').showModal();
$('connection').onclick = $('manage').onclick = () => $('client').showModal();
for (const node of document.querySelectorAll('.dismiss')) node.onclick = () => node.closest('dialog').close();
for (const id of ['doctor', 'startDebug', 'save', 'activate', 'disable', 'rollback', 'uninstall']) {
  $(id).onclick = () => action(id === 'startDebug' ? 'start' : id);
}
const heartbeat = setInterval(async () => {
  try {
    const response = await send('/api', { action: 'heartbeat' });
    if (!response.ok) throw Error('Service unavailable');
  } catch {
    if (closed) return;
    clearInterval(heartbeat);
    closed = true;
    stop();
    notice(() => t('本地服务已关闭，请重新打开设置。', 'Local service closed. Reopen settings.'), true);
  }
}, 5000);
addEventListener('pagehide', () => {
  clearInterval(heartbeat);
  stop();
  if (!closed) send('/api', { action: 'close' }, true).catch(() => {});
}, { once: true });
translate();
action('init');
