import { Webhook } from 'standardwebhooks'
import {
  assertLimit,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_EVENTS,
  MAX_BODY_BYTES_CEILING,
  MAX_EVENTS_CEILING,
} from '../core/event-limits.js'
import {
  CLOUDEVENTS_BATCH_JSON,
  CLOUDEVENTS_JSON,
  CloudEventParseError,
  parseCloudEvents,
  type CloudEvent,
} from '../core/cloudevents.js'
import {
  CacheAdapterContractError,
  CacheAdapterTimeoutError,
  CacheConfigurationError,
  CacheForbiddenError,
  CacheMediaTypeError,
  CacheRequestError,
  CacheSchemaError,
  CacheSourceError,
} from '../core/errors.js'
import { MAX_EVENT_LEVELS, measureJsonValue, nestsDeeperThan } from '../core/json-value.js'
import {
  markNormalized,
  markPlain,
  normalizeEvents,
  prepareEvents,
} from '../core/prepare-events.js'
import type { StandardSchemaMap } from '../core/standard-schema.js'
import type { Logger } from '../core/types.js'
import { isAbsoluteUri } from '../core/uri.js'
import type {
  WebhookAdapter,
  WebhookAdapterContext,
  WebhookDecoder,
  WebhookIngressLimits,
} from './types.js'

export type WebhookReceiverConfig = WebhookIngressLimits & {
  secret?: string
  decode?: WebhookDecoder
  adapter?: WebhookAdapter
  allowedSources?: readonly string[]
  schemas?: StandardSchemaMap
  logger?: Logger
}

export type ValidatedWebhookReceiverConfig = Required<
  Pick<
    WebhookReceiverConfig,
    'maxBodyBytes' | 'bodyTimeoutMs' | 'maxEvents' | 'maxNormalizedBytes' | 'adapterTimeoutMs'
  >
> &
  WebhookReceiverConfig & { webhook?: Webhook }

export type ReceivedWebhook = {
  requestId: string
  webhookId: string
  events: readonly CloudEvent[]
  ignoredEventIds: string[]
}

type ReceiverResult = { ok: true; value: ReceivedWebhook } | { ok: false; response: Response }

/**
 * `preserve` / `ignore` prepare the batch here (source policy, de-duplication, local schemas).
 * `none` returns the authenticated, validated batch for a consumer that owns that policy.
 */
export type PrepareMode = 'preserve' | 'ignore' | 'none'

const safeLog = (
  logger: Logger | undefined,
  context: Record<string, unknown>,
  message: string,
): void => {
  try {
    logger?.error?.(context, message)
  } catch {
    // Logger callbacks do not change request authorization or response behavior.
  }
}

const response = (status: number, body: unknown, requestId: string): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
  })

const publicError = (status: number): string => {
  if (status === 401) return 'Unauthorized'
  if (status === 403) return 'Event source not allowed'
  if (status === 408) return 'Request timed out'
  if (status === 413) return 'Request limit exceeded'
  if (status === 415) return 'Unsupported content type'
  if (status === 503) return 'Service unavailable'
  if (status >= 500) return 'Internal server error'
  return 'Invalid request'
}

/** Map an ingress or consumer failure to the HTTP status the client sees. */
export const errorStatus = (error: unknown): number => {
  if (error instanceof CacheRequestError) return 401
  if (error instanceof CacheForbiddenError) return 403
  if (error instanceof CacheMediaTypeError) return 415
  if (error instanceof CacheAdapterTimeoutError) return 503
  if (error instanceof CacheAdapterContractError) return 500
  if (error instanceof CloudEventParseError) return 400
  if (error instanceof CacheSourceError) {
    if (error.message === 'Request body timed out') return 408
    if (
      error.message === 'Request body too large' ||
      error.message === 'Normalized events too large' ||
      error.message.startsWith('Too many')
    ) {
      return 413
    }
    return 400
  }
  if (error instanceof CacheSchemaError || error instanceof CacheConfigurationError) return 400
  return 500
}

