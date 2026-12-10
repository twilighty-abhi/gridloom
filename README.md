# Gridloom Studio

**A pixel-art and grid-design studio that runs in your browser.** Draw on a cell grid with layers and animation frames. It handles sprites, seamless tile patterns, fuse-bead and cross-stitch charts, and LED-matrix art, and exports PNG, GIF, SVG, sprite sheets or code. The interface is built from the [Liquid Glass](https://liquidglass.onemorethink.dev) kit: the canvas runs full-bleed, and the toolbar, panels and timeline float over it as glass.

**Try it:** https://twilighty-abhi.github.io/gridloom/

![Gridloom Studio, light theme](docs/screenshot-light.png)

## Features

**Drawing tools** (21)
- Brushes: pencil (with pixel-perfect mode), eraser, spray, dither and shade.
- Shapes: line, rectangle (with rounded corners), ellipse, polygon and curve.
- Fill: bucket fill and dithered gradient.
- Selection: rectangle select, lasso, magic wand and move, with clipboard and floating paste.
- Other: eyedropper with a loupe, pixel-font text (3 fonts), a stamp library, hand and zoom.

**Drawing aids**
- Brush size and shape.
- X/Y mirror symmetry.
- Tile mode: painting wraps around the edges, so patterns stay seamless.
- Painting stays inside the selection.

**Layers and animation**
- Layers with opacity, blend modes, lock and solo.
- Frames with per-frame timing, playback and onion skin.
- A preview panel with animation, tiled and navigator views.

**Color**
- HSV picker, hue-shifted shade ramps and recent colors.
- 24 palette presets: PICO-8, Sweetie 16, Endesga 32, Game Boy, NES, C64, bead and floss basics and more.
- Palette import and export: GIMP `.gpl`, `.hex` and images.

**Grid crafts**
- Cell styles: square, rounded, LED dot, fuse bead and cross-stitch.
- Printable pattern charts with symbols, a color legend and material counts.
- Seamless-pattern helpers: offset, mirror, kaleidoscope and tile fill.

**Image tools**
- Adjustments: hue/saturation, brightness/contrast, posterize, map to palette.
- Effects: outline, drop shadow, noise, pixelate and others.
- Generators: maze, cave, plasma, Truchet, random sprites, Game of Life.

**Files**
- New-document presets: icons, Game Boy, tiles, pegboards, cross-stitch, LED matrices, OLED.
- Photo-to-pattern import with color reduction and dithering.
- Canvas resize and scale.
- Autosave in the browser.

**Export**
- PNG, or a ZIP of frames.
- Sprite sheet with JSON metadata.
- Animated GIF from the built-in GIF89a encoder.
- SVG.
- Code: CSS `box-shadow`, and C arrays (RGB565, RGB888 or 1-bit) for microcontrollers.

**Samples gallery**
- 11 ready-made drawings under File › Samples gallery…, each with a "try this" hint.
- Animation and onion skin, a seamless tile, a fuse-bead chart, a cross-stitch sampler, an LED matrix, a Game Boy scene, an icon sheet, a type poster, generative patterns and a Fair Isle knitting chart.

**Interface**
- Menus and a `Ctrl/⌘ K` command palette over 166 commands.
- A keyboard shortcut for every tool.
- Light and dark themes.
- A phone layout with touch and pinch-zoom.

| Dark theme | Phone |
|---|---|
| ![Dark theme](docs/screenshot-dark.png) | ![Phone layout](docs/screenshot-phone.png) |

## Run it locally

Requires Node.js 20 or later.

```bash
npm install
npm run build          # -> dist/index.html, one self-contained file you can open directly
npm run dev            # unminified build
npm run build:plain    # without the Liquid Glass layer (plain CSS UI, no React/WebGL)
```

## Tests

These need Python 3, `pip install playwright` and Google Chrome.

```bash
npm test               # smoke test: build, open in headless Chrome, fail on any console error
npm run test:e2e       # every tool with real pointer input, every command once, phone + light screenshots
```

## How it's built

The app is vanilla JavaScript ES modules on a small shared core. Each feature is a module that registers tools, commands and menu items, and `build.mjs` bundles everything with esbuild into a single HTML file. `CONTRACT.md` documents the module API.

```
src/core/       document model, undo history, paint API (brush, symmetry, wrap, selection mask), registries, UI helpers
src/render/     viewport: canvas, zoom/pan, grid, cell styles, onion skin, tile preview, status bar
src/tools/      draw, shapes, fill, select, text + stamps
src/ui/         toolbar, options bar, color, palette, layers, timeline, preview, menus, command palette, shortcuts
src/io/         project files, image import, autosave, export (PNG, GIF, SVG, sheets, code)
src/features/   craft charts + pattern helpers, adjustments, effects, generators
src/glass/      bridge that puts Liquid Glass onto the vanilla DOM (one React root, portals, kit controls)
src/vendor/     the Liquid Glass kit (MIT), vendored
styles/         design tokens, floating layout, per-module styles
tools/          smoke and end-to-end test scripts
```

### Liquid Glass integration

The [Liquid Glass](https://github.com/bilalgursen/liquid-glass) kit is a set of React 19 and Tailwind v4 components drawn by a WebGL2 engine. Gridloom's UI is plain DOM, so `src/glass/bridge.tsx` connects the two:
- **Glass layers:** one React root portals the kit's `GlassLayer` into every card, surface and button.
- **Controls:** native switches and sliders are replaced in place by the kit's `Switch` and `RangeSlider`, kept in sync both ways.
- **Segmented controls and the tool column:** these use `GlassLens`, the kit's travelling glass lens.
- **Toasts:** shown with `GlassToaster`.

Glass over the canvas is refreshed only where it overlaps the artwork. The engine carries two small, marked patches (search for `Gridloom patch`) so pointer moves relight only nearby glass. Without WebGL2 the UI falls back to a frosted CSS look.

## License

Gridloom Studio is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). If you run a modified version for others over a network, you must offer them its source code.

Third-party code keeps its own license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
