# Engineering instructions

These instructions apply to development of `@klnap/cache-invalidation`. Consumer documentation lives in `README.md`; do not restate it here.

## Product boundaries

Framework-agnostic, standards-based, multi-target event-driven cache invalidation. Event source, transport and cache destination are independent dimensions joined only by CloudEvents.

It is not a cache server, durable queue, event broker, workflow engine or general integration platform. Payload CMS and Next.js are optional adapters; the core stays framework-independent.

Do not add functionality outside the requested scope. Do not add plugin, adapter, transport or event-type registries, or provider-specific integrations.

## Dependency boundaries

| Layer | Responsibility | May import |
| --- | --- | --- |
| `src/core/` | Protocol contracts, producer, shared event preparation, validation, errors, outcomes | Core |
| `src/webhooks/` | Dispatcher (routing, batching, signing, retries) and receiver (authentication modes, ingress) | Core, `src/consumers/types.ts` |
| `src/consumers/` (not `next/`) | Framework-independent consumer: preparation, rules, operation execution | Core, itself |
| `src/consumers/next/` | Cache definitions, planning, native operations | Core, generic consumers, webhooks |
| `src/producers/payload/` | Hooks, effective configuration, routing, public snapshots, media dependencies, deferral | Core, the webhook dispatcher |

Core, webhooks and the generic consumer layer must not import Payload or Next.js at runtime. The generic consumer layer must not import webhooks or `consumers/next`. The Next.js consumer must not import Payload. Payload modules must not import Next.js or consumers.

The Payload plugin builds its native dispatcher by reusing `createWebhookDispatcher()`; it never implements a second sender. Media modules may use only the lifecycle helpers barrel and the exclusion helpers from lifecycle code.

`bun run check:boundaries` enforces these rules. Prefer narrow modules and existing shared contracts.

## Public API

The `package.json` export map and the declarations define the API. There are five entrypoints: root, `/producers/payload`, `/webhooks`, `/consumers`, `/consumers/next`. Internal directories imply no export; do not add entrypoints, deep imports or process-wide registries.

Do not reintroduce removed names: `http()`, `/dispatchers*`, `/consumers/http`, `config: cache.config`, Payload `hooks`, `.handler()` factories, fallback dispatchers. `defineCache()` returns a `CacheDefinition`; handlers and consumers take it as `cache`.

Keep runtime dependencies minimal (`@standard-schema/spec`, `standardwebhooks`). Provider SDKs and Valibot are development dependencies only.

Public API changes need contract tests, type tests and README updates.

## Event protocol and identity

- CloudEvents 1.0 structured JSON and batches. Event identity is `(source, id)`. Producers generate a new identity per logical event; retries keep it. Never derive identity from mutable content or from unsigned input.
- Binary `data` and JSON `data` are different values in comparison and de-duplication.
- One preparation pipeline serves every ingress and direct consumption: normalization of untrusted output, envelope validation, source policy, `(source, id)` de-duplication with conflict detection, then local schemas. Do not validate events separately in an integration.
- Payload event types are `payload.collection.<slug>` and `payload.global.<slug>`; collections and globals are separate namespaces.
- Resolve schemas only from trusted local configuration. Never fetch or trust an incoming `dataschema`.
- A `null` snapshot means genuine public absence, never an unknown acquisition state.

## Security invariants

- Authenticate raw bytes before parsing. Exactly one mode: `{ secret }`, `{ secret, decode }` or `{ adapter }`, enforced in types and at runtime. No unauthenticated mode, auto-detection or fallback between modes.
- A decoder runs only after verification and cannot change the verified delivery identity or return `unauthorized`.
- An adapter is trusted application code; its output is untrusted. Check the result shape, copy plain data without running accessors, enforce `maxEvents` and `maxNormalizedBytes`, then validate CloudEvents. A malformed result is a 500, never a success. A timed-out adapter must not later reach the callback or consumer.
- Native ingress reads structured JSON only (Standard Webhooks does not sign other headers).
- A consumer applies its own limits to every batch, native included; transport and consumer limits must never relax one another. The batch marker (`markNormalized`, `markPlain`) is set only when handing a batch to a consumer.
- Library code must not log or return exception messages, secrets, signatures or event bodies. Payload logging uses `describeError` (class and short code) and dispatcher error codes. Do not promise anything about application-owned code.
- `allowedSources` is policy, not authentication. Routing is not authorization.
- Bound body size, read time, event count, normalized size, operations, executor and adapter time. Do not follow redirects, weaken HTTPS requirements, or expose signing keys.

## Payload producer

