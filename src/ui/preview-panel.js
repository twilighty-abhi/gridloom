// Preview / navigator panel.
//  - Image: the current frame, crisp and fitted, plus a navigator rectangle showing the part of
//    the document visible in the main stage. Click / drag recentres the main view (touch works).
//  - Play:  loops every frame with its own duration, independent of the timeline playback.
//  - Tile:  the current frame repeated 3×3 to judge seamless patterns (optional dashed outline).
// Panel actions: preview background (checker / light / dark / custom) and zoom (Fit / 1× / 2× / 4×).
import {
  state, bus, history, h, svgIcon, segmented, contextMenu,
  registerCommand, addMenuItem, setView, compositeFrame, toImageData,
  packedToHex, packedToCss, frameIndex,
} from '../core/index.js';

const PREFS_KEY = 'gridloom:preview';
const MODES = ['image', 'play', 'tile'];
const BGS = ['checker', 'light', 'dark', 'custom'];
const ZOOMS = ['fit', '1', '2', '4'];
const ZOOM_LABEL = { fit: 'Fit', 1: '1×', 2: '2×', 4: '4×' };
const BG_COLORS = { light: '#f6f6f3', dark: '#141417' };
const DEFAULT_H = 170, MIN_H = 90;

const ICON_PLAY = svgIcon('<path d="M7 5l12 7-12 7z"/>', { size: 14, fill: 'currentColor', sw: 0 });
const ICON_PAUSE = svgIcon('<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>', { size: 14, fill: 'currentColor', sw: 0 });
const ICON_OUTLINE = svgIcon('<rect x="3" y="3" width="18" height="18" rx="1.5" opacity=".38"/><rect x="8" y="8" width="8" height="8" stroke-dasharray="2.2 2"/>', { size: 16 });

const prefs = { mode: 'image', bg: 'checker', custom: null, zoom: 'fit', outline: true, height: DEFAULT_H };

function loadPrefs() {
  try {
    const o = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (!o || typeof o !== 'object') return;
    if (MODES.includes(o.mode)) prefs.mode = o.mode;
    if (BGS.includes(o.bg)) prefs.bg = o.bg;
    if (Number.isFinite(o.custom)) prefs.custom = o.custom >>> 0;
    if (ZOOMS.includes(String(o.zoom))) prefs.zoom = String(o.zoom);
    if (typeof o.outline === 'boolean') prefs.outline = o.outline;
    if (Number.isFinite(o.height)) prefs.height = Math.round(o.height);
  } catch { /* storage unavailable or corrupt: keep defaults */ }
  if (prefs.bg === 'custom' && prefs.custom == null) prefs.bg = 'checker';
}
function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------------------------------------------------------------- module state
let panel, box, canvas, ctx, grip, seg, metaEl, playBtn, outlineBtn, bgBtn, bgChip, zoomBtn, probeA, probeB;
let layout = null;        // last draw geometry (device px): { ox, oy, s, dpr, fw, fh, tiles }
let navRect = null;       // drawn navigator rect (device px) or null when hidden
let collapsed = false, onScreen = true;
let needDraw = false, rafPending = 0;
let liveTimer = 0;

// play-mode state (independent of the timeline's playback)
let playIdx = 0, playAcc = 0, playLast = null, playRaf = 0, paused = false;

// navigator drag
let drag = null;          // { id, dx, dy, lo:[x,y], hi:[x,y] }
let gripDrag = null;      // { id, y, h }

// ---------------------------------------------------------------- composite cache (per frame)
const cache = new Map();  // frameId -> canvas(w×h)
let cacheDoc = null, cacheW = 0, cacheH = 0, scratch = null;

