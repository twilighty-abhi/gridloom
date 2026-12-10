# Third-party notices

Gridloom Studio is licensed under AGPL-3.0-or-later (see `LICENSE`). It includes or bundles the third-party software below, each under its own license. The built `dist/index.html` keeps these packages' license comments at its end.

| Component | Where | License |
|---|---|---|
| Liquid Glass kit, https://github.com/bilalgursen/liquid-glass (installed from https://liquidglass.onemorethink.dev/r/liquid-glass.json) | `src/vendor/liquid-glass/` (vendored; two marked patches in `engine.ts`) | MIT |
| UI SDK (`@ui-sdk/core`, `@ui-sdk/react`) | bundled from npm | Apache-2.0 |
| React, React DOM | bundled from npm | MIT |
| Tailwind CSS (compiled utility CSS for the kit) | bundled CSS | MIT |
| esbuild, `@tailwindcss/cli` | build tools only, not shipped | MIT |

Palette presets in `src/data/palettes.js` are widely published color sets. Pixel-art palettes follow their Lospec listings; the C64 palette follows Pepto's values. Bead and floss colors are approximations and are not brand codes.
