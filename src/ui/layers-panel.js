// Layers panel: the layer stack (top layer first), visibility / lock toggles, drag-to-reorder
// (mouse, pen and touch), inline rename, a per-row context menu, opacity + blend mode of the
// active layer, and every `layer.*` command with its Layer-menu entries.
//
// Rows are keyed by layer id and reconciled in place (never cached layer objects: we re-read
// state.doc on every render). Thumbnails are redrawn lazily, at most once per animation frame.
import {
  state, bus, history, h, svgIcon, toast, contextMenu, closeContextMenu, openDialog, promptDialog,
  registerCommand, addMenuItem, runCommand, isEnabled, commands, formatShortcut,
  addLayer, deleteLayer, duplicateLayer, moveLayer, mergeDown, flattenLayers, setLayerProps, setActiveLayer,
  activeLayer, getLayer, layerIndex, getCelIfExists, drawThumb, BLEND_MODES,
} from '../core/index.js';
import { keyboardFocused, installModality } from './shortcuts.js';

// ---------------------------------------------------------------------------------------------
// constants / icons
const THUMB = 34;            // css px
const NAME_MAX = 100;
const LONG_PRESS_MS = 420;

const I = {
  add: svgIcon('<path d="M12 5v14M5 12h14"/>'),
  duplicate: svgIcon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>'),
  mergeDown: svgIcon('<rect x="7" y="3" width="10" height="5" rx="1.2"/><path d="M12 8v7M9 12l3 3 3-3"/><rect x="3" y="17" width="18" height="4" rx="1.2"/>'),
  trash: svgIcon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  eye: svgIcon('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', { size: 16 }),
  eyeOff: svgIcon('<path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.4 17.4 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>', { size: 16 }),
  lock: svgIcon('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', { size: 16 }),
  unlock: svgIcon('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>', { size: 16 }),
  more: svgIcon('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>', { size: 16, fill: 'currentColor', sw: 0 }),
  grip: svgIcon('<circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/>', { size: 14, fill: 'currentColor', stroke: 'none', sw: 0 }),
  props: svgIcon('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
};

const BLEND_ORDER = ['normal', 'darken', 'multiply', 'lighten', 'screen', 'add', 'overlay', 'difference'];
const BLEND_LABELS = {
  normal: 'Normal', darken: 'Darken', multiply: 'Multiply', lighten: 'Lighten', screen: 'Screen',
  add: 'Add (Linear Dodge)', overlay: 'Overlay', difference: 'Difference',
};
const BLEND_SHORT = { add: 'Add' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const blendLabel = (m) => BLEND_LABELS[m] || cap(m);
const blendShort = (m) => BLEND_SHORT[m] || blendLabel(m);
const blendModes = () => [...BLEND_ORDER.filter((m) => BLEND_MODES.includes(m)), ...BLEND_MODES.filter((m) => !BLEND_ORDER.includes(m))];
const blendOptions = (selected) => blendModes().map((m) => h('option', { value: m, selected: m === selected }, blendLabel(m)));

const clampPct = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null; };
const pctOf = (l) => Math.round((l?.opacity ?? 1) * 100);
const sc = (s) => formatShortcut(s);

// ---------------------------------------------------------------------------------------------
// module state (UI only — never document data)
let panelEl = null, scrollEl = null, rowsEl = null, dropEl = null;
let opRange = null, opNum = null, blendSel = null;
const actBtns = {};
const rows = new Map();          // layerId -> row record
let renaming = null;             // { id, input, row }
let press = null;                // pointer pressed on a row (before / during drag)
let drag = null;                 // active drag
let renderPending = false;
let lastActive = null, lastCount = -1;
let opEdit = null;               // { id, orig } while the opacity slider is being dragged
let soloSaved = null;            // { id, vis: { [layerId]: bool } } — for Alt+click restore
let suppressClick = false;
let lastPointerType = 'mouse';

// thumbnails
const thumbDirty = new Set();
let thumbAll = true, thumbRaf = 0, liveTimer = 0, emptyCel = null;

// ---------------------------------------------------------------------------------------------
export function init() {
  installModality();
  registerCommands();
  panelEl = document.getElementById('panel-layers');
  if (panelEl) buildUI();

  bus.on('doc:new', () => { soloSaved = null; abortInteractions(); lastActive = null; markThumbs(null); render(); });
  bus.on('doc:changed', () => render());
  bus.on('layer:active', () => render());
  bus.on('frame:active', () => markThumbs(null));
  bus.on('pixels:changed', (p) => markThumbs(p?.keys ?? null));
  bus.on('render', onRenderTick);
  render();
}

// ---------------------------------------------------------------------------------------------
// DOM construction
function buildUI() {
  const body = panelEl.querySelector('.panel-body');
  const actions = panelEl.querySelector('.panel-actions');

  rowsEl = h('div', { class: 'lp-rows', role: 'list', 'aria-label': 'Layers, top first' });
  dropEl = h('div', { class: 'lp-drop', 'aria-hidden': 'true' });
  scrollEl = h('div', { class: 'lp-scroll' }, rowsEl, dropEl);

  scrollEl.addEventListener('pointerdown', onPointerDown);
  scrollEl.addEventListener('click', onClick);
  scrollEl.addEventListener('dblclick', onDblClick);
  scrollEl.addEventListener('contextmenu', onContextMenu);
  scrollEl.addEventListener('keydown', onRowKey);
  // Touch long-press drag starts on a row that allows vertical panning: cancel the scroll once armed.
  scrollEl.addEventListener('touchmove', (e) => { if (drag || (press && press.touch && press.armed)) e.preventDefault(); }, { passive: false });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (thumbAll || thumbDirty.size) scheduleThumbs(); }).observe(scrollEl);

  // ---- active layer properties ----
  blendSel = h('select', { class: 'select lp-blend', id: 'lp-blend', 'aria-label': 'Blend mode' }, blendOptions('normal'));
  blendSel.addEventListener('change', () => {
    const l = activeLayer(); if (!l) return;
    if ((l.blend || 'normal') !== blendSel.value) setLayerProps(l.id, { blend: blendSel.value });
  });
  opRange = h('input', { type: 'range', class: 'range lp-range', id: 'lp-opacity', min: 0, max: 100, step: 1, value: 100, 'aria-label': 'Layer opacity' });
  opNum = h('input', { type: 'number', class: 'input lp-num-in', min: 0, max: 100, step: 1, value: 100, 'aria-label': 'Layer opacity percent' });
  opRange.addEventListener('pointerdown', () => {
    opBegin();
    const end = () => { window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', end, true); setTimeout(opCommit, 0); };
    window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', end, true);
  });
  opRange.addEventListener('input', () => {
    opBegin();
    const v = clampPct(opRange.value) ?? 100;
    opNum.value = v; setFill(opRange);
    if (opEdit && getLayer(opEdit.id)) setLayerProps(opEdit.id, { opacity: v / 100 }, { record: false });
  });
  opRange.addEventListener('change', opCommit);
  opRange.addEventListener('blur', opCommit);
  opNum.addEventListener('change', () => {
    const l = activeLayer(); const v = clampPct(opNum.value);
    if (!l || v == null) { updateProps(); return; }
    opNum.value = v;
    if (v !== pctOf(l)) setLayerProps(l.id, { opacity: v / 100 }); else updateProps();
  });
  opNum.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); updateProps(); opNum.blur(); } });

  const propsEl = h('div', { class: 'lp-props', role: 'group', 'aria-label': 'Active layer properties' },
    h('label', { class: 'lp-props-label', for: 'lp-blend' }, 'Blend'), blendSel,
    h('label', { class: 'lp-props-label', for: 'lp-opacity' }, 'Opacity'),
    h('div', { class: 'lp-op' }, opRange, h('span', { class: 'lp-num' }, opNum, h('span', { 'aria-hidden': 'true' }, '%'))));

  body.replaceChildren(scrollEl, propsEl);

  // ---- header actions ----
  const act = (cmd, icon, label, shortcut) => {
    const b = h('button', {
      type: 'button', class: 'icon-btn lp-act', 'aria-label': label, html: icon,
      title: shortcut ? `${label} (${sc(shortcut)})` : label,
      on: { click: (e) => { e.stopPropagation(); runCommand(cmd); } },
    });
    actBtns[cmd] = b; return b;
  };
  actions.replaceChildren(
    act('layer.add', I.add, 'New layer', 'Mod+Shift+N'),
    act('layer.duplicate', I.duplicate, 'Duplicate layer', 'Mod+J'),
    act('layer.mergeDown', I.mergeDown, 'Merge down', 'Mod+E'),
    act('layer.delete', I.trash, 'Delete layer'),
  );
}

