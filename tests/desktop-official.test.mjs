import test from 'node:test';
import assert from 'node:assert/strict';
import { decideSystem, selectPage, launchPlan } from '../desktop/official.mjs';
import { connect, discovery } from '../desktop/cdp.mjs';

// Synthetic OS output only. These tests do not enumerate, attach or write to any real instance.
const fullName = 'OpenAI.Codex_26.1216.1.0_x64__2p2nqsd0c76g0';
const executable = 'C:\\Program Files\\WindowsApps\\' + fullName + '\\app\\ChatGPT.exe';
const old = executable.replace('26.1216.1.0', '26.1209.5187.0');
const signature = { status: 'Valid', publisher: 'CN="OpenAI OpCo, LLC", O="OpenAI OpCo, LLC", C=US' };
const created = '639000000000000000';
function facts() {
  return {
    packages: [{ family: 'OpenAI.Codex_2p2nqsd0c76g0', publisher: 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B',
      signatureKind: 'Store', status: 'Ok', storeVersion: '26.1216.1.0', architecture: 'X64', executable, fullName }],
    processes: [{ pid: 42, created, executable, sameSession: true }], listeners: [{ pid: 42, address: '127.0.0.1' }],
    daemons: [],
    signatures: { [executable]: { ...signature }, [old]: { ...signature } }, issues: [],
  };
}

test('separate Store registration, signed process and listener identities, no daemon required', () => {
  const raw = facts();
  const ok = decideSystem(raw);
  assert.deepEqual(ok.blockers, []);
  assert.equal(ok.identity.listener.created, created);
  assert.equal(ok.identity.externalDaemons, 0);
  raw.processes.push({ pid: 59, created, executable, sameSession: true });
  assert.deepEqual(decideSystem(raw).identity, ok.identity);
  raw.processes[0].created = '639000000000000001';
  assert.notDeepEqual(decideSystem(raw).identity, ok.identity);
  raw.daemons.push(58);
  assert.notDeepEqual(decideSystem(raw).identity, ok.identity);
});

test('start only plans the explicitly requested launch after a clean exit', () => {
  const raw = facts();
  assert.equal(launchPlan(decideSystem(raw)), null);
  raw.listeners = [];
  assert.throws(() => launchPlan(decideSystem(raw)), /EXIT_CLIENT_FIRST/);
  raw.processes = [];
  assert.deepEqual(launchPlan(decideSystem(raw)), {
    executable, args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=9222'],
  });
  raw.listeners.push({ pid: 44, address: '127.0.0.1' });
  assert.throws(() => launchPlan(decideSystem(raw)), /UNTRUSTED_OWNER/);
  raw.listeners = [];
  raw.issues.push('ACCESS_DENIED_LISTENER');
  assert.throws(() => launchPlan(decideSystem(raw)), /ACCESS_DENIED_LISTENER/);
});

test('signed previous binary is visible for diagnosis and cannot be activated from the next Store package', () => {
  const raw = facts();
  raw.processes[0].executable = old;
  const split = decideSystem(raw);
  assert.equal(split.installed.trusted, true);
  assert.equal(split.running.trusted, true);
  assert.equal(split.installed.storeVersion, '26.1216.1.0');
  assert.equal(split.running.storeVersion, '26.1209.5187.0');
  assert.deepEqual(split.blockers, ['VERSION_SPLIT']);
  raw.signatures[old].publisher += ', OU=Other';
  assert.equal(decideSystem(raw).running.trusted, false);
  raw.signatures[old] = { ...signature, status: 'NotSigned' };
  assert.equal(decideSystem(raw).running.trusted, false);
});

