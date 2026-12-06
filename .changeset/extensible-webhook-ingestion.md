---
'@klnap/cache-invalidation': minor
---

Framework-agnostic, multi-target cache invalidation.

**New**

- Webhook ingress with three explicit modes: `{ secret }`, `{ secret, decode }` and `{ adapter }`. A decoder converts a Standard Webhooks payload that is not CloudEvents; an adapter owns authentication and normalization for any other protocol (Sanity, Contentful, custom HMAC). Adapter and decoder output is validated as untrusted data and bounded by `maxEvents`, `maxNormalizedBytes` and `adapterTimeoutMs`.
- `@klnap/cache-invalidation/consumers` with `createCacheConsumer()`: schemas, rules and application-owned executors with no HTTP, Payload or Next.js dependency, and direct `consume(events)`.
- `createNextCacheConsumer()` for direct Next.js consumption; the Route Handler is now the same consumer behind the shared receiver.
- Webhook dispatcher targets accept a synchronous event predicate. A predicate that throws or returns a non-boolean fails that target (`FILTER_FAILED`) instead of skipping it.
- Payload: `webhooks` configuration builds the native dispatcher; `collections: true` / `globals: true` select models explicitly; `exclude` removes models from every path; per-target `filter: { collections, globals }` routes by model, including media events through their affected models; functional filters cover collections shared by several sites; `media: false` turns dependency handling off.

**Breaking (pre-1.0)**

- Entrypoints `/dispatchers`, `/dispatchers/http` and `/consumers/http` are replaced by `/webhooks`; `http()` is now `createWebhookDispatcher()` and the `Http*` types are `Webhook*`.
- `createCacheInvalidationHandler({ cache })` replaces `{ config: cache.config }`; `defineCache()` no longer returns a `config` property; `DefineCacheInput` is `CacheConfig`.
- Payload `hooks` is removed (setting it throws). All lifecycle hooks are installed; use `filter` to ignore operations.
- `excludeFields` lists are combined across plugin, central, local and media levels instead of the local list replacing the others.
- `resolveExcludeFields` and `readCacheInvalidationExcludeFields` are removed from the Payload entrypoint.
- Payload requires exactly one of `webhooks` and `dispatcher` when enabled.

**Fixes**

- De-duplication treated `Uint8Array([1])` and `{ "0": 1 }` as the same data.
- Centrally enabled globals were not discovered as media dependents.
- A globally excluded or explicitly disabled media collection could re-enable itself through media dependency handling, and discovery re-read local `custom` independently of the resolved configuration.
- Media locale resolution hard-coded the collection slug `media`.
