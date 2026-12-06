import { afterEach, describe, expect, it } from 'bun:test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { createWebhookDispatcher } from '../../../src/webhooks/index.ts'
import { Webhook } from 'standardwebhooks'
import {
  parseCloudEvents,
  CLOUDEVENTS_BATCH_JSON,
  CLOUDEVENTS_JSON,
} from '../../../src/core/cloudevents.ts'
import type { CloudEvent } from '../../../src/core/cloudevents.ts'

const secret = `whsec_${Buffer.from('local-http-test-secret').toString('base64')}`
const event: CloudEvent = {
  specversion: '1.0',
  id: 'revision-stable',
  source: 'urn:test:cms',
  type: 'payload.collection.pages',
  datacontenttype: 'application/json',
  data: { operation: 'update' },
}

const listen = async (server: Server): Promise<string> => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP server address')
  return `http://127.0.0.1:${address.port}/events`
}

const close = async (server: Server): Promise<void> => {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
}

describe('http dispatcher with real local HTTP transport', () => {
  const servers: Server[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close))
  })

  it('retries a lost acknowledgement with stable event and delivery identities', async () => {
    const received: { body: string; id: string | undefined }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        received.push({
          body: Buffer.concat(chunks).toString('utf8'),
          id: Array.isArray(request.headers['webhook-id'])
            ? request.headers['webhook-id'][0]
            : request.headers['webhook-id'],
        })
        if (received.length === 1) request.socket.destroy()
        else response.writeHead(204).end()
      })
    })
    servers.push(server)
    const url = await listen(server)
    const result = await createWebhookDispatcher({
      allowInsecure: true,
      deadlineMs: 3_000,
      retries: 1,
      retryDelayMs: 0,
      timeoutMs: 1_000,
      targets: { local: { url, secret } },
    }).dispatch({ events: [event] })

    expect(received).toHaveLength(2)
    expect(received[1]!.body).toBe(received[0]!.body)
    expect(received[1]!.id).toBe(received[0]!.id)
    expect(JSON.parse(received[0]!.body).id).toBe(event.id)
    expect(result).toMatchObject({
      status: 'accepted',
      results: [{ target: 'local', status: 'accepted', attempts: 2 }],
    })
  })

  it('refuses redirects without forwarding webhook credentials to another origin', async () => {
    let redirectedRequests = 0
    const destination = createServer(() => {
      redirectedRequests += 1
    })
    servers.push(destination)
    const destinationURL = await listen(destination)
    const redirect = createServer((_request, response) => {
      response.writeHead(302, { location: destinationURL }).end()
    })
    servers.push(redirect)
    const url = await listen(redirect)

    const result = await createWebhookDispatcher({
      allowInsecure: true,
      retries: 0,
      targets: { local: { url, secret } },
    }).dispatch({ events: [event] })

    expect(redirectedRequests).toBe(0)
    expect(result).toMatchObject({
      status: 'failed',
      results: [{ target: 'local', status: 'failed', attempts: 1 }],
    })
    expect(result.results[0]?.error?.code).toBe('HTTP_REDIRECT')
  })

  it('bounds local network concurrency at four deliveries', async () => {
    let active = 0
    let maximumActive = 0
    const server = createServer((_request, response) => {
      active += 1
      maximumActive = Math.max(maximumActive, active)
      setTimeout(() => {
        active -= 1
        response.writeHead(204).end()
      }, 20)
    })
    servers.push(server)
    const url = await listen(server)
    const events = Array.from({ length: 8 }, (_, index) => ({ ...event, id: `event-${index}` }))
    const started = performance.now()
    const result = await createWebhookDispatcher({
      allowInsecure: true,
      deadlineMs: 3_000,
      maxEventItems: 1,
      retries: 0,
      targets: { local: { url, secret } },
    }).dispatch({ events })
    const elapsedMs = performance.now() - started

    expect(result.status).toBe('accepted')
    expect(result.results).toHaveLength(8)
    expect(maximumActive).toBe(4)
    console.log(
      JSON.stringify({
        benchmark: 'http-local-dispatch-8-unbatched-events',
        sampleCount: 1,
        eventCount: events.length,
        maxInFlight: maximumActive,
        elapsedMs: Number(elapsedMs.toFixed(2)),
        limitation: 'single local run; includes loopback HTTP and 20ms server delay',
      }),
    )
  })

  it('routes mixed events by exact CloudEvents attributes and preserves per-target evidence', async () => {
    const records = new Map<
      string,
      { eventIds: string[]; deliveryId: string; validSignature: boolean }[]
    >()
    const targets = await Promise.all(
      ['website', 'shop', 'museum'].map(async (name) => {
        const targetSecret = `whsec_${Buffer.from(`secret-${name}`).toString('base64')}`
        const server = createServer((request, response) => {
          const chunks: Buffer[] = []
          request.on('data', (chunk: Buffer) => chunks.push(chunk))
          request.on('end', () => {
            const body = Buffer.concat(chunks)
            const eventType = request.headers['content-type']
            const cloudEvents = parseCloudEvents(
              JSON.parse(body.toString('utf8')),
              eventType === CLOUDEVENTS_BATCH_JSON ? CLOUDEVENTS_BATCH_JSON : CLOUDEVENTS_JSON,
            )
            const webhookId = String(request.headers['webhook-id'])
            const timestamp = String(request.headers['webhook-timestamp'])
            let validSignature = true
            try {
              new Webhook(targetSecret).verify(
                body,
                {
                  'webhook-id': webhookId,
                  'webhook-timestamp': timestamp,
                  'webhook-signature': String(request.headers['webhook-signature']),
                },
                { jsonParse: false },
              )
            } catch {
              validSignature = false
            }
            const values = records.get(name) ?? []
            values.push({
              eventIds: cloudEvents.map(({ id }) => id),
              deliveryId: webhookId,
              validSignature,
            })
            records.set(name, values)
            response.writeHead(204).end()
          })
        })
        servers.push(server)
        const url = await listen(server)
        return { name, url, secret: targetSecret }
      }),
    )

    const [website, shop, museum] = targets
    const events: CloudEvent[] = [
      event,
      { ...event, id: 'product-updated', type: 'catalog.product.updated', data: { id: 'p1' } },
      {
        ...event,
        id: 'media-updated',
        type: 'payload.collection.media',
        data: { affected: [{ type: 'catalog.product.updated' }] },
      },
    ]
    const dispatcher = createWebhookDispatcher({
      allowInsecure: true,
      retries: 0,
      targets: {
        website: { url: website!.url, secret: website!.secret },
        shop: {
          url: shop!.url,
          secret: shop!.secret,
          filter: { type: ['catalog.product.updated'] },
        },
        museum: {
          url: museum!.url,
          secret: museum!.secret,
          filter: { source: 'urn:test:cms', type: 'catalog.product.updated' },
        },
      },
    })

    const outcome = await dispatcher.dispatch({ events })
    expect(outcome.status).toBe('accepted')
    expect(records.get('website')?.[0]).toMatchObject({
      eventIds: ['revision-stable', 'product-updated', 'media-updated'],
      validSignature: true,
    })
    expect(records.get('shop')?.[0]).toMatchObject({
      eventIds: ['product-updated'],
      validSignature: true,
    })
    expect(records.get('museum')?.[0]).toMatchObject({
      eventIds: ['product-updated'],
      validSignature: true,
    })
    expect(
      outcome.results.map(({ target, status, eventIds }) => ({
        target,
        status,
        count: eventIds?.length,
      })),
    ).toEqual([
      { target: 'website', status: 'accepted', count: 3 },
      { target: 'shop', status: 'accepted', count: 1 },
      { target: 'museum', status: 'accepted', count: 1 },
    ])

    records.clear()
    const selected = await dispatcher.dispatch({ events: [events[0]!], targets: ['shop', 'shop'] })
    expect(selected).toMatchObject({ status: 'skipped', reason: 'no-matching-targets' })
    expect(records.size).toBe(0)
    const sourceMismatch = await dispatcher.dispatch({
      events: [{ ...events[1]!, source: 'urn:other:producer' }],
      targets: ['museum'],
    })
    expect(sourceMismatch).toMatchObject({ status: 'skipped', reason: 'no-matching-targets' })
    const empty = await dispatcher.dispatch({ events: [event], targets: [] })
    expect(empty).toMatchObject({ status: 'skipped', reason: 'empty-target-selection' })
    const noEvents = await dispatcher.dispatch({ events: [] })
    expect(noEvents).toMatchObject({ status: 'skipped', reason: 'empty-events' })
    const unknown = await dispatcher.dispatch({ events: [event], targets: ['missing'] })
    expect(unknown.status).toBe('rejected')
    expect(records.size).toBe(0)
  })

  it('preserves receiver-side effects when one endpoint returns an error and another loses its acknowledgement', async () => {
    const observed = new Map<string, number>()
    const responders = await Promise.all(
      ['accepted', 'side-effect-then-500', 'received-then-drop'].map(async (name) => {
        const server = createServer((request, response) => {
          request.resume()
          request.on('end', () => {
            observed.set(name, (observed.get(name) ?? 0) + 1)
            if (name === 'accepted') response.writeHead(204).end()
            else if (name === 'side-effect-then-500') response.writeHead(500).end()
            else request.socket.destroy()
          })
        })
        servers.push(server)
        return { name, url: await listen(server) }
      }),
    )
    const targetSecret = (name: string) =>
      `whsec_${Buffer.from(`fault-${name}`).toString('base64')}`
    const targets = Object.fromEntries(
      responders.map(({ name, url }) => [name, { url, secret: targetSecret(name) }]),
    )
    const result = await createWebhookDispatcher({
      allowInsecure: true,
      deadlineMs: 2_000,
      retries: 0,
      targets,
    }).dispatch({ events: [event] })

    expect(observed).toEqual(
      new Map([
        ['accepted', 1],
        ['side-effect-then-500', 1],
        ['received-then-drop', 1],
      ]),
    )
    expect(result.status).toBe('partial')
    expect(
      result.results.map(({ target, status, eventIds, attemptOutcomes }) => ({
        target,
        status,
        eventIds,
        attemptOutcomes,
      })),
    ).toEqual([
      {
        target: 'accepted',
        status: 'accepted',
        eventIds: [{ source: event.source, id: event.id }],
        attemptOutcomes: ['accepted'],
      },
      {
        target: 'side-effect-then-500',
        status: 'failed',
        eventIds: [{ source: event.source, id: event.id }],
        attemptOutcomes: ['failed'],
      },
      {
        target: 'received-then-drop',
        status: 'unknown',
        eventIds: [{ source: event.source, id: event.id }],
        attemptOutcomes: ['unknown'],
      },
    ])
  })
})