function createRow(id) {
  const r = { id, vis: null, locked: null };
  r.handle = h('span', { class: 'lp-handle', 'aria-hidden': 'true', title: 'Drag to reorder', html: I.grip });
  r.thumb = h('canvas', { class: 'lp-thumb', width: THUMB, height: THUMB, 'aria-hidden': 'true', title: 'Double-click for layer properties' });
  r.name = h('span', { class: 'lp-name' });
  r.op = h('span', { class: 'lp-opv' });
  r.badge = h('span', { class: 'lp-badge' });
  r.meta = h('span', { class: 'lp-meta' }, r.op, r.badge);
  r.main = h('div', { class: 'lp-main' }, r.name, r.meta);
  r.eye = h('button', { type: 'button', class: 'lp-btn lp-eye', 'aria-label': 'Visible' });
  r.lockBtn = h('button', { type: 'button', class: 'lp-btn lp-lock', 'aria-label': 'Locked' });
  r.more = h('button', { type: 'button', class: 'lp-btn lp-more', 'aria-label': 'Layer options', 'aria-haspopup': 'menu', title: 'Layer options', html: I.more });
  r.el = h('div', { class: 'lp-row', role: 'listitem', dataset: { id } }, r.handle, r.thumb, r.main, r.eye, r.lockBtn, r.more);
  return r;
}

