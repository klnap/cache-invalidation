# `@klnap/cache-invalidation`

Event-driven cache invalidation for independent applications. A producer describes a domain change as a CloudEvent, a dispatcher delivers it, and each consumer decides which of its own cache resources to invalidate. The core is framework-independent; Payload CMS, HTTP delivery and Next.js are optional integrations.

This package provides an interoperable event contract, signed HTTP delivery and an authenticated receiver. It is not a cache server, event broker, durable queue or workflow engine.

## Install

```sh
npm install @klnap/cache-invalidation
```

Install `payload` or `next` only in applications using those adapters. The package root and generic HTTP consumer do not load either framework.

## Choose an integration

### A. Payload CMS → HTTP → Next.js

This path uses the built-in Payload Resource Change V1 events. The Next.js consumer validates those events itself; a custom schema library is not needed.

Generate a Standard Webhooks secret once and configure the same value in the Payload producer and Next.js receiver:

```sh
export CACHE_INVALIDATION_SECRET="whsec_$(openssl rand -base64 32 | tr -d '\n')"
```

Payload producer (`payload.config.ts`):

```ts
import { buildConfig } from 'payload'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { http } from '@klnap/cache-invalidation/dispatchers/http'

export default buildConfig({
  plugins: [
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
  ],
})
```

Next.js cache definition (`src/cache.ts`):

```ts
import 'server-only'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const cache = defineCache({
  tags: {
    product: 'product:[id]',
  },
  rules: ({ tags }) => ({
    'payload.collection.products': [tags.product],
  }),
})
```

Route Handler (`app/api/invalidate/route.ts`):

```ts
import { cache } from '@/cache'

export const POST = cache.handler({
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cms.example.com'],
})
```

Tag the cached product using the same helper:

```ts
import { cacheTag } from 'next/cache'
import { cache } from '@/cache'

export async function getProduct(id: string) {
  'use cache'
  cacheTag(cache.tags.product({ id }))
  return loadProduct(id) // application-owned database read
}
```

For `use cache` and `cacheTag()`, enable Cache Components in `next.config.ts`:

```ts
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
}
export default nextConfig
```

Verify the first invalidation by loading a product once to populate the cache, editing and publishing it in Payload, then loading it again. Payload schedules automatic delivery asynchronously as best effort, and its ordinary hooks run before commit: an immediate read after save may still observe the old value, and delivery can race with a cache refill. A successful Route Handler response means the event was accepted by that handler; it does not prove a later request has regenerated every cache. For an application-owned transaction, use the explicit post-commit workflow in [Payload integration](docs/payload.md#transaction-timing). See [Next.js integration](docs/next.md) for profiles, paths and advanced rules.

### B. Framework-independent producer → HTTP → application-owned consumer

Neither Payload nor Next.js is required. Configure the producer and dispatcher once; `emit()` describes one domain change:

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
        filter: { type: 'catalog.product.updated' },
      },
    },
  }),
})

const outcome = await producer.emit({
  type: 'catalog.product.updated',
  data: { id: '42' },
})
```

`createWebhookHandler()` returns `(request: Request) => Promise<Response>`. Mount it in a runtime that accepts Fetch-standard request and response objects. This example uses Bun as the host; Bun is not required by the package or by the handler:

```ts
import { createWebhookHandler } from '@klnap/cache-invalidation/consumers/http'

