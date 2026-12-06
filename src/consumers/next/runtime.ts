import { revalidatePath, revalidateTag } from 'next/cache.js'
import type { CloudEvent } from '../../core/cloudevents.js'
import { CacheConfigurationError, CacheSchemaError } from '../../core/errors.js'
import { resourceChangeV1DataSchema } from '../../core/resource-changed-schema.js'
import { createWebhookHandler } from '../../webhooks/handler.js'
import type { WebhookIngressOptions } from '../../webhooks/types.js'
import { logErrorSafely, runOperations, type OperationBudget } from '../execution.js'
import { prepareBatch, resolveConsumerLimits } from '../prepare.js'
import type {
  CacheConsumer,
  CacheConsumerLimits,
  ConsumeOptions,
  ConsumeResult,
  OperationResult,
} from '../types.js'
import {
  CACHE_DEFINITION,
  type CacheDefinition,
  type CacheInvalidationHandlerOptions,
  type ExecutorMap,
  type SchemaMap,
} from './consumer-types.js'
import type { PathDeclarations, TagDeclarations } from './host-types.js'
import {
  type CacheOp,
  type Plan,
  type RuntimeConfig,
  planEvent,
  isPayloadResourceChangeType,
  validateChange,
} from './planner.js'

const withEventData = (event: CloudEvent, data: unknown): CloudEvent => {
  const { data_base64: _dataBase64, ...attributes } = event
  return { ...attributes, data } as CloudEvent
}

type AnyCacheDefinition = CacheDefinition<TagDeclarations, PathDeclarations, SchemaMap, ExecutorMap>

const readDefinition = (
  cache: unknown,
  caller: string,
): AnyCacheDefinition[typeof CACHE_DEFINITION] => {
  const descriptor =
    typeof cache === 'object' && cache !== null
      ? Object.getOwnPropertyDescriptor(cache, CACHE_DEFINITION)
      : undefined
  if (!descriptor || !('value' in descriptor) || !descriptor.value) {
    throw new CacheConfigurationError(`${caller}() requires a cache returned by defineCache()`)
  }
  return descriptor.value as AnyCacheDefinition[typeof CACHE_DEFINITION]
}

/**
 * Native Next.js consumer. Runs only where Next.js cache APIs are available (a route handler or
 * server action in a running Next.js app), not in an external worker.
 */
export const createNextCacheConsumer = <
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: {
    cache: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
  } & CacheConsumerLimits,
): CacheConsumer => {
  const state = readDefinition(input?.cache, 'createNextCacheConsumer')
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
  const limits = resolveConsumerLimits(input)

  return {
    async consume(
      events: readonly CloudEvent[],
      options: ConsumeOptions = {},
    ): Promise<ConsumeResult> {
      const prepared = await prepareBatch(events, limits, config.schemas, 'preserve')
      const plans: Plan[] = []
      const ignored: string[] = []
      const operationBudget: OperationBudget = { limit: limits.maxOperations, used: 0 }
      for (let event of prepared.events) {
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
        if (change) event = withEventData(event, change)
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
      const results: OperationResult[] = ignored.map((eventId) => ({
        layer: 'next',
        operation: eventId,
        status: 'skipped',
        error: { code: 'UNHANDLED_EVENT', message: 'No local rule handles this event type' },
      }))
      const eligible: CacheOp[] = []
      let failed = false
      for (const plan of plans) {
        const run = await runOperations({
          event: plan.event,
          data: plan.data,
          operations: plan.custom,
          execute: config.execute,
          timeoutMs: limits.executionTimeoutMs,
          signal: options.signal,
          logger: input.logger,
          context: options.context,
        })
        results.push(...run.results)
        if (run.succeeded) eligible.push(...plan.cache)
        else {
          failed = true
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
            { ...options.context, error: error instanceof Error ? error.name : 'UnknownError' },
            'cache.operation.failed',
          )
        }
      }
      return { status: failed ? 'failed' : 'ok', results }
    },
  }
}

/** Ready-made Route Handler: webhook ingress feeding the native Next.js consumer. */
export const createCacheInvalidationHandler = <
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: {
    cache: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
  } & CacheInvalidationHandlerOptions &
    WebhookIngressOptions,
): ((request: Request) => Promise<Response>) => {
  if (!input || typeof input !== 'object') {
    throw new CacheConfigurationError('createCacheInvalidationHandler() requires options')
  }
  readDefinition(input.cache, 'createCacheInvalidationHandler')
  const { cache, ...options } = input
  const consumer = createNextCacheConsumer({
    cache,
    allowedSources: options.allowedSources,
    maxEvents: options.maxEvents,
    maxOperations: options.maxOperations,
    maxNormalizedBytes: options.maxNormalizedBytes,
    executionTimeoutMs: options.executionTimeoutMs,
    logger: options.logger,
  })
  const {
    allowedSources: _allowedSources,
    maxOperations: _maxOperations,
    executionTimeoutMs: _executionTimeoutMs,
    ...ingress
  } = options
  return createWebhookHandler({ ...ingress, consumer } as Parameters<
    typeof createWebhookHandler
  >[0])
}
