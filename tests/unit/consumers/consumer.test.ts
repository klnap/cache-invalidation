import { describe, expect, it, mock } from 'bun:test'
import * as v from 'valibot'
import type { CloudEvent } from '../../../src/core/cloudevents.js'
import { createCacheConsumer } from '../../../src/consumers/index.js'
import { copyJsonValue, measureJsonValue } from '../../../src/core/json-value.js'
import { createWebhookHandler } from '../../../src/webhooks/index.js'
import { Webhook } from 'standardwebhooks'

const event = (id: string, data: unknown = { id: 'p1' }, type = 'catalog.product.changed') =>
  ({ specversion: '1.0', id, source: 'urn:test:producer', type, data }) as CloudEvent

const schemas = { 'catalog.product.changed': v.object({ id: v.string() }) }

describe('createCacheConsumer', () => {
  it('maps events to operations and runs them through two independent layers', async () => {
    const redis = mock(async (_context: { value: unknown }) => {})
    const cdn = mock((_context: { value: unknown }) => {})
    const consumer = createCacheConsumer({
      schemas,
      rules: {
        'catalog.product.changed': ({ data }) => [
          { layer: 'redis', value: `product:${data.id}` },
          { layer: 'cdn', value: `/products/${data.id}` },
        ],
      },
      execute: { redis, cdn },
    })
    const result = await consumer.consume([event('1')])
    expect(result.status).toBe('ok')
    expect(redis.mock.calls[0]?.[0].value).toBe('product:p1')
    expect(cdn.mock.calls[0]?.[0].value).toBe('/products/p1')
  })

  it('validates domain data before any effect and rejects the whole batch', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    await expect(consumer.consume([event('1'), event('2', { id: 42 })])).rejects.toThrow()
    expect(redis).not.toHaveBeenCalled()
  })

  it('does not let direct consumption bypass envelope validation', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    for (const bad of [{ id: 'a' }, event('a', cyclic), { ...event('a'), specversion: '2.0' }]) {
      await expect(consumer.consume([bad as CloudEvent])).rejects.toThrow()
    }
    expect(redis).not.toHaveBeenCalled()
  })

  it('skips unhandled event types without running anything', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    const result = await consumer.consume([event('1', {}, 'other.type')])
    expect(result.status).toBe('ok')
    expect(result.results[0]).toMatchObject({ status: 'skipped' })
    expect(redis).not.toHaveBeenCalled()
  })

  it('rejects rule output that targets an unconfigured layer before executing anything', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      rules: {
        'catalog.product.changed': () => [
          { layer: 'redis', value: 'x' },
          { layer: 'missing' as never, value: 'y' },
        ],
      },
      execute: { redis },
    })
    await expect(consumer.consume([event('1')])).rejects.toThrow(/unconfigured/)
    expect(redis).not.toHaveBeenCalled()
  })

  it('enforces the operation budget during planning', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      maxOperations: 1,
      rules: {
        'catalog.product.changed': () => [
          { layer: 'redis', value: 'a' },
          { layer: 'redis', value: 'b' },
        ],
      },
      execute: { redis },
    })
    await expect(consumer.consume([event('1')])).rejects.toThrow(/Too many operations/)
    expect(redis).not.toHaveBeenCalled()
  })

  it('reports a failed operation, skips its dependants and keeps other events running', async () => {
    const seen: string[] = []
    const consumer = createCacheConsumer({
      schemas,
      rules: {
        'catalog.product.changed': ({ data }) => [
          { layer: 'redis', value: data.id },
          { layer: 'redis', value: `${data.id}-second` },
        ],
      },
      execute: {
        redis: ({ value }) => {
          seen.push(String(value))
          if (value === 'bad') throw new Error('secret detail')
        },
      },
    })
    const result = await consumer.consume([event('1', { id: 'bad' }), event('2', { id: 'ok' })])
    expect(result.status).toBe('failed')
    expect(seen).toEqual(['bad', 'ok', 'ok-second'])
    expect(result.results.filter((r) => r.status === 'skipped')).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('secret detail')
  })

  it('times out slow executors and aborts their signal', async () => {
    let aborted = false
    const consumer = createCacheConsumer({
      schemas,
      executionTimeoutMs: 20,
      rules: { 'catalog.product.changed': () => [{ layer: 'slow', value: 1 }] },
      execute: {
        slow: ({ signal }) =>
          new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true
              resolve()
            })
          }),
      },
    })
    const result = await consumer.consume([event('1')])
    expect(result.status).toBe('failed')
    expect(result.results[0]?.error?.code).toBe('CUSTOM_EXECUTION_TIMEOUT')
    expect(aborted).toBe(true)
  })

  it('stops running operations once the caller cancels', async () => {
    const redis = mock(async () => {})
    const controller = new AbortController()
    controller.abort()
    const consumer = createCacheConsumer({
      schemas,
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    const result = await consumer.consume([event('1')], { signal: controller.signal })
    expect(result.status).toBe('failed')
    expect(result.results[0]?.error?.code).toBe('CUSTOM_EXECUTION_CANCELLED')
    expect(redis).not.toHaveBeenCalled()
  })

  it('enforces source policy and conflicting duplicates', async () => {
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      allowedSources: ['urn:test:producer'],
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    await expect(
      consumer.consume([{ ...event('1'), source: 'urn:evil' } as CloudEvent]),
    ).rejects.toThrow(/source/)
    await expect(consumer.consume([event('1'), event('1', { id: 'other' })])).rejects.toThrow(
      /Conflicting/,
    )
    expect(redis).not.toHaveBeenCalled()
    await consumer.consume([event('1'), event('1')])
    expect(redis).toHaveBeenCalledTimes(1)
  })

  it('requires a schema for every rule and a function for every executor', () => {
    expect(() =>
      createCacheConsumer({
        schemas: {},
        rules: { 'a.b': () => [] } as never,
        execute: {},
      }),
    ).toThrow(/requires a schema/)
    expect(() =>
      createCacheConsumer({ schemas: {}, rules: {}, execute: { redis: 1 as never } }),
    ).toThrow(/must be a function/)
  })

  it('applies a stricter consumer limit even when the transport allowed the batch', async () => {
    const secret = `whsec_${Buffer.from('limit test').toString('base64')}`
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas,
      maxEvents: 1,
      rules: { 'catalog.product.changed': () => [{ layer: 'redis', value: 'x' }] },
      execute: { redis },
    })
    const payload = JSON.stringify([event('1'), event('2')])
    const timestamp = new Date()
    const response = await createWebhookHandler({ secret, consumer })(
      new Request('https://receiver.test', {
        method: 'POST',
        headers: {
          'content-type': 'application/cloudevents-batch+json',
          'webhook-id': 'm1',
          'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
          'webhook-signature': new Webhook(secret).sign('m1', timestamp, payload),
        },
        body: payload,
      }),
    )
    expect(response.status).toBe(413)
    expect(redis).not.toHaveBeenCalled()
  })

  it('applies the consumer normalized-size limit to native batches too', async () => {
    const secret = `whsec_${Buffer.from('native size').toString('base64')}`
    const redis = mock(async () => {})
    const consumer = createCacheConsumer({
      schemas: {},
      maxNormalizedBytes: 1000,
      rules: {},
      execute: { redis },
    })
    const payload = JSON.stringify(event('1', { zeros: new Array(300).fill(0) }, 'x.y'))
    const timestamp = new Date()
    const response = await createWebhookHandler({ secret, consumer })(
      new Request('https://receiver.test', {
        method: 'POST',
        headers: {
          'content-type': 'application/cloudevents+json',
          'webhook-id': 'm1',
          'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
          'webhook-signature': new Webhook(secret).sign('m1', timestamp, payload),
        },
        body: payload,
      }),
    )
    expect(response.status).toBe(413)
  })

  it('rejects deeply nested duplicate events instead of overflowing the stack', async () => {
    const deep = (n: number): unknown => (n === 0 ? 1 : { a: deep(n - 1) })
    const consumer = createCacheConsumer({ schemas: {}, rules: {}, execute: {} })
    await expect(
      consumer.consume([event('1', deep(200), 'x.y'), event('1', deep(200), 'x.y')]),
    ).rejects.toThrow()
  })
})