function updateRow(r, l, isActive) {
  const el = r.el;
  el.classList.toggle('lp-active', isActive);
  el.classList.toggle('lp-hidden', !l.visible);
  el.classList.toggle('lp-locked', !!l.locked);
  if (isActive) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  const ti = isActive ? 0 : -1;
  if (el.tabIndex !== ti) { el.tabIndex = ti; r.eye.tabIndex = ti; r.lockBtn.tabIndex = ti; r.more.tabIndex = ti; }

  if (r.name.textContent !== l.name) r.name.textContent = l.name;
  if (r.name.title !== l.name) r.name.title = l.name;

  if (r.vis !== l.visible) {
    r.vis = l.visible;
    r.eye.innerHTML = l.visible ? I.eye : I.eyeOff;
    r.eye.setAttribute('aria-pressed', String(!!l.visible));
    r.eye.title = (l.visible ? 'Hide layer' : 'Show layer') + ' — Alt+click to solo';
  }
  if (r.locked !== !!l.locked) {
    r.locked = !!l.locked;
    r.lockBtn.innerHTML = r.locked ? I.lock : I.unlock;
    r.lockBtn.setAttribute('aria-pressed', String(r.locked));
    r.lockBtn.title = r.locked ? 'Unlock layer' : 'Lock layer';
  }

  const pct = pctOf(l), blend = l.blend || 'normal';
  const opTxt = pct < 100 ? pct + '%' : '';
  if (r.op.textContent !== opTxt) r.op.textContent = opTxt;
  r.op.hidden = !opTxt;
  const bTxt = blend !== 'normal' ? blendShort(blend) : '';
  if (r.badge.textContent !== bTxt) r.badge.textContent = bTxt;
  r.badge.hidden = !bTxt;
  r.meta.hidden = !opTxt && !bTxt;

  const label = [l.name, !l.visible && 'hidden', l.locked && 'locked', pct < 100 && `${pct}% opacity`, blend !== 'normal' && `${blendLabel(blend)} blend`]
    .filter(Boolean).join(', ');
  if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
}

// ---------------------------------------------------------------------------------------------
// render (keyed reconciliation)
function render() {
  const d = state.doc;
  if (!d || !rowsEl) return;
  if (renaming || drag) { renderPending = true; return; }
  renderPending = false;

  const focused = rowsEl.contains(document.activeElement) ? document.activeElement : null;
  const focusedRowId = focused?.closest?.('.lp-row')?.dataset.id;
  const act = activeLayer()?.id;
  const n = d.layers.length;
  const seen = new Set();
  let cursor = rowsEl.firstChild;
  for (let i = n - 1; i >= 0; i--) {
    const l = d.layers[i];
    let r = rows.get(l.id);
    if (!r) {
      r = createRow(l.id);
      rows.set(l.id, r);
      thumbDirty.add(l.id);
    }
    seen.add(l.id);
    updateRow(r, l, l.id === act);
    if (r.el === cursor) cursor = cursor.nextSibling;
    else rowsEl.insertBefore(r.el, cursor);
  }
  for (const [id, r] of rows) if (!seen.has(id)) { r.el.remove(); rows.delete(id); thumbDirty.delete(id); }

  // moving a focused node drops focus — put it back (or onto the active row if its row is gone)
  if (focused && document.activeElement !== focused) {
    const target = focused.isConnected ? focused : (rows.get(focusedRowId) || rows.get(act))?.el;
    target?.focus({ preventScroll: true });
  }

  rowsEl.classList.toggle('lp-single', n === 1);
  updateActions();
  updateProps();
  if (act !== lastActive || n !== lastCount) {
    lastActive = act; lastCount = n;
    ensureVisible(rows.get(act)?.el);
  }
  scheduleThumbs();
}

function updateActions() {
  for (const [cmd, b] of Object.entries(actBtns)) b.disabled = !isEnabled(cmd);
}

function updateProps() {
  const l = activeLayer();
  if (!l || !opRange) return;
  const pct = pctOf(l);
  if (!opEdit) { opRange.value = pct; setFill(opRange); }
  if (document.activeElement !== opNum && !opEdit) opNum.value = pct;
  const b = l.blend || 'normal';
  if (![...blendSel.options].some((o) => o.value === b)) blendSel.append(h('option', { value: b }, blendLabel(b)));
  if (blendSel.value !== b) blendSel.value = b;
}

function setFill(range) { range.style.setProperty('--lp-fill', `${range.value}%`); }

function ensureVisible(el) {
  if (!el || !scrollEl || !scrollEl.clientHeight) return;
  const top = el.offsetTop, bottom = top + el.offsetHeight;
  if (top < scrollEl.scrollTop + 2) scrollEl.scrollTop = Math.max(0, top - 4);
  else if (bottom > scrollEl.scrollTop + scrollEl.clientHeight - 2) scrollEl.scrollTop = bottom - scrollEl.clientHeight + 4;
}

function isListShown() {
  if (!scrollEl || !panelEl || panelEl.classList.contains('collapsed')) return false;
  const r = scrollEl.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.left < innerWidth - 8 && r.right > 8;
}

// ---------------------------------------------------------------------------------------------
// thumbnails
function markThumbs(keys) {
  if (keys == null) thumbAll = true;
  else {
    const f = state.doc?.activeFrame;
    for (const k of keys) {
      const i = k.indexOf(':');
      if (i > 0 && k.slice(i + 1) === f) thumbDirty.add(k.slice(0, i));
    }
  }
  scheduleThumbs();
}
function scheduleThumbs() {
  if (thumbRaf || !(thumbAll || thumbDirty.size)) return;
  thumbRaf = requestAnimationFrame(flushThumbs);
}
function flushThumbs() {
  thumbRaf = 0;
  const d = state.doc;
  if (!d || !scrollEl) return;
  if (!scrollEl.getClientRects().length) return;   // panel collapsed: the ResizeObserver retries later
  const n = d.width * d.height, f = d.activeFrame;
  for (const [id, r] of rows) {
    if (!thumbAll && !thumbDirty.has(id)) continue;
    const cel = getCelIfExists(d, id, f);
    let px = cel && cel.length === n ? cel : null;
    if (!px) { if (!emptyCel || emptyCel.length !== n) emptyCel = new Uint32Array(n); px = emptyCel; }
    // reset the bitmap size first so drawThumb's fallback sizing can never compound
    r.thumb.width = THUMB; r.thumb.height = THUMB;
    drawThumb(r.thumb, px, d.width, d.height);
  }
  thumbAll = false; thumbDirty.clear();
}
// live thumbnail of the active layer while a stroke is in progress (throttled)
function onRenderTick() {
  if (liveTimer || !state.doc || !history.isPending()) return;
  liveTimer = setTimeout(() => {
    liveTimer = 0;
    if (state.doc) { thumbDirty.add(state.doc.activeLayer); scheduleThumbs(); }
  }, 90);
}

