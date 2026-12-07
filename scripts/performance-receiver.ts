// Receiver throughput for one source tree. Run it against two checkouts, alternating, to compare
// versions: `bun run scripts/performance-receiver.ts <path-to-checkout> [profile] [destination]`.
// Profiles: small (default), unicode, numeric, nested, large. Destinations: callback (default),
// consumer.
import { Webhook } from 'standardwebhooks'

const tree = process.argv[2]!
const profile = process.argv[3] ?? 'small'
const destination = process.argv[4] ?? 'callback'
const mod = await import(`${tree}/src/webhooks/index.ts`).catch(
  () => import(`${tree}/src/consumers/http/index.ts`),
)
const type = 'payload.collection.articles'
const nest = (levels: number, leaf: unknown): unknown => {
  let value = leaf
  for (let i = 0; i < levels; i += 1) value = { a: [value] }
  return value
}
const rows = (count: number, row: (i: number) => unknown): unknown[] =>
  Array.from({ length: count }, (_, i) => row(i))
const datas: Record<string, unknown> = {
  small: { operation: 'update', before: { id: 1, slug: 'a' }, after: { id: 1, slug: 'b' } },
  unicode: { title: 'Zażółć gęślą jaźń 日本語 😀', tags: rows(8, (i) => `tag-é-${i}-日本`) },
  // Every number has an exponent, so the receiver runs its finite-number check.
  numeric: { values: rows(40, (i) => i * 1.5e3), small: rows(40, (i) => i * 1e-3) },
  // 30 container pairs: well inside the depth limit, so only the nesting scan is exercised.
  nested: nest(30, 'leaf'),
  large: { items: rows(2600, (i) => ({ id: `p${i}`, n: i, tags: ['a', 'b'], ok: true })) },
}
const body = JSON.stringify({
  specversion: '1.0',
  id: 'e1',
  source: 'urn:b',
  type,
  data: datas[profile],
})
const secret = `whsec_${Buffer.from('bench').toString('base64')}`
const ts = new Date()
const sig = new Webhook(secret).sign('m1', ts, body)
const headers = {
  'content-type': 'application/cloudevents+json',
  'webhook-id': 'm1',
  'webhook-timestamp': String(Math.floor(ts.getTime() / 1000)),
  'webhook-signature': sig,
}
let seen = 0
const sink = () => {
  seen += 1
}
let handler: (request: Request) => Promise<Response>
if (destination === 'consumer') {
  const { createCacheConsumer } = await import(`${tree}/src/consumers/index.ts`)
  const open = {
    '~standard': { version: 1, vendor: 'bench', validate: (value: unknown) => ({ value }) },
  }
  handler = mod.createWebhookHandler({
    secret,
    consumer: createCacheConsumer({
      schemas: { [type]: open },
      rules: { [type]: () => [{ layer: 'sink', value: 'x' }] },
      execute: { sink },
    }),
  })
} else {
  handler = mod.createWebhookHandler({ secret, onEvents: sink })
}
const make = () => new Request('https://x.test/h', { method: 'POST', headers, body })
const N = Math.max(50, Math.min(4000, Math.floor(8_000_000 / body.length)))
for (let i = 0; i < Math.min(500, N); i += 1) await handler(make())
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
  profile,
  destination,
  `${body.length}B`,
  'median us/op',
  samples[7]!.toFixed(2),
  'min',
  samples[0]!.toFixed(2),
  'seen',
  seen,
)
