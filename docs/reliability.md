# Reliability

Revalidation has separate stages: a producer captures a change, a dispatcher delivers it, a consumer plans operations, and the cache API performs invalidation. Success at one stage does not guarantee success at the next.

## Delivery

The built-in HTTP dispatcher uses bounded retries and a total deadline. It reports per-target outcomes but has no persistent queue. Retries can deliver duplicates. Process exit, prolonged outages, or an expired deadline can lose an event.

Event IDs remain stable across retries. The Next.js handler suppresses repeated `(source, id)` identities inside one request and rejects conflicting content under a repeated identity. It does not persist replay history across requests or restarts.

## Payload transaction timing

Ordinary collection and global hooks run before Payload commits their transaction. Deferred best-effort delivery does not prove commit ordering. An event may be delivered for a write that later rolls back, or trigger cache repopulation before the write is visible.

The orderable integration defers through its transaction owner's `onCommitted` and `onRolledBack` callbacks. This timing applies only when that host integration owns the transaction and invokes those callbacks as expected. It does not make unrelated Payload hooks post-commit.

Payload snapshot or dependency read failures are logged and do not reject the save. The affected event or resource may be omitted. Failed reads are never represented as a genuine `null` snapshot. Media dependency discovery dispatches successful resolutions when other scopes fail, then logs failed scopes; it does not retry them.

## Consumer execution

The Next.js handler validates and plans the full request before executing operations. Planning is preflighted, but execution is not atomic. A cache API can fail after earlier operations completed.

Application-owned operations run before their dependent tag and path operations. If one fails, those dependent cache operations are skipped and the handler returns an error. `AbortSignal` is cooperative: it cannot forcibly stop arbitrary JavaScript, cancel every external service, or roll back side effects.

## Next.js cache semantics

The consumer calls native `revalidateTag(tag, profile)` and `revalidatePath(path, type?)`. The default tag profile `{ expire: 0 }` requests immediate expiration; a later server read may regenerate the data. A profile such as `'max'` may serve stale data while revalidation runs.

Path invalidation targets a route or route pattern. It does not regenerate every matching page immediately, refresh every open browser, or invalidate an external CDN. Next.js and its cache handler own distributed cache coordination.

`cacheLife()` sets cache lifetime. On-demand invalidation is a separate operation. Neither profile configuration nor cache lifetime repairs lost event delivery or proves that an upstream index is current.

## Guarantees

The package does not provide exactly-once delivery, durable delivery, global ordering, transactional webhook dispatch, atomic cache invalidation, or a workflow engine. Applications that require those guarantees must own the corresponding queue, transaction, revision, and recovery mechanisms.