const webhook = createWebhookHandler({
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://catalog.example.com'],
  async onEvents(events) {
    // Application-owned function. Without a local schema, event data is `unknown`.
    await invalidateApplicationCache(events)
  },
})
```

```ts
Bun.serve({
  port: 8080,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname !== '/events') return new Response('Not found', { status: 404 })
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } })
    }
    try {
      return await webhook(request)
    } catch {
      return new Response('Internal server error', { status: 500 })
    }
  },
})
```

`invalidateApplicationCache` is application-owned. This minimal callback does not implement durable deduplication. HTTP retries reuse `(source, id)`; if repeated application effects are unsafe, persist a validated event or derived job under a unique `(source, id)` key and coordinate that record with the effect according to the application's storage guarantees. The library does not provide persistent idempotency storage. With `schemas` omitted or `{}`, callback data is `unknown`. A non-empty Standard Schema map validates matching event types and ignores unmapped types; any configured schema failure rejects the complete batch before the callback. If the callback fails after partial effects, the handler returns a sanitized `500`; it cannot roll those effects back, and a retried request may invoke the callback again.

Common receiver responses: `401` means signature or timestamp verification failed; `403` means the verified event source is not allowed; `413` means a body/event limit was exceeded; `415` means the CloudEvents media type is unsupported; `400` means the event envelope or configured schema is invalid.

`producer.emit()` returns a `DispatchOutcome`. For application-owned durable recovery, provide a custom `Dispatcher` that persists the CloudEvent it receives before delivery, or persist the received `(source, id)` identity with the consumer's own job. Identity is the pair `(source, id)`; HTTP retries reuse the same event and delivery IDs. A new `emit()` call creates a new logical event. The package does not provide durable storage or exactly-once processing.

## Public contracts

### Producers and dispatchers

`createCacheInvalidationProducer({ source, dispatcher })` binds a stable absolute CloudEvents source to a `Dispatcher`. `emit({ type, data, subject, datacontenttype, dataschema, extensions })` validates JSON-compatible data, creates a CloudEvent 1.0 event with an ID and time, and calls the dispatcher. It returns the dispatch outcome; invalid input/configuration throws. A thrown custom dispatcher is reported as `unknown`, since its exception cannot establish whether a receiver acted.

The public dispatcher contract is:

```ts
type Dispatcher = {
  dispatch(input: DispatchInput): Promise<DispatchOutcome>
}
```

Custom dispatchers own their transport and delivery guarantees. `http({ targets })` is the provided HTTP implementation. Payload accepts a `Dispatcher`; there is no implicit HTTP configuration or fallback dispatcher.

### CloudEvents and schemas

HTTP uses CloudEvents 1.0 structured JSON: `application/cloudevents+json` for one event and `application/cloudevents-batch+json` for a batch. Required attributes are `specversion`, `id`, `source` and `type`; other standard attributes are optional as allowed by the event format. `data` and `data_base64` cannot both occur. CloudEvent identity is `(source, id)`.

Payload emits the optional Resource Change V1 data contract, with independent `before` and `after` snapshots. `null` means a resource representation was genuinely absent; acquisition failure is not deletion. Custom event data stays `unknown` until validated. Consumers select Standard Schema V1 validators through trusted local configuration. `dataschema` is metadata and is never fetched. Payload and Next.js behavior is detailed in their guides.

### HTTP delivery and outcomes

The HTTP dispatcher uses named, server-configured targets. No filter means a target accepts all events; configured exact `source` and `type` filters are applied to each event and combine with AND. Multiple values within one selector are alternatives. Explicit target selection narrows recipients and does not bypass filters. A media event remains a media event for filtering: the dispatcher does not inspect Payload-specific affected resources.

HTTP dispatcher options are `timeoutMs`, `deadlineMs`, `retries`, `retryDelayMs`, `maxEventItems`, `maxBodyBytes` and `allowInsecure`. Defaults are:

| Option | Default | Meaning |
| --- | ---: | --- |
| `timeoutMs` | 15,000 ms | Maximum duration of one request attempt. |
| `deadlineMs` | 5,000 ms | Total budget for preparation, routing, retries, backoff, targets and batches. |
| `retries` | 2 | Retry count after the initial attempt; at most 3 attempts. |
| `retryDelayMs` | 200 ms | Initial exponential backoff base with jitter. |
| `maxEventItems` | 100 | Maximum events in a batch. |
| `maxBodyBytes` | 256 KiB | Maximum encoded request body. |
| `allowInsecure` | `false` | Allow non-loopback HTTP targets; HTTPS is otherwise required. |

The attempt timeout and overall deadline are nested: the shorter remaining total deadline can abort an attempt before `timeoutMs`. HTTP 408, 429 and 5xx responses are retried; `Retry-After` delta-seconds and HTTP-date values are honored within the deadline. Other 4xx responses and redirects are terminal. Network errors and timeouts are ambiguous and may be retried; a receiver may already have acted. Every retry preserves CloudEvent and delivery identity but refreshes the signature timestamp.

Dispatcher and receiver limits must be compatible: both default to 100 events and a 256 KiB body. `maxEventItems` and `maxEvents` may be raised to 1,000; `maxBodyBytes` may be raised to 16 MiB. Keep the receiver's body limit at least as large as the dispatcher's encoded batch size. The generic receiver's `bodyTimeoutMs` defaults to 15 seconds and is separately bounded to 60 seconds. A later accepted retry does not erase an earlier ambiguous attempt from per-target `attemptOutcomes`.

| Outcome | Meaning |
| --- | --- |
| `accepted` | All attempted deliveries received HTTP 2xx. This confirms transport acceptance only. |
| `skipped` | No delivery was attempted, for example because there were no events or eligible targets. |
| `partial` | Some target/batch deliveries were accepted and others were not. |
| `rejected` | All attempted deliveries ended in terminal client rejection. |
| `failed` | Delivery failed without acceptance or an unresolved ambiguous attempt. |
| `unknown` | A receiver may have acted, but delivery could not be confirmed. |

Per-target results retain event references, delivery ID, attempt count and observed attempt outcomes. A 2xx does not prove consumer processing, cache regeneration or absence of duplicate effects.

### Security and trust

The HTTP signing secret must be a Standard Webhooks key in the form `whsec_` followed by base64-encoded key bytes. Generate a secret with `openssl rand -base64 32`, prefix it with `whsec_`, and configure the same secret on that target and its receiver. The signing key stays server-side; the request carries the HMAC signature, not the key. Keep secrets out of client bundles, events, URLs and logs. Use HTTPS in production. Loopback HTTP is allowed for development; `allowInsecure: true` permits configured non-loopback HTTP destinations. HTTP exposes event content and request metadata to the network, and a captured signed request may be replayed within the accepted timestamp window.

The receiver verifies the exact raw body and Standard Webhooks timestamp/signature before parsing events. Timestamp tolerance limits old replays but does not prevent replay inside the accepted window or provide persistent replay detection. `allowedSources` checks the CloudEvents `source` after signature verification; it is not sender authentication. Anyone with the shared secret can sign an event claiming an allowed source. Use distinct secrets for separately trusted destinations.

## Reliability boundaries

Payload ordinary hooks run before database commit; its automatic delivery is best effort and can race with a consumer cache refill. When the application owns the outer transaction, it may use `deferCacheInvalidationUntilCommit(req)`, then flush after confirmed commit or discard after confirmed rollback. The helper does not detect transaction outcome or persist events. A delivery failure after commit does not undo the mutation; do not repeat the business write solely to retry delivery. See [Payload transaction timing](docs/payload.md#transaction-timing).

The package does not promise exactly-once or durable delivery, global ordering, atomic execution across systems, universal cache invalidation, or external CDN/browser invalidation. Next.js and the deployment own multi-instance cache coordination. Custom dispatchers and generic consumer callbacks own their application-specific guarantees.

## Compatibility and docs

- Node.js `^22.23.5 || ^24.22.3 || >=26.13.1`.
- Payload `>=3.94.1 <4` for the producer.
- Next.js `>=16.4.5 <17` for the consumer.
- Generic producers, dispatchers and HTTP consumers do not require Payload or Next.js.

See [Payload integration](docs/payload.md), [Next.js integration](docs/next.md), [performance measurements](docs/performance.md), [migration guide](MIGRATING.md), and [security reporting policy](SECURITY.md).
