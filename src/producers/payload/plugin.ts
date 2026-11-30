import type { CollectionConfig, Config, GlobalConfig, Plugin } from 'payload'
import type { Dispatcher, DispatchInput, DispatchOutcome } from '../../core/types.js'
import { isAbsoluteUri } from '../../core/uri.js'
import { type HttpDispatcherConfig, http } from '../../dispatchers/http/index.js'
import { normalizeExcludeFields } from './exclude-fields.js'
import {
  createCaptureCollectionPublicBeforeChange,
  createCaptureCollectionPublicBeforeDelete,
  createCaptureGlobalPublicBeforeChange,
} from './lifecycle/public-snapshots.js'
import {
  createCollectionRevalidateAfterChange,
  createCollectionRevalidateAfterDelete,
  createGlobalRevalidateAfterChange,
  type RevalidationHookOptions,
} from './lifecycle/revalidate.js'
import { resolveMediaSlug } from './media/resolve-media-slug.js'
import {
  createRevalidateMediaDependentsAfterChange,
  createRevalidateMediaDependentsBeforeDelete,
} from './media/revalidate-media-dependents.js'
import {
  mirrorPublishAllLocalesFlagsToReq,
  preserveLocalesOnPublishAll,
  restoreLocalesAfterPublishAll,
} from './publish-all/index.js'
import {
  normalizeCollectionRevalidation,
  normalizeGlobalRevalidation,
  normalizeResourceMap,
  type PayloadCacheInvalidationOptions,
} from './revalidation-custom.js'

const REVALIDATION_PLUGIN_APPLIED = Symbol('revalidation plugin applied')
type ConfigWithRevalidationMarker = Config & {
  [REVALIDATION_PLUGIN_APPLIED]?: true
}

export type DispatcherConfig = Dispatcher | HttpDispatcherConfig
export type DispatcherSelection =
  | DispatcherConfig
  | { default: DispatcherConfig; fallback?: DispatcherConfig }

export type MediaPluginConfig =
  | CollectionConfig
  | {
      collection: CollectionConfig
      excludeFields?: string[]
    }

export type PluginSchemaExcludeConfig = boolean | PayloadCacheInvalidationOptions

export type PayloadCacheInvalidationPluginConfig = {
  dispatcher: DispatcherSelection
  /** Stable absolute CloudEvents source URI for this producer. */
  source: string
  /** Optional absolute CloudEvents schema URI attached to emitted events. */
  dataschema?: string
  /**
   * Upload collection for media-dependent hooks (optional).
   * Omitted → auto: only upload collection, or slug `media` among uploads.
   */
  media?: MediaPluginConfig
  enabled?: boolean
  /** Default exclude list when schema and per-slug plugin entries omit `excludeFields`. */
  excludeFields?: string[]
  /** Per collection slug. Local `custom.cacheInvalidation` overrides these options. */
  collections?: Record<string, PluginSchemaExcludeConfig>
  /** Per global slug. Local `custom.cacheInvalidation` overrides these options. */
  globals?: Record<string, PluginSchemaExcludeConfig>
}

const resolveDispatcherConfig = (selection: DispatcherConfig): Dispatcher => {
  if ('dispatch' in selection && typeof selection.dispatch === 'function') return selection
  if ('targets' in selection && selection.targets && typeof selection.targets === 'object') {
    return http(selection)
  }
  throw new TypeError(
    'cacheInvalidation: dispatcher must implement Dispatcher or HTTP config contract',
  )
}

const resolveDispatcher = (selection: DispatcherSelection): Dispatcher => {
  if ('default' in selection) {
    const primary = resolveDispatcherConfig(selection.default)
    const fallback = selection.fallback ? resolveDispatcherConfig(selection.fallback) : undefined
    if (!fallback) return primary

    return {
      async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
        try {
          const first = await primary.dispatch(input)
          if (first.status === 'accepted') return first
          if (first.status === 'unknown' || first.status === 'rejected') return first
          return fallback.dispatch(input)
        } catch {
          return fallback.dispatch(input)
        }
      },
    }
  }
  return resolveDispatcherConfig(selection)
}

const appendHook = <T>(existing: T[] | T | undefined, hook: T): T[] => {
  if (!existing) return [hook]
  return Array.isArray(existing) ? [...existing, hook] : [existing, hook]
}