function invalidateAll() { cache.clear(); }
function invalidateKeys(keys) {
  if (!keys) { cache.clear(); return; }
  for (const k of keys) {
    const i = String(k).indexOf(':');
    cache.delete(i >= 0 ? String(k).slice(i + 1) : String(k));
  }
}
function frameCanvas(fid) {
  const d = state.doc;
  if (cacheDoc !== d || cacheW !== d.width || cacheH !== d.height) {
    cache.clear(); cacheDoc = d; cacheW = d.width; cacheH = d.height;
  }
  let c = cache.get(fid);
  if (c) { cache.delete(fid); cache.set(fid, c); return c; }   // LRU touch
  const n = d.width * d.height;
  if (!scratch || scratch.length !== n) scratch = new Uint32Array(n);
  compositeFrame(fid, { out: scratch });
  c = document.createElement('canvas');
  c.width = d.width; c.height = d.height;
  c.getContext('2d').putImageData(toImageData(scratch, d.width, d.height), 0, 0);
  cache.set(fid, c);
  const max = Math.max(2, Math.floor(6e6 / n));
  while (cache.size > max) cache.delete(cache.keys().next().value);
  return c;
}

// ---------------------------------------------------------------- geometry helpers
/** What the main stage shows, in doc cells. */
function stageInfo() {
  const st = document.getElementById('stage');
  const sw = st?.clientWidth || 0, sh = st?.clientHeight || 0;
  const { zoom, panX, panY } = state.view;
  const z = zoom > 0 ? zoom : 1;
  return { sw, sh, z, x0: -panX / z, y0: -panY / z, w: sw / z, h: sh / z };
}

function evToDevice(ev) {
  const r = canvas.getBoundingClientRect();
  return [(ev.clientX - r.left) * (canvas.width / (r.width || 1)), (ev.clientY - r.top) * (canvas.height / (r.height || 1))];
}
const deviceToCell = (px, py) => [(px - layout.ox) / layout.s, (py - layout.oy) / layout.s];
const inNavRect = (px, py) => !!navRect && px >= navRect.x0 && px <= navRect.x1 && py >= navRect.y0 && py <= navRect.y1;

/** Recentre the main view on doc cell (cx, cy). */
function centerOn(cx, cy, lo = [0, 0], hi = [state.doc.width, state.doc.height]) {
  const st = stageInfo();
  if (!st.sw || !st.sh) return;
  cx = clamp(cx, lo[0], hi[0]); cy = clamp(cy, lo[1], hi[1]);
  const panX = Math.round(st.sw / 2 - cx * st.z), panY = Math.round(st.sh / 2 - cy * st.z);
  if (panX !== state.view.panX || panY !== state.view.panY) setView({ panX, panY });
}

// ---------------------------------------------------------------- scheduling
const isShown = () => !collapsed && onScreen && !document.hidden;

function schedule() {
  needDraw = true;
  if (rafPending || !isShown()) return;
  rafPending = requestAnimationFrame(() => { rafPending = 0; if (needDraw && isShown()) draw(); });
}

/** Live update while a stroke is in progress (pixels:changed only fires at the end). */
function liveUpdate() {
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = 0;
    if (!state.doc) return;
    cache.delete(state.doc.activeFrame);
    schedule();
  }, 33);
}

// ---------------------------------------------------------------- drawing
let pattern = null, patternKey = '';
function checkerPattern(dpr) {
  const a = getComputedStyle(probeA).color, b = getComputedStyle(probeB).color;
  const cs = Math.max(2, Math.round(5 * dpr));
  const key = a + '|' + b + '|' + cs;
  if (pattern && patternKey === key) return pattern;
  const t = document.createElement('canvas');
  t.width = t.height = cs * 2;
  const tg = t.getContext('2d');
  tg.fillStyle = b; tg.fillRect(0, 0, cs * 2, cs * 2);
  tg.fillStyle = a; tg.fillRect(cs, 0, cs, cs); tg.fillRect(0, cs, cs, cs);
  pattern = ctx.createPattern(t, 'repeat'); patternKey = key;
  return pattern;
}

function bgCss() {
  if (prefs.bg === 'custom' && prefs.custom != null) return packedToCss(prefs.custom);
  return BG_COLORS[prefs.bg] || null;
}

