import type { CollectionSlug, GlobalSlug } from 'payload'
import type { CloudEvent } from '../../core/cloudevents.js'
import { createWebhookDispatcher } from '../../webhooks/dispatcher.js'
import type { WebhookDispatcher, WebhookDispatcherConfig } from '../../webhooks/dispatcher.js'
import type { EffectiveConfig } from './effective-config.js'

/** Deliver a model's events to a target. Collections and globals are distinct namespaces. */
export type PayloadModelFilter = {
  collections?: readonly CollectionSlug[]
  globals?: readonly GlobalSlug[]
}

export type PayloadWebhookTarget = {
  url: string
  secret: string
  /** Omit to receive every event; a model filter; or a synchronous predicate you own. */
  filter?: PayloadModelFilter | ((event: Readonly<CloudEvent>) => boolean)
}

export type PayloadWebhookConfig = Omit<WebhookDispatcherConfig, 'targets'> & {
  targets: Readonly<Record<string, PayloadWebhookTarget>>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const strings = (value: unknown, label: string): readonly string[] => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry)) {
    throw new TypeError(`${label} must be an array of non-empty strings`)
  }
  return value
}

/**
 * A routed event reaches a target when its own model matches or when a supported dependency
 * (`data.affected`, for example pages using an updated media file) matches. `affected` is only
 * read after its shape is checked.
 */
const matchesTypes =
  (types: ReadonlySet<string>) =>
  (event: Readonly<CloudEvent>): boolean => {
    if (types.has(event.type)) return true
    const data: unknown = event.data
    if (!isRecord(data) || !Array.isArray(data.affected)) return false
    return data.affected.some(
      (entry: unknown) =>
        isRecord(entry) && typeof entry.type === 'string' && types.has(entry.type),
    )
  }

const compileFilter = (
  name: string,
  filter: unknown,
  effective: EffectiveConfig,
): ((event: Readonly<CloudEvent>) => boolean) | undefined => {
  if (filter === undefined) return undefined
  if (typeof filter === 'function') return filter as (event: Readonly<CloudEvent>) => boolean
  const label = `cacheInvalidation: webhooks.targets.${name}.filter`
  if (!isRecord(filter)) throw new TypeError(`${label} must be a model filter or a function`)
  for (const key of Object.keys(filter)) {
    if (key !== 'collections' && key !== 'globals') {
      throw new TypeError(`${label} has an unsupported option "${key}"`)
    }
  }
  const types = new Set<string>()
  for (const [kind, singular] of [
    ['collections', 'collection'],
    ['globals', 'global'],
  ] as const) {
    for (const slug of strings(filter[kind], `${label}.${kind}`)) {
      if (!effective.known[kind].has(slug)) {
        throw new TypeError(`${label}.${kind} references unknown model "${slug}"`)
      }
      if (effective.excluded[kind].has(slug)) {
        throw new TypeError(`${label}.${kind} references excluded model "${slug}"`)
      }
      if (!effective.emitting[kind].has(slug)) {
        throw new TypeError(
          `${label}.${kind} references "${slug}", which does not emit events; enable it first`,
        )
      }
      types.add(`payload.${singular}.${slug}`)
    }
  }
  if (types.size === 0) throw new TypeError(`${label} selects no models`)
  return matchesTypes(types)
}

/** Build the native dispatcher, translating model filters into generic event predicates. */
export const createPayloadWebhookDispatcher = (
  config: PayloadWebhookConfig,
  effective: EffectiveConfig,
): WebhookDispatcher => {
  if (!isRecord(config) || !isRecord(config.targets)) {
    throw new TypeError('cacheInvalidation: webhooks.targets must be a record of named targets')
  }
  const targets: WebhookDispatcherConfig['targets'] = {}
  for (const [name, target] of Object.entries(config.targets)) {
    if (!isRecord(target)) {
      throw new TypeError(`cacheInvalidation: webhooks.targets.${name} must be an object`)
    }
    const { filter, ...rest } = target as PayloadWebhookTarget
    const compiled = compileFilter(name, filter, effective)
    targets[name] = { ...rest, ...(compiled ? { filter: compiled } : {}) }
  }
  return createWebhookDispatcher({ ...config, targets })
}
