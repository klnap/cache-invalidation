import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'

const base = `http://127.0.0.1:${process.argv[2]}`
const request = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5_000) })
const get = async (key) => (await request(`${base}/api/data?key=${key}`)).json()
const report = async () => (await request(`${base}/reports/report`)).text()
const nextServerPid = Number(process.argv[3])
const readNextServerMemory = async () => {
  if (!Number.isInteger(nextServerPid) || nextServerPid < 1) return null
  try {
    const status = await readFile(`/proc/${nextServerPid}/status`, 'utf8')
    const residentKb = Number(status.match(/^VmRSS:\s+(\d+)\s+kB$/mu)?.[1])
    const highWaterKb = Number(status.match(/^VmHWM:\s+(\d+)\s+kB$/mu)?.[1])
    return {
      residentBytes: Number.isFinite(residentKb) ? residentKb * 1024 : null,
      highWaterBytes: Number.isFinite(highWaterKb) ? highWaterKb * 1024 : null,
    }
  } catch {
    return null
  }
}
const secret = `whsec_${Buffer.from('smoke-secret').toString('base64')}`
let deliverySequence = 0
const signedRequest = (key, previousKey = null) => {
  const deliveryKey = `${key}-${++deliverySequence}`
  const body = JSON.stringify({
    specversion: '1.0',
    id: `rev_${deliveryKey}`,
    source: 'https://cms.example/revalidation',
    type: 'payload.collection.pages',
    datacontenttype: 'application/json',
    data: {
      operation: 'update',
      before: previousKey === null ? null : { slug: previousKey },
      after: { slug: key },
    },
  })
  const id = `wh_${deliveryKey}`
  const timestamp = new Date()
  return {
    url: `${base}/api/revalidate`,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/cloudevents+json',
        'webhook-id': id,
        'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
        'webhook-signature': new Webhook(secret).sign(id, timestamp, body),
      },
      body,
    },
  }
}
const send = (key, previousKey = null) => {
  const signed = signedRequest(key, previousKey)
  return request(signed.url, signed.init)
}

assert.deepEqual(await get('target'), { value: 'old-target' })
assert.deepEqual(await get('other'), { value: 'old-other' })
assert.deepEqual(await get('stale'), { value: 'old-stale' })
assert.match(await report(), /old-other/)

assert.equal((await request(`${base}/api/mutate`, { method: 'POST' })).status, 200)
assert.deepEqual(await get('target'), { value: 'old-target' })
assert.match(await report(), /old-other/)

const denied = await request(`${base}/api/revalidate`, {
  method: 'POST',
  headers: { 'content-type': 'application/cloudevents+json' },
  body: '{}',
})
assert.equal(denied.status, 401)
assert.deepEqual(await get('target'), { value: 'old-target' })

const oversizedStatus = await new Promise((resolve, reject) => {
  let responseReceived = false
  const request = httpRequest(
    new URL('/api/revalidate', base),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/cloudevents+json',
        'transfer-encoding': 'chunked',
      },
    },
    (response) => {
      responseReceived = true
      clearTimeout(timeout)
      response.resume()
      request.destroy()
      resolve(response.statusCode)
    },
  )
  const timeout = setTimeout(() => {
    request.destroy()
    reject(new Error('oversized chunked request did not receive a response promptly'))
  }, 3_000)
  request.on('error', (error) => {
    if (!responseReceived) {
      clearTimeout(timeout)
      reject(error)
    }
  })
  request.write('x'.repeat(1025))
})
assert.equal(oversizedStatus, 413)

assert.equal((await send('target')).status, 200)
assert.deepEqual(await get('target'), { value: 'new-target' })
assert.deepEqual(await get('other'), { value: 'old-other' })
assert.match(await report(), /old-other/)

assert.equal((await send('report')).status, 200)
assert.match(await report(), /new-other/)
assert.deepEqual(await get('other'), { value: 'old-other' })

assert.equal((await send('stale')).status, 200)
let staleValue = (await get('stale')).value
for (let attempt = 0; attempt < 20 && staleValue !== 'new-stale'; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 50))
  staleValue = (await get('stale')).value
}
assert.equal(staleValue, 'new-stale')

assert.equal((await request(`${base}/api/mutate`, { method: 'POST' })).status, 200)
assert.deepEqual(await get('target'), { value: 'new-target' })
const partial = await send('partial')
assert.equal(partial.status, 500)
assert.deepEqual(await get('target'), { value: 'new-target' })
assert.doesNotMatch(await partial.text(), /private index failure/)

// Custom ingress modes through the installed Next.js handler: forged requests must leave the
// cache untouched, authentic ones must make it fresh. The file holds 'partial-target' while the
// cache still serves 'new-target'.
assert.deepEqual(await get('target'), { value: 'new-target' })
const adapterBody = JSON.stringify({ page: 'target', delivery: 'adapter-1' })
const adapterRequest = (signature) =>
  request(`${base}/api/revalidate-adapter`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body: adapterBody,
  })
assert.equal((await adapterRequest('00'.repeat(32))).status, 401)
assert.deepEqual(await get('target'), { value: 'new-target' })
assert.equal(
  (await adapterRequest(createHmac('sha256', 'adapter-secret').update(adapterBody).digest('hex')))
    .status,
  200,
)
assert.deepEqual(await get('target'), { value: 'partial-target' })

