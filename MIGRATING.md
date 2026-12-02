# Migration guide

This guide covers historical API changes and the current unreleased working-tree changes. The former package `@klnap/revalidation` and renamed package `@klnap/cache-invalidation` have separate version histories. Preserve the old protocol/API only while migrating a matched producer/consumer pair; do not send incompatible wire formats to the same endpoint during a rolling cutover.

## From `@klnap/revalidation` 0.5.x

Install `@klnap/cache-invalidation` and replace imports. Rename the Payload plugin `revalidation()` to `cacheInvalidation()` and local configuration `custom.revalidation` to `custom.cacheInvalidation`. Set an explicit stable absolute CloudEvents `source`. The event wire contract uses CloudEvents 1.0 and Standard Webhooks; Resource Change V1 remains optional, and the new package omits `dataschema` by default.

The old `defineRevalidation()` API became `defineCache()`, and native tag profiles/path scopes replaced the old `mode`, `{ value, mode/type }`, and per-tag tuple forms. The old route factory was replaced again in the current candidate: use `cache.handler({ secret })`, not `cacheInvalidationHandler({ config: cache, secret })`.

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

## Current candidate breaking changes

The changes below are in the repository's `Unreleased` section; they are not part of the published `@klnap/cache-invalidation@0.2.0` package:

- Payload `dispatcher` now requires a `Dispatcher`; compose HTTP using `http({ targets })`.
- Implicit default/fallback dispatcher selection is removed.
- Next.js handler construction is `cache.handler({ secret, ...options })`; the standalone `cacheInvalidationHandler()` export is removed.
- Intentional no-delivery is `status: 'skipped'`; exhaustive `DispatchOutcome` switches must handle it. Attempted target results include event references and attempt outcomes.
- Payload Orderable-specific hooks, options, neighbor discovery and dedicated invalidation were removed. Documents with order/sort fields continue through ordinary collection invalidation when opted in. There is no replacement ordering API.

Update imports, config and exhaustive outcome handling before upgrading. Existing custom producers and custom dispatchers can keep using the CloudEvents and `Dispatcher` contracts; custom consumer event data should remain `unknown` until validated locally.

## Release/version note

The renamed package has published versions `0.0.0-stage`, `0.0.0`, `0.1.0` and `0.2.0`; the npm registry lists `0.2.0` as latest. Do not compare these numbers directly to historical `@klnap/revalidation` versions. This working tree still has package metadata at `0.2.0`, so that metadata does not identify a release containing the unreleased breaking changes above. Maintainers must select and record the next appropriate version using Changesets before release. This guide does not choose or predict that version.

## Documentation path changes

Detailed guides formerly under `docs/concepts/`, `docs/producers/`, `docs/dispatchers/`, `docs/consumers/`, `docs/reliability.md`, `docs/security.md`, and `docs/troubleshooting.md` have been consolidated into [README.md](README.md), [docs/payload.md](docs/payload.md), [docs/next.md](docs/next.md), and [SECURITY.md](SECURITY.md). Migration pages formerly under `docs/migration/` are consolidated here. Existing direct GitHub links to the removed paths will no longer resolve; use the corresponding canonical documents above.
