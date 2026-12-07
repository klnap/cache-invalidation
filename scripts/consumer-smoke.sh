#!/usr/bin/env bash
# Installs the packed tarball and tests Payload plus a Next.js production cache.
# Usage: scripts/consumer-smoke.sh [path-to-tarball]
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pack_work=''
if [[ -n "${1:-}" ]]; then
  tarball="$(realpath "$1")"
else
  pack_work="$(mktemp -d "${TMPDIR:-/tmp}/cache-invalidation-pack.XXXXXX")"
  (cd "$repo_root" && npm pack --pack-destination "$pack_work" --silent >/dev/null)
  tarball="$pack_work/$(node -p "require('$repo_root/package.json').name.replace('@','').replace('/','-')")-$(node -p "require('$repo_root/package.json').version").tgz"
fi
next_version="${NEXT_VERSION:-$(node -e 'console.log(require(process.argv[1]).devDependencies.next)' "$repo_root/package.json")}"
payload_version="$(node -e 'console.log(require(process.argv[1]).devDependencies.payload)' "$repo_root/package.json")"
sqlite_version="$(node -e "console.log(require(process.argv[1]).devDependencies['@payloadcms/db-sqlite'])" "$repo_root/package.json")"
valibot_version="$(node -e "console.log(require(process.argv[1]).devDependencies.valibot)" "$repo_root/package.json")"
work="$(mktemp -d "${TMPDIR:-/tmp}/cache-invalidation-consumer.XXXXXX")"
next_pid=''
export NODE_ENV=test
cleanup() {
  if [[ -n "$next_pid" ]]; then
    kill "$next_pid" 2>/dev/null || true
    wait "$next_pid" 2>/dev/null || true
  fi
  rm -rf "$work"
  if [[ -n "$pack_work" ]]; then rm -rf "$pack_work"; fi
}
trap cleanup EXIT
cd "$work"
mkdir -p "$work/minimal"
cd "$work/minimal"
cat > package.json <<'JSON'
{ "name": "consumer-smoke-minimal", "private": true, "type": "module" }
JSON
npm install --no-audit --no-fund "$tarball" >/dev/null
cat > minimal-smoke.mjs <<'JS'
import assert from 'node:assert/strict'
import * as core from '@klnap/cache-invalidation'
import { createWebhookDispatcher, createWebhookHandler } from '@klnap/cache-invalidation/webhooks'
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { createCacheConsumer } from '@klnap/cache-invalidation/consumers'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'

