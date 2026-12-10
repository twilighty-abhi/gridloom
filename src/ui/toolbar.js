// Toolbar: the vertical tool column (#toolbar) with grouped tool buttons, a custom
// tooltip, keyboard navigation and the primary/secondary colour swatches at the bottom.
// Also exports a tiny tooltip helper (attachTip / showTip / hideTip) that the options bar reuses.
import {
  bus, state, tools, setTool, h, svgIcon, formatShortcut, IS_MAC, packedToCss, packedToHex,
  rgba, setPrimary, setSecondary, swapColors, commands, runCommand,
} from '../core/index.js';

const GROUP_ORDER = ['select', 'draw', 'shape', 'fill', 'misc'];
const NARROW_MQ = '(max-width: 860px)';

const ICON_SWAP = svgIcon('<path d="M6 18v-6a5 5 0 0 1 5-5h8"/><path d="M16 4l3 3-3 3"/><path d="M3 15l3 3 3-3"/>', { size: 12, sw: 2.2 });
const ICON_RESET = '<svg class="ico" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">' +
  '<rect x="9.5" y="9.5" width="12" height="12" rx="2" style="fill:var(--surface);stroke:currentColor" stroke-width="2.2"/>' +
  '<rect x="2.5" y="2.5" width="12" height="12" rx="2" fill="currentColor" style="stroke:currentColor" stroke-width="2.2"/></svg>';

/** Normalise a tool/command icon: full `<svg ...>` markup is used as-is, inner markup is wrapped. */
export function iconMarkup(icon, size = 20) {
  if (!icon) return null;
  const s = String(icon).trim();
  return s.startsWith('<svg') ? s : svgIcon(s, { size });
}

/** Turn a contract shortcut ('Mod+Shift+Z') into an aria-keyshortcuts value. */
export function ariaKeys(sc) {
  if (!sc) return null;
  const list = Array.isArray(sc) ? sc : [sc];
  return list.map((s) => s.replace(/\bMod\b/g, IS_MAC ? 'Meta' : 'Control')).join(' ');
}

// =====================================================================================
// Tooltip (one shared element, positioned with fixed coords so scroll containers don't clip it)
// =====================================================================================
let tip = null, tipAnchor = null, tipTimer = 0, tipVisible = false, lastHiddenAt = 0, globalsBound = false;

function tipEl() {
  if (!tip) tip = h('div', { class: 'tb-tip', role: 'tooltip', 'aria-hidden': 'true' });
  if (!tip.isConnected) document.body.append(tip);
  if (!globalsBound) {
    globalsBound = true;
    window.addEventListener('resize', hideTip);
    window.addEventListener('blur', hideTip);
    document.addEventListener('scroll', hideTip, { capture: true, passive: true });
  }
  return tip;
}

/** Show the tooltip next to `anchor`. info = { label, shortcut?, detail? }; placement 'right' | 'bottom'. */
export function showTip(anchor, info, placement = 'right') {
  if (!anchor?.isConnected || !info?.label) return;
  const t = tipEl();
  t.replaceChildren(...[
    h('span', { class: 'tb-tip-label' }, info.label),
    info.detail ? h('span', { class: 'tb-tip-detail' }, info.detail) : null,
    info.shortcut ? h('span', { class: 'kbd tb-tip-kbd' }, info.shortcut) : null,
  ].filter(Boolean));
  t.dataset.placement = placement;
  const r = anchor.getBoundingClientRect();
  const tw = t.offsetWidth, th = t.offsetHeight, m = 6;
  let x, y;
  if (placement === 'right') {
    x = r.right + 9;
    y = Math.round(r.top + r.height / 2 - th / 2);
    y = Math.max(m, Math.min(innerHeight - th - m, y));
    if (x + tw > innerWidth - m) x = Math.max(m, r.left - tw - 9);
    t.style.setProperty('--tb-ay', `${Math.round(r.top + r.height / 2 - y)}px`);
  } else {
    x = Math.round(r.left + r.width / 2 - tw / 2);
    x = Math.max(m, Math.min(innerWidth - tw - m, x));
    y = r.bottom + 9;
    if (y + th > innerHeight - m) { y = r.top - th - 9; t.dataset.placement = 'top'; }
    t.style.setProperty('--tb-ax', `${Math.round(r.left + r.width / 2 - x)}px`);
  }
  t.style.left = `${Math.round(x)}px`;
  t.style.top = `${Math.round(y)}px`;
  tipAnchor = anchor;
  tipVisible = true;
  t.classList.add('show');
}

