# Cache tags and paths

`defineCache()` creates typed helpers for cache instrumentation and event rules. Nested declaration keys organize those helpers; they never change rendered values.

## Recursive tags

```ts
tags: {
  articles: {
    list: 'articles:[locale]',
    detail: 'article:[id]',
    route: 'article-route:[locale]:[slug]',
  },
  categories: {
    list: 'categories:[locale]',
  },
  commerce: {
    products: {
      list: 'products:[locale]',
      detail: 'product:[id]',
    },
  },
}
```

Use the generated helpers directly:

```ts
cache.tags.articles.detail({ id: '42' })
cache.tags.commerce.products.detail({ id: '123' })
```

They render `article:42` and `product:123`. Group names do not add prefixes. Every placeholder is required by the helper's inferred TypeScript signature. Static tags need no parameters.

Prefer stable entity tags such as `article:[id]`. Translated views can share this tag for content and related metadata when the application attaches it to those cache entries. Use route-specific tags for locale and slug dependencies.

## Recursive paths

Declare a string for a concrete URL template. Declare a tuple for a literal Next.js route pattern and scope:

```ts
paths: {
  articles: {
    home: '/',
    detail: '/[locale]/articles/[slug]',
    all: ['/[locale]/articles/[slug]', 'page'],
    layout: ['/[locale]/articles', 'layout'],
  },
}
```

`cache.paths.articles.detail({ locale: 'pl', slug: 'hello' })` renders `/pl/articles/hello` and calls `revalidatePath()` without a scope. The tuple pattern stays literal and calls `revalidatePath(pattern, 'page' | 'layout')`. Path values are case-sensitive. Concrete paths do not receive an inferred scope. Paths do not accept tag profiles.

## Recursive event rules

Rules use exact CloudEvents type strings. Plain objects group rules; only leaf event keys match:

```ts
rules: ({ tags, paths }) => ({
  payload: {
    content: {
      'payload.collection.articles': [
        tags.articles.detail,
        paths.articles.detail,
      ],
    },
  },
})
```

The `payload.content` keys do not become part of the match. Duplicate event types declared in different groups fail configuration. Use `rule({ tags, paths })` when an object descriptor must be distinct from a group.

## Native tag profiles

Set one global default at `config.tags.profile`. The library defaults to `{ expire: 0 }`. For a local override, group only tag helpers under `[profile, tagReferences]`:

```ts
rules: ({ tags }) => ({
  'payload.collection.articles': [
    tags.articles.detail,
    ['max', [tags.articles.list, tags.categories.list]],
    [{ expire: 0 }, [tags.articles.route]],
  ],
})
```

Each grouped reference becomes one `revalidateTag(tag, profile)` call. Paths are invalidated separately. The native named profile passes through unchanged. If a tag resolves more than once with conflicting profiles, planning fails instead of choosing by rule order.

`cacheLife()` controls how long Next.js caches data. `revalidateTag()` controls on-demand invalidation. These settings are separate.

## Before, after, and affected resources

For Resource Change V1 events, declarations expand independently against `before`, `after`, and each matching affected resource. A slug change invalidates both old and new route values. Values from different snapshots are never combined. Missing required placeholders fail planning.

Use a programmable rule for arrays, category ancestry, previous/current relationships, or application-specific projections. Affected resources activate declarative rules only.

See the [Next.js consumer](../consumers/next.md) for schemas, programmable rules, and operation planning.
