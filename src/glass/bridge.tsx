// Glass bridge — puts the Liquid Glass kit (src/vendor/liquid-glass, MIT, github.com/bilalgursen/liquid-glass)
// onto Gridloom's vanilla DOM UI.
//
// The studio's modules build plain DOM. The kit's universal primitive, <GlassLayer>, turns ANY
// positioned element into liquid glass (that is how GlassButton / GlassCard are made), so a single
// React root portals one GlassLayer into every element that matches a rule below. Segmented
// controls (`.seg`) and the tool column get the kit's travelling lens (<GlassLens>, the lens of
// GlassTabs) on the same contract GlassTabs uses. Controls that the kit draws itself (Switch,
// RangeSlider) replace the native <input>s in place, kept in sync both ways, so module code that
// reads/writes `input.checked` / `input.value` keeps working. Toasts use the kit's GlassToaster.
// Glass that floats over the canvas re-reads what lies behind it after each repaint.
//
// Families (see RULES):
//   cards     #menubar #optionsbar #toolbar #timeline #statusbar, each sidebar panel, the zoom pill
//             -> GlassCard's frosted clear glass (reads only #app, chrome excluded, mirror 0)
//   surfaces  dialogs, menus, context menus, command palette, popovers, the phone drawer
//             -> GlassDialog / GlassPopup's surface glass (page dimmed by CSS, see base.css)
//   chips     .btn (tinted from its CSS background; .btn-primary = accent), .icon-btn (a droplet that
//             only exists while the button has a fill: hover / pressed / on)
//   lenses    .seg, [data-glass-lens] (the toolbar) -> GlassLens (role radio + aria-checked,
//             a [data-glass-highlight] inside the selected option, data-glass-moving/-traveling hooks)
//   controls  input.switch -> Switch, input[type=range] -> RangeSlider (accent, page theme)
// Repeated items (palette swatches, layer rows, frame cards, menu items, list rows) never get glass:
// only their container does.
import { useSyncExternalStore, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { GlassLayer, GlassStyles, type GlassLayerProps, type GlassOptics } from '../vendor/liquid-glass/glass-layer'
import { GlassLens } from '../vendor/liquid-glass/glass-lens'
import { GlassToaster, toast as kitToast } from '../vendor/liquid-glass/glass-toast'
import { Switch } from '../vendor/liquid-glass/controls/Switch'
import { RangeSlider } from '../vendor/liquid-glass/controls/RangeSlider'
// @ts-ignore — the studio core is plain JS
import { state, bus } from '../core/index.js'

// ---------------------------------------------------------------- optics presets (kit values)
// GlassCard's glass: a frosted card whose rim pulls the page in (glass-card.tsx).
const CARD_OPTICS: GlassOptics = {
  bendMode: 'radial', borderColor: '#000000', borderAlpha: 0, borderWidth: 0.95, outlineColor: '#000000', outlineAlpha: 0,
  outlineWidth: 0.1, frostMix: 1, frostEdge: 1, saturation: 1.5, refraction: 1, bendDepth: 0.7, bendCurve: 12,
  dispersion: 0, magnify: 0, light: 0, cursorLight: false, shadow: 0,
  dark: { tintColor: '#282828', tint: 0.62, borderColor: '#ffffff', borderAlpha: 0.45, outlineColor: '#000000', outlineAlpha: 0.17 },
}
// The surface glass of dialogs, toasts and popups (glass-dialog.tsx / glass-toast.tsx / glass-popup.tsx).
// Dark glass: GlassDialog's black is lifted a little towards the cards' graphite so a dialog and the
// panels behind it read as one material.
const SURFACE_OPTICS: GlassOptics = {
  bendMode: 'radial', borderColor: '#000000', borderAlpha: 0.08, borderWidth: 0.3, frostMix: 0.89, frostEdge: 1.15,
  saturation: 1.5, refraction: 1, bendDepth: 0.7, bendCurve: 12, dispersion: 0, magnify: 0, light: 0, cursorLight: false,
  shadow: 0, dark: { tintColor: '#121214', borderColor: '#ffffff', borderAlpha: 0.32 },
}
// Small controls that sit on glass cards: tinted glass (their own CSS background), lit and shaded by the
// kit, no picture of the page needed, no cursor light (keeps pointer moves over the canvas cheap).
const CHIP_OPTICS: GlassOptics = { cursorLight: false, shadow: 0.55 }

/** `item`: a small control; never glass inside a container of repeated items (NO_GLASS_INSIDE). */
type Rule = { sel: string; props: (el: HTMLElement) => GlassLayerProps | null; item?: boolean }

// Chrome glass reads only #app (the artwork and its backdrop), never the whole page: a picture
// of the page is the most expensive thing glass does. Rims mirror nothing (mirror: 0) for the same reason.
// The tint is a little heavier than GlassDialog's 0.6 / GlassCard's 0.85·0.62: here the glass lies over
// saturated pixel art, and labels on it must stay at 4.5:1 (see tools: contrast audit in the report).
const surfaceProps = (tint = 0.74, blur = 14, darkTint = 0.7): GlassLayerProps => ({
  material: 'clear', tint, blur, swell: false, pull: false, backdrop: '#app',
  optics: { ...SURFACE_OPTICS, mirror: 0, dark: { ...SURFACE_OPTICS.dark, tint: darkTint } },
})
const CHROME = '#menubar, #optionsbar, #toolbar, #timeline, #statusbar, #sidebar, .vp-zoom'
const cardProps = (tint = 0.8, blur = 8, darkTint = 0.8): GlassLayerProps => ({
  material: 'clear', tint, blur, swell: false, pull: false, backdrop: '#app', except: CHROME,
  optics: { ...CARD_OPTICS, mirror: 0, dark: { ...CARD_OPTICS.dark, tint: darkTint } },
})
const chipProps = (): GlassLayerProps => ({ material: 'tinted', swell: true, pull: false, optics: CHIP_OPTICS })

/**
 * Containers of many small, repeated items: nothing inside them gets its own glass (their
 * container's glass is enough, and hundreds of tiny glass layers would cost every frame).
 */
const NO_GLASS_INSIDE = '.pp-grid, .pp-lib-item, .lp-rows, .tl-list, .tx-card-wrap, .cr-mat-table, .cr-unused-list, .mb-sc-list, .cpal-list, .menu, .mb-drawer-body, .fl-chips, .fl-cc-grid, .pj-cards, .cp-recent, .cp-ramp'

/** Which elements become glass, and how. First matching rule wins. Add `data-no-glass` to opt out. */
export const RULES: Rule[] = [
  // floating chrome over the canvas: frosted cards
  { sel: '#menubar, #optionsbar, #toolbar, #timeline, #statusbar', props: () => cardProps() },
  { sel: '#sidebar > .panel', props: () => cardProps() },
  { sel: '.vp-zoom, .vp-zoompill, [data-glass="card"]', props: () => cardProps(0.78, 7) },
  // surfaces that open over the page
  { sel: '.dlg', props: (el) => (el.classList.contains('fx-dlg') ? surfaceProps(0.86, 14, 0.84) : surfaceProps(0.84, 16, 0.82)) },
  { sel: '.menu, .mb-dropdown, .cpal, .tl-pop, .mb-drawer, [data-glass="surface"]', props: () => surfaceProps(0.88, 16, 0.84) },
  // buttons: tinted glass painted in their CSS background (primary = accent, danger = red)
  { sel: '.btn', item: true, props: () => ({ material: 'tinted', swell: true, pull: false, optics: { cursorLight: false, shadow: 0.6 } }) },
  // icon buttons: a droplet that appears with the button's fill (hover, pressed, on)
  { sel: '.icon-btn, [data-glass="chip"]', item: true, props: chipProps },
]

// ---------------------------------------------------------------- the portal registry
type Entry = { id: number; host: HTMLElement; props: GlassLayerProps }
type LensEntry = { id: number; root: HTMLElement; value: number; sel: HTMLElement | null }
type Snap = { hosts: Entry[]; lenses: LensEntry[] }
const entries = new Map<HTMLElement, Entry>()
const lensEntries = new Map<HTMLElement, LensEntry>()
const canvasHost = new WeakMap<HTMLCanvasElement, HTMLElement>()
let nextId = 1
let snapshot: Snap = { hosts: [], lenses: [] }
const subs = new Set<() => void>()
let emitQueued = false
function emit() {
  if (emitQueued) return
  emitQueued = true
  queueMicrotask(() => {
    emitQueued = false
    snapshot = { hosts: [...entries.values()], lenses: [...lensEntries.values()].map((e) => ({ ...e })) }
    for (const s of subs) s()
  })
}
let enabled = true

/** Turn `el` into liquid glass. Props are GlassLayer's (material, tint, blur, swell, optics...). */
export function glassify(el: HTMLElement, props: GlassLayerProps = {}) {
  if (!enabled || !el || entries.has(el)) return
  el.setAttribute('data-glass-host', '')
  entries.set(el, { id: nextId++, host: el, props })
  emit()
}
/** Remove the glass from `el` (it keeps its CSS look). */
export function unglassify(el: HTMLElement) {
  const e = entries.get(el)
  if (!e) return
  // React removes its canvas from the host: make sure it is still there to be removed.
  const orphan = canvasOf.get(el)
  if (orphan && orphan.parentNode !== el) el.appendChild(orphan)
  entries.delete(el)
  el.removeAttribute('data-glass-host')
  emit()
}
// The canvas each host's GlassLayer / each lens root's GlassLens put into it.
const canvasOf = new WeakMap<HTMLElement, HTMLCanvasElement>()
const lensCanvasOf = new WeakMap<HTMLElement, HTMLCanvasElement>()

/** Remember the canvas a component put into `host` so the observer can put it back if a module
 *  rewrites the host's children (textContent = ..., replaceChildren()). */
function adoptCanvas(host: HTMLElement, map: WeakMap<HTMLElement, HTMLCanvasElement>, kind: string, test: (c: HTMLCanvasElement) => boolean) {
  const c = [...host.children].reverse().find((n): n is HTMLCanvasElement => n instanceof HTMLCanvasElement && !n.dataset.glassCanvas && test(n))
  if (c) { c.dataset.glassCanvas = kind; canvasHost.set(c, host); map.set(host, c) }
}

function HostGlass({ entry }: { entry: Entry }) {
  useEffect(() => { adoptCanvas(entry.host, canvasOf, 'layer', (c) => c.style.zIndex === '-1') }, [entry])
  return <GlassLayer {...entry.props} />
}

function LensGlass({ entry }: { entry: LensEntry }) {
  useEffect(() => {
    const root = entry.root
    adoptCanvas(root, lensCanvasOf, 'lens', (c) => c.style.zIndex === '30')
    // The lens's canvas goes first in the container, as GlassLens asks (a portal appends it).
    const c = lensCanvasOf.get(root)
    if (c && root.firstChild !== c) root.insertBefore(c, root.firstChild)
  }, [entry.root])
  return <GlassLens value={entry.value} />
}

function Root() {
  const snap = useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, () => snapshot)
  return (
    <>
      <GlassStyles />
      {snap.hosts.map((e) => createPortal(<HostGlass entry={e} />, e.host, 'g' + e.id))}
      {snap.lenses.map((e) => createPortal(<LensGlass entry={e} />, e.root, 'l' + e.id))}
    </>
  )
}

