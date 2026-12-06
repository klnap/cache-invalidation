import { CacheConfigurationError, CacheSchemaError, CacheSourceError } from '../core/errors.js'
import type { CloudEvent } from '../core/cloudevents.js'
import { runOperations, spendOperation, type OperationBudget } from './execution.js'
import { prepareBatch, resolveConsumerLimits } from './prepare.js'
import type {
  CacheConsumer,
  CacheConsumerConfig,
  ConsumeOptions,
  ConsumeResult,
  ExecutorMap,
  Operation,
  OperationResult,
  SchemaMap,
} from './types.js'

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const validateOperations = (
  result: unknown,
  execute: ExecutorMap,
  budget: OperationBudget,
): Operation[] => {
  if (result === null || result === undefined) return []
  if (!Array.isArray(result)) throw new CacheSchemaError('Cache rules must return an array')
  const operations: Operation[] = []
  for (const operation of result) {
    if (
      !isPlainRecord(operation) ||
      typeof operation.layer !== 'string' ||
      !Object.hasOwn(execute, operation.layer)
    ) {
      throw new CacheConfigurationError('Rule references an unconfigured execution layer')
    }
    spendOperation(budget, (limit) => new CacheSourceError(`Too many operations (max ${limit})`))
    operations.push({ layer: operation.layer, value: operation.value })
  }
  return operations
}

/**
 * Framework-independent consumer: validates a batch, maps events to application-owned
 * operations with local rules, and runs them through the configured executors.
 */
export const createCacheConsumer = <TSchemas extends SchemaMap, TExecutors extends ExecutorMap>(
  config: CacheConsumerConfig<TSchemas, TExecutors>,
): CacheConsumer => {
  if (!isPlainRecord(config) || !isPlainRecord(config.rules) || !isPlainRecord(config.execute)) {
    throw new CacheConfigurationError('createCacheConsumer() requires schemas, rules and execute')
  }
  const schemas: SchemaMap = isPlainRecord(config.schemas) ? { ...config.schemas } : {}
  const rules = { ...config.rules } as Record<string, unknown>
  const execute = { ...config.execute } as ExecutorMap
  for (const [type, rule] of Object.entries(rules)) {
    if (typeof rule !== 'function') {
      throw new CacheConfigurationError(`Rule for "${type}" must be a function`)
    }
    if (!Object.hasOwn(schemas, type)) {
      throw new CacheConfigurationError(`Rule "${type}" requires a schema for the same event type`)
    }
  }
  for (const [layer, executor] of Object.entries(execute)) {
    if (typeof executor !== 'function') {
      throw new CacheConfigurationError(`Executor "${layer}" must be a function`)
    }
  }
  const limits = resolveConsumerLimits(config)

  return {
    async consume(
      events: readonly CloudEvent[],
      options: ConsumeOptions = {},
    ): Promise<ConsumeResult> {
      const prepared = await prepareBatch(events, limits, schemas, 'ignore')
      const budget: OperationBudget = { limit: limits.maxOperations, used: 0 }
      const planned: { event: CloudEvent; operations: Operation[] }[] = []
      const results: OperationResult[] = prepared.ignoredEventIds.map(skippedEvent)
      for (const event of prepared.events) {
        const rule = Object.hasOwn(rules, event.type)
          ? (rules[event.type] as (context: unknown) => unknown)
          : undefined
        if (!rule) {
          results.push(skippedEvent(event.id))
          continue
        }
        const output = rule({ event, data: event.data })
        if (output !== null && typeof output === 'object' && 'then' in output) {
          throw new CacheSchemaError('Cache rules must return synchronously')
        }
        const operations = validateOperations(output, execute, budget)
        if (operations.length === 0) results.push(skippedEvent(event.id))
        else planned.push({ event, operations })
      }

      let failed = false
      for (const { event, operations } of planned) {
        const run = await runOperations({
          event,
          data: event.data,
          operations,
          execute,
          timeoutMs: limits.executionTimeoutMs,
          signal: options.signal,
          logger: config.logger,
          context: options.context,
        })
        results.push(...run.results)
        if (!run.succeeded) failed = true
      }
      return { status: failed ? 'failed' : 'ok', results }
    },
  }
}

const skippedEvent = (eventId: string): OperationResult => ({
  layer: 'consumer',
  operation: eventId,
  status: 'skipped',
  error: { code: 'UNHANDLED_EVENT', message: 'No local rule handles this event type' },
})
