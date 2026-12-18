const LOCAL_LA_ORIGINS = [
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'http://localhost:3410',
  'http://127.0.0.1:3410',
]

export function resolveLaOrigins(envValue) {
  const configured = (envValue || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return new Set([
    ...LOCAL_LA_ORIGINS,
    ...(configured.length ? configured : ['https://timeblock.day']),
  ])
}
