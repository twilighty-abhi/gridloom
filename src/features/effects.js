// Gridloom Studio — Adjustments, effects & generators.
// Image ▸ Adjust / Effects / Generate. Every filter is a PURE function
//   fn(u32, w, h, params) -> new Uint32Array(w*h)
// exported in `effects` / `generators` (tests assert pixels on them). The shared
// dialog runner (`runEffectDialog`) previews live on the canvas through
// history.beginPixels / revertPending, and commits as ONE undo step.
import {
  state, bus, history, paint, requestRender, h, svgIcon, openDialog, toast,
  registerCommand, addMenuItem, rgbToHsl, hslToRgb, luminance, blendPixel, lerpColor, colorDistance,
  hexToPacked, packedToCss, activeLayer, activeFrame, getLayer, getFrame, getCel, celKey,
  editCels, selectionAllows, setPlaying, uid,
} from '../core/index.js';

// =====================================================================================
// small helpers
// =====================================================================================
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
const mod = (a, n) => ((a % n) + n) % n;
const toInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? clamp(n, lo, hi) : d; };
const cR = (c) => c & 255, cG = (c) => (c >>> 8) & 255, cB = (c) => (c >>> 16) & 255, cA = (c) => c >>> 24;
const pack = (r, g, b, a) => (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N8 = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Seeded PRNG: mulberry32(seed) -> () => float in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function mix32(x) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}
/** Stateless hash of an integer lattice point -> [0, 1). Position-stable (independent of scan order). */
export function ihash(x, y, seed) {
  return mix32(mix32(mix32((seed | 0) ^ 0x5bd1e995) ^ (x | 0)) ^ (y | 0)) / 4294967296;
}
const seedMix = (seed, i) => mix32((seed | 0) ^ Math.imul(i + 1, 0x9e3779b1));

/** Map every non-transparent colour through fn (cached per unique colour — pixel art has few). */
function mapColors(src, fn) {
  const out = new Uint32Array(src.length);
  const cache = new Map();
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (cA(c) === 0) { out[i] = c; continue; }
    let r = cache.get(c);
    if (r === undefined) { r = fn(c) >>> 0; cache.set(c, r); }
    out[i] = r;
  }
  return out;
}

function opaquePalette(palette) {
  return [...new Set((palette || []).map((c) => c >>> 0))].filter((c) => cA(c) > 0);
}
const byLuminance = (cols) => cols.slice().sort((a, b) => luminance(a) - luminance(b));

function paletteMatcher(palette) {
  const pal = opaquePalette(palette);
  const pr = pal.map(cR), pg = pal.map(cG), pb = pal.map(cB);
  return {
    pal, pr, pg, pb,
    nearest(r, g, b) {
      let best = 0, bd = Infinity;
      for (let i = 0; i < pal.length; i++) {
        const dr = r - pr[i], dg = g - pg[i], db = b - pb[i], rm = (r + pr[i]) / 2;
        const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    },
  };
}

// =====================================================================================
// ADJUSTMENTS (pure)
// =====================================================================================
export function hsl(src, w, h, p = {}) {
  const dh = Number(p.hue) || 0, ds = clamp((Number(p.saturation) || 0) / 100, -1, 1), dl = clamp((Number(p.lightness) || 0) / 100, -1, 1);
  if (!p.colorize && !dh && !ds && !dl) return src.slice();
  return mapColors(src, (c) => {
    let { h: H, s: S, l: L } = rgbToHsl(cR(c), cG(c), cB(c));
    if (p.colorize) { H = mod(dh, 360); S = clamp(0.5 + ds * 0.5, 0, 1); }
    else {
      H = mod(H + dh, 360);
      S = ds >= 0 ? S + (1 - S) * ds : S * (1 + ds);
    }
    L = dl >= 0 ? L + (1 - L) * dl : L * (1 + dl);
    const o = hslToRgb(H, clamp(S, 0, 1), clamp(L, 0, 1));
    return pack(clamp8(o.r), clamp8(o.g), clamp8(o.b), cA(c));
  });
}

export function brightnessContrast(src, w, h, p = {}) {
  const B = clamp(Number(p.brightness) || 0, -100, 100) * 2.55;
  const C = clamp(Number(p.contrast) || 0, -100, 100) * 2.55;
  if (!B && !C) return src.slice();
  const f = (259 * (C + 255)) / (255 * (259 - C));
  const ch = (v) => clamp8(f * (v - 128) + 128 + B);
  return mapColors(src, (c) => pack(ch(cR(c)), ch(cG(c)), ch(cB(c)), cA(c)));
}

export function invert(src) {
  return mapColors(src, (c) => pack(255 - cR(c), 255 - cG(c), 255 - cB(c), cA(c)));
}

export function grayscale(src) {
  return mapColors(src, (c) => {
    const y = clamp8(0.2126 * cR(c) + 0.7152 * cG(c) + 0.0722 * cB(c));
    return pack(y, y, y, cA(c));
  });
}

export function posterize(src, w, h, p = {}) {
  const n = toInt(p.levels, 2, 256, 4);
  const q = (v) => clamp8(Math.round((Math.round((v * (n - 1)) / 255) * 255) / (n - 1)));
  return mapColors(src, (c) => pack(q(cR(c)), q(cG(c)), q(cB(c)), cA(c)));
}

export function alphaThreshold(src, w, h, p = {}) {
  const t = toInt(p.threshold, 1, 255, 128);
  const out = new Uint32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    out[i] = cA(c) < t ? 0 : (c | 0xff000000) >>> 0;
  }
  return out;
}

const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export function colorBalance(src, w, h, p = {}) {
  const r0 = clamp(Number(p.cyanRed) || 0, -100, 100) * 1.28;
  const g0 = clamp(Number(p.magentaGreen) || 0, -100, 100) * 1.28;
  const b0 = clamp(Number(p.yellowBlue) || 0, -100, 100) * 1.28;
  if (!r0 && !g0 && !b0) return src.slice();
  const tone = p.tone || 'midtones';
  return mapColors(src, (c) => {
    const r = cR(c), g = cG(c), b = cB(c);
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const wgt = tone === 'shadows' ? 1 - smooth(0.05, 0.6, l)
      : tone === 'highlights' ? smooth(0.4, 0.95, l)
        : tone === 'midtones' ? 1 - Math.abs(2 * l - 1) * 0.85 : 1;
    let nr = r + r0 * wgt, ng = g + g0 * wgt, nb = b + b0 * wgt;
    if (p.preserve) {
      const l1 = (0.2126 * clamp(nr, 0, 255) + 0.7152 * clamp(ng, 0, 255) + 0.0722 * clamp(nb, 0, 255)) / 255;
      const d = (l - l1) * 255; nr += d; ng += d; nb += d;
    }
    return pack(clamp8(nr), clamp8(ng), clamp8(nb), cA(c));
  });
}

/** Map to the nearest palette colour. p.dither: 'none' | 'ordered' (Bayer 4×4) | 'fs' (Floyd–Steinberg). */
export function mapPalette(src, w, h, p = {}) {
  const m = paletteMatcher(p.palette);
  const out = src.slice();
  if (!m.pal.length) return out;
  const mode = p.dither || 'none';
  const k = clamp((p.strength ?? 100) / 100, 0, 1);
  const put = (i, idx, a) => { const c = m.pal[idx]; out[i] = ((c & 0xffffff) | (Math.min(a, cA(c)) << 24)) >>> 0; };
  if (mode === 'ordered') {
    const spread = 80 * k;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, c = src[i], a = cA(c);
      if (!a) continue;
      const off = ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5) * spread;
      put(i, m.nearest(clamp(cR(c) + off, 0, 255), clamp(cG(c) + off, 0, 255), clamp(cB(c) + off, 0, 255)), a);
    }
    return out;
  }
  if (mode === 'fs') {
    const n = w * h;
    const er = new Float32Array(n), eg = new Float32Array(n), eb = new Float32Array(n);
    const spread = (x, y, f, dr, dg, db) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const j = y * w + x;
      if (!cA(src[j])) return;
      er[j] += dr * f; eg[j] += dg * f; eb[j] += db * f;
    };
    for (let y = 0; y < h; y++) {
      const ltr = (y & 1) === 0, dir = ltr ? 1 : -1;
      for (let xi = 0; xi < w; xi++) {
        const x = ltr ? xi : w - 1 - xi, i = y * w + x, c = src[i], a = cA(c);
        if (!a) continue;
        const r = clamp(cR(c) + er[i], 0, 255), g = clamp(cG(c) + eg[i], 0, 255), b = clamp(cB(c) + eb[i], 0, 255);
        const idx = m.nearest(r, g, b);
        put(i, idx, a);
        const dr = (r - m.pr[idx]) * k, dg = (g - m.pg[idx]) * k, db = (b - m.pb[idx]) * k;
        spread(x + dir, y, 7 / 16, dr, dg, db);
        spread(x - dir, y + 1, 3 / 16, dr, dg, db);
        spread(x, y + 1, 5 / 16, dr, dg, db);
        spread(x + dir, y + 1, 1 / 16, dr, dg, db);
      }
    }
    return out;
  }
  return mapColors(src, (c) => {
    const c2 = m.pal[m.nearest(cR(c), cG(c), cB(c))];
    return ((c2 & 0xffffff) | (Math.min(cA(c), cA(c2)) << 24)) >>> 0;
  });
}

// =====================================================================================
// EFFECTS (pure)
// =====================================================================================
/** Outline. p: { mode 'outside'|'inside', color, connectivity 4|8, thickness 1..8, only, wrap } */
export function outline(src, w, h, p = {}) {
  const n = w * h, nb = Number(p.connectivity) === 8 ? N8 : N4, wrap = !!p.wrap;
  const col = (p.color ?? 0xff000000) >>> 0, thick = toInt(p.thickness ?? 1, 1, 8, 1);
  const solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) solid[i] = cA(src[i]) ? 1 : 0;
  const at = (arr, x, y) => {
    if (wrap) { x = mod(x, w); y = mod(y, h); } else if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    return arr[y * w + x];
  };
  const ring = new Uint8Array(n);
  let cur = solid;
  for (let t = 0; t < thick; t++) {
    const next = cur.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (p.mode === 'inside') {
        if (!cur[i]) continue;
        for (const [dx, dy] of nb) if (!at(cur, x + dx, y + dy)) { next[i] = 0; ring[i] = 1; break; }
      } else {
        if (cur[i]) continue;
        for (const [dx, dy] of nb) if (at(cur, x + dx, y + dy)) { next[i] = 1; ring[i] = 1; break; }
      }
    }
    cur = next;
  }
  const out = p.only ? new Uint32Array(n) : src.slice();
  for (let i = 0; i < n; i++) if (ring[i]) out[i] = col;
  return out;
}

