// io/samples — the Samples gallery: ready-made documents that each show off one feature
// (animation + onion skin, seamless tiles, bead / cross-stitch / knitting charts, LED matrices,
// layers on a big retro canvas, sprite sheets, pixel type, generators).
//   File › Samples gallery…   (file.samples)          a dialog of cards with live thumbnails
//   File › Samples › <name>   (file.loadSample, arg)   same loader, straight from the menu
//   Mod+K "Open sample: …"    (file.sample.<id>)       one palette command per sample
// Every sample is built programmatically (hand-drawn character grids or seeded generators), so the
// module ships no binary data. Built docs are cached for the thumbnails and cloned when loaded.
// Prefix: sm-
import {
  state, bus, h, svgIcon, openDialog, confirmDialog, toast,
  registerCommand, addMenuItem, runCommand, commands,
  setDoc, cloneDoc, setView, setWrap, setPlaying,
  uid, celKey, hexToPacked, rgba, compositeFrame,
} from '../core/index.js';
import { buildSampleDoc } from './project.js';
import { PALETTES } from '../data/palettes.js';
import { renderText } from '../data/fonts.js';
import { STAMPS, stampToPixels } from '../data/stamps.js';
import { generators, mulberry32, ihash } from '../features/effects.js';

// ============================================================================
// Small helpers for building documents
// ============================================================================
const hexes = (list) => list.map((x) => hexToPacked(x));
const paletteHex = (id) => (PALETTES.find((p) => p.id === id)?.colors || []).slice();
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x, y) => (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
const mod = (a, n) => ((a % n) + n) % n;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/**
 * A blank multi-layer, multi-frame document.
 * layers: names, bottom first. Returns { doc, cel(layerIndex, frameIndex) -> Uint32Array }.
 */
function makeDoc({ name, w, h: hh, palette, layers = ['Layer 1'], frames = 1, duration = 100, view, craft = null }) {
  const L = layers.map((n) => ({ id: uid('L'), name: n, visible: true, locked: false, opacity: 1, blend: 'normal' }));
  const durs = Array.isArray(duration) ? duration : null;
  const F = Array.from({ length: frames }, (_, i) => ({ id: uid('F'), duration: durs ? durs[i % durs.length] : duration }));
  const doc = {
    version: 1, name, width: w, height: hh,
    layers: L, frames: F, cels: {}, palette: palette.slice(),
    activeLayer: L[L.length - 1].id, activeFrame: F[0].id,
    meta: { created: Date.now(), sample: true, view: { cellStyle: 'square', majorEvery: 8, tilePreview: false, ...(view || {}) } },
  };
  if (craft) doc.meta.craft = { mode: craft, cellStyle: doc.meta.view.cellStyle, majorEvery: doc.meta.view.majorEvery };
  const cel = (li, fi = 0) => {
    const k = celKey(L[li].id, F[fi].id);
    return doc.cels[k] || (doc.cels[k] = new Uint32Array(w * hh));
  };
  return { doc, cel };
}

/** Paint a character grid into a cel. legend: { char: packed }; unknown chars are skipped. */
function blit(cel, W, H, rows, legend, ox = 0, oy = 0, { flipX = false } = {}) {
  const rw = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (let y = 0; y < rows.length; y++) {
    const r = rows[y];
    for (let x = 0; x < r.length; x++) {
      const c = legend[r[x]];
      if (c === undefined) continue;
      const px = ox + (flipX ? rw - 1 - x : x), py = oy + y;
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      cel[py * W + px] = c;
    }
  }
}
/** Mirror the left half of every row onto the right half (rows given as left halves). */
const mirrorRows = (rows, odd = false) => rows.map((r) => r + [...r].reverse().join('').slice(odd ? 1 : 0));
const legendOf = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, typeof v === 'number' ? v : hexToPacked(v)]));
const put = (cel, W, H, x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) cel[y * W + x] = c; };
function disc(cel, W, H, cx, cy, r, c) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) put(cel, W, H, x, y, c);
}

/** Bresenham line (clipped). */
function line(cel, W, H, x0, y0, x1, y1, c) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    put(cel, W, H, x0, y0, c);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

// ============================================================================
// 1. Bouncy slime (the built-in sample from io/project)
// ============================================================================
function buildSlime() {
  const doc = buildSampleDoc();
  doc.meta.view = { cellStyle: 'square', majorEvery: 8, tilePreview: false };
  return doc;
}

// ============================================================================
// 2. Knight walk cycle — 24×24, 4 frames, parts composed per frame with a body bob
// ============================================================================
const KNIGHT_LEGEND = {
  o: '#1a1c2c', D: '#333c57', M: '#566c86', L: '#94b0c2', W: '#f4f4f4',
  r: '#b13e53', R: '#ef7d57', p: '#5d275d', b: '#3b5dc9', B: '#29366f', c: '#41a6f6', y: '#ffcd75', Y: '#ef7d57',
};
// helmet, plume, tabard, round shield on the back arm, sword held upright in front (rows y0..y18)
const KNIGHT_BODY = [
  '..........ooo...........',
  '.........oRRro..........',
  '........oRrrrpo.........',
  '.......orppooooo...o....',
  '........oooWWLLMo.oWo...',
  '.........oWWLLLLMooWo...',
  '.........oWLLLLLMooWo...',
  '.........oLLLLoooooWo...',
  '.........oLLLLLMMooLo...',
  '.........oMLLLMMDooLo...',
  '..........oMMMMDo.oLo...',
  '....oooo...oDDDo..oLo...',
  '...oyyyyoobbcbLLMooLo...',
  '..oyRRrryobcbbMMoyyYyyo.',
  '..oyRWypyobbbBMMMLLLo...',
  '..oyryYpyoyyYyoooooyo...',
  '..oyrpppyobbbBBo...o....',
  '...oyyyyo...............',
  '....oooo................',
];
// legs (placed at x=7, y=17): [rows, body bob] — contact / passing / contact / passing
const KNIGHT_LEGS = [
  [[
    '..oBBBBBo...',
    '..oDDoLLo...',
    '.oDMo.oLLo..',
    '.oDMo..oLLo.',
    'oDMo...oLMo.',
    'oDDDo..oLLLo',
    'ooooo..ooooo',
  ], 0],
  [[
    '..oBBBBBo...',
    '...oDLLo....',
    '..oDDLLo....',
    '.oDDoLLo....',
    '.ooo.oLMo...',
    '.....oLLLo..',
    '.....ooooo..',
  ], -1],
  [[
    '..oBBBBBo...',
    '..oLLoDDo...',
    '.oLMo.oDDo..',
    '.oLMo..oDMo.',
    'oLMo...oDMo.',
    'oLLLo..oDDDo',
    'ooooo..ooooo',
  ], 0],
  [[
    '..oBBBBBo...',
    '...oLDDo....',
    '..oLLDDo....',
    '.oLLoDDo....',
    '.ooo.oDMo...',
    '.....oDDDo..',
    '.....ooooo..',
  ], -1],
];
function buildKnight() {
  const W = 24, H = 24;
  const pal = hexes(paletteHex('sweetie-16'));
  const { doc, cel } = makeDoc({ name: 'Sample — Knight walk', w: W, h: H, palette: pal, layers: ['Knight'], frames: 4, duration: 120 });
  const lg = legendOf(KNIGHT_LEGEND);
  const shadow = rgba(26, 28, 44, 80);
  KNIGHT_LEGS.forEach(([legs, bob], i) => {
    const c = cel(0, i);
    for (let x = 6; x <= 18; x++) c[23 * W + x] = shadow;
    blit(c, W, H, legs, lg, 7, 17);
    blit(c, W, H, KNIGHT_BODY, lg, 0, bob);
  });
  return doc;
}

