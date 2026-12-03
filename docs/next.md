# Next.js integration

`defineCache()` maps event types to native Next.js cache operations. It requires Next.js `>=16.4.5 <17`. Keep the cache definition and webhook secret in server-only modules.

## Declarative rules

For Payload Resource Change V1 events, the consumer validates the built-in contract automatically. Rules are applied independently to `before` and `after`, so a changed ID, slug or other dependency can invalidate both old and new representations. Declarative rules have three forms: a tag-only array, a paths-only object, or an object containing both arrays:

```ts
import 'server-only'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const { config, tags, paths } = defineCache({
  tags: {
    product: 'product:[id]',
  },
  paths: {
    product: '/[locale]/products/[slug]',
  },
  rules: ({ tags, paths }) => ({
    'payload.collection.products': [tags.product],
    'payload.collection.product-pages': {
      paths: [paths.product],
    },
    'payload.collection.product-detail': {
      tags: [tags.product],
      paths: [paths.product],
    },
  }),
})
```

A string path template such as `'/[locale]/products/[slug]'` is expanded with snapshot values into a concrete URL. A tuple such as `['/[locale]/products/[slug]', 'page']` is a native Next.js route pattern with an explicit `page` or `layout` scope. Concrete paths have no inferred scope. Paths do not accept tag profiles.

Attach generated tags to cached data using the native Next.js API:

```ts
import { cacheTag } from 'next/cache'
import { tags } from '@/cache'

export async function getProduct(id: string) {
  'use cache'
  cacheTag(tags.product({ id }))
  return loadProduct(id) // application-owned read
}
```

If the product is addressed by locale and slug, the function arguments separate cached entries by route and locale. Attach the stable ID tag to the returned product; the concrete path rule invalidates both old and new slug paths from the event snapshots:

```ts
export async function getProduct(locale: string, slug: string) {
  'use cache'
  const product = await loadProduct(locale, slug)
  if (product) cacheTag(tags.product({ id: String(product.id) }))
  return product
}
```

Use a native route-pattern tuple only when the application intentionally needs broader invalidation than the concrete old/new paths, such as a page that depends on route membership not represented by the event. In declarative rules, pass the path helper reference directly; calling it renders a concrete path and does not preserve the tuple's route scope:

```ts
paths: { productPages: ['/[locale]/products/[slug]', 'page'] },
rules: ({ paths }) => ({
  'payload.collection.products': { paths: [paths.productPages] },
})
```

With Next.js 16 Cache Components, enable `cacheComponents: true`. Next.js recommends explicitly selecting `partialPrefetching: true` or `false` to set the framework's prefetch behavior and avoid a configuration warning. `true` enables Partial Prefetching; `false` retains legacy full-prefetch behavior, which is useful during migration. These are Next.js settings, not package requirements.

## Route Handler

The cache definition does not contain a secret. Create the Route Handler from it:

```ts
// app/api/invalidate/route.ts
import { config } from '@/cache'
import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'

export const POST = createCacheInvalidationHandler({
  config,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cms.example.com'],
})
```

