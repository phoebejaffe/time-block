/**
 * Preset swatches for the plan and block color pickers. Plan presets share
 * the default green's weight (≈S60/L38); block presets are the same hues a
 * step lighter (≈S52/L50) so a stack reads cohesive when mixed.
 */
export const PLAN_COLOR_PRESETS: readonly string[] = [
  '#9b2727', // red
  '#9b6127', // orange
  '#9b9127', // amber
  '#279b44', // green
  '#27919b', // teal
  '#274e9b', // blue
  '#61279b', // violet
  '#9b2791', // magenta
]

export const BLOCK_COLOR_PRESETS: readonly string[] = [
  '#c23d3d', // red
  '#c2803d', // orange
  '#c2b73d', // amber
  '#3dc25e', // green
  '#3db7c2', // teal
  '#3d69c2', // blue
  '#803dc2', // violet
  '#c23db7', // magenta
]