function currentFrameId() {
  const d = state.doc;
  if (prefs.mode === 'play') {
    const n = d.frames.length;
    playIdx = ((playIdx % n) + n) % n;
    return d.frames[playIdx].id;
  }
  return d.activeFrame;
}

function draw() {
  needDraw = false;
  const d = state.doc;
  if (!d || !canvas) return;
  const cssW = canvas.clientWidth, cssH = canvas.clientHeight;
  if (!cssW || !cssH) { layout = null; navRect = null; return; }
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(cssW * dpr)), H = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const g = ctx;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.imageSmoothingEnabled = false;

  const tiles = prefs.mode === 'tile' ? 3 : 1;
  const fw = d.width, fh = d.height, cw = fw * tiles, ch = fh * tiles;
  let s;
  if (prefs.zoom === 'fit') {
    const pad = Math.round(8 * dpr);
    s = Math.min((W - pad * 2) / cw, (H - pad * 2) / ch);
    s = s >= 1 ? Math.floor(s) : Math.max(s, 0.01);      // integer scale whenever it fits
  } else {
    s = Math.max(1, Math.round(Number(prefs.zoom) * dpr));
  }
  const dw = cw * s, dh = ch * s;
  const ox = Math.round((W - dw) / 2), oy = Math.round((H - dh) / 2);
  layout = { ox, oy, s, dpr, fw, fh, tiles };

  // background
  const vx0 = Math.max(0, ox), vy0 = Math.max(0, oy);
  const vx1 = Math.min(W, Math.round(ox + dw)), vy1 = Math.min(H, Math.round(oy + dh));
  if (prefs.bg === 'checker') {
    const p = checkerPattern(dpr);
    try { p.setTransform(new DOMMatrix([1, 0, 0, 1, ox, oy])); } catch { /* older engines */ }
    g.fillStyle = p;
    if (vx1 > vx0 && vy1 > vy0) g.fillRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  } else {
    g.fillStyle = bgCss() || '#808080';
    g.fillRect(0, 0, W, H);
  }

  // image (tiles snapped to whole device pixels so there are no seams)
  const src = frameCanvas(currentFrameId());
  for (let ty = 0; ty < tiles; ty++) {
    const y0 = Math.round(oy + ty * fh * s), y1 = Math.round(oy + (ty + 1) * fh * s);
    if (y1 <= 0 || y0 >= H) continue;
    for (let tx = 0; tx < tiles; tx++) {
      const x0 = Math.round(ox + tx * fw * s), x1 = Math.round(ox + (tx + 1) * fw * s);
      if (x1 <= 0 || x0 >= W) continue;
      g.drawImage(src, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    }
  }

  // tile mode: dashed outline around the centre tile
  if (tiles === 3 && prefs.outline) {
    const x0 = Math.round(ox + fw * s), y0 = Math.round(oy + fh * s);
    const x1 = Math.round(ox + 2 * fw * s), y1 = Math.round(oy + 2 * fh * s);
    const lw = Math.max(1, Math.round(dpr)), off = (lw % 2) / 2;
    const dash = Math.max(2, Math.round(4 * dpr));
    g.lineWidth = lw;
    g.setLineDash([dash, dash]);
    g.lineDashOffset = 0; g.strokeStyle = 'rgba(255,255,255,.95)';
    g.strokeRect(x0 + off, y0 + off, x1 - x0 - lw, y1 - y0 - lw);
    g.lineDashOffset = dash; g.strokeStyle = 'rgba(0,0,0,.85)';
    g.strokeRect(x0 + off, y0 + off, x1 - x0 - lw, y1 - y0 - lw);
    g.setLineDash([]); g.lineDashOffset = 0;
  }

  navRect = null;
  if (prefs.mode === 'image') drawNavigator(g, { ox, oy, s, dpr, fw, fh, dw, dh });
  updateCursor();
}

