const CACHE_INVALIDATION_CUSTOM_KEY = 'cacheInvalidation' as const

const cacheInvalidationEntry = (custom: unknown): Record<string, unknown> | null => {
  if (!custom || typeof custom !== 'object') return null
  const entry = (custom as Record<string, unknown>)[CACHE_INVALIDATION_CUSTOM_KEY]
  if (entry === true) return {}
  if (!entry || typeof entry !== 'object') return null
  return entry as Record<string, unknown>
}

/**
 * Reads `excludeFields` when explicitly set on `custom.cacheInvalidation` (including `[]`).
 * Ignores `enabled: false` — used for media dependents without lifecycle hooks.
 */
export function readCacheInvalidationExcludeFields(custom: unknown): string[] | undefined {
  const entry = cacheInvalidationEntry(custom)
  if (!entry || !Object.hasOwn(entry, 'excludeFields')) return undefined
  const raw = entry.excludeFields
  if (!Array.isArray(raw)) return undefined
  return raw.filter((item): item is string => typeof item === 'string')
}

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

export type PluginExcludeFieldsBySlug = Readonly<Record<string, readonly string[]>>

export type ResolveExcludeFieldsInput = {
  schemaCustom?: unknown
  pluginExcludeFields?: readonly string[]
  pluginCollectionExcludeFields?: PluginExcludeFieldsBySlug
  pluginGlobalExcludeFields?: PluginExcludeFieldsBySlug
  collectionSlug?: string
  globalSlug?: string
  mediaSchemaCustom?: unknown
  mediaPluginExcludeFields?: readonly string[]
  isMediaDependent?: boolean
}

const pluginSlugExcludeList = (
  map: PluginExcludeFieldsBySlug | undefined,
  slug: string | undefined,
): readonly string[] | undefined => {
  if (!slug || !map || !Object.hasOwn(map, slug)) return undefined
  return map[slug]
}

export const resolveExcludeFields = ({
  schemaCustom,
  pluginExcludeFields,
  pluginCollectionExcludeFields,
  pluginGlobalExcludeFields,
  collectionSlug,
  globalSlug,
  mediaSchemaCustom,
  mediaPluginExcludeFields,
  isMediaDependent,
}: ResolveExcludeFieldsInput): string[] => {
  if (isMediaDependent) {
    const mediaExplicit = readCacheInvalidationExcludeFields(mediaSchemaCustom)
    if (mediaExplicit !== undefined) {
      return normalizeExcludeFields(mediaExplicit)
    }
    const mediaCollectionSlug = collectionSlug
    const mediaPluginPerSlug = pluginSlugExcludeList(
      pluginCollectionExcludeFields,
      mediaCollectionSlug,
    )
    if (mediaPluginPerSlug !== undefined) {
      return normalizeExcludeFields(mediaPluginPerSlug)
    }
    if (mediaPluginExcludeFields?.length) {
      return normalizeExcludeFields(mediaPluginExcludeFields)
    }
    if (pluginExcludeFields?.length) {
      return normalizeExcludeFields(pluginExcludeFields)
    }
    return []
  }

  const schemaExplicit = readCacheInvalidationExcludeFields(schemaCustom)
  if (schemaExplicit !== undefined) {
    return normalizeExcludeFields(schemaExplicit)
  }

  const pluginPerSlug = pluginSlugExcludeList(
    collectionSlug ? pluginCollectionExcludeFields : pluginGlobalExcludeFields,
    collectionSlug ?? globalSlug,
  )
  if (pluginPerSlug !== undefined) {
    return normalizeExcludeFields(pluginPerSlug)
  }

  if (pluginExcludeFields?.length) {
    return normalizeExcludeFields(pluginExcludeFields)
  }

  return []
}
