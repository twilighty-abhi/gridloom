// Pixel text tool (T) + stamp tool (K) + stamp library (Image ▸ Stamps).
//
// Text: click the canvas to place a caret; typing renders live into the active cel with one of the
// bitmap fonts from data/fonts.js. The whole edit is ONE pixel history entry, opened at placement and
// re-drawn after history.revertPending() on every change. Enter commits, Shift+Enter adds a line,
// Esc cancels, clicking elsewhere commits and starts a new text, switching tools commits.
// Drag inside the dashed box to move the text before committing; click in it to move the caret.
//
// Stamps: built-in char-grid stamps (data/stamps.js) plus custom stamps captured from the selection,
// persisted in localStorage 'gridloom:stamps'. Click stamps once; drag lays a pattern with
// spacing >= stamp size; Shift+click stamps along a line from the last stamp. Honours symmetry,
// wrap and the selection mask. One undo step per press.
import {
  state, bus, history, paint, requestRender, registerTool, registerCommand, addMenuItem, setTool,
  getToolOption, setToolOption, runCommand, getCel, activeCel, activeCelKey, h, svgIcon, ICONS,
  openDialog, confirmDialog, promptDialog, toast, isTyping, alphaOf, withAlpha, pixelsToCanvas,
  u8ToBase64, base64ToU8, uid,
} from '../core/index.js';
import { FONTS, FONT_LIST, DEFAULT_FONT, getFont, renderText, measureText } from '../data/fonts.js';
import { STAMPS, stampToPixels } from '../data/stamps.js';

export { FONTS, FONT_LIST, renderText, measureText, STAMPS, stampToPixels };

const ACCENT = '#ff5b37';
const ACCENT_SOFT = 'rgba(255, 91, 55, 0.28)';
const STORAGE_KEY = 'gridloom:stamps';
const MAX_STAMP = 128;            // custom stamps are clamped to this size (localStorage budget)
const DEFAULT_STAMP = 'heart';