const reject = [
  ['missing package', x => x.packages.pop(), 'NOT_INSTALLED'],
  ['second package', x => x.packages.push(x.packages[0]), 'AMBIGUOUS_PACKAGE'],
  ['publisher changed', x => x.packages[0].publisher = 'Other', 'UNTRUSTED_INSTALL'],
  ['signer changed', x => x.signatures[executable].publisher = 'CN="OpenAI OpCo, LLC", O="Other"', 'UNTRUSTED_INSTALL'],
  ['unsigned', x => x.signatures[executable].status = 'UnknownError', 'UNTRUSTED_INSTALL'],
  ['sideloaded', x => x.packages[0].signatureKind = 'Developer', 'UNTRUSTED_INSTALL'],
  ['unexpected family', x => x.packages[0].family = 'Other', 'UNTRUSTED_INSTALL'],
  ['wrong install folder', x => x.packages[0].executable = old, 'UNTRUSTED_INSTALL'],
  ['other architecture', x => x.packages[0].architecture = 'ARM64', 'UNTRUSTED_INSTALL'],
  ['unrelated program', x => x.processes[0].executable = 'C:\\Temp\\ChatGPT.exe', 'UNTRUSTED_RUNNING'],
  ['different Store root', x => {
    const other = old.replace('C:', 'D:');
    x.signatures[other] = signature;
    x.processes[0].executable = other;
  }, 'UNTRUSTED_RUNNING'],
  ['two running roots', x => x.processes.push({ pid: 60, created, executable: old }), 'AMBIGUOUS_RUNNING'],
  ['unrelated listener', x => x.listeners[0].pid = 99, 'UNTRUSTED_OWNER'],
  ['non-loopback', x => x.listeners[0].address = '0.0.0.0', 'UNTRUSTED_ADDRESS'],
  ['second listener', x => x.listeners.push({ pid: 42, address: '::1' }), 'AMBIGUOUS_LISTENER'],
  ['missing listener', x => x.listeners.pop(), 'NO_LISTENER'],
  ['not running', x => { x.listeners.pop(); x.processes.pop(); }, 'NOT_RUNNING'],
  ['other session', x => x.processes[0].sameSession = false, 'UNTRUSTED_OWNER'],
  ['unknown process age', x => delete x.processes[0].created, 'UNTRUSTED_OWNER'],
  ['legacy daemon', x => x.daemons.push(111), 'EXTERNAL_DAEMON'],
  ['two controllers', x => x.daemons.push(111,112), 'AMBIGUOUS_DAEMON'],
  ['denied controller query', x => x.issues.push('ACCESS_DENIED_DAEMON'), 'ACCESS_DENIED_DAEMON'],
  ['denied process', x => { x.processes = []; x.issues.push('ACCESS_DENIED_PROCESS'); }, 'ACCESS_DENIED_PROCESS'],
  ['denied TCP', x => { x.listeners = []; x.issues.push('ACCESS_DENIED_LISTENER'); }, 'ACCESS_DENIED_LISTENER'],
];
for (const [name, mutate, reason] of reject) test('identity rejection: ' + name, () => {
  const raw = facts();
  mutate(raw);
  const result = decideSystem(raw);
  assert(result.blockers.includes(reason));
  if (reason === 'UNTRUSTED_INSTALL') assert.equal(result.installed.trusted, false);
  if (reason === 'UNTRUSTED_RUNNING') assert.equal(result.running.trusted, false);
  if (reason === 'ACCESS_DENIED_LISTENER') assert(!result.blockers.includes('NO_LISTENER'));
  if (reason === 'ACCESS_DENIED_PROCESS') assert(!result.blockers.includes('NOT_RUNNING'));
  if (/LISTENER|DAEMON|ACCESS_DENIED|NOT_RUNNING/.test(reason)) assert(result.installed.trusted);
});

test('unique main Electron page with verified loopback WebSocket is mandatory', () => {
  const page = { id: 'A', type: 'page', url: 'app://-/index.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/A' };
  assert.equal(selectPage([page, { ...page, openerId: 'A' }]), page);
  assert.throws(() => selectPage([]), /NO_WINDOW/);
  assert.throws(() => selectPage([page, { ...page, id: 'B', webSocketDebuggerUrl: null }]), /AMBIGUOUS_WINDOW/);
  assert.throws(() => selectPage([{ ...page, url: 'app://other/index.html' }]), /NO_WINDOW/);
  assert.throws(() => selectPage([{ ...page, webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/B' }]), /UNTRUSTED_WINDOW/);
  assert.throws(() => selectPage([{ ...page, webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/A' }]), /UNTRUSTED_WINDOW/);
  assert.throws(() => selectPage([page], 'B'), /WINDOW_REPLACED/);
  assert.throws(() => selectPage([{ ...page, url: 'app://-:80/index.html' }]), /UNTRUSTED_WINDOW/);
  assert.throws(() => selectPage([{ ...page, type: 'worker' }]), /NO_WINDOW/);
});

test('reject invalid discovery endpoints and WebSocket paths before connecting', async () => {
  const rejected = { code: 'CDP_ENDPOINT' };
  await assert.rejects(discovery(0), rejected);
  await assert.rejects(discovery(9171, 'other'), rejected);
  for (const webSocketDebuggerUrl of ['invalid', 'ws://localhost:9171/devtools/page/A',
    'ws://127.0.0.1:9171/devtools/page/A?extra=1', 'ws://127.0.0.1:9171/devtools/page/B',
    'ws://127.0.0.1:9171/devtools/page/x/../A']) {
    await assert.rejects(connect({ id: 'A', webSocketDebuggerUrl }, 9171), rejected);
  }
});

test('CDP timeout, disconnect and rejected requests never forward a page payload', async t => {
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  const synthetic = 'sample page title';
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(request) {
      const { id, method } = JSON.parse(request);
      if (method === 'NoReply') return;
      const response = method === 'Runtime.evaluate'
        ? { id, result: { result: { className: synthetic }, exceptionDetails: { text: synthetic } } }
        : { id, error: { code: -1, message: synthetic } };
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(response) }));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  };
  const c = await connect({ id: 'A', webSocketDebuggerUrl: 'ws://127.0.0.1:9171/devtools/page/A' }, 9171);
  const clean = code => error => error.code === code && !String(error).includes(synthetic);
  await assert.rejects(c.evaluate('0'), clean('CDP_EVALUATION'));
  await assert.rejects(c.call('Denied'), clean('CDP_ERROR'));
  await assert.rejects(c.call('NoReply', {}, { timeout: 5 }), clean('CDP_TIMEOUT'));
  const pending = c.call('NoReply');
  c.close();
  await assert.rejects(pending, clean('CDP_CLOSED'));
  await assert.rejects(c.call('Denied'), clean('CDP_CLOSED'));
});
