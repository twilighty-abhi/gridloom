// Color panel: primary/secondary edit targets, HSV picker (SV square + hue + alpha),
// HEX / RGB / HSL inputs, recent colors, a hue-shifted shade ramp and palette helpers.
// Commands: color.swap (X), color.reset (D), color.addToPalette — in Edit ▸ Color.
import {
  state, bus, h, svgIcon, ICONS, segmented, toast, copyText,
  setPrimary, setSecondary, swapColors, pushRecent, setPalette,
  rgba, unpack, packedToHex, hexToPacked, packedToCss, rgbToHsv, hsvToRgb, withAlpha,
  registerCommand, addMenuItem, runCommand, formatShortcut,
} from '../core/index.js';

const LS_MODE = 'gridloom:cp:mode';
const THUMB_R = 8; // slider thumb radius in px (matches .cp-thumb in color-panel.css)

const IC = {
  copy: svgIcon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>', { size: 13 }),
  plus: svgIcon('<path d="M12 5v14M5 12h14"/>', { size: 14 }),
  reset: svgIcon('<rect x="9" y="9" width="12" height="12" rx="2"/><rect x="3" y="3" width="12" height="12" rx="2" fill="currentColor"/>', { size: 16 }),
};

// ---------------------------------------------------------------- model
// The picker edits an HSV model of the *target* color. The model is only reloaded from
// the packed color when that color changes from outside (eyedropper, palette, swap...),
// so hue/saturation survive when value or saturation reach 0 and nothing drifts while dragging.
let target = 'primary';                 // 'primary' | 'secondary'
const model = { h: 0, s: 0, v: 0, a: 255 };
let modelPacked = null;                  // packed color the model currently represents
let gesture = null;                      // { start } while a drag / key-repeat / field edit is live
let mode = 'hex';                        // 'hex' | 'rgb' | 'hsl'
const ramp = { colors: [], hold: false };
let ui = null;
let svDrawn = { h: null, w: 0, ht: 0 };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v) => clamp(v, 0, 1);
const targetColor = () => (target === 'primary' ? state.primary : state.secondary) >>> 0;
const colorOf = (t) => (t === 'primary' ? state.primary : state.secondary) >>> 0;

function modelToPacked() {
  const { r, g, b } = hsvToRgb(model.h, model.s, model.v);
  return rgba(r, g, b, model.a);
}

function loadModel(c) {
  c >>>= 0;
  const { r, g, b, a } = unpack(c);
  const hsv = rgbToHsv(r, g, b);
  if (hsv.v > 0) {                 // black: keep hue + saturation
    if (hsv.s > 0) model.h = hsv.h; // grey: keep hue
    model.s = hsv.s;
  }
  model.v = hsv.v;
  model.a = a;
  modelPacked = c;
}

/** Push a live color to the edit target (no recent-color entry). */
function emit(c) {
  c >>>= 0;
  modelPacked = c;
  if (c === targetColor()) { render(); return; } // model may have moved (e.g. hue of a grey)
  if (target === 'primary') setPrimary(c, { recent: false });
  else setSecondary(c);
}

/** A discrete pick (recent swatch, ramp step, hex entry): set + remember in recents. */
function pick(c) {
  c >>>= 0;
  loadModel(c);
  emit(c);
  pushRecent(c);
}

const beginGesture = () => { if (!gesture) gesture = { start: targetColor() }; };
function endGesture() {
  if (!gesture) return;
  const { start } = gesture;
  gesture = null;
  const c = targetColor();
  if (c !== start) pushRecent(c);
}

function setTarget(t) {
  if (t === target) return;
  endGesture();
  target = t;
  ramp.hold = false;
  loadModel(targetColor());
  render();
}

// HSL view of the model (keeps the model's hue, so greys don't snap to red)
function modelHsl() {
  const l = model.v * (1 - model.s / 2);
  const s = l <= 0 || l >= 1 ? 0 : (model.v - l) / Math.min(l, 1 - l);
  return { h: model.h, s, l };
}
function setModelHsl(hh, ss, ll) {
  const v = ll + ss * Math.min(ll, 1 - ll);
  model.h = ((hh % 360) + 360) % 360;
  if (v > 0) model.s = 2 * (1 - ll / v);
  model.v = v;
  emit(modelToPacked());
}

