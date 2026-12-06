// DiskPilot hero — an interactive 3D treemap of a scanned home folder.
// Block footprint = size (squarified treemap), block height = sqrt(size).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const stage = document.getElementById('stage');
const tip = document.getElementById('stage-tip');

const DATA = [
  { name: 'Movies', color: '#ff5a4e', children: [
    ['Iceland Trip 2025.mov', 210], ['Wedding Highlights 4K.mp4', 160], ['Final Cut Library', 99], ['Screen Recording.mov', 74]] },
  { name: 'Developer', color: '#ffae33', children: [
    ['ml-lab', 210], ['node_modules', 155], ['ios-app', 106], ['rust-cli', 31], ['web-dashboard/src', 28]] },
  { name: 'Downloads', color: '#2f7cf6', children: [
    ['ubuntu-24.04-desktop.iso', 148], ['Figma-agent-installer.dmg', 52], ['Zoom.pkg', 44], ['Q3 Pitch.key', 26], ['Annual Report 2025.pdf', 18]] },
  { name: 'Photos', color: '#2fbf71', children: [
    ['2025', 125], ['2023', 103], ['Portfolio Export.zip', 64]] },
  { name: 'Documents', color: '#9b5cff', children: [
    ['backup-2022-full.tar.gz', 118], ['old-laptop-photos.zip', 72], ['Presentations', 44], ['landing-v3.fig', 34]] },
  { name: 'Music', color: '#ff4fa0', children: [
    ['Albums', 199], ['Demo Session.band', 46]] },
];