const TEXT_ICON = svgIcon('<path d="M5 7.5V5h14v2.5"/><path d="M12 5v14"/><path d="M9 19h6"/>');
const STAMP_ICON = svgIcon('<path d="M9.6 4.8a2.4 2.4 0 0 1 4.8 0c0 1.7-1.1 2.6-1.1 4.2V11H18a2 2 0 0 1 2 2v2.6H4V13a2 2 0 0 1 2-2h4.7V9c0-1.6-1.1-2.5-1.1-4.2z"/><path d="M5.5 19.5h13"/>');
const LIBRARY_ICON = svgIcon('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><path d="M17 14v6M14 17h6"/>');
const FROM_SEL_ICON = svgIcon('<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M12 8.5v7M8.5 12h7"/>');
const CHECK_ICON = svgIcon('<path d="M5 12.5l4.5 4.5L19 7.5"/>', { sw: 2.2 });
const NEWLINE_ICON = svgIcon('<path d="M19 5v6a3 3 0 0 1-3 3H6"/><path d="M9.5 10.5L6 14l3.5 3.5"/>');
const ALIGN_ICONS = {
  left: svgIcon('<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>', { size: 16 }),
  center: svgIcon('<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>', { size: 16 }),
  right: svgIcon('<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>', { size: 16 }),
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const stageEl = () => document.getElementById('stage');
const modeFor = (c) => { const a = alphaOf(c); return a === 255 ? 'replace' : a === 0 ? 'erase' : 'blend'; };

function celForKey(key) {
  const i = key.indexOf(':');
  return getCel(key.slice(0, i), key.slice(i + 1));
}

// =============================================================================================
// TEXT TOOL
// =============================================================================================
/** Active text session or null:
 *  { x, y (glyph-box top-left cell), key (cel key), ta, bar, layout, drag, blinkOn, timer } */
let T = null;
let lastVp = null;

function textOpts() {
  const id = getToolOption('text', 'font');
  return {
    font: FONTS[id] ? id : DEFAULT_FONT,
    scale: clamp(Math.round(Number(getToolOption('text', 'scale')) || 1), 1, 4),
    spacing: clamp(Math.round(Number(getToolOption('text', 'spacing')) || 0), 0, 4),
    align: ['left', 'center', 'right'].includes(getToolOption('text', 'align')) ? getToolOption('text', 'align') : 'left',
    outline: !!getToolOption('text', 'outline'),
  };
}

/** Stage CSS px of a cell's top-left (viewport geometry when known, else state.view). */
function toStage(cx, cy) {
  if (lastVp) return lastVp.toScreen(cx, cy);
  const v = state.view;
  return [v.panX + cx * v.zoom, v.panY + cy * v.zoom];
}
const zoomNow = () => lastVp?.zoom || state.view.zoom || 1;

function startText(x, y) {
  if (!state.doc || !paint.canEditActive()) return false;
  const key = activeCelKey();
  history.beginPixels('Text', [key]);
  T = { x, y, key, layout: null, drag: null, blinkOn: true, timer: 0 };
  buildDom();
  drawText();
  T.timer = setInterval(() => {
    if (!T) return;
    if (document.activeElement === T.ta) { T.blinkOn = !T.blinkOn; requestRender(); }
    else if (!T.blinkOn) { T.blinkOn = true; requestRender(); }
  }, 530);
  return true;
}

/** Re-render the session text into the cel (revert, then draw). */
function drawText() {
  if (!T) return;
  if (!history.isPending()) { closeSession(); return; }   // someone else committed our edit
  history.revertPending();
  const o = textOpts();
  const r = renderText(o.font, T.ta.value, o);
  T.layout = r;
  const cel = celForKey(T.key);
  const fg = state.primary, bg = state.secondary;
  const mf = modeFor(fg), mb = modeFor(bg);
  const ox = T.x - r.pad, oy = T.y - r.pad;
  for (let y = 0; y < r.h; y++) {
    const row = y * r.w;
    for (let x = 0; x < r.w; x++) {
      const m = r.mask[row + x];
      if (m === 1) paint.setPixel(cel, ox + x, oy + y, fg, mf);
      else if (m === 2) paint.setPixel(cel, ox + x, oy + y, bg, mb);
    }
  }
  requestRender();
  positionDom();
}

function commitText() {
  if (!T) return false;
  const s = T; T = null;
  teardown(s);
  const changed = history.isPending() ? history.endPixels() : false;
  requestRender();
  return changed;
}

function cancelText() {
  if (!T) return;
  const s = T; T = null;
  teardown(s);
  if (history.isPending()) history.cancelPixels();
  requestRender();
}

/** Session ended by something outside the tool (undo, layer switch, new doc...). Pixels stay as they are. */
function closeSession() {
  if (!T) return;
  const s = T; T = null;
  teardown(s);
  requestRender();
}

function teardown(s) {
  clearInterval(s.timer);
  if (document.activeElement === s.ta) s.ta.blur();
  s.ta.remove(); s.bar.remove();
}

// ---- DOM: hidden textarea that receives keystrokes + floating action bar ----
function buildDom() {
  const stage = stageEl() || document.body;
  const ta = h('textarea', {
    class: 'tx-input', rows: '1', wrap: 'off', spellcheck: 'false', autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', enterkeyhint: 'done', tabindex: '-1',
    'aria-label': 'Pixel text. Enter places it, Shift+Enter starts a new line, Escape cancels.',
  });
  ta.addEventListener('input', () => { if (T) { T.blinkOn = true; drawText(); } });
  ta.addEventListener('compositionend', () => T && drawText());
  ta.addEventListener('keydown', onTextareaKey);
  ta.addEventListener('keyup', () => requestRender());
  ta.addEventListener('select', () => requestRender());
  ta.addEventListener('focus', () => { if (T) { T.blinkOn = true; requestRender(); } });
  ta.addEventListener('blur', onTextareaBlur);

  const keep = (e) => { e.preventDefault(); e.stopPropagation(); };
  const btn = (label, icon, cls, fn) => h('button', {
    type: 'button', class: ['tx-bar-btn', cls], title: label, 'aria-label': label, html: icon,
    on: { pointerdown: keep, mousedown: keep, click: (e) => { e.stopPropagation(); fn(); } },
  });
  const bar = h('div', { class: 'tx-bar', role: 'toolbar', 'aria-label': 'Text' },
    h('span', { class: 'tx-bar-hint' }, h('span', { class: 'kbd' }, '↵'), ' place  ', h('span', { class: 'kbd' }, '⇧↵'), ' new line'),
    btn('New line', NEWLINE_ICON, 'tx-nl', () => insertAtCaret('\n')),
    btn('Cancel (Esc)', ICONS.close, 'tx-cancel', cancelText),
    btn('Place text (Enter)', CHECK_ICON, 'tx-ok', commitText));
  for (const ev of ['pointerdown', 'pointerup', 'pointermove', 'touchstart', 'dblclick', 'contextmenu']) bar.addEventListener(ev, (e) => e.stopPropagation());
  stage.append(ta, bar);
  T.ta = ta; T.bar = bar;
  positionDom();
}

function focusInput() {
  if (!T) return;
  if (document.activeElement !== T.ta) try { T.ta.focus({ preventScroll: true }); } catch { T.ta.focus(); }
  T.blinkOn = true;
  requestRender();
}

function insertAtCaret(str) {
  if (!T) return;
  const ta = T.ta;
  ta.setRangeText(str, ta.selectionStart, ta.selectionEnd, 'end');
  drawText();
  focusInput();
}

function onTextareaKey(ev) {
  if (!T) return;
  const mod = ev.ctrlKey || ev.metaKey;
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelText(); return; }
  if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229 && (!ev.shiftKey || mod)) {
    ev.preventDefault(); ev.stopPropagation(); commitText(); return;
  }
  if (ev.key === 'Tab') { ev.preventDefault(); ev.stopPropagation(); return; }
  // keep editing keys (incl. native undo / clipboard / select-all) inside the text field
  if (!mod || /^[acvxyz]$/i.test(ev.key)) ev.stopPropagation();
  T.blinkOn = true;
  requestRender();   // caret moves after the default action; the render reads the new selection
}

