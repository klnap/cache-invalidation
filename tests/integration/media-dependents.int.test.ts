import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DispatchInput } from '../../src/core/index.js'
import { resolveMediaDependentChanges } from '../../src/producers/payload/media/resolve-media-dependents.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createTestPayload, type TestPayloadHandle } from './helpers/test-payload.js'

const dispatches: DispatchInput[] = []
const dispatcher = {
  async dispatch(input: DispatchInput) {
    const isPaginationFixture = input.events.some((event) => {
      const affected = (event.data as { affected?: { data: { slug?: string } }[] }).affected
      return affected?.some(({ data }) => data.slug?.startsWith('pagination-')) ?? false
    })
    if (!isPaginationFixture) dispatches.push(input)
    return { status: 'accepted' as const, results: [] }
  },
}
let handle!: TestPayloadHandle
let mediaUploadDir = ''
let failDependencyCollectionRead = false
let failDependencyGlobalRead = false
const nestedReadObservations: Array<{
  kind: string
  transactionId: string
  sessionActive: boolean
}> = []

const dependentSlugs = (from: number) =>
  dispatches
    .slice(from)
    .flatMap((d) => d.events)
    .flatMap((event) => {
      const change = event.data as {
        before: Record<string, unknown> | null
        after: Record<string, unknown> | null
        affected?: { data: { slug?: string } }[]
      }
      return [
        change.before?.slug,
        change.after?.slug,
        ...(change.affected ?? []).map(({ data }) => data.slug),
      ]
    })

const waitFor = async (from: number, slug: string) => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (dependentSlugs(from).includes(slug)) return
    await Bun.sleep(25)
  }
  throw new Error(`no dispatch for ${slug}`)
}

