// Palette library. Pure data, no imports.
//
//   PALETTES: [{ id, name, group, colors: ['#rrggbb', ...], note?, author? }]
//   PALETTE_GROUPS: display order of the groups
//   COLOR_NAMES: { '#rrggbb': 'Plain name' } for the craft palettes (approximate colours)
//
// Pixel-art and hardware palettes use their published values (Lospec / VICE). Craft palettes are
// approximations of common bead / thread colours with plain names, not brand codes.

export const PALETTE_GROUPS = ['Pixel art', 'Retro hardware', 'Basic', 'Craft'];

const hexes = (s) => s.trim().split(/\s+/).map((x) => '#' + x.toLowerCase());

// ---- craft palettes are kept as [hex, name] pairs so names travel with them ----
const FUSE_BEADS = [
  ['#f5f5f0', 'White'], ['#eee3c3', 'Cream'], ['#f6c3a0', 'Peach'], ['#f7eb9a', 'Pastel yellow'],
  ['#f6d51f', 'Yellow'], ['#f4b41a', 'Golden yellow'], ['#f0782a', 'Orange'], ['#f28c80', 'Salmon'],
  ['#d32a2f', 'Red'], ['#8c1f2b', 'Burgundy'], ['#f5b5cb', 'Pastel pink'], ['#ee6fa5', 'Pink'],
  ['#d1307f', 'Hot pink'], ['#c3a9dc', 'Pastel lavender'], ['#6c3c99', 'Purple'], ['#4a2a6b', 'Dark purple'],
  ['#9cc8ea', 'Pastel blue'], ['#4fa3dd', 'Light blue'], ['#2357b0', 'Blue'], ['#1e2c5e', 'Dark blue'],
  ['#2db3b0', 'Turquoise'], ['#a6dfb5', 'Pastel green'], ['#8cc63f', 'Light green'], ['#229b48', 'Green'],
  ['#1d5c35', 'Dark green'], ['#caa071', 'Tan'], ['#a26a3c', 'Light brown'], ['#6b4226', 'Brown'],
  ['#c4c4c4', 'Light grey'], ['#8a8a8a', 'Grey'], ['#4a4a4a', 'Dark grey'], ['#1a1a1a', 'Black'],
];

const FLOSS = [
  ['#fbfbf8', 'White'], ['#efe6cf', 'Ecru'], ['#c7a27a', 'Tan'], ['#a8692e', 'Golden brown'],
  ['#6e4527', 'Brown'], ['#3e2619', 'Dark brown'], ['#f7b58a', 'Light peach'], ['#f26d5b', 'Coral'],
  ['#f07c23', 'Orange'], ['#f7e65a', 'Lemon yellow'], ['#f3c234', 'Golden yellow'], ['#c9962b', 'Old gold'],
  ['#e03a3e', 'Bright red'], ['#c8102e', 'Christmas red'], ['#8b1a24', 'Dark red'], ['#f6c4cf', 'Light pink'],
  ['#ea7fa0', 'Pink'], ['#c76b7c', 'Dusty rose'], ['#c2185b', 'Fuchsia'], ['#b8a5d6', 'Lavender'],
  ['#6b3e91', 'Violet'], ['#8cc5ea', 'Sky blue'], ['#3f7cc2', 'Medium blue'], ['#1f45a3', 'Royal blue'],
  ['#1c2754', 'Navy blue'], ['#3cb5be', 'Turquoise'], ['#1f7f86', 'Teal'], ['#a9d47c', 'Spring green'],
  ['#2f9a49', 'Kelly green'], ['#2c5e3a', 'Forest green'], ['#6f7a34', 'Olive green'], ['#c8c8c8', 'Light grey'],
  ['#808488', 'Steel grey'], ['#4b4d50', 'Dark grey'], ['#141414', 'Black'],
];

const LED = [
  ['#000000', 'Black (off)'], ['#ff0000', 'Red'], ['#00ff00', 'Green'], ['#0000ff', 'Blue'],
  ['#ffff00', 'Yellow'], ['#00ffff', 'Cyan'], ['#ff00ff', 'Magenta'], ['#ffffff', 'White'],
];

const WEB_BASIC = [
  ['#000000', 'Black'], ['#c0c0c0', 'Silver'], ['#808080', 'Gray'], ['#ffffff', 'White'],
  ['#800000', 'Maroon'], ['#ff0000', 'Red'], ['#800080', 'Purple'], ['#ff00ff', 'Fuchsia'],
  ['#008000', 'Green'], ['#00ff00', 'Lime'], ['#808000', 'Olive'], ['#ffff00', 'Yellow'],
  ['#000080', 'Navy'], ['#0000ff', 'Blue'], ['#008080', 'Teal'], ['#00ffff', 'Aqua'],
];