function onTextareaBlur() {
  requestRender();
  setTimeout(() => {
    if (!T || !document.hasFocus()) return;
    const a = document.activeElement;
    // focus moved to a real control (options bar, dialog...) -> leave it there
    if (a && a !== document.body && a !== T.ta && !stageEl()?.contains(a)) return;
    if (a !== T.ta) focusInput();
  }, 0);
}

/** Caret / selection geometry from the textarea selection. */
function lineOfIndex(L, idx) {
  for (let i = 0; i < L.lines.length; i++) {
    const ln = L.lines[i];
    if (idx >= ln.start && idx <= ln.start + ln.len) return [ln, idx - ln.start];
  }
  const last = L.lines[L.lines.length - 1];
  return [last, last.len];
}
function caretCell() {
  if (!T?.layout) return null;
  const L = T.layout;
  const [ln, k] = lineOfIndex(L, T.ta.selectionEnd);
  return { x: T.x - L.pad + ln.carets[k] - L.spacing / 2, y: T.y - L.pad + ln.y, h: ln.h };
}

function setCaretFromPoint(fx, fy) {
  const L = T?.layout;
  if (!L) return;
  const lx = fx - (T.x - L.pad), ly = fy - (T.y - L.pad);
  let best = L.lines[0], bd = Infinity;
  for (const ln of L.lines) { const d = Math.abs(ly - (ln.y + ln.h / 2)); if (d < bd) { bd = d; best = ln; } }
  let bk = 0; bd = Infinity;
  for (let k = 0; k <= best.len; k++) {
    if (k > 0 && k < best.len && best.carets[k] === best.carets[k - 1]) continue;   // inside a surrogate pair
    const d = Math.abs(best.carets[k] - L.spacing / 2 - lx);
    if (d < bd) { bd = d; bk = k; }
  }
  T.ta.setSelectionRange(best.start + bk, best.start + bk);
}

function boxCells() {
  const L = T.layout;
  const pad = L ? L.pad : 0;
  return { x: T.x - pad, y: T.y - pad, w: Math.max(1, L ? L.w : 1), h: Math.max(1, L ? L.h : 1) };
}
function insideBox(fx, fy) {
  if (!T) return false;
  const b = boxCells();
  const m = Math.max(0.5, 6 / zoomNow());
  return fx >= b.x - m && fy >= b.y - m && fx <= b.x + b.w + m && fy <= b.y + b.h + m;
}

