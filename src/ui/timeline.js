// Animation timeline (module prefix: tl-). Mounts into #timeline.
//  - header: collapse toggle + frame counter, transport (first/prev/play/next/last), loop, onion skin
//    (+ settings popover), active-frame duration (ms) + FPS quick select, add / duplicate / delete
//  - frame strip: composited thumbnails, click to select, drag to reorder (touch: long-press), context menu,
//    roving keyboard focus (arrows, Alt+arrows to move, Home/End, Delete, context-menu key)
//  - playback engine: advances frames by their own durations with a self-correcting timer (no history entries)
// Emits: 'timeline:toggled' {collapsed} when the strip is collapsed / expanded (the stage height changes).
import {
  state, bus, h, svgIcon, ICONS, registerCommand, addMenuItem, runCommand, formatShortcut,
  setActiveFrame, addFrame, duplicateFrame, deleteFrame, moveFrame, setFrameDuration, setAllFrameDurations,
  frameIndex, getFrame, setPlaying, setView, history, compositeFrame, drawThumb,
  contextMenu, closeContextMenu, openDialog, toast, segmented, toggleField, uid, celKey, getCelIfExists,
} from '../core/index.js';
import { keyboardFocused, installModality } from './shortcuts.js';

const LS_COLLAPSED = 'gridloom:timeline:collapsed';
const FPS_CHOICES = [4, 6, 8, 10, 12, 15, 24, 30];
const MIN_MS = 10, MAX_MS = 10000;
const THUMB_THROTTLE = 120;   // ms between thumbnail refresh batches
const THUMB_BUDGET = 12;      // ms of thumbnail work per animation frame
const LIVE_THUMB_MS = 150;    // live active-thumbnail refresh while a stroke is in progress
const LONG_PRESS_MS = 420;
const CARD_GAP = 6;           // keep in sync with .tl-list gap in timeline.css

const I = {
  first: svgIcon('<path d="M6 5v14"/><path d="M18.5 5.5 9 12l9.5 6.5z" fill="currentColor"/>'),
  prev: svgIcon('<path d="M15 6l-6 6 6 6"/>', { sw: 2.2 }),
  next: svgIcon('<path d="M9 6l6 6-6 6"/>', { sw: 2.2 }),
  last: svgIcon('<path d="M18 5v14"/><path d="M5.5 5.5 15 12l-9.5 6.5z" fill="currentColor"/>'),
  loop: svgIcon('<path d="M17 2.5l3 3-3 3"/><path d="M4 11.5v-2a4 4 0 0 1 4-4h12"/><path d="M7 21.5l-3-3 3-3"/><path d="M20 12.5v2a4 4 0 0 1-4 4H4"/>'),
  onion: svgIcon('<rect x="2.5" y="9" width="11" height="11" rx="2.2" stroke-dasharray="2.6 2.2"/><rect x="10.5" y="4" width="11" height="11" rx="2.2" fill="currentColor" fill-opacity=".2"/>'),
  caret: svgIcon('<path d="M7 10l5 5 5-5"/>', { size: 14, sw: 2.2 }),
  clock: svgIcon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', { size: 15 }),
  insert: svgIcon('<rect x="4" y="4" width="16" height="16" rx="2.5" stroke-dasharray="3 2.6"/><path d="M12 9v6M9 12h6"/>'),
  toEnd: svgIcon('<path d="M3.5 12h12M11 7l5 5-5 5"/><path d="M20.5 5v14"/>'),
  left: svgIcon('<path d="M19 12H5M11 6l-6 6 6 6"/>'),
  right: svgIcon('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  film: svgIcon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4"/>'),
};

const ui = {};
const cards = new Map();     // frameId -> { el, canvas, num, dur }
const dirty = new Set();     // frame ids whose thumbnail needs a redraw
let collapsed = false;
let lastEvt = '';            // name of the previously emitted bus event (see pixels:changed handler)
let activeShown = null;      // frame id currently marked active in the strip
let prevFrameCount = 0;
let scratch = null;          // reusable composite buffer
let thumbTimer = 0, thumbRaf = 0, lastFlush = 0, lastLive = 0;
let lastTouchAt = 0;
let stripSig = '';           // frame order + active frame at the last strip sync (auto-scroll only when it changes)
let skipNullPixels = false;  // the structural change just announced cannot have changed any composited pixels
// history.structural labels (core + this module) that never change existing frames' pixels
const PIXEL_NEUTRAL = new Set(['Frame duration', 'Move frame', 'Reverse frames', 'Add frame', 'Duplicate frame',
  'Delete frame', 'Copy frame to end', 'Palette']);

// ---------------------------------------------------------------- helpers
const doc = () => state.doc;
const clampMs = (v) => Math.max(MIN_MS, Math.min(MAX_MS, Math.round(v)));
const curFrame = () => { const d = doc(); return d && (getFrame(d.activeFrame) || d.frames[0]); };
const targetId = (arg) => (typeof arg === 'string' && getFrame(arg) ? arg : doc().activeFrame);
const frameCount = () => doc()?.frames.length || 0;
const fmtSeconds = (ms) => (ms >= 10000 ? (ms / 1000).toFixed(1) : (ms / 1000).toFixed(2)) + ' s';
const fpsOf = (ms) => { const f = 1000 / ms; return Math.abs(f - Math.round(f)) < 0.05 ? String(Math.round(f)) : f.toFixed(1); };
const pd = (e) => e.preventDefault();
const pause = () => { if (state.playback.playing) setPlaying(false); };

function majorityDuration(frames) {
  const counts = new Map();
  let best = frames[0]?.duration, bestN = 0;
  for (const f of frames) {
    const n = (counts.get(f.duration) || 0) + 1;
    counts.set(f.duration, n);
    if (n > bestN) { best = f.duration; bestN = n; }
  }
  return best;
}

function uniformDuration(frames) {
  const d0 = frames[0]?.duration;
  return frames.every((f) => f.duration === d0) ? d0 : null;
}

// ---------------------------------------------------------------- init
export function init() {
  const root = document.getElementById('timeline');
  if (!root) return;
  ui.root = root;
  installModality();
  try { collapsed = localStorage.getItem(LS_COLLAPSED) === '1'; } catch { /* storage unavailable */ }
  buildUI(root);
  registerCommands();
  wireEvents();
  prevFrameCount = frameCount();
  applyCollapsed();
  syncAll();
  markThumbs(null);
}

