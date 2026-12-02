import { Webhook } from 'standardwebhooks'
import {
  assertLimit,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_EVENTS,
  MAX_BODY_BYTES_CEILING,
  MAX_EVENTS_CEILING,
} from '../../core/event-limits.js'
import {
  CLOUDEVENTS_BATCH_JSON,
  CLOUDEVENTS_JSON,
  CloudEventParseError,
  parseCloudEvents,
  type CloudEvent,
} from '../../core/cloudevents.js'
import {
  CacheConfigurationError,
  CacheRequestError,
  CacheSchemaError,
  CacheSourceError,
} from '../../core/errors.js'
import { validateStandardSchema, type StandardSchemaMap } from '../../core/standard-schema.js'
import type { Logger } from '../../core/types.js'
import { isAbsoluteUri } from '../../core/uri.js'

export type WebhookReceiverConfig = {
  secret: string
  allowedSources?: readonly string[]
  schemas?: StandardSchemaMap
  maxBodyBytes?: number
  bodyTimeoutMs?: number
  maxEvents?: number
  logger?: Logger
}

export type ValidatedWebhookReceiverConfig = Required<
  Pick<WebhookReceiverConfig, 'secret' | 'maxBodyBytes' | 'bodyTimeoutMs' | 'maxEvents'>
> &
  WebhookReceiverConfig & { webhook: Webhook }

export type ReceivedWebhook = {
  requestId: string
  webhookId: string
  events: CloudEvent[]
  ignoredEventIds: string[]
}

type ReceiverResult = { ok: true; value: ReceivedWebhook } | { ok: false; response: Response }

class SourceAuthorizationError extends Error {}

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

const json = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(json).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${json(Reflect.get(value, key))}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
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
  if (status >= 500) return 'Internal server error'
  return 'Invalid request'
}

const errorStatus = (error: unknown): number =>
  error instanceof CacheRequestError
    ? 401
    : error instanceof SourceAuthorizationError
      ? 403
      : error instanceof CloudEventParseError
        ? 400
        : error instanceof CacheSourceError
          ? error.message === 'Request body timed out'
            ? 408
            : error.message === 'Request body too large' || error.message.startsWith('Too many')
              ? 413
              : 400
          : error instanceof CacheSchemaError || error instanceof CacheConfigurationError
            ? 400
            : 500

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

const isSchema = (
  value: unknown,
): value is NonNullable<WebhookReceiverConfig['schemas']>[string] => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const standard = Reflect.get(value, '~standard')
  return (
    typeof standard === 'object' &&
    standard !== null &&
    typeof Reflect.get(standard, 'validate') === 'function'
  )
}

/** Shared raw-body authentication, envelope parsing, source policy, dedupe, and local schema validation. */
export const receiveWebhook = async (
  request: Request,
  config: ValidatedWebhookReceiverConfig,
  unknownSchemaBehavior: 'preserve' | 'ignore',
): Promise<ReceiverResult> => {
  const requestId = crypto.randomUUID()
  if (request.method !== 'POST') {
    return { ok: false, response: response(405, { error: 'Method not allowed' }, requestId) }
  }
  const contentType = request.headers.get('content-type') ?? ''
  const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase()
  if (mediaType !== CLOUDEVENTS_JSON && mediaType !== CLOUDEVENTS_BATCH_JSON) {
    return { ok: false, response: response(415, { error: 'Unsupported content type' }, requestId) }
  }

  let webhookId = ''
  try {
    const body = await readRawBody(request, config.maxBodyBytes!, config.bodyTimeoutMs!)
    const id = request.headers.get('webhook-id') ?? ''
    const timestamp = request.headers.get('webhook-timestamp') ?? ''
    const signature = request.headers.get('webhook-signature') ?? ''
    if (!id || !/^\d+$/.test(timestamp) || !signature) {
      throw new CacheRequestError('Invalid webhook headers')
    }
    try {
      config.webhook.verify(
        body,
        { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature },
        { jsonParse: false },
      )
    } catch {
      throw new CacheRequestError('Invalid webhook signature or timestamp')
    }
    webhookId = id

    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      throw new CacheSchemaError('Invalid JSON')
    }
    if (
      mediaType === CLOUDEVENTS_BATCH_JSON &&
      Array.isArray(parsed) &&
      parsed.length > config.maxEvents!
    ) {
      throw new CacheSourceError(`Too many events (max ${config.maxEvents})`)
    }

    const events = parseCloudEvents(parsed, contentType)
    const unique = new Map<string, CloudEvent>()
    for (const event of events) {
      if (config.allowedSources && !config.allowedSources.includes(event.source)) {
        throw new SourceAuthorizationError('Disallowed event source')
      }
      const key = `${event.source}\0${event.id}`
      const prior = unique.get(key)
      if (prior && json(prior) !== json(event)) {
        throw new CacheSchemaError('Conflicting CloudEvents share the same source and id')
      }
      if (!prior) unique.set(key, event)
    }

    const schemas = config.schemas ?? Object.create(null)
    const validated: CloudEvent[] = []
    const ignoredEventIds: string[] = []
    for (const event of unique.values()) {
      const schema = Object.hasOwn(schemas, event.type) ? schemas[event.type] : undefined
      if (schema) {
        const data = await validateStandardSchema(schema, event.data)
        const { data_base64: _dataBase64, ...attributes } = event
        validated.push({ ...attributes, data } as CloudEvent)
      } else if (unknownSchemaBehavior === 'ignore' && Object.keys(schemas).length > 0) {
        ignoredEventIds.push(event.id)
      } else {
        validated.push(event)
      }
    }

    return {
      ok: true,
      value: { requestId, webhookId, events: validated, ignoredEventIds },
    }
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
  if (typeof config.secret !== 'string' || config.secret.length === 0) {
    throw new CacheConfigurationError('A non-empty webhook secret is required')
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
  let webhook: Webhook
  try {
    webhook = new Webhook(config.secret)
  } catch {
    throw new CacheConfigurationError('Invalid Standard Webhooks secret')
  }
  return {
    ...config,
    webhook,
    allowedSources:
      config.allowedSources === undefined ? undefined : Object.freeze([...config.allowedSources]),
    maxBodyBytes: assertLimit(
      'maxBodyBytes',
      config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
      MAX_BODY_BYTES_CEILING,
    ),
    bodyTimeoutMs: assertLimit('bodyTimeoutMs', config.bodyTimeoutMs ?? 15_000, 60_000),
    maxEvents: assertLimit('maxEvents', config.maxEvents ?? DEFAULT_MAX_EVENTS, MAX_EVENTS_CEILING),
    schemas: config.schemas === undefined ? undefined : Object.freeze({ ...config.schemas }),
  }
}

export const webhookErrorResponse = (
  status: number,
  requestId: string,
  message: string,
): Response => response(status, { requestId, error: message }, requestId)
