// io/project — project files (new / open / save), image import (photo → pattern),
// canvas size & scale dialogs, autosave to localStorage, drag & drop, and the
// built-in animated sample document.
import {
  state, bus, history, h, svgIcon, openDialog, confirmDialog, promptDialog, toast,
  registerCommand, addMenuItem, runCommand, commands, rangeField, toggleField,
  createDoc, setDoc, serializeDoc, deserializeDoc, setView, setPrimary, setSecondary, markDirty, renameDoc,
  uid, celKey, DEFAULT_PALETTE, rgba, packedToHex, packedToCss, hexToPacked,
  resizeCanvas, resizeImage, compositeFrame, pixelsToCanvas, toImageData, saveFile, pickFile,
} from '../core/index.js';

// ------------------------------------------------------------------ constants
export const AUTOSAVE_KEY = 'gridloom:autosave';
export const NEWDOC_KEY = 'gridloom:newdoc';
export const IMPORT_KEY = 'gridloom:import';
const MAX_SIZE = 1024;
const IMAGE_ACCEPT = 'image/png,image/gif,image/jpeg,image/webp';
const OPEN_ACCEPT = '.json,application/json,' + IMAGE_ACCEPT;
const CELL_STYLES = ['square', 'rounded', 'round', 'bead', 'stitch'];
const CELL_STYLE_LABELS = { square: 'Square pixels', rounded: 'Rounded (knit)', round: 'Dots (LED)', bead: 'Beads', stitch: 'Cross-stitch' };
const DEFAULT_VIEW = Object.freeze({ cellStyle: 'square', majorEvery: 8, tilePreview: false });

// ------------------------------------------------------------------ icons (hard-coded markup)
const I = {
  newDoc: svgIcon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>'),
  open: svgIcon('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  save: svgIcon('<path d="M5 3h11l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2z"/><path d="M8 3v5h7V3M8 21v-7h8v7"/>'),
  image: svgIcon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/>'),
  canvasSize: svgIcon('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>'),
  scale: svgIcon('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
  sample: svgIcon('<path d="M4 19c0-6 3.6-10 8-10s8 4 8 10z"/><path d="M10 14v1M14 14v1"/>'),
  link: svgIcon('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', { size: 16 }),
  unlink: svgIcon('<path d="M10 14a4 4 0 0 0 5.7 0l.7-.7M18.3 11.7l.7-.7a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-.7.7M5.7 12.3l-.7.7a4 4 0 0 0 5.7 5.7l1-1"/><path d="M4 4l16 16" opacity=".55"/>', { size: 16 }),
  swap: svgIcon('<path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4"/>', { size: 16 }),
  reset: svgIcon('<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>', { size: 15 }),
  drop: svgIcon('<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>', { size: 28, sw: 1.6 }),
};

// ------------------------------------------------------------------ small helpers
const clampSize = (v, fb = 1) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(MAX_SIZE, n) : fb; };
const fmtInt = (n) => Number(n).toLocaleString('en-US');
const baseName = (n) => String(n || '').replace(/\.[^./\\]+$/, '').replace(/\.gridloom$/i, '').trim();
const c255 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);
const isCoarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
function lsGet(key) { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch { return null; } }
function lsSet(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; } }
const safely = (fn) => (...a) => Promise.resolve().then(() => fn(...a)).catch((e) => {
  console.error('[project]', e); toast('Something went wrong: ' + (e?.message || e), { type: 'error' });
});

/** File-name-safe version of a document name ('My Sprite #2' → 'My-Sprite-2'). */
export function safeFileName(name) {
  const s = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\w\- .]+/g, '-').replace(/[\s.]+/g, '-').replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  return (s || 'untitled').slice(0, 80);
}

function pickView(v = state.view) {
  return { cellStyle: v.cellStyle || 'square', majorEvery: Number(v.majorEvery) || 0, tilePreview: !!v.tilePreview };
}
function applyView(v) {
  if (!v || typeof v !== 'object') return;
  const patch = {};
  if (CELL_STYLES.includes(v.cellStyle)) patch.cellStyle = v.cellStyle;
  if (Number.isFinite(Number(v.majorEvery))) patch.majorEvery = Math.max(0, Math.min(512, Number(v.majorEvery) | 0));
  if (typeof v.tilePreview === 'boolean') patch.tilePreview = v.tilePreview;
  if (Object.keys(patch).length) setView(patch);
}
function fitViewSoon() {
  requestAnimationFrame(() => { if (commands.has('view.fit')) runCommand('view.fit'); });
}
/** Replace the document; view prefs are applied first so doc:new listeners have the last word. */
function loadDoc(doc, view, { dirty = false } = {}) {
  applyView(view || DEFAULT_VIEW);
  setDoc(doc, { dirty });
  fitViewSoon();
}

async function confirmDiscard(action) {
  if (!state.dirty) return true;
  return confirmDialog(`You have unsaved changes in “${state.doc.name}”. Discard them and ${action}?`,
    { title: 'Discard changes?', okLabel: 'Discard', danger: true });
}

/** Resolved CSS colour of a custom property (for canvas drawing). */
function cssColor(name) {
  const probe = h('span', { style: { color: `var(${name})`, display: 'none' } });
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}

/** Segmented control with optional swatch chips; type=button so it never submits. */
function chipSeg({ choices, value, onChange, label = '', className = '' }) {
  const el = h('div', { class: ['seg', 'pj-seg', className], role: 'radiogroup', 'aria-label': label });
  const btns = choices.map((c) => {
    const b = h('button', { class: 'seg-btn', type: 'button', role: 'radio', title: c.title || c.label },
      c.swatch !== undefined ? h('span', { class: 'swatch pj-chip' }, c.swatch ? h('i', { style: { background: c.swatch } }) : null) : null,
      h('span', {}, c.label));
    b.addEventListener('click', () => { set(c.value); onChange?.(c.value); });
    el.append(b);
    return [c.value, b];
  });
  function set(v) { for (const [val, b] of btns) { b.classList.toggle('on', val === v); b.setAttribute('aria-checked', String(val === v)); } }
  set(value);
  return { el, set, btn: (v) => btns.find(([x]) => x === v)?.[1] };
}

function section(title, ...kids) {
  return h('section', { class: 'pj-sec' }, title ? h('h3', { class: 'pj-sec-title' }, title) : null, ...kids);
}

/** W/H number inputs with an aspect-lock toggle (and optional swap). */
function sizeFields({ w, h: hh, locked = false, swap = false, onChange }) {
  let lock = locked, ratio = w / hh;
  const mk = (v, lbl) => h('input', { class: 'input pj-num', type: 'number', min: 1, max: MAX_SIZE, step: 1, value: v, inputmode: 'numeric', 'aria-label': lbl });
  const wi = mk(w, 'Width'), hi = mk(hh, 'Height');
  const lockBtn = h('button', { class: 'icon-btn pj-lock', type: 'button', title: 'Lock aspect ratio', 'aria-label': 'Lock aspect ratio' });
  const paintLock = () => { lockBtn.innerHTML = lock ? I.link : I.unlink; lockBtn.setAttribute('aria-pressed', String(lock)); };
  paintLock();
  const val = (inp) => { const n = Number(inp.value); return Number.isFinite(n) && n >= 1 ? Math.min(MAX_SIZE, Math.round(n)) : null; };
  const emit = () => onChange?.(get());
  wi.addEventListener('input', () => { const v = val(wi); if (v == null) return; if (lock) hi.value = clampSize(v / ratio); emit(); });
  hi.addEventListener('input', () => { const v = val(hi); if (v == null) return; if (lock) wi.value = clampSize(v * ratio); emit(); });
  for (const inp of [wi, hi]) inp.addEventListener('blur', () => { inp.value = clampSize(inp.value, inp === wi ? get().w : get().h); emit(); });
  lockBtn.addEventListener('click', () => { lock = !lock; const g = get(); ratio = g.w / g.h; paintLock(); });
  const swapBtn = swap ? h('button', { class: 'icon-btn pj-swap', type: 'button', title: 'Swap width and height', 'aria-label': 'Swap width and height', html: I.swap }) : null;
  swapBtn?.addEventListener('click', () => { const g = get(); set(g.h, g.w); emit(); });
  function get() { return { w: val(wi) ?? 1, h: val(hi) ?? 1 }; }
  function set(nw, nh) { wi.value = nw; hi.value = nh; ratio = nw / nh; }
  const el = h('div', { class: 'pj-size' },
    h('label', { class: 'pj-dim' }, h('span', {}, 'W'), wi),
    lockBtn,
    h('label', { class: 'pj-dim' }, h('span', {}, 'H'), hi),
    swapBtn);
  return { el, get, set, wi, hi };
}

// ======================================================================
// Presets for new documents
// ======================================================================
const V = (cellStyle, majorEvery, tilePreview = false) => ({ cellStyle, majorEvery, tilePreview });
export const PRESET_GROUPS = [
  { id: 'pixel', label: 'Pixel art', items: [
    { id: 'icon8', label: 'Icon', w: 8, h: 8, view: V('square', 8) },
    { id: 'icon16', label: 'Icon', w: 16, h: 16, view: V('square', 8) },
    { id: 'icon32', label: 'Icon', w: 32, h: 32, view: V('square', 8) },
    { id: 'icon48', label: 'Icon', w: 48, h: 48, view: V('square', 8) },
    { id: 'icon64', label: 'Icon', w: 64, h: 64, view: V('square', 8) },
    { id: 'icon128', label: 'Icon', w: 128, h: 128, view: V('square', 16) },
    { id: 'gameboy', label: 'Game Boy', w: 160, h: 144, view: V('square', 8) },
  ] },
  { id: 'tiles', label: 'Tiles', items: [
    { id: 'tile16', label: 'Tile', w: 16, h: 16, view: V('square', 8, true) },
    { id: 'tile32', label: 'Tile', w: 32, h: 32, view: V('square', 8, true) },
  ] },
  { id: 'beads', label: 'Beads', items: [
    { id: 'peg29', label: 'Pegboard', w: 29, h: 29, view: V('bead', 0) },
    { id: 'peg58', label: 'Large pegboard', w: 58, h: 58, view: V('bead', 29) },
  ] },
  { id: 'stitch', label: 'Cross-stitch', items: [
    { id: 'xs50', label: 'Chart', w: 50, h: 50, view: V('stitch', 10) },
    { id: 'xs100', label: 'Large chart', w: 100, h: 100, view: V('stitch', 10) },
  ] },
  { id: 'led', label: 'LED & hardware', items: [
    { id: 'led8', label: 'Matrix', w: 8, h: 8, view: V('round', 0), bg: 'black' },
    { id: 'led16', label: 'Matrix', w: 16, h: 16, view: V('round', 8), bg: 'black' },
    { id: 'led32x8', label: 'Matrix', w: 32, h: 8, view: V('round', 8), bg: 'black' },
    { id: 'hub64', label: 'Panel', w: 64, h: 32, view: V('round', 8), bg: 'black' },
    { id: 'oled', label: 'OLED', w: 128, h: 64, view: V('round', 8), bg: 'black', palette: ['#000000', '#ffffff'], paletteLabel: '2-color' },
  ] },
  { id: 'knit', label: 'Knitting & blankets', items: [
    { id: 'blanket', label: 'Blanket', w: 40, h: 60, view: V('rounded', 10) },
  ] },
];
const findPreset = (id) => { for (const g of PRESET_GROUPS) for (const p of g.items) if (p.id === id) return { ...p, group: g }; return null; };