/** Keep the textarea at the caret (for IME popups) and the action bar next to the text box. */
function positionDom() {
  if (!T?.ta) return;
  const stage = stageEl();
  const SW = stage?.clientWidth || innerWidth, SH = stage?.clientHeight || innerHeight;
  const z = zoomNow();
  const b = boxCells();
  const [x0, y0] = toStage(b.x, b.y);
  const x1 = x0 + b.w * z, y1 = y0 + b.h * z;
  const c = caretCell();
  const [cx, cy] = c ? toStage(c.x, c.y) : [x0, y0];
  T.ta.style.left = clamp(Math.round(cx), 0, Math.max(0, SW - 8)) + 'px';
  T.ta.style.top = clamp(Math.round(cy), 0, Math.max(0, SH - 24)) + 'px';
  const bw = T.bar.offsetWidth || 150, bh = T.bar.offsetHeight || 36;
  let top = y1 + 10;
  if (top + bh > SH - 6) top = y0 - bh - 10;
  top = clamp(top, 6, Math.max(6, SH - bh - 6));
  const left = clamp(x0, 6, Math.max(6, SW - bw - 6));
  T.bar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function drawTextOverlay(g, vp) {
  lastVp = vp;
  const z = vp.zoom;
  if (!T) {
    // I-beam preview where a click would start typing
    const hv = state.hover;
    if (!hv || !state.doc) return;
    const o = textOpts();
    const f = getFont(o.font);
    const [sx, sy] = vp.toScreen(hv.x, hv.y);
    const hh = f.ascent * o.scale * z;
    const w = Math.max(2, Math.min(3, z * 0.25));
    g.save();
    g.fillStyle = 'rgba(255,255,255,.75)';
    g.fillRect(Math.round(sx) - w / 2 - 1, Math.round(sy) - 1, w + 2, hh + 2);
    g.fillStyle = ACCENT;
    g.fillRect(Math.round(sx) - w / 2, Math.round(sy), w, hh);
    const tick = Math.max(6, Math.min(14, z * 1.5));
    g.fillRect(Math.round(sx) - w / 2, Math.round(sy + hh) - 1, tick, 2);
    g.restore();
    return;
  }
  positionDom();
  const L = T.layout;
  if (!L) return;
  const b = boxCells();
  const [sx, sy] = vp.toScreen(b.x, b.y);
  const ta = T.ta;
  const focused = document.activeElement === ta;
  g.save();
  // selection highlight
  const s0 = Math.min(ta.selectionStart, ta.selectionEnd), s1 = Math.max(ta.selectionStart, ta.selectionEnd);
  if (s1 > s0) {
    g.fillStyle = ACCENT_SOFT;
    for (const ln of L.lines) {
      const ls = ln.start, le = ln.start + ln.len;
      if (s1 < ls || s0 > le) continue;
      const a = Math.max(s0, ls), e = Math.min(s1, le);
      const nl = s1 > le;   // the line break is selected too: show a sliver past the end
      if (e === a && !nl) continue;
      const xa = ln.carets[a - ls] - L.spacing / 2;
      const xe = ln.carets[e - ls] - L.spacing / 2 + (nl ? L.scale : 0);
      const [px, py] = vp.toScreen(T.x - L.pad + xa, T.y - L.pad + ln.y);
      g.fillRect(px, py, (xe - xa) * z, ln.h * z);
    }
  }
  // dashed bounds (white under-stroke so it reads on any colour)
  const rx = Math.round(sx) - 1.5, ry = Math.round(sy) - 1.5;
  const rw = Math.round(b.w * z) + 3, rh = Math.round(b.h * z) + 3;
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(255,255,255,.9)';
  g.strokeRect(rx, ry, rw, rh);
  g.setLineDash([4, 3]);
  g.strokeStyle = ACCENT;
  g.strokeRect(rx, ry, rw, rh);
  g.setLineDash([]);
  // caret
  if (s1 === s0 && (T.blinkOn || !focused)) {
    const c = caretCell();
    const [cx, cy] = vp.toScreen(c.x, c.y);
    const w = Math.max(2, Math.min(3, z * 0.25));
    g.globalAlpha = focused ? 1 : 0.45;
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.fillRect(Math.round(cx - w / 2) - 1, Math.round(cy) - 1, w + 2, c.h * z + 2);
    g.fillStyle = ACCENT;
    g.fillRect(Math.round(cx - w / 2), Math.round(cy), w, c.h * z);
  }
  g.restore();
}

function textOnKey(ev) {
  if (!T) return false;
  // focus got lost (e.g. after clicking a panel): keep the text session usable from the keyboard
  if (isTyping(ev)) return false;
  if (ev.key === 'Escape') { cancelText(); return true; }
  if (ev.key === 'Enter' && !ev.shiftKey) { commitText(); return true; }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const ta = T.ta;
  if (ev.key === 'Enter') { insertAtCaret('\n'); return true; }
  if (ev.key === 'Backspace') {
    const a = ta.selectionStart, b = ta.selectionEnd;
    if (b > a) ta.setRangeText('', a, b, 'end'); else if (a > 0) ta.setRangeText('', a - 1, a, 'end');
    drawText(); focusInput(); return true;
  }
  if (ev.key.length === 1 || (ev.key.length === 2 && ev.key.charCodeAt(0) >= 0xd800)) { insertAtCaret(ev.key); return true; }
  if (ev.key.startsWith('Arrow') || ev.key === 'Home' || ev.key === 'End') { focusInput(); return false; }
  return false;
}

function textToolDef() {
  return {
    id: 'text', label: 'Text', icon: TEXT_ICON, shortcut: 'T', group: 'misc', order: 10, cursor: 'text',
    options: [
      { key: 'font', label: 'Font', type: 'select', choices: FONT_LIST, default: DEFAULT_FONT },
      { key: 'scale', label: 'Scale', type: 'range', min: 1, max: 4, step: 1, default: 1 },
      { key: 'spacing', label: 'Spacing', type: 'range', min: 0, max: 4, step: 1, default: 1 },
      {
        key: 'align', label: 'Align', type: 'select', default: 'left',
        choices: [
          { value: 'left', label: 'Left', icon: ALIGN_ICONS.left },
          { value: 'center', label: 'Center', icon: ALIGN_ICONS.center },
          { value: 'right', label: 'Right', icon: ALIGN_ICONS.right },
        ],
      },
      { key: 'outline', label: 'Outline', type: 'toggle', default: false },
    ],
    onDown(e) {
      if (e.native?.target?.closest?.('.tx-bar')) return;
      if (e.button === 2) { commitText(); return; }   // right click just commits
      if (T && insideBox(e.fx, e.fy)) {
        T.drag = { sx: e.fx, sy: e.fy, ox: T.x, oy: T.y, moved: false };
        return;
      }
      if (T) commitText();
      startText(e.x, e.y);
    },
    onMove(e) {
      const d = T?.drag;
      if (!d) return;
      const dx = Math.round(e.fx - d.sx), dy = Math.round(e.fy - d.sy);
      if (!d.moved && !dx && !dy) return;
      d.moved = true;
      if (T.x !== d.ox + dx || T.y !== d.oy + dy) { T.x = d.ox + dx; T.y = d.oy + dy; drawText(); }
    },
    onUp(e) {
      if (T?.drag) {
        const d = T.drag; T.drag = null;
        if (!d.moved) setCaretFromPoint(e.fx, e.fy);
      }
      focusInput();
    },
    onCancel() {
      if (T?.drag) { T.x = T.drag.ox; T.y = T.drag.oy; T.drag = null; drawText(); }
    },
    onDeactivate() { commitText(); },
    onKey: textOnKey,
    drawOverlay: drawTextOverlay,
  };
}

// =============================================================================================
// STAMP TOOL
// =============================================================================================
let custom = [];        // [{ id, name, w, h, px: Uint32Array, custom: true }]
let stampVersion = 0;   // bumps when custom stamps change (cache key)
let press = null;       // active stamp press { S, last, seen }
let lastPlaced = null;  // last stamp centre (for Shift+click lines)

function getStamp(id) {
  const c = custom.find((s) => s.id === id);
  if (c) return c;
  const b = STAMPS.find((s) => s.id === id);
  if (!b) return null;
  return { id: b.id, name: b.name, ...stampToPixels(b) };
}
const allStamps = () => [...STAMPS.map((s) => getStamp(s.id)), ...custom];

let orientCache = { key: '', S: null };
/** Current stamp, scaled / flipped / tinted, as { w, h, px }. */
function orientedStamp(tintColor = state.primary) {
  const id = getToolOption('stamp', 'stamp');
  const st = getStamp(id) || getStamp(DEFAULT_STAMP);
  if (!st) return null;
  const s = clamp(Math.round(Number(getToolOption('stamp', 'scale')) || 1), 1, 4);
  const fh = !!getToolOption('stamp', 'flipH'), fv = !!getToolOption('stamp', 'flipV');
  const tint = !!getToolOption('stamp', 'tint');
  const key = `${st.id}|${s}|${fh}|${fv}|${tint ? tintColor : '-'}|${stampVersion}`;
  if (orientCache.key === key) return orientCache.S;
  const W = st.w * s, H = st.h * s;
  const px = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sx = Math.floor(x / s), sy = Math.floor(y / s);
    if (fh) sx = st.w - 1 - sx;
    if (fv) sy = st.h - 1 - sy;
    let c = st.px[sy * st.w + sx];
    if (c && tint) c = withAlpha(tintColor, Math.round((alphaOf(tintColor) * alphaOf(c)) / 255));
    px[y * W + x] = c;
  }
  const S = { w: W, h: H, px, canvas: null };
  orientCache = { key, S };
  return S;
}

