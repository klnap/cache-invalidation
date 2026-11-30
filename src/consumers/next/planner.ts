import { CacheConfigurationError, CacheSchemaError, CacheSourceError } from '../../core/errors.js'
import type { CloudEvent } from '../../core/cloudevents.js'
import type {
  CacheInvalidationRuleContext,
  CacheInvalidationRuleResult,
  CacheProfile,
  ExecutorMap,
  SchemaMap,
} from './consumer-types.js'
import type { PathReference, PathTemplate, TagReference, TagTemplate } from './host-types.js'
import { PATH_SCOPE_SYMBOL, PATH_SYMBOL, TAG_SYMBOL } from './host-types.js'
import { assertPathValue, assertTagValue, pathValueProblem } from './param-values.js'
import { isCacheProfile } from './profile.js'
import { getTagTemplateMeta, type TemplateMetaCarrier } from './compile-tag-template.js'
import type { ResourceChangeV1 } from '../../core/resource-changed-schema.js'
import { resourceChangeV1DataSchema } from '../../core/resource-changed-schema.js'
import { validateStandardSchema } from '../../core/standard-schema.js'

type Data = Record<string, unknown>
export type CacheOp =
  | { kind: 'tag'; value: string; profile: CacheProfile }
  | { kind: 'path'; value: string; type?: 'page' | 'layout' }
type CustomOp = { layer: string; value: unknown }
export type Plan = { event: CloudEvent; data: unknown; custom: CustomOp[]; cache: CacheOp[] }
export type OperationBudget = { limit: number; used: number }
type RuleValue =
  | readonly unknown[]
  | { tags?: readonly unknown[]; paths?: readonly unknown[]; operations?: readonly unknown[] }
  | ((
      context: CacheInvalidationRuleContext<
        unknown,
        Record<string, TagTemplate>,
        Record<string, PathTemplate>
      >,
    ) =>
      | CacheInvalidationRuleResult<Record<string, TagTemplate>, Record<string, PathTemplate>>
      | null
      | undefined)
export type RuntimeConfig = {
  tags: Readonly<Record<string, (...args: never[]) => string>>
  paths: Readonly<Record<string, (...args: never[]) => string>>
  tagHelpers: unknown
  pathHelpers: unknown
  schemas: SchemaMap
  rules: Readonly<Record<string, RuleValue>>
  profile?: CacheProfile
  execute?: ExecutorMap
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const asList = <T>(value: T | readonly T[] | undefined): readonly T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value as T]

const buildParams = (data: Data): Record<string, string | undefined> => {
  const params: Record<string, string | undefined> = Object.create(null)
  for (const [key, value] of Object.entries(data))
    if (typeof value === 'string') params[key] = value
  if (typeof data.id === 'number' && Number.isFinite(data.id)) params.id = String(data.id)
  return params
}

const resolveReference = (
  reference: TagReference | PathReference,
  data: Data,
  kind: 'tag' | 'path',
  tags: RuntimeConfig['tags'],
  paths: RuntimeConfig['paths'],
): { value: string; scope?: 'page' | 'layout' } => {
  const symbols = kind === 'tag' ? tags : paths
  const symbol = kind === 'tag' ? TAG_SYMBOL : PATH_SYMBOL
  if (
    typeof reference !== 'function' ||
    !(symbol in reference) ||
    symbols[reference[symbol] as string] !== reference
  )
    throw new CacheSchemaError(`Invalid ${kind} reference`)
  const scope =
    kind === 'path'
      ? (reference as PathReference & { [PATH_SCOPE_SYMBOL]?: 'page' | 'layout' })[
          PATH_SCOPE_SYMBOL
        ]
      : undefined
  if (scope) return { value: (reference as () => string)(), scope }
  const meta = getTagTemplateMeta(reference as TemplateMetaCarrier)
  if (!meta) throw new CacheSchemaError(`Invalid ${kind} reference`)
  const params = buildParams(data)
  for (const key of meta.keys) {
    const value = params[key]
    if (value === undefined || value === '')
      throw new CacheSchemaError(`Missing required ${kind} parameter "${key}"`)
    if (kind === 'tag') assertTagValue(key, value)
    else assertPathValue(key, value)
  }
  const value = meta.render(params)
  if (!value) throw new CacheSchemaError(`Missing required ${kind} parameter`)
  return { value }
}

type NormalizedRule = {
  tags: Array<{ reference: unknown; profile?: CacheProfile }>
  paths: unknown[]
  operations: readonly unknown[]
}

