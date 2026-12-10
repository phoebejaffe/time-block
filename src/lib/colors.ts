/**
 * Preset swatches for the plan and block color pickers, defined in OKLCH so
 * every swatch in a row carries equal perceived lightness (HSL lightness is
 * hue-skewed — greens read much brighter than blues at equal L). Plans sit
 * at OKLCH L0.55, blocks a step lighter at L0.70; chroma is uniform per row
 * except where the sRGB gamut can't reach (teal/amber/green clamp lower).
 */
export const PLAN_COLOR_PRESETS: readonly string[] = [
  '#bd413f', // red    OKLCH 0.55 / H25
  '#a75c00', // orange OKLCH 0.55 / H60
  '#bf9300', // amber  OKLCH 0.68 / C0.20 / H95 — brighter than row, reads yellow
  '#00893d', // green  OKLCH 0.55 / H150
  '#008287', // teal   OKLCH 0.55 / H200
  '#346ecd', // blue   OKLCH 0.55 / H260
  '#8156c0', // violet OKLCH 0.55 / H300
  '#a3489d', // magenta OKLCH 0.55 / H330
]

/** Swatch names, aligned by index with both preset arrays. */
export const COLOR_PRESET_NAMES: readonly string[] = [
  'Red',
  'Orange',
  'Amber',
  'Green',
  'Teal',
  'Blue',
  'Violet',
  'Magenta',
]

export const BLOCK_COLOR_PRESETS: readonly string[] = [
  '#ed756e', // red    OKLCH 0.70 / H25
  '#e18528', // orange OKLCH 0.70 / H60
  '#e4ba00', // amber  OKLCH 0.80 / C0.19 / H95 — brighter than row, reads yellow
  '#4cb86a', // green  OKLCH 0.70 / H150
  '#00b4bb', // teal   OKLCH 0.70 / H200
  '#659dfb', // blue   OKLCH 0.70 / H260
  '#ad87ed', // violet OKLCH 0.70 / H300
  '#d179ca', // magenta OKLCH 0.70 / H330
]
