import {
  useContext,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { FixedMenuPortalClassNameContext } from './fixedMenuPortalClassNameContext'

function stopMenuEventPropagation(event: SyntheticEvent) {
  event.stopPropagation()
}

type FixedMenuPortalProps = {
  open: boolean
  dropdownRef: Ref<HTMLDivElement | null>
  style: CSSProperties
  className?: string
  role?: string
  children: ReactNode
  'aria-label'?: string
  'aria-multiselectable'?: boolean
}

export function FixedMenuPortal({
  open,
  dropdownRef,
  style,
  className,
  role = 'menu',
  children,
  ...aria
}: FixedMenuPortalProps) {
  const inheritedClassName = useContext(FixedMenuPortalClassNameContext)
  if (!open) return null
  return createPortal(
    <div
      ref={dropdownRef}
      className={[
        'task-new-menu-dropdown-fixed',
        inheritedClassName,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      role={role}
      onPointerDown={stopMenuEventPropagation}
      onPointerUp={stopMenuEventPropagation}
      onMouseDown={stopMenuEventPropagation}
      onMouseUp={stopMenuEventPropagation}
      onClick={stopMenuEventPropagation}
      {...aria}
    >
      {children}
    </div>,
    document.body,
  )
}