// ---------------------------------------------------------------- travelling lens (GlassLens contract)
// A segmented control or the tool column: options carry role="radio"; the selected one (the module
// marks it with .on / .active / aria-checked) gets the flat highlight `[data-glass-highlight]`, and
// the lens travels to it whenever the module moves the selection. The module's logic is untouched:
// the bridge only follows its classes.
const LENS_SEL = '.seg, [data-glass-lens]'
const OPTION_SEL = '[role="radio"], [role="tab"], .seg-btn'
function optionsOf(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(OPTION_SEL)].filter((o) => o.closest(LENS_SEL) === root)
}
function selectedOf(opts: HTMLElement[]) {
  return opts.find((o) => o.matches('.on, .active')) || opts.find((o) => o.matches('[aria-checked="true"], [aria-selected="true"]')) || null
}
function addLens(root: HTMLElement) {
  if (!enabled || lensEntries.has(root) || root.closest('[data-no-glass]')) return
  if (!root.getAttribute('role') && root.classList.contains('seg')) root.setAttribute('role', 'radiogroup')
  root.classList.add('gl-lens')
  lensEntries.set(root, { id: nextId++, root, value: 0, sel: null })
  syncLens(root)
  emit()
}
function syncLens(root: HTMLElement) {
  const e = lensEntries.get(root)
  if (!e) return
  const opts = optionsOf(root)
  for (const o of opts) {
    if (!o.getAttribute('role')) o.setAttribute('role', 'radio')
  }
  const sel = selectedOf(opts)
  for (const o of opts) {
    if (o.getAttribute('role') !== 'radio') continue
    const want = o === sel ? 'true' : 'false'
    if (o.getAttribute('aria-checked') !== want) o.setAttribute('aria-checked', want)
  }
  for (const hl of root.querySelectorAll<HTMLElement>('[data-glass-highlight]')) if (hl.parentElement !== sel) hl.remove()
  if (sel && !sel.querySelector(':scope > [data-glass-highlight]')) {
    const hl = document.createElement('span')
    hl.className = 'gl-hl'
    hl.setAttribute('data-glass-highlight', '')
    hl.setAttribute('aria-hidden', 'true')
    sel.prepend(hl)
  }
  if (sel !== e.sel) {
    // A new selection: the lens slides there (GlassLens reads the highlight's new place).
    e.sel = sel
    e.value++
    emit()
  }
}
function removeLens(root: HTMLElement) {
  if (!lensEntries.delete(root)) return
  const c = lensCanvasOf.get(root)
  if (c && c.parentNode !== root) root.appendChild(c)
  root.classList.remove('gl-lens')
  for (const hl of root.querySelectorAll('[data-glass-highlight]')) hl.remove()
  emit()
}

