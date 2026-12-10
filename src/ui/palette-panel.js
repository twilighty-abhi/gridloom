// Palette panel: swatch grid of doc.palette, drag-to-reorder, per-swatch editing, palette library,
// import / export (GIMP .gpl, hex lists, JSON, JASC .pal, images), extract, sort and clean-up.
// Every palette edit goes through setPalette(), so each one is a single undo step.
import {
  state, bus, h, svgIcon, ICONS, openDialog, confirmDialog, toast, contextMenu, segmented, rangeField,
  registerCommand, addMenuItem, runCommand, setPalette, setPrimary, setSecondary,
  hexToPacked, packedToHex, packedToCss, unpack, rgba, withAlpha, rgbToHsv, luminance,
  getCelIfExists, saveFile, pickFile, copyText,
} from '../core/index.js';
import { PALETTES, PALETTE_GROUPS, COLOR_NAMES } from '../data/palettes.js';
import { keyboardFocused, installModality } from './shortcuts.js';

export { PALETTES, PALETTE_GROUPS, COLOR_NAMES };

/** Upper bound for palette length (indexed formats such as GIF top out at 256). */
export const MAX_COLORS = 256;

const LS_SIZE = 'gridloom:pp:size';
const SIZES = ['S', 'M', 'L'];
const LONG_PRESS_MS = 500;
const DRAG_THRESHOLD = 5;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const ICON_LIBRARY = svgIcon('<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="M16.2 5.1l3.7-1 4 15.3"/><path d="M16.2 5.1L20 19.6l3.9-1"/>', { size: 18 });
const ICON_PLUS = svgIcon('<path d="M12 6v12M6 12h12"/>', { size: 16, sw: 2 });

// ---------------- module state (UI only; never caches the doc) ----------------
let size = 'M';
const ui = { actions: null, body: null, root: null, grid: null, dropbar: null, info: null, add: null, sizeSeg: null };
let lastSig = '';
let focusIdx = 0;          // roving tab stop
let hoverIdx = -1;
let lastPick = { i: -1, t: 0 };  // for double-click detection + duplicate-aware stepping
let drag = null;           // { id, i, x0, y0, active, ghost, drop, raf, cx, cy }
let press = null;          // touch long-press { id, i, x0, y0, timer, fired, moved }
let lastPointerType = 'mouse';
let lastLongPressAt = 0;

const pal = () => (state.doc ? state.doc.palette : []);
const hasColors = () => pal().length > 0;
const hex6 = (c) => packedToHex(withAlpha(c, 255));
const colorName = (c) => COLOR_NAMES[hex6(c)] || '';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function loadSize() {
  try {
    const v = localStorage.getItem(LS_SIZE);
    if (SIZES.includes(v)) return v;
  } catch {}
  try { if (matchMedia('(pointer: coarse)').matches) return 'L'; } catch {}
  return 'M';
}
function saveSize(v) { try { localStorage.setItem(LS_SIZE, v); } catch {} }

// =====================================================================================
// Palette operations (all undoable through setPalette)
// =====================================================================================
function commit(next, msg) {
  setPalette(next.slice(0, MAX_COLORS));
  if (msg) toast(msg);
}

/** Index of the primary colour, preferring the swatch the user last picked (handles duplicates). */
function primaryIndex() {
  const p = pal();
  if (lastPick.i >= 0 && p[lastPick.i] === state.primary) return lastPick.i;
  return p.indexOf(state.primary);
}

export function pickPrimary(i) {
  const c = pal()[i];
  if (c === undefined) return;
  lastPick = { i, t: lastPick.t };
  focusIdx = i;
  setPrimary(c);
}
export function pickSecondary(i) {
  const c = pal()[i];
  if (c === undefined) return;
  focusIdx = i;
  setSecondary(c);
}

/** Move the swatch at `from` so it ends up at index `to` (one undo step). */
export function moveSwatch(from, to) {
  const p = pal().slice();
  if (from < 0 || from >= p.length) return false;
  to = Math.max(0, Math.min(p.length - 1, to));
  if (from === to) return false;
  const [c] = p.splice(from, 1);
  p.splice(to, 0, c);
  focusIdx = to;
  if (lastPick.i === from) lastPick.i = to;
  setPalette(p);
  return true;
}

export function deleteSwatch(i) {
  const p = pal().slice();
  if (i < 0 || i >= p.length) return;
  p.splice(i, 1);
  focusIdx = Math.max(0, Math.min(i, p.length - 1));
  setPalette(p);
}

export function duplicateSwatch(i) {
  const p = pal().slice();
  if (i < 0 || i >= p.length) return;
  if (p.length >= MAX_COLORS) { toast(`Palettes hold up to ${MAX_COLORS} colors`, { type: 'warn' }); return; }
  p.splice(i + 1, 0, p[i]);
  focusIdx = i + 1;
  setPalette(p);
}

/** Replace the colour at index i. Keeps primary/secondary in step when they were that colour. */
export function setSwatchColor(i, c) {
  const p = pal().slice();
  if (i < 0 || i >= p.length) return;
  const old = p[i];
  c >>>= 0;
  if (old === c) return;
  p[i] = c;
  setPalette(p);
  if (state.primary === old) setPrimary(c, { recent: false });
  if (state.secondary === old) setSecondary(c);
}

export function addPrimary() {
  const p = pal();
  const c = state.primary >>> 0;
  const at = p.indexOf(c);
  if (at >= 0) {
    toast(`${packedToHex(c)} is already in the palette (index ${at})`);
    focusIdx = at;
    flashSwatch(at);
    return false;
  }
  if (p.length >= MAX_COLORS) { toast(`Palettes hold up to ${MAX_COLORS} colors`, { type: 'warn' }); return false; }
  focusIdx = p.length;
  setPalette([...p, c]);
  requestAnimationFrame(() => ui.grid?.querySelector(`.pp-sw[data-i="${focusIdx}"]`)?.scrollIntoView({ block: 'nearest' }));
  return true;
}

/**
 * Put `colors` into the palette. mode 'replace' | 'append' (append skips colours already present).
 * Returns the resulting palette (packed) or null when nothing changed.
 */
export function applyColors(colors, mode = 'replace', name = '') {
  const cur = pal();
  colors = colors.map((c) => c >>> 0);
  let next, added = colors.length, skipped = 0;
  if (mode === 'append') {
    const have = new Set(cur);
    const add = [];
    for (const c of colors) { if (have.has(c)) { skipped++; continue; } have.add(c); add.push(c); }
    if (!add.length) { toast('All of those colors are already in the palette'); return null; }
    next = cur.concat(add);
    added = add.length;
  } else {
    next = colors.slice();
  }
  let cut = 0;
  if (next.length > MAX_COLORS) { cut = next.length - MAX_COLORS; next = next.slice(0, MAX_COLORS); }
  if (sameColors(next, cur)) { toast('Palette unchanged'); return null; }
  setPalette(next);
  const label = name ? `${name}: ` : '';
  let msg = mode === 'append'
    ? `${label}added ${plural(added - Math.min(cut, added), 'color')}${skipped ? ` (${skipped} already present)` : ''}`
    : `${label}${plural(next.length, 'color')} loaded`;
  if (cut) msg += ` — trimmed to ${MAX_COLORS}`;
  toast(msg, { type: cut ? 'warn' : 'success' });
  return next;
}

