// Viewport — the canvas stage.
//
// Owns #stage (image canvas + overlay canvas + floating zoom pill) and #statusbar.
//  - Image canvas: checker / craft backgrounds, onion skins, the composited frame (plain squares or a
//    cell style), tile preview copies, grid, doc border, symmetry guides. Redrawn on 'render'.
//  - Overlay canvas: selection marching ants, the active tool's drawOverlay(), hover / brush cursor,
//    zoom-tool rectangle. Redrawn on 'render' and on its own (hover moves, ants animation) without
//    touching the image canvas.
// The active frame is composited into an offscreen canvas only when pixels / doc / frame changed (or a
// pixel edit is pending, i.e. a stroke is in progress) — pan, zoom and hover never re-composite.
// Cell styles are rendered with a constant number of GPU draws (nearest upscale + pattern masks) into a
// cache that covers the visible cells plus a margin; panning just blits it, strokes update dirty rects.
import {
  state, bus, requestRender, history, paint,
  registerTool, registerCommand, addMenuItem, getTool, formatShortcut, commands,
  setView, setHover, svgIcon, h, isTyping, toast,
  compositeFrame, frameIndex, packedToHex, packedToCss, blendPixel, getCelIfExists,
  openDialog, numberField, toggleField, stageInsets,
} from '../core/index.js';

// ---------------------------------------------------------------------------------------------
// constants
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 160;
const ZOOM_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128];
const STYLE_MIN_ZOOM = 4;     // cell styles below this fall back to plain squares
const GRID_MIN_ZOOM = 6;      // minor cell lines
const MAJOR_MIN_ZOOM = 2;     // major lines
const KEEP_VISIBLE = 40;      // px of the doc that always stays on screen
const TILE_ALPHA = 0.55;      // opacity of the outer copies in tile preview
const MAX_CACHE_DIM = 8192;
const MAX_CACHE_PX = 16e6;   // iOS Safari refuses canvases above ~16.7M px
const TAU = Math.PI * 2;
const CELL_STYLES = [
  { id: 'square', label: 'Square cells' },
  { id: 'rounded', label: 'Rounded cells' },
  { id: 'round', label: 'Dot cells (LED)' },
  { id: 'bead', label: 'Bead cells' },
  { id: 'stitch', label: 'Cross-stitch cells' },
];
const STYLE_IDS = CELL_STYLES.map((s) => s.id);
const CENTRE_ONLY = [[0, 0]];
const TILE_COPIES = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [0, 0]];

const ICON = {
  hand: svgIcon('<path d="M8 13V5.6a1.6 1.6 0 0 1 3.2 0V11"/><path d="M11.2 10.6V4.1a1.6 1.6 0 0 1 3.2 0v6.5"/><path d="M14.4 10.6V5.8a1.6 1.6 0 0 1 3.2 0V12"/><path d="M17.6 9.6a1.6 1.6 0 0 1 3.2 0V14a7 7 0 0 1-7 7h-1.4a6 6 0 0 1-4.5-2L3.6 15.4a1.65 1.65 0 0 1 2.5-2.15L8 15"/>'),
  zoom: svgIcon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.9-4.9"/><path d="M10.5 7.8v5.4M7.8 10.5h5.4"/>'),
  zoomIn: svgIcon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.9-4.9"/><path d="M10.5 7.8v5.4M7.8 10.5h5.4"/>'),
  zoomOut: svgIcon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.9-4.9"/><path d="M7.8 10.5h5.4"/>'),
  fit: svgIcon('<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>'),
  actual: svgIcon('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 9.5l1.5-1V16M14 9.5l1.5-1V16"/>'),
  grid: svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>'),
  majorGrid: svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18M12 3v18" stroke-width="2.4"/>'),
  tile: svgIcon('<rect x="8.5" y="8.5" width="7" height="7" rx="1"/><path d="M3 8.5h3M3 15.5h3M18 8.5h3M18 15.5h3M8.5 3v3M15.5 3v3M8.5 18v3M15.5 18v3"/>'),
  checker: svgIcon('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16" stroke-opacity=".35"/><path d="M4.8 4.8h7.2v7.2H4.8zM12 12h7.2v7.2H12z" fill="currentColor" stroke="none"/>'),
  onion: svgIcon('<rect x="3" y="7" width="11" height="11" rx="1.5" stroke-opacity=".45"/><rect x="6.5" y="5" width="11" height="11" rx="1.5" stroke-opacity=".7"/><rect x="10" y="3" width="11" height="11" rx="1.5"/>'),
  symmetry: svgIcon('<path d="M12 3v18" stroke-dasharray="2.5 2.5"/><path d="M9 7L4 12l5 5V7zM15 7l5 5-5 5V7z"/>'),
  style: svgIcon('<circle cx="7.5" cy="7.5" r="3"/><circle cx="16.5" cy="7.5" r="3"/><circle cx="7.5" cy="16.5" r="3"/><circle cx="16.5" cy="16.5" r="3"/>'),
  settings: svgIcon('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  minus: svgIcon('<path d="M6 12h12"/>', { size: 16, sw: 2 }),
  plus: svgIcon('<path d="M12 6v12M6 12h12"/>', { size: 16, sw: 2 }),
  cross: svgIcon('<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/><circle cx="12" cy="12" r="1.6"/>', { size: 12, sw: 2 }),
};

// ---------------------------------------------------------------------------------------------
// module state
let stage = null, imgCv = null, ovlCv = null, imgG = null, ovlG = null;
let pill = null, pillVal = null;
const sb = {};
let W = 0, H = 0, Wd = 0, Hd = 0, dpr = 1;     // stage size in CSS px / device px
let stageRect = { left: 0, top: 0 };
let needFit = true;
let lastDocW = 0, lastDocH = 0;
let theme = null;
let inited = false;

// input
const touches = new Map();        // touch pointerId -> {x,y} (stage css px)
let gesture = null;               // see startXxx() below
let spaceDown = false, altDown = false;
let pointerInside = false;
let lastPointer = null, lastPointerType = 'mouse';
let lastTrackpad = -1e9;
let safariPinch = null;

// overlay / ants scheduling
let ovlRaf = 0;
let antsPhase = 0, antsRaf = 0, antsLast = 0;
const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/** Viewport geometry for tools (CONTRACT: drawOverlay(g, vp)). Live getters: always current. */
const vp = {
  get zoom() { return state.view.zoom; },
  get ox() { return Math.round(state.view.panX * dpr) / dpr; },
  get oy() { return Math.round(state.view.panY * dpr) / dpr; },
  get width() { return W; },
  get height() { return H; },
  get dpr() { return dpr; },
  /** top-left of cell (cx, cy) in stage CSS px */
  toScreen(cx, cy) { const z = state.view.zoom; return [vp.ox + cx * z, vp.oy + cy * z]; },
  /** stage CSS px -> float cell coords */
  toCell(sx, sy) { const z = state.view.zoom; return [(sx - vp.ox) / z, (sy - vp.oy) / z]; },
};

// ---------------------------------------------------------------------------------------------
// public API
export function getViewport() { return vp; }

/** Fit the document into the stage (≈10% padding), centred; integer zoom when ≥ 1 for crisp cells. */
export function fitToScreen() {
  const d = state.doc;
  if (!d) return;
  if (!W || !H) { needFit = true; return; }
  needFit = false;
  // fit into the part of the stage the floating glass chrome leaves free
  const ins = stageInsets();
  const fw = Math.max(80, W - ins.left - ins.right), fh = Math.max(80, H - ins.top - ins.bottom);
  let z = Math.min((fw * 0.86) / d.width, (fh * 0.86) / d.height);
  if (z >= 1) z = Math.floor(z);
  z = clampZoom(z);
  const panX = Math.round(ins.left + (fw - d.width * z) / 2), panY = Math.round(ins.top + (fh - d.height * z) / 2);
  setView({ zoom: z, panX, panY });
}

/** Zoom to `z` keeping the stage point `anchor` ({x,y} CSS px, default: stage centre) fixed. */
function freeCentre() {
  const ins = stageInsets();
  return { x: ins.left + (W - ins.left - ins.right) / 2, y: ins.top + (H - ins.top - ins.bottom) / 2 };
}
export function setZoom(z, anchor = null) {
  const a = anchor || freeCentre();
  zoomAt(z, a.x, a.y);
}
export function zoomIn(anchor = null) { stepZoom(+1, anchor || freeCentre()); }
export function zoomOut(anchor = null) { stepZoom(-1, anchor || freeCentre()); }
export function panBy(dx, dy) { const v = state.view; applyView(v.zoom, v.panX + dx, v.panY + dy); }
/** Centre the stage on doc cell coords (floats allowed). */
export function centerOn(cx, cy) { const z = state.view.zoom, c = freeCentre(); applyView(z, c.x - cx * z, c.y - cy * z); }
/** Visible part of the doc plane in (float) cell coords. */
export function getVisibleRect() {
  const [x0, y0] = vp.toCell(0, 0), [x1, y1] = vp.toCell(W, H);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** Client (page) coords -> float cell coords. */
export function clientToCell(clientX, clientY) {
  refreshRect();
  return vp.toCell(clientX - stageRect.left, clientY - stageRect.top);
}
/** Force a re-composite on the next render (for modules that mutate cels without history/events). */
export function invalidate() { compDirty = true; onionCache.clear(); requestRender(); }
/** The composited active frame as currently displayed (Uint32Array, row-major; do not mutate). */
export function getComposite() {
  if (state.doc && (compDirty || !comp.valid || comp.w !== state.doc.width || comp.h !== state.doc.height || history.isPending())) ensureComposite();
  return comp.cur;
}
/** Render counters (for diagnostics / tests). */
export const stats = { renders: 0, overlays: 0, composites: 0, partials: 0, styleBuilds: 0, styleUpdates: 0 };

// ---------------------------------------------------------------------------------------------
// init
export function init() {
  if (inited) return;
  stage = document.getElementById('stage');
  if (!stage) { console.warn('[viewport] #stage not found'); return; }
  inited = true;
  stage.classList.add('vp-stage');
  imgCv = h('canvas', { class: 'vp-canvas vp-img', 'aria-hidden': 'true' });
  ovlCv = h('canvas', { class: 'vp-canvas vp-ovl', role: 'img', 'aria-label': 'Drawing canvas' });
  imgG = imgCv.getContext('2d');
  ovlG = ovlCv.getContext('2d');
  buildPill();
  stage.append(imgCv, ovlCv, pill);
  buildStatusbar();
  readTheme();
  bindInput();
  bindEvents();
  registerViewTools();
  registerViewCommands();

  dpr = window.devicePixelRatio || 1;
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => measure()).observe(stage);
  }
  window.addEventListener('resize', () => measure());
  watchDpr();
  watchTheme();
  needFit = true;
  compDirty = true;
  if (state.doc) { lastDocW = state.doc.width; lastDocH = state.doc.height; }
  measure();
  updStatusAll();
  updZoomUI();
  updateCursor();
  ensureAnts();
}