/** Small SVG glyph that shows a preset's aspect ratio and cell style. Hard-coded data only. */
function presetGlyph(p) {
  const S = 30, ar = p.w / p.h;
  const gw = ar >= 1 ? S : S * ar, gh = ar >= 1 ? S / ar : S;
  // denser grids for bigger documents, but keep cells ≥ ~3.5 svg units
  const shortCells = Math.max(2, Math.min(Math.floor(Math.min(gw, gh) / 3.5), Math.round(Math.log2(Math.min(p.w, p.h)))));
  const cell = Math.min(gw, gh) / shortCells;
  const cols = Math.max(1, Math.round(gw / cell)), rows = Math.max(1, Math.round(gh / cell));
  const ox = (40 - cols * cell) / 2, oy = (40 - rows * cell) / 2;
  const style = p.view.cellStyle;
  let s = '';
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const t = (i + (rows - 1 - j)) / Math.max(1, cols + rows - 2);
    const op = (0.22 + 0.78 * t).toFixed(2);
    const x = ox + i * cell, y = oy + j * cell, c = cell, cx = x + c / 2, cy = y + c / 2;
    if (style === 'round') s += `<circle cx="${cx}" cy="${cy}" r="${c * 0.4}" fill="currentColor" opacity="${op}"/>`;
    else if (style === 'bead') s += `<circle cx="${cx}" cy="${cy}" r="${c * 0.3}" fill="none" stroke="currentColor" stroke-width="${c * 0.24}" opacity="${op}"/>`;
    else if (style === 'stitch') s += `<path d="M${x + c * 0.2} ${y + c * 0.2}L${x + c * 0.8} ${y + c * 0.8}M${x + c * 0.8} ${y + c * 0.2}L${x + c * 0.2} ${y + c * 0.8}" stroke="currentColor" stroke-width="${c * 0.2}" stroke-linecap="round" opacity="${op}"/>`;
    else if (style === 'rounded') s += `<rect x="${x + c * 0.08}" y="${y + c * 0.08}" width="${c * 0.84}" height="${c * 0.84}" rx="${c * 0.32}" fill="currentColor" opacity="${op}"/>`;
    else s += `<rect x="${x + 0.4}" y="${y + 0.4}" width="${c - 0.8}" height="${c - 0.8}" fill="currentColor" opacity="${op}"/>`;
  }
  if (p.view.tilePreview) s += `<rect x="${ox - 2}" y="${oy - 2}" width="${cols * cell + 4}" height="${rows * cell + 4}" fill="none" stroke="currentColor" stroke-dasharray="2 2" opacity=".6"/>`;
  return `<svg class="pj-glyph" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">${s}</svg>`;
}

// ======================================================================
// New document
// ======================================================================
const BG_VALUES = ['transparent', 'white', 'black', 'primary'];

/**
 * Create and load a new document. settings: { name, width, height, background: 'transparent'|'white'|'black'|'primary',
 * palette: 'keep'|'default'|'preset', preset: presetId|null, view: {cellStyle, majorEvery, tilePreview} }
 */
export function createNewDocument(settings = {}) {
  const preset = settings.preset ? findPreset(settings.preset) : null;
  const w = clampSize(settings.width ?? preset?.w ?? 32, 32), hh = clampSize(settings.height ?? preset?.h ?? 32, 32);
  const bg = settings.background || 'transparent';
  const background = bg === 'white' ? rgba(255, 255, 255) : bg === 'black' ? rgba(0, 0, 0) : bg === 'primary' ? state.primary : null;
  let palette;
  if (settings.palette === 'default') palette = DEFAULT_PALETTE;
  else if (settings.palette === 'preset' && preset?.palette) palette = preset.palette.map(hexToPacked);
  else palette = state.doc?.palette?.length ? state.doc.palette : DEFAULT_PALETTE;
  const view = { ...DEFAULT_VIEW, ...(preset?.view || {}), ...(settings.view || {}) };
  const doc = createDoc({ width: w, height: hh, name: String(settings.name || '').trim() || 'Untitled', background, palette });
  doc.meta.view = pickView(view);
  if (preset) doc.meta.preset = preset.id;
  loadDoc(doc, view);
  if (settings.palette === 'preset' && preset?.palette) {
    setPrimary(palette[palette.length - 1], { recent: false });
    setSecondary(palette[0]);
  }
  return doc;
}

