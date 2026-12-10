// Command palette: fuzzy search over every command and tool. Opened by `app.commandPalette`
// (registered by the menubar) or programmatically via openCommandPalette(query?).
import {
  state, bus, h, svgIcon, commands, tools, menus, MENU_ORDER, MENU_LABELS, runCommand, setTool,
} from '../core/index.js';
import { formatKeys } from './shortcuts.js';

const RECENT_KEY = 'gridloom:cpal:recent';
const RECENT_MAX = 5;
const LIST_MAX = 120;
const TOOL_GROUPS = ['select', 'draw', 'shape', 'fill', 'misc'];
const SEARCH_ICON = svgIcon('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>', { size: 18 });

let ui = null; // { back, box, input, list, status, entries, rows, active, prevFocus }
let uidSeq = 0;

// ------------------------------------------------------------------ menu model (shared with the menubar)
const num = (v) => (Number.isFinite(v) ? v : 100);
function byOrder(a, b) { return a.order - b.order || a.i - b.i; }
/** Group items by `group`; groups sorted by their minimum order (then first appearance). */
function groupSorted(items) {
  const groups = new Map();
  for (const it of items) {
    const key = it.group ?? 'main';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { min: Infinity, first: it.i, items: [] }));
    g.min = Math.min(g.min, it.order);
    g.items.push(it);
  }
  return [...groups.values()].sort((a, b) => a.min - b.min || a.first - b.first).map((g) => g.items.sort(byOrder));
}
/**
 * Visual layout of a top-level menu, built from the registry at call time:
 * [{type:'sep'} | {type:'cmd', id, arg, label} | {type:'sub', label, entries:[...]}]
 * Items of unregistered commands are skipped; duplicates are dropped.
 */
export function menuModel(name) {
  const items = [];
  const seen = new Set();
  (menus[name] || []).forEach((it, i) => {
    if (!it || !commands.has(it.command)) return;
    const k = `${it.command}|${it.submenu || ''}|${String(it.arg ?? '')}`;
    if (seen.has(k)) return;
    seen.add(k);
    items.push({ ...it, i, order: num(it.order) });
  });
  // a submenu lives in the group of its first item
  const subGroup = new Map();
  for (const it of items) if (it.submenu && !subGroup.has(it.submenu)) subGroup.set(it.submenu, it.group);
  for (const it of items) if (it.submenu) it.group = subGroup.get(it.submenu);

  const out = [];
  for (const g of groupSorted(items)) {
    const entries = [];
    const subs = new Map();
    for (const it of g) {
      if (it.submenu) {
        let sub = subs.get(it.submenu);
        if (!sub) { sub = { type: 'sub', label: it.submenu, order: it.order, i: it.i, items: [] }; subs.set(it.submenu, sub); entries.push(sub); }
        sub.order = Math.min(sub.order, it.order);
        sub.items.push(it);
      } else entries.push({ type: 'cmd', id: it.command, arg: it.arg, label: it.label, order: it.order, i: it.i });
    }
    entries.sort(byOrder);
    for (const sub of subs.values()) {
      sub.entries = [];
      for (const sg of groupSorted(sub.items)) {
        if (sub.entries.length) sub.entries.push({ type: 'sep' });
        for (const it of sg) sub.entries.push({ type: 'cmd', id: it.command, arg: it.arg, label: it.label });
      }
    }
    if (out.length && entries.length) out.push({ type: 'sep' });
    out.push(...entries);
  }
  return out;
}
export const menuHasItems = (name) => (menus[name] || []).some((it) => it && commands.has(it.command));
export function visibleMenus() {
  const extra = Object.keys(menus).filter((m) => !MENU_ORDER.includes(m));
  return [...MENU_ORDER, ...extra].filter(menuHasItems);
}
export const menuLabel = (m) => MENU_LABELS[m] || m.charAt(0).toUpperCase() + m.slice(1);
/** Command ids of a menu in on-screen order (submenus flattened). */
function menuIds(name) {
  const ids = [];
  const walk = (entries) => { for (const e of entries) { if (e.type === 'cmd') ids.push(e.id); else if (e.type === 'sub') walk(e.entries); } };
  walk(menuModel(name));
  return ids;
}

