export type RevalidationSnapshot = Record<string, unknown>
export type RevalidationProjectionContext = {
  data: RevalidationSnapshot
  locale: string
  operation: 'create' | 'update' | 'delete'
  resource: string
}
export type RevalidationFilterContext = {
  before: RevalidationSnapshot | null
  after: RevalidationSnapshot | null
  locale: string
  operation: 'create' | 'update' | 'delete'
  resource: string
}

export type PayloadCacheInvalidationOptions = {
  enabled?: boolean
  /**
   * Fields ignored only when deciding whether public content changed. Global, central and local
   * lists are combined; this is not a redaction or access-control mechanism.
   */
  excludeFields?: string[]
  filter?: (change: RevalidationFilterContext) => boolean
  projection?: (context: RevalidationProjectionContext) => RevalidationSnapshot
}

/** Shape for collection/global `custom.cacheInvalidation`. */
export type PayloadCacheInvalidationCustom = false | true | PayloadCacheInvalidationOptions

const readEntry = (custom: unknown): unknown =>
  custom && typeof custom === 'object'
    ? (custom as Record<string, unknown>).cacheInvalidation
    : undefined

/** Lifecycle hook selection was removed in 0.5.0; fail loudly instead of ignoring it. */
export const assertNoHookSelection = (entry: unknown, where: string): void => {
  if (entry && typeof entry === 'object' && Object.hasOwn(entry, 'hooks')) {
    throw new TypeError(
      `cacheInvalidation: ${where} sets "hooks", which was removed in 0.5.0; the plugin installs every required lifecycle hook. Use "filter" to ignore operations.`,
    )
  }
}

export const readCacheInvalidationCustom = (
  custom: unknown,
): PayloadCacheInvalidationCustom | undefined => {
  const entry = readEntry(custom)
  if (entry === false || entry === true) return entry
  if (!entry || typeof entry !== 'object') return undefined
  return entry as PayloadCacheInvalidationOptions
}