describe('measureJsonValue', () => {
  it('measures exactly what copyJsonValue counts', () => {
    const samples: unknown[] = [
      null,
      true,
      12.5,
      'héllo wörld 日本語 😀',
      [],
      {},
      { a: [1, 2, { b: 'x' }], ключ: null, deep: { deeper: { deepest: [true, false] } } },
      new Array(50).fill('abc'),
    ]
    for (const sample of samples) {
      const copied = { used: 0 }
      copyJsonValue(sample, { counter: copied })
      const measured = { used: 0 }
      measureJsonValue(sample, measured, Number.POSITIVE_INFINITY)
      expect(measured.used).toBe(copied.used)
    }
  })

  it('counts root binary data by its length', () => {
    const copied = { used: 0 }
    copyJsonValue(new Uint8Array(7), { allowBytes: true, counter: copied })
    const measured = { used: 0 }
    measureJsonValue(new Uint8Array(7), measured, 100)
    expect(measured.used).toBe(copied.used)
  })

  it('never exceeds four times the serialized size of plain JSON', () => {
    const cases: unknown[] = [
      [1, 1, 1, 1, 1, 1],
      { a: [0, 0, 0, { b: 1 }], c: true, d: null },
      new Array(200).fill(7),
      Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i % 10])),
      '\u2028\u00e9\u65e5\ud83d\ude00'.repeat(20),
      { deep: [[[[[1]]]]], flags: [true, false, null, true, false, null] },
      { n: 7 },
    ]
    for (const sample of cases) {
      const measured = { used: 0 }
      measureJsonValue(sample, measured, Number.POSITIVE_INFINITY)
      expect(measured.used).toBeLessThanOrEqual(4 * JSON.stringify(sample).length)
    }
  })
})
