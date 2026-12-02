import { Webhook } from 'standardwebhooks'
import {
  resourceChangeV1DataSchema,
  serializeCloudEvent,
  serializeCloudEventBatch,
  validateStandardSchema,
} from '../src/core/index.js'
import type { CloudEvent } from '../src/core/cloudevents.js'

const rounds = 100
const iterations = 100
const warmup = 100
const secret = `whsec_${Buffer.from('cache-invalidation-performance').toString('base64')}`
const webhook = new Webhook(secret)
const events = Array.from(
  { length: 100 },
  (_, index): CloudEvent => ({
    specversion: '1.0',
    id: `event-${index}`,
    source: 'urn:benchmark:payload',
    type: 'payload.collection.articles',
    datacontenttype: 'application/json',
    data: {
      operation: 'update',
      before: { id: index, slug: `old-${index}`, title: 'A'.repeat(80) },
      after: { id: index, slug: `new-${index}`, title: 'B'.repeat(80) },
    },
  }),
)
const change = events[0]!.data
const rawBody = serializeCloudEvent(events[0]!)
const signedAt = new Date()
const signature = webhook.sign('benchmark-delivery', signedAt, rawBody)
const headers = {
  'webhook-id': 'benchmark-delivery',
  'webhook-timestamp': String(Math.floor(signedAt.getTime() / 1000)),
  'webhook-signature': signature,
}

const percentile = (values: number[], fraction: number): number =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.ceil(values.length * fraction) - 1)
  ]!

const measure = async (name: string, operation: () => void | Promise<void>) => {
  for (let index = 0; index < warmup; index++) await operation()
  const samples: number[] = []
  for (let round = 0; round < rounds; round++) {
    const start = performance.now()
    for (let index = 0; index < iterations; index++) await operation()
    samples.push(((performance.now() - start) * 1_000) / iterations)
  }
  console.log(
    JSON.stringify({
      name,
      unit: 'microseconds/op',
      sampleCount: rounds,
      iterationsPerSample: iterations,
      median: percentile(samples, 0.5),
      p95: percentile(samples, 0.95),
    }),
  )
}

console.log(
  JSON.stringify({
    runtime: `Bun ${Bun.version}`,
    platform: `${process.platform} ${process.arch}`,
    cpuCount: navigator.hardwareConcurrency,
    rounds,
    iterations,
    warmup,
    serializedBytes: {
      oneEvent: Buffer.byteLength(rawBody),
      tenEvents: Buffer.byteLength(serializeCloudEventBatch(events.slice(0, 10))),
      oneHundredEvents: Buffer.byteLength(serializeCloudEventBatch(events)),
    },
  }),
)

await measure('serialize-one-event', () => serializeCloudEvent(events[0]!))
await measure('serialize-batch-10-events', () => serializeCloudEventBatch(events.slice(0, 10)))
await measure('serialize-batch-100-events', () => serializeCloudEventBatch(events))
await measure('validate-resource-change-v1', () =>
  resourceChangeV1DataSchema['~standard'].validate(change),
)
await measure('standard-webhooks-sign', () => webhook.sign('benchmark-delivery', signedAt, rawBody))
await measure('standard-webhooks-verify', () => webhook.verify(rawBody, headers))
await measure('standard-schema-async-wrapper', () =>
  validateStandardSchema(resourceChangeV1DataSchema, change),
)