/** Drop shadow behind existing pixels. p: { dx, dy, color, opacity 0..100, wrap } */
export function dropShadow(src, w, h, p = {}) {
  const dx = toInt(p.dx ?? 1, -256, 256, 1), dy = toInt(p.dy ?? 1, -256, 256, 1), wrap = !!p.wrap;
  const base = (p.color ?? 0xff000000) >>> 0;
  const col = ((base & 0xffffff) | (Math.round(cA(base) * clamp((p.opacity ?? 100) / 100, 0, 1)) << 24)) >>> 0;
  const out = src.slice();
  if (!cA(col) || (!dx && !dy)) return out;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = cA(src[i]);
    if (a === 255) continue;
    let sx = x - dx, sy = y - dy;
    if (wrap) { sx = mod(sx, w); sy = mod(sy, h); } else if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
    if (!cA(src[sy * w + sx])) continue;
    out[i] = a === 0 ? col : blendPixel(col, src[i]);
  }
  return out;
}

/** Colour noise on opaque pixels. p: { amount 0..100, mono, seed } */
export function noise(src, w, h, p = {}) {
  const amt = clamp(Number(p.amount ?? 20), 0, 100) * 1.28, seed = p.seed | 0;
  const out = src.slice();
  if (!amt) return out;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = src[i];
    if (!cA(c)) continue;
    let dr, dg, db;
    if (p.mono) dr = dg = db = (ihash(x, y, seed) * 2 - 1) * amt;
    else {
      dr = (ihash(x, y, seed) * 2 - 1) * amt;
      dg = (ihash(x, y, seed ^ 0x2545f491) * 2 - 1) * amt;
      db = (ihash(x, y, seed ^ 0x6c8e9cf5) * 2 - 1) * amt;
    }
    out[i] = pack(clamp8(cR(c) + dr), clamp8(cG(c) + dg), clamp8(cB(c) + db), cA(c));
  }
  return out;
}

/** Pixelate: average colour per block (alpha-weighted). Blocks whose opaque coverage is below
 *  p.coverage % (default 30) become transparent. p: { size, coverage, originX, originY } */
export function pixelate(src, w, h, p = {}) {
  const s = toInt(p.size, 1, 512, 4);
  const cov = clamp((p.coverage ?? 30) / 100, 0.01, 1);
  const out = src.slice();
  if (s < 2) return out;
  const ox = mod(p.originX | 0, s), oy = mod(p.originY | 0, s);
  for (let by = oy - s; by < h; by += s) for (let bx = ox - s; bx < w; bx += s) {
    const x0 = Math.max(0, bx), y0 = Math.max(0, by), x1 = Math.min(w, bx + s), y1 = Math.min(h, by + s);
    if (x0 >= x1 || y0 >= y1) continue;
    let n = 0, cnt = 0, sr = 0, sg = 0, sb = 0, sa = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      n++;
      const c = src[y * w + x], a = cA(c);
      if (!a) continue;
      cnt++; sr += cR(c) * a; sg += cG(c) * a; sb += cB(c) * a; sa += a;
    }
    const col = cnt >= n * cov - 1e-9 && sa > 0
      ? pack(Math.round(sr / sa), Math.round(sg / sa), Math.round(sb / sa), Math.round(sa / cnt)) : 0;
    for (let y = y0; y < y1; y++) out.fill(col, y * w + x0, y * w + x1);
  }
  return out;
}

/** Scanlines: darken every Nth row/column. p: { every, thickness, darken 0..100, offset, direction 'rows'|'cols' } */
export function scanlines(src, w, h, p = {}) {
  const every = toInt(p.every, 2, 256, 2);
  const thick = clamp(toInt(p.thickness ?? 1, 1, 255, 1), 1, every - 1);
  const off = p.offset | 0, f = 1 - clamp((p.darken ?? 35) / 100, 0, 1), cols = p.direction === 'cols';
  const out = src.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = src[i];
    if (!cA(c) || mod((cols ? x : y) - off, every) >= thick) continue;
    out[i] = pack(clamp8(cR(c) * f), clamp8(cG(c) * f), clamp8(cB(c) * f), cA(c));
  }
  return out;
}

/** Remove isolated pixels. p.mode 'orphans' (no opaque neighbour -> cleared; p.holes fills 1px holes)
 *  | 'stray' (no same-colour neighbour -> majority neighbour colour). p: { connectivity, wrap } */
export function despeckle(src, w, h, p = {}) {
  const nb = Number(p.connectivity) === 4 ? N4 : N8, wrap = !!p.wrap, stray = p.mode === 'stray';
  const out = src.slice();
  const get = (x, y) => {
    if (wrap) return src[mod(y, h) * w + mod(x, w)];
    return x < 0 || y < 0 || x >= w || y >= h ? undefined : src[y * w + x];
  };
  const norm = (c) => (cA(c) ? c : 0);
  const keys = new Uint32Array(8), cnts = new Uint8Array(8);
  let nk = 0;
  const tally = (v) => { for (let j = 0; j < nk; j++) if (keys[j] === v) { cnts[j]++; return; } keys[nk] = v; cnts[nk++] = 1; };
  const majority = () => { let b = 0; for (let j = 1; j < nk; j++) if (cnts[j] > cnts[b]) b = j; return keys[b]; };
  const nbn = nb.length;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = norm(src[i]);
    nk = 0;
    if (stray) {
      let same = false;
      for (let q = 0; q < nbn; q++) {
        const v = get(x + nb[q][0], y + nb[q][1]); if (v === undefined) continue;
        const k = norm(v);
        if (k === c) { same = true; break; }
        tally(k);
      }
      if (!same && nk) out[i] = majority();
    } else if (c) {
      let any = false;
      for (let q = 0; q < nbn; q++) { const v = get(x + nb[q][0], y + nb[q][1]); if (v !== undefined && cA(v)) { any = true; break; } }
      if (!any) out[i] = 0;
    } else if (p.holes) {
      let all = true;
      for (let q = 0; q < nbn; q++) {
        const v = get(x + nb[q][0], y + nb[q][1]); if (v === undefined) continue;
        if (!cA(v)) { all = false; break; }
        tally(v);
      }
      if (all && nk) out[i] = majority();
    }
  }
  return out;
}

// =====================================================================================
// GENERATORS (pure: (u32, w, h, p) -> new Uint32Array(w*h); transparent = nothing generated)
// Colours: p.colorA (primary), p.colorB (secondary, 0 = none). p.wrap -> seamless where feasible.
// =====================================================================================
/** Split [0, len) into n near-equal cells; returns cell index of coordinate x (seamless when wrapped). */
const cellOf = (x, len, n) => Math.floor((x * n) / len);

export function genNoise(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const dens = clamp((p.density ?? 25) / 100, 0, 1), g = toInt(p.grain ?? 1, 1, 64, 1), seed = p.seed | 0;
  const cols = p.colors && p.colors.length ? p.colors.map((c) => c >>> 0) : [(p.colorA ?? 0xff000000) >>> 0];
  const nx = Math.max(1, Math.round(w / g)), ny = Math.max(1, Math.round(h / g));
  for (let y = 0; y < h; y++) {
    const cy = p.wrap ? cellOf(y, h, ny) : Math.floor(y / g);
    for (let x = 0; x < w; x++) {
      const cx = p.wrap ? cellOf(x, w, nx) : Math.floor(x / g);
      if (ihash(cx, cy, seed) >= dens) continue;
      out[y * w + x] = cols.length === 1 ? cols[0] : cols[Math.floor(ihash(cx, cy, seed ^ 0x51ed27) * cols.length)];
    }
  }
  return out;
}

export function genChecker(src, w, h, p = {}) {
  const out = new Uint32Array(w * h), s = toInt(p.size, 1, 1024, 4);
  const a = (p.colorA ?? 0xff000000) >>> 0, b = (p.colorB ?? 0) >>> 0;
  const nx = 2 * Math.max(1, Math.round(w / (2 * s))), ny = 2 * Math.max(1, Math.round(h / (2 * s)));
  for (let y = 0; y < h; y++) {
    const cy = p.wrap ? cellOf(y, h, ny) : Math.floor(y / s);
    for (let x = 0; x < w; x++) {
      const cx = p.wrap ? cellOf(x, w, nx) : Math.floor(x / s);
      out[y * w + x] = (cx + cy) & 1 ? b : a;
    }
  }
  return out;
}

/** p.direction: 'h' | 'v' | 'd1' (╱) | 'd2' (╲); p.widthA / p.widthB */
export function genStripes(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const A = toInt(p.widthA, 1, 512, 2), B = toInt(p.widthB, 1, 512, 2), P = A + B;
  const ca = (p.colorA ?? 0xff000000) >>> 0, cb = (p.colorB ?? 0) >>> 0, dir = p.direction || 'h';
  const nx = Math.max(1, Math.round(w / P)), ny = Math.max(1, Math.round(h / P));
  const ux = (x) => (p.wrap ? Math.floor((x * nx * P) / w) : x);
  const uy = (y) => (p.wrap ? Math.floor((y * ny * P) / h) : y);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = dir === 'v' ? ux(x) : dir === 'd1' ? ux(x) + uy(y) : dir === 'd2' ? ux(x) - uy(y) : uy(y);
    out[y * w + x] = mod(u, P) < A ? ca : cb;
  }
  return out;
}

