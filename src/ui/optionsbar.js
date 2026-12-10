// Options bar (#optionsbar): active tool identity, brush size/shape (for brush tools), the tool's
// own options rendered by type, and global Symmetry X / Symmetry Y / Wrap toggles on the right.
// Registers commands brush.symmetryX, brush.symmetryY, brush.toggleWrap (View menu, group 'symmetry').
import {
  bus, state, getTool, getToolOption, setToolOption, setBrush, setSymmetry, setWrap,
  registerCommand, addMenuItem, commands, runCommand, formatShortcut, h, svgIcon, paint,
  packedToHex, packedToCss, hexToPacked, alphaOf, withAlpha,
} from '../core/index.js';
import { attachTip, hideTip, iconMarkup, noMouseFocus } from './toolbar.js';

// ---------------- icons ----------------
const ICON_SYM_X = svgIcon('<path d="M12 3v18" stroke-dasharray="2.2 2.6"/><path d="M9 7L3.5 12 9 17z" fill="currentColor"/><path d="M15 7l5.5 5-5.5 5z"/>', { size: 18 });
const ICON_SYM_Y = svgIcon('<path d="M3 12h18" stroke-dasharray="2.2 2.6"/><path d="M7 9l5-5.5L17 9z" fill="currentColor"/><path d="M7 15l5 5.5 5-5.5z"/>', { size: 18 });
const ICON_WRAP = svgIcon('<rect x="3" y="3" width="8" height="8" rx="1.6"/><rect x="13" y="3" width="8" height="8" rx="1.6"/><rect x="3" y="13" width="8" height="8" rx="1.6"/><rect x="13" y="13" width="8" height="8" rx="1.6"/>' +
  '<circle cx="7" cy="7" r="1.3" fill="currentColor" stroke="none"/><circle cx="17" cy="7" r="1.3" fill="currentColor" stroke="none"/><circle cx="7" cy="17" r="1.3" fill="currentColor" stroke="none"/><circle cx="17" cy="17" r="1.3" fill="currentColor" stroke="none"/>', { size: 18 });
const ICON_SQUARE = svgIcon('<rect x="5" y="5" width="14" height="14" rx="1"/>', { size: 16, fill: 'currentColor', sw: 0 });
const ICON_CIRCLE = svgIcon('<path d="M9 5h6v2h2v2h2v6h-2v2h-2v2H9v-2H7v-2H5V9h2V7h2z"/>', { size: 16, fill: 'currentColor', sw: 0 });

const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

let root = null, ready = false, buildQueued = 0;
let builtToolId = null;
const optCtrls = new Map();     // option key -> { set(v), focused?() }
let brushCtl = null;            // { sync() }
let rightCtl = null;            // { sync() }

// ---------------- small builders ----------------
/** Segmented radio group with roving focus + arrow keys. choices [{value,label,icon?}] */
function seg({ choices, value, onChange, ariaLabel, iconOnly = false }) {
  const el = h('div', { class: 'seg ob-seg', role: 'radiogroup', 'aria-label': ariaLabel });
  const btns = choices.map((c) => {
    const icon = c.icon ? iconMarkup(c.icon, 16) : null;
    const b = h('button', {
      type: 'button', class: 'seg-btn', role: 'radio', 'aria-label': String(c.label), html: icon,
    }, icon ? null : String(c.label));
    b.addEventListener('click', () => { set(c.value); onChange(c.value); });
    noMouseFocus(b);
    if (icon || iconOnly) attachTip(b, { label: String(c.label) }, 'bottom');
    el.append(b);
    return [c.value, b];
  });
  el.addEventListener('keydown', (e) => {
    const i = btns.findIndex(([, b]) => b === document.activeElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % btns.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + btns.length) % btns.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = btns.length - 1;
    if (j < 0) return;
    e.preventDefault();
    btns[j][1].focus();
    btns[j][1].click();
  });
  function set(v) {
    let any = false;
    for (const [val, b] of btns) {
      const on = val === v || String(val) === String(v);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      any ||= on;
    }
    if (!any && btns[0]) btns[0][1].tabIndex = 0;
  }
  set(value);
  return { el, set };
}

const decimalsOf = (step) => { const s = String(step); return s.includes('.') ? s.split('.')[1].length : 0; };
const clamp = (v, lo, hi) => Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, v));