function sameColors(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] >>> 0) !== (b[i] >>> 0)) return false;
  return true;
}

// ---------------- sorting ----------------
function sortKey(kind, c) {
  const { r, g, b } = unpack(c);
  const hsv = rgbToHsv(r, g, b);
  const lum = luminance(c);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  if (kind === 'lum') return [lum, hsv.h, hsv.s];
  if (kind === 'sat') return [chroma < 0.04 ? 0 : hsv.s, hsv.h, lum];
  // hue: neutrals first (dark -> light), then 15° hue families each ordered dark -> light
  if (chroma < 0.07) return [-1, lum, 0];
  return [Math.floor(((hsv.h + 7.5) % 360) / 15), lum, hsv.s];
}

/** Sorted copy of `colors` by 'hue' | 'lum' | 'sat' (stable). */
export function sortedColors(colors, kind) {
  const keyed = colors.map((c, i) => ({ c, i, k: sortKey(kind, c) }));
  keyed.sort((a, b) => {
    for (let j = 0; j < a.k.length; j++) if (a.k[j] !== b.k[j]) return a.k[j] - b.k[j];
    return a.i - b.i;
  });
  return keyed.map((x) => x.c);
}

const SORT_LABEL = { hue: 'hue', lum: 'luminance', sat: 'saturation' };
/** Sort the palette; running the same sort again reverses the order. */
export function sortPalette(kind) {
  const cur = pal();
  if (cur.length < 2) return;
  let next = sortedColors(cur, kind);
  let reversed = false;
  if (sameColors(next, cur)) { next = next.slice().reverse(); reversed = true; }
  if (sameColors(next, cur)) { toast('Nothing to sort'); return; }
  commit(next, `Sorted by ${SORT_LABEL[kind]}${reversed ? ' (reversed)' : ''}`);
}

// ---------------- usage / extraction ----------------
function allCelArrays() {
  const d = state.doc, out = [];
  if (!d) return out;
  for (const l of d.layers) for (const f of d.frames) {
    const c = getCelIfExists(d, l.id, f.id);
    if (c) out.push(c);
  }
  return out;
}

/**
 * Unique non-transparent colours in packed pixel arrays.
 * order 'freq' (most used first) | 'first' (first appearance). At most `max` colours (most frequent kept).
 * -> { colors, total }
 */
export function uniqueColors(arrays, { order = 'freq', max = MAX_COLORS } = {}) {
  const counts = new Map();
  for (const arr of arrays) {
    let prev = -1, run = 0;
    for (let i = 0; i <= arr.length; i++) {
      const c = i < arr.length ? arr[i] : -2;
      if (c === prev) { run++; continue; }
      if (run && (prev >>> 24) !== 0) counts.set(prev, (counts.get(prev) || 0) + run);
      prev = c; run = 1;
    }
  }
  const total = counts.size;
  let list = [...counts.keys()];
  if (order === 'freq' || list.length > max) {
    const byFreq = list.slice().sort((a, b) => counts.get(b) - counts.get(a));
    if (order === 'freq') list = byFreq.slice(0, max);
    else { const keep = new Set(byFreq.slice(0, max)); list = list.filter((c) => keep.has(c)); }
  }
  return { colors: list.map((c) => c >>> 0), total };
}

export async function removeUnused({ confirm = true } = {}) {
  const cur = pal();
  if (!cur.length) return;
  const used = new Set();
  for (const arr of allCelArrays()) {
    let prev = -1;
    for (let i = 0; i < arr.length; i++) { const c = arr[i]; if (c !== prev) { used.add(c); prev = c; } }
  }
  // fully transparent entries act as "eraser" swatches: keep them
  const next = cur.filter((c) => (c >>> 24) === 0 || used.has(c));
  if (next.length === cur.length) { toast('Every palette color is used in the image'); return; }
  if (!next.length && confirm) {
    const ok = await confirmDialog(`None of the ${plural(cur.length, 'color')} appear in the image yet, so the palette would be emptied. Continue? You can undo this.`,
      { title: 'Remove unused colors', okLabel: 'Remove all', danger: true });
    if (!ok) return;
  }
  commit(next, `Removed ${plural(cur.length - next.length, 'unused color')}`);
}

export function removeDuplicates() {
  const cur = pal();
  const seen = new Set();
  const next = cur.filter((c) => (seen.has(c) ? false : (seen.add(c), true)));
  if (next.length === cur.length) { toast('No duplicate colors'); return; }
  commit(next, `Removed ${plural(cur.length - next.length, 'duplicate')}`);
}

export async function clearPalette({ confirm = true } = {}) {
  if (!hasColors()) return;
  if (confirm) {
    const ok = await confirmDialog(`Remove all ${plural(pal().length, 'color')} from the palette? You can undo this.`,
      { title: 'Clear palette', okLabel: 'Clear', danger: true });
    if (!ok) return;
  }
  setPalette([]);
}

export function extractFromImage({ mode = null } = {}) {
  const { colors, total } = uniqueColors(allCelArrays(), { order: 'freq' });
  if (!colors.length) { toast('The image has no colored pixels yet', { type: 'warn' }); return null; }
  const note = total > colors.length ? `${total} unique colors found — keeping the ${colors.length} most used.` : '';
  if (mode) return applyColors(colors, mode, 'Image colors');
  askApply({ title: 'Extract colors from image', name: 'Image colors', colors, note });
  return colors;
}

