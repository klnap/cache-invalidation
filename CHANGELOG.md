# Changelog

## 0.5.3

### Patch Changes

- fcdff80: Link to the complete API reference before the registry README cutoff and explain the dispatcher migration from @klnap/revalidation.

## 0.5.2

### Patch Changes

- 78b21d6: Close the remaining validation gaps. Binary `data` is measured and copied through intrinsic typed-array semantics, so overridden `byteLength`, `buffer` or iterator members can no longer understate its size or inject bytes, and unsupported binary shapes are rejected. The producer enforces the consumer's depth limit, rejects accessor `data`, and dispatches the validated snapshot. Base64 validation is linear, which fixes valid multi-MiB `data_base64` values failing on Node and Bun.

## 0.5.1

### Patch Changes

- 33ba639: Make normalized event validation and byte accounting identical across native HTTP, decoder, adapter and direct consumption. Non-finite numbers are rejected on the native path, the `data` key and decoded `data_base64` are counted the same everywhere, lone surrogates cost 3 UTF-8 bytes as `TextEncoder` encodes them, an own `__proto__` property is preserved and rejected instead of dropped, and native batches share the depth limit.

## 0.5.0

### Minor Changes

- f328658: Framework-agnostic, multi-target cache invalidation.

  **New**

  - Webhook ingress with three explicit modes: `{ secret }`, `{ secret, decode }` and `{ adapter }`. A decoder converts a Standard Webhooks payload that is not CloudEvents; an adapter owns authentication and normalization for any other protocol, such as Sanity or Contentful. Decoder and adapter output is validated as untrusted data and bounded by `maxEvents`, `maxNormalizedBytes` and `adapterTimeoutMs`. The README includes complete Contentful and Sanity adapters, tested against signatures from the providers' official SDKs.
  - `@klnap/cache-invalidation/consumers` with `createCacheConsumer()`: schemas, rules and application-owned executors with no HTTP, Payload or Next.js dependency, and direct `consume(events)`.
  - `createNextCacheConsumer()` for direct Next.js consumption. The Route Handler is now the same consumer behind the shared receiver.
  - Webhook dispatcher targets accept a synchronous event predicate. A predicate that throws or returns a non-boolean fails that target (`FILTER_FAILED`) instead of skipping it.
  - Payload: a `webhooks` configuration builds the native dispatcher; `collections: true` and `globals: true` select models explicitly; `exclude` removes models from every path; per-target `filter: { collections, globals }` routes by model, including media events through their affected models; functional filters cover models shared by several sites; `media: false` turns dependency handling off.
  - `CacheForbiddenError` is exported. `consume()` throws it for a disallowed event source.

  **Breaking (pre-1.0)**

  - The entrypoints `/dispatchers`, `/dispatchers/http` and `/consumers/http` are replaced by `/webhooks`. `http()` is now `createWebhookDispatcher()`, and the `Http*` types are `Webhook*`.
  - `createCacheInvalidationHandler({ cache })` replaces `{ config: cache.config }`. `defineCache()` no longer returns a `config` property, and `DefineCacheInput` is now `CacheConfig`.
  - Payload `hooks` is removed, and setting it throws. All lifecycle hooks are installed; use `filter` to ignore operations.
  - `excludeFields` lists combine across the plugin, central, local and media levels instead of the local list replacing the others.
  - `resolveExcludeFields` and `readCacheInvalidationExcludeFields` are removed from the Payload entrypoint.
  - Payload requires exactly one of `webhooks` and `dispatcher` when enabled.
  - Payload log lines no longer contain exception messages. They record the error class and, when present, a short machine code, and dispatcher failures are logged by code. Alerts that match message text must match the class or code instead.

  **Fixes**

  - Library-owned logging and error responses no longer expose exception messages, so values echoed by Payload, database drivers or application hooks cannot reach them.
  - A consumer now applies its own `maxEvents` and `maxNormalizedBytes` to every batch, including batches received from a native webhook; the stricter of the handler's and the consumer's limits wins.
  - De-duplication treated `Uint8Array([1])` and `{ "0": 1 }` as the same data, and comparing duplicate events with very deep data could exhaust the stack.
  - Centrally enabled globals were not discovered as media dependents.
  - A globally excluded or explicitly disabled media collection could re-enable itself through media dependency handling, and discovery re-read local `custom` independently of the resolved configuration.
  - Media locale resolution hard-coded the collection slug `media`.
  - The documented Contentful and Sanity adapters decode the body with `ignoreBOM: true`, so a leading byte order mark cannot make different bytes verify as the signed text, and the Contentful adapter reads the signed-header list exactly as the SDK does. The library's native receiver verifies raw bytes and was not affected.