/** Stamp S centred on (cx, cy): every pixel and its symmetric copies (paint.mirrorPoints). */
function placeStamp(cel, S, cx, cy) {
  const ox = cx - Math.floor(S.w / 2), oy = cy - Math.floor(S.h / 2);
  const W = state.doc.width;
  for (let y = 0; y < S.h; y++) for (let x = 0; x < S.w; x++) {
    const c = S.px[y * S.w + x];
    if (!c) continue;
    const blend = alphaOf(c) < 255;
    for (const [mx, my] of paint.mirrorPoints(ox + x, oy + y)) {
      const [px, py] = paint.wrapXY(mx, my);
      if (!paint.inBounds(px, py)) continue;
      if (blend) {   // semi-transparent pixels: composite once per press
        const k = py * W + px;
        if (press.seen.has(k)) continue;
        press.seen.add(k);
      }
      paint.setPixel(cel, px, py, c, blend ? 'blend' : 'replace');
    }
  }
  press.last = { x: cx, y: cy };
  lastPlaced = { x: cx, y: cy };
}

/** Walk from press.last to (tx, ty) laying stamps whenever we've moved a full stamp (+gap) away. */
function stampAlong(cel, tx, ty) {
  const S = press.S;
  const gap = clamp(Math.round(Number(getToolOption('stamp', 'gap')) || 0), 0, 32);
  const stepX = S.w + gap, stepY = S.h + gap;
  const from = press.last;
  for (const [x, y] of paint.linePoints(from.x, from.y, tx, ty)) {
    const l = press.last;
    if (Math.abs(x - l.x) >= stepX || Math.abs(y - l.y) >= stepY) placeStamp(cel, S, x, y);
  }
}