function keepMainBody(g, W, H) {
  const lab = new Int32Array(W * H).fill(-1), sizes = [];
  for (let s = 0; s < W * H; s++) {
    if (!g[s] || lab[s] >= 0) continue;
    const id = sizes.length; let n = 0; const st = [s]; lab[s] = id;
    while (st.length) {
      const i = st.pop(); n++;
      const x = i % W, y = (i / W) | 0;
      for (const [dx, dy] of N4) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const j = Y * W + X; if (g[j] && lab[j] < 0) { lab[j] = id; st.push(j); }
      }
    }
    sizes.push(n);
  }
  if (sizes.length <= 1) return;
  let big = 0; for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[big]) big = i;
  let mirror = big;
  for (let i = 0; i < W * H; i++) if (lab[i] === big) { const x = i % W, y = (i / W) | 0; mirror = lab[y * W + (W - 1 - x)]; break; }
  for (let i = 0; i < W * H; i++) if (g[i] && lab[i] !== big && lab[i] !== mirror) g[i] = 0;
}

function spriteColours(palette, rnd, fbA, fbB) {
  let cols = byLuminance(opaquePalette(palette).filter((c) => cA(c) === 255));
  if (cols.length < 2) cols = byLuminance([...new Set([fbA >>> 0, fbB >>> 0, 0xff000000, 0xffffffff])].filter((c) => cA(c)));
  const dark = cols[0], light0 = cols[cols.length - 1];
  const pool = cols.length > 2 ? cols.slice(1) : cols.slice(-1);
  const body = pool[Math.floor(rnd() * pool.length)];
  const lb = luminance(body), { r, g, b } = { r: cR(body), g: cG(body), b: cB(body) };
  const nearestOf = (cands, target, fb) => {
    let best = fb, bd = Infinity;
    for (const c of cands) { const d = colorDistance(c, target); if (d < bd) { bd = d; best = c; } }
    return best;
  };
  const shade = nearestOf(cols.filter((c) => c !== body && luminance(c) < lb), pack(r * 0.55, g * 0.55, b * 0.6, 255), dark);
  const light = nearestOf(cols.filter((c) => c !== body && luminance(c) > lb), pack(r + (255 - r) * 0.45, g + (255 - g) * 0.45, b + (255 - b) * 0.45, 255), body);
  const accPool = cols.filter((c) => c !== body && c !== dark && Math.abs(luminance(c) - lb) > 0.08);
  const accent = accPool.length ? accPool[Math.floor(rnd() * accPool.length)] : light;
  const eye = rnd() < 0.5 ? 0 : (lb < 0.5 ? light0 : dark);
  return { dark, body, shade, light, accent, eye };
}

/** One mirrored "space invader" creature, cropped to its bounds (+1px 4-connected outline if asked). */
function makeSprite(S, withOutline, rnd, palette, fbA, fbB) {
  const hw = Math.ceil(S / 2);
  let g = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    g = new Uint8Array(S * S);
    for (let y = 0; y < S; y++) for (let x = 0; x < hw; x++) {
      const dx = hw > 1 ? (hw - 1 - x) / (hw - 1) : 0;
      const dy = Math.abs((y + 0.5) / S - 0.5) * 2;
      if (rnd() < 0.74 - 0.36 * dx - 0.32 * dy * dy) g[y * S + x] = g[y * S + S - 1 - x] = 1;
    }
    keepMainBody(g, S, S);
    let n = 0, y0 = S, y1 = -1;
    for (let i = 0; i < S * S; i++) if (g[i]) { n++; const y = (i / S) | 0; y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (n >= S * S * 0.3 && y1 - y0 + 1 >= Math.ceil(S * 0.6)) break;
  }
  const C = spriteColours(palette, rnd, fbA, fbB);
  const on = (x, y) => x >= 0 && y >= 0 && x < S && y < S && g[y * S + x] === 1;
  const px = new Uint32Array(S * S);
  const accentRow = Math.floor(rnd() * S), accentOn = rnd() < 0.75;
  for (let y = 0; y < S; y++) for (let x = 0; x < hw; x++) {
    if (!on(x, y)) continue;
    let c = C.body;
    if (!on(x, y + 1)) c = C.shade;
    else if (!on(x, y - 1)) c = C.light;
    if (accentOn && Math.abs(y - accentRow) <= 1 && rnd() < 0.55) c = C.accent;
    px[y * S + x] = px[y * S + S - 1 - x] = c;
  }
  // eyes: a symmetric pair (or a single central eye) inside the upper body
  let top = S, bottom = -1;
  for (let i = 0; i < S * S; i++) if (g[i]) { const y = (i / S) | 0; top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (S >= 5 && rnd() < 0.9) {
    const cand = [];
    for (let y = top + 1; y <= top + Math.max(1, ((bottom - top) / 2) | 0); y++)
      for (let x = 1; x < hw; x++) if (on(x, y) && on(x, y - 1) && on(x, y + 1) && on(x - 1, y)) cand.push([x, y]);
    if (cand.length) {
      const [ex, ey] = cand[Math.floor(rnd() * cand.length)];
      for (const X of [ex, S - 1 - ex]) { px[ey * S + X] = C.eye; if (!C.eye) g[ey * S + X] = 0; }
    }
  }
  // crop
  let x0 = S, x1 = -1, y0 = S, y1 = -1;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (g[y * S + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return { w: 0, h: 0, px: new Uint32Array(0) };
  const pad = withOutline ? 1 : 0;
  const W = x1 - x0 + 1 + pad * 2, H = y1 - y0 + 1 + pad * 2;
  let res = new Uint32Array(W * H);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const c = px[y * S + x]; if (g[y * S + x] || c) res[(y - y0 + pad) * W + (x - x0 + pad)] = c;
  }
  if (withOutline) res = outline(res, W, H, { mode: 'outside', connectivity: 4, color: C.dark });
  return { w: W, h: H, px: res };
}

function blitCentered(out, W, H, sp, bx, by, bw, bh) {
  const ox = bx + Math.floor((bw - sp.w) / 2), oy = by + Math.floor((bh - sp.h) / 2);
  for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) {
    const c = sp.px[y * sp.w + x]; if (!c) continue;
    const X = ox + x, Y = oy + y; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
    out[Y * W + X] = c;
  }
}

/** Random mirrored sprite(s). p: { size 5..16, outline, layout 'single'|'sheet', seed, palette, colorA, colorB } */
export function genSprite(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const pad = p.outline ? 2 : 0, room = Math.min(w, h) - pad;
  if (room < 3) return out;
  const S = clamp(toInt(p.size, 3, 64, 10), 3, room), seed = p.seed | 0;
  const make = (s) => makeSprite(S, !!p.outline, mulberry32(s), p.palette, p.colorA ?? 0xff000000, p.colorB ?? 0xffffffff);
  if (p.layout === 'sheet') {
    const cell = S + pad + 1, cols = Math.floor((w + 1) / cell), rows = Math.floor((h + 1) / cell);
    if (cols * rows > 1) {
      const ox = Math.floor((w - (cols * cell - 1)) / 2), oy = Math.floor((h - (rows * cell - 1)) / 2);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++)
        blitCentered(out, w, h, make(seedMix(seed, r * cols + c)), ox + c * cell, oy + r * cell, S + pad, S + pad);
      return out;
    }
  }
  blitCentered(out, w, h, make(seed), 0, 0, w, h);
  return out;
}

/** Maze by recursive backtracker. p: { corridor, wall, openings, seed, colorA (walls), colorB (paths, 0 = none), wrap } */
export function genMaze(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const cw = toInt(p.corridor ?? 1, 1, 16, 1), ww = toInt(p.wall ?? 1, 1, 8, 1), pitch = cw + ww;
  const wallC = (p.colorA ?? 0xff000000) >>> 0, pathC = (p.colorB ?? 0) >>> 0;
  const rnd = mulberry32(p.seed | 0);
  const torus = !!p.wrap && w % pitch === 0 && h % pitch === 0 && w / pitch >= 2 && h / pitch >= 2;
  let mx, my, ox = 0, oy = 0;
  if (torus) { mx = w / pitch; my = h / pitch; }
  else {
    mx = Math.floor((w - ww) / pitch); my = Math.floor((h - ww) / pitch);
    ox = Math.floor((w - (mx * pitch + ww)) / 2); oy = Math.floor((h - (my * pitch + ww)) / 2);
  }
  out.fill(wallC);
  if (mx < 1 || my < 1) return out;
  const fill = (x0, y0, fw, fh) => {
    for (let y = y0; y < y0 + fh; y++) for (let x = x0; x < x0 + fw; x++) {
      let X = x, Y = y;
      if (torus) { X = mod(x, w); Y = mod(y, h); } else if (x < 0 || y < 0 || x >= w || y >= h) continue;
      out[Y * w + X] = pathC;
    }
  };
  const cx0 = (cx) => ox + ww + cx * pitch, cy0 = (cy) => oy + ww + cy * pitch;
  for (let cy = 0; cy < my; cy++) for (let cx = 0; cx < mx; cx++) fill(cx0(cx), cy0(cy), cw, cw);
  const seen = new Uint8Array(mx * my);
  const start = Math.floor(rnd() * mx * my);
  const stack = [start]; seen[start] = 1;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (stack.length) {
    const cur = stack[stack.length - 1], cx = cur % mx, cy = (cur / mx) | 0;
    const opts = [];
    for (const [dx, dy] of dirs) {
      let nx = cx + dx, ny = cy + dy;
      if (torus) { nx = mod(nx, mx); ny = mod(ny, my); } else if (nx < 0 || ny < 0 || nx >= mx || ny >= my) continue;
      if (!seen[ny * mx + nx]) opts.push([dx, dy, ny * mx + nx]);
    }
    if (!opts.length) { stack.pop(); continue; }
    const [dx, dy, nxt] = opts[Math.floor(rnd() * opts.length)];
    if (dx === 1) fill(cx0(cx) + cw, cy0(cy), ww, cw);
    else if (dx === -1) fill(cx0(cx) - ww, cy0(cy), ww, cw);
    else if (dy === 1) fill(cx0(cx), cy0(cy) + cw, cw, ww);
    else fill(cx0(cx), cy0(cy) - ww, cw, ww);
    seen[nxt] = 1; stack.push(nxt);
  }
  if (p.openings && !torus) {
    fill(cx0(0), oy, cw, ww);
    fill(cx0(mx - 1), cy0(my - 1) + cw, cw, ww);
  }
  return out;
}