const readRawBody = async (
  request: Request,
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array> => {
  const declared = request.headers.get('content-length')
  if (declared && Number(declared) > maxBytes) throw new CacheSourceError('Request body too large')
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let timedOut = false
  let timeout: ReturnType<typeof setTimeout>
  let rejectTimeout: (error: Error) => void = () => {}
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject
  })
  timeout = setTimeout(() => {
    timedOut = true
    rejectTimeout(new CacheSourceError('Request body timed out'))
    void reader.cancel().catch(() => undefined)
  }, timeoutMs)
  try {
    while (true) {
      const next = await Promise.race([reader.read(), timeoutPromise])
      if (next.done) break
      size += next.value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined)
        throw new CacheSourceError('Request body too large')
      }
      chunks.push(next.value)
    }
  } finally {
    clearTimeout(timeout!)
    if (!timedOut) reader.releaseLock()
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

const isSchema = (value: unknown): value is StandardSchemaMap[string] => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const standard = Reflect.get(value, '~standard')
  return (
    typeof standard === 'object' &&
    standard !== null &&
    typeof Reflect.get(standard, 'validate') === 'function'
  )
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

type ExtensionOutput = { events: unknown; deliveryId?: string }

/**
 * Check the shape of what application code returned. The type system does not hold for plain
 * JavaScript callers, so a malformed result is an implementation error (500), never an
 * authenticated success.
 */
const readExtensionResult = (
  value: unknown,
  allowedReasons: readonly string[],
  allowDeliveryId: boolean,
): ExtensionOutput => {
  if (!isPlainRecord(value)) {
    throw new CacheAdapterContractError('Adapter result must be an object')
  }
  const read = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  }
  const ok = read('ok')
  if (ok === false) {
    const reason = read('reason')
    if (typeof reason !== 'string' || !allowedReasons.includes(reason)) {
      throw new CacheAdapterContractError('Adapter result has an invalid reason')
    }
    if (reason === 'unauthorized') throw new CacheRequestError('Adapter rejected the request')
    if (reason === 'forbidden') throw new CacheForbiddenError('Adapter forbade the request')
    if (reason === 'unsupported-media-type') {
      throw new CacheMediaTypeError('Adapter does not support this content')
    }
    throw new CacheSchemaError('Adapter rejected the event')
  }
  if (ok !== true) throw new CacheAdapterContractError('Adapter result.ok must be a boolean')
  const allowedKeys = allowDeliveryId ? ['ok', 'events', 'deliveryId'] : ['ok', 'events']
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !allowedKeys.includes(key))) {
    throw new CacheAdapterContractError('Adapter result has unsupported properties')
  }
  if (!Array.isArray(read('events'))) {
    throw new CacheAdapterContractError('Adapter result.events must be an array')
  }
  const deliveryId = read('deliveryId')
  if (
    deliveryId !== undefined &&
    (typeof deliveryId !== 'string' || deliveryId.length === 0 || deliveryId.length > 256)
  ) {
    throw new CacheAdapterContractError('Adapter deliveryId must be a non-empty string')
  }
  return { events: read('events'), ...(deliveryId === undefined ? {} : { deliveryId }) }
}

const runExtension = async <TContext extends WebhookAdapterContext, TResult>(
  fn: (context: TContext) => TResult | Promise<TResult>,
  context: Omit<TContext, 'signal'>,
  timeoutMs: number,
): Promise<TResult> => {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn({ ...context, signal: controller.signal } as TContext)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new CacheAdapterTimeoutError('Adapter timed out'))
        }, timeoutMs)
      }),
    ])
  } catch (error) {
    if (
      error instanceof CacheAdapterTimeoutError ||
      error instanceof CacheAdapterContractError ||
      error instanceof CacheSourceError
    ) {
      throw error
    }
    // The application's exception is deliberately not forwarded: it may carry secrets.
    throw new CacheAdapterContractError('Adapter failed')
  } finally {
    clearTimeout(timer)
  }
}

const verifyStandardWebhook = (request: Request, body: Uint8Array, webhook: Webhook): string => {
  const id = request.headers.get('webhook-id') ?? ''
  const timestamp = request.headers.get('webhook-timestamp') ?? ''
  const signature = request.headers.get('webhook-signature') ?? ''
  if (!id || !/^\d+$/.test(timestamp) || !signature) {
    throw new CacheRequestError('Invalid webhook headers')
  }
  try {
    webhook.verify(
      body,
      { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature },
      { jsonParse: false },
    )
  } catch {
    throw new CacheRequestError('Invalid webhook signature or timestamp')
  }
  return id
}

