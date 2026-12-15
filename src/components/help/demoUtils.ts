/** Build a local ISO string for an example at a wall-clock time. */
export function demoIso(hours: number, minutes = 0, base?: Date): string {
  const date = base ? new Date(base) : new Date()
  date.setHours(hours, minutes, 0, 0)
  return date.toISOString()
}