/** Cave by cellular automata (4-5 rule). p: { fill 0..100, iterations, cell, seed, colorA (rock), colorB (floor), wrap } */
export function genCave(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const cs = toInt(p.cell ?? 1, 1, 32, 1), seed = p.seed | 0, wrap = !!p.wrap;
  const gw = wrap ? Math.max(1, Math.round(w / cs)) : Math.ceil(w / cs);
  const gh = wrap ? Math.max(1, Math.round(h / cs)) : Math.ceil(h / cs);
  const fillP = clamp((p.fill ?? 47) / 100, 0, 1);
  let g = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) g[y * gw + x] = ihash(x, y, seed) < fillP ? 1 : 0;
  const iters = toInt(p.iterations ?? 4, 0, 30, 4);
  for (let it = 0; it < iters; it++) {
    const nx = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        let X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= gw || Y >= gh) {
          if (!wrap) { n++; continue; }
          X = mod(X, gw); Y = mod(Y, gh);
        }
        n += g[Y * gw + X];
      }
      const i = y * gw + x;
      nx[i] = n >= 5 || (g[i] && n >= 4) ? 1 : 0;
    }
    g = nx;
  }
  const a = (p.colorA ?? 0xff000000) >>> 0, b = (p.colorB ?? 0) >>> 0;
  for (let y = 0; y < h; y++) {
    const gy = wrap ? cellOf(y, h, gh) : Math.floor(y / cs);
    for (let x = 0; x < w; x++) {
      const gx = wrap ? cellOf(x, w, gw) : Math.floor(x / cs);
      out[y * w + x] = g[gy * gw + gx] ? a : b;
    }
  }
  return out;
}

function valueNoise(x, y, px, py, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const L = (ix, iy) => ihash(px ? mod(ix, px) : ix, py ? mod(iy, py) : iy, seed);
  const a = L(x0, y0), b = L(x0 + 1, y0), c = L(x0, y0 + 1), d = L(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Plasma / clouds mapped onto p.colors (dark -> light). p: { style 'clouds'|'plasma', scale, octaves, dither, seed, wrap } */
export function genPlasma(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const cols = (p.colors || []).map((c) => c >>> 0);
  if (!cols.length) return out;
  const n = w * h, v = new Float32Array(n), seed = p.seed | 0, wrap = !!p.wrap;
  const scale = clamp(Number(p.scale) || 12, 1, 1024);
  if (p.style === 'plasma') {
    const rnd = mulberry32(seed), TAU = Math.PI * 2;
    const ph = [rnd(), rnd(), rnd(), rnd()].map((t) => t * TAU);
    const cyc = 1 / (2 * scale);
    const kx = Math.max(1, Math.round(w * cyc)), ky = Math.max(1, Math.round(h * cyc));
    const ccx = rnd() * w, ccy = rnd() * h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s;
      if (wrap) {
        const u = x / w, t = y / h;
        s = Math.sin(TAU * kx * u + ph[0]) + Math.sin(TAU * ky * t + ph[1]) +
          Math.sin(TAU * (kx * u + ky * t) + ph[2]) + Math.sin(TAU * ((kx + 1) * u - ky * t) + ph[3]);
      } else {
        s = Math.sin(TAU * x * cyc + ph[0]) + Math.sin(TAU * y * cyc * 0.83 + ph[1]) +
          Math.sin(TAU * (x + y) * cyc * 0.6 + ph[2]) + Math.sin(TAU * Math.hypot(x - ccx, y - ccy) * cyc + ph[3]);
      }
      v[y * w + x] = s;
    }
  } else {
    const oct = toInt(p.octaves ?? 3, 1, 6, 3);
    const bx = Math.max(1, Math.round(w / scale)), by = Math.max(1, Math.round(h / scale));
    let amp = 1;
    for (let k = 0; k < oct; k++) {
      const f = 1 << k, s = seed + k * 1013;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        v[y * w + x] += amp * (wrap
          ? valueNoise((x / w) * bx * f, (y / h) * by * f, bx * f, by * f, s)
          : valueNoise((x / scale) * f, (y / scale) * f, 0, 0, s));
      }
      amp *= 0.5;
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (v[i] < lo) lo = v[i]; if (v[i] > hi) hi = v[i]; }
  const span = hi - lo || 1, m = cols.length;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, t = (v[i] - lo) / span;
    let idx;
    if (p.dither) {
      const f = t * (m - 1), base = Math.floor(f);
      idx = base + (f - base > (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 ? 1 : 0);
    } else idx = Math.floor(t * m);
    out[i] = cols[clamp(idx, 0, m - 1)];
  }
  return out;
}

/** Truchet tiles. p: { style 'arcs'|'filled'|'triangles'|'diagonals', size, thickness, seed, colorA, colorB, wrap } */
export function genTruchet(src, w, h, p = {}) {
  const out = new Uint32Array(w * h);
  const s = toInt(p.size, 2, 512, 8), seed = p.seed | 0, style = p.style || 'arcs';
  const a = (p.colorA ?? 0xff000000) >>> 0, b = (p.colorB ?? 0) >>> 0;
  const th = clamp(Number(p.thickness) || 1, 1, 16) / 2;
  const even = style === 'filled';
  const count = (len) => {
    if (!p.wrap) return Math.ceil(len / s);
    return even ? 2 * Math.max(1, Math.round(len / (2 * s))) : Math.max(1, Math.round(len / s));
  };
  const nx = count(w), ny = count(h);
  const start = (i, len, n) => (p.wrap ? Math.ceil((i * len) / n) : i * s);
  for (let ty = 0; ty < ny; ty++) {
    const y0 = start(ty, h, ny), y1 = p.wrap ? start(ty + 1, h, ny) : y0 + s, tH = y1 - y0;
    for (let tx = 0; tx < nx; tx++) {
      const x0 = start(tx, w, nx), x1 = p.wrap ? start(tx + 1, w, nx) : x0 + s, tW = x1 - x0;
      if (tW <= 0 || tH <= 0) continue;
      const r = ihash(tx, ty, seed);
      const o = r < 0.5 ? 0 : 1, o4 = Math.floor(r * 4), parity = (tx + ty) & 1;
      const rx = tW / 2, ry = tH / 2, rAvg = (rx + ry) / 2;
      for (let py = 0; py < tH; py++) {
        const Y = y0 + py; if (Y >= h) break;
        for (let px = 0; px < tW; px++) {
          const X = x0 + px; if (X >= w) break;
          let u = (px + 0.5) / tW; const t = (py + 0.5) / tH;
          let on;
          if (style === 'triangles') {
            on = o4 === 0 ? u + t <= 1 : o4 === 1 ? t <= u : o4 === 2 ? u + t >= 1 : u <= t;
          } else if (style === 'diagonals') {
            const d = o ? Math.abs(u + t - 1) : Math.abs(u - t);
            on = d * rAvg * 2 <= th;
          } else {
            if (o) u = 1 - u;
            const d1 = Math.hypot(u / 0.5, t / 0.5), d2 = Math.hypot((1 - u) / 0.5, (1 - t) / 0.5);
            if (style === 'filled') on = ((d1 < 1 || d2 < 1) ? 1 : 0) ^ o ^ parity ? false : true;
            else on = Math.abs(d1 - 1) * rAvg <= th || Math.abs(d2 - 1) * rAvg <= th;
          }
          out[Y * w + X] = on ? a : b;
        }
      }
    }
  }
  return out;
}

/** One Game of Life generation (B3/S23). Survivors keep their colour; births take the majority neighbour colour. */
export function lifeStep(src, w, h, p = {}) {
  const out = new Uint32Array(w * h), wrap = !!p.wrap, nb = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      let X = x + dx, Y = y + dy;
      if (wrap) { X = mod(X, w); Y = mod(Y, h); } else if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const c = src[Y * w + X];
      if (cA(c)) { if (n < 3) nb[n] = c; n++; }
    }
    const i = y * w + x, c = src[i];
    if (cA(c)) { if (n === 2 || n === 3) out[i] = c; }
    else if (n === 3) out[i] = nb[1] === nb[2] ? nb[1] : nb[0];
  }
  return out;
}

export const effects = {
  hsl, brightness: brightnessContrast, invert, grayscale, posterize, alphaThreshold, colorBalance, mapPalette,
  outline, shadow: dropShadow, noise, pixelate, scanlines, despeckle,
};
export const generators = {
  noise: genNoise, checker: genChecker, stripes: genStripes, sprite: genSprite, maze: genMaze,
  cave: genCave, plasma: genPlasma, truchet: genTruchet, lifeStep,
};