// ---------------------------------------------------------------- scanning + self-healing
function ruleFor(el: HTMLElement): Rule | null {
  if (el.closest('[data-no-glass]')) return null
  for (const r of RULES) if (el.matches(r.sel)) {
    // repeated items: container glass only
    if (r.item && el.parentElement?.closest(NO_GLASS_INSIDE)) return null
    return r
  }
  return null
}
const ALL_SEL = () => RULES.map((r) => r.sel).join(',')
function scan(root: Element) {
  if (!(root instanceof HTMLElement)) return
  const sel = ALL_SEL()
  const found: HTMLElement[] = root.matches(sel) ? [root] : []
  found.push(...root.querySelectorAll<HTMLElement>(sel))
  for (const el of found) {
    if (entries.has(el)) continue
    const r = ruleFor(el)
    const p = r?.props(el)
    if (p) glassify(el, p)
  }
  const lensRoots: HTMLElement[] = root.matches(LENS_SEL) ? [root] : []
  lensRoots.push(...root.querySelectorAll<HTMLElement>(LENS_SEL))
  for (const l of lensRoots) addLens(l)
  // options added to an existing lens root
  const owner = root.closest<HTMLElement>(LENS_SEL)
  if (owner && lensEntries.has(owner)) lensDirty.add(owner)
  upgradeControls(root)
}
let sweepQueued = false
function sweepDetached() {
  if (sweepQueued) return
  sweepQueued = true
  requestAnimationFrame(() => {
    sweepQueued = false
    for (const el of [...entries.keys()]) if (!el.isConnected) unglassify(el)
    for (const el of [...lensEntries.keys()]) if (!el.isConnected) removeLens(el)
    for (const [input, ctl] of [...controls]) {
      if (!input.isConnected && !ctl.wrap.isConnected) { ctl.root.unmount(); controls.delete(input) }
      else reattach(input, ctl)
    }
  })
}
const lensDirty = new Set<HTMLElement>()
function observe() {
  const mo = new MutationObserver((recs) => {
    let removed = false
    for (const r of recs) {
      for (const n of r.removedNodes) {
        if (n instanceof HTMLCanvasElement && n.dataset.glassCanvas) {
          const host = canvasHost.get(n)
          // A module rewrote the host's children: put the glass back.
          if (host && host.isConnected && !n.parentNode) {
            if (n.dataset.glassCanvas === 'lens' && lensEntries.has(host)) host.insertBefore(n, host.firstChild)
            else if (n.dataset.glassCanvas === 'layer' && entries.has(host)) host.appendChild(n)
          }
        } else removed = true
      }
      for (const n of r.addedNodes) if (n instanceof HTMLElement && !(n instanceof HTMLCanvasElement)) scan(n)
      const t = r.target instanceof HTMLElement ? r.target : null
      if (!t) continue
      // the selection of a lens group moved (class / aria change), or its options were rebuilt
      const owner = t.closest<HTMLElement>(LENS_SEL)
      if (owner && lensEntries.has(owner) && !(r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every((n) => n instanceof HTMLElement && n.hasAttribute('data-glass-highlight')))) lensDirty.add(owner)
      if (r.type === 'attributes' && r.attributeName === 'class') {
        if (entries.has(t)) {
          // class changes can switch a button between plain and primary, or take it out of a rule
          const p = ruleFor(t)?.props(t)
          const cur = entries.get(t)!
          if (!p) unglassify(t)
          else if (p.material !== cur.props.material || p.tint !== cur.props.tint) { entries.set(t, { ...cur, props: p }); emit() }
        } else scan(t)
      }
    }
    for (const root of lensDirty) if (root.isConnected) syncLens(root)
    lensDirty.clear()
    if (removed) sweepDetached()
  })
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-checked', 'aria-selected'] })
}