// ============================================================================
// 3. Seamless tile — 32×32 mossy cobblestones on a torus (Voronoi stones, wraps at every edge)
// ============================================================================
function buildTile() {
  const N = 32;
  const P = hexes(['#181425', '#262b44', '#3a4466', '#5a6988', '#8b9bb4', '#c0cbdc', '#193c3e', '#265c42', '#3e8948', '#63c74d', '#feae34']);
  const [ink, mortar, deep, shade, base, hi, mossD, moss0, moss1, moss2] = P;
  const { doc, cel } = makeDoc({
    name: 'Sample — Mossy cobblestones', w: N, h: N, palette: P, layers: ['Tile'],
    view: { cellStyle: 'square', majorEvery: 8, tilePreview: true },
  });
  const rnd = mulberry32(0xc0bb1e);
  // jittered 3×3 grid of stone centres, with per-stone stretch
  const pts = [];
  const G = 3, step = N / G;
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
    pts.push({ x: (gx + 0.25 + rnd() * 0.5) * step + (gy & 1) * step * 0.5, y: (gy + 0.25 + rnd() * 0.5) * step, sx: 0.8 + rnd() * 0.4, tone: rnd() });
  }
  const d2 = (x, y, p) => { let dx = Math.abs(x - p.x) % N; dx = Math.min(dx, N - dx); let dy = Math.abs(y - p.y) % N; dy = Math.min(dy, N - dy); return (dx * p.sx) ** 2 + (dy / p.sx) ** 2; };
  const owner = new Int16Array(N * N), edge = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let a = Infinity, b = Infinity, ai = 0;
    for (let i = 0; i < pts.length; i++) { const d = d2(x + 0.5, y + 0.5, pts[i]); if (d < a) { b = a; a = d; ai = i; } else if (d < b) b = d; }
    owner[y * N + x] = ai; edge[y * N + x] = Math.sqrt(b) - Math.sqrt(a);
  }
  const at = (arr, x, y) => arr[mod(y, N) * N + mod(x, N)];
  const stone = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) stone[i] = edge[i] > 1.15 ? 1 : 0;
  // round off stone corners: drop stone pixels with too few stone neighbours
  const st2 = stone.slice();
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!stone[y * N + x]) continue;
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && at(stone, x + dx, y + dy)) n++;
    if (n <= 4) st2[y * N + x] = 0;
  }
  const c = cel(0);
  // moss field: periodic value noise
  const moss = (x, y) => {
    const f = (u, v, p, s) => {
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const L = (i, j) => ihash(mod(i, p), mod(j, p), s);
      const a = L(x0, y0), b = L(x0 + 1, y0), cc = L(x0, y0 + 1), d = L(x0 + 1, y0 + 1);
      return a + (b - a) * sx + (cc - a) * sy + (a - b - cc + d) * sx * sy;
    };
    return 0.65 * f((x / N) * 4, (y / N) * 4, 4, 77) + 0.35 * f((x / N) * 8, (y / N) * 8, 8, 91);
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const m = moss(x, y);
    if (!at(st2, x, y)) {
      // mortar gap: moss grows in the damp joints
      c[i] = m > 0.6 ? (m > 0.7 ? moss1 : moss0) : (at(st2, x - 1, y - 1) || at(st2, x, y - 1) ? ink : mortar);
      continue;
    }
    const p = pts[owner[i]];
    const tl = !at(st2, x - 1, y) || !at(st2, x, y - 1);
    const br = !at(st2, x + 1, y) || !at(st2, x, y + 1);
    const br2 = !at(st2, x + 2, y + 1) || !at(st2, x + 1, y + 2);
    let col = p.tone < 0.2 ? shade : base;
    if (tl && !br) col = p.tone < 0.2 ? base : hi;
    else if (br) col = p.tone < 0.2 ? deep : shade;
    else if (br2 && ihash(x, y, 5) < 0.5) col = p.tone < 0.2 ? deep : shade;
    else if (ihash(x, y, 9) < 0.07) col = p.tone < 0.2 ? deep : shade; // pits
    // moss creeping over the stone edge
    if (m > 0.64 && (tl || br) && ihash(x, y, 13) < 0.75) col = m > 0.72 ? moss2 : moss1;
    else if (m > 0.72 && ihash(x, y, 17) < 0.3) col = moss1;
    c[i] = col;
  }
  return doc;
}