// =====================================================================================
// pixel writing (selection-aware)
// =====================================================================================
function selBounds(w, h) {
  const s = state.selection;
  if (!s) return null;
  const x0 = clamp(s.x, 0, w), y0 = clamp(s.y, 0, h), x1 = clamp(s.x + s.w, 0, w), y1 = clamp(s.y + s.h, 0, h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
/** Copy out -> cel where the selection allows (whole cel when nothing is selected). */
function writeMasked(cel, out, w, h) {
  const b = selBounds(w, h);
  if (!b) { cel.set(out); return; }
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) {
    if (selectionAllows(x, y)) cel[y * w + x] = out[y * w + x];
  }
}
/** Composite generated pixels (rect R, size R.w×R.h) over cel, inside the selection. */
function pasteOver(cel, out, R, w) {
  for (let y = 0; y < R.h; y++) for (let x = 0; x < R.w; x++) {
    const c = out[y * R.w + x];
    if (!cA(c)) continue;
    const X = R.x + x, Y = R.y + y;
    if (!selectionAllows(X, Y)) continue;
    const i = Y * w + X;
    cel[i] = cA(c) === 255 ? c : blendPixel(cel[i], c);
  }
}
const hasPixels = (u32) => { for (let i = 0; i < u32.length; i++) if (u32[i]) return true; return false; };

// =====================================================================================
// remembered settings
// =====================================================================================
const STORE_KEY = 'gridloom:fx';
let store = null;
function getStore() {
  if (store) return store;
  try { store = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { store = {}; }
  if (typeof store !== 'object') store = {};
  return store;
}
function persist() { try { localStorage.setItem(STORE_KEY, JSON.stringify(getStore())); } catch { /* private mode */ } }
const newSeed = () => 1 + Math.floor(Math.random() * 999998);

function defaultOf(f) {
  if (f.type === 'seed') return newSeed();
  if (f.type === 'color') return { src: f.default || 'primary', hex: '#000000' };
  return f.default;
}
function validValue(f, v) {
  const d = defaultOf(f);
  switch (f.type) {
    case 'range': { const n = Number(v); return Number.isFinite(n) ? clamp(n, f.min, f.max) : d; }
    case 'seg': case 'select': return f.choices.some((c) => c.value === v) ? v : d;
    case 'toggle': return typeof v === 'boolean' ? v : d;
    case 'seed': return Number.isFinite(Number(v)) && v !== null ? toInt(v, 0, 999999, d) : d;
    case 'color': return v && ['primary', 'secondary', 'custom'].includes(v.src) && hexToPacked(v.hex) != null ? { src: v.src, hex: v.hex } : d;
    default: return d;
  }
}
function loadValues(def) {
  const saved = getStore()[def.id] || {};
  const v = {};
  for (const f of def.fields) if (f.key) v[f.key] = validValue(f, saved[f.key]);
  return v;
}
function saveValues(def, values) { getStore()[def.id] = JSON.parse(JSON.stringify(values)); persist(); }
function resolveColor(v) {
  if (!v || v.src === 'primary') return state.primary >>> 0;
  if (v.src === 'secondary') return state.secondary >>> 0;
  return hexToPacked(v.hex) ?? (state.primary >>> 0);
}

// =====================================================================================
// dialog UI
// =====================================================================================
const DICE = svgIcon('<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1.1" fill="currentColor"/><circle cx="15" cy="15" r="1.1" fill="currentColor"/><circle cx="15" cy="9" r="1.1" fill="currentColor"/><circle cx="9" cy="15" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/>', { size: 15 });
const swatch = (c) => h('span', { class: 'fx-sw', style: { background: packedToCss(c) } });

function rangeRow(f, values, onChange) {
  const step = f.step || 1;
  const range = h('input', { type: 'range', class: 'range', min: f.min, max: f.max, step, 'aria-label': f.label });
  const num = h('input', { type: 'number', class: 'input fx-num', min: f.min, max: f.max, step, 'aria-label': f.label });
  const set = (raw, from) => {
    const n = Number(raw); if (!Number.isFinite(n)) return;
    const v = clamp(Math.round(n / step) * step, f.min, f.max);
    values[f.key] = v;
    if (from !== range) range.value = v;
    if (from !== num) num.value = v;
    onChange(f.key);
  };
  range.addEventListener('input', () => set(range.value, range));
  num.addEventListener('input', () => { if (num.value !== '') set(num.value, num); });
  num.addEventListener('change', () => { num.value = values[f.key]; });
  const label = h('span', { class: 'fx-label', title: `${f.label} — double-click to reset` }, f.label);
  label.addEventListener('dblclick', () => set(f.default));
  const sync = () => { range.value = values[f.key]; num.value = values[f.key]; };
  sync();
  return { el: h('div', { class: 'fx-row' }, label, h('div', { class: 'fx-ctl' }, range, num, h('span', { class: 'fx-unit' }, f.unit || ''))), sync };
}

function segRow(f, values, onChange) {
  const btns = f.choices.map((c) => {
    const b = h('button', { type: 'button', class: 'seg-btn', role: 'radio', title: c.title || c.label },
      c.swatch ? swatch(c.swatch()) : null, c.label);
    b.addEventListener('click', () => { values[f.key] = c.value; sync(); onChange(f.key); });
    return [c, b];
  });
  const sync = () => {
    for (const [c, b] of btns) {
      const on = c.value === values[f.key];
      b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
      const sw = b.querySelector('.fx-sw'); if (sw && c.swatch) sw.style.background = packedToCss(c.swatch());
    }
  };
  sync();
  return { el: h('div', { class: 'fx-row' }, h('span', { class: 'fx-label' }, f.label),
    h('div', { class: 'fx-ctl' }, h('div', { class: 'seg fx-seg', role: 'radiogroup', 'aria-label': f.label }, btns.map((x) => x[1])))), sync };
}

function selectRow(f, values, onChange) {
  const sel = h('select', { class: 'select', 'aria-label': f.label }, f.choices.map((c) => h('option', { value: c.value }, c.label)));
  sel.addEventListener('change', () => { values[f.key] = sel.value; onChange(f.key); });
  const sync = () => { sel.value = values[f.key]; };
  sync();
  return { el: h('div', { class: 'fx-row' }, h('span', { class: 'fx-label' }, f.label), h('div', { class: 'fx-ctl' }, sel)), sync };
}

function toggleRow(f, values, onChange) {
  const input = h('input', { type: 'checkbox', class: 'switch' });
  input.addEventListener('change', () => { values[f.key] = input.checked; onChange(f.key); });
  const sync = () => { input.checked = !!values[f.key]; };
  sync();
  return { el: h('label', { class: 'fx-row fx-toggle' }, h('span', { class: 'fx-label' }, f.label), h('span', { class: 'fx-ctl' }, input)), sync };
}

function colorRow(f, values, onChange) {
  const mk = (src, label, get) => {
    const b = h('button', { type: 'button', class: 'seg-btn', role: 'radio', title: `${label} color` }, swatch(get()), label);
    b.addEventListener('click', () => { values[f.key] = { ...values[f.key], src }; sync(); onChange(f.key); });
    return [src, b, get];
  };
  const btns = [mk('primary', 'Primary', () => state.primary), mk('secondary', 'Secondary', () => state.secondary)];
  const picker = h('input', { type: 'color', class: 'fx-picker', title: 'Custom color', 'aria-label': `${f.label}: custom color` });
  picker.addEventListener('input', () => { values[f.key] = { src: 'custom', hex: picker.value }; sync(); onChange(f.key); });
  picker.addEventListener('click', () => {
    if (values[f.key].src !== 'custom') { values[f.key] = { src: 'custom', hex: picker.value }; sync(); onChange(f.key); }
  });
  const sync = () => {
    const v = values[f.key];
    for (const [src, b, get] of btns) {
      b.classList.toggle('on', v.src === src); b.setAttribute('aria-checked', String(v.src === src));
      b.querySelector('.fx-sw').style.background = packedToCss(get());
    }
    picker.value = (v.hex || '#000000').slice(0, 7);
    picker.classList.toggle('on', v.src === 'custom');
  };
  sync();
  return { el: h('div', { class: 'fx-row' }, h('span', { class: 'fx-label' }, f.label),
    h('div', { class: 'fx-ctl' }, h('div', { class: 'seg fx-seg', role: 'radiogroup', 'aria-label': f.label }, btns.map((x) => x[1])), picker)), sync };
}

function seedRow(f, values, onChange) {
  const num = h('input', { type: 'number', class: 'input fx-seed', min: 0, max: 999999, step: 1, 'aria-label': 'Seed' });
  num.addEventListener('input', () => { if (num.value === '') return; values[f.key] = toInt(num.value, 0, 999999, values[f.key]); onChange(f.key); });
  num.addEventListener('change', () => { num.value = values[f.key]; });
  const btn = h('button', { type: 'button', class: 'btn btn-sm fx-shuffle', title: 'New random seed', html: DICE }, 'Shuffle');
  btn.addEventListener('click', () => { values[f.key] = newSeed(); sync(); onChange(f.key); });
  const sync = () => { num.value = values[f.key]; };
  sync();
  return { el: h('div', { class: 'fx-row' }, h('span', { class: 'fx-label' }, f.label || 'Seed'), h('div', { class: 'fx-ctl' }, num, btn)), sync };
}

function buildRow(f, values, onChange) {
  switch (f.type) {
    case 'range': return rangeRow(f, values, onChange);
    case 'seg': return segRow(f, values, onChange);
    case 'select': return selectRow(f, values, onChange);
    case 'toggle': return toggleRow(f, values, onChange);
    case 'color': return colorRow(f, values, onChange);
    case 'seed': return seedRow(f, values, onChange);
    case 'note': { const el = h('p', { class: 'fx-note' }); return { el, sync: () => { el.textContent = typeof f.text === 'function' ? f.text(values) : f.text; } }; }
    default: throw new Error('unknown field type ' + f.type);
  }
}

// ---- side placement, drag, wheel pass-through ----
let dlgOffset = { x: 0, y: 0 };
const narrow = () => window.innerWidth <= 560;
function placeDialog(dlg, onNudge) {
  const box = dlg.el, backdrop = box.parentElement;
  backdrop.classList.add('fx-backdrop');
  const head = box.querySelector('.dlg-head');
  const applyOffset = () => { box.style.translate = narrow() ? '' : `${dlgOffset.x}px ${dlgOffset.y}px`; };
  const clampOffset = () => {
    if (narrow()) return;
    box.style.translate = '';
    const r = box.getBoundingClientRect();
    dlgOffset.x = clamp(dlgOffset.x, 6 - r.left, window.innerWidth - 6 - r.right);
    dlgOffset.y = clamp(dlgOffset.y, 6 - r.top, window.innerHeight - 40 - r.top);
    applyOffset();
  };
  requestAnimationFrame(clampOffset);
  applyOffset();
  let drag = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button') || narrow()) return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: dlgOffset.x, oy: dlgOffset.y };
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    dlgOffset = { x: drag.ox + e.clientX - drag.x, y: drag.oy + e.clientY - drag.y };
    applyOffset();
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) { drag = null; clampOffset(); } };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) { dlgOffset = { x: 0, y: 0 }; applyOffset(); } });
  // the canvas stays visible but not editable: a click outside nudges instead of closing,
  // wheel zoom passes through to the stage so the preview can be inspected.
  const parent = backdrop.parentElement;
  const block = (e) => { if (e.target === backdrop) { e.stopPropagation(); e.preventDefault(); onNudge(); } };
  parent.addEventListener('pointerdown', block, true);
  const wheel = (e) => {
    if (e.target !== backdrop) return;
    const stage = document.getElementById('stage');
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => stage && stage.contains(el));
    if (!under) return;
    e.preventDefault();
    under.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
      ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey,
    }));
  };
  backdrop.addEventListener('wheel', wheel, { passive: false });
  const onResize = () => clampOffset();
  window.addEventListener('resize', onResize);
  return () => { parent.removeEventListener('pointerdown', block, true); window.removeEventListener('resize', onResize); };
}

