import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import type { CloudEvent } from '../../../../src/core/cloudevents.js'
import { resourceChangeV1DataSchema } from '../../../../src/core/resource-changed-schema.js'

const revalidateTag = mock((_tag: string, _profile: unknown) => {})
const revalidatePath = mock((_path: string, _type?: string) => {})
mock.module('next/cache.js', () => ({ revalidateTag, revalidatePath }))
const { createCacheInvalidationHandler, createNextCacheConsumer, defineCache } = await import(
  '../../../../src/consumers/next/index.js'
)

const secret = `whsec_${Buffer.from('next-ingress-secret').toString('base64')}`
const cache = defineCache({
  tags: { products: 'products', product: 'product:[id]' },
  paths: { product: '/products/[slug]' },
  rules: ({ tags, paths }) => ({
    'payload.collection.products': {
      tags: [tags.products, tags.product],
      paths: [paths.product],
    },
  }),
})

const logical = {
  specversion: '1.0',
  id: 'evt-1',
  source: 'https://cms.example',
  type: 'payload.collection.products',
  data: {
    operation: 'update',
    before: { id: 'p1', slug: 'old' },
    after: { id: 'p1', slug: 'new' },
  },
} as CloudEvent

const native = (event: CloudEvent = logical) => {
  const body = JSON.stringify(event)
  const timestamp = new Date()
  return new Request('https://app.test/api/invalidate', {
    method: 'POST',
    headers: {
      'content-type': 'application/cloudevents+json',
      'webhook-id': 'm1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('m1', timestamp, body),
    },
    body,
  })
}
const signedCustom = (body: string, signingSecret = secret) => {
  const timestamp = new Date()
  return new Request('https://app.test/api/invalidate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': 'm2',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(signingSecret).sign('m2', timestamp, body),
    },
    body,
  })
}
const hmacRequest = (body: string, key = 'k') =>
  new Request('https://app.test/api/invalidate', {
    method: 'POST',
    headers: { 'x-signature': createHmac('sha256', key).update(body).digest('hex') },
    body,
  })

const calls = () => ({
  tags: revalidateTag.mock.calls.map(([tag]) => tag).sort(),
  paths: revalidatePath.mock.calls.map(([path]) => path).sort(),
})

beforeEach(() => {
  revalidateTag.mockClear()
  revalidatePath.mockClear()
})