// ---------------------------------------------------------------------------------------------
// sizing / DPR / theme
function measure() {
  if (!stage) return;
  const r = stage.getBoundingClientRect();
  const ndpr = window.devicePixelRatio || 1;
  const cw = r.width, ch = r.height;
  const nWd = Math.max(0, Math.round(cw * ndpr)), nHd = Math.max(0, Math.round(ch * ndpr));
  stageRect = { left: r.left, top: r.top };
  if (cw === W && ch === H && ndpr === dpr && nWd === Wd && nHd === Hd && imgCv.width === nWd) return;
  const oldW = W, oldH = H;
  if (ndpr !== dpr) { dpr = ndpr; patternCache.clear(); styleCache.key = ''; checkerPat = null; curCache.key = ''; }
  W = cw; H = ch; Wd = nWd; Hd = nHd;
  if (imgCv.width !== Wd || imgCv.height !== Hd) {
    imgCv.width = ovlCv.width = Wd;
    imgCv.height = ovlCv.height = Hd;
  }
  if (!W || !H || !state.doc) return;
  if (needFit) fitToScreen();
  else if (oldW && oldH && (oldW !== W || oldH !== H)) {
    // keep whatever was in the middle of the stage in the middle
    const v = state.view;
    applyView(v.zoom, v.panX + (W - oldW) / 2, v.panY + (H - oldH) / 2);
  }
  renderAll(); // synchronous: a resized canvas is blank until redrawn
}

function watchDpr() {
  if (typeof matchMedia !== 'function') return;
  const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  const on = () => { mq.removeEventListener?.('change', on); measure(); watchDpr(); };
  mq.addEventListener?.('change', on);
}

function parseRgb(s) {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s || '');
  return m ? [+m[1], +m[2], +m[3]] : null;
}

function readTheme() {
  const bg = parseRgb(getComputedStyle(stage).backgroundColor) || [220, 220, 216];
  const lum = (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255;
  const dark = lum < 0.45;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff5b37';
  const next = {
    dark, accent, key: (dark ? 'd' : 'l') + accent,
    checkA: dark ? '#4a4a51' : '#f5f5f3',
    checkB: dark ? '#3b3b41' : '#dededa',
    shadow: dark ? 'rgba(0,0,0,0.7)' : 'rgba(0,0,0,0.24)',
    border: dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.22)',
    grid: dark ? '255,255,255' : '0,0,0',
    peg: dark ? ['#2a2c31', '#3c3f47', '#5c606b'] : ['#eceef1', '#d2d5dc', '#ffffff'],
  };
  const changed = !theme || theme.key !== next.key;
  theme = next;
  if (changed) { patternCache.clear(); styleCache.key = ''; checkerPat = null; }
  return changed;
}

function watchTheme() {
  const onChange = () => { if (readTheme()) requestRender(); };
  new MutationObserver(onChange).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  new MutationObserver(onChange).observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', onChange);
}

// ---------------------------------------------------------------------------------------------
// view math
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clamp01 = (v) => clamp(v, 0, 1);
function clampZoom(z) { return Number.isFinite(z) ? clamp(z, MIN_ZOOM, MAX_ZOOM) : 1; }

function clampPan(z, px, py) {
  const d = state.doc;
  if (!d || !W || !H) return [px, py];
  const dw = d.width * z, dh = d.height * z;
  const mx = Math.min(KEEP_VISIBLE, dw, W), my = Math.min(KEEP_VISIBLE, dh, H);
  return [clamp(px, mx - dw, W - mx), clamp(py, my - dh, H - my)];
}

/** Set zoom + pan (clamped). Emits view:changed only when something changed. */
function applyView(z, px, py) {
  z = clampZoom(z);
  [px, py] = clampPan(z, px, py);
  const v = state.view;
  if (z === v.zoom && px === v.panX && py === v.panY) return;
  setView({ zoom: z, panX: px, panY: py });
}

function zoomAt(z, sx, sy) {
  const v = state.view;
  z = clampZoom(z);
  const fx = (sx - v.panX) / v.zoom, fy = (sy - v.panY) / v.zoom;
  applyView(z, sx - fx * z, sy - fy * z);
}

function nextStep(z, dir) {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z * 1.0001) ?? MAX_ZOOM;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < z / 1.0001) return ZOOM_STEPS[i];
  return MIN_ZOOM;
}
function stepZoom(dir, anchor) { zoomAt(nextStep(state.view.zoom, dir), anchor.x, anchor.y); }

/** Anchor for keyboard zoom: the pointer when it's over the canvas, else the stage centre. */
function kbdAnchor() {
  return pointerInside && lastPointer && lastPointerType !== 'touch' ? lastPointer : freeCentre();
}

function zoomToRect(x0, y0, x1, y1) {
  const rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
  if (rw < 2 || rh < 2) return;
  const v = state.view;
  let z = v.zoom * Math.min(W / rw, H / rh);
  if (z >= 2) z = Math.floor(z);
  z = clampZoom(z);
  const [cx, cy] = vp.toCell((x0 + x1) / 2, (y0 + y1) / 2);
  applyView(z, W / 2 - cx * z, H / 2 - cy * z);
}

// layout snapshot for one render (device px)
function layout() {
  const v = state.view, d = state.doc;
  const zoom = clampZoom(v.zoom);
  return {
    zoom, zd: zoom * dpr,
    X0: Math.round(v.panX * dpr), Y0: Math.round(v.panY * dpr),
    w: d.width, h: d.height, tile: !!v.tilePreview,
  };
}
const extentOf = (l) => (l.tile ? { x0: -l.w, y0: -l.h, x1: 2 * l.w, y1: 2 * l.h } : { x0: 0, y0: 0, x1: l.w, y1: l.h });
const copiesOf = (l) => (l.tile ? TILE_COPIES : CENTRE_ONLY);
const copyRect = (l, i, j) => ({ x0: i * l.w, y0: j * l.h, x1: (i + 1) * l.w, y1: (j + 1) * l.h });
const scrX = (l, cx) => Math.round(l.X0 + cx * l.zd);
const scrY = (l, cy) => Math.round(l.Y0 + cy * l.zd);
function isect(a, b) {
  const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
  return r.x1 > r.x0 && r.y1 > r.y0 ? r : null;
}
function visibleRange(l) {
  return isect(extentOf(l), {
    x0: Math.floor(-l.X0 / l.zd), y0: Math.floor(-l.Y0 / l.zd),
    x1: Math.ceil((Wd - l.X0) / l.zd), y1: Math.ceil((Hd - l.Y0) / l.zd),
  });
}
function effectiveStyle(l) {
  const s = state.view.cellStyle;
  return l.zoom >= STYLE_MIN_ZOOM && STYLE_IDS.includes(s) ? s : 'square';
}

// ---------------------------------------------------------------------------------------------
// compositing (only when dirty) — double-buffered so we can diff for a dirty rect
const comp = { w: 0, h: 0, cur: null, prev: null, curImg: null, prevImg: null, canvas: null, g: null, valid: false };
let compDirty = true;
let styleDirty = 'full';   // accumulated changes not yet in the style cache: null | 'full' | rect

function ensureComposite() {
  const d = state.doc;
  if (!d) return;
  if (!comp.cur || comp.w !== d.width || comp.h !== d.height) {
    const n = d.width * d.height;
    comp.w = d.width; comp.h = d.height;
    comp.cur = new Uint32Array(n); comp.prev = new Uint32Array(n);
    comp.curImg = new ImageData(new Uint8ClampedArray(comp.cur.buffer), d.width, d.height);
    comp.prevImg = new ImageData(new Uint8ClampedArray(comp.prev.buffer), d.width, d.height);
    if (!comp.canvas) { comp.canvas = document.createElement('canvas'); }
    comp.canvas.width = d.width; comp.canvas.height = d.height;
    comp.g = comp.canvas.getContext('2d');
    comp.valid = false;
    compDirty = true;
  }
  if (compDirty || !comp.valid) fullComposite();
  else if (history.isPending()) partialComposite();   // a stroke / live preview is in progress
}

const unionRect = (a, b) => (!a ? b : !b ? a : {
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
});

function markStyleDirty(bbox) { if (styleDirty !== 'full') styleDirty = unionRect(styleDirty, bbox); }

function fullComposite() {
  const d = state.doc;
  compDirty = false;
  stats.composites++;
  compositeFrame(d.activeFrame, { out: comp.prev });
  const bbox = comp.valid ? diffBBox(comp.prev, comp.cur, comp.w, comp.h) : { x0: 0, y0: 0, x1: comp.w, y1: comp.h };
  [comp.cur, comp.prev] = [comp.prev, comp.cur];
  [comp.curImg, comp.prevImg] = [comp.prevImg, comp.curImg];
  comp.valid = true;
  refreshSnaps();
  if (!bbox) return;
  comp.g.putImageData(comp.curImg, 0, 0, bbox.x0, bbox.y0, bbox.x1 - bbox.x0, bbox.y1 - bbox.y0);
  markStyleDirty(bbox);
}

// Snapshots of the visible cels of the active frame as last composited. While a pixel edit is pending
// we diff the cels against them and re-composite just the changed rectangle (a pencil stroke on a
// 512×512 doc touches a few cells per frame). Any missed change is fixed by the full composite that
// follows the edit's pixels:changed.
const snaps = new Map();        // layerId -> Uint32Array | null (no cel)
let snapFrame = null, snapsValid = false;
const SNAP_LIMIT = 16e6;        // max cells × layers we're willing to mirror

function refreshSnaps() {
  const d = state.doc;
  const vis = d.layers.filter((l) => l.visible);
  if (d.width * d.height * Math.max(1, vis.length) > SNAP_LIMIT) { snaps.clear(); snapsValid = false; return; }
  const keep = new Set();
  for (const l of vis) {
    keep.add(l.id);
    const c = getCelIfExists(d, l.id, d.activeFrame);
    if (!c) { snaps.set(l.id, null); continue; }
    const s = snaps.get(l.id);
    if (s && s.length === c.length) s.set(c); else snaps.set(l.id, c.slice());
  }
  for (const k of [...snaps.keys()]) if (!keep.has(k)) snaps.delete(k);
  snapFrame = d.activeFrame;
  snapsValid = true;
}

function partialComposite() {
  const d = state.doc, w = comp.w, h = comp.h, n = w * h;
  if (!snapsValid || snapFrame !== d.activeFrame) return fullComposite();
  const layers = [];
  let bb = null;
  for (const l of d.layers) {
    if (!l.visible) continue;
    if (!snaps.has(l.id)) return fullComposite();
    const c = getCelIfExists(d, l.id, d.activeFrame);
    let s = snaps.get(l.id);
    if (!c) { if (s) return fullComposite(); continue; }
    if (c.length !== n) return fullComposite();
    if (!s) { s = new Uint32Array(n); snaps.set(l.id, s); }   // cel created by the edit
    const b = diffBBox(c, s, w, h);
    if (b) bb = unionRect(bb, b);
    layers.push([c, s, l.opacity ?? 1, l.blend || 'normal']);
  }
  if (!bb) return;
  stats.partials++;
  const out = comp.cur;
  for (let y = bb.y0; y < bb.y1; y++) {
    const r0 = y * w + bb.x0, r1 = y * w + bb.x1;
    for (let i = r0; i < r1; i++) {
      let o = 0;
      for (let k = 0; k < layers.length; k++) {
        const L = layers[k], s = L[0][i];
        if (s === 0) continue;
        o = L[2] >= 1 && L[3] === 'normal' ? ((s >>> 24) === 255 ? s : blendPixel(o, s)) : blendPixel(o, s, L[2], L[3]);
      }
      out[i] = o;
    }
    for (const L of layers) L[1].set(L[0].subarray(r0, r1), r0);
  }
  comp.g.putImageData(comp.curImg, 0, 0, bb.x0, bb.y0, bb.x1 - bb.x0, bb.y1 - bb.y0);
  markStyleDirty(bb);
}