export function stepPrimary(dir) {
  const p = pal();
  if (!p.length) return;
  let i = primaryIndex();
  i = i < 0 ? (dir > 0 ? 0 : p.length - 1) : (i + dir + p.length) % p.length;
  lastPick = { i, t: 0 };
  focusIdx = i;
  setPrimary(p[i]);
  ui.grid?.querySelector(`.pp-sw[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
}

// =====================================================================================
// Import / export
// =====================================================================================
const baseName = (fn = '') => String(fn).replace(/^.*[\\/]/, '').replace(/(\.(gpl|txt|hex|json|pal|png|gif|jpe?g|webp|bmp))+$/i, '').trim();
const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));

function colorFromJson(v) {
  if (typeof v === 'string') return hexToPacked(v.trim().replace(/^0x/i, '#').replace(/^([0-9a-f]{6}([0-9a-f]{2})?)$/i, '#$1'));
  if (typeof v === 'number' && Number.isFinite(v)) {
    // > 24 bits: our own packed ABGR (project files); otherwise a 0xRRGGBB integer
    if (v > 0xffffff) return v >>> 0;
    return rgba((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  if (Array.isArray(v) && v.length >= 3) return rgba(clamp255(v[0]), clamp255(v[1]), clamp255(v[2]), v.length > 3 ? clamp255(v[3] <= 1 && v[3] % 1 ? v[3] * 255 : v[3]) : 255);
  if (v && typeof v === 'object') {
    if ('hex' in v) return colorFromJson(v.hex);
    if ('color' in v) return colorFromJson(v.color);
    if ('r' in v && 'g' in v && 'b' in v) return rgba(clamp255(v.r), clamp255(v.g), clamp255(v.b), 'a' in v ? clamp255(v.a <= 1 ? v.a * 255 : v.a) : 255);
  }
  return null;
}

function fromJson(data) {
  if (Array.isArray(data)) return { name: '', colors: data.map(colorFromJson) };
  if (data && typeof data === 'object') {
    const list = data.colors || data.colours || data.palette || data.swatches;
    if (Array.isArray(list)) return { name: typeof data.name === 'string' ? data.name : '', colors: list.map(colorFromJson) };
  }
  throw new Error('JSON has no color list');
}

/**
 * Parse palette text: GIMP .gpl, JASC-PAL, JSON (array of hex / {name, colors}), Paint.NET .txt,
 * or plain hex lists (Lospec .hex: one colour per line, with or without '#').
 * -> { name, colors: packed[], truncated: number }
 */
export function parsePaletteText(text, filename = '') {
  text = String(text ?? '').replace(/^﻿/, '');
  const trimmed = text.trim();
  let name = baseName(filename);
  let colors = [];

  let parsedJson = false;
  if (/^[[{]/.test(trimmed)) {
    let data;
    try { data = JSON.parse(trimmed); parsedJson = true; } catch {}
    if (parsedJson) { const r = fromJson(data); if (r.name) name = r.name; colors = r.colors; }
  }
  if (!parsedJson) {
    const lines = text.split(/\r\n|\r|\n/);
    if (/^GIMP Palette/i.test(trimmed)) {
      for (const raw of lines.slice(1)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const nm = /^Name:\s*(.*)$/i.exec(line);
        if (nm) { if (nm[1].trim()) name = nm[1].trim(); continue; }
        if (/^Columns:/i.test(line)) continue;
        const m = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(line);
        if (m) colors.push(rgba(clamp255(m[1]), clamp255(m[2]), clamp255(m[3])));
      }
    } else if (/^JASC-PAL/i.test(trimmed)) {
      for (const raw of lines.slice(3)) {
        const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(\d{1,3}))?/.exec(raw);
        if (m) colors.push(rgba(clamp255(m[1]), clamp255(m[2]), clamp255(m[3]), m[4] != null ? clamp255(m[4]) : 255));
      }
    } else {
      const paintNet = lines.some((l) => /^\s*;/.test(l));
      const tok = /(?:^|[^0-9a-z])(#|0x)?([0-9a-f]{3,8})(?![0-9a-z])/gi;
      for (const raw of lines) {
        const line = raw.replace(/^\s*(;|\/\/).*$/, '').replace(/\s\/\/.*$/, '');
        if (!line.trim()) continue;
        const rgbFn = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+%?))?\s*\)/gi;
        let fm, hadFn = false;
        while ((fm = rgbFn.exec(line))) {
          hadFn = true;
          let a = 255;
          if (fm[4] != null) a = fm[4].endsWith('%') ? clamp255(parseFloat(fm[4]) * 2.55) : clamp255(parseFloat(fm[4]) * 255);
          colors.push(rgba(clamp255(fm[1]), clamp255(fm[2]), clamp255(fm[3]), a));
        }
        if (hadFn) continue;
        let m;
        tok.lastIndex = 0;
        while ((m = tok.exec(line))) {
          const pre = m[1] || '', hx = m[2];
          if ((hx.length === 3 || hx.length === 4) && pre !== '#') continue;
          if (hx.length === 5 || hx.length === 7) continue;
          if (hx.length === 8 && paintNet) colors.push(hexToPacked('#' + hx.slice(2) + hx.slice(0, 2)));
          else colors.push(hexToPacked('#' + hx));
        }
      }
    }
  }
  colors = colors.filter((c) => c != null).map((c) => c >>> 0);
  let truncated = 0;
  if (colors.length > MAX_COLORS) { truncated = colors.length - MAX_COLORS; colors = colors.slice(0, MAX_COLORS); }
  return { name: name || 'Imported palette', colors, truncated };
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file); } catch {}
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not a readable image')); };
    img.src = url;
  });
}

/** Unique colours of an image file in first-appearance order (palette strips keep their order). */
export async function colorsFromImageFile(file) {
  const img = await decodeImage(file);
  const w = img.width, hgt = img.height;
  if (!w || !hgt) throw new Error('empty image');
  if (w * hgt > 4096 * 4096) throw new Error('image is too large');
  const c = document.createElement('canvas');
  c.width = w; c.height = hgt;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  img.close?.();
  const data = g.getImageData(0, 0, w, hgt).data;
  return uniqueColors([new Uint32Array(data.buffer, data.byteOffset, w * hgt)], { order: 'first' });
}

const isImageFile = (f) => /^image\//.test(f.type || '') && !/svg/.test(f.type) || /\.(png|gif|jpe?g|webp|bmp)$/i.test(f.name || '');

/**
 * Import a palette from a File/Blob. mode: 'replace' | 'append' | null (ask with a preview dialog).
 * Resolves to the parsed { name, colors } (or null on failure).
 */
export async function importPaletteFile(file, { mode = null } = {}) {
  if (!file) return null;
  const fname = file.name || 'palette';
  let res;
  try {
    if (isImageFile(file)) {
      const { colors, total } = await colorsFromImageFile(file);
      res = { name: baseName(fname) || 'Image colors', colors, truncated: Math.max(0, total - colors.length), fromImage: true };
    } else {
      res = parsePaletteText(await file.text(), fname);
    }
  } catch (err) {
    toast(`Couldn't read ${fname}: ${err?.message || err}`, { type: 'error' });
    return null;
  }
  if (!res.colors.length) { toast(`No colors found in ${fname}`, { type: 'warn' }); return null; }
  if (mode) { applyColors(res.colors, mode, res.name); return res; }
  const note = res.truncated
    ? (res.fromImage ? `The image has ${res.colors.length + res.truncated} colors — keeping the ${res.colors.length} most used.`
      : `Only the first ${MAX_COLORS} colors are kept.`)
    : '';
  askApply({ title: 'Import palette', name: res.name, colors: res.colors, note });
  return res;
}

async function runImport() {
  const f = await pickFile('.gpl,.txt,.hex,.json,.pal,image/*');
  if (f) await importPaletteFile(f);
}

/** Library palette whose colours match the current palette exactly, if any. */
function matchingPreset(colors = pal()) {
  return PALETTES.find((p) => p.colors.length === colors.length && p.colors.every((hx, i) => hexToPacked(hx) === colors[i])) || null;
}
function paletteName() {
  const preset = matchingPreset();
  if (preset) return preset.name;
  const n = (state.doc?.name || 'Untitled').trim() || 'Untitled';
  return `${n} palette`;
}
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60) || 'palette';