// ---------------------------------------------------------------- shade ramp
function rotateHue(hue, toward, maxDeg, dir = 0) {
  let d = ((((toward - hue) % 360) + 540) % 360) - 180; // shortest signed distance
  if (dir > 0 && d < 0) d += 360;
  if (dir < 0 && d > 0) d -= 360;
  const step = Math.sign(d) * Math.min(Math.abs(d), maxDeg);
  return (hue + step + 360) % 360;
}

/** 7-step pixel-art ramp around c (index 3 = c): shadows drift to blue/purple and gain
 *  saturation; highlights drift to yellow and lose saturation. Alpha is kept. */
export function makeRamp(c) {
  c >>>= 0;
  const { r, g, b, a } = unpack(c);
  const hsv = rgbToHsv(r, g, b);
  const grey = hsv.s < 0.04;
  const out = [];
  for (let i = -3; i <= 3; i++) {
    if (i === 0) { out.push(c); continue; }
    const t = Math.abs(i);
    let H, S, V;
    if (i < 0) {
      H = grey ? 245 : rotateHue(hsv.h, 250, 8 * t);
      S = grey ? hsv.s + 0.035 * t : hsv.s + (1 - hsv.s) * 0.1 * t;
      V = hsv.v * (1 - 0.25 * t);
    } else {
      const bluish = hsv.h >= 170 && hsv.h < 250; // blues brighten toward cyan, not magenta
      H = grey ? 50 : rotateHue(hsv.h, 60, 7 * t, bluish ? -1 : 0);
      S = grey ? hsv.s + 0.015 * t : hsv.s * (1 - 0.24 * t);
      V = hsv.v + (1 - hsv.v) * 0.3 * t;
    }
    const o = hsvToRgb(H, clamp01(S), clamp01(V));
    out.push(rgba(o.r, o.g, o.b, a));
  }
  return out;
}

// ---------------------------------------------------------------- palette actions
function addToPalette(c = targetColor()) {
  const d = state.doc;
  if (!d) return false;
  c >>>= 0;
  const hex = packedToHex(c);
  if (d.palette.some((p) => p >>> 0 === c)) { toast(`${hex} is already in the palette`); return false; }
  setPalette([...d.palette, c]);
  toast(`Added ${hex} to the palette`, { type: 'success' });
  return true;
}

function addRampToPalette() {
  const d = state.doc;
  if (!d) return;
  const have = new Set(d.palette.map((p) => p >>> 0));
  const add = [];
  for (const c of ramp.colors) if (!have.has(c)) { have.add(c); add.push(c); }
  if (!add.length) { toast('Every ramp color is already in the palette'); return; }
  setPalette([...d.palette, ...add]);
  toast(`Added ${add.length} color${add.length === 1 ? '' : 's'} to the palette`, { type: 'success' });
}

