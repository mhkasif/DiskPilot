// Test stub for src/renderer/js/statusBar.js: records every status message (statusLog) and every full argument list (statusCalls).
export const statusLog = [];
export const statusCalls = [];
export function updateStatusBar(msg, ...rest) { statusLog.push(msg); statusCalls.push([msg, ...rest]); }
export function flashStatus(msg) { statusLog.push(msg); }
