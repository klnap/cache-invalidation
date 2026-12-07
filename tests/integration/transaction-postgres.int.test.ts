import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload, type Payload, type PayloadRequest } from 'payload'
import type { DispatchInput, Dispatcher } from '../../src/core/types.js'
import { createWebhookDispatcher } from '../../src/webhooks/index.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { deferCacheInvalidationUntilCommit } from '../../src/producers/payload/lifecycle/deferred.js'
import { resolveMediaDependentChanges } from '../../src/producers/payload/media/resolve-media-dependents.js'

const databaseURL = process.env.CACHE_INVALIDATION_POSTGRES_URL
if (!databaseURL)
  throw new Error('Set CACHE_INVALIDATION_POSTGRES_URL for the PostgreSQL integration test')

const dispatches: DispatchInput[] = []
const dispatchWaiters = new Set<() => void>()
const source = 'https://cms.example/transaction-test'
const mediaUploadDir = mkdtempSync(join(tmpdir(), 'cache-invalidation-postgres-media-'))
let rejectAfterChange = false
let failMediaCollectionSlug: string | undefined
let failMediaPageAfter = 0
let mediaPageReadCount = 0
let signedTransport: Dispatcher | undefined
let payload: Payload
let reader: Payload

const config = await buildConfig({
  secret: 'cache-invalidation-postgres-test-secret',
  logger: { options: { level: 'silent' } },
  db: postgresAdapter({ pool: { connectionString: databaseURL }, push: true }),
  typescript: { autoGenerate: false },
  collections: [
    {
      slug: 'plain-articles',
      access: { read: () => true },
      versions: { drafts: true },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
        { name: 'hero', type: 'upload', relationTo: 'media' },
        {
          name: 'gallery',
          type: 'group',
          fields: [{ name: 'cover', type: 'upload', relationTo: 'media' }],
        },
      ],
      hooks: {
        afterChange: [
          ({ doc }) => {
            if (rejectAfterChange && doc.slug === 'rollback-hook') {
              throw new Error('controlled later hook failure')
            }
            return doc
          },
        ],
      },
    },
    {
      slug: 'articles',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      versions: { drafts: true },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
        { name: 'hero', type: 'upload', relationTo: 'media' },
        {
          name: 'gallery',
          type: 'group',
          fields: [{ name: 'cover', type: 'upload', relationTo: 'media' }],
        },
      ],
      hooks: {
        afterChange: [
          ({ doc }) => {
            if (rejectAfterChange && doc.slug === 'rollback-hook') {
              throw new Error('controlled later hook failure')
            }
            return doc
          },
        ],
      },
    },
    {
      slug: 'media',
      upload: { staticDir: mediaUploadDir },
      access: { read: () => true },
      fields: [{ name: 'alt', type: 'text' }],
    },
    {
      slug: 'media-page-articles',
      access: { read: () => true },
      hooks: {
        beforeRead: [
          () => {
            if (failMediaPageAfter > 0 && ++mediaPageReadCount > failMediaPageAfter) {
              throw new Error('controlled PostgreSQL late-page media discovery failure')
            }
          },
        ],
      },
      fields: [
        { name: 'slug', type: 'text', required: true },
        { name: 'hero', type: 'upload', relationTo: 'media' },
      ],
    },
    {
      slug: 'media-failing-articles',
      access: { read: () => true },
      hooks: {
        beforeRead: [
          () => {
            if (failMediaCollectionSlug === 'media-failing-articles') {
              throw new Error('controlled PostgreSQL media discovery failure')
            }
          },
        ],
      },
      fields: [
        { name: 'slug', type: 'text', required: true },
        { name: 'hero', type: 'upload', relationTo: 'media' },
      ],
    },
    {
      slug: 'secure-articles',
      custom: { cacheInvalidation: true },
      access: {
        read: ({ req }) => (req.user?.role === 'admin' ? true : { isPublic: { equals: true } }),
      },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
        { name: 'isPublic', type: 'checkbox' },
        {
          name: 'privateNote',
          type: 'text',
          access: { read: ({ req }) => Boolean(req.user) },
        },
        { name: 'adminOnly', type: 'text', hidden: true },
      ],
    },
    {
      slug: 'nested-protected-related',
      access: { read: ({ req }) => req.user?.role === 'admin' },
      fields: [{ name: 'secret', type: 'text' }],
    },
    {
      slug: 'protected-related',
      access: {
        read: ({ req }) => (req.user?.role === 'admin' ? true : { isPublic: { equals: true } }),
      },
      fields: [
        { name: 'isPublic', type: 'checkbox' },
        { name: 'secret', type: 'text', access: { read: ({ req }) => req.user?.role === 'admin' } },
        { name: 'nested', type: 'relationship', relationTo: 'nested-protected-related' },
      ],
    },
    {
      slug: 'secure-relation-articles',
      custom: { cacheInvalidation: true },
      access: {
        read: ({ req }) => (req.user?.role === 'admin' ? true : { isPublic: { equals: true } }),
      },
      versions: { drafts: true },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
        { name: 'isPublic', type: 'checkbox' },
        { name: 'privateNote', type: 'text', access: { read: ({ req }) => Boolean(req.user) } },
        { name: 'adminOnly', type: 'text', hidden: true },
        { name: 'internalMetadata', type: 'text', access: { read: () => false } },
        { name: 'draftSecret', type: 'text' },
        {
          name: 'metadata',
          type: 'group',
          fields: [{ name: 'related', type: 'relationship', relationTo: 'protected-related' }],
        },
      ],
    },
  ],
  plugins: [
    cacheInvalidation({
      source,
      dispatcher: {
        async dispatch(input) {
          const outcome = signedTransport
            ? await signedTransport.dispatch(input)
            : { status: 'accepted' as const, results: [] }
          dispatches.push(input)
          for (const resolve of dispatchWaiters) resolve()
          return outcome
        },
      },
    }),
  ],
})

