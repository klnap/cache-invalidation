# `@klnap/cache-invalidation`

Framework-independent, event-driven cache invalidation for distributed applications, with optional Payload CMS and Next.js integrations.

**Producer → Dispatcher → Consumer.** Producer describes a change; dispatcher delivers a CloudEvent; consumer chooses local cache resources to invalidate. The package does not store cache entries or persist delivery.

## Features

- Framework-independent core and CloudEvents 1.0 contract.
- Signed HTTP delivery using Standard Webhooks.
- Optional Payload CMS producer and Next.js consumer.
- Typed cache tags and paths, with declarative invalidation rules.
- Custom producers, dispatchers and consumers.

## Installation

```sh
bun add @klnap/cache-invalidation
# or
npm install @klnap/cache-invalidation
```

Payload and Next.js are optional peer dependencies.

## Choose an integration

### Payload CMS → HTTP → Next.js

The Payload adapter emits CloudEvents with its own Resource Change V1 data contract; this is not a native Payload event format. It tracks resources whose public representations are readable anonymously. Resources not readable anonymously are not tracked; do not broaden access solely for invalidation.

Generate a Standard Webhooks secret once and configure the same value on the producer target and receiver. Set the target URL to your receiver endpoint, for example `https://shop.example.com/api/invalidate`:

```sh
export CACHE_INVALIDATION_SECRET="whsec_$(openssl rand -base64 32 | tr -d '\n')"
export CACHE_INVALIDATION_URL="https://shop.example.com/api/invalidate"
```

`source` is the stable CloudEvents identity of the producer; `url` is where it sends the HTTP request.

Payload producer (`payload.config.ts`):

```ts
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { http } from '@klnap/cache-invalidation/dispatchers/http'

const plugins = [
  cacheInvalidation({
    source: 'https://cms.example.com',
    collections: { products: true },
    dispatcher: http({
      targets: {
        website: {
          url: process.env.CACHE_INVALIDATION_URL!,
          secret: process.env.CACHE_INVALIDATION_SECRET!,
        },
      },
    }),
  }),
]
```

Pass `plugins` to Payload's `buildConfig()`.

Next.js cache definition (`src/cache.ts`):

```ts
import 'server-only'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const { config, tags, paths } = defineCache({
  tags: { products: 'products', product: 'product:[id]' },
  paths: { productPage: ['/products/[slug]', 'page'] },
  rules: ({ tags, paths }) => ({
    'payload.collection.products': [tags.product],
    'catalog.product.path-change': { paths: [paths.productPage] },
    'catalog.product.full-change': {
      tags: [tags.products],
      paths: [paths.productPage],
    },
  }),
})
```

Rules support a tag-only array, an explicit paths-only object, or an object with both `tags` and `paths`. In declarative rules, use the helper reference directly; a static route-pattern tuple keeps its `page` or `layout` scope this way. Call a helper inside a programmable rule when you need to render a concrete value.

Authenticated Route Handler (`app/api/invalidate/route.ts`):

```ts
import { config } from '@/cache'

import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'

export const POST = createCacheInvalidationHandler({
  config,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cms.example.com'],
})
```

The two custom event names above illustrate the paths-only and mixed forms; their static references need no event-data schema. The Payload producer emits `payload.collection.products`, which uses the parameterized tag-only shorthand. Attach its generated tag to the cached data (`'use cache'` requires Cache Components):

```ts
import { cacheTag } from 'next/cache'
import { tags } from '@/cache'

export async function getProduct(id: string) {
  'use cache'
  cacheTag(tags.product({ id }))
  return loadProduct(id) // application-owned read
}
```

