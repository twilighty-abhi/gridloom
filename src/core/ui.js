// Shared DOM helpers: element builder, icons, dialogs, toasts, context menus, form fields.
// Styles for everything here live in styles/base.css.

/**
 * h('div', { class: 'x', style: {...}, on: { click: fn }, dataset: {...}, title, ... }, ...children)
 * Children: Node | string | number | null/false (skipped) | arrays (flattened).
 * Attribute values `true` set a boolean attribute; false/null skip it.
 * Use `html: '<svg..>'` only for trusted, hard-coded markup (icons) — never user data.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  appendKids(el, children);
  return el;
}
function appendKids(el, kids) {
  for (const c of kids) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) appendKids(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** SVG icon from inner markup (paths etc.) in a 24x24 viewBox, stroked with currentColor. */
export function svgIcon(inner, { size = 18, fill = 'none', stroke = 'currentColor', sw = 1.8 } = {}) {
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/** A small set of common icons (svg strings). Modules may define their own too. */
export const ICONS = {
  plus: svgIcon('<path d="M12 5v14M5 12h14"/>'),
  minus: svgIcon('<path d="M5 12h14"/>'),
  close: svgIcon('<path d="M6 6l12 12M18 6L6 18"/>'),
  trash: svgIcon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  copy: svgIcon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>'),
  eye: svgIcon('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: svgIcon('<path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.4 17.4 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  lock: svgIcon('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  unlock: svgIcon('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>'),
  up: svgIcon('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  down: svgIcon('<path d="M12 5v14M19 12l-7 7-7-7"/>'),
  chevronDown: svgIcon('<path d="M6 9l6 6 6-6"/>'),
  chevronRight: svgIcon('<path d="M9 6l6 6-6 6"/>'),
  play: svgIcon('<path d="M7 4l13 8-13 8z"/>', { fill: 'currentColor' }),
  pause: svgIcon('<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>', { fill: 'currentColor', sw: 0 }),
  undo: svgIcon('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  redo: svgIcon('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>'),
  download: svgIcon('<path d="M12 4v12M6 10l6 6 6-6M4 20h16"/>'),
  upload: svgIcon('<path d="M12 20V8M6 14l6-6 6 6M4 4h16"/>'),
  more: svgIcon('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>'),
  grid: svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>'),
  merge: svgIcon('<path d="M7 4v5a5 5 0 0 0 5 5h0a5 5 0 0 1 5 5v1M17 4v5a5 5 0 0 1-5 5"/>'),
  swap: svgIcon('<path d="M7 7h11l-3-3M17 17H6l3 3"/>'),
  settings: svgIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
};

// ---------------- dialogs ----------------
let modalRoot = null;
const root = () => (modalRoot ||= document.getElementById('modal-root') || document.body);

/**
 * openDialog({ title, content: Node | (dlg) => Node, buttons: [{ label, primary?, danger?, onClick?(dlg) -> false keeps open }],
 *              width?: css width, onClose?(), className? })
 * Returns { el, body, close() }. Esc and clicking the backdrop close it (calls onClose).
 */
export function openDialog({ title = '', content = null, buttons = [{ label: 'Close', primary: true }], width = '460px', onClose = null, className = '' } = {}) {
  const prevFocus = document.activeElement;
  const backdrop = h('div', { class: 'dlg-backdrop' });
  const body = h('div', { class: 'dlg-body' });
  const foot = h('div', { class: 'dlg-foot' });
  const box = h('div', { class: ['dlg', className], role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: { width } },
    h('header', { class: 'dlg-head' }, h('h2', {}, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', html: ICONS.close, on: { click: () => api.close() } })),
    body, buttons.length ? foot : null);
  let closed = false;
  const api = {
    el: box, body,
    close() {
      if (closed) return; closed = true;
      backdrop.remove(); document.removeEventListener('keydown', onKey, true);
      try { onClose?.(); } catch (e) { console.error(e); }
      if (prevFocus?.focus) try { prevFocus.focus(); } catch {}
    },
  };
  const c = typeof content === 'function' ? content(api) : content;
  if (c) body.append(c);
  for (const b of buttons) {
    const btn = h('button', { class: ['btn', b.primary && 'btn-primary', b.danger && 'btn-danger'] }, b.label);
    btn.addEventListener('click', async () => {
      const r = b.onClick ? await b.onClick(api) : undefined;
      if (r !== false) api.close();
    });
    foot.append(btn);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); api.close(); }
    if (e.key === 'Enter' && e.target?.tagName !== 'TEXTAREA' && e.target?.tagName !== 'BUTTON') {
      const primary = foot.querySelector('.btn-primary');
      if (primary) { e.preventDefault(); e.stopPropagation(); primary.click(); }
    }
  }
  document.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) api.close(); });
  backdrop.append(box);
  root().append(backdrop);
  requestAnimationFrame(() => {
    const f = box.querySelector('[autofocus]') || body.querySelector('input,select,textarea,button') || foot.querySelector('.btn-primary');
    f?.focus?.();
  });
  return api;
}

export function confirmDialog(message, { title = 'Are you sure?', okLabel = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    openDialog({
      title, width: '380px', content: h('p', { class: 'dlg-text' }, message),
      buttons: [{ label: 'Cancel' }, { label: okLabel, primary: !danger, danger, onClick: () => { result = true; } }],
      onClose: () => resolve(result),
    });
  });
}

export function promptDialog(title, value = '', { label = '', okLabel = 'OK', placeholder = '' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { class: 'input', value, placeholder, autofocus: true, style: { width: '100%' } });
    openDialog({
      title, width: '380px',
      content: h('label', { class: 'field field-col' }, label ? h('span', {}, label) : null, input),
      buttons: [{ label: 'Cancel' }, { label: okLabel, primary: true, onClick: () => { result = input.value; } }],
      onClose: () => resolve(result),
    });
    requestAnimationFrame(() => input.select());
  });
}