describe('media-dependent cacheInvalidation (SQLite integration)', () => {
  beforeAll(async () => {
    mediaUploadDir = mkdtempSync(join(tmpdir(), 'cacheInvalidation-media-'))
    handle = await createTestPayload(
      [
        {
          slug: 'media',
          upload: { staticDir: mediaUploadDir },
          access: { read: () => true },
          fields: [{ name: 'alt', type: 'text' }],
        },
        {
          slug: 'posts',
          custom: { cacheInvalidation: true },
          access: { read: () => true },
          hooks: {
            beforeRead: [
              async ({ req, overrideAccess }) => {
                if (!failDependencyCollectionRead || overrideAccess !== true) return
                const transactionId =
                  req.transactionID instanceof Promise ? await req.transactionID : req.transactionID
                nestedReadObservations.push({
                  kind: 'collection',
                  transactionId: String(transactionId),
                  sessionActive: Boolean(
                    transactionId !== undefined &&
                      (req.payload.db as unknown as { sessions: Record<string, unknown> }).sessions[
                        String(transactionId)
                      ],
                  ),
                })
                failDependencyCollectionRead = false
                throw new Error('intentional media dependent collection read failure')
              },
            ],
          },
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'hero', type: 'upload', relationTo: 'media' },
          ],
        },
      ],
      [cacheInvalidation({ source: 'https://cms.example/revalidation', dispatcher })],
      {
        transactionOptions: {},
        globals: [
          {
            slug: 'site',
            custom: { cacheInvalidation: true },
            hooks: {
              beforeRead: [
                async ({ req, overrideAccess }) => {
                  if (!failDependencyGlobalRead || overrideAccess !== true) return
                  const transactionId =
                    req.transactionID instanceof Promise
                      ? await req.transactionID
                      : req.transactionID
                  nestedReadObservations.push({
                    kind: 'global',
                    transactionId: String(transactionId),
                    sessionActive: Boolean(
                      transactionId !== undefined &&
                        (req.payload.db as unknown as { sessions: Record<string, unknown> })
                          .sessions[String(transactionId)],
                    ),
                  })
                  failDependencyGlobalRead = false
                  throw new Error('intentional media dependent global read failure')
                },
              ],
            },
            fields: [{ name: 'featured', type: 'upload', relationTo: 'media' }],
          },
        ],
      },
    )
  })

  afterAll(async () => {
    await handle?.destroy()
    rmSync(mediaUploadDir, { recursive: true, force: true })
  })

  it('revalidates a post that references a media file when the file changes', async () => {
    const { payload } = handle
    const file = {
      data: Buffer.from('hello'),
      mimetype: 'text/plain',
      name: 'a.txt',
      size: 5,
    }
    const start = dispatches.length
    const media = await payload.create({ collection: 'media', data: { alt: 'one' }, file })
    await payload.create({ collection: 'posts', data: { slug: 'with-hero', hero: media.id } })
    await payload.create({ collection: 'posts', data: { slug: 'no-hero' } })

    // Let the create hook deliveries land before the media update.
    await waitFor(start, 'with-hero')
    await waitFor(start, 'no-hero')
    const from = dispatches.length
    await payload.update({ collection: 'media', id: media.id, data: { alt: 'two' } })
    await waitFor(from, 'with-hero')
    expect(dependentSlugs(from)).not.toContain('no-hero')
  })

  it('preserves the host transaction when media dependency collection or Global reads fail', async () => {
    const { payload } = handle
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'before failure' },
      file: {
        data: Buffer.from('transactional media'),
        mimetype: 'text/plain',
        name: 'transactional.txt',
        size: 19,
      },
    })
    await payload.create({
      collection: 'posts',
      data: { slug: 'transaction-dependent', hero: media.id },
    })
    await payload.updateGlobal({ slug: 'site', data: { featured: media.id } })

    failDependencyCollectionRead = true
    await payload.update({
      collection: 'media',
      id: media.id,
      data: { alt: 'after collection failure' },
    })
    expect(await payload.findByID({ collection: 'media', id: media.id })).toMatchObject({
      alt: 'after collection failure',
    })

    failDependencyGlobalRead = true
    await payload.update({
      collection: 'media',
      id: media.id,
      data: { alt: 'after global failure' },
    })
    expect(await payload.findByID({ collection: 'media', id: media.id })).toMatchObject({
      alt: 'after global failure',
    })
    expect(nestedReadObservations.slice(-2)).toEqual([
      expect.objectContaining({ kind: 'collection', sessionActive: true }),
      expect.objectContaining({ kind: 'global', sessionActive: true }),
    ])
  })

  it('does not let a failed nested media dependency read roll back the host transaction', async () => {
    const uploadDir = mkdtempSync(join(tmpdir(), 'cacheInvalidation-media-transaction-'))
    let failDependencyRead = false
    let dependencyReadUsedHostTransaction = false
    let deleteHookRetainedHostTransaction = false
    const transactionHandle = await createTestPayload(
      [
        {
          slug: 'media',
          upload: { staticDir: uploadDir },
          access: { read: () => true },
          hooks: {
            afterDelete: [
              async ({ req }) => {
                const transactionID = req.transactionID
                const id = transactionID instanceof Promise ? await transactionID : transactionID
                deleteHookRetainedHostTransaction =
                  typeof id === 'string' &&
                  Boolean(
                    (req.payload.db as unknown as { sessions: Record<string, unknown> }).sessions[
                      id
                    ],
                  )
              },
            ],
          },
          fields: [{ name: 'alt', type: 'text' }],
        },
        {
          slug: 'transaction-posts',
          custom: { cacheInvalidation: true },
          access: { read: () => true },
          hooks: {
            beforeRead: [
              async ({ req }) => {
                if (!failDependencyRead) return
                failDependencyRead = false
                const transactionID = req.transactionID
                const id = transactionID instanceof Promise ? await transactionID : transactionID
                dependencyReadUsedHostTransaction =
                  typeof id === 'string' &&
                  Boolean(
                    (req.payload.db as unknown as { sessions: Record<string, unknown> }).sessions[
                      id
                    ],
                  )
                throw new Error('intentional media dependency read failure')
              },
            ],
          },
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'hero', type: 'upload', relationTo: 'media' },
          ],
        },
      ],
      [cacheInvalidation({ source: 'https://cms.example/revalidation', dispatcher })],
      { transactionOptions: {} },
    )

    try {
      const media = await transactionHandle.payload.create({
        collection: 'media',
        data: { alt: 'before' },
        file: {
          data: Buffer.from('transaction'),
          mimetype: 'text/plain',
          name: 'transaction.txt',
          size: 11,
        },
      })
      await transactionHandle.payload.create({
        collection: 'transaction-posts',
        data: { slug: 'transaction-dependent', hero: media.id },
      })

      failDependencyRead = true
      await transactionHandle.payload.delete({
        collection: 'media',
        id: media.id,
      })

      expect(dependencyReadUsedHostTransaction).toBe(true)
      expect(deleteHookRetainedHostTransaction).toBe(true)
      await expect(
        transactionHandle.payload.findByID({ collection: 'media', id: media.id }),
      ).rejects.toMatchObject({ status: 404 })
    } finally {
      await transactionHandle.destroy()
      rmSync(uploadDir, { recursive: true, force: true })
    }
  })

  it('resolves all media dependents across the real Payload pagination boundary', async () => {
    const { payload } = handle
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'cursor test' },
      file: {
        data: Buffer.from('cursor'),
        mimetype: 'text/plain',
        name: 'cursor.txt',
        size: 6,
      },
    })
    const created = []
    for (let index = 0; index < 501; index += 1) {
      created.push(
        await payload.create({
          collection: 'posts',
          data: { slug: `pagination-${index}`, hero: media.id },
        }),
      )
    }

    const { changes, complete, failures } = await resolveMediaDependentChanges({
      mediaId: media.id,
      mediaSlug: 'media',
      payload,
      req: { payload } as never,
      locales: ['en'],
      operation: 'update',
      revalidationOptions: { collections: { posts: {} } },
    })

    expect(complete).toBe(true)
    expect(failures).toEqual([])
    expect(changes.map((change) => change.doc.id)).toEqual(created.map((doc) => doc.id))
    expect(new Set(changes.map((change) => change.doc.id)).size).toBe(501)
    expect(changes.map((change) => change.doc.slug)).toEqual(
      Array.from({ length: 501 }, (_, index) => `pagination-${index}`),
    )
  })
})