function ghostCanvas(S) {
  if (S.canvas) return S.canvas;
  S.canvas = pixelsToCanvas(S.px, S.w, S.h, 1);
  return S.canvas;
}

function drawStampOverlay(g, vp) {
  lastVp = vp;
  const hv = state.hover;
  if (!hv || press || !state.doc) return;
  const S = orientedStamp();
  if (!S) return;
  const z = vp.zoom;
  const cv = ghostCanvas(S);
  const ox = hv.x - Math.floor(S.w / 2), oy = hv.y - Math.floor(S.h / 2);
  const { width: DW, height: DH } = state.doc;
  const copies = [[false, false]];
  if (state.symmetry.x) copies.push([true, false]);
  if (state.symmetry.y) copies.push([false, true]);
  if (state.symmetry.x && state.symmetry.y) copies.push([true, true]);
  g.save();
  g.imageSmoothingEnabled = false;
  for (const [fx, fy] of copies) {
    // cell rect of this copy: mirrored pixels x -> DW-1-x
    const cx = fx ? DW - ox - S.w : ox, cy = fy ? DH - oy - S.h : oy;
    const [sx, sy] = vp.toScreen(cx, cy);
    const w = S.w * z, hh = S.h * z;
    g.save();
    g.globalAlpha = 0.6;
    g.translate(sx + (fx ? w : 0), sy + (fy ? hh : 0));
    g.scale(fx ? -1 : 1, fy ? -1 : 1);
    g.drawImage(cv, 0, 0, w, hh);
    g.restore();
    g.globalAlpha = 0.55;
    g.lineWidth = 1;
    g.setLineDash([3, 3]);
    g.strokeStyle = ACCENT;
    g.strokeRect(Math.round(sx) + 0.5, Math.round(sy) + 0.5, Math.round(w) - 1, Math.round(hh) - 1);
    g.setLineDash([]);
  }
  g.restore();
}

function stampToolDef() {
  return {
    id: 'stamp', label: 'Stamp', icon: STAMP_ICON, shortcut: 'K', group: 'misc', order: 20, cursor: 'crosshair',
    options: [
      {
        key: 'stamp', label: 'Stamp', type: 'select', default: DEFAULT_STAMP,
        choices: [
          ...STAMPS.map((s) => ({ value: s.id, label: s.name })),
          ...custom.map((s) => ({ value: s.id, label: `${s.name} (custom)` })),
        ],
      },
      { key: 'scale', label: 'Scale', type: 'range', min: 1, max: 4, step: 1, default: 1 },
      { key: 'gap', label: 'Gap', type: 'range', min: 0, max: 16, step: 1, default: 1 },
      { key: 'flipH', label: 'Flip H', type: 'toggle', default: false },
      { key: 'flipV', label: 'Flip V', type: 'toggle', default: false },
      { key: 'tint', label: 'Tint', type: 'toggle', default: false },
    ],
    onDown(e) {
      if (!paint.canEditActive()) return;
      const S = orientedStamp(e.color);
      if (!S) return;
      history.beginPixels('Stamp');
      press = { S, last: null, seen: new Set() };
      const cel = activeCel();
      if (e.shift && lastPlaced) {   // Shift+click: a row of stamps from the previous one
        const start = lastPlaced;
        press.last = start;
        stampAlong(cel, e.x, e.y);
        if (press.last === start) placeStamp(cel, S, e.x, e.y);
      } else placeStamp(cel, S, e.x, e.y);
      requestRender();
    },
    onMove(e) {
      if (!press) return;
      stampAlong(activeCel(), e.x, e.y);
      requestRender();
    },
    onUp() {
      if (!press) return;
      press = null;
      history.endPixels();
    },
    onCancel() {
      if (!press) return;
      press = null;
      history.cancelPixels();
    },
    drawOverlay: drawStampOverlay,
  };
}

