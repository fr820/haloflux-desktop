import assert from 'node:assert/strict';
import test from 'node:test';
import { initialVisual, reduceVisual, visualOf, nextVisualExpiry } from '../engine/desktop/visual-state.mjs';
const start = { method: 'turn/started', turnId: 't' };
const tool = { method: 'item/started', itemId: 'cmd', itemType: 'commandExecution' };
const stream = { method: 'item/agentMessage/delta', itemId: 'msg' };
const think = { method: 'item/reasoning/summaryTextDelta', itemId: 'rs' };
const approval = { kind: 'request', method: 'item/commandExecution/requestApproval', requestId: 1 };
const resolve = { method: 'serverRequest/resolved', requestId: 1, turnId: null };
const idle = { kind: 'snapshot', inProgress: false };
const active = { kind: 'snapshot', inProgress: true, activeTurnId: 't' };
const failed = { method: 'turn/completed', status: 'failed' };
const fresh = () => initialVisual(1, 'a');
const send = (state, event, now = 0) => reduceVisual(state,
  { kind: 'notification', threadId: 'a', epoch: 1, turnId: 't', ...event }, now);

test('synthetic · parallel tools, repeated deltas, priority, late item and immutable inputs', () => {
  const thinking = send(send(fresh(), start), think);
  const emptyMessage = send(thinking, { method: 'item/started', itemId: 'msg', itemType: 'agentMessage' });
  assert.equal(visualOf(emptyMessage, 0), 'THINKING');
  const streaming = send(emptyMessage, stream);
  for (let i = 0; i < 1000; i++) assert.equal(send(streaming, stream, i), streaming);
  const first = send(streaming, tool);
  const second = send(first, { ...tool, itemId: 'other', itemType: 'mcpToolCall' });
  const third = send(second, { ...tool, method: 'item/completed' });
  assert.equal(visualOf(third, 0), 'TOOL_EXEC');
  assert.equal(send(third, tool), third);
  assert.equal(visualOf(send(third, { method: 'item/completed', itemId: 'other', itemType: 'mcpToolCall' }), 0),
    'STREAMING');
  assert.equal(visualOf(thinking, 0), 'THINKING');
  assert.equal(visualOf(streaming, 0), 'STREAMING');
  assert.equal(second.items.size, 4);
});

test('synthetic · numeric/string request IDs, duplicate closes and continuing work', () => {
  const working = send(send(fresh(), active), tool);
  const one = send(working, approval);
  const two = send(one, { ...approval, method: 'item/fileChange/requestApproval', requestId: '1' });
  assert.equal(send(two, active), two);
  assert.equal(two.requests.size, 2);
  for (const first of [1, '1']) {
    const other = first === 1 ? '1' : 1;
    const partial = send(two, { ...resolve, requestId: first, kind: 'response', method: 'approval-resolved' });
    assert.equal(visualOf(partial, 30000), 'WAITING_APPROVAL');
    assert.equal(send(partial, { ...resolve, requestId: first }), partial);
    assert.equal(visualOf(send(partial, { ...resolve, requestId: other }), 30001), 'TOOL_EXEC');
  }
});

test('synthetic · unscoped and untrackable requests expire without further events', () => {
  const working = send(send(fresh(), start), think);
  const first = send(working, { ...approval, turnId: null }, 10);
  const second = send(first, { ...approval, requestId: 2, trackable: false }, 50);
  assert.equal(second.nextExpiry, 1610);
  assert.equal(nextVisualExpiry(second, 1610), 1650);
  assert.equal(visualOf(second, 1649), 'WAITING_APPROVAL');
  assert.equal(visualOf(second, 1650), 'THINKING');
  assert.equal(nextVisualExpiry(second, 1650), null);
  const enriched = send(first, { ...approval, kind: 'approval-context', itemId: 'cmd' }, 20);
  assert.equal(visualOf(enriched, 30000), 'WAITING_APPROVAL');
  assert.equal(visualOf(send(enriched, resolve, 30001), 30001), 'THINKING');
});

