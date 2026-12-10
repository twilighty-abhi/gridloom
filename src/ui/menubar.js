// Menu bar: brand, document name, application menus (dropdowns with submenus; a drawer on phones),
// undo/redo, command palette button and the phone panels toggle. Also registers the app-level commands:
// edit.undo, edit.redo, app.commandPalette, app.focusMenubar, help.shortcuts, help.about,
// view.toggleSidebar, view.theme.light|dark|system (+ file.rename if nobody else provides it).
// Emits: 'theme:changed' {theme, resolved}, 'layout:changed' {sidebar}.
import {
  state, bus, history, tools, h, svgIcon, ICONS, openDialog, promptDialog, commands, menus, MENU_ORDER,
  registerCommand, addMenuItem, runCommand, formatShortcut, renameDoc, requestRender, IS_MAC,
} from '../core/index.js';
import { openCommandPalette, closeCommandPalette, isCommandPaletteOpen, menuModel, visibleMenus, menuLabel } from './command-palette.js';
import { keyboardFocused, installModality, formatKeys } from './shortcuts.js';

const THEME_KEY = 'gridloom:theme';
const SIDEBAR_KEY = 'gridloom:sidebar-hidden';
const NARROW_MENU = '(max-width: 759px)';
const NARROW_SIDEBAR = '(max-width: 860px)';