const fmt = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(mb < 10 ? 1 : 0)} MB`);

// Squarified treemap (Bruls et al.) — items: [{value, ...}] sorted desc.
function squarify(items, x, y, w, h) {
  const out = [];
  const total = items.reduce((s, i) => s + i.value, 0);
  const scale = (w * h) / total;
  let rest = items.map((i) => ({ ...i, area: i.value * scale }));
  while (rest.length) {
    const short = Math.min(w, h);
    let row = [rest[0]];
    let i = 1;
    const worst = (r) => {
      const s = r.reduce((a, b) => a + b.area, 0);
      const mx = Math.max(...r.map((q) => q.area));
      const mn = Math.min(...r.map((q) => q.area));
      return Math.max((short * short * mx) / (s * s), (s * s) / (short * short * mn));
    };
    while (i < rest.length && worst([...row, rest[i]]) <= worst(row)) { row.push(rest[i]); i++; }
    const sum = row.reduce((a, b) => a + b.area, 0);
    const thick = sum / short;
    let off = 0;
    for (const r of row) {
      const len = r.area / thick;
      if (w >= h) out.push({ ...r, x, y: y + off, w: thick, h: len });
      else out.push({ ...r, x: x + off, y, w: len, h: thick });
      off += len;
    }
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    rest = rest.slice(i);
  }
  return out;
}

async function init() {
  const probe = document.createElement('canvas');
  if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  stage.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd8dde6, 0.7));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(9, 16, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 50 });
  sun.shadow.radius = 6;
  sun.shadow.bias = -0.0004;
  scene.add(sun);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.12 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // ── Build the city ──────────────────────────────────────────────────────
  const W = 16, D = 10;
  const board = new THREE.Group();
  scene.add(board);
  const blocks = [];
  const groups = DATA.map((g) => ({ ...g, value: g.children.reduce((s, c) => s + c[1], 0) }))
    .sort((a, b) => b.value - a.value);
  const top = squarify(groups, -W / 2, -D / 2, W, D);
  const maxLeaf = Math.max(...DATA.flatMap((g) => g.children.map((c) => c[1])));

  top.forEach((g, gi) => {
    const gap = 0.14;
    const gx = g.x + gap, gy = g.y + gap, gw = g.w - gap * 2, gh = g.h - gap * 2;
    const base = new THREE.Color(g.color);

    const plateMat = new THREE.MeshStandardMaterial({ color: base.clone().lerp(new THREE.Color('#ffffff'), 0.8), roughness: 0.6 });
    const plate = new THREE.Mesh(new RoundedBoxGeometry(gw, 0.16, gh, 2, 0.06), plateMat);
    plate.position.set(gx + gw / 2, 0.08, gy + gh / 2);
    plate.receiveShadow = true;
    board.add(plate);

    const kids = g.children.map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
    const inset = 0.22;
    const rects = squarify(kids, gx + inset, gy + inset, gw - inset * 2, gh - inset * 2);
    rects.forEach((r, ci) => {
      const pad = 0.07;
      const bw = Math.max(0.12, r.w - pad * 2), bd = Math.max(0.12, r.h - pad * 2);
      const height = 0.35 + 3.1 * Math.sqrt(r.value / maxLeaf);
      const geo = new RoundedBoxGeometry(bw, height, bd, 3, Math.min(0.12, bw / 4, bd / 4));
      geo.translate(0, height / 2, 0);
      const color = base.clone().lerp(new THREE.Color('#ffffff'), Math.min(0.3, ci * 0.075));
      const mat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.4 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(r.x + r.w / 2, 0.16, r.y + r.h / 2);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = {
        name: r.name, group: g.name, size: r.value, height,
        delay: gi * 0.12 + ci * 0.06, baseColor: color.clone(), lift: 0,
      };
      mesh.scale.y = reduced ? 1 : 0.001;
      board.add(mesh);
      blocks.push(mesh);
    });
  });

  // ── Sizing ──────────────────────────────────────────────────────────────
  let width = 1, heightPx = 1;
  const resize = () => {
    const r = stage.getBoundingClientRect();
    width = Math.max(1, r.width); heightPx = Math.max(1, r.height);
    renderer.setSize(width, heightPx, false);
    camera.aspect = width / heightPx;
    const fit = Math.max(1, 1.75 / camera.aspect);
    camera.userData.dist = 29 * fit;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(stage);
  resize();

  // ── Interaction ─────────────────────────────────────────────────────────
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2(9, 9);
  let pointerInside = false, dragging = false, lastX = 0, dragVel = 0;
  let yaw = -0.5, yawTarget = -0.5, tiltX = 0, tiltTarget = 0;
  let hovered = null;

  const setNdc = (e) => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  };
  const el = renderer.domElement;
  el.addEventListener('pointermove', (e) => {
    pointerInside = true;
    setNdc(e);
    tiltTarget = ndc.y * 0.06;
    if (dragging) {
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      yawTarget += dx * 0.008;
      dragVel = dx * 0.008;
    }
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return; // let touch scroll the page
    dragging = true; lastX = e.clientX; el.setPointerCapture(e.pointerId); el.style.cursor = 'grabbing';
  });
  const endDrag = () => { dragging = false; el.style.cursor = ''; };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('pointerleave', () => { pointerInside = false; ndc.set(9, 9); tiltTarget = 0; });

  // ── Loop (paused when off screen / tab hidden) ──────────────────────────
  let visible = true, running = false, t0 = performance.now(), last = t0;
  const lookAt = new THREE.Vector3(0, 0.6, 0.4);
  const tmp = new THREE.Vector3();
  const hoverTint = new THREE.Color('#ffffff');

  const frame = (now) => {
    if (!visible || document.hidden) { running = false; return; }
    running = true;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t = (now - t0) / 1000;

    if (!dragging && !reduced) {
      yawTarget += dragVel; dragVel *= 0.92;
      if (!pointerInside) yawTarget += dt * 0.06;
    }
    yaw += (yawTarget - yaw) * Math.min(1, dt * 4);
    tiltX += (tiltTarget - tiltX) * Math.min(1, dt * 3);
    board.rotation.y = yaw;

    const dist = camera.userData.dist || 29;
    camera.position.set(0, dist * (0.56 + tiltX), dist * 0.84);
    camera.lookAt(lookAt);

    // grow-in
    for (const m of blocks) {
      const u = m.userData;
      if (!reduced) {
        const p = Math.min(1, Math.max(0, (t - 0.2 - u.delay) / 0.9));
        const ease = 1 - Math.pow(1 - p, 4);
        m.scale.y = Math.max(0.001, ease);
      }
      const liftTarget = m === hovered ? 0.35 : 0;
      u.lift += (liftTarget - u.lift) * Math.min(1, dt * 10);
      m.position.y = 0.16 + u.lift;
      m.material.color.copy(u.baseColor).lerp(hoverTint, u.lift * 0.5);
    }

    // hover
    let hit = null;
    if (pointerInside && !dragging) {
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects(blocks, false);
      hit = hits.length ? hits[0].object : null;
    }
    if (hit !== hovered) {
      hovered = hit;
      el.style.cursor = hovered ? 'pointer' : (dragging ? 'grabbing' : 'grab');
      if (hovered) {
        const u = hovered.userData;
        tip.innerHTML = '';
        const b = document.createElement('b'); b.textContent = u.name;
        const s = document.createElement('span'); s.textContent = `${fmt(u.size)} · ${u.group}`;
        tip.append(b, s);
      }
      tip.classList.toggle('show', !!hovered);
    }
    if (hovered) {
      hovered.getWorldPosition(tmp);
      tmp.y += hovered.userData.height + 0.2;
      tmp.project(camera);
      tip.style.left = `${(tmp.x * 0.5 + 0.5) * width}px`;
      tip.style.top = `${(-tmp.y * 0.5 + 0.5) * heightPx}px`;
    }

    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  };

  const start = () => { if (!running && visible && !document.hidden) { last = performance.now(); requestAnimationFrame(frame); } };
  new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    if (visible) start();
  }, { threshold: 0 }).observe(stage);
  document.addEventListener('visibilitychange', start);

  renderer.render(scene, camera);
  stage.classList.add('ready');
  el.style.cursor = 'grab';
  start();
}

if (stage) init().catch((err) => console.warn('3D hero disabled, using fallback:', err)); // SVG fallback stays
