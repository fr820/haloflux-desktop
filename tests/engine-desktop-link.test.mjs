import assert from 'node:assert/strict';
import test from 'node:test';
import { createVisualLink } from '../engine/desktop/visual-link.mjs';

// Synthetic, manually completed reads. Even a released source can deliver a
// queued callback, so the tests exercise generation checks in the link itself.
function fixture(t) {
  const sources = [], sent = [];
  const link = createVisualLink({
    now: () => Date.now(),
    publish: (state, impulse, trigger, reset) => sent.push({ state, impulse, trigger, reset }),
    connect: async ({ onLost, onEvent, signal }) => {
      const reads = [];
      const source = {
        onLost, signal, reads, releases: 0,
        dispose() { source.releases++; },
        snapshot(threadId) {
          const { promise, resolve } = Promise.withResolvers();
          reads.push(async (activeTurnId = null) => {
            resolve({ kind: 'snapshot', threadId, activeTurnId, inProgress: !!activeTurnId });
            await promise;
          });
          return promise;
        },
        emit(method, extra) {
          onEvent({ kind: 'notification', method, threadId: 'A', turnId: 't', ...extra });
        },
      };
      sources.push(source);
      return source;
    },
  });
  t.after(() => link.dispose());
  return { link, sources, sent };
}

const delta = 'item/agentMessage/delta';
const tool = { itemId: 'cmd', itemType: 'commandExecution' };
const waiting = { kind: 'request', requestId: 1, turnId: null };

test('link · A → B → A drops delayed snapshots and callbacks, even for the same thread ID', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  await link.select('B');
  sources[1].emit('turn/started', { threadId: 'B' });
  sources[1].emit('item/started', { threadId: 'B', ...tool });
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  await link.select('A');
  await link.select('A');
  assert.deepEqual(sources.map(s => s.releases), [1, 1, 0]);
  assert.equal(sent.at(-1).state, 'UNKNOWN');
  assert.equal(sent.at(-1).reset, true);
  const count = sent.length;
  await sources[0].reads[0]();
  await sources[1].reads[0]('t');
  sources[0].emit('turn/started');
  sources[2].emit('turn/started', { threadId: 'B' });
  assert.equal(sent.length, count);
  await sources[2].reads[0]();
  assert.equal(sent.at(-1).state, 'IDLE');
});

test('link · attach coalesces unbound deltas and replays only the corroborated turn', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const { emit, reads } = sources[0];
  emit('item/started', { ...tool, turnId: 'other' });
  for (let i = 0; i < 500; i++) emit(delta, { itemId: 'msg' });
  assert.equal(reads.length, 1);
  assert.equal(sent.at(-1).state, 'UNKNOWN');
  await reads[0]('t');
  for (let i = 0; i < 500; i++) emit(delta, { itemId: 'msg' });
  assert.equal(sent.at(-1).state, 'STREAMING');
  assert.equal(sent.filter(x => x.state === 'STREAMING').length, 1);
  assert.equal(sent.some(x => x.impulse), false);
});

test('link · a fresh turn outranks an old read and late events from a completed turn', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const { emit, reads } = sources[0];
  emit('turn/started');
  emit('item/started', tool);
  await reads[0]();
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  emit('turn/completed', { status: 'completed' });
  emit('turn/started', { turnId: 'new' });
  emit('item/reasoning/summaryTextDelta', { turnId: 'new', itemId: 'reason' });
  const count = sent.length;
  emit('turn/started');
  emit('item/started', tool);
  emit('turn/completed', { status: 'failed' });
  await reads[1]();
  assert.equal(sent.length, count);
  assert.equal(sent.at(-1).state, 'THINKING');
  assert.equal(reads.length, 2);
});

test('link · even a coalesced incremental update invalidates an older idle snapshot', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const { emit, reads } = sources[0];
  await reads[0]('t');
  emit(delta, { itemId: 'msg' });
  emit('thread/status/changed', { turnId: null, status: 'idle' });
  emit(delta, { itemId: 'msg' });
  await reads[1]();
  assert.equal(sent.at(-1).state, 'STREAMING');
  assert.equal(sent.filter(x => x.state === 'STREAMING').length, 1);
});

