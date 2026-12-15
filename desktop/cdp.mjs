// 基于 HALOFLUX 修改，非商业使用。来源 https://github.com/Ryder191/haloflux
export const PROFILE = '#root [data-app-shell-frame] [data-app-shell-workspace]';

export function isDesktopPageInfo(target) {
  try {
    const url = new URL(target.url);
    return target.type === 'page' && url.protocol === 'app:' && url.hostname === '-' &&
      url.pathname === '/index.html' && !target.openerId;
  } catch { return false; }
}

export async function discovery(port, resource = 'list') {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !['list','version'].includes(resource)) {
    throw Object.assign(new Error('CDP_ENDPOINT'), { code: 'CDP_ENDPOINT' });
  }
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/json/' + resource, {
      redirect: 'error', signal: AbortSignal.timeout(1800),
    });
    if (response.ok) return await response.json();
  } catch (error) {
    // A parsing failure may contain a fragment of a page title or URL.
    if (error.name === 'TimeoutError') throw Object.assign(new Error('CDP_TIMEOUT'), { code: 'CDP_TIMEOUT' });
  }
  throw Object.assign(new Error('CDP_DISCOVERY'), { code: 'CDP_DISCOVERY' });
}

class Connection {
  #socket;
  #pending = new Map();
  #nextId = 0;
  onEvent = () => {};
  onClose = () => {};
  closed = false;

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', ({ data }) => {
      let message;
      try { message = JSON.parse(data); }
      catch { return this.close(); }
      if (!message || typeof message !== 'object') return this.close();
      const pending = this.#pending.get(message.id);
      if (pending) {
        this.#pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(Object.assign(new Error(pending.method + ' (CDP ' +
          Number(message.error.code) + ')'), { code: 'CDP_ERROR' }));
        else pending.resolve(message.result);
      } else if (message.method) this.onEvent(message.method, message.params, message.sessionId);
    });
    socket.addEventListener('close', () => {
      this.closed = true;
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(Object.assign(new Error('CDP 连接已关闭。'), { code: 'CDP_CLOSED' }));
      }
      this.#pending.clear();
      this.onClose();
    });
  }

  call(method, params = {}, { sessionId, timeout = 5000 } = {}) {
    if (this.closed || this.#socket.readyState !== WebSocket.OPEN)
      return Promise.reject(Object.assign(new Error('CDP 连接未打开。'), { code: 'CDP_CLOSED' }));
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(Object.assign(new Error(method + ' 超时。'), { code: 'CDP_TIMEOUT' }));
      }, timeout);
      try {
        this.#pending.set(id, { resolve, reject, timer, method });
        this.#socket.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        this.#pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async evaluate(expression, options = {}) {
    const { result, exceptionDetails } = await this.call('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true }, options);
    if (exceptionDetails) {
      // No stack, payload or inspected page content in CLI errors.
      throw Object.assign(new Error('Runtime.evaluate 失败。'), { code: 'CDP_EVALUATION' });
    }
    return result.value;
  }

  close() {
    this.#socket.close();
  }
}

function verifiedSocketAddress(value, port, acceptPath) {
  const address = URL.parse(value);
  if (!address || address.href !== value || address.origin !== 'ws://127.0.0.1:' + port || address.username || address.password ||
      !acceptPath(address.pathname) || address.search || address.hash) {
    throw Object.assign(new Error('CDP WebSocket 地址与本机客户端不匹配。'), { code: 'CDP_ENDPOINT' });
  }
  return address;
}

async function openSocket(address) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(Object.assign(new Error('连接 CDP WebSocket 超时。'), { code: 'CDP_TIMEOUT' }));
    }, 2500);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('无法连接 CDP WebSocket。'), { code: 'CDP_CONNECTION' }));
    }, { once: true });
  });
  return new Connection(socket);
}

export async function connect(target, port) {
  return openSocket(verifiedSocketAddress(target.webSocketDebuggerUrl, port, path => path === '/devtools/page/' + target.id));
}

export async function connectBrowser(port) {
  const browser = await discovery(port, 'version');
  const address = verifiedSocketAddress(browser.webSocketDebuggerUrl, port,
    path => /^\/devtools\/browser\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path));
  return openSocket(address);
}
