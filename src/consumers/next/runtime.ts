import { revalidatePath, revalidateTag } from 'next/cache.js'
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
import { validateStandardSchema } from '../../core/standard-schema.js'
import type { Logger } from '../../core/types.js'
import { isAbsoluteUri } from '../../core/uri.js'
import { resourceChangeV1DataSchema } from '../../core/resource-changed-schema.js'
import {
  CACHE_DEFINITION,
  type CacheDefinition,
  type CacheInvalidationHandlerOptions,
  type ExecutorMap,
  type SchemaMap,
} from './consumer-types.js'
import {
  type CacheOp,
  type OperationBudget,
  type Plan,
  type RuntimeConfig,
  planEvent,
  isPayloadResourceChangeType,
  validateChange,
} from './planner.js'

type Result = {
  layer: string
  operation: string
  status: 'success' | 'failed' | 'skipped'
  error?: { code: string; message: string }
}

class SourceAuthorizationError extends Error {}

const logErrorSafely = (
  logger: Logger | undefined,
  context: Record<string, unknown>,
  message: string,
): void => {
  try {
    logger?.error?.(context, message)
  } catch {
    // Observability callbacks must not interrupt invalidation or failure reporting.
  }
}

const withEventData = (event: CloudEvent, data: unknown): CloudEvent => {
  const { data_base64: _dataBase64, ...attributes } = event
  return { ...attributes, data } as CloudEvent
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
  let timeout: ReturnType<typeof setTimeout>
  let timedOut = false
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

const json = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(json).join(',')}]`
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${json(Reflect.get(value, key))}`)
      .join(',')}}`
  return JSON.stringify(value)
}

const response = (status: number, body: unknown, requestId: string): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
  })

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

const publicError = (status: number): string => {
  if (status === 401) return 'Unauthorized'
  if (status === 403) return 'Event source not allowed'
  if (status === 408) return 'Request timed out'
  if (status === 413) return 'Request limit exceeded'
  if (status >= 500) return 'Internal server error'
  return 'Invalid request'
}

export const createCacheInvalidationPostHandler = <
  TTags extends import('./host-types.js').TagDeclarations,
  TPaths extends import('./host-types.js').PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: {
    config: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
    secret: string
  } & CacheInvalidationHandlerOptions,
): ((request: Request) => Promise<Response>) => {
  if (typeof input.secret !== 'string' || input.secret.length === 0)
    throw new CacheConfigurationError('A non-empty webhook secret is required')
  const state = input.config[CACHE_DEFINITION]
  const config: RuntimeConfig = {
    tags: state.tagReferences,
    paths: state.pathReferences,
    tagHelpers: input.config.tags,
    pathHelpers: input.config.paths,
    schemas: state.schemas,
    rules: state.rules as never,
    profile: state.profile,
    execute: state.execute,
  }
  const allowedSources =
    input.allowedSources === undefined ? undefined : Object.freeze([...input.allowedSources])
  if (allowedSources?.some((source) => !isAbsoluteUri(source)))
    throw new CacheConfigurationError('allowedSources must contain absolute URIs')
  const maxBodyBytes = assertLimit(
    'maxBodyBytes',
    input.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    MAX_BODY_BYTES_CEILING,
  )
  const bodyTimeoutMs = assertLimit('bodyTimeoutMs', input.bodyTimeoutMs ?? 15_000, 60_000)
  const maxEvents = assertLimit(
    'maxEvents',
    input.maxEvents ?? DEFAULT_MAX_EVENTS,
    MAX_EVENTS_CEILING,
  )
  const maxOperations = assertLimit('maxOperations', input.maxOperations ?? 1000, 10_000)
  const executionTimeoutMs = assertLimit(
    'executionTimeoutMs',
    input.executionTimeoutMs ?? 15_000,
    60_000,
  )
  const webhook = new Webhook(input.secret)
  const POST = async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID()
    if (request.method !== 'POST') return response(405, { error: 'Method not allowed' }, requestId)
    const contentType = request.headers.get('content-type') ?? ''
    const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase()
    if (mediaType !== CLOUDEVENTS_JSON && mediaType !== CLOUDEVENTS_BATCH_JSON)
      return response(415, { error: 'Unsupported content type' }, requestId)
    let webhookId = ''
    try {
      const body = await readRawBody(request, maxBodyBytes, bodyTimeoutMs)
      const id = request.headers.get('webhook-id') ?? ''
      const timestamp = request.headers.get('webhook-timestamp') ?? ''
      const signature = request.headers.get('webhook-signature') ?? ''
      if (!id || !/^\d+$/.test(timestamp) || !signature)
        throw new CacheRequestError('Invalid webhook headers')
      try {
        webhook.verify(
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
        parsed.length > maxEvents
      )
        throw new CacheSourceError(`Too many events (max ${maxEvents})`)
      const events = parseCloudEvents(parsed, contentType)
      const unique = new Map<string, CloudEvent>()
      for (const event of events) {
        if (allowedSources && !allowedSources.includes(event.source))
          throw new SourceAuthorizationError('Disallowed event source')
        const key = `${event.source}\0${event.id}`
        const previous = unique.get(key)
        if (previous && json(previous) !== json(event))
          throw new CacheSchemaError('Conflicting CloudEvents share the same source and id')
        if (!previous) unique.set(key, event)
      }
      const plans: Plan[] = []
      const ignored: string[] = []
      const operationBudget: OperationBudget = { limit: maxOperations, used: 0 }
      for (let event of unique.values()) {
        const hasRule = Object.hasOwn(config.rules, event.type)
        const knownSchema = Object.hasOwn(config.schemas, event.type)
          ? config.schemas[event.type]
          : undefined
        if (knownSchema && knownSchema !== resourceChangeV1DataSchema)
          event = withEventData(event, await validateStandardSchema(knownSchema, event.data))
        const isResourceChange =
          isPayloadResourceChangeType(event.type) || knownSchema === resourceChangeV1DataSchema
        const change = isResourceChange ? await validateChange(event.data) : undefined
        if (!hasRule && !change) {
          ignored.push(event.id)
          continue
        }
        if (change) {
          event = withEventData(event, change)
        }
        const eventPlans = await planEvent(event, change, config, operationBudget)
        if (!eventPlans.length) ignored.push(event.id)
        plans.push(...eventPlans)
      }
      const profiles = new Map<string, string>()
      for (const op of plans.flatMap((plan) => plan.cache))
        if (op.kind === 'tag') {
          const value = typeof op.profile === 'string' ? op.profile : JSON.stringify(op.profile)
          const prior = profiles.get(op.value)
          if (prior !== undefined && prior !== value)
            throw new CacheSchemaError(`Conflicting cache profiles for tag "${op.value}"`)
          profiles.set(op.value, value)
        }
      const results: Result[] = ignored.map((eventId) => ({
        layer: 'next',
        operation: eventId,
        status: 'skipped',
        error: { code: 'UNHANDLED_EVENT', message: 'No local rule handles this event type' },
      }))
      const eligible: CacheOp[] = []
      let failed = false
      for (const plan of plans) {
        let succeeded = true
        for (const [index, operation] of plan.custom.entries()) {
          const executor = config.execute?.[operation.layer]
          const controller = new AbortController()
          let timer: ReturnType<typeof setTimeout>
          try {
            await Promise.race([
              executor!({
                event: plan.event,
                data: plan.data,
                value: operation.value,
                signal: controller.signal,
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  reject(new Error('Custom cache execution timed out'))
                  controller.abort()
                }, executionTimeoutMs)
              }),
            ])
            results.push({ layer: operation.layer, operation: plan.event.id, status: 'success' })
          } catch (error) {
            failed = true
            succeeded = false
            const timeout = controller.signal.aborted
            results.push({
              layer: operation.layer,
              operation: plan.event.id,
              status: 'failed',
              error: {
                code: timeout ? 'CUSTOM_EXECUTION_TIMEOUT' : 'CUSTOM_EXECUTION_FAILED',
                message: timeout
                  ? 'Custom cache execution timed out'
                  : 'Custom cache execution failed',
              },
            })
            for (const skipped of plan.custom.slice(index + 1))
              results.push({
                layer: skipped.layer,
                operation: plan.event.id,
                status: 'skipped',
                error: {
                  code: 'DEPENDENCY_FAILED',
                  message: 'A preceding custom operation failed',
                },
              })
            logErrorSafely(
              input.logger,
              {
                requestId,
                webhookId,
                eventId: plan.event.id,
                error: error instanceof Error ? error.name : 'UnknownError',
              },
              'cache.layer.failed',
            )
            break
          } finally {
            clearTimeout(timer!)
          }
        }
        if (succeeded) eligible.push(...plan.cache)
        else
          for (const operation of plan.cache)
            results.push({
              layer: 'next',
              operation: operation.kind,
              status: 'skipped',
              error: {
                code: 'DEPENDENCY_FAILED',
                message: 'A custom operation for this rule failed',
              },
            })
      }
      const dedup = new Map<string, CacheOp>()
      for (const operation of eligible) dedup.set(JSON.stringify(operation), operation)
      for (const operation of dedup.values()) {
        try {
          if (operation.kind === 'tag') await revalidateTag(operation.value, operation.profile)
          else if (operation.type) await revalidatePath(operation.value, operation.type)
          else await revalidatePath(operation.value)
          results.push({ layer: 'next', operation: operation.kind, status: 'success' })
        } catch (error) {
          failed = true
          results.push({
            layer: 'next',
            operation: operation.kind,
            status: 'failed',
            error: { code: 'CACHE_OPERATION_FAILED', message: 'Next.js cache operation failed' },
          })
          logErrorSafely(
            input.logger,
            { requestId, webhookId, error: error instanceof Error ? error.name : 'UnknownError' },
            'cache.operation.failed',
          )
        }
      }
      return response(failed ? 500 : 200, { requestId, results }, requestId)
    } catch (error) {
      const status = errorStatus(error)
      logErrorSafely(
        input.logger,
        {
          requestId,
          status,
          webhookId,
          error: error instanceof Error ? error.name : 'UnknownError',
        },
        'cache.request.failed',
      )
      return response(status, { requestId, error: publicError(status) }, requestId)
    }
  }
  return POST
}
