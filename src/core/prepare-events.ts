import { validateCloudEvent, type CloudEvent } from './cloudevents.js'
import { CacheForbiddenError, CacheSchemaError, CacheSourceError } from './errors.js'
import { copyJsonValue, measureJsonValue } from './json-value.js'
import { validateStandardSchema, type StandardSchemaMap } from './standard-schema.js'

const MAX_CANONICAL_DEPTH = 64

const json = (value: unknown, depth = 0): string => {
  if (depth > MAX_CANONICAL_DEPTH) throw new CacheSchemaError('Event data is nested too deeply')
  if (Array.isArray(value)) return `[${value.map((item) => json(item, depth + 1)).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${json(Reflect.get(value, key), depth + 1)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/** Binary and JSON `data` never share a representation, so `[1]` bytes differ from `{"0":1}`. */
const canonicalEvent = (event: CloudEvent): string => {
  const { data, ...attributes } = event
  const tail =
    data instanceof Uint8Array ? `b:${Array.from(data).join(',')}` : `j:${json(data ?? null)}`
  return `${json(attributes)}\0${data === undefined ? 'n' : tail}`
}

export type PrepareEventsConfig = {
  allowedSources?: readonly string[]
  schemas?: StandardSchemaMap
}

export type PreparedEvents = {
  events: CloudEvent[]
  ignoredEventIds: string[]
}

/**
 * Shared batch preparation for every ingestion path: source policy, identity de-duplication
 * (`source` + `id`), conflict detection, and local Standard Schema validation. Nothing is
 * executed here; any failure rejects the whole batch.
 */
export const prepareEvents = async (
  input: readonly CloudEvent[],
  config: PrepareEventsConfig,
  unknownSchemaBehavior: 'preserve' | 'ignore',
): Promise<PreparedEvents> => {
  const unique = new Map<string, CloudEvent>()
  for (const event of input) {
    if (config.allowedSources && !config.allowedSources.includes(event.source)) {
      throw new CacheForbiddenError('Disallowed event source')
    }
    const key = `${event.source}\0${event.id}`
    const prior = unique.get(key)
    // Canonical forms are only needed to compare two events that share an identity.
    if (prior && canonicalEvent(prior) !== canonicalEvent(event)) {
      throw new CacheSchemaError('Conflicting CloudEvents share the same source and id')
    }
    if (!prior) unique.set(key, event)
  }

  const schemas = config.schemas ?? Object.create(null)
  const hasSchemas = Object.keys(schemas).length > 0
  const events: CloudEvent[] = []
  const ignoredEventIds: string[] = []
  for (const event of unique.values()) {
    const schema = Object.hasOwn(schemas, event.type) ? schemas[event.type] : undefined
    if (schema) {
      const data = await validateStandardSchema(schema, event.data)
      const { data_base64: _dataBase64, ...attributes } = event
      events.push({ ...attributes, data } as CloudEvent)
    } else if (unknownSchemaBehavior === 'ignore' && hasSchemas) {
      ignoredEventIds.push(event.id)
    } else {
      events.push(event)
    }
  }
  return { events, ignoredEventIds }
}

const normalizedBatches = new WeakMap<readonly CloudEvent[], NormalizeLimits>()

/** Record that a batch passed envelope validation under these limits. */
export const markNormalized = (
  events: CloudEvent[],
  limits: NormalizeLimits,
): readonly CloudEvent[] => {
  Object.freeze(events)
  normalizedBatches.set(events, limits)
  return events
}

/** True only when the batch was validated under limits at least as strict as `limits`. */
export const isNormalizedWithin = (
  events: readonly CloudEvent[],
  limits: NormalizeLimits,
): boolean => {
  const applied = normalizedBatches.get(events)
  return (
    applied !== undefined &&
    applied.maxEvents <= limits.maxEvents &&
    applied.maxNormalizedBytes <= limits.maxNormalizedBytes
  )
}

const plainBatches = new WeakSet<readonly CloudEvent[]>()

/**
 * Record that a batch came from `JSON.parse` and the CloudEvents parser: plain data, valid
 * envelopes, size not yet measured. A consumer measures it instead of copying it again.
 */
export const markPlain = (events: CloudEvent[]): readonly CloudEvent[] => {
  plainBatches.add(events)
  return events
}

export const isPlain = (events: readonly CloudEvent[]): boolean => plainBatches.has(events)

/** Apply the event count and normalized size limits to a plain batch without copying it. */
export const measureEvents = (events: readonly CloudEvent[], limits: NormalizeLimits): void => {
  if (events.length > limits.maxEvents) {
    throw new CacheSourceError(`Too many events (max ${limits.maxEvents})`)
  }
  const counter = { used: 0 }
  try {
    for (const event of events) measureJsonValue(event, counter, limits.maxNormalizedBytes)
  } catch (error) {
    if (error instanceof RangeError) throw new CacheSourceError('Normalized events too large')
    if (error instanceof TypeError) throw new CacheSchemaError('Invalid normalized event data')
    throw error
  }
}

export type NormalizeLimits = { maxEvents: number; maxNormalizedBytes: number }

/**
 * Turn untrusted adapter or decoder output into validated CloudEvents. Copies plain data only
 * (no getters run), enforces the event count and normalized size limits, then applies the
 * CloudEvents envelope rules, so custom ingress meets the same contract as parsed JSON.
 */
export const normalizeEvents = (value: unknown, limits: NormalizeLimits): CloudEvent[] => {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new CacheSchemaError('Normalized events must be an array')
  }
  if (value.length > limits.maxEvents) {
    throw new CacheSourceError(`Too many events (max ${limits.maxEvents})`)
  }
  const counter = { used: 0 }
  const events: CloudEvent[] = []
  try {
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !('value' in descriptor)) {
        throw new CacheSchemaError('Normalized events must not be sparse or contain accessors')
      }
      const raw: unknown = descriptor.value
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new CacheSchemaError('CloudEvent must be a JSON object')
      }
      const dataDescriptor = Object.getOwnPropertyDescriptor(raw, 'data')
      if (dataDescriptor && !('value' in dataDescriptor)) {
        throw new CacheSchemaError('CloudEvent data must be a data property')
      }
      const attributes: Record<string, unknown> = {}
      const copied = copyJsonValue(withoutData(raw), {
        counter,
        maxBytes: limits.maxNormalizedBytes,
      }) as Record<string, unknown>
      Object.assign(attributes, copied)
      if (dataDescriptor) {
        attributes.data = copyJsonValue(dataDescriptor.value, {
          allowBytes: true,
          counter,
          maxBytes: limits.maxNormalizedBytes,
        })
      }
      events.push(validateCloudEvent(attributes))
    }
  } catch (error) {
    if (error instanceof RangeError) throw new CacheSourceError('Normalized events too large')
    if (error instanceof TypeError) throw new CacheSchemaError('Invalid normalized event data')
    throw error
  }
  return events
}

const withoutData = (raw: object): object => {
  const copy: Record<string, unknown> = {}
  for (const key of Reflect.ownKeys(raw)) {
    if (key === 'data') continue
    const descriptor = Object.getOwnPropertyDescriptor(raw, key)
    if (typeof key !== 'string' || !descriptor || !('value' in descriptor)) {
      throw new TypeError('Event must contain only string-keyed data properties')
    }
    if (descriptor.enumerable) copy[key] = descriptor.value
  }
  return copy
}