const parseNativeEvents = (
  body: Uint8Array,
  contentType: string,
  mediaType: string,
  config: ValidatedWebhookReceiverConfig,
): CloudEvent[] => {
  let parsed: unknown
  let text = ''
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    parsed = JSON.parse(text)
  } catch {
    throw new CacheSchemaError('Invalid JSON')
  }
  if (
    mediaType === CLOUDEVENTS_BATCH_JSON &&
    Array.isArray(parsed) &&
    parsed.length > config.maxEvents
  ) {
    throw new CacheSourceError(`Too many events (max ${config.maxEvents})`)
  }
  const events = parseCloudEvents(parsed, contentType)
  // The consumer may skip measuring this batch, so depth is bounded here; a batch adds one level.
  const levels = MAX_EVENT_LEVELS + (mediaType === CLOUDEVENTS_BATCH_JSON ? 1 : 0)
  if (text.length > 2 * levels && nestsDeeperThan(text, levels)) {
    throw new CacheSchemaError('Invalid normalized event data')
  }
  // A JSON number overflows to Infinity only with an exponent or 309+ integer digits, and a number
  // token follows `:`, `,`, `[` or whitespace. Without such a token every number is finite.
  if (/[:,[\s]-?\d+(?:\.\d+)?[eE]|\d{309}/.test(text)) {
    try {
      // Per event: measuring the batch array would add a level the normalized contract lacks.
      for (const event of events) measureJsonValue(event, { used: 0 }, Number.POSITIVE_INFINITY)
    } catch {
      throw new CacheSchemaError('Invalid normalized event data')
    }
  }
  return events
}

/**
 * Shared ingress: bounded body read, authentication (native, decoder or adapter), normalization
 * and validation of the resulting CloudEvents. Every mode ends in the same event contract.
 */
export const receiveWebhook = async (
  request: Request,
  config: ValidatedWebhookReceiverConfig,
  prepare: PrepareMode,
): Promise<ReceiverResult> => {
  const requestId = crypto.randomUUID()
  if (request.method !== 'POST') {
    return { ok: false, response: response(405, { error: 'Method not allowed' }, requestId) }
  }
  const contentType = request.headers.get('content-type') ?? ''
  const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase()
  const native = config.adapter === undefined && config.decode === undefined
  if (native && mediaType !== CLOUDEVENTS_JSON && mediaType !== CLOUDEVENTS_BATCH_JSON) {
    return { ok: false, response: response(415, { error: 'Unsupported content type' }, requestId) }
  }

  let webhookId = ''
  try {
    const body = await readRawBody(request, config.maxBodyBytes, config.bodyTimeoutMs)
    const limits = { maxEvents: config.maxEvents, maxNormalizedBytes: config.maxNormalizedBytes }
    let events: CloudEvent[]
    let appliedBytes: number | undefined
    if (config.adapter) {
      const output = readExtensionResult(
        await runExtension(
          config.adapter,
          {
            method: 'POST',
            url: request.url,
            headers: new Headers(request.headers),
            rawBody: body,
          },
          config.adapterTimeoutMs,
        ),
        ['unauthorized', 'forbidden', 'invalid-event', 'unsupported-media-type'],
        true,
      )
      webhookId = output.deliveryId ?? ''
      appliedBytes = config.maxNormalizedBytes
      events = normalizeEvents(output.events, limits)
    } else {
      webhookId = verifyStandardWebhook(request, body, config.webhook!)
      if (config.decode) {
        const output = readExtensionResult(
          await runExtension(
            config.decode,
            {
              method: 'POST',
              url: request.url,
              headers: new Headers(request.headers),
              rawBody: body,
              deliveryId: webhookId,
            },
            config.adapterTimeoutMs,
          ),
          ['forbidden', 'invalid-event', 'unsupported-media-type'],
          false,
        )
        appliedBytes = config.maxNormalizedBytes
        events = normalizeEvents(output.events, limits)
      } else {
        events = parseNativeEvents(body, contentType, mediaType, config)
      }
    }

    if (prepare === 'none') {
      // Only a consumer reads this marker; the callback path skips its cost.
      if (appliedBytes !== undefined) {
        // Adapter and decoder output was measured against the receiver's limits.
        markNormalized(events, { maxEvents: config.maxEvents, maxNormalizedBytes: appliedBytes })
      } else {
        // Native output is plain parsed JSON. Its normalized size is at most four times its body
        // (a one-digit number costs 8 and needs at least a digit and a delimiter), so a consumer
        // with a larger limit skips measuring; any other consumer measures it without copying.
        markNormalized(events, {
          maxEvents: events.length,
          maxNormalizedBytes: 4 * body.byteLength,
        })
        markPlain(events)
      }
      return { ok: true, value: { requestId, webhookId, events, ignoredEventIds: [] } }
    }
    const prepared = await prepareEvents(
      events,
      { allowedSources: config.allowedSources, schemas: config.schemas },
      prepare,
    )
    return { ok: true, value: { requestId, webhookId, ...prepared } }
  } catch (error) {
    const status = errorStatus(error)
    safeLog(
      config.logger,
      {
        requestId,
        status,
        webhookId,
        error: error instanceof Error ? error.name : 'UnknownError',
      },
      'webhook.request.failed',
    )
    return {
      ok: false,
      response: response(status, { requestId, error: publicError(status) }, requestId),
    }
  }
}

