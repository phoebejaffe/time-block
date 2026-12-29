/** Production `la` backend — public, non-secret, mirrors PRODUCTION_FIREBASE. */
export const PRODUCTION_LA_ENDPOINT =
  'https://us-west1-time-blocker-502417.cloudfunctions.net/la'

export function resolveLaEndpoint(
  rawEndpoint: string | undefined,
  isProductionBuild: boolean,
): string | null {
  const raw = rawEndpoint?.trim()
  if (raw) return raw.replace(/\/+$/, '')
  if (isProductionBuild) return PRODUCTION_LA_ENDPOINT
  return null
}

/** Backend base URL for the la function: env override, else production in prod builds. */
export function laEndpoint(): string | null {
  return resolveLaEndpoint(
    import.meta.env.VITE_LA_ENDPOINT as string | undefined,
    import.meta.env.PROD,
  )
}