// ---------------------------------------------------------------- kit controls in place of inputs
type Ctl = { wrap: HTMLElement; root: Root; render: () => void }
const controls = new Map<HTMLInputElement, Ctl>()

/** The page's resolved theme (the menubar's data-theme, else the OS): the kit's controls follow it. */
function pageTheme(): 'light' | 'dark' {
  const t = document.documentElement.dataset.theme
  if (t === 'light' || t === 'dark') return t
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
/** The accent as a hex/rgb() string (the kit's controls take no CSS variables). */
function accentColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff5b37'
}

/** Intercept programmatic writes to input.checked / input.value so the kit control follows. */
function watchProp(input: HTMLInputElement, prop: 'checked' | 'value', onSet: () => void) {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, prop)!
  Object.defineProperty(input, prop, {
    configurable: true,
    get() { return proto.get!.call(this) },
    set(v) { proto.set!.call(this, v); onSet() },
  })
}
function useCtlRender(input: HTMLInputElement) {
  const [, force] = useState(0)
  useEffect(() => {
    const ctl = controls.get(input)
    if (ctl) ctl.render = () => force((n) => n + 1)
  }, [input])
}

function KitSwitch({ input }: { input: HTMLInputElement }) {
  useCtlRender(input)
  return (
    <Switch
      size="sm" label="" checked={input.checked} disabled={input.disabled} color={accentColor()}
      onChange={(v: boolean) => {
        if (input.checked === v) return
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.set!.call(input, v)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }}
    />
  )
}

