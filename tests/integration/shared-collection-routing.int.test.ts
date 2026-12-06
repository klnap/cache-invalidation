import { afterAll, beforeAll, describe, expect, it } from 'bun:test'

import type { CloudEvent } from '../../src/core/cloudevents.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createWebhookHandler } from '../../src/webhooks/index.js'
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

type Change = { before: { site?: string } | null; after: { site?: string } | null }
const belongsTo =
  (site: string) =>
  (event: Readonly<CloudEvent>): boolean => {
    const { before, after } = event.data as Change
    return before?.site === site || after?.site === site
  }

const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (condition()) return
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

describe('functional routing for a collection shared by several sites', () => {
  const siteA = startReceiver(secrets.siteA)
  const siteB = startReceiver(secrets.siteB)
  let handle!: TestPayloadHandle

  const count = (receiver: Receiver, id: string): number =>
    receiver.events.filter((event) => {
      const { before, after } = event.data as { before?: { id: unknown }; after?: { id: unknown } }
      return String(after?.id) === id || String(before?.id) === id
    }).length

  beforeAll(async () => {
    handle = await createTestPayload(
      [
        {
          slug: 'sitePages',
          access: { read: () => true },
          custom: {
            // The routing predicate reads `site`, so the projection must keep it.
            cacheInvalidation: {
              projection: ({ data }: { data: Record<string, unknown> }) => ({
                id: data.id,
                slug: data.slug,
                site: data.site,
              }),
            },
          },
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'site', type: 'text', required: true },
          ],
        },
      ],
      [
        cacheInvalidation({
          source: 'https://cms.example',
          collections: true,
          webhooks: {
            retries: 0,
            targets: {
              siteA: { url: siteA.url, secret: secrets.siteA, filter: belongsTo('a') },
              siteB: { url: siteB.url, secret: secrets.siteB, filter: belongsTo('b') },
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
  })

  it('tells both the old and the new site when a document moves, and only them', async () => {
    const created = await handle.payload.create({
      collection: 'sitePages',
      data: { slug: 'about', site: 'a' },
    })
    const id = String(created.id)
    await waitFor(() => count(siteA, id) === 1, 'create on site A')
    await Bun.sleep(200)
    expect(count(siteB, id)).toBe(0)

    await handle.payload.update({
      collection: 'sitePages',
      id: created.id,
      data: { slug: 'about-us' },
    })
    await waitFor(() => count(siteA, id) === 2, 'update on site A')
    await Bun.sleep(200)
    expect(count(siteB, id)).toBe(0)

    await handle.payload.update({ collection: 'sitePages', id: created.id, data: { site: 'b' } })
    await waitFor(() => count(siteA, id) === 3 && count(siteB, id) === 1, 'move from A to B')

    await handle.payload.delete({ collection: 'sitePages', id: created.id })
    await waitFor(() => count(siteB, id) === 2, 'delete on site B')
    await Bun.sleep(200)
    expect(count(siteA, id)).toBe(3)
  })

  it('delivers the same event identity to both sites when it concerns both', async () => {
    const created = await handle.payload.create({
      collection: 'sitePages',
      data: { slug: 'shared', site: 'a' },
    })
    await handle.payload.update({ collection: 'sitePages', id: created.id, data: { site: 'b' } })
    const named = (receiver: Receiver) =>
      receiver.events.filter((event) => {
        const { before, after } = event.data as {
          before?: { slug?: string; site?: string }
          after?: { slug?: string; site?: string }
        }
        return before?.slug === 'shared' || after?.slug === 'shared'
      })
    await waitFor(() => named(siteA).length === 2 && named(siteB).length === 1, 'move')
    const [moveOnA] = named(siteA).filter((event) => (event.data as Change).after?.site === 'b')
    expect(moveOnA?.id).toBe(named(siteB)[0]?.id)
  })
})
