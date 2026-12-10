import { useRef, useState } from 'react'
import {
  contrastingTextColor,
  groupEventColors,
  groupSidebarAccentColor,
} from '../lib/tasks'
import { BLOCK_COLOR_PRESETS, COLOR_PRESET_NAMES } from '../lib/colors'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { FixedMenuPortal } from './FixedMenuPortal'
import { consumeReorderClickSuppression } from '../lib/reorderDrag'

/**
 * Preset color swatches shared by the plan-color menu sections, the
 * per-block color popover, and the archive plan menu. `resetColor` renders
 * a dashed swatch first — picking it passes `undefined` ("inherit"/
 * "default"). The last swatch is a native color input disguised as a
 * gradient disc.
 */
export function ColorSwatchGrid({
  presets,
  value,
  resetColor,
  resetLabel,
  customValue,
  disabled,
  onPick,
}: {
  presets: readonly string[]
  value?: string
  resetColor: string
  resetLabel: string
  customValue: string
  disabled?: boolean
  onPick: (color: string | undefined) => void
}) {
  const customSelected =
    value != null && value !== resetColor && !presets.includes(value)
  return (
    <div className="color-swatch-grid">
      <button
        type="button"
        className={[
          'color-swatch',
          'color-swatch-reset',
          value == null ? 'is-selected' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={{
          background: '#b8b8b8',
          borderColor: '#666',
          boxShadow: 'inset 1px 2px 6px rgb(0 0 0 / 35%)',
        }}
        title={resetLabel}
        aria-label={resetLabel}
        aria-pressed={value == null}
        disabled={disabled}
        onClick={() => onPick(undefined)}
      >
        {value == null && <span style={{ color: '#666' }}>✓</span>}
      </button>
      {presets.map((hex, i) => {
        const selected = value === hex
        const name = COLOR_PRESET_NAMES[i] ?? hex
        return (
          <button
            key={hex}
            type="button"
            className={['color-swatch', selected ? 'is-selected' : '']
              .filter(Boolean)
              .join(' ')}
            style={{
              background: hex,
              borderColor: groupEventColors(hex).borderColor,
            }}
            title={name}
            aria-label={name}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onPick(hex)}
          >
            {selected && (
              <span style={{ color: contrastingTextColor(hex) }}>✓</span>
            )}
          </button>
        )
      })}
      <label
        className={[
          'color-swatch',
          'color-swatch-custom',
          customSelected ? 'is-selected' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        title="Custom color"
      >
        <input
          type="color"
          value={customValue}
          disabled={disabled}
          aria-label="Custom color"
          onChange={(e) => onPick(e.target.value)}
        />
        {customSelected && (
          <span style={{ color: contrastingTextColor(customValue) }}>✓</span>
        )}
      </label>
    </div>
  )
}

/**
 * Per-block color dot: filled when the block has its own color, an outlined
 * ring in the inherited accent while it follows the plan. Opens the shared
 * swatch popover; picking a swatch or the "Plan color" reset closes it.
 */
export function BlockColorDot({
  title,
  color,
  groupColor,
  resetLabel = 'Plan color',
  disabled,
  onPick,
  suppressClickRef,
  overModal,
}: {
  title: string
  color?: string
  groupColor?: string
  resetLabel?: string
  disabled?: boolean
  onPick: (color: string | undefined) => void
  suppressClickRef?: { current: boolean }
  /** Popover opens above a modal layer (block library, archive). */
  overModal?: boolean
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })
  const blockColor = color?.trim()
  const label = title.trim() || 'Untitled'

  return (
    <div className="task-new-menu" ref={menuRef}>
      <button
        ref={menu.triggerRef}
        type="button"
        className="icon-btn task-color-dot-btn"
        aria-label={
          blockColor
            ? `${label} block color ${blockColor}`
            : `${label} block color, follows plan`
        }
        aria-expanded={menuOpen}
        aria-haspopup="true"
        title="Block color"
        disabled={disabled}
        onClick={() => {
          if (
            suppressClickRef &&
            consumeReorderClickSuppression(suppressClickRef)
          ) {
            return
          }
          setMenuOpen((open) => !open)
        }}
      >
        <span
          className={['task-color-dot', blockColor ? '' : 'is-inherited']
            .filter(Boolean)
            .join(' ')}
          style={
            blockColor
              ? {
                  background: blockColor,
                  borderColor: groupEventColors(blockColor).borderColor,
                }
              : { borderColor: groupSidebarAccentColor(groupColor) }
          }
        />
      </button>
      <FixedMenuPortal
        open={menuOpen}
        dropdownRef={menu.dropdownRef}
        style={menu.style}
        className={[
          'task-new-menu-dropdown',
          overModal ? 'is-over-modal' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <ColorSwatchGrid
          presets={BLOCK_COLOR_PRESETS}
          value={blockColor}
          resetColor={groupEventColors(groupColor).backgroundColor}
          resetLabel={resetLabel}
          customValue={
            blockColor ?? groupEventColors(groupColor).backgroundColor
          }
          disabled={disabled}
          onPick={(next) => {
            setMenuOpen(false)
            onPick(next)
          }}
        />
      </FixedMenuPortal>
    </div>
  )
}