// ============================================================================
// 4. Fuse-bead strawberry — 29×29 pegboard
// ============================================================================
const STRAWBERRY = [
  '.............................',
  '.............................',
  '.............kk..............',
  '............kGGk.............',
  '.......kkk..kGgk..kkk........',
  '......kGGGkkkGgkkkGGGk.......',
  '.......kgGGGkGgkGGGgk........',
  '.....kkkkgGGGgGGGGgkkkkk.....',
  '....kGGGGGgGGGGGgGGGGGGGk....',
  '....kkggggkgGgGgkgggggkk.....',
  '....kRRkkkkRkkkRkkkkRRRk.....',
  '...kRpwRRRRRRRRRRRRRRRRRk....',
  '...kRwpRRRyRRRRRyRRRRRRRk....',
  '..kRRpRRRRRRRRyRRRRRyRRRRk...',
  '..kRRRRyRRRRRRRRRRRRRRRRdk...',
  '..kRRRRRRRRyRRRRRyRRRRRRdk...',
  '..kRyRRRRRRRRRRRRRRRRyRRdk...',
  '...kRRRRRyRRRRyRRRRRRRRdk....',
  '...kRRRRRRRRRRRRRRyRRRRdk....',
  '....kRRyRRRRRRRRRRRRRRdk.....',
  '....kRRRRRRyRRRRRyRRRddk.....',
  '.....kRRRRRRRRRRRRRRRdk......',
  '......kRRRRyRRRRyRRddk.......',
  '.......kRRRRRRRRRRddk........',
  '........kdRRRyRRRddk.........',
  '.........kddRRRdddk..........',
  '..........kkddddkk...........',
  '............kkkk.............',
  '.............................',
];
function buildBeads() {
  const P = hexes(paletteHex('fuse-beads-basic'));
  const { doc, cel } = makeDoc({
    name: 'Sample — Bead strawberry', w: 29, h: 29, palette: P, layers: ['Beads'],
    view: { cellStyle: 'bead', majorEvery: 0, tilePreview: false }, craft: 'beads',
  });
  blit(cel(0), 29, 29, STRAWBERRY, legendOf({
    k: '#1a1a1a', R: '#d32a2f', d: '#8c1f2b', p: '#f28c80', w: '#f5f5f0', y: '#f7eb9a',
    G: '#229b48', g: '#1d5c35',
  }));
  return doc;
}

// ============================================================================
// 5. Cross-stitch sampler — 40×40, mirrored tulips in a pot inside a border
// ============================================================================
// left half (20 columns) of each row; mirrored to 40. The border is drawn in code.
const SAMPLER_HALF = [
  '....................',
  '....................',
  '....................',
  '....................',
  '....................',
  '.....hh.hh..........',
  '.....hhhhh..........',
  '......hhh........k.k',
  '.......h........kPkP',
  '................kPpP',
  '................kpPp',
  '................kppp',
  '.................kpp',
  '.........RRRR.....kk',
  '........RddRdR.....g',
  '........RdRRdR.....g',
  '........RdRddR.....g',
  '........RRdddR.....g',
  '.........RRRR......g',
  '...........g.......g',
  '...........g....GG.g',
  '............g..GGGGg',
  '.........GG.g....GGg',
  '........GGGGGg.....g',
  '.........GG..g.....g',
  '..............g....g',
  '..............g....g',
  '...............g...g',
  '................g..g',
  '............yyyyyyyy',
  '.............ooooooo',
  '.....hh.hh...ooRooRo',
  '.....hhhhh....oooooo',
  '......hhh......yyyyy',
  '.......h............',
  '....................',
  '....................',
  '....................',
  '....................',
  '....................',
];
function buildStitch() {
  const N = 40;
  const P = hexes(paletteHex('embroidery-floss-basic'));
  const { doc, cel } = makeDoc({
    name: 'Sample — Cross-stitch sampler', w: N, h: N, palette: P, layers: ['Stitches'],
    view: { cellStyle: 'stitch', majorEvery: 10, tilePreview: false }, craft: 'stitch',
  });
  const c = cel(0);
  const lg = legendOf({
    b: '#1c2754', h: '#c8102e', R: '#e03a3e', d: '#8b1a24', P: '#ea7fa0', p: '#c2185b', k: '#6b3e91',
    g: '#2c5e3a', G: '#2f9a49', y: '#c9962b', o: '#f3c234',
  });
  blit(c, N, N, mirrorRows(SAMPLER_HALF), lg);
  // border: a solid navy frame, then a running row of red stitches every third cell
  for (let i = 1; i < N - 1; i++) { c[1 * N + i] = c[(N - 2) * N + i] = c[i * N + 1] = c[i * N + N - 2] = lg.b; }
  for (let i = 3; i <= N - 4; i += 3) { c[3 * N + i] = c[(N - 4) * N + i] = c[i * N + 3] = c[i * N + N - 4] = lg.h; }
  return doc;
}

// ============================================================================
// 6. LED heartbeat — 16×16 matrix, 8 frames lub-dub
// ============================================================================
const HEART_S = [
  '.##.##.',
  '#######',
  '#######',
  '.#####.',
  '..###..',
  '...#...',
];
const HEART_M = [
  '.###.###.',
  '#########',
  '#########',
  '#########',
  '.#######.',
  '..#####..',
  '...###...',
  '....#....',
];
const HEART_L = [
  '..###...###..',
  '.#####.#####.',
  '#############',
  '#############',
  '#############',
  '#############',
  '.###########.',
  '..#########..',
  '...#######...',
  '....#####....',
  '.....###.....',
  '......#......',
];
function heartInto(c, W, H, rows, colors) {
  const hh = rows.length, ww = rows[0].length;
  const ox = Math.floor((W - ww) / 2), oy = Math.floor((H - hh) / 2) + (hh < 9 ? 1 : 0);
  // edge = outer ring of the shape (dimmer), body = inner, glint = top-left
  const on = (x, y) => x >= 0 && y >= 0 && x < ww && y < hh && rows[y][x] === '#';
  for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) {
    if (!on(x, y)) continue;
    const edge = !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
    let col = edge ? colors.edge : colors.body;
    if (colors.glint && !edge && on(x - 1, y - 1) && !on(x - 2, y - 1) && y < 3) col = colors.glint;
    put(c, W, H, ox + x, oy + y, col);
  }
}
function buildLed() {
  const W = 16, H = 16;
  const P = hexes(['#000000', '#3a0000', '#7a0000', '#c00000', '#ff0000', '#ff5a5a', '#ffb0b0', '#ffffff']);
  const [blk, r1, r2, r3, r4, r5, r6] = P;
  // lub (big beat) - dub (smaller beat) - rest; starts on the peak so frame 1 shows the full heart
  const seq = [
    [HEART_L, { edge: r3, body: r4, glint: r6 }, 90],
    [HEART_M, { edge: r3, body: r4, glint: r5 }, 70],
    [HEART_S, { edge: r2, body: r3 }, 110],
    [HEART_M, { edge: r3, body: r4, glint: r5 }, 70],
    [HEART_M, { edge: r2, body: r3 }, 90],
    [HEART_S, { edge: r1, body: r2 }, 240],
    [HEART_S, { edge: r2, body: r3 }, 360],
    [HEART_M, { edge: r3, body: r4, glint: r5 }, 70],
  ];
  const { doc, cel } = makeDoc({
    name: 'Sample — LED heartbeat', w: W, h: H, palette: P, layers: ['LEDs'], frames: seq.length,
    duration: seq.map((s) => s[2]), view: { cellStyle: 'round', majorEvery: 8, tilePreview: false }, craft: 'led',
  });
  seq.forEach(([rows, colors], i) => {
    const c = cel(0, i);
    c.fill(blk);
    heartInto(c, W, H, rows, colors);
  });
  return doc;
}