// =====================================================================================
// the shared dialog runner
// =====================================================================================
const SCOPES = [
  { value: 'cel', label: 'This cel' },
  { value: 'layer', label: 'This layer (all frames)' },
  { value: 'frame', label: 'All layers (this frame)' },
  { value: 'all', label: 'Everything' },
];
let current = null;

function scopeTargets(scope) {
  const d = state.doc;
  const layers = scope === 'cel' || scope === 'layer' ? [activeLayer()] : d.layers;
  const frames = scope === 'cel' || scope === 'frame' ? 1 : d.frames.length;
  const unlocked = layers.filter((l) => !l.locked);
  return { cels: unlocked.length * frames, locked: layers.length - unlocked.length };
}

function uniqueLayerName(base) {
  const names = new Set(state.doc.layers.map((l) => l.name));
  if (!names.has(base)) return base;
  let i = 2; while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

/**
 * Open an effect / generator dialog with live preview.
 * def = { id, title, label (undo label), kind: 'effect'|'generate', fields: [...],
 *         apply(u32, w, h, params, ctx) -> Uint32Array, region?: 'selection' (generators: fit into the
 *         selection bounds), layerName?, seamless? }
 * Field types: range {min,max,step,unit} · seg {choices} · select {choices} · toggle · color · seed · note.
 * Any field may have show(values) -> bool. Returns the dialog api or null.
 */
export function runEffectDialog(def) {
  if (!state.doc || current) return null;
  const isGen = def.kind === 'generate';
  if (!isGen && !paint.canEditActive()) return null;
  if (state.playback.playing) setPlaying(false);
  if (history.isPending()) history.endPixels();

  const doc0 = state.doc;
  const values = loadValues(def);
  const ui = { scope: 'cel', intoNew: isGen ? getStore()._intoNew !== false : false, preview: true };
  let session = null; // { kind: 'pixels', pairs: [[layerId, frameId]] } | { kind: 'temp', layer, frameId }
  let applied = false, busy = false, raf = 0;
  const undoBase = history.list().undo.length;

  // ---------- preview sessions ----------
  const previewPairs = () => {
    const L = activeLayer(), F = activeFrame();
    if (isGen || ui.scope === 'cel' || ui.scope === 'layer') return L.locked ? [] : [[L.id, F.id]];
    return state.doc.layers.filter((l) => !l.locked).map((l) => [l.id, F.id]);
  };
  const beginPairs = (pairs) => { if (pairs.length) history.beginPixels(def.label, pairs.map(([l, f]) => celKey(l, f))); };
  function openSession() {
    closeSession();
    const d = state.doc;
    if (isGen && ui.intoNew) {
      const L = activeLayer(), F = activeFrame();
      const layer = { id: uid('L'), name: def.layerName || def.title, visible: true, locked: false, opacity: 1, blend: 'normal' };
      d.layers.splice(d.layers.indexOf(L) + 1, 0, layer);
      d.cels[celKey(layer.id, F.id)] = new Uint32Array(d.width * d.height);
      session = { kind: 'temp', layer, frameId: F.id };
    } else {
      session = { kind: 'pixels', pairs: previewPairs() };
      beginPairs(session.pairs);
    }
  }
  function closeSession() {
    if (!session) return;
    if (state.doc === doc0) {
      if (session.kind === 'temp') {
        const d = state.doc, i = d.layers.indexOf(session.layer);
        if (i >= 0) d.layers.splice(i, 1);
        delete d.cels[celKey(session.layer.id, session.frameId)];
      } else if (session.pairs.length && history.isPending()) { busy = true; try { history.cancelPixels(); } finally { busy = false; } }
    }
    session = null;
  }

  const resolveParams = () => {
    const p = { ...values };
    for (const f of def.fields) if (f.type === 'color') p[f.key] = resolveColor(values[f.key]);
    const s = state.selection;
    Object.assign(p, {
      wrap: state.wrap, palette: state.doc.palette.slice(), primary: state.primary >>> 0, secondary: state.secondary >>> 0,
      originX: s ? s.x : 0, originY: s ? s.y : 0,
    });
    return p;
  };
  function paintInto(cel, layer, frame) {
    const d = state.doc, w = d.width, hh = d.height, p = resolveParams(), ctx = { layer, frame };
    if (!isGen) { writeMasked(cel, def.apply(cel, w, hh, p, ctx), w, hh); return; }
    const sb = def.region === 'selection' ? selBounds(w, hh) : null;
    const R = sb && sb.w > 0 && sb.h > 0 ? sb : { x: 0, y: 0, w, h: hh };
    let src = cel;
    if (R.w !== w || R.h !== hh) {
      p.wrap = false;
      src = new Uint32Array(R.w * R.h);
      for (let y = 0; y < R.h; y++) src.set(cel.subarray((R.y + y) * w + R.x, (R.y + y) * w + R.x + R.w), y * R.w);
    }
    pasteOver(cel, def.apply(src, R.w, R.h, p, ctx), R, w);
  }

  function renderPreview() {
    raf = 0;
    if (!session || state.doc !== doc0) return;
    if (session.kind === 'temp') {
      const cel = state.doc.cels[celKey(session.layer.id, session.frameId)];
      if (cel) { cel.fill(0); if (ui.preview) paintInto(cel, session.layer, getFrame(session.frameId)); }
    } else if (session.pairs.length) {
      if (!history.isPending()) beginPairs(session.pairs); // someone committed our edit: start over
      history.revertPending();
      if (ui.preview) for (const [l, f] of session.pairs) paintInto(getCel(l, f), getLayer(l), getFrame(f));
    }
    requestRender();
    updateInfo();
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(renderPreview); };

  // ---------- apply ----------
  function doApply() {
    if (state.doc !== doc0) return true;
    cancelAnimationFrame(raf); raf = 0;
    busy = true;
    try {
      if (session?.kind === 'temp') {
        const d = state.doc, frame = getFrame(session.frameId) || activeFrame(), layer = session.layer;
        const idx = Math.max(0, d.layers.indexOf(layer));
        closeSession();
        const cel = new Uint32Array(d.width * d.height);
        paintInto(cel, layer, frame);
        if (!hasPixels(cel)) {
          toast(state.selection ? 'Nothing was generated inside the selection' : 'Nothing was generated', { type: 'warn' });
          openSession(); renderPreview(); return false;
        }
        const made = { ...layer, name: uniqueLayerName(layer.name) };
        history.structural(def.label, () => {
          const D = state.doc;
          D.layers.splice(Math.min(idx, D.layers.length), 0, made);
          D.cels[celKey(made.id, frame.id)] = cel;
          D.activeLayer = made.id;
        });
        bus.emit('layer:active', made.id);
      } else if (isGen || ui.scope === 'cel') {
        if (!session?.pairs.length) { toast('Layer is locked', { type: 'warn' }); return false; }
        if (!history.isPending()) beginPairs(session.pairs);
        history.revertPending();
        for (const [l, f] of session.pairs) paintInto(getCel(l, f), getLayer(l), getFrame(f));
        session = null;
        if (!history.endPixels()) toast('No pixels changed');
      } else {
        const t = scopeTargets(ui.scope);
        if (!t.cels) { toast('All layers in scope are locked', { type: 'warn' }); return false; }
        closeSession();
        if (!editCels(def.label, ui.scope, (cel, layer, frame) => paintInto(cel, layer, frame))) toast('No pixels changed');
      }
      applied = true;
      return true;
    } finally { busy = false; }
  }

  // ---------- UI ----------
  const rows = [];
  const fieldsEl = h('div', { class: 'fx-fields' });
  const info = h('p', { class: 'fx-info', 'aria-live': 'polite' });
  const onChange = () => { refresh(); schedule(); };
  if (isGen) {
    const t = toggleRow({ key: 'intoNew', label: 'New layer', type: 'toggle' }, ui, () => {
      getStore()._intoNew = ui.intoNew; persist(); openSession(); refresh(); schedule();
    });
    t.el.title = 'Generate into a new layer above the active one (otherwise draw into the active cel)';
    fieldsEl.append(t.el, h('div', { class: 'fx-sep' }));
  } else {
    const s = selectRow({ key: 'scope', label: 'Apply to', choices: SCOPES }, ui, () => { openSession(); refresh(); schedule(); });
    fieldsEl.append(s.el, h('div', { class: 'fx-sep' }));
  }
  for (const f of def.fields) {
    const r = buildRow(f, values, onChange);
    rows.push([f, r]); fieldsEl.append(r.el);
  }
  fieldsEl.append(info);
  function refresh() {
    for (const [f, r] of rows) { r.el.hidden = f.show ? !f.show(values) : false; r.sync?.(); }
    updateInfo();
  }
  let applyBtn = null;
  function updateInfo() {
    const parts = []; let warn = false, ok = true;
    if (!isGen) {
      const t = scopeTargets(ui.scope);
      if (!t.cels) { parts.push(ui.scope === 'cel' || ui.scope === 'layer' ? 'The active layer is locked' : 'Every layer is locked'); warn = true; ok = false; }
      else {
        parts.push(`Affects ${t.cels} cel${t.cels === 1 ? '' : 's'}`);
        if (t.locked) parts.push(`${t.locked} locked layer${t.locked === 1 ? '' : 's'} skipped`);
        if (ui.scope === 'layer' || ui.scope === 'all') parts.push('preview shows this frame');
      }
    } else if (!ui.intoNew && activeLayer().locked) { parts.push('The active layer is locked — turn on “New layer”'); warn = true; ok = false; }
    else parts.push(ui.intoNew ? 'Adds a new layer above the active one' : 'Draws into the active cel');
    if (state.selection) parts.push(isGen && def.region === 'selection' ? 'fits the selection' : 'only inside the selection');
    if (isGen && def.seamless && state.wrap) parts.push('tile mode: seamless');
    info.textContent = parts.join(' · ');
    info.classList.toggle('warn', warn);
    if (applyBtn) applyBtn.disabled = !ok;
  }

  const dlg = openDialog({
    title: def.title, content: fieldsEl, width: 'min(320px, calc(100vw - 16px))', className: 'fx-dlg',
    buttons: [{ label: 'Cancel' }, { label: isGen ? 'Generate' : 'Apply', primary: true, onClick: () => doApply() }],
    onClose,
  });
  current = dlg;
  const foot = dlg.el.querySelector('.dlg-foot');
  applyBtn = foot.querySelector('.btn-primary');
  const prevToggle = h('input', { type: 'checkbox', class: 'switch', checked: true, 'aria-label': 'Preview' });
  prevToggle.addEventListener('change', () => { ui.preview = prevToggle.checked; schedule(); });
  const resetBtn = h('button', { type: 'button', class: 'btn btn-sm fx-reset', title: 'Restore default settings (keeps the seed)' }, 'Reset');
  resetBtn.addEventListener('click', () => {
    for (const f of def.fields) if (f.key && f.type !== 'seed') values[f.key] = defaultOf(f);
    refresh(); schedule();
  });
  foot.prepend(h('div', { class: 'fx-foot-left' }, h('label', { class: 'fx-preview' }, prevToggle, h('span', {}, 'Preview')), resetBtn));
  // keep keys that land in the dialog away from global handlers
  dlg.el.addEventListener('keydown', (e) => { if (e.key !== 'Escape' && e.key !== 'Enter') e.stopPropagation(); });
  const unplace = placeDialog(dlg, () => {
    dlg.el.classList.remove('fx-nudge'); void dlg.el.offsetWidth; dlg.el.classList.add('fx-nudge');
  });

  const offs = [
    bus.on('doc:new', () => dlg.close()),
    bus.on('doc:changed', () => { if (!busy) dlg.close(); }),
    bus.on('layer:active', () => { if (!busy) { openSession(); refresh(); schedule(); } }),
    bus.on('frame:active', () => { if (!busy) { openSession(); refresh(); schedule(); } }),
    bus.on('color:changed', () => { refresh(); schedule(); }),
    bus.on('palette:changed', () => schedule()),
    bus.on('selection:changed', () => { refresh(); schedule(); }),
    bus.on('brush:changed', (p) => { if (p && 'wrap' in p) { refresh(); schedule(); } }),
    bus.on('history:changed', () => {
      // another module committed our pending preview as an undo step: roll it back and resume
      if (busy || !session || session.kind !== 'pixels' || !session.pairs.length || history.isPending()) return;
      busy = true;
      try { const L = history.list().undo; if (L.length > undoBase && L.at(-1) === def.label) history.undo(); } finally { busy = false; }
      beginPairs(session.pairs); schedule();
    }),
  ];

  function onClose() {
    cancelAnimationFrame(raf); raf = 0;
    offs.forEach((off) => off());
    unplace();
    if (!applied) closeSession();
    session = null;
    saveValues(def, values);
    current = null;
    requestRender();
  }

  openSession();
  refresh();
  renderPreview();
  return dlg;
}

/** Apply a pure filter to the active cel at once (no dialog), respecting selection and locks. */
function runInstant(label, fn) {
  if (!state.doc || current || !paint.canEditActive()) return false;
  const changed = editCels(label, 'cel', (cel) => {
    const d = state.doc;
    writeMasked(cel, fn(cel, d.width, d.height, { wrap: state.wrap }), d.width, d.height);
  });
  if (!changed) toast('Nothing to change here');
  return changed;
}

// =====================================================================================
// definitions
// =====================================================================================
const SECOND = (label = 'Background', dflt = 'secondary') => ({
  key: 'second', label, type: 'seg', default: dflt,
  choices: [{ value: 'secondary', label: 'Secondary', swatch: () => state.secondary }, { value: 'none', label: 'None', title: 'Transparent' }],
});
const SEED = { key: 'seed', label: 'Seed', type: 'seed' };
const two = (p) => ({ colorA: p.primary, colorB: p.second === 'none' ? 0 : p.secondary });

const ADJUST = [
  {
    id: 'fx.hsl', title: 'Hue / saturation / lightness', label: 'Hue/Saturation', shortcut: 'Mod+U', order: 10,
    keywords: 'adjust colour color hue saturation lightness hsl colorize tint shift',
    fields: [
      { key: 'hue', label: 'Hue', type: 'range', min: -180, max: 180, default: 0, unit: '°' },
      { key: 'saturation', label: 'Saturation', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'lightness', label: 'Lightness', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'colorize', label: 'Colorize', type: 'toggle', default: false },
    ],
    apply: hsl,
  },
  {
    id: 'fx.brightness', title: 'Brightness / contrast', label: 'Brightness/Contrast', order: 20,
    keywords: 'adjust brightness contrast levels lighter darker',
    fields: [
      { key: 'brightness', label: 'Brightness', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'contrast', label: 'Contrast', type: 'range', min: -100, max: 100, default: 0 },
    ],
    apply: brightnessContrast,
  },
  {
    id: 'fx.colorBalance', title: 'Color balance', label: 'Color balance', order: 30,
    keywords: 'adjust color colour balance tint warm cool shadows highlights',
    fields: [
      { key: 'tone', label: 'Tones', type: 'seg', default: 'midtones', choices: [
        { value: 'shadows', label: 'Shadows' }, { value: 'midtones', label: 'Mids' }, { value: 'highlights', label: 'Highs' }, { value: 'all', label: 'All' }] },
      { key: 'cyanRed', label: 'Cyan–Red', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'magentaGreen', label: 'Mag–Green', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'yellowBlue', label: 'Yellow–Blue', type: 'range', min: -100, max: 100, default: 0 },
      { key: 'preserve', label: 'Keep lum.', type: 'toggle', default: true },
    ],
    apply: colorBalance,
  },
  {
    id: 'fx.posterize', title: 'Posterize', label: 'Posterize', order: 40, keywords: 'adjust posterize levels reduce colours colors',
    fields: [{ key: 'levels', label: 'Levels', type: 'range', min: 2, max: 16, default: 4 }],
    apply: posterize,
  },
  {
    id: 'fx.mapPalette', title: 'Map to palette', label: 'Map to palette', order: 50,
    keywords: 'adjust palette quantize reduce colours colors dither bayer floyd steinberg nearest',
    enabled: () => opaquePalette(state.doc?.palette).length > 0,
    fields: [
      { key: 'dither', label: 'Dithering', type: 'select', default: 'none', choices: [
        { value: 'none', label: 'None (nearest color)' }, { value: 'ordered', label: 'Ordered (Bayer 4×4)' }, { value: 'fs', label: 'Floyd–Steinberg' }] },
      { key: 'strength', label: 'Strength', type: 'range', min: 0, max: 100, default: 100, unit: '%', show: (v) => v.dither !== 'none' },
      { type: 'note', text: () => `${opaquePalette(state.doc.palette).length} palette colors` },
    ],
    apply: mapPalette,
  },
  {
    id: 'fx.alphaThreshold', title: 'Alpha threshold', label: 'Alpha threshold', order: 60,
    keywords: 'adjust alpha threshold transparency opaque crisp semi-transparent antialias',
    fields: [
      { key: 'threshold', label: 'Threshold', type: 'range', min: 1, max: 255, default: 128 },
      { type: 'note', text: 'Pixels below the threshold become transparent, the rest fully opaque.' },
    ],
    apply: alphaThreshold,
  },
];

const EFFECTS = [
  {
    id: 'fx.outline', title: 'Outline', label: 'Outline', order: 10, keywords: 'effect outline stroke border edge sprite',
    fields: [
      { key: 'mode', label: 'Position', type: 'seg', default: 'outside', choices: [{ value: 'outside', label: 'Outside' }, { value: 'inside', label: 'Inside' }] },
      { key: 'color', label: 'Color', type: 'color', default: 'primary' },
      { key: 'connectivity', label: 'Corners', type: 'seg', default: '4', choices: [
        { value: '4', label: 'Round (4)', title: '4-connected: corners skipped' }, { value: '8', label: 'Square (8)', title: '8-connected: corners filled' }] },
      { key: 'thickness', label: 'Thickness', type: 'range', min: 1, max: 4, default: 1, unit: 'px' },
      { key: 'only', label: 'Only outline', type: 'toggle', default: false },
    ],
    apply: outline,
  },
  {
    id: 'fx.shadow', title: 'Drop shadow', label: 'Drop shadow', order: 20, keywords: 'effect drop shadow offset depth',
    fields: [
      { key: 'dx', label: 'Offset X', type: 'range', min: -8, max: 8, default: 1, unit: 'px' },
      { key: 'dy', label: 'Offset Y', type: 'range', min: -8, max: 8, default: 1, unit: 'px' },
      { key: 'color', label: 'Color', type: 'color', default: 'primary' },
      { key: 'opacity', label: 'Opacity', type: 'range', min: 5, max: 100, default: 100, unit: '%' },
    ],
    apply: dropShadow,
  },
  {
    id: 'fx.noise', title: 'Noise', label: 'Noise', order: 30, keywords: 'effect noise grain texture random dither',
    fields: [
      { key: 'amount', label: 'Amount', type: 'range', min: 0, max: 100, default: 20, unit: '%' },
      { key: 'mono', label: 'Monochrome', type: 'toggle', default: true },
      SEED,
    ],
    apply: noise,
  },
  {
    id: 'fx.pixelate', title: 'Pixelate', label: 'Pixelate', order: 40, keywords: 'effect pixelate mosaic blocks downsample censor',
    fields: [
      { key: 'size', label: 'Block size', type: 'range', min: 2, max: 16, default: 4, unit: 'px' },
      { key: 'coverage', label: 'Coverage', type: 'range', min: 1, max: 100, default: 30, unit: '%' },
      { type: 'note', text: 'Blocks less covered than this become transparent.' },
    ],
    apply: pixelate,
  },
  {
    id: 'fx.scanlines', title: 'Scanlines', label: 'Scanlines', order: 50, keywords: 'effect scanlines crt retro lines stripes',
    fields: [
      { key: 'direction', label: 'Lines', type: 'seg', default: 'rows', choices: [{ value: 'rows', label: 'Rows' }, { value: 'cols', label: 'Columns' }] },
      { key: 'every', label: 'Every', type: 'range', min: 2, max: 16, default: 2, unit: 'px' },
      { key: 'thickness', label: 'Thickness', type: 'range', min: 1, max: 8, default: 1, unit: 'px' },
      { key: 'darken', label: 'Darken', type: 'range', min: 0, max: 100, default: 35, unit: '%' },
      { key: 'offset', label: 'Offset', type: 'range', min: 0, max: 15, default: 0, unit: 'px' },
    ],
    apply: scanlines,
  },
  {
    id: 'fx.despeckle', title: 'Remove isolated pixels', label: 'Remove isolated pixels', order: 60,
    keywords: 'effect despeckle clean orphan stray pixels noise remove cleanup',
    fields: [
      { key: 'mode', label: 'Remove', type: 'seg', default: 'orphans', choices: [
        { value: 'orphans', label: 'Orphans', title: 'Pixels with no opaque neighbour are erased' },
        { value: 'stray', label: 'Stray colors', title: 'Pixels with no same-color neighbour take the surrounding color' }] },
      { key: 'connectivity', label: 'Neighbours', type: 'seg', default: '8', choices: [{ value: '8', label: '8 (incl. diagonals)' }, { value: '4', label: '4' }] },
      { key: 'holes', label: 'Fill 1px holes', type: 'toggle', default: false, show: (v) => v.mode === 'orphans' },
    ],
    apply: despeckle,
  },
];

const GENERATE = [
  {
    id: 'gen.noise', title: 'Noise / static', label: 'Generate noise', layerName: 'Noise', order: 10, seamless: true,
    keywords: 'generate noise static random scatter speckle',
    fields: [
      { key: 'density', label: 'Density', type: 'range', min: 1, max: 100, default: 25, unit: '%' },
      { key: 'colors', label: 'Colors', type: 'select', default: 'primary', choices: [
        { value: 'primary', label: 'Primary' }, { value: 'two', label: 'Primary + secondary' }, { value: 'palette', label: 'Palette (random)' }] },
      { key: 'grain', label: 'Grain', type: 'range', min: 1, max: 8, default: 1, unit: 'px' },
      SEED,
    ],
    apply: (u, w, h, p) => genNoise(u, w, h, {
      ...p, colors: p.colors === 'palette' && opaquePalette(p.palette).length ? opaquePalette(p.palette)
        : p.colors === 'two' ? [p.primary, p.secondary] : [p.primary],
    }),
  },
  {
    id: 'gen.checker', title: 'Checkerboard', label: 'Generate checkerboard', layerName: 'Checkerboard', order: 20, seamless: true,
    keywords: 'generate checkerboard checker chess squares pattern',
    fields: [{ key: 'size', label: 'Cell size', type: 'range', min: 1, max: 32, default: 4, unit: 'px' }, SECOND('2nd color')],
    apply: (u, w, h, p) => genChecker(u, w, h, { ...p, ...two(p) }),
  },
  {
    id: 'gen.stripes', title: 'Stripes', label: 'Generate stripes', layerName: 'Stripes', order: 30, seamless: true,
    keywords: 'generate stripes lines bands pattern diagonal',
    fields: [
      { key: 'direction', label: 'Direction', type: 'seg', default: 'h', choices: [
        { value: 'h', label: '─', title: 'Horizontal' }, { value: 'v', label: '│', title: 'Vertical' },
        { value: 'd1', label: '╱', title: 'Diagonal ╱' }, { value: 'd2', label: '╲', title: 'Diagonal ╲' }] },
      { key: 'widthA', label: 'Width A', type: 'range', min: 1, max: 16, default: 2, unit: 'px' },
      { key: 'widthB', label: 'Width B', type: 'range', min: 1, max: 16, default: 2, unit: 'px' },
      SECOND('2nd color'),
    ],
    apply: (u, w, h, p) => genStripes(u, w, h, { ...p, ...two(p) }),
  },
  {
    id: 'gen.sprite', title: 'Random sprite', label: 'Generate sprite', layerName: 'Sprite', order: 40, region: 'selection',
    keywords: 'generate random sprite creature space invader monster character procedural',
    fields: [
      { key: 'size', label: 'Size', type: 'range', min: 5, max: 16, default: 10, unit: 'px' },
      { key: 'layout', label: 'Layout', type: 'seg', default: 'single', choices: [{ value: 'single', label: 'Single' }, { value: 'sheet', label: 'Sheet' }] },
      { key: 'outline', label: 'Outline', type: 'toggle', default: true },
      SEED,
      { type: 'note', text: 'Colors come from the palette; the outline uses its darkest color.' },
    ],
    apply: (u, w, h, p) => genSprite(u, w, h, { ...p, colorA: p.primary, colorB: p.secondary }),
  },
  {
    id: 'gen.maze', title: 'Maze', label: 'Generate maze', layerName: 'Maze', order: 50, region: 'selection', seamless: true,
    keywords: 'generate maze labyrinth backtracker dungeon',
    fields: [
      { key: 'corridor', label: 'Corridor', type: 'range', min: 1, max: 4, default: 1, unit: 'px' },
      { key: 'wall', label: 'Wall', type: 'range', min: 1, max: 3, default: 1, unit: 'px' },
      SECOND('Paths'),
      { key: 'openings', label: 'Entrance/exit', type: 'toggle', default: true },
      SEED,
      { type: 'note', text: 'Walls use the primary color. In tile mode the maze wraps when the canvas is a multiple of corridor + wall.' },
    ],
    apply: (u, w, h, p) => genMaze(u, w, h, { ...p, ...two(p) }),
  },
  {
    id: 'gen.cave', title: 'Cave', label: 'Generate cave', layerName: 'Cave', order: 60, region: 'selection', seamless: true,
    keywords: 'generate cave cellular automata terrain island map organic',
    fields: [
      { key: 'fill', label: 'Fill', type: 'range', min: 30, max: 70, default: 47, unit: '%' },
      { key: 'iterations', label: 'Smoothing', type: 'range', min: 0, max: 10, default: 4 },
      { key: 'cell', label: 'Cell size', type: 'range', min: 1, max: 4, default: 1, unit: 'px' },
      SECOND('Floor'),
      SEED,
    ],
    apply: (u, w, h, p) => genCave(u, w, h, { ...p, ...two(p) }),
  },
  {
    id: 'gen.plasma', title: 'Plasma / clouds', label: 'Generate plasma', layerName: 'Plasma', order: 70, seamless: true,
    keywords: 'generate plasma clouds value noise perlin gradient texture',
    fields: [
      { key: 'style', label: 'Style', type: 'seg', default: 'clouds', choices: [{ value: 'clouds', label: 'Clouds' }, { value: 'plasma', label: 'Plasma' }] },
      { key: 'scale', label: 'Scale', type: 'range', min: 2, max: 64, default: 12, unit: 'px' },
      { key: 'octaves', label: 'Detail', type: 'range', min: 1, max: 5, default: 3, show: (v) => v.style === 'clouds' },
      { key: 'source', label: 'Colors', type: 'seg', default: 'palette', choices: [
        { value: 'palette', label: 'Palette', title: 'Palette sorted by luminance' }, { value: 'ramp', label: 'Primary→Second.', title: 'Ramp from primary to secondary' }] },
      { key: 'steps', label: 'Steps', type: 'range', min: 2, max: 16, default: 6, show: (v) => v.source === 'ramp' },
      { key: 'dither', label: 'Dither', type: 'toggle', default: false },
      SEED,
    ],
    apply: (u, w, h, p) => {
      let colors = byLuminance(opaquePalette(p.palette));
      if (p.source === 'ramp' || !colors.length) {
        const n = toInt(p.steps, 2, 64, 6);
        colors = Array.from({ length: n }, (_, i) => lerpColor(p.primary, p.secondary, i / (n - 1)));
      }
      return genPlasma(u, w, h, { ...p, colors });
    },
  },
  {
    id: 'gen.truchet', title: 'Truchet pattern', label: 'Generate Truchet pattern', layerName: 'Truchet', order: 80, seamless: true,
    keywords: 'generate truchet tiles pattern arcs 10 print smith tile design',
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'arcs', choices: [
        { value: 'arcs', label: 'Arcs' }, { value: 'filled', label: 'Filled arcs (two-tone)' },
        { value: 'triangles', label: 'Triangles' }, { value: 'diagonals', label: 'Diagonals (10 PRINT)' }] },
      { key: 'size', label: 'Tile size', type: 'range', min: 2, max: 32, default: 8, unit: 'px' },
      { key: 'thickness', label: 'Line width', type: 'range', min: 1, max: 4, default: 2, unit: 'px', show: (v) => v.style === 'arcs' || v.style === 'diagonals' },
      SECOND('2nd color'),
      SEED,
    ],
    apply: (u, w, h, p) => genTruchet(u, w, h, { ...p, ...two(p) }),
  },
];