function diffBBox(a, b, w, h) {
  let y0 = -1, y1 = -1, x0 = w, x1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w, end = row + w;
    let i = row;
    while (i < end && a[i] === b[i]) i++;
    if (i === end) continue;
    if (y0 < 0) y0 = y;
    y1 = y;
    if (i - row < x0) x0 = i - row;
    let j = end - 1;
    while (j > i && a[j] === b[j]) j--;
    if (j - row > x1) x1 = j - row;
  }
  return y0 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

// onion skin frame canvases (tinted), cached per frame + direction
const onionCache = new Map();
function invalidateOnion(keys) {
  if (!keys) { onionCache.clear(); return; }
  for (const k of keys) {
    const f = String(k).slice(String(k).indexOf(':') + 1);
    onionCache.delete(f + '|-1'); onionCache.delete(f + '|1');
  }
}
function onionCanvas(frameId, dir) {
  const key = frameId + '|' + dir;
  let c = onionCache.get(key);
  if (c) return c;
  const d = state.doc;
  const u32 = compositeFrame(frameId);
  c = document.createElement('canvas');
  c.width = d.width; c.height = d.height;
  const g = c.getContext('2d');
  g.putImageData(new ImageData(new Uint8ClampedArray(u32.buffer), d.width, d.height), 0, 0);
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = dir < 0 ? 'rgba(255,64,56,0.62)' : 'rgba(40,128,255,0.62)';
  g.fillRect(0, 0, d.width, d.height);
  if (onionCache.size > 24) onionCache.clear();
  onionCache.set(key, c);
  return c;
}

// ---------------------------------------------------------------------------------------------
// patterns: checker, cell-style masks / shading / craft backgrounds
const patternCache = new Map();
let checkerPat = null, checkerKey = '';
const tileSize = (zd) => Math.max(2, Math.ceil(zd - 1e-6));

function checkerPattern(g) {
  const cs = Math.max(2, Math.round(8 * dpr));
  const key = cs + theme.key;
  if (checkerPat && checkerKey === key) return checkerPat;
  const c = document.createElement('canvas');
  c.width = c.height = cs * 2;
  const t = c.getContext('2d');
  t.fillStyle = theme.checkA; t.fillRect(0, 0, cs * 2, cs * 2);
  t.fillStyle = theme.checkB; t.fillRect(cs, 0, cs, cs); t.fillRect(0, cs, cs, cs);
  checkerPat = g.createPattern(c, 'repeat'); checkerKey = key;
  return checkerPat;
}

/** Pattern for a cell style. kind: 'mask' | 'shade' | 'bg'. Returns null if the style has none.
 *  The pattern tile is one cell; its transform scales it to `zd` device px (+ optional translation). */
function getPattern(g, ctxId, style, kind, zd, tx = 0, ty = 0) {
  const T = tileSize(zd);
  const key = `${ctxId}|${style}|${kind}|${T}|${theme.key}|${dpr}`;
  let p = patternCache.get(key);
  if (p === undefined) {
    const tile = makeTile(style, kind, T);
    p = tile ? g.createPattern(tile, 'repeat') : null;
    if (patternCache.size > 80) patternCache.clear();
    patternCache.set(key, p);
  }
  if (p) { const s = zd / T; p.setTransform(new DOMMatrix([s, 0, 0, s, tx, ty])); }
  return p;
}