// ------------------------------------------------------------------ recent
function readRecent() {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; }
  catch { return []; }
}
function pushRecent(key) {
  const list = [key, ...readRecent().filter((k) => k !== key)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
}

// ------------------------------------------------------------------ entries
const safe = (fn, fallback) => { try { return fn(); } catch (err) { console.error(err); return fallback; } };

function menuLocations() {
  const where = new Map();
  MENU_ORDER.forEach((m, mi) => {
    for (const it of menus[m] || []) {
      if (!where.has(it.command)) where.set(it.command, { menu: m, mi, submenu: it.submenu || null });
    }
  });
  for (const m of Object.keys(menus)) {
    if (MENU_ORDER.includes(m)) continue;
    for (const it of menus[m] || []) if (!where.has(it.command)) where.set(it.command, { menu: m, mi: 99, submenu: it.submenu || null });
  }
  return where;
}

function collectEntries() {
  const where = menuLocations();
  const out = [];
  for (const def of commands.values()) {
    if (!def || def.hidden) continue;
    const loc = where.get(def.id);
    const name = String(safe(() => def.label, def.id) ?? def.id);
    const sub = loc?.submenu;
    const label = sub && !name.toLowerCase().includes(sub.toLowerCase()) ? `${sub}: ${name}` : name;
    const mLabel = loc ? menuLabel(loc.menu) : '';
    out.push({
      key: 'cmd:' + def.id, kind: 'cmd', id: def.id, name, label,
      context: loc ? (sub ? `${mLabel} › ${sub}` : mLabel) : '',
      keywords: [def.keywords, def.id.replace(/[._-]+/g, ' ')].filter(Boolean).join(' '),
      shortcut: def.shortcut, icon: def.icon || null,
      enabled: () => safe(() => !def.enabled || !!def.enabled(), false),
      checked: typeof def.checked === 'function' ? () => safe(() => !!def.checked(), false) : null,
      run: () => runCommand(def.id),
    });
  }
  for (const t of tools.values()) {
    const name = String(t.label || t.id);
    out.push({
      key: 'tool:' + t.id, kind: 'tool', id: t.id, name, label: `Tool: ${name}`,
      context: 'Tools',
      toolRank: TOOL_GROUPS.indexOf(t.group) * 1000 + (t.order ?? 100),
      keywords: `tool ${t.group || ''} ${t.id}`, shortcut: t.shortcut, icon: t.icon || null,
      enabled: () => true, checked: () => state.tool === t.id,
      run: () => setTool(t.id),
    });
  }
  return out;
}

// ------------------------------------------------------------------ fuzzy matching
const CONSEC = 9, GAP = 1; // contiguous runs beat scattered word-start hits
function charBonus(raw, j) {
  if (j === 0) return 11;
  const p = raw[j - 1], c = raw[j];
  if (!/[a-z0-9]/i.test(p)) return 8;                                       // word start
  if (/[a-z]/.test(p) && /[A-Z]/.test(c)) return 6;                         // camelCase hump
  if (/[a-z]/i.test(p) !== /[a-z]/i.test(c)) return 3;                      // letter/digit boundary
  return 0;
}

/** Best subsequence alignment of q (lowercase) in text. -> { score, idx[] } | null */
export function fuzzy(q, text) {
  const raw = String(text || ''), t = raw.toLowerCase();
  const n = t.length, m = q.length;
  if (!m) return { score: 0, idx: [] };
  if (m > n) return null;
  for (let j = 0, p = 0; ; j++) { if (p === m) break; if (j === n) return null; if (t[j] === q[p]) p++; }
  const NEG = -1e9;
  const S = new Float64Array(m * n).fill(NEG);
  const B = new Int32Array(m * n).fill(-1);
  for (let i = 0; i < m; i++) {
    let bestPrev = NEG, bestPrevJ = -1;
    for (let j = i; j < n; j++) {
      if (i > 0 && j >= 2) { const v = S[(i - 1) * n + j - 2]; if (v > bestPrev) { bestPrev = v; bestPrevJ = j - 2; } }
      if (t[j] !== q[i]) continue;
      const bonus = 1 + charBonus(raw, j);
      if (i === 0) { S[j] = bonus - Math.min(j, 12) * 0.2; continue; }
      const cons = S[(i - 1) * n + j - 1];
      const a = cons > NEG / 2 ? cons + bonus + CONSEC : NEG;
      const b = bestPrev > NEG / 2 ? bestPrev + bonus - GAP : NEG;
      if (a <= NEG / 2 && b <= NEG / 2) continue;
      if (a >= b) { S[i * n + j] = a; B[i * n + j] = j - 1; } else { S[i * n + j] = b; B[i * n + j] = bestPrevJ; }
    }
  }
  let best = NEG, bj = -1;
  for (let j = m - 1; j < n; j++) { const v = S[(m - 1) * n + j]; if (v > best) { best = v; bj = j; } }
  if (bj < 0) return null;
  const idx = new Array(m);
  for (let i = m - 1, j = bj; i >= 0; i--) { idx[i] = j; j = B[i * n + j]; }
  return { score: best, idx };
}

/** Fragmentation of a fuzzy hit: number of runs, and runs (after the first) starting mid-word. */
function quality(raw, idx) {
  let runs = 1, mid = 0;
  for (let k = 1; k < idx.length; k++) {
    if (idx[k] !== idx[k - 1] + 1) { runs++; if (charBonus(raw, idx[k]) < 6) mid++; }
  }
  return { runs, mid };
}
/** Keywords / menu path match literally (contiguous); a word-start occurrence scores higher. */
function literal(w, text) {
  const t = text.toLowerCase();
  let j = t.indexOf(w);
  if (j < 0) return null;
  for (; j >= 0; j = t.indexOf(w, j + 1)) if (j === 0 || !/[a-z0-9]/.test(t[j - 1])) return 4 + w.length * 2;
  return 1 + w.length;
}

function scoreEntry(e, words, full, recent) {
  let total = 0;
  const hl = new Set();
  for (const w of words) {
    let a = fuzzy(w, e.label);
    if (a) {
      const qa = quality(e.label, a.idx);
      // reject letter soup: too many fragments, or fragments starting in the middle of words
      if (qa.mid > 1 || (qa.mid === 1 && qa.runs > 2) || qa.runs > 1 + Math.floor(w.length / 2) || (w.length >= 3 && a.score / w.length < 0.9)) a = null;
    }
    let best = a ? a.score + 2 : -Infinity, fromLabel = !!a;
    const b = e.context ? literal(w, e.context) : null;
    if (b != null && b * 0.8 > best) { best = b * 0.8; fromLabel = false; }
    const c = e.keywords ? literal(w, e.keywords) : null;
    if (c != null && c * 0.7 > best) { best = c * 0.7; fromLabel = false; }
    if (best === -Infinity) return null;
    total += best;
    if (fromLabel) for (const i of a.idx) hl.add(i);
  }
  const name = e.name.toLowerCase(), label = e.label.toLowerCase();
  if (name.startsWith(full) || label.startsWith(full)) total += 14;
  else if (label.includes(full)) total += 7;
  total -= e.label.length * 0.04;
  if (recent.includes(e.key)) total += 2;
  if (!e.enabledNow) total -= 3;
  return { score: total, hl };
}

// ------------------------------------------------------------------ rendering
function highlighted(label, hl) {
  if (!hl || !hl.size) return label;
  const parts = [];
  let buf = '', inMark = false;
  const flush = () => { if (!buf) return; parts.push(inMark ? h('mark', { class: 'cpal-hl' }, buf) : buf); buf = ''; };
  for (let i = 0; i < label.length; i++) {
    const on = hl.has(i);
    if (on !== inMark) { flush(); inMark = on; }
    buf += label[i];
  }
  flush();
  return parts;
}

function shortcutChips(sc) {
  const list = (Array.isArray(sc) ? sc : sc ? [sc] : []).slice(0, 2);
  return list.map((s) => h('kbd', { class: 'kbd cpal-kbd' }, formatKeys(s)));
}

function rowFor(e, hl) {
  const enabled = e.enabledNow;
  const checked = e.checked ? e.checked() : false;
  const el = h('div', {
    class: ['cpal-item', !enabled && 'is-disabled'], role: 'option', id: `cpal-opt-${++uidSeq}`,
    'aria-selected': 'false', 'aria-disabled': enabled ? null : 'true',
  },
  h('span', { class: 'cpal-ico', 'aria-hidden': 'true', html: e.icon || null }),
  h('span', { class: 'cpal-main' },
    h('span', { class: 'cpal-label' }, highlighted(e.label, hl)),
    e.context && e.kind === 'cmd' ? h('span', { class: 'cpal-ctx' }, e.context) : null),
  h('span', { class: 'cpal-side' },
    checked ? h('span', { class: 'cpal-on', title: e.kind === 'tool' ? 'Active tool' : 'On' }, e.kind === 'tool' ? 'Active' : '✓ On') : null,
    shortcutChips(e.shortcut)));
  el._entry = e;
  return el;
}

function render() {
  const { input, list } = ui;
  const q = input.value.trim().toLowerCase();
  const recent = readRecent();
  for (const e of ui.entries) e.enabledNow = e.enabled();
  list.replaceChildren();
  ui.rows = [];
  const add = (e, hl) => { const r = rowFor(e, hl); ui.rows.push(r); list.append(r); };
  const section = (title) => list.append(h('div', { class: 'cpal-sec', role: 'presentation' }, title));

  if (!q) {
    const byKey = new Map(ui.entries.map((e) => [e.key, e]));
    const rec = recent.map((k) => byKey.get(k)).filter(Boolean);
    if (rec.length) { section('Recent'); rec.forEach((e) => add(e)); }
    // browse mode: every menu in on-screen order, then tools, then commands that live in no menu
    const cmdById = new Map(ui.entries.filter((e) => e.kind === 'cmd').map((e) => [e.id, e]));
    const used = new Set();
    for (const m of visibleMenus()) {
      const list = menuIds(m).filter((id) => cmdById.has(id) && !used.has(id));
      if (!list.length) continue;
      section(menuLabel(m));
      for (const id of list) { used.add(id); add(cmdById.get(id)); }
    }
    const toolList = ui.entries.filter((e) => e.kind === 'tool').sort((a, b) => a.toolRank - b.toolRank);
    if (toolList.length) { section('Tools'); toolList.forEach((e) => add(e)); }
    const other = [...cmdById.values()].filter((e) => !used.has(e.id)).sort((a, b) => a.label.localeCompare(b.label));
    if (other.length) { section('Other'); other.forEach((e) => add(e)); }
  } else {
    const words = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const e of ui.entries) {
      const s = scoreEntry(e, words, q, recent);
      if (s) scored.push({ e, ...s });
    }
    scored.sort((a, b) => b.score - a.score || a.e.label.localeCompare(b.e.label));
    scored.slice(0, LIST_MAX).forEach((s) => add(s.e, s.hl));
  }

  if (!ui.rows.length) {
    list.append(h('div', { class: 'cpal-empty' }, q ? `No commands match “${input.value.trim()}”` : 'No commands available yet'));
  }
  ui.status.textContent = ui.rows.length ? `${ui.rows.length} result${ui.rows.length === 1 ? '' : 's'}` : 'No results';
  ui.list.scrollTop = 0;
  ui.active = -1;
  setActive(ui.rows.findIndex((r) => r._entry.enabledNow));
}