export function openNewDocDialog() {
  const last = lsGet(NEWDOC_KEY) || {};
  let preset = findPreset(last.preset || 'icon32');
  let w = clampSize(last.w ?? preset?.w ?? 32, 32), hh = clampSize(last.h ?? preset?.h ?? 32, 32);
  if (preset && (preset.w !== w || preset.h !== hh)) preset = null;
  let bg = BG_VALUES.includes(last.bg) ? last.bg : 'transparent';
  let pal = ['keep', 'default', 'preset'].includes(last.palette) ? last.palette : 'keep';
  if (pal === 'preset' && !preset?.palette) pal = 'keep';
  let view = { ...DEFAULT_VIEW, ...(preset?.view || {}), ...(last.view || {}) };
  let bgAuto = !!last.bgAuto;

  const nameIn = h('input', { class: 'input pj-name', value: 'Untitled', maxlength: 80, 'aria-label': 'Document name', autofocus: !isCoarse() });
  nameIn.addEventListener('focus', () => nameIn.select(), { once: true });
  const size = sizeFields({ w, h: hh, swap: true, onChange: (g) => {
    w = g.w; hh = g.h;
    if (preset && (preset.w !== w || preset.h !== hh)) { preset = null; paintCards(); paintPalette(); }
    paintSummary();
  } });

  // preset cards
  const cardEls = new Map();
  const presetsCol = h('div', { class: 'pj-presets' });
  for (const g of PRESET_GROUPS) {
    const cards = h('div', { class: 'pj-cards' });
    for (const p of g.items) {
      const b = h('button', { class: 'pj-card', type: 'button', 'aria-pressed': 'false', title: `${g.label} — ${p.label} ${p.w} × ${p.h}` },
        h('span', { class: 'pj-card-glyph', html: presetGlyph(p) }),
        h('span', { class: 'pj-card-label' }, p.label),
        h('span', { class: 'pj-card-size mono' }, `${p.w} × ${p.h}`));
      b.addEventListener('click', () => choosePreset(p.id));
      cardEls.set(p.id, b);
      cards.append(b);
    }
    presetsCol.append(h('div', { class: 'pj-cat' }, h('h3', { class: 'pj-sec-title' }, g.label), cards));
  }
  function paintCards() {
    for (const [id, b] of cardEls) { const on = preset?.id === id; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); }
  }
  function choosePreset(id) {
    preset = findPreset(id);
    w = preset.w; hh = preset.h; size.set(w, hh);
    view = { ...DEFAULT_VIEW, ...preset.view };
    if (preset.bg) { bg = preset.bg; bgAuto = true; } else if (bgAuto) { bg = 'transparent'; bgAuto = false; }
    if (preset.palette) pal = 'preset'; else if (pal === 'preset') pal = 'keep';
    bgSeg.set(bg); paintCards(); paintPalette(); paintView(); paintSummary();
  }

  const bgSeg = chipSeg({ label: 'Background', value: bg, onChange: (v) => { bg = v; bgAuto = false; paintSummary(); }, choices: [
    { value: 'transparent', label: 'None', title: 'Transparent', swatch: null },
    { value: 'white', label: 'White', swatch: '#ffffff' },
    { value: 'black', label: 'Black', swatch: '#000000' },
    { value: 'primary', label: 'Primary', title: 'Primary color', swatch: packedToCss(state.primary) },
  ] });
  const palSeg = chipSeg({ label: 'Palette', value: pal, onChange: (v) => { pal = v; }, choices: [
    { value: 'keep', label: 'Keep current' }, { value: 'default', label: 'Default' }, { value: 'preset', label: 'Preset' },
  ] });
  function paintPalette() {
    const pb = palSeg.btn('preset');
    pb.hidden = !preset?.palette;
    if (preset?.palette) pb.lastChild.textContent = preset.paletteLabel || 'Preset';
    if (pal === 'preset' && !preset?.palette) pal = 'keep';
    palSeg.set(pal);
  }
  const styleSel = h('select', { class: 'select pj-style', 'aria-label': 'Cell style' },
    CELL_STYLES.map((s) => h('option', { value: s }, CELL_STYLE_LABELS[s])));
  styleSel.addEventListener('change', () => { view.cellStyle = styleSel.value; });
  const majorIn = h('input', { class: 'input pj-num pj-major', type: 'number', min: 0, max: 512, step: 1, 'aria-label': 'Major grid line every N cells' });
  majorIn.addEventListener('input', () => { const n = Number(majorIn.value); if (Number.isFinite(n) && n >= 0) view.majorEvery = Math.min(512, Math.round(n)); });
  const tileTg = toggleField({ label: 'Tile preview', checked: view.tilePreview, onChange: (v) => { view.tilePreview = v; } });
  function paintView() { styleSel.value = view.cellStyle; majorIn.value = view.majorEvery; tileTg.set(view.tilePreview); }

  const summary = h('div', { class: 'pj-summary' });
  function paintSummary() {
    summary.replaceChildren(
      h('span', { class: 'mono pj-summary-size' }, `${w} × ${hh}`),
      h('span', { class: 'muted' }, ` · ${fmtInt(w * hh)} cells · ${preset ? `${preset.group.label}` : 'Custom size'}`));
  }

  const basics = h('div', { class: 'pj-new-basics' },
    h('label', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Name'), nameIn),
    h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Size (cells)'), size.el));
  const more = h('div', { class: 'pj-new-more' },
    h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Background'), bgSeg.el),
    h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Palette'), palSeg.el),
    h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Display'),
      h('div', { class: 'pj-display' }, styleSel,
        h('label', { class: 'pj-dim pj-major-wrap', title: 'Major grid line every N cells (0 = off)' }, h('span', {}, 'Major'), majorIn)),
      tileTg.el));
  const root = h('div', { class: 'pj-new' }, basics, h('div', { class: 'pj-new-presets' }, presetsCol), more, summary);

  paintCards(); paintPalette(); paintView(); paintSummary();
  if (isCoarse()) (cardEls.get(preset?.id) || cardEls.values().next().value)?.setAttribute('autofocus', '');

  openDialog({
    title: 'New document', width: '780px', className: 'pj-dlg pj-dlg-new', content: root,
    buttons: [
      ...(commands.has('file.samples') ? [{ label: 'Samples…', onClick: () => { setTimeout(() => runCommand('file.samples'), 0); } }] : []),
      { label: 'Cancel' },
      { label: 'Create', primary: true, onClick: () => {
        const g = size.get();
        const settings = { name: nameIn.value, width: g.w, height: g.h, background: bg, palette: pal, preset: preset?.id || null, view: { ...view } };
        lsSet(NEWDOC_KEY, { preset: settings.preset, w: g.w, h: g.h, bg, bgAuto, palette: pal, view: settings.view });
        // close this dialog first, then confirm discarding (stacked dialogs share key handlers)
        setTimeout(safely(async () => {
          if (!(await confirmDiscard('start a new document'))) return;
          createNewDocument(settings);
        }), 0);
      } },
    ],
  });
  requestAnimationFrame(() => cardEls.get(preset?.id)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
}

// ======================================================================
// Save / open
// ======================================================================
/** The project as JSON text (view prefs stored in meta.view). */
export function serializeProject(doc = state.doc) {
  const data = serializeDoc(doc);
  data.meta = { ...(data.meta || {}), view: pickView() };
  return JSON.stringify(data);
}

/** Parse project text into a doc (throws Error with a friendly message). */
export function parseProjectText(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('the file isn’t valid JSON'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('it isn’t a Gridloom project');
  if (obj.format && obj.format !== 'gridloom') throw new Error('it isn’t a Gridloom project');
  try { return deserializeDoc(obj); }
  catch (e) {
    const m = String(e?.message || '');
    if (/size/i.test(m)) throw new Error('the canvas size is not supported (max 1024 × 1024)');
    if (/layers or frames/i.test(m)) throw new Error('the project has no layers or frames');
    throw new Error('it isn’t a valid Gridloom project');
  }
}

/** Load project JSON text as the current document. Returns the doc. */
export function loadProjectText(text, { dirty = false } = {}) {
  const doc = parseProjectText(text);
  loadDoc(doc, doc.meta?.view, { dirty });
  return doc;
}

export async function saveProject({ askName = true } = {}) {
  if (askName && (!state.doc.name || state.doc.name === 'Untitled')) {
    const name = await promptDialog('Save project', state.doc.name || 'Untitled', { label: 'Project name', okLabel: 'Save' });
    if (name == null) return false;
    if (name.trim() && name.trim() !== state.doc.name) renameDoc(name.trim());
  }
  const filename = `${safeFileName(state.doc.name)}.gridloom.json`;
  const ok = await saveFile(filename, serializeProject());
  if (ok) { markDirty(false); scheduleAutosave(); }
  return ok;
}

const isJsonFile = (f) => /\.json$/i.test(f?.name || '') || /json/.test(f?.type || '');
const isImageFile = (f) => /^image\/(png|gif|jpeg|webp|bmp)$/.test(f?.type || '') || /\.(png|gif|jpe?g|webp|bmp)$/i.test(f?.name || '');

export async function openProjectFile() {
  const file = await pickFile(OPEN_ACCEPT);
  if (file) return openFile(file);
  return false;
}

/** Open a File: a .json project, or an image as a new document. */
export async function openFile(file) {
  if (!file) return false;
  if (isJsonFile(file)) {
    if (!(await confirmDiscard('open another project'))) return false;
    let text;
    try { text = await file.text(); } catch { toast(`Couldn’t read “${file.name}”`, { type: 'error' }); return false; }
    try {
      const doc = loadProjectText(text);
      toast(`Opened ${doc.name}`, { type: 'success' });
      return true;
    } catch (e) {
      toast(`Couldn’t open “${file.name}”: ${e.message}`, { type: 'error', duration: 4500 });
      return false;
    }
  }
  if (isImageFile(file)) {
    if (!(await confirmDiscard('open an image'))) return false;
    return openImageAsDoc(file);
  }
  toast('Unsupported file — open a .gridloom.json project or a PNG, GIF, JPEG or WebP image', { type: 'warn', duration: 4000 });
  return false;
}

/** Image → a new document of the image's size (asks when it's big or detected as upscaled pixel art). */
export async function openImageAsDoc(file, { choice = null } = {}) {
  let img;
  try { img = await decodeImage(file); } catch { toast(`Couldn’t read the image “${file?.name || ''}”`, { type: 'error' }); return false; }
  const prep = prepareSource(img, 4096);
  const { w, h: hh } = prep;
  const scale = prep.k === 1 && w * hh <= 16e6 ? detectPixelScale(prep.data, w, hh) : 1;
  const name = baseName(file?.name) || 'Image';
  let opt = choice;
  if (!opt) {
    opt = (Math.max(w, hh) > 256 || scale > 1) ? await askImageSize({ name: file?.name || 'Image', w, h: hh, scale }) : { id: 'full', w, h: hh };
    if (!opt) return false;
  }
  let u32;
  if (opt.id === 'full') {
    u32 = new Uint32Array(prep.data.slice().buffer);
  } else {
    const buf = sampleImage(prep, opt.w, opt.h, { fit: 'stretch', resample: opt.id === 'detected' ? 'nearest' : 'box' });
    u32 = floatToPacked(buf);
  }
  const palette = extractPalette(u32, 64) || (state.doc?.palette?.length ? state.doc.palette : DEFAULT_PALETTE);
  const doc = createDoc({ width: opt.w, height: opt.h, name, palette });
  doc.layers[0].name = 'Image';
  doc.cels[celKey(doc.layers[0].id, doc.frames[0].id)] = u32;
  doc.meta.view = { ...DEFAULT_VIEW };
  loadDoc(doc, DEFAULT_VIEW);
  toast(`Opened ${file?.name || 'image'} — ${opt.w} × ${opt.h}`, { type: 'success' });
  return true;
}

function askImageSize({ name, w, h: hh, scale }) {
  return new Promise((resolve) => {
    const opts = [];
    if (scale > 1) opts.push({ id: 'detected', title: `Pixel art at ${scale}×`, sub: 'Detected upscaled pixel art — restore the original pixels', w: w / scale, h: hh / scale });
    const tooBig = w > MAX_SIZE || hh > MAX_SIZE;
    opts.push({ id: 'full', title: 'Full size', sub: tooBig ? 'Too large — the maximum is 1024 × 1024' : 'Every image pixel becomes a cell', w, h: hh, disabled: tooBig });
    for (const N of [256, 128, 64]) if (Math.max(w, hh) > N) {
      const k = N / Math.max(w, hh);
      opts.push({ id: 'fit' + N, title: `Fit within ${N}`, sub: 'Smooth downscale', w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(hh * k)) });
    }
    let sel = scale > 1 ? 'detected' : (opts.find((o) => o.id === 'fit128') || opts.find((o) => !o.disabled)).id;
    let result = null;
    const group = 'pj-open-' + uid();
    const list = h('div', { class: 'pj-opts', role: 'radiogroup', 'aria-label': 'Canvas size' }, opts.map((o) => {
      const input = h('input', { type: 'radio', name: group, value: o.id, checked: o.id === sel, disabled: !!o.disabled });
      input.addEventListener('change', () => { if (input.checked) sel = o.id; });
      return h('label', { class: ['pj-opt', o.disabled && 'disabled'] }, input,
        h('span', { class: 'pj-opt-text' }, h('span', { class: 'pj-opt-title' }, o.title, o.id === 'detected' ? h('span', { class: 'pj-badge' }, 'Recommended') : null),
          h('span', { class: 'pj-opt-sub' }, o.sub)),
        h('span', { class: 'pj-opt-dims mono' }, `${o.w} × ${o.h}`));
    }));
    openDialog({
      title: 'Open image', width: '440px', className: 'pj-dlg',
      content: h('div', { class: 'stack' },
        h('p', { class: 'dlg-text' }, h('strong', {}, name), ` is ${fmtInt(w)} × ${fmtInt(hh)} px. How big should the canvas be?`),
        list),
      buttons: [{ label: 'Cancel' }, { label: 'Open', primary: true, onClick: () => { result = opts.find((o) => o.id === sel) || null; } }],
      onClose: () => resolve(result),
    });
  });
}

// ======================================================================
// Image decoding & processing (pure functions; exported for tests)
// ======================================================================
export async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob); } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/** Things openImportDialog / importImageToLayer accept. */
export function isImageSource(x) {
  if (!x || typeof x !== 'object') return false;
  const is = (C) => typeof globalThis[C] === 'function' && x instanceof globalThis[C];
  return is('Blob') || is('ImageData') || is('HTMLImageElement') || is('HTMLCanvasElement') || is('ImageBitmap') || is('OffscreenCanvas') || !!(x.data && x.pw);
}

function toDrawable(src) {
  if (typeof ImageData !== 'undefined' && src instanceof ImageData) {
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    c.getContext('2d').putImageData(src, 0, 0);
    return c;
  }
  return src;
}
function srcSize(src) {
  return { w: src.naturalWidth || src.videoWidth || src.width || 0, h: src.naturalHeight || src.videoHeight || src.height || 0 };
}
function readPixels(src, sx, sy, sw, sh, dw, dh, smooth) {
  const c = document.createElement('canvas'); c.width = dw; c.height = dh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = !!smooth;
  if (smooth) g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  return g.getImageData(0, 0, dw, dh).data;
}

/** Read an image/canvas/bitmap/ImageData once: { src, w, h, pw, ph, k, data (RGBA, capped to maxSide) }. */
export function prepareSource(src, maxSide = 2048) {
  if (src && src.data && src.pw) return src; // already prepared
  src = toDrawable(src);
  const { w, h: hh } = srcSize(src);
  if (!w || !hh) throw new Error('The image has no pixels');
  const k = Math.min(1, maxSide / Math.max(w, hh));
  const pw = Math.max(1, Math.round(w * k)), ph = Math.max(1, Math.round(hh * k));
  const data = readPixels(src, 0, 0, w, hh, pw, ph, k < 1);
  return { src, w, h: hh, pw, ph, k: pw / w, data };
}

/** Where the source lands in a W×H target for a fit mode. Source rect in source px, dest rect in cells. */
export function fitRects(sw, sh, W, H, fit = 'contain') {
  if (fit === 'stretch') return { sx: 0, sy: 0, sw, sh, dx: 0, dy: 0, dw: W, dh: H };
  if (fit === 'cover') {
    const s = Math.max(W / sw, H / sh), cw = W / s, ch = H / s;
    return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch, dx: 0, dy: 0, dw: W, dh: H };
  }
  if (fit === 'none') {
    const dw = Math.min(W, sw), dh = Math.min(H, sh);
    return { sx: Math.floor((sw - dw) / 2), sy: Math.floor((sh - dh) / 2), sw: dw, sh: dh, dx: Math.floor((W - dw) / 2), dy: Math.floor((H - dh) / 2), dw, dh };
  }
  const s = Math.min(W / sw, H / sh);
  const dw = Math.max(1, Math.min(W, Math.round(sw * s))), dh = Math.max(1, Math.min(H, Math.round(sh * s)));
  return { sx: 0, sy: 0, sw, sh, dx: Math.floor((W - dw) / 2), dy: Math.floor((H - dh) / 2), dw, dh };
}

