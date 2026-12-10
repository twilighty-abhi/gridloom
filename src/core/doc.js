// Document operations. Everything that changes structure goes through history.structural
// so it is undoable and emits 'doc:changed'.
import { state, markDirty } from './state.js';
import { bus, requestRender } from './bus.js';
import { history } from './history.js';
import { uid, celKey, ensureCel, getCelIfExists, createDoc } from './model.js';
import { blendPixel } from './color.js';

// ---------- accessors ----------
export const getDoc = () => state.doc;
export const activeLayer = () => state.doc.layers.find((l) => l.id === state.doc.activeLayer) || state.doc.layers.at(-1);
export const activeFrame = () => state.doc.frames.find((f) => f.id === state.doc.activeFrame) || state.doc.frames[0];
export const layerIndex = (id) => state.doc.layers.findIndex((l) => l.id === id);
export const frameIndex = (id) => state.doc.frames.findIndex((f) => f.id === id);
export const getLayer = (id) => state.doc.layers.find((l) => l.id === id) || null;
export const getFrame = (id) => state.doc.frames.find((f) => f.id === id) || null;

/** Cel pixels for (layer, frame); created empty if missing. Defaults to the active cel. */
export function getCel(layerId = state.doc.activeLayer, frameId = state.doc.activeFrame) {
  return ensureCel(state.doc, layerId, frameId);
}
export const activeCel = () => getCel();
export const activeCelKey = () => celKey(state.doc.activeLayer, state.doc.activeFrame);
export { celKey, getCelIfExists };

/** Pixel read helper; returns 0 out of bounds. */
export function getPixel(x, y, layerId, frameId) {
  const d = state.doc;
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) return 0;
  return getCel(layerId, frameId)[y * d.width + x];
}

// ---------- whole-document ----------
/** Replace the current document (new / open / import). Clears history and selection. */
export function setDoc(doc, { dirty = false } = {}) {
  state.doc = doc;
  state.selection = null;
  history.clear();
  markDirty(dirty);
  bus.emit('doc:new', doc);
  bus.emit('doc:changed', { reason: 'new' });
  bus.emit('selection:changed', null);
  bus.emit('pixels:changed', { keys: null });
  bus.emit('palette:changed', doc.palette);
  requestRender();
}
export { createDoc };

export function renameDoc(name) {
  state.doc.name = String(name || 'Untitled');
  markDirty(true);
  bus.emit('doc:changed', { reason: 'rename' });
}

// ---------- active layer / frame (not undoable) ----------
export function setActiveLayer(id) {
  if (!getLayer(id) || state.doc.activeLayer === id) return;
  history.endPixels();
  state.doc.activeLayer = id;
  bus.emit('layer:active', id);
  requestRender();
}
export function setActiveFrame(id) {
  if (!getFrame(id) || state.doc.activeFrame === id) return;
  history.endPixels();
  state.doc.activeFrame = id;
  bus.emit('frame:active', id);
  bus.emit('pixels:changed', { keys: null });
  requestRender();
}

// ---------- layers ----------
export function addLayer({ name = null, aboveId = state.doc.activeLayer, select = true } = {}) {
  let created;
  history.structural('Add layer', () => {
    const d = state.doc;
    const n = d.layers.length + 1;
    created = { id: uid('L'), name: name || `Layer ${n}`, visible: true, locked: false, opacity: 1, blend: 'normal' };
    const idx = layerIndex(aboveId);
    d.layers.splice(idx < 0 ? d.layers.length : idx + 1, 0, created);
    if (select) d.activeLayer = created.id;
  });
  if (select) bus.emit('layer:active', created.id);
  return created;
}

export function deleteLayer(id = state.doc.activeLayer) {
  const d = state.doc;
  if (d.layers.length <= 1) return false;
  history.structural('Delete layer', () => {
    const idx = layerIndex(id);
    if (idx < 0) return;
    d.layers.splice(idx, 1);
    for (const f of d.frames) delete d.cels[celKey(id, f.id)];
    if (d.activeLayer === id) d.activeLayer = d.layers[Math.max(0, idx - 1)].id;
  });
  bus.emit('layer:active', state.doc.activeLayer);
  return true;
}