export const EXPORT_FORMATS = [
  { value: 'txt', label: 'Hex list', ext: '.txt', hint: 'One color per line (Lospec .hex style). Works in Aseprite, Pyxel Edit and most editors.' },
  { value: 'json', label: 'JSON', ext: '.json', hint: '{ name, colors: ["#rrggbb", …] } — easy to use in code or re-import here.' },
  { value: 'gpl', label: 'GIMP .gpl', ext: '.gpl.txt', hint: 'GIMP palette text saved as .txt — rename to .gpl for GIMP, Krita, Aseprite or Inkscape.' },
];

/** Palette as text in format 'txt' | 'json' | 'gpl'. */
export function exportPaletteText(format = 'txt', colors = pal(), name = paletteName()) {
  const cleanName = String(name).replace(/[\r\n]+/g, ' ').trim() || 'Palette';
  if (format === 'json') return JSON.stringify({ name: cleanName, colors: colors.map((c) => packedToHex(c)) }, null, 2) + '\n';
  if (format === 'gpl') {
    const pad = (n) => String(n).padStart(3, ' ');
    const lines = ['GIMP Palette', `Name: ${cleanName}`, `Columns: ${Math.max(1, Math.min(16, colors.length))}`, '#'];
    for (const c of colors) {
      const { r, g, b } = unpack(c);
      lines.push(`${pad(r)} ${pad(g)} ${pad(b)}\t${colorName(c) || hex6(c)}`);
    }
    return lines.join('\n') + '\n';
  }
  return colors.map((c) => packedToHex(c).slice(1)).join('\n') + (colors.length ? '\n' : '');
}

export function exportFilename(format = 'txt', name = paletteName()) {
  const f = EXPORT_FORMATS.find((x) => x.value === format) || EXPORT_FORMATS[0];
  return slug(name) + f.ext;
}

export function exportPalette(format = 'txt') {
  if (!hasColors()) { toast('The palette is empty', { type: 'warn' }); return Promise.resolve(false); }
  return saveFile(exportFilename(format), exportPaletteText(format));
}

function openExportDialog() {
  if (!hasColors()) { toast('The palette is empty', { type: 'warn' }); return; }
  let fmt = 'txt';
  try { const v = localStorage.getItem('gridloom:pp:exportFmt'); if (EXPORT_FORMATS.some((f) => f.value === v)) fmt = v; } catch {}
  const area = h('textarea', { class: 'input pp-exp-text', rows: 9, readonly: true, spellcheck: 'false', 'aria-label': 'Exported palette text' });
  const file = h('code', { class: 'pp-exp-file' });
  const hint = h('p', { class: 'pp-exp-hint' });
  const update = () => {
    area.value = exportPaletteText(fmt);
    file.textContent = exportFilename(fmt);
    hint.textContent = EXPORT_FORMATS.find((f) => f.value === fmt).hint;
    try { localStorage.setItem('gridloom:pp:exportFmt', fmt); } catch {}
  };
  const seg = segmented({ choices: EXPORT_FORMATS.map((f) => ({ value: f.value, label: f.label })), value: fmt, ariaLabel: 'Format', onChange: (v) => { fmt = v; update(); } });
  update();
  openDialog({
    title: 'Export palette', width: '480px', className: 'pp-dlg',
    content: h('div', { class: 'pp-exp' },
      h('div', { class: 'pp-exp-row' }, seg.el, h('span', { class: 'pp-exp-count mono' }, plural(pal().length, 'color'))),
      hint, area, h('div', { class: 'pp-exp-row muted small' }, 'File: ', file)),
    buttons: [
      { label: 'Close' },
      { label: 'Copy', onClick: () => { copyText(area.value); return false; } },
      { label: 'Save file', primary: true, onClick: () => { saveFile(exportFilename(fmt), exportPaletteText(fmt)); } },
    ],
  });
}

// =====================================================================================
// Dialogs
// =====================================================================================
/** Colour strip preview: rows of hard-stop gradients (one element per row, cheap for 256 colours). */
function strip(colors, { perRow = 32, rowHeight = 12 } = {}) {
  const css = colors.map((c) => (typeof c === 'string' ? c : packedToCss(c)));
  const n = css.length;
  const el = h('div', { class: 'pp-strip', 'aria-hidden': 'true' });
  if (!n) return el;
  const rows = Math.ceil(n / perRow);
  const per = Math.ceil(n / rows);
  for (let r = 0; r < rows; r++) {
    const part = css.slice(r * per, (r + 1) * per);
    const step = 100 / per;
    const stops = part.map((c, i) => `${c} ${(i * step).toFixed(3)}% ${((i + 1) * step).toFixed(3)}%`).join(',');
    el.append(h('div', { class: 'pp-strip-row', style: { height: rowHeight + 'px', backgroundImage: `linear-gradient(90deg,${stops}),var(--pp-checker)`, backgroundSize: `100% 100%, 8px 8px` } }));
  }
  return el;
}

function askApply({ title, name, colors, note = '' }) {
  const cur = pal();
  return new Promise((resolve) => {
    let result = null;
    openDialog({
      title, width: '440px', className: 'pp-dlg',
      content: h('div', { class: 'pp-apply' },
        h('div', { class: 'pp-apply-head' }, h('strong', {}, name), h('span', { class: 'mono muted' }, plural(colors.length, 'color'))),
        strip(colors, { perRow: 32, rowHeight: 16 }),
        note ? h('p', { class: 'pp-apply-note' }, note) : null,
        h('p', { class: 'dlg-text small' }, cur.length
          ? `Replace the current ${plural(cur.length, 'color')}, or append the new ones (colors already present are skipped).`
          : 'The current palette is empty.')),
      buttons: [
        { label: 'Cancel' },
        cur.length ? { label: 'Append', onClick: () => { result = applyColors(colors, 'append', name); } } : null,
        { label: cur.length ? 'Replace' : 'Use palette', primary: true, onClick: () => { result = applyColors(colors, 'replace', name); } },
      ].filter(Boolean),
      onClose: () => resolve(result),
    });
  });
}