function KitRange({ input }: { input: HTMLInputElement }) {
  useCtlRender(input)
  const min = Number(input.min || 0), max = Number(input.max || 100), step = Number(input.step || 1) || 1
  return (
    <RangeSlider
      size="sm" label="" showValue={false}
      min={min} max={max} step={step} value={Number(input.value)} color={accentColor()}
      onChange={(v: number) => {
        if (Number(input.value) === v) return
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(v))
        input.dispatchEvent(new Event('input', { bubbles: true }))
        clearTimeout((input as any).__glassChange)
        ;(input as any).__glassChange = setTimeout(() => input.dispatchEvent(new Event('change', { bubbles: true })), 160)
      }}
    />
  )
}

/** A module re-laid out its row with the same <input> (replaceChildren(label, input, ...)): the kit's
 *  control goes back beside it, or the input would stay hidden with nothing in its place. */
function reattach(input: HTMLInputElement, ctl: Ctl) {
  if (input.isConnected && ctl.wrap.previousElementSibling !== input) input.after(ctl.wrap)
}
function upgrade(input: HTMLInputElement, kind: 'switch' | 'range') {
  const known = controls.get(input)
  if (known) return reattach(input, known)
  // never the kit's own hidden inputs (UI SDK puts one inside every Switch / Slider)
  if (input.closest('[data-no-glass], .gl-range, .gl-switch, #glass-root')) return
  const wrap = document.createElement('span')
  wrap.className = kind === 'switch' ? 'gl-switch' : 'gl-range'
  // the kit's controls take their theme from the nearest [data-theme]: the page's resolved theme
  // (the menubar removes data-theme from <html> to follow the OS, which they would read as light)
  wrap.dataset.theme = pageTheme()
  if (kind === 'range') {
    // keep the size the module gave the range: flexible in a flex row, else its width
    const cs = getComputedStyle(input)
    const inFlex = /flex/.test(getComputedStyle(input.parentElement || document.body).display)
    if (input.style.width && input.style.width !== 'auto') wrap.style.width = input.style.width
    else if (inFlex && parseFloat(cs.flexGrow) > 0) { wrap.style.flex = `${cs.flexGrow} ${cs.flexShrink} ${cs.flexBasis === 'auto' ? '0px' : cs.flexBasis}`; wrap.style.minWidth = cs.minWidth !== '0px' && cs.minWidth !== 'auto' ? cs.minWidth : '60px' }
    else if (cs.width.endsWith('%')) wrap.style.width = cs.width
    else if (input.offsetWidth) wrap.style.width = input.offsetWidth + 'px'
    else if (cs.width && cs.width !== 'auto') wrap.style.width = cs.width
  }
  input.after(wrap)
  input.classList.add('gl-native')
  const root = createRoot(wrap)
  const ctl: Ctl = { wrap, root, render: () => {} }
  controls.set(input, ctl)
  const rerender = () => queueMicrotask(() => ctl.render())
  watchProp(input, kind === 'switch' ? 'checked' : 'value', rerender)
  new MutationObserver(rerender).observe(input, { attributes: true, attributeFilter: ['min', 'max', 'step', 'disabled', 'value'] })
  root.render(kind === 'switch' ? <KitSwitch input={input} /> : <KitRange input={input} />)
}
function upgradeControls(root: HTMLElement) {
  const sw = root.matches('input.switch') ? [root as HTMLInputElement] : [...root.querySelectorAll<HTMLInputElement>('input.switch')]
  for (const i of sw) upgrade(i, 'switch')
  const rg = root.matches('input[type=range]') ? [root as HTMLInputElement] : [...root.querySelectorAll<HTMLInputElement>('input[type=range]')]
  for (const i of rg) upgrade(i, 'range')
}
/** Theme switches: every kit control takes the new theme (and the accent, if it changed). */
function rethemeControls() {
  const t = pageTheme()
  for (const ctl of controls.values()) {
    if (ctl.wrap.dataset.theme !== t) ctl.wrap.dataset.theme = t
    ctl.render()
  }
}