// ---------------------------------------------------------------- pointer helpers
/** Pointer-drag with capture (mouse, pen, touch). onPos(e) on down + every move. */
function dragArea(el, onPos) {
  let id = null;
  el.addEventListener('pointerdown', (e) => {
    if (id != null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    id = e.pointerId;
    try { el.setPointerCapture(id); } catch { /* synthetic / already released */ }
    el.classList.add('cp-dragging');
    beginGesture();
    onPos(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === id) onPos(e); });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    el.classList.remove('cp-dragging');
    try { el.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    endGesture();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
/** Keyboard adjust: keydown starts/continues a gesture, keyup of the key ends it. */
function keyAdjust(el, handler) {
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !ARROWS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    beginGesture();
    handler(e);
  });
  el.addEventListener('keyup', (e) => { if (ARROWS.has(e.key)) endGesture(); });
  el.addEventListener('blur', endGesture);
}

// ---------------------------------------------------------------- builders
function buildCard(t, label) {
  const chip = h('span', { class: 'cp-chip', 'aria-hidden': 'true' });
  const hex = h('span', { class: 'cp-card-hex mono' });
  const el = h('button', {
    class: 'cp-card', type: 'button', 'aria-pressed': 'false',
    title: `${label} color — click to edit · right-click to copy hex`,
    on: {
      click: () => setTarget(t),
      contextmenu: (e) => { e.preventDefault(); copyText(packedToHex(colorOf(t))); },
    },
  }, chip, h('span', { class: 'cp-card-txt' }, h('span', { class: 'cp-card-label' }, label), hex));
  return { el, chip, hex };
}

function buildSlider({ cls, label, getFrac, setFrac, keyStep }) {
  const track = h('span', { class: 'cp-track' });
  const thumb = h('span', { class: 'cp-thumb' });
  const el = h('div', { class: ['cp-slider', cls], tabindex: 0, role: 'slider', 'aria-label': label, 'aria-orientation': 'horizontal' }, track, thumb);
  dragArea(el, (e) => {
    const r = track.getBoundingClientRect();
    setFrac(clamp01((e.clientX - r.left - THUMB_R) / Math.max(1, r.width - 2 * THUMB_R)));
  });
  keyAdjust(el, (e) => keyStep(e));
  return {
    el, track, thumb,
    update() { thumb.style.left = `calc(${THUMB_R}px + (100% - ${2 * THUMB_R}px) * ${clamp01(getFrac())})`; },
  };
}

/** Compact number field: scrubbable label, mono value, optional unit. */
function buildNum({ label, title, unit = '', min, max, get, set }) {
  const input = h('input', {
    class: 'cp-num-in', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false',
    'aria-label': title,
  });
  const lab = h('span', { class: 'cp-num-l', title: `${title} — drag to adjust` }, label);
  const el = h('label', { class: 'cp-num' }, lab, input, unit ? h('span', { class: 'cp-num-u', 'aria-hidden': 'true' }, unit) : null);
  const parse = () => {
    const t = input.value.trim().replace(/[%°]$/, '').trim();
    return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  };
  const apply = (n) => set(clamp(Math.round(n), min, max));
  const normalize = () => { input.value = String(get()); el.classList.remove('cp-invalid'); input.removeAttribute('aria-invalid'); };

  input.addEventListener('focus', beginGesture);
  input.addEventListener('input', () => {
    const n = parse();
    el.classList.toggle('cp-invalid', n == null);
    if (n == null) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    if (n != null) apply(n);
  });
  input.addEventListener('change', () => { const n = parse(); if (n != null) apply(n); normalize(); });
  input.addEventListener('blur', () => { normalize(); endGesture(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      const n = clamp((parse() ?? get()) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1), min, max);
      apply(n);
      input.value = String(n);
      el.classList.remove('cp-invalid');
    } else if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      const n = parse(); if (n != null) apply(n);
      normalize(); endGesture(); beginGesture();
      input.select();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      normalize(); input.blur();
    }
  });

  // drag the letter left/right to scrub the value
  let scrub = null;
  lab.addEventListener('pointerdown', (e) => {
    if (scrub || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    scrub = { id: e.pointerId, x: e.clientX, start: get(), moved: false };
    try { lab.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    beginGesture();
  });
  lab.addEventListener('pointermove', (e) => {
    if (!scrub || e.pointerId !== scrub.id) return;
    const dx = e.clientX - scrub.x;
    if (!scrub.moved && Math.abs(dx) < 3) return;
    scrub.moved = true;
    el.classList.add('cp-scrubbing');
    set(clamp(scrub.start + Math.round(dx / 2) * (e.shiftKey ? 10 : 1), min, max));
  });
  const endScrub = (e) => {
    if (!scrub || e.pointerId !== scrub.id) return;
    const moved = scrub.moved;
    scrub = null;
    el.classList.remove('cp-scrubbing');
    try { lab.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    if (moved) {
      endGesture();
      lab.dataset.justScrubbed = '1';
      setTimeout(() => delete lab.dataset.justScrubbed, 0); // the click (if any) is dispatched before this
    }
    else if (document.activeElement !== input) { endGesture(); input.focus(); input.select(); }
  };
  lab.addEventListener('pointerup', endScrub);
  lab.addEventListener('pointercancel', endScrub);
  lab.addEventListener('lostpointercapture', endScrub);
  // after a scrub, don't let the <label> click move focus into the input
  lab.addEventListener('click', (e) => { if (lab.dataset.justScrubbed) { delete lab.dataset.justScrubbed; e.preventDefault(); } });

  return {
    el, input,
    sync() { if (document.activeElement !== input) normalize(); },
  };
}

function buildUI(body, actions) {
  // ---- edit targets
  const cards = { primary: buildCard('primary', 'Primary'), secondary: buildCard('secondary', 'Secondary') };
  const swapBtn = h('button', {
    class: 'icon-btn cp-swap', type: 'button', html: ICONS.swap,
    title: `Swap colors (${formatShortcut('X')})`, 'aria-label': 'Swap primary and secondary colors',
    on: { click: () => runCommand('color.swap') },
  });
  const targets = h('div', { class: 'cp-targets', role: 'group', 'aria-label': 'Edit target' }, cards.primary.el, swapBtn, cards.secondary.el);

  // ---- saturation / value square
  const sv = h('canvas', { class: 'cp-sv-canvas', 'aria-hidden': 'true' });
  const svHandle = h('span', { class: 'cp-sv-handle', 'aria-hidden': 'true' });
  const svWrap = h('div', {
    class: 'cp-sv', tabindex: 0, role: 'slider', 'aria-label': 'Saturation and brightness',
    'aria-valuemin': 0, 'aria-valuemax': 100,
  }, sv, svHandle);
  dragArea(svWrap, (e) => {
    const r = sv.getBoundingClientRect();
    model.s = clamp01((e.clientX - r.left) / Math.max(1, r.width));
    model.v = clamp01(1 - (e.clientY - r.top) / Math.max(1, r.height));
    emit(modelToPacked());
  });
  keyAdjust(svWrap, (e) => {
    const st = e.shiftKey || e.key.startsWith('Page') ? 0.1 : 0.01;
    if (e.key === 'ArrowLeft') model.s -= st;
    else if (e.key === 'ArrowRight') model.s += st;
    else if (e.key === 'ArrowUp' || e.key === 'PageUp') model.v += st;
    else if (e.key === 'ArrowDown' || e.key === 'PageDown') model.v -= st;
    else if (e.key === 'Home') model.s = 0;
    else if (e.key === 'End') model.s = 1;
    model.s = clamp01(model.s); model.v = clamp01(model.v);
    emit(modelToPacked());
  });

  // ---- hue + alpha sliders
  const hue = buildSlider({
    cls: 'cp-hue', label: 'Hue',
    getFrac: () => model.h / 360,
    setFrac: (f) => { model.h = f * 360; emit(modelToPacked()); },
    keyStep: (e) => {
      const st = e.shiftKey || e.key.startsWith('Page') ? 10 : 1;
      if (e.key === 'Home') model.h = 0;
      else if (e.key === 'End') model.h = 360;
      else model.h = clamp(model.h + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown' ? -st : st), 0, 360);
      emit(modelToPacked());
    },
  });
  hue.el.setAttribute('aria-valuemin', '0');
  hue.el.setAttribute('aria-valuemax', '360');
  const setAlpha = (a) => { model.a = clamp(Math.round(a), 0, 255); emit(withAlpha(targetColor(), model.a)); };
  const alpha = buildSlider({
    cls: 'cp-alpha', label: 'Opacity',
    getFrac: () => model.a / 255,
    setFrac: (f) => setAlpha(f * 255),
    keyStep: (e) => {
      const st = e.shiftKey || e.key.startsWith('Page') ? 16 : 1;
      if (e.key === 'Home') setAlpha(0);
      else if (e.key === 'End') setAlpha(255);
      else setAlpha(model.a + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown' ? -st : st));
    },
  });
  alpha.el.setAttribute('aria-valuemin', '0');
  alpha.el.setAttribute('aria-valuemax', '100');

  // ---- inputs: HEX | RGB | HSL
  const readoutTxt = h('span', {});
  const readout = h('button', {
    class: 'cp-readout mono', type: 'button', title: 'Copy hex', html: IC.copy,
    on: { click: () => copyText(packedToHex(targetColor())) },
  });
  readout.prepend(readoutTxt);
  const fieldsHost = h('div', { class: 'cp-fields-host' });
  const seg = segmented({
    ariaLabel: 'Color input mode', value: mode,
    choices: [{ value: 'hex', label: 'HEX', title: 'Hex' }, { value: 'rgb', label: 'RGB', title: 'Red, green, blue, alpha' }, { value: 'hsl', label: 'HSL', title: 'Hue, saturation, lightness, alpha' }],
    onChange: (v) => { mode = v; try { localStorage.setItem(LS_MODE, v); } catch { /* private mode */ } showMode(); },
  });
  seg.el.classList.add('cp-seg');

  // HEX
  const hexInput = h('input', {
    class: 'input cp-hex', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: 9,
    'aria-label': 'Hex color (#rgb, #rrggbb or #rrggbbaa)', title: '#rgb, #rrggbb or #rrggbbaa — Enter to apply',
  });
  const parseHex = (s) => {
    const t = s.trim().replace(/^#/, '');
    return /^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t) ? hexToPacked('#' + t) : null;
  };
  const hexValid = (ok) => {
    hexInput.classList.toggle('cp-invalid', !ok);
    if (ok) hexInput.removeAttribute('aria-invalid'); else hexInput.setAttribute('aria-invalid', 'true');
  };
  const hexNormalize = () => { hexInput.value = packedToHex(targetColor()); hexValid(true); };
  const applyHex = () => {
    const c = parseHex(hexInput.value);
    if (c == null) return false;
    if (c !== targetColor()) pick(c);
    hexNormalize();
    return true;
  };
  hexInput.addEventListener('input', () => hexValid(hexInput.value.trim() === '' || parseHex(hexInput.value) != null));
  hexInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (applyHex()) hexInput.select(); else hexValid(false);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      hexNormalize(); hexInput.blur();
    }
  });
  hexInput.addEventListener('blur', () => { if (!applyHex()) hexNormalize(); });
  hexInput.addEventListener('focus', () => requestAnimationFrame(() => { if (document.activeElement === hexInput) hexInput.select(); }));

  const pctA = () => ({
    label: 'A', title: 'Opacity (%)', unit: '%', min: 0, max: 100,
    get: () => Math.round((model.a / 255) * 100),
    set: (n) => setAlpha((n * 255) / 100),
  });
  const rgbSet = (ch) => (n) => {
    const u = unpack(targetColor()); u[ch] = n;
    const c = rgba(u.r, u.g, u.b, u.a);
    loadModel(c); emit(c);
  };
  const hexAlpha = buildNum(pctA());
  const groups = {
    hex: { el: h('div', { class: 'cp-fields cp-fields-hex' }, hexInput, hexAlpha.el), nums: [hexAlpha] },
    rgb: {
      nums: [
        buildNum({ label: 'R', title: 'Red (0–255)', min: 0, max: 255, get: () => unpack(targetColor()).r, set: rgbSet('r') }),
        buildNum({ label: 'G', title: 'Green (0–255)', min: 0, max: 255, get: () => unpack(targetColor()).g, set: rgbSet('g') }),
        buildNum({ label: 'B', title: 'Blue (0–255)', min: 0, max: 255, get: () => unpack(targetColor()).b, set: rgbSet('b') }),
        buildNum({ label: 'A', title: 'Alpha (0–255)', min: 0, max: 255, get: () => model.a, set: (n) => setAlpha(n) }),
      ],
    },
    hsl: {
      nums: [
        buildNum({ label: 'H', title: 'Hue (0–360°)', unit: '°', min: 0, max: 360, get: () => Math.round(model.h) % 360,
          set: (n) => { const x = modelHsl(); setModelHsl(n, x.s, x.l); } }),
        buildNum({ label: 'S', title: 'Saturation (%)', unit: '%', min: 0, max: 100, get: () => Math.round(modelHsl().s * 100),
          set: (n) => { const x = modelHsl(); setModelHsl(x.h, n / 100, x.l); } }),
        buildNum({ label: 'L', title: 'Lightness (%)', unit: '%', min: 0, max: 100, get: () => Math.round(modelHsl().l * 100),
          set: (n) => { const x = modelHsl(); setModelHsl(x.h, x.s, n / 100); } }),
        buildNum(pctA()),
      ],
    },
  };
  groups.rgb.el = h('div', { class: 'cp-fields' }, groups.rgb.nums.map((n) => n.el));
  groups.hsl.el = h('div', { class: 'cp-fields' }, groups.hsl.nums.map((n) => n.el));
  function showMode() {
    seg.set(mode);
    fieldsHost.replaceChildren(groups[mode].el);
    syncFields();
  }
  function syncFields() {
    if (mode === 'hex' && document.activeElement !== hexInput) hexNormalize();
    for (const n of groups[mode].nums) n.sync();
  }

  const addBtn = h('button', {
    class: 'btn btn-sm btn-block cp-add', type: 'button', html: IC.plus,
    title: 'Add the current color to the palette',
    on: { click: () => runCommand('color.addToPalette') },
  });
  addBtn.append('Add to palette');

  // ---- recent colors
  const recent = h('div', { class: 'cp-recent', role: 'group', 'aria-label': 'Recent colors' });

  // ---- shade ramp
  const rampEl = h('div', { class: 'cp-ramp', role: 'group', 'aria-label': 'Shade ramp' });
  const steps = Array.from({ length: 7 }, (_, i) => {
    const b = h('button', {
      class: 'cp-step', type: 'button',
      on: {
        click: () => { const c = ramp.colors[i]; if (c == null) return; ramp.hold = true; pick(c); },
        contextmenu: (e) => { e.preventDefault(); const c = ramp.colors[i]; if (c != null) copyText(packedToHex(c)); },
      },
    });
    rampEl.append(b);
    return b;
  });
  const rampBtn = h('button', {
    class: 'btn btn-sm cp-link', type: 'button', title: 'Append the ramp colors that are not in the palette yet',
    on: { click: addRampToPalette },
  }, 'Add ramp to palette');

  const section = (title, right, content) => h('div', { class: 'cp-sec' },
    h('div', { class: 'cp-sec-head' }, h('span', { class: 'cp-sec-title' }, title), right), content);

  const root = h('div', { class: 'cp' },
    targets,
    h('div', { class: 'cp-picker' }, svWrap, h('div', { class: 'cp-sliders' }, hue.el, alpha.el)),
    h('div', { class: 'cp-inputs' }, h('div', { class: 'cp-mode-row' }, seg.el, readout), fieldsHost),
    addBtn,
    section('Recent', null, recent),
    section('Shade ramp', rampBtn, rampEl),
  );
  body.replaceChildren(root);

  if (actions) {
    actions.append(h('button', {
      class: 'icon-btn sm cp-reset', type: 'button', html: IC.reset,
      title: `Reset colors — black / white (${formatShortcut('D')})`, 'aria-label': 'Reset colors to black and white',
      on: { click: () => runCommand('color.reset') },
    }));
  }

  ui = { root, cards, sv, svWrap, svHandle, hue, alpha, readoutTxt, recent, recentEls: [], steps, showMode, syncFields, hexInput };
  showMode();

  // redraw the SV canvas crisply whenever its box (or the device pixel ratio) changes
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => drawSV(true)).observe(svWrap);
  window.addEventListener('resize', () => drawSV(true));
}