// ---------------------------------------------------------------- UI
function headBtn(icon, label, onClick, { cls = '', shortcut = '', pressed = null } = {}) {
  return h('button', {
    type: 'button', class: ['icon-btn', 'tl-btn', cls], 'aria-label': label, html: icon,
    title: shortcut ? `${label} (${formatShortcut(shortcut)})` : label,
    'aria-pressed': pressed == null ? null : String(pressed),
    on: { click: onClick, mousedown: pd },   // keep focus where it was (canvas shortcuts keep working)
  });
}

function buildUI(root) {
  root.classList.add('tl-root');
  root.replaceChildren();

  ui.count = h('span', { class: 'tl-count' }, '1 / 1');
  ui.collapse = h('button', {
    type: 'button', class: 'tl-collapse', 'aria-controls': 'tl-strip',
    on: { click: () => toggleCollapsed(), mousedown: pd },
  }, h('span', { class: 'tl-chev', html: ICONS.chevronDown }), h('span', { class: 'tl-label' }, 'Frames'), ui.count);

  ui.first = headBtn(I.first, 'First frame', () => runCommand('frame.first'), { shortcut: 'Home' });
  ui.prev = headBtn(I.prev, 'Previous frame', () => runCommand('frame.prev'), { shortcut: ',' });
  ui.play = headBtn(ICONS.play, 'Play', () => runCommand('frame.play'), { cls: 'tl-play', shortcut: 'Enter', pressed: false });
  ui.play.dataset.state = 'play';
  ui.next = headBtn(I.next, 'Next frame', () => runCommand('frame.next'), { shortcut: '.' });
  ui.last = headBtn(I.last, 'Last frame', () => runCommand('frame.last'), { shortcut: 'End' });
  ui.loop = headBtn(I.loop, 'Loop playback', () => runCommand('frame.toggleLoop'), { pressed: state.playback.loop });

  ui.onion = headBtn(I.onion, 'Onion skin', () => runCommand('frame.onion'), { pressed: false });
  ui.onionCaret = headBtn(I.caret, 'Onion skin settings', (e) => toggleOnionPopover(e), { cls: 'tl-caret' });
  ui.onionCaret.setAttribute('aria-haspopup', 'dialog');
  ui.onionCaret.setAttribute('aria-expanded', 'false');

  ui.dur = h('input', {
    type: 'number', class: 'input tl-dur-input', min: MIN_MS, max: MAX_MS, step: 10, inputmode: 'numeric',
    'aria-label': 'Active frame duration in milliseconds', title: 'Duration of the active frame (ms)',
  });
  ui.dur.addEventListener('change', applyDurInput);
  ui.dur.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyDurInput(); ui.dur.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ui.dur.value = curFrame()?.duration ?? ''; ui.dur.blur(); }
  });
  ui.dur.addEventListener('blur', () => syncHeader());
  ui.fpsCustom = h('option', { value: '', disabled: true }, 'FPS');
  ui.fps = h('select', { class: 'select tl-fps', 'aria-label': 'Frame rate for all frames', title: 'Set every frame to a frame rate' },
    ui.fpsCustom, FPS_CHOICES.map((f) => h('option', { value: String(f) }, `${f} fps`)));
  ui.fps.addEventListener('change', () => {
    const f = Number(ui.fps.value);
    if (f > 0) {
      setAllFrameDurations(Math.round(1000 / f));
      toast(`All frames set to ${f} fps (${Math.round(1000 / f)} ms)`);
    }
    syncHeader();
  });
  const durLabel = h('label', { class: 'tl-dur' }, h('span', { class: 'tl-dur-ico', html: I.clock }), ui.dur, h('span', { class: 'tl-unit' }, 'ms'));

  ui.add = headBtn(ICONS.plus, 'New frame at end', () => runCommand('frame.add'));
  ui.dup = headBtn(ICONS.copy, 'Duplicate frame', () => runCommand('frame.duplicate'), { shortcut: 'Alt+N' });
  ui.del = headBtn(ICONS.trash, 'Delete frame', () => runCommand('frame.delete'), { cls: 'tl-del' });

  const sep = () => h('span', { class: 'tl-sep', 'aria-hidden': 'true' });
  ui.head = h('div', { class: 'tl-head', role: 'toolbar', 'aria-label': 'Timeline' },
    ui.collapse, sep(),
    h('div', { class: 'tl-group', role: 'group', 'aria-label': 'Playback' }, ui.first, ui.prev, ui.play, ui.next, ui.last, ui.loop),
    sep(),
    h('div', { class: 'tl-group tl-onion-group', role: 'group', 'aria-label': 'Onion skin' }, ui.onion, ui.onionCaret),
    sep(),
    h('span', { class: 'tl-sep tl-sep-m', 'aria-hidden': 'true' }),   // phones: frame buttons come before timing
    h('div', { class: 'tl-group tl-timing', role: 'group', 'aria-label': 'Timing' }, durLabel, ui.fps),
    h('span', { class: 'tl-spacer' }),
    h('div', { class: 'tl-group tl-edit', role: 'group', 'aria-label': 'Frames' }, ui.add, ui.dup, ui.del),
  );
  // Enter/Space on a focused header control activates it natively — don't let it reach global shortcuts too.
  ui.head.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('button')) e.stopPropagation();
  });
  ui.head.addEventListener('scroll', () => { closeOnionPopover(); updateHeadFade(); }, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(updateHeadFade).observe(ui.head);
  else window.addEventListener('resize', updateHeadFade);

  ui.list = h('div', { class: 'tl-list', role: 'listbox', id: 'tl-list', 'aria-label': 'Animation frames', 'aria-orientation': 'horizontal' });
  ui.addTile = h('button', {
    type: 'button', class: 'tl-add-tile', 'aria-label': 'Add frame at end', title: 'Add frame', html: ICONS.plus,
    on: { click: () => runCommand('frame.add'), mousedown: pd },
  });
  ui.marker = h('div', { class: 'tl-marker', hidden: true, 'aria-hidden': 'true' });
  ui.track = h('div', { class: 'tl-track' }, ui.list, ui.addTile, ui.marker);
  ui.strip = h('div', { class: 'tl-strip', id: 'tl-strip' }, ui.track);

  root.append(ui.head, ui.strip);

  // strip interactions
  ui.list.addEventListener('pointerdown', onCardPointerDown);
  ui.list.addEventListener('keydown', onCardKey);
  ui.list.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.tl-card');
    if (el && !e.altKey) runCommand('frame.setDuration', el.dataset.id);
  });
  ui.strip.addEventListener('contextmenu', onStripContextMenu);
  ui.strip.addEventListener('touchmove', (e) => { if (gest && gest.mode !== 'pending') e.preventDefault(); }, { passive: false });
  ui.strip.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (ui.strip.scrollWidth <= ui.strip.clientWidth) return;
    ui.strip.scrollLeft += e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY;
    e.preventDefault();
  }, { passive: false });
}