const readById = async (id: string | number) =>
  reader.findByID({ collection: 'articles', id, overrideAccess: true, draft: false })

const waitForDispatchCount = async (count: number) => {
  if (dispatches.length >= count) return
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      dispatchWaiters.delete(check)
      reject(new Error(`Expected ${count} PostgreSQL dispatches; received ${dispatches.length}`))
    }, 10_000)
    const check = () => {
      if (dispatches.length < count) return
      clearTimeout(timeout)
      dispatchWaiters.delete(check)
      resolve()
    }
    dispatchWaiters.add(check)
  })
}

const changeData = (input: DispatchInput, operation: string) =>
  input.events
    .filter((event) => event.source === source && event.type === 'payload.collection.articles')
    .map(
      (event) =>
        event.data as {
          operation: string
          before: Record<string, unknown> | null
          after: Record<string, unknown> | null
        },
    )
    .find((change) => change.operation === operation)

const affectedArticleSlugs = () =>
  dispatches
    .flatMap((entry) => entry.events)
    .flatMap((event) => {
      const affected = (
        event.data as { affected?: Array<{ type: string; data: { slug?: string } }> }
      ).affected
      return (affected ?? [])
        .filter(({ type }) => type === 'payload.collection.articles')
        .map(({ data }) => data.slug)
        .filter((slug): slug is string => typeof slug === 'string')
    })

const waitForAffectedSlugs = async (expected: string[]) => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const found = affectedArticleSlugs()
    if (expected.every((slug) => found.includes(slug))) return found
    await Bun.sleep(25)
  }
  throw new Error(`PostgreSQL media dependencies not found: ${expected.join(', ')}`)
}

const begin = async () => {
  const transactionID = await payload.db.beginTransaction()
  if (!transactionID) throw new Error('PostgreSQL adapter did not start a transaction')
  const req = { transactionID, context: {} } as Partial<PayloadRequest>
  return { transactionID, req, pending: deferCacheInvalidationUntilCommit(req) }
}