const prependHook = <T>(existing: T[] | T | undefined, hook: T): T[] => {
  if (!existing) return [hook]
  return Array.isArray(existing) ? [hook, ...existing] : [hook, existing]
}

/** User hooks, then publish-all locale restore, then revalidation dispatch. */
const appendRevalidationAfterChange = <T>(
  existing: T[] | T | undefined,
  restore: T,
  revalidate: T,
): T[] => {
  const base = !existing ? [] : Array.isArray(existing) ? [...existing] : [existing]
  return [...base, restore, revalidate]
}

const resolveMediaPluginConfig = (media?: MediaPluginConfig) => {
  if (!media) return { collection: undefined, excludeFields: undefined }
  if ('collection' in media) {
    return {
      collection: media.collection,
      excludeFields: media.excludeFields,
    }
  }
  return { collection: media, excludeFields: undefined }
}

const validateRevalidationExcludeFieldsOnConfig = (
  collections: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>,
  globals: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>,
  pluginExcludeFields?: readonly string[],
  mediaPluginExcludeFields?: readonly string[],
): void => {
  if (pluginExcludeFields?.length) normalizeExcludeFields(pluginExcludeFields)
  if (mediaPluginExcludeFields?.length) normalizeExcludeFields(mediaPluginExcludeFields)
  for (const options of [...Object.values(collections), ...Object.values(globals)]) {
    if (options !== true && options.excludeFields) normalizeExcludeFields(options.excludeFields)
  }
}

/**
 * Payload plugin: `custom.cacheInvalidation` on collections/globals → events → dispatcher.
 * Opt-in via `custom.cacheInvalidation` (like draftMode). Fail-open on dispatch.
 */
