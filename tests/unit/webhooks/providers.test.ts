import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { signRequest } from '@contentful/node-apps-toolkit'
import { encodeSignatureHeader } from '@sanity/webhook'
import * as v from 'valibot'
import { createContentfulAdapter } from '../../fixtures/providers/contentful.js'
import { createSanityAdapter } from '../../fixtures/providers/sanity.js'

const revalidateTag = mock((_tag: string, _profile: unknown) => {})
const revalidatePath = mock((_path: string, _type?: string) => {})
mock.module('next/cache.js', () => ({ revalidateTag, revalidatePath }))
const { createCacheInvalidationHandler, defineCache } = await import(
  '../../../src/consumers/next/index.js'
)

const cache = defineCache({
  tags: { all: 'articles', article: 'article:[id]' },
  schemas: {
    'contentful.entry.changed': v.object({
      id: v.string(),
      operation: v.picklist(['publish', 'unpublish', 'delete']),
      contentType: v.optional(v.string()),
    }),
    'sanity.document.changed': v.object({
      id: v.string(),
      type: v.string(),
      operation: v.picklist(['create', 'update', 'delete']),
    }),
  },
  rules: ({ tags, on }) => ({
    'contentful.entry.changed': on('contentful.entry.changed', ({ data }) => ({
      tags: [tags.all, tags.article({ id: data.id })],
    })),
    'sanity.document.changed': on('sanity.document.changed', ({ data }) => ({
      tags: [tags.all, tags.article({ id: data.id })],
    })),
  }),
})

const invalidated = () => revalidateTag.mock.calls.map(([tag]) => tag).sort()
beforeEach(() => {
  revalidateTag.mockClear()
  revalidatePath.mockClear()
})