// ---------------------------------------------------------------------------------------------
// opacity slider: live preview without history, one undo step on release
function opBegin() {
  if (opEdit) return;
  const l = activeLayer();
  if (l) opEdit = { id: l.id, orig: l.opacity ?? 1 };
}
function opCommit() {
  if (!opEdit) return;
  const { id, orig } = opEdit;
  opEdit = null;
  const l = getLayer(id);
  if (!l) { render(); return; }
  const v = (clampPct(opRange.value) ?? 100) / 100;
  if ((l.opacity ?? 1) !== orig) setLayerProps(id, { opacity: orig }, { record: false });
  if (Math.abs(v - orig) > 1e-6) setLayerProps(id, { opacity: v });
  else render();
}

// ---------------------------------------------------------------------------------------------
// row interactions
const rowOf = (t) => { const el = t?.closest?.('.lp-row'); return el && rowsEl.contains(el) ? el : null; };

function onClick(e) {
  if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); return; }
  const rowEl = rowOf(e.target); if (!rowEl) return;
  const id = rowEl.dataset.id;
  const btn = e.target.closest('button');
  if (btn) {
    e.stopPropagation();
    const l = getLayer(id); if (!l) return;
    if (btn.classList.contains('lp-eye')) {
      if (e.altKey) toggleSolo(id); else setLayerProps(id, { visible: !l.visible });
    } else if (btn.classList.contains('lp-lock')) {
      setLayerProps(id, { locked: !l.locked });
    } else if (btn.classList.contains('lp-more')) {
      const r = btn.getBoundingClientRect();
      openRowMenu(id, Math.max(6, r.right - 224), r.bottom + 4, { focusFirst: e.detail === 0, returnFocus: btn });
    }
    return;
  }
  if (e.target.closest('input')) return;
  setActiveLayer(id);
}

function onDblClick(e) {
  const rowEl = rowOf(e.target);
  if (!rowEl || e.target.closest('button, input')) return;
  const id = rowEl.dataset.id;
  if (e.target.closest('.lp-thumb')) openProperties(id);
  else if (!e.target.closest('.lp-handle')) startRename(id);
}

function onContextMenu(e) {
  const rowEl = rowOf(e.target);
  if (!rowEl || e.target.closest('input')) return;
  e.preventDefault();
  if (press?.touch || drag) return;                     // touch: our own long-press menu
  if ((e.pointerType || lastPointerType) === 'touch' && e.clientX !== 0) return;
  const id = rowEl.dataset.id;
  const kb = !e.clientX && !e.clientY;                   // context-menu key / Shift+F10
  if (kb) { const r = rowEl.getBoundingClientRect(); openRowMenu(id, r.left + 24, r.bottom - 4, { focusFirst: true, returnFocus: rowEl }); }
  else openRowMenu(id, e.clientX, e.clientY, { returnFocus: rowEl });
}

function onRowKey(e) {
  const rowEl = rowOf(e.target);
  if (!rowEl || e.target !== rowEl || e.isComposing) return;
  const d = state.doc; const id = rowEl.dataset.id;
  const idx = layerIndex(id), n = d.layers.length;
  if (idx < 0) return;
  // Keys that are also app shortcuts (Enter = play, Home/End = first/last frame) belong to the row only
  // when it was reached with the keyboard; a row that merely kept focus after a click leaves them to the app.
  if ((e.key === 'Enter' || e.key === 'Home' || e.key === 'End') && !keyboardFocused(rowEl)) return;
  let handled = true;
  const go = (i) => { const l = d.layers[Math.max(0, Math.min(n - 1, i))]; if (!l) return; setActiveLayer(l.id); rows.get(l.id)?.el.focus({ preventScroll: true }); ensureVisible(rows.get(l.id)?.el); };
  switch (e.key) {
    case 'ArrowUp':
      if (e.altKey) { if (idx < n - 1) moveLayer(id, idx + 1); } else go(idx + 1);
      break;
    case 'ArrowDown':
      if (e.altKey) { if (idx > 0) moveLayer(id, idx - 1); } else go(idx - 1);
      break;
    case 'Home': go(n - 1); break;
    case 'End': go(0); break;
    case 'Enter': startRename(id); break;
    case 'F10':
      if (e.shiftKey) { const r = rowEl.getBoundingClientRect(); openRowMenu(id, r.left + 24, r.bottom - 4, { focusFirst: true, returnFocus: rowEl }); }
      else handled = false;
      break;
    default: handled = false;
  }
  if (handled) { e.preventDefault(); e.stopPropagation(); }
}

