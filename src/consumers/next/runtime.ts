import { revalidatePath, revalidateTag } from 'next/cache.js'
import { Webhook } from 'standardwebhooks'
import {
  assertLimit,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_EVENTS,
  MAX_BODY_BYTES_CEILING,
  MAX_EVENTS_CEILING,
} from '../../core/event-limits.js'
import {
  CacheConfigurationError,
  CacheRequestError,
  CacheSchemaError,
  CacheSourceError,
  CLOUDEVENTS_BATCH_JSON,
  CLOUDEVENTS_JSON,
  type CloudEvent,
  CloudEventParseError,
  parseCloudEvents,
  validateStandardSchema,
} from '../../core/index.js'
import type { Logger } from '../../core/types.js'
import { isAbsoluteUri } from '../../core/uri.js'
import {
  type ResourceChangeV1,
  resourceChangeV1DataSchema,
} from '../../core/resource-changed-schema.js'
import { getTagTemplateMeta, type TemplateMetaCarrier } from './compile-tag-template.js'
import {
  CACHE_DEFINITION,
  type CacheDefinition,
  type CacheInvalidationHandlerOptions,
  type CacheInvalidationRuleContext,
  type CacheInvalidationRuleResult,
  type CacheProfile,
  type ExecutorMap,
  type SchemaMap,
} from './consumer-types.js'
import {
  PATH_SCOPE_SYMBOL,
  PATH_SYMBOL,
  type PathReference,
  type PathTemplate,
  TAG_SYMBOL,
  type TagReference,
  type TagTemplate,
} from './host-types.js'
import { assertPathValue, assertTagValue, pathValueProblem } from './param-values.js'
import { isCacheProfile } from './profile.js'

type Data = Record<string, unknown>
type CacheOp =
  | { kind: 'tag'; value: string; profile: CacheProfile }
  | { kind: 'path'; value: string; type?: 'page' | 'layout' }
type CustomOp = { layer: string; value: unknown }
type Result = {
  layer: string
  operation: string
  status: 'success' | 'failed' | 'skipped'
  error?: { code: string; message: string }
}
type Plan = { event: CloudEvent; data: unknown; custom: CustomOp[]; cache: CacheOp[] }
type OperationBudget = { limit: number; used: number }
class SourceAuthorizationError extends Error {}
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
type RuntimeConfig = {
  tags: Readonly<Record<string, (...args: never[]) => string>>
  paths: Readonly<Record<string, (...args: never[]) => string>>
  tagHelpers: unknown
  pathHelpers: unknown
  schemas: SchemaMap
  rules: Readonly<Record<string, RuleValue>>
  profile?: CacheProfile
  execute?: ExecutorMap
}

const logErrorSafely = (
  logger: Logger | undefined,
  context: Record<string, unknown>,
  message: string,
): void => {
  try {
    logger?.error?.(context, message)
  } catch {
    // Observability callbacks must not interrupt invalidation or failure reporting.
  }
}