Handler options are `secret`, `allowedSources`, `maxBodyBytes`, `bodyTimeoutMs`, `maxEvents`, `maxOperations`, `executionTimeoutMs`, and `logger`. Defaults are 256 KiB per body, 15 seconds to read the body, 100 events, 1,000 planned operations, and 15 seconds for application-owned execution. Limits are checked when the handler is created. HTTP signature, source policy and delivery limits are described in the [README](../README.md#http-delivery).

## Tags, paths and profiles

`tags` and `paths` are recursive plain-object groups. Group names only organize helpers. A string leaf is a template; every `[placeholder]` is required when the helper is called. Static declarations need no parameters. Tag values must satisfy Next.js length constraints. Invalid or missing template values fail planning.

The default tag profile is `{ expire: 0 }`. Set a global profile with `config: { tags: { profile } }`, or override a rule's tags with `[profile, [tagReferences...]]`:

```ts
const cache = defineCache({
  config: { tags: { profile: { expire: 0 } } },
  tags: { products: 'products', product: 'product:[id]' },
  rules: ({ tags }) => ({
    'payload.collection.products': [
      ['max', [tags.products]],
      tags.product,
    ],
  }),
})
```

Native profile names and values pass through unchanged; the library does not rank or reinterpret profiles. Conflicting profiles for the same rendered tag fail planning. `cacheLife()` controls cached-data lifetime; on-demand invalidation is separate.

## Custom schemas and programmable rules

Register an application-owned Standard Schema V1 validator by exact CloudEvents type. The event data type is inferred from its schema output. Without a local schema, custom event data remains `unknown`; `dataschema` is metadata and is never fetched. The validator implementation belongs to your application and is not a package runtime dependency.

```ts
import { productChanged } from '@/schemas/product-changed' // Application-owned Standard Schema V1 validator

const customCache = defineCache({
  schemas: { 'catalog.product.changed': productChanged },
  tags: { product: 'product:[id]', category: 'category:[id]' },
  paths: { product: '/products/[slug]' },
  rules: ({ tags, paths, on }) => ({
    'catalog.product.changed': on('catalog.product.changed', ({ data }) => ({
      tags: [
        tags.product({ id: data.id }),
        ...data.categoryIds.map((id) => tags.category({ id })),
      ],
      paths: [paths.product({ slug: data.slug })],
    })),
  }),
})
```

`productChanged` is supplied by the application using its chosen Standard Schema V1-compatible validator. `on(type, resolver)` binds a resolver to an exact event type and gives it that type's validated schema output.

Use programmable rules when cache dependencies need application-specific expansion, such as relationships or a collection of route values. The typed helpers still construct declared tags and paths. Keep resolvers synchronous and side-effect-free: they run during full-request planning. An async resolver is rejected before cache execution.

## Custom execution

When a cache operation depends on an application-owned action, a programmable rule can return a named operation and `execute` can implement it:

```ts
const cache = defineCache({
  schemas: { 'catalog.product.changed': productChanged },
  tags: { product: 'product:[id]' },
  rules: ({ tags, on }) => ({
    'catalog.product.changed': on('catalog.product.changed', ({ data }) => ({
      operations: [{ layer: 'search', value: data.id }],
      tags: [tags.product({ id: data.id })],
    })),
  }),
  execute: {
    search: async ({ value, signal }) => {
      if (typeof value !== 'string') throw new TypeError('Expected a product ID')
      await refreshSearchIndex(value, { signal }) // application-owned operation
    },
  },
})
```

The matching executor runs before its rule's dependent tag/path invalidations. If it fails, those dependent invalidations are skipped. The handler plans and validates the complete batch before execution, but execution across application systems and Next.js cache APIs is not atomic. Cancellation is cooperative; the library cannot undo completed effects. A retried webhook can repeat application-owned work, so use application-level idempotency where needed.

## Resource Change expansion

For Payload `payload.collection.*` and `payload.global.*` event types, the handler validates Resource Change V1 automatically. Each configured rule is expanded separately for non-null `before` and `after` snapshots. Creation, deletion, publication and unpublication therefore operate on the representation that exists; a change to a slug or relationship can invalidate old and new dependencies.

An event's `affected` resources are expanded using their own exact event type and data, but only declarative tag/path rules run for affected resources. Programmable rules and custom executors are not invoked for those nested resources. The handler does not infer relationships that the producer did not include.

## Native cache behavior and limits

The adapter calls Next.js `revalidateTag(tag, profile)` and `revalidatePath(path, type?)`. The default `{ expire: 0 }` expires data immediately; the next read waits for regeneration. Profiles such as `'max'` may serve stale data while revalidation proceeds. `cacheLife()` is independent of on-demand invalidation. The adapter does not call `updateTag()` from a Route Handler.

A Route Handler marks matching cache data or paths for revalidation on a later visit. It does not synchronously regenerate every route, refresh open browsers, invalidate an external CDN, or coordinate independent Next.js instances. Those behaviors depend on Next.js and deployment configuration.

The generic [`createWebhookHandler()`](../README.md#framework-independent-producer--http--consumer) is available when an application wants to validate events and implement its own cache operations instead of using Next.js planning.