// ---------------------------------------------------------------------------------------------
// drag to reorder (pointer events: mouse/pen drag from the row; touch drags from the handle,
// or anywhere on the row after a long press — a long press without moving opens the menu)
function onPointerDown(e) {
  lastPointerType = e.pointerType || 'mouse';
  suppressClick = false;
  if (e.button !== 0 || press || drag) return;
  const rowEl = rowOf(e.target);
  if (!rowEl || e.target.closest('button, input, select, textarea')) return;
  if (renaming && renaming.id === rowEl.dataset.id) return;
  const viaHandle = !!e.target.closest('.lp-handle');
  const touch = e.pointerType === 'touch';
  press = {
    id: rowEl.dataset.id, el: rowEl, pointerId: e.pointerId, touch,
    x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY,
    armed: !touch || viaHandle, longPress: false, timer: 0,
  };
  if (!press.armed) press.timer = setTimeout(onLongPress, LONG_PRESS_MS);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
}

function onLongPress() {
  if (!press) return;
  press.timer = 0; press.armed = true; press.longPress = true;
  press.el.classList.add('lp-pressed');
}

function onPointerMove(e) {
  if (!press || e.pointerId !== press.pointerId) return;
  press.x = e.clientX; press.y = e.clientY;
  if (drag) { e.preventDefault(); updateDrag(); return; }
  const dist = Math.hypot(e.clientX - press.x0, e.clientY - press.y0);
  if (!press.armed) { if (dist > 10) endPress(); return; }   // finger is scrolling the list
  if (dist > (press.touch ? 6 : 4)) beginDrag();
}

function onPointerUp(e) {
  if (!press || e.pointerId !== press.pointerId) return;
  const p = press;
  if (drag) { finishDrag(true); suppressClick = true; }
  else if (p.longPress) {
    suppressClick = true;
    openRowMenu(p.id, e.clientX, e.clientY, { returnFocus: rows.get(p.id)?.el });
  }
  endPress();
  if (suppressClick) setTimeout(() => { suppressClick = false; }, 350);
}

function onPointerCancel(e) {
  if (!press || e.pointerId !== press.pointerId) return;
  if (drag) finishDrag(false);
  endPress();
}

function endPress() {
  if (!press) return;
  clearTimeout(press.timer);
  press.el.classList.remove('lp-pressed');
  press = null;
  window.removeEventListener('pointermove', onPointerMove, true);
  window.removeEventListener('pointerup', onPointerUp, true);
  window.removeEventListener('pointercancel', onPointerCancel, true);
}

function contentY(clientY) {
  const rect = scrollEl.getBoundingClientRect();
  return clientY - rect.top - scrollEl.clientTop + scrollEl.scrollTop;
}

function beginDrag() {
  const p = press;
  const r = rows.get(p.id);
  if (!r || !getLayer(p.id)) { endPress(); return; }
  if (renaming) finishRename(true);
  clearTimeout(p.timer);
  p.el.classList.remove('lp-pressed');
  closeContextMenu();
  const order = [...rowsEl.children];
  drag = { id: p.id, el: r.el, order, di: order.indexOf(r.el), startY: contentY(p.y0), slot: -1, raf: 0 };
  r.el.classList.add('lp-lifted');
  scrollEl.classList.add('lp-dragging');
  window.addEventListener('keydown', onDragKey, true);
  updateDrag();
  drag.raf = requestAnimationFrame(autoScroll);
}

function updateDrag() {
  if (!drag || !press) return;
  const { order, el } = drag;
  const y = contentY(press.y);
  const first = order[0], last = order[order.length - 1];
  const dy = Math.max(first.offsetTop - el.offsetTop, Math.min(last.offsetTop - el.offsetTop, y - drag.startY));
  el.style.transform = `translateY(${dy}px)`;
  let slot = 0;
  for (const o of order) { if (o.offsetTop + o.offsetHeight / 2 < y) slot++; else break; }
  drag.slot = slot;
  const noop = slot === drag.di || slot === drag.di + 1;
  dropEl.classList.toggle('lp-on', !noop);
  if (!noop) {
    const top = slot < order.length ? order[slot].offsetTop - 2 : last.offsetTop + last.offsetHeight;
    dropEl.style.top = `${top}px`;
  }
}