## 0.4.3

### Patch Changes

- 2901fcb: Pin `standardwebhooks` to `~1.3.0` so installs no longer pull `@stablelib/ed25519`, which has a known signature malleability advisory (GHSA-x3ff-w252-2g7j). Webhook HMAC signing and verification are unchanged.

## 0.4.2

### Patch Changes

- c62cae5: Correct README documentation for deferral deduplication, the operation budget HTTP status, and dispatch outcome precedence, add a table of contents, and stop shipping the example README in the npm package. No runtime change.

## 0.4.1

### Patch Changes

- f9f6ffc: Consolidate consumer documentation into a single canonical README, improve performance and security documentation, and simplify the published documentation layout. Remove obsolete documentation and repository artifacts, and clarify the existing public API without changing runtime behavior.

## 0.4.0

### Minor Changes

- c380558: Make declarative Next.js rule arrays tag-only and require explicit `tags` and/or `paths` properties for object rules. `defineCache()` now returns `{ config, tags, paths }`; create Route Handlers with `createCacheInvalidationHandler({ config: cache.config, ... })` instead of the removed `.handler()` method.

## 0.3.1

### Patch Changes

- b697785: Clarify the Payload public-state contract, webhook quick start, and Next.js configuration guidance.

## 0.3.0

### Minor Changes

- 02e1bef: Add framework-independent producer and HTTP receiver APIs. Payload integrations now require explicit `Dispatcher` composition and do not use implicit fallback dispatchers; Next.js handlers are created with `cache.handler()`, and intentional no-delivery outcomes use `skipped`. Remove the Orderable-specific integration. Also retry HTTP 408 responses and honor valid `Retry-After` hints within the configured dispatch deadline.

### Patch Changes

- 02e1bef: Remove Valibot from runtime dependencies by implementing the built-in Resource Change V1 Standard Schema directly.

## 0.2.0 — published 2026-11-29

### Minor Changes

- c09a50c: Harden Payload public-state snapshots and delivery behavior, improve cache operation planning, and make CloudEvents `dataschema` optional and application-owned.

## 0.1.0 — published 2026-11-29

### Minor Changes

- e010767: Start the renamed package's first normal feature release after the initial 0.0.0 staged package is approved.

## Historical `@klnap/revalidation` releases

Versions in this section belong to the former package name and are not releases of `@klnap/cache-invalidation`.

## 0.5.7

### Patch Changes

- 949fae9: Release workflow only: accept npm 12 single-value output when waiting for the published version. No runtime change.

## 0.5.6

### Patch Changes

- 7319f99: Release workflow only: enforce a ten-minute registry deadline and verify GitHub Release immutability.

## 0.5.5

### Patch Changes

- 51bb54c: Release workflow and CI only: install the Bun version from packageManager instead of the latest Bun. No runtime change.

## 0.5.4

### Patch Changes

- e3d1be0: Release workflow only: allow up to ten minutes for npm to serve provenance attestations before verifying a release. No runtime change.

## 0.5.3

### Patch Changes

- 11633cd: Release workflow only: verify each published release after publication, matching npm-package-template. No runtime change.
- 9226da0: Release workflow only: wait for npm to serve provenance attestations before verifying a release. No runtime change.

## 0.5.2

### Patch Changes

- 5ca5026: Release workflow only: retry the pack artifact download once after a short wait, matching npm-package-template. No runtime change.

## 0.5.1

### Patch Changes