export function duplicateLayer(id = state.doc.activeLayer) {
  let created;
  history.structural('Duplicate layer', () => {
    const d = state.doc;
    const idx = layerIndex(id); if (idx < 0) return;
    const src = d.layers[idx];
    created = { ...src, id: uid('L'), name: src.name + ' copy' };
    d.layers.splice(idx + 1, 0, created);
    for (const f of d.frames) {
      const c = getCelIfExists(d, id, f.id);
      if (c) d.cels[celKey(created.id, f.id)] = c.slice();
    }
    d.activeLayer = created.id;
  });
  bus.emit('layer:active', state.doc.activeLayer);
  return created;
}

/** Move a layer to a new index (0 = bottom). */
export function moveLayer(id, toIndex) {
  const d = state.doc;
  const from = layerIndex(id);
  toIndex = Math.max(0, Math.min(d.layers.length - 1, toIndex));
  if (from < 0 || from === toIndex) return;
  history.structural('Move layer', () => {
    const [l] = d.layers.splice(from, 1);
    d.layers.splice(toIndex, 0, l);
  });
}

/** Merge layer into the one below it (all frames). */
export function mergeDown(id = state.doc.activeLayer) {
  const d = state.doc;
  const idx = layerIndex(id);
  if (idx <= 0) return false;
  history.structural('Merge down', () => {
    const top = d.layers[idx], below = d.layers[idx - 1];
    for (const f of d.frames) {
      const tc = getCelIfExists(d, top.id, f.id);
      if (!tc || !top.visible) continue;
      const bc = ensureCel(d, below.id, f.id);
      for (let i = 0; i < bc.length; i++) if (tc[i]) bc[i] = blendPixel(bc[i], tc[i], top.opacity, top.blend);
    }
    d.layers.splice(idx, 1);
    for (const f of d.frames) delete d.cels[celKey(top.id, f.id)];
    d.activeLayer = below.id;
  });
  bus.emit('layer:active', state.doc.activeLayer);
  return true;
}

/** Flatten all visible layers into one. */
export function flattenLayers() {
  const d = state.doc;
  if (d.layers.length <= 1) return;
  history.structural('Flatten', () => {
    const flat = { id: uid('L'), name: 'Flattened', visible: true, locked: false, opacity: 1, blend: 'normal' };
    const cels = {};
    for (const f of d.frames) {
      const out = new Uint32Array(d.width * d.height);
      for (const l of d.layers) {
        if (!l.visible) continue;
        const c = getCelIfExists(d, l.id, f.id); if (!c) continue;
        for (let i = 0; i < out.length; i++) if (c[i]) out[i] = blendPixel(out[i], c[i], l.opacity, l.blend);
      }
      cels[celKey(flat.id, f.id)] = out;
    }
    d.layers = [flat]; d.cels = cels; d.activeLayer = flat.id;
  });
  bus.emit('layer:active', state.doc.activeLayer);
}

/** props: any of { name, visible, locked, opacity, blend }. Undoable. */
export function setLayerProps(id, props, { record = true } = {}) {
  const l = getLayer(id); if (!l) return;
  const apply = () => { const L = getLayer(id); Object.assign(L, props); };
  if (record) history.structural('Layer properties', apply);
  else { apply(); markDirty(true); bus.emit('doc:changed', { reason: 'layer-props' }); requestRender(); }
}

// ---------- frames ----------
export function addFrame({ afterId = state.doc.activeFrame, duplicate = false, select = true } = {}) {
  let created;
  history.structural(duplicate ? 'Duplicate frame' : 'Add frame', () => {
    const d = state.doc;
    const idx = frameIndex(afterId);
    const src = d.frames[idx] || d.frames.at(-1);
    created = { id: uid('F'), duration: src ? src.duration : 100 };
    d.frames.splice(idx < 0 ? d.frames.length : idx + 1, 0, created);
    if (duplicate && src) for (const l of d.layers) {
      const c = getCelIfExists(d, l.id, src.id);
      if (c) d.cels[celKey(l.id, created.id)] = c.slice();
    }
    if (select) d.activeFrame = created.id;
  });
  if (select) bus.emit('frame:active', state.doc.activeFrame);
  return created;
}
export const duplicateFrame = (id = state.doc.activeFrame) => addFrame({ afterId: id, duplicate: true });