export function hideTip() {
  clearTimeout(tipTimer); tipTimer = 0;
  if (tipVisible) lastHiddenAt = performance.now();
  tipVisible = false; tipAnchor = null;
  tip?.classList.remove('show');
}

/**
 * Attach a hover / keyboard-focus / long-press tooltip to `el`.
 * getInfo: { label, shortcut } or a function returning it (evaluated when shown).
 */
export function attachTip(el, getInfo, placement = 'right', delay = 350) {
  const info = () => (typeof getInfo === 'function' ? getInfo() : getInfo);
  let suppressed = false, pressTimer = 0, longPressed = false;
  const schedule = (ms) => {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => { if (el.isConnected && !suppressed) showTip(el, info(), placement); }, ms);
  };
  el.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    suppressed = false;
    // "warm" tooltips: moving between buttons while a tip is (or was just) showing is instant
    schedule(tipVisible || performance.now() - lastHiddenAt < 450 ? 0 : delay);
  });
  el.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    if (tipAnchor === el || tipTimer) hideTip();
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      longPressed = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { longPressed = true; showTip(el, info(), placement); }, 480);
    } else { suppressed = true; hideTip(); }
  });
  const endPress = () => {
    clearTimeout(pressTimer);
    if (longPressed) { longPressed = false; setTimeout(() => { if (tipAnchor === el) hideTip(); }, 900); }
  };
  el.addEventListener('pointerup', endPress);
  el.addEventListener('pointercancel', endPress);
  el.addEventListener('contextmenu', (e) => { if (longPressed || e.pointerType === 'touch') e.preventDefault(); });
  el.addEventListener('focus', () => {
    requestAnimationFrame(() => { if (document.activeElement === el && el.matches(':focus-visible')) { suppressed = false; schedule(160); } });
  });
  el.addEventListener('blur', () => { if (tipAnchor === el || tipTimer) hideTip(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipAnchor === el) hideTip(); });
}

/** Keep mouse clicks from moving keyboard focus onto chrome buttons (so Space-to-pan etc. keep working). */
export function noMouseFocus(el) {
  el.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
}

// =====================================================================================
// Toolbar
// =====================================================================================
let root = null, listEl = null, colorsEl = null, ready = false, buildQueued = 0;
let primBtn = null, secBtn = null, flashTimer = 0;

function sortedTools() {
  const gi = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };
  return [...tools.values()].filter((t) => t && !t.hidden).sort((a, b) =>
    gi(a.group) - gi(b.group) ||
    (gi(a.group) === GROUP_ORDER.length ? String(a.group).localeCompare(String(b.group)) : 0) ||
    (a.order ?? 100) - (b.order ?? 100) ||
    String(a.label || a.id).localeCompare(String(b.label || b.id)));
}

function toolButton(t) {
  const label = t.label || t.id;
  const icon = iconMarkup(t.icon, 20);
  const b = h('button', {
    // role radio + aria-checked: one tool is chosen at a time (and the glass bridge's lens follows aria-checked)
    type: 'button', class: 'tb-btn', role: 'radio', 'data-tool': t.id, 'aria-label': label, 'aria-checked': 'false',
    'aria-keyshortcuts': ariaKeys(t.shortcut), tabindex: '-1', html: icon,
  }, icon ? null : h('span', { class: 'tb-glyph', 'aria-hidden': 'true' }, label.slice(0, 2)));
  b.addEventListener('click', () => setTool(t.id));
  noMouseFocus(b);
  attachTip(b, () => ({ label, shortcut: t.shortcut ? formatShortcut(t.shortcut) : '' }), 'right');
  return b;
}