describe('Contentful (official @contentful/node-apps-toolkit signatures)', () => {
  const secret = 'c0ntentful'.padEnd(64, 'x')
  const options = { secret, spaceId: 'space1', environmentId: 'master' }
  const handler = createCacheInvalidationHandler({
    cache,
    adapter: createContentfulAdapter(options),
    allowedSources: ['urn:contentful:space1:master'],
  })
  const entry = (extra: Record<string, unknown> = {}) => ({
    sys: {
      id: 'entry-1',
      type: 'Entry',
      space: { sys: { id: 'space1' } },
      environment: { sys: { id: 'master' } },
      contentType: { sys: { id: 'article' } },
      revision: 4,
      ...extra,
    },
    fields: {},
  })

  const delivery = (
    body: string,
    topic: string | null,
    { path = '/hook?x=1', timestamp = Date.now() } = {},
  ) => {
    const signed = signRequest(
      secret,
      {
        method: 'POST',
        path,
        headers: {
          'content-type': 'application/vnd.contentful.management.v1+json',
          ...(topic ? { 'x-contentful-topic': topic } : {}),
        },
        body,
      },
      timestamp,
    )
    // The sender transmits the topic header itself; signRequest only returns signature headers.
    return { signed: { ...signed, ...(topic ? { 'x-contentful-topic': topic } : {}) }, body }
  }
  const request = (
    parts: { signed: Record<string, string>; body: string },
    { url = 'https://app.test/hook?x=1', extraHeaders = {} as Record<string, string> } = {},
  ) =>
    new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/vnd.contentful.management.v1+json',
        ...parts.signed,
        ...extraHeaders,
      },
      body: parts.body,
    })

  it.each([
    ['publish', 'ContentManagement.Entry.publish'],
    ['unpublish', 'ContentManagement.Entry.unpublish'],
    ['delete', 'ContentManagement.Entry.delete'],
  ])('invalidates the cache for an authentic %s', async (_name, topic) => {
    const response = await handler(request(delivery(JSON.stringify(entry()), topic)))
    expect(response.status).toBe(200)
    expect(invalidated()).toEqual(['article:entry-1', 'articles'])
  })

  it('accepts a deletion tombstone without contentType or revision', async () => {
    const tombstone = entry({
      type: 'DeletedEntry',
      revision: undefined,
      deletedAt: '2026-01-01T00:00:00Z',
    })
    delete (tombstone.sys as Record<string, unknown>).contentType
    const response = await handler(
      request(delivery(JSON.stringify(tombstone), 'ContentManagement.Entry.delete')),
    )
    expect(response.status).toBe(200)
    expect(invalidated()).toEqual(['article:entry-1', 'articles'])
  })

  it('gives a redelivery the same event identity and a new revision a new one', async () => {
    const adapter = createContentfulAdapter(options)
    const run = async (body: string) => {
      const incoming = request(delivery(body, 'ContentManagement.Entry.publish'))
      const result = await adapter({
        method: 'POST',
        url: incoming.url,
        headers: incoming.headers,
        rawBody: new Uint8Array(await incoming.arrayBuffer()),
        signal: new AbortController().signal,
      })
      return result.ok ? result.events[0] : undefined
    }
    const first = await run(JSON.stringify(entry()))
    const again = await run(JSON.stringify(entry()))
    const next = await run(JSON.stringify(entry({ revision: 5 })))
    expect(first?.id).toBe(again?.id)
    expect(next?.id).not.toBe(first?.id)
    expect(first).toMatchObject({
      specversion: '1.0',
      source: 'urn:contentful:space1:master',
      type: 'contentful.entry.changed',
      subject: 'entry-1',
    })
  })

  it('rejects tampered, re-serialized and mis-signed requests without invalidating', async () => {
    const good = delivery(JSON.stringify(entry()), 'ContentManagement.Entry.publish')
    const cases: [string, Request][] = [
      ['changed body', request({ ...good, body: JSON.stringify(entry({ id: 'other' })) })],
      ['re-serialized body', request({ ...good, body: JSON.stringify(entry(), null, 2) })],
      ['changed query string', request(good, { url: 'https://app.test/hook?x=2' })],
      ['changed path', request(good, { url: 'https://app.test/other?x=1' })],
      [
        'forged signature',
        request({ ...good, signed: { ...good.signed, 'x-contentful-signature': '0'.repeat(64) } }),
      ],
      [
        'wrong secret',
        request({
          body: good.body,
          signed: {
            ...signRequest('an0ther'.padEnd(64, 'y'), {
              method: 'POST',
              path: '/hook?x=1',
              headers: { 'x-contentful-topic': 'ContentManagement.Entry.publish' },
              body: good.body,
            }),
            'x-contentful-topic': 'ContentManagement.Entry.publish',
          },
        }),
      ],
    ]
    for (const [name, incoming] of cases) {
      expect((await handler(incoming)).status, name).toBe(401)
    }
    expect(invalidated()).toEqual([])
  })

  it('rejects a topic that the signature does not cover', async () => {
    const body = JSON.stringify(entry())
    const unsigned = delivery(body, null)
    const response = await handler(
      request(unsigned, {
        extraHeaders: { 'x-contentful-topic': 'ContentManagement.Entry.delete' },
      }),
    )
    expect(response.status).toBe(401)
    expect(invalidated()).toEqual([])
  })

  it('enforces freshness in both directions', async () => {
    const body = JSON.stringify(entry())
    const topic = 'ContentManagement.Entry.publish'
    const stale = request(delivery(body, topic, { timestamp: Date.now() - 120_000 }))
    const future = request(delivery(body, topic, { timestamp: Date.now() + 120_000 }))
    expect((await handler(stale)).status).toBe(401)
    expect((await handler(future)).status).toBe(401)
    expect(invalidated()).toEqual([])
  })

  it('rejects another space or environment and malformed payloads', async () => {
    const topic = 'ContentManagement.Entry.publish'
    const otherSpace = entry({ space: { sys: { id: 'space2' } } })
    expect((await handler(request(delivery(JSON.stringify(otherSpace), topic)))).status).toBe(403)
    const otherEnv = entry({ environment: { sys: { id: 'staging' } } })
    expect((await handler(request(delivery(JSON.stringify(otherEnv), topic)))).status).toBe(403)
    expect((await handler(request(delivery('{"sys":{}}', topic)))).status).toBe(400)
    expect((await handler(request(delivery('not json', topic)))).status).toBe(400)
    expect(invalidated()).toEqual([])
  })

  it('treats an authentic but irrelevant topic as a no-op', async () => {
    const response = await handler(
      request(delivery(JSON.stringify(entry()), 'ContentManagement.Entry.save')),
    )
    expect(response.status).toBe(200)
    expect(invalidated()).toEqual([])
  })
})