// ============================================================================
// 7. Game Boy landscape — 160×144, 4 colors, 3 layers (sky, far hills, foreground)
// ============================================================================
function buildGameBoy() {
  const W = 160, H = 144;
  const P = hexes(paletteHex('game-boy'));
  const [c0, c1, c2, c3] = P; // darkest .. lightest
  const { doc, cel } = makeDoc({
    name: 'Sample — Game Boy landscape', w: W, h: H, palette: P, layers: ['Sky', 'Far hills', 'Foreground'],
    view: { cellStyle: 'square', majorEvery: 8, tilePreview: false },
  });
  const rnd = mulberry32(1989);
  // --- sky: flat light green up high, dithering to the lightest green towards the horizon
  const sky = cel(0);
  for (let y = 0; y < H; y++) {
    const t = clamp((y - 52) / 34, 0, 1);
    for (let x = 0; x < W; x++) sky[y * W + x] = bayer(x, y) < t ? c3 : c2;
  }
  // sun: lightest disc with a dithered halo
  const sunX = 120, sunY = 30, sunR = 11;
  for (let y = 0; y < 70; y++) for (let x = 90; x < W; x++) {
    const d = Math.hypot(x + 0.5 - sunX, y + 0.5 - sunY);
    if (d <= sunR) sky[y * W + x] = c3;
    else if (d <= sunR + 6 && bayer(x, y) < ((sunR + 6 - d) / 6) * 0.55) sky[y * W + x] = c3;
  }
  // clouds: lightest puffs with a dark underside
  const cloud = (cx, cy, s) => {
    const blobs = [[0, -1, 5], [-6, 1, 4], [6, 1, 4.2], [-11, 3, 2.8], [11, 3, 3], [-3, -4, 3.6], [4, -3, 3.2]];
    const inside = (x, y) => {
      if (y > cy + 4 * s) return false;
      for (const [dx, dy, r] of blobs) if ((x + 0.5 - cx - dx * s) ** 2 + (y + 0.5 - cy - dy * s) ** 2 <= (r * s) ** 2) return true;
      return false;
    };
    for (let y = Math.floor(cy - 10 * s); y <= cy + 5 * s; y++) for (let x = Math.floor(cx - 16 * s); x <= cx + 16 * s; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H || !inside(x, y)) continue;
      const bottom = !inside(x, y + 1);
      const shade = !inside(x, y + 2) || !inside(x + 2, y + 1);
      sky[y * W + x] = bottom ? c1 : shade ? (bayer(x, y) < 0.5 ? c2 : c3) : c3;
    }
  };
  cloud(34, 22, 1.15);
  cloud(78, 44, 0.8);
  cloud(150, 58, 0.75);
  // birds
  for (const [bx, by] of [[60, 20], [67, 16], [72, 24]]) {
    put(sky, W, H, bx - 1, by, c0); put(sky, W, H, bx + 1, by, c0); put(sky, W, H, bx, by + 1, c0);
    put(sky, W, H, bx - 2, by - 1, c0); put(sky, W, H, bx + 2, by - 1, c0);
  }
  // --- far hills: rolling ridge with pine silhouettes
  const far = cel(1);
  const ph = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28];
  const ridge = (x) => 86 + 7 * Math.sin(x / 23 + ph[0]) + 4 * Math.sin(x / 9.5 + ph[1]) + 2 * Math.sin(x / 4.1 + ph[2]);
  const top = new Int16Array(W);
  for (let x = 0; x < W; x++) top[x] = Math.round(ridge(x));
  for (let x = 0; x < W; x++) for (let y = top[x]; y < H; y++) {
    const depth = y - top[x];
    far[y * W + x] = depth === 0 ? c1 : depth < 3 && bayer(x, y) < 0.5 ? c1 : (y > 104 && bayer(x, y) < (y - 104) / 14 ? c1 : c2);
  }
  for (let x = 4; x < W; x += 5 + Math.floor(rnd() * 7)) {
    const hgt = 6 + Math.floor(rnd() * 6), base = top[x] + 1;
    for (let k = 0; k < hgt; k++) {
      const half = Math.floor((k * 2.2) / hgt * 2) + (k > hgt - 2 ? 0 : 0);
      const y = base - hgt + k;
      for (let dx = -half; dx <= half; dx++) put(far, W, H, x + dx, y, c1);
    }
    put(far, W, H, x, base - hgt - 1, c1);
  }
  // --- foreground: near hill, path, trees, grass and flowers
  const fg = cel(2);
  const ph2 = [rnd() * 6.28, rnd() * 6.28];
  const ridge2 = (x) => 112 + 6 * Math.sin(x / 31 + ph2[0]) + 3 * Math.sin(x / 12 + ph2[1]);
  const top2 = new Int16Array(W);
  for (let x = 0; x < W; x++) top2[x] = Math.round(ridge2(x));
  for (let x = 0; x < W; x++) for (let y = top2[x]; y < H; y++) {
    const depth = y - top2[x];
    let col = depth === 0 ? c0 : c1;
    if (depth > 0 && depth < 5 && bayer(x, y) < (5 - depth) / 8) col = c2;
    if (y > 128 && bayer(x + 1, y) < (y - 128) / 24) col = c0;
    fg[y * W + x] = col;
  }
  // grass tufts along the ridge
  for (let x = 1; x < W - 1; x += 2 + Math.floor(rnd() * 3)) {
    put(fg, W, H, x, top2[x] - 1, c0);
    if (rnd() < 0.5) { put(fg, W, H, x - 1, top2[x] - 2, c0); }
  }
  // winding path
  for (let y = 0; y < H; y++) {
    const t = (y - 116) / 28;
    if (t < 0) continue;
    const cx = 64 + Math.sin(t * 2.4) * 10 + t * 14, half = 1 + t * 8;
    for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) {
      if (x < 0 || x >= W || y < top2[x] + 1) continue;
      const edge = x === Math.round(cx - half) || x === Math.round(cx + half);
      fg[y * W + x] = edge ? c0 : (bayer(x, y) < 0.15 ? c2 : c3);
    }
  }
  // round trees: overlapping circles, lit from the top-left, dithered shade underneath
  const tree = (tx, s) => {
    const by = top2[tx] + 1, r = 6 * s, cy = by - 5 * s - r;
    const lobes = [[0, -0.2, 0.95], [-0.6, 0.22, 0.66], [0.6, 0.25, 0.68], [0, 0.38, 0.72], [-0.3, -0.62, 0.5], [0.35, -0.55, 0.52]];
    const m = (x, y) => lobes.some(([dx, dy, rr]) => (x + 0.5 - tx - dx * r) ** 2 + (y + 0.5 - cy - dy * r) ** 2 <= (rr * r) ** 2);
    // trunk with a root flare
    for (let y = Math.floor(cy + r * 0.6); y <= by; y++) { put(fg, W, H, tx - 1, y, c0); put(fg, W, H, tx, y, c1); put(fg, W, H, tx + 1, y, c0); }
    put(fg, W, H, tx - 2, by, c0); put(fg, W, H, tx + 2, by, c0);
    const lx = tx - 0.4 * r, ly = cy - 0.55 * r; // light comes from the top-left
    for (let y = Math.floor(cy - r * 1.4); y <= cy + r * 1.2; y++) for (let x = Math.floor(tx - r * 1.5); x <= tx + r * 1.5; x++) {
      if (!m(x, y)) continue;
      const edge = !m(x - 1, y) || !m(x + 1, y) || !m(x, y - 1) || !m(x, y + 1);
      const dl = Math.hypot(x + 0.5 - lx, y + 0.5 - ly) / r;
      let col = c1;
      if (dl < 0.42) col = c2;
      else if (dl < 0.62 && bayer(x, y) < (0.62 - dl) / 0.2) col = c2;
      const v = (y + 0.5 - cy) / r;
      if (v > 0.55 && bayer(x, y) < Math.min(0.75, (v - 0.55) * 2.5)) col = c0;
      put(fg, W, H, x, y, edge ? c0 : col);
    }
  };
  tree(22, 1.15); tree(38, 0.8); tree(124, 1.3); tree(144, 0.9);
  // flowers
  for (let k = 0; k < 26; k++) {
    const x = Math.floor(rnd() * W), y = top2[x] + 4 + Math.floor(rnd() * (H - top2[x] - 8));
    if (fg[y * W + x] !== c1) continue;
    put(fg, W, H, x, y, c3); put(fg, W, H, x, y + 1, c0);
  }
  return doc;
}