export function cacheInvalidation(config: PayloadCacheInvalidationPluginConfig): Plugin {
  const enabled = config.enabled !== false
  const resolvedDispatcher = resolveDispatcher(config.dispatcher)
  if (!isAbsoluteUri(config.source)) {
    throw new TypeError('cacheInvalidation: source must be an absolute URI')
  }
  if (config.dataschema !== undefined && !isAbsoluteUri(config.dataschema)) {
    throw new TypeError('cacheInvalidation: dataschema must be an absolute URI')
  }
  const dispatcher = resolvedDispatcher
  const pluginExcludeFields = config.excludeFields
  const { collection: mediaCollectionOverride, excludeFields: mediaPluginExcludeFields } =
    resolveMediaPluginConfig(config.media)
  const mediaHookOptions = {
    source: config.source,
    ...(config.dataschema === undefined ? {} : { dataschema: config.dataschema }),
    pluginExcludeFields,
    pluginCollectionExcludeFields: undefined,
    mediaPluginExcludeFields,
  }

  return (incoming: Config): Config => {
    if (!enabled) return incoming
    if ((incoming as ConfigWithRevalidationMarker)[REVALIDATION_PLUGIN_APPLIED]) {
      throw new Error('cacheInvalidation: plugin is already applied to this Payload config')
    }

    const mediaSlug = resolveMediaSlug(incoming, mediaCollectionOverride)

    const collectionOptions = normalizeResourceMap(config.collections, incoming.collections ?? [])
    const globalOptions = normalizeResourceMap(config.globals, incoming.globals ?? [])
    validateRevalidationExcludeFieldsOnConfig(
      collectionOptions,
      globalOptions,
      pluginExcludeFields,
      mediaPluginExcludeFields,
    )
    const hookOptions: RevalidationHookOptions = {
      source: config.source,
      ...(config.dataschema === undefined ? {} : { dataschema: config.dataschema }),
      pluginExcludeFields,
      collections: collectionOptions,
      globals: globalOptions,
    }

    const mirrorPublishAllLocalesToReq = mirrorPublishAllLocalesFlagsToReq()
    const preserveLocalesBeforeChange = preserveLocalesOnPublishAll()
    const restoreLocalesAfterChange = restoreLocalesAfterPublishAll()
    const collectionAfterChange = createCollectionRevalidateAfterChange(dispatcher, hookOptions)
    const collectionAfterDelete = createCollectionRevalidateAfterDelete(dispatcher, hookOptions)
    const captureCollectionBeforeChange = createCaptureCollectionPublicBeforeChange()
    const captureCollectionBeforeDelete = createCaptureCollectionPublicBeforeDelete()
    const captureGlobalBeforeChange = createCaptureGlobalPublicBeforeChange()
    const globalAfterChange = createGlobalRevalidateAfterChange(dispatcher, hookOptions)
    const mediaRevalidationOptions = {
      ...mediaHookOptions,
      pluginCollectionExcludeFields: Object.fromEntries(
        Object.entries(collectionOptions).flatMap(([slug, options]) =>
          options !== true && options.excludeFields ? [[slug, options.excludeFields]] : [],
        ),
      ),
      collections: collectionOptions,
    }
    const mediaAfterChange = createRevalidateMediaDependentsAfterChange(
      dispatcher,
      mediaRevalidationOptions,
    )
    const mediaBeforeDelete = createRevalidateMediaDependentsBeforeDelete(
      dispatcher,
      config.source,
      mediaRevalidationOptions,
    )

    const collections = (incoming.collections ?? []).map((collection: CollectionConfig) => {
      if (mediaSlug && collection.slug === mediaSlug) {
        return {
          ...collection,
          hooks: {
            ...collection.hooks,
            beforeChange: [
              captureCollectionBeforeChange,
              ...(collection.hooks?.beforeChange
                ? Array.isArray(collection.hooks.beforeChange)
                  ? collection.hooks.beforeChange
                  : [collection.hooks.beforeChange]
                : []),
            ],
            afterChange: appendHook(collection.hooks?.afterChange, mediaAfterChange),
            beforeDelete: [
              captureCollectionBeforeDelete,
              ...(collection.hooks?.beforeDelete
                ? Array.isArray(collection.hooks.beforeDelete)
                  ? collection.hooks.beforeDelete
                  : [collection.hooks.beforeDelete]
                : []),
              mediaBeforeDelete,
            ],
          },
        }
      }

      const meta = collectionOptions[collection.slug]
      if (!meta) return collection

      const opts = normalizeCollectionRevalidation(meta)
      let next = {
        ...collection,
        hooks: {
          ...collection.hooks,
          beforeOperation: prependHook(
            collection.hooks?.beforeOperation,
            mirrorPublishAllLocalesToReq,
          ),
          beforeChange: [
            captureCollectionBeforeChange,
            ...prependHook(collection.hooks?.beforeChange, preserveLocalesBeforeChange),
          ],
        },
      }
      if (opts.hooks.includes('afterChange')) {
        next = {
          ...next,
          hooks: {
            ...next.hooks,
            afterChange: appendRevalidationAfterChange(
              next.hooks?.afterChange,
              restoreLocalesAfterChange,
              collectionAfterChange,
            ),
          },
        }
      }
      if (opts.hooks.includes('afterDelete')) {
        next = {
          ...next,
          hooks: {
            ...next.hooks,
            beforeDelete: [
              captureCollectionBeforeDelete,
              ...(next.hooks?.beforeDelete
                ? Array.isArray(next.hooks.beforeDelete)
                  ? next.hooks.beforeDelete
                  : [next.hooks.beforeDelete]
                : []),
            ],
            afterDelete: appendHook(next.hooks?.afterDelete, collectionAfterDelete),
          },
        }
      }
      return next
    })

    const globals = (incoming.globals ?? []).map((global: GlobalConfig) => {
      const meta = globalOptions[global.slug]
      if (!meta) return global

      const opts = normalizeGlobalRevalidation(meta)
      if (!opts.hooks.includes('afterChange')) return global

      return {
        ...global,
        hooks: {
          ...global.hooks,
          beforeOperation: prependHook(global.hooks?.beforeOperation, mirrorPublishAllLocalesToReq),
          beforeChange: [
            captureGlobalBeforeChange,
            ...prependHook(global.hooks?.beforeChange, preserveLocalesBeforeChange),
          ],
          afterChange: appendRevalidationAfterChange(
            global.hooks?.afterChange,
            restoreLocalesAfterChange,
            globalAfterChange,
          ),
        },
      }
    })

    const nextConfig = {
      ...incoming,
      collections,
      globals,
    } as ConfigWithRevalidationMarker
    Object.defineProperty(nextConfig, REVALIDATION_PLUGIN_APPLIED, {
      value: true,
      enumerable: true,
    })
    return nextConfig
  }
}
