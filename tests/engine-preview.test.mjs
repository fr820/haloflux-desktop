import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import test from 'node:test';
import {createVisualRadar} from '../engine/desktop/visual-radar.mjs';
import {AGENT_SEMANTIC_STATES} from '../engine/telemetry/telemetry-protocol.mjs';

async function preview(t, followCodex = true) {
  t.mock.timers.enable({apis: ['Date','setTimeout']});
  const win = new EventTarget(), nodes = new Set(), messages = [];
  let sinks, open = 0, releases = 0, source;
  const doc = {
    createElement() { return {style: {}, remove() { nodes.delete(this); }}; },
    body: {append(node) { nodes.add(node); }},
  };
  source = createVisualRadar({
    followCodex, now: Date.now, isActive: () => true,
    onChange() { if (source) messages.push(source.getSnapshot()); },
  }, {appVersion: 'synthetic'}, {
    doc, win, watch(select) { select('synthetic-thread'); },
    async connect(options) {
      ++open;
      sinks = options;
      return {
        async snapshot(threadId) { return {kind: 'snapshot', threadId, inProgress: true, activeTurnId: 'a'}; },
        subscriptions: 1, dispose() { ++releases; },
      };
    },
  });
  t.after(() => source.dispose());
  await flush();
  const emit = method => sinks.onEvent({
    kind: 'notification', threadId: 'synthetic-thread', turnId: 'a', itemId: method, method,
  });
  const key = () => win.dispatchEvent(Object.assign(new Event('keydown', {cancelable: true}),
    {ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyR'}));
  return {nodes, source, api: win.__HALOFLUX_RADAR_DEBUG__, win, emit, key, messages,
    lost: () => sinks.onLost('disconnected'), counts: () => [open, releases]};
}

test('the hotkey toggles preview and returns to the latest actual state with one subscription', async t => {
  const {key, emit, api, nodes, source, counts, messages, win} = await preview(t);
  emit('item/reasoning/summaryTextDelta');
  assert.equal(api.status().state, 'THINKING');
  assert.equal(key(), false);
  assert.equal(nodes.size, 1);
  assert.equal(api.status().mode, 'simulation');
  emit('item/agentMessage/delta');
  assert.equal(api.status().state, 'IDLE');
  const before = api.status().stream;
  assert.equal(key(), false);
  assert.equal(api.status().state, 'STREAMING');
  assert.equal(api.status().stream, before + 1);
  assert.equal(nodes.size, 0);
  assert.deepEqual(counts(), [1,0]);
  assert.equal(messages.at(-1).source, 'protocol');
  assert.equal(messages.at(-1).continuous, true);
  assert(!JSON.stringify(messages).includes('synthetic-thread'));
  source.dispose();
  assert.equal(win.__HALOFLUX_RADAR_DEBUG__, undefined);
  assert.equal(key(), true);
  assert.deepEqual(counts(), [1,1]);
});

test('automatic preview emits all seven labels and reverts without stale timers', async t => {
  const {api, emit, messages, counts, nodes} = await preview(t);
  emit('item/reasoning/summaryTextDelta');
  assert.equal(api.runDemo(), true);
  for (const state of AGENT_SEMANTIC_STATES) {
    assert.equal(api.status().mode, 'simulation');
    assert.equal(api.status().state, state);
    assert.equal(messages.at(-1).source, 'synthetic');
    t.mock.timers.tick(state === 'ERROR' ? 4000 : 2500);
  }
  assert.equal(nodes.size, 0);
  assert.equal(api.status().mode, 'live');
  assert.equal(api.status().state, 'THINKING');
  assert.deepEqual(counts(), [1,0]);
  const length = messages.length;
  t.mock.timers.tick(30000);
  assert.equal(messages.length, length);
});

test('disconnect during preview releases its lease, clears the badge and publishes neutral UNKNOWN', async t => {
  const {api, lost, nodes, counts, messages} = await preview(t);
  api.runDemo();
  lost();
  t.mock.timers.tick(30000);
  assert.equal(nodes.size, 0);
  assert.equal(api.status().state, 'UNKNOWN');
  assert.equal(api.status().reason, 'disconnected');
  assert.equal(messages.at(-1).source, 'protocol');
  assert.deepEqual(counts(), [1,1]);
});

test('with following off, preview uses no transport and returns to UNKNOWN', async t => {
  const {api, source, counts} = await preview(t, false);
  assert.equal(api.status().subscriptions, 0);
  assert.equal(api.status().following, false);
  assert(api.status().reason);
  api.runDemo();
  t.mock.timers.tick(2500);
  assert.equal(api.status().state, 'THINKING');
  api.stopDemo();
  assert.equal(api.status().state, 'UNKNOWN');
  assert.deepEqual(counts(), [0,0]);
  source.setFollow(true);
  await flush();
  assert.equal(api.status().subscriptions, 1);
  source.setFollow(false);
  assert.equal(api.status().subscriptions, 0);
  assert.deepEqual(counts(), [1,1]);
});