test('synthetic · retry warning is bounded and terminal status clears everything', () => {
  const busy = send(send(send(fresh(), active), tool), approval);
  const retry = { method: 'error', willRetry: true };
  const warned = send(busy, retry);
  assert.equal(warned.impulse, 'TOOL_WARN');
  assert.equal(send(warned, retry), warned);
  for (const status of ['interrupted', 'canceled', 'cancelled', 'completed', 'failed']) {
    const ended = send(warned, { ...failed, status });
    assert.equal(ended.items.size + ended.requests.size, 0);
    assert.equal(visualOf(ended, 100), status === 'failed' ? 'ERROR' : 'IDLE');
    assert.equal(send(ended, idle), ended);
    const next = send(ended, { ...start, turnId: 'new' }, 110);
    assert.equal(visualOf(next, 110), 'UNKNOWN');
    for (const late of [tool, start, stream, failed, approval, active]) assert.equal(send(next, late, 120), next);
  }
});

test('synthetic · A → B → A rejects old epochs, wrong threads and unbound items', () => {
  assert.equal(visualOf(send(fresh(), idle), 0), 'IDLE');
  assert.equal(visualOf(send(fresh(), tool), 0), 'UNKNOWN');
  for (const [epoch, thread] of [[2, 'b'], [3, 'a']]) {
    const switched = initialVisual(epoch, thread);
    for (const late of [active, idle, failed, tool, stream, start]) assert.equal(send(switched, late), switched);
    assert.equal(visualOf(switched, 0), 'UNKNOWN');
  }
  const busy = send(send(fresh(), start), tool);
  assert.equal(send(busy, { ...failed, threadId: 'b' }), busy);
  assert.equal(send(busy, { ...failed, turnId: 'unrelated' }), busy);
  assert.equal(send(busy, { ...failed, status: 'notAStatus' }), busy);
});

test('synthetic · idle snapshot can precede terminal status but only for the closing turn', () => {
  const closing = send(send(send(fresh(), start), tool), idle);
  assert.equal(visualOf(closing, 0), 'IDLE');
  assert.equal(send(closing, stream), closing);
  assert.equal(send(closing, { ...failed, turnId: 'another' }), closing);
  const error = send(closing, failed, 30);
  assert.equal(visualOf(error, 31), 'ERROR');
  assert.equal(send(error, failed, 40), error);
  const running = send(closing, { ...start, turnId: 'new' });
  assert.equal(send(running, failed), running);
});

test('a typed early resolution suppresses later requests only within the same turn', () => {
  for (const requestId of [0, 1, '1']) {
    const working = send(send(fresh(), start), tool);
    const done = send(working, { ...resolve, requestId });
    assert.equal(send(done, { ...resolve, method: 'approval-resolved', requestId }), done);
    assert.equal(send(done, { ...approval, requestId }), done);
    assert.equal(visualOf(done, 5000), 'TOOL_EXEC');
    const other = requestId === '1' ? 1 : String(requestId);
    const waiting = send(done, { ...approval, requestId: other });
    assert.equal(visualOf(waiting, 5000), 'WAITING_APPROVAL');
    const next = send(send(waiting, idle), { ...start, turnId: 'next' });
    assert.equal(visualOf(send(next, { ...approval, requestId, turnId: 'next' }), 5000), 'WAITING_APPROVAL');
  }
});

test('foreign starts and unbound terminal errors cannot color the current turn', () => {
  const unbound = fresh();
  assert.equal(send(unbound, failed), unbound);
  const working = send(send(unbound, start), tool);
  assert.equal(send(working, { ...start, turnId: 'stale' }), working);
  assert.equal(send(working, { ...failed, turnId: 'stale' }), working);
  const timed = send(working, { ...approval, turnId: null }, 0);
  assert.equal(send(timed, { ...approval, turnId: null }, 1500), timed);
  assert.equal(visualOf(timed, 1600), 'TOOL_EXEC');
});
