import { describe, expect, it, mock } from 'bun:test'
import { Webhook } from 'standardwebhooks'
import type { CloudEvent } from '../../../src/core/cloudevents.js'
import { createWebhookHandler } from '../../../src/webhooks/index.js'
import { createProductDecoder } from '../../fixtures/providers/custom-json.js'

const secret = `whsec_${Buffer.from('decoder example secret').toString('base64')}`

const message = (extra: Record<string, unknown> = {}) => ({
  eventId: 'evt-100',
  occurredAt: '2026-01-02T03:04:05.000Z',
  tenant: 'shop',
  kind: 'product.updated',
  product: { id: 'p1' },
  ...extra,
})

const signed = (body: string, deliveryId = 'msg-1', signingSecret = secret): Request => {
  const timestamp = new Date()
  return new Request('https://app.test/hook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': deliveryId,
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(signingSecret).sign(deliveryId, timestamp, body),
    },
    body,
  })
}

const setup = () => {
  const received: CloudEvent[] = []
  const onEvents = mock(async (events: readonly CloudEvent[]) => {
    received.push(...events)
  })
  const handler = createWebhookHandler({
    secret,
    decode: createProductDecoder({ tenant: 'shop' }),
    onEvents,
  })
  return { handler, received, onEvents }
}

describe('custom JSON over Standard Webhooks (decoder)', () => {
  it('normalizes an authentic update and a deletion to CloudEvents', async () => {
    const { handler, received } = setup()
    expect((await handler(signed(JSON.stringify(message())))).status).toBe(200)
    expect(
      (
        await handler(
          signed(JSON.stringify(message({ eventId: 'evt-101', kind: 'product.deleted' }))),
        )
      ).status,
    ).toBe(200)
    expect(received.map((event) => event.data)).toEqual([
      { id: 'p1', operation: 'update' },
      { id: 'p1', operation: 'delete' },
    ])
    expect(received[0]).toMatchObject({
      specversion: '1.0',
      id: 'evt-100',
      source: 'urn:example:shop',
      type: 'shop.product.changed',
      subject: 'p1',
      time: '2026-01-02T03:04:05.000Z',
    })
  })

  it('keeps the producer event id across retries that use new delivery ids', async () => {
    const { handler, received } = setup()
    await handler(signed(JSON.stringify(message()), 'msg-1'))
    await handler(signed(JSON.stringify(message()), 'msg-2'))
    expect(received.map((event) => event.id)).toEqual(['evt-100', 'evt-100'])
  })

  it('treats an authentic ping as a no-op', async () => {
    const { handler, onEvents } = setup()
    const response = await handler(
      signed(JSON.stringify(message({ kind: 'ping', product: undefined }))),
    )
    expect(response.status).toBe(200)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('rejects malformed payloads at runtime, not by assertion', async () => {
    const { handler, onEvents } = setup()
    const bodies = [
      'not json',
      '[]',
      JSON.stringify(message({ eventId: '' })),
      JSON.stringify(message({ occurredAt: 'yesterday' })),
      JSON.stringify(message({ kind: 'product.exploded' })),
      JSON.stringify(message({ product: undefined })),
      JSON.stringify(message({ product: { id: 42 } })),
    ]
    for (const body of bodies) expect((await handler(signed(body))).status, body).toBe(400)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('enforces the application source policy', async () => {
    const { handler, onEvents } = setup()
    expect((await handler(signed(JSON.stringify(message({ tenant: 'other' }))))).status).toBe(403)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('never decodes an unauthentic request', async () => {
    const { handler, onEvents } = setup()
    const other = `whsec_${Buffer.from('someone else').toString('base64')}`
    expect((await handler(signed(JSON.stringify(message()), 'msg-1', other))).status).toBe(401)
    expect(onEvents).not.toHaveBeenCalled()
  })
})
