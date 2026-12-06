import { describe, expect, it, mock } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import * as v from 'valibot'
import type { CloudEvent } from '../../../src/core/cloudevents.js'
import { createCacheConsumer } from '../../../src/consumers/index.js'
import { createWebhookHandler } from '../../../src/webhooks/index.js'
import type { WebhookAdapter, WebhookDecoder } from '../../../src/webhooks/index.js'

const secret = `whsec_${Buffer.from('ingress test secret').toString('base64')}`

const event = (id: string, extra: Record<string, unknown> = {}): CloudEvent =>
  ({
    specversion: '1.0',
    id,
    source: 'urn:test:producer',
    type: 'catalog.product.changed',
    data: { id: 'p1' },
    ...extra,
  }) as CloudEvent

const signed = (payload: string, contentType = 'application/json'): Request => {
  const timestamp = new Date()
  return new Request('https://receiver.test/hook', {
    method: 'POST',
    headers: {
      'content-type': contentType,
      'webhook-id': 'msg-1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('msg-1', timestamp, payload),
    },
    body: payload,
  })
}

const hmac = (payload: string, key = 'shared'): Request =>
  new Request('https://receiver.test/hook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature': createHmac('sha256', key).update(payload).digest('hex'),
    },
    body: payload,
  })

const hmacAdapter: WebhookAdapter = ({ headers, rawBody }) => {
  const expected = createHmac('sha256', 'shared').update(rawBody).digest('hex')
  if (headers.get('x-signature') !== expected) return { ok: false, reason: 'unauthorized' }
  const body = JSON.parse(new TextDecoder().decode(rawBody)) as { id: string; key: string }
  return { ok: true, events: [event(body.key, { data: { id: body.id } })] }
}

describe('ingress configuration', () => {
  const onEvents = async () => {}
  it.each([
    ['empty', {}],
    ['decode only', { decode: () => ({ ok: true, events: [] }) }],
    ['secret and adapter', { secret, adapter: hmacAdapter }],
    ['adapter and decode', { adapter: hmacAdapter, decode: () => ({ ok: true, events: [] }) }],
    ['empty secret', { secret: '' }],
    ['non-function adapter', { adapter: 'nope' }],
  ])('rejects %s at runtime', (_name, options) => {
    expect(() => createWebhookHandler({ ...options, onEvents } as never)).toThrow()
  })

  it('requires exactly one sink', () => {
    expect(() => createWebhookHandler({ secret } as never)).toThrow(/onEvents or consumer/)
    const consumer = createCacheConsumer({ schemas: {}, rules: {}, execute: {} })
    expect(() => createWebhookHandler({ secret, consumer, onEvents } as never)).toThrow()
    expect(() =>
      createWebhookHandler({ secret, consumer, allowedSources: ['urn:x'] } as never),
    ).toThrow(/owns/)
  })

  it('accepts the three valid modes', () => {
    expect(() => createWebhookHandler({ secret, onEvents })).not.toThrow()
    expect(() =>
      createWebhookHandler({ secret, decode: () => ({ ok: true, events: [] }), onEvents }),
    ).not.toThrow()
    expect(() => createWebhookHandler({ adapter: hmacAdapter, onEvents })).not.toThrow()
  })
})

describe('decoder mode (Standard Webhooks + custom payload)', () => {
  const decode: WebhookDecoder = ({ rawBody, deliveryId }) => {
    const body = JSON.parse(new TextDecoder().decode(rawBody)) as { id: string; type: string }
    return { ok: true, events: [event(deliveryId, { type: body.type, data: { id: body.id } })] }
  }

  it('verifies natively, then decodes with the verified delivery id', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, decode, onEvents })
    const response = await handler(signed(JSON.stringify({ id: 'p9', type: 'x.changed' })))
    expect(response.status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(1)
    const [events] = onEvents.mock.calls[0] as unknown as [CloudEvent[]]
    expect(events[0]).toMatchObject({ id: 'msg-1', type: 'x.changed', data: { id: 'p9' } })
  })

  it('never calls the decoder when the signature is invalid', async () => {
    const spy = mock(decode)
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, decode: spy, onEvents })
    const forged = new Request('https://receiver.test/hook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect((await handler(forged)).status).toBe(401)
    expect(spy).not.toHaveBeenCalled()
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('does not let a decoder replace the verified delivery identity', async () => {
    const handler = createWebhookHandler({
      secret,
      decode: (() => ({ ok: true, events: [], deliveryId: 'forged' })) as never,
      onEvents: async () => {},
    })
    expect((await handler(signed('{}'))).status).toBe(500)
  })

  it('maps decoder rejections to HTTP statuses', async () => {
    const statusFor = async (reason: 'forbidden' | 'invalid-event' | 'unsupported-media-type') =>
      (
        await createWebhookHandler({
          secret,
          decode: () => ({ ok: false, reason }),
          onEvents: async () => {},
        })(signed('{}'))
      ).status
    expect(await statusFor('forbidden')).toBe(403)
    expect(await statusFor('invalid-event')).toBe(400)
    expect(await statusFor('unsupported-media-type')).toBe(415)
  })
})

