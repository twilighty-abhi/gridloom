// Packed colors: a uint32 in ImageData little-endian byte order.
//   value = (a << 24) | (b << 16) | (g << 8) | r   (always >>> 0, i.e. unsigned)
// So a Uint32Array of packed colors can be viewed directly as RGBA bytes:
//   new ImageData(new Uint8ClampedArray(u32.buffer), w, h)
// 0 means fully transparent.

export const TRANSPARENT = 0;

export function rgba(r, g, b, a = 255) {
  return (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
}

export function unpack(c) {
  return { r: c & 255, g: (c >>> 8) & 255, b: (c >>> 16) & 255, a: (c >>> 24) & 255 };
}

export const alphaOf = (c) => (c >>> 24) & 255;
export const withAlpha = (c, a) => ((c & 0x00ffffff) | ((a & 255) << 24)) >>> 0;

const h2 = (n) => n.toString(16).padStart(2, '0');

/** '#rgb' | '#rgba' | '#rrggbb' | '#rrggbbaa' -> packed. Returns null if invalid. */
export function hexToPacked(hex) {
  if (typeof hex !== 'string') return null;
  let s = hex.trim().replace(/^#/, '');
  if (s.length === 3 || s.length === 4) s = s.split('').map((ch) => ch + ch).join('');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return null;
  const r = parseInt(s.slice(0, 2), 16), g = parseInt(s.slice(2, 4), 16), b = parseInt(s.slice(4, 6), 16);
  const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) : 255;
  return rgba(r, g, b, a);
}

/** packed -> '#rrggbb' (or '#rrggbbaa' when alpha < 255, or always if forceAlpha). */
export function packedToHex(c, forceAlpha = false) {
  const { r, g, b, a } = unpack(c);
  const base = '#' + h2(r) + h2(g) + h2(b);
  return a < 255 || forceAlpha ? base + h2(a) : base;
}

export function packedToCss(c) {
  const { r, g, b, a } = unpack(c);
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

// ---- color space conversions (r,g,b 0..255; h 0..360; s,v,l 0..1) ----
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s, l };
}

export function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const v = l + c / 2;
  const sv = v ? (2 * (v - l)) / v : 0;
  return hsvToRgb(h, sv, v);
}

/** Perceptual-ish distance between two packed colors (0 .. ~765). Includes alpha. */
export function colorDistance(a, b) {
  const A = unpack(a), B = unpack(b);
  if (A.a === 0 && B.a === 0) return 0;
  const dr = A.r - B.r, dg = A.g - B.g, db = A.b - B.b, da = A.a - B.a;
  const rm = (A.r + B.r) / 2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db + da * da) / 3;
}

export function luminance(c) {
  const { r, g, b } = unpack(c);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Index of nearest palette color (palette = array of packed). */
export function nearestIndex(c, palette) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const d = colorDistance(c, palette[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'add', 'difference'];

function mixChannel(mode, d, s) {
  switch (mode) {
    case 'multiply': return (d * s) / 255;
    case 'screen': return 255 - ((255 - d) * (255 - s)) / 255;
    case 'overlay': return d < 128 ? (2 * d * s) / 255 : 255 - (2 * (255 - d) * (255 - s)) / 255;
    case 'darken': return Math.min(d, s);
    case 'lighten': return Math.max(d, s);
    case 'add': return Math.min(255, d + s);
    case 'difference': return Math.abs(d - s);
    default: return s;
  }
}

/**
 * Composite packed src over packed dst with an extra opacity (0..1) and blend mode.
 * Returns packed result. Fast path for normal/opaque.
 */
export function blendPixel(dst, src, opacity = 1, mode = 'normal') {
  const sa0 = (src >>> 24) & 255;
  if (sa0 === 0 || opacity <= 0) return dst;
  const sa = (sa0 / 255) * opacity;
  const da = ((dst >>> 24) & 255) / 255;
  if (mode === 'normal' && sa >= 1) return src;
  let sr = src & 255, sg = (src >>> 8) & 255, sb = (src >>> 16) & 255;
  const dr = dst & 255, dg = (dst >>> 8) & 255, db = (dst >>> 16) & 255;
  if (mode !== 'normal' && da > 0) {
    // blend the color where backdrop exists (W3C formula: Cs' = (1-ab)*Cs + ab*B(Cb,Cs))
    sr = (1 - da) * sr + da * mixChannel(mode, dr, sr);
    sg = (1 - da) * sg + da * mixChannel(mode, dg, sg);
    sb = (1 - da) * sb + da * mixChannel(mode, db, sb);
  }
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return 0;
  const r = (sr * sa + dr * da * (1 - sa)) / oa;
  const g = (sg * sa + dg * da * (1 - sa)) / oa;
  const b = (sb * sa + db * da * (1 - sa)) / oa;
  return rgba(Math.round(r), Math.round(g), Math.round(b), Math.round(oa * 255));
}

/** Linear interpolation between two packed colors, t in 0..1. */
export function lerpColor(a, b, t) {
  const A = unpack(a), B = unpack(b);
  return rgba(
    Math.round(A.r + (B.r - A.r) * t), Math.round(A.g + (B.g - A.g) * t),
    Math.round(A.b + (B.b - A.b) * t), Math.round(A.a + (B.a - A.a) * t));
}
