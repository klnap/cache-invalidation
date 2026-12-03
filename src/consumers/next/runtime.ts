import { revalidatePath, revalidateTag } from 'next/cache.js'
import { assertLimit } from '../../core/event-limits.js'
import type { CloudEvent } from '../../core/cloudevents.js'
import { CacheConfigurationError, CacheSchemaError, CacheSourceError } from '../../core/errors.js'
import { receiveWebhook, validateWebhookReceiverConfig } from '../http/receiver.js'
import { resourceChangeV1DataSchema } from '../../core/resource-changed-schema.js'
import {
  CACHE_DEFINITION,
  type CacheHandlerConfig,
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

const logErrorSafely = (
  logger: CacheInvalidationHandlerOptions['logger'],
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

const response = (status: number, body: unknown, requestId: string): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
  })

const errorStatus = (error: unknown): number =>
  error instanceof CacheSchemaError || error instanceof CacheConfigurationError
    ? 400
    : error instanceof CacheSourceError
      ? error.message.startsWith('Too many')
        ? 413
        : 400
      : 500

const publicError = (status: number): string =>
  status >= 500 ? 'Internal server error' : 'Invalid request'

export const createCacheInvalidationHandler = <
  TTags extends import('./host-types.js').TagDeclarations,
  TPaths extends import('./host-types.js').PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: {
    config: CacheHandlerConfig<TTags, TPaths, TSchemas, TExecutors>
    secret: string
  } & CacheInvalidationHandlerOptions,
): ((request: Request) => Promise<Response>) => {
  if (!input || typeof input !== 'object' || !input.config || typeof input.config !== 'object') {
    throw new CacheConfigurationError(
      'createCacheInvalidationHandler() requires config returned by defineCache()',
    )
  }
  const configDescriptor = Object.getOwnPropertyDescriptor(input.config, CACHE_DEFINITION)
  if (!configDescriptor || !('value' in configDescriptor) || !configDescriptor.value) {
    throw new CacheConfigurationError(
      'createCacheInvalidationHandler() requires config returned by defineCache()',
    )
  }
  const state = configDescriptor.value as CacheHandlerConfig<
    TTags,
    TPaths,
    TSchemas,
    TExecutors
  >[typeof CACHE_DEFINITION]
  const config: RuntimeConfig = {
    tags: state.tagReferences,
    paths: state.pathReferences,
    tagHelpers: state.tagHelpers,
    pathHelpers: state.pathHelpers,
    schemas: state.schemas,
    rules: state.rules as never,
    profile: state.profile,
    execute: state.execute,
  }
  const receiverConfig = validateWebhookReceiverConfig({
    secret: input.secret,
    allowedSources: input.allowedSources,
    schemas: state.schemas,
    maxBodyBytes: input.maxBodyBytes,
    bodyTimeoutMs: input.bodyTimeoutMs,
    maxEvents: input.maxEvents,
    logger: input.logger,
  })
  const maxOperations = assertLimit('maxOperations', input.maxOperations ?? 1000, 10_000)
  const executionTimeoutMs = assertLimit(
    'executionTimeoutMs',
    input.executionTimeoutMs ?? 15_000,
    60_000,
  )
  const POST = async (request: Request): Promise<Response> => {
    const received = await receiveWebhook(request, receiverConfig, 'preserve')
    if (!received.ok) return received.response
    const { requestId, webhookId, events } = received.value
    try {
      const plans: Plan[] = []
      const ignored: string[] = []
      const operationBudget: OperationBudget = { limit: maxOperations, used: 0 }
      for (let event of events) {
        const hasRule = Object.hasOwn(config.rules, event.type)
        const knownSchema = Object.hasOwn(config.schemas, event.type)
          ? config.schemas[event.type]
          : undefined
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
