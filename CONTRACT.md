# Gridloom Studio — module contract

A browser pixel-art / grid-design studio. Vanilla JS ES modules, no framework, no runtime deps.
Everything is bundled by `node build.mjs` into ONE self-contained `dist/index.html`.

## Golden rules for module authors
1. **Only edit the files you own** (listed in your brief). Never edit `src/core/*`, `styles/base.css`,
   `build.mjs`, `src/template.html` or another agent's files. If you need something from core that is missing,
   implement a private helper inside your own module and mention it in your final report.
2. Your module file exports `init()`. It's called once at startup (after the default 32×32 doc exists, before
   `'app:ready'`). Build UI that lists registries (tools/commands/menus) on `bus.on('app:ready')`.
3. Import everything from `../core/index.js` (relative to your file).
4. **Never cache** `state.doc`, layer objects, frame objects or cel arrays across events — undo/redo and
   loading replace them. Re-read `state.doc` every time.
5. Re-render your UI on the events that matter to you; at minimum `doc:new` and `doc:changed` (undo of a
   structural change emits only `doc:changed` + `pixels:changed`).
6. CSS: put your styles in your own `styles/<name>.css`, prefix every class with your module prefix
   (given in your brief). Use the design tokens from `styles/base.css` (`--surface`, `--ink`, `--accent`, ...).
   Reuse shared classes: `.btn .btn-primary .btn-sm .icon-btn .input .select .range .seg .switch .field .swatch .kbd .menu .menu-item`.
   Light + dark must both work (tokens handle it). Min text size 11px. Touch targets ≥ 28px.
7. Never put user/file data into innerHTML. Use `h()` / textContent. `html:` attr only for hard-coded SVG icons.
8. No `alert/confirm/prompt` (blocked in the host frame) → use `confirmDialog`, `promptDialog`, `openDialog`, `toast`.
   No direct downloads → use `saveFile(filename, data)` (allowed extensions: png gif jpg webp svg json txt csv md html zip pdf).
9. Keyboard shortcuts: declare them on commands/tools (`shortcut:`); the shortcuts module dispatches them.
   Don't add your own global keydown listeners for those. (Tool-local keys → tool `onKey`.)
10. Keep it working at 360px wide (mobile) and with touch (pointer events).

## Layout / mount points (src/template.html)
```
#menubar      top bar (menubar module)            #optionsbar  tool options strip (optionsbar module)
#toolbar      left tool column (toolbar module)    #stage       canvas area (viewport module)
#sidebar      right column with panels:            #timeline    frames strip under the stage (timeline module)
  #panel-preview  #panel-color  #panel-palette  #panel-layers   (each: .panel-head h2, .panel-actions, .panel-body)
#statusbar    bottom strip (viewport module)       #modal-root  dialogs go here (openDialog does this)
```
Below 860px the sidebar is a drawer toggled by `document.body.classList.toggle('sidebar-open')`.

## Core API (`src/core/index.js` re-exports all of these)

### Colors (`color.js`)
Packed color = uint32 `(a<<24)|(b<<16)|(g<<8)|r` (ImageData little-endian). `0` = transparent.
`rgba(r,g,b,a=255)`, `unpack(c)->{r,g,b,a}`, `hexToPacked('#rrggbb[aa]')` (null if invalid), `packedToHex(c)`,
`packedToCss(c)`, `rgbToHsv/hsvToRgb`, `rgbToHsl/hslToRgb`, `colorDistance(a,b)`, `nearestIndex(c, palette)`,
`luminance(c)`, `blendPixel(dst, src, opacity=1, mode='normal')`, `lerpColor(a,b,t)`, `alphaOf`, `withAlpha`,
`BLEND_MODES`.

