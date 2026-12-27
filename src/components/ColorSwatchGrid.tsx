import { useEffect, useRef, useState } from 'react'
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
 * gradient disc; custom colors preview live while picking, with Cancel or
 * dismissal restoring the color that was active before the pick began.
 */
export function ColorSwatchGrid({
  presets,
  value,
  resetColor,
  resetLabel,
  customValue,
  disabled,
  onPick,
  onPreview,
}: {
  presets: readonly string[]
  value?: string
  resetColor: string
  resetLabel: string
  customValue: string
  disabled?: boolean
  onPick: (color: string | undefined) => void
  onPreview: (color: string | undefined) => void
}) {
  const customSelected =
    value != null && value !== resetColor && !presets.includes(value)
  const [customDraft, setCustomDraft] = useState<{
    color: string
    base: string | undefined
  } | null>(null)
  const customDraftRef = useRef(customDraft)
  const onPreviewRef = useRef(onPreview)
  const customInputValue = customDraft?.color ?? customValue

  useEffect(() => {
    onPreviewRef.current = onPreview
  }, [onPreview])

  useEffect(() => {
    return () => {
      const draft = customDraftRef.current
      if (draft) onPreviewRef.current(draft.base)
    }
  }, [])

  function setDraft(
    next: { color: string; base: string | undefined } | null,
  ) {
    customDraftRef.current = next
    setCustomDraft(next)
  }

  function stageCustomColor(color: string) {
    const base = customDraftRef.current ? customDraftRef.current.base : value
    setDraft({ color, base })
    onPreview(color)
  }

  function pick(color: string | undefined) {
    setDraft(null)
    onPick(color)
  }

  function cancelCustomPick() {
    const draft = customDraftRef.current
    if (!draft) return
    setDraft(null)
    onPreview(draft.base)
  }

  function commitCustomPick() {
    if (customDraft == null) return
    pick(customDraft.color)
  }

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
        onClick={() => pick(undefined)}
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
            onClick={() => pick(hex)}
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
          value={customInputValue}
          disabled={disabled}
          aria-label="Custom color"
          onInput={(e) => stageCustomColor(e.currentTarget.value)}
          onChange={(e) => stageCustomColor(e.target.value)}
        />
        {customSelected && (
          <span style={{ color: contrastingTextColor(customValue) }}>✓</span>
        )}
      </label>
      {customDraft != null && (
        <div className="color-custom-actions">
          <span
            className="color-custom-preview"
            style={{
              background: customDraft.color,
              borderColor: groupEventColors(customDraft.color).borderColor,
            }}
            title={`Custom color ${customDraft.color}`}
            aria-hidden
          />
          <span className="sr-only">Custom color {customDraft.color}</span>
          <button
            type="button"
            className="btn btn-text btn-sm color-custom-cancel"
            disabled={disabled}
            onClick={cancelCustomPick}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled}
            onClick={commitCustomPick}
          >
            Done
          </button>
        </div>
      )}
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
          onPreview={onPick}
        />
      </FixedMenuPortal>
    </div>
  )
}
