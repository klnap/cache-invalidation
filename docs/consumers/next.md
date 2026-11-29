# Next.js consumer

The Next.js integration maps exact CloudEvents types to native cache operations. It requires Next.js `>=16.4.5 <17`.

## Define cache rules

Keep the definition in a server-only module:

```ts
// src/cache.ts
import 'server-only'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const cache = defineCache({
  config: {
    tags: {
      profile: { expire: 0 },
    },
  },
  tags: {
    articles: {
      list: 'articles:[locale]',
      detail: 'article:[id]',
      route: 'article-route:[locale]:[slug]',
    },
    categories: {
      list: 'categories:[locale]',
    },
  },
  paths: {
    articles: {
      detail: '/[locale]/articles/[slug]',
    },
  },
  rules: ({ tags, paths }) => ({
    payload: {
      content: {
        'payload.collection.articles': [
          tags.articles.detail,
          tags.articles.route,
          tags.articles.list,
          paths.articles.detail,
        ],
      },
    },
  }),
})
```

The simple form needs no `config`, `paths`, schemas, or helper:

```ts
const cache = defineCache({
  tags: { article: 'article:[id]' },
  rules: ({ tags }) => ({
    'payload.collection.articles': [tags.article],
  }),
})
```

`defineCache()` returns nested `cache.tags.*` and `cache.paths.*` helpers. Group names organize the application API; they do not prefix rendered values.

## Add the Route Handler

```ts
// app/api/invalidate/route.ts
import { cacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '@/cache'

export const POST = cacheInvalidationHandler({
  config: cache,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
})
```

The handler verifies Standard Webhooks authentication against the received body. A missing or empty secret fails during handler construction. Keep the secret on the server.

## Tag cached data

Use Next.js native `cacheTag()` where cached data is produced:

```ts
import { cacheTag } from 'next/cache'
import { cache } from '@/cache'

export async function getArticle(id: string, locale: string) {
  'use cache'
  cacheTag(cache.tags.articles.detail({ id }))
  return loadArticle(id, locale)
}
```

Next.js 16 requires `cacheComponents: true` in `next.config.ts` to use `cacheTag()` and the `use cache` directive.

The library does not add tags to application caches. Every cache dependency that should respond to a tag must use it.

## Recursive tags

Tags can be nested as deeply as needed. Every leaf string creates a helper with inferred template parameters:

```ts
tags: {
  pages: {
    list: 'pages:[locale]',
    detail: 'page:[id]',
  },
  commerce: {
    products: {
      list: 'products:[locale]',
      detail: 'product:[id]',
    },
  },
}
```

```ts
cache.tags.pages.detail({ id: '42' })
cache.tags.commerce.products.detail({ id: '123' })
```

The second helper renders `product:123`; the nesting does not change its value. Static declarations need no arguments. Dynamic helpers require every declared placeholder.

## Recursive paths

Use a string for a concrete URL template and a native tuple for a literal route pattern with scope:

```ts
paths: {
  articles: {
    detail: '/[locale]/articles/[slug]',
    all: ['/[locale]/articles/[slug]', 'page'],
    layout: ['/[locale]/articles', 'layout'],
  },
}
```

`cache.paths.articles.detail({ locale: 'pl', slug: 'hello' })` produces `/pl/articles/hello`. Tuple route patterns stay literal and call native `revalidatePath(pattern, 'page' | 'layout')`. Concrete paths do not receive an inferred scope. Paths do not accept profiles.

## Recursive rules

Plain objects group declarations. Exact event-type leaf keys match CloudEvents `type` values; group names do not participate in matching:

```ts
rules: ({ tags }) => ({
  // These groups use declarations under tags.commerce and tags.museum.
  payload: {
    commerce: {
      'payload.collection.products': [tags.commerce.products.detail],
    },
    museum: {
      'payload.collection.exhibitions': [tags.museum.exhibitions.detail],
    },
  },
  custom: {
    indexing: {
      'catalog.product.indexed': [tags.commerce.products.detail],
    },
  },
})
```

Flat and nested rules can coexist. Duplicate event types across groups are configuration errors. A plain object is always a group, not a rule descriptor.

Use the optional `rule()` helper to mark an advanced descriptor explicitly:

```ts
rules: ({ tags, paths, rule }) => ({
  payload: {
    content: {
      'payload.collection.articles': rule({
        tags: [tags.articles.detail, tags.articles.route],
        paths: [paths.articles.detail],
      }),
    },
  },
})
```