const IC = {
  search: svgIcon('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>', { size: 16 }),
  burger: svgIcon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  panels: svgIcon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M14.5 4v16M17 8h1.5M17 11h1.5"/>'),
  keyboard: svgIcon('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7 14h10"/>'),
  info: svgIcon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  sun: svgIcon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: svgIcon('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'),
  monitor: svgIcon('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  palette: svgIcon('<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="16" r="3"/><path d="M20.2 18.2L22 20"/>'),
  mouse: svgIcon('<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/>'),
  hand: svgIcon('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.8-2.4L3 15.5a1.6 1.6 0 0 1 2.4-2.1L8 16"/>'),
  drop: svgIcon('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>'),
  zoom: svgIcon('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8v6M8 11h6"/>'),
  shield: svgIcon('<path d="M12 3l7 3v6c0 4.5-3 8-7 9-4-1-7-4.5-7-9V6z"/><path d="M9 12l2 2 4-4"/>'),
};

const CARET = svgIcon('<path d="M9 6l6 6-6 6"/>', { size: 14, sw: 2 });

/** 3×3 woven pixel grid with one accent cell. */
function logo(size = 20) {
  const cells = ['i', 'd', 'i', 'd', 'i', 'd', 'i', 'd', 'a'];
  const rects = cells.map((t, k) => `<rect class="mb-c${t === 'd' ? ' dim' : t === 'a' ? ' acc' : ''}" x="${(k % 3) * 6}" y="${Math.floor(k / 3) * 6}" width="5" height="5" rx="1"/>`).join('');
  return `<svg class="mb-logo" width="${size}" height="${size}" viewBox="0 0 17 17" aria-hidden="true">${rects}</svg>`;
}

const safe = (fn, fallback) => { try { return fn(); } catch (err) { console.error(err); return fallback; } };
const shortcutList = (sc) => (Array.isArray(sc) ? sc : sc ? [sc] : []);

// ================================================================== menu rows
function cmdState(id, arg) {
  const def = commands.get(id);
  const enabled = safe(() => !def.enabled || !!def.enabled(arg), false);
  const checkable = typeof def.checked === 'function';
  const checked = checkable && safe(() => !!def.checked(arg), false);
  return { def, enabled, checkable, checked };
}

/** One menu row (dropdown, flyout or drawer). */
function itemEl(entry, extraClass) {
  const { def, enabled, checkable, checked } = cmdState(entry.id, entry.arg);
  const el = h('button', {
    class: ['menu-item', 'mb-item', extraClass], type: 'button', tabindex: '-1', disabled: !enabled,
    role: checkable ? 'menuitemcheckbox' : 'menuitem', 'aria-checked': checkable ? String(checked) : null,
  },
  h('span', { class: 'menu-check', 'aria-hidden': 'true' }, checked ? '✓' : ''),
  h('span', { class: 'menu-label' }, String(entry.label ?? safe(() => def.label, def.id) ?? def.id)),
  h('span', { class: 'menu-kbd' }, formatKeys(def.shortcut)));
  el._run = { id: entry.id, arg: entry.arg };
  return el;
}

function subRowEl(entry) {
  const anyEnabled = entry.entries.some((e) => e.type === 'cmd' && cmdState(e.id, e.arg).enabled);
  const el = h('button', {
    class: 'menu-item mb-item mb-subrow', type: 'button', tabindex: '-1', disabled: !anyEnabled,
    role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
  },
  h('span', { class: 'menu-check', 'aria-hidden': 'true' }),
  h('span', { class: 'menu-label' }, entry.label),
  h('span', { class: 'menu-kbd mb-caret', 'aria-hidden': 'true', html: CARET }));
  el._sub = entry;
  return el;
}

function fillMenu(container, entries) {
  for (const e of entries) {
    if (e.type === 'sep') container.append(h('div', { class: 'menu-sep', role: 'separator' }));
    else if (e.type === 'sub') container.append(subRowEl(e));
    else container.append(itemEl(e));
  }
}

// ================================================================== dropdown menus (desktop)
let bar = null;             // #menubar
let menusWrap = null;       // .mb-menus (role=menubar)
const topBtns = new Map();  // name -> button
let open = null;            // { name, el, kb, flyout: {el,row}|null }
let openTimer = 0, closeTimer = 0, hoverItem = null;

function enabledItems(menuEl) { return [...menuEl.querySelectorAll(':scope > .mb-item:not(:disabled)')]; }
function focusItem(el) { if (el) { el.focus({ preventScroll: false }); } }

function openMenu(name, { focus = null, kb = false } = {}) {
  const btn = topBtns.get(name);
  if (!btn || btn.hidden) return;
  if (open) closeMenu({ focus: 'keep' });
  const el = h('div', { class: 'menu mb-dropdown', role: 'menu', 'aria-label': menuLabel(name), tabindex: '-1', id: `mb-menu-${name}` });
  const entries = menuModel(name);
  fillMenu(el, entries);
  if (!entries.length) el.append(h('div', { class: 'mb-empty' }, 'Nothing here yet'));
  wireMenuEl(el);
  el.addEventListener('scroll', () => closeFlyout(), { passive: true }); // a flyout would drift off its row
  document.body.append(el);
  const r = btn.getBoundingClientRect();
  const mr = el.getBoundingClientRect();
  const top = Math.round(r.bottom + 4);
  el.style.top = top + 'px';
  el.style.left = Math.round(Math.max(6, Math.min(r.left, innerWidth - mr.width - 6))) + 'px';
  el.style.maxHeight = Math.max(120, innerHeight - top - 8) + 'px';
  btn.classList.add('is-open');
  btn.setAttribute('aria-expanded', 'true');
  setRoving(btn);
  open = { name, el, kb, flyout: null };
  hoverItem = null;
  if (kb) btn.focus({ preventScroll: true });
  if (focus === 'first') focusItem(enabledItems(el)[0]);
  else if (focus === 'last') focusItem(enabledItems(el).at(-1));
  document.addEventListener('keydown', onMenuKey, true);
  document.addEventListener('pointerdown', onOutside, true);
}

/** focus: 'top' (return to menu button), 'blur' (drop focus from the bar), 'keep' (leave it) */
function closeMenu({ focus = 'keep' } = {}) {
  if (!open) return;
  clearTimeout(openTimer); clearTimeout(closeTimer);
  const { name, el } = open;
  closeFlyout();
  el.remove();
  open = null;
  const btn = topBtns.get(name);
  if (btn) { btn.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false'); }
  document.removeEventListener('keydown', onMenuKey, true);
  document.removeEventListener('pointerdown', onOutside, true);
  if (focus === 'top') btn?.focus({ preventScroll: true });
  else if (focus === 'blur' && bar?.contains(document.activeElement)) document.activeElement.blur();
}

function openFlyout(row, { focus = false } = {}) {
  if (!open || row.disabled || !row._sub) return;
  clearTimeout(closeTimer);
  if (open.flyout?.row === row) { if (focus) focusItem(enabledItems(open.flyout.el)[0]); return; }
  closeFlyout();
  const el = h('div', { class: 'menu mb-dropdown mb-flyout', role: 'menu', 'aria-label': row._sub.label, tabindex: '-1' });
  fillMenu(el, row._sub.entries);
  wireMenuEl(el);
  el.addEventListener('pointerenter', () => clearTimeout(closeTimer));
  document.body.append(el);
  const rr = row.getBoundingClientRect(), pr = open.el.getBoundingClientRect(), fr = el.getBoundingClientRect();
  let left = pr.right - 3;
  if (left + fr.width > innerWidth - 6) left = pr.left - fr.width + 3; // flip near the right edge
  left = Math.max(6, Math.min(left, innerWidth - fr.width - 6));
  const top = Math.max(6, Math.min(rr.top - 5, innerHeight - fr.height - 6));
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
  el.style.maxHeight = (innerHeight - 12) + 'px';
  if (left < pr.left) el.classList.add('mb-flip');
  row.classList.add('is-open');
  row.setAttribute('aria-expanded', 'true');
  open.flyout = { el, row };
  if (focus) focusItem(enabledItems(el)[0]);
}

function closeFlyout({ focusRow = false } = {}) {
  const f = open?.flyout;
  if (!f) return;
  f.el.remove();
  f.row.classList.remove('is-open');
  f.row.setAttribute('aria-expanded', 'false');
  open.flyout = null;
  if (focusRow) focusItem(f.row);
}

function wireMenuEl(el) {
  el.addEventListener('click', (e) => {
    const item = e.target.closest('.mb-item');
    if (!item || item.disabled) return;
    if (item._sub) { openFlyout(item, { focus: e.detail === 0 }); return; }
    activate(item, false);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || !open) return;
    const item = e.target.closest('.mb-item');
    if (!item || item === hoverItem) return;
    hoverItem = item;
    if (!item.disabled) item.focus({ preventScroll: true });
    clearTimeout(openTimer);
    const inFlyout = open.flyout && open.flyout.el.contains(item);
    if (inFlyout) { clearTimeout(closeTimer); return; }
    if (item._sub) {
      clearTimeout(closeTimer);
      openTimer = setTimeout(() => openFlyout(item), 110);
    } else if (open.flyout) {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => closeFlyout(), 220);
    }
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function activate(item, kb) {
  const { id, arg } = item._run || {};
  if (!id) return;
  closeMenu({ focus: kb ? 'top' : 'blur' });
  runCommand(id, arg);
}

function switchMenu(dir, kb = true) {
  const names = [...topBtns.keys()].filter((n) => !topBtns.get(n).hidden);
  if (!names.length || !open) return;
  const i = names.indexOf(open.name);
  openMenu(names[(i + dir + names.length) % names.length], { focus: 'first', kb });
}

function onMenuKey(e) {
  if (!open) return;
  const active = document.activeElement;
  const fly = open.flyout;
  const inFly = !!fly && fly.el.contains(active);
  const menuEl = inFly ? fly.el : open.el;
  const items = enabledItems(menuEl);
  const idx = items.indexOf(active);
  let handled = true;
  switch (e.key) {
    case 'ArrowDown': focusItem(items[idx < 0 ? 0 : (idx + 1) % items.length]); break;
    case 'ArrowUp': focusItem(items[idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length]); break;
    case 'Home': case 'PageUp': focusItem(items[0]); break;
    case 'End': case 'PageDown': focusItem(items.at(-1)); break;
    case 'ArrowRight':
      if (!inFly && active?._sub && !active.disabled) openFlyout(active, { focus: true });
      else switchMenu(1);
      break;
    case 'ArrowLeft':
      if (inFly) closeFlyout({ focusRow: true });
      else switchMenu(-1);
      break;
    case 'Escape':
      if (fly) closeFlyout({ focusRow: true });
      else closeMenu({ focus: 'top' });
      break;
    case 'Enter': case ' ':
      if (idx >= 0) {
        if (active._sub) openFlyout(active, { focus: true });
        else activate(active, true);
      } else focusItem(items[0]);
      break;
    case 'Tab':
      closeMenu({ focus: 'top' });
      handled = false; // let Tab move on from the menu button
      break;
    default:
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /\S/.test(e.key)) {
        // type-ahead: jump to the next item starting with that character
        const ch = e.key.toLowerCase();
        const order = [...items.slice(idx + 1), ...items.slice(0, idx + 1)];
        const hit = order.find((it) => it.querySelector('.menu-label')?.textContent.trim().toLowerCase().startsWith(ch));
        if (hit) focusItem(hit);
      } else if (e.ctrlKey || e.metaKey) {
        // a real shortcut while the menu is open: close the menu and let it through
        closeMenu({ focus: 'blur' });
        handled = false;
      }
  }
  if (handled) { e.preventDefault(); e.stopPropagation(); }
}

function onOutside(e) {
  if (!open) return;
  const t = e.target;
  if (open.el.contains(t) || open.flyout?.el.contains(t)) return;
  if (t.closest?.('.mb-top')) return; // the top buttons handle themselves
  const onStage = !!t.closest?.('#stage');
  closeMenu({ focus: 'blur' });
  if (onStage) { e.preventDefault(); e.stopPropagation(); } // first click on the canvas only closes the menu
}

function setRoving(btn) {
  for (const b of topBtns.values()) b.tabIndex = b === btn ? 0 : -1;
}

function onTopKey(e, name) {
  if (open) return; // the open-menu handler owns keys
  const btn = topBtns.get(name);
  if (!keyboardFocused(btn)) return; // mouse-focused buttons leave keys to the app shortcuts
  const names = [...topBtns.keys()].filter((n) => !topBtns.get(n).hidden);
  const i = names.indexOf(name);
  const go = (j) => { const b = topBtns.get(names[(j + names.length) % names.length]); setRoving(b); b.focus(); };
  switch (e.key) {
    case 'Enter': case ' ': case 'ArrowDown': openMenu(name, { focus: 'first', kb: true }); break;
    case 'ArrowUp': openMenu(name, { focus: 'last', kb: true }); break;
    case 'ArrowRight': go(i + 1); break;
    case 'ArrowLeft': go(i - 1); break;
    case 'Home': go(0); break;
    case 'End': go(names.length - 1); break;
    case 'Escape': btn.blur(); break;
    default: return;
  }
  e.preventDefault();
  e.stopPropagation();
}

function renderTopMenus() {
  if (!menusWrap) return;
  const visible = new Set(visibleMenus());
  const names = [...MENU_ORDER, ...Object.keys(menus).filter((m) => !MENU_ORDER.includes(m))];
  for (const name of names) {
    let btn = topBtns.get(name);
    if (!btn) {
      btn = h('button', {
        class: 'mb-top', type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        tabindex: '-1', 'aria-controls': `mb-menu-${name}`,
      }, menuLabel(name));
      btn.addEventListener('click', (e) => {
        if (open?.name === name) closeMenu({ focus: e.detail === 0 ? 'top' : 'keep' });
        else openMenu(name, { focus: e.detail === 0 ? 'first' : null, kb: e.detail === 0 });
      });
      btn.addEventListener('pointerenter', (e) => {
        if (open && open.name !== name && e.pointerType === 'mouse') openMenu(name, { kb: false });
      });
      btn.addEventListener('keydown', (e) => onTopKey(e, name));
      btn.addEventListener('focus', () => setRoving(btn));
      topBtns.set(name, btn);
      menusWrap.append(btn);
    }
    btn.hidden = !visible.has(name);
  }
  const first = [...topBtns.values()].find((b) => !b.hidden);
  if (first && ![...topBtns.values()].some((b) => !b.hidden && b.tabIndex === 0)) setRoving(first);
  if (open && !visible.has(open.name)) closeMenu();
}

// ================================================================== phone drawer
let drawer = null; // { back, panel, returnFocus }

function openDrawer({ kb = false } = {}) {
  if (drawer) return;
  closeMenu();
  const returnFocus = document.activeElement;
  const body = h('div', { class: 'mb-drawer-body' });
  const docBtn = h('button', { class: 'mb-drawer-doc', type: 'button', on: { click: () => { closeDrawer(); renameFlow(); } } },
    h('span', { class: 'mb-drawer-doc-k' }, 'Document'),
    h('span', { class: 'mb-drawer-doc-v' }, h('span', { class: 'mb-docname-text' }, state.doc?.name || 'Untitled'),
      state.dirty ? h('span', { class: 'mb-dirty', title: 'Unsaved changes' }) : null),
    h('span', { class: 'mb-drawer-doc-edit' }, 'Rename'));
  body.append(docBtn);
  for (const name of visibleMenus()) {
    const sec = h('section', { class: 'mb-drawer-sec', 'aria-label': menuLabel(name) }, h('h3', { class: 'mb-drawer-h' }, menuLabel(name)));
    for (const e of menuModel(name)) {
      if (e.type === 'sep') sec.append(h('div', { class: 'mb-drawer-sep', role: 'separator' }));
      else if (e.type === 'cmd') sec.append(itemEl(e, 'mb-row'));
      else {
        sec.append(h('div', { class: 'mb-drawer-subh' }, e.label));
        for (const se of e.entries) {
          if (se.type === 'sep') sec.append(h('div', { class: 'mb-drawer-sep mb-indent', role: 'separator' }));
          else sec.append(itemEl(se, 'mb-row mb-indent'));
        }
      }
    }
    body.append(sec);
  }
  const panel = h('nav', { class: 'mb-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Main menu', tabindex: '-1' },
    h('div', { class: 'mb-drawer-head' },
      h('span', { class: 'mb-brand', html: logo(18) }, h('span', { class: 'mb-wordmark' }, 'Gridloom')),
      h('button', { class: 'icon-btn mb-drawer-close', type: 'button', 'aria-label': 'Close menu', html: ICONS.close, on: { click: () => closeDrawer() } })),
    body);
  const back = h('div', { class: 'mb-drawer-backdrop' }, panel);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) { e.preventDefault(); closeDrawer(); } });
  body.addEventListener('click', (e) => {
    const item = e.target.closest('.mb-item');
    if (!item || item.disabled || !item._run) return;
    const { id, arg } = item._run;
    closeDrawer({ restore: e.detail === 0 });
    runCommand(id, arg);
  });
  document.body.append(back);
  drawer = { back, panel, returnFocus };
  burgerBtn?.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => {
    back.classList.add('open');
    const first = kb ? panel.querySelector('.mb-drawer-doc') : null;
    (first || panel).focus({ preventScroll: true });
  });
  document.addEventListener('keydown', onDrawerKey, true);
}