export function deleteFrame(id = state.doc.activeFrame) {
  const d = state.doc;
  if (d.frames.length <= 1) return false;
  history.structural('Delete frame', () => {
    const idx = frameIndex(id); if (idx < 0) return;
    d.frames.splice(idx, 1);
    for (const l of d.layers) delete d.cels[celKey(l.id, id)];
    if (d.activeFrame === id) d.activeFrame = d.frames[Math.max(0, idx - 1)].id;
  });
  bus.emit('frame:active', state.doc.activeFrame);
  return true;
}

export function moveFrame(id, toIndex) {
  const d = state.doc;
  const from = frameIndex(id);
  toIndex = Math.max(0, Math.min(d.frames.length - 1, toIndex));
  if (from < 0 || from === toIndex) return;
  history.structural('Move frame', () => {
    const [f] = d.frames.splice(from, 1);
    d.frames.splice(toIndex, 0, f);
  });
}

export function setFrameDuration(id, ms) {
  const f = getFrame(id); if (!f) return;
  history.structural('Frame duration', () => { getFrame(id).duration = Math.max(10, Math.min(10000, Math.round(ms))); });
}
export function setAllFrameDurations(ms) {
  history.structural('Frame duration', () => { for (const f of state.doc.frames) f.duration = Math.max(10, Math.min(10000, Math.round(ms))); });
}

// ---------- canvas size ----------
/** Change canvas size without scaling. anchor: 'tl','t','tr','l','c','r','bl','b','br'. */
export function resizeCanvas(w, h, anchor = 'c') {
  const d = state.doc;
  w = Math.max(1, Math.min(1024, w | 0)); h = Math.max(1, Math.min(1024, h | 0));
  if (w === d.width && h === d.height) return;
  const ax = anchor.includes('l') ? 0 : anchor.includes('r') ? 1 : 0.5;
  const ay = anchor.includes('t') ? 0 : anchor.includes('b') ? 1 : 0.5;
  const ox = Math.round((w - d.width) * ax), oy = Math.round((h - d.height) * ay);
  history.structural('Resize canvas', () => {
    for (const k in d.cels) d.cels[k] = transformCel(d.cels[k], d.width, d.height, w, h, (x, y) => [x - ox, y - oy]);
    d.width = w; d.height = h;
  });
}

/** Scale the image (nearest neighbour). */
export function resizeImage(w, h) {
  const d = state.doc;
  w = Math.max(1, Math.min(1024, w | 0)); h = Math.max(1, Math.min(1024, h | 0));
  if (w === d.width && h === d.height) return;
  const sx = d.width / w, sy = d.height / h;
  history.structural('Scale image', () => {
    for (const k in d.cels) d.cels[k] = transformCel(d.cels[k], d.width, d.height, w, h, (x, y) => [Math.floor((x + 0.5) * sx), Math.floor((y + 0.5) * sy)]);
    d.width = w; d.height = h;
  });
}

/** Build a new cel of size (nw, nh) where each dest pixel reads src at map(x,y). */
export function transformCel(src, sw, sh, nw, nh, map) {
  const out = new Uint32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const [sx, sy] = map(x, y);
    if (sx >= 0 && sy >= 0 && sx < sw && sy < sh) out[y * nw + x] = src[sy * sw + sx];
  }
  return out;
}

/** Apply fn(cel, layer, frame) to every cel in scope as ONE undoable pixel edit.
 *  scope: 'cel' (active cel) | 'layer' (active layer, all frames) | 'frame' (all layers, active frame) | 'all'.
 *  Locked layers are skipped. */
export function editCels(label, scope, fn) {
  const d = state.doc;
  const layers = scope === 'cel' || scope === 'layer' ? [activeLayer()] : d.layers;
  const frames = scope === 'cel' || scope === 'frame' ? [activeFrame()] : d.frames;
  const targets = [];
  for (const l of layers) { if (l.locked) continue; for (const f of frames) targets.push([l, f]); }
  if (!targets.length) return false;
  history.beginPixels(label, targets.map(([l, f]) => celKey(l.id, f.id)));
  for (const [l, f] of targets) fn(getCel(l.id, f.id), l, f);
  return history.endPixels();
}

// ---------- palette ----------
export function setPalette(colors, { record = true } = {}) {
  const apply = () => { state.doc.palette = colors.map((c) => c >>> 0); };
  if (record) history.structural('Palette', apply);
  else { apply(); markDirty(true); }
  bus.emit('palette:changed', state.doc.palette);
}
