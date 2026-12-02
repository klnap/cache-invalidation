# Payload integration

`cacheInvalidation()` is an opt-in Payload producer for public collection and global changes. It requires Payload `>=3.94.1 <4` and a `Dispatcher`; compose HTTP delivery with `http()` as shown in the [quick start](../README.md#choose-an-integration).

## Opt in resources

Collections and globals are disabled unless selected in plugin configuration or on the resource itself:

```ts
cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { products: true, media: true },
  globals: { navigation: true },
  dispatcher,
})
```

The central maps accept `true` or a partial options object. A local `custom.cacheInvalidation: false` disables that resource; `true` enables it; an object overrides only the provided central options. Local `enabled: false` disables it. Collections default to `afterChange` and `afterDelete`; globals support `afterChange` only.

```ts
{
  slug: 'products',
  custom: {
    cacheInvalidation: {
      hooks: ['afterChange'],
      excludeFields: ['updatedAt'],
      filter: ({ before, after }) => before?.status !== after?.status,
      projection: ({ data }) => ({ id: data.id, slug: data.slug }),
    },
  },
}
```

`excludeFields` affects public-state change comparison. `filter` decides whether a detected change emits an event. `projection` controls emitted data after the full public representation has been compared; it does not control access and must not be used to remove fields for security.

## Public state and publication

The adapter emits its own CloudEvents with exact types `payload.collection.<slug>` and `payload.global.<slug>`. Their data follows the package's Resource Change V1 contract; this is not a native Payload event format. The producer tracks representations readable under anonymous Payload access control. It reads each with `overrideAccess: false`, hidden fields disabled, depth zero and the active transaction context. It does not serialize privileged `doc` or `originalDoc` values or fall back to them if a read fails. This can require two additional database reads; they preserve public visibility.

With drafts enabled, draft creation, draft-only edits and autosave do not represent public changes. First publication changes public absence to a representation; unpublication and deletion of a published resource change it to absence. Updates to published content compare old and new public state. An access error, timeout or failed read is not interpreted as deletion; the event is omitted and the failure is logged. Normal Payload writes remain fail-open.

## Localization

The producer compares effective public representations for the configured locales using Payload's fallback settings. Snapshots retain locale context. A shared-field update or fallback-source change can affect several locale representations; a locale-specific update affects locales whose effective public values changed. Missing translations, fallback and publish-all behavior follow the Payload configuration. One document operation can result in zero, one or several locale changes. Consumers should attach locale-specific cache tags and routes when their cache separates locales.

## Media dependencies

Media-dependent discovery is opt-in. The plugin chooses the only upload collection, or an upload collection whose slug is `media`; specify `media` when that choice is ambiguous. `media` accepts a Payload collection configuration object, or an object containing it and optional comparison exclusions:

```ts
import type { CollectionConfig } from 'payload'

const Media: CollectionConfig = {
  slug: 'assets',
  upload: true,
  fields: [{ name: 'alt', type: 'text' }],
}

cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { products: true, assets: true },
  media: { collection: Media, excludeFields: ['updatedAt'] },
  dispatcher,
})
```

The plugin discovers references in its supported direct upload/relationship field structures, including groups, rows, collapsible fields, tabs and arrays. It is not a general relationship graph: arbitrary relations, rich text, JSON, joins, polymorphic references and blocks are outside the discovery contract. Media updates discover dependents after the write; deletion discovers them before removal. Dependent public reads reapply Payload access control. Pagination retains completed pages when a later page fails, reports the incomplete scope and does not retry it. Concurrent edits can affect discovery; it is not a transactionally consistent reverse index.

A dependency is carried inside the top-level media CloudEvent as an affected resource. HTTP target filters match only that event's own `source` and `type`; they do not route it as a product event. A consumer that needs media-driven product invalidation must accept the relevant media event and plan from its affected resources. See [Next.js affected-resource rules](next.md#resource-change-expansion).

## Transaction timing

Ordinary Payload hooks run before the database transaction commits. The automatic path schedules delivery after a fixed one-second delay, which is not evidence of commit. A receiver can invalidate, read the old database value and refill its cache before the write commits; delivery can also occur before rollback. The automatic mode is best effort, and process exit or suspension can lose scheduled work.

For stronger ordering, the application must own the outermost transaction and resolve its final outcome before acting on the pending events. Attach deferral to that transaction's request, use the same request for its mutations, then exhaustively handle the resolved outcome:

```ts
import { deferCacheInvalidationUntilCommit } from '@klnap/cache-invalidation/producers/payload'

type Outcome = 'committed' | 'rolled-back' | 'unknown'

const pending = deferCacheInvalidationUntilCommit(req)
const outcome: Outcome = await applicationTransactionOwner.run(req, async (transactionReq) => {
  if (transactionReq !== req) {
    throw new Error('The transaction must use the exact request object registered for deferral')
  }
  await payload.update({
    collection: 'products',
    id,
    data: { title },
    req,
    overrideAccess: false,
  })
})

switch (outcome) {
  case 'committed':
    return pending.flush()
  case 'rolled-back':
    pending.discard()
    return
  case 'unknown':
    retainPrivately({ req, pending })
    return
  default: {
    const exhaustive: never = outcome
    return exhaustive
  }
}
```

`applicationTransactionOwner.run()` and `retainPrivately()` are application-owned placeholders, not package APIs. Deferral is keyed by exact request-object identity: the object passed to `deferCacheInvalidationUntilCommit()` must be the same object passed to every opted-in mutation. The identity guard above makes that requirement explicit. The transaction owner must not replace an existing `req.transactionID`; it passes the same authenticated request through nested operations and clears only a transaction ID it created after resolving its outcome. Do not expose request or pending state in an HTTP response. An unknown outcome stays private and must not be flushed, discarded, or followed by replaying the business mutation.

If the application needs to resolve an ambiguous acknowledgement after process-local state is lost, it needs durable application-owned evidence in the same transaction, such as a receipt with a unique operation ID. Deny ordinary create, read, update and delete access to that collection, hide it from the admin UI, and permit receipt writes or reads only through explicit privileged maintenance code. Retain each receipt until no unresolved transaction or recovery operation can depend on it; cleanup itself must use an authoritative policy. Receipt presence on the primary database can prove that transaction committed. Receipt absence alone does not prove rollback while the transaction might still be open.

Register the receipt collection in Payload, but leave it out of the producer's opted-in collections. Deny every ordinary mutation and read:

```ts
import type { CollectionConfig } from 'payload'

const OperationReceipts: CollectionConfig = {
  slug: 'cache-operation-receipts',
  admin: { hidden: true },
  access: {
    create: () => false,
    read: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [{ name: 'operationId', type: 'text', required: true, unique: true }],
}
```

Write a receipt with `overrideAccess: true` only from the transaction owner, using the same transaction request as the business mutation. Use a fresh unique ID for each logical operation. A later update or deletion of the business document does not erase the separate receipt. A receipt records transaction evidence; it does not persist the CloudEvent. Crash-safe recovery also requires application-owned persistence of the event or sufficient operation data to reconstruct it without repeating the mutation.

In Payload 3.94.1's PostgreSQL adapter, the `commitTransaction()` implementation catches the Drizzle transaction promise failure and then attempts rollback; `rollbackTransaction()` also settles through that caught promise. A fulfilled method promise therefore does not independently prove commit or rollback. The application-specific resolver must use authoritative primary-database evidence and adapter-specific transaction state; otherwise return `unknown`. A rejected call is not a reason to retry the mutation. `flush()` reports delivery outcomes but is not durable: a crash after commit and before flush can lose events, and delivery failure does not undo committed data. See the [README security and reliability contract](../README.md#security-and-reliability).