export const defs = { adjust: ADJUST, effects: EFFECTS, generate: GENERATE };

// =====================================================================================
// init
// =====================================================================================
export function init() {
  const ready = () => !!state.doc && !current;
  const reg = (def, kind, submenu, group) => {
    const d = { ...def, kind };
    registerCommand({
      id: d.id, label: d.title + '…', shortcut: d.shortcut, keywords: d.keywords,
      enabled: () => ready() && (!d.enabled || d.enabled()),
      run: () => runEffectDialog(d),
    });
    addMenuItem('image', { command: d.id, submenu, group, order: d.order });
  };
  for (const d of ADJUST) reg(d, 'effect', 'Adjust', 'adjust');
  for (const d of EFFECTS) reg(d, 'effect', 'Effects', 'effects');
  for (const d of GENERATE) reg(d, 'generate', 'Generate', 'generate');

  registerCommand({
    id: 'fx.invert', label: 'Invert colors', shortcut: 'Mod+I', keywords: 'adjust invert negative colours colors',
    enabled: ready, run: () => runInstant('Invert', invert),
  });
  addMenuItem('image', { command: 'fx.invert', submenu: 'Adjust', group: 'adjust', order: 70 });
  registerCommand({
    id: 'fx.grayscale', label: 'Grayscale', keywords: 'adjust grayscale greyscale desaturate black white mono',
    enabled: ready, run: () => runInstant('Grayscale', grayscale),
  });
  addMenuItem('image', { command: 'fx.grayscale', submenu: 'Adjust', group: 'adjust', order: 80 });
  registerCommand({
    id: 'gen.lifeStep', label: 'Game of Life step', keywords: 'generate game of life conway cellular automata step generation',
    enabled: ready, run: () => runInstant('Life step', lifeStep),
  });
  addMenuItem('image', { command: 'gen.lifeStep', submenu: 'Generate', group: 'generate', order: 90 });
}