function roundRectPath(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function makeTile(style, kind, T) {
  const c = document.createElement('canvas');
  c.width = c.height = T;
  const g = c.getContext('2d');
  const s = T, m = s / 2;
  const line = (x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };

  if (kind === 'mask') {
    g.fillStyle = '#000'; g.strokeStyle = '#000';
    if (style === 'rounded') {
      const gap = Math.min(s * 0.3, Math.max(1, dpr));
      roundRectPath(g, gap / 2, gap / 2, s - gap, s - gap, Math.max(0.6, s * 0.2));
      g.fill();
    } else if (style === 'round') {
      g.beginPath(); g.arc(m, m, s * 0.42, 0, TAU); g.fill();
    } else if (style === 'bead') {
      // tiny cells: fatter ring + smaller hole so the colour still reads
      const small = s < 9;
      g.beginPath(); g.arc(m, m, s * (small ? 0.49 : 0.46), 0, TAU); g.arc(m, m, s * (small ? 0.1 : 0.17), 0, TAU, true); g.fill();
    } else if (style === 'stitch') {
      g.lineCap = 'round'; g.lineWidth = Math.max(1.2, s * 0.2);
      const a = s * 0.16, b = s - a;
      line(a, a, b, b); line(b, a, a, b);
    } else return null;
    return c;
  }

  if (kind === 'shade') {
    if (style === 'rounded') {
      const lg = g.createLinearGradient(0, 0, 0, s);
      lg.addColorStop(0, 'rgba(255,255,255,0.18)'); lg.addColorStop(0.45, 'rgba(255,255,255,0)');
      lg.addColorStop(0.7, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,0.14)');
      g.fillStyle = lg; g.fillRect(0, 0, s, s);
    } else if (style === 'round') {
      let rg = g.createRadialGradient(m, m, s * 0.16, m, m, s * 0.43);
      rg.addColorStop(0, 'rgba(0,0,0,0)'); rg.addColorStop(1, 'rgba(0,0,0,0.3)');
      g.fillStyle = rg; g.fillRect(0, 0, s, s);
      rg = g.createRadialGradient(s * 0.37, s * 0.33, 0, s * 0.37, s * 0.33, s * 0.2);
      rg.addColorStop(0, 'rgba(255,255,255,0.6)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = rg; g.fillRect(0, 0, s, s);
    } else if (style === 'bead') {
      // tube shading: darker at the hole edge and the outer rim, soft highlight on the upper left
      const rg = g.createRadialGradient(m, m, s * 0.17, m, m, s * 0.46);
      rg.addColorStop(0, 'rgba(0,0,0,0.34)'); rg.addColorStop(0.28, 'rgba(0,0,0,0)');
      rg.addColorStop(0.72, 'rgba(0,0,0,0)'); rg.addColorStop(1, 'rgba(0,0,0,0.32)');
      g.fillStyle = rg; g.fillRect(0, 0, s, s);
      g.lineCap = 'round'; g.lineWidth = Math.max(1, s * 0.075); g.strokeStyle = 'rgba(255,255,255,0.55)';
      g.beginPath(); g.arc(m, m, s * 0.32, Math.PI * 1.08, Math.PI * 1.55); g.stroke();
      g.lineWidth = Math.max(0.8, s * 0.04); g.strokeStyle = 'rgba(255,255,255,0.22)';
      g.beginPath(); g.arc(m, m, s * 0.32, Math.PI * 0.15, Math.PI * 0.35); g.stroke();
    } else if (style === 'stitch') {
      const lw = Math.max(1.2, s * 0.2), a = s * 0.16, b = s - a;
      g.lineCap = 'round';
      // under leg "\": slightly darker with a faint sheen
      g.lineWidth = lw; g.strokeStyle = 'rgba(0,0,0,0.14)'; line(a, a, b, b);
      g.lineWidth = Math.max(0.6, lw * 0.25); g.strokeStyle = 'rgba(255,255,255,0.16)'; line(a + lw * 0.12, a - lw * 0.12, b + lw * 0.12, b - lw * 0.12);
      // over leg "/": casts a soft shadow on the under leg, keeps its own colour, brighter sheen
      g.lineWidth = lw * 1.5; g.strokeStyle = 'rgba(0,0,0,0.2)'; line(b, a, a, b);
      g.globalCompositeOperation = 'destination-out';
      g.lineWidth = lw; g.strokeStyle = '#000'; line(b, a, a, b);
      g.globalCompositeOperation = 'source-over';
      g.lineWidth = Math.max(0.6, lw * 0.28); g.strokeStyle = 'rgba(255,255,255,0.3)'; line(b - lw * 0.1, a - lw * 0.1, a - lw * 0.1, b - lw * 0.1);
    } else return null;
    return c;
  }

  if (kind === 'bg') {
    if (style === 'bead') {
      const [base, peg, hi] = theme.peg;
      g.fillStyle = base; g.fillRect(0, 0, s, s);
      if (s >= 6) { g.fillStyle = peg; g.beginPath(); g.arc(m, m, s * 0.12, 0, TAU); g.fill(); }
      if (s >= 10) {
        g.globalAlpha = 0.7; g.fillStyle = hi;
        g.beginPath(); g.arc(m - s * 0.035, m - s * 0.035, s * 0.045, 0, TAU); g.fill();
        g.globalAlpha = 1;
      }
    } else if (style === 'stitch') {
      // aida cloth: raised thread blocks with holes at the cell corners
      g.fillStyle = '#efe8d6'; g.fillRect(0, 0, s, s);
      g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(s * 0.13, s * 0.13, s * 0.74, s * 0.74);
      if (s >= 12) {
        g.strokeStyle = 'rgba(120,100,60,0.10)'; g.lineWidth = Math.max(0.5, s * 0.028);
        for (const f of [0.38, 0.62]) { line(s * 0.13, s * f, s * 0.87, s * f); line(s * f, s * 0.13, s * f, s * 0.87); }
      }
      g.fillStyle = '#c8b994';
      const hr = Math.max(0.6, s * 0.085);
      for (const [x, y] of [[0, 0], [s, 0], [0, s], [s, s]]) { g.beginPath(); g.arc(x, y, hr, 0, TAU); g.fill(); }
    } else return null;
    return c;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// cell-style cache: the styled cell layer for a range of (virtual) cells at the current zoom
const styleCache = { cv: null, g: null, key: '', x0: 0, y0: 0, x1: 0, y1: 0, zd: 0, style: '', builtAt: -1e9, needMargin: false };
let marginTimer = 0;

function updateStyleCache(l, VR, style) {
  const sc = styleCache;
  const key = `${style}|${l.zd}|${l.tile ? 1 : 0}|${comp.w}x${comp.h}|${theme.key}|${dpr}`;
  const covers = sc.key === key && !sc.needMargin && VR.x0 >= sc.x0 && VR.y0 >= sc.y0 && VR.x1 <= sc.x1 && VR.y1 <= sc.y1;
  if (!covers) {
    const ext = extentOf(l);
    const fit = (mx, my) => isect(ext, { x0: VR.x0 - mx, y0: VR.y0 - my, x1: VR.x1 + mx, y1: VR.y1 + my });
    const ok = (r) => {
      const cw = Math.ceil((r.x1 - r.x0) * l.zd), ch = Math.ceil((r.y1 - r.y0) * l.zd);
      return cw <= MAX_CACHE_DIM && ch <= MAX_CACHE_DIM && cw * ch <= MAX_CACHE_PX;
    };
    // margin ≈ half a screen each side (so a pan rarely needs a rebuild), shrunk if too large
    let R = fit(Math.ceil(Math.min(Wd * 0.5, 1200) / l.zd), Math.ceil(Math.min(Hd * 0.5, 1200) / l.zd));
    if (!ok(R)) R = fit(Math.ceil(Math.min(Wd * 0.15, 300) / l.zd), Math.ceil(Math.min(Hd * 0.15, 300) / l.zd));
    // rebuilding frame after frame (pinch / wheel zoom): cover just the screen, add the margin once idle
    const now = performance.now();
    const zooming = sc.key !== key && sc.key.split('|')[0] === style && now - sc.builtAt < 250;
    sc.needMargin = false;
    if ((zooming || !ok(R)) && (R.x0 < VR.x0 || R.y0 < VR.y0 || R.x1 > VR.x1 || R.y1 > VR.y1)) {
      R = VR;
      clearTimeout(marginTimer);
      marginTimer = setTimeout(() => { styleCache.needMargin = true; requestRender(); }, 320);
    }
    sc.builtAt = now;
    if (!ok(R)) return null;
    const cw = Math.ceil((R.x1 - R.x0) * l.zd), ch = Math.ceil((R.y1 - R.y0) * l.zd);
    if (!sc.cv) { sc.cv = document.createElement('canvas'); }
    if (sc.cv.width !== cw || sc.cv.height !== ch) { sc.cv.width = cw; sc.cv.height = ch; sc.g = null; }
    sc.g = sc.g || sc.cv.getContext('2d');
    Object.assign(sc, { key, x0: R.x0, y0: R.y0, x1: R.x1, y1: R.y1, zd: l.zd, style });
    stats.styleBuilds++;
    renderStyleRegion(l, null);
    styleDirty = null;
  } else if (styleDirty) {
    stats.styleUpdates++;
    renderStyleRegion(l, styleDirty === 'full' ? null : styleDirty);
    styleDirty = null;
  }
  return sc;
}

/** Re-render part of the style cache. region = doc-space cell rect (repeated into tile copies) or null = all. */
function renderStyleRegion(l, region) {
  const sc = styleCache, g = sc.g, zd = sc.zd, w = comp.w, h = comp.h;
  const range = { x0: sc.x0, y0: sc.y0, x1: sc.x1, y1: sc.y1 };
  const rects = [];
  if (!region) rects.push(range);
  else for (const [i, j] of copiesOf(l)) {
    const r = isect(range, { x0: region.x0 + i * w, y0: region.y0 + j * h, x1: region.x1 + i * w, y1: region.y1 + j * h });
    if (r) rects.push(r);
  }
  const mask = getPattern(g, 'sc', sc.style, 'mask', zd);
  const shade = getPattern(g, 'sc', sc.style, 'shade', zd);
  const cw = sc.cv.width, ch = sc.cv.height;
  for (const r of rects) {
    const px0 = Math.max(0, Math.floor((r.x0 - sc.x0) * zd) - 1), py0 = Math.max(0, Math.floor((r.y0 - sc.y0) * zd) - 1);
    const px1 = Math.min(cw, Math.ceil((r.x1 - sc.x0) * zd) + 1), py1 = Math.min(ch, Math.ceil((r.y1 - sc.y0) * zd) + 1);
    if (px1 <= px0 || py1 <= py0) continue;
    g.save();
    g.beginPath(); g.rect(px0, py0, px1 - px0, py1 - py0); g.clip();
    g.globalCompositeOperation = 'source-over';
    g.clearRect(px0, py0, px1 - px0, py1 - py0);
    // 1) cells as nearest-neighbour squares (1 cell of slack around the region for the cleared border)
    g.imageSmoothingEnabled = false;
    const rr = isect(range, { x0: r.x0 - 1, y0: r.y0 - 1, x1: r.x1 + 1, y1: r.y1 + 1 });
    for (const [i, j] of copiesOf(l)) {
      const cr = rr && isect(rr, copyRect(l, i, j));
      if (!cr) continue;
      const cwc = cr.x1 - cr.x0, chc = cr.y1 - cr.y0;
      g.drawImage(comp.canvas, cr.x0 - i * w, cr.y0 - j * h, cwc, chc,
        (cr.x0 - sc.x0) * zd, (cr.y0 - sc.y0) * zd, cwc * zd, chc * zd);
    }
    // 2) cut every cell to the style's shape, 3) shade
    g.imageSmoothingEnabled = true;
    if (mask) { g.globalCompositeOperation = 'destination-in'; g.fillStyle = mask; g.fillRect(px0, py0, px1 - px0, py1 - py0); }
    if (shade) { g.globalCompositeOperation = 'source-atop'; g.fillStyle = shade; g.fillRect(px0, py0, px1 - px0, py1 - py0); }
    g.restore();
  }
}

// ---------------------------------------------------------------------------------------------
// rendering
function renderAll() {
  if (ovlRaf) { cancelAnimationFrame(ovlRaf); ovlRaf = 0; }
  renderImage();
  renderOverlay();
  updStatusColor();
}

function renderImage() {
  const g = imgG;
  if (!g) return;
  stats.renders++;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, Wd, Hd);
  const d = state.doc;
  if (!d || !Wd || !Hd) return;
  ensureComposite();
  const l = layout();
  const style = effectiveStyle(l);
  drawShadow(g, l);
  const VR = visibleRange(l);
  if (VR) {
    drawBackground(g, l, VR, style);
    drawOnion(g, l, VR);
    drawCells(g, l, VR, style);
  }
  drawGrid(g, l);
  drawBorder(g, l);
  drawSymmetry(g, l);
}

function drawShadow(g, l) {
  const e = extentOf(l), m = 80 * dpr;
  const x0 = Math.max(scrX(l, e.x0), -m), y0 = Math.max(scrY(l, e.y0), -m);
  const x1 = Math.min(scrX(l, e.x1), Wd + m), y1 = Math.min(scrY(l, e.y1), Hd + m);
  if (x1 <= x0 || y1 <= y0) return;
  g.save();
  g.shadowColor = theme.shadow; g.shadowBlur = 22 * dpr; g.shadowOffsetY = 4 * dpr;
  g.fillStyle = theme.checkA;
  g.fillRect(x0, y0, x1 - x0, y1 - y0);
  g.restore();
}

function drawBackground(g, l, VR, style) {
  let fill;
  if (style === 'bead' || style === 'stitch') fill = getPattern(g, 'scr', style, 'bg', l.zd, l.X0, l.Y0);
  else if (state.view.checker) { fill = checkerPattern(g); fill.setTransform(new DOMMatrix([1, 0, 0, 1, l.X0, l.Y0])); }
  g.fillStyle = fill || theme.checkA;
  for (const [i, j] of copiesOf(l)) {
    const r = isect(VR, copyRect(l, i, j));
    if (!r) continue;
    const x0 = Math.max(0, scrX(l, r.x0)), y0 = Math.max(0, scrY(l, r.y0));
    const x1 = Math.min(Wd, scrX(l, r.x1)), y1 = Math.min(Hd, scrY(l, r.y1));
    if (x1 <= x0 || y1 <= y0) continue;
    g.globalAlpha = i || j ? TILE_ALPHA : 1;
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  g.globalAlpha = 1;
}

function drawOnion(g, l, VR) {
  const o = state.view.onion, d = state.doc;
  if (!o?.enabled || state.playback?.playing || d.frames.length < 2) return;
  const r = isect(VR, copyRect(l, 0, 0));
  if (!r) return;
  const fi = frameIndex(d.activeFrame);
  const op = clamp01(Number(o.opacity) || 0);
  if (op <= 0) return;
  const draw = (k, n, dir) => {
    const f = d.frames[fi + dir * k];
    if (!f) return;
    g.globalAlpha = op * (1 - (k - 1) / n);
    const dx = scrX(l, r.x0), dy = scrY(l, r.y0);
    g.drawImage(onionCanvas(f.id, dir), r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, dx, dy, scrX(l, r.x1) - dx, scrY(l, r.y1) - dy);
  };
  g.imageSmoothingEnabled = false;
  const nb = clamp(Math.round(Number(o.before) || 0), 0, 16), na = clamp(Math.round(Number(o.after) || 0), 0, 16);
  for (let k = nb; k >= 1; k--) draw(k, nb, -1);
  for (let k = na; k >= 1; k--) draw(k, na, 1);
  g.globalAlpha = 1;
}

function drawCells(g, l, VR, style) {
  if (style !== 'square') {
    const sc = updateStyleCache(l, VR, style);
    if (sc) { blitStyle(g, l, VR, sc); return; }
  }
  g.imageSmoothingEnabled = false;
  for (const [i, j] of copiesOf(l)) {
    const r = isect(VR, copyRect(l, i, j));
    if (!r) continue;
    const dx = scrX(l, r.x0), dy = scrY(l, r.y0), dw = scrX(l, r.x1) - dx, dh = scrY(l, r.y1) - dy;
    if (dw <= 0 || dh <= 0) continue;
    g.globalAlpha = i || j ? TILE_ALPHA : 1;
    g.drawImage(comp.canvas, r.x0 - i * l.w, r.y0 - j * l.h, r.x1 - r.x0, r.y1 - r.y0, dx, dy, dw, dh);
  }
  g.globalAlpha = 1;
}

function blitStyle(g, l, VR, sc) {
  const zd = l.zd, cw = sc.cv.width, ch = sc.cv.height;
  const CX = Math.round(l.X0 + sc.x0 * zd), CY = Math.round(l.Y0 + sc.y0 * zd);
  g.imageSmoothingEnabled = false;
  for (const [i, j] of copiesOf(l)) {
    const r = isect(VR, copyRect(l, i, j));
    if (!r) continue;
    let s0 = clamp(Math.round((r.x0 - sc.x0) * zd), 0, cw), s1 = clamp(Math.round((r.x1 - sc.x0) * zd), 0, cw);
    let t0 = clamp(Math.round((r.y0 - sc.y0) * zd), 0, ch), t1 = clamp(Math.round((r.y1 - sc.y0) * zd), 0, ch);
    // clip to the screen
    s0 = Math.max(s0, -CX); t0 = Math.max(t0, -CY);
    s1 = Math.min(s1, Wd - CX); t1 = Math.min(t1, Hd - CY);
    if (s1 <= s0 || t1 <= t0) continue;
    g.globalAlpha = i || j ? TILE_ALPHA : 1;
    g.drawImage(sc.cv, s0, t0, s1 - s0, t1 - t0, CX + s0, CY + t0, s1 - s0, t1 - t0);
  }
  g.globalAlpha = 1;
}

function drawGrid(g, l) {
  const v = state.view;
  if (!v.showGrid) return;
  const every = Math.max(0, Math.floor(Number(v.majorEvery) || 0));
  const minorOn = l.zoom >= GRID_MIN_ZOOM;
  const majorOn = !!v.showMajor && every > 0 && l.zoom >= MAJOR_MIN_ZOOM;
  if (!minorOn && !majorOn) return;
  const { w, h, zd } = l;
  const xa = Math.max(0, scrX(l, 0)), xb = Math.min(Wd, scrX(l, w));
  const ya = Math.max(0, scrY(l, 0)), yb = Math.min(Hd, scrY(l, h));
  if (xb <= xa || yb <= ya) return;
  const cx0 = Math.max(1, Math.ceil(-l.X0 / zd)), cx1 = Math.min(w - 1, Math.floor((Wd - l.X0) / zd));
  const cy0 = Math.max(1, Math.ceil(-l.Y0 / zd)), cy1 = Math.min(h - 1, Math.floor((Hd - l.Y0) / zd));
  const lwMinor = 1, lwMajor = Math.max(1, Math.round(dpr));
  const minor = new Path2D(), major = new Path2D();
  let nMinor = 0, nMajor = 0;
  for (let i = cx0; i <= cx1; i++) {
    const isMajor = majorOn && i % every === 0;
    if (!isMajor && !minorOn) continue;
    const lw = isMajor ? lwMajor : lwMinor;
    (isMajor ? major : minor).rect(scrX(l, i) - (lw >> 1), ya, lw, yb - ya);
    isMajor ? nMajor++ : nMinor++;
  }
  for (let j = cy0; j <= cy1; j++) {
    const isMajor = majorOn && j % every === 0;
    if (!isMajor && !minorOn) continue;
    const lw = isMajor ? lwMajor : lwMinor;
    (isMajor ? major : minor).rect(xa, scrY(l, j) - (lw >> 1), xb - xa, lw);
    isMajor ? nMajor++ : nMinor++;
  }
  const fadeMinor = 0.35 + 0.65 * clamp01((l.zoom - GRID_MIN_ZOOM) / 10);
  const fadeMajor = 0.4 + 0.6 * clamp01((l.zoom - MAJOR_MIN_ZOOM) / 4);
  g.save();
  if (v.gridColor) {
    g.fillStyle = v.gridColor;
    if (nMinor) { g.globalAlpha = 0.5 * fadeMinor; g.fill(minor); }
    if (nMajor) { g.globalAlpha = 0.9 * fadeMajor; g.fill(major); }
  } else {
    const hi = dpr >= 1.75 ? 1.3 : 1;
    if (nMinor) { g.fillStyle = `rgba(${theme.grid},${((theme.dark ? 0.11 : 0.13) * fadeMinor * hi).toFixed(3)})`; g.fill(minor); }
    if (nMajor) { g.fillStyle = `rgba(${theme.grid},${((theme.dark ? 0.24 : 0.3) * fadeMajor).toFixed(3)})`; g.fill(major); }
  }
  g.restore();
}

function drawBorder(g, l) {
  const x0 = scrX(l, 0), y0 = scrY(l, 0), x1 = scrX(l, l.w), y1 = scrY(l, l.h);
  if (x1 < -4 || y1 < -4 || x0 > Wd + 4 || y0 > Hd + 4) return;
  g.save();
  const lw = l.tile ? Math.max(1, Math.round(dpr)) : 1;
  g.lineWidth = lw;
  g.strokeStyle = l.tile ? theme.accent : theme.border;
  if (l.tile) g.globalAlpha = 0.85;
  const o = lw / 2;
  g.strokeRect(x0 - o, y0 - o, x1 - x0 + lw, y1 - y0 + lw);
  g.restore();
}

function drawSymmetry(g, l) {
  const s = state.symmetry;
  if (!state.view.showSymmetryGuides || !s || (!s.x && !s.y)) return;
  const lw = Math.max(1, Math.round(dpr)), off = lw % 2 ? 0.5 : 0, pad = 14 * dpr;
  g.save();
  g.strokeStyle = theme.accent; g.lineWidth = lw; g.setLineDash([6 * dpr, 4 * dpr]);
  g.beginPath();
  if (s.x) {
    const x = Math.round(l.X0 + (l.w * l.zd) / 2) + off;
    g.moveTo(x, scrY(l, 0) - pad); g.lineTo(x, scrY(l, l.h) + pad);
  }
  if (s.y) {
    const y = Math.round(l.Y0 + (l.h * l.zd) / 2) + off;
    g.moveTo(scrX(l, 0) - pad, y); g.lineTo(scrX(l, l.w) + pad, y);
  }
  g.stroke();
  g.restore();
}

// ---------------------------------------------------------------------------------------------
// overlay: selection ants, tool overlay, hover cursor, zoom rectangle
function scheduleOverlay() {
  if (ovlRaf) return;
  ovlRaf = requestAnimationFrame(() => { ovlRaf = 0; renderOverlay(); });
}

function renderOverlay() {
  if (ovlRaf) { cancelAnimationFrame(ovlRaf); ovlRaf = 0; }
  const g = ovlG;
  if (!g) return;
  stats.overlays++;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, Wd, Hd);
  if (!state.doc || !Wd || !Hd) return;
  const l = layout();
  drawAnts(g, l);
  drawCursor(g, l);
  drawZoomRect(g);
  drawToolOverlay(g);
}

// selection outline: one Path2D in cell coords (merged edge runs), rebuilt only when the selection changes
let selPath = null, selPathFor = undefined, selRuns = 0;
function selectionPath() {
  const s = state.selection;
  if (!s) return null;
  if (selPathFor === s && selPath) return selPath;
  selPathFor = s; selPath = new Path2D(); selRuns = 0;
  const { x: ox, y: oy } = s;
  const w = Math.max(0, s.w | 0), hh = Math.max(0, s.h | 0);
  if (!w || !hh) return selPath;
  if (!s.mask || s.mask.length < w * hh) { selPath.rect(ox, oy, w, hh); selRuns = 4; return selPath; }
  const m = s.mask;
  // horizontal edges
  for (let j = 0; j <= hh; j++) {
    let start = -1;
    for (let i = 0; i <= w; i++) {
      let e = false;
      if (i < w) {
        const a = j > 0 && m[(j - 1) * w + i] !== 0, b = j < hh && m[j * w + i] !== 0;
        e = a !== b;
      }
      if (e) { if (start < 0) start = i; } else if (start >= 0) { selPath.moveTo(ox + start, oy + j); selPath.lineTo(ox + i, oy + j); selRuns++; start = -1; }
    }
  }
  // vertical edges
  for (let i = 0; i <= w; i++) {
    let start = -1;
    for (let j = 0; j <= hh; j++) {
      let e = false;
      if (j < hh) {
        const row = j * w, a = i > 0 && m[row + i - 1] !== 0, b = i < w && m[row + i] !== 0;
        e = a !== b;
      }
      if (e) { if (start < 0) start = j; } else if (start >= 0) { selPath.moveTo(ox + i, oy + start); selPath.lineTo(ox + i, oy + j); selRuns++; start = -1; }
    }
  }
  return selPath;
}

function drawAnts(g, l) {
  const path = selectionPath();
  if (!path || !selRuns) return;
  const lw = Math.max(1, Math.round(dpr)), off = (lw % 2) / 2;
  g.save();
  g.setTransform(l.zd, 0, 0, l.zd, l.X0 + off, l.Y0 + off);
  g.lineWidth = lw / l.zd; g.lineCap = 'butt'; g.lineJoin = 'miter';
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.stroke(path);
  const dash = (4 * dpr) / l.zd;
  g.setLineDash([dash, dash]);
  g.lineDashOffset = (-antsPhase * dpr) / l.zd;
  g.strokeStyle = 'rgba(0,0,0,0.95)';
  g.stroke(path);
  g.restore();
}

function ensureAnts() {
  if (antsRaf || !state.selection || reducedMotion?.matches) return;
  antsRaf = requestAnimationFrame(antsTick);
}
function antsTick(t) {
  antsRaf = 0;
  if (!state.selection || reducedMotion?.matches) return;
  if (selRuns > 60000) return; // giant outlines stay static (stroking them 12×/s would hog the CPU)
  if (t - antsLast >= 80) { antsLast = t; antsPhase = (antsPhase + 1) % 8; renderOverlay(); }
  antsRaf = requestAnimationFrame(antsTick);
}

const overlayErrors = new Set();
function drawToolOverlay(g) {
  const t = getTool();
  if (!t?.drawOverlay) return;
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  try { t.drawOverlay(g, vp); } catch (e) {
    if (!overlayErrors.has(t.id)) { overlayErrors.add(t.id); console.error(`[viewport] ${t.id}.drawOverlay failed`, e); }
  }
  g.restore();
}

// hover / brush footprint outline (unit boundary edges of the footprint cells, in cell coords)
const curCache = { key: '', path: null, boxes: null };
const ck = (x, y) => (y + 4096) * 16384 + (x + 4096);
function cursorShape(hv, brush) {
  const d = state.doc;
  const key = brush
    ? `b|${hv.x}|${hv.y}|${state.brush.size}|${state.brush.shape}|${state.symmetry.x ? 1 : 0}${state.symmetry.y ? 1 : 0}|${state.wrap ? 1 : 0}|${d.width}x${d.height}`
    : `c|${hv.x}|${hv.y}`;
  if (curCache.key === key) return curCache;
  const set = new Set();
  const boxes = [];
  if (brush) {
    const offs = paint.brushOffsets(state.brush.size, state.brush.shape);
    for (const [cx, cy] of paint.mirrorPoints(hv.x, hv.y)) {
      const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const [dx, dy] of offs) {
        let x = cx + dx, y = cy + dy;
        b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x + 1); b.y1 = Math.max(b.y1, y + 1);
        if (state.wrap) [x, y] = paint.wrapXY(x, y);
        set.add(ck(x, y));
      }
      boxes.push(b);
    }
  } else {
    set.add(ck(hv.x, hv.y));
    boxes.push({ x0: hv.x, y0: hv.y, x1: hv.x + 1, y1: hv.y + 1 });
  }
  const path = new Path2D();
  for (const k of set) {
    const x = (k % 16384) - 4096, y = Math.floor(k / 16384) - 4096;
    if (!set.has(k - 16384)) { path.moveTo(x, y); path.lineTo(x + 1, y); }
    if (!set.has(k + 16384)) { path.moveTo(x, y + 1); path.lineTo(x + 1, y + 1); }
    if (!set.has(k - 1)) { path.moveTo(x, y); path.lineTo(x, y + 1); }
    if (!set.has(k + 1)) { path.moveTo(x + 1, y); path.lineTo(x + 1, y + 1); }
  }
  Object.assign(curCache, { key, path, boxes });
  return curCache;
}

function drawCursor(g, l) {
  const hv = state.hover;
  if (!hv || spaceDown) return;
  if (gesture && gesture.kind !== 'tool') return;
  const t = getTool();
  if (!t || t.cellCursor === false) return;
  const c = cursorShape(hv, !!t.usesBrush);
  const lwL = Math.max(1, Math.round(dpr)), lwD = lwL + 2;
  const dark = 'rgba(0,0,0,0.6)', light = 'rgba(255,255,255,0.95)';
  g.save();
  if (l.zoom < 3) {
    // footprint too small to trace cell by cell — outline its padded bounding box(es)
    const off = (lwL % 2) / 2, pad = Math.round(2 * dpr);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    for (const b of c.boxes) {
      const x0 = scrX(l, b.x0) - pad, y0 = scrY(l, b.y0) - pad, x1 = scrX(l, b.x1) + pad, y1 = scrY(l, b.y1) + pad;
      g.rect(x0 + off, y0 + off, x1 - x0, y1 - y0);
    }
    g.lineWidth = lwD; g.strokeStyle = dark; g.stroke();
    g.lineWidth = lwL; g.strokeStyle = light; g.stroke();
  } else {
    const off = (lwL % 2) / 2;
    g.setTransform(l.zd, 0, 0, l.zd, l.X0 + off, l.Y0 + off);
    g.lineCap = 'square';
    g.lineWidth = lwD / l.zd; g.strokeStyle = dark; g.stroke(c.path);
    g.lineWidth = lwL / l.zd; g.strokeStyle = light; g.stroke(c.path);
  }
  g.restore();
}

function drawZoomRect(g) {
  const z = gesture;
  if (!z || z.kind !== 'zoomtool' || !z.moved || z.out) return;
  const x = Math.min(z.sx, z.x), y = Math.min(z.sy, z.y), w = Math.abs(z.x - z.sx), hh = Math.abs(z.y - z.sy);
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = theme.accent; g.globalAlpha = 0.12; g.fillRect(x, y, w, hh);
  g.globalAlpha = 1; g.strokeStyle = theme.accent; g.lineWidth = 1; g.setLineDash([5, 3]);
  const o = dpr % 2 ? 0.5 / dpr : 0;
  g.strokeRect(Math.round(x) + o, Math.round(y) + o, Math.round(w), Math.round(hh));
  g.restore();
}

// ---------------------------------------------------------------------------------------------
// input
function refreshRect() {
  if (!ovlCv) return;
  const r = ovlCv.getBoundingClientRect();
  stageRect = { left: r.left, top: r.top };
}
const localPos = (e) => ({ x: e.clientX - stageRect.left, y: e.clientY - stageRect.top });

function makeEvt(native, p, first, prev, button, pressureHint = 1) {
  const z = state.view.zoom;
  const fx = (p.x - vp.ox) / z, fy = (p.y - vp.oy) / z;
  const pt = native.pointerType || 'mouse';
  const pressure = pt === 'pen' ? (native.pressure > 0 ? native.pressure : pressureHint) : 1;
  return {
    x: Math.floor(fx), y: Math.floor(fy), fx, fy, button,
    color: button === 2 ? state.secondary : state.primary,
    shift: !!native.shiftKey, alt: !!native.altKey, mod: !!(native.ctrlKey || native.metaKey),
    pressure, pointerType: pt, first, prev, native,
  };
}

function capture(id) { try { ovlCv.setPointerCapture(id); } catch {} }
function release(id) { try { if (ovlCv.hasPointerCapture?.(id)) ovlCv.releasePointerCapture(id); } catch {} }

function bindInput() {
  const c = ovlCv;
  c.addEventListener('pointerdown', onPointerDown);
  c.addEventListener('pointermove', onPointerMove);
  c.addEventListener('pointerup', (e) => onPointerUp(e, false));
  c.addEventListener('pointercancel', (e) => onPointerUp(e, true));
  c.addEventListener('lostpointercapture', onLostCapture);
  c.addEventListener('pointerenter', (e) => {
    refreshRect();
    if (e.pointerType !== 'touch') { pointerInside = true; lastPointerType = e.pointerType; }
  });
  c.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    pointerInside = false;
    if (!gesture) setHover(null);
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', onWheel, { passive: false });
  // Safari trackpad pinch (it doesn't send ctrl+wheel)
  stage.addEventListener('gesturestart', (e) => { e.preventDefault(); if (!touches.size) safariPinch = { z0: state.view.zoom }; });
  stage.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    if (!safariPinch || touches.size) return;
    refreshRect();
    const p = localPos(e);
    zoomAt(safariPinch.z0 * e.scale, p.x, p.y);
  });
  stage.addEventListener('gestureend', (e) => { e.preventDefault(); safariPinch = null; });
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', () => {
    if (spaceDown || altDown) { spaceDown = false; altDown = false; updateCursor(); scheduleOverlay(); }
  });
}