function buildTools() {
  if (!listEl) return;
  const focusedTool = listEl.contains(document.activeElement) ? document.activeElement.dataset.tool : null;
  if (tipAnchor && listEl.contains(tipAnchor)) hideTip();
  const frag = document.createDocumentFragment();
  let prevGroup;
  const list = sortedTools();
  for (const t of list) {
    if (prevGroup !== undefined && t.group !== prevGroup) frag.append(h('div', { class: 'tb-sep', role: 'separator' }));
    prevGroup = t.group;
    frag.append(toolButton(t));
  }
  if (!list.length) frag.append(h('div', { class: 'tb-empty', 'aria-hidden': 'true' }, '—'));
  listEl.replaceChildren(frag);
  updateActive({ reveal: false });
  if (focusedTool) listEl.querySelector(`.tb-btn[data-tool="${CSS.escape(focusedTool)}"]`)?.focus();
  updateFades();
}

function scheduleBuild() {
  if (buildQueued) return;
  buildQueued = requestAnimationFrame(() => { buildQueued = 0; buildTools(); });
}

function buttons() { return listEl ? [...listEl.querySelectorAll('.tb-btn')] : []; }

function setRoving(target) {
  for (const b of buttons()) b.tabIndex = b === target ? 0 : -1;
}

function updateActive({ reveal = true } = {}) {
  let activeBtn = null;
  for (const b of buttons()) {
    const on = b.dataset.tool === state.tool;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    if (on) activeBtn = b;
  }
  if (!listEl.contains(document.activeElement)) setRoving(activeBtn || buttons()[0] || null);
  if (activeBtn && reveal) revealButton(activeBtn);
}

function revealButton(b) {
  const lr = listEl.getBoundingClientRect(), br = b.getBoundingClientRect(), pad = 14;
  if (br.top < lr.top + pad) listEl.scrollBy({ top: br.top - lr.top - pad, behavior: 'smooth' });
  else if (br.bottom > lr.bottom - pad) listEl.scrollBy({ top: br.bottom - lr.bottom + pad, behavior: 'smooth' });
}

function updateFades() {
  if (!listEl) return;
  const { scrollTop, scrollHeight, clientHeight } = listEl;
  listEl.classList.toggle('tb-fade-t', scrollTop > 2);
  listEl.classList.toggle('tb-fade-b', scrollTop + clientHeight < scrollHeight - 2);
}

function onListKey(e) {
  const btns = buttons();
  const i = btns.indexOf(document.activeElement);
  if (i < 0) return;
  let j = -1;
  if (e.key === 'ArrowDown') j = (i + 1) % btns.length;
  else if (e.key === 'ArrowUp') j = (i - 1 + btns.length) % btns.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = btns.length - 1;
  else if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); return; } // native button activation only
  if (j < 0) return;
  e.preventDefault(); e.stopPropagation();
  setRoving(btns[j]);
  btns[j].focus();
  revealButton(btns[j]);
}

// ---------------- colour swatches ----------------
function buildColors() {
  primBtn = h('button', { type: 'button', class: 'swatch tb-sw tb-sw-primary' }, h('i'));
  secBtn = h('button', { type: 'button', class: 'swatch tb-sw tb-sw-secondary' }, h('i'));
  const swapBtn = h('button', { type: 'button', class: 'tb-mini tb-swap', 'aria-label': 'Swap colors', 'aria-keyshortcuts': 'X', html: ICON_SWAP });
  const resetBtn = h('button', { type: 'button', class: 'tb-mini tb-reset', 'aria-label': 'Default colors', 'aria-keyshortcuts': 'D', html: ICON_RESET });

  primBtn.addEventListener('click', () => openColorPanel('primary'));
  secBtn.addEventListener('click', () => openColorPanel('secondary'));
  swapBtn.addEventListener('click', () => {
    if (commands.has('color.swap')) runCommand('color.swap'); else swapColors();
  });
  resetBtn.addEventListener('click', () => {
    if (commands.has('color.reset')) runCommand('color.reset');
    else { setPrimary(rgba(0, 0, 0)); setSecondary(rgba(255, 255, 255)); }
  });
  for (const b of [primBtn, secBtn, swapBtn, resetBtn]) noMouseFocus(b);
  const sc = (id, fallback) => formatShortcut(commands.get(id)?.shortcut || fallback);
  attachTip(primBtn, () => ({ label: 'Primary color', detail: hexLabel(state.primary) }), 'right');
  attachTip(secBtn, () => ({ label: 'Secondary color', detail: hexLabel(state.secondary) }), 'right');
  attachTip(swapBtn, () => ({ label: 'Swap colors', shortcut: sc('color.swap', 'X') }), 'right');
  attachTip(resetBtn, () => ({ label: commands.get('color.reset')?.label || 'Default colors', shortcut: sc('color.reset', 'D') }), 'right');

  colorsEl = h('div', { class: 'tb-colors', role: 'group', 'aria-label': 'Colors' },
    h('div', { class: 'tb-cbox' }, secBtn, primBtn, swapBtn, resetBtn));
  updateColors();
  return colorsEl;
}

