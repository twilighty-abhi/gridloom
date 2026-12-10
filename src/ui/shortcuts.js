// Global keyboard dispatcher — the ONLY window-level keydown handler in the app.
//
// Order for each keydown (when no dialog / menu / palette is open and focus is not in a text field):
//   1. active tool's onKey(e)  -> true = handled
//   2. Alt held alone          -> temporary eyedropper (restored on Alt up / blur)
//   3. command shortcuts, then tool shortcuts (exact modifier match; e.code fallback for Alt/Shift/layouts)
//   4. Escape fallback          -> close the panels drawer, else drop the selection
// Space is never handled here (the viewport owns Space-to-pan).
import {
  state, bus, tools, commands, runCommand, getTool, setTool, setSelection, isTyping, closeContextMenu, IS_MAC, formatShortcut,
} from '../core/index.js';

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'FnLock', 'OS', 'Hyper', 'Super', 'NumLock', 'ScrollLock']);
// Hold-Alt eyedropper for brush & fill tools. Not for shape tools: Alt is their "draw from the centre" modifier.
const TEMP_GROUPS = new Set(['draw', 'fill']);

// ------------------------------------------------------------------ input modality
// Tracks whether the currently focused element got focus from the keyboard. Used to decide whether
// Enter/arrows belong to a focused control (keyboard user) or to the app (mouse user, stray focus).
let lastInput = 'pointer';
let kbFocusEl = null;
let modalityOn = false;
export function installModality() {
  if (modalityOn || typeof window === 'undefined') return;
  modalityOn = true;
  window.addEventListener('keydown', (e) => { if (!MODIFIER_KEYS.has(e.key)) lastInput = 'keyboard'; }, true);
  window.addEventListener('pointerdown', () => { lastInput = 'pointer'; }, true);
  document.addEventListener('focusin', (e) => { kbFocusEl = lastInput === 'keyboard' ? e.target : null; }, true);
}
/** True if `el` is focused and received that focus through the keyboard. */
export function keyboardFocused(el) {
  return !!el && el === kbFocusEl && document.activeElement === el;
}

/** formatShortcut() that also handles the bare '+' key (core returns '' for it). Arrays -> first entry. */
export function formatKeys(sc) {
  const s = Array.isArray(sc) ? sc[0] : sc;
  if (!s) return '';
  if (s.trim() === '+') return '+';
  return formatShortcut(s);
}

