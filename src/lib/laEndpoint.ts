/** Production `la` backend — public, non-secret, mirrors PRODUCTION_FIREBASE. */
export const PRODUCTION_LA_ENDPOINT =
  'https://us-west1-time-blocker-502417.cloudfunctions.net/la'

export type LaEndpointSource = 'env-override' | 'production-fallback' | 'missing'

export type LaEndpointResolution = {
  endpoint: string | null
  source: LaEndpointSource
}

export function resolveLaEndpointDetails(
  rawEndpoint: string | undefined,
  isProductionBuild: boolean,
): LaEndpointResolution {
  const raw = rawEndpoint?.trim()
  if (raw) {
    return { endpoint: raw.replace(/\/+$/, ''), source: 'env-override' }
  }
  if (isProductionBuild) {
    return { endpoint: PRODUCTION_LA_ENDPOINT, source: 'production-fallback' }
  }
  return { endpoint: null, source: 'missing' }
}

export function resolveLaEndpoint(
  rawEndpoint: string | undefined,
  isProductionBuild: boolean,
): string | null {
  return resolveLaEndpointDetails(rawEndpoint, isProductionBuild).endpoint
}

export function laEndpointResolution(): LaEndpointResolution {
  return resolveLaEndpointDetails(
    import.meta.env.VITE_LA_ENDPOINT as string | undefined,
    import.meta.env.PROD,
  )
}

/** Backend base URL for the la function: env override, else production in prod builds. */
export function laEndpoint(): string | null {
  return laEndpointResolution().endpoint
}
