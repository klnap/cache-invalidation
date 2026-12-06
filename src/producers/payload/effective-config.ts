import type { CollectionConfig, Config, GlobalConfig } from 'payload'
import { normalizeExcludeFields } from './exclude-fields.js'
import { resolveMediaSlug } from './media/resolve-media-slug.js'
import {
  assertNoHookSelection,
  type PayloadCacheInvalidationOptions,
  readCacheInvalidationCustom,
} from './revalidation-custom.js'

/** `true` selects every model that is safe to select automatically. */
export type ModelSelection =
  | true
  | Readonly<Record<string, boolean | PayloadCacheInvalidationOptions | undefined>>

export type MediaSelection =
  | false
  | CollectionConfig
  | { collection: CollectionConfig; excludeFields?: string[] }

export type EffectiveConfigInput = {
  excludeFields?: readonly string[]
  collections?: ModelSelection
  globals?: ModelSelection
  exclude?: { collections?: readonly string[]; globals?: readonly string[] }
  media?: MediaSelection
}

/** Options with every layer already combined; consumers never re-read `custom`. */
export type EffectiveModel = PayloadCacheInvalidationOptions & { excludeFields: string[] }

export type EffectiveConfig = {
  /** Models with ordinary lifecycle hooks. */
  collections: ReadonlyMap<string, EffectiveModel>
  globals: ReadonlyMap<string, EffectiveModel>
  /** Upload collection handled by media dependency hooks, when that path is active. */
  media: { slug: string; model: EffectiveModel } | undefined
  /** Every model that can appear as an event type, ordinary or through media handling. */
  emitting: { collections: ReadonlySet<string>; globals: ReadonlySet<string> }
  excluded: { collections: ReadonlySet<string>; globals: ReadonlySet<string> }
  known: { collections: ReadonlySet<string>; globals: ReadonlySet<string> }
}

type Status = 'excluded' | 'disabled' | 'enabled' | 'unset'
type Kind = 'collection' | 'global'

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const isAuthCollection = (resource: CollectionConfig | GlobalConfig): boolean =>
  'auth' in resource && Boolean(resource.auth)

/** Collection slugs Payload reserves for its own bookkeeping. */
const isSystemSlug = (slug: string): boolean => slug.startsWith('payload-')

const fieldsOf = (options: unknown): readonly string[] =>
  isPlainRecord(options) && Array.isArray(options.excludeFields)
    ? options.excludeFields.filter((field): field is string => typeof field === 'string')
    : []

const resolveModel = (
  kind: Kind,
  resource: CollectionConfig | GlobalConfig,
  selection: ModelSelection | undefined,
  excluded: ReadonlySet<string>,
  globalExcludeFields: readonly string[],
  extraExcludeFields: readonly string[] = [],
): { status: Status; model: EffectiveModel } => {
  const { slug } = resource
  const central =
    selection === true || selection === undefined || !Object.hasOwn(selection, slug)
      ? undefined
      : selection[slug]
  assertNoHookSelection(central, `${kind} "${slug}" central options`)
  const local = readCacheInvalidationCustom(resource.custom)
  assertNoHookSelection(local, `${kind} "${slug}" custom.cacheInvalidation`)

  const centralOptions = isPlainRecord(central) ? (central as PayloadCacheInvalidationOptions) : {}
  const localOptions = isPlainRecord(local) ? (local as PayloadCacheInvalidationOptions) : {}
  const model: EffectiveModel = {
    ...centralOptions,
    ...localOptions,
    excludeFields: normalizeExcludeFields([
      ...globalExcludeFields,
      ...extraExcludeFields,
      ...fieldsOf(centralOptions),
      ...fieldsOf(localOptions),
    ]),
  }
  delete model.enabled

  // Absolute precedence: nothing below can re-enable an excluded model.
  if (excluded.has(slug)) return { status: 'excluded', model }

  let status: Status = 'unset'
  if (selection === true) {
    status =
      kind === 'collection' && (isAuthCollection(resource) || isSystemSlug(slug))
        ? 'unset'
        : 'enabled'
  }
  if (central === true || (isPlainRecord(central) && central.enabled !== false)) status = 'enabled'
  if (central === false || (isPlainRecord(central) && central.enabled === false))
    status = 'disabled'
  // A local entry is the closest to the model, so it overrides the central one.
  if (local === true || (isPlainRecord(local) && local.enabled !== false)) status = 'enabled'
  if (local === false || (isPlainRecord(local) && local.enabled === false)) status = 'disabled'
  return { status, model }
}

