# Migration guide

This guide covers two separate package histories. The pre-rename `@klnap/revalidation` has published versions `0.1.0` through `0.5.7`, plus the `0.0.0-stage` bootstrap. The renamed `@klnap/cache-invalidation` has published `0.0.0-stage`, `0.0.0`, and `0.1.0` through `0.3.1`. The `0.3.0` to `0.4.0` section below refers only to `@klnap/cache-invalidation`. Do not send incompatible wire formats to the same endpoint during a rolling cutover.

## From `@klnap/revalidation` 0.5.x

Install `@klnap/cache-invalidation` and replace imports. Rename the Payload plugin `revalidation()` to `cacheInvalidation()` and local configuration `custom.revalidation` to `custom.cacheInvalidation`. Set an explicit stable absolute CloudEvents `source`. The event wire contract uses CloudEvents 1.0 and Standard Webhooks; Resource Change V1 remains optional, and the new package omits `dataschema` by default.

The old `defineRevalidation()` API became `defineCache()`, and native tag profiles/path scopes replaced the old `mode`, `{ value, mode/type }`, and per-tag tuple forms. For the current handler and rule syntax, see the [0.4.0 migration](#from-030-to-040).

Replace inline Payload HTTP configuration with explicit composition:

```ts
import { http } from '@klnap/cache-invalidation/dispatchers/http'

cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { products: true },
  dispatcher: http({
    targets: { website: { url, secret } },
  }),
})
```

`dispatcher` must implement `Dispatcher`. The library no longer chooses an implicit default/fallback dispatcher or resends a batch through a fallback after partial or ambiguous delivery. Implement application-specific delivery policy in a custom dispatcher if required.

## Earlier protocol migrations

When moving from `0.3.0` to `0.4.0`, replace the package-specific `{ source, data }` envelope and bearer-token transport with CloudEvents 1.0 and Standard Webhooks. Use named `targets`, stable `(source, id)` identity, and local Standard Schema V1 validators. Migrate legacy `defineRevalidationTags()` declarations to `defineCache()` tags, paths, and exact-type rules.

When moving from `0.4.0` to `0.5.0`, configure a stable absolute `source` URI in Payload. Resolve validators by exact event type in `schemas`; use `allowedSources` as a separate source policy. Replace legacy cache modes and descriptors with native Next.js profiles and path tuples. These are historical steps; new integrations should use only the current APIs documented in [README.md](README.md), [Payload](docs/payload.md), and [Next.js](docs/next.md).

## From 0.2.0 to 0.3.0

Version 0.3.0 introduced these consumer-visible changes:

- Payload `dispatcher` now requires a `Dispatcher`; compose HTTP using `http({ targets })`.
- Implicit default/fallback dispatcher selection is removed.
- Next.js handler construction moved to the `cache.handler({ secret, ...options })` method.
- Intentional no-delivery is `status: 'skipped'`; exhaustive `DispatchOutcome` switches must handle it. Attempted target results include event references and attempt outcomes.
- Payload Orderable-specific hooks, options, neighbor discovery and dedicated invalidation were removed. Documents with order/sort fields continue through ordinary collection invalidation when opted in. There is no replacement ordering API.

Update imports, config and exhaustive outcome handling before upgrading. Existing custom producers and custom dispatchers can keep using the CloudEvents and `Dispatcher` contracts; custom consumer event data should remain `unknown` until validated locally.

## From 0.3.0 to 0.4.0

`defineCache()` now returns `{ config, tags, paths }`. Create the Route Handler with the standalone factory and pass `cache.config`:

```ts
import {
  createCacheInvalidationHandler,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'

const { config } = defineCache({
  tags: { products: 'products' },
  rules: ({ tags }) => ({
    'payload.collection.products': [tags.products],
  }),
})

export const POST = createCacheInvalidationHandler({
  config,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cms.example.com'],
})
```

The old `cache.handler()` method is removed.

Declarative arrays now mean **tag invalidation only**. Move path references out of mixed arrays into an explicit `paths` property; tag-only objects are also supported:

```ts
rules: ({ tags, paths }) => ({
  'payload.collection.products': {
    tags: [tags.products],
    paths: [paths.product],
  },
  'payload.collection.pages': { paths: [paths.page] },
})
```

The previous mixed form is rejected rather than reinterpreted:

```ts
// 0.3.x: mixed tag/path array
'payload.collection.products': [tags.products, paths.product]

// 0.4.0: explicit operation categories
'payload.collection.products': {
  tags: [tags.products],
  paths: [paths.product],
}
```

## Version history note

The renamed package's releases through `0.3.1` are independent of historical `@klnap/revalidation` version numbers. Version `0.4.0` is the release containing the API changes described above; do not compare its number directly with the pre-rename package history.

## Documentation path changes

Detailed guides formerly under `docs/concepts/`, `docs/producers/`, `docs/dispatchers/`, `docs/consumers/`, `docs/reliability.md`, `docs/security.md`, and `docs/troubleshooting.md` have been consolidated into [README.md](README.md), [docs/payload.md](docs/payload.md), [docs/next.md](docs/next.md), and [SECURITY.md](SECURITY.md). Migration pages formerly under `docs/migration/` are consolidated here. Existing direct GitHub links to the removed paths will no longer resolve; use the corresponding canonical documents above.