function closeDrawer({ restore = true } = {}) {
  if (!drawer) return;
  const { back, returnFocus } = drawer;
  drawer = null;
  document.removeEventListener('keydown', onDrawerKey, true);
  burgerBtn?.setAttribute('aria-expanded', 'false');
  back.classList.remove('open');
  back.classList.add('closing');
  setTimeout(() => back.remove(), 200);
  if (restore && returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
  else if (back.contains(document.activeElement)) document.activeElement.blur();
}

function onDrawerKey(e) {
  if (!drawer) return;
  const focusables = [...drawer.panel.querySelectorAll('button:not(:disabled)')];
  const rows = focusables.filter((b) => !b.classList.contains('mb-drawer-close'));
  const i = rows.indexOf(document.activeElement);
  let handled = true;
  switch (e.key) {
    case 'Escape': closeDrawer(); break;
    case 'ArrowDown': rows[i < 0 ? 0 : Math.min(rows.length - 1, i + 1)]?.focus(); break;
    case 'ArrowUp': rows[i < 0 ? rows.length - 1 : Math.max(0, i - 1)]?.focus(); break;
    case 'Home': rows[0]?.focus(); break;
    case 'End': rows.at(-1)?.focus(); break;
    case 'Tab': {
      const j = focusables.indexOf(document.activeElement);
      const n = focusables.length;
      focusables[(j < 0 ? 0 : j + (e.shiftKey ? -1 : 1) + n) % n]?.focus();
      break;
    }
    default: handled = false;
  }
  if (handled) { e.preventDefault(); e.stopPropagation(); }
}

// ================================================================== document name
let docBtn = null, docText = null;
async function renameFlow() {
  if (!state.doc) return;
  const v = await promptDialog('Rename document', state.doc.name || 'Untitled', { label: 'Name', okLabel: 'Rename', placeholder: 'Untitled' });
  if (v == null) return;
  const name = v.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!name || name === state.doc.name) return;
  renameDoc(name);
}
function updateDocName() {
  const name = state.doc?.name || 'Untitled';
  if (docText) docText.textContent = name;
  if (docBtn) {
    docBtn.classList.toggle('is-dirty', !!state.dirty);
    docBtn.title = `${name}${state.dirty ? ' — unsaved changes' : ''}\nClick to rename`;
    docBtn.setAttribute('aria-label', `Document: ${name}${state.dirty ? ', unsaved changes' : ''}. Rename`);
  }
  try { document.title = `${state.dirty ? '• ' : ''}${name} — Gridloom Studio`; } catch {}
}