The helper accepts `tags` and `paths`; it does not execute operations or change matching.

## Profiles

Profiles use the native second argument to Next.js `revalidateTag(tag, profile)`. Configure a global default in `config.tags.profile`; the library default is `{ expire: 0 }`:

```ts
config: {
  tags: {
    profile: 'max',
  },
},
```

Use the only profile tuple form, `[profile, tagReferences]`, to override one or more tags:

```ts
defineCache({
  tags: {
    articles: {
      detail: 'article:[id]',
      list: 'articles:[locale]',
      route: 'article-route:[locale]:[slug]',
    },
    categories: { list: 'categories:[locale]' },
  },
  rules: ({ tags }) => ({
    'payload.collection.articles': [
      tags.articles.detail,
      ['max', [tags.articles.list, tags.categories.list]],
      [{ expire: 0 }, [tags.articles.route]],
    ],
  }),
})
```

Every profile group expands to individual tag operations. Groups accept tag helpers only, not paths. Per-operation profiles override `config.tags.profile`, then `{ expire: 0 }` applies. Conflicting profiles for the same rendered tag fail before execution. Named values pass through unchanged; the package does not rank or translate them.

`cacheLife()` configures cache lifetime. `revalidateTag()` requests on-demand invalidation. These are separate Next.js settings.

## Custom schemas and programmable rules

Register schemas locally by event type. Rule callback data is inferred from the schema output:

```ts
import * as v from 'valibot'

const inventorySchema = v.object({ productId: v.string() })

const cache = defineCache({
  schemas: {
    'com.example.inventory.updated': inventorySchema,
  },
  tags: {
    product: 'product:[id]',
  },
  rules: ({ tags }) => ({
    'com.example.inventory.updated': ({ data }) => ({
      tags: [tags.product({ id: data.productId })],
    }),
  }),
})
```

Without a local schema, custom event data remains `unknown`. Built-in Payload resource-change events are validated locally based on their event-type contract. For a custom producer, register `resourceChangeV1DataSchema` under the exact event type to opt into before/after and affected-resource expansion. `dataschema` is optional metadata and never selects or downloads a schema; the consumer never fetches remote schemas.

When several schemas are configured, use `on(type, resolver)` where a programmable rule needs the exact output for one event type:

```ts
rules: ({ tags, on }) => ({
  'catalog.product.indexed': on('catalog.product.indexed', ({ data }) => ({
    tags: [tags.product({ id: data.productId })],
  })),
})
```

Use programmable rules for arrays, previous/current relationships, materialized paths, and application-specific projections. Declarative expansion does not infer Cartesian products from arbitrary data.

For Resource Change V1, the consumer resolves `before` and `after` independently. A changed slug invalidates both old and new route values. Matching `affected` records use their own type and data, but activate declarative rules only.

## Custom execution

A programmable rule can return application-owned operations for configured executor names. These run before that rule's dependent tag and path operations. Failure skips those dependent operations and returns a failed delivery response. Execution is bounded and receives a cooperative `AbortSignal`; it cannot forcibly stop arbitrary JavaScript or reverse external side effects. This is an operation hook, not a workflow engine.

Affected resources never invoke custom execution. See [reliability](../reliability.md) for execution outcomes and limits.

## Localization and stable IDs

Prefer a stable entity tag such as `article:[id]` across translations. Use locale and route data for route-specific tags or paths. Translations can share the entity tag, but application caches must actually attach it to content and dependent metadata.

## Native behavior and security

The handler calls `revalidateTag(tag, profile)` and `revalidatePath(path, type?)`. It does not use `updateTag()`, which is for Server Functions. Route Handler invalidation marks data or paths for revalidation on a later visit; it does not immediately regenerate every page or refresh every open browser. Next.js owns distributed cache coordination; external CDN invalidation is separate.

Configure `allowedSources` when the endpoint should accept only known source URIs. A shared signing secret authenticates every holder of that secret; a source allowlist does not identify which holder sent a request.

## Request limits and outcomes

The handler checks request size and event count, authenticates before parsing, validates and plans the full request before cache operations, deduplicates `(source, id)` identities, and rejects conflicting content under one identity. Valid unhandled types are reported as ignored. Invalid recognized contracts fail the request. HTTP responses do not expose internal error details.