describe('Next.js consumer across ingress modes', () => {
  it('produces the same invalidation for native, decoder, adapter and direct consumption', async () => {
    const results: ReturnType<typeof calls>[] = []
    const record = async (run: () => Promise<unknown>) => {
      revalidateTag.mockClear()
      revalidatePath.mockClear()
      await run()
      results.push(calls())
    }

    await record(() => createCacheInvalidationHandler({ cache, secret })(native()))
    await record(() =>
      createCacheInvalidationHandler({
        cache,
        secret,
        decode: () => ({ ok: true, events: [logical] }),
      })(signedCustom('{}')),
    )
    await record(() =>
      createCacheInvalidationHandler({
        cache,
        adapter: () => ({ ok: true, events: [logical] }),
      })(hmacRequest('{}')),
    )
    await record(() => createNextCacheConsumer({ cache }).consume([logical]))

    expect(results[0]).toEqual({
      tags: ['product:p1', 'products'],
      paths: ['/products/new', '/products/old'],
    })
    for (const result of results) expect(result).toEqual(results[0]!)
  })

  it('leaves the cache untouched when authentication fails in any mode', async () => {
    const adapter = createCacheInvalidationHandler({
      cache,
      adapter: ({ headers, rawBody }) =>
        headers.get('x-signature') === createHmac('sha256', 'k').update(rawBody).digest('hex')
          ? { ok: true, events: [logical] }
          : { ok: false, reason: 'unauthorized' },
    })
    expect((await adapter(hmacRequest('{}', 'wrong'))).status).toBe(401)

    const decoder = createCacheInvalidationHandler({
      cache,
      secret,
      decode: () => ({ ok: true, events: [logical] }),
    })
    const otherSecret = `whsec_${Buffer.from('another').toString('base64')}`
    expect((await decoder(signedCustom('{}', otherSecret))).status).toBe(401)

    const nativeHandler = createCacheInvalidationHandler({ cache, secret })
    expect(
      (
        await nativeHandler(
          new Request('https://app.test/api/invalidate', {
            method: 'POST',
            headers: { 'content-type': 'application/cloudevents+json' },
            body: JSON.stringify(logical),
          }),
        )
      ).status,
    ).toBe(401)
    expect(calls()).toEqual({ tags: [], paths: [] })
  })

  it('does not invalidate after an adapter timeout, even if it resolves later', async () => {
    const handler = createCacheInvalidationHandler({
      cache,
      adapterTimeoutMs: 20,
      adapter: () =>
        new Promise((resolve) => setTimeout(() => resolve({ ok: true, events: [logical] }), 80)),
    })
    expect((await handler(hmacRequest('{}'))).status).toBe(503)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(calls()).toEqual({ tags: [], paths: [] })
  })

  it('rejects a bad batch as a whole before any native operation', async () => {
    const good = logical
    const bad = {
      ...logical,
      id: 'evt-2',
      data: { operation: 'update', before: null },
    } as CloudEvent
    const handler = createCacheInvalidationHandler({
      cache,
      adapter: () => ({ ok: true, events: [good, bad] }),
    })
    expect((await handler(hmacRequest('{}'))).status).toBe(400)
    expect(calls()).toEqual({ tags: [], paths: [] })
  })

  it('applies the consumer source policy to adapter output', async () => {
    const handler = createCacheInvalidationHandler({
      cache,
      allowedSources: ['https://other.example'],
      adapter: () => ({ ok: true, events: [logical] }),
    })
    expect((await handler(hmacRequest('{}'))).status).toBe(403)
    expect(calls()).toEqual({ tags: [], paths: [] })
  })

  it('requires a cache definition', () => {
    expect(() => createNextCacheConsumer({ cache: {} as never })).toThrow(/defineCache/)
    expect(() => createCacheInvalidationHandler({ cache: {} as never, secret })).toThrow(
      /defineCache/,
    )
  })
})

describe('Resource Change V1 for non-Payload event types', () => {
  const external = defineCache({
    tags: { product: 'product:[id]' },
    paths: { product: '/products/[slug]' },
    schemas: { 'sanity.document.product': resourceChangeV1DataSchema },
    rules: ({ tags, paths }) => ({
      'sanity.document.product': { tags: [tags.product], paths: [paths.product] },
    }),
  })
  const change = (data: unknown) =>
    ({
      specversion: '1.0',
      id: 'evt-x',
      source: 'urn:sanity:p:d',
      type: 'sanity.document.product',
      data,
    }) as CloudEvent

  it('expands before and after snapshots independently, as for Payload events', async () => {
    const consumer = createNextCacheConsumer({ cache: external })
    await consumer.consume([
      change({
        operation: 'update',
        before: { id: 'p1', slug: 'old' },
        after: { id: 'p1', slug: 'new' },
      }),
    ])
    expect(calls()).toEqual({ tags: ['product:p1'], paths: ['/products/new', '/products/old'] })
  })

  it('does not invent a previous state the producer did not send', async () => {
    const consumer = createNextCacheConsumer({ cache: external })
    await consumer.consume([
      change({ operation: 'create', before: null, after: { id: 'p2', slug: 'fresh' } }),
    ])
    expect(calls()).toEqual({ tags: ['product:p2'], paths: ['/products/fresh'] })
  })

  it('rejects data that is not Resource Change V1 before any invalidation', async () => {
    const consumer = createNextCacheConsumer({ cache: external })
    await expect(consumer.consume([change({ id: 'p3' })])).rejects.toThrow()
    expect(calls()).toEqual({ tags: [], paths: [] })
  })
})