// ================================================================== undo / redo buttons
let undoBtn = null, redoBtn = null;
function updateHistoryButtons() {
  if (!undoBtn) return;
  const i = history.info();
  const sc = (s) => formatShortcut(s);
  undoBtn.disabled = !i.canUndo;
  redoBtn.disabled = !i.canRedo;
  const undoText = ['Undo', i.undoLabel].filter(Boolean).join(' ');
  const redoText = ['Redo', i.redoLabel].filter(Boolean).join(' ');
  undoBtn.title = i.canUndo ? `${undoText} (${sc('Mod+Z')})` : 'Nothing to undo';
  redoBtn.title = i.canRedo ? `${redoText} (${sc(IS_MAC ? 'Mod+Shift+Z' : 'Mod+Y')})` : 'Nothing to redo';
  undoBtn.setAttribute('aria-label', i.canUndo ? undoText : 'Undo (nothing to undo)');
  redoBtn.setAttribute('aria-label', i.canRedo ? redoText : 'Redo (nothing to redo)');
}

// ================================================================== theme
function storedTheme() {
  try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; }
}
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  return t === 'light' || t === 'dark' ? t : 'system';
}
function resolvedTheme() {
  const t = currentTheme();
  if (t !== 'system') return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function applyTheme(t, { persist = true } = {}) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  if (persist) { try { localStorage.setItem(THEME_KEY, t === 'light' || t === 'dark' ? t : 'system'); } catch {} }
  bus.emit('theme:changed', { theme: currentTheme(), resolved: resolvedTheme() });
  requestRender();
}