// ------------------------------------------------------------------ shortcut parsing / matching
const KEY_ALIASES = {
  esc: 'escape', del: 'delete', return: 'enter', space: ' ', spacebar: ' ', up: 'arrowup', down: 'arrowdown',
  left: 'arrowleft', right: 'arrowright', plus: '+', minus: '-', comma: ',', period: '.', slash: '/', backslash: '\\',
  ins: 'insert', pgup: 'pageup', pgdn: 'pagedown',
};
const CODE_KEYS = {
  BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  IntlBackslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`', NumpadAdd: '+', NumpadSubtract: '-',
  NumpadMultiply: '*', NumpadDivide: '/', NumpadDecimal: '.', NumpadEqual: '=',
};
const normKey = (k) => { const l = String(k).toLowerCase(); return KEY_ALIASES[l] ?? l; };

function codeKey(code) {
  if (!code) return null;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  return CODE_KEYS[code] || null;
}

/** 'Mod+Shift+Z' -> { key:'z', ctrl, meta, alt, shift, symbol } (null if malformed). */
export function parseShortcut(str) {
  if (!str || typeof str !== 'string') return null;
  const s = str.trim();
  let key, rest;
  if (s === '+') { key = '+'; rest = ''; }
  else if (s.endsWith('++')) { key = '+'; rest = s.slice(0, -2); }
  else { const i = s.lastIndexOf('+'); key = i < 0 ? s : s.slice(i + 1); rest = i < 0 ? '' : s.slice(0, i); }
  if (!key) return null;
  const spec = { ctrl: false, meta: false, alt: false, shift: false };
  for (const m of rest.split('+').filter(Boolean)) {
    const t = m.toLowerCase();
    if (t === 'mod' || t === 'cmdorctrl') { if (IS_MAC) spec.meta = true; else spec.ctrl = true; }
    else if (t === 'ctrl' || t === 'control') spec.ctrl = true;
    else if (t === 'cmd' || t === 'meta' || t === 'command' || t === 'super') spec.meta = true;
    else if (t === 'shift') spec.shift = true;
    else if (t === 'alt' || t === 'option' || t === 'opt') spec.alt = true;
    else return null;
  }
  spec.key = normKey(key);
  spec.symbol = spec.key.length === 1 && !/[a-z0-9]/.test(spec.key);
  return spec;
}

const specCache = new WeakMap();
function specsOf(def) {
  const src = def.shortcut;
  let c = specCache.get(def);
  if (!c || c.src !== src) {
    const list = (Array.isArray(src) ? src : src ? [src] : []).map(parseShortcut).filter(Boolean);
    c = { src, list };
    specCache.set(def, c);
  }
  return c.list;
}

function eventInfo(e) {
  // AltGr (Ctrl+Alt on Windows) produces characters; don't treat it as modifiers.
  const altGr = !!e.getModifierState?.('AltGraph');
  const k1 = normKey(e.key || '');
  return {
    k1, k2: codeKey(e.code),
    ctrl: altGr ? false : e.ctrlKey, alt: altGr ? false : e.altKey, meta: e.metaKey, shift: e.shiftKey,
    ascii: k1.length > 1 || /^[\x20-\x7e]$/.test(k1),
  };
}

const LOOSE = { '=': ['=', '+'], '-': ['-', '_'] };
/**
 * pass 1: e.key, exact modifiers (Shift ignored for symbol keys like '?' or '+', which imply it)
 * pass 2: e.code fallback when modifiers/layout change e.key (Alt+N on Mac gives '˜'; AZERTY Ctrl+digits)
 * pass 3: Mod+= / Mod+- also accept Shift (Ctrl++ / Ctrl+_ ) and the numpad
 */
function matches(pass, spec, ev) {
  if (spec.ctrl !== ev.ctrl || spec.meta !== ev.meta || spec.alt !== ev.alt) return false;
  if (pass === 1) {
    if (spec.key !== ev.k1) return false;
    return spec.symbol && !spec.shift ? true : spec.shift === ev.shift;
  }
  if (pass === 2) {
    if (!ev.k2 || ev.k2 === ev.k1 || spec.key !== ev.k2) return false;
    if (!(ev.ctrl || ev.meta || ev.alt || ev.shift || !ev.ascii)) return false;
    return spec.shift === ev.shift;
  }
  const alts = LOOSE[spec.key];
  if (!alts || !(spec.ctrl || spec.meta)) return false;
  return alts.includes(ev.k1) || alts.includes(ev.k2);
}

/** Find what a keydown maps to: { kind:'command', def, spec } | { kind:'tool', defs:[...], spec } | null */
function findShortcut(e) {
  const ev = eventInfo(e);
  if (ev.k1 === ' ' || e.code === 'Space') return null;
  for (const pass of [1, 2, 3]) {
    const hits = [];
    for (const def of commands.values()) {
      for (const spec of specsOf(def)) if (matches(pass, spec, ev)) { hits.push({ def, spec }); break; }
    }
    if (hits.length) {
      const enabled = hits.find((x) => safeEnabled(x.def));
      return { kind: 'command', def: (enabled || hits[0]).def, spec: (enabled || hits[0]).spec, enabled: !!enabled };
    }
    const toolHits = [];
    for (const t of tools.values()) {
      for (const spec of specsOf(t)) if (matches(pass, spec, ev)) { toolHits.push(t); break; }
    }
    if (toolHits.length) return { kind: 'tool', defs: toolHits };
  }
  return null;
}

function safeEnabled(def) {
  try { return !def.enabled || !!def.enabled(); } catch (err) { console.error(err); return false; }
}

const REPEAT_ID = /(^|\.)(undo|redo|prev|next|zoom|size|nudge|step|move|brush|scroll|pan|bigger|smaller|increase|decrease|grow|shrink|inc|dec|rotate|offset|shift)/i;
const REPEAT_KEYS = new Set(['[', ']', ',', '.', '=', '-', '+', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'pageup', 'pagedown']);
/** Holding a key: allowed for stepping commands (frames, brush size, zoom, undo), not for toggles/dialogs. */
function allowsRepeat(def, spec) {
  if (def.repeat === true) return true;
  if (def.repeat === false || typeof def.checked === 'function') return false;
  return REPEAT_ID.test(def.id) || REPEAT_KEYS.has(spec.key);
}

// ------------------------------------------------------------------ focus ownership
const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const COMPOSITE_ROLES = '[role=listbox],[role=radiogroup],[role=tablist],[role=menubar],[role=menu],[role=slider],[role=tree],[role=treegrid],[role=grid],[role=spinbutton],[role=toolbar],[role=scrollbar]';
const ACTIVATABLE = 'button,a[href],summary,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab],[role=checkbox],[role=switch],[role=radio],[role=link],[tabindex]';

/** Should this key go to the focused control instead of the app? */
function ownedByFocus(t, e) {
  if (!(t instanceof Element) || t === document.body || t === document.documentElement) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const nav = NAV_KEYS.has(e.key), act = e.key === 'Enter';
  if (!nav && !act) return false;
  const tag = t.tagName, type = (t.getAttribute('type') || '').toLowerCase();
  if (tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    if (type === 'range' || type === 'radio') return nav;
    if (type === 'color' || type === 'button' || type === 'submit' || type === 'reset') return act;
    if (type === 'checkbox') return false;
  }
  if (!keyboardFocused(t)) return false;
  if (nav && t.closest(COMPOSITE_ROLES)) return true;
  return act && t.matches(ACTIVATABLE);
}

function overlayOpen() {
  return !!document.querySelector('.dlg-backdrop, .mb-dropdown, .mb-drawer-backdrop:not(.closing), .cpal-backdrop');
}

// ------------------------------------------------------------------ context menus (core helper has no keys)
function handleContextMenuKeys(e, ctx) {
  const items = [...ctx.querySelectorAll('.menu-item:not(:disabled)')];
  const cur = items.indexOf(document.activeElement);
  let next = -1;
  switch (e.key) {
    case 'ArrowDown': next = cur < 0 ? 0 : (cur + 1) % items.length; break;
    case 'ArrowUp': next = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length; break;
    case 'Home': next = 0; break;
    case 'End': next = items.length - 1; break;
    case 'Enter': case ' ':
      if (cur >= 0) { e.preventDefault(); items[cur].click(); }
      return true;
    case 'Escape': case 'Tab':
      e.preventDefault(); closeContextMenu(); return true;
    default:
      if (MODIFIER_KEYS.has(e.key)) return true;
      closeContextMenu();
      return false; // let the key continue as a normal shortcut
  }
  e.preventDefault();
  items[next]?.focus();
  return true;
}

// ------------------------------------------------------------------ temporary eyedropper (hold Alt)
let tempActive = false;
let tempFrom = null;
let restoreWhenUp = false;
const pointers = new Set();

function altDown(e) {
  e.preventDefault(); // keep the browser from focusing its own menu bar
  if (e.repeat || e.ctrlKey || e.metaKey || e.shiftKey || tempActive) return;
  if (pointers.size) return; // never switch tools in the middle of a stroke
  const cur = getTool();
  if (!cur || state.tool === 'eyedropper' || !tools.has('eyedropper') || !TEMP_GROUPS.has(cur.group)) return;
  tempFrom = cur.id;
  tempActive = true;
  setTool('eyedropper', { temporary: true });
}

function restoreTemp() {
  if (!tempActive) return;
  if (pointers.size) { restoreWhenUp = true; return; }
  tempActive = false; restoreWhenUp = false;
  if (state.tool !== 'eyedropper') return; // user picked another tool meanwhile (or eyedropper returned itself)
  const back = state.prevTool && tools.has(state.prevTool) ? state.prevTool : tempFrom;
  if (back && tools.has(back)) setTool(back);
}

// ------------------------------------------------------------------ dispatcher
function onKeyDown(e) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  const ctx = document.querySelector('.ctx-menu');
  if (ctx && handleContextMenuKeys(e, ctx)) return;
  if (overlayOpen() || isTyping(e)) return;
  if (e.key === ' ' || e.code === 'Space') return; // viewport owns Space
  const target = e.target instanceof Element ? e.target : document.activeElement;
  if (ownedByFocus(target, e)) return;

  // 1. active tool
  const tool = getTool();
  if (tool?.onKey) {
    let handled = false;
    try { handled = tool.onKey(e) === true; } catch (err) { console.error(`[shortcuts] ${tool.id}.onKey failed`, err); }
    if (handled) { e.preventDefault(); e.stopPropagation(); return; }
  }

  // 2. Alt alone -> temporary eyedropper
  if (e.key === 'Alt') { altDown(e); return; }
  if (MODIFIER_KEYS.has(e.key)) return;

  // 3. commands, then tool shortcuts
  const hit = findShortcut(e);
  if (hit?.kind === 'command') {
    e.preventDefault();
    if (!hit.enabled) return;
    if (e.repeat && !allowsRepeat(hit.def, hit.spec)) return;
    runCommand(hit.def.id);
    return;
  }
  if (hit?.kind === 'tool') {
    e.preventDefault();
    if (e.repeat) return;
    const list = hit.defs.slice().sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    const i = list.findIndex((t) => t.id === state.tool);
    const next = list[(i + 1) % list.length]; // several tools on one key: cycle through them
    tempActive = false;
    setTool(next.id);
    return;
  }

  // 4. Escape fallback
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    if (document.body.classList.contains('sidebar-open') && matchMedia('(max-width: 860px)').matches) {
      e.preventDefault();
      document.body.classList.remove('sidebar-open');
      return;
    }
    if (state.selection) {
      e.preventDefault();
      if (commands.has('select.none')) runCommand('select.none'); else setSelection(null);
    }
    return;
  }

  // Never let the browser's own Save / Open dialogs appear inside the studio.
  if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey && (e.code === 'KeyS' || e.code === 'KeyO')) e.preventDefault();
}

function onKeyUp(e) {
  if (e.key === 'Alt') {
    if (!isTyping(e)) e.preventDefault(); // Firefox/Windows focus the menu bar on Alt keyup
    restoreTemp();
  }
}

let installed = false;
export function init() {
  if (installed) return;
  installed = true;
  installModality();
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', (e) => { pointers.add(e.pointerId); }, true);
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (!pointers.size && restoreWhenUp) restoreTemp();
  };
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  // a pointerup released outside the window is never delivered; heal on the next buttonless move
  window.addEventListener('pointermove', (e) => { if (e.buttons === 0 && pointers.has(e.pointerId)) up(e); }, true);
  window.addEventListener('blur', () => { pointers.clear(); restoreTemp(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { pointers.clear(); restoreTemp(); } });
  bus.on('tool:changed', (p) => { if (!p?.temporary && state.tool !== 'eyedropper') { tempActive = false; restoreWhenUp = false; } });
}