// ---------------------------------------------------------------- rendering
function drawSV(force = false) {
  if (!ui) return;
  const cv = ui.sv;
  const w = cv.clientWidth, hgt = cv.clientHeight;
  if (!w || !hgt) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const W = Math.round(w * dpr), H = Math.round(hgt * dpr);
  if (!force && svDrawn.h === model.h && svDrawn.w === W && svDrawn.ht === H) return;
  svDrawn = { h: model.h, w: W, ht: H };
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const g = cv.getContext('2d');
  const p = hsvToRgb(model.h, 1, 1);
  g.fillStyle = `rgb(${p.r},${p.g},${p.b})`;
  g.fillRect(0, 0, W, H);
  const white = g.createLinearGradient(0, 0, W, 0);
  white.addColorStop(0, 'rgba(255,255,255,1)');
  white.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = white;
  g.fillRect(0, 0, W, H);
  const black = g.createLinearGradient(0, 0, 0, H);
  black.addColorStop(0, 'rgba(0,0,0,0)');
  black.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = black;
  g.fillRect(0, 0, W, H);
}

function renderRecents() {
  if (!ui) return;
  const list = state.recentColors || [];
  ui.recentEls = list.map((c) => {
    const hex = packedToHex(c);
    const b = h('button', {
      class: 'cp-sw', type: 'button', title: `${hex} — click: set ${target} · right-click: set secondary`,
      'aria-label': `Recent color ${hex}`,
      on: {
        click: () => pick(c),
        contextmenu: (e) => { e.preventDefault(); setSecondary(c); },
      },
    });
    b.style.setProperty('--c', packedToCss(c));
    return [c >>> 0, b];
  });
  if (ui.recentEls.length) ui.recent.replaceChildren(...ui.recentEls.map(([, b]) => b));
  else ui.recent.replaceChildren(h('div', { class: 'cp-empty' }, 'Colors you pick will appear here'));
  markRecents();
}

