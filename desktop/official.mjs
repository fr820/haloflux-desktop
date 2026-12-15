// Store installation, listener and document identity checks.
// Based on Ryder191/haloflux, PolyForm Noncommercial 1.0.0.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { win32 as path } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { connect, connectBrowser, discovery, isDesktopPageInfo, PROFILE } from './cdp.mjs';
import { scan } from './scan.mjs';

const acceptedShell = profile => '(() => document.documentElement?.dataset.codexWindowType === "electron" && ' +
  'document.querySelectorAll("body > #root").length === 1 && Boolean(document.querySelector(' +
  JSON.stringify(PROFILE) + ')) && Array.from(document.scripts).filter(s => s.type==="module" && s.src===' +
  JSON.stringify('app://-' + profile.bootstrap) + ').length===1)()';
const port = 9222;
const family = 'OpenAI.Codex_2p2nqsd0c76g0';
const publisher = 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B';
const storePath = /^([a-z]:\\(?:Program Files\\)?WindowsApps)\\(OpenAI\.Codex_(\d+(?:\.\d+){3})_(x64)__2p2nqsd0c76g0)\\app\\ChatGPT\.exe$/i;
const signer = /^CN="?OpenAI OpCo, LLC"?,\s*O="?OpenAI OpCo, LLC"?(?:,|$)/;
const sha = value => createHash('sha256').update(value).digest('hex');
const lower = value => value?.toLowerCase();
const processOK = p => Number.isInteger(p?.pid) && p.pid > 0 && typeof p.created === 'string' &&
  /^\d{14,20}$/.test(p.created) && p.sameSession === true;
const same = (a, b) => typeof a === 'string' && !!a && lower(a) === lower(b);
function need(ok, code) {
  if (!ok) throw Object.assign(new Error(code), { code });
}

// Pure policy. Only inspectSystem() collects production input; no CLI option accepts facts.
export function decideSystem({ hostVersion, packages = [], processes = [], listeners = [], daemons = [],
  signatures = {}, issues = [] }) {
  const errors = new Set(issues);
  const failed = stage => issues.some(x => x.endsWith('_' + stage));
  const binary = executable => {
    const match = storePath.exec(executable);
    const signature = match && Object.entries(signatures).find(([name]) => same(name, executable))?.[1];
    const trusted = !!(match && signature?.status === 'Valid' && signer.test(signature.publisher));
    return {
      trusted, storeVersion: match?.[3] ?? null, executable: match ? executable : null,
      resources: match ? path.join(path.dirname(executable), 'resources') : null,
      signingSubject: trusted ? signature.publisher : null,
    };
  };
  const pkg = packages.length === 1 ? packages[0] : null;
  const current = storePath.exec(pkg?.executable);
  const installed = binary(pkg?.executable);
  installed.trusted = !!(installed.trusted && !failed('APPX') && pkg.family === family && pkg.publisher === publisher &&
    pkg.signatureKind === 'Store' && pkg.status === 'Ok' && pkg.storeVersion === current[3] &&
    same(current[2], pkg.fullName) && same(current[4], pkg.architecture));
  if (installed.trusted) Object.assign(installed, { family, publisher, signatureKind: 'Store', fullName: pkg.fullName });
  if (!installed.trusted && !failed('APPX')) errors.add(packages.length > 1 ? 'AMBIGUOUS_PACKAGE' :
    pkg ? 'UNTRUSTED_INSTALL' : 'NOT_INSTALLED');

  const listener = listeners.length === 1 ? listeners[0] : null;
  if (!failed('LISTENER')) {
    if (!listener) errors.add(listeners.length ? 'AMBIGUOUS_LISTENER' : 'NO_LISTENER');
    else if (listener.address !== '127.0.0.1') errors.add('UNTRUSTED_ADDRESS');
  }
  const owners = processes.filter(p => p.pid === listener?.pid);
  const owner = owners.length === 1 ? owners[0] : null;
  if (!failed('PROCESS')) {
    if (!processes.length) errors.add('NOT_RUNNING');
    if (listener && !processOK(owner)) errors.add('UNTRUSTED_OWNER');
  }
  // Without CDP, a unique signed installation among all helper processes is still diagnostic evidence.
  const paths = new Set(processes.map(p => lower(p.executable)));
  if (paths.size > 1) errors.add('AMBIGUOUS_RUNNING');
  const observed = owner ?? (paths.size === 1 ? processes[0] : null);
  const running = observed ? binary(observed.executable) : null;
  if (running) {
    const live = storePath.exec(running.executable);
    running.trusted = !!(installed.trusted && running.trusted && !failed('PROCESS') &&
      same(live[1], current[1]) && same(live[4], current[4]) && running.signingSubject === installed.signingSubject);
    if (!running.trusted) errors.add('UNTRUSTED_RUNNING');
    else if (!same(running.executable, installed.executable)) errors.add('VERSION_SPLIT');
  }
  // The watchdog lives in the current document. An external controller can
  // reinstall another background, so never attach alongside one.
  if (daemons.length) errors.add(daemons.length > 1 ? 'AMBIGUOUS_DAEMON' : 'EXTERNAL_DAEMON');
  const identity = {
    port, installed, running,
    listener: processOK(owner) ? { address: listener.address, pid: owner.pid, created: owner.created } : null,
    externalDaemons: daemons.length,
  };
  return { hostVersion, installed, running, blockers: [...errors], identity };
}