function autoScroll() {
  if (!drag || !press) return;
  const rect = scrollEl.getBoundingClientRect();
  const edge = Math.min(36, rect.height / 4);
  let v = 0;
  if (press.y < rect.top + edge) v = -(rect.top + edge - press.y);
  else if (press.y > rect.bottom - edge) v = press.y - (rect.bottom - edge);
  if (v) {
    const step = Math.sign(v) * Math.max(1, Math.round(Math.min(18, Math.abs(v) / 3)));
    const before = scrollEl.scrollTop;
    scrollEl.scrollTop = before + step;
    if (scrollEl.scrollTop !== before) updateDrag();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function onDragKey(e) {
  if (e.key !== 'Escape') return;
  e.preventDefault(); e.stopPropagation();
  finishDrag(false); endPress();
}

function finishDrag(commit) {
  const dg = drag;
  if (!dg) return;
  drag = null;
  cancelAnimationFrame(dg.raf);
  window.removeEventListener('keydown', onDragKey, true);
  dg.el.classList.remove('lp-lifted');
  dg.el.style.transform = '';
  scrollEl.classList.remove('lp-dragging');
  dropEl.classList.remove('lp-on');
  if (commit && dg.slot >= 0 && getLayer(dg.id)) {
    const pos = dg.slot > dg.di ? dg.slot - 1 : dg.slot;        // display index after the move
    if (pos !== dg.di) moveLayer(dg.id, state.doc.layers.length - 1 - pos);
    setActiveLayer(dg.id);
  }
  render();
}

function abortInteractions() {
  if (renaming) finishRename(false);
  if (drag) finishDrag(false);
  endPress();
  if (opEdit) opEdit = null;
}

// ---------------------------------------------------------------------------------------------
// inline rename
function startRename(id) {
  if (!getLayer(id)) return;
  if (renaming) finishRename(true);
  if (drag) return;
  if (renderPending) render();
  const r = rows.get(id);
  if (!r || !isListShown()) { renameViaDialog(id); return; }
  if (state.doc.activeLayer !== id) setActiveLayer(id);
  const l = getLayer(id);
  const input = h('input', {
    class: 'input lp-rename', type: 'text', maxlength: NAME_MAX, spellcheck: 'false', autocomplete: 'off',
    'aria-label': 'Layer name', value: l.name,
  });
  // Focus goes back to the row afterwards only if it was there for the keyboard (F2 / Enter on the row);
  // a rename started from the menu, F2 on the canvas or a double-click leaves keys with the app again.
  renaming = { id, input, row: r, kb: keyboardFocused(r.el) };
  r.el.classList.add('lp-renaming');
  r.main.append(input);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); finishRename(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finishRename(false); }
  });
  input.addEventListener('blur', () => finishRename(true));
  for (const ev of ['pointerdown', 'click', 'dblclick']) input.addEventListener(ev, (e) => e.stopPropagation());
  try { r.el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
  input.focus({ preventScroll: true });
  input.select();
}

function finishRename(commit) {
  const rn = renaming;
  if (!rn) return;
  renaming = null;
  const value = rn.input.value.trim().slice(0, NAME_MAX);
  const hadFocus = document.activeElement === rn.input;
  rn.row.el.classList.remove('lp-renaming');
  rn.input.remove();
  if (hadFocus && rn.kb && rn.row.el.isConnected) rn.row.el.focus({ preventScroll: true });
  const l = getLayer(rn.id);
  if (commit && l && value && value !== l.name) setLayerProps(rn.id, { name: value });
  else render();
}

async function renameViaDialog(id) {
  const l = getLayer(id);
  if (!l) return;
  const v = await promptDialog('Rename layer', l.name, { label: 'Layer name', okLabel: 'Rename' });
  if (v == null) return;
  const name = v.trim().slice(0, NAME_MAX);
  const L = getLayer(id);
  if (L && name && name !== L.name) setLayerProps(id, { name });
}

// ---------------------------------------------------------------------------------------------
// solo (Alt+click on the eye) — one undo step each way
function toggleSolo(id) {
  const d = state.doc;
  if (!getLayer(id)) return;
  if (d.layers.length < 2) { setLayerProps(id, { visible: !getLayer(id).visible }); return; }
  const soloed = d.layers.every((l) => (l.id === id ? l.visible : !l.visible));
  if (soloed) {
    let prev = soloSaved && soloSaved.id === id ? soloSaved.vis : null;
    // restoring would change nothing (it was already soloed) -> show everything instead
    if (prev && d.layers.every((l) => (prev[l.id] ?? true) === l.visible)) prev = null;
    soloSaved = null;
    history.structural('Show layers', () => { for (const l of state.doc.layers) l.visible = prev ? (prev[l.id] ?? true) : true; });
  } else {
    const vis = {};
    for (const l of d.layers) vis[l.id] = l.visible;
    soloSaved = { id, vis };
    history.structural('Solo layer', () => { for (const l of state.doc.layers) l.visible = l.id === id; });
  }
}
const isSoloed = (id) => state.doc.layers.length > 1 && state.doc.layers.every((l) => (l.id === id ? l.visible : !l.visible));

// ---------------------------------------------------------------------------------------------
// context menu
function openRowMenu(id, x, y, { focusFirst = false, returnFocus = null } = {}) {
  const l = getLayer(id);
  if (!l) return;
  if (renaming) finishRename(true);
  setActiveLayer(id);
  const d = state.doc;
  const idx = layerIndex(id), n = d.layers.length;
  const items = [
    { label: 'Rename', shortcut: sc('F2'), run: () => startRename(id) },
    { label: 'Layer properties…', run: () => openProperties(id) },
    { separator: true },
    { label: 'New layer above', shortcut: sc('Mod+Shift+N'), run: () => addLayer({ name: nextLayerName(), aboveId: id }) },
    { label: 'Duplicate', shortcut: sc('Mod+J'), run: () => duplicateLayer(id) },
    { label: 'Merge down', shortcut: sc('Mod+E'), disabled: idx <= 0, run: () => mergeDownChecked(id) },
    { separator: true },
    { label: 'Move up', shortcut: sc('Mod+]'), disabled: idx >= n - 1, run: () => moveLayer(id, layerIndex(id) + 1) },
    { label: 'Move down', shortcut: sc('Mod+['), disabled: idx <= 0, run: () => moveLayer(id, layerIndex(id) - 1) },
    { separator: true },
    { label: l.visible ? 'Hide layer' : 'Show layer', run: () => { const L = getLayer(id); if (L) setLayerProps(id, { visible: !L.visible }); } },
    { label: isSoloed(id) ? 'Show all layers' : 'Solo layer', disabled: n < 2, run: () => toggleSolo(id) },
    { label: l.locked ? 'Unlock layer' : 'Lock layer', run: () => { const L = getLayer(id); if (L) setLayerProps(id, { locked: !L.locked }); } },
  ];
  if (commands.has('select.layerContent')) {
    const c = commands.get('select.layerContent');
    items.push({ separator: true }, {
      label: c.label || 'Select layer content', disabled: !isEnabled('select.layerContent'),
      shortcut: c.shortcut ? sc(c.shortcut) : '', run: () => runCommand('select.layerContent'),
    });
  }
  items.push({ separator: true }, { label: 'Delete layer', danger: n > 1, disabled: n <= 1, run: () => deleteLayer(id) });
  contextMenu(x, y, items);
  wireMenuKeys(focusFirst, returnFocus);
}

