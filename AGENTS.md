# Engineering instructions

These instructions apply to development of `@klnap/cache-invalidation`.

## Product boundaries

This package implements event-driven cache invalidation through independent producers, dispatchers, and consumers.

It is not a cache server, durable queue, event broker, workflow engine, or general-purpose integration platform.

Keep the core framework-independent. Payload CMS and Next.js are optional adapters.

Do not add functionality outside the requested scope.

## Architecture

Preserve the ports-and-adapters architecture.

| Layer | Responsibilities | Allowed internal dependencies |
| --- | --- | --- |
| `src/core/` | Protocol contracts, generic producer, validation, schemas, errors, outcomes | Core |
| `src/producers/payload/` | Payload hooks, public snapshots, media dependencies, deferral | Core and Payload producer |
| `src/dispatchers/http/` | HTTP routing, batching, signing, retries, delivery outcomes | Core and HTTP dispatcher |
| `src/consumers/http/` | Shared authenticated HTTP receiver and generic consumer | Core and HTTP consumer |
| `src/consumers/next/` | Cache definitions, planning, native operations, custom execution | Core, HTTP consumer, and Next.js consumer |

Core and generic HTTP modules must not import Payload or Next.js at runtime.

Payload producer modules must not import Next.js or consumer implementations.

Producers depend on the `Dispatcher` contract, not concrete dispatcher implementations.

The Next.js consumer must not depend on Payload runtime modules.

Payload lifecycle modules may depend on media modules. Media modules may use the lifecycle helpers barrel, exclusion helpers, and resource configuration helpers, but must not import unrelated lifecycle internals.

Use `bun run check:boundaries` to verify these constraints.

Prefer explicit dependency ownership, narrow modules, and existing shared contracts.

## Public API

The `package.json` export map and public declarations define the supported API.

Preserve optional peer dependencies and avoid deep imports.

Do not export internal helpers, test utilities, planner internals, or process-wide registries.

The current Next.js API returns `{ config, tags, paths }` from `defineCache()` and creates handlers with `createCacheInvalidationHandler()`.

Do not reintroduce removed aliases, `.handler()` factories, implicit fallback dispatchers, or Orderable-specific integration.

Keep runtime dependencies minimal. The built-in Resource Change V1 schema implements Standard Schema directly; Valibot is not a package runtime dependency.

Public API changes require corresponding contract tests and documentation.

## Event protocol

Preserve CloudEvents 1.0 structured single-event and batch representations.

Event identity is `(source, id)`.

Producer helpers require a stable absolute source URI and generate a new identity for each logical event.

Transport retries preserve event identity.

Do not infer a business operation's identity from mutable event content.

Keep application event data separate from the generic envelope.

Payload event types use `payload.collection.<slug>` and `payload.global.<slug>`.

Resource Change V1 is a package-provided optional shared contract, not a universal event format.

A null snapshot means genuine public absence, never unknown acquisition state.

Resolve schemas only from trusted local event-type configuration.

Never fetch incoming `dataschema` values or use them as authentication.

Preserve valid extension attributes, binary CloudEvents serialization behavior, and explicit validation failures.

## Payload producer

The producer must compare public, fallback-effective representations.

Use anonymous public reads with Payload access control, hidden fields disabled, depth zero, draft reads disabled, and the appropriate transaction and locale context.

Never substitute privileged hook documents for failed public reads.

Never convert unknown acquisition failures into deletion events.

Preserve the distinction between public changes, draft-only changes, publication, unpublication, and deletion.

Comparison exclusions affect equality only.

Filtering suppresses detected changes. Projection transforms outgoing public snapshots; neither replaces Payload access control.

Preserve identifiers and locale context.

Media discovery is bounded and limited to supported reference structures. Privileged candidate discovery must be followed by anonymous public data acquisition before emitting dependent representations.

Keep partial discovery failures observable without discarding successful results.

Ordinary Payload writes remain fail-open for cache-invalidation failures.

## Transaction boundaries

Payload lifecycle hooks are not commit notifications.

A scheduled delay must never be treated as evidence of database commit.

Do not monkey-patch transaction methods or introduce implicit database-specific transaction ownership.

Explicit deferral is associated with exact request-object identity and remains process-local.

Preserve its registration, batching, deduplication, flush, discard, and concurrent-call semantics.

Only an application-owned transaction boundary can establish when flush or discard is appropriate.

An ambiguous transaction outcome must not trigger speculative flush, discard, or mutation replay.

A fulfilled transaction method alone must not be presented as universal proof of database commit.

Delivery failure after commit does not roll back business data.

