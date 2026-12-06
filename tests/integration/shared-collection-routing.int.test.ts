import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CloudEvent } from '../../src/core/cloudevents.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createWebhookHandler } from '../../src/webhooks/index.js'
import { belongsToSite } from '../fixtures/routing/site-filter.js'
import { createTestPayload, type TestPayloadHandle } from './helpers/test-payload.js'

type Receiver = { url: string; events: CloudEvent[]; stop: () => void }

const secrets = {
  siteA: `whsec_${Buffer.from('site-a-secret').toString('base64')}`,
  siteB: `whsec_${Buffer.from('site-b-secret').toString('base64')}`,
}

const startReceiver = (secret: string): Receiver => {
  const receiver: Receiver = { url: '', events: [], stop: () => {} }
  const handler = createWebhookHandler({
    secret,
    onEvents: async (events) => {
      receiver.events.push(...events)
    },
  })
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler })
  receiver.url = `http://127.0.0.1:${server.port}/hook`
  receiver.stop = () => void server.stop(true)
  return receiver
}

const slugOf = (event: CloudEvent): string | undefined => {
  const { before, after } = event.data as {
    before?: { slug?: string } | null
    after?: { slug?: string } | null
  }
  return after?.slug ?? before?.slug
}

const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (condition()) return
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

const SHARED = ['sitePages', 'sitePosts'] as const

describe('functional routing for models shared by several sites', () => {
  const siteA = startReceiver(secrets.siteA)
  const siteB = startReceiver(secrets.siteB)
  let handle!: TestPayloadHandle
  let uploadDir = ''

  const named = (receiver: Receiver, slug: string, type = 'payload.collection.sitePages') =>
    receiver.events.filter((event) => event.type === type && slugOf(event) === slug)

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'shared-routing-media-'))
    const access = { read: () => true }
    // The routing predicate reads `site`, so every projection must keep it.
    const keepSite = {
      cacheInvalidation: {
        projection: ({ data }: { data: Record<string, unknown> }) => ({
          id: data.id,
          slug: data.slug,
          site: data.site,
        }),
      },
    }
    handle = await createTestPayload(
      [
        {
          slug: 'sitePages',
          access,
          custom: keepSite,
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'site', type: 'text', required: true },
            { name: 'image', type: 'upload', relationTo: 'media' },
          ],
        },
        {
          slug: 'sitePosts',
          access,
          custom: keepSite,
          versions: { drafts: true },
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'site', type: 'text', required: true },
          ],
        },
        { slug: 'media', upload: { staticDir: uploadDir }, access, fields: [] },
      ],
      [
        cacheInvalidation({
          source: 'https://cms.example',
          collections: true,
          webhooks: {
            retries: 0,
            targets: {
              siteA: { url: siteA.url, secret: secrets.siteA, filter: belongsToSite('a', SHARED) },
              siteB: { url: siteB.url, secret: secrets.siteB, filter: belongsToSite('b', SHARED) },
            },
          },
        }),
      ],
    )
  })

  afterAll(async () => {
    siteA.stop()
    siteB.stop()
    await handle?.destroy()
    rmSync(uploadDir, { recursive: true, force: true })
  })

  it('tells both the old and the new site when a document moves, and only them', async () => {
    const created = await handle.payload.create({
      collection: 'sitePages',
      data: { slug: 'about', site: 'a' },
    })
    await waitFor(() => named(siteA, 'about').length === 1, 'create on site A')
    await Bun.sleep(200)
    expect(named(siteB, 'about')).toHaveLength(0)

    await handle.payload.update({
      collection: 'sitePages',
      id: created.id,
      data: { site: 'b' },
    })
    await waitFor(
      () => named(siteA, 'about').length === 2 && named(siteB, 'about').length === 1,
      'move',
    )

    await handle.payload.delete({ collection: 'sitePages', id: created.id })
    await waitFor(() => named(siteB, 'about').length === 2, 'delete on site B')
    await Bun.sleep(200)
    expect(named(siteA, 'about')).toHaveLength(2)
  })

  it('delivers the same event identity to both sites when a document moves', async () => {
    const created = await handle.payload.create({
      collection: 'sitePages',
      data: { slug: 'shared', site: 'a' },
    })
    await handle.payload.update({ collection: 'sitePages', id: created.id, data: { site: 'b' } })
    await waitFor(
      () => named(siteA, 'shared').length === 2 && named(siteB, 'shared').length === 1,
      'move',
    )
    const moveOnA = named(siteA, 'shared').filter(
      (event) => (event.data as { after?: { site?: string } }).after?.site === 'b',
    )
    expect(moveOnA[0]?.id).toBe(named(siteB, 'shared')[0]?.id)
  })

  it('routes an unpublish to the site that served the published document', async () => {
    const post = await handle.payload.create({
      collection: 'sitePosts',
      data: { slug: 'news', site: 'a', _status: 'published' },
    })
    const posts = (receiver: Receiver) => named(receiver, 'news', 'payload.collection.sitePosts')
    await waitFor(() => posts(siteA).length === 1, 'publish on site A')

    await handle.payload.update({
      collection: 'sitePosts',
      id: post.id,
      data: { _status: 'draft' },
    })
    await waitFor(() => posts(siteA).length === 2, 'unpublish on site A')
    const unpublish = posts(siteA)[1]?.data as { before: unknown; after: unknown }
    expect(unpublish.before).toMatchObject({ site: 'a' })
    expect(unpublish.after).toBeNull()
    await Bun.sleep(200)
    expect(posts(siteB)).toHaveLength(0)
  })

  it('routes a media change only to the site whose document uses the file', async () => {
    const media = await handle.payload.create({
      collection: 'media',
      data: {},
      file: { data: Buffer.from('v1'), mimetype: 'text/plain', name: 'a.txt', size: 2 },
    })
    await handle.payload.create({
      collection: 'sitePages',
      data: { slug: 'with-image', site: 'b', image: media.id },
    })
    await waitFor(() => named(siteB, 'with-image').length === 1, 'page on site B')
    const mediaEvents = (receiver: Receiver) =>
      receiver.events.filter((event) => event.type === 'payload.collection.media')

    await handle.payload.update({
      collection: 'media',
      id: media.id,
      data: {},
      file: { data: Buffer.from('v22'), mimetype: 'text/plain', name: 'a.txt', size: 3 },
    })
    await waitFor(() => mediaEvents(siteB).length >= 1, 'media event on site B')
    await Bun.sleep(300)
    expect(mediaEvents(siteA)).toHaveLength(0)
    const delivered = mediaEvents(siteB)[0]?.data as
      | { affected?: { data: { site?: string } }[] }
      | undefined
    const affected = delivered?.affected
    expect(affected?.map((entry) => entry.data.site)).toEqual(['b'])
  })
})