function setActive(i) {
  if (!ui) return;
  const prev = ui.rows[ui.active];
  if (prev) { prev.classList.remove('is-active'); prev.setAttribute('aria-selected', 'false'); }
  ui.active = i;
  const row = ui.rows[i];
  if (!row) { ui.input.removeAttribute('aria-activedescendant'); return; }
  row.classList.add('is-active');
  row.setAttribute('aria-selected', 'true');
  ui.input.setAttribute('aria-activedescendant', row.id);
  row.scrollIntoView({ block: 'nearest' });
}

function move(dir, step = 1) {
  const rows = ui.rows;
  if (!rows.length) return;
  const enabled = rows.map((r, i) => (r._entry.enabledNow ? i : -1)).filter((i) => i >= 0);
  if (!enabled.length) return;
  const pos = enabled.indexOf(ui.active);
  let next;
  if (pos < 0) next = dir > 0 ? 0 : enabled.length - 1;
  else if (step > 1) next = Math.max(0, Math.min(enabled.length - 1, pos + dir * step));
  else next = (pos + dir + enabled.length) % enabled.length;
  setActive(enabled[next]);
}

function runRow(row) {
  const e = row?._entry;
  if (!e) return;
  if (!e.enabled()) { row.classList.add('cpal-nope'); setTimeout(() => row.classList.remove('cpal-nope'), 300); return; }
  pushRecent(e.key);
  closeCommandPalette();
  e.run();
}