assert.equal(typeof core, 'object')
assert.equal(typeof createWebhookDispatcher, 'function')
assert.equal(typeof core.resourceChangeV1DataSchema['~standard'].validate, 'function')
assert.equal(await import('next/cache.js').then(() => true, () => false), false)
assert.equal(await import('payload').then(() => true, () => false), false)
const secret = `whsec_${Buffer.from('installed-generic-consumer').toString('base64')}`
let observed = 0
const handler = createWebhookHandler({ secret, onEvents: (events) => { observed += events.length } })
const server = createServer(
  { headersTimeout: 10_000, requestTimeout: 20_000, maxHeaderSize: 16 * 1024 },
  (incoming, outgoing) => {
    const respond = (status, headers = {}) => {
      if (outgoing.destroyed) return
      if (outgoing.headersSent) return outgoing.destroy()
      outgoing.writeHead(status, headers).end()
    }
    outgoing.once('error', () => incoming.destroy())
    void (async () => {
      const url = new URL(incoming.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/events') return respond(404)
      if (incoming.method !== 'POST') return respond(405, { Allow: 'POST' })

    const headers = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
    }

      let response
      try {
        response = await handler(new Request(url, {
      method: incoming.method,
      headers,
          body: Readable.toWeb(incoming),
          duplex: 'half',
        }))
      } catch {
        return respond(500)
      }

      if (outgoing.destroyed) return
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()))
      if (!response.body) return outgoing.end()
      const body = Readable.fromWeb(response.body)
      outgoing.once('close', () => body.destroy())
      body.once('error', () => outgoing.destroy())
      body.pipe(outgoing)
    })().catch(() => respond(500))
    incoming.once('error', () => outgoing.destroy())
  },
)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const producer = createCacheInvalidationProducer({
  source: 'https://catalog.example.com',
  dispatcher: createWebhookDispatcher({ allowInsecure: true, retries: 0, targets: {
    generic: { url: `http://127.0.0.1:${address.port}/events`, secret },
  } }),
})
const outcome = await producer.emit({ type: 'catalog.product.updated', data: { productId: '42' } })
assert.equal(outcome.status, 'accepted')
assert.equal(observed, 1)
await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
const invalidated = []
const consumer = createCacheConsumer({
  schemas: { 'catalog.product.updated': core.resourceChangeV1DataSchema },
  rules: { 'catalog.product.updated': ({ data }) => [{ layer: 'store', value: data.after.id }] },
  execute: { store: ({ value }) => { invalidated.push(value) } },
})
const consumed = await consumer.consume([
  { specversion: '1.0', id: 'direct-1', source: 'https://catalog.example.com', type: 'catalog.product.updated',
    data: { operation: 'update', before: null, after: { id: '7' } } },
])
assert.equal(consumed.status, 'ok')
assert.deepEqual(invalidated, ['7'])
// Ingress invariants on the installed artifact: finite numbers, key and string byte accounting.
const open = { '~standard': { version: 1, vendor: 'smoke', validate: (value) => ({ value }) } }
let effects = 0
const strict = (maxNormalizedBytes) => createCacheConsumer({
  schemas: { 't.x': open },
  rules: { 't.x': () => [{ layer: 'e', value: 'x' }] },
  execute: { e: () => { effects += 1 } },
  maxNormalizedBytes,
})
const envelope = { specversion: '1.0', id: 'i', source: 'urn:s', type: 't.x' }
// 14 + 3 + 11 + 7 for the envelope, 4 for the "data" key, 1 + 5 for { k: '\uD800é' }.
const lone = { ...envelope, data: { k: '\uD800é' } }
await strict(45).consume([lone])
assert.equal(effects, 1)
await assert.rejects(strict(44).consume([lone]))
await assert.rejects(strict(1000).consume([{ ...envelope, data: { n: Infinity } }]))
const { Webhook } = await import('standardwebhooks')
const ingressSecret = `whsec_${Buffer.from('installed-ingress').toString('base64')}`
const overflow = JSON.stringify(envelope).replace('}', ',"data":{"n":1e400}}')
const stamp = new Date()
const ingress = await createWebhookHandler({ secret: ingressSecret, consumer: strict(1000) })(
  new Request('http://localhost/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/cloudevents+json',
      'webhook-id': 'm1',
      'webhook-timestamp': String(Math.floor(stamp.getTime() / 1000)),
      'webhook-signature': new Webhook(ingressSecret).sign('m1', stamp, overflow),
    },
    body: overflow,
  }),
)
assert.equal(ingress.status, 400)
assert.equal(effects, 1)
// Combined boundary: equivalent number spellings must not change the accepted nesting depth.
const sendNative = (data) => {
  const raw = JSON.stringify(envelope).replace('}', `,"data":${data}}`)
  const at = new Date()
  return createWebhookHandler({ secret: ingressSecret, consumer: strict(1000) })(
    new Request('http://localhost/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/cloudevents+json',
        'webhook-id': 'm2',
        'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
        'webhook-signature': new Webhook(ingressSecret).sign('m2', at, raw),
      },
      body: raw,
    }),
  )
}
const wrapped = (levels, token) => '['.repeat(levels) + token + ']'.repeat(levels)
for (const token of ['1', '1e0', '-1E+0']) {
  const before = effects
  assert.equal((await sendNative(wrapped(64, token))).status, 200, `64 levels, ${token}`)
  assert.equal(effects, before + 1)
  assert.equal((await sendNative(wrapped(65, token))).status, 400, `65 levels, ${token}`)
  assert.equal(effects, before + 1)
}
console.log('optional peer isolation, installed generic HTTP flow and framework-free consumer OK')
JS
node minimal-smoke.mjs
cat > consumer.mts <<'TS'
import type { CloudEvent, Dispatcher } from '@klnap/cache-invalidation'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'

