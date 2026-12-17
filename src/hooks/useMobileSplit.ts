import { useEffect, useState } from 'react'

const STORAGE_KEY = 'time-blocking.mobile-split-calendar'
export const MOBILE_SPLIT_MIN = 18
export const MOBILE_SPLIT_MAX = 72
const SPLIT_DEFAULT = 42

function loadSplit(): number {
  try {
    const n = Number(localStorage.getItem(STORAGE_KEY))
    if (
      Number.isFinite(n) &&
      n >= MOBILE_SPLIT_MIN &&
      n <= MOBILE_SPLIT_MAX
    ) {
      return n
    }
  } catch {
    /* ignore */
  }
  return SPLIT_DEFAULT
}

export function clampMobileSplit(value: number): number {
  return Math.min(MOBILE_SPLIT_MAX, Math.max(MOBILE_SPLIT_MIN, value))
}

/** Persisted percentage of the flexible mobile height given to the
    bottom calendar pane. */
export function useMobileSplit() {
  const [splitPercent, setSplitPercent] = useState(loadSplit)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, String(splitPercent))
    } catch {
      /* ignore */
    }
  }, [splitPercent])

  return {
    splitPercent,
    setSplitPercent,
    splitStyle: {
      ['--mobile-plan-fr' as string]: `${100 - splitPercent}fr`,
      ['--mobile-calendar-fr' as string]: `${splitPercent}fr`,
    },
  }
}