describe('adapter mode (application-owned authentication)', () => {
  const payload = JSON.stringify({ id: 'p1', key: 'evt-a' })

  it('authenticates against the original bytes and delivers CloudEvents', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ adapter: hmacAdapter, onEvents })
    expect((await handler(hmac(payload))).status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('rejects tampered payloads before any effect', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ adapter: hmacAdapter, onEvents })
    const tampered = new Request('https://receiver.test/hook', {
      method: 'POST',
      headers: hmac(payload).headers,
      body: JSON.stringify({ id: 'p2', key: 'evt-a' }),
    })
    expect((await handler(tampered)).status).toBe(401)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('treats an authenticated empty batch as a no-op success', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({
      adapter: () => ({ ok: true, events: [] }),
      onEvents,
    })
    const response = await handler(hmac(payload))
    expect(response.status).toBe(200)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it.each([
    ['unauthorized', 401],
    ['forbidden', 403],
    ['invalid-event', 400],
    ['unsupported-media-type', 415],
  ] as const)('maps %s to %d', async (reason, status) => {
    const handler = createWebhookHandler({
      adapter: () => ({ ok: false, reason }),
      onEvents: async () => {},
    })
    expect((await handler(hmac(payload))).status).toBe(status)
  })

  it.each([
    ['true', true],
    ['a Response', new Response('ok')],
    ['an unknown reason', { ok: false, reason: 'maybe' }],
    ['extra keys', { ok: true, events: [], extra: 1 }],
    ['missing events', { ok: true }],
    [
      'a getter',
      Object.defineProperty({ events: [] }, 'ok', { get: () => true, enumerable: true }),
    ],
  ])('treats %s as an implementation error, not authentication', async (_name, value) => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ adapter: (() => value) as never, onEvents })
    const response = await handler(hmac(payload))
    expect(response.status).toBe(500)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('hides exception details thrown by the adapter', async () => {
    const handler = createWebhookHandler({
      adapter: () => {
        throw new Error('SDK says secret=hunter2')
      },
      onEvents: async () => {},
    })
    const response = await handler(hmac(payload))
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('hunter2')
  })

  it('times out, aborts the signal and never invokes the callback after a late result', async () => {
    const onEvents = mock(async () => {})
    let aborted = false
    const handler = createWebhookHandler({
      adapterTimeoutMs: 20,
      onEvents,
      adapter: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true
          })
          setTimeout(() => resolve({ ok: true, events: [event('late')] }), 80)
        }),
    })
    expect((await handler(hmac(payload))).status).toBe(503)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(aborted).toBe(true)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('rejects hostile adapter output', async () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const getter = {}
    Object.defineProperty(getter, 'x', { get: () => 1, enumerable: true })
    const hostile: [string, unknown][] = [
      ['cyclic data', [event('a', { data: cyclic })]],
      ['accessor data', [event('a', { data: getter })]],
      ['a Date in data', [event('a', { data: { when: new Date() } })]],
      ['NaN', [event('a', { data: { n: Number.NaN } })]],
      ['a function', [event('a', { data: { f: () => 1 } })]],
      ['an invalid envelope', [{ id: 'a' }]],
      ['a non-array', { id: 'a' }],
      ['a sparse array', new Array(1)],
    ]
    for (const [name, events] of hostile) {
      const onEvents = mock(async () => {})
      const handler = createWebhookHandler({
        adapter: () => ({ ok: true, events }) as never,
        onEvents,
      })
      const response = await handler(hmac(payload))
      expect(response.status, name).toBeGreaterThanOrEqual(400)
      expect(onEvents, name).not.toHaveBeenCalled()
    }
  })

  it('enforces the normalized size and event count limits', async () => {
    const big = event('big', { data: { text: 'x'.repeat(2000) } })
    const small = createWebhookHandler({
      maxNormalizedBytes: 1000,
      adapter: () => ({ ok: true, events: [big] }),
      onEvents: async () => {},
    })
    expect((await small(hmac(payload))).status).toBe(413)
    const many = createWebhookHandler({
      maxEvents: 2,
      adapter: () => ({ ok: true, events: [event('1'), event('2'), event('3')] }),
      onEvents: async () => {},
    })
    expect((await many(hmac(payload))).status).toBe(413)
  })

  it('does not enforce the CloudEvents content type on custom formats', async () => {
    const handler = createWebhookHandler({ adapter: hmacAdapter, onEvents: async () => {} })
    expect((await handler(hmac(payload))).status).toBe(200)
  })
})

