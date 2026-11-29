# `@klnap/revalidation`

## Introduction

Framework-independent cache invalidation over CloudEvents, with Payload CMS, HTTP, and Next.js integrations.

Content, commerce, and indexing systems often change data cached by a separate application. This package lets producers describe those changes without knowing the consumer's cache keys or routes.

## Why?

The producer knows what changed. The consumer knows which cached data depends on it. Connecting them through a shared event protocol keeps those responsibilities separate across service boundaries.

Use Next.js native invalidation directly when the write and cache live in one application. Use this package when a separate service must notify the cache-owning application.

## Features

- Framework-independent CloudEvents 1.0 contracts and Standard Schema V1 validation.
- Optional Resource Change V1 snapshots for before/after state and dependent resources.
- Payload collection and global producers with localization, publication state, media dependencies, and orderable support.
- HTTP fan-out with Standard Webhooks signing, filtering, bounded batching, deadlines, and retry outcomes.
- Next.js tag and path helpers, declarative mappings, programmable rules, and custom execution.
- Optional Payload and Next.js peer dependencies.

## Installation

```sh
bun add @klnap/revalidation
```

```sh
npm install @klnap/revalidation
```

Install Payload or Next.js only in applications using those integrations. Importing the package root does not load either framework.

## Quick example

Configure the producer in Payload:

```ts
import { revalidation } from '@klnap/revalidation/producers/payload'

export default buildConfig({
  plugins: [
    revalidation({
      source: 'https://cms.example.com',
      collections: { articles: true },
      dispatcher: {
        targets: {
          website: {
            url: process.env.REVALIDATION_URL!,
            secret: process.env.REVALIDATION_SECRET!,
          },
        },
      },
    }),
  ],
})
```

Define cache operations and a Route Handler in Next.js:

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
  paths: { article: '/[locale]/articles/[slug]' },
  rules: ({ tags, paths }) => ({
    'payload.collection.articles': [
      [tags.articles, 'max'],
      tags.article,
      tags.articleRoute,
      paths.article,
    ],
  }),
})
```

```ts
// app/api/revalidate/route.ts
import { revalidationHandler } from '@klnap/revalidation/consumers/next'
import { cache } from '@/cache'

export const POST = revalidationHandler({
  config: cache,
  secret: process.env.REVALIDATION_SECRET!,
})
```

Tag cached data with Next.js native APIs:

```ts
import { cacheTag } from 'next/cache'
import { cache } from '@/cache'

export async function getArticle(id: string, locale: string) {
  'use cache'
  cacheTag(cache.tags.article({ id }))
  return loadArticle(id, locale)
}
```

## Usage

### Payload producer

Configure an absolute CloudEvents `source`, opt collections or globals in centrally, and provide a dispatcher. Local `custom.revalidation` configuration can enable, disable, or refine a resource. See [Payload producer](./docs/producers/payload.md).

### HTTP dispatcher

Use `dispatcher.targets` for named destinations. Each target owns its URL and Standard Webhooks secret. See [HTTP dispatcher](./docs/dispatchers/http.md).

### Next.js consumer

`defineCache()` defines tags, paths, schemas, and rules. `revalidationHandler()` separately binds that definition to endpoint authentication and transport limits. Add native `cacheTag()` calls wherever cached functions produce data that should be invalidated. See [Next.js consumer](./docs/consumers/next.md).

### Custom integrations

Custom producers can emit CloudEvents through the public core contract. Custom dispatchers implement `Dispatcher`. A custom consumer can use the protocol parser, Standard Schema validator, and webhook primitives. See [custom producer](./docs/producers/custom.md), [custom dispatcher](./docs/dispatchers/custom.md), and [custom consumer](./docs/consumers/custom.md).

## Configuration

### Cache tags and paths

Static declarations expose a string helper. Templates expose a typed parameter helper, such as `cache.tags.article({ id })`. String paths can describe concrete path templates. `[routePattern, 'page' | 'layout']` tuples preserve native `revalidatePath()` route scope semantics.

### Rules and schemas

Rules use exact CloudEvents `type` keys. A rule can list typed tag and path helpers or compute operations from validated event data. Add local Standard Schema V1 validators by event type for custom data contracts. Resource Change V1 is optional and is recognized only through its trusted local schema.

### Native profiles

Tag operations accept Next.js native named profiles and `{ expire }` objects. Profile precedence is per-tag tuple, rule, global definition, then `{ expire: 0 }`. This controls `revalidateTag()` on-demand invalidation; `cacheLife()` controls cache lifetime.

### Custom execution

Application-owned operations may run before dependent cache invalidation. They are bounded by a timeout and receive a cooperative `AbortSignal`. The signal cannot force arbitrary JavaScript or external services to stop. See [reliability](./docs/reliability.md).

## Compatibility

- Node.js `^22.23.5 || ^24.22.3 || >=26.13.1`.
- TypeScript 5.0 or later for the public type surface.
- Next.js `>=16.4.5 <17` for the Next.js consumer.
- Payload `>=3.94.1 <4` for the Payload producer.

Payload hooks ordinarily run before the database transaction commits. HTTP delivery is best effort: retries may duplicate events, and process failure can lose them. This package does not provide durable delivery, exactly-once processing, or atomic invalidation. See [reliability](./docs/reliability.md) and [security](./docs/security.md).

## Documentation

- [Architecture](./docs/concepts/architecture.md)
- [Event contract](./docs/concepts/event-contract.md)
- [Cache tags and paths](./docs/concepts/cache-tags.md)
- [Payload producer](./docs/producers/payload.md)
- [Custom producer](./docs/producers/custom.md)
- [HTTP dispatcher](./docs/dispatchers/http.md)
- [Custom dispatcher](./docs/dispatchers/custom.md)
- [Next.js consumer](./docs/consumers/next.md)
- [Custom consumer](./docs/consumers/custom.md)
- [Reliability](./docs/reliability.md)
- [Security](./docs/security.md)
- [Troubleshooting](./docs/troubleshooting.md)
- [Migration from 0.5.x](./docs/migration/0.5.x-to-1.0.0.md)

## License

[MIT](./LICENSE)