function markRecents() {
  const c = targetColor();
  for (const [col, b] of ui.recentEls) {
    b.classList.toggle('cp-on', col === c);
    b.title = `${packedToHex(col)} — click: set ${target} · right-click: set secondary`;
  }
}

function renderRamp(c) {
  if (!(ramp.hold && ramp.colors.includes(c))) { ramp.colors = makeRamp(c); ramp.hold = false; }
  let marked = false;
  ui.steps.forEach((b, i) => {
    const col = ramp.colors[i];
    const hex = packedToHex(col);
    b.style.setProperty('--c', packedToCss(col));
    const on = !marked && col === c;
    if (on) marked = true;
    b.classList.toggle('cp-on', on);
    b.title = `${i === 3 ? 'Base' : i < 3 ? `Shadow ${3 - i}` : `Highlight ${i - 3}`} · ${hex}`;
    b.setAttribute('aria-label', `${b.title}${on ? ' (current)' : ''}`);
  });
}

function render() {
  if (!ui) return;
  const c = targetColor();
  if (c !== modelPacked) loadModel(c);
  const { r, g, b, a } = unpack(c);

  for (const t of ['primary', 'secondary']) {
    const card = ui.cards[t], col = colorOf(t);
    card.chip.style.setProperty('--c', packedToCss(col));
    card.hex.textContent = packedToHex(col);
    card.el.classList.toggle('cp-on', t === target);
    card.el.setAttribute('aria-pressed', String(t === target));
  }

  drawSV();
  ui.svHandle.style.left = `${model.s * 100}%`;
  ui.svHandle.style.top = `${(1 - model.v) * 100}%`;
  ui.svHandle.style.setProperty('--c', `rgb(${r},${g},${b})`);
  const S = Math.round(model.s * 100), V = Math.round(model.v * 100);
  ui.svWrap.setAttribute('aria-valuenow', String(V));
  ui.svWrap.setAttribute('aria-valuetext', `Saturation ${S}%, brightness ${V}%`);

  const p = hsvToRgb(model.h, 1, 1);
  ui.hue.thumb.style.setProperty('--c', `rgb(${p.r},${p.g},${p.b})`);
  ui.hue.update();
  ui.hue.el.setAttribute('aria-valuenow', String(Math.round(model.h)));
  ui.hue.el.setAttribute('aria-valuetext', `${Math.round(model.h) % 360}°`);

  ui.alpha.track.style.setProperty('--from', `rgba(${r},${g},${b},0)`);
  ui.alpha.track.style.setProperty('--to', `rgb(${r},${g},${b})`);
  ui.alpha.thumb.style.setProperty('--c', packedToCss(c));
  ui.alpha.update();
  const A = Math.round((a / 255) * 100);
  ui.alpha.el.setAttribute('aria-valuenow', String(A));
  ui.alpha.el.setAttribute('aria-valuetext', `${A}% (${a}/255)`);

  ui.readoutTxt.textContent = packedToHex(c);
  ui.syncFields();
  markRecents();
  renderRamp(c);
}