// ============================================================================
// 8. Item icon sheet — 6 frames of 16×16 RPG icons (sprite-sheet export)
// ============================================================================
const ICON_SET = ['sword', 'shield', 'potion', 'coin', 'gem', 'key'];
function buildIcons() {
  const S = 16;
  const P = hexes(paletteHex('endesga-32'));
  const { doc, cel } = makeDoc({
    name: 'Sample — Item icons', w: S, h: S, palette: P, layers: ['Icons'], frames: ICON_SET.length, duration: 450,
    view: { cellStyle: 'square', majorEvery: 8, tilePreview: false },
  });
  ICON_SET.forEach((id, i) => {
    const st = STAMPS.find((s) => s.id === id);
    if (!st) return;
    const { w, h: hh, px } = stampToPixels(st);
    const ox = Math.floor((S - w) / 2), oy = Math.floor((S - hh) / 2);
    const c = cel(0, i);
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (px[y * w + x]) put(c, S, S, ox + x, oy + y, px[y * w + x]);
  });
  return doc;
}

// ============================================================================
// 9. Pixel type poster — 64×64, bitmap fonts with outline over a dithered sunset
// ============================================================================
function buildPoster() {
  const W = 64, H = 64;
  const P = hexes(paletteHex('sweetie-16'));
  const [navy, plum, red, orange, yellow, , , , dblue, , lblue, cyan, white] = P;
  const { doc, cel } = makeDoc({
    name: 'Sample — Pixel type poster', w: W, h: H, palette: P, layers: ['Sky', 'Ground', 'Title'],
    view: { cellStyle: 'square', majorEvery: 8, tilePreview: false },
  });
  // sky: navy -> plum -> red with an orange glow at the horizon; ordered dither between the stops
  const sky = cel(0), horizon = 42;
  const stops = [[0, navy], [8, navy], [24, plum], [41, red]];
  for (let y = 0; y < horizon; y++) {
    let k = 0;
    while (k < stops.length - 2 && y >= stops[k + 1][0]) k++;
    const [y0, a] = stops[k], [y1, b] = stops[k + 1];
    const t = clamp((y - y0) / (y1 - y0), 0, 1);
    for (let x = 0; x < W; x++) sky[y * W + x] = bayer(x, y) < t ? b : a;
  }
  const rnd = mulberry32(64);
  for (let k = 0; k < 12; k++) {
    const x = 2 + Math.floor(rnd() * (W - 4)), y = 1 + Math.floor(rnd() * 10);
    sky[y * W + x] = rnd() < 0.35 ? cyan : white;
  }
  // synthwave sun on the horizon: yellow top, orange bottom, slits widening towards the horizon
  const sx = 32, sy = horizon, sr = 15;
  const slits = new Set([sy - 1, sy - 2, sy - 4, sy - 5, sy - 8]);
  for (let y = sy - sr; y < sy; y++) {
    if (slits.has(y)) continue;
    for (let x = sx - sr; x < sx + sr; x++) {
      if ((x + 0.5 - sx) ** 2 + (y + 0.5 - sy) ** 2 > sr * sr) continue;
      const k = (sy - y) / sr; // 1 at the top, 0 at the horizon
      put(sky, W, H, x, y, k > 0.5 ? yellow : orange);
    }
  }
  // ground: navy with a perspective grid fanning out from behind the sun
  const gr = cel(1);
  for (let y = horizon; y < H; y++) for (let x = 0; x < W; x++) gr[y * W + x] = navy;
  for (let x = 0; x < W; x++) gr[horizon * W + x] = red;
  for (const y of [45, 49, 54, 61]) for (let x = 0; x < W; x++) gr[y * W + x] = plum;
  const vy = horizon - 3;
  for (let k = -4; k <= 4; k++) {
    const x0 = 31.5 + k * 0.7 * (horizon + 1 - vy), x1 = 31.5 + k * 0.7 * (H - 1 - vy);
    line(gr, W, H, Math.round(x0), horizon + 1, Math.round(x1), H - 1, plum);
  }
  // titles: "PIXEL" (Pixel 5×7 at 2×) in chrome, "GRIDLOOM" (Chunky 6×8) in gold, outlined + drop shadow
  const title = cel(2);
  const stamp = (font, text, scale, y, colorAt, line, shadow) => {
    const t = renderText(font, text, { scale, outline: true });
    const ox = Math.round((W - t.w) / 2);
    for (let yy = 0; yy < t.h; yy++) for (let xx = 0; xx < t.w; xx++) {
      if (t.mask[yy * t.w + xx]) continue;
      // shadow: one cell down-right of every outline / glyph cell
      if (xx > 0 && yy > 0 && t.mask[(yy - 1) * t.w + xx - 1]) put(title, W, H, ox + xx, y + yy, shadow);
    }
    for (let yy = 0; yy < t.h; yy++) for (let xx = 0; xx < t.w; xx++) {
      const m = t.mask[yy * t.w + xx];
      if (m) put(title, W, H, ox + xx, y + yy, m === 2 ? line : colorAt(yy - t.pad, xx));
    }
    for (let xx = 0; xx < t.w; xx++) { const yy = t.h; if (t.mask[(yy - 1) * t.w + xx]) put(title, W, H, ox + xx + 1, y + yy, shadow); }
    for (let yy = 0; yy < t.h; yy++) if (t.mask[yy * t.w + t.w - 1]) put(title, W, H, ox + t.w, y + yy + 1, shadow);
  };
  stamp('pixel', 'PIXEL', 2, 5, (gy) => (gy < 6 ? white : gy < 8 ? cyan : gy < 11 ? lblue : dblue), navy, plum);
  stamp('chunky', 'GRIDLOOM', 1, 51, (gy) => (gy < 4 ? yellow : orange), navy, plum);
  return doc;
}