function drawNavigator(g, { ox, oy, s, dpr, fw, fh, dw, dh }) {
  const st = stageInfo();
  if (!st.sw || !st.sh) return;
  const eps = 1e-6;
  const whole = st.x0 <= eps && st.y0 <= eps && st.x0 + st.w >= fw - eps && st.y0 + st.h >= fh - eps;
  if (whole) return;
  // visible part of the doc (clamped to its bounds)
  const ix0 = Math.max(0, st.x0), iy0 = Math.max(0, st.y0);
  const ix1 = Math.min(fw, st.x0 + st.w), iy1 = Math.min(fh, st.y0 + st.h);
  const cx0 = ox, cy0 = oy, cx1 = Math.round(ox + dw), cy1 = Math.round(oy + dh);
  g.save();
  g.fillStyle = 'rgba(8,8,12,.36)';
  g.beginPath();
  g.rect(cx0, cy0, cx1 - cx0, cy1 - cy0);
  if (ix1 > ix0 && iy1 > iy0) {
    const rx0 = Math.round(ox + ix0 * s), ry0 = Math.round(oy + iy0 * s);
    const rx1 = Math.round(ox + ix1 * s), ry1 = Math.round(oy + iy1 * s);
    g.rect(rx0, ry0, rx1 - rx0, ry1 - ry0);
    g.fill('evenodd');
    const aw = Math.max(1, Math.round(1.5 * dpr));
    const rw = Math.max(aw, rx1 - rx0), rh = Math.max(aw, ry1 - ry0);
    g.lineJoin = 'miter';
    g.strokeStyle = 'rgba(0,0,0,.55)';
    g.lineWidth = aw + Math.round(2 * dpr);
    g.strokeRect(rx0 + aw / 2, ry0 + aw / 2, rw - aw, rh - aw);
    g.strokeStyle = '#ff5b37';
    g.lineWidth = aw;
    g.strokeRect(rx0 + aw / 2, ry0 + aw / 2, rw - aw, rh - aw);
    navRect = { x0: rx0, y0: ry0, x1: rx0 + rw, y1: ry0 + rh };
  } else {
    g.fill();   // the view is entirely off the document
  }
  g.restore();
}

// ---------------------------------------------------------------- play loop
const frameDur = (f) => Math.max(10, Number(f?.duration) || 100);
const shouldAnimate = () => prefs.mode === 'play' && !paused && isShown() && (state.doc?.frames.length || 0) > 1;

function updateLoop() {
  if (shouldAnimate()) {
    if (!playRaf) { playLast = null; playRaf = requestAnimationFrame(tick); }
  } else if (playRaf) {
    cancelAnimationFrame(playRaf); playRaf = 0;
  }
}

function tick(t) {
  playRaf = 0;
  if (!shouldAnimate()) return;
  const frames = state.doc.frames, n = frames.length;
  if (playLast == null) playLast = t;
  let dt = t - playLast; playLast = t;
  if (dt < 0 || dt > 1000) dt = 0;           // after a stall, don't fast-forward
  playIdx = ((playIdx % n) + n) % n;
  playAcc += dt;
  let changed = false, guard = 0;
  while (playAcc >= frameDur(frames[playIdx])) {
    playAcc -= frameDur(frames[playIdx]);
    playIdx = (playIdx + 1) % n; changed = true;
    if (++guard > n * 4) { playAcc = 0; break; }
  }
  if (changed) { updateCounter(); draw(); }
  playRaf = requestAnimationFrame(tick);
}

function updateCounter() {
  const n = state.doc?.frames.length || 1;
  metaEl.textContent = `frame ${(((playIdx % n) + n) % n) + 1}/${n}`;
}

function setPaused(p) {
  paused = !!p;
  if (!paused) playAcc = 0;
  updateMeta(); updateLoop();
}

