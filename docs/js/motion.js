// Smooth scrolling (Lenis) + scroll-linked parallax for the landing page.
//   data-speed="0.3"   element drifts against the scroll (positive = lags behind, negative = leads)
//   data-tilt          element straightens from a 3D tilt as it scrolls into view
//   data-hero-fade     element rises and fades out as the hero scrolls away
//   data-draw          SVG path draws itself as its section scrolls through the viewport
// Everything is skipped when the visitor prefers reduced motion.
import Lenis from 'lenis';

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (!reduced) {
  const lenis = new Lenis({
    autoRaf: true,
    lerp: 0.09,
    anchors: { offset: -64 },
  });
  window.lenis = lenis;

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const speedEls = [...document.querySelectorAll('[data-speed]')].map((el) => ({ el, speed: parseFloat(el.dataset.speed) || 0, top: 0, h: 0 }));
  const tiltEls = [...document.querySelectorAll('[data-tilt]')].map((el) => ({ el, top: 0, h: 0 }));
  const fadeEls = [...document.querySelectorAll('[data-hero-fade]')];
  const drawEls = [...document.querySelectorAll('[data-draw]')].map((el) => ({ el, len: 0, top: 0, h: 0, host: el.closest('section') || el }));

  let vh = window.innerHeight;
  let k = 1;

  const measure = () => {
    vh = window.innerHeight;
    k = window.innerWidth < 640 ? 0.45 : window.innerWidth < 1024 ? 0.75 : 1;
    const sy = window.scrollY;
    for (const it of [...speedEls, ...tiltEls]) {
      const prev = it.el.style.transform;
      it.el.style.transform = 'none';
      const r = it.el.getBoundingClientRect();
      it.top = r.top + sy; it.h = r.height;
      it.el.style.transform = prev;
    }
    for (const d of drawEls) {
      d.len = d.el.getTotalLength ? d.el.getTotalLength() : 0;
      d.el.style.strokeDasharray = `${d.len}`;
      const r = d.host.getBoundingClientRect();
      d.top = r.top + sy; d.h = r.height;
    }
  };

  const update = (scroll) => {
    const mid = scroll + vh / 2;
    for (const it of speedEls) {
      const y = (mid - (it.top + it.h / 2)) * it.speed * k;
      it.el.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
    }
    for (const it of tiltEls) {
      const p = clamp((scroll + vh - it.top) / (vh * 0.8));
      const e = 1 - Math.pow(1 - p, 3);
      it.el.style.transform = `perspective(1600px) translate3d(0, ${((1 - e) * 60).toFixed(1)}px, 0) rotateX(${((1 - e) * 16).toFixed(2)}deg) scale(${(0.9 + 0.1 * e).toFixed(4)})`;
      it.el.style.opacity = (0.35 + 0.65 * e).toFixed(3);
    }
    for (const el of fadeEls) {
      const p = clamp(scroll / (vh * 0.55));
      el.style.transform = `translate3d(0, ${(-scroll * 0.12).toFixed(1)}px, 0) scale(${(1 - p * 0.04).toFixed(4)})`;
      el.style.opacity = (1 - p * 0.9).toFixed(3);
    }
    for (const d of drawEls) {
      const p = clamp((scroll + vh * 0.85 - d.top) / (d.h * 0.9));
      d.el.style.strokeDashoffset = `${(d.len * (1 - p)).toFixed(1)}`;
    }
  };

  const refresh = () => { measure(); update(window.scrollY); };
  lenis.on('scroll', ({ scroll }) => update(scroll));
  window.addEventListener('resize', refresh);
  window.addEventListener('load', refresh);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(refresh);
  // Layout shifts (lazy images, tab switches, FAQ toggles) move everything below them.
  if ('ResizeObserver' in window) {
    let t;
    new ResizeObserver(() => { clearTimeout(t); t = setTimeout(refresh, 120); }).observe(document.body);
  }
  refresh();
  document.documentElement.classList.add('motion');
}