const normalizeRule = (action: unknown): NormalizedRule => {
  if (Array.isArray(action)) {
    const tags: NormalizedRule['tags'] = []
    const paths: unknown[] = []
    for (const item of action) {
      if (Array.isArray(item) && item.length === 2 && Array.isArray(item[1])) {
        if (!isCacheProfile(item[0]) || item[1].length === 0)
          throw new CacheSchemaError('Invalid Next.js tag profile group')
        for (const reference of item[1]) tags.push({ reference, profile: item[0] })
      } else if (typeof item === 'function' && PATH_SYMBOL in item) paths.push(item)
      else tags.push({ reference: item })
    }
    return { tags, paths, operations: [] }
  }
  if (!isRecord(action)) throw new CacheSchemaError('Invalid cache invalidation rule')
  for (const key of Object.keys(action))
    if (key !== 'tags' && key !== 'paths' && key !== 'operations')
      throw new CacheSchemaError(`Unsupported cache rule property "${key}"`)
  const tags: NormalizedRule['tags'] = []
  for (const item of asList(action.tags as readonly unknown[] | undefined)) {
    if (Array.isArray(item) && item.length === 2 && Array.isArray(item[1])) {
      if (!isCacheProfile(item[0]) || item[1].length === 0)
        throw new CacheSchemaError('Invalid Next.js tag profile group')
      for (const reference of item[1]) tags.push({ reference, profile: item[0] })
    } else tags.push({ reference: item })
  }
  return {
    tags,
    paths: asList(action.paths as readonly unknown[] | undefined) as unknown[],
    operations: asList(action.operations as readonly unknown[] | undefined),
  }
}

const consumeOperation = (budget: OperationBudget): void => {
  if (budget.used >= budget.limit)
    throw new CacheSourceError(`Too many operations (max ${budget.limit})`)
  budget.used += 1
}

