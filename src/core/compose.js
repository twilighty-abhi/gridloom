// Compositing helpers shared by the viewport, preview, thumbnails and exporters.
import { state } from './state.js';
import { blendPixel } from './color.js';
import { getCelIfExists } from './model.js';

/**
 * Composite the visible layers of a frame into a Uint32Array(w*h).
 * opts: { includeHidden=false, layerFilter?(layer)->bool, out?: Uint32Array, doc=state.doc,
 *         background?: packed (filled first) }
 */
export function compositeFrame(frameId = state.doc.activeFrame, opts = {}) {
  const doc = opts.doc || state.doc;
  const n = doc.width * doc.height;
  const out = opts.out && opts.out.length === n ? opts.out : new Uint32Array(n);
  out.fill(opts.background ? opts.background >>> 0 : 0);
  for (const l of doc.layers) {
    if (!opts.includeHidden && !l.visible) continue;
    if (opts.layerFilter && !opts.layerFilter(l)) continue;
    const c = getCelIfExists(doc, l.id, frameId);
    if (!c) continue;
    const op = l.opacity ?? 1, mode = l.blend || 'normal';
    if (op >= 1 && mode === 'normal') {
      for (let i = 0; i < n; i++) {
        const s = c[i];
        if (s === 0) continue;
        out[i] = (s >>> 24) === 255 ? s : blendPixel(out[i], s);
      }
    } else {
      for (let i = 0; i < n; i++) if (c[i]) out[i] = blendPixel(out[i], c[i], op, mode);
    }
  }
  return out;
}

/** Wrap a Uint32Array of packed colors as ImageData (shares memory when possible). */
export function toImageData(u32, w, h) {
  return new ImageData(new Uint8ClampedArray(u32.buffer, u32.byteOffset, w * h * 4), w, h);
}

/** Draw packed pixels to a new canvas at integer `scale` (nearest neighbour). */
export function pixelsToCanvas(u32, w, h, scale = 1) {
  const base = document.createElement('canvas');
  base.width = w; base.height = h;
  base.getContext('2d').putImageData(toImageData(u32.slice(), w, h), 0, 0);
  if (scale === 1) return base;
  const c = document.createElement('canvas');
  c.width = w * scale; c.height = h * scale;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(base, 0, 0, c.width, c.height);
  return c;
}

/** Composited frame as a canvas at `scale`. */
export function frameToCanvas(frameId = state.doc.activeFrame, scale = 1, opts = {}) {
  const doc = opts.doc || state.doc;
  return pixelsToCanvas(compositeFrame(frameId, opts), doc.width, doc.height, scale);
}

/** One cel as a canvas (for layer/frame thumbnails). */
export function celToCanvas(layerId, frameId, scale = 1) {
  const d = state.doc;
  const c = getCelIfExists(d, layerId, frameId) || new Uint32Array(d.width * d.height);
  return pixelsToCanvas(c, d.width, d.height, scale);
}

/**
 * Draw a thumbnail of packed pixels into an existing canvas element, fitted & centred,
 * with a checkerboard behind. Sets canvas size to (cssW*dpr, cssH*dpr).
 */
export function drawThumb(canvas, u32, w, h, { checker = true } = {}) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
  canvas.width = Math.max(1, Math.round(cw * dpr)); canvas.height = Math.max(1, Math.round(ch * dpr));
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, canvas.width, canvas.height);
  const s = Math.min(canvas.width / w, canvas.height / h);
  const dw = w * s, dh = h * s, dx = (canvas.width - dw) / 2, dy = (canvas.height - dh) / 2;
  if (checker) {
    g.fillStyle = '#d9d9de'; g.fillRect(dx, dy, dw, dh);
    g.fillStyle = '#f4f4f6';
    const cs = Math.max(2, Math.round(4 * dpr));
    for (let y = 0; y < dh; y += cs) for (let x = (Math.floor(y / cs) % 2) * cs; x < dw; x += cs * 2)
      g.fillRect(dx + x, dy + y, Math.min(cs, dw - x), Math.min(cs, dh - y));
  }
  const tmp = pixelsToCanvas(u32, w, h, 1);
  g.drawImage(tmp, dx, dy, dw, dh);
}