// ---------------------------------------------------------------- canvas backdrop refresh
// Clear glass keeps a picture of what lies behind it. When the artwork changes (paint, undo, frame,
// pan, zoom), the glass that lies over the ARTWORK must read it again. The kit re-reads glass that a
// scrolled box overlaps, so we scroll an invisible probe box laid exactly over the artwork's on-screen
// rect (united with where it was last time): glass away from the art is never re-read, and when the
// art sits in the free middle of the stage nothing is re-read at all. Picture-taking is the costly
// part of glass, so it is also skipped while the animation plays and coalesced while you work.
let probe: HTMLDivElement | null = null
let lastRect: { x: number; y: number; w: number; h: number } | null = null
let refreshOn = true
let leadAt = 0, trailing = 0
export function setBackdropRefresh(on: boolean) { refreshOn = on }

function artRect() {
  const d = state.doc, v = state.view
  if (!d) return null
  const w = d.width * v.zoom, h = d.height * v.zoom
  return v.tilePreview ? { x: v.panX - w, y: v.panY - h, w: w * 3, h: h * 3 } : { x: v.panX, y: v.panY, w, h }
}
function poke() {
  const stage = document.getElementById('stage')
  if (!stage || !refreshOn) return
  const r = artRect()
  if (!r) return
  const u = lastRect
    ? { x: Math.min(r.x, lastRect.x), y: Math.min(r.y, lastRect.y), w: 0, h: 0 }
    : { ...r }
  if (lastRect) {
    u.w = Math.max(r.x + r.w, lastRect.x + lastRect.w) - u.x
    u.h = Math.max(r.y + r.h, lastRect.y + lastRect.h) - u.y
  }
  lastRect = r
  if (!probe) {
    probe = document.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'position:absolute;pointer-events:none;visibility:hidden;z-index:-1'
    stage.append(probe)
  }
  const sw = stage.clientWidth, sh = stage.clientHeight
  const x0 = Math.max(-50, u.x - 2), y0 = Math.max(-50, u.y - 2)
  const x1 = Math.min(sw + 50, u.x + u.w + 2), y1 = Math.min(sh + 50, u.y + u.h + 2)
  if (x1 <= x0 || y1 <= y0) return
  Object.assign(probe.style, { left: x0 + 'px', top: y0 + 'px', width: x1 - x0 + 'px', height: y1 - y0 + 'px' })
  probe.dispatchEvent(new Event('scroll'))
}
/** Ask the glass over the artwork to re-read it. `lead`: also fire right away (pan/zoom feel live). */
export function refreshBackdrop(wait = 320, lead = false) {
  if (!refreshOn || state.playback?.playing) return
  const now = performance.now()
  clearTimeout(trailing)
  if (lead && now - leadAt > wait) { leadAt = now; poke() }
  trailing = window.setTimeout(poke, wait)
}

