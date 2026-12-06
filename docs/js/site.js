(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ── Nav border on scroll ────────────────────────────────────────────────
  const nav = $('#nav');
  const onScroll = () => nav && nav.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ── Reveal on scroll ────────────────────────────────────────────────────
  const reveals = $$('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('in'));
  }

  // ── Product view switcher (segmented control) ───────────────────────────
  const screen = $('#product-screen');
  const caption = $('#product-caption');
  const win = $('#product-window');
  const segBtns = $$('.seg [role="tab"]');
  const imgs = {};
  if (screen) imgs['light-tree'] = $('img', screen);
  const showShot = (btn) => {
    const key = btn.dataset.shot;
    segBtns.forEach((b) => b.setAttribute('aria-selected', String(b === btn)));
    let img = imgs[key];
    if (!img) {
      img = new Image(1600, 981);
      img.src = `img/${key}.webp`;
      img.alt = btn.dataset.cap || '';
      img.decoding = 'async';
      screen.appendChild(img);
      imgs[key] = img;
    }
    const swap = () => Object.entries(imgs).forEach(([k, el]) => el.classList.toggle('on', k === key));
    if (img.complete) swap(); else img.addEventListener('load', swap, { once: true });
    win.classList.toggle('dark', !!btn.dataset.dark);
    caption.textContent = btn.dataset.cap || '';
  };
  segBtns.forEach((b) => b.addEventListener('click', () => showShot(b)));

  // ── Tabs keyboard support (shared) ──────────────────────────────────────
  const wireTabs = (tabs, activate) => {
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => activate(t));
      t.addEventListener('keydown', (e) => {
        const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!dir) return;
        e.preventDefault();
        const next = tabs[(i + dir + tabs.length) % tabs.length];
        next.focus();
        activate(next);
      });
    });
  };
  wireTabs(segBtns, showShot);

  // ── Tools tabs ──────────────────────────────────────────────────────────
  const toolTabs = $$('.tool-tab');
  wireTabs(toolTabs, (tab) => {
    toolTabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
  });

  // ── OS detection → highlight platform + hero button ─────────────────────
  const ua = navigator.userAgent;
  const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  let os = null;
  if (/Mac|iPhone|iPad/i.test(plat) || /Mac OS X/.test(ua)) os = /iPhone|iPad/.test(ua) ? null : 'mac';
  else if (/Win/i.test(plat) || /Windows/.test(ua)) os = 'win';
  else if (/Linux|X11/i.test(plat) && !/Android/i.test(ua)) os = 'linux';
  const labels = { mac: 'Download for macOS', win: 'Download for Windows', linux: 'Download for Linux' };
  if (os) {
    const card = $(`.platform[data-os="${os}"]`);
    if (card) card.classList.add('match');
    const heroBtn = $('#hero-dl span');
    if (heroBtn) heroBtn.textContent = labels[os];
    if (os === 'win') {
      const exe = $('.platform[data-os="win"] a.primary');
      if (exe) $('#hero-dl').href = exe.href;
    }
  }

  // ── Keep download links on the latest release ───────────────────────────
  const fmtMB = (b) => `${Math.round(b / 1048576)} MB`;
  fetch('https://api.github.com/repos/mhkasif/DiskPilot/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel || !Array.isArray(rel.assets)) return;
      const version = String(rel.tag_name || '').replace(/^v/, '');
      if (version) $$('[data-version]').forEach((el) => { el.textContent = version; });
      $$('a[data-asset]').forEach((a) => {
        const re = new RegExp(a.dataset.asset);
        const asset = rel.assets.find((x) => re.test(x.name) && !/blockmap|yml|zsync/.test(x.name));
        if (!asset) return;
        a.href = asset.browser_download_url;
        const small = a.querySelector('small');
        if (small) small.textContent = small.textContent.replace(/\d+ MB/, fmtMB(asset.size));
      });
      if (os === 'win') {
        const exe = $('.platform[data-os="win"] a.primary');
        if (exe) $('#hero-dl').href = exe.href;
      }
    })
    .catch(() => {});

  // ── Track download clicks (GA4 already on the page) ─────────────────────
  $$('.platform .dl a, #hero-dl').forEach((a) => a.addEventListener('click', () => {
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'download_click', { file: a.href.split('/').pop(), os: os || 'unknown' });
    }
  }));

  // ── Copy buttons ────────────────────────────────────────────────────────
  $$('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    const src = $(btn.dataset.copy);
    if (!src) return;
    try {
      await navigator.clipboard.writeText(src.textContent.trim());
      btn.textContent = 'Copied';
    } catch (_) {
      btn.textContent = 'Select & copy';
    }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
  }));

  // ── Only one FAQ open at a time ─────────────────────────────────────────
  const faqs = $$('.faq details');
  faqs.forEach((d) => d.addEventListener('toggle', () => {
    if (d.open) faqs.forEach((o) => { if (o !== d) o.open = false; });
  }));

  const y = $('#year');
  if (y) y.textContent = new Date().getFullYear();
})();