// keyboard support for the (core) context menu while it is open
function wireMenuKeys(focusFirst, returnFocus) {
  const menu = document.querySelector('.ctx-menu');
  if (!menu) return;
  const enabled = () => [...menu.querySelectorAll('.menu-item:not(:disabled)')];
  if (focusFirst) requestAnimationFrame(() => enabled()[0]?.focus());
  const off = () => document.removeEventListener('keydown', onKey, true);
  function onKey(e) {
    if (!menu.isConnected) { off(); return; }
    const list = enabled();
    const i = list.indexOf(document.activeElement);
    let to = null;
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation();
      closeContextMenu(); off();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'ArrowDown') to = list[(i + 1) % list.length];
    else if (e.key === 'ArrowUp') to = list[(i - 1 + list.length) % list.length];
    else if (e.key === 'Home') to = list[0];
    else if (e.key === 'End') to = list[list.length - 1];
    else return;
    e.preventDefault(); e.stopPropagation();
    to?.focus();
  }
  document.addEventListener('keydown', onKey, true);
}

// ---------------------------------------------------------------------------------------------
// properties dialog (live preview, one undo step on OK, restore on Cancel)
function openProperties(id = state.doc.activeLayer) {
  const l0 = getLayer(id);
  if (!l0) return;
  if (renaming) finishRename(true);
  setActiveLayer(id);
  const orig = { name: l0.name, opacity: l0.opacity ?? 1, blend: l0.blend || 'normal' };
  let committed = false, previewed = false;
  const pct = Math.round(orig.opacity * 100);

  const nameIn = h('input', { class: 'input', type: 'text', id: 'lp-dlg-name', maxlength: NAME_MAX, autocomplete: 'off', spellcheck: 'false', autofocus: true, value: orig.name });
  const sel = h('select', { class: 'select', id: 'lp-dlg-blend' }, blendOptions(orig.blend));
  if (sel.value !== orig.blend) { sel.append(h('option', { value: orig.blend }, blendLabel(orig.blend))); sel.value = orig.blend; }
  const range = h('input', { type: 'range', class: 'range lp-range', id: 'lp-dlg-op', min: 0, max: 100, step: 1, value: pct });
  const num = h('input', { type: 'number', class: 'input lp-num-in', min: 0, max: 100, step: 1, value: pct, 'aria-label': 'Opacity percent' });
  setFill(range);

  const preview = () => {
    if (!getLayer(id)) return;
    previewed = true;
    setLayerProps(id, { opacity: (clampPct(range.value) ?? 100) / 100, blend: sel.value }, { record: false });
  };
  range.addEventListener('input', () => { num.value = range.value; setFill(range); preview(); });
  num.addEventListener('input', () => { const v = clampPct(num.value); if (v != null) { range.value = v; setFill(range); preview(); } });
  num.addEventListener('change', () => { const v = clampPct(num.value) ?? Number(range.value); num.value = v; });
  sel.addEventListener('change', preview);

  const restore = () => {
    if (!previewed) return;
    previewed = false;
    const L = getLayer(id);
    if (L && ((L.opacity ?? 1) !== orig.opacity || (L.blend || 'normal') !== orig.blend))
      setLayerProps(id, { opacity: orig.opacity, blend: orig.blend }, { record: false });
  };

  const content = h('div', { class: 'lp-dlg' },
    h('label', { class: 'lp-dlg-label', for: 'lp-dlg-name' }, 'Name'), nameIn,
    h('label', { class: 'lp-dlg-label', for: 'lp-dlg-blend' }, 'Blend mode'), sel,
    h('label', { class: 'lp-dlg-label', for: 'lp-dlg-op' }, 'Opacity'),
    h('div', { class: 'lp-op' }, range, h('span', { class: 'lp-num' }, num, h('span', { 'aria-hidden': 'true' }, '%'))));

  openDialog({
    title: 'Layer properties', width: '380px', content,
    buttons: [
      { label: 'Cancel' },
      {
        label: 'OK', primary: true,
        onClick: () => {
          const next = {
            name: nameIn.value.trim().slice(0, NAME_MAX) || orig.name,
            opacity: (clampPct(num.value) ?? clampPct(range.value) ?? 100) / 100,
            blend: sel.value,
          };
          restore();
          committed = true;
          const L = getLayer(id);
          if (!L) return;
          const patch = {};
          if (next.name !== L.name) patch.name = next.name;
          if (Math.abs(next.opacity - (L.opacity ?? 1)) > 1e-6) patch.opacity = next.opacity;
          if (next.blend !== (L.blend || 'normal')) patch.blend = next.blend;
          if (Object.keys(patch).length) setLayerProps(id, patch);
        },
      },
    ],
    onClose: () => { if (!committed) restore(); },
  });
  requestAnimationFrame(() => { try { nameIn.select(); } catch {} });
}

