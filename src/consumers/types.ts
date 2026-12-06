import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CloudEvent } from '../core/cloudevents.js'
import type { Logger } from '../core/types.js'

export type SchemaMap = Record<string, StandardSchemaV1>
export type SchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never

export type ExecutionContext<TData = unknown, TValue = unknown> = {
  event: CloudEvent<TData>
  data: TData
  value: TValue
  /** Aborted on timeout or when the consume call is cancelled. */
  signal: AbortSignal
}

/** Application-owned cache effect. Rejecting marks the operation as failed. */
export type Executor<TData = unknown, TValue = unknown> = (
  context: ExecutionContext<TData, TValue>,
) => void | Promise<void>
export type ExecutorMap<TData = unknown> = Record<string, Executor<TData>>

export type Operation<TLayer extends string = string> = { layer: TLayer; value: unknown }

export type OperationResult = {
  layer: string
  operation: string
  status: 'success' | 'failed' | 'skipped'
  error?: { code: string; message: string }
}

export type ConsumeResult = {
  /** `failed` when at least one operation failed; earlier effects are not rolled back. */
  status: 'ok' | 'failed'
  results: OperationResult[]
}

export type ConsumeOptions = {
  signal?: AbortSignal
  /** Correlation values copied into log entries. */
  context?: Readonly<Record<string, unknown>>
}

export type CacheConsumerLimits = {
  allowedSources?: readonly string[]
  maxEvents?: number
  maxOperations?: number
  maxNormalizedBytes?: number
  executionTimeoutMs?: number
  logger?: Logger
}

export type RuleContext<TData> = { event: CloudEvent<TData>; data: TData }
export type Rule<TData, TLayer extends string> = (
  context: RuleContext<TData>,
) => readonly Operation<TLayer>[] | null | undefined

export type CacheConsumerConfig<
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
> = CacheConsumerLimits & {
  /** Domain schema for each handled event type. Events without a schema are not routed. */
  schemas: TSchemas
  /** Exact event type → operations. Every rule type needs a schema. */
  rules: {
    [TType in keyof TSchemas & string]?: Rule<
      SchemaOutput<TSchemas[TType]>,
      keyof TExecutors & string
    >
  }
  /** Layer name → executor. A rule may only target these layers. */
  execute: TExecutors
}

/** Framework-independent consumer. `consume` needs no HTTP request. */
export type CacheConsumer = {
  consume(events: readonly CloudEvent[], options?: ConsumeOptions): Promise<ConsumeResult>
}