const renderOperations = (
  result: unknown,
  contextData: unknown,
  config: RuntimeConfig,
  budget: OperationBudget,
  allowTemplateParameters = true,
): { cache: CacheOp[]; custom: CustomOp[] } => {
  const data = isRecord(contextData) ? contextData : (Object.create(null) as Data)
  const ops: CacheOp[] = []
  const custom: CustomOp[] = []
  const normalized = normalizeRule(result)
  const defaultProfile = config.profile ?? { expire: 0 }
  if (!isCacheProfile(defaultProfile)) throw new CacheSchemaError('Invalid Next.js cache profile')
  for (const operation of normalized.operations) {
    if (
      !isRecord(operation) ||
      typeof operation.layer !== 'string' ||
      !operation.layer ||
      !Object.hasOwn(config.execute ?? {}, operation.layer)
    )
      throw new CacheConfigurationError('Rule references an unconfigured execution layer')
    consumeOperation(budget)
    custom.push({ layer: operation.layer, value: operation.value })
  }
  for (const item of normalized.tags) {
    const raw = item.reference
    const chosen = item.profile ?? defaultProfile
    if (!isCacheProfile(chosen)) throw new CacheSchemaError('Invalid Next.js cache profile')
    let value: string
    if (typeof raw === 'function' && TAG_SYMBOL in raw) {
      const meta = getTagTemplateMeta(raw as TemplateMetaCarrier)
      if (!allowTemplateParameters && meta?.keys.length)
        throw new CacheSchemaError(
          'Parameterized declarative rules require Resource Change V1; use a programmable rule for custom event data',
        )
      value = resolveReference(raw as TagReference, data, 'tag', config.tags, config.paths).value
    } else if (typeof raw === 'string') value = raw
    else throw new CacheSchemaError('Invalid Next.js cache tag')
    if (!value || value.length > 256) throw new CacheSchemaError('Invalid Next.js cache tag')
    consumeOperation(budget)
    ops.push({ kind: 'tag', value, profile: chosen })
  }
  for (const item of normalized.paths) {
    const raw = Array.isArray(item) ? item[0] : item
    const override = Array.isArray(item) ? item[1] : undefined
    if (override !== undefined && override !== 'page' && override !== 'layout')
      throw new CacheSchemaError('Invalid Next.js cache path scope')
    let value: string
    let scope: 'page' | 'layout' | undefined
    if (typeof raw === 'function' && PATH_SYMBOL in raw) {
      const meta = getTagTemplateMeta(raw as TemplateMetaCarrier)
      if (!allowTemplateParameters && meta?.keys.length)
        throw new CacheSchemaError(
          'Parameterized declarative rules require Resource Change V1; use a programmable rule for custom event data',
        )
      const rendered = resolveReference(
        raw as PathReference,
        data,
        'path',
        config.tags,
        config.paths,
      )
      value = rendered.value
      scope = (override as 'page' | 'layout' | undefined) ?? rendered.scope
    } else if (typeof raw === 'string') value = raw
    else throw new CacheSchemaError('Invalid Next.js cache path')
    if (
      !value.startsWith('/') ||
      value.length > 1024 ||
      /[?#\\]/.test(value) ||
      value.includes('//')
    )
      throw new CacheSchemaError('Invalid Next.js cache path')
    for (const segment of value.split('/').slice(1)) {
      if (segment === '.' || segment === '..')
        throw new CacheSchemaError('Invalid Next.js cache path')
      if (!segment.includes('[') && pathValueProblem(segment))
        throw new CacheSchemaError('Invalid Next.js cache path')
    }
    consumeOperation(budget)
    ops.push({ kind: 'path', value, ...(scope ? { type: scope } : {}) })
  }
  return { cache: ops, custom }
}

export const isPayloadResourceChangeType = (type: string): boolean =>
  ['payload.collection.', 'payload.global.'].some(
    (prefix) => type.startsWith(prefix) && type.length > prefix.length,
  )

export const validateChange = async (data: unknown): Promise<ResourceChangeV1> => {
  try {
    return await validateStandardSchema(resourceChangeV1DataSchema, data)
  } catch {
    throw new CacheSchemaError('Invalid Resource Change V1 data')
  }
}

const snapshots = (change: ResourceChangeV1): readonly Data[] =>
  [change.before, change.after].filter((value): value is Data => value !== null)

export const planEvent = async (
  event: CloudEvent,
  change: ResourceChangeV1 | undefined,
  config: RuntimeConfig,
  budget: OperationBudget,
): Promise<Plan[]> => {
  const action = Object.hasOwn(config.rules, event.type)
    ? (config.rules[event.type] as RuleValue | undefined)
    : undefined
  const plans: Plan[] = []
  const makeContext = <T>(data: T) => ({
    event: event as CloudEvent<T>,
    data,
    tags: config.tagHelpers as CacheInvalidationRuleContext<
      T,
      Record<string, TagTemplate>,
      Record<string, PathTemplate>
    >['tags'],
    paths: config.pathHelpers as CacheInvalidationRuleContext<
      T,
      Record<string, TagTemplate>,
      Record<string, PathTemplate>
    >['paths'],
  })
  if (action !== undefined) {
    if (typeof action === 'function') {
      const data = event.data ?? change
      const result = action(makeContext(data) as never)
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof Reflect.get(result, 'then') === 'function'
      ) {
        void Promise.resolve(result).catch(() => {})
        throw new CacheSchemaError('Cache rule resolvers must return synchronously')
      }
      if (result) {
        const rendered = renderOperations(
          result as CacheInvalidationRuleResult<
            Record<string, TagTemplate>,
            Record<string, PathTemplate>
          >,
          data,
          config,
          budget,
        )
        plans.push({ event, data, ...rendered })
      }
    } else if (!change) {
      const rendered = renderOperations(action, event.data, config, budget, false)
      plans.push({ event, data: event.data, ...rendered })
    } else {
      const direct = normalizeRule(action)
      const primaryData = snapshots(change)
      if (!primaryData.length) {
        const onlyStatic = {
          tags: direct.tags
            .filter((item) => typeof item.reference !== 'function')
            .map((item) =>
              item.profile === undefined ? item.reference : [item.profile, [item.reference]],
            ),
          paths: direct.paths.filter(
            (item) => typeof (Array.isArray(item) ? item[0] : item) !== 'function',
          ),
          operations: direct.operations,
        }
        if (onlyStatic.tags.length || onlyStatic.paths.length)
          plans.push({
            event,
            data: change,
            ...renderOperations(onlyStatic as never, {}, config, budget),
          })
      }
      for (const data of primaryData)
        plans.push({ event, data, ...renderOperations(action, data, config, budget) })
    }
  }
  if (change) {
    for (const dependent of change.affected ?? []) {
      const dependentAction = Object.hasOwn(config.rules, dependent.type)
        ? (config.rules[dependent.type] as RuleValue | undefined)
        : undefined
      if (!dependentAction || typeof dependentAction === 'function') continue
      const data = dependent.data
      const ops = renderOperations(dependentAction, data, config, budget)
      plans.push({ event, data, custom: [], cache: ops.cache })
    }
  }
  return plans
}
