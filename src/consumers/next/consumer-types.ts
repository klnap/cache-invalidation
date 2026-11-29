import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CloudEvent } from '../../core/cloudevents.js'
import type { Logger } from '../../core/types.js'
import type {
  BuiltPaths,
  BuiltTags,
  PathReference,
  PathTemplate,
  TagReference,
  TagTemplate,
} from './host-types.js'

export type SchemaMap = Record<string, StandardSchemaV1>
export type SchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never
export type CacheProfile = NonNullable<Parameters<typeof import('next/cache.js').revalidateTag>[1]>
export const RULE_EVENT_TYPE: unique symbol = Symbol.for('@klnap/revalidation/ruleEventType')

type TagOperation<TTags extends Record<string, TagTemplate>> =
  | TagReference<keyof TTags & string>
  | string
  | readonly [TagReference<keyof TTags & string> | string, CacheProfile?]
type PathTemplateText<T> = T extends readonly [infer TPath extends string, 'page' | 'layout']
  ? TPath
  : T extends string
    ? T
    : never
type PathParams<T extends string> = T extends `${string}[${infer K}]${infer Rest}`
  ? K | PathParams<Rest>
  : never
type ScopedPathKeys<TPaths extends Record<string, PathTemplate>> = {
  [K in keyof TPaths]: TPaths[K] extends readonly [string, 'page' | 'layout']
    ? K
    : PathParams<PathTemplateText<TPaths[K]>> extends never
      ? K
      : never
}[keyof TPaths]
type ScopedPathReference<TPaths extends Record<string, PathTemplate>> = PathReference<
  ScopedPathKeys<TPaths> & string
>
type PathOperation<TPaths extends Record<string, PathTemplate>> =
  | PathReference<keyof TPaths & string>
  | string
  | readonly [ScopedPathReference<TPaths> | string, 'page' | 'layout']
type RuleOperation<
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
> = TagOperation<TTags> | PathOperation<TPaths>

export type RevalidationRuleResult<
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TLayer extends string = string,
> = {
  tags?: readonly TagOperation<TTags>[]
  paths?: readonly PathOperation<TPaths>[]
  profile?: CacheProfile
  operations?: readonly { layer: TLayer; value: unknown }[]
}

export type RevalidationRuleContext<
  TData,
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
> = {
  event: CloudEvent<TData>
  data: TData
  tags: BuiltTags<TTags>
  paths: BuiltPaths<TPaths>
}
export type RevalidationExecutor<TData = unknown, TValue = unknown> = (
  context: RevalidationExecutionContext<TData, TValue>,
) => void | Promise<void>
export type ExecutorMap<TData = unknown> = Record<string, RevalidationExecutor<TData>>
export type RevalidationExecutionContext<TData = unknown, TValue = unknown> = {
  event: CloudEvent<TData>
  data: TData
  value: TValue
  signal: AbortSignal
}

type Resolver<
  TData,
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TLayer extends string,
> = (
  context: RevalidationRuleContext<TData, TTags, TPaths>,
) => RevalidationRuleResult<TTags, TPaths, TLayer> | null | undefined
type BoundResolver<
  TType extends string,
  TData,
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TLayer extends string,
> = Resolver<TData, TTags, TPaths, TLayer> & { readonly [RULE_EVENT_TYPE]: TType }
type DeclarativeRule<
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
> =
  | readonly RuleOperation<TTags, TPaths>[]
  | {
      tags?: readonly TagOperation<TTags>[]
      paths?: readonly PathOperation<TPaths>[]
      profile?: CacheProfile
    }
type RuleValue<
  TData,
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TLayer extends string,
> = DeclarativeRule<TTags, TPaths> | Resolver<TData, TTags, TPaths, TLayer>

type TypedRuleMap<
  TSchemas extends SchemaMap,
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TLayer extends string,
> = Record<string, unknown> & {
  [TType in keyof TSchemas & string]?: RuleValue<
    SchemaOutput<TSchemas[TType]>,
    TTags,
    TPaths,
    TLayer
  >
}

export type DefineCacheInput<
  TTags extends Record<string, TagTemplate> = Record<never, never>,
  TPaths extends Record<string, PathTemplate> = Record<never, never>,
  TSchemas extends SchemaMap = Record<never, never>,
  TExecutors extends ExecutorMap = ExecutorMap,
> = {
  schemas?: TSchemas
  tags?: TTags
  paths?: TPaths
  profile?: CacheProfile
  rules: (helpers: {
    tags: BuiltTags<TTags>
    paths: BuiltPaths<TPaths>
    on: <TType extends keyof TSchemas & string>(
      type: TType,
      resolve: Resolver<SchemaOutput<TSchemas[TType]>, TTags, TPaths, keyof TExecutors & string>,
    ) => BoundResolver<
      TType,
      SchemaOutput<TSchemas[TType]>,
      TTags,
      TPaths,
      keyof TExecutors & string
    >
  }) => TypedRuleMap<TSchemas, TTags, TPaths, keyof TExecutors & string>
  execute?: TExecutors
}

export type RevalidationHandlerOptions = {
  allowedSources?: readonly string[]
  maxBodyBytes?: number
  bodyTimeoutMs?: number
  maxEvents?: number
  maxOperations?: number
  executionTimeoutMs?: number
  logger?: Logger
}

export type CacheDefinition<
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
> = {
  readonly tags: BuiltTags<TTags>
  readonly paths: BuiltPaths<TPaths>
  readonly [CACHE_DEFINITION]: {
    schemas: TSchemas
    rules: Readonly<Record<string, unknown>>
    profile?: CacheProfile
    execute?: TExecutors
  }
}

export const CACHE_DEFINITION: unique symbol = Symbol.for('@klnap/revalidation/cacheDefinition')
