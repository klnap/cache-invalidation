import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { Webhook } from 'standardwebhooks'
import * as v from 'valibot'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CacheInvalidationExecutor, CacheProfile, DefineCacheInput } from './consumer-types.js'
import type { PathDeclarations, TagDeclarations } from './host-types.js'
import {
  resourceChangeV1DataSchema,
  resourceChangeV1DataSchemaUri,
} from '../../core/resource-changed-schema.js'

const revalidateTag = mock((_tag: string, _profile: unknown) => {})
const revalidatePath = mock((_path: string, _type?: string) => {})
mock.module('next/cache.js', () => ({ revalidateTag, revalidatePath }))
const { cacheInvalidationHandler, defineCache } = await import('./index.js')

const secret = `whsec_${Buffer.from('consumer-test-secret').toString('base64')}`
const source = 'https://cms.example/revalidation'

const signedRequest = (body: unknown, contentType = 'application/cloudevents+json') => {
  const raw = JSON.stringify(body)
  const id = 'wh_delivery_1'
  const timestamp = new Date()
  return new Request('http://localhost/api/revalidate', {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      'webhook-id': id,
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign(id, timestamp, raw),
    },
    body: raw,
  })
}

const resourceChangedEventType = 'payload.collection.pages'

const snapshotData = (resource: unknown): Record<string, unknown> => {
  if (!resource || typeof resource !== 'object') return {}
  const { type: _type, name: _name, ...data } = resource as Record<string, unknown>
  return data
}

const resourceType = (resource: unknown): string | undefined => {
  if (!resource || typeof resource !== 'object') return undefined
  const value = resource as Record<string, unknown>
  return typeof value.type === 'string' && typeof value.name === 'string'
    ? `${value.type}.${value.name}`
    : undefined
}

const event = (input: unknown, eventSource = source) => {
  const raw = input as Record<string, unknown>
  if (typeof raw.operation !== 'string') {
    return {
      specversion: '1.0',
      id: 'rev_1',
      source: eventSource,
      type: resourceChangedEventType,
      datacontenttype: 'application/json',
      data: input,
    }
  }
  const legacyAffected = Array.isArray(raw.affected) ? raw.affected : []
  const primary =
    raw.resource ?? (legacyAffected[0] as Record<string, unknown> | undefined)?.resource
  const matchingSnapshots = legacyAffected.filter(
    (entry) => resourceType((entry as Record<string, unknown>)?.resource) === resourceType(primary),
  ) as Record<string, unknown>[]
  const previous = matchingSnapshots[0]
  const currentSnapshot =
    primary && Object.keys(snapshotData(primary)).length > 0
      ? snapshotData(primary)
      : snapshotData(matchingSnapshots.at(-1)?.resource)
  const affected = legacyAffected.flatMap((entry) => {
    const resource = (entry as Record<string, unknown>)?.resource
    const type = resourceType(resource)
    return type ? [{ type, data: snapshotData(resource) }] : []
  })
  const type = resourceType(primary) ?? resourceChangedEventType
  return {
    specversion: '1.0',
    id: 'rev_1',
    source: eventSource,
    type,
    datacontenttype: 'application/json',
    dataschema: resourceChangeV1DataSchemaUri,
    data: {
      operation: raw.operation,
      before: previous ? snapshotData(previous.resource) : null,
      after:
        primary && Object.keys(snapshotData(primary)).length > 0
          ? snapshotData(primary)
          : currentSnapshot,
      ...(affected.length ? { affected } : {}),
    },
  }
}

const changeSnapshots = (data: unknown): Record<string, unknown>[] => {
  if (!data || typeof data !== 'object') return []
  const value = data as Record<string, unknown>
  return [value.before, value.after].filter(
    (snapshot): snapshot is Record<string, unknown> =>
      typeof snapshot === 'object' && snapshot !== null,
  )
}