test('link · short approval expires, disconnect cancels timers and reconnect releases exactly once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const first = sources[0];
  await first.reads[0]('t');
  first.emit('item/started', tool);
  first.emit('item/commandExecution/requestApproval', waiting);
  t.mock.timers.tick(1599);
  assert.equal(sent.at(-1).state, 'WAITING_APPROVAL');
  t.mock.timers.tick(1);
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  assert.equal(sent.at(-1).impulse, null);
  first.emit('item/commandExecution/requestApproval', { ...waiting, requestId: 2 });
  first.onLost('offline');
  assert.equal(first.signal.aborted, true);
  assert.equal(link.status().reason, 'offline');
  assert.equal(sent.at(-1).state, 'UNKNOWN');
  await link.reconnect();
  await sources[1].reads[0]();
  const count = sent.length;
  first.onLost('late');
  t.mock.timers.tick(10000);
  assert.equal(sent.length, count);
  assert.equal(sent.at(-1).state, 'IDLE');
  link.dispose();
  link.dispose();
  await link.reconnect();
  assert.deepEqual(sources.map(s => s.releases), [1, 1]);
  assert.equal(sent.at(-1).state, 'UNKNOWN');
});

test('early close and item events survive delayed attach and reject an old competing start', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const { emit, reads } = sources[0];
  emit('serverRequest/resolved', { requestId: 0, turnId: null });
  emit('item/commandExecution/requestApproval', { kind: 'request', requestId: 0 });
  emit('item/started', tool);
  await reads[0]('t');
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  assert.equal(sent.some(e => e.state === 'WAITING_APPROVAL'), false);
  const before = sent.length;
  emit('turn/started', { turnId: 'stale' });
  emit(delta, { turnId: 'stale', itemId: 'msg' });
  await reads[1]('t');
  assert.equal(sent.length, before);
  emit('turn/started', { turnId: 'new' });
  emit(delta, { turnId: 'new', itemId: 'msg' });
  await reads[2]('new');
  assert.equal(sent.at(-1).state, 'STREAMING');
  emit('turn/completed', { status: 'failed' });
  assert.equal(sent.at(-1).state, 'STREAMING');
});

test('metadata before start and multiple turn closes never let a late snapshot resurrect an item', async t => {
  const { link, sources, sent } = fixture(t);
  await link.select('A');
  const { emit, reads } = sources[0];
  emit('item/started', tool);
  emit('turn/started');
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  await reads[0]();
  assert.equal(sent.at(-1).state, 'TOOL_EXEC');
  emit('thread/status/changed', { status: 'idle', turnId: null });
  await reads[1]();
  assert.equal(sent.at(-1).state, 'IDLE');
  emit('turn/completed', { status: 'failed' });
  assert.equal(sent.at(-1).state, 'ERROR');
  emit('turn/completed', { status: 'completed' });
  await reads[2]('t');
  assert.equal(sent.at(-1).state, 'ERROR');
});

test('source status loss and invalid snapshots are neutral rather than idle', async t => {
  const snapshots = [null, { kind: 'snapshot', threadId: 'B', inProgress: false },
    { kind: 'snapshot', threadId: 'A', inProgress: true, activeTurnId: null },
    { kind: 'snapshot', threadId: 'A', inProgress: false }];
  let notify;
  const link = createVisualLink({ now: Date.now, publish() {}, connect: async ({ onEvent }) => {
    notify = onEvent;
    return { dispose() {}, snapshot: async () => snapshots.shift() };
  } });
  t.after(() => link.dispose());
  await link.select('A');
  for (let i = 0; i < 3; ++i) {
    assert.equal(link.status().liveState, 'UNKNOWN');
    assert.equal(link.status().snapshotReady, false);
    await link.reconnect();
  }
  assert.equal(link.status().liveState, 'IDLE');
  notify({ threadId: 'A', kind: 'notification', method: 'thread/status/changed', status: 'notLoaded' });
  assert.equal(link.status().liveState, 'UNKNOWN');
  assert.equal(link.status().snapshotReady, false);
});