describe('Payload transaction-aware invalidation (PostgreSQL)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config, key: 'cache-invalidation-transaction-writer' })
    reader = await getPayload({ config, key: 'cache-invalidation-transaction-reader' })
  })

  afterAll(async () => {
    try {
      await Promise.all([payload?.destroy(), reader?.destroy()])
    } finally {
      rmSync(mediaUploadDir, { recursive: true, force: true })
    }
  })

  it('resolves shared and nested media dependents through PostgreSQL', async () => {
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'original' },
      file: {
        data: Buffer.from('postgres media fixture'),
        mimetype: 'text/plain',
        name: 'postgres-media.txt',
        size: 23,
      },
    })
    const slugs = [
      `media-shared-${crypto.randomUUID()}`,
      `media-nested-${crypto.randomUUID()}`,
      `media-unrelated-${crypto.randomUUID()}`,
    ]
    const createDispatchTarget = dispatches.length + slugs.length
    for (const [index, slug] of slugs.entries()) {
      await payload.create({
        collection: 'articles',
        draft: false,
        data: {
          title: slug,
          slug,
          ...(index === 0 ? { hero: media.id } : {}),
          ...(index === 1 ? { gallery: { cover: media.id } } : {}),
          _status: 'published',
        },
      })
    }
    await waitForDispatchCount(createDispatchTarget)
    dispatches.length = 0

    const start = dispatches.length
    await payload.update({ collection: 'media', id: media.id, data: { alt: 'updated' } })
    await waitForDispatchCount(start + 1)
    const affected = await waitForAffectedSlugs(slugs.slice(0, 2))
    expect(affected).toContain(slugs[0]!)
    expect(affected).toContain(slugs[1]!)
    expect(affected).not.toContain(slugs[2]!)

    dispatches.length = 0
    await payload.update({
      collection: 'media',
      id: media.id,
      data: { alt: 'replacement' },
      file: {
        data: Buffer.from('replacement postgres media fixture'),
        mimetype: 'text/plain',
        name: 'postgres-media-replacement.txt',
        size: 34,
      },
    })
    await waitForDispatchCount(1)
    const replaced = await waitForAffectedSlugs(slugs.slice(0, 2))
    expect(replaced).toContain(slugs[0]!)
    expect(replaced).toContain(slugs[1]!)

    dispatches.length = 0
    await payload.delete({ collection: 'media', id: media.id })
    await waitForDispatchCount(1)
    const deleted = await waitForAffectedSlugs(slugs.slice(0, 2))
    expect(deleted).toContain(slugs[0]!)
    expect(deleted).toContain(slugs[1]!)
  })

  it('paginates PostgreSQL media references and preserves successful results when one collection read fails', async () => {
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'pagination fixture' },
      file: {
        data: Buffer.from('postgres pagination fixture'),
        mimetype: 'text/plain',
        name: 'postgres-pagination.txt',
        size: 27,
      },
    })
    for (let index = 0; index < 501; index += 1) {
      await payload.create({
        collection: 'media-page-articles',
        data: { slug: `postgres-pagination-${index}`, hero: media.id },
      })
    }
    await payload.create({
      collection: 'media-failing-articles',
      data: { slug: 'postgres-media-failure', hero: media.id },
    })

    const resolve = () =>
      resolveMediaDependentChanges({
        mediaId: media.id,
        mediaSlug: 'media',
        payload,
        req: { payload } as never,
        locales: ['en'],
        revalidationOptions: {
          collections: {
            'media-page-articles': true,
            'media-failing-articles': true,
          },
        },
      })

    const completeResolution = await resolve()
    const completePages = completeResolution.changes.filter(
      (change) => change.slug === 'media-page-articles',
    )
    expect(completeResolution.complete).toBe(true)
    expect(completeResolution.failures).toEqual([])
    expect(completePages).toHaveLength(501)
    expect(new Set(completePages.map(({ doc }) => doc.id)).size).toBe(501)
    expect(completePages.map(({ doc }) => doc.slug)).toEqual(
      Array.from({ length: 501 }, (_, index) => `postgres-pagination-${index}`),
    )

    failMediaCollectionSlug = 'media-failing-articles'
    failMediaPageAfter = 500
    mediaPageReadCount = 0
    try {
      const partialResolution = await resolve()
      const pages = partialResolution.changes.filter(
        (change) => change.slug === 'media-page-articles',
      )
      expect(partialResolution.complete).toBe(false)
      expect(partialResolution.failures.map(({ refSlug }) => refSlug)).toContain(
        'media-page-articles',
      )
      expect(partialResolution.failures.map(({ refSlug }) => refSlug)).toContain(
        'media-failing-articles',
      )
      expect(pages).toHaveLength(500)
      expect(new Set(pages.map(({ doc }) => doc.id)).size).toBe(500)
      expect(pages.map(({ doc }) => doc.slug)).toEqual(
        Array.from({ length: 500 }, (_, index) => `postgres-pagination-${index}`),
      )
    } finally {
      failMediaCollectionSlug = undefined
      failMediaPageAfter = 0
      mediaPageReadCount = 0
    }
  })

  it('emits anonymous public snapshots when the mutation request is authenticated', async () => {
    const start = dispatches.length
    const req = {
      user: { id: 1, collection: 'users', role: 'admin' },
    } as Partial<PayloadRequest>
    const created = await payload.create({
      collection: 'secure-articles',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Public title',
        slug: `public-snapshot-${crypto.randomUUID()}`,
        isPublic: true,
        privateNote: 'privileged note',
        adminOnly: 'hidden metadata',
        _status: 'published',
      },
      req,
    })
    await waitForDispatchCount(start + 1)
    const change = dispatches
      .slice(start)
      .flatMap((entry) => entry.events)
      .map((event) => event.data as { after: Record<string, unknown> | null })
      .find((data) => data.after?.title === 'Public title')
    expect(change?.after).toMatchObject({ title: 'Public title' })
    expect(change?.after).not.toHaveProperty('privateNote')
    expect(change?.after).not.toHaveProperty('adminOnly')

    const updateStart = dispatches.length
    await payload.update({
      collection: 'secure-articles',
      id: created.id,
      overrideAccess: true,
      data: {
        title: 'Now private',
        isPublic: false,
        privateNote: 'new privileged note',
        adminOnly: 'new hidden metadata',
      },
      req,
    })
    await waitForDispatchCount(updateStart + 1)
    const privateTransition = dispatches
      .slice(updateStart)
      .flatMap((entry) => entry.events)
      .map(
        (event) =>
          event.data as {
            before: Record<string, unknown> | null
            after: Record<string, unknown> | null
          },
      )
      .find((data) => data.before?.title === 'Public title')
    expect(privateTransition?.before).toMatchObject({ title: 'Public title' })
    expect(privateTransition?.after).toBeNull()
    expect(JSON.stringify(privateTransition)).not.toContain('new privileged note')
    expect(JSON.stringify(privateTransition)).not.toContain('new hidden metadata')
  })

  it('sends only anonymous public parent data in independently verified signed HTTP bodies', async () => {
    const secret = `whsec_${Buffer.from('postgres-canary-test-secret').toString('base64')}`
    const signedRequests: Array<{
      body: string
      headers: Record<string, string | string[] | undefined>
      signatureValid: boolean
    }> = []
    const receiver = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        const id = request.headers['webhook-id']
        const timestamp = request.headers['webhook-timestamp']
        const signatures = request.headers['webhook-signature']
        const webhookId = Array.isArray(id) ? id[0] : id
        const webhookTimestamp = Array.isArray(timestamp) ? timestamp[0] : timestamp
        const signatureHeader = Array.isArray(signatures) ? signatures[0] : signatures
        const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
          .update(`${webhookId}.${webhookTimestamp}.${body}`)
          .digest('base64')
        const signatureValid = Boolean(
          webhookId && webhookTimestamp && signatureHeader?.split(' ').includes(`v1,${expected}`),
        )
        signedRequests.push({ body, headers: request.headers, signatureValid })
        response.writeHead(signatureValid ? 204 : 400).end()
      })
    })
    receiver.listen(0, '127.0.0.1')
    await once(receiver, 'listening')
    const address = receiver.address()
    if (!address || typeof address === 'string') throw new Error('Expected HTTP receiver port')

    signedTransport = createWebhookDispatcher({
      allowInsecure: true,
      retries: 0,
      timeoutMs: 1_000,
      targets: { canary: { url: `http://127.0.0.1:${address.port}/events`, secret } },
    })

    const canaries = [
      'CANARY_PARENT_PRIVATE_FIELD',
      'CANARY_PARENT_HIDDEN_FIELD',
      'CANARY_PARENT_INTERNAL_METADATA',
      'CANARY_RELATED_PRIVATE_FIELD',
      'CANARY_RELATED_NESTED_FIELD',
      'CANARY_DRAFT_ONLY_CONTENT',
    ]
    const user = { id: 1, collection: 'users', role: 'admin' }
    try {
      const nested = await payload.create({
        collection: 'nested-protected-related',
        overrideAccess: true,
        data: { secret: canaries[4]! },
      })
      const firstRelated = await payload.create({
        collection: 'protected-related',
        overrideAccess: true,
        data: { isPublic: false, secret: canaries[3]!, nested: nested.id },
      })
      const replacementRelated = await payload.create({
        collection: 'protected-related',
        overrideAccess: true,
        data: { isPublic: true, secret: canaries[3]!, nested: nested.id },
      })

      const firstStart = dispatches.length
      const parent = await payload.create({
        collection: 'secure-relation-articles',
        overrideAccess: true,
        draft: false,
        req: { user } as Partial<PayloadRequest>,
        data: {
          title: 'Public parent',
          slug: `protected-relation-${crypto.randomUUID()}`,
          isPublic: true,
          privateNote: canaries[0],
          adminOnly: canaries[1],
          internalMetadata: canaries[2],
          metadata: { related: firstRelated.id },
          _status: 'published',
        },
      })
      await waitForDispatchCount(firstStart + 1)

      const firstEvent = dispatches
        .slice(firstStart)
        .flatMap(({ events }) => events)
        .find((event) => event.type === 'payload.collection.secure-relation-articles')
      expect(firstEvent).toBeDefined()
      expect(JSON.stringify(firstEvent)).not.toContain('CANARY_')
      expect(JSON.stringify(firstEvent?.data)).toContain(String(firstRelated.id))

      const replaceStart = dispatches.length
      await payload.update({
        collection: 'secure-relation-articles',
        id: parent.id,
        draft: false,
        overrideAccess: true,
        req: { user } as Partial<PayloadRequest>,
        data: { metadata: { related: replacementRelated.id } },
      })
      await waitForDispatchCount(replaceStart + 1)
      const replaceEvent = dispatches
        .slice(replaceStart)
        .flatMap(({ events }) => events)
        .find((event) => event.type === 'payload.collection.secure-relation-articles')
      expect(JSON.stringify(replaceEvent?.data)).toContain(String(firstRelated.id))
      expect(JSON.stringify(replaceEvent?.data)).toContain(String(replacementRelated.id))
      expect(JSON.stringify(replaceEvent)).not.toContain('CANARY_')

      const removeStart = dispatches.length
      await payload.update({
        collection: 'secure-relation-articles',
        id: parent.id,
        draft: false,
        overrideAccess: true,
        req: { user } as Partial<PayloadRequest>,
        data: { metadata: { related: null } },
      })
      await waitForDispatchCount(removeStart + 1)
      const removeEvent = dispatches
        .slice(removeStart)
        .flatMap(({ events }) => events)
        .find((event) => event.type === 'payload.collection.secure-relation-articles')
      expect(JSON.stringify(removeEvent?.data)).toContain(String(replacementRelated.id))
      expect(JSON.stringify(removeEvent)).not.toContain('CANARY_')

      const draftDispatchStart = dispatches.length
      await payload.update({
        collection: 'secure-relation-articles',
        id: parent.id,
        draft: true,
        overrideAccess: true,
        req: { user } as Partial<PayloadRequest>,
        data: { title: 'Draft-only title', draftSecret: canaries[5] },
      })
      await Bun.sleep(1_100)
      expect(dispatches).toHaveLength(draftDispatchStart)

      expect(signedRequests).toHaveLength(3)
      for (const signedRequest of signedRequests) {
        expect(signedRequest.signatureValid).toBe(true)
        expect(signedRequest.headers['content-type']).toBe('application/cloudevents+json')
        expect(signedRequest.body).not.toContain('CANARY_')
        const event = JSON.parse(signedRequest.body) as { data: unknown }
        expect(JSON.stringify(event.data)).not.toContain('CANARY_')
      }
    } finally {
      signedTransport = undefined
      await new Promise<void>((resolve, reject) =>
        receiver.close((error) => (error ? reject(error) : resolve())),
      )
    }
  })

  it('queues public before/after snapshots until the owning transaction commits', async () => {
    const firstCreatedDelivery = waitForDispatchCount(dispatches.length + 1)
    const first = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'A', slug: 'transaction-success', _status: 'published' },
    })
    await firstCreatedDelivery
    const secondCreatedDelivery = waitForDispatchCount(dispatches.length + 1)
    const second = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'A2', slug: 'transaction-success-second', _status: 'published' },
    })
    await secondCreatedDelivery
    const secureCreatedDelivery = waitForDispatchCount(dispatches.length + 1)
    const secure = await payload.create({
      collection: 'secure-articles',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Secure A',
        slug: 'transaction-success-secure',
        isPublic: true,
        _status: 'published',
      },
    })
    await secureCreatedDelivery
    dispatches.length = 0
    const { transactionID, req, pending } = await begin()

    await payload.update({
      collection: 'articles',
      id: first.id,
      draft: false,
      data: { title: 'B' },
      req,
    })
    await payload.update({
      collection: 'articles',
      id: second.id,
      draft: false,
      data: { title: 'B2' },
      req,
    })
    await payload.update({
      collection: 'secure-articles',
      id: secure.id,
      overrideAccess: true,
      data: { title: 'Secure B' },
      req,
    })

    expect(await readById(first.id)).toMatchObject({ title: 'A' })
    expect(await readById(second.id)).toMatchObject({ title: 'A2' })
    expect(
      await reader.findByID({
        collection: 'secure-articles',
        id: secure.id,
        overrideAccess: true,
      }),
    ).toMatchObject({ title: 'Secure A' })
    expect(
      dispatches
        .flatMap((entry) => entry.events)
        .some((event) => event.type === 'payload.collection.articles'),
    ).toBe(false)

    await payload.db.commitTransaction(transactionID)
    expect(await readById(first.id)).toMatchObject({ title: 'B' })
    expect(await readById(second.id)).toMatchObject({ title: 'B2' })
    expect(
      await reader.findByID({
        collection: 'secure-articles',
        id: secure.id,
        overrideAccess: true,
        draft: false,
      }),
    ).toMatchObject({ title: 'Secure B' })
    delete req.transactionID
    expect((await pending.flush()).status).toBe('accepted')

    expect(await readById(first.id)).toMatchObject({ title: 'B' })
    expect(await readById(second.id)).toMatchObject({ title: 'B2' })
    const secureAfter = await reader.findByID({
      collection: 'secure-articles',
      id: secure.id,
      overrideAccess: true,
    })
    expect(secureAfter).toMatchObject({ title: 'Secure B' })
    const delivery = dispatches[0]
    expect(delivery?.events).toHaveLength(3)
    expect(delivery?.events.map((event) => event.type).sort()).toEqual([
      'payload.collection.articles',
      'payload.collection.articles',
      'payload.collection.secure-articles',
    ])
    const change = dispatches.flatMap((entry) => changeData(entry, 'update'))[0]
    expect(change).toMatchObject({ before: { title: 'A' }, after: { title: 'B' } })
  })

  it('can deliver an automatic event while PostgreSQL still exposes the prior committed row', async () => {
    const createdDelivery = waitForDispatchCount(dispatches.length + 1)
    const created = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'Visible A', slug: 'automatic-race', _status: 'published' },
    })
    await createdDelivery
    dispatches.length = 0

    let enterCommit!: () => void
    let releaseCommit!: () => void
    const commitEntered = new Promise<void>((resolve) => (enterCommit = resolve))
    const commitRelease = new Promise<void>((resolve) => (releaseCommit = resolve))
    const originalCommit = payload.db.commitTransaction.bind(payload.db)
    payload.db.commitTransaction = async (id) => {
      enterCommit()
      await commitRelease
      return originalCommit(id)
    }
    const delivery = waitForDispatchCount(1)
    try {
      const update = payload.update({
        collection: 'articles',
        id: created.id,
        draft: false,
        data: { title: 'Uncommitted B' },
      })
      await commitEntered
      await delivery

      expect(await readById(created.id)).toMatchObject({ title: 'Visible A' })
      const change = dispatches.flatMap((entry) => changeData(entry, 'update'))[0]
      expect(change).toMatchObject({
        before: { title: 'Visible A' },
        after: { title: 'Uncommitted B' },
      })

      releaseCommit()
      await update
      expect(await readById(created.id)).toMatchObject({ title: 'Uncommitted B' })
    } finally {
      releaseCommit()
      payload.db.commitTransaction = originalCommit
    }
  })

  it('can deliver an automatic event for a mutation whose commit later fails', async () => {
    const createdDelivery = waitForDispatchCount(dispatches.length + 1)
    const created = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'Committed A', slug: 'automatic-rollback', _status: 'published' },
    })
    await createdDelivery
    dispatches.length = 0

    const originalCommit = payload.db.commitTransaction.bind(payload.db)
    let commitEntered!: () => void
    const entered = new Promise<void>((resolve) => (commitEntered = resolve))
    const delivery = waitForDispatchCount(1)
    payload.db.commitTransaction = async () => {
      commitEntered()
      await delivery
      throw new Error('controlled commit failure')
    }
    try {
      await expect(
        payload.update({
          collection: 'articles',
          id: created.id,
          draft: false,
          data: { title: 'Aborted B' },
        }),
      ).rejects.toThrow('controlled commit failure')
      await entered

      expect(await readById(created.id)).toMatchObject({ title: 'Committed A' })
      const change = dispatches.flatMap((entry) => changeData(entry, 'update'))[0]
      expect(change).toMatchObject({
        before: { title: 'Committed A' },
        after: { title: 'Aborted B' },
      })
    } finally {
      payload.db.commitTransaction = originalCommit
    }
  })

  it('discards an update and a deletion when the owning transaction rolls back', async () => {
    const createdDelivery = waitForDispatchCount(dispatches.length + 1)
    const created = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'Committed', slug: 'transaction-rollback', _status: 'published' },
    })
    await createdDelivery
    const dispatchCount = dispatches.length
    const update = await begin()
    await payload.update({
      collection: 'articles',
      id: created.id,
      draft: false,
      data: { title: 'Uncommitted' },
      req: update.req,
    })
    expect(await readById(created.id)).toMatchObject({ title: 'Committed' })
    await payload.db.rollbackTransaction(update.transactionID)
    expect(await readById(created.id)).toMatchObject({ title: 'Committed' })
    delete update.req.transactionID
    update.pending.discard()
    expect(dispatches).toHaveLength(dispatchCount)

    const deletion = await begin()
    await payload.delete({ collection: 'articles', id: created.id, req: deletion.req })
    expect(await readById(created.id)).toMatchObject({ title: 'Committed' })
    await payload.db.rollbackTransaction(deletion.transactionID)
    expect(await readById(created.id)).toMatchObject({ title: 'Committed' })
    delete deletion.req.transactionID
    deletion.pending.discard()
    expect(dispatches).toHaveLength(dispatchCount)
    expect(await readById(created.id)).toMatchObject({ title: 'Committed' })
  })

  it('does not flush an inner write when the outer transaction rolls back', async () => {
    const createdDelivery = waitForDispatchCount(dispatches.length + 1)
    const created = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'Outer committed', slug: 'nested-rollback', _status: 'published' },
    })
    await createdDelivery
    const dispatchCount = dispatches.length
    const outer = await begin()
    await payload.update({
      collection: 'articles',
      id: created.id,
      draft: false,
      data: { title: 'Nested uncommitted' },
      req: outer.req,
    })
    await payload.db.rollbackTransaction(outer.transactionID)
    expect(await readById(created.id)).toMatchObject({ title: 'Outer committed' })
    delete outer.req.transactionID
    outer.pending.discard()

    expect(dispatches).toHaveLength(dispatchCount)
    expect(await readById(created.id)).toMatchObject({ title: 'Outer committed' })
  })

  it('keeps the committed row and emits no event when a later hook aborts the operation', async () => {
    const createdDelivery = waitForDispatchCount(dispatches.length + 1)
    const created = await payload.create({
      collection: 'articles',
      draft: false,
      data: { title: 'Before failure', slug: 'rollback-hook', _status: 'published' },
    })
    await createdDelivery
    const dispatchCount = dispatches.length
    rejectAfterChange = true
    try {
      await expect(
        payload.update({
          collection: 'articles',
          id: created.id,
          draft: false,
          data: { title: 'Aborted' },
        }),
      ).rejects.toThrow('controlled later hook failure')
    } finally {
      rejectAfterChange = false
    }
    expect(dispatches).toHaveLength(dispatchCount)
    expect(await readById(created.id)).toMatchObject({ title: 'Before failure' })
  })

  // The test sleeps about 20 times for the producer's one-second best-effort timer, which runs outside
  // timed samples. Those sleeps alone take about 22 s, so the default 30 s limit leaves too little room.
  // Measured on an idle host: about 32 s including payload setup. Limit set to 120 s.
  it('profiles PostgreSQL mutation SQL separately from interleaved latency samples', async () => {
    const plain = await payload.create({
      collection: 'plain-articles',
      data: { title: 'baseline', slug: `plain-${crypto.randomUUID()}` },
    })
    const integratedDelivery = waitForDispatchCount(dispatches.length + 1)
    const integrated = await payload.create({
      collection: 'articles',
      draft: false,
      data: {
        title: 'integrated',
        slug: `integrated-${crypto.randomUUID()}`,
        _status: 'published',
      },
    })
    await integratedDelivery
    await Bun.sleep(1_100)
    dispatches.length = 0

    type Queryable = { query: (...args: unknown[]) => unknown }
    type InstrumentablePool = Queryable & {
      connect: (...args: unknown[]) => unknown
    }
    const pool = (payload.db as unknown as { pool: object }).pool as InstrumentablePool
    const originalQuery = pool.query
    const originalConnect = pool.connect
    const instrumentedClients = new Map<object, Queryable['query']>()
    type QueryProfile = { calls: number; rows: number; clientMs: number; values: unknown[] }
    const profiles = new Map<string, Map<string, QueryProfile>>()
    let activeVariant: string | undefined
    const queryText = (input: unknown): string | undefined => {
      if (typeof input === 'string') return input
      if (input && typeof input === 'object' && 'text' in input) {
        const text = (input as { text?: unknown }).text
        return typeof text === 'string' ? text : undefined
      }
      return undefined
    }
    const queryValues = (args: unknown[]): unknown[] => {
      const input = args[0]
      if (input && typeof input === 'object' && 'values' in input) {
        const values = (input as { values?: unknown }).values
        return Array.isArray(values) ? values : []
      }
      return Array.isArray(args[1]) ? args[1] : []
    }
    const record = (
      variant: string | undefined,
      args: unknown[],
      started: number,
      result: unknown,
    ) => {
      const text = queryText(args[0])
      if (!variant || !text) return
      const byStatement = profiles.get(variant) ?? new Map<string, QueryProfile>()
      const profile = byStatement.get(text) ?? {
        calls: 0,
        rows: 0,
        clientMs: 0,
        values: queryValues(args),
      }
      const value = result as { rowCount?: number | null; rows?: unknown[] } | null
      profile.calls += 1
      profile.rows += value?.rows?.length ?? value?.rowCount ?? 0
      profile.clientMs += performance.now() - started
      byStatement.set(text, profile)
      profiles.set(variant, byStatement)
    }
    const instrument = (client: Queryable) => {
      if (instrumentedClients.has(client)) return
      instrumentedClients.set(client, client.query)
      const clientQuery = client.query
      client.query = (...args) => {
        const started = performance.now()
        const variant = activeVariant
        const result = Reflect.apply(clientQuery, client, args) as
          | Promise<unknown>
          | { then?: unknown }
          | unknown
        if (
          result &&
          typeof result === 'object' &&
          'then' in result &&
          typeof result.then === 'function'
        ) {
          return (result as Promise<unknown>).then(
            (value) => {
              record(variant, args, started, value)
              return value
            },
            (error: unknown) => {
              record(variant, args, started, undefined)
              throw error
            },
          )
        }
        record(variant, args, started, undefined)
        return result
      }
    }
    pool.query = (...args) => {
      const started = performance.now()
      const variant = activeVariant
      const result = Reflect.apply(originalQuery, pool, args) as Promise<unknown>
      if (result && typeof result.then === 'function') {
        return result.then(
          (value) => {
            record(variant, args, started, value)
            return value
          },
          (error: unknown) => {
            record(variant, args, started, undefined)
            throw error
          },
        )
      }
      record(variant, args, started, undefined)
      return result
    }
    pool.connect = async (...args) => {
      const client = (await Reflect.apply(originalConnect, pool, args)) as Queryable
      instrument(client)
      return client
    }

    try {
      const profileMutation = async (
        variant: string,
        collection: 'plain-articles' | 'articles',
        id: number | string,
      ) => {
        activeVariant = variant
        try {
          await payload.update({
            collection,
            id,
            draft: false,
            data: { title: `profile-${variant}-${crypto.randomUUID()}` },
          })
        } finally {
          activeVariant = undefined
        }
      }
      await profileMutation('baseline', 'plain-articles', plain.id)
      await profileMutation('configured', 'articles', integrated.id)
      await Bun.sleep(1_100)
      const eventCount = () =>
        dispatches
          .flatMap(({ events }) => events)
          .filter(
            (event) => event.source === source && event.type === 'payload.collection.articles',
          ).length
      const profileEventCount = eventCount()
      dispatches.length = 0
      pool.query = originalQuery
      pool.connect = originalConnect
      for (const [client, query] of instrumentedClients) {
        ;(client as Queryable).query = query
      }

      const explainProfiles: Array<{
        variant: string
        sql: string
        planningMs?: number
        executionMs?: number
        actualRows?: number
        explainError?: string
      }> = []
      for (const [variant, statements] of profiles) {
        for (const [sql, profile] of statements) {
          if (!/^\s*SELECT\b/i.test(sql)) continue
          try {
            const result = (await pool.query(
              `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
              profile.values,
            )) as { rows?: Array<Record<string, unknown>> }
            const plan = (
              result.rows?.[0]?.['QUERY PLAN'] as
                | Array<{
                    'Planning Time'?: number
                    'Execution Time'?: number
                    Plan?: { 'Actual Rows'?: number }
                  }>
                | undefined
            )?.[0]
            explainProfiles.push({
              variant,
              sql,
              ...(plan?.['Planning Time'] === undefined
                ? {}
                : { planningMs: plan['Planning Time'] }),
              ...(plan?.['Execution Time'] === undefined
                ? {}
                : { executionMs: plan['Execution Time'] }),
              ...(plan?.Plan?.['Actual Rows'] === undefined
                ? {}
                : { actualRows: plan.Plan['Actual Rows'] }),
            })
          } catch (error) {
            explainProfiles.push({
              variant,
              sql,
              explainError: error instanceof Error ? error.message : 'EXPLAIN failed',
            })
          }
        }
      }

      const warmups = 5
      const samplesPerVariant = 100
      const rounds = 10
      const pairsPerRound = samplesPerVariant / rounds
      const samples = { baseline: [] as number[], configured: [] as number[] }
      type MemorySample = { rss: number; heapUsed: number; external: number }
      const readMemory = (): MemorySample => {
        const { rss, heapUsed, external } = process.memoryUsage()
        return { rss, heapUsed, external }
      }
      const memoryBaseline = readMemory()
      const memoryPeak = { ...memoryBaseline }
      const postGcMemoryByRound: MemorySample[] = []
      const sampleMemory = () => {
        const current = readMemory()
        memoryPeak.rss = Math.max(memoryPeak.rss, current.rss)
        memoryPeak.heapUsed = Math.max(memoryPeak.heapUsed, current.heapUsed)
        memoryPeak.external = Math.max(memoryPeak.external, current.external)
        return current
      }
      const update = async (variant: 'baseline' | 'configured', index: number) => {
        const collection = variant === 'baseline' ? 'plain-articles' : 'articles'
        const id = variant === 'baseline' ? plain.id : integrated.id
        const started = performance.now()
        await payload.update({
          collection,
          id,
          draft: false,
          data: { title: `${collection}-${index}-${crypto.randomUUID()}` },
        })
        const elapsed = performance.now() - started
        sampleMemory()
        return elapsed
      }
      for (let index = 0; index < warmups; index++) {
        await update(index % 2 === 0 ? 'baseline' : 'configured', index)
        await update(index % 2 === 0 ? 'configured' : 'baseline', index)
      }
      await Bun.sleep(1_100)
      for (let round = 0; round < rounds; round++) {
        for (let pair = 0; pair < pairsPerRound; pair++) {
          const first: 'baseline' | 'configured' =
            (round + pair) % 2 === 0 ? 'baseline' : 'configured'
          const second = first === 'baseline' ? 'configured' : 'baseline'
          samples[first].push(await update(first, round * pairsPerRound + pair))
          samples[second].push(await update(second, round * pairsPerRound + pair))
        }
        // Keep the producer's one-second best-effort timer work outside each timed interleaved round.
        await Bun.sleep(1_100)
        Bun.gc(true)
        postGcMemoryByRound.push(sampleMemory())
      }
      Bun.gc(true)
      const postGcMemory = sampleMemory()
      const summarize = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b)
        return {
          sampleCount: values.length,
          medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)),
          p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(2)),
        }
      }
      const baselineResult = summarize(samples.baseline)
      const configuredResult = summarize(samples.configured)
      const benchmarkEventCount = eventCount()

      const concurrentCount = 12
      const concurrentRounds = 5
      const concurrentDocs: Record<'baseline' | 'configured', (number | string)[]> = {
        baseline: [],
        configured: [],
      }
      for (let index = 0; index < concurrentCount; index++) {
        concurrentDocs.baseline.push(
          (
            await payload.create({
              collection: 'plain-articles',
              data: {
                title: `concurrent baseline ${index}`,
                slug: `concurrent-plain-${crypto.randomUUID()}`,
              },
            })
          ).id,
        )
        concurrentDocs.configured.push(
          (
            await payload.create({
              collection: 'articles',
              draft: false,
              data: {
                title: `concurrent configured ${index}`,
                slug: `concurrent-integrated-${crypto.randomUUID()}`,
                _status: 'published',
              },
            })
          ).id,
        )
      }
      await Bun.sleep(1_100)
      dispatches.length = 0
      const concurrentSamples: Record<'baseline' | 'configured', number[]> = {
        baseline: [],
        configured: [],
      }
      const concurrentCpuMs: Record<'baseline' | 'configured', number> = {
        baseline: 0,
        configured: 0,
      }
      const poolStats: Record<
        'baseline' | 'configured',
        { connectCalls: number; waitMs: number; maxWaiting: number }
      > = {
        baseline: { connectCalls: 0, waitMs: 0, maxWaiting: 0 },
        configured: { connectCalls: 0, waitMs: 0, maxWaiting: 0 },
      }
      const concurrentMemory = { baseline: readMemory(), configured: readMemory() }
      const concurrentPeak = {
        baseline: { ...concurrentMemory.baseline },
        configured: { ...concurrentMemory.configured },
      }
      const originalConnectForConcurrent = pool.connect
      const runConcurrentBatch = async (variant: 'baseline' | 'configured', round: number) => {
        const stats = poolStats[variant]
        const originalConnect = pool.connect
        pool.connect = async (...args) => {
          const started = performance.now()
          const client = await Reflect.apply(originalConnect, pool, args)
          stats.connectCalls += 1
          stats.waitMs += performance.now() - started
          return client
        }
        const sampleWaiting = () => {
          const waiting = (pool as unknown as { waitingCount?: number }).waitingCount ?? 0
          stats.maxWaiting = Math.max(stats.maxWaiting, waiting)
        }
        const interval = setInterval(sampleWaiting, 1)
        const cpuStarted = process.cpuUsage()
        const batchStarted = performance.now()
        try {
          const latencies = await Promise.all(
            concurrentDocs[variant].map(async (documentID, index) => {
              const started = performance.now()
              await payload.update({
                collection: variant === 'baseline' ? 'plain-articles' : 'articles',
                id: documentID,
                draft: false,
                data: { title: `${variant} concurrent round ${round} item ${index}` },
              })
              return performance.now() - started
            }),
          )
          concurrentSamples[variant].push(...latencies)
          const cpu = process.cpuUsage(cpuStarted)
          concurrentCpuMs[variant] += (cpu.user + cpu.system) / 1_000
          sampleWaiting()
          const memory = readMemory()
          concurrentPeak[variant].rss = Math.max(concurrentPeak[variant].rss, memory.rss)
          concurrentPeak[variant].heapUsed = Math.max(
            concurrentPeak[variant].heapUsed,
            memory.heapUsed,
          )
          concurrentPeak[variant].external = Math.max(
            concurrentPeak[variant].external,
            memory.external,
          )
          return performance.now() - batchStarted
        } finally {
          clearInterval(interval)
          pool.connect = originalConnectForConcurrent
        }
      }
      const concurrentBatchMs: Record<'baseline' | 'configured', number[]> = {
        baseline: [],
        configured: [],
      }
      try {
        await runConcurrentBatch('baseline', -1)
        await runConcurrentBatch('configured', -1)
        await Bun.sleep(1_100)
        for (const variant of ['baseline', 'configured'] as const) {
          concurrentSamples[variant].length = 0
          concurrentBatchMs[variant].length = 0
          concurrentCpuMs[variant] = 0
          poolStats[variant].connectCalls = 0
          poolStats[variant].waitMs = 0
          poolStats[variant].maxWaiting = 0
          Object.assign(concurrentMemory[variant], readMemory())
          Object.assign(concurrentPeak[variant], concurrentMemory[variant])
        }
        for (let round = 0; round < concurrentRounds; round++) {
          const first: 'baseline' | 'configured' = round % 2 === 0 ? 'baseline' : 'configured'
          const second = first === 'baseline' ? 'configured' : 'baseline'
          concurrentBatchMs[first].push(await runConcurrentBatch(first, round))
          if (first === 'configured') await Bun.sleep(1_100)
          concurrentBatchMs[second].push(await runConcurrentBatch(second, round))
          if (second === 'configured') await Bun.sleep(1_100)
        }
      } finally {
        pool.connect = originalConnectForConcurrent
      }
      const concurrentResult = (variant: 'baseline' | 'configured') => {
        const operationLatency = summarize(concurrentSamples[variant])
        const totalMs = concurrentBatchMs[variant].reduce((sum, duration) => sum + duration, 0)
        const count = concurrentSamples[variant].length
        return {
          ...operationLatency,
          operations: count,
          throughputOpsPerSecond: Number(((count / totalMs) * 1_000).toFixed(1)),
          processCpuMsPerOperation: Number((concurrentCpuMs[variant] / count).toFixed(3)),
          batchWallMs: concurrentBatchMs[variant].map((duration) => Number(duration.toFixed(2))),
          poolConnectCalls: poolStats[variant].connectCalls,
          poolConnectWaitMs: Number(poolStats[variant].waitMs.toFixed(2)),
          maxPoolWaitersSampled: poolStats[variant].maxWaiting,
          sampledMemoryDelta: {
            rss: concurrentPeak[variant].rss - concurrentMemory[variant].rss,
            heapUsed: concurrentPeak[variant].heapUsed - concurrentMemory[variant].heapUsed,
            external: concurrentPeak[variant].external - concurrentMemory[variant].external,
          },
        }
      }
      const concurrentBenchmark = {
        concurrency: concurrentCount,
        rounds: concurrentRounds,
        warmups: 1,
        baseline: concurrentResult('baseline'),
        configured: concurrentResult('configured'),
        note: 'Twelve independent document updates per batch on the default PostgreSQL pool; plugin delivery timers are drained between configured batches and excluded from mutation timing. CPU is the Bun client process; pool wait is measured around pool.connect calls, and waitingCount is sampled every millisecond.',
      }

      const statementProfiles = Object.fromEntries(
        [...profiles].map(([variant, statements]) => [
          variant,
          [...statements].map(([sql, profile]) => ({
            sql,
            ...profile,
            clientMs: Number(profile.clientMs.toFixed(3)),
          })),
        ]),
      )
      console.log(
        JSON.stringify({
          benchmark: 'postgres-payload-mutation-overhead',
          postgres: '17.6',
          payload: '3.94.1',
          warmups,
          measuredMutationsPerMode: samplesPerVariant,
          timingOrder: '10 rounds of 10 interleaved pairs, alternating which variant runs first',
          eventCount: { profileMutation: profileEventCount, timedWorkload: benchmarkEventCount },
          rawMutationSamplesMs: samples,
          memory: {
            baseline: memoryBaseline,
            sampledPeak: memoryPeak,
            sampledPeakDelta: {
              rss: memoryPeak.rss - memoryBaseline.rss,
              heapUsed: memoryPeak.heapUsed - memoryBaseline.heapUsed,
              external: memoryPeak.external - memoryBaseline.external,
            },
            postGcByRound: postGcMemoryByRound,
            postGcFinal: postGcMemory,
            postGcStabilizationDelta: {
              rss: postGcMemory.rss - (postGcMemoryByRound[0]?.rss ?? postGcMemory.rss),
              heapUsed:
                postGcMemory.heapUsed - (postGcMemoryByRound[0]?.heapUsed ?? postGcMemory.heapUsed),
              external:
                postGcMemory.external - (postGcMemoryByRound[0]?.external ?? postGcMemory.external),
            },
            note: 'Memory is sampled after each mutation; peaks are sampled, and post-GC values are not exact process peaks.',
          },
          sqlProfile: statementProfiles,
          explainAnalyzeSelects: explainProfiles,
          baselineWithoutConfiguredProducer: baselineResult,
          cacheInvalidation: configuredResult,
          concurrentMutations: concurrentBenchmark,
          limitation:
            'SQL profiling is a separate single mutation per variant and client query time includes pool wait, network, server execution, and result decoding; heap delta is sampled during the run, not peak or retained memory; local PostgreSQL only',
        }),
      )
    } finally {
      pool.query = originalQuery
      pool.connect = originalConnect
      for (const [client, query] of instrumentedClients) {
        ;(client as Queryable).query = query
      }
    }
  }, 120_000)
})