const payloadTestSchemas = {
  'payload.collection.pages': resourceChangeV1DataSchema,
  'payload.collection.projects': resourceChangeV1DataSchema,
  'payload.collection.articles': resourceChangeV1DataSchema,
  'payload.collection.redirects': resourceChangeV1DataSchema,
  'payload.collection.categories': resourceChangeV1DataSchema,
  'payload.collection.products': resourceChangeV1DataSchema,
  'payload.global.navigation': resourceChangeV1DataSchema,
}
type PayloadTestSchemas = typeof payloadTestSchemas

type TestInput<
  TTags extends TagDeclarations,
  TPaths extends PathDeclarations,
  TSchemas extends Record<string, StandardSchemaV1>,
  TExecutors extends Record<string, CacheInvalidationExecutor>,
> = Omit<
  DefineCacheInput<TTags, TPaths, PayloadTestSchemas & TSchemas, TExecutors>,
  'config' | 'schemas'
> & {
  schemas?: TSchemas
  secret: string
  profile?: CacheProfile
  allowedSources?: readonly string[]
  maxBodyBytes?: number
  maxEvents?: number
  maxOperations?: number
  bodyTimeoutMs?: number
  executionTimeoutMs?: number
}

const testConsumer = <
  const TTags extends TagDeclarations = Record<never, never>,
  const TPaths extends PathDeclarations = Record<never, never>,
  const TSchemas extends Record<string, StandardSchemaV1> = Record<never, never>,
  const TExecutors extends Record<string, CacheInvalidationExecutor> = Record<
    string,
    CacheInvalidationExecutor
  >,
>(
  input: TestInput<TTags, TPaths, TSchemas, TExecutors>,
) => {
  const {
    secret: signingSecret,
    profile,
    allowedSources,
    schemas,
    maxBodyBytes,
    maxEvents,
    maxOperations,
    bodyTimeoutMs,
    executionTimeoutMs,
    ...cacheInput
  } = input
  const handlerOptions = {
    allowedSources,
    maxBodyBytes,
    maxEvents,
    maxOperations,
    bodyTimeoutMs,
    executionTimeoutMs,
  }
  const config = defineCache<TTags, TPaths, PayloadTestSchemas & TSchemas, TExecutors>({
    config: profile === undefined ? undefined : { tags: { profile } },
    schemas: { ...payloadTestSchemas, ...schemas },
    ...cacheInput,
  } as DefineCacheInput<TTags, TPaths, PayloadTestSchemas & TSchemas, TExecutors>)
  const POST = cacheInvalidationHandler({
    config,
    secret: signingSecret,
    ...handlerOptions,
  } as never)
  return { ...config, POST }
}

const makeConsumer = () =>
  testConsumer({
    secret,
    tags: { page: '[locale]:page:[slug]' },
    paths: { page: '/[locale]/[slug]' },
    rules: ({ tags, paths, on }) => ({
      'payload.collection.pages': on('payload.collection.pages', ({ data }) => {
        const snapshots = [data.before, data.after].filter(
          (snapshot): snapshot is Record<string, unknown> =>
            typeof snapshot === 'object' && snapshot !== null,
        )
        return {
          tags: snapshots.flatMap((resource) =>
            resource.locale && resource.slug
              ? [tags.page({ locale: String(resource.locale), slug: String(resource.slug) })]
              : [],
          ),
          paths: snapshots.flatMap((resource) =>
            resource.locale && resource.slug
              ? [paths.page({ locale: String(resource.locale), slug: String(resource.slug) })]
              : [],
          ),
        }
      }),
    }),
  })

beforeEach(() => {
  revalidateTag.mockClear()
  revalidatePath.mockClear()
})

it('resolves a nested parameterized tag from a validated custom event schema', async () => {
  const type = 'catalog.product.indexed'
  const config = defineCache({
    schemas: { [type]: v.object({ productId: v.string() }) },
    tags: { commerce: { products: { detail: 'product:[id]' } } },
    rules: ({ tags, on }) => ({
      [type]: on(type, ({ data }) => ({
        tags: [tags.commerce.products.detail({ id: data.productId })],
      })),
    }),
  })
  const POST = cacheInvalidationHandler({ config, secret })
  const response = await POST(
    signedRequest({
      specversion: '1.0',
      id: 'rev_product',
      source,
      type,
      datacontenttype: 'application/json',
      data: { productId: '42' },
    }),
  )

  expect(response.status).toBe(200)
  expect(revalidateTag).toHaveBeenCalledWith('product:42', { expire: 0 })
})

