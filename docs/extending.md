# Extending revalidation

The package exposes framework-independent CloudEvents contracts and public integration
boundaries. Built-in integrations cover Payload event production, HTTP delivery, and Next.js
cache invalidation. Other integrations remain application-owned.

## Extension points

- [Custom producers](producers/custom.md) emit arbitrary CloudEvents. Resource Change V1 is optional.
- [Custom dispatchers](dispatchers/custom.md) implement the public `Dispatcher` contract.
- [Custom consumers](consumers/custom.md) own transport security, validation, planning, and effects.
- [Next.js rules](consumers/next.md) map event types to cache operations and can validate custom event schemas.

## Application-owned indexing

For commerce or search, the application owns projection, indexing, completion, revisions, and
idempotency. Emit an event after the public projection is ready. Do not invalidate frontend data
when a source system only queued indexing work. See [custom schemas and rules](consumers/next.md#custom-schemas-and-programmable-rules).

Custom execution is awaited in the request, uses bounded cooperative cancellation, and is not a
durable job system. See [reliability](reliability.md).

## Payload orderable hooks

Use the exported `cacheInvalidationOrderableHooks` integration when its transaction callback contract
applies. Ordinary Payload hooks do not gain post-commit guarantees. See [Payload](producers/payload.md).
