# Cache tags and paths

`defineCache()` declares the helpers used both by application cache instrumentation and by event rules.

```ts
const cache = defineCache({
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

`cache.tags.article({ id: '42' })` renders `article:42`. Each required template parameter is part of the helper's TypeScript signature. Static tags need no parameters.

## Stable entity tags

Use stable IDs for entity tags and keep route values separate:

```ts
article: 'article:[id]'
articleRoute: 'article-route:[locale]:[slug]'
```

Translated representations can share `article:[id]`. This can invalidate article content, hreflang metadata, locale switchers, or alternate-language links together, if those cached results use the same tag. The package does not instrument application caches automatically.

## Paths

A string declaration is a concrete path template. A scoped tuple declares a literal Next.js route pattern and native scope:

```ts
paths: {
  home: '/',
  article: '/[locale]/articles/[slug]',
  allArticles: ['/[locale]/articles/[slug]', 'page'],
  localizedLayout: ['/[locale]', 'layout'],
  rootLayout: ['/', 'layout'],
}
```

The string template expands parameters into a concrete URL before calling `revalidatePath(path)`. Tuple route patterns remain literal and call `revalidatePath(pattern, 'page' | 'layout')`. Concrete paths do not receive an inferred scope. Path operations do not accept tag profiles.

## Rules and snapshots

Rules use exact CloudEvents type strings. Static mappings can invalidate tags and paths for any validated event. When data uses Resource Change V1, declarative helpers expand independently against `before`, `after`, and each matching affected resource. Missing required placeholders fail planning; values from different snapshots are never combined.

Use a programmable rule for arrays, hierarchical data, or custom projections. A programmable rule can inspect both snapshots, union previous and current category IDs, and return the corresponding tag helpers. Affected resources use declarative rules only.

See [Next.js consumer](../consumers/next.md) for profiles, schemas, programmable rules, and operation planning.
