'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCtrl, cancelScanCtrl, REASONS } = require('../src/main/scanCtrl');
const { createLiveState } = require('../src/main/liveSlots');
const { stateFor, existingState } = require('../src/main/senderState');

test('cancelScanCtrl: the first call sets cancelled and the reason', () => {
  for (const reason of ['user', 'superseded', 'window']) {
    const c = createCtrl();
    cancelScanCtrl(c, reason);
    assert.equal(c.cancelled, true);
    assert.equal(c.reason, reason);
  }
});

test('cancelScanCtrl: precedence table', () => {
  const table = [
    ['user', 'user', 'user'],
    ['user', 'superseded', 'superseded'],
    ['user', 'window', 'window'],
    ['superseded', 'user', 'superseded'],
    ['window', 'user', 'window'],
    ['superseded', 'window', 'superseded'],
    ['window', 'superseded', 'window'],
  ];
  for (const [first, second, expected] of table) {
    const c = createCtrl();
    cancelScanCtrl(c, first);
    cancelScanCtrl(c, second);
    assert.equal(c.cancelled, true, `${first}+${second}`);
    assert.equal(c.reason, expected, `${first}+${second}`);
  }
});

test('cancelScanCtrl: an unknown reason throws and leaves the ctrl untouched', () => {
  for (const bad of ['bogus', 'USER', undefined, null]) {
    const c = createCtrl();
    assert.throws(() => cancelScanCtrl(c, bad), { name: 'TypeError', message: 'Unknown cancel reason' });
    assert.equal(c.cancelled, false);
    assert.equal(c.reason, null);
  }
  const c = createCtrl();
  cancelScanCtrl(c, 'user');
  assert.throws(() => cancelScanCtrl(c, 'bogus'), { name: 'TypeError', message: 'Unknown cancel reason' });
  assert.equal(c.reason, 'user');
});

test('cancelScanCtrl: strict mode: a frozen ctrl throws instead of failing silently', () => {
  assert.throws(() => cancelScanCtrl(Object.freeze(createCtrl()), 'user'), TypeError);
  const c = createCtrl();
  cancelScanCtrl(c, 'user');
  Object.freeze(c);
  assert.throws(() => cancelScanCtrl(c, 'window'), TypeError);
});

test('createCtrl: every call returns its own object', () => {
  const a = createCtrl();
  const b = createCtrl();
  a.yieldCounter++;
  assert.equal(b.yieldCounter, 0);
  assert.deepEqual(Object.keys(a).sort(), ['bytes', 'cancelled', 'currentPath', 'items', 'live', 'reason', 'yieldCounter']);
  assert.deepEqual(a, { cancelled: false, reason: null, yieldCounter: 1, items: 0, bytes: 0, currentPath: '', live: createLiveState() });
  assert.deepEqual(REASONS, ['user', 'superseded', 'window']);
});

function senderWith(id, preReason) {
  const s = new EventEmitter();
  s.id = id;
  const ctrl = createCtrl();
  if (preReason) cancelScanCtrl(ctrl, preReason);
  const calls = { stops: 0 };
  stateFor(s).scan = { id: 'x', ctrl, stopCount() { calls.stops++; } };
  return { s, ctrl, calls };
}

test('dropState: a destroyed window cancels its running scan with reason "window"', () => {
  const { s, ctrl } = senderWith(9001);
  s.emit('destroyed');
  assert.equal(ctrl.cancelled, true);
  assert.equal(ctrl.reason, 'window');
  assert.equal(existingState({ id: 9001 }), undefined);
});

test('dropState: render-process-gone cancels its running scan with reason "window"', () => {
  const { s, ctrl } = senderWith(9002);
  s.emit('render-process-gone');
  assert.equal(ctrl.cancelled, true);
  assert.equal(ctrl.reason, 'window');
});

test('dropState: a user-cancelled scan ends with reason "window" when the window goes', () => {
  const { s, ctrl } = senderWith(9003, 'user');
  s.emit('destroyed');
  assert.equal(ctrl.reason, 'window');
});

test('dropState: calls stopCount once after cancelScanCtrl(..., "window")', () => {
  const { s, ctrl, calls } = senderWith(9004);
  s.emit('destroyed');
  assert.equal(calls.stops, 1);
  assert.equal(ctrl.reason, 'window');
  const second = senderWith(9005);
  second.s.emit('render-process-gone');
  assert.equal(second.calls.stops, 1);
});
