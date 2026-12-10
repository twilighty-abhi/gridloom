// Freehand drawing tools: Pencil (B), Eraser (E), Spray (A), Dither brush (N), Shade brush (U),
// plus the brush size / shape commands ([ ] and Edit ▸ Brush).
//
// All tools paint through paint.stamp (footprint + symmetry + wrap) and check paint.canPaint
// (bounds + selection) per pixel, so symmetry, tile wrap and selection masks are always respected.
// Every stroke is one undo step (history.beginPixels on down, endPixels on up, cancelPixels on cancel).
import {
  state, history, paint, requestRender, registerTool, registerCommand, addMenuItem, bus,
  getToolOption, setToolOption, setBrush, svgIcon, getCel, activeCelKey, toast,
  unpack, rgba, withAlpha, rgbToHsl, hslToRgb, luminance, colorDistance, blendPixel,
} from '../core/index.js';

const LINE_TOOLS = new Set(['pencil', 'eraser', 'dither', 'shade']);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

// ---------------------------------------------------------------------------------------------
// Icons (24×24, stroked with currentColor)
// ---------------------------------------------------------------------------------------------
const ICON = {
  pencil: svgIcon('<path d="M4 20l1.1-4.4L15.4 5.3a2.1 2.1 0 0 1 3 0l.3.3a2.1 2.1 0 0 1 0 3L8.4 18.9z"/><path d="M13.6 7.1l3.3 3.3"/><path d="M4 20l3-.8"/>'),
  eraser: svgIcon('<path d="M9.2 20l-4.6-4.6a1.6 1.6 0 0 1 0-2.3L13.4 4.3a1.6 1.6 0 0 1 2.3 0l4 4a1.6 1.6 0 0 1 0 2.3L10.9 20z"/><path d="M9.2 20H20"/><path d="M8.6 9.1l6.3 6.3"/>'),
  spray: svgIcon('<rect x="4" y="10" width="8.5" height="11" rx="1.8"/><path d="M6.2 10V7.2h4.1V10"/><path d="M8.2 7.2V4.6h2.6"/><path d="M15.5 6h.01M18.5 4.5h.01M18.2 8h.01M21 6.5h.01M15.8 10h.01M19.5 11h.01M21.2 9.3h.01"/>'),
  dither: svgIcon('<rect x="4" y="4" width="16" height="16" rx="2"/><path fill="currentColor" stroke="none" d="M4 6a2 2 0 0 1 2-2h2v4H4zM12 4h4v4h-4zM8 8h4v4H8zM16 8h4v4h-4zM4 12h4v4H4zM12 12h4v4h-4zM8 16h4v4H8zM16 16h2a2 2 0 0 1 2 2v2h-4z"/>'),
  shade: svgIcon('<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>'),
  bigger: svgIcon('<circle cx="12" cy="12" r="8"/><path d="M12 8.5v7M8.5 12h7"/>'),
  smaller: svgIcon('<circle cx="12" cy="12" r="8"/><path d="M8.5 12h7"/>'),
  shape: svgIcon('<rect x="3.5" y="3.5" width="9" height="9" rx="1"/><circle cx="15.5" cy="15.5" r="5"/>'),
};

