import { isIOS } from './platform'
import { TimeBlockBridge } from './nativeBridge'

/**
 * Provider-agnostic monetization seam. `usage` counts execution runs per
 * calendar month; `billing` is the account-wide entitlement written to the
 * user doc by a future checkout webhook. The soft prompt is informational
 * only — nothing ever blocks on it.
 *
 * The iOS checkout link must only appear for the US storefront (external-
 * purchase link-out carve-out); elsewhere the seam returns null and the
 * prompt renders without a link. On web there is no such restriction.
 */
export type UsageMeter = {
  /** 'YYYY-MM' — resets whenever the month rolls over. */
  monthKey: string
  runs: number
}

export type BillingEntitlement = {
  pro?: boolean
}

export const FREE_RUN_LIMIT = 10

export function monthKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

export function emptyUsage(now: Date): UsageMeter {
  return { monthKey: monthKeyOf(now), runs: 0 }
}

export function normalizeUsage(raw: unknown, now = new Date()): UsageMeter {
  const fallback = emptyUsage(now)
  if (!raw || typeof raw !== 'object') return fallback
  const u = raw as Partial<UsageMeter>
  const runs = typeof u.runs === 'number' && u.runs > 0 ? Math.floor(u.runs) : 0
  const monthKey = typeof u.monthKey === 'string' ? u.monthKey : fallback.monthKey
  return monthKey === fallback.monthKey ? { monthKey, runs } : fallback
}

export function normalizeBilling(raw: unknown): BillingEntitlement {
  if (!raw || typeof raw !== 'object') return {}
  return { pro: (raw as BillingEntitlement).pro === true }
}

export function incrementUsage(usage: UsageMeter, now: Date): UsageMeter {
  return usage.monthKey === monthKeyOf(now)
    ? { monthKey: usage.monthKey, runs: usage.runs + 1 }
    : { monthKey: monthKeyOf(now), runs: 1 }
}

export function shouldPromptUpgrade(
  usage: UsageMeter,
  billing: BillingEntitlement,
): boolean {
  return usage.runs > FREE_RUN_LIMIT && billing.pro !== true
}

export function isSupporter(billing: BillingEntitlement): boolean {
  return billing.pro === true
}

/**
 * The external checkout URL (Stripe Payment Link, etc.) configured via
 * VITE_BILLING_CHECKOUT_URL. Null on iOS for non-US storefronts where the
 * link-out entitlement doesn't apply, and everywhere when unconfigured.
 */
export async function billingCheckoutUrl(): Promise<string | null> {
  const url = import.meta.env.VITE_BILLING_CHECKOUT_URL as string | undefined
  if (!url) return null
  if (!isIOS()) return url
  try {
    const { country } = await TimeBlockBridge.getStorefrontCountry()
    return country === 'US' ? url : null
  } catch {
    return null
  }
}
