import 'server-only'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'
import { recordResolvedOperations } from '@/diagnostics'

type Snapshot = Record<string, unknown> | null
type Change = {
  operation?: string
  before?: Snapshot
  after?: Snapshot
  affected?: Array<{ type?: string; data?: Snapshot }>
}
const snapshots = (data: Change) =>
  [data.before, data.after].filter((value): value is Record<string, unknown> => Boolean(value))
const value = (input: unknown) => (input === undefined || input === null ? '' : String(input))
const articleRoutes = (data: Change) =>
  snapshots(data).flatMap((item) =>
    item.slug && item.locale ? [`/${value(item.locale)}/articles/${value(item.slug)}`] : [],
  )
const articleRouteTags = (data: Change) =>
  snapshots(data).flatMap((item) =>
    item.slug && item.locale ? [`article-route:${value(item.locale)}:${value(item.slug)}`] : [],
  )

export const cache = defineCache({
  config: { tags: { profile: { expire: 0 } } },
  tags: {
    articles: {
      list: 'articles:[locale]',
      detail: 'article:[id]',
      route: 'article-route:[locale]:[slug]',
    },
    categories: {
      list: 'categories:[locale]',
      detail: 'category:[id]',
      route: 'category-route:[locale]:[slug]',
    },
    authors: { detail: 'author:[id]' },
    homepage: 'homepage:[locale]',
    settings: 'site-settings',
  },
  schemas: {
    'payload.collection.articles': resourceChangeV1DataSchema,
    'payload.collection.categories': resourceChangeV1DataSchema,
    'payload.collection.authors': resourceChangeV1DataSchema,
    'payload.collection.media': resourceChangeV1DataSchema,
    'payload.global.homepage': resourceChangeV1DataSchema,
    'payload.global.site-settings': resourceChangeV1DataSchema,
  },
  paths: {
    home: '/[locale]',
    articles: { list: '/[locale]/articles', detail: '/[locale]/articles/[slug]' },
    categories: { list: '/[locale]/categories', detail: '/[locale]/categories/[slug]' },
  },
  rules: ({ tags, paths, on }) => ({
    'payload.collection.articles': on('payload.collection.articles', ({ data }) => {
      const change = data as Change
      const related = snapshots(change).flatMap((item) =>
        Array.isArray(item.categories) ? item.categories : [],
      )
      const affected = (change.affected ?? []).flatMap((item) =>
        item.type === 'payload.collection.articles' && item.data ? [item.data] : [],
      )
      const relatedSnapshots = [...snapshots(change), ...affected]
      const operations = {
        tags: [
          tags.articles.list({
            locale: value(snapshots(change)[0]?.locale ?? snapshots(change)[1]?.locale ?? 'en'),
          }),
          ...relatedSnapshots.flatMap((item) =>
            item.id ? [tags.articles.detail({ id: value(item.id) })] : [],
          ),
          ...articleRouteTags(change),
          ...related.flatMap((id) => [tags.categories.detail({ id: value(id) })]),
        ],
        paths: [
          ...articleRoutes(change),
          paths.articles.list({
            locale: value(snapshots(change)[0]?.locale ?? snapshots(change)[1]?.locale ?? 'en'),
          }),
        ],
      }
      recordResolvedOperations(operations)
      return operations
    }),
    'payload.collection.categories': on('payload.collection.categories', ({ data }) => {
      const change = data as Change
      const operations = {
        tags: [
          tags.categories.list({
            locale: value(snapshots(change)[0]?.locale ?? snapshots(change)[1]?.locale ?? 'en'),
          }),
          ...snapshots(change).flatMap((item) =>
            item.id ? [tags.categories.detail({ id: value(item.id) })] : [],
          ),
          ...snapshots(change).flatMap((item) =>
            item.slug && item.locale
              ? [tags.categories.route({ locale: value(item.locale), slug: value(item.slug) })]
              : [],
          ),
        ],
        paths: snapshots(change).flatMap((item) =>
          item.slug && item.locale
            ? [paths.categories.detail({ locale: value(item.locale), slug: value(item.slug) })]
            : [paths.categories.list({ locale: 'en' })],
        ),
      }
      recordResolvedOperations(operations)
      return operations
    }),
    'payload.collection.authors': on('payload.collection.authors', ({ data }) => {
      const operations = {
        tags: snapshots(data as Change).flatMap((item) =>
          item.id ? [tags.authors.detail({ id: value(item.id) })] : [],
        ),
        paths: [],
      }
      recordResolvedOperations(operations)
      return operations
    }),
    'payload.collection.media': on('payload.collection.media', ({ data }) => {
      const dependents = (data as Change).affected ?? []
      const articles = dependents
        .filter((item) => item.type === 'payload.collection.articles' && item.data)
        .map((item) => item.data!)
      const operations = {
        tags: articles.flatMap((item) =>
          item.id ? [tags.articles.detail({ id: value(item.id) })] : [],
        ),
        paths: articles.flatMap((item) =>
          item.slug && item.locale
            ? [paths.articles.detail({ locale: value(item.locale), slug: value(item.slug) })]
            : [],
        ),
      }
      recordResolvedOperations(operations)
      return operations
    }),
    'payload.global.homepage': on('payload.global.homepage', () => {
      const operations = {
        tags: [tags.homepage({ locale: 'en' }), tags.homepage({ locale: 'pl' })],
        paths: [paths.home({ locale: 'en' }), paths.home({ locale: 'pl' })],
      }
      recordResolvedOperations(operations)
      return operations
    }),
    'payload.global.site-settings': on('payload.global.site-settings', () => {
      const operations = { tags: [tags.settings()], paths: [] }
      recordResolvedOperations(operations)
      return operations
    }),
  }),
})
