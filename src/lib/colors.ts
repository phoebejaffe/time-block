/**
 * Preset swatches for the plan and block color pickers, defined in OKLCH so
 * every swatch in a row carries equal perceived lightness (HSL lightness is
 * hue-skewed — greens read much brighter than blues at equal L). Plans sit
 * at OKLCH L0.50, blocks a step lighter at L0.65; chroma is uniform per row
 * except where the sRGB gamut can't reach (teal/amber clamp lower).
 */
export const PLAN_COLOR_PRESETS: readonly string[] = [
  '#a43b38', // red    OKLCH 0.50 / H25
  '#935000', // orange OKLCH 0.50 / H60
  '#716400', // amber  OKLCH 0.50 / H100
  '#007835', // green  OKLCH 0.50 / H150
  '#007176', // teal   OKLCH 0.50 / H200
  '#2f60b2', // blue   OKLCH 0.50 / H260
  '#714ca6', // violet OKLCH 0.50 / H300
  '#8e4088', // magenta OKLCH 0.50 / H330
]

export const BLOCK_COLOR_PRESETS: readonly string[] = [
  '#d36c66', // red    OKLCH 0.65 / H25
  '#c87a30', // orange OKLCH 0.65 / H60
  '#a29015', // amber  OKLCH 0.65 / H100
  '#4ca563', // green  OKLCH 0.65 / H150
  '#04a3aa', // teal   OKLCH 0.65 / H200
  '#5f8fde', // blue   OKLCH 0.65 / H260
  '#9c7bd2', // violet OKLCH 0.65 / H300
  '#bb70b5', // magenta OKLCH 0.65 / H330
]