describe('defineCache', () => {
  it('uses the built-in resource-change schema and applies declarative rules to old and new identifiers', async () => {
    const { tags, paths, POST } = testConsumer({
      secret,
      tags: {
        projects: '[locale]:projects',
        project: '[locale]:project:[slug]',
        homepage: '[locale]:homepage',
      },
      paths: { project: '/[locale]/work/[slug]' },
      rules: ({ tags, paths }) => ({
        'payload.collection.projects': [tags.projects, tags.project, tags.homepage, paths.project],
      }),
    })

    expect(tags.project({ locale: 'pl', slug: 'example' })).toBe('pl:project:example')
    expect(paths.project({ locale: 'pl', slug: 'example' })).toBe('/pl/work/example')

    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'projects', locale: 'pl', slug: 'new' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'projects', locale: 'pl', slug: 'old' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'projects', locale: 'pl', slug: 'new' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'projects', locale: 'pl', slug: 'old' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag.mock.calls.map(([tag]) => tag)).toEqual([
      'pl:projects',
      'pl:project:old',
      'pl:homepage',
      'pl:project:new',
    ])
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      '/pl/work/old',
      '/pl/work/new',
    ])
  })

  it('expands flat mappings across previous and current identifiers and bounds cache planning', async () => {
    const { POST } = testConsumer({
      secret,
      maxOperations: 5,
      tags: {
        pages: '[locale]:pages',
        page: '[locale]:page:[slug]',
      },
      paths: { page: '/[locale]/[slug]' },
      rules: ({ tags, paths }) => ({
        'payload.collection.pages': [tags.pages, tags.page, paths.page],
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'new' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'old' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'new' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(413)
    expect(revalidateTag).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('deduplicates flat mapping operations for old and current identifiers', async () => {
    const { POST } = testConsumer({
      secret,
      tags: {
        pages: '[locale]:pages',
        page: '[locale]:page:[slug]',
      },
      paths: { page: '/[locale]/[slug]' },
      rules: ({ tags, paths }) => ({
        'payload.collection.pages': [tags.pages, tags.page, paths.page],
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'new' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'old' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'new' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: 'old' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag.mock.calls.map(([tag]) => tag)).toEqual([
      'pl:pages',
      'pl:page:old',
      'pl:page:new',
    ])
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual(['/pl/old', '/pl/new'])
  })

  it('resolves the global profile and explicit profile groups while expanding snapshots', async () => {
    const { POST } = testConsumer({
      secret,
      profile: 'hours',
      tags: {
        articles: '[locale]:articles',
        article: '[locale]:article:[slug]',
        homepage: '[locale]:homepage',
        sitemap: 'sitemap',
        redirects: 'redirects',
      },
      rules: ({ tags }) => ({
        'payload.collection.articles': [
          tags.articles,
          [{ expire: 0 }, [tags.article]],
          tags.homepage,
          [{ expire: 3600 }, [tags.sitemap]],
        ],
        'payload.collection.redirects': [tags.redirects],
      }),
    })

    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'articles' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'articles', locale: 'en', slug: 'old' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'articles', locale: 'en', slug: 'new' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'redirects', locale: 'en' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag.mock.calls).toEqual([
      ['en:articles', 'hours'],
      ['en:article:old', { expire: 0 }],
      ['en:homepage', 'hours'],
      ['sitemap', { expire: 3600 }],
      ['en:article:new', { expire: 0 }],
      ['redirects', 'hours'],
    ])
  })

  it('rejects conflicting native profiles for one tag independently of batch order', async () => {
    const { POST } = testConsumer({
      secret,
      profile: 'max',
      tags: { homepage: 'homepage' },
      rules: ({ tags }) => ({
        'payload.collection.articles': [tags.homepage],
        'payload.global.navigation': [[{ expire: 0 }, [tags.homepage]]],
      }),
    })
    const makeEvent = (id: string, resource: { type: string; name: string }) => ({
      ...event({
        operation: 'update',
        resource,
        affected: [{ operation: 'update', resource }],
      }),
      id,
    })
    const article = makeEvent('article-event', {
      type: 'payload.collection',
      name: 'articles',
    })
    const navigation = makeEvent('navigation-event', {
      type: 'payload.global',
      name: 'navigation',
    })

    for (const events of [
      [article, navigation],
      [navigation, article],
    ]) {
      revalidateTag.mockClear()
      const response = await POST(signedRequest(events, 'application/cloudevents-batch+json'))

      expect(response.status).toBe(400)
      expect(revalidateTag).not.toHaveBeenCalled()
    }
  })

  it('rejects incomparable named profiles for one tag without calling Next.js', async () => {
    const { POST } = testConsumer({
      secret,
      tags: { homepage: 'homepage' },
      rules: ({ tags }) => ({
        'payload.collection.articles': [['hours', [tags.homepage]]],
        'payload.global.navigation': [['editorial', [tags.homepage]]],
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'articles' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'articles' },
            },
            {
              operation: 'update',
              resource: { type: 'payload.global', name: 'navigation' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(400)
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('rejects profile conflicts before running a custom plan', async () => {
    const execute = mock(() => {
      throw new Error('index failed')
    })
    const { POST } = testConsumer({
      secret,
      tags: { homepage: 'homepage' },
      rules: ({ tags }) => ({
        'payload.collection.articles': () => ({
          operations: [{ layer: 'index', value: 'article' }],
          tags: [[{ expire: 0 }, [tags.homepage]]],
        }),
        'payload.global.navigation': [['max', [tags.homepage]]],
      }),
      execute: {
        index: execute,
      },
    })
    const response = await POST(
      signedRequest(
        [
          event({
            operation: 'update',
            resource: { type: 'payload.collection', name: 'articles' },
          }),
          event({
            operation: 'update',
            resource: { type: 'payload.global', name: 'navigation' },
          }),
        ],
        'application/cloudevents-batch+json',
      ),
    )

    expect(response.status).toBe(400)
    expect(execute).not.toHaveBeenCalled()
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('reports missing automatic template parameters without invalidating a malformed key', async () => {
    const { POST } = testConsumer({
      secret,
      paths: { page: '/[locale]/[slug]' },
      rules: ({ paths }) => ({
        'payload.collection.pages': [paths.page],
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages' },
          affected: [
            { operation: 'update', resource: { type: 'payload.collection', name: 'pages' } },
          ],
        }),
      ),
    )

    expect(response.status).toBe(400)
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('rejects unsafe path parameters from affected resource data before invalidation', async () => {
    const { POST } = testConsumer({
      secret,
      paths: { page: '/[locale]/[slug]' },
      rules: ({ paths }) => ({
        'payload.collection.pages': [paths.page],
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages', locale: 'pl', slug: '../private' },
          affected: [
            {
              operation: 'update',
              resource: {
                type: 'payload.collection',
                name: 'pages',
                locale: 'pl',
                slug: '../private',
              },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(400)
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('builds typed cache helpers and executes matching rules', async () => {
    const { tags, paths, POST } = makeConsumer()

    expect(tags.page({ locale: 'en', slug: 'home' })).toBe('en:page:home')
    expect(paths.page({ locale: 'en', slug: 'home' })).toBe('/en/home')

    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages', locale: 'en', slug: 'home' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'en', slug: 'home' },
            },
          ],
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag).toHaveBeenCalledWith('en:page:home', { expire: 0 })
    expect(revalidatePath).toHaveBeenCalledWith('/en/home')
  })

  it('rejects validly signed events with unregistered types before cache invalidation', async () => {
    const { POST } = makeConsumer()
    const response = await POST(
      signedRequest({
        ...event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages', locale: 'en', slug: 'home' },
          affected: [
            {
              operation: 'update',
              resource: { type: 'payload.collection', name: 'pages', locale: 'en', slug: 'home' },
            },
          ],
        }),
        type: 'com.example.unregistered.v1',
      }),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('validates the whole batch before running any cache operation', async () => {
    const { POST } = makeConsumer()
    const response = await POST(
      signedRequest(
        [
          event({
            operation: 'update',
            resource: { type: 'payload.collection', name: 'pages' },
            affected: [],
          }),
          {
            ...event({ operation: 'update', resource: {}, affected: [] }),
            id: 'rev_2',
            data: { operation: 'update', before: null, after: null },
          },
        ],
        'application/cloudevents-batch+json',
      ),
    )

    expect(response.status).toBe(400)
    expect(revalidateTag).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('validates custom schemas by event type and enforces allowedSources before execution', async () => {
    const executed = mock((_value: unknown) => {})
    const { POST } = testConsumer({
      secret,
      schemas: { 'com.example.billing.changed.v1': v.object({ key: v.string() }) },
      allowedSources: [source],
      rules: ({ on }) => ({
        'com.example.billing.changed.v1': on('com.example.billing.changed.v1', ({ data }) => ({
          operations: [{ layer: 'index', value: data.key }],
        })),
      }),
      execute: { index: ({ value }) => executed(value) },
    })
    const allowed = event({ key: 'billing' })
    const customEvent = {
      ...allowed,
      type: 'com.example.billing.changed.v1',
    }

    expect((await POST(signedRequest(customEvent))).status).toBe(200)
    expect(executed).toHaveBeenCalledWith('billing')
    executed.mockClear()

    expect(
      (await POST(signedRequest({ ...customEvent, source: 'https://untrusted.example/events' })))
        .status,
    ).toBe(403)
    expect(executed).not.toHaveBeenCalled()
  })

  it('validates custom schemas locally by exact event type', () => {
    const type = 'com.example.resource.changed'
    expect(() =>
      testConsumer({
        secret,
        schemas: { [type]: v.object({ key: v.string() }) },
        rules: ({ tags }) => ({ [type]: [tags.static] }),
        tags: { static: 'static' },
      }),
    ).not.toThrow()
  })

  it('allows one schema-bound resolver to be reused for several event types', () => {
    const firstType = 'com.example.product.indexed.v1'
    const secondType = 'com.example.product.refreshed.v1'
    const schema = v.object({ productId: v.string() })

    expect(() =>
      defineCache({
        schemas: { [firstType]: schema, [secondType]: schema },
        tags: { product: 'product:[id]' },
        rules: ({ tags, on }) => {
          const resolve = ({ data }: { data: { productId: string } }) => ({
            tags: [tags.product({ id: data.productId })],
          })
          return {
            [firstType]: on(firstType, resolve),
            [secondType]: on(secondType, resolve),
          }
        },
      }),
    ).not.toThrow()
  })

  it('deduplicates repeated event identities but executes equal IDs from distinct sources', async () => {
    const execute = mock(() => {})
    const { POST } = testConsumer({
      secret,
      rules: ({ on }) => ({
        [resourceChangedEventType]: on(resourceChangedEventType, () => ({
          operations: [{ layer: 'index', value: 'page' }],
        })),
      }),
      execute: { index: execute },
    })
    const payload = {
      operation: 'update',
      resource: { type: 'payload.collection', name: 'pages' },
      affected: [],
    }
    const events = [
      { ...event(payload), id: 'same-id' },
      { ...event(payload), id: 'same-id' },
      { ...event(payload, 'https://other.example/revalidation'), id: 'same-id' },
    ]
    const response = await POST(signedRequest(events, 'application/cloudevents-batch+json'))

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('combines object mappings and on rules with sequential custom execution', async () => {
    const order: string[] = []
    revalidateTag.mockImplementation(() => {
      order.push('next')
    })
    const { POST } = testConsumer({
      secret,
      tags: { page: '[locale]:page:[slug]' },
      rules: ({ tags, on }) => ({
        'payload.collection.pages': on('payload.collection.pages', ({ data }) => {
          const snapshots = changeSnapshots(data)
          const operations = snapshots.map((resource) => ({
            layer: 'index',
            value: { id: resource.id, slug: resource.slug },
          }))
          return {
            operations: [...operations, ...operations],
            tags: snapshots.flatMap((resource) =>
              resource.locale && resource.slug
                ? [tags.page({ locale: String(resource.locale), slug: String(resource.slug) })]
                : [],
            ),
          }
        }),
        'payload.collection.categories': [tags.page({ locale: 'en', slug: 'category-list' })],
      }),
      execute: {
        index: async ({ value, data }) => {
          order.push(
            `index:${JSON.stringify(value)}:${String((data as { operation?: unknown }).operation)}:${changeSnapshots(data).length}`,
          )
        },
      },
    })

    const response = await POST(
      signedRequest(
        [
          event({
            operation: 'update',
            resource: {
              type: 'payload.collection',
              name: 'pages',
              id: 'page-1',
              locale: 'en',
              slug: 'guide',
            },
            affected: [
              {
                operation: 'update',
                resource: {
                  type: 'payload.collection',
                  name: 'pages',
                  id: 'page-1',
                  locale: 'en',
                  slug: 'old-guide',
                },
              },
              {
                operation: 'update',
                resource: { type: 'payload.collection', name: 'categories', id: 'category-1' },
              },
            ],
          }),
          {
            ...event({
              operation: 'update',
              resource: { type: 'payload.collection', name: 'categories', id: 'category-1' },
            }),
            id: 'rev_categories',
          },
        ],
        'application/cloudevents-batch+json',
      ),
    )

    expect(response.status).toBe(200)
    expect(order).toEqual([
      'index:{"id":"page-1","slug":"old-guide"}:update:2',
      'index:{"id":"page-1","slug":"guide"}:update:2',
      'index:{"id":"page-1","slug":"old-guide"}:update:2',
      'index:{"id":"page-1","slug":"guide"}:update:2',
      'next',
      'next',
      'next',
    ])
    revalidateTag.mockImplementation(() => {})
    expect(revalidateTag).toHaveBeenCalledWith('en:page:guide', { expire: 0 })
    expect(revalidateTag).toHaveBeenCalledWith('en:page:category-list', { expire: 0 })
    expect(await response.json()).toMatchObject({
      results: [
        { layer: 'index', status: 'success' },
        { layer: 'index', status: 'success' },
        { layer: 'index', status: 'success' },
        { layer: 'index', status: 'success' },
        { layer: 'next', status: 'success' },
        { layer: 'next', status: 'success' },
        { layer: 'next', status: 'success' },
      ],
    })
  })

  it('skips a rule’s Next.js operations after custom failure but continues independent rules', async () => {
    const search = mock(() => {})
    const { POST } = testConsumer({
      secret,
      tags: { page: '[slug]' },
      rules: ({ tags, on }) => ({
        'payload.collection.pages': on('payload.collection.pages', () => ({
          operations: [
            { layer: 'index', value: { id: 'page-1' } },
            { layer: 'search', value: { id: 'page-1' } },
          ],
          tags: [tags.page({ slug: 'page' })],
        })),
        'payload.collection.categories': [tags.page({ slug: 'categories' })],
      }),
      execute: {
        index: () => {
          throw new Error('private index details')
        },
        search,
      },
    })
    const response = await POST(
      signedRequest(
        [
          event({
            operation: 'update',
            resource: { type: 'payload.collection', name: 'pages', id: 'page-1' },
            affected: [
              {
                operation: 'update',
                resource: { type: 'payload.collection', name: 'pages', id: 'page-1' },
              },
              {
                operation: 'update',
                resource: { type: 'payload.collection', name: 'categories', id: 'category-1' },
              },
            ],
          }),
          {
            ...event({
              operation: 'update',
              resource: { type: 'payload.collection', name: 'categories', id: 'category-1' },
            }),
            id: 'rev_categories',
          },
        ],
        'application/cloudevents-batch+json',
      ),
    )

    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain('private index details')
    expect(revalidateTag).toHaveBeenCalledWith('categories', { expire: 0 })
    expect(JSON.parse(body)).toMatchObject({
      results: [
        { layer: 'index', status: 'failed', error: { code: 'CUSTOM_EXECUTION_FAILED' } },
        { layer: 'search', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
        { layer: 'next', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
        { layer: 'next', status: 'success' },
      ],
    })
    expect(search).not.toHaveBeenCalled()
  })

  it('inherits native tag profiles and passes literal route scopes without inferring types for URLs', async () => {
    const { POST } = testConsumer({
      secret,
      profile: 'global-profile',
      tags: { one: 'one', two: 'two', three: 'three' },
      paths: {
        concrete: '/reports/concrete',
        report: ['/reports/[slug]', 'page'],
        site: ['/site', 'layout'],
      },
      rules: ({ tags, paths, on }) => ({
        'payload.collection.pages': on('payload.collection.pages', () => ({
          tags: [['tag-profile', [tags.one]], tags.two, tags.three],
          paths: [paths.concrete, paths.report, paths.site],
        })),
      }),
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages' },
          affected: [
            { operation: 'update', resource: { type: 'payload.collection', name: 'pages' } },
          ],
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(revalidateTag.mock.calls).toEqual([
      ['one', 'tag-profile'],
      ['two', 'global-profile'],
      ['three', 'global-profile'],
    ])
    expect(revalidatePath.mock.calls).toEqual([
      ['/reports/concrete'],
      ['/reports/[slug]', 'page'],
      ['/site', 'layout'],
    ])
  })

  it('rejects conflicting tag profiles before custom or Next.js side effects', async () => {
    const execute = mock(() => {})
    const { POST } = testConsumer({
      secret,
      tags: { shared: 'shared' },
      rules: ({ on, tags }) => ({
        [resourceChangedEventType]: on(resourceChangedEventType, () => ({
          tags: [
            ['first', [tags.shared]],
            ['second', [tags.shared]],
          ],
          operations: [{ layer: 'index', value: 'one' }],
        })),
      }),
      execute: { index: execute },
    })
    const response = await POST(signedRequest(event({ operation: 'update', affected: [] })))

    expect(response.status).toBe(400)
    expect(execute).not.toHaveBeenCalled()
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('rejects invalid signatures and non-POST methods', async () => {
    const { POST } = makeConsumer()
    const badSignature = signedRequest(event({}), 'application/cloudevents+json')
    badSignature.headers.set('webhook-signature', 'v1,invalid')

    expect((await POST(badSignature)).status).toBe(401)
    expect(
      (await POST(new Request('http://localhost/api/revalidate', { method: 'GET' }))).status,
    ).toBe(405)
  })

  it('cancels a stalled unauthenticated body after the configured read deadline', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'))
      },
      cancel() {
        cancelled = true
      },
    })
    const { POST } = testConsumer({
      secret,
      bodyTimeoutMs: 5,
      rules: () => ({ 'payload.collection.pages': ['unused'] }),
    })
    const request = new Request('http://localhost/api/revalidate', {
      method: 'POST',
      headers: { 'content-type': 'application/cloudevents+json' },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })

    expect((await POST(request)).status).toBe(408)
    expect(cancelled).toBe(true)
  })

  it('bounds custom operations and aborts an executor that exceeds its deadline', async () => {
    const controllerSignals: AbortSignal[] = []
    const { POST } = testConsumer({
      secret,
      executionTimeoutMs: 5,
      maxOperations: 1,
      rules: () => ({
        'payload.collection.pages': () => ({
          operations: [
            { layer: 'index', value: 'one' },
            { layer: 'index', value: 'two' },
          ],
        }),
      }),
      execute: {
        index: ({ signal }) => {
          controllerSignals.push(signal)
          return new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          )
        },
      },
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages' },
          affected: [],
        }),
      ),
    )

    expect(response.status).toBe(413)
    expect(controllerSignals).toHaveLength(0)
  })

  it('aborts a running custom operation at the configured execution deadline', async () => {
    const controllerSignals: AbortSignal[] = []
    let stoppedCooperatively = false
    const { POST } = testConsumer({
      secret,
      executionTimeoutMs: 5,
      rules: () => ({
        'payload.collection.pages': () => ({
          operations: [{ layer: 'index', value: 'one' }],
        }),
      }),
      execute: {
        index: ({ signal }) => {
          controllerSignals.push(signal)
          return new Promise<void>((resolve) =>
            signal.addEventListener(
              'abort',
              () => {
                stoppedCooperatively = true
                resolve()
              },
              { once: true },
            ),
          )
        },
      },
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'pages' },
          affected: [],
        }),
      ),
    )

    expect(response.status).toBe(500)
    expect(controllerSignals[0]?.aborted).toBe(true)
    expect(stoppedCooperatively).toBe(true)
    expect(await response.json()).toMatchObject({
      results: [{ layer: 'index', status: 'failed', error: { code: 'CUSTOM_EXECUTION_TIMEOUT' } }],
    })
  })

  it('does not claim an uncooperative executor was cancelled or run dependent work after timeout', async () => {
    let rejectLate!: (error: Error) => void
    let signal: AbortSignal | undefined
    const search = mock(() => {})
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const { POST } = testConsumer({
        secret,
        executionTimeoutMs: 5,
        rules: () => ({
          'payload.collection.products': () => ({
            operations: [
              { layer: 'index', value: 'product-1' },
              { layer: 'search', value: 'product-1' },
            ],
            tags: ['product:product-1'],
          }),
        }),
        execute: {
          index: ({ signal: executorSignal }) => {
            signal = executorSignal
            return new Promise<void>((_resolve, reject) => {
              rejectLate = reject
            })
          },
          search,
        },
      })
      const response = await POST(
        signedRequest(
          event({
            operation: 'update',
            resource: { type: 'payload.collection', name: 'products' },
            affected: [],
          }),
        ),
      )
      const body = await response.json()

      expect(response.status).toBe(500)
      expect(signal?.aborted).toBe(true)
      expect(body).toMatchObject({
        results: [
          { layer: 'index', status: 'failed', error: { code: 'CUSTOM_EXECUTION_TIMEOUT' } },
          { layer: 'search', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
          { layer: 'next', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
        ],
      })
      expect(search).not.toHaveBeenCalled()
      expect(revalidateTag).not.toHaveBeenCalled()

      rejectLate(new Error('late executor rejection'))
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(unhandled).toEqual([])
      expect(body.results[0]).toMatchObject({
        layer: 'index',
        status: 'failed',
        error: { code: 'CUSTOM_EXECUTION_TIMEOUT' },
      })
      expect(search).not.toHaveBeenCalled()
      expect(revalidateTag).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('keeps timeout outcomes and dependent skips after an uncooperative operation resolves late', async () => {
    let resolveLate!: () => void
    const search = mock(() => {})
    const { POST } = testConsumer({
      secret,
      executionTimeoutMs: 5,
      rules: () => ({
        'payload.collection.products': () => ({
          operations: [
            { layer: 'index', value: 'product-1' },
            { layer: 'search', value: 'product-1' },
          ],
          tags: ['product:product-1'],
        }),
      }),
      execute: {
        index: () =>
          new Promise<void>((resolve) => {
            resolveLate = resolve
          }),
        search,
      },
    })
    const response = await POST(
      signedRequest(
        event({
          operation: 'update',
          resource: { type: 'payload.collection', name: 'products' },
          affected: [],
        }),
      ),
    )
    const body = await response.json()

    resolveLate()
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(response.status).toBe(500)
    expect(body).toMatchObject({
      results: [
        { layer: 'index', status: 'failed', error: { code: 'CUSTOM_EXECUTION_TIMEOUT' } },
        { layer: 'search', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
        { layer: 'next', status: 'skipped', error: { code: 'DEPENDENCY_FAILED' } },
      ],
    })
    expect(search).not.toHaveBeenCalled()
    expect(revalidateTag).not.toHaveBeenCalled()
  })
})