const event: CloudEvent = {
  specversion: '1.0',
  id: 'minimal',
  source: 'https://example.test',
  type: 'com.example.changed.v1',
  data: {},
}
const dispatcher: Dispatcher = createWebhookDispatcher({
  targets: { website: { url: 'https://example.test/revalidate', secret: 'whsec_c2VjcmV0' } },
})
void event
void dispatcher
TS
cat > consumer-tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": []
  },
  "include": ["consumer.mts"]
}
JSON
"$repo_root/node_modules/.bin/tsc" --project consumer-tsconfig.json
mkdir -p "$work/payload-only"
cd "$work/payload-only"
cat > package.json <<'JSON'
{ "name": "consumer-smoke-payload-only", "private": true, "type": "module" }
JSON
npm install --no-audit --no-fund "$tarball" "payload@$payload_version" >/dev/null
cat > payload-only.mts <<'TS'
import type { Dispatcher } from '@klnap/cache-invalidation'
import {
  cacheInvalidation,
  deferCacheInvalidationUntilCommit,
} from '@klnap/cache-invalidation/producers/payload'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import type { Plugin } from 'payload'

const dispatcher: Dispatcher = createWebhookDispatcher({
  targets: { website: { url: 'https://example.test/revalidate', secret: 'whsec_c2VjcmV0' } },
})
const plugin: Plugin = cacheInvalidation({ source: 'https://cms.example/events', dispatcher })
const pending = deferCacheInvalidationUntilCommit({})
pending.discard()
void plugin
TS
cat > payload-only.mjs <<'JS'
import assert from 'node:assert/strict'
import {
  cacheInvalidation,
  deferCacheInvalidationUntilCommit,
} from '@klnap/cache-invalidation/producers/payload'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'

const plugin = cacheInvalidation({
  source: 'https://cms.example/events',
  dispatcher: createWebhookDispatcher({
    targets: { website: { url: 'https://example.test/revalidate', secret: 'whsec_c2VjcmV0' } },
  }),
})
assert.equal(typeof plugin, 'function')
assert.equal((await deferCacheInvalidationUntilCommit({}).flush()).status, 'accepted')
assert.equal(await import('next/cache.js').then(() => true, () => false), false)
console.log('Payload-only isolation OK')
JS
cat > payload-only-tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": []
  },
  "include": ["payload-only.mts"]
}
JSON
"$repo_root/node_modules/.bin/tsc" --project payload-only-tsconfig.json
node payload-only.mjs
mkdir -p "$work/next-only"
cd "$work/next-only"
cat > package.json <<'JSON'
{ "name": "consumer-smoke-next-only", "private": true, "type": "module" }
JSON
npm install --no-audit --no-fund \
  "$tarball" "next@$next_version" react@19.3.1 react-dom@19.3.1 >/dev/null
cat > next-only.mts <<'TS'
import {
  createCacheInvalidationHandler,
  defineCache,
  type CacheProfile,
} from '@klnap/cache-invalidation/consumers/next'
import type { NextConfig } from 'next'

const cacheProfile: CacheProfile = { expire: 0 }
const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
}
const cache = defineCache({
  tags: { pages: 'pages' },
  rules: ({ tags }) => ({ 'payload.collection.pages': [tags.pages] }),
})
const handler = createCacheInvalidationHandler({
  cache,
  secret: 'whsec_c2VjcmV0',
})
void cacheProfile
void nextConfig
void handler
TS
cat > next-only.mjs <<'JS'
import assert from 'node:assert/strict'
import {
  createCacheInvalidationHandler,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'

const cache = defineCache({
  tags: { pages: 'pages' },
  rules: ({ tags }) => ({ 'payload.collection.pages': [tags.pages] }),
})
const handler = createCacheInvalidationHandler({
  cache,
  secret: 'whsec_c2VjcmV0',
})
assert.equal(typeof handler, 'function')
assert.equal(await import('payload').then(() => true, () => false), false)
console.log('Next-only isolation OK')
JS
cat > next-only-tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": []
  },
  "include": ["next-only.mts"]
}
JSON
"$repo_root/node_modules/.bin/tsc" --project next-only-tsconfig.json
node next-only.mjs
cd "$work"
cat > package.json <<'JSON'
{ "name": "consumer-smoke", "private": true, "type": "module" }
JSON
npm install --no-audit --no-fund \
  "$tarball" "payload@$payload_version" "@payloadcms/db-sqlite@$sqlite_version" "next@$next_version" "valibot@$valibot_version" \
  react@19.3.1 react-dom@19.3.1 graphql@16.15.0 >/dev/null