/** Fade the header edges when it scrolls horizontally (phones) so hidden controls are discoverable. */
function updateHeadFade() {
  const el = ui.head; if (!el) return;
  const max = el.scrollWidth - el.clientWidth;
  el.classList.toggle('tl-fade-l', max > 2 && el.scrollLeft > 2);
  el.classList.toggle('tl-fade-r', max > 2 && el.scrollLeft < max - 2);
}

// ---------------------------------------------------------------- sync
function syncAll() {
  syncStrip();
  syncHeader();
  syncOnionPopover();
  const sig = stripSignature();
  if (sig !== stripSig) { stripSig = sig; scrollActiveIntoView(); }
}

function stripSignature() {
  const d = doc();
  return d ? d.frames.map((f) => f.id).join(',') + '|' + d.activeFrame : '';
}

function syncStrip() {
  const d = doc(); if (!d) return;
  const hadFocus = ui.list.contains(document.activeElement) && keyboardFocused(document.activeElement);
  const n = d.frames.length;
  const majority = majorityDuration(d.frames);
  const seen = new Set();
  let prev = null;
  d.frames.forEach((f, i) => {
    let c = cards.get(f.id);
    if (!c) { c = makeCard(f.id); cards.set(f.id, c); dirty.add(f.id); }
    seen.add(f.id);
    const ref = prev ? prev.el.nextSibling : ui.list.firstChild;
    if (ref !== c.el) ui.list.insertBefore(c.el, ref);
    c.num.textContent = String(i + 1);
    const odd = f.duration !== majority;
    c.dur.hidden = !odd;
    if (odd) c.dur.textContent = `${f.duration}ms`;
    c.el.setAttribute('aria-label', `Frame ${i + 1} of ${n}, ${f.duration} milliseconds`);
    c.el.title = `Frame ${i + 1} · ${f.duration} ms`;
    setCardActive(c, f.id === d.activeFrame);
    prev = c;
  });
  for (const [id, c] of cards) if (!seen.has(id)) { c.el.remove(); cards.delete(id); dirty.delete(id); }
  activeShown = d.activeFrame;
  if (hadFocus) focusActiveCard();
  scheduleThumbs();
}

function makeCard(id) {
  const canvas = h('canvas', { class: 'tl-thumb', width: 96, height: 96, 'aria-hidden': 'true' });
  const num = h('span', { class: 'tl-num', 'aria-hidden': 'true' });
  const dur = h('span', { class: 'tl-dur-badge', hidden: true, 'aria-hidden': 'true' });
  const el = h('div', { class: 'tl-card', role: 'option', tabindex: '-1', 'aria-selected': 'false', dataset: { id } }, canvas, num, dur);
  return { el, canvas, num, dur };
}

function setCardActive(c, on) {
  c.el.classList.toggle('tl-active', on);
  c.el.setAttribute('aria-selected', on ? 'true' : 'false');
  c.el.tabIndex = on ? 0 : -1;
}

function syncActive() {
  const d = doc(); if (!d) return;
  const id = d.activeFrame;
  if (activeShown !== id) {
    const old = cards.get(activeShown);
    const hadFocus = old && document.activeElement === old.el;
    // Focus follows the active frame only for keyboard users; a card that was merely clicked lets go of
    // focus instead, so playback / frame keys don't hand Enter and Delete to the strip.
    const kb = hadFocus && keyboardFocused(old.el);
    if (old) setCardActive(old, false);
    activeShown = id;
    const c = cards.get(id);
    if (c) { setCardActive(c, true); if (kb) c.el.focus({ preventScroll: true }); else if (hadFocus) old.el.blur(); }
  }
  scrollActiveIntoView();
}

function syncHeader() {
  const d = doc(); if (!d || !ui.head) return;
  const n = d.frames.length;
  const idx = Math.max(0, frameIndex(d.activeFrame));
  const f = d.frames[idx];
  const playing = state.playback.playing;
  ui.count.textContent = `${idx + 1} / ${n}`;
  const total = d.frames.reduce((s, x) => s + x.duration, 0);
  ui.collapse.title = `${collapsed ? 'Show' : 'Hide'} frames · ${n} frame${n === 1 ? '' : 's'}, ${fmtSeconds(total)} total`;
  ui.collapse.setAttribute('aria-label', `${collapsed ? 'Show' : 'Hide'} frame strip, frame ${idx + 1} of ${n}`);

  ui.play.classList.toggle('tl-playing', playing);
  ui.play.setAttribute('aria-pressed', String(playing));
  const want = playing ? 'pause' : 'play';
  if (ui.play.dataset.state !== want) { ui.play.innerHTML = playing ? ICONS.pause : ICONS.play; ui.play.dataset.state = want; }
  const pl = playing ? 'Pause' : 'Play';
  ui.play.setAttribute('aria-label', pl);
  ui.play.title = n < 2 && !playing ? 'Play (add a frame to animate)' : `${pl} (${formatShortcut('Enter')})`;
  ui.play.disabled = n < 2 && !playing;

  ui.first.disabled = idx === 0;
  ui.last.disabled = idx === n - 1;
  ui.prev.disabled = ui.next.disabled = n < 2;
  ui.loop.setAttribute('aria-pressed', String(!!state.playback.loop));
  ui.onion.setAttribute('aria-pressed', String(!!state.view.onion?.enabled));
  ui.del.disabled = n < 2;

  if (document.activeElement !== ui.dur && f) ui.dur.value = String(f.duration);
  const uni = uniformDuration(d.frames);
  const match = uni != null && FPS_CHOICES.find((fps) => Math.round(1000 / fps) === uni);
  if (match) { ui.fps.value = String(match); ui.fpsCustom.textContent = 'FPS'; }
  else { ui.fps.value = ''; ui.fpsCustom.textContent = uni != null ? `${fpsOf(uni)} fps` : 'Mixed'; }
  ui.fps.title = uni != null ? `All frames: ${uni} ms (${fpsOf(uni)} fps). Choose a frame rate for every frame`
    : 'Frames have different durations. Choose a frame rate for every frame';
}

function scrollActiveIntoView() {
  if (collapsed || gest?.mode === 'drag') return;
  const c = cards.get(doc()?.activeFrame); if (!c) return;
  const s = ui.strip;
  const sr = s.getBoundingClientRect(), cr = c.el.getBoundingClientRect();
  if (!sr.width) return;
  const pad = 12;
  if (cr.left < sr.left + pad) s.scrollLeft += cr.left - sr.left - pad;
  else if (cr.right > sr.right - pad) s.scrollLeft += cr.right - sr.right + pad;
}