function fmtValue(o, v) {
  if (typeof o.format === 'function') { try { return String(o.format(v)); } catch { /* fall through */ } }
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  const d = decimalsOf(o.step ?? 1);
  return (d ? n.toFixed(Math.min(d, 3)) : String(Math.round(n))) + (o.unit || '');
}

/** Number input that commits on input/Enter, reverts on Escape, never fights the user while focused. */
function numInput({ value, min, max, step = 1, ariaLabel, onCommit, cls = '' }) {
  const input = h('input', {
    type: 'number', class: ['input', 'ob-num', cls], value, min, max, step,
    inputmode: decimalsOf(step) ? 'decimal' : 'numeric', 'aria-label': ariaLabel,
  });
  let last = value;
  const commit = (final) => {
    const n = Number(input.value);
    if (input.value === '' || !Number.isFinite(n)) { if (final) input.value = last; return; }
    const v = clamp(n, min, max);
    if (final && v !== n) input.value = v;
    if (v !== last) { last = v; onCommit(v); }
  };
  input.addEventListener('input', () => commit(false));
  input.addEventListener('change', () => commit(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(true); input.blur(); }
    else if (e.key === 'Escape') { input.value = last; input.blur(); e.stopPropagation(); }
  });
  input.addEventListener('focus', () => input.select());
  return {
    el: input,
    set(v) { last = v; if (document.activeElement !== input) input.value = v; },
  };
}

// ---------------- brush group ----------------
function buildBrush() {
  const range = h('input', { type: 'range', class: 'range ob-range', min: 1, max: 64, step: 1, value: state.brush.size, 'aria-label': 'Brush size' });
  range.addEventListener('input', () => setBrush({ size: Number(range.value) }));
  const num = numInput({ value: state.brush.size, min: 1, max: 64, step: 1, ariaLabel: 'Brush size', onCommit: (v) => setBrush({ size: v }) });
  const canvas = h('canvas', { width: 22, height: 22 });
  const prevBox = h('span', { class: 'ob-brushprev', 'aria-hidden': 'true' }, canvas);
  attachTip(prevBox, () => ({ label: `Brush ${state.brush.size}×${state.brush.size}`, detail: state.brush.shape === 'circle' ? 'circle' : 'square' }), 'bottom');
  const shape = seg({
    ariaLabel: 'Brush shape', iconOnly: true, value: state.brush.shape,
    choices: [{ value: 'square', label: 'Square brush', icon: ICON_SQUARE }, { value: 'circle', label: 'Round brush', icon: ICON_CIRCLE }],
    onChange: (v) => setBrush({ shape: v }),
  });
  const el = h('div', { class: 'ob-group ob-brush' },
    h('label', { class: 'ob-field' }, h('span', { class: 'ob-label' }, 'Size'), range),
    num.el, prevBox, shape.el);
  brushCtl = {
    sync() {
      range.value = state.brush.size;
      num.set(state.brush.size);
      shape.set(state.brush.shape);
      drawBrushPreview(canvas);
    },
  };
  return el;
}

function drawBrushPreview(canvas) {
  if (!canvas.isConnected) return;
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const S = 22;
  if (canvas.width !== S * dpr) { canvas.width = S * dpr; canvas.height = S * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  const size = state.brush.size, shape = state.brush.shape;
  const D = S * dpr;                                         // device pixels
  // whole device pixels per cell while the brush fits, fractional (snapped edges) beyond that
  const cs = size * 2 * dpr <= D ? Math.min(6 * dpr, Math.floor(D / size)) : D / size;
  const offs = paint.brushOffsets(size, shape);
  const o = Math.floor((size - 1) / 2);
  const x0 = (D - size * cs) / 2;
  const edge = (i) => Math.round(x0 + i * cs);               // snap cell edges to device pixels
  g.fillStyle = getComputedStyle(canvas).color || '#888';
  const gap = cs >= 4 * dpr ? Math.round(dpr) : 0;           // show individual cells when they're big enough
  // merge horizontal runs into single rects so large brushes stay crisp and cheap
  const rows = new Map();
  for (const [dx, dy] of offs) { const r = rows.get(dy) || []; r.push(dx); rows.set(dy, r); }
  for (const [dy, xs] of rows) {
    xs.sort((a, b) => a - b);
    const y = edge(dy + o), yh = edge(dy + o + 1) - y;
    if (gap) { for (const dx of xs) { const x = edge(dx + o); g.fillRect(x, y, edge(dx + o + 1) - x - gap, yh - gap); } continue; }
    let s = xs[0], p = xs[0];
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i] === p + 1) { p = xs[i]; continue; }
      const x = edge(s + o);
      g.fillRect(x, y, edge(p + o + 1) - x, yh);
      if (i < xs.length) { s = p = xs[i]; }
    }
  }
}