cp "$repo_root/tests/fixtures/consumer/consumer.mts" "$work/consumer.mts"
cp "$repo_root/tests/fixtures/consumer/next-cache.mts" "$work/next-cache.mts"
cp "$repo_root/tests/fixtures/consumer/next-handler.mts" "$work/next-handler.mts"
cp "$repo_root/tests/fixtures/consumer/runtime.mjs" "$work/runtime.mjs"
cat > "$work/consumer-tsconfig.json" <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": []
  },
  "include": ["consumer.mts", "next-cache.mts", "next-handler.mts"]
}
JSON
"$repo_root/node_modules/.bin/tsc" --project "$work/consumer-tsconfig.json"
node "$work/runtime.mjs"
cat > smoke.mjs <<'JS'
import assert from 'node:assert/strict'
import {
  createCacheInvalidationHandler,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload } from 'payload'

assert.equal(typeof defineCache, 'function')
assert.equal(typeof createWebhookDispatcher, 'function')
assert.equal(typeof resourceChangeV1DataSchema['~standard'].validate, 'function')

const secret = `whsec_${Buffer.from('smoke-secret').toString('base64')}`
const cache = defineCache({
  tags: { page: '[locale]:page:[slug]' },
  paths: { page: '/[locale]/[slug]' },
  rules: ({ tags, paths }) => ({
    'payload.collection.articles': {
      tags: [tags.page],
      paths: [paths.page],
    },
  }),
})
const { tags } = cache
const POST = createCacheInvalidationHandler({ cache, secret })
assert.equal(typeof POST, 'function')
assert.equal(tags.page({ locale: 'en', slug: 'about' }), 'en:page:about')
assert.throws(() => tags.page({ locale: 'en' }), /missing param\(s\): slug/)

const dispatches = []
const dispatcher = {
  async dispatch(input) {
    dispatches.push(input)
    return { status: 'accepted', results: [] }
  },
}
const config = await buildConfig({
  secret: 's',
  plugins: [cacheInvalidation({ source: 'https://cms.example/revalidation', dispatcher })],
  db: sqliteAdapter({
    client: { url: `file:${process.cwd()}/smoke.db` },
    push: true,
  }),
  typescript: { autoGenerate: false },
  collections: [
    {
      slug: 'articles',
      custom: { cacheInvalidation: {} },
      access: { read: () => true },
      fields: [{ name: 'slug', type: 'text', required: true }],
    },
  ],
})
const payload = await getPayload({ config, key: process.cwd() })
await payload.create({ collection: 'articles', data: { slug: 'hello' } })
for (let i = 0; i < 100 && dispatches.length === 0; i++) await new Promise((r) => setTimeout(r, 50))
assert.ok(dispatches.length > 0, 'producer dispatched an event')
await payload.destroy()
console.log('consumer smoke OK')
JS
node smoke.mjs

# Build and exercise the installed package inside a real Next.js production runtime.
cp -R "$repo_root/tests/fixtures/next-production/." "$work/"
printf '{"target":"old-target","other":"old-other","stale":"old-stale"}' > "$work/data.json"
export NODE_ENV=production
export DATA_FILE="$work/data.json"
if ! ./node_modules/.bin/next build --webpack >"$work/next-build.log" 2>&1; then
  cat "$work/next-build.log"
  exit 1
fi
port="$(node --input-type=module -e "
  import { createServer } from 'node:net'
  const server = createServer()
  server.listen(0, '127.0.0.1', () => {
    console.log(server.address().port)
    server.close()
  })
")"
./node_modules/.bin/next start --hostname 127.0.0.1 -p "$port" >"$work/next-start.log" 2>&1 &
next_pid=$!
ready=false
for ((attempt = 0; attempt < 100; attempt += 1)); do
  if node --input-type=module -e "
    fetch('http://127.0.0.1:$port/api/data?key=target', {
      signal: AbortSignal.timeout(1000),
    })
      .then((response) => process.exit(response.ok ? 0 : 1))
      .catch(() => process.exit(1))
  " >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 0.1
done
if [[ "$ready" != true ]]; then
  cat "$work/next-start.log"
  exit 1
fi
node "$repo_root/tests/fixtures/next-production/verify.mjs" "$port" "$next_pid"
