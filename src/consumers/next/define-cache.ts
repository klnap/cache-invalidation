import { CacheConfigurationError } from '../../core/errors.js'
import { getTagTemplateMeta, type TemplateMetaCarrier } from './compile-tag-template.js'
import {
  CACHE_DEFINITION,
  type CacheDefinition,
  type DefineCacheInput,
  type ExecutorMap,
  type SchemaMap,
  RULE_EVENT_TYPE,
} from './consumer-types.js'
import type { PathTemplate, TagTemplate } from './host-types.js'
import { PATH_SCOPE_SYMBOL, PATH_SYMBOL, TAG_SYMBOL } from './host-types.js'
import { buildPathDefs, buildTagDefs } from './registry-builders.js'

export type {
  CacheDefinition,
  CacheProfile,
  DefineCacheInput,
  RevalidationExecutionContext,
  RevalidationExecutor,
  RevalidationHandlerOptions,
  RevalidationRuleContext,
  RevalidationRuleResult,
} from './consumer-types.js'

export const defineCache = <
  const TTags extends Record<string, TagTemplate> = Record<never, never>,
  const TPaths extends Record<string, PathTemplate> = Record<never, never>,
  const TSchemas extends SchemaMap = Record<never, never>,
  const TExecutors extends ExecutorMap = ExecutorMap,
>(
  input: DefineCacheInput<TTags, TPaths, TSchemas, TExecutors>,
): CacheDefinition<TTags, TPaths, TSchemas, TExecutors> => {
  const tags = buildTagDefs<TTags>(input.tags ?? ({} as TTags))
  const paths = buildPathDefs<TPaths>(input.paths ?? ({} as TPaths))
  for (const [type, schema] of Object.entries(input.schemas ?? {})) {
    if (!type || !schema || typeof schema['~standard']?.validate !== 'function') {
      throw new CacheConfigurationError(`Invalid event schema for "${type}"`)
    }
  }
  if (input.profile !== undefined && !validProfile(input.profile)) {
    throw new CacheConfigurationError('Invalid Next.js cache profile')
  }
  const rules = input.rules({
    tags,
    paths,
    on: (type, resolve) => {
      Object.defineProperty(resolve, RULE_EVENT_TYPE, { value: type })
      return resolve as typeof resolve & { readonly [RULE_EVENT_TYPE]: typeof type }
    },
  })
  if (typeof rules !== 'object' || rules === null || Array.isArray(rules)) {
    throw new CacheConfigurationError('Rules must map exact CloudEvent types to actions')
  }
  for (const [type, action] of Object.entries(rules)) {
    if (
      typeof action === 'function' &&
      RULE_EVENT_TYPE in action &&
      action[RULE_EVENT_TYPE] !== type
    ) {
      throw new CacheConfigurationError(
        `Rule for CloudEvent type "${type}" was bound to "${action[RULE_EVENT_TYPE]}"`,
      )
    }
    if (!type || (typeof action !== 'function' && !isDeclarative(action))) {
      throw new CacheConfigurationError(`Invalid rule for CloudEvent type "${type}"`)
    }
    if (typeof action !== 'function') validateRule(action, tags, paths, type)
  }
  const schemas = Object.assign(Object.create(null), input.schemas)
  const normalizedRules = Object.assign(Object.create(null), rules)
  const config = Object.freeze({
    schemas: Object.freeze(schemas),
    rules: Object.freeze(normalizedRules),
    ...(input.profile === undefined ? {} : { profile: input.profile }),
    ...(input.execute === undefined ? {} : { execute: input.execute }),
  })
  return Object.freeze({
    tags,
    paths,
    [CACHE_DEFINITION]: config,
  }) as unknown as CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
}

const validProfile = (profile: unknown): boolean =>
  typeof profile === 'string'
    ? profile.length > 0
    : typeof profile === 'object' &&
      profile !== null &&
      Object.keys(profile).every((key) => key === 'expire') &&
      ('expire' in profile
        ? typeof profile.expire === 'number' && !Number.isNaN(profile.expire) && profile.expire >= 0
        : true)

const isDeclarative = (value: unknown): boolean =>
  Array.isArray(value) || (typeof value === 'object' && value !== null)

const validateRule = (
  action: unknown,
  tags: Readonly<Record<string, (...args: never[]) => string>>,
  paths: Readonly<Record<string, (...args: never[]) => string>>,
  eventType: string,
): void => {
  const entries: Array<{ item: unknown; kind?: 'tag' | 'path' }> = Array.isArray(action)
    ? action.map((item) => ({ item }))
    : typeof action === 'object' && action !== null
      ? [
          ...(Array.isArray((action as { tags?: unknown }).tags)
            ? (action as { tags: unknown[] }).tags.map((item) => ({ item, kind: 'tag' as const }))
            : []),
          ...(Array.isArray((action as { paths?: unknown }).paths)
            ? (action as { paths: unknown[] }).paths.map((item) => ({
                item,
                kind: 'path' as const,
              }))
            : []),
        ]
      : []
  if (
    !Array.isArray(action) &&
    (typeof action !== 'object' ||
      action === null ||
      Object.keys(action).some((key) => !['tags', 'paths', 'profile'].includes(key)))
  ) {
    throw new CacheConfigurationError(`Invalid rule for CloudEvent type "${eventType}"`)
  }
  if (
    typeof action === 'object' &&
    action !== null &&
    !Array.isArray(action) &&
    'profile' in action &&
    !validProfile((action as { profile?: unknown }).profile)
  ) {
    throw new CacheConfigurationError(`Invalid rule profile for "${eventType}"`)
  }
  for (const entry of entries) {
    const item = entry.item
    const reference = Array.isArray(item) ? item[0] : item
    const scopeOrProfile = Array.isArray(item) ? item[1] : undefined
    if (
      Array.isArray(item) &&
      (item.length < 1 ||
        item.length > 2 ||
        (scopeOrProfile !== undefined &&
          !validProfile(scopeOrProfile) &&
          scopeOrProfile !== 'page' &&
          scopeOrProfile !== 'layout'))
    ) {
      throw new CacheConfigurationError(`Invalid operation in rule for "${eventType}"`)
    }
    if (typeof reference === 'function' && TAG_SYMBOL in reference) {
      if (entry.kind === 'path')
        throw new CacheConfigurationError(`Tag operation is in paths for "${eventType}"`)
      if (!Object.values(tags).includes(reference as never))
        throw new CacheConfigurationError(`Rule for "${eventType}" uses an unknown tag`)
    } else if (typeof reference === 'function' && PATH_SYMBOL in reference) {
      if (entry.kind === 'tag')
        throw new CacheConfigurationError(`Path operation is in tags for "${eventType}"`)
      if (!Object.values(paths).includes(reference as never))
        throw new CacheConfigurationError(`Rule for "${eventType}" uses an unknown path`)
      if (Array.isArray(item)) {
        const scope = (reference as typeof reference & { [PATH_SCOPE_SYMBOL]?: string })[
          PATH_SCOPE_SYMBOL
        ]
        const meta = getTagTemplateMeta(reference as TemplateMetaCarrier)
        if (!scope && meta?.keys.length)
          throw new CacheConfigurationError(
            `Scoped path operation for "${eventType}" must use a literal route pattern`,
          )
      }
    } else if (typeof reference === 'string') {
      if (
        !reference ||
        reference.length > 1024 ||
        (entry.kind === 'path' && !reference.startsWith('/'))
      )
        throw new CacheConfigurationError(`Invalid operation in rule for "${eventType}"`)
    } else {
      throw new CacheConfigurationError(`Invalid operation in rule for "${eventType}"`)
    }
  }
}