- cc59fe4: Report missing and malformed HTTP target signing secrets with the target name and a clear remediation, without echoing the secret value.

## 0.5.0

### Minor Changes

- 0090aca: Require explicit Payload CloudEvents sources, resolve consumer schemas by event type, and use native
  Next.js cache profiles and path scopes with optional source allowlists.

## 0.4.0

### Minor Changes

- 2c50b41: Replace the legacy consumer and event APIs with CloudEvents, Standard Schema validation, named HTTP targets, and composable cache rules. This release includes breaking public API changes.

## 0.3.0

### Minor Changes

- 1ba2679: Replace `invalidate` with declarative `rules` and context-based callbacks. Bind each `POST` handler to
  its configuration, remove process-wide target registries and obsolete exports, improve tag and path
  inference, and refresh the Next.js and Payload examples. This intentionally breaks the pre-1.0
  consumer and HTTP dispatcher APIs.

## [0.2.2] - 2026-11-24

### Added

- `maxEventItems` option on the HTTP dispatcher (default 100, hardest allowed 1000). The producer splits change sets into events of this size, so a larger value lets one event carry more items.
- Consumer limits validated at configuration time against hard ceilings: `maxBodyBytes` up to 16 MiB and `maxEvents` up to 1000. Out-of-range values throw at startup. Defaults are unchanged.

## [0.2.1] - 2026-11-24

### Added

- `allowInsecure` option on the HTTP dispatcher (default `false`). When `true`, plain `http://` targets are accepted on any host; the bearer secret is then sent unencrypted.

### Changed

- The HTTP dispatcher accepts plain `http://` targets on loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) in every environment, so a local production build can reach a local receiver. Other plain `http://` targets are still refused outside `development` and `test`.

## [0.2.0] - 2026-11-24

### Breaking

- Stop exporting test-only reset functions and internal registry, lifecycle, and Next execution helpers. Use the documented producer and consumer APIs.

### Fixed

- Tag and path references must come from the active configuration, including low-effort declarations.
- Media dependency traversal uses stable ID cursors and preserves completed results when another query fails.
- Media dependency reads retain the current Payload hook request and transaction context.
- Oversized streamed requests return without waiting for stream cancellation to settle.
- Payload version-history lookup now scans beyond the first page.
- Include linked documentation in the packed package.

### Changed

- Cache tag helpers infer required parameters from literal templates.
- Production rejects a second, different `defineRevalidation` configuration instead of reusing stale declarations.

## [0.1.1] - 2026-11-24

### Fixed

- A `null` template parameter no longer renders the tag text `null`. Direct tag calls throw, and events skip the tag.
- An event whose field is `null` no longer fails with a `TypeError` (HTTP 500).
- After `defineRevalidation` is called again (development reload), the Route Handler uses the new declarations.
- Media-triggered events carry the parent document's route identifier and identifier values, not only its slug.
- A read error while building a Payload event is logged and no longer rejects the save.
- A layer that has no `execute` handler and is not `next` fails the request with `500`, instead of running Next revalidation.
- Items skipped for a missing template parameter are logged as `missing_param` when a logger is configured.

### Changed

- The boundary check (`check:boundaries`) analyses modules again; it had analysed zero modules with TypeScript 7.
- Documentation rewritten around the architecture; see `docs/`.

## [0.1.0] - 2026-11-24

First public release.

- Core pipeline (`@klnap/revalidation`) with framework-independent types, errors, and dispatcher contract.
- Payload producer (`@klnap/revalidation/producers/payload`): the `revalidation()` plugin emits events from `afterChange` and `afterDelete` hooks on collections and globals that set `custom.revalidation`. Handles locales, drafts, publish-all, configured order fields, and excluded fields. Media-dependent revalidation finds the documents that reference a changed or deleted media file from the Payload config and revalidates them.
- HTTP dispatcher (`@klnap/revalidation/dispatchers/http`) with bearer secret, retries, deadline, and bounded concurrency.
- Next.js consumer (`@klnap/revalidation/consumers/next`): `defineRevalidation`, `createCache`, and a `POST` route handler that expires or revalidates cache tags and paths.