// ================================================================== sidebar
const sidebarNarrow = () => matchMedia(NARROW_SIDEBAR).matches;
let sideBtn = null;
function sidebarVisible() {
  return sidebarNarrow() ? document.body.classList.contains('sidebar-open') : !document.body.classList.contains('mb-sidebar-hidden');
}
function toggleSidebar(force) {
  const body = document.body;
  if (sidebarNarrow()) {
    body.classList.toggle('sidebar-open', force ?? !body.classList.contains('sidebar-open'));
  } else {
    const hide = force == null ? !body.classList.contains('mb-sidebar-hidden') : !force;
    body.classList.toggle('mb-sidebar-hidden', hide);
    try { localStorage.setItem(SIDEBAR_KEY, hide ? '1' : '0'); } catch {}
    window.dispatchEvent(new Event('resize')); // let the viewport re-measure the stage
  }
  syncSidebarButton();
  bus.emit('layout:changed', { sidebar: sidebarVisible() });
}
function syncSidebarButton() {
  if (!sideBtn) return;
  const on = sidebarVisible();
  sideBtn.setAttribute('aria-pressed', String(on));
  sideBtn.title = `${on ? 'Hide' : 'Show'} panels (${formatKeys('Mod+\\')})`;
}

// ================================================================== help dialogs
function kbdChips(list) {
  const out = [];
  list.forEach((s, i) => {
    if (i) out.push(h('span', { class: 'mb-sc-or' }, 'or'));
    out.push(h('kbd', { class: 'kbd' }, s));
  });
  return out;
}