const cols = (pairs) => pairs.map((p) => p[0]);

export const PALETTES = [
  // ---------------- Pixel art ----------------
  { id: 'pico-8', name: 'PICO-8', group: 'Pixel art', note: 'Lexaloffle fantasy console',
    colors: hexes('000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa') },
  { id: 'sweetie-16', name: 'Sweetie 16', group: 'Pixel art', author: 'GrafxKid',
    colors: hexes('1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57') },
  { id: 'dawnbringer-16', name: 'DawnBringer 16', group: 'Pixel art', author: 'DawnBringer',
    colors: hexes('140c1c 442434 30346d 4e4a4e 854c30 346524 d04648 757161 597dce d27d2c 8595a1 6daa2c d2aa99 6dc2ca dad45e deeed6') },
  { id: 'dawnbringer-32', name: 'DawnBringer 32', group: 'Pixel art', author: 'DawnBringer',
    colors: hexes(`000000 222034 45283c 663931 8f563b df7126 d9a066 eec39a fbf236 99e550 6abe30 37946e 4b692f 524b24 323c39 3f3f74
      306082 5b6ee1 639bff 5fcde4 cbdbfc ffffff 9badb7 847e87 696a6a 595652 76428a ac3232 d95763 d77bba 8f974a 8a6f30`) },
  { id: 'endesga-32', name: 'Endesga 32', group: 'Pixel art', author: 'ENDESGA',
    colors: hexes(`be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e
      124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569`) },
  { id: 'endesga-64', name: 'Endesga 64', group: 'Pixel art', author: 'ENDESGA',
    colors: hexes(`ff0040 131313 1b1b1b 272727 3d3d3d 5d5d5d 858585 b4b4b4 ffffff c7cfdd 92a1b9 657392 424c6e 2a2f4e 1a1932 0e071b
      1c121c 391f21 5d2c28 8a4836 bf6f4a e69c69 f6ca9f f9e6cf edab50 e07438 c64524 8e251d ff5000 ed7614 ffa214 ffc825
      ffeb57 d3fc7e 99e65f 5ac54f 33984b 1e6f50 134c4c 0c2e44 00396d 0069aa 0098dc 00cdf9 0cf1ff 94fdff fdd2ed f389f5
      db3ffd 7a09fa 3003d9 0c0293 03193f 3b1443 622461 93388f ca52c9 c85086 f68187 f5555d ea323c c42430 891e2b 571c27`) },
  { id: 'aap-64', name: 'AAP-64', group: 'Pixel art', author: 'Adigun A. Polack',
    colors: hexes(`060608 141013 3b1725 73172d b4202a df3e23 fa6a0a f9a31b ffd541 fffc40 d6f264 9cdb43 59c135 14a02e 1a7a3e 24523b
      122020 143464 285cc4 249fde 20d6c7 a6fcdb ffffff fef3c0 fad6b8 f5a097 e86a73 bc4a9b 793a80 403353 242234 221c1a
      322b28 71413b bb7547 dba463 f4d29c dae0ea b3b9d1 8b93af 6d758d 4a5462 333941 422433 5b3138 8e5252 ba756a e9b5a3
      e3e6ff b9bffb 849be4 588dbe 477d85 23674e 328464 5daf8d 92dcba cdf7e2 e4d2aa c7b08b a08662 796755 5a4e44 423934`) },
  { id: 'resurrect-64', name: 'Resurrect 64', group: 'Pixel art', author: 'Kerrie Lake',
    colors: hexes(`2e222f 3e3546 625565 966c6c ab947a 694f62 7f708a 9babb2 c7dcd0 ffffff 6e2727 b33831 ea4f36 f57d4a ae2334 e83b3b
      fb6b1d f79617 f9c22b 7a3045 9e4539 cd683d e6904e fbb954 4c3e24 676633 a2a947 d5e04b fbff86 165a4c 239063 1ebc73
      91db69 cddf6c 313638 374e4a 547e64 92a984 b2ba90 0b5e65 0b8a8f 0eaf9b 30e1b9 8ff8e2 323353 484a77 4d65b4 4d9be6
      8fd3ff 45293f 6b3e75 905ea9 a884f3 eaaded 753c54 a24b6f cf657f ed8099 831c5d c32454 f04f78 f68181 fca790 fdcbb0`) },

  // ---------------- Retro hardware ----------------
  { id: 'game-boy', name: 'Game Boy', group: 'Retro hardware', note: 'Original DMG green LCD',
    colors: hexes('0f380f 306230 8bac0f 9bbc0f') },
  { id: 'game-boy-bgb', name: 'Game Boy (BGB)', group: 'Retro hardware', note: 'Emulator default greens',
    colors: hexes('081820 346856 88c070 e0f8d0') },
  { id: 'game-boy-pocket', name: 'Game Boy Pocket', group: 'Retro hardware', note: 'Grey LCD shades (Switch Online filter)',
    colors: hexes('303820 637251 8d9c7b b5c69c') },
  { id: 'nes', name: 'NES', group: 'Retro hardware', note: 'Common 2C02 approximation',
    colors: hexes(`000000 fcfcfc f8f8f8 bcbcbc 7c7c7c a4e4fc 3cbcfc 0078f8 0000fc b8b8f8 6888fc 0058f8 0000bc d8b8f8 9878f8 6844fc
      4428bc f8b8f8 f878f8 d800cc 940084 f8a4c0 f85898 e40058 a80020 f0d0b0 f87858 f83800 a81000 fce0a8 fca044 e45c10
      881400 f8d878 f8b800 ac7c00 503000 d8f878 b8f818 00b800 007800 b8f8b8 58d854 00a800 006800 b8f8d8 58f898 00a844
      005800 00fcfc 00e8d8 008888 004058 f8d8f8 787878`) },
  { id: 'cga', name: 'CGA', group: 'Retro hardware', note: 'IBM Color Graphics Adapter, full 16',
    colors: hexes('000000 0000aa 00aa00 00aaaa aa0000 aa00aa aa5500 aaaaaa 555555 5555ff 55ff55 55ffff ff5555 ff55ff ffff55 ffffff') },
  { id: 'c64-pepto', name: 'Commodore 64 (Pepto)', group: 'Retro hardware', note: 'Pepto PAL measurement',
    colors: hexes('000000 ffffff 68372b 70a4b2 6f3d86 588d43 352879 b8c76f 6f4f25 433900 9a6759 444444 6c6c6c 9ad284 6c5eb5 959595') },
  { id: 'zx-spectrum', name: 'ZX Spectrum', group: 'Retro hardware', note: 'Normal + bright (black shared)',
    colors: hexes('000000 0000d8 d80000 d800d8 00d800 00d8d8 d8d800 d8d8d8 0000ff ff0000 ff00ff 00ff00 00ffff ffff00 ffffff') },
  { id: 'msx', name: 'MSX', group: 'Retro hardware', note: 'TMS9918 colors 1–15',
    colors: hexes('000000 40b64a 73ce7c 5955df 7e75f0 b75e51 64daee d96459 fe877c cac15e ddce85 3ca042 b565b3 cacaca ffffff') },

  // ---------------- Basic ----------------
  { id: '1-bit', name: '1-bit', group: 'Basic', note: 'Black and white',
    colors: hexes('000000 ffffff') },
  { id: 'grayscale-4', name: 'Grayscale 4', group: 'Basic',
    colors: hexes('000000 555555 aaaaaa ffffff') },
  { id: 'grayscale-8', name: 'Grayscale 8', group: 'Basic',
    colors: hexes('000000 242424 494949 6d6d6d 929292 b6b6b6 dbdbdb ffffff') },
  { id: 'grayscale-16', name: 'Grayscale 16', group: 'Basic',
    colors: hexes('000000 111111 222222 333333 444444 555555 666666 777777 888888 999999 aaaaaa bbbbbb cccccc dddddd eeeeee ffffff') },
  { id: 'web-basic', name: 'Web basic colors', group: 'Basic', note: 'The 16 CSS basic named colors',
    colors: cols(WEB_BASIC) },

  // ---------------- Craft ----------------
  { id: 'fuse-beads-basic', name: 'Fuse beads — basic', group: 'Craft', note: 'Approximate colors',
    colors: cols(FUSE_BEADS) },
  { id: 'embroidery-floss-basic', name: 'Embroidery floss — basic', group: 'Craft', note: 'Approximate colors',
    colors: cols(FLOSS) },
  { id: 'led-rgb', name: 'LED RGB', group: 'Craft', note: 'Pure channels for LED matrices',
    colors: cols(LED) },
];

/** hex ('#rrggbb', lower case) -> plain colour name, for craft and web palettes.
 *  Later lists win on shared hex values, so the general CSS names come last. */
export const COLOR_NAMES = Object.freeze(Object.fromEntries(
  [...FLOSS, ...FUSE_BEADS, ...LED, ...WEB_BASIC].map(([hex, name]) => [hex, name])));

/** Find a palette by id (or null). */
export const getPaletteById = (id) => PALETTES.find((p) => p.id === id) || null;