// ============================================================================
// 10. Generative patterns — 64×64 plasma + Truchet arcs, both seamless
// ============================================================================
function buildGenerative() {
  const W = 64, H = 64;
  const P = hexes(paletteHex('pico-8'));
  const { doc, cel } = makeDoc({
    name: 'Sample — Generative patterns', w: W, h: H, palette: P, layers: ['Plasma', 'Truchet'],
    view: { cellStyle: 'square', majorEvery: 8, tilePreview: true },
  });
  const pico = (i) => P[i];
  // bottom: seamless dithered plasma in PICO-8 blues and purples
  cel(0).set(generators.plasma(null, W, H, {
    style: 'plasma', scale: 20, dither: true, seed: 3, wrap: true,
    colors: [pico(0), pico(1), pico(2), pico(13), pico(14)],
  }));
  // top: Truchet arcs (16-cell tiles, 2 cells thick) with a dark rim so they read over the plasma
  const tr = generators.truchet(null, W, H, { style: 'arcs', size: 16, thickness: 2.4, seed: 21, wrap: true, colorA: pico(15), colorB: 0 });
  const out = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (tr[i]) { out[i] = tr[mod(y - 1, H) * W + x] ? pico(15) : pico(7); continue; }
    if (tr[mod(y - 1, H) * W + x] || tr[mod(y + 1, H) * W + x] || tr[y * W + mod(x - 1, W)] || tr[y * W + mod(x + 1, W)]) out[i] = pico(0);
  }
  cel(1).set(out);
  return doc;
}

// ============================================================================
// 11. Knitting chart — Fair Isle bands, 40×40, repeats every 8 stitches
// ============================================================================
function buildKnit() {
  const W = 40, H = 40;
  const P = hexes(['#efe6cf', '#1c2754', '#c8102e', '#c9962b', '#3f7cc2', '#6e4527']);
  const [cream, navy, red, gold, blue] = P;
  const { doc, cel } = makeDoc({
    name: 'Sample — Fair Isle knitting chart', w: W, h: H, palette: P, layers: ['Stitches'],
    view: { cellStyle: 'rounded', majorEvery: 10, tilePreview: false }, craft: 'knit',
  });
  const c = cel(0);
  // each band: rows of an 8-stitch repeat; '.' = background colour of the band, letters map to colors
  const bands = [
    { bg: navy, map: { x: cream }, rows: ['........', '.x...x..', 'x.x.x.x.', '.x...x..', '........'] },
    { bg: cream, map: { x: red, g: gold }, rows: ['xxxxxxxx', '........', '...x....', '..xgx...', '.xg.gx..', 'xg...gx.', '.xg.gx..', '..xgx...', '...x....', '........', 'xxxxxxxx'] },
    { bg: blue, map: { x: cream }, rows: ['........', 'x...x...', '.x.x.x.x', '..x...x.', '........'] },
    { bg: cream, map: { x: navy, r: red }, rows: ['........', '...x....', '.x.x.x..', '..xrx...', 'xxrrrxx.', '..xrx...', '.x.x.x..', '...x....', '........'] },
    { bg: navy, map: { x: gold }, rows: ['........', 'x.x.x.x.', '........', '.x.x.x.x', '........'] },
    { bg: cream, map: { x: red }, rows: ['........', 'x.x.x.x.', 'xxxxxxxx', '.x.x.x.x', '........'] },
  ];
  let y = 0;
  while (y < H) {
    for (const b of bands) {
      for (const r of b.rows) {
        if (y >= H) break;
        for (let x = 0; x < W; x++) {
          const ch = r[x % r.length];
          c[y * W + x] = ch === '.' ? b.bg : (b.map[ch] ?? b.bg);
        }
        y++;
      }
      if (y >= H) break;
    }
  }
  return doc;
}

// ============================================================================
// Registry of samples
// ============================================================================
export const SAMPLES = [
  { id: 'slime', title: 'Bouncy slime', build: buildSlime,
    blurb: 'A squishy jump on two layers: sky behind, critter in front.',
    tryText: 'Press Enter to play, then hide the Sky layer.', tags: ['Animation', 'Layers'] },
  { id: 'knight', title: 'Knight walk', build: buildKnight, onion: true,
    blurb: 'Four-frame walk cycle on a transparent background, onion skin on.',
    tryText: 'Press Enter to play, or step frames with the comma and period keys.', tags: ['Animation', 'Onion skin'] },
  { id: 'tile', title: 'Mossy cobblestones', build: buildTile, wrap: true,
    blurb: 'A 32×32 tile that wraps at every edge, shown repeated 3×3.',
    tryText: 'Paint across an edge: tile wrap carries it round.', tags: ['Seamless tile', 'Wrap'] },
  { id: 'beads', title: 'Bead strawberry', build: buildBeads,
    blurb: 'A 29×29 pegboard design in a fuse-bead palette.',
    tryText: 'File › Export pattern chart… prints it with a bead count.', tags: ['Fuse beads', 'Chart'] },
  { id: 'stitch', title: 'Cross-stitch sampler', build: buildStitch,
    blurb: 'A 40×40 tulip motif with a border, in embroidery floss colors.',
    tryText: 'Image › Materials & color stats… counts the threads.', tags: ['Cross-stitch', 'Symmetry'] },
  { id: 'led', title: 'LED heartbeat', build: buildLed,
    blurb: 'An 8-frame pulse for a 16×16 LED matrix, each frame timed.',
    tryText: 'File › Export… › Code turns the frames into an Arduino array.', tags: ['LED matrix', 'Frame timing'] },
  { id: 'gameboy', title: 'Game Boy landscape', build: buildGameBoy,
    blurb: '160×144 in the four DMG greens, split into sky, far hills and foreground.',
    tryText: 'Toggle layers in the Layers panel to see the parallax planes.', tags: ['Layers', 'Retro palette'] },
  { id: 'icons', title: 'Item icon sheet', build: buildIcons, thumb: 'sheet',
    blurb: 'Six 16×16 RPG items, one per frame, ready for a sprite sheet.',
    tryText: 'File › Export sprite sheet… lays the frames out in a strip.', tags: ['Sprite sheet', 'Icons'] },
  { id: 'poster', title: 'Pixel type poster', build: buildPoster,
    blurb: 'Bitmap-font titles with outlines over a dithered sunset.',
    tryText: 'Pick the Text tool (T) and add your own line.', tags: ['Text', 'Dithering'] },
  { id: 'generative', title: 'Generative patterns', build: buildGenerative, wrap: true,
    blurb: 'Seeded plasma and Truchet arcs on two layers, seamless when tiled.',
    tryText: 'Image › Generate makes new ones from any seed.', tags: ['Generators', 'Seamless'] },
  { id: 'knit', title: 'Fair Isle knitting', build: buildKnit,
    blurb: 'Banded colorwork on an 8-stitch repeat, drawn as knit stitches.',
    tryText: 'View › Craft mode switches how the cells are drawn.', tags: ['Knitting', 'Repeat'] },
];
const byId = new Map(SAMPLES.map((s) => [s.id, s]));