describe('Sanity (official @sanity/webhook signatures)', () => {
  const secret = 'sanity-webhook-secret'
  const options = { secret, projectId: 'proj1', dataset: 'production' }
  const handler = createCacheInvalidationHandler({
    cache,
    adapter: createSanityAdapter(options),
    allowedSources: ['urn:sanity:proj1:production'],
  })
  const document = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ _id: 'doc-1', _type: 'article', _rev: 'rev-1', operation: 'update', ...extra })
  const request = async (body: string, timestamp = Date.now(), signSecret = secret) =>
    new Request('https://app.test/hook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sanity-webhook-signature': await encodeSignatureHeader(body, timestamp, signSecret),
      },
      body,
    })

  it.each(['create', 'update', 'delete'])(
    'invalidates the cache for an authentic %s',
    async (operation) => {
      const response = await handler(await request(document({ operation })))
      expect(response.status).toBe(200)
      expect(invalidated()).toEqual(['article:doc-1', 'articles'])
    },
  )

  it('derives identity from the signed revision, not from unsigned headers', async () => {
    const adapter = createSanityAdapter(options)
    const run = async (body: string, headers: Record<string, string> = {}) => {
      const incoming = await request(body)
      const merged = new Headers(incoming.headers)
      for (const [name, value] of Object.entries(headers)) merged.set(name, value)
      const result = await adapter({
        method: 'POST',
        url: incoming.url,
        headers: merged,
        rawBody: new Uint8Array(await incoming.arrayBuffer()),
        signal: new AbortController().signal,
      })
      return result.ok ? result.events[0] : undefined
    }
    const first = await run(document(), { 'idempotency-key': 'a', 'sanity-project-id': 'evil' })
    const again = await run(document(), { 'idempotency-key': 'b', 'sanity-project-id': 'other' })
    expect(first?.id).toBe('doc-1:rev-1')
    expect(again?.id).toBe(first?.id)
    expect(first?.source).toBe('urn:sanity:proj1:production')
  })

  it('rejects forged, tampered and replayed requests without invalidating', async () => {
    const body = document()
    const forged = await request(body, Date.now(), 'wrong-secret')
    const tampered = new Request('https://app.test/hook', {
      method: 'POST',
      headers: (await request(body)).headers,
      body: document({ _id: 'other' }),
    })
    const stale = await request(body, Date.now() - 10 * 60_000)
    const future = await request(body, Date.now() + 10 * 60_000)
    const missing = new Request('https://app.test/hook', { method: 'POST', body })
    const garbled = new Request('https://app.test/hook', {
      method: 'POST',
      headers: { 'sanity-webhook-signature': 'nonsense' },
      body,
    })
    for (const incoming of [forged, tampered, stale, future, missing, garbled]) {
      expect((await handler(incoming)).status).toBe(401)
    }
    expect(invalidated()).toEqual([])
  })

  it('rejects malformed payloads and a source the consumer does not allow', async () => {
    expect((await handler(await request('{"_id":"x"}'))).status).toBe(400)
    expect((await handler(await request('not json'))).status).toBe(400)
    const otherProject = createCacheInvalidationHandler({
      cache,
      adapter: createSanityAdapter({ ...options, projectId: 'proj2' }),
      allowedSources: ['urn:sanity:proj1:production'],
    })
    expect((await otherProject(await request(document()))).status).toBe(403)
    expect(invalidated()).toEqual([])
  })
})
