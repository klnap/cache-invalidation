import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createWebhookHandler } from '../src/webhooks/index.js'
import type { CloudEvent } from '../src/core/cloudevents.js'
import { createWebhookDispatcher } from '../src/webhooks/index.js'

const secretFor = (name: string) => `whsec_${Buffer.from(`performance-${name}`).toString('base64')}`
const receivers = new Map<string, { server: Server; requests: number; events: number }>()

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

const startReceiver = async (name: string): Promise<string> => {
  const stats = { requests: 0, events: 0 }
  const handler = createWebhookHandler({
    secret: secretFor(name),
    allowedSources: ['https://benchmark.example/source'],
    onEvents(events) {
      stats.events += events.length
    },
  })
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const body = await readBody(incoming)
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (typeof value === 'string') headers.set(key, value)
        else if (Array.isArray(value)) for (const item of value) headers.append(key, item)
      }
      stats.requests += 1
      const response = await handler(
        new Request('http://127.0.0.1/events', {
          method: 'POST',
          headers,
          body,
        }),
      )
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500)
      outgoing.end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Receiver failed to bind TCP port')
  receivers.set(name, { server, ...stats })
  // Keep the receiver's live counters by copying them into the map below.
  const saved = receivers.get(name)!
  Object.defineProperties(saved, {
    requests: { get: () => stats.requests },
    events: { get: () => stats.events },
  })
  return `http://127.0.0.1:${address.port}/events`
}

const urls = Object.fromEntries(
  await Promise.all(
    ['website', 'shop', 'museum'].map(async (name) => [name, await startReceiver(name)]),
  ),
)
const dispatcher = createWebhookDispatcher({
  allowInsecure: true,
  deadlineMs: 5_000,
  retries: 0,
  targets: Object.fromEntries(
    Object.entries(urls).map(([name, url]) => [name, { url, secret: secretFor(name) }]),
  ),
})

const memoryBaseline = process.memoryUsage()
const sampledPeak = {
  rss: memoryBaseline.rss,
  heapUsed: memoryBaseline.heapUsed,
  external: memoryBaseline.external,
}
const sampleMemory = () => {
  const memory = process.memoryUsage()
  sampledPeak.rss = Math.max(sampledPeak.rss, memory.rss)
  sampledPeak.heapUsed = Math.max(sampledPeak.heapUsed, memory.heapUsed)
  sampledPeak.external = Math.max(sampledPeak.external, memory.external)
}

let eventSequence = 0
const makeEvent = (): CloudEvent => ({
  specversion: '1.0',
  id: `perf-${++eventSequence}`,
  source: 'https://benchmark.example/source',
  type: 'catalog.product.updated',
  time: new Date().toISOString(),
  datacontenttype: 'application/json',
  data: {
    id: String(eventSequence),
    before: { slug: `old-${eventSequence}` },
    after: { slug: `new-${eventSequence}` },
  },
})

const percentile = (values: number[], fraction: number): number =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]!

const runCase = async (
  name: string,
  iterations: number,
  concurrency: number,
  eventCount: number,
  targets: readonly string[],
) => {
  const samplesMs: number[] = []
  const cpu = { user: 0, system: 0 }
  let measuredWallMs = 0
  for (let iteration = 0; iteration < iterations + 5; iteration++) {
    const run = async () => {
      const events = Array.from({ length: eventCount }, makeEvent)
      const cpuStart = process.cpuUsage()
      const started = performance.now()
      const outcome = await dispatcher.dispatch({ events, targets })
      const elapsedMs = performance.now() - started
      const used = process.cpuUsage(cpuStart)
      cpu.user += used.user
      cpu.system += used.system
      sampleMemory()
      if (outcome.status !== 'accepted') throw new Error(`${name} returned ${outcome.status}`)
      return elapsedMs
    }
    const batchStarted = performance.now()
    const elapsed = await Promise.all(Array.from({ length: concurrency }, run))
    if (iteration >= 5) {
      samplesMs.push(...elapsed)
      measuredWallMs += performance.now() - batchStarted
    }
  }
  const totalOperations = iterations * concurrency
  const medianMs = percentile(samplesMs, 0.5)
  return {
    benchmark: name,
    iterations: totalOperations,
    eventsPerOperation: eventCount,
    targetCount: targets.length,
    concurrency,
    medianDispatchMs: Number(medianMs.toFixed(3)),
    p95DispatchMs: Number(percentile(samplesMs, 0.95).toFixed(3)),
    operationsPerSecond: Number(((totalOperations / measuredWallMs) * 1000).toFixed(1)),
    cpuMsPerOperation: Number(
      ((cpu.user + cpu.system) / 1000 / (totalOperations + 5 * concurrency)).toFixed(3),
    ),
  }
}

try {
  const postGcByScenario = []
  const results = []
  for (const [name, iterations, concurrency, eventCount, targets] of [
    ['signed-http-single-event-one-target', 100, 1, 1, ['website']],
    ['signed-http-batch-10-one-target', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-2', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-3', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-4', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-5', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-6', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-7', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-8', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-9', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-10', 50, 1, 10, ['website']],
    ['signed-http-batch-10-one-target-repeat-11', 50, 1, 10, ['website']],
    ['signed-http-batch-10-three-targets', 30, 1, 10, ['website', 'shop', 'museum']],
    ['signed-http-concurrent-single-event-four-target-dispatches', 25, 4, 1, ['website']],
  ] as const) {
    results.push(await runCase(name, iterations, concurrency, eventCount, targets))
    Bun.gc(true)
    postGcByScenario.push(process.memoryUsage())
  }
  Bun.gc(true)
  const memoryAfterGc = process.memoryUsage()
  process.stdout.write(
    `${JSON.stringify({
      runtime: `Bun ${Bun.version}; Node ${process.versions.node}`,
      host: `${process.platform} ${process.arch}; ${navigator.hardwareConcurrency} CPUs exposed`,
      methodology:
        'five warmups then repeated local HTTP dispatches; each scenario is measured separately in listed order, and the receiver verifies Standard Webhooks and parses the full CloudEvent batch',
      results,
      receivers: Object.fromEntries(
        [...receivers].map(([name, receiver]) => [
          name,
          { requests: receiver.requests, events: receiver.events },
        ]),
      ),
      memory: {
        baseline: memoryBaseline,
        sampledPeakDelta: {
          rss: sampledPeak.rss - memoryBaseline.rss,
          heapUsed: sampledPeak.heapUsed - memoryBaseline.heapUsed,
          external: sampledPeak.external - memoryBaseline.external,
        },
        afterForcedGc: memoryAfterGc,
        afterForcedGcByScenario: postGcByScenario,
      },
      limits:
        'scenarios run in the listed order after five warmups each; loopback only; includes serialization, signing, HTTP, signature verification, parsing, and callbacks; sampled peaks are not exact peaks, and only the local Bun process is measured',
    })}\n`,
  )
} finally {
  await Promise.all(
    [...receivers.values()].map(
      (receiver) =>
        new Promise<void>((resolve, reject) =>
          receiver.server.close((error) => (error ? reject(error) : resolve())),
        ),
    ),
  )
}
