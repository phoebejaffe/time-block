const LOCAL_DEV_PORTS = Array.from({ length: 9 }, (_, index) => 3410 + index)
const LOCAL_LA_ORIGINS = [
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  ...LOCAL_DEV_PORTS.flatMap((port) => [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]),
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
