import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CloudEvent } from '../../core/cloudevents.js'
import type { Logger } from '../../core/types.js'
import type {
  BuiltPaths,
  BuiltTags,
  PathDeclarations,
  PathReference,
  TagDeclarations,
  TagReference,
} from './host-types.js'

export type SchemaMap = Record<string, StandardSchemaV1>
export type SchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never
export type CacheProfile = NonNullable<Parameters<typeof import('next/cache.js').revalidateTag>[1]>
export const RULE_EVENT_TYPE: unique symbol = Symbol('cache-invalidation/ruleEventType')

type NonEmpty<T> = readonly [T, ...T[]]
type RecursiveLeaves<T> = T extends (...args: never[]) => string
  ? T
  : T extends object
    ? RecursiveLeaves<T[keyof T]>
    : never
type TagLeaves<TTags extends TagDeclarations> = [keyof TTags] extends [never]
  ? TagReference
  : RecursiveLeaves<BuiltTags<TTags>>
type PathLeaves<TPaths extends PathDeclarations> = [keyof TPaths] extends [never]
  ? PathReference
  : RecursiveLeaves<BuiltPaths<TPaths>>
type TagRuleEntry<TTags extends TagDeclarations> =
  | TagLeaves<TTags>
  | string
  | readonly [CacheProfile, NonEmpty<TagLeaves<TTags>>]
type PathRuleEntry<TPaths extends PathDeclarations> = PathLeaves<TPaths> | string

type RuleDescriptorWithTags<TTags extends TagDeclarations, TPaths extends PathDeclarations> = {
  tags: NonEmpty<TagRuleEntry<TTags>>
  paths?: readonly PathRuleEntry<TPaths>[]
}
type RuleDescriptorWithPaths<TTags extends TagDeclarations, TPaths extends PathDeclarations> = {
  tags?: readonly TagRuleEntry<TTags>[]
  paths: NonEmpty<PathRuleEntry<TPaths>>
}
export type CacheRuleDescriptor<
  TTags extends TagDeclarations = Record<never, never>,
  TPaths extends PathDeclarations = Record<never, never>,
> = RuleDescriptorWithTags<TTags, TPaths> | RuleDescriptorWithPaths<TTags, TPaths>
export type CacheInvalidationRuleResult<
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TLayer extends string = string,
> = {
  tags?: readonly TagRuleEntry<TTags>[]
  paths?: readonly PathRuleEntry<TPaths>[]
  operations?: readonly { layer: TLayer; value: unknown }[]
}

export type CacheInvalidationRuleContext<
  TData,
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
> = {
  event: CloudEvent<TData>
  data: TData
  tags: BuiltTags<TTags>
  paths: BuiltPaths<TPaths>
}

export type CacheInvalidationExecutor<TData = unknown, TValue = unknown> = (
  context: CacheInvalidationExecutionContext<TData, TValue>,
) => void | Promise<void>
export type ExecutorMap<TData = unknown> = Record<string, CacheInvalidationExecutor<TData>>
export type CacheInvalidationExecutionContext<TData = unknown, TValue = unknown> = {
  event: CloudEvent<TData>
  data: TData
  value: TValue
  signal: AbortSignal
}

type Resolver<
  TData,
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TLayer extends string,
> = (
  context: CacheInvalidationRuleContext<TData, TTags, TPaths>,
) => CacheInvalidationRuleResult<TTags, TPaths, TLayer> | null | undefined

type SchemaData<TSchemas extends SchemaMap> = keyof TSchemas extends never
  ? unknown
  : SchemaOutput<TSchemas[keyof TSchemas]>
type BoundRuleNode<
  TSchemas extends SchemaMap,
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TLayer extends string,
> = Resolver<SchemaData<TSchemas>, TTags, TPaths, TLayer> & {
  readonly [RULE_EVENT_TYPE]: string
}
type RuleGroup<
  TSchemas extends SchemaMap,
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TLayer extends string,
> = {
  readonly [key: string]: RuleNode<TSchemas, TTags, TPaths, TLayer> | undefined
  readonly tags?: Exclude<RuleNode<TSchemas, TTags, TPaths, TLayer>, readonly unknown[]>
  readonly paths?: Exclude<RuleNode<TSchemas, TTags, TPaths, TLayer>, readonly unknown[]>
  readonly operations?: Exclude<RuleNode<TSchemas, TTags, TPaths, TLayer>, readonly unknown[]>
}
type RuleNode<
  TSchemas extends SchemaMap,
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TLayer extends string,
> =
  | readonly TagRuleEntry<TTags>[]
  | CacheRuleDescriptor<TTags, TPaths>
  | Resolver<SchemaData<TSchemas>, TTags, TPaths, TLayer>
  | BoundRuleNode<TSchemas, TTags, TPaths, TLayer>
  | RuleGroup<TSchemas, TTags, TPaths, TLayer>

export type CacheInvalidationHandlerOptions = {
  allowedSources?: readonly string[]
  maxBodyBytes?: number
  bodyTimeoutMs?: number
  maxEvents?: number
  maxOperations?: number
  executionTimeoutMs?: number
  logger?: Logger
}

export type DefineCacheInput<
  TTags extends TagDeclarations = Record<never, never>,
  TPaths extends PathDeclarations = Record<never, never>,
  TSchemas extends SchemaMap = Record<never, never>,
  TExecutors extends ExecutorMap = ExecutorMap,
> = {
  config?: {
    tags?: { profile?: CacheProfile }
  }
  tags?: TTags
  paths?: TPaths
  schemas?: TSchemas
  rules: (helpers: {
    tags: BuiltTags<TTags>
    paths: BuiltPaths<TPaths>
    on: <TType extends keyof TSchemas & string>(
      type: TType,
      resolve: Resolver<SchemaOutput<TSchemas[TType]>, TTags, TPaths, keyof TExecutors & string>,
    ) => BoundRuleNode<TSchemas, TTags, TPaths, keyof TExecutors & string>
  }) => RuleNode<TSchemas, TTags, TPaths, keyof TExecutors & string>
  execute?: TExecutors
}

export type CacheDefinition<
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
> = {
  readonly config: CacheHandlerConfig<TTags, TPaths, TSchemas, TExecutors>
  readonly tags: BuiltTags<TTags>
  readonly paths: BuiltPaths<TPaths>
}

export type CacheHandlerConfig<
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
> = {
  readonly [CACHE_DEFINITION]: {
    schemas: TSchemas
    rules: Readonly<Record<string, unknown>>
    profile?: CacheProfile
    execute?: TExecutors
    tagHelpers: BuiltTags<TTags>
    pathHelpers: BuiltPaths<TPaths>
    tagReferences: Readonly<Record<string, (...args: never[]) => string>>
    pathReferences: Readonly<Record<string, (...args: never[]) => string>>
  }
}

export const CACHE_DEFINITION: unique symbol = Symbol('cache-invalidation/cacheDefinition')
