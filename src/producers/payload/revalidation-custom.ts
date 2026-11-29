import type { CollectionConfig, GlobalConfig } from 'payload'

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

export type PayloadRevalidationOptions = {
  enabled?: boolean
  hooks?: Array<'afterChange' | 'afterDelete'>
  /** Fields ignored only when deciding whether public content changed. */
  excludeFields?: string[]
  filter?: (change: RevalidationFilterContext) => boolean
  projection?: (context: RevalidationProjectionContext) => RevalidationSnapshot
  /** Field used to sort adjacent documents. Defaults to Payload's `_order`. */
  orderField?: string
}

/** Shape for collection/global `custom.revalidation`. */
export type PayloadRevalidationCustom = false | true | PayloadRevalidationOptions

const readEntry = (custom: unknown): unknown =>
  custom && typeof custom === 'object'
    ? (custom as Record<string, unknown>).revalidation
    : undefined

export const readRevalidationCustom = (custom: unknown): PayloadRevalidationCustom | undefined => {
  const entry = readEntry(custom)
  if (entry === false || entry === true) return entry
  if (!entry || typeof entry !== 'object') return undefined
  return entry as PayloadRevalidationOptions
}

export type NormalizedPayloadRevalidation = Required<Pick<PayloadRevalidationOptions, 'hooks'>> &
  Omit<PayloadRevalidationOptions, 'hooks' | 'enabled'> & { enabled: boolean }

export const normalizeCollectionRevalidation = (
  value: true | PayloadRevalidationOptions,
): NormalizedPayloadRevalidation => {
  if (value === true) return { enabled: true, hooks: ['afterChange', 'afterDelete'] }
  return {
    ...value,
    enabled: value.enabled ?? true,
    hooks: value.hooks ?? ['afterChange', 'afterDelete'],
  }
}

export const normalizeGlobalRevalidation = (
  value: true | PayloadRevalidationOptions,
): NormalizedPayloadRevalidation => {
  const normalized = normalizeCollectionRevalidation(value)
  return { ...normalized, hooks: normalized.hooks.filter((hook) => hook === 'afterChange') }
}

/** Internal path type retained only for media dependency identity helpers. */
export type RevalidationIdentifierField = string
export type RevalidationIdentifier = string | readonly string[]

export type PluginSchemaExcludeFieldsEntry = { excludeFields?: string[] }
export type PluginSchemaExcludeConfig = true | false | PayloadRevalidationOptions
export type NormalizedResourceMap = Record<string, true | PayloadRevalidationOptions>

export const normalizeResourceMap = (
  central: Record<string, boolean | PayloadRevalidationOptions> | undefined,
  localResources: readonly { slug: string; custom?: unknown }[],
): NormalizedResourceMap => {
  const result: NormalizedResourceMap = Object.create(null) as NormalizedResourceMap
  for (const [slug, value] of Object.entries(central ?? {})) {
    if (value === true) result[slug] = true
    else if (value && typeof value === 'object') result[slug] = { ...value }
  }
  for (const resource of localResources) {
    const local = readRevalidationCustom(resource.custom)
    if (local === undefined) continue
    if (local === false) {
      delete result[resource.slug]
      continue
    }
    const inherited = result[resource.slug]
    if (local === true) {
      result[resource.slug] =
        inherited && inherited !== true ? { ...inherited, enabled: true } : (inherited ?? true)
      continue
    }
    result[resource.slug] = {
      ...(inherited === true ? {} : (inherited ?? {})),
      ...local,
      enabled: local.enabled ?? (inherited !== true ? inherited?.enabled : undefined) ?? true,
    }
  }
  return result
}

export type CollectionConfigForRevalidation = Pick<CollectionConfig, 'slug' | 'custom'>
export type GlobalConfigForRevalidation = Pick<GlobalConfig, 'slug' | 'custom'>
