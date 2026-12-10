// Global app state. Modules READ from `state` freely, but must change it through
// the setter functions here (or in doc.js / history.js) so the right events fire.
// Never cache `state.doc`, a layer object or a cel array across events: undo/redo
// and loading replace them. Always re-read from `state.doc` when you need it.
import { bus, requestRender } from './bus.js';
import { rgba } from './color.js';

export const state = {
  /** @type {import('./doc.js').Doc} */
  doc: null,

  tool: 'pencil',          // active tool id
  prevTool: null,          // used for temporary tool switches

  primary: rgba(34, 32, 52),     // packed colors
  secondary: rgba(255, 255, 255),
  recentColors: [],              // packed, most recent first, max 16

  brush: { size: 1, shape: 'square' },   // shape: 'square' | 'circle'
  symmetry: { x: false, y: false },      // x: mirror left<->right (vertical axis); y: mirror top<->bottom
  wrap: false,                           // tile mode: painting wraps around the edges

  toolOptions: {},   // toolOptions[toolId][key] = value  (see registry.getToolOption)

  /** Selection in document cell coords, or null.
   *  { x, y, w, h, mask: Uint8Array(w*h) | null }  mask null = full rectangle. */
  selection: null,

  view: {
    zoom: 16,             // screen px per cell (viewport may clamp 1..128)
    panX: 0, panY: 0,     // screen offset (px) of doc cell (0,0) relative to stage top-left; viewport owns these
    showGrid: true,       // thin cell grid
    majorEvery: 8,        // major grid line every N cells (0 = off)
    showMajor: true,
    gridColor: null,      // css color or null (auto by theme)
    cellStyle: 'square',  // 'square' | 'round' | 'bead' | 'stitch' | 'rounded'  (how cells are drawn in the viewport)
    tilePreview: false,   // draw the image repeated 3x3 around the doc (pattern design)
    checker: true,        // checkerboard behind transparent cells
    onion: { enabled: false, before: 1, after: 1, opacity: 0.35 },
    showSymmetryGuides: true,
  },

  playback: { playing: false, loop: true },

  hover: null,   // {x, y} cell under pointer (may be out of bounds) or null
  dirty: false,  // unsaved changes since last save
};

// ---------------- setters (emit events) ----------------
/** setPrimary(c, { recent: true }) — pass { recent: false } during live drags (call pushRecent at the end). */
export function setPrimary(c, { recent = true } = {}) {
  state.primary = c >>> 0; if (recent) pushRecent(c);
  bus.emit('color:changed', { primary: state.primary, secondary: state.secondary });
}
export function setSecondary(c) {
  state.secondary = c >>> 0;
  bus.emit('color:changed', { primary: state.primary, secondary: state.secondary });
}
export function swapColors() {
  [state.primary, state.secondary] = [state.secondary, state.primary];
  bus.emit('color:changed', { primary: state.primary, secondary: state.secondary });
}
export function pushRecent(c) {
  c = c >>> 0;
  state.recentColors = [c, ...state.recentColors.filter((x) => x !== c)].slice(0, 16);
  bus.emit('recent:changed');
}

export function setBrush(patch) {
  Object.assign(state.brush, patch);
  state.brush.size = Math.max(1, Math.min(64, Math.round(state.brush.size)));
  bus.emit('brush:changed', { ...state.brush });
  requestRender();
}
export function setSymmetry(patch) {
  Object.assign(state.symmetry, patch);
  bus.emit('brush:changed', { symmetry: { ...state.symmetry } });
  requestRender();
}
export function setWrap(on) {
  state.wrap = !!on;
  bus.emit('brush:changed', { wrap: state.wrap });
  requestRender();
}

/** Shallow-merge into state.view; nested `onion` is merged too. */
export function setView(patch) {
  if (patch.onion) { Object.assign(state.view.onion, patch.onion); patch = { ...patch }; delete patch.onion; }
  Object.assign(state.view, patch);
  bus.emit('view:changed', patch);
  requestRender();
}

export function setSelection(sel) {
  state.selection = sel;
  bus.emit('selection:changed', sel);
  requestRender();
}

export function setHover(p) {
  const prev = state.hover;
  if (prev && p && prev.x === p.x && prev.y === p.y) return;
  if (!prev && !p) return;
  state.hover = p;
  bus.emit('hover:changed', p);
}

export function setPlaying(on) {
  state.playback.playing = !!on;
  bus.emit('playback:changed', { ...state.playback });
}

export function markDirty(on = true) {
  if (state.dirty === on) return;
  state.dirty = on;
  bus.emit('dirty:changed', on);
}

/** True if the selection (if any) allows painting at doc cell x,y. */
export function selectionAllows(x, y) {
  const s = state.selection;
  if (!s) return true;
  if (x < s.x || y < s.y || x >= s.x + s.w || y >= s.y + s.h) return false;
  return !s.mask || s.mask[(y - s.y) * s.w + (x - s.x)] !== 0;
}
