import type {
  CollectionConfig,
  CollectionSlug,
  Config,
  GlobalConfig,
  GlobalSlug,
  Plugin,
} from 'payload'
import type { Dispatcher } from '../../core/types.js'
import { isAbsoluteUri } from '../../core/uri.js'
import { type EffectiveModel, resolveEffectiveConfig } from './effective-config.js'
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
import {
  createRevalidateMediaDependentsAfterChange,
  createRevalidateMediaDependentsBeforeDelete,
} from './media/revalidate-media-dependents.js'
import {
  mirrorPublishAllLocalesFlagsToReq,
  preserveLocalesOnPublishAll,
  restoreLocalesAfterPublishAll,
} from './publish-all/index.js'
import type { PayloadCacheInvalidationOptions } from './revalidation-custom.js'
import { createPayloadWebhookDispatcher, type PayloadWebhookConfig } from './webhooks.js'

const REVALIDATION_PLUGIN_APPLIED = Symbol('revalidation plugin applied')
type ConfigWithRevalidationMarker = Config & {
  [REVALIDATION_PLUGIN_APPLIED]?: true
}

export type MediaPluginConfig =
  | false
  | CollectionConfig
  | {
      collection: CollectionConfig
      excludeFields?: string[]
    }

/** `true`/`false` or per-model options. */
export type PayloadModelOptions = boolean | PayloadCacheInvalidationOptions

type PayloadDeliveryConfig =
  | { webhooks: PayloadWebhookConfig; dispatcher?: never }
  | { dispatcher: Dispatcher; webhooks?: never }

export type PayloadCacheInvalidationPluginConfig = {
  /** Stable absolute CloudEvents source URI for this producer. */
  source: string
  /** Optional absolute CloudEvents schema URI attached to emitted events. */
  dataschema?: string
  /**
   * Upload collection for media dependency handling. Omitted: detected automatically
   * (the only upload collection, or the one named `media`). `false` turns it off.
   */
  media?: MediaPluginConfig
  enabled?: boolean
  /** Ignored when deciding whether public content changed; combined with every other list. */
  excludeFields?: string[]
  /**
   * `true` selects every model except authentication and Payload system collections;
   * a record opts models in or out one by one. Omitted: only models enabled locally.
   */
  collections?: true | Partial<Record<CollectionSlug, PayloadModelOptions>>
  globals?: true | Partial<Record<GlobalSlug, PayloadModelOptions>>
  /** Models that never take part, whatever else enables them. */
  exclude?: {
    collections?: readonly CollectionSlug[]
    globals?: readonly GlobalSlug[]
  }
} & PayloadDeliveryConfig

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

const toRecord = (map: ReadonlyMap<string, EffectiveModel>): Record<string, EffectiveModel> =>
  Object.fromEntries(map)

/**
 * Payload plugin: model configuration → events → delivery.
 * Opt-in per model (`collections`, `globals` or `custom.cacheInvalidation`). Fail-open on dispatch.
 */
export function cacheInvalidation(config: PayloadCacheInvalidationPluginConfig): Plugin {
  const enabled = config.enabled !== false
  if (!isAbsoluteUri(config.source)) {
    throw new TypeError('cacheInvalidation: source must be an absolute URI')
  }
  if (config.dataschema !== undefined && !isAbsoluteUri(config.dataschema)) {
    throw new TypeError('cacheInvalidation: dataschema must be an absolute URI')
  }
  if (enabled) {
    const hasWebhooks = config.webhooks !== undefined
    const hasDispatcher = config.dispatcher !== undefined
    if (hasWebhooks === hasDispatcher) {
      throw new TypeError('cacheInvalidation: configure exactly one of webhooks or dispatcher')
    }
    if (hasDispatcher && typeof config.dispatcher?.dispatch !== 'function') {
      throw new TypeError('cacheInvalidation: dispatcher must implement Dispatcher')
    }
  }

  return (incoming: Config): Config => {
    if (!enabled) return incoming
    if ((incoming as ConfigWithRevalidationMarker)[REVALIDATION_PLUGIN_APPLIED]) {
      throw new Error('cacheInvalidation: plugin is already applied to this Payload config')
    }

    const effective = resolveEffectiveConfig(incoming, config)
    const dispatcher =
      config.dispatcher ?? createPayloadWebhookDispatcher(config.webhooks, effective)
    const hookOptions: RevalidationHookOptions = {
      source: config.source,
      ...(config.dataschema === undefined ? {} : { dataschema: config.dataschema }),
      collections: toRecord(effective.collections),
      globals: toRecord(effective.globals),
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
    const mediaOptions = effective.media && { ...hookOptions, media: effective.media }
    const mediaAfterChange =
      mediaOptions && createRevalidateMediaDependentsAfterChange(dispatcher, mediaOptions)
    const mediaBeforeDelete =
      mediaOptions && createRevalidateMediaDependentsBeforeDelete(dispatcher, mediaOptions)

    const collections = (incoming.collections ?? []).map((collection: CollectionConfig) => {
      if (effective.media?.slug === collection.slug && mediaAfterChange && mediaBeforeDelete) {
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

      if (!effective.collections.has(collection.slug)) return collection

      // Every lifecycle hook a correct invalidation needs is installed; there is no opt-out.
      return {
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
          afterChange: appendRevalidationAfterChange(
            collection.hooks?.afterChange,
            restoreLocalesAfterChange,
            collectionAfterChange,
          ),
          beforeDelete: [
            captureCollectionBeforeDelete,
            ...(collection.hooks?.beforeDelete
              ? Array.isArray(collection.hooks.beforeDelete)
                ? collection.hooks.beforeDelete
                : [collection.hooks.beforeDelete]
              : []),
          ],
          afterDelete: appendHook(collection.hooks?.afterDelete, collectionAfterDelete),
        },
      }
    })

    const globals = (incoming.globals ?? []).map((global: GlobalConfig) => {
      if (!effective.globals.has(global.slug)) return global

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