function onPointerDown(e) {
  if (!state.doc) return;
  refreshRect();
  const p = localPos(e);
  const touch = e.pointerType === 'touch';
  lastPointer = p; lastPointerType = e.pointerType;
  if (touch) {
    if (gesture && gesture.pointerType === 'pen') return;          // palm while drawing with a pen
    touches.set(e.pointerId, p);
    if (touches.size >= 2) {
      e.preventDefault();
      if (gesture?.kind === 'pinch') return;                         // 3rd finger: ignore
      if (gesture?.kind === 'tool') cancelToolGesture();
      else if (gesture && gesture.id != null) release(gesture.id);
      gesture = null;
      startPinch();
      return;
    }
  }
  if (gesture) {
    if (gesture.kind === 'dead') gesture = null;
    else if (!touch && gesture.pointerType === e.pointerType) endStaleGesture();  // lost its pointerup
    else return;
  }
  // Drawing takes focus away from panel controls, so keys go back to the app: a slider, list row or swatch
  // that kept focus after a click would otherwise keep swallowing arrows / Enter / Delete.
  const ae = document.activeElement;
  if (ae && ae !== document.body && (isTyping() || !stage.contains(ae))) ae.blur?.();
  const btn = e.button;
  const tool = getTool();
  if (btn === 1 || (spaceDown && btn !== 2) || (tool?.id === 'hand' && (btn === 0 || btn === 2))) {
    e.preventDefault();
    return startPan(e, p);
  }
  if (btn !== 0 && btn !== 2 && btn !== 5) return;                   // back/forward buttons etc.
  e.preventDefault();
  if (tool?.id === 'zoom') {
    capture(e.pointerId);
    gesture = { kind: 'zoomtool', id: e.pointerId, pointerType: e.pointerType, sx: p.x, sy: p.y, x: p.x, y: p.y, moved: false, out: btn === 2 || e.altKey };
    setHover(null);
    return;
  }
  if (!tool) return;
  const button = btn === 2 ? 2 : 0;
  const ev = makeEvt(e, p, true, null, button, 0.5);
  capture(e.pointerId);
  gesture = {
    kind: 'tool', id: e.pointerId, pointerType: e.pointerType, toolId: tool.id, button,
    last: { x: ev.x, y: ev.y }, lastP: p, lastNative: e, pressure: ev.pressure,
  };
  setHover({ x: ev.x, y: ev.y });
  try { tool.onDown?.(ev); } catch (err) { console.error(`[viewport] ${tool.id}.onDown failed`, err); }
  scheduleOverlay();
}