function onInputKey(e) {
  const mod = e.metaKey || e.ctrlKey;
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); move(1); break;
    case 'ArrowUp': e.preventDefault(); move(-1); break;
    case 'PageDown': e.preventDefault(); move(1, 8); break;
    case 'PageUp': e.preventDefault(); move(-1, 8); break;
    case 'Tab': e.preventDefault(); move(e.shiftKey ? -1 : 1); break;
    case 'Home': case 'End':
      if (mod) { e.preventDefault(); move(e.key === 'Home' ? -1 : 1, 1e6); }
      break;
    case 'Enter': e.preventDefault(); runRow(ui.rows[ui.active]); break;
    case 'Escape': e.preventDefault(); e.stopPropagation(); closeCommandPalette(); break;
    default:
      if (mod && !e.altKey && (e.key.toLowerCase() === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p'))) {
        e.preventDefault(); closeCommandPalette();
      }
  }
}

// ------------------------------------------------------------------ public API
export const isCommandPaletteOpen = () => !!ui;

export function closeCommandPalette({ restoreFocus = true } = {}) {
  if (!ui) return;
  const { back, prevFocus } = ui;
  ui = null;
  back.remove();
  if (restoreFocus && prevFocus?.isConnected && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch {} }
}

export function openCommandPalette(query = '') {
  if (ui) { ui.input.value = query || ui.input.value; render(); ui.input.focus(); ui.input.select(); return; }
  const listId = `cpal-list-${++uidSeq}`;
  const input = h('input', {
    class: 'cpal-input', type: 'text', placeholder: 'Search commands and tools…', value: query,
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': listId, 'aria-autocomplete': 'list',
    'aria-label': 'Search commands', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go',
  });
  const list = h('div', { class: 'cpal-list', id: listId, role: 'listbox', 'aria-label': 'Commands' });
  const status = h('div', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const foot = h('div', { class: 'cpal-foot', 'aria-hidden': 'true' },
    h('span', {}, h('kbd', { class: 'kbd' }, '↑'), h('kbd', { class: 'kbd' }, '↓'), ' navigate'),
    h('span', {}, h('kbd', { class: 'kbd' }, '↵'), ' run'),
    h('span', {}, h('kbd', { class: 'kbd' }, 'esc'), ' close'),
    h('span', { class: 'cpal-foot-hint' }, 'Tip: type ', h('b', {}, 'tool'), ' to switch tools'));
  const box = h('div', { class: 'cpal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' },
    h('div', { class: 'cpal-head' }, h('span', { class: 'cpal-search-ico', html: SEARCH_ICON }), input,
      h('button', { class: 'cpal-esc kbd', type: 'button', 'aria-label': 'Close command palette', on: { click: () => closeCommandPalette() } }, 'esc')),
    list, foot, status);
  const back = h('div', { class: 'cpal-backdrop' }, box);

  back.addEventListener('pointerdown', (e) => { if (e.target === back) { e.preventDefault(); closeCommandPalette(); } });
  input.addEventListener('input', () => render());
  input.addEventListener('keydown', onInputKey);
  // keep focus in the input when clicking rows
  list.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
  list.addEventListener('pointermove', (e) => {
    const row = e.target.closest?.('.cpal-item');
    if (!row || !ui) return;
    const i = ui.rows.indexOf(row);
    if (i >= 0 && i !== ui.active && row._entry.enabledNow) setActive(i);
  });
  list.addEventListener('click', (e) => { const row = e.target.closest?.('.cpal-item'); if (row) runRow(row); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCommandPalette(); } });

  ui = { back, box, input, list, status, entries: collectEntries(), rows: [], active: -1, prevFocus: document.activeElement };
  document.body.append(back);
  render();
  input.focus();
  if (query) input.select();
}

export function init() {
  bus.on('doc:new', () => { if (ui) { ui.entries = collectEntries(); render(); } });
  bus.on('registry:changed', () => { if (ui) { ui.entries = collectEntries(); render(); } });
  window.addEventListener('resize', () => { if (ui) setActive(ui.active); });
}