Enable `cacheComponents: true` in `next.config.ts` for Cache Components. Next.js 16 recommends explicitly selecting `partialPrefetching: true` or `false`; this is framework configuration, not a package requirement. Verify by loading a product, publishing an edit, then requesting it again. Automatic delivery is asynchronous and best effort: an immediate read may be stale, and webhook acceptance does not prove regeneration. For explicit post-commit delivery, see [Payload transaction timing](docs/payload.md#transaction-timing); advanced rules are in the [Next.js guide](docs/next.md).

### Framework-independent producer → HTTP → consumer

Neither framework is required. Configure the producer once; `emit()` describes a domain change:

```ts
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { http } from '@klnap/cache-invalidation/dispatchers/http'

export const producer = createCacheInvalidationProducer({
  source: 'https://catalog.example.com',
  dispatcher: http({
    targets: {
      website: {
        url: process.env.CACHE_INVALIDATION_URL!,
        secret: process.env.CACHE_INVALIDATION_SECRET!,
      },
    },
  }),
})

const outcome = await producer.emit({
  type: 'catalog.product.updated',
  data: { id: '42' },
})
```

`createWebhookHandler()` returns `(request: Request) => Promise<Response>`. Mount it in your runtime; routing and cache operations are application-owned:

```ts
import { createWebhookHandler } from '@klnap/cache-invalidation/consumers/http'

export const handler = createWebhookHandler({
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://catalog.example.com'],
  async onEvents(events) {
    await invalidateApplicationCache(events) // application-owned
  },
})
```

Without a schema, event data is `unknown`; a matching Standard Schema V1 validator provides validated, inferred data. Event identity is `(source, id)`. Persistent idempotency and retry-safe effects are application-owned.

## Public API

| Task | Import | Main exports |
| --- | --- | --- |
| Create events and implement transports | `@klnap/cache-invalidation` | `createCacheInvalidationProducer`, `CloudEvent`, `Dispatcher`, `DispatchOutcome` |
| Produce Payload changes | `@klnap/cache-invalidation/producers/payload` | `cacheInvalidation`, `deferCacheInvalidationUntilCommit` |
| Deliver over HTTP | `@klnap/cache-invalidation/dispatchers/http` | `http`, `HttpDispatcherConfig`, `TargetConfig` |
| Receive generic webhooks | `@klnap/cache-invalidation/consumers/http` | `createWebhookHandler` |
| Plan and execute Next.js invalidation | `@klnap/cache-invalidation/consumers/next` | `defineCache`, `createCacheInvalidationHandler` |

See the [Payload](docs/payload.md) and [Next.js](docs/next.md) guides for integration details.

## HTTP delivery

`http({ targets })` routes events to named targets. Exact `source` and `type` filters combine with AND. Retries preserve CloudEvent `(source, id)` and delivery identity, refreshing signature timestamps. The attempt timeout is capped at 15 seconds, but the 5-second overall deadline takes precedence and can abort it sooner. HTTP 408, 429 and 5xx responses are retried; valid `Retry-After` values are honored within the deadline. Other 4xx responses and redirects are terminal. Defaults are 100 events and 256 KiB per request. Outcomes distinguish `accepted`, `skipped`, `partial`, `rejected`, `failed` and `unknown`. A 2xx confirms transport acceptance only; `skipped` means no delivery was attempted, and timeouts may be unknown if the receiver already acted.

## Security and reliability

HTTP verifies Standard Webhooks HMAC signatures. Keep the `whsec_` key server-side and use HTTPS in production. Source allowlists do not independently authenticate senders. Timestamp validation bounds replay age, not replay within its window. Persistent idempotency is application-owned; delivery is neither durable nor exactly once.

Payload snapshots use anonymous access control, not privileged hook documents. Ordinary hooks run before commit, so automatic delivery can race with a cache refill. Use explicit deferral when the application owns the transaction. Next.js uses native cache semantics; a webhook response does not guarantee regeneration, browser refresh, CDN invalidation or multi-instance coordination. See the [security policy](SECURITY.md).

## Compatibility

| Component | Supported range |
| --- | --- |
| Node.js | <code>^22.23.5 &vert;&vert; ^24.22.3 &vert;&vert; >=26.13.1</code> |
| Payload producer | `>=3.94.1 <4` (optional peer) |
| Next.js consumer | `>=16.4.5 <17` (optional peer) |

The framework-independent core, HTTP dispatcher and generic consumer require neither framework. See [performance measurements](docs/performance.md) and the [migration guide](MIGRATING.md).