function shortcutSections() {
  const sections = [];
  const toolRows = [...tools.values()].filter((t) => t.shortcut)
    .sort((a, b) => (['select', 'draw', 'shape', 'fill', 'misc'].indexOf(a.group) - ['select', 'draw', 'shape', 'fill', 'misc'].indexOf(b.group)) || (a.order ?? 100) - (b.order ?? 100))
    .map((t) => ({ label: t.label || t.id, keys: shortcutList(t.shortcut).map(formatKeys) }));
  if (toolRows.length) sections.push({ title: 'Tools', rows: toolRows });

  const seen = new Set();
  const rowFor = (def, labelOverride) => ({
    label: labelOverride || def.baseLabel || String(safe(() => def.label, def.id) ?? def.id),
    keys: shortcutList(def.shortcut).map(formatKeys),
  });
  for (const name of visibleMenus()) {
    const rows = [];
    const walk = (entries, prefix) => {
      for (const e of entries) {
        if (e.type === 'sub') walk(e.entries, e.label);
        else if (e.type === 'cmd') {
          const def = commands.get(e.id);
          if (!def?.shortcut || seen.has(e.id)) continue;
          seen.add(e.id);
          const base = e.label || def.baseLabel || String(safe(() => def.label, def.id));
          rows.push(rowFor(def, prefix && !base.toLowerCase().includes(prefix.toLowerCase()) ? `${prefix}: ${base}` : base));
        }
      }
    };
    walk(menuModel(name), null);
    if (rows.length) sections.push({ title: menuLabel(name), rows });
  }
  const other = [...commands.values()].filter((d) => d.shortcut && !seen.has(d.id)).map((d) => rowFor(d))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (other.length) sections.push({ title: 'More', rows: other });

  const alt = IS_MAC ? '⌥' : 'Alt';
  sections.push({
    title: 'Mouse & touch',
    rows: [
      { label: 'Paint with the secondary color', keys: ['Right-click'] },
      { label: 'Pan the canvas', keys: ['Space + drag', 'Two fingers'] },
      { label: 'Zoom', keys: ['Wheel', 'Pinch'] },
      { label: 'Pick a color (while held)', keys: [`${alt} (hold)`] },
      { label: 'Deselect / cancel', keys: ['Esc'] },
    ],
  });
  return sections;
}