- Compare public, fallback-effective representations obtained with anonymous access control, hidden fields off, depth zero and drafts off, in the right transaction and locale context. Never substitute privileged hook documents for a failed public read, and never turn an unknown acquisition failure into a deletion event.
- Preserve the distinction between public changes, draft-only changes, publication, unpublication and deletion. Preserve identifiers and locale.
- `resolveEffectiveConfig()` is the single source of truth for participating models. Hooks, media discovery and routing validation read it; never re-read `custom.cacheInvalidation` elsewhere. Precedence: `exclude` (absolute) > local `custom` > central options > automatic selection. `excludeFields` lists combine and never replace each other.
- Automatic selection skips authentication and `payload-` system collections. An excluded model never emits, is never a media dependent and never appears in `affected`. There is no hook-selection option.
- Comparison exclusions affect equality only. `filter` suppresses detected changes; `projection` shapes outgoing snapshots; neither replaces access control.
- Media discovery is bounded to supported reference structures. Privileged candidate discovery must be followed by anonymous public reads before emitting dependents. Partial discovery failures stay observable without discarding successful results.
- Payload writes stay fail-open for invalidation failures.

## Transaction boundaries

Lifecycle hooks are not commit notifications, and a delay is never evidence of commit. Do not patch transaction methods or take implicit ownership of a transaction. Explicit deferral is tied to the exact request object and is process-local; only an application-owned transaction boundary decides flush or discard. An ambiguous outcome never triggers a speculative flush, discard or mutation replay. Do not claim durable, exactly-once or generic post-commit delivery.

## Webhook dispatcher

Named targets with their own URL and secret. Filters (selectors or synchronous predicates) apply before batching and explicit target selection never bypasses them. A predicate receives a private copy of the event; a throwing or non-boolean predicate is a `FILTER_FAILED` target failure, never a skip. Preserve event and delivery identity across retries, sign the exact body with a fresh timestamp per attempt, keep the overall deadline inclusive of preparation, keep ambiguous outcomes ambiguous, keep no-delivery distinct from accepted delivery, and let one failed target not hide the others.

## Consumers

- Declaration, planning and execution stay separate. Plan and validate the whole request before any cache operation. The Route Handler is the Next.js consumer behind the shared receiver; do not reimplement execution in it.
- Declarative arrays are tag-only; paths need explicit path descriptors. Keep literal template inference, required-parameter validation, path safety, tag length handling and profile conflict detection. Expand Resource Change V1 snapshots independently; affected resources use declarative rules only. Programmable rules are synchronous and side-effect-free.
- Operations for one event run in order; a failure skips the rest of that event, is reported honestly and is not rolled back. Custom executors run before dependent native operations. Never de-duplicate custom operations. Keep operation budgets and cooperative cancellation.
- Use native Next.js cache APIs only; they run inside a Next.js application. Do not claim synchronous regeneration, CDN or browser invalidation, or cross-instance coordination.

## Verification

Use Bun and the repository scripts.

| Command | Purpose |
| --- | --- |
| `bun run check` | Format, lint, typecheck (including type tests), knip, boundaries, tests, package verification |
| `bun run test` | Source, unit, contract and documentation-link tests |
| `bun run test:integration` | Real Payload (SQLite), including multi-target routing against real receivers |
| `bun run test:integration:postgres` | PostgreSQL transaction and localization tests (needs `CACHE_INVALIDATION_POSTGRES_URL`, disposable database) |
| `bun run test:consumer-smoke` | Packed-package install, optional-peer isolation and a production Next.js build |
| `bun run performance:api`, `performance:receiver`, `performance:http`, `performance:baseline` | Benchmarks |

Use focused tests first. Protect existing regression tests; never weaken an assertion to pass. Use disposable databases and task-owned fixtures, and never run destructive operations against real data. Distinguish source tests from packed-package and production-runtime verification, and never report a check as passed unless it completed.

Provider adapter examples in the README are tested with signatures from the providers' official SDKs (`tests/fixtures/providers`). Change the example and its fixture together.

## Examples and performance

`example/` exercises the public API; follow its nested `AGENTS.md` files. Do not replace real integration scenarios with mocks to obtain a pass. A measurement must state its workload, timing boundary, environment, sample count and provenance; do not attribute a candidate's numbers to a published package or add unrelated workloads into one end-to-end figure.

## Repository housekeeping

Never force-remove a worktree that contains modified or untracked files you have not identified. Inspect and preserve them first, then remove the worktree. Delete a branch only after its commits are merged or confirmed present on the target branch.

## Documentation

`README.md` is the single consumer document. `PERFORMANCE.md` holds measurements and methodology, `SECURITY.md` the reporting policy, `CHANGELOG.md` the release history (generated from changesets in `.changeset/`), `example/README.md` the playground instructions. Do not add guides, ADRs, migration documents or documentation directories. Document only what exists and is verified; keep examples aligned with the declarations and tests.