/** Area weights along one axis: for each of n dest cells, the source pixels it covers. */
function axisWeights(n, start, span, limit) {
  const f = span / n, idx = [], wts = [], off = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    let a = start + i * f, b = a + f;
    if (b - a < 1) { const c = (a + b) / 2; a = c - 0.5; b = c + 0.5; } // upscaling: 1px box = linear blend
    off[i] = idx.length;
    const i0 = Math.max(0, Math.floor(a)), i1 = Math.min(limit, Math.ceil(b));
    for (let s = i0; s < i1; s++) {
      const wgt = Math.min(b, s + 1) - Math.max(a, s);
      if (wgt > 1e-6) { idx.push(s); wts.push(wgt); }
    }
    if (off[i] === idx.length) { idx.push(Math.max(0, Math.min(limit - 1, Math.floor((a + b) / 2)))); wts.push(1); }
  }
  off[n] = idx.length;
  return { idx: Int32Array.from(idx), wts: Float32Array.from(wts), off };
}

/** Resample a prepared source into a W×H float RGBA buffer (alpha 0 outside the image). */
export function sampleImage(prep, W, H, { fit = 'contain', resample = 'box' } = {}) {
  prep = prepareSource(prep);
  const out = new Float32Array(W * H * 4);
  const R = fitRects(prep.w, prep.h, W, H, fit);
  let data, pw, ph, sx, sy, sw, sh;
  if (fit === 'none') {
    data = readPixels(prep.src, R.sx, R.sy, R.sw, R.sh, R.sw, R.sh, false);
    pw = R.sw; ph = R.sh; sx = 0; sy = 0; sw = pw; sh = ph;
  } else {
    data = prep.data; pw = prep.pw; ph = prep.ph;
    sx = R.sx * prep.k; sy = R.sy * prep.k; sw = R.sw * prep.k; sh = R.sh * prep.k;
  }
  const { dx, dy, dw, dh } = R;
  if (resample === 'nearest') {
    const fx = sw / dw, fy = sh / dh;
    for (let y = 0; y < dh; y++) {
      const syy = Math.min(ph - 1, Math.max(0, Math.floor(sy + (y + 0.5) * fy)));
      for (let x = 0; x < dw; x++) {
        const sxx = Math.min(pw - 1, Math.max(0, Math.floor(sx + (x + 0.5) * fx)));
        const p = (syy * pw + sxx) * 4, o = ((dy + y) * W + dx + x) * 4;
        out[o] = data[p]; out[o + 1] = data[p + 1]; out[o + 2] = data[p + 2]; out[o + 3] = data[p + 3];
      }
    }
    return out;
  }
  const X = axisWeights(dw, sx, sw, pw), Y = axisWeights(dh, sy, sh, ph);
  for (let y = 0; y < dh; y++) {
    const j0 = Y.off[y], j1 = Y.off[y + 1];
    for (let x = 0; x < dw; x++) {
      const i0 = X.off[x], i1 = X.off[x + 1];
      let r = 0, g = 0, b = 0, a = 0, tw = 0;
      for (let j = j0; j < j1; j++) {
        const row = Y.idx[j] * pw, wy = Y.wts[j];
        for (let i = i0; i < i1; i++) {
          const wgt = wy * X.wts[i], p = (row + X.idx[i]) * 4, pa = data[p + 3] * wgt;
          r += data[p] * pa; g += data[p + 1] * pa; b += data[p + 2] * pa; a += pa; tw += wgt;
        }
      }
      const o = ((dy + y) * W + dx + x) * 4;
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / tw; }
    }
  }
  return out;
}

/** In-place brightness / contrast / saturation (-100..100 each). */
export function adjustPixels(buf, { brightness = 0, contrast = 0, saturation = 0 } = {}) {
  if (!brightness && !contrast && !saturation) return buf;
  const B = brightness * 1.28, C = Math.max(-254, Math.min(254, contrast * 2.55));
  const f = (259 * (C + 255)) / (255 * (259 - C)), S = 1 + saturation / 100;
  for (let i = 0; i < buf.length; i += 4) {
    if (buf[i + 3] === 0) continue;
    let r = buf[i], g = buf[i + 1], b = buf[i + 2];
    if (S !== 1) { const l = 0.299 * r + 0.587 * g + 0.114 * b; r = l + (r - l) * S; g = l + (g - l) * S; b = l + (b - l) * S; }
    buf[i] = Math.max(0, Math.min(255, f * (r - 128) + 128 + B));
    buf[i + 1] = Math.max(0, Math.min(255, f * (g - 128) + 128 + B));
    buf[i + 2] = Math.max(0, Math.min(255, f * (b - 128) + 128 + B));
  }
  return buf;
}

const dist2 = (r1, g1, b1, r2, g2, b2) => {
  const rm = (r1 + r2) * 0.5, dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
};
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Median-cut palette (+ k-means refinement) for the solid pixels of a float RGBA buffer.
 * Returns [[r,g,b], ...] sorted dark → light. If the image has ≤ n distinct colours, returns them exactly.
 */
export function medianCut(buf, n = 16, alphaCut = 128) {
  n = Math.max(1, Math.min(256, n | 0));
  const exact = new Map();
  let overflow = false, total = 0;
  const hist = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  for (let i = 0; i < buf.length; i += 4) {
    const a = buf[i + 3];
    if (a === 0 || a < alphaCut) continue;
    const r = c255(buf[i]), g = c255(buf[i + 1]), b = c255(buf[i + 2]);
    if (!overflow) { const key = (r << 16) | (g << 8) | b; exact.set(key, (exact.get(key) || 0) + 1); if (exact.size > n) overflow = true; }
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    hist[k]++; sr[k] += r; sg[k] += g; sb[k] += b; total++;
  }
  if (!total) return [];
  if (!overflow) return [...exact.keys()].map((k) => [(k >> 16) & 255, (k >> 8) & 255, k & 255]).sort((p, q) => lum(p) - lum(q));
  const keys = []; for (let k = 0; k < 32768; k++) if (hist[k]) keys.push(k);
  const m = keys.length;
  const er = new Float64Array(m), eg = new Float64Array(m), eb = new Float64Array(m), ec = new Float64Array(m);
  keys.forEach((k, i) => { const c = hist[k]; er[i] = sr[k] / c; eg[i] = sg[k] / c; eb[i] = sb[k] / c; ec[i] = c; });
  // Variance-based median cut: always split the box with the largest weighted squared error,
  // along its highest-variance channel, at the cut that minimises the two halves' error.
  const CH = [er, eg, eb], CW = [2, 4, 3];
  const ord = new Uint32Array(m); for (let i = 0; i < m; i++) ord[i] = i;
  const mkBox = (lo, hi) => {
    let count = 0; const s = [0, 0, 0], q = [0, 0, 0];
    for (let j = lo; j < hi; j++) {
      const e = ord[j], c = ec[e]; count += c;
      for (let k = 0; k < 3; k++) { const v = CH[k][e]; s[k] += v * c; q[k] += v * v * c; }
    }
    let ch = 0, best = -1, sse = 0;
    for (let k = 0; k < 3; k++) { const v = Math.max(0, q[k] - (s[k] * s[k]) / count) * CW[k]; sse += v; if (v > best) { best = v; ch = k; } }
    return { lo, hi, count, ch, sse };
  };
  const boxes = [mkBox(0, m)];
  while (boxes.length < n) {
    let bi = -1, best = 0;
    for (let i = 0; i < boxes.length; i++) { const b = boxes[i]; if (b.hi - b.lo >= 2 && b.sse > best) { best = b.sse; bi = i; } }
    if (bi < 0) break;
    const b = boxes[bi], arr = CH[b.ch];
    const sub = Array.from(ord.subarray(b.lo, b.hi)).sort((p, q) => arr[p] - arr[q]);
    ord.set(sub, b.lo);
    // prefix sums → error of [lo,cut) + [cut,hi) for every cut
    const len = b.hi - b.lo, pc = new Float64Array(len + 1), ps = [new Float64Array(len + 1), new Float64Array(len + 1), new Float64Array(len + 1)], pq = [new Float64Array(len + 1), new Float64Array(len + 1), new Float64Array(len + 1)];
    for (let j = 0; j < len; j++) {
      const e = ord[b.lo + j], c = ec[e]; pc[j + 1] = pc[j] + c;
      for (let k = 0; k < 3; k++) { const v = CH[k][e]; ps[k][j + 1] = ps[k][j] + v * c; pq[k][j + 1] = pq[k][j] + v * v * c; }
    }
    let cut = 1, bestErr = Infinity;
    for (let j = 1; j < len; j++) {
      const cl = pc[j], cr = pc[len] - cl;
      let err = 0;
      for (let k = 0; k < 3; k++) {
        const sl = ps[k][j], sr2 = ps[k][len] - sl, ql = pq[k][j], qr = pq[k][len] - ql;
        err += (ql - (sl * sl) / cl + qr - (sr2 * sr2) / cr) * CW[k];
      }
      if (err < bestErr) { bestErr = err; cut = j; }
    }
    boxes.splice(bi, 1, mkBox(b.lo, b.lo + cut), mkBox(b.lo + cut, b.hi));
  }
  let cents = boxes.map((b) => {
    let r = 0, g = 0, bl = 0;
    for (let j = b.lo; j < b.hi; j++) { const e = ord[j], c = ec[e]; r += er[e] * c; g += eg[e] * c; bl += eb[e] * c; }
    return [r / b.count, g / b.count, bl / b.count];
  });
  // k-means refinement over the histogram entries
  for (let it = 0; it < 4; it++) {
    const acc = new Float64Array(cents.length * 4);
    for (let e = 0; e < m; e++) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < cents.length; k++) {
        const c = cents[k], d = dist2(er[e], eg[e], eb[e], c[0], c[1], c[2]);
        if (d < bd) { bd = d; best = k; }
      }
      const o = best * 4, c = ec[e];
      acc[o] += er[e] * c; acc[o + 1] += eg[e] * c; acc[o + 2] += eb[e] * c; acc[o + 3] += c;
    }
    cents = cents.map((c, k) => (acc[k * 4 + 3] ? [acc[k * 4] / acc[k * 4 + 3], acc[k * 4 + 1] / acc[k * 4 + 3], acc[k * 4 + 2] / acc[k * 4 + 3]] : c));
  }
  const seen = new Set(), outPal = [];
  for (const c of cents) {
    const p = [c255(c[0]), c255(c[1]), c255(c[2])], key = (p[0] << 16) | (p[1] << 8) | p[2];
    if (!seen.has(key)) { seen.add(key); outPal.push(p); }
  }
  return outPal.sort((p, q) => lum(p) - lum(q));
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Mean distance from each palette colour to its nearest neighbour — scales ordered dithering. */
function paletteSpread(PR, PG, PB, n) {
  if (n < 2) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let bd = Infinity;
    for (let j = 0; j < n; j++) if (i !== j) { const d = Math.hypot(PR[i] - PR[j], PG[i] - PG[j], PB[i] - PB[j]); if (d < bd) bd = d; }
    sum += bd;
  }
  return Math.max(24, Math.min(255, sum / n));
}