/** Palette library dialog. */
export function openLibrary() {
  const search = h('input', { class: 'input pp-lib-search', type: 'search', placeholder: 'Search palettes, e.g. "game boy", "64"', 'aria-label': 'Search palettes', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div', { class: 'pp-lib-list' });
  const current = matchingPreset();
  let api = null;

  const matches = (p, q) => {
    if (!q) return true;
    const hay = `${p.name} ${p.group} ${p.note || ''} ${p.author || ''} ${p.id} ${p.colors.length}`.toLowerCase();
    return q.split(/\s+/).every((w) => hay.includes(w));
  };
  const item = (p) => {
    const packed = () => p.colors.map((hx) => hexToPacked(hx));
    return h('div', { class: ['pp-lib-item', current?.id === p.id && 'is-current'], dataset: { id: p.id } },
      h('div', { class: 'pp-lib-meta' },
        h('span', { class: 'pp-lib-name' }, p.name),
        h('span', { class: 'pp-lib-count mono' }, String(p.colors.length)),
        current?.id === p.id ? h('span', { class: 'pp-lib-badge' }, 'In use') : null,
        (p.note || p.author) ? h('span', { class: 'pp-lib-note' }, [p.author ? `by ${p.author}` : '', p.note || ''].filter(Boolean).join(' · ')) : null),
      strip(p.colors, { perRow: 32, rowHeight: p.colors.length > 32 ? 9 : 14 }),
      h('div', { class: 'pp-lib-btns' },
        h('button', { class: 'btn btn-sm', type: 'button', title: `Add ${p.name} colors to the current palette`, on: { click: () => { if (applyColors(packed(), 'append', p.name)) api?.close(); } } }, 'Append'),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', title: `Use ${p.name} as the palette`, on: { click: () => { if (applyColors(packed(), 'replace', p.name)) api?.close(); } } }, 'Replace')));
  };
  const renderList = () => {
    const q = search.value.trim().toLowerCase();
    const kids = [];
    for (const g of PALETTE_GROUPS) {
      const items = PALETTES.filter((p) => p.group === g && matches(p, q));
      if (!items.length) continue;
      kids.push(h('h3', { class: 'pp-lib-group' }, g, h('span', { class: 'pp-lib-gcount mono' }, String(items.length))));
      for (const p of items) kids.push(item(p));
    }
    if (!kids.length) kids.push(h('div', { class: 'empty' }, `No palettes match “${search.value.trim()}”.`));
    list.replaceChildren(...kids);
  };
  search.addEventListener('input', renderList);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
  });
  renderList();
  api = openDialog({
    title: 'Palette library', width: '620px', className: 'pp-dlg pp-lib-dlg',
    content: h('div', { class: 'pp-lib' },
      h('div', { class: 'pp-lib-top' }, search,
        h('p', { class: 'pp-lib-sub muted small' }, `${PALETTES.length} palettes · Replace swaps the palette, Append adds new colors. Both can be undone.`)),
      list),
    buttons: [{ label: 'Close' }],
  });
  return api;
}

/** Edit-colour dialog for swatch i (hex + native picker + alpha). */
export function openEditDialog(i) {
  const old = pal()[i];
  if (old === undefined) return null;
  let cur = old >>> 0;
  let valid = true;
  const after = h('span', { class: 'pp-ed-swatch' });
  const before = h('span', { class: 'pp-ed-swatch', style: { background: packedToCss(old) } });
  const nameEl = h('span', { class: 'pp-ed-name muted small' });
  const hexIn = h('input', { class: 'input mono pp-ed-hex', value: packedToHex(old), spellcheck: 'false', autocomplete: 'off', maxlength: '10', 'aria-label': 'Hex color', autofocus: true });
  const picker = h('input', { type: 'color', class: 'pp-ed-picker', value: hex6(old), 'aria-label': 'Pick color', title: 'Open the system color picker' });
  const alpha = rangeField({ label: 'Alpha', min: 0, max: 255, step: 1, value: (old >>> 24) & 255, onInput: (v) => { cur = withAlpha(cur, v); sync('alpha'); } });
  alpha.el.classList.add('pp-ed-alpha');

  function sync(from) {
    after.style.background = packedToCss(cur);
    if (from !== 'hex') { hexIn.value = packedToHex(cur); valid = true; }
    if (from !== 'picker') picker.value = hex6(cur);
    if (from !== 'alpha') alpha.set((cur >>> 24) & 255);
    hexIn.classList.toggle('pp-invalid', !valid);
    hexIn.setAttribute('aria-invalid', String(!valid));
    nameEl.textContent = colorName(cur);
  }
  hexIn.addEventListener('input', () => {
    const v = hexIn.value.trim();
    const c = hexToPacked(v.startsWith('#') ? v : '#' + v);
    valid = c != null;
    if (valid) cur = c;
    sync('hex');
  });
  hexIn.addEventListener('blur', () => { if (valid) hexIn.value = packedToHex(cur); });
  picker.addEventListener('input', () => { const c = hexToPacked(picker.value); if (c != null) { cur = withAlpha(c, (cur >>> 24) & 255); sync('picker'); } });
  sync('init');

  return openDialog({
    title: `Edit color ${i}`, width: '360px', className: 'pp-dlg',
    content: h('div', { class: 'pp-ed' },
      h('div', { class: 'pp-ed-compare' }, h('div', { class: 'pp-ed-half' }, before, h('span', { class: 'pp-ed-lbl' }, 'Before')),
        h('div', { class: 'pp-ed-half' }, after, h('span', { class: 'pp-ed-lbl' }, 'After'))),
      h('div', { class: 'pp-ed-row' }, picker, hexIn),
      nameEl,
      alpha.el),
    buttons: [
      { label: 'Cancel' },
      { label: 'Apply', primary: true, onClick: () => {
        if (!valid) { toast('Enter a hex color like #ff5b37', { type: 'warn' }); hexIn.focus(); return false; }
        if (pal()[i] === undefined) return;
        setSwatchColor(i, cur);
      } },
    ],
  });
}

// =====================================================================================
// Panel UI
// =====================================================================================
function buildActions() {
  ui.sizeSeg = segmented({
    choices: [{ value: 'S', label: 'S', title: 'Small swatches' }, { value: 'M', label: 'M', title: 'Medium swatches' }, { value: 'L', label: 'L', title: 'Large swatches' }],
    value: size, ariaLabel: 'Swatch size',
    onChange: (v) => { size = v; saveSize(v); render(true); },
  });
  ui.sizeSeg.el.classList.add('pp-size');
  const lib = h('button', { class: 'icon-btn pp-act', type: 'button', title: 'Palette library', 'aria-label': 'Palette library', html: ICON_LIBRARY, on: { click: () => runCommand('palette.library') } });
  const more = h('button', { class: 'icon-btn pp-act', type: 'button', title: 'Palette menu', 'aria-label': 'Palette menu', 'aria-haspopup': 'menu', html: ICONS.more });
  more.addEventListener('click', () => {
    const r = more.getBoundingClientRect();
    contextMenu(Math.max(6, r.right - 230), r.bottom + 4, paletteMenuItems());
  });
  ui.actions.replaceChildren(ui.sizeSeg.el, lib, more);
}

function paletteMenuItems() {
  const n = pal().length;
  const cmd = (id) => () => runCommand(id);
  return [
    { label: 'Palette library…', run: cmd('palette.library') },
    { label: 'Import palette…', run: cmd('palette.import') },
    { label: 'Export palette…', run: cmd('palette.export'), disabled: !n },
    { label: 'Extract colors from image', run: cmd('palette.extract') },
    { separator: true },
    { label: 'Add primary color', run: cmd('palette.addPrimary'), disabled: n >= MAX_COLORS },
    { label: 'Sort by hue', run: cmd('palette.sortHue'), disabled: n < 2 },
    { label: 'Sort by luminance', run: cmd('palette.sortLum'), disabled: n < 2 },
    { label: 'Sort by saturation', run: cmd('palette.sortSat'), disabled: n < 2 },
    { separator: true },
    { label: 'Remove unused colors', run: cmd('palette.removeUnused'), disabled: !n },
    { label: 'Remove duplicates', run: cmd('palette.removeDuplicates'), disabled: n < 2 },
    { label: 'Clear palette…', run: cmd('palette.clear'), disabled: !n, danger: true },
  ];
}

function swatchMenuItems(i) {
  const p = pal();
  const c = p[i];
  return [
    { label: 'Set as primary', run: () => pickPrimary(i), checked: state.primary === c },
    { label: 'Set as secondary', run: () => pickSecondary(i), checked: state.secondary === c },
    { separator: true },
    { label: 'Edit color…', run: () => openEditDialog(i), shortcut: 'F2' },
    { label: `Copy ${packedToHex(c)}`, run: () => copyText(packedToHex(c)) },
    { label: 'Duplicate', run: () => duplicateSwatch(i), disabled: p.length >= MAX_COLORS },
    { label: 'Move earlier', run: () => moveSwatch(i, i - 1), disabled: i === 0, shortcut: 'Alt+←' },
    { label: 'Move later', run: () => moveSwatch(i, i + 1), disabled: i === p.length - 1, shortcut: 'Alt+→' },
    { separator: true },
    { label: 'Delete', run: () => deleteSwatch(i), danger: true, shortcut: 'Del' },
  ];
}

function openSwatchMenu(i, x, y) {
  if (pal()[i] === undefined) return;
  focusIdx = i;
  contextMenu(x, y, swatchMenuItems(i));
}

function swatchLabel(i, c) {
  const nm = colorName(c);
  return `Color ${i}, ${packedToHex(c)}${nm ? ', ' + nm : ''}`;
}

/** Rebuild the panel body (cheap no-op when palette and size are unchanged). */
function render(force = false) {
  if (!ui.body || !state.doc) return;
  const p = pal();
  const sig = size + '|' + p.join(',');
  if (!force && sig === lastSig) { updateMarkers(); return; }
  lastSig = sig;
  const hadFocus = !!ui.root && ui.root.contains(document.activeElement) && document.activeElement !== document.body;
  const focusWasAdd = hadFocus && document.activeElement === ui.add;
  cancelDrag();
  cancelPress();
  hoverIdx = -1;

  ui.root = h('div', { class: 'pp-root', dataset: { size } });
  ui.add = h('button', {
    class: 'pp-add', type: 'button', html: ICON_PLUS,
    on: { click: () => runCommand('palette.addPrimary') },
  }, h('span', { class: 'pp-add-dot' }));

  if (!p.length) {
    ui.grid = null; ui.dropbar = null;
    ui.root.append(h('div', { class: 'pp-empty' },
      h('div', { class: 'pp-empty-art', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
      h('p', { class: 'pp-empty-title' }, 'No colors in this palette'),
      h('p', { class: 'pp-empty-sub' }, 'Add the current color, pick a preset, or import a .gpl / .hex file.'),
      h('div', { class: 'pp-empty-btns' },
        h('button', { class: 'btn btn-sm', type: 'button', on: { click: () => runCommand('palette.addPrimary') } }, 'Add current color'),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => runCommand('palette.library') } }, 'Browse library'))));
    ui.info = null;
    ui.body.replaceChildren(ui.root);
    if (hadFocus) ui.root.querySelector('.btn')?.focus();
    return;
  }

  focusIdx = Math.max(0, Math.min(focusIdx, p.length - 1));
  const kids = new Array(p.length);
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    kids[i] = h('button', {
      class: ['pp-sw', ((c >>> 24) & 255) < 255 && 'is-alpha'], type: 'button', tabindex: i === focusIdx ? '0' : '-1',
      dataset: { i: String(i) }, title: `${i} · ${packedToHex(c)}${colorName(c) ? ' · ' + colorName(c) : ''}`,
      'aria-label': swatchLabel(i, c),
    }, h('span', { class: 'pp-sw-c', style: { background: packedToCss(c) } }));
  }
  ui.dropbar = h('div', { class: 'pp-dropbar', 'aria-hidden': 'true' });
  ui.grid = h('div', { class: 'pp-grid', role: 'group', 'aria-label': `Palette, ${plural(p.length, 'color')}. Arrow keys move, Enter picks primary, Shift+Enter secondary, F2 edits, Alt+arrows reorder, Delete removes.` },
    kids, ui.add, ui.dropbar);
  wireGrid(ui.grid);

  ui.info = h('div', { class: 'pp-info', 'aria-live': 'off' },
    h('span', { class: 'pp-info-main mono' }),
    h('span', { class: 'pp-info-ps mono' }, h('span', { class: 'pp-chip pp-chip-p', title: 'Primary color index' }), h('span', { class: 'pp-chip pp-chip-s', title: 'Secondary color index' })));

  ui.root.append(ui.grid, ui.info);
  ui.body.replaceChildren(ui.root);
  updateMarkers();
  if (hadFocus) {
    if (focusWasAdd) ui.add.focus({ preventScroll: true });
    else focusSwatch(focusIdx);
  }
}