const execute = promisify(execFile);
const script = fileURLToPath(new URL('./windows.ps1', import.meta.url));
const run = async (exe, args) => (await execute(exe, ['-NoProfile', '-NonInteractive', ...args],
  { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 })).stdout.trim();
const query = async exe => decideSystem(JSON.parse(await run(exe, ['-File', script])));
const issue = (err, host) => (err.killed ? 'TIMEOUT_' : err.code === 'EACCES' ||
  /PSSecurityException|UnauthorizedAccess|AccessDenied/i.test(err.stderr ?? '') ? 'ACCESS_DENIED_' : 'QUERY_FAILED_') + host;

export async function inspectSystem() {
  if (process.platform !== 'win32') return decideSystem({ issues: ['WINDOWS_REQUIRED'] });
  if (process.arch !== 'x64') return decideSystem({ issues: ['X64_REQUIRED'] });
  const winPS = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try { return await query(winPS); }
  catch (error) {
    // Only a script-host failure gets a second host. Do not retry a denied system query,
    // relax execution policy or pass source as a command. Verify the optional pwsh binary.
    const primary = issue(error, 'WINDOWS_POWERSHELL');
    try {
      const exe = await run(winPS, ['-Command', [
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
        "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop",
        "$p = (Get-Command pwsh.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source",
        "$s = Get-AuthenticodeSignature -LiteralPath $p",
        "if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '^CN=Microsoft Corporation,') { $p }",
      ].join('; ')]);
      need(path.isAbsolute(exe) && lower(path.basename(exe)) === 'pwsh.exe', 'UNTRUSTED_PWSH');
      return { ...await query(exe), fallbackFrom: primary };
    } catch (other) {
      return decideSystem({ issues: [primary, issue(other, 'PWSH'), 'QUERY_FAILED_APPX',
        'QUERY_FAILED_LISTENER', 'QUERY_FAILED_PROCESS', 'QUERY_FAILED_DAEMON'] });
    }
  }
}

// No address or executable parameters are accepted from the CLI. Launch is
// explicit and does not install a background, spawn a daemon or reload a page.
export function launchPlan(system) {
  const { installed, blockers, identity, running } = system;
  const blocking = blockers.find(code => !['NO_LISTENER', 'NOT_RUNNING'].includes(code));
  need(!blocking, blocking);
  need(installed.trusted && storePath.test(installed.executable), 'UNTRUSTED_INSTALL');
  if (running) {
    need(!blockers.length && identity.listener && running.trusted, 'EXIT_CLIENT_FIRST');
    return null;
  }
  need(!identity.listener && blockers.includes('NO_LISTENER') && blockers.includes('NOT_RUNNING'),
    'LISTENER_NOT_CLEAR');
  return {
    executable: installed.executable,
    args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port],
  };
}