describe('shared preparation', () => {
  it('distinguishes binary data from a JSON object with the same indexes', async () => {
    const handler = createWebhookHandler({
      adapter: () => ({
        ok: true,
        events: [
          event('same', { data: new Uint8Array([1]) } as never),
          event('same', { data: { '0': 1 } }),
        ],
      }),
      onEvents: async () => {},
    })
    expect((await handler(hmac('{}'))).status).toBe(400)
  })

  it('coalesces identical binary duplicates, including data_base64 spelling', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({
      adapter: () => ({
        ok: true,
        events: [
          event('same', { data: new Uint8Array([1, 2]) } as never),
          (({ data: _data, ...rest }) => ({ ...rest, data_base64: 'AQI=' }))(
            event('same'),
          ) as never,
        ],
      }),
      onEvents,
    })
    expect((await handler(hmac('{}'))).status).toBe(200)
    const [events] = onEvents.mock.calls[0] as unknown as [CloudEvent[]]
    expect(events).toHaveLength(1)
  })

  it('enforces source policy for every mode', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({
      adapter: hmacAdapter,
      allowedSources: ['urn:other:producer'],
      onEvents,
    })
    expect((await handler(hmac(JSON.stringify({ id: 'p', key: 'k' })))).status).toBe(403)
    expect(onEvents).not.toHaveBeenCalled()
  })
})

describe('differential ingress', () => {
  const schemas = { 'catalog.product.changed': v.object({ id: v.string() }) }
  const logical = event('evt-1', { data: { id: 'p1' } })

  const build = () => {
    const executed: string[] = []
    const consumer = createCacheConsumer({
      schemas,
      rules: {
        'catalog.product.changed': ({ data }) => [
          { layer: 'redis', value: `product:${data.id}` },
          { layer: 'redis', value: 'products' },
        ],
      },
      execute: {
        redis: ({ value }) => {
          executed.push(String(value))
        },
      },
    })
    return { consumer, executed }
  }

  it('native, decoder, adapter and direct consumption produce identical effects', async () => {
    const outcomes: Record<string, { status: number; executed: string[] }> = {}
    const viaHandler = async (name: string, options: object, request: Request) => {
      const { consumer, executed } = build()
      const response = await createWebhookHandler({ ...options, consumer } as never)(request)
      outcomes[name] = { status: response.status, executed }
    }
    await viaHandler(
      'native',
      { secret },
      signed(JSON.stringify(logical), 'application/cloudevents+json'),
    )
    await viaHandler(
      'decoder',
      { secret, decode: () => ({ ok: true, events: [logical] }) },
      signed('{}'),
    )
    await viaHandler('adapter', { adapter: () => ({ ok: true, events: [logical] }) }, hmac('{}'))
    const direct = build()
    const result = await direct.consumer.consume([logical])
    outcomes.direct = { status: result.status === 'ok' ? 200 : 500, executed: direct.executed }

    for (const outcome of Object.values(outcomes)) {
      expect(outcome).toEqual({ status: 200, executed: ['product:p1', 'products'] })
    }
  })
})
