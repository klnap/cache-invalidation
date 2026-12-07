import assert from 'node:assert/strict'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { createWebhookDispatcher, createWebhookHandler } from '@klnap/cache-invalidation/webhooks'

for (const entry of [
  resourceChangeV1DataSchema,
  cacheInvalidation,
  defineCache,
  createCacheInvalidationProducer,
  createWebhookHandler,
  createWebhookDispatcher,
]) {
  assert.ok(entry)
}

// Ingress closure on the installed artifact: intrinsic binary copy, producer parity, large base64.
{
  const { createCacheConsumer } = await import('@klnap/cache-invalidation/consumers')
  const { Webhook } = await import('standardwebhooks')
  const type = 'catalog.product.changed'
  const open = { '~standard': { version: 1, vendor: 'runtime', validate: (value) => ({ value }) } }
  let seen
  let effects = 0
  const consumerWith = (maxNormalizedBytes) =>
    createCacheConsumer({
      schemas: { [type]: open },
      rules: {
        [type]: ({ data }) => {
          seen = data
          return [{ layer: 'e', value: 'x' }]
        },
      },
      execute: {
        e: () => {
          effects += 1
        },
      },
      maxNormalizedBytes,
    })
  const envelope = { specversion: '1.0', id: 'i', source: 'urn:s', type }
  // Envelope 14 + 3 + 11 + the type attribute, 4 for the "data" key, 10 for the bytes.
  const exact = 14 + 3 + 11 + (4 + type.length) + 4 + 10
  const real = Uint8Array.from({ length: 10 }, (_, index) => index + 1)

  const liar = Uint8Array.from(real)
  Object.defineProperty(liar, 'byteLength', { get: () => 1 })
  await assert.rejects(consumerWith(exact - 1).consume([{ ...envelope, data: liar }]))
  await consumerWith(exact).consume([{ ...envelope, data: liar }])
  assert.deepEqual(seen, real)

  const forged = Uint8Array.from(real)
  Object.defineProperty(forged, Symbol.iterator, {
    value: function* () {
      for (let i = 0; i < 5000; i += 1) yield 7
    },
  })
  await consumerWith(exact).consume([{ ...envelope, data: forged }])
  assert.deepEqual(seen, real)
  await assert.rejects(consumerWith(1000).consume([{ ...envelope, data: new Uint16Array(4) }]))
  await consumerWith(1000).consume([
    { ...envelope, data: Buffer.from(new ArrayBuffer(32), 5, 10).fill(1) },
  ])
  assert.equal(seen.byteLength, 10)

  const nested = (levels) => {
    let value = 1
    for (let i = 0; i < levels; i += 1) value = [value]
    return value
  }
  const events = []
  const producer = createCacheInvalidationProducer({
    source: 'urn:s',
    dispatcher: {
      dispatch: async ({ events: batch }) => {
        events.push(...batch)
        return { status: 'accepted', results: [] }
      },
    },
  })
  await producer.emit({ type, data: nested(64) })
  await assert.rejects(producer.emit({ type, data: nested(65) }), TypeError)
  const accessor = { type }
  Object.defineProperty(accessor, 'data', { get: () => 1, enumerable: true })
  await assert.rejects(producer.emit(accessor), TypeError)
  assert.equal(events.length, 1)

  // 6 MiB of bytes is 8 MiB of base64, which overflowed the previous regular expression.
  const big = new Uint8Array(6 * 1024 * 1024)
  for (let i = 0; i < big.length; i += 4099) big[i] = i % 251
  const text = Buffer.from(big).toString('base64')
  const secret = `whsec_${Buffer.from('runtime-large-base64').toString('base64')}`
  const body = JSON.stringify({ ...envelope, data_base64: text })
  const at = new Date()
  const response = await createWebhookHandler({
    secret,
    consumer: consumerWith(8 * 1024 * 1024),
    maxBodyBytes: 16 * 1024 * 1024,
  })(
    new Request('http://localhost/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/cloudevents+json',
        'webhook-id': 'm1',
        'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
        'webhook-signature': new Webhook(secret).sign('m1', at, body),
      },
      body,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(Buffer.compare(seen, big), 0)
  assert.ok(effects >= 4)
}