// ---- custom stamps (localStorage) ----
function loadCustom() {
  custom = [];
  let raw = null;
  try { raw = localStorage.getItem(STORAGE_KEY); } catch { return; }
  if (!raw) return;
  try {
    const obj = JSON.parse(raw);
    const list = Array.isArray(obj) ? obj : Array.isArray(obj?.stamps) ? obj.stamps : [];
    for (const o of list) {
      const w = o?.w | 0, hh = o?.h | 0;
      if (w < 1 || hh < 1 || w > MAX_STAMP || hh > MAX_STAMP) continue;
      const u8 = base64ToU8(String(o.data || ''));
      if (u8.byteLength < w * hh * 4) continue;
      const px = new Uint32Array(u8.buffer.slice(0, w * hh * 4));
      custom.push({ id: String(o.id || uid('stamp-')), name: String(o.name || 'Stamp').slice(0, 60), w, h: hh, px, custom: true });
    }
  } catch (e) {
    console.warn('[stamps] could not read saved stamps', e);
  }
}

function saveCustom() {
  try {
    const stamps = custom.map((s) => ({
      id: s.id, name: s.name, w: s.w, h: s.h,
      data: u8ToBase64(new Uint8Array(s.px.buffer, s.px.byteOffset, s.px.byteLength)),
    }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, stamps }));
    return true;
  } catch (e) {
    toast('Couldn’t save stamps in this browser (storage full or blocked)', { type: 'warn' });
    return false;
  }
}

function customChanged() {
  stampVersion++;
  orientCache = { key: '', S: null };
  if (!getStamp(getToolOption('stamp', 'stamp'))) setToolOption('stamp', 'stamp', DEFAULT_STAMP);
  registerTool(stampToolDef());   // same id: refreshes the stamp choices in the options bar
  requestRender();
}

function deleteCustom(id) {
  const i = custom.findIndex((s) => s.id === id);
  if (i < 0) return;
  custom.splice(i, 1);
  saveCustom();
  customChanged();
}

/** Capture the selected pixels of the active cel (trimmed to their opaque bounds). */
function captureSelection() {
  const sel = state.selection, d = state.doc;
  if (!sel || !d) return null;
  const cel = activeCel();
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  const inSel = (x, y) => !sel.mask || sel.mask[(y - sel.y) * sel.w + (x - sel.x)] !== 0;
  for (let y = Math.max(0, sel.y); y < Math.min(d.height, sel.y + sel.h); y++)
    for (let x = Math.max(0, sel.x); x < Math.min(d.width, sel.x + sel.w); x++) {
      if (!inSel(x, y) || !cel[y * d.width + x]) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  if (x1 < 0) return { empty: true };
  const w = x1 - x0 + 1, hh = y1 - y0 + 1;
  if (w > MAX_STAMP || hh > MAX_STAMP) return { tooBig: true, w, h: hh };
  const px = new Uint32Array(w * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++)
    if (inSel(x0 + x, y0 + y)) px[y * w + x] = cel[(y0 + y) * d.width + x0 + x];
  return { w, h: hh, px };
}

async function stampFromSelection() {
  const cap = captureSelection();
  if (!cap) return;
  if (cap.empty) { toast('The selection has no visible pixels on this layer', { type: 'warn' }); return; }
  if (cap.tooBig) { toast(`Stamps can be at most ${MAX_STAMP}×${MAX_STAMP} px (selection is ${cap.w}×${cap.h})`, { type: 'error' }); return; }
  const name = await promptDialog('New stamp', `Stamp ${custom.length + 1}`, { label: 'Name', okLabel: 'Save stamp', placeholder: 'Stamp name' });
  if (name == null) return;
  const stamp = { id: uid('stamp-'), name: name.trim().slice(0, 60) || `Stamp ${custom.length + 1}`, w: cap.w, h: cap.h, px: cap.px, custom: true };
  custom.push(stamp);
  saveCustom();
  customChanged();
  setToolOption('stamp', 'stamp', stamp.id);
  setTool('stamp');
  toast(`Saved stamp “${stamp.name}”`, { type: 'success' });
}

// ---- stamp library dialog ----
function openLibrary() {
  let query = '';
  const body = h('div', { class: 'tx-lib-body' });
  const search = h('input', { type: 'search', class: 'input tx-lib-search', placeholder: 'Search stamps', 'aria-label': 'Search stamps' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); render(); });
  const fromSel = h('button', {
    type: 'button', class: 'btn btn-sm tx-lib-new', disabled: !state.selection,
    title: state.selection ? 'Save the selected pixels as a new stamp' : 'Select some pixels first',
    on: { click: () => { dlg.close(); runCommand('stamp.fromSelection'); } },
  }, h('span', { html: FROM_SEL_ICON }), 'From selection');
  const content = h('div', { class: 'tx-lib' }, h('div', { class: 'tx-lib-head' }, search, fromSel), body);

  const choose = (id) => { setToolOption('stamp', 'stamp', id); setTool('stamp'); dlg.close(); };

  function card(st) {
    const sel = getToolOption('stamp', 'stamp') === st.id;
    const img = pixelsToCanvas(st.px, st.w, st.h, 3);
    img.className = 'tx-card-img';
    const fit = Math.min(1, 48 / Math.max(st.w * 3, st.h * 3));
    img.style.width = Math.round(st.w * 3 * fit) + 'px';
    img.style.height = Math.round(st.h * 3 * fit) + 'px';
    const btn = h('button', {
      type: 'button', class: ['tx-card', sel && 'on'], title: `${st.name} (${st.w}×${st.h})`, 'aria-pressed': String(sel),
      autofocus: sel || null, on: { click: () => choose(st.id) },
    }, h('span', { class: 'tx-card-pic' }, img), h('span', { class: 'tx-card-name' }, st.name));
    if (!st.custom) return h('div', { class: 'tx-card-wrap' }, btn);
    const del = h('button', {
      type: 'button', class: 'icon-btn sm tx-card-del', title: 'Delete stamp', 'aria-label': `Delete stamp ${st.name}`, html: ICONS.trash,
      on: {
        click: async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog(`Delete the stamp “${st.name}”? This can’t be undone.`, { title: 'Delete stamp', okLabel: 'Delete', danger: true });
          if (ok) { deleteCustom(st.id); render(); }
        },
      },
    });
    return h('div', { class: 'tx-card-wrap' }, btn, del);
  }

  function section(title, list, emptyText) {
    const items = list.filter((s) => !query || s.name.toLowerCase().includes(query));
    if (!items.length && query) return null;
    return h('section', { class: 'tx-lib-sec' },
      h('h3', { class: 'tx-lib-title' }, title, h('span', { class: 'tx-lib-count' }, String(items.length))),
      items.length ? h('div', { class: 'tx-grid' }, items.map(card)) : h('p', { class: 'tx-lib-empty' }, emptyText));
  }

  function render() {
    const builtin = section('Built-in', STAMPS.map((s) => getStamp(s.id)), '');
    const mine = section('My stamps', custom, 'No custom stamps yet. Select some pixels, then use “From selection” to save them as a stamp.');
    body.replaceChildren(...[builtin, mine].filter(Boolean));
    if (!body.childNodes.length) body.append(h('p', { class: 'tx-lib-empty' }, `No stamps match “${query}”.`));
  }

  render();
  const dlg = openDialog({ title: 'Stamps', content, width: '640px', className: 'tx-lib-dlg', buttons: [{ label: 'Close' }] });
}

