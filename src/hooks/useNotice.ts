import { useCallback, useEffect, useState } from 'react'
import {
  notice as makeNotice,
  type Notice,
  type NoticeKind,
  type NoticeOptions,
} from '../lib/notice'

const AUTO_CLEAR_MS = 5_000

/**
 * Sidebar toast/notice helper. Success and info auto-clear;
 * errors stay until the next show/clear so they aren't missed.
 */
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null)

  const clear = useCallback(() => {
    setNotice(null)
  }, [])

  const show = useCallback(
    (kind: NoticeKind, text: string, options?: NoticeOptions) => {
      const next = makeNotice(kind, text, options)
      setNotice((prev) => {
        // Keep the same toast instance while updating determinate progress
        // so the bar can transition instead of remounting.
        if (options?.persist && options.progress && prev?.progress) {
          return { ...next, id: prev.id }
        }
        return next
      })
    },
    [],
  )

  useEffect(() => {
    if (!notice || notice.kind === 'error' || notice.persist) return
    const ms = notice.progressMs ?? AUTO_CLEAR_MS
    const timer = setTimeout(() => {
      setNotice((current) => (current?.id === notice.id ? null : current))
    }, ms)
    return () => clearTimeout(timer)
  }, [notice])

  return { notice, show, clear }
}
