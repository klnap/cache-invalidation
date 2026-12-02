import { CacheConfigurationError } from '../../core/errors.js'
import {
  CACHE_DEFINITION,
  type CacheDefinition,
  type CacheProfile,
  type CacheRuleDescriptor,
  type DefineCacheInput,
  type ExecutorMap,
  RULE_DESCRIPTOR,
  RULE_EVENT_TYPE,
  type SchemaMap,
} from './consumer-types.js'
import {
  PATH_SYMBOL,
  type PathDeclarations,
  TAG_SYMBOL,
  type TagDeclarations,
} from './host-types.js'
import { isCacheProfile } from './profile.js'
import { buildPathDefs, buildTagDefs } from './registry-builders.js'
import { createCacheInvalidationPostHandler } from './runtime.js'

export type {
  CacheDefinition,
  CacheInvalidationExecutionContext,
  CacheInvalidationExecutor,
  CacheInvalidationHandlerOptions,
  CacheInvalidationRuleContext,
  CacheInvalidationRuleResult,
  CacheProfile,
  DefineCacheInput,
} from './consumer-types.js'

type UnknownRecord = Record<string, unknown>
type FlatRules = Record<string, unknown>

const isPlainRecord = (value: unknown): value is UnknownRecord => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const ownDataEntries = (value: UnknownRecord, label: string): Array<[string, unknown]> =>
  Object.keys(value).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor)) {
      throw new CacheConfigurationError(`${label} must use own data properties`)
    }
    return [key, descriptor.value]
  })

const copyToSafeRecord = (value: UnknownRecord | undefined, label: string): UnknownRecord => {
  const output = Object.create(null) as UnknownRecord
  if (!value) return output
  for (const [key, entry] of ownDataEntries(value, label)) {
    Object.defineProperty(output, key, {
      value: entry,
      enumerable: true,
      configurable: false,
      writable: false,
    })
  }
  return Object.freeze(output)
}

const collectReferences = (
  tree: unknown,
  symbol: typeof TAG_SYMBOL | typeof PATH_SYMBOL,
  label: string,
): Record<string, (...args: never[]) => string> => {
  const found = Object.create(null) as Record<string, (...args: never[]) => string>
  const ancestors = new WeakSet<object>()
  const visit = (value: unknown): void => {
    if (typeof value === 'function') {
      const identity = (value as unknown as Record<PropertyKey, unknown>)[symbol]
      if (typeof identity !== 'string') {
        throw new CacheConfigurationError(`Invalid ${label} declaration`)
      }
      Object.defineProperty(found, identity, { value, enumerable: true })
      return
    }
    if (!isPlainRecord(value)) throw new CacheConfigurationError(`Invalid ${label} declaration`)
    if (ancestors.has(value))
      throw new CacheConfigurationError(`${label} declarations must not be cyclic`)
    ancestors.add(value)
    for (const [, child] of ownDataEntries(value, `${label} declarations`)) visit(child)
    ancestors.delete(value)
  }
  visit(tree)
  return found
}

const isProfileGroup = (value: unknown): value is readonly [unknown, readonly unknown[]] =>
  Array.isArray(value) && value.length === 2 && Array.isArray(value[1])

const snapshotProfile = (profile: CacheProfile): CacheProfile =>
  typeof profile === 'string' ? profile : Object.freeze({ expire: profile.expire })

const snapshotProfileGroup = (
  value: readonly [CacheProfile, readonly unknown[]],
): readonly [CacheProfile, readonly unknown[]] => {
  const group: [CacheProfile, readonly unknown[]] = [
    snapshotProfile(value[0]),
    Object.freeze([...value[1]]),
  ]
  return Object.freeze(group)
}