### Document model (`model.js`, `doc.js`)
```
doc = { name, width, height,
  layers: [{ id, name, visible, locked, opacity 0..1, blend }],   // index 0 = BOTTOM layer
  frames: [{ id, duration /*ms*/ }],
  cels: { 'layerId:frameId': Uint32Array(width*height) },          // missing = empty
  palette: [packed...], activeLayer, activeFrame,
  meta: { free-form JSON; namespace your keys, e.g. meta.craft = {...} } }
```
Accessors: `activeLayer()`, `activeFrame()`, `getLayer(id)`, `getFrame(id)`, `layerIndex(id)`, `frameIndex(id)`,
`getCel(layerId?, frameId?)` (creates empty if missing; defaults to active), `activeCel()`, `activeCelKey()`,
`celKey(l,f)`, `getCelIfExists(doc,l,f)`, `getPixel(x,y,layerId?,frameId?)`.
Whole doc: `createDoc({width,height,name,background,palette})`, `setDoc(doc)` (clears history),
`renameDoc(name)`, `cloneDoc`, `serializeDoc(doc)->JSON-safe`, `deserializeDoc(obj)->doc`, `uid(prefix)`.
Structural ops (undoable, emit events): `addLayer({name, aboveId, select})`, `deleteLayer(id)`, `duplicateLayer(id)`,
`moveLayer(id, toIndex)`, `mergeDown(id)`, `flattenLayers()`, `setLayerProps(id, {name,visible,locked,opacity,blend}, {record=true})`,
`setActiveLayer(id)`, `addFrame({afterId, duplicate, select})`, `duplicateFrame(id)`, `deleteFrame(id)`, `moveFrame(id,toIndex)`,
`setFrameDuration(id,ms)`, `setAllFrameDurations(ms)`, `setActiveFrame(id)`, `resizeCanvas(w,h,anchor)` (anchor 'tl','t','tr','l','c','r','bl','b','br'),
`resizeImage(w,h)` (nearest), `transformCel(src,sw,sh,nw,nh,map)`, `setPalette(colors,{record})`,
`editCels(label, scope, fn(cel, layer, frame))` — one undoable pixel edit over scope 'cel'|'layer'|'frame'|'all' (skips locked layers).
For a structural change not covered above: `history.structural(label, () => { mutate state.doc })`.

### History (`history.js`)
Pixel edits: `history.beginPixels(label, keys?)` → paint into cels → `history.endPixels()`.
`keys` = cel keys you'll touch (default: active cel); `history.addKeys(keys)` adds more mid-edit.
`history.revertPending()` restores the cels to their state at begin — use it for live previews (shape tools:
on every move call revertPending() then draw the shape again). `history.cancelPixels()` aborts.
`history.pixels(label, fn, keys?)` wraps one edit. Also `undo() redo() canUndo() canRedo() info() list() clear() isPending()`.
`endPixels` emits `pixels:changed` + requests a render. **While a stroke is in progress (between begin and end)
call `requestRender()` yourself after painting** so the viewport updates live.

### State (`state.js`) — read freely, change via setters
`state.tool, state.primary, state.secondary, state.recentColors, state.brush {size, shape:'square'|'circle'},
state.symmetry {x, y}, state.wrap, state.toolOptions, state.selection, state.view {zoom, panX, panY, showGrid,
majorEvery, showMajor, gridColor, cellStyle, tilePreview, checker, onion{enabled,before,after,opacity}, showSymmetryGuides},
state.playback {playing, loop}, state.hover {x,y}|null, state.dirty`
Setters: `setPrimary(c, {recent=true})` (pass recent:false during live picker drags), `setSecondary(c)`, `swapColors()`, `pushRecent(c)`, `setBrush({size,shape})`,
`setSymmetry({x,y})`, `setWrap(bool)`, `setView(patch)`, `setSelection(sel|null)`, `setHover(p)`, `setPlaying(bool)`,
`markDirty(bool)`, `selectionAllows(x,y)`.
Selection shape: `{ x, y, w, h, mask: Uint8Array(w*h) | null }` in doc cells (mask null = full rect; 1 = selected).
`view.cellStyle`: 'square' | 'rounded' | 'round' (dots) | 'bead' (ring with hole) | 'stitch' (cross-stitch X).