// ---------------------------------------------------------------- UI state sync
function updateMeta() {
  const d = state.doc;
  if (!d || !metaEl) return;
  const m = prefs.mode;
  playBtn.hidden = m !== 'play';
  outlineBtn.hidden = m !== 'tile';
  if (m === 'play') {
    const n = d.frames.length;
    updateCounter();
    playBtn.disabled = n < 2;
    const playing = !paused && n > 1;
    playBtn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    playBtn.title = playing ? 'Pause preview' : 'Play preview';
    playBtn.setAttribute('aria-label', playBtn.title);
  } else if (m === 'tile') {
    metaEl.textContent = '3×3';
    outlineBtn.setAttribute('aria-pressed', String(prefs.outline));
  } else {
    metaEl.textContent = `${d.width}×${d.height}`;
  }
  const titles = {
    image: 'Preview — click or drag to move the canvas view (arrow keys pan)',
    play: 'Animation preview — click to pause or resume',
    tile: 'Tiled preview — the current frame repeated 3×3',
  };
  canvas.title = titles[m];
  canvas.setAttribute('aria-label', titles[m]);
  box.classList.toggle('pv-nav', m === 'image');
  box.classList.toggle('pv-play', m === 'play');
}

function updateActions() {
  bgChip.className = 'pv-chip' + (prefs.bg === 'checker' ? ' pv-chip-checker' : '');
  bgChip.style.background = prefs.bg === 'checker' ? '' : (bgCss() || '');
  const bgName = { checker: 'Checkerboard', light: 'Light', dark: 'Dark', custom: 'Custom ' + (prefs.custom != null ? packedToHex(prefs.custom) : '') }[prefs.bg];
  bgBtn.title = `Preview background: ${bgName}`;
  bgBtn.setAttribute('aria-label', bgBtn.title);
  zoomBtn.textContent = ZOOM_LABEL[prefs.zoom];
  zoomBtn.title = `Preview zoom: ${ZOOM_LABEL[prefs.zoom]} — click to cycle, right-click for options`;
  zoomBtn.setAttribute('aria-label', `Preview zoom ${ZOOM_LABEL[prefs.zoom]}`);
}

function updateCursor() {
  if (!canvas) return;
  canvas.classList.toggle('pv-grabbing', !!drag);
}

function setMode(m) {
  if (!MODES.includes(m) || !state.doc) return;
  if (m === 'play' && prefs.mode !== 'play') {
    playIdx = Math.max(0, frameIndex(state.doc.activeFrame));
    playAcc = 0; paused = false;
  }
  if (drag) endDrag();
  prefs.mode = m;
  seg?.set(m);
  savePrefs();
  updateMeta(); updateLoop(); schedule();
  bus.emit('preview:mode', m);
}

function setBg(bg) {
  if (!BGS.includes(bg)) return;
  prefs.bg = bg; savePrefs(); updateActions(); schedule();
}
function setZoom(z) {
  z = String(z);
  if (!ZOOMS.includes(z)) return;
  prefs.zoom = z; savePrefs(); updateActions(); schedule();
}

function maxHeight() { return Math.max(MIN_H, Math.min(600, Math.round(window.innerHeight * 0.75))); }
/** Show prefs.height, clamped to what fits the window (the stored preference is kept). */
function applyHeight() {
  const px = clamp(prefs.height, MIN_H, maxHeight());
  box.style.height = px + 'px';
  grip.setAttribute('aria-valuenow', String(px));
  grip.setAttribute('aria-valuemax', String(maxHeight()));
  schedule();
}
function setHeight(px, save = true) {
  prefs.height = clamp(Math.round(px), MIN_H, maxHeight());
  applyHeight();
  if (save) savePrefs();
}

function revealPanel() {
  if (panel?.classList.contains('collapsed')) panel.querySelector('.panel-head h2')?.click();
}