assert.equal((await request(`${base}/api/mutate`, { method: 'POST' })).status, 200)
assert.deepEqual(await get('target'), { value: 'partial-target' })
const decodeSecret = `whsec_${Buffer.from('decode-secret').toString('base64')}`
const decodeBody = JSON.stringify({ page: 'target' })
const decodeRequest = (signingSecret) => {
  const id = `wh_decode_${++deliverySequence}`
  const timestamp = new Date()
  return request(`${base}/api/revalidate-decode`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(signingSecret).sign(id, timestamp, decodeBody),
    },
    body: decodeBody,
  })
}
assert.equal((await decodeRequest(secret)).status, 401)
assert.deepEqual(await get('target'), { value: 'partial-target' })
assert.equal((await decodeRequest(decodeSecret)).status, 200)
assert.deepEqual(await get('target'), { value: 'new-target' })
// Restore the state the benchmark below expects (file: 'partial-target').
assert.equal((await request(`${base}/api/mutate`, { method: 'POST' })).status, 200)

// Measure a real matching Next.js rule, including signed HTTP delivery,
// revalidateTag execution, and the next cache regeneration. The file mutation
// is test-fixture work and is excluded from the measured interval.
await request(`${base}/api/mutate`, { method: 'POST' })
await request(`${base}/api/mutate`, { method: 'POST' })
const nextSamples = []
const handlerSamples = []
const regenerationSamples = []
const handlerCpuSamples = []
const memoryBaseline = process.memoryUsage()
let sampledRssPeak = memoryBaseline.rss
let sampledHeapPeak = memoryBaseline.heapUsed
let sampledExternalPeak = memoryBaseline.external
const nextServerMemoryBaseline = await readNextServerMemory()
let nextServerSampledRssPeak = nextServerMemoryBaseline?.residentBytes ?? null
let nextServerKernelHighWater = nextServerMemoryBaseline?.highWaterBytes ?? null
let expectedTarget = 'partial-target'
for (let iteration = 0; iteration < 35; iteration += 1) {
  await get('target')
  await get('stale')
  const mutation = await request(`${base}/api/mutate`, { method: 'POST' })
  assert.equal(mutation.status, 200)
  expectedTarget = expectedTarget === 'partial-target' ? 'new-target' : 'partial-target'
  const signed = signedRequest('target', 'stale')
  const started = performance.now()
  const response = await request(signed.url, signed.init)
  assert.equal(response.status, 200)
  const handlerCpuUs = Number(response.headers.get('x-fixture-handler-cpu-us'))
  assert.ok(Number.isFinite(handlerCpuUs) && handlerCpuUs >= 0, 'Next handler returned CPU timing')
  const handlerMs = performance.now() - started
  const regenerationStarted = performance.now()
  const target = await get('target')
  const stale = await get('stale')
  assert.deepEqual(target, { value: expectedTarget })
  assert.deepEqual(stale, { value: 'new-stale' })
  const regenerationMs = performance.now() - regenerationStarted
  if (iteration >= 5) {
    handlerSamples.push(handlerMs)
    regenerationSamples.push(regenerationMs)
    nextSamples.push(performance.now() - started)
    handlerCpuSamples.push(handlerCpuUs / 1000)
  }
  const memory = process.memoryUsage()
  sampledRssPeak = Math.max(sampledRssPeak, memory.rss)
  sampledHeapPeak = Math.max(sampledHeapPeak, memory.heapUsed)
  sampledExternalPeak = Math.max(sampledExternalPeak, memory.external)
  const nextServerMemory = await readNextServerMemory()
  if (nextServerMemory?.residentBytes !== null && nextServerMemory?.residentBytes !== undefined) {
    nextServerSampledRssPeak = Math.max(
      nextServerSampledRssPeak ?? 0,
      nextServerMemory.residentBytes,
    )
  }
  if (nextServerMemory?.highWaterBytes !== null && nextServerMemory?.highWaterBytes !== undefined) {
    nextServerKernelHighWater = Math.max(
      nextServerKernelHighWater ?? 0,
      nextServerMemory.highWaterBytes,
    )
  }
}
const nextSorted = [...nextSamples].sort((a, b) => a - b)
const nextMedian = nextSorted[Math.floor(nextSorted.length / 2)]
const nextP95 = nextSorted[Math.ceil(nextSorted.length * 0.95) - 1]
const summarizeNextSamples = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
    p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
  }
}
console.log(
  JSON.stringify({
    benchmark: 'next-production-matching-before-after-tag-invalidation-and-regeneration',
    warmups: 5,
    sampleCount: nextSamples.length,
    medianMs: Number(nextMedian.toFixed(2)),
    p95Ms: Number(nextP95.toFixed(2)),
    handlerResponse: summarizeNextSamples(handlerSamples),
    handlerCpuMs: summarizeNextSamples(handlerCpuSamples),
    cacheReadAndRegeneration: summarizeNextSamples(regenerationSamples),
    cyclesPerSecond: Number((1000 / nextMedian).toFixed(2)),
    requestsPerCycle: 3,
    signedWebhookRequests: nextSamples.length,
    dataRequests: nextSamples.length * 2,
    sampledPeakDeltaBytes: {
      rss: sampledRssPeak - memoryBaseline.rss,
      heapUsed: sampledHeapPeak - memoryBaseline.heapUsed,
      external: sampledExternalPeak - memoryBaseline.external,
    },
    nextServerRss: {
      baselineBytes: nextServerMemoryBaseline?.residentBytes ?? null,
      sampledPeakBytes: nextServerSampledRssPeak,
      kernelHighWaterBytes: nextServerKernelHighWater,
      limitation: 'Linux /proc sampling of the Next.js server process; not heap usage',
    },
    limitation:
      'loopback production Next.js fixture; includes receiver HTTP, signature generation/verification, matching rule planning, native tag invalidation, and two subsequent cache reads; excludes Payload and PostgreSQL',
  }),
)

console.log('Next production cache smoke passed')
