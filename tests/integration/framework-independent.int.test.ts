import { afterEach, describe, expect, it } from 'bun:test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { Readable } from 'node:stream'
import { createWebhookHandler } from '../../src/webhooks/index.js'
import type { CloudEvent } from '../../src/core/cloudevents.js'
import { createCacheInvalidationProducer } from '../../src/core/producer.js'
import { createWebhookDispatcher } from '../../src/webhooks/index.js'

const secret = `whsec_${Buffer.from('framework-independent-integration').toString('base64')}`

describe('framework-independent producer and HTTP consumer', () => {
  const servers: Server[] = []

  afterEach(async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            if (!server.listening) return resolve()
            server.close((error) => (error ? reject(error) : resolve()))
          }),
      ),
    )
    servers.length = 0
  })

  it('emits a CloudEvent over signed HTTP and runs only the authenticated callback', async () => {
    const observed: CloudEvent[] = []
    const handler = createWebhookHandler({
      secret,
      allowedSources: ['https://catalog.example.com'],
      onEvents: (events) => {
        observed.push(...events)
      },
    })
    const server = createServer((incoming, outgoing) => {
      const respond = (status: number) => {
        if (outgoing.destroyed) return
        if (outgoing.headersSent) {
          outgoing.destroy()
          return
        }
        outgoing.writeHead(status).end()
      }

      void (async () => {
        const url = new URL(incoming.url ?? '/', 'http://localhost')
        if (url.pathname !== '/events') {
          respond(404)
          return
        }
        if (incoming.method !== 'POST') {
          outgoing.writeHead(405, { Allow: 'POST' }).end()
          return
        }

        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (typeof value === 'string') headers.set(name, value)
          else if (Array.isArray(value)) headers.set(name, value.join(', '))
        }

        let request: Request
        try {
          // Node's Fetch implementation accepts a streamed body with `duplex`.
          // The repository also loads DOM/Bun globals, whose RequestInit types
          // omit that Node extension and disagree about web-stream declarations.
          const init = {
            method: incoming.method,
            headers,
            body: Readable.toWeb(incoming),
            duplex: 'half',
          }
          request = new Request(url, {
            ...init,
          } as unknown as RequestInit)
        } catch {
          respond(400)
          return
        }

        let response: Response
        try {
          response = await handler(request)
        } catch {
          respond(500)
          return
        }
        if (outgoing.destroyed) return
        outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()))
        if (!response.body) {
          outgoing.end()
          return
        }
        const body = Readable.fromWeb(
          response.body as unknown as import('node:stream/web').ReadableStream,
        )
        outgoing.once('close', () => body.destroy())
        body.on('error', () => outgoing.destroy())
        body.pipe(outgoing)
      })().catch(() => respond(500))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP server address')

    const producer = createCacheInvalidationProducer({
      source: 'https://catalog.example.com',
      dispatcher: createWebhookDispatcher({
        allowInsecure: true,
        retries: 0,
        targets: { website: { url: `http://127.0.0.1:${address.port}/events`, secret } },
      }),
    })
    const outcome = await producer.emit({
      type: 'catalog.product.updated',
      data: { productId: '42' },
    })

    expect(outcome).toMatchObject({
      status: 'accepted',
      results: [{ target: 'website', status: 'accepted' }],
    })
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({
      source: 'https://catalog.example.com',
      type: 'catalog.product.updated',
      data: { productId: '42' },
    })
  })
})
