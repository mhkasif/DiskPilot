'use strict';
// Per-scan control block and the single place that owns the cancel-reason precedence.
// Reasons: 'user' (keep the partial result), 'superseded' (a newer scan started) and 'window'
// (the window is gone). The last two discard the result and override 'user'; between those two
// the first one wins.

const { createLiveState } = require('./liveSlots');

const REASONS = ['user', 'superseded', 'window'];

function createCtrl() {
  return { cancelled: false, reason: null, yieldCounter: 0, items: 0, bytes: 0, currentPath: '', live: createLiveState() };
}

function cancelScanCtrl(ctrl, reason) {
  if (!REASONS.includes(reason)) throw new TypeError('Unknown cancel reason');
  if (!ctrl.cancelled) {
    ctrl.cancelled = true;
    ctrl.reason = reason;
  } else if (ctrl.reason === 'user' && reason !== 'user') {
    ctrl.reason = reason;
  }
}

module.exports = { createCtrl, cancelScanCtrl, REASONS };