function onPointerMove(e) {
  const p = localPos(e);
  if (e.pointerType === 'touch') { if (touches.has(e.pointerId)) touches.set(e.pointerId, p); }
  else { lastPointer = p; lastPointerType = e.pointerType; }
  const g = gesture;
  if (!g) {
    if (e.pointerType !== 'touch') hoverMove(e, p);
    return;
  }
  switch (g.kind) {
    case 'pinch': if (g.ids.includes(e.pointerId)) updatePinch(); break;
    case 'pan':
      if (g.id !== e.pointerId) break;
      if (e.pointerType === 'mouse' && e.buttons === 0) { endPan(); break; }
      applyView(state.view.zoom, g.px + p.x - g.sx, g.py + p.y - g.sy);
      break;
    case 'zoomtool':
      if (g.id !== e.pointerId) break;
      g.x = p.x; g.y = p.y;
      if (Math.hypot(g.x - g.sx, g.y - g.sy) > 4) g.moved = true;
      scheduleOverlay();
      break;
    case 'tool':
      if (g.id !== e.pointerId) break;
      if (e.pointerType === 'mouse' && e.buttons === 0) { finishTool(e, p); break; }  // released outside the window
      toolMove(e);
      break;
    default: break;
  }
}

function hoverMove(e, p) {
  const ev = makeEvt(e, p, false, state.hover, 0);
  const hv = state.hover;
  if (hv && hv.x === ev.x && hv.y === ev.y) return;
  setHover({ x: ev.x, y: ev.y });
  if (spaceDown) return;
  const t = getTool();
  if (t?.onHover) { try { t.onHover(ev); } catch (err) { console.error(`[viewport] ${t.id}.onHover failed`, err); } }
}

function toolMove(e) {
  const g = gesture;
  const t = getTool(g.toolId);
  let list = null;
  try { list = e.getCoalescedEvents?.(); } catch {}
  const evs = list && list.length ? list : [e];
  for (const ce of evs) {
    const p = localPos(ce);
    const ev = makeEvt(ce, p, false, g.last, g.button, g.pressure);
    g.pressure = ev.pressure;
    if (ev.x === g.last.x && ev.y === g.last.y) continue;
    g.last = { x: ev.x, y: ev.y };
    try { t?.onMove?.(ev); } catch (err) { console.error(`[viewport] ${g.toolId}.onMove failed`, err); }
    if (gesture !== g) return; // the tool ended/cancelled the gesture (e.g. switched tools)
  }
  g.lastP = localPos(e); g.lastNative = e;
  setHover({ x: g.last.x, y: g.last.y });
}

function finishTool(e, p) {
  const g = gesture;
  const t = getTool(g.toolId);
  const ev0 = makeEvt(e, p, false, g.last, g.button, g.pressure);
  if (ev0.x !== g.last.x || ev0.y !== g.last.y) {
    try { t?.onMove?.(ev0); } catch (err) { console.error(err); }
    g.last = { x: ev0.x, y: ev0.y };
  }
  if (gesture !== g) return;
  gesture = null;
  release(g.id);
  const ev = makeEvt(e, p, false, g.last, g.button, g.pressure);
  try { t?.onUp?.(ev); } catch (err) { console.error(`[viewport] ${g.toolId}.onUp failed`, err); }
  if (g.pointerType === 'touch') setHover(null);
  updateCursor();
  scheduleOverlay();
}

function cancelToolGesture() {
  const g = gesture;
  if (!g || g.kind !== 'tool') return;
  gesture = null;
  release(g.id);
  const t = getTool(g.toolId);
  try { t?.onCancel?.(); } catch (err) { console.error(`[viewport] ${g.toolId}.onCancel failed`, err); }
  if (history.isPending()) history.cancelPixels();
  requestRender();
}

/** A gesture whose pointerup never arrived (pointer released outside the window): commit it. */
function endStaleGesture() {
  const g = gesture;
  if (!g) return;
  if (g.kind === 'tool') finishTool(g.lastNative, g.lastP);
  else { gesture = null; if (g.id != null) release(g.id); }
  updateCursor();
}

function onPointerUp(e, cancelled) {
  if (e.pointerType === 'touch') touches.delete(e.pointerId);
  const g = gesture;
  if (!g) return;
  const p = localPos(e);
  switch (g.kind) {
    case 'pinch':
      if (g.ids.includes(e.pointerId)) { gesture = touches.size ? { kind: 'dead', pointerType: 'touch' } : null; updateCursor(); }
      return;
    case 'dead':
      if (!touches.size) gesture = null;
      return;
    case 'pan':
      if (g.id === e.pointerId) endPan();
      return;
    case 'zoomtool': {
      if (g.id !== e.pointerId) return;
      gesture = null; release(g.id);
      if (!cancelled) {
        const out = g.out || e.altKey;
        if (!g.moved) stepZoom(out ? -1 : 1, { x: g.sx, y: g.sy });
        else if (out) stepZoom(-1, { x: (g.sx + g.x) / 2, y: (g.sy + g.y) / 2 });
        else zoomToRect(g.sx, g.sy, g.x, g.y);
      }
      scheduleOverlay();
      return;
    }
    case 'tool':
      if (g.id !== e.pointerId) return;
      if (cancelled) { cancelToolGesture(); if (g.pointerType === 'touch') setHover(null); }
      else finishTool(e, p);
      return;
    default:
  }
}