export const validateWebhookReceiverConfig = (
  config: WebhookReceiverConfig,
): ValidatedWebhookReceiverConfig => {
  const hasSecret = config.secret !== undefined
  const hasAdapter = config.adapter !== undefined
  const hasDecode = config.decode !== undefined
  if (hasSecret === hasAdapter) {
    throw new CacheConfigurationError(
      'Configure exactly one authentication mode: { secret }, { secret, decode } or { adapter }',
    )
  }
  if (hasAdapter && hasDecode) {
    throw new CacheConfigurationError('decode cannot be combined with adapter')
  }
  if (hasSecret && (typeof config.secret !== 'string' || config.secret.length === 0)) {
    throw new CacheConfigurationError('A non-empty webhook secret is required')
  }
  if (hasAdapter && typeof config.adapter !== 'function') {
    throw new CacheConfigurationError('adapter must be a function')
  }
  if (hasDecode && typeof config.decode !== 'function') {
    throw new CacheConfigurationError('decode must be a function')
  }
  if (config.allowedSources?.some((source) => !isAbsoluteUri(source))) {
    throw new CacheConfigurationError('allowedSources must contain absolute URIs')
  }
  if (config.schemas !== undefined) {
    if (
      typeof config.schemas !== 'object' ||
      config.schemas === null ||
      Array.isArray(config.schemas) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(config.schemas))
    ) {
      throw new CacheConfigurationError('schemas must be a plain object')
    }
    for (const [type, schema] of Object.entries(config.schemas)) {
      if (!type || !isSchema(schema)) {
        throw new CacheConfigurationError(`Invalid event schema for "${type}"`)
      }
    }
  }
  let webhook: Webhook | undefined
  if (hasSecret) {
    try {
      webhook = new Webhook(config.secret!)
    } catch {
      throw new CacheConfigurationError('Invalid Standard Webhooks secret')
    }
  }
  const maxBodyBytes = assertLimit(
    'maxBodyBytes',
    config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    MAX_BODY_BYTES_CEILING,
  )
  return {
    ...config,
    ...(webhook ? { webhook } : {}),
    allowedSources:
      config.allowedSources === undefined ? undefined : Object.freeze([...config.allowedSources]),
    maxBodyBytes,
    bodyTimeoutMs: assertLimit('bodyTimeoutMs', config.bodyTimeoutMs ?? 15_000, 60_000),
    maxEvents: assertLimit('maxEvents', config.maxEvents ?? DEFAULT_MAX_EVENTS, MAX_EVENTS_CEILING),
    maxNormalizedBytes: assertLimit(
      'maxNormalizedBytes',
      config.maxNormalizedBytes ?? maxBodyBytes,
      MAX_BODY_BYTES_CEILING,
    ),
    adapterTimeoutMs: assertLimit('adapterTimeoutMs', config.adapterTimeoutMs ?? 15_000, 60_000),
    schemas: config.schemas === undefined ? undefined : Object.freeze({ ...config.schemas }),
  }
}

export const webhookErrorResponse = (
  status: number,
  requestId: string,
  message: string,
): Response => response(status, { requestId, error: message }, requestId)