// ---------------- tool options ----------------
function buildOption(tool, o) {
  const id = tool.id, key = o.key;
  const label = o.label ?? key;
  const value = getToolOption(id, key);
  switch (o.type) {
    case 'range': {
      const min = o.min ?? 0, max = o.max ?? 100, step = o.step ?? 1;
      const input = h('input', { type: 'range', class: 'range ob-range', min, max, step, value, 'aria-label': label });
      const out = h('output', { class: 'range-out ob-out' }, fmtValue(o, value));
      input.addEventListener('input', () => { out.textContent = fmtValue(o, input.value); setToolOption(id, key, Number(input.value)); });
      optCtrls.set(key, { set(v) { input.value = v; out.textContent = fmtValue(o, v); } });
      return h('label', { class: 'ob-field' }, h('span', { class: 'ob-label' }, label), input, out);
    }
    case 'toggle': {
      const input = h('input', { type: 'checkbox', class: 'switch', checked: !!value, role: 'switch' });
      input.addEventListener('change', () => setToolOption(id, key, input.checked));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.click(); } });
      optCtrls.set(key, { set(v) { input.checked = !!v; } });
      return h('label', { class: 'ob-field ob-toggle' }, input, h('span', { class: 'ob-label' }, label));
    }
    case 'select': {
      const choices = (o.choices || []).map((c) => (c && typeof c === 'object' ? c : { value: c, label: String(c) }));
      const lens = choices.map((c) => String(c.label ?? c.value).length);
      const short = choices.length > 0 && choices.length <= 4 &&
        choices.every((c, i) => c.icon || lens[i] <= 9) && lens.reduce((a, b) => a + b, 0) <= 26;
      if (short) {
        const s = seg({
          ariaLabel: label, value,
          choices: choices.map((c) => ({ value: c.value, label: c.label ?? String(c.value), icon: c.icon })),
          onChange: (v) => setToolOption(id, key, v),
        });
        optCtrls.set(key, { set: s.set });
        return h('div', { class: 'ob-field' }, h('span', { class: 'ob-label' }, label), s.el);
      }
      const idxOf = (v) => Math.max(0, choices.findIndex((c) => c.value === v || String(c.value) === String(v)));
      const select = h('select', { class: 'select ob-select', 'aria-label': label },
        choices.map((c, i) => h('option', { value: String(i) }, String(c.label ?? c.value))));
      select.value = String(idxOf(value));
      select.addEventListener('change', () => setToolOption(id, key, choices[Number(select.value)]?.value));
      optCtrls.set(key, { set(v) { select.value = String(idxOf(v)); } });
      return h('label', { class: 'ob-field' }, h('span', { class: 'ob-label' }, label), select);
    }
    case 'number': {
      const n = numInput({
        value: value ?? 0, min: o.min, max: o.max, step: o.step ?? 1, ariaLabel: label,
        onCommit: (v) => setToolOption(id, key, v),
      });
      optCtrls.set(key, { set: n.set });
      return h('label', { class: 'ob-field' }, h('span', { class: 'ob-label' }, label), n.el);
    }
    case 'color': {
      const fill = h('i');
      const btn = h('button', { type: 'button', class: 'swatch ob-swatch' }, fill);
      const native = h('input', { type: 'color', class: 'ob-color-input', tabindex: '-1', 'aria-hidden': 'true' });
      const cur = () => getToolOption(id, key);
      const toHex6 = (v) => {
        if (typeof v === 'number') return packedToHex(withAlpha(v, 255)).slice(0, 7);
        const p = hexToPacked(String(v ?? ''));
        return p == null ? '#000000' : packedToHex(withAlpha(p, 255)).slice(0, 7);
      };
      const paintSwatch = (v) => {
        const p = typeof v === 'number' ? v : hexToPacked(String(v ?? ''));
        fill.style.background = p == null ? 'transparent' : packedToCss(p);
        const hex = p == null ? 'none' : packedToHex(p).toUpperCase();
        btn.setAttribute('aria-label', `${label}: ${hex}`);
      };
      btn.addEventListener('click', () => {
        native.value = toHex6(cur());
        try { if (typeof native.showPicker === 'function') native.showPicker(); else native.click(); } catch { native.click(); }
      });
      native.addEventListener('input', () => {
        const prev = cur();
        let v;
        if (typeof prev === 'number' || (prev == null && typeof o.default === 'number')) {
          const a = typeof prev === 'number' ? alphaOf(prev) : 255;
          v = withAlpha(hexToPacked(native.value), a || 255);
        } else v = native.value;
        setToolOption(id, key, v);
      });
      paintSwatch(value);
      optCtrls.set(key, { set: paintSwatch });
      attachTip(btn, () => ({ label, detail: btn.getAttribute('aria-label').split(': ')[1] }), 'bottom');
      return h('div', { class: 'ob-field' }, h('span', { class: 'ob-label' }, label),
        h('span', { class: 'ob-swatch-wrap' }, btn, native));
    }
    default:
      return null;
  }
}