function openShortcutsHelp() {
  const sections = shortcutSections();
  const input = h('input', {
    class: 'input mb-sc-search', type: 'search', placeholder: 'Search shortcuts…', 'aria-label': 'Search shortcuts', autofocus: true,
    autocomplete: 'off', spellcheck: 'false',
  });
  const list = h('div', { class: 'mb-sc-list' });
  const count = h('div', { class: 'mb-sc-count', role: 'status', 'aria-live': 'polite' });
  const render = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    list.replaceChildren();
    let n = 0;
    for (const s of sections) {
      const rows = s.rows.filter((r) => {
        const hay = `${r.label} ${s.title} ${r.keys.join(' ')}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
      if (!rows.length) continue;
      n += rows.length;
      list.append(h('section', { class: 'mb-sc-sec' },
        h('h3', { class: 'mb-sc-h' }, s.title),
        rows.map((r) => h('div', { class: 'mb-sc-row' }, h('span', { class: 'mb-sc-label' }, r.label), h('span', { class: 'mb-sc-keys' }, kbdChips(r.keys))))));
    }
    if (!n) list.append(h('div', { class: 'empty' }, `No shortcuts match “${input.value.trim()}”`));
    count.textContent = words.length ? `${n} match${n === 1 ? '' : 'es'}` : '';
  };
  input.addEventListener('input', render);
  render();
  openDialog({
    title: 'Keyboard shortcuts', width: '720px', className: 'mb-sc-dlg', buttons: [],
    content: h('div', { class: 'mb-sc' },
      h('div', { class: 'mb-sc-top' }, input, count),
      list,
      h('p', { class: 'mb-sc-foot small muted' }, 'Press ', h('kbd', { class: 'kbd' }, '?'), ' any time to open this list, or ',
        h('kbd', { class: 'kbd' }, formatShortcut('Mod+K')), ' to search every command.')),
  });
}

function openAbout() {
  const alt = IS_MAC ? '⌥ Option' : 'Alt';
  const tip = (icon, ...text) => h('li', {}, h('span', { class: 'mb-tip-ico', html: icon }), h('span', {}, ...text));
  const k = (s) => h('kbd', { class: 'kbd' }, s);
  openDialog({
    title: 'About Gridloom', width: '460px', className: 'mb-about-dlg',
    content: h('div', { class: 'mb-about' },
      h('div', { class: 'mb-about-hero' },
        h('span', { class: 'mb-about-logo', html: logo(44) }),
        h('div', {}, h('div', { class: 'mb-about-name' }, 'Gridloom'), h('div', { class: 'mb-about-tag' }, 'Pixel art & grid design studio'))),
      h('p', { class: 'dlg-text' },
        'Draw sprites, tiles, patterns and bead or cross-stitch charts on a cell grid. Work in layers and animation frames, build palettes, then export PNG, GIF, SVG or sprite sheets.'),
      h('h3', { class: 'mb-about-h' }, 'Quick start'),
      h('ul', { class: 'mb-about-tips' },
        tip(IC.mouse, 'Left-click paints the primary color; ', h('b', {}, 'right-click'), ' paints the secondary.'),
        tip(IC.hand, 'Hold ', k('Space'), ' and drag to pan. Scroll the wheel or pinch to zoom.'),
        tip(IC.drop, 'Hold ', k(alt), ' while drawing to pick a color with the eyedropper.'),
        tip(IC.keyboard, 'Press ', k('?'), ' for every shortcut, or ', k(formatShortcut('Mod+K')), ' to search all commands.'),
        tip(IC.shield, 'Your files stay in your browser — nothing is uploaded.')),
      h('p', { class: 'dlg-text small mb-about-license' },
        'Free software under the GNU AGPL-3.0. Source: ',
        h('a', { href: 'https://github.com/twilighty-abhi/gridloom', target: '_blank', rel: 'noopener' }, 'github.com/twilighty-abhi/gridloom'),
        '. UI built with the Liquid Glass kit (MIT).')),
    buttons: [
      { label: 'Keyboard shortcuts', onClick: () => { setTimeout(() => runCommand('help.shortcuts'), 0); } },
      { label: 'Start drawing', primary: true },
    ],
  });
}

// ================================================================== commands
function registerAll() {
  registerCommand({
    id: 'edit.undo', baseLabel: 'Undo', shortcut: 'Mod+Z', icon: ICONS.undo, keywords: 'history revert step back',
    get label() { const l = history.info().undoLabel; return l ? `Undo ${l}` : 'Undo'; },
    enabled: () => history.canUndo(),
    run: () => { history.undo(); },
  });
  registerCommand({
    id: 'edit.redo', baseLabel: 'Redo', shortcut: ['Mod+Shift+Z', 'Mod+Y'], icon: ICONS.redo, keywords: 'history repeat step forward',
    get label() { const l = history.info().redoLabel; return l ? `Redo ${l}` : 'Redo'; },
    enabled: () => history.canRedo(),
    run: () => { history.redo(); },
  });
  addMenuItem('edit', { command: 'edit.undo', group: 'history', order: 0 });
  addMenuItem('edit', { command: 'edit.redo', group: 'history', order: 1 });

  registerCommand({
    id: 'app.commandPalette', label: 'Command palette…', shortcut: ['Mod+K', 'Mod+Shift+P'], icon: IC.palette,
    keywords: 'search find run action go to', hidden: true,
    run: () => (isCommandPaletteOpen() ? closeCommandPalette() : openCommandPalette()),
  });
  addMenuItem('help', { command: 'app.commandPalette', group: 'find', order: 0 });

  registerCommand({
    id: 'help.shortcuts', label: 'Keyboard shortcuts', shortcut: '?', icon: IC.keyboard, keywords: 'keys hotkeys cheatsheet bindings help',
    run: openShortcutsHelp,
  });
  addMenuItem('help', { command: 'help.shortcuts', group: 'find', order: 1 });

  registerCommand({
    id: 'help.about', label: 'About Gridloom', icon: IC.info, keywords: 'info version tips quick start help',
    run: openAbout,
  });
  addMenuItem('help', { command: 'help.about', group: 'about', order: 100 });

  registerCommand({
    id: 'app.focusMenubar', label: 'Focus menu bar', shortcut: 'F10', hidden: true,
    run: () => {
      if (matchMedia(NARROW_MENU).matches) { openDrawer({ kb: true }); return; }
      const first = [...topBtns.values()].find((b) => !b.hidden);
      if (first) { setRoving(first); first.focus(); }
    },
  });

  registerCommand({
    id: 'view.toggleSidebar', label: 'Show panels', shortcut: 'Mod+\\', icon: IC.panels, keywords: 'sidebar panels drawer layers color palette hide ui',
    checked: sidebarVisible,
    run: () => toggleSidebar(),
  });
  addMenuItem('view', { command: 'view.toggleSidebar', group: 'ui', order: 900 });

  const themes = [['light', 'Light', IC.sun], ['dark', 'Dark', IC.moon], ['system', 'Match system', IC.monitor]];
  themes.forEach(([t, label, icon], i) => {
    registerCommand({
      id: `view.theme.${t}`, label, icon, keywords: `theme appearance color scheme mode ${t}`,
      checked: () => currentTheme() === t,
      run: () => applyTheme(t),
    });
    addMenuItem('view', { command: `view.theme.${t}`, group: 'ui', order: 910 + i, submenu: 'Theme' });
  });
}

// ================================================================== build
let burgerBtn = null;
function build() {
  bar = document.getElementById('menubar');
  if (!bar) return false;
  bar.replaceChildren();
  bar.setAttribute('aria-label', 'Application');

  burgerBtn = h('button', {
    class: 'icon-btn mb-burger', type: 'button', 'aria-label': 'Open menu', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    title: 'Menu', html: IC.burger, on: { click: (e) => (drawer ? closeDrawer() : openDrawer({ kb: e.detail === 0 })) },
  });
  const brand = h('div', { class: 'mb-brand', html: logo(20), title: 'Gridloom Studio' }, h('span', { class: 'mb-wordmark' }, 'Gridloom'));
  brand.addEventListener('click', () => runCommand('help.about'));

  docText = h('span', { class: 'mb-docname-text' });
  docBtn = h('button', { class: 'mb-docname', type: 'button', on: { click: renameFlow } },
    docText, h('span', { class: 'mb-dirty', 'aria-hidden': 'true' }));

  menusWrap = h('div', { class: 'mb-menus', role: 'menubar', 'aria-label': 'Menus' });

  undoBtn = h('button', { class: 'icon-btn mb-undo', type: 'button', html: ICONS.undo, on: { click: () => runCommand('edit.undo') } });
  redoBtn = h('button', { class: 'icon-btn mb-redo', type: 'button', html: ICONS.redo, on: { click: () => runCommand('edit.redo') } });
  const paletteBtn = h('button', {
    class: 'mb-search', type: 'button', 'aria-label': 'Search commands', title: `Search commands (${formatShortcut('Mod+K')})`,
    on: { click: () => openCommandPalette() },
  },
  h('span', { class: 'mb-search-ico', html: IC.search }),
  h('span', { class: 'mb-search-text' }, 'Search'),
  h('kbd', { class: 'kbd mb-search-kbd' }, formatShortcut('Mod+K')));

  sideBtn = h('button', {
    class: 'sidebar-toggle icon-btn', type: 'button', 'aria-label': 'Toggle panels', 'aria-controls': 'sidebar', 'aria-pressed': 'false',
    title: 'Show panels', html: IC.panels, on: { click: () => toggleSidebar() },
  });

  bar.append(
    burgerBtn, brand, h('span', { class: 'mb-divider', 'aria-hidden': 'true' }), docBtn,
    h('span', { class: 'mb-divider', 'aria-hidden': 'true' }), menusWrap,
    h('span', { class: 'mb-spacer' }),
    h('div', { class: 'mb-actions' }, undoBtn, redoBtn, paletteBtn, sideBtn,
      // Claude artifact host: Share / Comment / people buttons (render nothing when not offered)
      document.createElement('claude-share')),
  );
  return true;
}

let topQueued = false;
function queueTopRender() {
  if (topQueued) return;
  topQueued = true;
  queueMicrotask(() => { topQueued = false; renderTopMenus(); });
}

export function init() {
  installModality();
  applyTheme(storedTheme(), { persist: false });
  try { if (localStorage.getItem(SIDEBAR_KEY) === '1') document.body.classList.add('mb-sidebar-hidden'); } catch {}
  registerAll();
  if (!build()) return;
  renderTopMenus();
  updateDocName();
  updateHistoryButtons();
  syncSidebarButton();

  bus.on('app:ready', () => {
    if (!commands.has('file.rename')) {
      registerCommand({ id: 'file.rename', label: 'Rename document…', keywords: 'title name document file', run: renameFlow });
    }
    renderTopMenus();
    updateDocName();
    updateHistoryButtons();
  });
  bus.on('registry:changed', (p) => { if (!p || p.kind === 'menu' || p.kind === 'command') queueTopRender(); });
  for (const evt of ['dirty:changed', 'doc:changed', 'doc:new']) bus.on(evt, updateDocName);
  bus.on('history:changed', updateHistoryButtons);
  bus.on('doc:new', updateHistoryButtons);

  // keep the phone panels toggle in sync, whoever opens/closes the drawer
  new MutationObserver(syncSidebarButton).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // tapping the canvas closes the panels drawer (and does not paint)
  document.getElementById('stage')?.addEventListener('pointerdown', (e) => {
    if (document.body.classList.contains('sidebar-open') && sidebarNarrow()) {
      document.body.classList.remove('sidebar-open');
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  const darkMq = matchMedia('(prefers-color-scheme: dark)');
  darkMq.addEventListener?.('change', () => { if (currentTheme() === 'system') applyTheme('system', { persist: false }); });
  window.addEventListener('resize', () => {
    syncSidebarButton();
    closeMenu();
    if (drawer && !matchMedia(NARROW_MENU).matches) closeDrawer({ restore: false });
  });
  window.addEventListener('blur', () => closeMenu());
}