/**
 * The single source of truth for which models take part and with which options. Hooks, media
 * dependency discovery and routing validation all read this result.
 *
 * Precedence: global exclusion > local `custom` > central options > automatic selection.
 * `excludeFields` lists from every layer are combined, never replaced.
 */
export const resolveEffectiveConfig = (
  incoming: Pick<Config, 'collections' | 'globals'>,
  input: EffectiveConfigInput,
): EffectiveConfig => {
  const collectionsInput = incoming.collections ?? []
  const globalsInput = incoming.globals ?? []
  const excluded = {
    collections: new Set(input.exclude?.collections ?? []),
    globals: new Set(input.exclude?.globals ?? []),
  }
  const known = {
    collections: new Set(collectionsInput.map(({ slug }) => slug)),
    globals: new Set(globalsInput.map(({ slug }) => slug)),
  }
  for (const [kind, slugs] of [
    ['collections', excluded.collections],
    ['globals', excluded.globals],
  ] as const) {
    for (const slug of slugs) {
      if (!known[kind].has(slug)) {
        throw new TypeError(`cacheInvalidation: exclude.${kind} references unknown model "${slug}"`)
      }
    }
  }
  for (const [kind, selection] of [
    ['collections', input.collections],
    ['globals', input.globals],
  ] as const) {
    if (selection === undefined || selection === true) continue
    for (const slug of Object.keys(selection)) {
      if (!known[kind].has(slug)) {
        throw new TypeError(`cacheInvalidation: ${kind} references unknown model "${slug}"`)
      }
    }
  }

  const globalFields = normalizeExcludeFields(input.excludeFields ?? [])
  const mediaOverride =
    input.media === undefined || input.media === false
      ? undefined
      : 'collection' in input.media
        ? input.media.collection
        : input.media
  const mediaFields =
    input.media && 'collection' in input.media
      ? normalizeExcludeFields(input.media.excludeFields ?? [])
      : []
  const mediaSlug =
    input.media === false
      ? undefined
      : resolveMediaSlug({ collections: collectionsInput }, mediaOverride)

  const collections = new Map<string, EffectiveModel>()
  let media: EffectiveConfig['media']
  for (const collection of collectionsInput) {
    const isMedia = collection.slug === mediaSlug
    const resolved = resolveModel(
      'collection',
      collection,
      input.collections,
      excluded.collections,
      globalFields,
      isMedia ? mediaFields : [],
    )
    if (isMedia && resolved.status !== 'excluded' && resolved.status !== 'disabled') {
      // Dependency handling emits the media event itself, so it replaces the ordinary hook.
      media = { slug: collection.slug, model: resolved.model }
      continue
    }
    if (resolved.status === 'enabled') collections.set(collection.slug, resolved.model)
  }

  const globals = new Map<string, EffectiveModel>()
  for (const global of globalsInput) {
    const resolved = resolveModel('global', global, input.globals, excluded.globals, globalFields)
    if (resolved.status === 'enabled') globals.set(global.slug, resolved.model)
  }

  return {
    collections,
    globals,
    media,
    emitting: {
      collections: new Set([...collections.keys(), ...(media ? [media.slug] : [])]),
      globals: new Set(globals.keys()),
    },
    excluded,
    known,
  }
}