// ---------------------------------------------------------------- toasts
export function glassToast(message: string, { type = 'info', duration = 2600 }: { type?: string; duration?: number } = {}) {
  const t = kitToast as any
  const fn = type === 'success' ? t.success : type === 'error' ? t.error : type === 'warn' ? t.warning : t
  return fn(message, { duration })
}

// ---------------------------------------------------------------- start
let started = false
export function initGlass({ onRender }: { onRender?: (cb: () => void) => void } = {}) {
  if (started) return
  started = true
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl) { enabled = false; document.documentElement.dataset.glass = 'off'; return }
  document.documentElement.dataset.glass = 'on'
  const mount = document.createElement('div')
  mount.id = 'glass-root'
  document.body.append(mount)
  createRoot(mount).render(
    <>
      <Root />
      <GlassToaster side="bottom" align="center" offset={56} />
    </>,
  )
  observe()
  scan(document.body)
  ;(window as any).__glass = { entries, lensEntries, controls, rethemeControls, refreshBackdrop, setBackdropRefresh }
  new MutationObserver(rethemeControls).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', rethemeControls)
  // the artwork under the chrome changed: paint, undo, frame switch (coalesced, after you pause)
  void onRender
  for (const ev of ['pixels:changed', 'doc:changed', 'doc:new', 'frame:active']) bus.on(ev, () => refreshBackdrop(420))
  // pan / zoom move the art under the glass: re-read while moving (at most ~4/s) and when it stops
  bus.on('view:changed', (p: Record<string, unknown> | undefined) => {
    if (p && ('zoom' in p || 'panX' in p || 'panY' in p || 'tilePreview' in p)) refreshBackdrop(260, true)
  })
  // the animation stopped: one fresh picture of the frame it stopped on
  bus.on('playback:changed', (p: { playing?: boolean } | undefined) => { if (p && !p.playing) refreshBackdrop(120) })
  // ...or the stage itself was resized (window, panels shown/hidden)
  const stage = document.getElementById('stage')
  if (stage) new ResizeObserver(() => refreshBackdrop(260)).observe(stage)
}