/**
 * Map a float RGBA buffer to packed colours. palette: [[r,g,b]] (null = keep colours),
 * packed: output colour per palette entry, dither: 'none'|'fs'|'bayer', strength 0..1,
 * alphaCut: pixels with alpha below it become transparent, the rest solid.
 */
export function quantizePixels(buf, W, H, { palette = null, packed = null, dither = 'none', strength = 0.8, alphaCut = 128 } = {}) {
  const N = W * H, out = new Uint32Array(N);
  const solid = (a) => a > 0 && a >= alphaCut;
  if (!palette || !palette.length) {
    for (let i = 0, p = 0; i < N; i++, p += 4) if (solid(buf[p + 3])) out[i] = rgba(c255(buf[p]), c255(buf[p + 1]), c255(buf[p + 2]), 255);
    return out;
  }
  const n = palette.length;
  const PR = new Float32Array(n), PG = new Float32Array(n), PB = new Float32Array(n);
  palette.forEach(([r, g, b], k) => { PR[k] = r; PG[k] = g; PB[k] = b; });
  const outCol = packed || palette.map(([r, g, b]) => rgba(r, g, b, 255));
  const nearest = (r, g, b) => {
    let best = 0, bd = Infinity;
    for (let k = 0; k < n; k++) {
      const rm = (r + PR[k]) * 0.5, dr = r - PR[k], dg = g - PG[k], db = b - PB[k];
      const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  };
  if (dither === 'none' || strength <= 0) {
    const cache = new Map();
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      if (!solid(buf[p + 3])) continue;
      const r = c255(buf[p]), g = c255(buf[p + 1]), b = c255(buf[p + 2]), key = (r << 16) | (g << 8) | b;
      let k = cache.get(key);
      if (k === undefined) { k = nearest(r, g, b); cache.set(key, k); }
      out[i] = outCol[k];
    }
    return out;
  }
  const cache = new Int16Array(1 << 18).fill(-1);
  const match = (r, g, b) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let k = cache[key];
    if (k < 0) { k = nearest(r, g, b); cache[key] = k; }
    return k;
  };
  if (dither === 'bayer') {
    const spread = paletteSpread(PR, PG, PB, n) * strength;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, p = i * 4;
      if (!solid(buf[p + 3])) continue;
      const t = ((BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16 - 0.5) * spread;
      out[i] = outCol[match(c255(buf[p] + t), c255(buf[p + 1] + t), c255(buf[p + 2] + t))];
    }
    return out;
  }
  // Floyd–Steinberg, serpentine scan; error only spreads between solid pixels
  const wb = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { wb[i * 3] = buf[i * 4]; wb[i * 3 + 1] = buf[i * 4 + 1]; wb[i * 3 + 2] = buf[i * 4 + 2]; }
  let er = 0, eg = 0, eb = 0;
  const add = (x, y, f) => {
    if (x < 0 || x >= W || y >= H) return;
    const j = y * W + x;
    if (!solid(buf[j * 4 + 3])) return;
    wb[j * 3] += er * f; wb[j * 3 + 1] += eg * f; wb[j * 3 + 2] += eb * f;
  };
  for (let y = 0; y < H; y++) {
    const ltr = (y & 1) === 0, dir = ltr ? 1 : -1;
    for (let xi = 0; xi < W; xi++) {
      const x = ltr ? xi : W - 1 - xi, i = y * W + x;
      if (!solid(buf[i * 4 + 3])) continue;
      const r = c255(wb[i * 3]), g = c255(wb[i * 3 + 1]), b = c255(wb[i * 3 + 2]);
      const k = match(r, g, b);
      out[i] = outCol[k];
      er = (r - PR[k]) * strength; eg = (g - PG[k]) * strength; eb = (b - PB[k]) * strength;
      add(x + dir, y, 7 / 16); add(x - dir, y + 1, 3 / 16); add(x, y + 1, 5 / 16); add(x + dir, y + 1, 1 / 16);
    }
  }
  return out;
}

/** Distinct colours of packed pixels, most used first (capped). */
function usedColours(u32, cap = 4096) {
  const m = new Map();
  for (let i = 0; i < u32.length; i++) {
    const c = u32[i];
    if (!c) continue;
    const v = m.get(c);
    if (v === undefined) { if (m.size >= cap) return { colors: [...m.keys()], count: cap, more: true }; m.set(c, 1); } else m.set(c, v + 1);
  }
  return { colors: [...m.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]), count: m.size, more: false };
}

function floatToPacked(buf) {
  const n = buf.length / 4, out = new Uint32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = c255(buf[p + 3]);
    if (a) out[i] = rgba(c255(buf[p]), c255(buf[p + 1]), c255(buf[p + 2]), a);
  }
  return out;
}

/** Palette of an image when it has ≤ max distinct (opaque) colours, sorted dark → light; else null. */
export function extractPalette(u32, max = 64) {
  const seen = new Set();
  for (let i = 0; i < u32.length; i++) {
    const c = u32[i];
    if ((c >>> 24) === 0) continue;
    seen.add((c | 0xff000000) >>> 0);
    if (seen.size > max) return null;
  }
  if (!seen.size) return null;
  return [...seen].sort((a, b) => lum([a & 255, (a >>> 8) & 255, (a >>> 16) & 255]) - lum([b & 255, (b >>> 8) & 255, (b >>> 16) & 255]));
}

/** Detect pixel art that was upscaled by an integer factor (k×k uniform blocks). Returns k (1 = none). */
export function detectPixelScale(data, w, h) {
  const u = data instanceof Uint32Array ? data : new Uint32Array(data.buffer, data.byteOffset, w * h);
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(w, h);
  const same = (a, b) => a === b || ((a >>> 24) === 0 && (b >>> 24) === 0);
  for (let k = Math.min(g, 64); k >= 2; k--) {
    if (g % k || w / k < 4 || h / k < 4) continue;
    let ok = true;
    for (let y = 0; y < h && ok; y++) {
      const by = (y - (y % k)) * w;
      for (let x = 0; x < w; x++) if (!same(u[y * w + x], u[by + x - (x % k)])) { ok = false; break; }
    }
    if (ok) return k;
  }
  return 1;
}

export const IMPORT_DEFAULTS = Object.freeze({
  fit: 'contain', resample: 'box', brightness: 0, contrast: 0, saturation: 0,
  reduce: 'auto', colors: 16, dither: 'none', strength: 80, alphaCut: 128, target: 'layer', paletteMode: 'add',
});
const REMEMBER = ['fit', 'resample', 'reduce', 'colors', 'dither', 'strength', 'alphaCut', 'paletteMode'];

/**
 * Convert an image to W×H packed pixels. opts: see IMPORT_DEFAULTS (strength in %, reduce 'none'|'palette'|'auto').
 * cache (optional object) memoises the resampling step between calls with the same fit/resample/size.
 * Returns { pixels, width, height, palette (packed[] or null), generated, used: {colours,count,more}, ms }.
 */
export function convertImage(src, W, H, opts = {}, cache = null) {
  const o = { ...IMPORT_DEFAULTS, ...opts };
  const t0 = performance.now();
  const prep = prepareSource(src);
  const key = `${W}x${H}:${o.fit}:${o.resample}`;
  let sampled = cache && cache.key === key ? cache.sampled : null;
  if (!sampled) { sampled = sampleImage(prep, W, H, o); if (cache) { cache.key = key; cache.sampled = sampled; } }
  const work = sampled.slice();
  adjustPixels(work, o);
  let palette = null, packed = null, generated = false;
  if (o.reduce === 'palette') {
    const pal = (o.palette || state.doc.palette || []).map((c) => c >>> 0).filter((c) => (c >>> 24) > 0);
    if (pal.length) { packed = pal; palette = pal.map((c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255]); }
  }
  if (o.reduce === 'auto' || (o.reduce === 'palette' && !palette)) {
    palette = medianCut(work, Math.max(2, Math.min(64, o.colors | 0)), o.alphaCut);
    packed = palette.map(([r, g, b]) => rgba(r, g, b, 255));
    generated = true;
  }
  const pixels = quantizePixels(work, W, H, { palette, packed, dither: o.dither, strength: Math.max(0, Math.min(100, o.strength)) / 100, alphaCut: o.alphaCut });
  return { pixels, width: W, height: H, palette: packed, generated, used: usedColours(pixels), ms: performance.now() - t0 };
}

/** Commit a conversion result into the document as ONE undo step. Returns the target layer id or null. */
function commitImport(res, { target = 'layer', paletteMode = 'keep', name = 'Imported image' } = {}) {
  const d = state.doc;
  if (res.width !== d.width || res.height !== d.height) throw new Error('canvas size changed');
  if (target === 'replace') {
    const l = d.layers.find((x) => x.id === d.activeLayer);
    if (!l || l.locked) { toast('The current layer is locked — unlock it or import as a new layer', { type: 'warn' }); return null; }
  }
  let layerId = null, palChanged = false;
  history.structural(target === 'replace' ? 'Replace layer with image' : 'Import image', () => {
    const doc = state.doc;
    if (target === 'replace') layerId = doc.activeLayer;
    else {
      const layer = { id: uid('L'), name: String(name || 'Imported image').slice(0, 60), visible: true, locked: false, opacity: 1, blend: 'normal' };
      const idx = doc.layers.findIndex((l) => l.id === doc.activeLayer);
      doc.layers.splice(idx < 0 ? doc.layers.length : idx + 1, 0, layer);
      doc.activeLayer = layerId = layer.id;
    }
    doc.cels[celKey(layerId, doc.activeFrame)] = res.pixels.slice();
    if (res.generated && res.palette?.length && paletteMode !== 'keep') {
      if (paletteMode === 'replace') { doc.palette = res.palette.slice(); palChanged = true; }
      else {
        const have = new Set(doc.palette.map((c) => c >>> 0));
        const add = res.palette.filter((c) => !have.has(c >>> 0)).slice(0, Math.max(0, 256 - doc.palette.length));
        if (add.length) { doc.palette = doc.palette.concat(add); palChanged = true; }
      }
    }
  });
  bus.emit('layer:active', layerId);
  if (palChanged) bus.emit('palette:changed', state.doc.palette);
  return layerId;
}

/**
 * Convert an image (HTMLImageElement / canvas / ImageBitmap / ImageData / prepared source) to the canvas size
 * and add it as a new layer (or replace the active layer's current cel). One undo removes it.
 */
export function importImageToLayer(src, opts = {}) {
  const o = { ...IMPORT_DEFAULTS, ...opts };
  const res = convertImage(src, state.doc.width, state.doc.height, o);
  return commitImport(res, o);
}