const built = new Map();
/** The pristine built document of a sample (cached; never handed out — clone it). */
function pristine(id) {
  let d = built.get(id);
  if (!d) {
    const s = byId.get(id);
    d = s.build();
    built.set(id, d);
  }
  return d;
}
/** A fresh copy of a sample document (not loaded). */
export function buildSample(id) {
  if (!byId.has(id)) return null;
  const d = cloneDoc(pristine(id));
  d.meta.created = Date.now();
  return d;
}

// ============================================================================
// Loading
// ============================================================================
/**
 * Open a sample: asks first when there are unsaved changes, then replaces the document,
 * applies the sample's view (cell style, major grid, tile preview, onion skin), tile wrap and
 * craft mode (stored in doc.meta.craft, applied by features/craft on doc:new), and fits it.
 * Resolves true when loaded. Emits 'samples:loaded' { id, ms }.
 */
export async function openSample(id, { confirm = true } = {}) {
  const s = byId.get(id);
  if (!s) return false;
  if (confirm && state.dirty) {
    const ok = await confirmDialog(`“${state.doc?.name || 'Untitled'}” has unsaved changes. Open “${s.title}” instead?`,
      { title: 'Replace the current drawing?', okLabel: 'Replace', danger: true });
    if (!ok) return false;
  }
  const t0 = performance.now();
  const doc = buildSample(id);
  if (state.playback.playing) setPlaying(false);
  const v = doc.meta.view;
  setView({
    cellStyle: v.cellStyle, majorEvery: v.majorEvery, showMajor: v.majorEvery > 0, tilePreview: !!v.tilePreview,
    onion: { enabled: !!s.onion },
  });
  if (!!state.wrap !== !!s.wrap) setWrap(!!s.wrap);
  setDoc(doc);
  const ms = performance.now() - t0;
  // the viewport fits on doc:new; fit again once the dialog is gone and the layout has settled
  requestAnimationFrame(() => { if (commands.has('view.fit')) runCommand('view.fit'); });
  toast(`Loaded sample: ${s.title}`, { type: 'success' });
  bus.emit('samples:loaded', { id, ms });
  return true;
}
const openSafely = (id) => openSample(id).catch((e) => { console.error('[samples]', e); toast('Could not open the sample', { type: 'error' }); });

// ============================================================================
// Thumbnails
// ============================================================================
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Composited frames of a sample (cached alongside the built doc). */
const frameCache = new Map();
function framesOf(id) {
  let f = frameCache.get(id);
  if (!f) {
    const d = pristine(id);
    f = d.frames.map((fr) => compositeFrame(fr.id, { doc: d }));
    frameCache.set(id, f);
  }
  return f;
}
/** One strip of all frames side by side (2 px apart) — what a sprite-sheet export looks like. */
function sheetOf(id) {
  const key = id + ':sheet';
  if (frameCache.has(key)) return frameCache.get(key);
  const d = pristine(id), frames = framesOf(id), gap = 2;
  const W = frames.length * (d.width + gap) - gap, H = d.height, out = new Uint32Array(W * H);
  frames.forEach((px, i) => {
    for (let y = 0; y < H; y++) out.set(px.subarray(y * d.width, (y + 1) * d.width), y * W + i * (d.width + gap));
  });
  const res = { px: out, w: W, h: H };
  frameCache.set(key, res);
  return res;
}

/**
 * Paint packed pixels into `canvas`, centred in `box`, at the largest INTEGER scale that fits
 * (crisp cells; core drawThumb fits at fractional scales). Checkerboard only behind the image.
 */
function paintThumb(canvas, box, px, w, h) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const bw = Math.max(1, Math.floor((box.clientWidth - 12) * dpr)), bh = Math.max(1, Math.floor((box.clientHeight - 12) * dpr));
  let k = Math.min(bw / w, bh / h);
  k = k >= 1 ? Math.floor(k) : k;
  const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  canvas.style.width = `${cw / dpr}px`; canvas.style.height = `${ch / dpr}px`;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, cw, ch);
  let opaque = true;
  for (let i = 0; i < px.length; i++) if ((px[i] >>> 24) !== 255) { opaque = false; break; }
  if (!opaque) {
    const cs = Math.max(2, Math.round(5 * dpr));
    g.fillStyle = '#d9d9de'; g.fillRect(0, 0, cw, ch);
    g.fillStyle = '#f4f4f6';
    for (let y = 0; y < ch; y += cs) for (let x = (Math.floor(y / cs) % 2) * cs; x < cw; x += cs * 2) g.fillRect(x, y, cs, cs);
  }
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer.slice(px.byteOffset, px.byteOffset + w * h * 4)), w, h), 0, 0);
  g.drawImage(src, 0, 0, cw, ch);
}

// ============================================================================
// Gallery dialog
// ============================================================================
const I = {
  gallery: svgIcon('<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 13.5v7M13.5 17h7"/>'),
  sample: svgIcon('<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 15l3-3 2 2 3-4"/><circle cx="9" cy="9" r="1.2"/>'),
  play: svgIcon('<path d="M8 5.5l10 6.5-10 6.5z"/>', { size: 12, fill: 'currentColor', sw: 0 }),
};
let gallery = null; // { dlg, cards: [{ s, el, canvas, box, timer, idx }] }

