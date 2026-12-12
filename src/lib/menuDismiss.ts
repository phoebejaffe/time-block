/**
 * Close an open menu on outside mousedown (capture phase) without activating
 * the control underneath. Escape still closes via a separate keydown listener.
 *
 * Native `<input type="color">` pickers live outside the DOM; while that
 * input is focused we treat interaction as inside the menu so choosing a
 * color does not dismiss it.
 *
 * Cancelling mousedown is not enough in Chromium — the later `click` still
 * fires — so the dismiss click is swallowed separately. The swallow listener
 * is registered on `document` and must outlive this subscription: `close()`
 * unmounts the menu and would otherwise remove it before `click` runs.
 */
export function isMenuColorPickerActive(
  isInside: (target: Node) => boolean,
): boolean {
  const active = document.activeElement
  return (
    active instanceof HTMLInputElement &&
    active.type === 'color' &&
    isInside(active)
  )
}

/**
 * Swallow the trailing click of the gesture that just activated (or dismissed)
 * a menu. That click is part of the same gesture, so it is never preceded by
 * another pointerdown — but any later genuine click is, which disarms the
 * swallow. This keeps the guard from eating the user's next real click in
 * browsers where pointerdown preventDefault already suppresses the trailing
 * click (desktop Chromium) while still catching it where it fires (WebKit).
 */
export function swallowNextClick() {
  function remove() {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
  }
  function onClick(event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    remove()
  }
  function onPointerDown() {
    remove()
  }
  document.addEventListener('click', onClick, true)
  document.addEventListener('pointerdown', onPointerDown, true)
}

let openMenuCount = 0

/**
 * True while any fixed menu/dropdown subscription is live. Host surfaces
 * (editors, modals) check this in their own Escape handlers so Escape
 * dismisses the open menu first instead of the surface underneath it.
 */
export function isAnyMenuOpen(): boolean {
  return openMenuCount > 0
}

export function subscribeMenuOutsideClose(
  isInside: (target: Node) => boolean,
  close: () => void,
): () => void {
  function onPointerDown(event: MouseEvent) {
    const target = event.target
    if (!(target instanceof Node)) return
    if (isInside(target)) return
    if (isMenuColorPickerActive(isInside)) return
    event.preventDefault()
    event.stopPropagation()
    swallowNextClick()
    close()
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') close()
  }

  openMenuCount += 1
  document.addEventListener('mousedown', onPointerDown, true)
  document.addEventListener('keydown', onKeyDown)
  return () => {
    openMenuCount -= 1
    document.removeEventListener('mousedown', onPointerDown, true)
    document.removeEventListener('keydown', onKeyDown)
  }
}

