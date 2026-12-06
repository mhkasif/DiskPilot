// Test stub for src/renderer/js/elements.js: every property is a recording fake element.
function makeEl() {
  return {
    style: {}, classList: { toggle() {}, add() {}, remove() {} }, textContent: '', innerHTML: '', value: '', disabled: false, addEventListener() {},
    // what the real treemap needs when a finished scan lands in it
    querySelector() { return null; },
    getBoundingClientRect() { return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 }; },
    appendChild(c) { return c; }, setAttribute() {}, removeAttribute() {}, remove() {}, dataset: {},
  };
}
export const el = new Proxy({}, { get(t, k) { return (t[k] ??= makeEl()); } });