// ======================================================================
// Import dialog
// ======================================================================
export async function openImportDialog(source = null, { name = null } = {}) {
  if (!source) {
    const f = await pickFile(IMAGE_ACCEPT);
    if (!f) return null;
    source = f;
  }
  if (source instanceof Blob) {
    name = name || baseName(source.name) || 'Imported image';
    try { source = await decodeImage(source); } catch { toast('Couldn’t read that image', { type: 'error' }); return null; }
  }
  let prep;
  try { prep = prepareSource(source); } catch (e) { toast('Couldn’t read that image: ' + e.message, { type: 'error' }); return null; }
  const W = state.doc.width, H = state.doc.height;
  const saved = lsGet(IMPORT_KEY) || {};
  const o = { ...IMPORT_DEFAULTS };
  for (const k of REMEMBER) if (saved[k] !== undefined && typeof saved[k] === typeof IMPORT_DEFAULTS[k]) o[k] = saved[k];
  const cache = {};
  let result = null, queued = false, closed = false, scale = 1;

  // ---- preview ----
  const canvas = h('canvas', { class: 'pj-imp-canvas', width: W, height: H, 'aria-label': 'Converted image preview' });
  const orig = h('canvas', { class: 'pj-imp-orig', 'aria-hidden': 'true' });
  const badge = h('span', { class: 'pj-imp-badge' }, 'Original');
  const frame = h('div', { class: 'pj-imp-frame' }, canvas, orig);
  const stage = h('div', { class: 'pj-imp-stage', title: 'Press and hold to compare with the original' }, frame, badge);
  const info = h('div', { class: 'pj-imp-info mono' });
  const swatches = h('div', { class: 'pj-imp-swatches', 'aria-label': 'Colors used' });
  const preview = h('div', { class: 'pj-imp-preview' }, stage,
    h('div', { class: 'pj-imp-meta' }, info, h('span', { class: 'pj-imp-hint' }, 'Hold preview to compare')), swatches);

  // ---- controls ----
  const fitSeg = chipSeg({ label: 'Fit', value: o.fit, onChange: (v) => { o.fit = v; schedule(); }, choices: [
    { value: 'contain', label: 'Contain', title: 'Fit inside the canvas' },
    { value: 'cover', label: 'Cover', title: 'Fill the canvas, cropping the edges' },
    { value: 'stretch', label: 'Stretch', title: 'Stretch to the canvas size' },
    { value: 'none', label: '1:1', title: 'Original size, centred' },
  ] });
  const resSeg = chipSeg({ label: 'Resample', value: o.resample, onChange: (v) => { o.resample = v; schedule(); }, choices: [
    { value: 'box', label: 'Smooth', title: 'Box average — best for photos' },
    { value: 'nearest', label: 'Nearest', title: 'Nearest neighbour — best for pixel art' },
  ] });
  const rng = (label, key, min, max, unit = '') => rangeField({ label, min, max, step: 1, value: o[key], unit, onInput: (v) => { o[key] = v; schedule(); } });
  const bri = rng('Brightness', 'brightness', -100, 100), con = rng('Contrast', 'contrast', -100, 100), sat = rng('Saturation', 'saturation', -100, 100);
  const resetAdj = h('button', { class: 'icon-btn sm pj-reset', type: 'button', title: 'Reset adjustments', 'aria-label': 'Reset adjustments', html: I.reset });
  resetAdj.addEventListener('click', () => { o.brightness = o.contrast = o.saturation = 0; bri.set(0); con.set(0); sat.set(0); schedule(); });
  const redSeg = chipSeg({ label: 'Color reduction', value: o.reduce, onChange: (v) => { o.reduce = v; paintControls(); schedule(); }, choices: [
    { value: 'none', label: 'None', title: 'Keep every color' },
    { value: 'palette', label: 'Current palette', title: 'Map to the document palette' },
    { value: 'auto', label: 'Auto', title: 'Pick the best N colors (median cut)' },
  ] });
  const nCol = rng('Colors', 'colors', 2, 64);
  const ditSeg = chipSeg({ label: 'Dithering', value: o.dither, onChange: (v) => { o.dither = v; paintControls(); schedule(); }, choices: [
    { value: 'none', label: 'None' },
    { value: 'fs', label: 'Floyd–Steinberg', title: 'Error diffusion — smooth gradients' },
    { value: 'bayer', label: 'Bayer 4×4', title: 'Ordered dither — regular pattern' },
  ] });
  const strength = rng('Strength', 'strength', 0, 100, '%');
  const palSeg = chipSeg({ label: 'Document palette', value: o.paletteMode, onChange: (v) => { o.paletteMode = v; }, choices: [
    { value: 'keep', label: 'Keep', title: 'Leave the document palette alone' },
    { value: 'add', label: 'Add colors', title: 'Append the new colors to the palette' },
    { value: 'replace', label: 'Replace', title: 'Use exactly these colors as the palette' },
  ] });
  const alpha = rng('Alpha cutoff', 'alphaCut', 0, 255);
  const tgtSeg = chipSeg({ label: 'Destination', value: o.target, onChange: (v) => { o.target = v; paintControls(); }, choices: [
    { value: 'layer', label: 'New layer' },
    { value: 'replace', label: 'Replace current layer' },
  ] });
  const colWrap = h('div', { class: 'pj-sub' }, nCol.el);
  const palWrap = h('div', { class: 'field field-col pj-sub' }, h('span', { class: 'field-label' }, 'Document palette'), palSeg.el);
  const ditWrap = h('div', { class: 'pj-dither' }, h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Dithering'), ditSeg.el), strength.el);

  const controls = h('div', { class: 'pj-imp-controls' },
    section('Placement',
      h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, `Fit into ${W} × ${H} canvas`), fitSeg.el),
      h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Resample'), resSeg.el)),
    h('section', { class: 'pj-sec' }, h('h3', { class: 'pj-sec-title' }, 'Adjust', resetAdj), bri.el, con.el, sat.el),
    section('Colors', redSeg.el, colWrap, ditWrap, palWrap),
    section('Output', alpha.el, h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Destination'), tgtSeg.el)));

  let importBtn = null;
  function paintControls() {
    colWrap.hidden = o.reduce !== 'auto';
    palWrap.hidden = o.reduce !== 'auto';
    ditWrap.classList.toggle('pj-off', o.reduce === 'none');
    strength.el.classList.toggle('pj-off', o.dither === 'none' || o.reduce === 'none');
    if (importBtn) importBtn.textContent = o.target === 'replace' ? 'Replace layer' : 'Import';
  }

  // ---- processing ----
  function schedule() {
    if (queued || closed) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; if (!closed) update(); });
  }
  function update() {
    try { result = convertImage(prep, W, H, o, cache); }
    catch (e) { console.error(e); info.textContent = 'Conversion failed'; return; }
    canvas.getContext('2d').putImageData(toImageData(result.pixels, W, H), 0, 0);
    const u = result.used;
    info.textContent = `${W} × ${H} · ${u.more ? fmtInt(u.count) + '+' : fmtInt(u.count)} color${u.count === 1 ? '' : 's'} · ${Math.max(1, Math.round(result.ms))} ms`;
    swatches.replaceChildren(...u.colors.slice(0, 64).map((c) => h('span', { class: 'pj-sw', title: packedToHex(c), style: { background: packedToCss(c) } })));
    swatches.hidden = u.count > 64 || !u.count;
  }
  function layoutPreview() {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    if (!sw || !sh) return;
    let s = Math.min((sw - 20) / W, (sh - 20) / H);
    if (s >= 1) s = Math.floor(s);
    scale = Math.max(0.05, s);
    frame.style.width = `${W * scale}px`; frame.style.height = `${H * scale}px`;
  }
  function showOriginal(on) {
    if (on) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.max(1, Math.round(W * scale * dpr)), ch = Math.max(1, Math.round(H * scale * dpr));
      orig.width = cw; orig.height = ch;
      const g = orig.getContext('2d');
      g.clearRect(0, 0, cw, ch);
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      const R = fitRects(prep.w, prep.h, W, H, o.fit), k = cw / W;
      g.drawImage(prep.src, R.sx, R.sy, R.sw, R.sh, R.dx * k, R.dy * k, R.dw * k, R.dh * k);
    }
    stage.classList.toggle('comparing', on);
  }
  stage.addEventListener('pointerdown', (e) => { stage.setPointerCapture?.(e.pointerId); showOriginal(true); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(ev, () => showOriginal(false));
  stage.addEventListener('contextmenu', (e) => e.preventDefault());

  const root = h('div', { class: 'pj-imp' }, preview, controls);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layoutPreview()) : null;
  const dlg = openDialog({
    title: 'Import image', width: '880px', className: 'pj-dlg pj-dlg-import', content: root,
    buttons: [
      { label: 'Cancel' },
      { label: 'Import', primary: true, onClick: () => {
        if (state.doc.width !== W || state.doc.height !== H) { toast('The canvas size changed — reopen the import dialog', { type: 'warn' }); return; }
        if (!result) update();
        const saveOpts = {}; for (const k of REMEMBER) saveOpts[k] = o[k];
        lsSet(IMPORT_KEY, saveOpts);
        const id = commitImport(result, { ...o, name });
        if (!id) return false;
        toast(o.target === 'replace' ? 'Layer replaced with image' : 'Image imported as a new layer', { type: 'success' });
      } },
    ],
    onClose: () => { closed = true; ro?.disconnect(); },
  });
  importBtn = dlg.el.querySelector('.dlg-foot .btn-primary');
  paintControls();
  layoutPreview();
  ro?.observe(stage);
  update();
  return dlg;
}