// ---------------------------------------------------------------------------------------------
// Dither patterns — anchored to absolute document coordinates so separate strokes line up.
// ---------------------------------------------------------------------------------------------
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export const DITHER_PATTERNS = [
  { value: 'checker', label: 'Checker 50%' },
  { value: 'dots25', label: 'Dots 25%' },
  { value: 'dots75', label: 'Dots 75%' },
  { value: 'hlines', label: 'Horizontal lines' },
  { value: 'vlines', label: 'Vertical lines' },
  { value: 'diagonal', label: 'Diagonal' },
  { value: 'crosshatch', label: 'Cross-hatch' },
  { value: 'bayer', label: 'Bayer 4×4' },
];
/** Is the pattern "on" at doc cell (x, y)? (bit ops are correct for negative coords too) */
export function ditherOn(pattern, level, x, y) {
  switch (pattern) {
    case 'dots25': return (x & 1) === 0 && (y & 1) === 0;
    case 'dots75': return !((x & 1) === 0 && (y & 1) === 0);
    case 'hlines': return (y & 1) === 0;
    case 'vlines': return (x & 1) === 0;
    case 'diagonal': return ((x - y) & 3) === 0;
    case 'crosshatch': return ((x - y) & 3) === 0 || ((x + y) & 3) === 0;
    case 'bayer': return BAYER4[(y & 3) * 4 + (x & 3)] < clamp(Math.round(num(level, 8)), 1, 15);
    case 'checker': default: return ((x + y) & 1) === 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Shading
// ---------------------------------------------------------------------------------------------
const COOL_HUE = 250; // shadows drift toward blue-violet (yellow → orange, green → teal, red → purple)
const WARM_HUE = 65;  // highlights drift toward warm yellow (blue → cyan, red → orange)
function rotateHue(h, target, maxDeg) {
  const d = ((target - h + 540) % 360) - 180;
  if (Math.abs(d) <= maxDeg) return target;
  return (h + Math.sign(d) * maxDeg + 360) % 360;
}
/** Darken (dir -1) / lighten (dir +1) a packed colour by `amount` (1..50, % lightness), with a slight
 *  pixel-art hue shift (cool shadows, warm highlights). Alpha is preserved; transparent stays transparent. */
export function shadeColor(c, dir, amount) {
  const { r, g, b, a } = unpack(c >>> 0);
  if (a === 0) return c >>> 0;
  const t = clamp(num(amount, 10), 0, 100) / 100;
  let { h, s, l } = rgbToHsl(r, g, b);
  const nl = clamp(l + dir * t, 0, 1);
  if (s > 0.03 && l > 0.001 && l < 0.999) {
    h = rotateHue(h, dir < 0 ? COOL_HUE : WARM_HUE, 40 * t);
    s = clamp(s * (dir < 0 ? 1 + 0.2 * t : 1 - 0.15 * t), 0, 1);
  }
  const o = hslToRgb(h, s, nl);
  return rgba(o.r, o.g, o.b, a);
}

/** Unique (by RGB) visible palette colours sorted dark → light. */
export function paletteRamp(palette) {
  const seen = new Set(), out = [];
  for (const p of palette || []) {
    const c = p >>> 0;
    if ((c >>> 24) === 0) continue;
    const rgb = c & 0xffffff;
    if (seen.has(rgb)) continue;
    seen.add(rgb); out.push(c);
  }
  return out.map((c) => [c, luminance(c)]).sort((A, B) => A[1] - B[1]).map((x) => x[0]);
}
/** Snap to the nearest ramp colour, then step `dir` along the ramp. Pixel alpha is kept. */
export function paletteStep(c, dir, ramp) {
  if (!ramp.length || (c >>> 24) === 0) return c >>> 0;
  const opaque = withAlpha(c, 255);
  let best = 0, bd = Infinity;
  for (let i = 0; i < ramp.length; i++) {
    const d = colorDistance(opaque, withAlpha(ramp[i], 255));
    if (d < bd) { bd = d; best = i; }
  }
  const j = clamp(best + dir, 0, ramp.length - 1);
  return withAlpha(ramp[j], c >>> 24);
}

// ---------------------------------------------------------------------------------------------
// Per-document "last point" for Shift+click straight lines (shared by pencil/eraser/dither/shade)
// ---------------------------------------------------------------------------------------------
const lastPoints = new Map();
const docKey = (d) => (d.meta && d.meta.created != null ? 'c:' + d.meta.created : 'n:' + d.name + ':' + d.width + 'x' + d.height);
const getLastPoint = () => (state.doc ? lastPoints.get(docKey(state.doc)) || null : null);
const setLastPoint = (x, y) => { if (state.doc) lastPoints.set(docKey(state.doc), { x, y }); };

// ---------------------------------------------------------------------------------------------
// Gesture engine (one pointer at a time)
// ---------------------------------------------------------------------------------------------
let G = null;

/** Still the same stroke? (someone may have committed history, switched layer/frame or replaced the doc) */
function alive(g) {
  return !!g && g === G && history.isPending() && state.doc === g.doc && activeCelKey() === g.key;
}

function begin(toolId, label, e) {
  if (G) finish(G); // a stroke that never got its onUp: keep the work
  if (!state.doc || !paint.canEditActive()) return null;
  history.beginPixels(label);
  const d = state.doc;
  const color = (e.color ?? (e.button === 2 ? state.secondary : state.primary)) >>> 0;
  G = {
    toolId, doc: d, key: activeCelKey(), w: d.width, h: d.height,
    button: e.button === 2 ? 2 : 0, color,
    size: state.brush.size, shape: state.brush.shape,
    touched: new Uint8Array(d.width * d.height),
    last: null, anchor: null, timer: 0,
  };
  return G;
}

function finish(g) {
  if (!g) return;
  if (g.timer) { clearInterval(g.timer); g.timer = 0; }
  if (alive(g)) {
    history.endPixels();
    if (g.last && LINE_TOOLS.has(g.toolId)) setLastPoint(g.last.x, g.last.y);
  }
  if (G === g) G = null;
  requestRender();
}

function cancel() {
  const g = G;
  if (!g) return;
  if (g.timer) { clearInterval(g.timer); g.timer = 0; }
  if (alive(g)) history.cancelPixels();
  G = null;
  requestRender();
}

/** Write one packed colour: opaque → replace, transparent → clear, otherwise alpha-blend over. */
function writeColor(cel, i, c) {
  const a = c >>> 24;
  if (a === 255) cel[i] = c;
  else if (a === 0) cel[i] = 0;
  else cel[i] = blendPixel(cel[i], c);
}

/** Visit every paintable pixel (bounds + selection, after wrap) of the brush footprint at (x,y)
 *  and its symmetric copies, via paint.stamp. fn(px, py, index). */
function forFootprint(cel, x, y, size, shape, fn) {
  const w = state.doc.width;
  paint.stamp(cel, x, y, 0, {
    size, shape,
    filter: (px, py) => { if (paint.canPaint(px, py)) fn(px, py, py * w + px); return false; },
  });
}

const cellOf = (e) => ({ x: Math.floor(e.x), y: Math.floor(e.y) });

/**
 * Factory for the brush-like freehand tools (pencil, eraser, dither, shade).
 * spec: { id, label, setup(g, e) -> false to abort, plot(g, cel, x, y), freePlot?(g, cel, x, y) }
 *  - plot is used for straight (Shift) lines, freePlot (default plot) for freehand strokes.
 */
function freehand(spec) {
  const strokeTo = (g, cel, x, y) => {
    if (g.last.x === x && g.last.y === y) return false;
    const pts = paint.linePoints(g.last.x, g.last.y, x, y);
    const plot = g.freePlot || spec.plot;
    for (let i = 1; i < pts.length; i++) plot(g, cel, pts[i][0], pts[i][1]);
    g.last = { x, y };
    return true;
  };
  const lineTo = (g, cel, x, y) => {
    if (g.last && g.last.x === x && g.last.y === y) return false;
    history.revertPending();
    g.touched.fill(0);
    const pts = paint.linePoints(g.anchor.x, g.anchor.y, x, y);
    // The anchor is where the previous stroke ended. For non-idempotent paints (translucent colours,
    // shading) don't apply it a second time, so polyline joints don't come out darker.
    const from = g.skipAnchor && pts.length > 1 ? 1 : 0;
    for (let i = from; i < pts.length; i++) spec.plot(g, cel, pts[i][0], pts[i][1]);
    g.last = { x, y };
    return true;
  };
  const step = (g, e) => {
    const { x, y } = cellOf(e);
    const cel = getCel();
    if (g.anchor ? lineTo(g, cel, x, y) : strokeTo(g, cel, x, y)) requestRender();
  };
  return {
    onDown(e) {
      const g = begin(spec.id, spec.label, e);
      if (!g) return;
      if (spec.setup && spec.setup(g, e) === false) { cancel(); return; }
      const { x, y } = cellOf(e);
      const cel = getCel();
      const lp = e.shift ? getLastPoint() : null;
      if (lp) { g.anchor = lp; lineTo(g, cel, x, y); }
      else {
        if (spec.freeSetup) spec.freeSetup(g, cel);
        (g.freePlot || spec.plot)(g, cel, x, y);
        g.last = { x, y };
      }
      requestRender();
    },
    onMove(e) {
      const g = G;
      if (!g || g.toolId !== spec.id) return;
      if (!alive(g)) { G = null; return; }
      step(g, e);
    },
    onUp(e) {
      const g = G;
      if (!g || g.toolId !== spec.id) return;
      if (alive(g) && e && Number.isFinite(e.x)) step(g, e);
      finish(g);
    },
    onCancel() { if (G && G.toolId === spec.id) cancel(); },
    onDeactivate() { if (G && G.toolId === spec.id) cancel(); },
    onHover(e) { trackShift(!!e?.shift, true); },
    drawOverlay(g2, vp) {
      spec.overlay?.(g2, vp);
      drawLinePreview(g2, vp, spec.id);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Pencil — with pixel-perfect mode for 1px strokes
// ---------------------------------------------------------------------------------------------
function plotColor(g, cel, x, y) {
  forFootprint(cel, x, y, g.size, g.shape, (px, py, i) => {
    if (g.touched[i]) return;
    g.touched[i] = 1;
    writeColor(cel, i, g.color);
  });
}

/** Pixel-perfect: paint (+1) or un-paint (-1) one stroke point with reference counting, so a removed
 *  L-corner restores the pixel's pre-stroke value unless another kept point (or mirror) still covers it. */
function ppPaint(g, cel, x, y, delta) {
  forFootprint(cel, x, y, 1, 'square', (px, py, i) => {
    if (delta > 0) {
      if (g.ref[i]++ === 0) writeColor(cel, i, g.color);
    } else if (g.ref[i] > 0 && --g.ref[i] === 0) {
      cel[i] = g.orig[i];
    }
  });
}
function ppPlot(g, cel, x, y) {
  const pts = g.pts;
  const tail = pts[pts.length - 1];
  if (tail && tail[0] === x && tail[1] === y) return;
  pts.push([x, y]);
  ppPaint(g, cel, x, y, 1);
  const n = pts.length;
  if (n >= 3) {
    const a = pts[n - 3], b = pts[n - 2], c = pts[n - 1];
    if ((a[0] === b[0] || a[1] === b[1]) && (c[0] === b[0] || c[1] === b[1]) && a[0] !== c[0] && a[1] !== c[1]) {
      ppPaint(g, cel, b[0], b[1], -1); // b is the corner of an "L": drop it
      pts.splice(n - 2, 1);
    }
  }
  if (pts.length > 8) pts.splice(0, pts.length - 4);
}

const translucent = (c) => { const a = c >>> 24; return a > 0 && a < 255; };

const pencil = freehand({
  id: 'pencil', label: 'Pencil',
  setup(g) { g.skipAnchor = translucent(g.color); },
  plot: plotColor,
  freeSetup(g, cel) {
    if (getToolOption('pencil', 'pixelPerfect') && g.size === 1) {
      g.orig = cel.slice();
      g.ref = new Int32Array(g.w * g.h);
      g.pts = [];
      g.freePlot = ppPlot;
    }
  },
});

// ---------------------------------------------------------------------------------------------
// Eraser
// ---------------------------------------------------------------------------------------------
const eraser = freehand({
  id: 'eraser', label: 'Eraser',
  setup(g) {
    // "Erase only primary colour": left button matches the primary, right button the secondary.
    g.match = getToolOption('eraser', 'erasePrimaryOnly') ? g.color : null;
  },
  plot(g, cel, x, y) {
    forFootprint(cel, x, y, g.size, g.shape, (px, py, i) => {
      if (g.touched[i]) return;
      if (g.match !== null && cel[i] !== g.match) return;
      g.touched[i] = 1;
      cel[i] = 0;
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Dither brush
// ---------------------------------------------------------------------------------------------
const dither = freehand({
  id: 'dither', label: 'Dither',
  setup(g) {
    g.pattern = getToolOption('dither', 'pattern') || 'checker';
    g.level = getToolOption('dither', 'level');
    g.fillOff = !!getToolOption('dither', 'fillOff');
    g.offColor = (g.button === 2 ? state.primary : state.secondary) >>> 0;
    g.skipAnchor = translucent(g.color) || (g.fillOff && translucent(g.offColor));
  },
  plot(g, cel, x, y) {
    const { width: w, height: h } = state.doc;
    const [cx, cy] = paint.wrapXY(x, y);
    forFootprint(cel, x, y, g.size, g.shape, (px, py, i) => {
      if (g.touched[i]) return;
      g.touched[i] = 1;
      // Symmetry: mirrored copies sample the mirrored pattern (on an even-sized doc the raw pattern has
      // the opposite parity across the axis, so the copies came out empty).
      let qx = px, qy = py;
      if (state.symmetry.x && (px < w / 2) !== (cx < w / 2)) qx = w - 1 - px;
      if (state.symmetry.y && (py < h / 2) !== (cy < h / 2)) qy = h - 1 - py;
      if (ditherOn(g.pattern, g.level, qx, qy)) writeColor(cel, i, g.color);
      else if (g.fillOff) writeColor(cel, i, g.offColor);
    });
  },
  overlay: drawDitherPreview,
});

// ---------------------------------------------------------------------------------------------
// Shade brush
// ---------------------------------------------------------------------------------------------
const shade = freehand({
  id: 'shade', label: 'Shade',
  setup(g) {
    const mode = getToolOption('shade', 'mode') || 'darken';
    let dir = mode === 'darken' || mode === 'palette-down' ? -1 : 1;
    if (g.button === 2) dir = -dir;
    g.skipAnchor = true;
    g.cache = new Map(); // source color -> shaded color (stays valid across Shift-line previews)
    if (mode === 'palette-down' || mode === 'palette-up') {
      const ramp = paletteRamp(state.doc.palette);
      if (ramp.length < 2) {
        toast('Palette shading needs at least 2 palette colors', { type: 'warn' });
        return false;
      }
      g.shadeFn = (c) => paletteStep(c, dir, ramp);
    } else {
      const amount = clamp(num(getToolOption('shade', 'amount'), 10), 1, 50);
      g.shadeFn = (c) => shadeColor(c, dir, amount);
    }
  },
  plot(g, cel, x, y) {
    forFootprint(cel, x, y, g.size, g.shape, (px, py, i) => {
      if (g.touched[i]) return;
      g.touched[i] = 1;
      const c = cel[i];
      if ((c >>> 24) === 0) return; // transparent pixels are untouched
      let out = g.cache.get(c);
      if (out === undefined) { out = g.shadeFn(c) >>> 0; g.cache.set(c, out); }
      cel[i] = out;
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Spray (airbrush)
// ---------------------------------------------------------------------------------------------
const SPRAY_MS = 30;
function sprayRadius() { return clamp(Math.round(num(getToolOption('spray', 'radius'), 6)), 1, 32); }
function sprayTick(g) {
  const cel = getCel();
  const R = sprayRadius() + 0.5;
  const density = clamp(num(getToolOption('spray', 'density'), 30), 1, 100);
  const count = Math.max(1, Math.round(Math.PI * R * R * (density / 100) * 0.12));
  const cx = g.pos.x + 0.5, cy = g.pos.y + 0.5;
  const a = g.color >>> 24;
  const mode = a === 255 ? 'replace' : a === 0 ? 'erase' : 'blend'; // translucent colors build up like an airbrush
  for (let k = 0; k < count; k++) {
    const ang = Math.random() * Math.PI * 2, rad = R * Math.sqrt(Math.random());
    const px = Math.floor(cx + Math.cos(ang) * rad), py = Math.floor(cy + Math.sin(ang) * rad);
    paint.stamp(cel, px, py, g.color, { size: 1, shape: 'square', mode });
  }
  g.lastTick = performance.now();
}
const spray = {
  onDown(e) {
    const g = begin('spray', 'Spray', e);
    if (!g) return;
    g.pos = cellOf(e);
    sprayTick(g);
    g.timer = setInterval(() => {
      if (!alive(g)) { clearInterval(g.timer); g.timer = 0; if (G === g) G = null; return; }
      sprayTick(g);
      requestRender();
    }, SPRAY_MS);
    requestRender();
  },
  onMove(e) {
    const g = G;
    if (!g || g.toolId !== 'spray') return;
    if (!alive(g)) { if (g.timer) clearInterval(g.timer); G = null; return; }
    g.pos = cellOf(e);
    if (performance.now() - g.lastTick >= SPRAY_MS) sprayTick(g);
    requestRender();
  },
  onUp() { if (G && G.toolId === 'spray') finish(G); },
  onCancel() { if (G && G.toolId === 'spray') cancel(); },
  onDeactivate() { if (G && G.toolId === 'spray') cancel(); },
  onHover() { requestRender(); },
  drawOverlay(g2, vp) {
    if (!state.doc) return;
    const p = G && G.toolId === 'spray' ? G.pos : state.hover;
    if (!p) return;
    const z = vp.zoom, R = (sprayRadius() + 0.5) * z;
    const centres = paint.mirrorPoints(p.x, p.y);
    g2.save();
    centres.forEach(([x, y], k) => {
      const [sx, sy] = vp.toScreen(x, y);
      const cx = sx + z / 2, cy = sy + z / 2;
      g2.setLineDash(k === 0 ? [] : [4, 4]);
      g2.beginPath(); g2.arc(cx, cy, R, 0, Math.PI * 2);
      g2.lineWidth = 3; g2.strokeStyle = 'rgba(0,0,0,0.45)'; g2.stroke();
      g2.lineWidth = 1.25; g2.strokeStyle = 'rgba(255,255,255,0.95)'; g2.stroke();
      if (k === 0) { // centre tick
        const t = Math.max(3, Math.min(6, z / 2));
        g2.setLineDash([]);
        g2.beginPath(); g2.moveTo(cx - t, cy); g2.lineTo(cx + t, cy); g2.moveTo(cx, cy - t); g2.lineTo(cx, cy + t);
        g2.lineWidth = 3; g2.strokeStyle = 'rgba(0,0,0,0.45)'; g2.stroke();
        g2.lineWidth = 1.25; g2.strokeStyle = 'rgba(255,255,255,0.95)'; g2.stroke();
      }
    });
    g2.restore();
  },
};

// ---------------------------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------------------------
function cssColor(c, k = 1) {
  const { r, g, b, a } = unpack(c >>> 0);
  return `rgba(${r},${g},${b},${((a / 255) * k).toFixed(3)})`;
}

/** Shift held + hovering: preview the straight line from the last stroke point. */
function drawLinePreview(g2, vp, toolId) {
  if (G || !shiftHeld || !state.doc) return;
  const hv = state.hover, lp = getLastPoint();
  if (!hv || !lp) return;
  const z = vp.zoom;
  const pts = paint.linePoints(lp.x, lp.y, hv.x, hv.y);
  g2.save();
  if (z >= 3 && pts.length <= 4096) {
    const prim = state.primary >>> 0;
    g2.fillStyle = (toolId === 'pencil' || toolId === 'dither') && (prim >>> 24) > 0
      ? cssColor(prim, 0.5) : 'rgba(255,91,55,0.35)';
    for (const [x, y] of pts) { const [sx, sy] = vp.toScreen(x, y); g2.fillRect(sx, sy, z, z); }
  }
  const [ax, ay] = vp.toScreen(lp.x, lp.y), [bx, by] = vp.toScreen(hv.x, hv.y);
  const h = z / 2;
  g2.beginPath(); g2.moveTo(ax + h, ay + h); g2.lineTo(bx + h, by + h);
  g2.lineWidth = 3; g2.strokeStyle = 'rgba(0,0,0,0.45)'; g2.stroke();
  g2.setLineDash([4, 3]); g2.lineWidth = 1; g2.strokeStyle = 'rgba(255,255,255,0.95)'; g2.stroke();
  g2.setLineDash([]);
  for (const [px, py] of [[ax, ay], [bx, by]]) {
    g2.lineWidth = 1; g2.strokeStyle = 'rgba(255,255,255,0.95)';
    g2.strokeRect(px + 0.5, py + 0.5, Math.max(2, z - 1), Math.max(2, z - 1));
  }
  // length / angle readout
  const dx = hv.x - lp.x, dy = hv.y - lp.y;
  const len = Math.max(Math.abs(dx), Math.abs(dy)) + 1;
  let ang = Math.round((Math.atan2(-dy, dx) * 180) / Math.PI); if (ang < 0) ang += 360;
  const label = `${len}px  ${ang}°`;
  g2.font = '11px "JetBrains Mono", ui-monospace, monospace';
  const tw = g2.measureText(label).width + 10, th = 18;
  let tx = bx + z + 10, ty = by - th - 4;
  if (tx + tw > vp.width - 4) tx = bx - tw - 10;
  if (ty < 4) ty = by + z + 6;
  g2.fillStyle = 'rgba(20,20,24,0.86)';
  g2.beginPath();
  if (g2.roundRect) g2.roundRect(tx, ty, tw, th, 4); else g2.rect(tx, ty, tw, th);
  g2.fill();
  g2.fillStyle = '#fff'; g2.textBaseline = 'middle';
  g2.fillText(label, tx + 5, ty + th / 2 + 0.5);
  g2.restore();
}

/** Dither brush: show which cells of the footprint the pattern will paint. */
function drawDitherPreview(g2, vp) {
  const hv = state.hover;
  if (!hv || !state.doc || vp.zoom < 3 || (G && G.toolId === 'dither' && G.anchor)) return;
  const z = vp.zoom;
  const pattern = getToolOption('dither', 'pattern') || 'checker';
  const level = getToolOption('dither', 'level');
  const fillOff = !!getToolOption('dither', 'fillOff');
  const onCss = (state.primary >>> 24) ? cssColor(state.primary, 0.7) : 'rgba(255,255,255,0.5)';
  const offCss = fillOff ? ((state.secondary >>> 24) ? cssColor(state.secondary, 0.7) : 'rgba(255,255,255,0.5)') : null;
  const inset = Math.max(1, Math.round(z * 0.22));
  g2.save();
  for (const [dx, dy] of paint.brushOffsets(state.brush.size, state.brush.shape)) {
    const [wx, wy] = paint.wrapXY(hv.x + dx, hv.y + dy);
    if (!paint.inBounds(wx, wy)) continue;
    const on = ditherOn(pattern, level, wx, wy);
    if (!on && !offCss) continue;
    const [sx, sy] = vp.toScreen(hv.x + dx, hv.y + dy);
    g2.fillStyle = 'rgba(0,0,0,0.35)';
    g2.fillRect(sx + inset - 1, sy + inset - 1, z - 2 * inset + 2, z - 2 * inset + 2);
    g2.fillStyle = on ? onCss : offCss;
    g2.fillRect(sx + inset, sy + inset, z - 2 * inset, z - 2 * inset);
  }
  g2.restore();
}

// Shift state for the line preview (tracked passively; this is not a shortcut handler).
let shiftHeld = false;
function trackShift(v, fromHover = false) {
  const changed = v !== shiftHeld;
  shiftHeld = v;
  if ((changed || (fromHover && v)) && LINE_TOOLS.has(state.tool)) requestRender();
}

// ---------------------------------------------------------------------------------------------
// Brush size / shape commands
// ---------------------------------------------------------------------------------------------
const nextSize = (s) => s + (s < 10 ? 1 : s < 24 ? 2 : 4);
const prevSize = (s) => s - (s <= 10 ? 1 : s <= 24 ? 2 : 4);

// ---------------------------------------------------------------------------------------------
export function init() {
  registerTool({
    id: 'pencil', label: 'Pencil', icon: ICON.pencil, shortcut: 'B', group: 'draw', order: 10, usesBrush: true,
    options: [
      { key: 'pixelPerfect', label: 'Pixel perfect', type: 'toggle', default: false,
        title: 'Remove L-shaped corner pixels while drawing 1px strokes' },
    ],
    ...pencil,
  });
  registerTool({
    id: 'eraser', label: 'Eraser', icon: ICON.eraser, shortcut: 'E', group: 'draw', order: 20, usesBrush: true,
    options: [
      { key: 'erasePrimaryOnly', label: 'Erase only primary color', type: 'toggle', default: false,
        title: 'Only erase pixels matching the primary color (right button: secondary color)' },
    ],
    ...eraser,
  });
  registerTool({
    id: 'spray', label: 'Spray', icon: ICON.spray, shortcut: 'A', group: 'draw', order: 30, usesBrush: false,
    options: [
      { key: 'radius', label: 'Radius', type: 'range', min: 1, max: 32, step: 1, default: 6 },
      { key: 'density', label: 'Density', type: 'range', min: 1, max: 100, step: 1, default: 30, unit: '%' },
    ],
    ...spray,
  });
  const ditherDef = {
    id: 'dither', label: 'Dither brush', icon: ICON.dither, shortcut: 'N', group: 'draw', order: 40, usesBrush: true,
    options: [
      { key: 'pattern', label: 'Pattern', type: 'select', choices: DITHER_PATTERNS, default: 'checker' },
      { key: 'level', label: 'Level', type: 'range', min: 1, max: 15, step: 1, default: 8,
        format: (v) => `${Math.round(v)}/16`,
        title: 'Bayer 4×4 threshold (1 = sparse, 15 = dense)',
        // only shown for the Bayer pattern (options bar reads `hidden` when it builds)
        get hidden() { return getToolOption('dither', 'pattern') !== 'bayer'; } },
      { key: 'fillOff', label: 'Fill gaps with secondary', type: 'toggle', default: false,
        title: 'Paint the pattern’s “off” cells with the secondary color (primary when using the right button)' },
    ],
    ...dither,
  };
  registerTool(ditherDef);
  registerTool({
    id: 'shade', label: 'Shade brush', icon: ICON.shade, shortcut: 'U', group: 'draw', order: 50, usesBrush: true,
    options: [
      { key: 'mode', label: 'Mode', type: 'select', default: 'darken', choices: [
        { value: 'darken', label: 'Darken' },
        { value: 'lighten', label: 'Lighten' },
        { value: 'palette-down', label: 'Palette: darker' },
        { value: 'palette-up', label: 'Palette: lighter' },
      ], title: 'Right button shades in the opposite direction' },
      { key: 'amount', label: 'Amount', type: 'range', min: 1, max: 50, step: 1, default: 10, unit: '%',
        title: 'Lightness shift per stroke (Darken / Lighten modes)' },
    ],
    ...shade,
  });

  // The Bayer level only applies to the Bayer pattern: setting a level selects Bayer, and switching
  // to / from Bayer re-registers the tool so option UIs rebuild and show / hide the Level slider.
  let wasBayer = getToolOption('dither', 'pattern') === 'bayer';
  bus.on('tooloptions:changed', ({ toolId, key } = {}) => {
    if (toolId !== 'dither') return;
    if (key === 'level' && getToolOption('dither', 'pattern') !== 'bayer') setToolOption('dither', 'pattern', 'bayer');
    if (key === 'pattern') {
      const isBayer = getToolOption('dither', 'pattern') === 'bayer';
      if (isBayer !== wasBayer) { wasBayer = isBayer; registerTool(ditherDef); }
    }
  });
  // A new document replaces everything: drop any in-flight stroke state.
  bus.on('doc:new', () => { if (G) { if (G.timer) clearInterval(G.timer); G = null; } });

  registerCommand({
    id: 'brush.bigger', label: 'Increase brush size', shortcut: ']', icon: ICON.bigger,
    keywords: 'brush size larger bigger grow increase',
    enabled: () => state.brush.size < 64,
    run: () => setBrush({ size: Math.min(64, nextSize(state.brush.size)) }),
  });
  registerCommand({
    id: 'brush.smaller', label: 'Decrease brush size', shortcut: '[', icon: ICON.smaller,
    keywords: 'brush size smaller shrink decrease',
    enabled: () => state.brush.size > 1,
    run: () => setBrush({ size: Math.max(1, prevSize(state.brush.size)) }),
  });
  registerCommand({
    id: 'brush.toggleShape', label: 'Round brush', icon: ICON.shape,
    keywords: 'brush shape toggle circle round square tip',
    checked: () => state.brush.shape === 'circle',
    run: () => setBrush({ shape: state.brush.shape === 'circle' ? 'square' : 'circle' }),
  });
  addMenuItem('edit', { command: 'brush.bigger', group: 'brush', order: 10, submenu: 'Brush' });
  addMenuItem('edit', { command: 'brush.smaller', group: 'brush', order: 20, submenu: 'Brush' });
  addMenuItem('edit', { command: 'brush.toggleShape', group: 'brush', order: 30, submenu: 'Brush' });

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', (ev) => { if (ev.key === 'Shift') trackShift(true); }, { passive: true });
    window.addEventListener('keyup', (ev) => { if (ev.key === 'Shift') trackShift(false); }, { passive: true });
    window.addEventListener('blur', () => trackShift(false));
  }
}
