import type {
  CacheDefinition,
  ExecutorMap,
  RevalidationHandlerOptions,
  SchemaMap,
} from './consumer-types.js'
import type { PathTemplate, TagTemplate } from './host-types.js'
import { createRevalidationPostHandler } from './runtime.js'

export type RevalidationHandlerInput<
  TTags extends Record<string, TagTemplate> = Record<never, never>,
  TPaths extends Record<string, PathTemplate> = Record<never, never>,
  TSchemas extends SchemaMap = SchemaMap,
  TExecutors extends ExecutorMap = ExecutorMap,
> = {
  config: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
  secret: string
} & RevalidationHandlerOptions

export const revalidationHandler = <
  TTags extends Record<string, TagTemplate>,
  TPaths extends Record<string, PathTemplate>,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: RevalidationHandlerInput<TTags, TPaths, TSchemas, TExecutors>,
) => createRevalidationPostHandler(input)