function swatchEls() { return ui.grid ? ui.grid.querySelectorAll('.pp-sw') : []; }

function updateMarkers() {
  if (!ui.root) return;
  const p = pal();
  const P = state.primary >>> 0, S = state.secondary >>> 0;
  for (const el of swatchEls()) {
    const c = p[+el.dataset.i];
    const isP = c === P, isS = c === S;
    el.classList.toggle('is-p', isP);
    el.classList.toggle('is-s', isS);
    el.setAttribute('aria-pressed', String(isP));
    el.setAttribute('aria-label', swatchLabel(+el.dataset.i, c) + (isP ? ', primary' : '') + (isS ? ', secondary' : ''));
  }
  if (ui.add) {
    const dot = ui.add.querySelector('.pp-add-dot');
    if (dot) dot.style.background = packedToCss(P);
    const inPal = p.indexOf(P);
    ui.add.title = inPal >= 0 ? `Primary ${packedToHex(P)} is already color ${inPal}` : `Add primary color ${packedToHex(P)} to the palette`;
    ui.add.setAttribute('aria-label', ui.add.title);
  }
  updateInfo();
}

function updateInfo() {
  if (!ui.info) return;
  const p = pal();
  const main = ui.info.querySelector('.pp-info-main');
  let idx = hoverIdx;
  if (idx < 0 && ui.grid && ui.grid.contains(document.activeElement)) {
    const d = document.activeElement?.dataset?.i;
    if (d != null) idx = +d;
  }
  if (idx >= 0 && idx < p.length) {
    const c = p[idx], nm = colorName(c);
    main.replaceChildren(h('b', {}, String(idx)), ' ', packedToHex(c), ...(nm ? [h('span', { class: 'pp-info-name' }, ' ' + nm)] : []));
  } else {
    main.textContent = plural(p.length, 'color');
  }
  const pi = primaryIndex(), si = p.indexOf(state.secondary >>> 0);
  ui.info.querySelector('.pp-chip-p').textContent = `P ${pi >= 0 ? pi : '–'}`;
  ui.info.querySelector('.pp-chip-s').textContent = `S ${si >= 0 ? si : '–'}`;
}

function focusSwatch(i) {
  const els = swatchEls();
  if (!els.length) return;
  i = Math.max(0, Math.min(els.length - 1, i));
  focusIdx = i;
  for (const el of els) el.tabIndex = +el.dataset.i === i ? 0 : -1;
  els[i].focus();
}