function onLostCapture(e) {
  const g = gesture;
  if (!g || g.id !== e.pointerId) return;
  if (g.kind === 'tool') finishTool(g.lastNative, g.lastP);
  else if (g.kind === 'pan') endPan();
  else if (g.kind === 'zoomtool') { gesture = null; scheduleOverlay(); }
}

function startPan(e, p) {
  capture(e.pointerId);
  gesture = { kind: 'pan', id: e.pointerId, pointerType: e.pointerType, sx: p.x, sy: p.y, px: state.view.panX, py: state.view.panY };
  setHover(null);
  updateCursor();
}
function endPan() {
  const g = gesture;
  gesture = null;
  if (g?.id != null) release(g.id);
  updateCursor();
  refreshHover();
  scheduleOverlay();
}

function startPinch() {
  const [a, b] = [...touches.entries()];
  if (!a || !b) return;
  const v = state.view;
  const c = { x: (a[1].x + b[1].x) / 2, y: (a[1].y + b[1].y) / 2 };
  gesture = {
    kind: 'pinch', pointerType: 'touch', ids: [a[0], b[0]],
    d0: Math.max(8, Math.hypot(a[1].x - b[1].x, a[1].y - b[1].y)),
    z0: v.zoom, fx: (c.x - v.panX) / v.zoom, fy: (c.y - v.panY) / v.zoom,
  };
  setHover(null);
  updateCursor();
}
function updatePinch() {
  const g = gesture;
  const pa = touches.get(g.ids[0]), pb = touches.get(g.ids[1]);
  if (!pa || !pb) return;
  const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
  const c = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
  const z = clampZoom(g.z0 * (d / g.d0));
  applyView(z, c.x - g.fx * z, c.y - g.fy * z);
}

function onWheel(e) {
  if (!state.doc) return;
  e.preventDefault();
  refreshRect();
  const p = localPos(e);
  let dx = e.deltaX, dy = e.deltaY;
  if (e.deltaMode === 1) { dx *= 16; dy *= 16; } else if (e.deltaMode === 2) { dx *= H || 600; dy *= H || 600; }
  const g = gesture;
  if (e.ctrlKey || e.metaKey) {
    // trackpad pinch (ctrlKey wheel) or Ctrl/⌘ + wheel: smooth zoom around the cursor
    zoomAt(state.view.zoom * Math.exp(-clamp(dy, -60, 60) * 0.01), p.x, p.y);
  } else {
    const now = performance.now();
    if (e.deltaX !== 0 || (e.deltaMode === 0 && e.deltaY !== 0 && Math.abs(e.deltaY) < 40)) lastTrackpad = now;
    const wheelLike = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 40 && e.deltaX === 0 && now - lastTrackpad > 300);
    if (wheelLike && !e.shiftKey) stepZoom(dy < 0 ? 1 : -1, p);
    else {
      if (e.shiftKey && dx === 0) { dx = dy; dy = 0; }
      panBy(-dx, -dy);
    }
  }
  if (g?.kind === 'pan') { g.px = state.view.panX; g.py = state.view.panY; g.sx = lastPointer?.x ?? g.sx; g.sy = lastPointer?.y ?? g.sy; }
}

function interactiveTarget(t) {
  return !!t?.closest?.('button, a[href], select, summary, [role=button], [role=menuitem], [role=tab], [contenteditable]');
}

function onKeyDown(e) {
  if (e.key === 'Escape' && gesture && gesture.kind !== 'dead' && gesture.kind !== 'pinch') {
    e.preventDefault(); e.stopPropagation();
    const g = gesture;
    if (g.kind === 'tool') cancelToolGesture();
    else if (g.kind === 'pan') endPan();
    else { gesture = null; if (g.id != null) release(g.id); scheduleOverlay(); }
    updateCursor();
    return;
  }
  if (e.code === 'Space' || e.key === ' ') {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target?.closest?.('.dlg, .menu, [role=dialog]')) return;
    if (!pointerInside && interactiveTarget(e.target)) return;
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; updateCursor(); scheduleOverlay(); }
    return;
  }
  if (e.key === 'Shift' || e.key === 'Alt' || e.key === 'Control' || e.key === 'Meta') onModifier(e);
}

function onKeyUp(e) {
  if (e.code === 'Space' || e.key === ' ') {
    if (spaceDown) { spaceDown = false; e.preventDefault(); updateCursor(); scheduleOverlay(); }
    return;
  }
  if (e.key === 'Shift' || e.key === 'Alt' || e.key === 'Control' || e.key === 'Meta') onModifier(e);
}

/** Modifier pressed/released mid-drag: shape & selection tools re-evaluate (e.g. Shift = constrain). */
function onModifier(e) {
  if (altDown !== e.altKey) { altDown = e.altKey; updateCursor(); }
  const g = gesture;
  if (!g || g.kind !== 'tool' || !g.lastNative) return;
  const t = getTool(g.toolId);
  if (!t || (t.group !== 'shape' && t.group !== 'select')) return;
  const ev = makeEvt(g.lastNative, g.lastP, false, g.last, g.button, g.pressure);
  ev.shift = e.shiftKey; ev.alt = e.altKey; ev.mod = e.ctrlKey || e.metaKey;
  try { t.onMove?.(ev); } catch (err) { console.error(err); }
}

function refreshHover() {
  if (!pointerInside || !lastPointer || gesture || lastPointerType === 'touch') return;
  const [fx, fy] = vp.toCell(lastPointer.x, lastPointer.y);
  setHover({ x: Math.floor(fx), y: Math.floor(fy) });
}

function updateCursor() {
  if (!ovlCv) return;
  let c;
  if (gesture && (gesture.kind === 'pan' || gesture.kind === 'pinch')) c = 'grabbing';
  else if (spaceDown) c = 'grab';
  else {
    const t = getTool();
    c = t?.id === 'zoom' ? (altDown ? 'zoom-out' : 'zoom-in') : (t?.cursor || 'crosshair');
  }
  if (ovlCv.style.cursor !== c) ovlCv.style.cursor = c;
}

// ---------------------------------------------------------------------------------------------
// events
function bindEvents() {
  const rr = () => requestRender();
  bus.on('render', renderAll);
  bus.on('pixels:changed', (p) => { compDirty = true; invalidateOnion(p?.keys); requestRender(); });
  bus.on('doc:changed', () => {
    compDirty = true; onionCache.clear();
    onDocResized();
    updStatusDoc(); updStatusFrame();
    requestRender();
  });
  bus.on('doc:new', (doc) => {
    compDirty = true; onionCache.clear(); comp.valid = false; styleDirty = 'full';
    selPathFor = undefined; curCache.key = '';
    if (gesture && gesture.kind !== 'pinch' && gesture.kind !== 'dead') {
      const g = gesture; gesture = null; if (g.id != null) release(g.id); updateCursor();
    }
    const d = doc || state.doc;
    if (d) { lastDocW = d.width; lastDocH = d.height; }
    fitToScreen();
    updStatusAll();
    requestRender();
  });
  bus.on('frame:active', () => { compDirty = true; updStatusFrame(); requestRender(); });
  bus.on('layer:active', rr);
  bus.on('view:changed', (patch) => {
    const v = state.view;
    if (!Number.isFinite(v.zoom) || v.zoom < MIN_ZOOM || v.zoom > MAX_ZOOM) { setView({ zoom: clampZoom(v.zoom) }); return; }
    updZoomUI();
    if (patch && ('zoom' in patch || 'panX' in patch || 'panY' in patch)) refreshHover();
    requestRender();
  });
  bus.on('selection:changed', () => { selPathFor = undefined; updStatusSel(); ensureAnts(); requestRender(); });
  bus.on('tool:changed', () => {
    if (gesture && (gesture.kind === 'tool' || gesture.kind === 'zoomtool')) {
      const g = gesture; gesture = null; release(g.id); // setTool already cancelled the old tool
    }
    updateCursor(); updStatusTool(); requestRender();
  });
  bus.on('tooloptions:changed', rr);
  bus.on('brush:changed', rr);
  bus.on('color:changed', rr);
  bus.on('playback:changed', rr);
  bus.on('hover:changed', () => { updStatusPos(); scheduleOverlay(); });
  bus.on('dirty:changed', updStatusDirty);
  bus.on('registry:changed', (p) => { if (p?.kind === 'tool' && p.id === state.tool) { updStatusTool(); updateCursor(); } });
  bus.on('app:ready', () => { registerGridSettingsFallback(); updStatusAll(); updateCursor(); updatePillTitles(); measure(); });
}

/** The canvas was resized (doc:changed): keep the doc centred where it was. */
function onDocResized() {
  const d = state.doc;
  if (!d) return;
  if (d.width === lastDocW && d.height === lastDocH) return;
  const v = state.view;
  const dx = ((d.width - lastDocW) * v.zoom) / 2, dy = ((d.height - lastDocH) * v.zoom) / 2;
  lastDocW = d.width; lastDocH = d.height;
  curCache.key = '';
  applyView(v.zoom, v.panX - dx, v.panY - dy);
}

// ---------------------------------------------------------------------------------------------
// zoom pill
function buildPill() {
  const mk = (label, html, onClick, cls) => h('button', {
    class: cls, type: 'button', 'aria-label': label, title: label, html,
    on: { click: onClick, pointerdown: (e) => e.stopPropagation(), dblclick: (e) => e.preventDefault() },
  });
  pillVal = h('button', {
    class: 'vp-zoom-val mono', type: 'button', title: 'Fit to screen', 'aria-label': 'Zoom level — fit to screen',
    on: { click: () => fitToScreen() },
  }, '100%');
  pill = h('div', { class: 'vp-zoom', role: 'group', 'aria-label': 'Zoom' },
    mk('Zoom out', ICON.minus, () => zoomOut(), 'vp-zoom-btn'),
    pillVal,
    mk('Zoom in', ICON.plus, () => zoomIn(), 'vp-zoom-btn'));
}

const fmtZoom = (z) => `${z >= 10 ? Math.round(z * 100) : Math.round(z * 1000) / 10}%`.replace(/\.0%$/, '%');
function updZoomUI() {
  const s = fmtZoom(state.view.zoom);
  setTxt(pillVal, s);
  setTxt(sb.zoom, s);
}

// ---------------------------------------------------------------------------------------------
// status bar
function setTxt(el, s) { if (el && el.textContent !== s) el.textContent = s; }