// =============================================================================================
export function init() {
  loadCustom();
  registerTool(textToolDef());
  registerTool(stampToolDef());
  if (!getStamp(getToolOption('stamp', 'stamp'))) setToolOption('stamp', 'stamp', DEFAULT_STAMP);

  registerCommand({
    id: 'stamp.library', label: 'Stamp library…', icon: LIBRARY_ICON,
    keywords: 'stamps stickers icons emoji brush pattern library',
    run: openLibrary,
  });
  registerCommand({
    id: 'stamp.fromSelection', label: 'New stamp from selection…', icon: FROM_SEL_ICON,
    keywords: 'stamp custom capture save selection sticker brush',
    enabled: () => !!state.selection,
    run: stampFromSelection,
  });
  addMenuItem('image', { command: 'stamp.library', group: 'stamps', order: 10 });
  addMenuItem('image', { command: 'stamp.fromSelection', group: 'stamps', order: 20 });

  // a text session lives inside one pending pixel edit: if anything else commits it, end the session
  const alive = () => { if (T && !history.isPending()) closeSession(); };
  for (const ev of ['history:changed', 'layer:active', 'frame:active', 'doc:changed']) bus.on(ev, alive);
  bus.on('doc:new', () => { if (T) closeSession(); press = null; lastPlaced = null; });
  bus.on('tooloptions:changed', (p) => {
    if (p?.toolId === 'text' && T) drawText();
    if (p?.toolId === 'stamp') orientCache = { key: '', S: null };
  });
  bus.on('color:changed', () => { if (T) drawText(); });
  bus.on('selection:changed', () => { if (T) drawText(); });
  bus.on('brush:changed', (p) => { if (T && p && 'wrap' in p) drawText(); });
  bus.on('view:changed', () => { if (T) positionDom(); });
  window.addEventListener('resize', () => { if (T) positionDom(); });
  // other tabs editing the stamp library
  window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY) { loadCustom(); customChanged(); } });
}

/** For tests / other modules: the current text session (or null). */
export function textSession() {
  return T ? { x: T.x, y: T.y, text: T.ta.value, w: T.layout?.w ?? 0, h: T.layout?.h ?? 0 } : null;
}
export const customStamps = () => custom.map(({ id, name, w, h }) => ({ id, name, w, h }));
