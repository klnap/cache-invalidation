import { Webhook } from 'standardwebhooks'
import { serializeCloudEvent } from '../src/core/cloudevents.js'
import { createCacheInvalidationProducer } from '../src/core/producer.js'
import type { Dispatcher } from '../src/core/types.js'
import { createWebhookHandler } from '../src/consumers/http/index.js'
import { createCacheInvalidationHandler, defineCache } from '../src/consumers/next/index.js'

const source = 'https://benchmarks.example/source'
const secret = `whsec_${Buffer.from('cache-invalidation-api-benchmark').toString('base64')}`
const iterationsPerSample = 200
const sampleCount = 30
const warmupIterations = 500
const accepted = { status: 'accepted' as const, results: [] }
const dispatcher: Dispatcher = {
  async dispatch() {
    return accepted
  },
}
const producer = createCacheInvalidationProducer({ source, dispatcher })

const directEmit = async (): Promise<void> => {
  await dispatcher.dispatch({
    events: [
      {
        specversion: '1.0',
        id: `rev_${crypto.randomUUID()}`,
        source,
        type: 'catalog.product.updated',
        time: new Date().toISOString(),
        datacontenttype: 'application/json',
        data: { productId: '42', revision: 12 },
      },
    ],
  })
}
const wrappedEmit = async (): Promise<void> => {
  await producer.emit({ type: 'catalog.product.updated', data: { productId: '42', revision: 12 } })
}

const percentile = (values: number[], fraction: number): number =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]!

const benchmarkPair = async (name: string, a: () => Promise<void>, b: () => Promise<void>) => {
  for (let index = 0; index < warmupIterations; index += 1) {
    await a()
    await b()
  }
  const samplesA: number[] = []
  const samplesB: number[] = []
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const operations = sample % 2 === 0 ? [a, b] : [b, a]
    const samples = sample % 2 === 0 ? [samplesA, samplesB] : [samplesB, samplesA]
    for (let variant = 0; variant < 2; variant += 1) {
      const start = performance.now()
      for (let iteration = 0; iteration < iterationsPerSample; iteration += 1) {
        await operations[variant]!()
      }
      samples[variant]!.push(((performance.now() - start) * 1000) / iterationsPerSample)
    }
  }
  for (const [label, values] of [
    ['baseline', samplesA],
    ['candidate', samplesB],
  ] as const) {
    process.stdout.write(
      `${JSON.stringify({
        benchmark: name,
        variant: label,
        sampleCount,
        iterationsPerSample,
        medianMicrosecondsPerOperation: percentile(values, 0.5),
        p95MicrosecondsPerOperation: percentile(values, 0.95),
        operationsPerSecond: Math.round(1_000_000 / percentile(values, 0.5)),
      })}\n`,
    )
  }
}

await benchmarkPair('direct-cloud-event-dispatch-vs-producer-emit', directEmit, wrappedEmit)

const event = {
  specversion: '1.0',
  id: 'rev_receiver_benchmark',
  source,
  type: 'benchmark.ignored',
  time: new Date().toISOString(),
  datacontenttype: 'application/json',
  data: { id: '42' },
}
const body = serializeCloudEvent(event)
const timestamp = new Date()
const webhook = new Webhook(secret)
const requestHeaders = {
  'content-type': 'application/cloudevents+json',
  'webhook-id': 'wh_receiver_benchmark',
  'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
  'webhook-signature': webhook.sign('wh_receiver_benchmark', timestamp, body),
}
const genericHandler = createWebhookHandler({ secret, onEvents: () => {} })
const nextCache = defineCache({
  tags: { benchmark: 'benchmark' },
  rules: ({ tags }) => ({ 'benchmark.configured': [tags.benchmark] }),
})
const nextHandler = createCacheInvalidationHandler({ config: nextCache.config, secret })
const makeRequest = () =>
  new Request('http://localhost/events', {
    method: 'POST',
    headers: requestHeaders,
    body,
  })

await benchmarkPair(
  'generic-http-handler-vs-next-cache-handler-shared-receiver',
  async () => {
    await genericHandler(makeRequest())
  },
  async () => {
    await nextHandler(makeRequest())
  },
)

Bun.gc(true)
const memoryBaseline = process.memoryUsage()
const sampledPeaks = {
  rss: memoryBaseline.rss,
  heapUsed: memoryBaseline.heapUsed,
  external: memoryBaseline.external,
}
const postGcSamples: ReturnType<typeof process.memoryUsage>[] = []
for (let batch = 0; batch < 10; batch += 1) {
  for (let index = 0; index < 100; index += 1) {
    await producer.emit({
      type: 'catalog.product.updated',
      data: { productId: '42', revision: index },
    })
    await genericHandler(makeRequest())
    if (index % 10 === 0) {
      const sample = process.memoryUsage()
      sampledPeaks.rss = Math.max(sampledPeaks.rss, sample.rss)
      sampledPeaks.heapUsed = Math.max(sampledPeaks.heapUsed, sample.heapUsed)
      sampledPeaks.external = Math.max(sampledPeaks.external, sample.external)
    }
  }
  Bun.gc(true)
  postGcSamples.push(process.memoryUsage())
}
process.stdout.write(
  `${JSON.stringify({
    benchmark: 'producer-emit-and-generic-receiver-memory',
    batches: 10,
    producerEmitsPerBatch: 100,
    receiverCallsPerBatch: 100,
    sampledPeakIncreaseBytes: {
      rss: sampledPeaks.rss - memoryBaseline.rss,
      heapUsed: sampledPeaks.heapUsed - memoryBaseline.heapUsed,
      external: sampledPeaks.external - memoryBaseline.external,
    },
    postGcBytes: postGcSamples.map(({ rss, heapUsed, external }) => ({ rss, heapUsed, external })),
    limitation:
      'sampled after every tenth operation; no actual Payload, database, network, or cache backend',
  })}\n`,
)
