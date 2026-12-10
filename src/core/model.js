// Pure document-model helpers (no events, no history).
//
// Doc shape:
// {
//   version: 1,
//   name: 'Untitled',
//   width, height,                       // in cells
//   layers: [{ id, name, visible, locked, opacity (0..1), blend ('normal'|...) }],  // index 0 = BOTTOM
//   frames: [{ id, duration }],           // duration in ms
//   cels: { 'layerId:frameId': Uint32Array(width*height) },   // packed colors, may be missing => empty
//   palette: [packed, ...],
//   activeLayer: layerId, activeFrame: frameId,
//   meta: { ...free-form JSON, namespaced by module e.g. meta.craft = {...} }
// }
import { rgba } from './color.js';

export function uid(prefix = '') {
  return prefix + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
}

export const celKey = (layerId, frameId) => `${layerId}:${frameId}`;

export const DEFAULT_PALETTE = [
  // "Sweetie 16" style default palette
  '#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179',
  '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57',
].map((h) => rgba(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)));

export function createDoc({ width = 32, height = 32, name = 'Untitled', background = null, palette = null } = {}) {
  width = Math.max(1, Math.min(1024, width | 0));
  height = Math.max(1, Math.min(1024, height | 0));
  const layer = { id: uid('L'), name: background != null ? 'Background' : 'Layer 1', visible: true, locked: false, opacity: 1, blend: 'normal' };
  const frame = { id: uid('F'), duration: 100 };
  const doc = {
    version: 1, name, width, height,
    layers: [layer], frames: [frame], cels: {},
    palette: (palette || DEFAULT_PALETTE).slice(),
    activeLayer: layer.id, activeFrame: frame.id,
    meta: { created: Date.now() },
  };
  const cel = ensureCel(doc, layer.id, frame.id);
  if (background != null && background !== 0) cel.fill(background >>> 0);
  return doc;
}

export function getCelIfExists(doc, layerId, frameId) {
  return doc.cels[celKey(layerId, frameId)] || null;
}

export function ensureCel(doc, layerId, frameId) {
  const k = celKey(layerId, frameId);
  let c = doc.cels[k];
  if (!c || c.length !== doc.width * doc.height) {
    c = new Uint32Array(doc.width * doc.height);
    doc.cels[k] = c;
  }
  return c;
}

export function cloneDoc(doc) {
  const cels = {};
  for (const k in doc.cels) cels[k] = doc.cels[k].slice();
  return {
    ...doc,
    layers: doc.layers.map((l) => ({ ...l })),
    frames: doc.frames.map((f) => ({ ...f })),
    cels,
    palette: doc.palette.slice(),
    meta: JSON.parse(JSON.stringify(doc.meta || {})),
  };
}

// ---- serialization (JSON-safe). Cels are run-length encoded then base64'd. ----
function rle(u32) {
  const out = [];
  let i = 0;
  while (i < u32.length) {
    const v = u32[i]; let n = 1;
    while (i + n < u32.length && u32[i + n] === v && n < 0xffffffff) n++;
    out.push(n, v); i += n;
  }
  return new Uint32Array(out);
}
function unrle(pairs, len) {
  const out = new Uint32Array(len);
  let p = 0;
  for (let i = 0; i + 1 < pairs.length && p < len; i += 2) {
    const n = Math.min(pairs[i], len - p);
    out.fill(pairs[i + 1], p, p + n); p += n;
  }
  return out;
}
export function u8ToBase64(u8) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(s);
}
export function base64ToU8(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

export function serializeDoc(doc) {
  const cels = {};
  for (const k in doc.cels) {
    const c = doc.cels[k];
    if (!c.some((v) => v !== 0)) continue; // skip empty
    const enc = rle(c);
    cels[k] = u8ToBase64(new Uint8Array(enc.buffer));
  }
  return {
    format: 'gridloom', version: 1,
    name: doc.name, width: doc.width, height: doc.height,
    layers: doc.layers, frames: doc.frames, cels,
    palette: doc.palette.map((c) => c >>> 0),
    activeLayer: doc.activeLayer, activeFrame: doc.activeFrame,
    meta: doc.meta || {},
  };
}

export function deserializeDoc(obj) {
  if (!obj || typeof obj !== 'object' || !obj.width || !obj.height || !Array.isArray(obj.layers) || !Array.isArray(obj.frames))
    throw new Error('Not a valid project file');
  const w = obj.width | 0, h = obj.height | 0;
  if (w < 1 || h < 1 || w > 1024 || h > 1024) throw new Error('Unsupported canvas size');
  const doc = {
    version: 1, name: String(obj.name || 'Untitled'), width: w, height: h,
    layers: obj.layers.map((l) => ({
      id: String(l.id), name: String(l.name ?? 'Layer'), visible: l.visible !== false, locked: !!l.locked,
      opacity: typeof l.opacity === 'number' ? Math.max(0, Math.min(1, l.opacity)) : 1, blend: l.blend || 'normal',
    })),
    frames: obj.frames.map((f) => ({ id: String(f.id), duration: Math.max(10, Number(f.duration) || 100) })),
    cels: {},
    palette: Array.isArray(obj.palette) ? obj.palette.map((c) => c >>> 0) : DEFAULT_PALETTE.slice(),
    activeLayer: obj.activeLayer, activeFrame: obj.activeFrame,
    meta: obj.meta && typeof obj.meta === 'object' ? obj.meta : {},
  };
  if (!doc.layers.length || !doc.frames.length) throw new Error('Project has no layers or frames');
  for (const k in (obj.cels || {})) {
    const u8 = base64ToU8(obj.cels[k]);
    const pairs = new Uint32Array(u8.buffer, 0, Math.floor(u8.byteLength / 4));
    doc.cels[k] = unrle(pairs, w * h);
  }
  if (!doc.layers.some((l) => l.id === doc.activeLayer)) doc.activeLayer = doc.layers[doc.layers.length - 1].id;
  if (!doc.frames.some((f) => f.id === doc.activeFrame)) doc.activeFrame = doc.frames[0].id;
  return doc;
}