function focusActiveCard() {
  const c = cards.get(doc()?.activeFrame);
  if (c) { c.el.focus({ preventScroll: true }); scrollActiveIntoView(); }
}

function applyDurInput() {
  const f = curFrame(); if (!f) return;
  const raw = ui.dur.value.trim();
  const v = Number(raw);
  if (!raw || !Number.isFinite(v)) { ui.dur.value = String(f.duration); return; }
  const ms = clampMs(v);
  if (ms !== f.duration) setFrameDuration(f.id, ms);
  ui.dur.value = String(ms);
}

// ---------------------------------------------------------------- collapse
function toggleCollapsed(force) {
  collapsed = typeof force === 'boolean' ? force : !collapsed;
  try { localStorage.setItem(LS_COLLAPSED, collapsed ? '1' : '0'); } catch { /* ignore */ }
  applyCollapsed();
  bus.emit('timeline:toggled', { collapsed });
  if (!collapsed) {
    scheduleThumbs();
    requestAnimationFrame(scrollActiveIntoView);
  }
}

function applyCollapsed() {
  ui.root.classList.toggle('tl-collapsed', collapsed);
  ui.collapse.setAttribute('aria-expanded', String(!collapsed));
  if (collapsed && gest) cancelGesture();
  syncHeader();
}

// ---------------------------------------------------------------- thumbnails
function markThumbs(ids) {
  if (ids == null) for (const id of cards.keys()) dirty.add(id);
  else for (const id of ids) if (cards.has(id)) dirty.add(id);
  scheduleThumbs();
}

function scheduleThumbs() {
  if (collapsed || !dirty.size || thumbTimer || thumbRaf) return;
  const wait = Math.max(0, THUMB_THROTTLE - (performance.now() - lastFlush));
  thumbTimer = setTimeout(() => { thumbTimer = 0; thumbRaf = requestAnimationFrame(flushThumbs); }, wait);
}

function flushThumbs() {
  thumbRaf = 0;
  if (collapsed || !doc()) return;
  const t0 = lastFlush = performance.now();
  for (const id of prioritizedDirty()) {
    renderThumb(id);
    dirty.delete(id);
    if (performance.now() - t0 > THUMB_BUDGET) break;
  }
  if (dirty.size) thumbRaf = requestAnimationFrame(flushThumbs);
}

/** Active frame first, then cards in view, then the rest. */
function prioritizedDirty() {
  const act = doc().activeFrame;
  const sr = ui.strip.getBoundingClientRect();
  const first = [], vis = [], rest = [];
  for (const id of [...dirty]) {
    const c = cards.get(id);
    if (!c || !getFrame(id)) { dirty.delete(id); continue; }
    if (id === act) { first.push(id); continue; }
    const r = c.el.getBoundingClientRect();
    (r.right >= sr.left && r.left <= sr.right ? vis : rest).push(id);
  }
  return first.concat(vis, rest);
}

function renderThumb(id) {
  const d = doc(), c = cards.get(id);
  if (!d || !c || !getFrame(id) || collapsed) return;
  const n = d.width * d.height;
  if (!scratch || scratch.length !== n) scratch = new Uint32Array(n);
  compositeFrame(id, { out: scratch });
  drawThumb(c.canvas, scratch, d.width, d.height);
}

// ---------------------------------------------------------------- playback engine
let engineOn = false, advancing = false, playTimer = 0, nextAt = 0;

function onPlaybackChanged() {
  const want = !!state.playback.playing;
  if (want && !engineOn) startEngine();
  else if (!want && engineOn) stopEngine();
  syncHeader();
}

function startEngine() {
  const d = doc();
  if (!d || d.frames.length < 2) { setPlaying(false); return; }
  engineOn = true;
  // with loop off, pressing play on the last frame starts over
  if (!state.playback.loop && frameIndex(d.activeFrame) === d.frames.length - 1) {
    advancing = true;
    try { setActiveFrame(d.frames[0].id); } finally { advancing = false; }
  }
  nextAt = performance.now() + (curFrame()?.duration || 100);
  armTimer();
}

function stopEngine() {
  engineOn = false;
  clearTimeout(playTimer); playTimer = 0;
}

function armTimer() {
  clearTimeout(playTimer);
  playTimer = setTimeout(tick, Math.max(0, nextAt - performance.now()));
}

function tick() {
  playTimer = 0;
  if (!engineOn) return;
  const d = doc();
  const n = d?.frames.length || 0;
  if (n < 2) { setPlaying(false); return; }
  let ni = frameIndex(d.activeFrame) + 1;
  if (ni >= n) {
    if (!state.playback.loop) { setPlaying(false); return; }
    ni = 0;
  }
  const f = d.frames[ni];
  advancing = true;
  try { setActiveFrame(f.id); } finally { advancing = false; }
  if (!engineOn) return;   // a listener stopped playback
  const now = performance.now();
  // self-correcting: schedule from the ideal time, unless we fell behind by more than a frame (hidden tab, jank)
  nextAt = (now - nextAt > f.duration ? now : nextAt) + f.duration;
  armTimer();
}

// ---------------------------------------------------------------- events
function wireEvents() {
  bus.on('*', ({ evt }) => { lastEvt = evt; });

  bus.on('doc:new', () => {
    pause();
    stopEngine();
    cancelGesture();
    closeOnionPopover();
    for (const c of cards.values()) c.el.remove();
    cards.clear(); dirty.clear(); activeShown = null;
    prevFrameCount = frameCount();
    ui.strip.scrollLeft = 0;
    stripSig = '';
    syncAll();
    markThumbs(null);
  });

  bus.on('doc:changed', (p) => {
    const n = frameCount();
    if (state.playback.playing && (n < prevFrameCount || n < 2)) setPlaying(false);
    prevFrameCount = n;
    if (gest && !getFrame(gest.id)) cancelGesture();
    syncAll();
    skipNullPixels = PIXEL_NEUTRAL.has(p?.reason);
    if (p?.reason === 'layer-props') markThumbs(null);   // live layer prop changes carry no pixels:changed
  });

  bus.on('frame:active', () => {
    stripSig = stripSignature();   // syncActive() scrolls the new active card into view
    syncActive();
    syncHeader();
    if (engineOn && !advancing) {   // user picked a frame while playing: keep playing from there
      nextAt = performance.now() + (curFrame()?.duration || 100);
      armTimer();
    }
  });

  bus.on('pixels:changed', (p) => {
    if (!p || p.keys == null) {
      // setActiveFrame() emits frame:active immediately followed by pixels:changed {keys:null} — nothing was
      // painted, so don't redraw every thumbnail on each frame switch (or every playback tick).
      if (lastEvt === 'frame:active') return;
      // structural edits that only reorder/retime frames: new cards were already queued by syncStrip
      if (lastEvt === 'doc:changed' && skipNullPixels) { skipNullPixels = false; return; }
      markThumbs(null);
      return;
    }
    const ids = new Set();
    for (const k of p.keys) { const i = String(k).indexOf(':'); if (i >= 0) ids.add(String(k).slice(i + 1)); }
    markThumbs([...ids]);
  });

  bus.on('playback:changed', onPlaybackChanged);
  bus.on('view:changed', () => { syncHeader(); syncOnionPopover(); });

  // live thumbnail of the active frame while a stroke is in progress
  bus.on('render', () => {
    if (collapsed || !history.isPending()) return;
    const now = performance.now();
    if (now - lastLive < LIVE_THUMB_MS) return;
    lastLive = now;
    renderThumb(doc().activeFrame);
  });

  // starting to draw on the canvas pauses playback (before the tool sees the pointer)
  document.getElementById('stage')?.addEventListener('pointerdown', (e) => {
    if (!state.playback.playing) return;
    if (e.button === 1 || state.tool === 'hand' || state.tool === 'zoom') return;
    setPlaying(false);
  }, true);
}

