import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CloudEvent } from '../../src/core/cloudevents.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createWebhookHandler } from '../../src/webhooks/index.js'
import { createTestPayload, type TestPayloadHandle } from './helpers/test-payload.js'

type Receiver = { url: string; events: CloudEvent[]; requests: number; stop: () => void }

const secrets = {
  website: `whsec_${Buffer.from('website-secret').toString('base64')}`,
  shop: `whsec_${Buffer.from('shop-secret').toString('base64')}`,
  magazine: `whsec_${Buffer.from('magazine-secret').toString('base64')}`,
}

/** A real HTTP server running the library's own authenticated receiver. */
const startReceiver = (secret: string): Receiver => {
  const receiver: Receiver = { url: '', events: [], requests: 0, stop: () => {} }
  const handler = createWebhookHandler({
    secret,
    onEvents: async (events) => {
      receiver.events.push(...events)
    },
  })
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      receiver.requests += 1
      return handler(request)
    },
  })
  receiver.url = `http://127.0.0.1:${server.port}/hook`
  receiver.stop = () => void server.stop(true)
  return receiver
}

const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (condition()) return
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

const types = (receiver: Receiver): string[] => receiver.events.map((event) => event.type)
const ofType = (receiver: Receiver, type: string): CloudEvent[] =>
  receiver.events.filter((event) => event.type === type)

describe('multi-target Payload routing (real Payload, real HTTP receivers)', () => {
  const website = startReceiver(secrets.website)
  const shop = startReceiver(secrets.shop)
  const magazine = startReceiver(secrets.magazine)
  const receivers = { website, shop, magazine }
  let handle!: TestPayloadHandle
  let uploadDir = ''

  const settle = async (): Promise<void> => {
    await Bun.sleep(300)
  }
  const reset = (): void => {
    for (const receiver of Object.values(receivers)) {
      receiver.events.length = 0
      receiver.requests = 0
    }
  }

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'routing-media-'))
    const access = { read: () => true }
    handle = await createTestPayload(
      [
        { slug: 'pages', access, fields: [{ name: 'slug', type: 'text', required: true }] },
        {
          slug: 'products',
          access,
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'image', type: 'upload', relationTo: 'media' },
          ],
        },
        { slug: 'articles', access, fields: [{ name: 'slug', type: 'text', required: true }] },
        { slug: 'auditLogs', access, fields: [{ name: 'slug', type: 'text', required: true }] },
        { slug: 'media', upload: { staticDir: uploadDir }, access, fields: [] },
      ],
      [
        cacheInvalidation({
          source: 'https://cms.example',
          collections: true,
          globals: true,
          exclude: { collections: ['auditLogs'], globals: ['internalSettings'] },
          webhooks: {
            retries: 0,
            targets: {
              website: {
                url: website.url,
                secret: secrets.website,
                filter: { collections: ['pages'], globals: ['navigation'] },
              },
              shop: {
                url: shop.url,
                secret: secrets.shop,
                filter: { collections: ['products'], globals: ['navigation'] },
              },
              magazine: {
                url: magazine.url,
                secret: secrets.magazine,
                filter: { collections: ['articles'], globals: ['navigation'] },
              },
            },
          },
        }),
      ],
      {
        globals: [
          {
            slug: 'navigation',
            access,
            fields: [{ name: 'label', type: 'text' }],
          },
          { slug: 'internalSettings', access, fields: [{ name: 'label', type: 'text' }] },
        ],
      },
    )
  })

  afterAll(async () => {
    for (const receiver of Object.values(receivers)) receiver.stop()
    await handle?.destroy()
    rmSync(uploadDir, { recursive: true, force: true })
  })

  it('sends each model only to the targets that subscribed to it', async () => {
    reset()
    await handle.payload.create({ collection: 'pages', data: { slug: 'home' } })
    await waitFor(() => website.events.length === 1, 'page delivery')
    await handle.payload.create({ collection: 'products', data: { slug: 'camera' } })
    await waitFor(() => shop.events.length === 1, 'product delivery')
    await handle.payload.create({ collection: 'articles', data: { slug: 'news' } })
    await waitFor(() => magazine.events.length === 1, 'article delivery')
    await settle()

    expect(types(website)).toEqual(['payload.collection.pages'])
    expect(types(shop)).toEqual(['payload.collection.products'])
    expect(types(magazine)).toEqual(['payload.collection.articles'])
    expect([website.requests, shop.requests, magazine.requests]).toEqual([1, 1, 1])
  })

  it('sends a shared global to every subscribed target and an excluded model to none', async () => {
    reset()
    await handle.payload.updateGlobal({ slug: 'navigation', data: { label: 'Main' } })
    await handle.payload.updateGlobal({ slug: 'internalSettings', data: { label: 'secret' } })
    await handle.payload.create({ collection: 'auditLogs', data: { slug: 'login' } })
    const nav = 'payload.global.navigation'
    await waitFor(
      () => [website, shop, magazine].every((receiver) => ofType(receiver, nav).length >= 1),
      'navigation delivery',
    )
    await settle()

    for (const receiver of Object.values(receivers)) {
      expect(types(receiver)).toEqual([nav])
      expect(receiver.requests).toBe(1)
    }
  })

  it('routes a media change to the targets whose models use that file', async () => {
    const media = await handle.payload.create({
      collection: 'media',
      data: {},
      file: { data: Buffer.from('v1'), mimetype: 'text/plain', name: 'a.txt', size: 2 },
    })
    await handle.payload.create({
      collection: 'products',
      data: { slug: 'with-image', image: media.id },
    })
    await settle()
    reset()

    await handle.payload.update({
      collection: 'media',
      id: media.id,
      data: {},
      file: { data: Buffer.from('v22'), mimetype: 'text/plain', name: 'a.txt', size: 3 },
    })
    await waitFor(() => ofType(shop, 'payload.collection.media').length >= 1, 'media delivery')
    await settle()

    const delivered = ofType(shop, 'payload.collection.media')
    expect(delivered).toHaveLength(1)
    const affected =
      (delivered[0]?.data as { affected?: { type: string }[] } | undefined)?.affected ?? []
    expect(affected.map((entry) => entry.type)).toEqual(['payload.collection.products'])
    // Pages and articles do not use the file, so their targets receive nothing about it.
    expect(ofType(website, 'payload.collection.media')).toHaveLength(0)
    expect(ofType(magazine, 'payload.collection.media')).toHaveLength(0)
  })

  it('keeps the same event identity across targets for a shared change', async () => {
    reset()
    await handle.payload.updateGlobal({ slug: 'navigation', data: { label: 'Changed' } })
    const nav = 'payload.global.navigation'
    await waitFor(
      () => [website, shop, magazine].every((receiver) => ofType(receiver, nav).length >= 1),
      'navigation delivery',
    )
    const ids = new Set(Object.values(receivers).map((receiver) => ofType(receiver, nav)[0]?.id))
    expect(ids.size).toBe(1)
  })
})
