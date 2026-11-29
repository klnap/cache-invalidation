# Payload CMS producer

The Payload integration emits CloudEvents describing changes to public collection and global representations. It requires Payload `>=3.94.1 <4`.

## Configure the producer

```ts
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'

export default buildConfig({
  plugins: [
    cacheInvalidation({
      source: 'https://cms.example.com',
      collections: {
        articles: true,
        categories: true,
      },
      dispatcher: {
        targets: {
          website: {
            url: process.env.CACHE_INVALIDATION_URL!,
            secret: process.env.CACHE_INVALIDATION_SECRET!,
          },
        },
      },
    }),
  ],
})
```

`source` must be a stable absolute URI for this Payload deployment. Each HTTP target needs a destination URL and Standard Webhooks secret. The plugin also accepts an explicit `http()` dispatcher or an application-owned `Dispatcher`.

Payload events omit the optional CloudEvents `dataschema` by default. Set the plugin-level `dataschema` option to attach an application-owned absolute URI to all emitted events.

## Opt in centrally or locally

Collections and globals are opt-in. Central configuration uses `collections` and `globals`:

```ts
cacheInvalidation({
  source: 'https://cms.example.com',
  collections: {
    articles: true,
    products: { projection: ({ data }) => ({ id: data.id, sku: data.sku }) },
  },
  globals: { navigation: true },
  dispatcher: { targets: { website: target } },
})
```

A collection or global can set `custom.cacheInvalidation` locally:

```ts
export const Articles: CollectionConfig = {
  slug: 'articles',
  custom: { cacheInvalidation: true },
  fields: [],
}
```

Local configuration overrides the central entry. Local `false` disables it. Local `true` enables it. A local options object overrides fields it supplies and inherits other central fields.

Supported options include:

- `enabled`: disable a configured resource.
- `hooks`: collection `afterChange` and `afterDelete`; globals support `afterChange`.
- `filter`: decide whether a public before/after change produces an event.
- `projection`: select fields to send after full public-state comparison.
- `excludeFields`: ignore fields when detecting relevant public changes.
- `orderField`: select the order field for orderable collections.

## Public snapshots and lifecycle

Payload events use exact event types such as `payload.collection.articles` and `payload.global.navigation`. Each event uses Resource Change V1 data:

```json
{
  "operation": "update",
  "before": {
    "id": "42",
    "locale": "pl",
    "slug": "old-article",
    "title": "Old title"
  },
  "after": {
    "id": "42",
    "locale": "pl",
    "slug": "new-article",
    "title": "New title"
  }
}
```

Payload events omit CloudEvents `dataschema` by default. To attach application-owned schema metadata to every event from this producer, set `dataschema` to an absolute URI in the plugin options. The consumer still selects validators only from local event-type configuration and never fetches remote schemas. Snapshots contain eligible public representation data; localized snapshots contain `locale` inside the snapshot. Relation reads default to depth zero. The producer uses Payload read access and field visibility rather than serializing privileged hook documents.

`before` is captured before the write. `after` is read from the published representation. `null` means that representation did not exist. A failed or unknown read is logged and prevents the event from being emitted; it is not converted to `null`.

For draft-enabled resources, draft creation and draft-only edits leave the public representation unchanged. First publication changes `null` to a public snapshot. Unpublishing changes a public snapshot to `null`. Deleting a public representation changes its snapshot to `null`. Autosave is skipped. A later publish of an already-public resource compares the old and new public state.

## Filter and projection

Comparison uses full public state before projection. A title change can emit an event even when the projection contains only an ID and slug.

```ts
custom: {
  cacheInvalidation: {
    filter: ({ before, after }) => before?.title !== after?.title,
    projection: ({ data }) => ({
      id: data.id,
      locale: data.locale,
      slug: data.slug,
      categories: data.categories,
      mpath: data.mpath,
    }),
  },
}
```

Filter and projection are independent. Use filter to decide whether to emit. Use projection to limit event data. Do not project secrets or fields the receiving application should not access.

## Localization and fallback

The producer compares each locale's effective published representation, including Payload's configured default-locale fallback when localization fallback is enabled. A shared-field change can affect several locales. A localized field change affects representations whose effective value changed. A fallback source change can therefore affect locales that inherit that value.

Stable-ID tags can group translations:

```ts
article: 'article:[id]'
articleRoute: 'article-route:[locale]:[slug]'
```

All locale variants can share `article:[id]` for article content and related metadata. Application caches must use that tag; the producer does not instrument cache reads.

## Media and orderable resources

Media changes keep the built-in relationship discovery behavior. The event carries the media resource's own snapshots and affected records for dependent collections or globals. Dependents activate declarative rules for their own event types. See [media dependencies](./payload-media-dependencies.md).

Orderable changes preserve the integration's neighbor detection and represent affected neighbors in the event. The package does not build a general relationship graph.

## Failure and transaction timing

Payload saves fail open when snapshot acquisition or HTTP delivery fails; the failure is logged and the save continues. Ordinary collection/global hooks run before database commit. A delivered event may race a later rollback or let a consumer repopulate stale data. The package does not guarantee post-commit delivery. See [reliability](../reliability.md).