// ---------------------------------------------------------------- strip pointer gestures
let gest = null; // { id, el, pid, x0, y0, x, y, touch, mode: 'pending'|'armed'|'drag', lp, gap, ghost, raf }

function onCardPointerDown(e) {
  const el = e.target.closest?.('.tl-card');
  if (!el || !ui.list.contains(el)) return;
  if (e.pointerType === 'touch' || e.pointerType === 'pen') lastTouchAt = performance.now();
  if (e.button !== 0) return;
  if (gest) cancelGesture();
  const id = el.dataset.id;
  const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
  gest = { id, el, pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, touch, mode: 'pending', lp: 0, gap: -1, ghost: null, raf: 0 };
  if (touch) {
    gest.lp = setTimeout(armLongPress, LONG_PRESS_MS);
  } else {
    if (doc().activeFrame !== id) setActiveFrame(id);
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }
  window.addEventListener('pointermove', onGestMove, true);
  window.addEventListener('pointerup', onGestUp, true);
  window.addEventListener('pointercancel', onGestCancel, true);
}

function armLongPress() {
  if (!gest || gest.mode !== 'pending') return;
  gest.lp = 0;
  gest.mode = 'armed';
  gest.el.classList.add('tl-armed');
  try { navigator.vibrate?.(8); } catch { /* ignore */ }
  if (doc().activeFrame !== gest.id) setActiveFrame(gest.id);
}

function onGestMove(e) {
  if (!gest || e.pointerId !== gest.pid) return;
  gest.x = e.clientX; gest.y = e.clientY;
  const dist = Math.hypot(gest.x - gest.x0, gest.y - gest.y0);
  if (gest.mode === 'pending') {
    if (gest.touch) { if (dist > 10) cancelGesture(); }   // finger is scrolling the strip
    else if (dist > 5) startDrag();
  } else if (gest.mode === 'armed') {
    if (dist > 6) startDrag();
  } else if (gest.mode === 'drag') {
    e.preventDefault();
    updateDrag();
  }
}

function onGestUp(e) {
  if (!gest || e.pointerId !== gest.pid) return;
  const g = gest;
  if (g.mode === 'drag') { finishDrag(); return; }
  endGesture();
  if (g.mode === 'pending' && g.touch) {
    if (doc().activeFrame !== g.id) setActiveFrame(g.id);
  } else if (g.mode === 'armed' && getFrame(g.id)) {
    const r = g.el.getBoundingClientRect();
    openCardMenu(g.id, r.left, r.top, { anchor: r });
  }
}

function onGestCancel(e) {
  if (!gest || e.pointerId !== gest.pid) return;
  cancelGesture();
}

function startDrag() {
  const g = gest;
  g.mode = 'drag';
  if (g.lp) { clearTimeout(g.lp); g.lp = 0; }
  pause();
  closeContextMenu();
  g.el.classList.remove('tl-armed');
  g.el.classList.add('tl-dragging');
  ui.root.classList.add('tl-is-dragging');
  const src = cards.get(g.id)?.canvas;
  const cv = document.createElement('canvas');
  cv.width = src?.width || 96; cv.height = src?.height || 96;
  if (src) cv.getContext('2d').drawImage(src, 0, 0);
  g.ghost = h('div', { class: 'tl-ghost', 'aria-hidden': 'true' }, cv);
  document.body.append(g.ghost);
  window.addEventListener('keydown', onDragKey, true);
  g.raf = requestAnimationFrame(autoScroll);
  updateDrag();
}

function updateDrag() {
  const g = gest;
  if (!g || g.mode !== 'drag') return;
  g.ghost.style.transform = `translate(${Math.round(g.x)}px, ${Math.round(g.y)}px) translate(-50%, -75%) rotate(-4deg)`;
  const order = doc().frames.map((f) => cards.get(f.id)).filter(Boolean);
  let gap = order.length;
  for (let i = 0; i < order.length; i++) {
    const r = order[i].el.getBoundingClientRect();
    if (g.x < r.left + r.width / 2) { gap = i; break; }
  }
  g.gap = gap;
  const from = frameIndex(g.id);
  const noop = gap === from || gap === from + 1;
  ui.marker.hidden = noop || !order.length;
  if (!noop && order.length) {
    const ref = order[Math.min(gap, order.length - 1)].el;
    const x = gap < order.length ? ref.offsetLeft - CARD_GAP / 2 : ref.offsetLeft + ref.offsetWidth + CARD_GAP / 2;
    ui.marker.style.transform = `translateX(${Math.round(x - 1.5)}px)`;
  }
}

function autoScroll() {
  const g = gest;
  if (!g || g.mode !== 'drag') return;
  const sr = ui.strip.getBoundingClientRect();
  const edge = Math.min(48, sr.width / 4);
  let v = 0;
  if (g.x < sr.left + edge) v = -(sr.left + edge - g.x) / 3;
  else if (g.x > sr.right - edge) v = (g.x - (sr.right - edge)) / 3;
  if (v) {
    const before = ui.strip.scrollLeft;
    ui.strip.scrollLeft += Math.max(-24, Math.min(24, Math.round(v) || Math.sign(v)));
    if (ui.strip.scrollLeft !== before) updateDrag();
  }
  g.raf = requestAnimationFrame(autoScroll);
}

function finishDrag() {
  const { id, gap } = gest;
  endGesture();
  const from = frameIndex(id);
  if (from < 0 || gap < 0) return;
  const to = gap > from ? gap - 1 : gap;
  if (doc().activeFrame !== id) setActiveFrame(id);
  if (to !== from) moveFrame(id, to);
  scrollActiveIntoView();
}

function onDragKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelGesture(); }
}

function endGesture() {
  const g = gest;
  if (!g) return;
  gest = null;
  if (g.lp) clearTimeout(g.lp);
  if (g.raf) cancelAnimationFrame(g.raf);
  g.ghost?.remove();
  g.el.classList.remove('tl-armed', 'tl-dragging');
  ui.root.classList.remove('tl-is-dragging');
  ui.marker.hidden = true;
  try { if (g.el.hasPointerCapture?.(g.pid)) g.el.releasePointerCapture(g.pid); } catch { /* ignore */ }
  window.removeEventListener('pointermove', onGestMove, true);
  window.removeEventListener('pointerup', onGestUp, true);
  window.removeEventListener('pointercancel', onGestCancel, true);
  window.removeEventListener('keydown', onDragKey, true);
}
const cancelGesture = endGesture;

// ---------------------------------------------------------------- keyboard on cards
function onCardKey(e) {
  const el = e.target.closest?.('.tl-card');
  if (!el || e.target !== el) return;
  const d = doc(), n = d.frames.length, id = el.dataset.id, idx = frameIndex(id);
  if (idx < 0) return;
  // Enter / Home / End / Delete are app shortcuts too (play, first/last frame, delete selection): a card that
  // only kept focus after a click leaves them to the app; keyboard users on the strip get the card actions.
  if (['Enter', ' ', 'Home', 'End', 'Delete', 'Backspace'].includes(e.key) && !keyboardFocused(el)) return;
  let handled = true;
  switch (e.key) {
    case 'ArrowLeft': case 'ArrowRight': {
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (e.altKey) {
        const to = idx + dir;
        if (to >= 0 && to < n) { if (d.activeFrame !== id) setActiveFrame(id); moveFrame(id, to); }
      } else {
        pause();
        setActiveFrame(d.frames[Math.max(0, Math.min(n - 1, idx + dir))].id);
      }
      break;
    }
    case 'Home': pause(); setActiveFrame(d.frames[0].id); break;
    case 'End': pause(); setActiveFrame(d.frames[n - 1].id); break;
    case 'Enter': case ' ': if (d.activeFrame !== id) setActiveFrame(id); break;
    case 'Delete': case 'Backspace': if (n > 1) runCommand('frame.delete', id); break;
    default: handled = false;
  }
  if (handled) { e.preventDefault(); e.stopPropagation(); focusActiveCard(); }
}

// ---------------------------------------------------------------- context menus
function onStripContextMenu(e) {
  e.preventDefault();
  if (gest || performance.now() - lastTouchAt < 1500) return;   // touch long-press is handled by the gesture
  const el = e.target.closest('.tl-card');
  const keyboard = e.clientX === 0 && e.clientY === 0;
  if (el) {
    const r = el.getBoundingClientRect();
    openCardMenu(el.dataset.id, keyboard ? r.left : e.clientX, keyboard ? r.top : e.clientY, { anchor: keyboard ? r : null, keyboard, returnFocus: el });
  } else {
    contextMenu(e.clientX, e.clientY, [
      { label: 'New frame at end', run: () => runCommand('frame.add') },
      { label: 'Reverse frames', disabled: frameCount() < 2, run: () => runCommand('frame.reverse') },
      { separator: true },
      { label: 'Set all durations…', run: () => durationDialog(doc().activeFrame, { all: true }) },
    ]);
    enhanceMenu(null);
  }
}

function openCardMenu(id, x, y, { anchor = null, keyboard = false, returnFocus = null } = {}) {
  const d = doc();
  if (!getFrame(id)) return;
  if (d.activeFrame !== id) setActiveFrame(id);
  const idx = frameIndex(id), n = d.frames.length;
  contextMenu(x, y, [
    { label: 'Duplicate', shortcut: formatShortcut('Alt+N'), run: () => runCommand('frame.duplicate', id) },
    { label: 'Insert empty frame after', run: () => runCommand('frame.insertEmpty', id) },
    { label: 'Copy frame to end', run: () => runCommand('frame.copyToEnd', id) },
    { separator: true },
    { label: 'Move left', disabled: idx <= 0, run: () => runCommand('frame.moveLeft', id) },
    { label: 'Move right', disabled: idx >= n - 1, run: () => runCommand('frame.moveRight', id) },
    { separator: true },
    { label: 'Set duration…', run: () => runCommand('frame.setDuration', id) },
    { separator: true },
    { label: 'Delete frame', danger: true, disabled: n <= 1, run: () => runCommand('frame.delete', id) },
  ]);
  const menu = enhanceMenu(keyboard ? returnFocus : null, keyboard);
  if (menu && anchor) {   // open above (or below) the card instead of covering it
    const mr = menu.getBoundingClientRect();
    let top = anchor.top - mr.height - 6;
    if (top < 6) top = Math.min(anchor.bottom + 6, innerHeight - mr.height - 6);
    menu.style.top = Math.max(6, top) + 'px';
    menu.style.left = Math.max(6, Math.min(anchor.left, innerWidth - mr.width - 6)) + 'px';
  }
}

/** Arrow-key navigation + Escape for the shared context menu element. */
function enhanceMenu(returnFocus, focusFirst = false) {
  const menus = document.querySelectorAll('.ctx-menu');
  const menu = menus[menus.length - 1];
  if (!menu) return null;
  const items = () => [...menu.querySelectorAll('.menu-item:not(:disabled)')];
  const onKey = (e) => {
    if (!menu.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation();
      closeContextMenu(); window.removeEventListener('keydown', onKey, true);
      returnFocus?.focus?.({ preventScroll: true });
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      list[(i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length)]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault(); e.stopPropagation();
      (e.key === 'Home' ? list[0] : list.at(-1))?.focus();
    } else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) {
      e.stopPropagation();   // native button activation runs the item; don't also fire global shortcuts
    }
  };
  window.addEventListener('keydown', onKey, true);
  if (focusFirst) requestAnimationFrame(() => items()[0]?.focus());
  return menu;
}

// ---------------------------------------------------------------- onion skin popover
function toggleOnionPopover(e) {
  if (ui.pop) closeOnionPopover();
  else openOnionPopover({ focus: !e || e.detail === 0 });   // detail 0 = keyboard activation
}