// ======================================================================
// Canvas size & scale
// ======================================================================
const ANCHORS = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
const ANCHOR_NAMES = { tl: 'Top left', t: 'Top', tr: 'Top right', l: 'Left', c: 'Centre', r: 'Right', bl: 'Bottom left', b: 'Bottom', br: 'Bottom right' };
const arrowSvg = (deg) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="rotate(${deg} 12 12)"><path d="M6 12h12M13 7l5 5-5 5"/></g></svg>`;

function anchorPicker(value, onChange) {
  const el = h('div', { class: 'pj-anchor', role: 'radiogroup', 'aria-label': 'Anchor' });
  let cur = value, grow = [1, 1];
  const btns = ANCHORS.map((a) => {
    const b = h('button', { class: 'pj-anchor-btn', type: 'button', role: 'radio', title: ANCHOR_NAMES[a], 'aria-label': ANCHOR_NAMES[a] });
    b.addEventListener('click', () => { set(a); onChange(a); });
    el.append(b);
    return b;
  });
  function paint() {
    const ai = ANCHORS.indexOf(cur), ac = ai % 3, ar = (ai / 3) | 0;
    btns.forEach((b, i) => {
      const dx = (i % 3) - ac, dy = ((i / 3) | 0) - ar;
      b.classList.toggle('on', i === ai);
      b.setAttribute('aria-checked', String(i === ai));
      if (i === ai) b.innerHTML = '<span class="pj-anchor-dot"></span>';
      else if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
        const vx = dx * grow[0], vy = dy * grow[1];
        b.innerHTML = vx || vy ? arrowSvg(Math.round((Math.atan2(vy, vx) * 180) / Math.PI)) : '';
      } else b.innerHTML = '<span class="pj-anchor-pip"></span>';
    });
  }
  function set(a) { cur = a; paint(); }
  paint();
  return { el, set, setGrow(gx, gy) { grow = [gx, gy]; paint(); } };
}

function drawChecker(g, x, y, w, hh, cs, c1, c2) {
  g.fillStyle = c1; g.fillRect(x, y, w, hh);
  g.fillStyle = c2;
  for (let yy = 0; yy < hh; yy += cs) for (let xx = (Math.floor(yy / cs) % 2) * cs; xx < w; xx += cs * 2)
    g.fillRect(x + xx, y + yy, Math.min(cs, w - xx), Math.min(cs, hh - yy));
}

export function openCanvasSizeDialog() {
  const d = state.doc, ow = d.width, oh = d.height;
  let w = ow, hh = oh, anchor = 'c';
  const img = pixelsToCanvas(compositeFrame(d.activeFrame), ow, oh, 1);
  const cv = h('canvas', { class: 'pj-cs-preview', 'aria-label': 'Canvas size preview' });
  const summary = h('div', { class: 'pj-change mono' });
  const colors = { accent: cssColor('--accent'), ink: cssColor('--ink-3'), c1: cssColor('--surface-3'), c2: cssColor('--surface') };
  const size = sizeFields({ w, h: hh, onChange: (g) => { w = g.w; hh = g.h; paint(); } });
  const anchorEl = anchorPicker(anchor, (a) => { anchor = a; paint(); });
  const quick = h('div', { class: 'pj-quick' }, [['+1 border', 2, 'Add a 1-cell border on every side'], ['−1 border', -2, 'Remove 1 cell from every side']].map(([lbl, dd, tip]) => {
    const b = h('button', { class: 'btn btn-sm', type: 'button', title: tip }, lbl);
    b.addEventListener('click', () => { w = clampSize(w + dd); hh = clampSize(hh + dd); size.set(w, hh); anchor = 'c'; anchorEl.set('c'); paint(); });
    return b;
  }));
  function paint() {
    const same = w === ow && hh === oh;
    summary.replaceChildren(`${ow} × ${oh}`, h('span', { class: 'pj-arrow' }, ' → '), h('strong', {}, `${w} × ${hh}`),
      h('span', { class: 'muted' }, same ? '  (no change)' : `  (${w - ow >= 0 ? '+' : ''}${w - ow}, ${hh - oh >= 0 ? '+' : ''}${hh - oh})`));
    anchorEl.setGrow(w >= ow ? 1 : -1, hh >= oh ? 1 : -1);
    drawPreview();
  }
  function drawPreview() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = cv.clientWidth || 220, cssH = cv.clientHeight || 160;
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    const ax = anchor.includes('l') ? 0 : anchor.includes('r') ? 1 : 0.5, ay = anchor.includes('t') ? 0 : anchor.includes('b') ? 1 : 0.5;
    const ox = Math.round((w - ow) * ax), oy = Math.round((hh - oh) * ay);
    const minX = Math.min(0, ox), minY = Math.min(0, oy), maxX = Math.max(w, ox + ow), maxY = Math.max(hh, oy + oh);
    const pad = 12, s = Math.min((cssW - pad * 2) / (maxX - minX), (cssH - pad * 2) / (maxY - minY));
    const bx = (cssW - (maxX - minX) * s) / 2 - minX * s, by = (cssH - (maxY - minY) * s) / 2 - minY * s;
    const nx = Math.round(bx), ny = Math.round(by), nw = Math.round(w * s), nh = Math.round(hh * s);
    drawChecker(g, nx, ny, nw, nh, 6, colors.c1, colors.c2);
    g.imageSmoothingEnabled = false;
    const ix = bx + ox * s, iy = by + oy * s;
    g.globalAlpha = 0.3; g.drawImage(img, ix, iy, ow * s, oh * s); g.globalAlpha = 1;
    g.save(); g.beginPath(); g.rect(nx, ny, nw, nh); g.clip(); g.drawImage(img, ix, iy, ow * s, oh * s); g.restore();
    g.lineWidth = 1; g.strokeStyle = colors.ink; g.setLineDash([3, 3]);
    g.strokeRect(Math.round(ix) + 0.5, Math.round(iy) + 0.5, Math.round(ow * s) - 1, Math.round(oh * s) - 1);
    g.setLineDash([]); g.lineWidth = 2; g.strokeStyle = colors.accent;
    g.strokeRect(nx, ny, nw, nh);
  }
  const root = h('div', { class: 'pj-cs' },
    h('div', { class: 'pj-cs-fields' },
      h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'New size (cells)'), size.el),
      quick,
      h('div', { class: 'field field-col' }, h('span', { class: 'field-label' }, 'Anchor'), anchorEl.el)),
    h('div', { class: 'pj-cs-side' }, cv, summary));
  openDialog({
    title: 'Canvas size', width: '560px', className: 'pj-dlg', content: root,
    buttons: [{ label: 'Cancel' }, { label: 'Resize canvas', primary: true, onClick: () => {
      const g = size.get();
      if (g.w === state.doc.width && g.h === state.doc.height) return;
      resizeCanvas(g.w, g.h, anchor);
      fitViewSoon();
    } }],
  });
  requestAnimationFrame(paint);
}

export function openScaleDialog() {
  const d = state.doc, ow = d.width, oh = d.height;
  let w = ow, hh = oh, unit = 'px', lock = true;
  const r1 = (v) => Math.round(v * 10) / 10;
  const mk = (lbl) => h('input', { class: 'input pj-num', type: 'number', min: 1, step: 1, inputmode: 'decimal', 'aria-label': lbl });
  const wi = mk('Width'), hi = mk('Height');
  const wu = h('span', { class: 'pj-unit' }), hu = h('span', { class: 'pj-unit' });
  const lockBtn = h('button', { class: 'icon-btn pj-lock', type: 'button', title: 'Lock aspect ratio', 'aria-label': 'Lock aspect ratio' });
  const summary = h('div', { class: 'pj-change mono' });
  const toW = (v) => clampSize(unit === 'px' ? v : (ow * v) / 100), toH = (v) => clampSize(unit === 'px' ? v : (oh * v) / 100);
  function show() {
    wi.value = unit === 'px' ? w : r1((w / ow) * 100); hi.value = unit === 'px' ? hh : r1((hh / oh) * 100);
    wi.max = hi.max = unit === 'px' ? MAX_SIZE : 10000;
    wu.textContent = hu.textContent = unit === 'px' ? 'px' : '%';
    lockBtn.innerHTML = lock ? I.link : I.unlink; lockBtn.setAttribute('aria-pressed', String(lock));
    paint();
  }
  function paint() {
    const pw = Math.round((w / ow) * 100), ph = Math.round((hh / oh) * 100);
    summary.replaceChildren(`${ow} × ${oh}`, h('span', { class: 'pj-arrow' }, ' → '), h('strong', {}, `${w} × ${hh}`),
      h('span', { class: 'muted' }, w === ow && hh === oh ? '  (no change)' : pw === ph ? `  (${pw}%)` : `  (${pw}% × ${ph}%)`));
  }
  wi.addEventListener('input', () => {
    const v = Number(wi.value); if (!(v > 0)) return;
    w = toW(v);
    if (lock) { hh = clampSize((w * oh) / ow); hi.value = unit === 'px' ? hh : r1(v); }
    paint();
  });
  hi.addEventListener('input', () => {
    const v = Number(hi.value); if (!(v > 0)) return;
    hh = toH(v);
    if (lock) { w = clampSize((hh * ow) / oh); wi.value = unit === 'px' ? w : r1(v); }
    paint();
  });
  for (const inp of [wi, hi]) inp.addEventListener('blur', show);
  lockBtn.addEventListener('click', () => { lock = !lock; if (lock) { hh = clampSize((w * oh) / ow); } show(); });
  const unitSeg = chipSeg({ label: 'Units', value: unit, onChange: (v) => { unit = v; show(); }, choices: [{ value: 'px', label: 'Pixels' }, { value: 'pct', label: 'Percent' }] });
  const quick = h('div', { class: 'pj-quick' }, [['50%', 0.5], ['200%', 2], ['300%', 3], ['400%', 4]].map(([lbl, k]) => {
    const b = h('button', { class: 'btn btn-sm', type: 'button' }, lbl);
    b.addEventListener('click', () => { w = clampSize(ow * k); hh = clampSize(oh * k); show(); });
    return b;
  }));
  const root = h('div', { class: 'stack pj-sc' },
    unitSeg.el,
    h('div', { class: 'pj-size' },
      h('label', { class: 'pj-dim' }, h('span', {}, 'W'), wi, wu), lockBtn,
      h('label', { class: 'pj-dim' }, h('span', {}, 'H'), hi, hu)),
    quick, summary,
    h('p', { class: 'pj-note' }, 'Nearest-neighbour scaling keeps pixels crisp. Every layer and frame is scaled.'));
  show();
  openDialog({
    title: 'Scale image', width: '400px', className: 'pj-dlg', content: root,
    buttons: [{ label: 'Cancel' }, { label: 'Scale', primary: true, onClick: () => {
      if (w === state.doc.width && hh === state.doc.height) return;
      resizeImage(w, hh);
      fitViewSoon();
    } }],
  });
}

// ======================================================================
// Sample document — "Bouncy slime" (32×32, 4 frames, Sweetie-16)
// ======================================================================
const SAMPLE_LEGEND = { k: 0, p: 1, r: 2, o: 3, y: 4, l: 5, g: 6, t: 7, n: 8, b: 9, c: 10, a: 11, w: 12, s: 13, d: 14, x: 15 };
const SAMPLE_SKY = [
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  'bbbbbbbbbbbbbwwwbbbbbbbbbbbbbbbb',
  'bbbbbbbbbbbbwwwwwwbbbbbboooobbbb',
  'bbbbbbbbbbbwwwwwwwwbbbboyyyyobbb',
  'bbbbbbbbbbbbssssssbbbboyywyyyobb',
  'cbcbcbcbcbcbcbcbcbcbcboywyyyyocb',
  'ccbcccbcccbcccbcccbcccoyyyyyyobc',
  'ccccwwwcccccccccccccccoyyyyyyocc',
  'ccwwwwwwwccccccccccccccoyyyyoccc',
  'cwwwwwwwwwwcccccccccccccoooocccc',
  'wwwwwwwwwwwwcccccccccccccccccccc',
  'cssssssssssccccccccccccccccccccc',
  'cacccacccacccacccacccacccacccacc',
  'acacacacacacacacacacacacacacacac',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaatttaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'atttttttaaaaaaaaaatttaaaaaaaaaaa',
  'tttttttttaaaaaaatttttttaaaaaattt',
  'tttttttttttaaattttttttttaaattttt',
  'tgggttttggtttttttttgggtttttggttt',
  'gggggttggggtttggttgggggttgggggtt',
  'gggggggggggggggggggggggggggggggg',
  'llllllllllllllllllllllllllllllll',
  'glgggglgggggglggggglgggggglggglg',
  'gggwggggggggggggggggggggggggwggg',
  'gggggggggygggggggggggggygggggggg',
  'gggggggggggggggggggggggggggggggg',
  'tgtgtgtgtgtgtgtgtgtgtgtgtgtgtgtg',
  'tgtttgtttgtttgtttgtttgtttgtttgtt',
  'tttttttttttttttttttttttttttttttt',
];
// Each frame: lift above the ground, a shadow strip [row, x0, x1] and the sprite rows.
const SAMPLE_SLIME = [
  { lift: 0, shadow: [26, 7, 24], rows: [ // landed: squash, happy eyes
    '....pppppppp....',
    '..ppyyoooooopp..',
    '.pywyooooooooop.',
    'pooookooookooorp',
    'poookokookokoorp',
    'pooooooppooooorp',
    'prrrrrrrrrrrrrrp',
    '.pppppppppppppp.',
  ] },
  { lift: 1, shadow: [25, 11, 20], rows: [ // launch: stretch
    '...pppp...',
    '..pyooop..',
    '.pywoooop.',
    '.pyooooop.',
    'poooooooop',
    'powkoowkrp',
    'pokkookkrp',
    'pokkookkrp',
    'pooooooorp',
    'poooppoorp',
    '.pooooorp.',
    '.prrrrrrp.',
    '..pppppp..',
  ] },
  { lift: 7, shadow: [25, 12, 19], rows: [ // top of the jump: round
    '....pppppp....',
    '..ppyyoooopp..',
    '.pywoooooooop.',
    '.pyyoooooooop.',
    'pooowkoowkoorp',
    'poookkookkoorp',
    'poookkookkoorp',
    'poooooppoooorp',
    'prroooooooorrp',
    '.pprrrrrrrrpp.',
    '...pppppppp...',
  ] },
  { lift: 3, shadow: [25, 11, 20], rows: [ // falling
    '....pppp....',
    '..ppyooopp..',
    '.pywoooooop.',
    '.pyyoooooop.',
    'poowkoowkoop',
    'pookkookkorp',
    'pookkookkorp',
    'pooooooooorp',
    'pooooppooorp',
    'proooooooorp',
    '.prrrrrrrrp.',
    '..pppppppp..',
  ] },
];
function paintRows(cel, W, H, rows, ox, oy, pal) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const idx = SAMPLE_LEGEND[row[x]];
      const px = ox + x, py = oy + y;
      if (idx === undefined || px < 0 || py < 0 || px >= W || py >= H) continue;
      cel[py * W + px] = pal[idx];
    }
  });
  return cel;
}

/** Build the sample document (not loaded). */
export function buildSampleDoc() {
  const W = 32, H = 32, pal = DEFAULT_PALETTE.slice();
  const L = (name) => ({ id: uid('L'), name, visible: true, locked: false, opacity: 1, blend: 'normal' });
  const sky = L('Sky'), critter = L('Critter');
  const frames = SAMPLE_SLIME.map(() => ({ id: uid('F'), duration: 150 }));
  const doc = {
    version: 1, name: 'Sample — Bouncy slime', width: W, height: H,
    layers: [sky, critter], frames, cels: {}, palette: pal,
    activeLayer: critter.id, activeFrame: frames[0].id,
    meta: { created: Date.now(), sample: true, view: { ...DEFAULT_VIEW } },
  };
  const skyCel = paintRows(new Uint32Array(W * H), W, H, SAMPLE_SKY, 0, 0, pal);
  frames.forEach((f, i) => {
    const fr = SAMPLE_SLIME[i], cel = new Uint32Array(W * H);
    const [sy, sx0, sx1] = fr.shadow;
    for (let x = sx0; x <= sx1; x++) cel[sy * W + x] = pal[SAMPLE_LEGEND.t];
    const sw = fr.rows[0].length, sh = fr.rows.length;
    paintRows(cel, W, H, fr.rows, 16 - (sw >> 1), 25 - fr.lift - sh + 1, pal);
    doc.cels[celKey(sky.id, f.id)] = skyCel.slice();
    doc.cels[celKey(critter.id, f.id)] = cel;
  });
  return doc;
}

export function loadSample() {
  const doc = buildSampleDoc();
  loadDoc(doc, doc.meta.view);
  return doc;
}

// ======================================================================
// Autosave
// ======================================================================
let autosaveTimer = 0, autosavePaused = false, autosaveWarned = false;
const isQuota = (e) => e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);

function scheduleAutosave(delay = 1200) {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosaveNow, delay);
}

/** Write the autosave record now. Returns true on success. */
export function autosaveNow() {
  clearTimeout(autosaveTimer); autosaveTimer = 0;
  if (!state.doc || autosavePaused) return false;
  if (history.isPending()) { scheduleAutosave(500); return false; } // mid-stroke: try again shortly
  let text;
  try { text = JSON.stringify({ savedAt: Date.now(), dirty: !!state.dirty, view: pickView(), doc: serializeDoc(state.doc) }); }
  catch (e) { console.warn('[project] autosave serialize failed', e); return false; }
  try {
    localStorage.setItem(AUTOSAVE_KEY, text);
    autosaveWarned = false;
    return true;
  } catch (e) {
    autosavePaused = true;
    if (isQuota(e) && !autosaveWarned) {
      autosaveWarned = true;
      toast('Autosave paused: project too large', { type: 'warn', duration: 4500 });
    }
    return false;
  }
}

/** Restore the autosaved session. Returns the restore record or null. */
export function restoreAutosave() {
  let rec;
  try { const s = localStorage.getItem(AUTOSAVE_KEY); if (!s) return null; rec = JSON.parse(s); } catch { return null; }
  if (!rec || !rec.doc) return null;
  try {
    const doc = deserializeDoc(rec.doc);
    loadDoc(doc, rec.view || doc.meta?.view, { dirty: !!rec.dirty });
    return rec;
  } catch (e) {
    console.warn('[project] could not restore autosave', e);
    return null;
  }
}

function initAutosave() {
  const kick = () => scheduleAutosave();
  bus.on('history:changed', kick);
  bus.on('doc:changed', () => { autosavePaused = false; kick(); });
  bus.on('doc:new', () => { autosavePaused = false; kick(); });
  bus.on('view:changed', (patch) => { if (patch && ('cellStyle' in patch || 'majorEvery' in patch || 'tilePreview' in patch)) kick(); });
  const flush = () => { if (autosaveTimer) autosaveNow(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', (e) => {
    flush();
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; return ''; }
    return undefined;
  });
}

// ======================================================================
// Drag & drop
// ======================================================================
function initDrop() {
  const title = h('strong', { class: 'pj-drop-title' }, 'Drop to open');
  const sub = h('span', { class: 'pj-drop-sub' }, 'Projects (.gridloom.json) open · images import as a layer');
  const overlay = h('div', { class: 'pj-drop', 'aria-hidden': 'true' },
    h('div', { class: 'pj-drop-card' }, h('span', { class: 'pj-drop-icon', html: I.drop }), title, sub));
  document.body.append(overlay);
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const kind = (e) => {
    const t = e.dataTransfer?.items?.[0]?.type || '';
    return t.startsWith('image/') ? 'image' : t.includes('json') ? 'json' : 'any';
  };
  const hide = () => { depth = 0; overlay.classList.remove('on'); };
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    const k = kind(e);
    title.textContent = k === 'image' ? 'Drop image to import as a layer' : k === 'json' ? 'Drop to open project' : 'Drop to open';
    overlay.classList.add('on');
  });
  window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) hide(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    const handled = e.defaultPrevented;
    e.preventDefault();
    hide();
    if (handled) return;
    handleDroppedFile(e.dataTransfer.files?.[0]);
  });
  window.addEventListener('blur', hide);
}

export const handleDroppedFile = safely(async (file) => {
  if (!file) return;
  if (isJsonFile(file)) return openFile(file);
  if (isImageFile(file)) return openImportDialog(file);
  toast('Drop a .gridloom.json project or a PNG, GIF, JPEG or WebP image', { type: 'warn' });
});

// ======================================================================
// init
// ======================================================================
export function init() {
  registerCommand({ id: 'file.new', label: 'New…', shortcut: 'Mod+Alt+N', icon: I.newDoc,
    keywords: 'new document canvas create blank preset size pegboard bead cross stitch led matrix oled tile', run: () => openNewDocDialog() });
  registerCommand({ id: 'file.open', label: 'Open…', shortcut: 'Mod+O', icon: I.open,
    keywords: 'open load project file json image png', run: safely(openProjectFile) });
  registerCommand({ id: 'file.save', label: 'Save project', shortcut: 'Mod+S', icon: I.save,
    keywords: 'save download project json gridloom', run: safely(() => saveProject()) });
  registerCommand({ id: 'file.openSample', label: 'Open sample', icon: I.sample,
    keywords: 'sample demo example slime animation', run: safely(async () => {
      if (!(await confirmDiscard('open the sample'))) return;
      loadSample();
      toast('Sample loaded — press Enter to play the animation');
    }) });
  registerCommand({ id: 'file.importImage', label: 'Import image as layer…', shortcut: 'Mod+Shift+O', icon: I.image,
    keywords: 'import image photo picture convert pattern bead cross stitch quantize dither reduce colours',
    run: safely((arg) => openImportDialog(isImageSource(arg) ? arg : null)) });
  registerCommand({ id: 'image.resizeCanvas', label: 'Canvas size…', shortcut: 'Mod+Alt+C', icon: I.canvasSize,
    keywords: 'resize canvas size crop expand anchor border', run: () => openCanvasSizeDialog() });
  registerCommand({ id: 'image.scale', label: 'Scale image…', shortcut: 'Mod+Alt+I', icon: I.scale,
    keywords: 'scale resize image upscale downscale percent nearest', run: () => openScaleDialog() });

  addMenuItem('file', { command: 'file.new', group: 'file', order: 10 });
  addMenuItem('file', { command: 'file.open', group: 'file', order: 20 });
  addMenuItem('file', { command: 'file.save', group: 'file', order: 30 });
  // the Samples gallery (io/samples.js) lists this sample in the File menu
  addMenuItem('file', { command: 'file.importImage', group: 'import', order: 10 });
  addMenuItem('image', { command: 'image.resizeCanvas', group: 'size', order: 10 });
  addMenuItem('image', { command: 'image.scale', group: 'size', order: 20 });

  initAutosave();
  initDrop();

  bus.on('app:ready', () => {
    const rec = restoreAutosave();
    if (rec) {
      if (!(rec.doc?.meta?.sample && !rec.dirty)) toast('Restored your last session');
    } else loadSample();
  });
}