function buildStatusbar() {
  const bar = document.getElementById('statusbar');
  if (!bar) return;
  bar.textContent = '';
  bar.classList.add('vp-statusbar');
  sb.pos = h('span', { class: 'vp-sb-val' });
  sb.posWrap = h('span', { class: 'vp-sb-item vp-sb-pos', title: 'Cursor cell (x, y)' }, h('span', { class: 'vp-sb-ico', html: ICON.cross }), sb.pos);
  sb.fill = h('i');
  sb.swatch = h('span', { class: 'swatch vp-sb-swatch' }, sb.fill);
  sb.hex = h('span', { class: 'vp-sb-hex' });
  sb.color = h('span', { class: 'vp-sb-item vp-sb-color vp-off', title: 'Color under the cursor' }, sb.swatch, sb.hex);
  sb.sel = h('span', { class: 'vp-sb-item vp-sb-sel', title: 'Selection size', hidden: true });
  sb.tool = h('span', { class: 'vp-sb-item vp-sb-tool', title: 'Active tool' });
  sb.frame = h('span', { class: 'vp-sb-item vp-sb-frame', title: 'Current frame' });
  sb.size = h('span', { class: 'vp-sb-item vp-sb-size', title: 'Canvas size (cells)' });
  sb.zoom = h('button', { class: 'vp-sb-item vp-sb-zoom', type: 'button', title: 'Zoom — click to fit', on: { click: () => fitToScreen() } });
  sb.dirty = h('span', { class: 'vp-sb-dirty', title: 'Unsaved changes', role: 'img', 'aria-label': 'Unsaved changes', hidden: true });
  bar.append(sb.posWrap, sb.color, h('span', { class: 'vp-sb-spacer' }), sb.sel, sb.tool, sb.frame, sb.size, sb.zoom, sb.dirty);
}

function hoverInDoc() {
  const hv = state.hover, d = state.doc;
  return !!(hv && d && hv.x >= 0 && hv.y >= 0 && hv.x < d.width && hv.y < d.height);
}

function updStatusPos() {
  const hv = state.hover;
  setTxt(sb.pos, hoverInDoc() ? `${hv.x}, ${hv.y}` : '');
  updStatusColor();
}

let lastColorShown = -1;
function updStatusColor() {
  if (!sb.color) return;
  const hv = state.hover;
  const inDoc = hoverInDoc() && comp.valid && comp.w === state.doc.width && comp.h === state.doc.height;
  sb.color.classList.toggle('vp-off', !inDoc);
  if (!inDoc) { lastColorShown = -1; setTxt(sb.hex, ''); return; }
  const c = comp.cur[hv.y * comp.w + hv.x] >>> 0;
  if (c === lastColorShown) return;
  lastColorShown = c;
  sb.fill.style.background = c ? packedToCss(c) : 'transparent';
  setTxt(sb.hex, c ? packedToHex(c) : 'transparent');
}

function updStatusDoc() {
  const d = state.doc;
  setTxt(sb.size, d ? `${d.width} × ${d.height}` : '');
}
function updStatusFrame() {
  const d = state.doc;
  if (!d) return;
  setTxt(sb.frame, `Frame ${Math.max(0, frameIndex(d.activeFrame)) + 1}/${d.frames.length}`);
}
function updStatusSel() {
  const s = state.selection;
  if (!sb.sel) return;
  sb.sel.hidden = !s;
  if (!s) return;
  let n = 0;
  if (s.mask) { for (let i = 0; i < s.mask.length; i++) if (s.mask[i]) n++; }
  const extra = s.mask && n !== s.w * s.h ? ` (${n})` : '';
  setTxt(sb.sel, `Sel ${s.w} × ${s.h}${extra}`);
}
function updStatusTool() { setTxt(sb.tool, getTool()?.label || ''); }
function updStatusDirty() { if (sb.dirty) sb.dirty.hidden = !state.dirty; }
function updStatusAll() {
  updStatusPos(); updStatusDoc(); updStatusFrame(); updStatusSel(); updStatusTool(); updStatusDirty(); updZoomUI();
}

// ---------------------------------------------------------------------------------------------
// tools + commands
function registerViewTools() {
  registerTool({
    id: 'hand', label: 'Hand', icon: ICON.hand, shortcut: 'H', group: 'misc', order: 90,
    cursor: 'grab', usesBrush: false, cellCursor: false,
  });
  registerTool({
    id: 'zoom', label: 'Zoom', icon: ICON.zoom, shortcut: 'Z', group: 'misc', order: 91,
    cursor: 'zoom-in', usesBrush: false, cellCursor: false,
  });
}

function setCellStyle(s) {
  if (!STYLE_IDS.includes(s)) return;
  setView({ cellStyle: s });
  if (s !== 'square' && state.view.zoom < STYLE_MIN_ZOOM) toast(`Cell styles show from ${STYLE_MIN_ZOOM * 100}% zoom`);
}

function registerViewCommands() {
  const toggle = (id, label, key, icon, extra = {}) => registerCommand({
    id, label, icon, checked: () => !!state.view[key], run: () => setView({ [key]: !state.view[key] }), ...extra,
  });
  registerCommand({ id: 'view.zoomIn', label: 'Zoom in', icon: ICON.zoomIn, shortcut: ['Mod+=', '=', '+'], keywords: 'magnify bigger closer', run: () => stepZoom(1, kbdAnchor()) });
  registerCommand({ id: 'view.zoomOut', label: 'Zoom out', icon: ICON.zoomOut, shortcut: ['Mod+-', '-'], keywords: 'smaller further', run: () => stepZoom(-1, kbdAnchor()) });
  registerCommand({ id: 'view.fit', label: 'Fit to screen', icon: ICON.fit, shortcut: 'Mod+0', keywords: 'zoom fit center reset view', run: () => fitToScreen() });
  registerCommand({ id: 'view.actual', label: 'Actual size (100%)', icon: ICON.actual, shortcut: 'Mod+1', keywords: 'zoom 100 one to one', run: () => setZoom(1) });
  registerCommand({ id: 'view.zoom800', label: 'Zoom 800%', icon: ICON.zoomIn, keywords: 'zoom 8x', run: () => setZoom(8) });
  toggle('view.toggleGrid', 'Show grid', 'showGrid', ICON.grid, { shortcut: "Mod+'", keywords: 'grid lines cells' });
  toggle('view.toggleMajorGrid', 'Show major grid lines', 'showMajor', ICON.majorGrid, { keywords: 'grid major every' });
  toggle('view.toggleTile', 'Tile preview', 'tilePreview', ICON.tile, { keywords: 'seamless pattern repeat wrap tiling' });
  toggle('view.toggleChecker', 'Transparency checkerboard', 'checker', ICON.checker, { keywords: 'checker transparent background' });
  toggle('view.toggleSymmetryGuides', 'Symmetry guides', 'showSymmetryGuides', ICON.symmetry, { keywords: 'mirror axis guides' });
  registerCommand({
    id: 'view.toggleOnion', label: 'Onion skin', icon: ICON.onion, hidden: true, keywords: 'onion ghost previous next frames animation',
    checked: () => !!state.view.onion?.enabled, run: () => setView({ onion: { enabled: !state.view.onion?.enabled } }),
  });
  registerCommand({
    id: 'view.cellStyle', label: 'Cycle cell style', icon: ICON.style, keywords: 'cell style bead stitch dots round square',
    run: (arg) => {
      const s = typeof arg === 'string' ? arg : STYLE_IDS[(STYLE_IDS.indexOf(state.view.cellStyle) + 1) % STYLE_IDS.length];
      setCellStyle(s);
    },
  });
  for (const s of CELL_STYLES) {
    registerCommand({
      id: `view.cellStyle.${s.id}`, label: s.label, keywords: `cell style ${s.id}`,
      checked: () => (state.view.cellStyle || 'square') === s.id, run: () => setCellStyle(s.id),
    });
  }

  addMenuItem('view', { command: 'view.zoomIn', group: 'zoom', order: 10 });
  addMenuItem('view', { command: 'view.zoomOut', group: 'zoom', order: 20 });
  addMenuItem('view', { command: 'view.actual', group: 'zoom', order: 30 });
  addMenuItem('view', { command: 'view.zoom800', group: 'zoom', order: 35 });
  addMenuItem('view', { command: 'view.fit', group: 'zoom', order: 40 });
  addMenuItem('view', { command: 'view.toggleGrid', group: 'grid', order: 10 });
  addMenuItem('view', { command: 'view.toggleMajorGrid', group: 'grid', order: 20 });
  addMenuItem('view', { command: 'view.toggleChecker', group: 'grid', order: 30 });
  addMenuItem('view', { command: 'view.toggleSymmetryGuides', group: 'grid', order: 40 });
  addMenuItem('view', { command: 'view.toggleTile', group: 'style', order: 10 });
  // Onion skin lives in the Frame menu (frame.onion); cell styles are set through View ▸ Craft mode, so they
  // aren't listed here a second time (the commands stay available in the command palette).
}

/** Grid settings dialog — only registered if no other module (e.g. craft) provides view.gridSettings. */
function registerGridSettingsFallback() {
  if (commands.has('view.gridSettings')) return;
  registerCommand({ id: 'view.gridSettings', label: 'Grid settings…', icon: ICON.settings, keywords: 'grid major color colour', run: openGridSettings });
  addMenuItem('view', { command: 'view.gridSettings', group: 'grid', order: 50 });
}

function openGridSettings() {
  const v = state.view;
  const hex6 = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : null);
  const colorIn = h('input', {
    type: 'color', class: 'vp-color-in', 'aria-label': 'Grid color',
    value: hex6(v.gridColor) || (theme.dark ? '#ffffff' : '#000000'), disabled: !v.gridColor,
  });
  colorIn.addEventListener('input', () => setView({ gridColor: colorIn.value }));
  const showGrid = toggleField({ label: 'Show grid', checked: !!v.showGrid, onChange: (b) => setView({ showGrid: b }) });
  const showMajor = toggleField({ label: 'Major lines', checked: !!v.showMajor, onChange: (b) => setView({ showMajor: b }) });
  const major = numberField({
    label: 'Major line every', value: v.majorEvery, min: 1, max: 256, step: 1,
    onChange: (n) => { const k = clamp(Math.round(n) || 1, 1, 256); major.input.value = k; setView({ majorEvery: k }); },
  });
  major.input.addEventListener('input', () => { const n = Math.round(Number(major.input.value)); if (n >= 1 && n <= 256) setView({ majorEvery: n }); });
  const auto = toggleField({
    label: 'Automatic color (follows the theme)', checked: !v.gridColor,
    onChange: (b) => { colorIn.disabled = b; setView({ gridColor: b ? null : colorIn.value }); },
  });
  openDialog({
    title: 'Grid settings', width: '360px',
    content: h('div', { class: 'stack vp-grid-dlg' },
      showGrid.el, showMajor.el, major.el, auto.el,
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Grid color'), colorIn),
      h('p', { class: 'muted small vp-dlg-note' }, `Cell lines appear from ${GRID_MIN_ZOOM * 100}% zoom, major lines from ${MAJOR_MIN_ZOOM * 100}%.`)),
    buttons: [{ label: 'Done', primary: true }],
  });
}

function updatePillTitles() {
  if (!pill) return;
  const [out, , inn] = pill.children;
  out.title = `Zoom out (${formatShortcut('Mod+-')})`;
  inn.title = `Zoom in (${formatShortcut('Mod+=')})`;
  pillVal.title = `Fit to screen (${formatShortcut('Mod+0')})`;
  if (sb.zoom) sb.zoom.title = `Zoom — click to fit (${formatShortcut('Mod+0')})`;
}
