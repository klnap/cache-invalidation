import { describe, expect, it, mock } from 'bun:test'
import { Webhook } from 'standardwebhooks'
import * as v from 'valibot'
import { CLOUDEVENTS_BATCH_JSON, CLOUDEVENTS_JSON } from '../../core/cloudevents.js'
import { createWebhookHandler } from './index.js'

const secret = `whsec_${Buffer.from('generic receiver test secret').toString('base64')}`
const body = JSON.stringify({
  specversion: '1.0',
  id: 'evt-1',
  source: 'https://producer.test',
  type: 'test.changed',
  data: { id: 1 },
})

const request = async (value = body, contentType = CLOUDEVENTS_JSON): Promise<Request> => {
  const timestamp = new Date()
  const signature = new Webhook(secret).sign('msg-1', timestamp, value)
  return new Request('https://receiver.test', {
    method: 'POST',
    headers: {
      'content-type': contentType,
      'webhook-id': 'msg-1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': signature,
    },
    body: value,
  })
}

describe('createWebhookHandler', () => {
  it('authenticates, validates, then invokes the application callback', async () => {
    const onEvents = mock(async (events: readonly { data?: unknown }[]) => {
      expect(events[0]?.data).toEqual({ id: 1 })
    })
    const handler = createWebhookHandler({ secret, onEvents })
    const response = await handler(await request())
    expect(response.status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid signatures before application effects', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, onEvents })
    const incoming = await request()
    const response = await handler(
      new Request(incoming, {
        headers: { 'content-type': CLOUDEVENTS_JSON },
        body: await incoming.text(),
        method: 'POST',
      }),
    )
    expect(response.status).toBe(401)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('returns a sanitized failure when application effects throw', async () => {
    const handler = createWebhookHandler({
      secret,
      onEvents: async () => {
        throw new Error('private detail')
      },
    })
    const response = await handler(await request())
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('private detail')
  })

  it('preflights all configured schemas, transforms known data, and ignores unconfigured types', async () => {
    const onEvents = mock(async (events: readonly { type: string; data?: unknown }[]) => {
      expect(events).toHaveLength(1)
      expect(events[0]?.type).toBe('catalog.product.updated')
      expect(events[0]?.data).toEqual({ quantity: 3 })
    })
    const handler = createWebhookHandler({
      secret,
      schemas: {
        'catalog.product.updated': v.object({ quantity: v.pipe(v.string(), v.transform(Number)) }),
      },
      onEvents,
    })
    const events = [
      {
        specversion: '1.0',
        id: 'known',
        source: 'https://producer.test',
        type: 'catalog.product.updated',
        data: { quantity: '3' },
      },
      {
        specversion: '1.0',
        id: 'unknown',
        source: 'https://producer.test',
        type: 'catalog.unconfigured',
        data: { private: true },
      },
    ]
    const response = await handler(await request(JSON.stringify(events), CLOUDEVENTS_BATCH_JSON))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ accepted: 1, ignored: 1 })
    expect(onEvents).toHaveBeenCalledTimes(1)

    onEvents.mockClear()
    const invalid = [{ ...events[0], id: 'invalid', data: { quantity: 3 } }, events[1]]
    const rejected = await handler(await request(JSON.stringify(invalid), CLOUDEVENTS_BATCH_JSON))
    expect(rejected.status).toBe(400)
    expect(onEvents).not.toHaveBeenCalled()
  })
})