// ---------------------------------------------------------------- menus in the panel head
function openBgMenu() {
  const r = bgBtn.getBoundingClientRect();
  const items = [
    { label: 'Checkerboard', checked: prefs.bg === 'checker', run: () => setBg('checker') },
    { label: 'Light', checked: prefs.bg === 'light', run: () => setBg('light') },
    { label: 'Dark', checked: prefs.bg === 'dark', run: () => setBg('dark') },
    { separator: true },
  ];
  const prim = state.primary >>> 0;
  if (prefs.custom != null && prefs.custom !== prim) {
    items.push({ label: 'Custom color', shortcut: packedToHex(prefs.custom), checked: prefs.bg === 'custom', run: () => setBg('custom') });
  }
  items.push({
    label: 'Primary color', shortcut: packedToHex(prim),
    checked: prefs.bg === 'custom' && prefs.custom === prim,
    run: () => { prefs.custom = prim; setBg('custom'); },
  });
  contextMenu(r.left, r.bottom + 4, items);
}

function openZoomMenu(x, y) {
  contextMenu(x, y, ZOOMS.map((z) => ({
    label: z === 'fit' ? 'Fit to panel' : `${z}× (actual pixels ×${z})`,
    checked: prefs.zoom === z, run: () => setZoom(z),
  })));
}

// ---------------------------------------------------------------- navigator pointer handling
function endDrag() {
  if (!drag) return;
  try { canvas.releasePointerCapture(drag.id); } catch { /* not captured */ }
  drag = null;
  updateCursor();
}

function onPointerDown(ev) {
  if (!layout || drag || !state.doc || prefs.mode !== 'image') return;
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  ev.preventDefault();
  canvas.focus({ preventScroll: true });
  const [px, py] = evToDevice(ev);
  const [cx, cy] = deviceToCell(px, py);
  const st = stageInfo();
  const ccx = st.x0 + st.w / 2, ccy = st.y0 + st.h / 2;   // current view centre (cells)
  let dx = 0, dy = 0;
  if (inNavRect(px, py)) { dx = cx - ccx; dy = cy - ccy; }  // grab the rectangle where it was clicked
  const d = state.doc;
  drag = { id: ev.pointerId, dx, dy, lo: [Math.min(0, ccx), Math.min(0, ccy)], hi: [Math.max(d.width, ccx), Math.max(d.height, ccy)] };
  try { canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic or already released */ }
  updateCursor();
  centerOn(cx - dx, cy - dy, drag.lo, drag.hi);
}

function onPointerMove(ev) {
  if (!layout) return;
  const [px, py] = evToDevice(ev);
  if (drag && ev.pointerId === drag.id) {
    ev.preventDefault();
    const [cx, cy] = deviceToCell(px, py);
    centerOn(cx - drag.dx, cy - drag.dy, drag.lo, drag.hi);
    return;
  }
  if (!drag) canvas.classList.toggle('pv-over-rect', prefs.mode === 'image' && inNavRect(px, py));
}

function onPointerUp(ev) {
  if (drag && ev.pointerId === drag.id) endDrag();
}

function onCanvasKey(e) {
  if (prefs.mode === 'play' && (e.key === ' ' || e.key === 'Enter')) {
    e.preventDefault(); e.stopPropagation();
    if ((state.doc?.frames.length || 0) > 1) setPaused(!paused);
    return;
  }
  if (prefs.mode !== 'image') return;
  let dx = 0, dy = 0;
  if (e.key === 'ArrowLeft') dx = -1; else if (e.key === 'ArrowRight') dx = 1;
  else if (e.key === 'ArrowUp') dy = -1; else if (e.key === 'ArrowDown') dy = 1;
  else return;
  e.preventDefault(); e.stopPropagation();
  const st = stageInfo(); const f = e.shiftKey ? 0.5 : 0.1;
  setView({ panX: Math.round(state.view.panX - dx * st.sw * f), panY: Math.round(state.view.panY - dy * st.sh * f) });
}