// ---------------------------------------------------------------- commands + init
function registerCommands() {
  registerCommand({
    id: 'color.swap', label: 'Swap colors', shortcut: 'X', icon: ICONS.swap,
    keywords: 'exchange primary secondary foreground background',
    run: () => swapColors(),
  });
  registerCommand({
    id: 'color.reset', label: 'Reset colors (black / white)', shortcut: 'D', icon: IC.reset,
    keywords: 'default black white primary secondary',
    run: () => { setPrimary(rgba(0, 0, 0), { recent: false }); setSecondary(rgba(255, 255, 255)); },
  });
  registerCommand({
    id: 'color.addToPalette', label: 'Add color to palette', icon: IC.plus, hidden: true,
    keywords: 'palette swatch save current color',
    enabled: () => !!state.doc,
    run: () => addToPalette(),
  });
  addMenuItem('edit', { command: 'color.swap', group: 'color', submenu: 'Color', order: 10 });
  addMenuItem('edit', { command: 'color.reset', group: 'color', submenu: 'Color', order: 20 });
  // color.addToPalette backs the panel button; the menu entry is Edit ▸ Palette ▸ Add primary color to palette
}

export function init() {
  try { const m = localStorage.getItem(LS_MODE); if (m === 'hex' || m === 'rgb' || m === 'hsl') mode = m; } catch { /* no storage */ }
  registerCommands();
  const panel = document.getElementById('panel-color');
  const body = panel?.querySelector('.panel-body');
  loadModel(targetColor());
  if (!body) return;
  buildUI(body, panel.querySelector('.panel-actions'));
  renderRecents();
  render();

  bus.on('color:changed', render);
  bus.on('recent:changed', renderRecents);
  bus.on('doc:new', () => { ramp.hold = false; render(); });
}