function openOnionPopover({ focus = true } = {}) {
  closeOnionPopover();
  const o = state.view.onion;
  const enabled = toggleField({ label: 'Show onion skin', checked: !!o.enabled, onChange: (v) => setView({ onion: { enabled: v } }) });
  const before = segmented({
    ariaLabel: 'Frames before', value: o.before,
    choices: [0, 1, 2, 3].map((v) => ({ value: v, label: String(v), title: `${v} frame${v === 1 ? '' : 's'} before` })),
    onChange: (v) => setView({ onion: { before: v, enabled: true } }),
  });
  const after = segmented({
    ariaLabel: 'Frames after', value: o.after,
    choices: [0, 1, 2, 3].map((v) => ({ value: v, label: String(v), title: `${v} frame${v === 1 ? '' : 's'} after` })),
    onChange: (v) => setView({ onion: { after: v, enabled: true } }),
  });
  const opOut = h('output', { class: 'tl-pop-out' });
  const opacity = h('input', { type: 'range', class: 'range tl-pop-range', min: 5, max: 90, step: 5, 'aria-label': 'Onion skin opacity' });
  opacity.addEventListener('input', () => {
    opOut.textContent = opacity.value + '%';
    setView({ onion: { opacity: Number(opacity.value) / 100, enabled: true } });
  });
  const pop = h('div', { class: 'tl-pop', role: 'dialog', 'aria-label': 'Onion skin settings' },
    h('div', { class: 'tl-pop-title' }, 'Onion skin'),
    enabled.el,
    h('div', { class: 'tl-pop-row' }, h('span', { class: 'tl-pop-label' }, 'Before'), before.el),
    h('div', { class: 'tl-pop-row' }, h('span', { class: 'tl-pop-label' }, 'After'), after.el),
    h('div', { class: 'tl-pop-row tl-pop-row-3' }, h('span', { class: 'tl-pop-label' }, 'Opacity'), opacity, opOut),
  );
  ui.pop = pop;
  ui.popCtl = { enabled, before, after, opacity, opOut };
  document.body.append(pop);
  syncOnionPopover();
  positionPopover();
  ui.onionCaret.setAttribute('aria-expanded', 'true');
  ui.onionCaret.classList.add('on');
  ui.popOutside = (e) => {
    if (!ui.pop) return;
    if (ui.pop.contains(e.target) || ui.onionCaret.contains(e.target)) return;
    closeOnionPopover();
  };
  ui.popKey = (e) => {
    if (e.key === 'Escape' && ui.pop) {
      e.preventDefault(); e.stopPropagation();
      const back = ui.pop.contains(document.activeElement);
      closeOnionPopover();
      if (back) ui.onionCaret.focus({ preventScroll: true });
    }
  };
  ui.popResize = () => closeOnionPopover();
  setTimeout(() => {
    if (!ui.pop) return;
    document.addEventListener('pointerdown', ui.popOutside, true);
    window.addEventListener('resize', ui.popResize);
  }, 0);
  window.addEventListener('keydown', ui.popKey, true);
  if (focus) requestAnimationFrame(() => ui.pop?.querySelector('input')?.focus({ preventScroll: true }));
}

function positionPopover() {
  const pop = ui.pop; if (!pop) return;
  const ar = ui.onionCaret.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  let left = ar.left + ar.width / 2 - pr.width / 2;
  left = Math.max(8, Math.min(left, innerWidth - pr.width - 8));
  let top = ar.top - pr.height - 8;
  if (top < 8) top = Math.min(ar.bottom + 8, innerHeight - pr.height - 8);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(Math.max(8, top)) + 'px';
}

function syncOnionPopover() {
  if (!ui.pop || !ui.popCtl) return;
  const o = state.view.onion;
  const c = ui.popCtl;
  c.enabled.set(!!o.enabled);
  c.before.set(o.before);
  c.after.set(o.after);
  const pct = Math.round((o.opacity ?? 0.35) * 100);
  if (document.activeElement !== c.opacity) c.opacity.value = String(pct);
  c.opOut.textContent = pct + '%';
  ui.pop.classList.toggle('tl-pop-off', !o.enabled);
}

function closeOnionPopover() {
  if (!ui.pop) return;
  ui.pop.remove(); ui.pop = null; ui.popCtl = null;
  document.removeEventListener('pointerdown', ui.popOutside, true);
  window.removeEventListener('keydown', ui.popKey, true);
  window.removeEventListener('resize', ui.popResize);
  ui.onionCaret.setAttribute('aria-expanded', 'false');
  ui.onionCaret.classList.remove('on');
}

// ---------------------------------------------------------------- dialogs
function durationDialog(frameId, { all = false } = {}) {
  const d = doc();
  const f = getFrame(frameId); if (!f) return;
  const idx = frameIndex(frameId), n = d.frames.length;
  let applyAll = all || n === 1;
  const input = h('input', { type: 'number', class: 'input tl-dlg-ms', min: MIN_MS, max: MAX_MS, step: 10, value: String(f.duration), autofocus: true, 'aria-label': 'Duration in milliseconds' });
  const fpsOut = h('span', { class: 'tl-dlg-fps' });
  const presetBtns = [];
  const update = () => {
    const v = Number(input.value);
    const ok = input.value.trim() !== '' && v >= MIN_MS && v <= MAX_MS;
    fpsOut.textContent = ok ? `≈ ${fpsOf(Math.round(v))} fps` : `${MIN_MS}–${MAX_MS} ms`;
    fpsOut.classList.toggle('tl-dlg-bad', !ok);
    for (const [fps, b] of presetBtns) b.classList.toggle('on', ok && Math.round(v) === Math.round(1000 / fps));
  };
  input.addEventListener('input', update);
  const presets = h('div', { class: 'tl-presets', role: 'group', 'aria-label': 'Frame rate presets' },
    FPS_CHOICES.map((fps) => {
      const b = h('button', { type: 'button', class: 'tl-preset', title: `${Math.round(1000 / fps)} ms`, on: { click: () => { input.value = String(Math.round(1000 / fps)); update(); input.focus(); } } }, `${fps} fps`);
      presetBtns.push([fps, b]);
      return b;
    }));
  const allField = toggleField({ label: `Apply to all ${n} frames`, checked: applyAll, onChange: (v) => { applyAll = v; } });
  update();
  openDialog({
    title: all ? 'Duration of all frames' : `Frame ${idx + 1} duration`,
    width: '400px',
    content: h('div', { class: 'tl-dlg' },
      h('label', { class: 'tl-dlg-row' }, h('span', { class: 'field-label' }, 'Duration'), input, h('span', { class: 'tl-unit' }, 'ms'), fpsOut),
      h('div', { class: 'tl-dlg-sub' }, 'Quick frame rates'),
      presets,
      n > 1 ? allField.el : null),
    buttons: [
      { label: 'Cancel' },
      {
        label: 'Apply', primary: true,
        onClick: () => {
          const v = Number(input.value);
          if (input.value.trim() === '' || !Number.isFinite(v) || v < MIN_MS || v > MAX_MS) {
            toast(`Enter a duration between ${MIN_MS} and ${MAX_MS} ms`, { type: 'warn' });
            input.focus();
            return false;
          }
          const ms = clampMs(v);
          if (applyAll) setAllFrameDurations(ms);
          else if (getFrame(frameId)) setFrameDuration(frameId, ms);
          return undefined;
        },
      },
    ],
  });
}

