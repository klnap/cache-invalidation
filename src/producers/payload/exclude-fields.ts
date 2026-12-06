export const normalizeExcludeFields = (paths: readonly string[]): string[] => {
  const seen = new Set<string>()
  const normalized: string[] = []

  for (const path of paths) {
    if (typeof path !== 'string') continue
    const trimmed = path.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    normalized.push(trimmed)
  }

  return normalized
}