### Painting (`paint` namespace: `import { paint } from '../core/index.js'`)
`paint.canEditActive()` — false (+toast) if active layer locked/hidden; check on pointer-down.
`paint.stamp(cel, x, y, color, {size, shape, symmetry=true, mode:'replace'|'blend'|'erase', filter})` — brush
footprint + symmetry + wrap + selection mask. `paint.strokeLine(cel,x0,y0,x1,y1,color,opts)` stamps along a line.
`paint.setPixel(cel,x,y,color,mode)` (wrap+bounds+selection, no brush/symmetry), `paint.getPixel(cel,x,y)`,
`paint.linePoints(x0,y0,x1,y1)`, `paint.mirrorPoints(x,y)`, `paint.brushOffsets(size,shape)`, `paint.wrapXY`,
`paint.inBounds`, `paint.canPaint`. Note: 'blend' mode on overlapping stamps compounds alpha — tools that support
semi-transparent colors should dedupe points per stroke.

### Registry (`registry.js`)
**Tools**: `registerTool({ id, label, icon, shortcut, group, order, usesBrush, options, cursor, onDown, onMove, onUp,
onHover, onCancel, onActivate, onDeactivate, onKey, drawOverlay })`. Groups (toolbar order): 'select', 'draw', 'shape',
'fill', 'misc'. `setTool(id)`, `getTool(id?)`, `getToolOption(toolId,key)`, `setToolOption(toolId,key,value)`.
Option types: `range {min,max,step}`, `toggle`, `select {choices:[{value,label}]}`, `number`, `color`.
Tool pointer event `e` (built by the viewport):
```
{ x, y            // integer cell coords (may be outside the doc!)
  fx, fy          // float cell coords
  button          // 0 left/touch/pen, 2 right
  color           // state.primary for left button, state.secondary for right
  shift, alt, mod // modifier keys (mod = ctrl or meta)
  pressure, pointerType, first /*true on down*/, prev /*{x,y} previous cell or null*/, native /*PointerEvent*/ }
```
Viewport guarantees: onDown → onMove* → onUp for one pointer (captured); `onCancel()` when interrupted (Esc, tool
switch, second finger starts a pinch). It does NOT call history for you. Escape while a tool is mid-gesture calls onCancel.
`drawOverlay(g, vp)`: called each render after the image; `g` is a 2D context in SCREEN pixels (already DPR-scaled,
so 1 unit = 1 CSS px). `vp = { zoom, ox, oy, toScreen(cx,cy)->[sx,sy] /*top-left of cell*/, toCell(sx,sy)->[fx,fy],
width, height /*css px*/ }`.
**Commands**: `registerCommand({ id, label, run(arg), shortcut, enabled(), checked(), icon, keywords, hidden })`,
`runCommand(id, arg)`, `isEnabled(id)`, `isChecked(id)`, `commands` (Map).
**Menus**: `addMenuItem(menu, { command, group, order, submenu })`, menus: file edit select image layer frame view help.
`formatShortcut('Mod+Shift+Z')` → '⌘⇧Z' / 'Ctrl+Shift+Z'.
Command id convention: `<menu>.<verb>` e.g. `layer.add`, `image.flipH`, `view.zoomIn`, `file.exportPng`.

### UI helpers (`ui.js`)
`h(tag, attrs, ...children)`, `svgIcon(innerSvg, {size})`, `ICONS` (plus minus close trash copy eye eyeOff lock unlock
up down chevronDown chevronRight play pause undo redo download upload more grid merge swap settings),
`openDialog({title, content, buttons:[{label,primary,danger,onClick(dlg)->false keeps open}], width, onClose})` →
`{el, body, close}`, `confirmDialog(msg,{title,okLabel,danger})→Promise<bool>`, `promptDialog(title, value)→Promise<string|null>`,
`toast(msg,{type:'info'|'success'|'warn'|'error'})`, `contextMenu(x,y,items)`, `rangeField`, `segmented`,
`toggleField`, `numberField`, `selectField`, `isTyping(e)`.

### Rendering / compositing (`compose.js`, `bus.js`)
`requestRender()` — coalesced; viewport redraws on 'render'. `compositeFrame(frameId?, {includeHidden, layerFilter,
out, doc, background})→Uint32Array`, `toImageData(u32,w,h)`, `pixelsToCanvas(u32,w,h,scale)`, `frameToCanvas(frameId,scale)`,
`celToCanvas(layerId,frameId,scale)`, `drawThumb(canvasEl, u32, w, h)` (fit + checkerboard; for thumbnails).

