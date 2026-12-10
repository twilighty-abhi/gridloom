# Vendored: Liquid Glass kit

- **Source:** https://liquidglass.onemorethink.dev/r/liquid-glass.json (shadcn registry block `liquid-glass`), from https://github.com/bilalgursen/liquid-glass
- **License:** MIT. Each file carries its own notice.
- **Copied:** 2026-12-10, verbatim, from `src/components/liquid-glass/`.
- **Peer dependencies:** `@ui-sdk/core` and `@ui-sdk/react` at `0.1.0-beta.13`, React 19, Tailwind CSS v4.

## Local changes

All local changes are in `engine.ts`, marked `Gridloom patch`. Pointer moves now relight only glass near the pointer, using cached host rects that are refreshed on scroll, on resize and once a second. Upstream redraws every visible glass view on every mouse move, which made painting on the canvas too slow once the whole UI was made of glass.