function sizeLabel(d) {
  const n = d.frames.length, L = d.layers.length;
  return [`${d.width}×${d.height}`, n > 1 ? `${n} frames` : '', L > 1 ? `${L} layers` : ''].filter(Boolean).join(' · ');
}

export function openGallery() {
  if (gallery?.dlg.el.isConnected) { gallery.cards[0]?.el.focus(); return gallery.dlg; }
  gallery = null;
  const cards = [];
  const grid = h('div', { class: 'sm-grid', 'data-no-glass': '' });
  SAMPLES.forEach((s, i) => {
    const canvas = h('canvas', { class: 'sm-canvas', 'aria-hidden': 'true' });
    const badge = h('span', { class: 'sm-play', html: I.play, hidden: true, title: 'Animated: hover to play' });
    const meta = h('span', { class: 'sm-meta' });
    const box = h('span', { class: 'sm-thumb' }, canvas, badge);
    const descId = `sm-desc-${s.id}`;
    const el = h('button', {
      class: 'sm-card', type: 'button', 'aria-label': `Open sample: ${s.title}`, 'aria-describedby': descId,
      dataset: { sample: s.id },
    },
    box,
    h('span', { class: 'sm-info' },
      h('span', { class: 'sm-title' }, h('span', { class: 'sm-num' }, String(i + 1).padStart(2, '0')), s.title),
      meta,
      h('span', { class: 'sm-desc', id: descId }, s.blurb),
      h('span', { class: 'sm-try' }, h('span', { class: 'sm-try-k' }, 'Try'), ' ', s.tryText),
      h('span', { class: 'sm-tags' }, s.tags.map((t) => h('span', { class: 'sm-tag' }, t)))));
    const card = { s, el, canvas, box, badge, meta, timer: 0, idx: 0, ready: false, want: false };
    el.addEventListener('click', () => choose(s.id));
    el.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') animate(card, true); });
    el.addEventListener('pointerleave', () => animate(card, false));
    el.addEventListener('focus', () => animate(card, true));
    el.addEventListener('blur', () => animate(card, false));
    cards.push(card);
    grid.append(el);
  });
  grid.addEventListener('keydown', (e) => {
    const i = cards.findIndex((c) => c.el === document.activeElement);
    if (i < 0) return;
    const cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols, Home: 0, End: cards.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    cards[clamp(to, 0, cards.length - 1)].el.focus();
  });

  const intro = h('p', { class: 'sm-intro' },
    `${SAMPLES.length} ready-made drawings, each showing off one thing Gridloom can do. Open one, poke at it, `,
    'then start your own with File › New. Opening a sample replaces the current drawing.');
  const root = h('div', { class: 'sm-root' }, intro, grid);
  let resizeRaf = 0;
  function onResize() {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => { for (const c of cards) if (c.ready) paintCard(c, c.idx); });
  }
  const dlg = openDialog({
    title: 'Samples', width: '880px', className: 'sm-dlg', content: root, buttons: [],
    onClose: () => { for (const c of cards) animate(c, false); window.removeEventListener('resize', onResize); gallery = null; },
  });
  gallery = { dlg, cards };

  function choose(id) {
    dlg.close();
    // close first: stacked dialogs share key handlers (Enter would confirm the next one)
    setTimeout(() => openSafely(id), 0);
  }
  // build + paint thumbnails progressively, a few per frame, so the dialog opens instantly
  let next = 0;
  const pump = () => {
    if (gallery?.dlg !== dlg) return;
    const t0 = performance.now();
    while (next < cards.length && performance.now() - t0 < 10) paintCard(cards[next++]);
    if (next < cards.length) requestAnimationFrame(pump);
  };
  requestAnimationFrame(pump);
  window.addEventListener('resize', onResize);
  return dlg;
}

function paintCard(card, idx = 0) {
  const { s, canvas, box, badge, meta } = card;
  try {
    const d = pristine(s.id);
    if (!card.ready) {
      badge.hidden = !(d.frames.length > 1 && s.thumb !== 'sheet');
      meta.textContent = sizeLabel(d);
      card.ready = true;
      if (card.want) queueMicrotask(() => animate(card, true));
    }
    if (s.thumb === 'sheet') { const sh = sheetOf(s.id); paintThumb(canvas, box, sh.px, sh.w, sh.h); return; }
    const frames = framesOf(s.id);
    card.idx = idx % frames.length;
    paintThumb(canvas, box, frames[card.idx], d.width, d.height);
  } catch (e) {
    console.error('[samples] thumbnail failed', s.id, e);
  }
}

/** Play a card's thumbnail with the doc's frame timings while hovered / focused. */
function animate(card, on) {
  card.want = on;
  clearTimeout(card.timer); card.timer = 0;
  card.el.classList.toggle('playing', false);
  if (!card.ready) return;
  const d = pristine(card.s.id);
  if (!on || d.frames.length < 2 || card.s.thumb === 'sheet' || reducedMotion()) { if (card.idx !== 0) paintCard(card, 0); return; }
  card.el.classList.add('playing');
  const step = () => {
    if (!card.el.isConnected) return;
    paintCard(card, card.idx + 1);
    card.timer = setTimeout(step, d.frames[card.idx].duration);
  };
  card.timer = setTimeout(step, d.frames[card.idx].duration);
}

// ============================================================================
// init
// ============================================================================
export function init() {
  registerCommand({
    id: 'file.samples', label: 'Samples gallery…', icon: I.gallery,
    keywords: 'samples examples demo gallery try templates tutorial starter learn showcase',
    run: () => openGallery(),
  });
  // menu entry point for the Samples submenu (arg = sample id; no arg opens the gallery)
  registerCommand({
    id: 'file.loadSample', label: 'Open sample', icon: I.sample, hidden: true,
    run: (arg) => (typeof arg === 'string' && byId.has(arg) ? openSafely(arg) : openGallery()),
  });
  for (const s of SAMPLES) {
    registerCommand({
      id: `file.sample.${s.id}`, label: `Open sample: ${s.title}`, icon: I.sample,
      keywords: `sample example demo ${s.tags.join(' ')} ${s.blurb}`.toLowerCase(),
      run: () => openSafely(s.id),
    });
  }
  addMenuItem('file', { command: 'file.samples', group: 'file', order: 12 });
  SAMPLES.forEach((s, i) => addMenuItem('file', {
    command: 'file.loadSample', arg: s.id, label: s.title, group: 'file', order: 13 + i / 100, submenu: 'Samples',
  }));
}