### Files (`download.js`)
`saveFile(filename, Blob|string|ArrayBuffer)`, `canvasToBlob(canvas)`, `copyText(text)`, `copyImage(canvas)`,
`pickFile(accept)→Promise<File|null>`.

## Events (`bus.on(name, fn)` / `bus.emit`)
| event | payload | when |
|---|---|---|
| app:ready | – | after all modules init |
| doc:new | doc | a new document was loaded (setDoc) |
| doc:changed | {reason} | structure/props changed (layers, frames, size, palette via history, undo of those) |
| pixels:changed | {keys: string[] \| null} | cel pixels changed (null = possibly all) — fired at end of edits, undo/redo |
| layer:active / frame:active | id | active layer/frame switched |
| tool:changed | {id} | |
| tooloptions:changed | {toolId,key,value} | |
| brush:changed | partial | brush size/shape, symmetry, wrap |
| color:changed | {primary, secondary} | |
| recent:changed | – | recent colors list |
| palette:changed | palette | palette replaced (also listen to doc:changed for undo) |
| view:changed | patch | zoom/pan/grid/cellStyle/onion... |
| selection:changed | sel | |
| hover:changed | {x,y}\|null | cell under pointer |
| history:changed | info | |
| playback:changed | {playing, loop} | |
| dirty:changed | bool | |
| registry:changed | {kind,id} | tool/command/menu registered |
| render | – | (viewport draws) |
| command:ran | {id} | |
Modules may emit their own namespaced events (e.g. `viewport:fit`), documented in their report.

## Tool shortcut allocation (single keys — don't take others)
select: rect select M, lasso Q, magic wand W, move V · draw: pencil B, eraser E, spray A, dither brush N, shade brush U ·
shape: line L, rectangle R, ellipse O, polygon P · fill: bucket G, gradient F, eyedropper I · misc: text T, stamp K,
hand H, zoom Z. Global single keys: X swap colors, D default colors, [ ] brush size, , . prev/next frame,
Enter play/pause, ? shortcuts help, Space (hold) pan.

## Commands other modules rely on (who registers them)
- viewport: `view.zoomIn` (Mod+= / +), `view.zoomOut` (Mod+- / -), `view.fit` (Mod+0), `view.actual` (Mod+1),
  `view.toggleGrid` (Mod+'), `view.toggleTile`, `view.cellStyle` (arg = style), `view.toggleOnion`; exports `fitToScreen()`.
- menubar/shortcuts: `edit.undo` (Mod+Z), `edit.redo` (Mod+Shift+Z, Mod+Y), `app.commandPalette` (Mod+K), `help.shortcuts` (?).
- select: `select.all` (Mod+A), `select.none` (Mod+D), `select.invert` (Mod+Shift+I), `edit.copy` (Mod+C), `edit.cut` (Mod+X),
  `edit.paste` (Mod+V), `edit.delete` (Delete/Backspace), `image.flipH`, `image.flipV`, `image.rotateCW`, `image.rotateCCW`.
- layers: `layer.add` (Mod+Shift+N), `layer.delete`, `layer.duplicate`, `layer.mergeDown` (Mod+E), `layer.flatten`, `layer.moveUp`, `layer.moveDown`, `layer.toggleVisible`, `layer.rename`.
- timeline: `frame.add`, `frame.duplicate` (Alt+N), `frame.delete`, `frame.prev` (,), `frame.next` (.), `frame.play` (Enter), `frame.onion`.
- project: `file.new` (Mod+Alt+N — browsers reserve Mod+N), `file.open` (Mod+O), `file.save` (Mod+S), `file.importImage`, `image.resizeCanvas`, `image.scale`.
- export: `file.exportPng` (Mod+Shift+E), `file.exportGif`, `file.exportSvg`, `file.exportSheet`, `file.exportDialog`.
- color/palette: `color.swap` (X), `color.reset` (D), `palette.*`.
