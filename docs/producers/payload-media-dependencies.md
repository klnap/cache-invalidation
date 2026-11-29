# Payload media dependencies

The Payload producer discovers supported collection and global fields that reference an upload. When media changes, it emits the media event with affected public representations so consumers can apply their normal declarative rules.

## Configure uploads

The plugin uses the only upload collection or an upload collection named `media`. If neither rule identifies one collection, pass the collection explicitly:

```ts
cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { articles: true },
  dispatcher: { targets: { website: target } },
  media: mediaCollection,
})
```

An explicit configuration can set media collection exclusions:

```ts
media: { collection: mediaCollection, excludeFields: ['updatedAt'] }
```

Dependent collections and globals must be enabled in central `collections` or `globals`, or through local `custom.cacheInvalidation`. Local `false` and `{ enabled: false }` disable discovery for that resource. Their projection controls the affected data sent to the consumer.

## Trigger behavior

- Media updates resolve current dependents after the write.
- Media deletes resolve dependents before the row is removed.
- Creates do not change existing media dependencies.
- The media event includes its own public before/after snapshots. Each affected resource contains its own event type and projected public data.

Payload media `alt` changes are localized. A localized change affects locales whose effective representation changes. Shared media fields can affect multiple locales. Configured exclusions are ignored during relevant-change comparison.

## Supported relationships

Discovery follows configured Payload field structures for single upload or relationship references and `hasMany` references, including supported group, row, collapsible, tabs, and array fields. It does not recursively traverse arbitrary relationships, rich text, JSON, joins, polymorphic references, or block fields. Check current resolver behavior before relying on a field shape outside those structures.

The relationship scan is bounded to supported configured references and the changed media ID. It does not build a universal dependency graph.

## Resolution failures

Each resolved dependent is read again through Payload's normal access control and field visibility before serialization. A failed safe read is logged and omitted; raw privileged documents are not used as fallback. If some discovery scopes fail, successfully resolved dependents can still be dispatched and failures are logged. Saves remain fail-open. Failed scopes are not retried.

Collection queries paginate through matching records. Concurrent writes can affect what the scan observes. This integration does not promise a transactionally consistent dependency snapshot or bounded total traversal time.