// ---------------------------------------------------------------- resize grip
function onGripDown(ev) {
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  ev.preventDefault();
  gripDrag = { id: ev.pointerId, y: ev.clientY, h: box.offsetHeight };
  try { grip.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  grip.classList.add('pv-active');
}
function onGripMove(ev) {
  if (!gripDrag || ev.pointerId !== gripDrag.id) return;
  ev.preventDefault();
  setHeight(gripDrag.h + (ev.clientY - gripDrag.y), false);
}
function onGripUp(ev) {
  if (!gripDrag || ev.pointerId !== gripDrag.id) return;
  try { grip.releasePointerCapture(gripDrag.id); } catch { /* ignore */ }
  gripDrag = null;
  grip.classList.remove('pv-active');
  savePrefs();
}
function onGripKey(e) {
  const step = e.shiftKey ? 40 : 10;
  let v = null;
  if (e.key === 'ArrowUp') v = prefs.height - step;
  else if (e.key === 'ArrowDown') v = prefs.height + step;
  else if (e.key === 'Home') v = MIN_H;
  else if (e.key === 'End') v = maxHeight();
  else if (e.key === 'Enter') v = DEFAULT_H;
  if (v == null) return;
  e.preventDefault(); e.stopPropagation();
  setHeight(v, true);
}

// ---------------------------------------------------------------- init
export function init() {
  panel = document.getElementById('panel-preview');
  const body = panel?.querySelector('.panel-body');
  const actions = panel?.querySelector('.panel-actions');
  if (!panel || !body || !actions) return;
  loadPrefs();

  // panel actions: background + zoom
  bgChip = h('span', { class: 'pv-chip' });
  bgBtn = h('button', { type: 'button', class: 'icon-btn pv-act', 'aria-haspopup': 'menu', on: { click: openBgMenu } }, bgChip);
  zoomBtn = h('button', {
    type: 'button', class: 'icon-btn pv-act pv-zoom',
    on: {
      click: () => setZoom(ZOOMS[(ZOOMS.indexOf(prefs.zoom) + 1) % ZOOMS.length]),
      contextmenu: (e) => { e.preventDefault(); openZoomMenu(e.clientX, e.clientY); },
    },
  });
  actions.append(bgBtn, zoomBtn);

  // mode bar
  seg = segmented({
    choices: [
      { value: 'image', label: 'Image', title: 'Current frame with navigator' },
      { value: 'play', label: 'Play', title: 'Loop all frames with their durations' },
      { value: 'tile', label: 'Tile', title: 'Repeat the frame 3×3 to check seamless patterns' },
    ],
    value: prefs.mode, onChange: (v) => setMode(v), ariaLabel: 'Preview mode',
  });
  seg.el.classList.add('pv-seg');
  playBtn = h('button', { type: 'button', class: 'icon-btn pv-mini', on: { click: () => setPaused(!paused) } });
  outlineBtn = h('button', {
    type: 'button', class: 'icon-btn pv-mini', html: ICON_OUTLINE,
    title: 'Outline the centre tile', 'aria-label': 'Outline the centre tile',
    on: { click: () => { prefs.outline = !prefs.outline; savePrefs(); updateMeta(); schedule(); } },
  });
  metaEl = h('span', { class: 'pv-meta mono', 'aria-live': 'off' });
  const bar = h('div', { class: 'pv-bar' }, seg.el, h('div', { class: 'pv-info' }, playBtn, outlineBtn, metaEl));

  // preview box
  canvas = h('canvas', { class: 'pv-canvas', tabindex: 0 });
  ctx = canvas.getContext('2d');
  probeA = h('i', { class: 'pv-probe pv-probe-a', 'aria-hidden': 'true' });
  probeB = h('i', { class: 'pv-probe pv-probe-b', 'aria-hidden': 'true' });
  box = h('div', { class: 'pv-box' }, canvas, probeA, probeB);
  grip = h('div', {
    class: 'pv-grip', role: 'separator', tabindex: 0, 'aria-orientation': 'horizontal',
    'aria-label': 'Resize preview', 'aria-valuemin': String(MIN_H),
    title: 'Drag to resize · double-click to reset',
  });
  body.append(h('div', { class: 'pv-root' }, bar, box, grip));

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('lostpointercapture', (ev) => { if (drag && ev.pointerId === drag.id) endDrag(); });
  canvas.addEventListener('pointerleave', () => { if (!drag) canvas.classList.remove('pv-over-rect'); });
  canvas.addEventListener('keydown', onCanvasKey);
  // play mode: click (not pointerdown, so a touch scroll over the preview doesn't toggle) pauses/resumes
  canvas.addEventListener('click', () => {
    if (prefs.mode === 'play' && (state.doc?.frames.length || 0) > 1) setPaused(!paused);
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  grip.addEventListener('pointerdown', onGripDown);
  grip.addEventListener('pointermove', onGripMove);
  grip.addEventListener('pointerup', onGripUp);
  grip.addEventListener('pointercancel', onGripUp);
  grip.addEventListener('dblclick', () => setHeight(DEFAULT_H, true));
  grip.addEventListener('keydown', onGripKey);

  prefs.height = clamp(prefs.height, MIN_H, 600);
  applyHeight();
  updateActions();

  // visibility: collapsed panel, drawer closed / scrolled away, hidden tab
  collapsed = panel.classList.contains('collapsed');
  new MutationObserver(() => {
    const c = panel.classList.contains('collapsed');
    if (c === collapsed) return;
    collapsed = c;
    if (collapsed && drag) endDrag();
    updateLoop();
    if (!collapsed) schedule();
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      onScreen = !!e?.isIntersecting;
      updateLoop();
      if (onScreen && needDraw) schedule();
    }).observe(box);
  }
  document.addEventListener('visibilitychange', () => { updateLoop(); if (!document.hidden && needDraw) schedule(); });
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => schedule());
    ro.observe(box);
    const st = document.getElementById('stage');
    if (st) ro.observe(st);
  }
  window.addEventListener('resize', applyHeight);
  // theme switches change the checkerboard colours
  const themeChanged = () => { pattern = null; schedule(); };
  new MutationObserver(themeChanged).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeChanged); } catch { /* ignore */ }

  // document / view events
  bus.on('doc:new', () => { invalidateAll(); playIdx = 0; playAcc = 0; if (drag) endDrag(); updateMeta(); updateLoop(); schedule(); });
  bus.on('doc:changed', () => { invalidateAll(); updateMeta(); updateLoop(); schedule(); });
  // setActiveFrame() emits frame:active and then pixels:changed{keys:null} although no pixel changed;
  // skip that one null so cached frame composites survive frame switches / timeline playback.
  let frameSwitch = false;
  bus.on('pixels:changed', (p) => {
    const keys = p?.keys ?? null;
    if (!(keys === null && frameSwitch)) invalidateKeys(keys);
    frameSwitch = false;
    schedule();
  });
  bus.on('frame:active', () => {
    frameSwitch = true;
    queueMicrotask(() => { frameSwitch = false; });
    if (prefs.mode !== 'play') schedule();
  });
  bus.on('view:changed', () => { if (prefs.mode === 'image') schedule(); });
  bus.on('render', () => { if (history.isPending()) liveUpdate(); });
  bus.on('app:ready', () => { updateMeta(); schedule(); });

  // commands: View ▸ Preview ▸ Image / Play / Tile
  const defs = [
    ['image', 'Preview: Image', 'navigator minimap current frame'],
    ['play', 'Preview: Play animation', 'animation loop frames'],
    ['tile', 'Preview: Tile 3×3', 'seamless pattern repeat tiled'],
  ];
  defs.forEach(([m, label, keywords], i) => {
    const id = `view.previewMode.${m}`;
    registerCommand({ id, label, keywords: 'preview ' + keywords, checked: () => prefs.mode === m, run: () => { setMode(m); revealPanel(); } });
    addMenuItem('view', { command: id, group: 'preview', submenu: 'Preview', order: 10 + i });
  });

  if (prefs.mode === 'play' && state.doc) playIdx = Math.max(0, frameIndex(state.doc.activeFrame));
  updateMeta();
  updateLoop();
  schedule();
}
