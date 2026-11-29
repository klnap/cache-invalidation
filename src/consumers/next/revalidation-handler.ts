import type {
  CacheDefinition,
  CacheInvalidationHandlerOptions,
  ExecutorMap,
  SchemaMap,
} from './consumer-types.js'
import { createCacheInvalidationPostHandler } from './runtime.js'

export type CacheInvalidationHandlerInput<
  TTags extends import('./host-types.js').TagDeclarations = Record<never, never>,
  TPaths extends import('./host-types.js').PathDeclarations = Record<never, never>,
  TSchemas extends SchemaMap = SchemaMap,
  TExecutors extends ExecutorMap = ExecutorMap,
> = {
  config: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
  secret: string
} & CacheInvalidationHandlerOptions

export const cacheInvalidationHandler = <
  TTags extends import('./host-types.js').TagDeclarations,
  TPaths extends import('./host-types.js').PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: CacheInvalidationHandlerInput<TTags, TPaths, TSchemas, TExecutors>,
) => createCacheInvalidationPostHandler(input)
