import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { signRequest } from '@contentful/node-apps-toolkit'
import { encodeSignatureHeader } from '@sanity/webhook'
import * as v from 'valibot'
import { createContentfulAdapter } from '../../fixtures/providers/contentful.js'
import { resourceChangeV1DataSchema } from '../../../src/core/resource-changed-schema.js'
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
    'sanity.document.article': resourceChangeV1DataSchema,
  },
  rules: ({ tags, on }) => ({
    'contentful.entry.changed': on('contentful.entry.changed', ({ data }) => ({
      tags: [tags.all, tags.article({ id: data.id })],
    })),
    'sanity.document.article': on('sanity.document.article', ({ data }) => ({
      tags: [
        tags.all,
        ...[data.before, data.after].flatMap((snapshot) =>
          typeof snapshot?._id === 'string' ? [tags.article({ id: snapshot._id })] : [],
        ),
      ],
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

  describe('event identity', () => {
    const identityOf = async (
      body: string,
      topic: string,
      extraHeaders: Record<string, string> = {},
      signKey?: string,
    ) => {
      const signed = signRequest(
        secret,
        {
          method: 'POST',
          path: '/hook?x=1',
          headers: {
            'content-type': 'application/vnd.contentful.management.v1+json',
            'x-contentful-topic': topic,
            ...(signKey ? { 'x-contentful-idempotency-key': signKey } : {}),
          },
          body,
        },
        Date.now(),
      )
      const incoming = new Request('https://app.test/hook?x=1', {
        method: 'POST',
        headers: {
          'content-type': 'application/vnd.contentful.management.v1+json',
          'x-contentful-topic': topic,
          ...(signKey ? { 'x-contentful-idempotency-key': signKey } : {}),
          ...signed,
          ...extraHeaders,
        },
        body,
      })
      const result = await createContentfulAdapter(options)({
        method: 'POST',
        url: incoming.url,
        headers: incoming.headers,
        rawBody: new Uint8Array(await incoming.arrayBuffer()),
        signal: new AbortController().signal,
      })
      return result.ok ? result.events[0]?.id : undefined
    }

    it('separates repeated distinct operations on one entry and is stable across redelivery', async () => {
      const publish = (revision: number) =>
        identityOf(JSON.stringify(entry({ revision })), 'ContentManagement.Entry.publish')
      const unpublish = (revision: number) =>
        identityOf(JSON.stringify(entry({ revision })), 'ContentManagement.Entry.unpublish')
      const ids = [await publish(4), await unpublish(5), await publish(6), await unpublish(7)]
      expect(new Set(ids).size).toBe(4)
      expect(await publish(4)).toBe(ids[0])
      expect(await unpublish(5)).toBe(ids[1])
    })

    it('prefers a provider idempotency key only when the signature covers it', async () => {
      const body = JSON.stringify(entry())
      const topic = 'ContentManagement.Entry.publish'
      expect(await identityOf(body, topic, {}, 'signed-key-1')).toBe('signed-key-1')
      // The same header added after signing is ignored; identity falls back to the signed body.
      expect(await identityOf(body, topic, { 'x-contentful-idempotency-key': 'forged' })).toBe(
        'publish:entry-1:4',
      )
    })

    it('does not claim identity for a delivery with nothing to derive it from', async () => {
      const bare = entry({ revision: undefined })
      expect(
        await identityOf(JSON.stringify(bare), 'ContentManagement.Entry.publish'),
      ).toBeUndefined()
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
  const doc = (rev: string, extra: Record<string, unknown> = {}) => ({
    _id: 'doc-1',
    _type: 'article',
    _rev: rev,
    title: 'T',
    ...extra,
  })
  const delivery = (before: unknown, after: unknown) => JSON.stringify({ before, after })
  const request = async (body: string, timestamp = Date.now(), signSecret = secret) =>
    new Request('https://app.test/hook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sanity-webhook-signature': await encodeSignatureHeader(body, timestamp, signSecret),
      },
      body,
    })
  const eventOf = async (body: string, headers: Record<string, string> = {}) => {
    const incoming = await request(body)
    const merged = new Headers(incoming.headers)
    for (const [name, value] of Object.entries(headers)) merged.set(name, value)
    const result = await createSanityAdapter(options)({
      method: 'POST',
      url: incoming.url,
      headers: merged,
      rawBody: new Uint8Array(await incoming.arrayBuffer()),
      signal: new AbortController().signal,
    })
    return result.ok ? result.events : undefined
  }

  it('derives create, update and delete from the snapshots and invalidates the cache', async () => {
    for (const [name, before, after] of [
      ['create', null, doc('r1')],
      ['update', doc('r1'), doc('r2')],
      ['delete', doc('r2'), null],
    ] as const) {
      revalidateTag.mockClear()
      const response = await handler(await request(delivery(before, after)))
      expect(response.status, name).toBe(200)
      expect(invalidated(), name).toEqual(['article:doc-1', 'articles'])
      const [event] = (await eventOf(delivery(before, after))) ?? []
      expect(event?.data, name).toMatchObject({ operation: name, before, after })
      expect(event?.type).toBe('sanity.document.article')
    }
  })

  it('hands both snapshots to the rules', async () => {
    const renamed = delivery(doc('r1', { _id: 'doc-1' }), doc('r2', { _id: 'doc-1' }))
    expect((await handler(await request(renamed))).status).toBe(200)
    expect(invalidated()).toEqual(['article:doc-1', 'articles'])
  })

  it('has a stable identity across retries and none shared between update and delete', async () => {
    const update = delivery(doc('r1'), doc('r2'))
    const remove = delivery(doc('r2'), null)
    const first = await eventOf(update, { 'idempotency-key': 'a' })
    const retry = await eventOf(update, { 'idempotency-key': 'b' })
    const deletion = await eventOf(remove)
    expect(first?.[0]?.id).toBe('update:doc-1:r2')
    expect(retry?.[0]?.id).toBe(first?.[0]?.id)
    // The deletion carries the revision the update produced, but the identities differ.
    expect(deletion?.[0]?.id).toBe('delete:doc-1:r2')
    expect(deletion?.[0]?.id).not.toBe(first?.[0]?.id)
    expect(first?.[0]?.source).toBe('urn:sanity:proj1:production')
  })

  it('rejects forged, tampered and replayed requests without invalidating', async () => {
    const body = delivery(doc('r1'), doc('r2'))
    const forged = await request(body, Date.now(), 'wrong-secret')
    const tampered = new Request('https://app.test/hook', {
      method: 'POST',
      headers: (await request(body)).headers,
      body: delivery(doc('r1'), doc('r3')),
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

  it('rejects missing or invalid revisions, empty or inconsistent snapshots and bad JSON', async () => {
    const { _rev: _omit, ...noRevision } = doc('r1')
    const cases: [string, string][] = [
      ['no revision', delivery(doc('r1'), noRevision)],
      ['empty revision', delivery(doc('r1'), doc(''))],
      ['numeric revision', delivery(doc('r1'), doc('r2', { _rev: 3 }))],
      ['both snapshots null', delivery(null, null)],
      ['different documents', delivery(doc('r1'), doc('r2', { _id: 'other' }))],
      ['different types', delivery(doc('r1'), doc('r2', { _type: 'page' }))],
      ['projection missing', '{}'],
      ['not json', 'not json'],
    ]
    for (const [name, body] of cases) {
      expect((await handler(await request(body))).status, name).toBe(400)
    }
    expect(invalidated()).toEqual([])
  })

  it('treats authentic draft documents as a no-op', async () => {
    const draft = delivery(null, doc('r1', { _id: 'drafts.doc-1' }))
    expect((await handler(await request(draft))).status).toBe(200)
    expect(invalidated()).toEqual([])
  })

  it('rejects a source the consumer does not allow', async () => {
    const otherProject = createCacheInvalidationHandler({
      cache,
      adapter: createSanityAdapter({ ...options, projectId: 'proj2' }),
      allowedSources: ['urn:sanity:proj1:production'],
    })
    expect((await otherProject(await request(delivery(null, doc('r1'))))).status).toBe(403)
    expect(invalidated()).toEqual([])
  })
})