// ---------------------------------------------------------------- frame ops
function copyFrameToEnd(id) {
  if (!getFrame(id)) return;
  history.structural('Copy frame to end', () => {
    const d = state.doc;
    const src = d.frames.find((x) => x.id === id);
    const f = { id: uid('F'), duration: src.duration };
    d.frames.push(f);
    for (const l of d.layers) {
      const c = getCelIfExists(d, l.id, id);
      if (c) d.cels[celKey(l.id, f.id)] = c.slice();
    }
    d.activeFrame = f.id;
  });
  bus.emit('frame:active', state.doc.activeFrame);
}

function reverseFrames() {
  if (frameCount() < 2) return;
  history.structural('Reverse frames', () => { state.doc.frames.reverse(); });
}

function goTo(which) {
  const d = doc(), n = d.frames.length;
  if (n < 2) return;
  pause();
  const i = frameIndex(d.activeFrame);
  const t = which === 'first' ? 0 : which === 'last' ? n - 1 : (i + (which === 'prev' ? -1 : 1) + n) % n;
  setActiveFrame(d.frames[t].id);
}

function moveBy(arg, dir) {
  const id = targetId(arg);
  const i = frameIndex(id), to = i + dir;
  if (i < 0 || to < 0 || to >= frameCount()) return;
  if (doc().activeFrame !== id) setActiveFrame(id);
  moveFrame(id, to);
}

// ---------------------------------------------------------------- commands + menu
function registerCommands() {
  const many = () => frameCount() > 1;
  const idx = () => (doc() ? frameIndex(doc().activeFrame) : -1);
  const defs = [
    // create / delete
    { id: 'frame.add', label: 'New frame', icon: ICONS.plus, keywords: 'add append empty frame animation end',
      run: () => { pause(); addFrame({ afterId: doc().frames.at(-1).id }); }, menu: ['create', 10] },
    { id: 'frame.insertEmpty', label: 'Insert empty frame', icon: I.insert, keywords: 'add new blank frame after current',
      run: (arg) => { pause(); addFrame({ afterId: targetId(arg) }); }, menu: ['create', 20] },
    { id: 'frame.duplicate', label: 'Duplicate frame', icon: ICONS.copy, shortcut: 'Alt+N', keywords: 'copy clone frame',
      run: (arg) => { pause(); duplicateFrame(targetId(arg)); }, menu: ['create', 30] },
    { id: 'frame.copyToEnd', label: 'Copy frame to end', icon: I.toEnd, keywords: 'duplicate append loop last',
      run: (arg) => { pause(); copyFrameToEnd(targetId(arg)); }, menu: ['create', 40] },
    { id: 'frame.delete', label: 'Delete frame', icon: ICONS.trash, keywords: 'remove frame', enabled: many,
      run: (arg) => { pause(); deleteFrame(targetId(arg)); }, menu: ['create', 50] },
    // playback / navigation
    { id: 'frame.play', label: 'Play animation', icon: ICONS.play, shortcut: 'Enter', keywords: 'pause playback preview animate',
      enabled: () => many() || state.playback.playing, checked: () => !!state.playback.playing,
      run: () => setPlaying(!state.playback.playing), menu: ['play', 10] },
    { id: 'frame.toggleLoop', label: 'Loop playback', icon: I.loop, keywords: 'repeat ping playback',
      checked: () => !!state.playback.loop,
      run: () => { state.playback.loop = !state.playback.loop; setPlaying(state.playback.playing); }, menu: ['play', 20] },
    { id: 'frame.first', label: 'First frame', icon: I.first, shortcut: 'Home', keywords: 'go start rewind', enabled: many,
      run: () => goTo('first'), menu: ['play', 30] },
    { id: 'frame.prev', label: 'Previous frame', icon: I.prev, shortcut: ',', keywords: 'go back step', enabled: many,
      run: () => goTo('prev'), menu: ['play', 40] },
    { id: 'frame.next', label: 'Next frame', icon: I.next, shortcut: '.', keywords: 'go forward step', enabled: many,
      run: () => goTo('next'), menu: ['play', 50] },
    { id: 'frame.last', label: 'Last frame', icon: I.last, shortcut: 'End', keywords: 'go end', enabled: many,
      run: () => goTo('last'), menu: ['play', 60] },
    // arrange
    { id: 'frame.moveLeft', label: 'Move frame left', icon: I.left, keywords: 'reorder earlier', enabled: () => idx() > 0,
      run: (arg) => moveBy(arg, -1), menu: ['arrange', 10] },
    { id: 'frame.moveRight', label: 'Move frame right', icon: I.right, keywords: 'reorder later', enabled: () => idx() >= 0 && idx() < frameCount() - 1,
      run: (arg) => moveBy(arg, 1), menu: ['arrange', 20] },
    { id: 'frame.reverse', label: 'Reverse frames', icon: ICONS.swap, keywords: 'reverse order backwards flip timeline', enabled: many,
      run: () => { pause(); reverseFrames(); }, menu: ['arrange', 30] },
    // properties / view
    { id: 'frame.setDuration', label: 'Frame duration…', icon: I.clock, keywords: 'timing delay ms fps speed frame rate',
      run: (arg) => durationDialog(targetId(arg)), menu: ['props', 10] },
    { id: 'frame.onion', label: 'Onion skin', icon: I.onion, keywords: 'ghost previous next frames overlay',
      checked: () => !!state.view.onion?.enabled,
      run: () => setView({ onion: { enabled: !state.view.onion.enabled } }), menu: ['props', 20] },
    { id: 'frame.onionSettings', label: 'Onion skin settings…', icon: I.onion, keywords: 'ghost opacity before after',
      run: () => { ui.onionCaret.scrollIntoView({ block: 'nearest', inline: 'nearest' }); requestAnimationFrame(() => openOnionPopover()); },
      menu: ['props', 30] },
    { id: 'frame.toggleTimeline', label: 'Show frame strip', icon: I.film, keywords: 'timeline collapse expand hide frames',
      checked: () => !collapsed, run: () => toggleCollapsed(), menu: ['props', 40] },
  ];
  for (const { menu, ...def } of defs) {
    registerCommand(def);
    if (menu) addMenuItem('frame', { command: def.id, group: menu[0], order: menu[1] });
  }
}