const validateReference = (
  value: unknown,
  expected: 'tag' | 'path',
  tags: Record<string, (...args: never[]) => string>,
  paths: Record<string, (...args: never[]) => string>,
  eventType: string,
): void => {
  if (typeof value === 'string') {
    if (!value || value.length > (expected === 'tag' ? 256 : 1024)) {
      throw new CacheConfigurationError(`Invalid ${expected} operation in rule for "${eventType}"`)
    }
    if (expected === 'path' && (!value.startsWith('/') || /[?#\\]/.test(value))) {
      throw new CacheConfigurationError(`Invalid path operation in rule for "${eventType}"`)
    }
    return
  }
  const symbol = expected === 'tag' ? TAG_SYMBOL : PATH_SYMBOL
  const registry = expected === 'tag' ? tags : paths
  if (typeof value !== 'function' || !(symbol in value)) {
    throw new CacheConfigurationError(
      `Rule for "${eventType}" contains an invalid ${expected} reference`,
    )
  }
  const identity = (value as unknown as Record<PropertyKey, unknown>)[symbol]
  if (typeof identity !== 'string' || registry[identity] !== value) {
    throw new CacheConfigurationError(
      `Rule for "${eventType}" contains an invalid ${expected} reference`,
    )
  }
}

function validateProfileGroup(
  value: unknown,
  tags: Record<string, (...args: never[]) => string>,
  paths: Record<string, (...args: never[]) => string>,
  eventType: string,
): asserts value is readonly [CacheProfile, readonly unknown[]] {
  if (!isProfileGroup(value) || !isCacheProfile(value[0]) || value[1].length === 0) {
    throw new CacheConfigurationError(`Invalid tag profile group in rule for "${eventType}"`)
  }
  for (const reference of value[1]) {
    validateReference(reference, 'tag', tags, paths, eventType)
  }
}

const validateAction = (
  action: unknown,
  tags: Record<string, (...args: never[]) => string>,
  paths: Record<string, (...args: never[]) => string>,
  eventType: string,
): unknown => {
  if (typeof action === 'function') {
    const boundType = (action as unknown as Record<PropertyKey, unknown>)[RULE_EVENT_TYPE]
    if (RULE_EVENT_TYPE in action && boundType !== eventType) {
      throw new CacheConfigurationError(
        `Rule for CloudEvent type "${eventType}" was bound to "${String(boundType)}"`,
      )
    }
    return action
  }

  const descriptor =
    isPlainRecord(action) &&
    Object.hasOwn(action, RULE_DESCRIPTOR) &&
    (action as unknown as Record<PropertyKey, unknown>)[RULE_DESCRIPTOR] === true
  if (Array.isArray(action)) {
    if (action.length === 0) throw new CacheConfigurationError(`Rule for "${eventType}" is empty`)
    const tagsOut: unknown[] = []
    const pathsOut: unknown[] = []
    for (const entry of action) {
      if (isProfileGroup(entry)) {
        validateProfileGroup(entry, tags, paths, eventType)
        tagsOut.push(snapshotProfileGroup(entry))
      } else if (typeof entry === 'function' && PATH_SYMBOL in entry) {
        validateReference(entry, 'path', tags, paths, eventType)
        pathsOut.push(entry)
      } else {
        validateReference(entry, 'tag', tags, paths, eventType)
        tagsOut.push(entry)
      }
    }
    return Object.freeze({ tags: Object.freeze(tagsOut), paths: Object.freeze(pathsOut) })
  }
  if (!descriptor) {
    throw new CacheConfigurationError(
      `Object rule for "${eventType}" must be created with rule({ tags, paths })`,
    )
  }

  const entries = ownDataEntries(action, `Rule descriptor for "${eventType}"`).filter(
    ([key]) => key !== String(RULE_DESCRIPTOR),
  )
  for (const [key] of entries) {
    if (key !== 'tags' && key !== 'paths') {
      throw new CacheConfigurationError(
        `Unsupported rule descriptor property "${key}" for "${eventType}"`,
      )
    }
  }
  const data = Object.fromEntries(entries) as { tags?: unknown; paths?: unknown }
  if (
    (data.tags !== undefined && !Array.isArray(data.tags)) ||
    (data.paths !== undefined && !Array.isArray(data.paths)) ||
    (!data.tags?.length && !data.paths?.length)
  ) {
    throw new CacheConfigurationError(`Rule descriptor for "${eventType}" must contain operations`)
  }
  const rawTagEntries = (data.tags ?? []) as readonly unknown[]
  const rawPathEntries = (data.paths ?? []) as readonly unknown[]
  const normalizedTags = rawTagEntries.map((entry) => {
    if (isProfileGroup(entry)) {
      validateProfileGroup(entry, tags, paths, eventType)
      return snapshotProfileGroup(entry)
    }
    validateReference(entry, 'tag', tags, paths, eventType)
    return entry
  })
  const normalizedPaths = rawPathEntries.map((entry) => {
    validateReference(entry, 'path', tags, paths, eventType)
    return entry
  })
  const tagEntries = Object.freeze(normalizedTags)
  const pathEntries = Object.freeze(normalizedPaths)
  return Object.freeze({
    ...(data.tags === undefined ? {} : { tags: tagEntries }),
    ...(data.paths === undefined ? {} : { paths: pathEntries }),
  })
}

const normalizeRuleTree = (
  rules: unknown,
  tags: Record<string, (...args: never[]) => string>,
  paths: Record<string, (...args: never[]) => string>,
): FlatRules => {
  if (!isPlainRecord(rules)) throw new CacheConfigurationError('Rules must be a plain object')
  const output = Object.create(null) as FlatRules
  const locations = new Map<string, string>()
  const ancestors = new WeakSet<object>()
  const visit = (group: UnknownRecord, segments: string[]): void => {
    if (ancestors.has(group)) throw new CacheConfigurationError('Rule groups must not be cyclic')
    ancestors.add(group)
    const entries = ownDataEntries(group, 'Rule groups')
    if (entries.length === 0) {
      throw new CacheConfigurationError(
        `Rule group "${segments.join('.') || '<root>'}" must not be empty`,
      )
    }
    for (const [key, value] of entries) {
      const location = [...segments, key]
      if (
        Array.isArray(value) ||
        typeof value === 'function' ||
        (isPlainRecord(value) && Object.hasOwn(value, RULE_DESCRIPTOR))
      ) {
        const previous = locations.get(key)
        if (previous) {
          throw new CacheConfigurationError(
            `Duplicate event type "${key}" declared at "${previous}" and "${location.join('.')}"`,
          )
        }
        locations.set(key, location.join('.'))
        Object.defineProperty(output, key, {
          value: validateAction(value, tags, paths, key),
          enumerable: true,
          configurable: false,
          writable: false,
        })
      } else if (isPlainRecord(value)) {
        visit(value, location)
      } else {
        throw new CacheConfigurationError(`Invalid rule node at "${location.join('.')}"`)
      }
    }
    ancestors.delete(group)
  }
  visit(rules, [])
  return Object.freeze(output)
}

export const defineCache = <
  const TTags extends TagDeclarations = Record<never, never>,
  const TPaths extends PathDeclarations = Record<never, never>,
  const TSchemas extends SchemaMap = Record<never, never>,
  const TExecutors extends ExecutorMap = ExecutorMap,
>(
  input: DefineCacheInput<TTags, TPaths, TSchemas, TExecutors>,
): CacheDefinition<TTags, TPaths, TSchemas, TExecutors> => {
  if (!isPlainRecord(input))
    throw new CacheConfigurationError('defineCache() requires a plain object')
  for (const [key] of ownDataEntries(input, 'defineCache() config')) {
    if (!['config', 'tags', 'paths', 'schemas', 'rules', 'execute'].includes(key)) {
      throw new CacheConfigurationError(`Unsupported defineCache() property "${key}"`)
    }
  }
  if (typeof input.rules !== 'function') {
    throw new CacheConfigurationError('defineCache() requires a rules function')
  }

  const tags = buildTagDefs<TTags>(input.tags ?? ({} as TTags))
  const paths = buildPathDefs<TPaths>(input.paths ?? ({} as TPaths))
  const tagReferences = collectReferences(tags, TAG_SYMBOL, 'tag')
  const pathReferences = collectReferences(paths, PATH_SYMBOL, 'path')
  const configuration = input.config
  if (configuration !== undefined && !isPlainRecord(configuration)) {
    throw new CacheConfigurationError('Cache config must be a plain object')
  }
  const configEntries = ownDataEntries(configuration ?? {}, 'Cache config')
  for (const [key] of configEntries) {
    if (key !== 'tags') {
      throw new CacheConfigurationError(`Unsupported cache config property "${key}"`)
    }
  }
  const configValues = Object.fromEntries(configEntries) as { tags?: unknown }
  let profile: CacheProfile | undefined
  if (configValues.tags !== undefined) {
    if (!isPlainRecord(configValues.tags)) {
      throw new CacheConfigurationError('config.tags must be a plain object')
    }
    const tagConfig = ownDataEntries(configValues.tags, 'config.tags')
    for (const [key] of tagConfig) {
      if (key !== 'profile')
        throw new CacheConfigurationError(`Unsupported config.tags property "${key}"`)
    }
    const configuredProfile = (configValues.tags as { profile?: CacheProfile }).profile
    if (configuredProfile !== undefined && !isCacheProfile(configuredProfile)) {
      throw new CacheConfigurationError('Invalid Next.js tag profile')
    }
    profile = configuredProfile === undefined ? undefined : snapshotProfile(configuredProfile)
  }
  if (input.schemas !== undefined && !isPlainRecord(input.schemas)) {
    throw new CacheConfigurationError('schemas must be a plain object')
  }
  const schemas = copyToSafeRecord(input.schemas, 'Event schemas')
  for (const [type, schema] of Object.entries(schemas)) {
    if (!type || !isPlainRecord(schema) || typeof schema['~standard'] !== 'object') {
      throw new CacheConfigurationError(`Invalid event schema for "${type}"`)
    }
    const standard = schema['~standard'] as UnknownRecord
    const validate = Object.getOwnPropertyDescriptor(standard, 'validate')
    if (!validate || !('value' in validate) || typeof validate.value !== 'function') {
      throw new CacheConfigurationError(`Invalid event schema for "${type}"`)
    }
  }

  let execute: UnknownRecord | undefined
  if (input.execute !== undefined) {
    if (!isPlainRecord(input.execute)) {
      throw new CacheConfigurationError('execute must be a plain object of functions')
    }
    execute = copyToSafeRecord(input.execute, 'Execution layers')
    for (const [name, executor] of Object.entries(execute)) {
      if (!name || typeof executor !== 'function') {
        throw new CacheConfigurationError('execute must be a plain object of functions')
      }
    }
  }
  const rawRules = input.rules({
    tags,
    paths,
    rule: (descriptor: CacheRuleDescriptor<TTags, TPaths>) => {
      if (!isPlainRecord(descriptor)) {
        throw new CacheConfigurationError('rule() requires a plain descriptor object')
      }
      const clone = Object.create(null) as UnknownRecord
      for (const [key, value] of ownDataEntries(descriptor, 'rule() descriptor')) {
        Object.defineProperty(clone, key, { value, enumerable: true })
      }
      Object.defineProperty(clone, RULE_DESCRIPTOR, { value: true })
      return Object.freeze(clone) as never
    },
    on: (type, resolve) => {
      const bound: typeof resolve = (context) => resolve(context)
      Object.defineProperty(bound, RULE_EVENT_TYPE, { value: type })
      return bound as never
    },
  })
  const rules = normalizeRuleTree(rawRules, tagReferences, pathReferences)

  const definition: CacheDefinition<TTags, TPaths, TSchemas, TExecutors> = Object.freeze({
    tags,
    paths,
    handler: (
      options: { secret: string } & import('./consumer-types.js').CacheInvalidationHandlerOptions,
    ) => createCacheInvalidationPostHandler({ config: definition, ...options }),
    [CACHE_DEFINITION]: Object.freeze({
      schemas: Object.freeze(schemas),
      rules,
      ...(profile === undefined ? {} : { profile }),
      ...(execute === undefined ? {} : { execute }),
      tagReferences: Object.freeze(tagReferences),
      pathReferences: Object.freeze(pathReferences),
    }),
  }) as unknown as CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
  return definition
}