function flashSwatch(i) {
  const el = ui.grid?.querySelector(`.pp-sw[data-i="${i}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'nearest' });
  el.classList.remove('pp-flash');
  void el.offsetWidth;
  el.classList.add('pp-flash');
  setTimeout(() => el.classList.remove('pp-flash'), 700);
}

function columnCount() {
  const els = swatchEls();
  if (!els.length) return 1;
  const top = els[0].offsetTop;
  let n = 0;
  for (const el of els) { if (el.offsetTop !== top) break; n++; }
  return Math.max(1, n);
}

// ---------------- pointer / keyboard wiring ----------------
function wireGrid(grid) {
  grid.addEventListener('pointerdown', onDown);
  grid.addEventListener('pointermove', onMove);
  grid.addEventListener('pointerup', onUp);
  grid.addEventListener('pointercancel', onCancelPointer);
  grid.addEventListener('lostpointercapture', (e) => { if (drag && e.pointerId === drag.id && drag.active) cancelDrag(); });
  grid.addEventListener('contextmenu', onContextMenu);
  grid.addEventListener('keydown', onKey);
  grid.addEventListener('click', (e) => {
    // keyboard / assistive-tech activation only; pointer picks happen in onUp
    if (e.detail !== 0) return;
    const sw = e.target.closest?.('.pp-sw');
    if (sw) pickPrimary(+sw.dataset.i);
  });
  grid.addEventListener('pointerover', (e) => {
    if (drag?.active) return;
    const sw = e.target.closest?.('.pp-sw');
    hoverIdx = sw ? +sw.dataset.i : -1;
    updateInfo();
  });
  grid.addEventListener('pointerleave', () => { hoverIdx = -1; updateInfo(); });
  grid.addEventListener('focusin', (e) => {
    const sw = e.target.closest?.('.pp-sw');
    if (sw) {
      focusIdx = +sw.dataset.i;
      for (const el of swatchEls()) el.tabIndex = el === sw ? 0 : -1;
    }
    updateInfo();
  });
  grid.addEventListener('focusout', () => requestAnimationFrame(updateInfo));
}

function onDown(e) {
  lastPointerType = e.pointerType || 'mouse';
  const sw = e.target.closest?.('.pp-sw');
  if (!sw) return;
  const i = +sw.dataset.i;
  if (e.pointerType === 'touch') {
    cancelPress();
    press = { id: e.pointerId, i, x0: e.clientX, y0: e.clientY, fired: false, moved: false, timer: 0 };
    press.timer = setTimeout(() => firePress(), LONG_PRESS_MS);
    return;
  }
  if (e.button !== 0) return;
  if (e.ctrlKey && IS_MAC) return; // Ctrl+click = context menu on macOS
  cancelDrag();
  drag = { id: e.pointerId, i, x0: e.clientX, y0: e.clientY, active: false, alt: e.altKey };
  try { ui.grid.setPointerCapture(e.pointerId); } catch {}
}

function firePress() {
  if (!press || press.fired || press.moved) return;
  press.fired = true;
  lastLongPressAt = Date.now();
  try { navigator.vibrate?.(12); } catch {}
  openSwatchMenu(press.i, press.x0 + 4, press.y0 + 4);
}
function cancelPress() {
  if (press) clearTimeout(press.timer);
  press = null;
}

function onMove(e) {
  if (press && e.pointerId === press.id) {
    if (Math.hypot(e.clientX - press.x0, e.clientY - press.y0) > 10) { press.moved = true; clearTimeout(press.timer); }
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  drag.cx = e.clientX; drag.cy = e.clientY;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_THRESHOLD) return;
    startDrag();
  }
  moveGhost();
  updateDrop();
}

function onUp(e) {
  if (press && e.pointerId === press.id) {
    const pr = press;
    cancelPress();
    if (!pr.fired && !pr.moved) tapPick(pr.i);
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  if (d.active) { finishDrop(); return; }
  drag = null;
  try { ui.grid?.releasePointerCapture(e.pointerId); } catch {}
  if (d.alt) pickSecondary(d.i);
  else tapPick(d.i);
}

function tapPick(i) {
  const now = performance.now();
  const dbl = lastPick.i === i && now - lastPick.t < 380;
  pickPrimary(i);
  lastPick = { i, t: dbl ? 0 : now };
  if (dbl) openEditDialog(i);
}

function onCancelPointer(e) {
  if (press && e.pointerId === press.id) cancelPress();
  if (drag && e.pointerId === drag.id) cancelDrag();
}

function onContextMenu(e) {
  e.preventDefault();
  const sw = e.target.closest?.('.pp-sw');
  const touchy = lastPointerType === 'touch' || e.pointerType === 'touch' || (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents);
  if (touchy) {
    // long-press on touch: our timer may already have opened the menu
    if (press && sw) { firePress(); return; }
    if (Date.now() - lastLongPressAt < 1200) return;
    if (sw) openSwatchMenu(+sw.dataset.i, e.clientX, e.clientY);
    else contextMenu(e.clientX, e.clientY, paletteMenuItems());
    return;
  }
  if (!sw) { contextMenu(e.clientX, e.clientY, paletteMenuItems()); return; }
  const i = +sw.dataset.i;
  if (e.shiftKey || (e.ctrlKey && IS_MAC && e.altKey)) openSwatchMenu(i, e.clientX, e.clientY);
  else pickSecondary(i);
}

function onKey(e) {
  const sw = e.target.closest?.('.pp-sw');
  if (!sw) return;
  const i = +sw.dataset.i;
  const n = pal().length;
  // Delete / F2 / Home / End / Enter are app shortcuts too: a swatch that only kept focus after a click
  // leaves them to the app (so Delete clears the selection instead of removing the palette colour).
  if (!/^Arrow/.test(e.key) && e.key !== 'ContextMenu' && !keyboardFocused(sw)) return;
  let to = null;
  switch (e.key) {
    case 'ArrowRight': to = i + 1; break;
    case 'ArrowLeft': to = i - 1; break;
    case 'ArrowDown': to = i + columnCount(); break;
    case 'ArrowUp': to = i - columnCount(); break;
    case 'Home': to = 0; break;
    case 'End': to = n - 1; break;
    case 'Enter':
      if (!e.shiftKey) return; // native button click -> primary
      pickSecondary(i); break;
    case 'Delete': case 'Backspace': deleteSwatch(i); break;
    case 'F2': openEditDialog(i); break;
    case 'ContextMenu': { const r = sw.getBoundingClientRect(); openSwatchMenu(i, r.left, r.bottom + 2); break; }
    case 'F10':
      if (!e.shiftKey) return;
      { const r = sw.getBoundingClientRect(); openSwatchMenu(i, r.left, r.bottom + 2); }
      break;
    default: return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (to == null) return;
  to = Math.max(0, Math.min(n - 1, to));
  if (e.altKey && /^Arrow/.test(e.key)) moveSwatch(i, to);
  else focusSwatch(to);
}

// ---------------- drag reorder ----------------
function startDrag() {
  drag.active = true;
  const c = pal()[drag.i];
  const src = ui.grid.querySelector(`.pp-sw[data-i="${drag.i}"]`);
  src?.classList.add('pp-dragging');
  drag.ghost = h('div', { class: 'pp-ghost', 'aria-hidden': 'true' }, h('span', { style: { background: packedToCss(c) } }));
  document.body.append(drag.ghost);
  ui.root?.classList.add('pp-is-dragging');
  window.addEventListener('keydown', onDragKey, true);
  const tick = () => {
    if (!drag?.active) return;
    autoScroll();
    drag.raf = requestAnimationFrame(tick);
  };
  drag.raf = requestAnimationFrame(tick);
}

function onDragKey(e) {
  if (e.key === 'Escape' && drag?.active) { e.preventDefault(); e.stopPropagation(); cancelDrag(); }
}

function moveGhost() {
  if (drag?.ghost) drag.ghost.style.transform = `translate(${drag.cx}px, ${drag.cy}px)`;
}

function autoScroll() {
  const g = ui.grid;
  if (!g || g.scrollHeight <= g.clientHeight) return;
  const r = g.getBoundingClientRect();
  const edge = 24;
  let dy = 0;
  if (drag.cy < r.top + edge) dy = -Math.ceil((r.top + edge - drag.cy) / 3);
  else if (drag.cy > r.bottom - edge) dy = Math.ceil((drag.cy - (r.bottom - edge)) / 3);
  if (dy && drag.cx > r.left - 40 && drag.cx < r.right + 40) { g.scrollTop += Math.max(-14, Math.min(14, dy)); updateDrop(); }
}

/** Insertion index (0..n) nearest to the pointer, or null when the pointer is well outside the grid. */
function updateDrop() {
  const g = ui.grid;
  if (!g || !drag) return;
  const gr = g.getBoundingClientRect();
  const x = drag.cx, y = drag.cy;
  const out = x < gr.left - 32 || x > gr.right + 32 || y < gr.top - 32 || y > gr.bottom + 32;
  if (out) { drag.drop = null; ui.dropbar.classList.remove('on'); drag.ghost?.classList.add('pp-ghost-out'); return; }
  drag.ghost?.classList.remove('pp-ghost-out');
  let best = null, bd = Infinity;
  for (const el of swatchEls()) {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const d = Math.abs(cx - x) + Math.abs(cy - y) * 2.2; // prefer same row
    if (d < bd) { bd = d; best = { el, r, cx }; }
  }
  if (!best) return;
  const i = +best.el.dataset.i;
  const after = x >= best.cx;
  drag.drop = after ? i + 1 : i;
  const gap = parseFloat(getComputedStyle(g).columnGap) || 4;
  const left = (after ? best.r.right + gap / 2 : best.r.left - gap / 2) - gr.left + g.scrollLeft - g.clientLeft;
  const top = best.r.top - gr.top + g.scrollTop - g.clientTop;
  const bar = ui.dropbar;
  bar.style.transform = `translate(${Math.round(left - 1.5)}px, ${Math.round(top - 2)}px)`;
  bar.style.height = best.r.height + 4 + 'px';
  const noop = drag.drop === drag.i || drag.drop === drag.i + 1;
  bar.classList.toggle('on', !noop);
}

function finishDrop() {
  const d = drag;
  const from = d.i, at = d.drop;
  cancelDrag();
  if (at == null) return;
  if (at === from || at === from + 1) return;
  moveSwatch(from, at > from ? at - 1 : at);
}

function cancelDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.raf) cancelAnimationFrame(d.raf);
  d.ghost?.remove();
  window.removeEventListener('keydown', onDragKey, true);
  try { ui.grid?.releasePointerCapture(d.id); } catch {}
  ui.grid?.querySelector('.pp-dragging')?.classList.remove('pp-dragging');
  ui.dropbar?.classList.remove('on');
  ui.root?.classList.remove('pp-is-dragging');
}

// =====================================================================================
// Commands + init
// =====================================================================================
function registerCommands() {
  const many = () => pal().length > 1;
  const defs = [
    { id: 'palette.library', label: 'Palette library…', run: () => openLibrary(), keywords: 'preset palettes lospec pico-8 game boy nes c64 endesga sweetie beads floss', order: 10 },
    { id: 'palette.import', label: 'Import palette…', run: (arg) => (arg && typeof arg === 'object' && 'name' in arg && typeof arg.text === 'function' ? importPaletteFile(arg) : runImport()), keywords: 'gpl gimp hex lospec json load open palette', order: 20 },
    { id: 'palette.export', label: 'Export palette…', run: (fmt) => (typeof fmt === 'string' ? exportPalette(fmt) : openExportDialog()), enabled: hasColors, keywords: 'save gpl hex json palette download', order: 30 },
    { id: 'palette.extract', label: 'Extract palette from image', run: () => extractFromImage(), keywords: 'colours colors used image unique', order: 40 },
    { id: 'palette.addPrimary', label: 'Add primary color to palette', run: () => addPrimary(), enabled: () => !!state.doc && pal().length < MAX_COLORS, keywords: 'swatch new', order: 45 },
    { id: 'palette.sortHue', label: 'Sort palette by hue', run: () => sortPalette('hue'), enabled: many, order: 50 },
    { id: 'palette.sortLum', label: 'Sort palette by luminance', run: () => sortPalette('lum'), enabled: many, keywords: 'brightness lightness', order: 51 },
    { id: 'palette.sortSat', label: 'Sort palette by saturation', run: () => sortPalette('sat'), enabled: many, keywords: 'chroma', order: 52 },
    { id: 'palette.removeUnused', label: 'Remove unused palette colors', run: () => removeUnused(), enabled: hasColors, keywords: 'clean purge', order: 60 },
    { id: 'palette.removeDuplicates', label: 'Remove duplicate palette colors', run: () => removeDuplicates(), enabled: many, keywords: 'clean dedupe', order: 61 },
    { id: 'palette.clear', label: 'Clear palette…', run: () => clearPalette(), enabled: hasColors, keywords: 'empty delete all', order: 70 },
    { id: 'palette.next', label: 'Next palette color', run: () => stepPrimary(1), enabled: hasColors, keywords: 'primary step forward', order: 80 },
    { id: 'palette.prev', label: 'Previous palette color', run: () => stepPrimary(-1), enabled: hasColors, keywords: 'primary step back', order: 81 },
  ];
  for (const { order, ...def } of defs) {
    registerCommand(def);
    addMenuItem('edit', { command: def.id, group: 'palette', submenu: 'Palette', order });
  }
}

export function init() {
  installModality();
  size = loadSize();
  ui.actions = document.querySelector('#panel-palette .panel-actions');
  ui.body = document.querySelector('#panel-palette .panel-body');
  registerCommands();
  if (!ui.body) return;
  ui.body.classList.add('pp-body');
  if (ui.actions) buildActions();
  render(true);
  bus.on('doc:new', () => { lastPick = { i: -1, t: 0 }; focusIdx = 0; render(true); });
  bus.on('doc:changed', () => render());
  bus.on('palette:changed', () => render());
  bus.on('color:changed', () => updateMarkers());
}
