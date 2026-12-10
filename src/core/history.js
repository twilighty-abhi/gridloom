// Undo/redo. Two kinds of entries:
//  - pixel entries: snapshots of specific cels (cheap; used by all painting tools)
//  - doc entries: a full document snapshot (used for structural changes: layers, frames, resize...)
// Entries use swap semantics, so each holds one snapshot.
import { state, markDirty } from './state.js';
import { bus, requestRender } from './bus.js';
import { celKey, ensureCel, cloneDoc } from './model.js';

const MAX_ENTRIES = 200;
const MAX_BYTES = 256 * 1024 * 1024;

const undoStack = [];
const redoStack = [];
let pending = null; // { label, before: Map<key, Uint32Array> }

const activeKey = () => celKey(state.doc.activeLayer, state.doc.activeFrame);

function celForKey(key) {
  const i = key.indexOf(':');
  return ensureCel(state.doc, key.slice(0, i), key.slice(i + 1));
}

function entryBytes(e) {
  if (e.type === 'doc') {
    let n = 0; for (const k in e.snapshot.cels) n += e.snapshot.cels[k].byteLength; return n + 1024;
  }
  let n = 0; for (const a of e.data.values()) n += a.byteLength; return n + 128;
}

function push(entry) {
  entry.bytes = entryBytes(entry);
  undoStack.push(entry);
  redoStack.length = 0;
  let total = undoStack.reduce((s, e) => s + e.bytes, 0);
  while (undoStack.length > MAX_ENTRIES || (total > MAX_BYTES && undoStack.length > 1)) {
    total -= undoStack.shift().bytes;
  }
  markDirty(true);
  bus.emit('history:changed', info());
}

function info() {
  return {
    canUndo: undoStack.length > 0, canRedo: redoStack.length > 0,
    undoLabel: undoStack.at(-1)?.label || null, redoLabel: redoStack.at(-1)?.label || null,
  };
}

export const history = {
  /** Start recording a pixel edit. `keys` = cel keys ('layerId:frameId') you will touch; default = active cel.
   *  If another pixel edit is pending, it is committed first. */
  beginPixels(label = 'Paint', keys = null) {
    if (pending) history.endPixels();
    if (!state.doc) return;
    pending = { label, before: new Map() };
    history.addKeys(keys || [activeKey()]);
  },

  /** Add more cels to the pending pixel edit (snapshots them now if not yet captured). */
  addKeys(keys) {
    if (!pending) return;
    for (const k of keys) if (!pending.before.has(k)) pending.before.set(k, celForKey(k).slice());
  },

  isPending() { return !!pending; },

  /** Restore all cels of the pending edit to their state at begin (for live shape previews). */
  revertPending() {
    if (!pending) return;
    for (const [k, before] of pending.before) {
      const cel = celForKey(k);
      if (cel.length === before.length) cel.set(before);
    }
  },

  /** Commit the pending pixel edit. Returns true if anything changed. */
  endPixels() {
    if (!pending) return false;
    const p = pending; pending = null;
    const data = new Map();
    for (const [k, before] of p.before) {
      const cel = celForKey(k);
      let changed = cel.length !== before.length;
      if (!changed) for (let i = 0; i < cel.length; i++) if (cel[i] !== before[i]) { changed = true; break; }
      if (changed) data.set(k, before);
    }
    if (!data.size) return false;
    push({ type: 'pixels', label: p.label, data });
    bus.emit('pixels:changed', { keys: [...data.keys()] });
    requestRender();
    return true;
  },

  /** Abort the pending edit and restore pixels. */
  cancelPixels() {
    if (!pending) return;
    history.revertPending();
    const keys = [...pending.before.keys()];
    pending = null;
    bus.emit('pixels:changed', { keys });
    requestRender();
  },

  /** Convenience: record fn() as one pixel edit. */
  pixels(label, fn, keys = null) {
    history.beginPixels(label, keys);
    try { fn(); } catch (e) { history.cancelPixels(); throw e; }
    return history.endPixels();
  },

  /** Record a structural change. fn mutates state.doc (layers, frames, size, cels...).
   *  Emits 'doc:changed' + 'pixels:changed' afterwards. */
  structural(label, fn) {
    if (pending) history.endPixels();
    if (!state.doc) return;
    const snapshot = cloneDoc(state.doc);
    try { fn(); } catch (e) { state.doc = snapshot; bus.emit('doc:changed', { reason: 'error' }); throw e; }
    push({ type: 'doc', label, snapshot });
    bus.emit('doc:changed', { reason: label });
    bus.emit('pixels:changed', { keys: null });
    requestRender();
  },

  undo() {
    if (pending) history.endPixels();
    const e = undoStack.pop();
    if (!e) return false;
    swap(e);
    redoStack.push(e);
    after(e, 'undo');
    return true;
  },

  redo() {
    if (pending) history.endPixels();
    const e = redoStack.pop();
    if (!e) return false;
    swap(e);
    undoStack.push(e);
    after(e, 'redo');
    return true;
  },

  canUndo: () => undoStack.length > 0,
  canRedo: () => redoStack.length > 0,
  info,
  /** Labels for a history list UI, oldest first. */
  list: () => ({ undo: undoStack.map((e) => e.label), redo: redoStack.map((e) => e.label).reverse() }),

  /** Drop all history (called when a new document is loaded). */
  clear() {
    pending = null; undoStack.length = 0; redoStack.length = 0;
    bus.emit('history:changed', info());
  },
};

function swap(e) {
  if (e.type === 'doc') {
    const cur = state.doc;
    state.doc = e.snapshot;
    e.snapshot = cur;
  } else {
    for (const [k, snap] of e.data) {
      const cel = celForKey(k);
      if (cel.length !== snap.length) continue;
      const cur = cel.slice();
      cel.set(snap);
      e.data.set(k, cur);
    }
  }
}

function after(e, how) {
  markDirty(true);
  if (e.type === 'doc') {
    // selection may now be out of bounds; keep it simple and drop it
    if (state.selection) { state.selection = null; bus.emit('selection:changed', null); }
    bus.emit('doc:changed', { reason: how });
    bus.emit('pixels:changed', { keys: null });
  } else {
    bus.emit('pixels:changed', { keys: [...e.data.keys()] });
  }
  bus.emit('history:changed', info());
  requestRender();
}
