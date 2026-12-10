// Registries for tools, commands and menu items. UIs that list registry contents
// (toolbar, menubar, command palette, shortcut handler) build on 'app:ready' and
// re-render on 'registry:changed'.
import { state } from './state.js';
import { bus, requestRender } from './bus.js';
import { history } from './history.js';

// ---------------- tools ----------------
export const tools = new Map();

/**
 * def = {
 *   id, label, icon (svg markup string, 24x24 viewBox, stroke=currentColor), shortcut ('B'), group, order,
 *   usesBrush: bool  -> options bar shows brush size/shape; viewport draws brush footprint cursor
 *   options: [{ key, label, type: 'range'|'toggle'|'select'|'number'|'color', min, max, step, choices:[{value,label}], default }],
 *   cursor: css cursor for the stage (default 'crosshair'),
 *   onDown(e), onMove(e), onUp(e), onHover(e), onCancel(), onActivate(), onDeactivate(),
 *   onKey(ev) -> true if handled (only called while tool is active, before global shortcuts),
 *   drawOverlay(g, vp)  -> draw previews/guides on the overlay canvas (see CONTRACT.md)
 * }
 */
export function registerTool(def) {
  if (!def?.id) throw new Error('tool needs id');
  tools.set(def.id, { group: 'misc', order: 100, options: [], cursor: 'crosshair', ...def });
  // seed default option values
  const opts = (state.toolOptions[def.id] ||= {});
  for (const o of def.options || []) if (!(o.key in opts)) opts[o.key] = o.default;
  bus.emit('registry:changed', { kind: 'tool', id: def.id });
}

export const getTool = (id = state.tool) => tools.get(id) || null;

export function setTool(id, { temporary = false } = {}) {
  if (!tools.has(id) || state.tool === id) return;
  const old = tools.get(state.tool);
  try { old?.onCancel?.(); } catch (e) { console.error(e); }
  try { old?.onDeactivate?.(); } catch (e) { console.error(e); }
  if (history.isPending()) history.endPixels();
  state.prevTool = temporary ? state.tool : null;
  state.tool = id;
  try { tools.get(id).onActivate?.(); } catch (e) { console.error(e); }
  bus.emit('tool:changed', { id, temporary });
  requestRender();
}

export function getToolOption(toolId, key) {
  const v = state.toolOptions[toolId]?.[key];
  if (v !== undefined) return v;
  return tools.get(toolId)?.options?.find((o) => o.key === key)?.default;
}
export function setToolOption(toolId, key, value) {
  (state.toolOptions[toolId] ||= {})[key] = value;
  bus.emit('tooloptions:changed', { toolId, key, value });
  requestRender();
}

// ---------------- commands ----------------
export const commands = new Map();

/**
 * def = { id: 'edit.undo', label: 'Undo', run(arg), shortcut?: 'Mod+Z' | ['Mod+Shift+Z','Mod+Y'],
 *         enabled?(): bool, checked?(): bool (for toggles), icon?: svg string, keywords?: string,
 *         hidden?: bool (not in command palette) }
 * Shortcut syntax: modifiers 'Mod' (Ctrl on Win/Linux, Cmd on Mac), 'Ctrl', 'Shift', 'Alt' joined with '+',
 * then the key: a letter/digit, or 'Delete','Backspace','Enter','Escape','ArrowUp','[',']','+','-','=','Tab','F1'...
 */
export function registerCommand(def) {
  if (!def?.id || typeof def.run !== 'function') throw new Error('command needs id and run');
  commands.set(def.id, def);
  bus.emit('registry:changed', { kind: 'command', id: def.id });
}

export function runCommand(id, arg) {
  const c = commands.get(id);
  if (!c) { console.warn('unknown command', id); return false; }
  if (c.enabled && !c.enabled()) return false;
  try { c.run(arg); } catch (e) { console.error(`command ${id} failed`, e); return false; }
  bus.emit('command:ran', { id });
  return true;
}

export const isEnabled = (id) => { const c = commands.get(id); return !!c && (!c.enabled || !!c.enabled()); };
export const isChecked = (id) => { const c = commands.get(id); return !!c?.checked?.(); };

// ---------------- menus ----------------
export const MENU_ORDER = ['file', 'edit', 'select', 'image', 'layer', 'frame', 'view', 'help'];
export const MENU_LABELS = { file: 'File', edit: 'Edit', select: 'Select', image: 'Image', layer: 'Layer', frame: 'Frame', view: 'View', help: 'Help' };
export const menus = Object.fromEntries(MENU_ORDER.map((m) => [m, []]));

/**
 * Add a command to a top-level menu. item = { command: id, group?: string (separators between groups),
 * order?: number (within group, ascending), submenu?: string (nest under a submenu label) }
 */
export function addMenuItem(menu, item) {
  if (!menus[menu]) menus[menu] = [];
  menus[menu].push({ group: 'main', order: 100, ...item });
  bus.emit('registry:changed', { kind: 'menu', menu });
}

/** Format a shortcut for display: 'Mod+Shift+Z' -> '⌘⇧Z' on Mac, 'Ctrl+Shift+Z' elsewhere. */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export function formatShortcut(s) {
  if (!s) return '';
  if (Array.isArray(s)) s = s[0];
  const parts = s.split('+').filter(Boolean);
  if (s === '+' || s.endsWith('++')) parts.push('+');
  if (IS_MAC) {
    const map = { Mod: '⌘', Ctrl: '⌃', Shift: '⇧', Alt: '⌥' };
    return parts.map((p) => map[p] || keyName(p)).join('');
  }
  return parts.map((p) => (p === 'Mod' ? 'Ctrl' : keyName(p))).join('+');
}
function keyName(k) {
  return { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del', Escape: 'Esc', Backspace: '⌫' }[k] || (k.length === 1 ? k.toUpperCase() : k);
}
