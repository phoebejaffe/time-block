import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react'
import {
  layoutFixedMenu,
  type FixedMenuAlign,
} from '../lib/fixedMenu'
import { subscribeMenuOutsideClose } from '../lib/menuDismiss'

type UseFixedMenuOptions = {
  open: boolean
  onClose?: () => void
  align?: FixedMenuAlign
  constrainHeight?: boolean
  minWidth?: number
  maxWidth?: number
  matchTriggerWidth?: boolean
  extraInside?:
    | RefObject<HTMLElement | null>
    | ReadonlyArray<RefObject<HTMLElement | null>>
}

function scrollParentsOf(el: HTMLElement | null): HTMLElement[] {
  const parents: HTMLElement[] = []
  let node = el?.parentElement
  while (node) {
    const { overflow, overflowY } = getComputedStyle(node)
    if (/(auto|scroll|overlay)/.test(`${overflow}${overflowY}`)) {
      parents.push(node)
    }
    node = node.parentElement
  }
  return parents
}

type SafeAreaInsets = {
  top: number
  right: number
  bottom: number
  left: number
}

let safeAreaProbe: HTMLDivElement | null = null

function cssPx(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function readSafeAreaInsets(): SafeAreaInsets {
  if (!safeAreaProbe?.isConnected) {
    safeAreaProbe = document.createElement('div')
    safeAreaProbe.setAttribute('aria-hidden', 'true')
    safeAreaProbe.style.position = 'fixed'
    safeAreaProbe.style.width = '0'
    safeAreaProbe.style.height = '0'
    safeAreaProbe.style.visibility = 'hidden'
    safeAreaProbe.style.pointerEvents = 'none'
    safeAreaProbe.style.padding =
      'env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px)'
    document.body.appendChild(safeAreaProbe)
  }
  const style = getComputedStyle(safeAreaProbe)
  return {
    top: cssPx(style.paddingTop),
    right: cssPx(style.paddingRight),
    bottom: cssPx(style.paddingBottom),
    left: cssPx(style.paddingLeft),
  }
}

function visibleMenuViewport() {
  const visual = window.visualViewport
  const layoutWidth = window.innerWidth
  const layoutHeight = window.innerHeight
  const visibleLeft = visual?.offsetLeft ?? 0
  const visibleTop = visual?.offsetTop ?? 0
  const visibleRight = visibleLeft + (visual?.width ?? layoutWidth)
  const visibleBottom = visibleTop + (visual?.height ?? layoutHeight)
  const safeArea = readSafeAreaInsets()
  return {
    width: layoutWidth,
    height: layoutHeight,
    top: Math.max(visibleTop, safeArea.top),
    right: Math.min(visibleRight, layoutWidth - safeArea.right),
    bottom: Math.min(visibleBottom, layoutHeight - safeArea.bottom),
    left: Math.max(visibleLeft, safeArea.left),
  }
}

function runDockObstacle() {
  const dock = document.querySelector<HTMLElement>('.run-tray-dock')
  if (!dock) return undefined
  const rect = dock.getBoundingClientRect()
  if (rect.height <= 0) return undefined
  return { top: rect.top, left: rect.left, right: rect.right }
}

function sameStyle(a: CSSProperties, b: CSSProperties): boolean {
  return (
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight
  )
}

/**
 * Positions a portaled dropdown against its trigger using viewport
 * coordinates, and keeps it there across resize, scroll, and size changes.
 */
export function useFixedMenu<T extends HTMLElement = HTMLButtonElement>({
  open,
  onClose,
  align = 'end',
  constrainHeight = false,
  minWidth,
  maxWidth,
  matchTriggerWidth = false,
  extraInside,
}: UseFixedMenuOptions): {
  triggerRef: RefObject<T | null>
  dropdownRef: RefObject<HTMLDivElement | null>
  style: CSSProperties
} {
  const triggerRef = useRef<T | null>(null)
  const dropdownRef = useRef<HTMLDivElement | null>(null)
  const extraInsideRef = useRef(extraInside)
  extraInsideRef.current = extraInside
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [style, setStyle] = useState<CSSProperties>({})

  useLayoutEffect(() => {
    if (!open) {
      setStyle({})
      return
    }

    function reposition() {
      const trigger = triggerRef.current
      const dropdown = dropdownRef.current
      if (!trigger || !dropdown) return

      const layout = layoutFixedMenu({
        trigger: trigger.getBoundingClientRect(),
        dropdown: {
          width: dropdown.offsetWidth,
          height: constrainHeight ? dropdown.scrollHeight : dropdown.offsetHeight,
        },
        viewport: visibleMenuViewport(),
        align,
        constrainHeight,
        minWidth,
        maxWidth,
        matchTriggerWidth,
        bottomObstacle: runDockObstacle(),
      })
      const next: CSSProperties = {
        position: 'fixed',
        top: layout.top,
        left: layout.left,
        bottom: 'auto',
        right: 'auto',
        ...(layout.width != null ? { width: layout.width } : {}),
        ...(layout.maxHeight != null ? { maxHeight: layout.maxHeight } : {}),
      }
      setStyle((prev) => (sameStyle(prev, next) ? prev : next))
    }

    reposition()

    const scrollParents = scrollParentsOf(triggerRef.current)
    const visualViewport = window.visualViewport
    window.addEventListener('resize', reposition)
    visualViewport?.addEventListener('resize', reposition)
    visualViewport?.addEventListener('scroll', reposition)
    for (const parent of scrollParents) {
      parent.addEventListener('scroll', reposition, { passive: true })
    }
    const observer = new ResizeObserver(reposition)
    if (dropdownRef.current) observer.observe(dropdownRef.current)
    if (triggerRef.current) observer.observe(triggerRef.current)
    const runDock = document.querySelector<HTMLElement>('.run-tray-dock')
    if (runDock) observer.observe(runDock)

    return () => {
      window.removeEventListener('resize', reposition)
      visualViewport?.removeEventListener('resize', reposition)
      visualViewport?.removeEventListener('scroll', reposition)
      for (const parent of scrollParents) {
        parent.removeEventListener('scroll', reposition)
      }
      observer.disconnect()
    }
  }, [open, align, constrainHeight, minWidth, maxWidth, matchTriggerWidth])

  useEffect(() => {
    if (!open || !onCloseRef.current) return
    return subscribeMenuOutsideClose((target) => {
      if (triggerRef.current?.contains(target)) return true
      if (dropdownRef.current?.contains(target)) return true
      const extras = extraInsideRef.current
      if (!extras) return false
      const list = Array.isArray(extras) ? extras : [extras]
      return list.some((ref) => ref.current?.contains(target))
    }, () => onCloseRef.current?.())
  }, [open])

  return { triggerRef, dropdownRef, style }
}