// ---------------- toasts ----------------
let toastWrap = null;
let toastImpl = null;
/** Replace how toasts are shown (the glass bridge installs the Liquid Glass toaster). */
export function setToastImpl(fn) { toastImpl = fn; }
/** toast(message, { type: 'info'|'success'|'warn'|'error', duration ms }) */
export function toast(message, { type = 'info', duration = 2600 } = {}) {
  if (typeof document === 'undefined') return;
  if (toastImpl) { try { toastImpl(String(message), { type, duration }); return; } catch (e) { console.error(e); } }
  if (!toastWrap) { toastWrap = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.append(toastWrap); }
  const t = h('div', { class: ['toast', `toast-${type}`] }, message);
  toastWrap.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, duration);
}

// ---------------- context menu ----------------
/** contextMenu(clientX, clientY, [{ label, run, disabled?, checked?, danger?, shortcut? } | { separator: true }]) */
export function contextMenu(x, y, items) {
  closeContextMenu();
  const menu = h('div', { class: 'menu ctx-menu', role: 'menu' });
  for (const it of items) {
    if (it.separator) { menu.append(h('div', { class: 'menu-sep' })); continue; }
    menu.append(h('button', {
      class: ['menu-item', it.danger && 'danger'], role: 'menuitem', disabled: !!it.disabled,
      on: { click: () => { closeContextMenu(); it.run?.(); } },
    }, h('span', { class: 'menu-check' }, it.checked ? '✓' : ''), h('span', { class: 'menu-label' }, it.label),
      h('span', { class: 'menu-kbd' }, it.shortcut || '')));
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
  currentCtx = menu;
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}
let currentCtx = null;
function outside(e) { if (currentCtx && !currentCtx.contains(e.target)) closeContextMenu(); }
export function closeContextMenu() {
  currentCtx?.remove(); currentCtx = null;
  document.removeEventListener('pointerdown', outside, true);
}

// ---------------- form field helpers ----------------
/** Labeled range + number readout. onInput(value) fires live. Returns { el, input, set(v) }. */
export function rangeField({ label, min = 0, max = 100, step = 1, value = 0, onInput, unit = '' }) {
  const out = h('output', { class: 'range-out' }, value + unit);
  const input = h('input', { type: 'range', class: 'range', min, max, step, value });
  input.addEventListener('input', () => { out.textContent = input.value + unit; onInput?.(Number(input.value)); });
  const el = h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, out);
  return { el, input, set(v) { input.value = v; out.textContent = v + unit; } };
}