function hexLabel(c) { return (c >>> 24) === 0 ? 'transparent' : packedToHex(c).toUpperCase(); }

function updateColors() {
  if (!primBtn) return;
  for (const [btn, c, name] of [[primBtn, state.primary, 'Primary'], [secBtn, state.secondary, 'Secondary']]) {
    btn.firstChild.style.background = packedToCss(c);
    btn.setAttribute('aria-label', `${name} color ${hexLabel(c)}, open color panel`);
  }
  if (tipAnchor === primBtn || tipAnchor === secBtn) {
    const a = tipAnchor;
    showTip(a, { label: a === primBtn ? 'Primary color' : 'Secondary color', detail: hexLabel(a === primBtn ? state.primary : state.secondary) }, 'right');
  }
}

/** Reveal (and on phones, open the drawer with) the Color panel and briefly highlight it. */
function openColorPanel(which) {
  bus.emit('toolbar:colorClick', { which });
  const panel = document.getElementById('panel-color');
  if (!panel) return;
  const narrow = matchMedia(NARROW_MQ).matches;
  if (narrow) document.body.classList.add('sidebar-open');
  if (panel.classList.contains('collapsed')) panel.querySelector('.panel-head h2')?.click();
  const sb = panel.closest('.sidebar') || panel.parentElement;
  if (sb) {
    const top = sb.scrollTop + panel.getBoundingClientRect().top - sb.getBoundingClientRect().top;
    sb.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
  panel.classList.remove('tb-flash');
  void panel.offsetWidth; // restart the animation
  panel.classList.add('tb-flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => panel.classList.remove('tb-flash'), 1300);
  // If the panel exposes primary/secondary edit-target toggles, switch to the one that was clicked.
  const re = which === 'secondary' ? /secondary/i : /primary/i;
  const targetBtn = [...panel.querySelectorAll('.panel-body button[aria-pressed]')]
    .find((b) => { const t = b.getAttribute('aria-label') || b.textContent || ''; return re.test(t) && !/swap/i.test(t); });
  if (targetBtn && targetBtn.getAttribute('aria-pressed') !== 'true') targetBtn.click();
  if (!narrow) {
    // focus that toggle, else the first non-text control in the panel (or its heading), without jumping the page
    const ctrl = targetBtn || [...panel.querySelectorAll('.panel-body button, .panel-body input, .panel-body select, .panel-body [tabindex]')]
      .find((el) => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null && !(el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color'].includes(el.type)));
    (ctrl || panel.querySelector('.panel-head h2'))?.focus({ preventScroll: true });
  }
}

export function init() {
  root = document.getElementById('toolbar');
  if (!root) return;
  root.classList.add('tb-root');
  root.dataset.glassLens = '';   // the active tool is marked by the kit's travelling glass lens (src/glass/bridge.tsx)
  listEl = h('div', { class: 'tb-tools', role: 'toolbar', 'aria-orientation': 'vertical', 'aria-label': 'Tools' });
  listEl.addEventListener('keydown', onListKey);
  listEl.addEventListener('focusin', (e) => { if (e.target.classList?.contains('tb-btn')) setRoving(e.target); });
  listEl.addEventListener('scroll', updateFades, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(updateFades).observe(listEl);
  root.replaceChildren(listEl, buildColors());

  bus.on('app:ready', () => { ready = true; buildTools(); });
  bus.on('registry:changed', (p) => { if (ready && p?.kind === 'tool') scheduleBuild(); });
  bus.on('tool:changed', () => updateActive());
  bus.on('color:changed', updateColors);
  bus.on('doc:new', updateColors);
}