const withEventData = (event: CloudEvent, data: unknown): CloudEvent => {
  const { data_base64: _dataBase64, ...attributes } = event
  return { ...attributes, data } as CloudEvent
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const asList = <T>(value: T | readonly T[] | undefined): readonly T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value as T]
const readRawBody = async (
  request: Request,
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array> => {
  const declared = request.headers.get('content-length')
  if (declared && Number(declared) > maxBytes) throw new CacheSourceError('Request body too large')
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let timeout: ReturnType<typeof setTimeout>
  let timedOut = false
  let rejectTimeout: (error: Error) => void = () => {}
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject
  })
  timeout = setTimeout(() => {
    timedOut = true
    rejectTimeout(new CacheSourceError('Request body timed out'))
    void reader.cancel().catch(() => undefined)
  }, timeoutMs)
  try {
    while (true) {
      const next = await Promise.race([reader.read(), timeoutPromise])
      if (next.done) break
      size += next.value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined)
        throw new CacheSourceError('Request body too large')
      }
      chunks.push(next.value)
    }
  } finally {
    clearTimeout(timeout!)
    if (!timedOut) reader.releaseLock()
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

const json = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(json).join(',')}]`
  if (isRecord(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${json(value[key])}`)
      .join(',')}}`
  return JSON.stringify(value)
}

const response = (status: number, body: unknown, requestId: string): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
  })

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

const isPayloadResourceChangeType = (type: string): boolean =>
  ['payload.collection.', 'payload.global.'].some(
    (prefix) => type.startsWith(prefix) && type.length > prefix.length,
  )

const validateChange = async (data: unknown): Promise<ResourceChangeV1> => {
  try {
    return (await validateStandardSchema(resourceChangeV1DataSchema, data)) as ResourceChangeV1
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

const errorStatus = (error: unknown): number =>
  error instanceof CacheRequestError
    ? 401
    : error instanceof SourceAuthorizationError
      ? 403
      : error instanceof CloudEventParseError
        ? 400
        : error instanceof CacheSourceError
          ? error.message === 'Request body timed out'
            ? 408
            : error.message === 'Request body too large' || error.message.startsWith('Too many')
              ? 413
              : 400
          : error instanceof CacheSchemaError || error instanceof CacheConfigurationError
            ? 400
            : 500

const publicError = (status: number): string => {
  if (status === 401) return 'Unauthorized'
  if (status === 403) return 'Event source not allowed'
  if (status === 408) return 'Request timed out'
  if (status === 413) return 'Request limit exceeded'
  if (status >= 500) return 'Internal server error'
  return 'Invalid request'
}

export const createCacheInvalidationPostHandler = <
  TTags extends import('./host-types.js').TagDeclarations,
  TPaths extends import('./host-types.js').PathDeclarations,
  TSchemas extends SchemaMap,
  TExecutors extends ExecutorMap,
>(
  input: {
    config: CacheDefinition<TTags, TPaths, TSchemas, TExecutors>
    secret: string
  } & CacheInvalidationHandlerOptions,
): ((request: Request) => Promise<Response>) => {
  if (typeof input.secret !== 'string' || input.secret.length === 0)
    throw new CacheConfigurationError('A non-empty webhook secret is required')
  const state = input.config[CACHE_DEFINITION]
  const config: RuntimeConfig = {
    tags: state.tagReferences,
    paths: state.pathReferences,
    tagHelpers: input.config.tags,
    pathHelpers: input.config.paths,
    schemas: state.schemas,
    rules: state.rules as never,
    profile: state.profile,
    execute: state.execute,
  }
  const allowedSources =
    input.allowedSources === undefined ? undefined : Object.freeze([...input.allowedSources])
  if (allowedSources?.some((source) => !isAbsoluteUri(source)))
    throw new CacheConfigurationError('allowedSources must contain absolute URIs')
  const maxBodyBytes = assertLimit(
    'maxBodyBytes',
    input.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    MAX_BODY_BYTES_CEILING,
  )
  const bodyTimeoutMs = assertLimit('bodyTimeoutMs', input.bodyTimeoutMs ?? 15_000, 60_000)
  const maxEvents = assertLimit(
    'maxEvents',
    input.maxEvents ?? DEFAULT_MAX_EVENTS,
    MAX_EVENTS_CEILING,
  )
  const maxOperations = assertLimit('maxOperations', input.maxOperations ?? 1000, 10_000)
  const executionTimeoutMs = assertLimit(
    'executionTimeoutMs',
    input.executionTimeoutMs ?? 15_000,
    60_000,
  )
  const webhook = new Webhook(input.secret)
  const POST = async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID()
    if (request.method !== 'POST') return response(405, { error: 'Method not allowed' }, requestId)
    const contentType = request.headers.get('content-type') ?? ''
    const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase()
    if (mediaType !== CLOUDEVENTS_JSON && mediaType !== CLOUDEVENTS_BATCH_JSON)
      return response(415, { error: 'Unsupported content type' }, requestId)
    let webhookId = ''
    try {
      const body = await readRawBody(request, maxBodyBytes, bodyTimeoutMs)
      const id = request.headers.get('webhook-id') ?? ''
      const timestamp = request.headers.get('webhook-timestamp') ?? ''
      const signature = request.headers.get('webhook-signature') ?? ''
      if (!id || !/^\d+$/.test(timestamp) || !signature)
        throw new CacheRequestError('Invalid webhook headers')
      try {
        webhook.verify(
          body,
          { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature },
          { jsonParse: false },
        )
      } catch {
        throw new CacheRequestError('Invalid webhook signature or timestamp')
      }
      webhookId = id
      let parsed: unknown
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
      } catch {
        throw new CacheSchemaError('Invalid JSON')
      }
      if (
        mediaType === CLOUDEVENTS_BATCH_JSON &&
        Array.isArray(parsed) &&
        parsed.length > maxEvents
      )
        throw new CacheSourceError(`Too many events (max ${maxEvents})`)
      const events = parseCloudEvents(parsed, contentType)
      const unique = new Map<string, CloudEvent>()
      for (const event of events) {
        if (allowedSources && !allowedSources.includes(event.source))
          throw new SourceAuthorizationError('Disallowed event source')
        const key = `${event.source}\0${event.id}`
        const previous = unique.get(key)
        if (previous && json(previous) !== json(event))
          throw new CacheSchemaError('Conflicting CloudEvents share the same source and id')
        if (!previous) unique.set(key, event)
      }
      const plans: Plan[] = []
      const ignored: string[] = []
      const operationBudget: OperationBudget = { limit: maxOperations, used: 0 }
      for (let event of unique.values()) {
        const hasRule = Object.hasOwn(config.rules, event.type)
        const knownSchema = Object.hasOwn(config.schemas, event.type)
          ? config.schemas[event.type]
          : undefined
        if (knownSchema && knownSchema !== resourceChangeV1DataSchema)
          event = withEventData(event, await validateStandardSchema(knownSchema, event.data))
        const isResourceChange =
          isPayloadResourceChangeType(event.type) || knownSchema === resourceChangeV1DataSchema
        const change = isResourceChange ? await validateChange(event.data) : undefined
        if (!hasRule && !change) {
          ignored.push(event.id)
          continue
        }
        if (change) {
          event = withEventData(event, change)
        }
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
      const results: Result[] = ignored.map((eventId) => ({
        layer: 'next',
        operation: eventId,
        status: 'skipped',
        error: { code: 'UNHANDLED_EVENT', message: 'No local rule handles this event type' },
      }))
      const eligible: CacheOp[] = []
      let failed = false
      for (const plan of plans) {
        let succeeded = true
        for (const [index, operation] of plan.custom.entries()) {
          const executor = config.execute?.[operation.layer]
          const controller = new AbortController()
          let timer: ReturnType<typeof setTimeout>
          try {
            await Promise.race([
              executor!({
                event: plan.event,
                data: plan.data,
                value: operation.value,
                signal: controller.signal,
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  reject(new Error('Custom cache execution timed out'))
                  controller.abort()
                }, executionTimeoutMs)
              }),
            ])
            results.push({ layer: operation.layer, operation: plan.event.id, status: 'success' })
          } catch (error) {
            failed = true
            succeeded = false
            const timeout = controller.signal.aborted
            results.push({
              layer: operation.layer,
              operation: plan.event.id,
              status: 'failed',
              error: {
                code: timeout ? 'CUSTOM_EXECUTION_TIMEOUT' : 'CUSTOM_EXECUTION_FAILED',
                message: timeout
                  ? 'Custom cache execution timed out'
                  : 'Custom cache execution failed',
              },
            })
            for (const skipped of plan.custom.slice(index + 1))
              results.push({
                layer: skipped.layer,
                operation: plan.event.id,
                status: 'skipped',
                error: {
                  code: 'DEPENDENCY_FAILED',
                  message: 'A preceding custom operation failed',
                },
              })
            logErrorSafely(
              input.logger,
              {
                requestId,
                webhookId,
                eventId: plan.event.id,
                error: error instanceof Error ? error.name : 'UnknownError',
              },
              'cache.layer.failed',
            )
            break
          } finally {
            clearTimeout(timer!)
          }
        }
        if (succeeded) eligible.push(...plan.cache)
        else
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
            { requestId, webhookId, error: error instanceof Error ? error.name : 'UnknownError' },
            'cache.operation.failed',
          )
        }
      }
      return response(failed ? 500 : 200, { requestId, results }, requestId)
    } catch (error) {
      const status = errorStatus(error)
      logErrorSafely(
        input.logger,
        {
          requestId,
          status,
          webhookId,
          error: error instanceof Error ? error.name : 'UnknownError',
        },
        'cache.request.failed',
      )
      return response(status, { requestId, error: publicError(status) }, requestId)
    }
  }
  return POST
}