// ---------------- right group: symmetry / wrap ----------------
function buildRight() {
  const mk = (cmd, icon, label) => {
    const b = h('button', { type: 'button', class: 'icon-btn ob-tog', 'aria-label': label, 'aria-pressed': 'false', html: icon });
    b.addEventListener('click', () => runCommand(cmd));
    noMouseFocus(b);
    attachTip(b, () => {
      const sc = commands.get(cmd)?.shortcut;
      return { label, detail: b.getAttribute('aria-pressed') === 'true' ? 'On' : 'Off', shortcut: sc ? formatShortcut(sc) : '' };
    }, 'bottom');
    return b;
  };
  const sx = mk('brush.symmetryX', ICON_SYM_X, 'Mirror left / right');
  const sy = mk('brush.symmetryY', ICON_SYM_Y, 'Mirror top / bottom');
  const wr = mk('brush.toggleWrap', ICON_WRAP, 'Wrap around edges');
  rightCtl = {
    sync() {
      for (const [b, on] of [[sx, state.symmetry.x], [sy, state.symmetry.y], [wr, state.wrap]]) {
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    },
  };
  return h('div', { class: 'ob-right', role: 'group', 'aria-label': 'Symmetry and wrap' },
    h('div', { class: 'sep-v' }), sx, sy, h('div', { class: 'ob-mini-sep' }), wr);
}

// ---------------- build / sync ----------------
function build() {
  if (!root) return;
  if (document.activeElement && root.contains(document.activeElement)) {
    // a rebuild would drop focus: keep it on the bar if possible
    root.focus?.({ preventScroll: true });
  }
  hideTip();
  optCtrls.clear(); brushCtl = null;
  const t = getTool();
  builtToolId = t?.id ?? null;
  const parts = [];
  const icon = t ? iconMarkup(t.icon, 16) : null;
  parts.push(h('div', { class: 'ob-tool', title: null },
    h('span', { class: 'ob-tool-ico', html: icon, 'aria-hidden': 'true' }, icon ? null : (t ? String(t.label || t.id).slice(0, 2) : '·')),
    h('span', { class: 'ob-tool-label' }, t ? String(t.label || t.id) : 'No tool')));

  const groups = [];
  if (t && (typeof t.usesBrush === 'function' ? t.usesBrush() : t.usesBrush)) groups.push(buildBrush());
  const opts = (t?.options || []).filter((o) => o && o.key && !o.hidden);
  const optEls = opts.map((o) => buildOption(t, o)).filter(Boolean);
  if (optEls.length) groups.push(h('div', { class: 'ob-group ob-opts' }, optEls));
  if (!groups.length && t?.hint) groups.push(h('span', { class: 'ob-hint' }, String(t.hint)));
  for (const g of groups) parts.push(h('div', { class: 'sep-v' }), g);
  parts.push(buildRight());
  root.replaceChildren(...parts);
  root.scrollLeft = 0;
  syncAll();
  updateFades();
}

function scheduleBuild() {
  if (buildQueued) return;
  buildQueued = requestAnimationFrame(() => { buildQueued = 0; build(); });
}

function syncOptions() {
  if (!builtToolId) return;
  for (const [key, c] of optCtrls) c.set(getToolOption(builtToolId, key));
}
function syncAll() { brushCtl?.sync(); rightCtl?.sync(); syncOptions(); }

function updateFades() {
  if (!root) return;
  const { scrollLeft, scrollWidth, clientWidth } = root;
  root.classList.toggle('ob-fade-l', scrollLeft > 2);
  root.classList.toggle('ob-fade-r', scrollLeft + clientWidth < scrollWidth - 2);
}

// ---------------- commands ----------------
function registerCommands() {
  registerCommand({
    id: 'brush.symmetryX', label: 'Symmetry X (mirror left/right)', icon: ICON_SYM_X,
    keywords: 'symmetry mirror horizontal x left right vertical axis brush',
    checked: () => !!state.symmetry.x,
    run: (arg) => setSymmetry({ x: typeof arg === 'boolean' ? arg : !state.symmetry.x }),
  });
  registerCommand({
    id: 'brush.symmetryY', label: 'Symmetry Y (mirror top/bottom)', icon: ICON_SYM_Y,
    keywords: 'symmetry mirror vertical y top bottom horizontal axis brush',
    checked: () => !!state.symmetry.y,
    run: (arg) => setSymmetry({ y: typeof arg === 'boolean' ? arg : !state.symmetry.y }),
  });
  registerCommand({
    id: 'brush.toggleWrap', label: 'Wrap around edges (tile mode)', icon: ICON_WRAP,
    keywords: 'tile mode wrap seamless pattern repeat edges brush',
    checked: () => !!state.wrap,
    run: (arg) => setWrap(typeof arg === 'boolean' ? arg : !state.wrap),
  });
  addMenuItem('view', { command: 'brush.symmetryX', group: 'symmetry', order: 10 });
  addMenuItem('view', { command: 'brush.symmetryY', group: 'symmetry', order: 20 });
  addMenuItem('view', { command: 'brush.toggleWrap', group: 'symmetry', order: 30 });
}

export function init() {
  registerCommands();
  root = document.getElementById('optionsbar');
  if (!root) return;
  root.classList.add('ob-root');
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Tool options');
  root.tabIndex = -1;

  root.addEventListener('scroll', () => { updateFades(); hideTip(); }, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(updateFades).observe(root);
  // vertical mouse wheel scrolls the strip sideways when it overflows
  root.addEventListener('wheel', (e) => {
    if (root.scrollWidth <= root.clientWidth + 1 || e.ctrlKey) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    root.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  // After a mouse/touch edit, hand keyboard focus back to the app so single-key tool shortcuts and
  // Space-to-pan keep working (a focused <select> swallows shortcuts; a focused switch toggles on Space).
  let viaPointer = false;
  root.addEventListener('pointerdown', () => { viaPointer = true; }, true);
  root.addEventListener('keydown', () => { viaPointer = false; }, true);
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (viaPointer && (t.tagName === 'SELECT' || t.type === 'range' || t.type === 'checkbox')) t.blur();
  });
  // keys used to operate a focused control here must not also reach global shortcuts
  root.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!(t instanceof Element) || t === root) return;
    const isBtn = t.tagName === 'BUTTON' || t.type === 'checkbox';
    if (NAV_KEYS.has(e.key) && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.closest('.seg'))) e.stopPropagation();
    else if ((e.key === 'Enter' || e.key === ' ') && isBtn) e.stopPropagation();
  });
  // keep the focused control visible when tabbing through an overflowing strip
  root.addEventListener('focusin', (e) => {
    const el = e.target.closest('.ob-field, .ob-tog, .ob-swatch, .seg, .ob-num, .ob-brushprev') || e.target;
    if (el === root) return;
    const rr = root.getBoundingClientRect(), er = el.getBoundingClientRect(), pad = 28;
    if (er.left < rr.left + pad) root.scrollLeft -= rr.left + pad - er.left;
    else if (er.right > rr.right - pad) root.scrollLeft += er.right - rr.right + pad;
  });

  // repaint the brush preview when the theme flips (canvas can't use currentColor)
  const repaint = () => brushCtl?.sync();
  new MutationObserver(repaint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', repaint);

  bus.on('app:ready', () => { ready = true; build(); });
  bus.on('tool:changed', () => { if (ready) build(); });
  bus.on('registry:changed', (p) => { if (ready && p?.kind === 'tool' && p.id === state.tool) scheduleBuild(); });
  bus.on('tooloptions:changed', (p) => {
    if (!p || p.toolId !== builtToolId) return;
    const c = optCtrls.get(p.key);
    if (c) c.set(getToolOption(builtToolId, p.key));
  });
  bus.on('brush:changed', () => { brushCtl?.sync(); rightCtl?.sync(); });
}