/** Segmented control. choices [{value,label,title?,icon?}] -> { el, set(v) } */
export function segmented({ choices, value, onChange, ariaLabel = '' }) {
  const el = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': ariaLabel });
  const btns = choices.map((c) => {
    const b = h('button', { class: 'seg-btn', role: 'radio', title: c.title || c.label, html: c.icon || null }, c.icon ? null : c.label);
    b.addEventListener('click', () => { set(c.value); onChange?.(c.value); });
    el.append(b); return [c.value, b];
  });
  function set(v) { for (const [val, b] of btns) { b.classList.toggle('on', val === v); b.setAttribute('aria-checked', val === v); } }
  set(value);
  return { el, set };
}

/** Toggle switch. -> { el, input, set(bool) } */
export function toggleField({ label, checked = false, onChange }) {
  const input = h('input', { type: 'checkbox', class: 'switch', checked });
  input.addEventListener('change', () => onChange?.(input.checked));
  const el = h('label', { class: 'field toggle-field' }, input, h('span', {}, label));
  return { el, input, set(v) { input.checked = !!v; } };
}

/** Number input with label. -> { el, input } */
export function numberField({ label, value = 0, min, max, step = 1, onChange, width = '72px' }) {
  const input = h('input', { type: 'number', class: 'input', value, min, max, step, style: { width } });
  input.addEventListener('change', () => onChange?.(Number(input.value)));
  const el = h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input);
  return { el, input };
}

/** Select with label. options [{value,label}] -> { el, select } */
export function selectField({ label, options, value, onChange }) {
  const select = h('select', { class: 'select' }, options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  select.addEventListener('change', () => onChange?.(select.value));
  const el = h('label', { class: 'field' }, label ? h('span', { class: 'field-label' }, label) : null, select);
  return { el, select };
}

/** Is the keyboard focus in a text-entry element? (shortcut handlers should ignore keys then) */
export function isTyping(e) {
  const t = e?.target || document.activeElement;
  if (!t) return false;
  const tag = t.tagName;
  return t.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT' ||
    (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color'].includes(t.type));
}

/**
 * The part of #stage not covered by the floating chrome (toolbar, bars, panels, timeline), in px
 * from the stage's own edges: { left, top, right, bottom }. Use it to fit/centre the artwork.
 */
export function stageInsets(pad = 10) {
  const stage = document.getElementById('stage');
  if (!stage) return { left: 0, top: 0, right: 0, bottom: 0 };
  const S = stage.getBoundingClientRect();
  const r = (id) => {
    const el = document.getElementById(id);
    if (!el || el.offsetParent === null) return null;
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || b.right <= S.left || b.left >= S.right || b.bottom <= S.top || b.top >= S.bottom) return null;
    return b;
  };
  const ins = { left: 0, top: 0, right: 0, bottom: 0 };
  const tb = r('toolbar'), ob = r('optionsbar'), mb = r('menubar'), sb = r('sidebar'), tl = r('timeline'), st = r('statusbar');
  const floating = getComputedStyle(document.documentElement).getPropertyValue('--chrome-float').trim() === '1';
  if (!floating) return ins;
  if (tb) ins.left = Math.max(ins.left, tb.right - S.left + pad);
  for (const b of [mb, ob]) if (b) ins.top = Math.max(ins.top, b.bottom - S.top + pad);
  if (sb && getComputedStyle(document.getElementById('sidebar')).transform === 'none') ins.right = Math.max(ins.right, S.right - sb.left + pad);
  for (const b of [tl, st]) if (b && b.top > S.top + S.height / 2) ins.bottom = Math.max(ins.bottom, S.bottom - b.top + pad);
  return ins;
}

/** Make sidebar panels collapsible (called once by main.js). */
export function initPanels() {
  for (const p of document.querySelectorAll('.panel')) {
    const head = p.querySelector('.panel-head h2');
    if (!head) continue;
    head.setAttribute('role', 'button'); head.tabIndex = 0;
    const key = 'gridloom:panel:' + p.id;
    try { if (localStorage.getItem(key) === '0') p.classList.add('collapsed'); } catch {}
    const toggle = () => {
      p.classList.toggle('collapsed');
      try { localStorage.setItem(key, p.classList.contains('collapsed') ? '0' : '1'); } catch {}
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  }
}
