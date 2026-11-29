# Next.js consumer

The Next.js integration separates reusable cache rules from endpoint authentication. It requires Next.js `>=16.4.5 <17`.

## Define cache rules

Keep the definition in a server-only module:

```ts
// src/cache.ts
import 'server-only'
import { defineCache } from '@klnap/revalidation/consumers/next'

export const cache = defineCache({
  tags: {
    articles: 'articles:[locale]',
    article: 'article:[id]',
    articleRoute: 'article-route:[locale]:[slug]',
  },
  paths: {
    article: '/[locale]/articles/[slug]',
    localizedLayout: ['/[locale]', 'layout'],
  },
  rules: ({ tags, paths }) => ({
    'payload.collection.articles': [
      [tags.articles, 'max'],
      tags.article,
      tags.articleRoute,
      paths.article,
      paths.localizedLayout,
    ],
  }),
})
```

`defineCache()` does not read environment variables, require a secret, create a route, or perform network work. It returns typed `cache.tags.*` and `cache.paths.*` helpers.

## Add the Route Handler

```ts
// app/api/revalidate/route.ts
import { revalidationHandler } from '@klnap/revalidation/consumers/next'
import { cache } from '@/cache'

export const POST = revalidationHandler({
  config: cache,
  secret: process.env.REVALIDATION_SECRET!,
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
  cacheTag(cache.tags.article({ id }))
  return loadArticle(id, locale)
}
```

The library does not add tags to application caches automatically. Every cache dependency that should respond to a tag must use it.

## Tags, paths, and profiles

Static templates create static helper values. Dynamic templates create helpers whose required bracketed parameters are inferred from the string. Generated tag and path values are validated before native operations run.

String path declarations are templates for concrete paths. A tuple such as `['/[locale]', 'layout']` declares a literal Next.js route pattern and native scope. The tuple pattern is not interpolated. Concrete paths have no inferred scope.

Profiles use the native second argument accepted by `revalidateTag()`: a named string or `{ expire?: number }`. The default is `{ expire: 0 }`. Precedence is per-tag tuple, rule profile, global `profile`, then the default. The consumer does not map or order profile names. Conflicting profiles for one effective tag fail planning before operations execute.

`cacheLife()` controls cache lifetime. `revalidateTag()` requests on-demand invalidation. They are separate Next.js settings.

## Declarative rules

Rules are keyed by exact CloudEvents type. Arrays are shorthand for tag operations; objects may declare tags, paths, and a rule profile:

```ts
rules: ({ tags }) => ({
  'payload.collection.articles': [tags.articles, tags.article],
  'payload.global.navigation': [tags.navigation],
})
```

For Resource Change V1 data, each snapshot expands independently. Before and after route values are both invalidated. Matching `affected` records expand against their own type and data, but do not run programmable resolvers or custom operations. Missing parameters, unsafe values, invalid paths, and operation-limit excess fail planning.

## Programmable rules and schemas

Add a Standard Schema V1 validator locally by event type. Resolver `data` is inferred from that schema:

```ts
defineCache({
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

Without a schema, event data remains `unknown`. Resource Change V1 is another optional locally trusted contract identified by its `dataschema` URI. The consumer never fetches remote schemas.

Use programmable rules for arrays, previous/current relationships, materialized paths, and application-specific projections. Declarative expansion does not infer Cartesian products from arbitrary data.

## Custom execution

A programmable rule can return application-owned operations for configured executor names. These operations run before that rule's dependent tag and path operations. A failure skips those dependent operations and returns a failed delivery response. Execution is bounded and receives a cooperative `AbortSignal`; it cannot forcibly stop arbitrary JavaScript or reverse an external side effect. It is an operation hook, not a workflow engine.

Affected resources never invoke custom execution. See [reliability](../reliability.md) for execution outcomes and limits.

## Localization and stable IDs

Prefer a stable entity tag such as `article:[id]` across translations. Use locale and route data for route-specific tags or paths. All translated representations can share the entity tag, but application caches must actually apply that tag to content and dependent metadata.

## Native behavior

The handler calls `revalidateTag(tag, profile)` and `revalidatePath(path, type?)`. It does not use `updateTag()`, which is for Server Actions. Invalidation does not immediately regenerate every page or refresh every open browser. Next.js and its cache handler own distributed cache coordination; external CDN invalidation is separate.

## Limits and outcomes

The handler checks request size and event count, authenticates before parsing, validates and plans the full request before cache operations, deduplicates `(source, id)` identities, and rejects conflicting content under one identity. Valid unhandled types are reported as ignored. Invalid recognized contracts fail the request. HTTP responses do not expose internal error details.

Configure `allowedSources` when the endpoint should accept only known source URIs. A shared signing secret still authenticates every holder of that secret; a source allowlist does not identify which holder sent a request.