// ---------------------------------------------------------------------------------------------
// layer operations shared by commands / buttons / menu
function nextLayerName() {
  let max = 0;
  for (const l of state.doc.layers) { const m = /^Layer (\d+)$/.exec(l.name); if (m) max = Math.max(max, Number(m[1])); }
  return `Layer ${max + 1}`;
}

function mergeDownChecked(id) {
  const d = state.doc;
  const idx = layerIndex(id);
  if (idx <= 0) return false;
  const top = d.layers[idx], below = d.layers[idx - 1];
  if (!top.visible) { toast('Show the layer before merging it down', { type: 'warn' }); return false; }
  if (top.locked) { toast(`“${top.name}” is locked`, { type: 'warn' }); return false; }
  if (below.locked) { toast(`Can’t merge into “${below.name}” — it is locked`, { type: 'warn' }); return false; }
  return mergeDown(id);
}

const curIdx = () => (state.doc ? layerIndex(activeLayer()?.id) : -1);
const layerCount = () => state.doc?.layers.length || 0;

function registerCommands() {
  const cmd = (def) => registerCommand(def);
  cmd({ id: 'layer.add', label: 'New layer', shortcut: 'Mod+Shift+N', icon: I.add, keywords: 'add create new layer',
    enabled: () => !!state.doc, run: () => addLayer({ name: nextLayerName() }) });
  cmd({ id: 'layer.duplicate', label: 'Duplicate layer', shortcut: 'Mod+J', icon: I.duplicate, keywords: 'copy clone layer',
    enabled: () => !!state.doc, run: () => duplicateLayer(activeLayer().id) });
  cmd({ id: 'layer.delete', label: 'Delete layer', icon: I.trash, keywords: 'remove layer',
    enabled: () => layerCount() > 1, run: () => deleteLayer(activeLayer().id) });
  cmd({ id: 'layer.rename', label: 'Rename layer', shortcut: 'F2', keywords: 'name layer',
    enabled: () => !!state.doc, run: () => startRename(activeLayer().id) });
  cmd({ id: 'layer.properties', label: 'Layer properties…', icon: I.props, keywords: 'opacity blend mode name settings',
    enabled: () => !!state.doc, run: () => openProperties(activeLayer().id) });
  cmd({ id: 'layer.toggleVisible', label: 'Show layer', keywords: 'hide visibility eye toggle',
    enabled: () => !!state.doc, checked: () => !!activeLayer()?.visible,
    run: () => { const l = activeLayer(); setLayerProps(l.id, { visible: !l.visible }); } });
  cmd({ id: 'layer.toggleLock', label: 'Lock layer', keywords: 'unlock protect toggle',
    enabled: () => !!state.doc, checked: () => !!activeLayer()?.locked,
    run: () => { const l = activeLayer(); setLayerProps(l.id, { locked: !l.locked }); } });
  cmd({ id: 'layer.moveUp', label: 'Move layer up', shortcut: 'Mod+]', keywords: 'raise bring forward order arrange',
    enabled: () => curIdx() >= 0 && curIdx() < layerCount() - 1, run: () => { const l = activeLayer(); moveLayer(l.id, layerIndex(l.id) + 1); } });
  cmd({ id: 'layer.moveDown', label: 'Move layer down', shortcut: 'Mod+[', keywords: 'lower send backward order arrange',
    enabled: () => curIdx() > 0, run: () => { const l = activeLayer(); moveLayer(l.id, layerIndex(l.id) - 1); } });
  cmd({ id: 'layer.selectAbove', label: 'Select layer above', shortcut: 'Alt+]', keywords: 'next layer',
    enabled: () => curIdx() >= 0 && curIdx() < layerCount() - 1, run: () => setActiveLayer(state.doc.layers[curIdx() + 1].id) });
  cmd({ id: 'layer.selectBelow', label: 'Select layer below', shortcut: 'Alt+[', keywords: 'previous layer',
    enabled: () => curIdx() > 0, run: () => setActiveLayer(state.doc.layers[curIdx() - 1].id) });
  cmd({ id: 'layer.mergeDown', label: 'Merge down', shortcut: 'Mod+E', icon: I.mergeDown, keywords: 'combine merge layer',
    enabled: () => curIdx() > 0, run: () => mergeDownChecked(activeLayer().id) });
  cmd({ id: 'layer.flatten', label: 'Flatten image', keywords: 'merge all layers flatten',
    enabled: () => layerCount() > 1, run: () => flattenLayers() });

  const m = (command, group, order) => addMenuItem('layer', { command, group, order });
  m('layer.add', 'new', 10); m('layer.duplicate', 'new', 20); m('layer.delete', 'new', 30);
  m('layer.rename', 'props', 10); m('layer.properties', 'props', 20);
  m('layer.toggleVisible', 'state', 10); m('layer.toggleLock', 'state', 20);
  m('layer.moveUp', 'arrange', 10); m('layer.moveDown', 'arrange', 20);
  m('layer.selectAbove', 'select', 10); m('layer.selectBelow', 'select', 20);
  m('layer.mergeDown', 'merge', 10); m('layer.flatten', 'merge', 20);
}
