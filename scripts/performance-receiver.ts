// Receiver throughput for one source tree. Run it against two checkouts, alternating, to compare
// versions: `bun run scripts/performance-receiver.ts <path-to-checkout>`.
import { Webhook } from 'standardwebhooks'

const tree = process.argv[2]!
const mod = await import(`${tree}/src/webhooks/index.ts`).catch(
  () => import(`${tree}/src/consumers/http/index.ts`),
)
const secret = `whsec_${Buffer.from('bench').toString('base64')}`
const body = JSON.stringify({
  specversion: '1.0',
  id: 'e1',
  source: 'urn:b',
  type: 'payload.collection.articles',
  data: { operation: 'update', before: { id: 1, slug: 'a' }, after: { id: 1, slug: 'b' } },
})
const ts = new Date()
const sig = new Webhook(secret).sign('m1', ts, body)
const headers = {
  'content-type': 'application/cloudevents+json',
  'webhook-id': 'm1',
  'webhook-timestamp': String(Math.floor(ts.getTime() / 1000)),
  'webhook-signature': sig,
}
let seen = 0
const handler = mod.createWebhookHandler({
  secret,
  onEvents: () => {
    seen += 1
  },
})
const make = () => new Request('https://x.test/h', { method: 'POST', headers, body })
const N = 4000
for (let i = 0; i < 500; i += 1) await handler(make())
const samples: number[] = []
for (let round = 0; round < 15; round += 1) {
  const reqs = Array.from({ length: N }, make)
  const t = performance.now()
  for (const r of reqs) await handler(r)
  samples.push(((performance.now() - t) * 1000) / N)
}
samples.sort((a, b) => a - b)
console.log(
  tree.split('/').pop()!.slice(0, 8),
  'median us/op',
  samples[7]!.toFixed(2),
  'min',
  samples[0]!.toFixed(2),
  'seen',
  seen,
)