function trustedApp(system) {
  need(system.installed.trusted, 'UNTRUSTED_INSTALL');
  const app = scan(system.installed.resources);
  need(app.status === 'EXACT' || app.status === 'ADAPTED', app.status === 'BLOCKED' ?
    'ARCHIVE_ACCESS' : 'NEEDS_REVIEW');
  return app;
}

export async function startDesktop() {
  const initial = await inspectSystem();
  const plan = launchPlan(initial);
  const app = trustedApp(initial);
  const result = { store: initial.installed.storeVersion, internal: app.version, port };
  if (!plan) return { status: 'ALREADY_RUNNING', ...result };
  const fresh = await inspectSystem();
  need(isDeepStrictEqual(fresh.identity, initial.identity) &&
    isDeepStrictEqual(launchPlan(fresh), plan), 'SYSTEM_IDENTITY_CHANGED');
  need(isDeepStrictEqual(scan(fresh.installed.resources), app), 'INPUT_CHANGED');

  const child = spawn(plan.executable, plan.args, { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(Object.assign(new Error('LAUNCH_FAILED'), { code: 'LAUNCH_FAILED' })));
  });
  child.unref();
  const deadline = Date.now() + 30000;
  do {
    await wait(500);
    const current = await inspectSystem();
    need(isDeepStrictEqual(current.installed, initial.installed), 'INSTALL_CHANGED');
    const issue = current.blockers.find(code => !['NO_LISTENER', 'NOT_RUNNING'].includes(code));
    need(!issue, issue);
    if (!current.blockers.length && current.identity.listener) {
      need(isDeepStrictEqual(scan(current.installed.resources), app), 'INPUT_CHANGED');
      return { status: 'STARTED', ...result };
    }
  } while (Date.now() < deadline);
  need(false, 'LISTENER_TIMEOUT');
}

export function selectPage(targets, expectedId) {
  need(Array.isArray(targets), 'INVALID_DISCOVERY');
  const pages = targets.filter(isDesktopPageInfo);
  need(pages.length === 1, pages.length ? 'AMBIGUOUS_WINDOW' : 'NO_WINDOW');
  const page = pages[0], url = new URL(page.url);
  need(!url.username && !url.password && !url.port && /^[A-Za-z0-9_-]{1,128}$/.test(page.id) &&
    page.webSocketDebuggerUrl === 'ws://127.0.0.1:' + port + '/devtools/page/' + page.id, 'UNTRUSTED_WINDOW');
  if (expectedId !== undefined) need(page.id === expectedId, 'WINDOW_REPLACED');
  return page;
}

// Resolve the worker handler to the actual script already loaded by Chromium.
async function scriptHash(c, child) {
  const objectGroup = 'haloflux-compat-proof';
  try {
    await c.call('Debugger.enable', {}, child);
    const { result } = await c.call('Runtime.evaluate', {
      expression: 'self.onmessageerror', objectGroup, throwOnSideEffect: true,
    }, child);
    need(result?.objectId, 'WORKER_HANDLER_MISSING');
    const props = await c.call('Runtime.getProperties', { objectId: result.objectId, ownProperties: true }, child);
    const scriptId = props.internalProperties?.find(p => p.name === '[[FunctionLocation]]')?.value?.value?.scriptId;
    need(scriptId, 'WORKER_SCRIPT_MISSING');
    const { scriptSource } = await c.call('Debugger.getScriptSource', { scriptId }, child);
    return sha(scriptSource);
  } finally {
    await c.call('Runtime.releaseObjectGroup', { objectGroup }, child).catch(() => {});
    await c.call('Debugger.disable', {}, child).catch(() => {});
  }
}

