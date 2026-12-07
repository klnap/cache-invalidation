import { copyJsonValue } from './json-value.js'
import { createDispatchError } from './dispatch-outcome.js'
import { CLOUDEVENTS_JSON, parseCloudEvents, type CloudEvent } from './cloudevents.js'
import { isAbsoluteUri } from './uri.js'
import type { Dispatcher, DispatchOutcome, EventReference } from './types.js'

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

export type CacheInvalidationEventInput<TData = unknown> = {
  type: string
  data?: TData
  subject?: string
  datacontenttype?: string
  dataschema?: string
  extensions?: Readonly<Record<string, string | number | boolean>>
}

export type CacheInvalidationProducerConfig = {
  source: string
  dispatcher: Dispatcher
}

export type CacheInvalidationProducer = {
  emit<TData = unknown>(input: CacheInvalidationEventInput<TData>): Promise<DispatchOutcome>
}

const isPlainRecord = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const standardAttributeNames = new Set([
  'specversion',
  'id',
  'source',
  'type',
  'time',
  'subject',
  'datacontenttype',
  'dataschema',
  'data',
  'data_base64',
])

const validateExtensions = (
  extensions: CacheInvalidationEventInput['extensions'],
): Record<string, string | number | boolean> => {
  if (extensions === undefined) return {}
  if (typeof extensions !== 'object' || extensions === null || Array.isArray(extensions)) {
    throw new TypeError('Event extensions must be a plain object')
  }
  if (!isPlainRecord(extensions)) throw new TypeError('Event extensions must be a plain object')
  const result: Record<string, string | number | boolean> = Object.create(null)
  for (const key of Reflect.ownKeys(extensions)) {
    if (typeof key !== 'string') throw new TypeError('Event extension names must be strings')
    if (!/^[a-z0-9]{1,20}$/.test(key) || standardAttributeNames.has(key)) {
      throw new TypeError(`Invalid CloudEvents extension name "${key}"`)
    }
    const descriptor = Object.getOwnPropertyDescriptor(extensions, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
      throw new TypeError('Event extensions must contain enumerable data properties')
    }
    const value = descriptor.value
    if (
      typeof value !== 'string' &&
      typeof value !== 'boolean' &&
      !(typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new TypeError(
        `CloudEvents extension "${key}" must be a string, boolean, or finite number`,
      )
    }
    result[key] = value
  }
  return result
}

const createEvent = <TData>(
  source: string,
  input: CacheInvalidationEventInput<TData>,
): CloudEvent<TData> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError('emit() requires an event object')
  }
  if (typeof input.type !== 'string' || input.type.length === 0) {
    throw new TypeError('Event type must be a non-empty string')
  }
  const dataDescriptor = Object.getOwnPropertyDescriptor(input, 'data')
  if (dataDescriptor && !('value' in dataDescriptor)) {
    throw new TypeError('Event data must be a data property')
  }
  const hasData = dataDescriptor !== undefined
  // Validate and snapshot in one pass, below an event-shaped root so data meets the same depth
  // contract a consumer applies. The dispatched event carries this copy, never a reread value.
  const data = hasData
    ? (copyJsonValue({ data: dataDescriptor.value }) as { data: unknown }).data
    : undefined
  const extensions = validateExtensions(input.extensions)
  const event = {
    ...extensions,
    specversion: '1.0' as const,
    id: `rev_${crypto.randomUUID()}`,
    source,
    type: input.type,
    time: new Date().toISOString(),
    ...(input.subject === undefined ? {} : { subject: input.subject }),
    ...(input.datacontenttype === undefined && hasData
      ? { datacontenttype: 'application/json' }
      : input.datacontenttype === undefined
        ? {}
        : { datacontenttype: input.datacontenttype }),
    ...(input.dataschema === undefined ? {} : { dataschema: input.dataschema }),
    ...(hasData ? { data } : {}),
  }
  return parseCloudEvents(event, CLOUDEVENTS_JSON)[0] as CloudEvent<TData>
}

/** Creates a source-bound producer that constructs one CloudEvent for each emit call. */
export const createCacheInvalidationProducer = (
  config: CacheInvalidationProducerConfig,
): CacheInvalidationProducer => {
  if (typeof config !== 'object' || config === null) {
    throw new TypeError('createCacheInvalidationProducer() requires a config object')
  }
  if (typeof config.source !== 'string' || !isAbsoluteUri(config.source)) {
    throw new TypeError('createCacheInvalidationProducer(): source must be an absolute URI')
  }
  if (!config.dispatcher || typeof config.dispatcher.dispatch !== 'function') {
    throw new TypeError('createCacheInvalidationProducer(): dispatcher must implement Dispatcher')
  }
  const { source, dispatcher } = config
  return Object.freeze({
    async emit<TData>(input: CacheInvalidationEventInput<TData>): Promise<DispatchOutcome> {
      const event = createEvent(source, input)
      try {
        return await dispatcher.dispatch({ events: [event] })
      } catch {
        const eventReference: EventReference = { source, id: event.id }
        return {
          status: 'unknown',
          results: [],
          event: eventReference,
          error: createDispatchError(
            'DISPATCHER_THREW',
            'The dispatcher threw; remote delivery outcome is unknown.',
          ),
        }
      }
    },
  })
}