Do not claim durable, exactly-once, or generic post-commit delivery.

## HTTP dispatcher

Require explicitly configured named targets.

Preserve exact source/type filter matching and apply filters before batching.

Explicit target selection must not bypass configured filters.

Keep target configuration instance-scoped.

Preserve event and delivery identities across retries of the same target chunk.

Sign the exact serialized body and refresh the signature timestamp for each attempt.

Never transmit or log signing keys.

Bound event counts, body sizes, attempt timeouts, retry counts, backoff, concurrency, and overall dispatch deadlines.

The overall deadline includes dispatch preparation.

Do not follow redirects automatically or weaken production HTTPS requirements.

Preserve ambiguous outcomes when remote side effects cannot be excluded.

Intentional no-delivery must remain distinguishable from accepted delivery.

One failed destination must not prevent independent destinations from reporting their outcomes.

## HTTP consumers

Authenticate raw request bytes before JSON parsing.

Preserve Standard Webhooks signature and timestamp validation.

Apply request body, read-time, and event-count limits before application effects.

Validate CloudEvents envelopes and locally configured schemas.

Reject conflicting duplicate event identities.

Request-local deduplication is not persistent replay protection.

Source allowlists are not independent sender authentication.

Do not expose incoming event bodies or signing secrets in receiver diagnostics.

Sanitize public error responses.

Preserve framework independence of the shared HTTP receiver.

## Next.js consumer

Keep declaration, planning, and execution responsibilities separate.

Declarative arrays are tag-only. Paths require explicit path descriptors.

Preserve native route scope on uncalled tuple-path helper references.

Retain literal template inference and validate required parameters.

Preserve tag length handling, path safety constraints, and profile conflict detection.

Plan and validate the entire request before cache operations.

Expand Resource Change V1 before/after snapshots independently.

Affected resources use declarative rules only.

Keep programmable resolvers synchronous and side-effect-free.

Custom executors run before dependent native operations.

Preserve per-plan failure isolation, operation budgets, native-operation deduplication, and cooperative cancellation.

Do not deduplicate custom operations unless the public contract explicitly changes.

Use native Next.js cache APIs and profiles.

Do not claim synchronous route regeneration, external CDN invalidation, browser refresh, or cross-instance coordination.

## Verification

Use Bun and the repository's existing scripts.

| Command | Purpose |
| --- | --- |
| `bun run format` | Check formatting |
| `bun run lint` | Lint source |
| `bun run typecheck` | Build and check TypeScript contracts |
| `bun run knip` | Check dependencies and unused code |
| `bun run check:boundaries` | Enforce architecture boundaries |
| `bun run test` | Run source, unit, contract, and documentation tests |
| `bun run test:integration` | Run Payload integration tests |
| `bun run test:integration:postgres` | Run PostgreSQL transaction and localization tests |
| `bun run build` | Build distribution files |
| `bun run verify:package` | Validate package metadata and published type contracts |
| `bun run test:consumer-smoke` | Verify packed-package consumer behavior |
| `bun run check` | Run the combined package verification suite |

Use focused tests for the changed behavior before broader verification.

Protect existing regression tests. Do not weaken assertions to make a failing implementation pass.

Use disposable databases and task-owned fixtures for integration tests.

Never run destructive database or fixture operations against production data.

Distinguish source-level tests from packed-package tests and production-runtime verification.

Do not report a verification as passed unless it actually completed successfully.

Preserve the exact artifact verification boundary when making packaging changes.

## Examples and performance

The `example/` applications exercise the public package API.

Follow their nested Next.js agent instructions when editing them.

Do not replace real integration scenarios with mocks merely to obtain passing checks.

Performance measurements must identify their workload, timing boundary, environment, sample count, and available artifact provenance.

Do not attribute candidate measurements to a published package without evidence.

Do not combine unrelated mutation, HTTP delivery, and cache regeneration measurements into a fabricated end-to-end result.

Preserve enough methodology and provenance to interpret reported measurements, and report limitations of sampled memory and bounded benchmark workloads.

## Documentation

`README.md` is the canonical consumer documentation.

`PERFORMANCE.md` contains measurements, methodology, provenance, and reproduction instructions.

`SECURITY.md` contains the vulnerability-reporting policy.

`CHANGELOG.md` preserves release history.

`example/README.md` contains playground instructions.

Keep package documentation aligned with actual source, declarations, tests, and packaged files.

Do not add duplicate integration guides, historical architecture specifications, or migration documents without an explicit requirement.

Use practical examples based on the actual public API.

Never document unsupported features or unverified guarantees.