async function workerOf(c, target, frame) {
  const browser = await connectBrowser(port);
  const sessions = new Map(), previous = c.onEvent;
  const own = t => t.type === 'worker' && t.parentId === target && t.parentFrameId === frame && !t.openerId;
  const inventory = async () => {
    const { targetInfos } = await browser.call('Target.getTargets');
    const workers = targetInfos.filter(t => t.type === 'worker');
    for (const t of workers.filter(t => t.title?.startsWith('HALOFLUX:'))) {
      need(own(t) && (!t.url || t.url.startsWith('blob:app://-/')), 'WORKER_OWNER_UNKNOWN');
    }
    return workers.filter(t => own(t) && (!t.title || t.title.startsWith('HALOFLUX:')) &&
      (!t.url || t.url.startsWith('blob:app://-/')));
  };
  let attached = false;
  try {
    const rows = await inventory();
    const http = await discovery(port);
    need(http.filter(t => t.type === 'worker' && t.title?.startsWith('HALOFLUX:'))
      .every(t => rows.some(r => r.targetId === t.id)), 'WORKER_INVENTORY_CHANGED');
    const found = [];
    if (rows.length) {
      c.onEvent = (method, p, s) => {
        previous(method, p, s);
        if (method === 'Target.attachedToTarget' && own(p.targetInfo)) sessions.set(p.targetInfo.targetId, p.sessionId);
      };
      attached = true;
      await c.call('Target.setAutoAttach', { autoAttach: true, flatten: true,
        waitForDebuggerOnStart: false, filter: [{ type: 'worker' }, { exclude: true }] });
      await wait(180);
    }
    for (const t of rows) {
      const child = { sessionId: sessions.get(t.targetId) };
      need(child.sessionId && http.some(u => u.type === 'worker' && u.id === t.targetId &&
        !u.openerId && (!u.parentId || u.parentId === target)), 'WORKER_PARENT_MISMATCH');
      const status = await c.evaluate("self.name.startsWith('HALOFLUX:') ? " +
        "(['HALOFLUX:haloflux-webgl2','HALOFLUX:haloflux'].includes(self.name) && self.location.href.startsWith('blob:app://-/') ? 1 : -1) : 0", child);
      if (status === 0 && !t.title) continue;
      need(status === 1 && !found.length, 'UNEXPECTED_WORKER');
      const timeOrigin = await c.evaluate('performance.timeOrigin', child);
      need(Number.isFinite(timeOrigin) && timeOrigin > 0, 'INVALID_WORKER_ORIGIN');
      found.push({ timeOrigin, sha256: await scriptHash(c, child) });
    }
    const ids = rows => rows.map(t => t.targetId).sort();
    need(isDeepStrictEqual(ids(rows), ids(await inventory())), 'WORKER_INVENTORY_CHANGED');
    const handle = await c.evaluate('Boolean(window.__HALOFLUX_BG__)');
    need(handle === (found.length === 1), 'WORKER_HANDLE_MISMATCH');
    return found[0] ?? null;
  } finally {
    c.onEvent = previous;
    if (attached) await c.call('Target.setAutoAttach', {
      autoAttach: false, flatten: true, waitForDebuggerOnStart: false,
    }).catch(() => {});
    browser.close();
  }
}

export async function withPage(system, fn) {
  const recheck = async () => {
    need(system.blockers.length === 0, system.blockers[0]);
    const fresh = await inspectSystem();
    need(!fresh.blockers.length, fresh.blockers[0]);
    need(isDeepStrictEqual(fresh.identity, system.identity), 'SYSTEM_IDENTITY_CHANGED');
  };
  await recheck();
  const app = trustedApp(system);
  const page = selectPage(await discovery(port));
  const c = await connect(page, port);
  try {
    const documentId = async () => {
      const { id, loaderId } = (await c.call('Page.getFrameTree')).frameTree.frame;
      need(id && loaderId && await c.evaluate(acceptedShell(app.profile)), 'UNTRUSTED_SHELL');
      const origin = await c.evaluate('performance.timeOrigin');
      need(Number.isFinite(origin) && origin > 0, 'INVALID_ORIGIN');
      return { id, loaderId, origin };
    };
    const doc = await documentId();
    const checkPage = async () => {
      selectPage(await discovery(port), page.id);
      need(isDeepStrictEqual(doc, await documentId()), 'DOCUMENT_REPLACED');
    };
    const check = async () => { await recheck(); await checkPage(); };
    const worker = async () => {
      await checkPage();
      const result = await workerOf(c, page.id, doc.id);
      await checkPage();
      return result;
    };
    await check();
    return await fn({ c, check, worker, origin: doc.origin, documentHash: sha(JSON.stringify([page.id, doc])) });
  } finally { c.close(); }
}
