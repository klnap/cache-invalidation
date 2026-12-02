import 'server-only'
import { type ResourceChangeV1, resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

type Snapshot = NonNullable<ResourceChangeV1['before']>
const snapshots = (data: ResourceChangeV1): Snapshot[] =>
  [data.before, data.after].filter((snapshot): snapshot is Snapshot => snapshot !== null)
const parameter = (input: unknown): string | undefined =>
  typeof input === 'string' && input.length > 0
    ? input
    : typeof input === 'number' && Number.isFinite(input)
      ? String(input)
      : undefined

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
      const currentAndPrevious = snapshots(data)
      const related = currentAndPrevious.flatMap((item) =>
        Array.isArray(item.categories) ? item.categories : [],
      )
      const affectedArticles = (data.affected ?? []).flatMap((item) =>
        item.type === 'payload.collection.articles' ? [item.data] : [],
      )
      const relatedSnapshots = [...currentAndPrevious, ...affectedArticles]
      const locale = parameter(data.after?.locale ?? data.before?.locale) ?? 'en'
      const operations = {
        tags: [
          tags.articles.list({ locale }),
          ...relatedSnapshots.flatMap((item) => {
            const id = parameter(item.id)
            return id ? [tags.articles.detail({ id })] : []
          }),
          ...currentAndPrevious.flatMap((item) => {
            const itemLocale = parameter(item.locale)
            const slug = parameter(item.slug)
            return itemLocale && slug ? [tags.articles.route({ locale: itemLocale, slug })] : []
          }),
          ...related.flatMap((id) => {
            const categoryId = parameter(id)
            return categoryId ? [tags.categories.detail({ id: categoryId })] : []
          }),
        ],
        paths: currentAndPrevious
          .flatMap((item) => {
            const itemLocale = parameter(item.locale)
            const slug = parameter(item.slug)
            return itemLocale && slug ? [paths.articles.detail({ locale: itemLocale, slug })] : []
          })
          .concat(paths.articles.list({ locale })),
      }
      return operations
    }),
    'payload.collection.categories': on('payload.collection.categories', ({ data }) => {
      const currentAndPrevious = snapshots(data)
      const locale = parameter(data.after?.locale ?? data.before?.locale) ?? 'en'
      const operations = {
        tags: [
          tags.categories.list({ locale }),
          ...currentAndPrevious.flatMap((item) => {
            const id = parameter(item.id)
            return id ? [tags.categories.detail({ id })] : []
          }),
          ...currentAndPrevious.flatMap((item) => {
            const itemLocale = parameter(item.locale)
            const slug = parameter(item.slug)
            return itemLocale && slug ? [tags.categories.route({ locale: itemLocale, slug })] : []
          }),
        ],
        paths: currentAndPrevious.flatMap((item) => {
          const itemLocale = parameter(item.locale)
          const slug = parameter(item.slug)
          return itemLocale && slug ? [paths.categories.detail({ locale: itemLocale, slug })] : []
        }),
      }
      return operations
    }),
    'payload.collection.authors': on('payload.collection.authors', ({ data }) => {
      const operations = {
        tags: snapshots(data).flatMap((item) => {
          const id = parameter(item.id)
          return id ? [tags.authors.detail({ id })] : []
        }),
        paths: [],
      }
      return operations
    }),
    'payload.collection.media': on('payload.collection.media', ({ data }) => {
      const articles = (data.affected ?? []).flatMap((item) =>
        item.type === 'payload.collection.articles' ? [item.data] : [],
      )
      const operations = {
        tags: articles.flatMap((item) => {
          const id = parameter(item.id)
          return id ? [tags.articles.detail({ id })] : []
        }),
        paths: articles.flatMap((item) => {
          const itemLocale = parameter(item.locale)
          const slug = parameter(item.slug)
          return itemLocale && slug ? [paths.articles.detail({ locale: itemLocale, slug })] : []
        }),
      }
      return operations
    }),
    'payload.global.homepage': on('payload.global.homepage', () => {
      const operations = {
        tags: [tags.homepage({ locale: 'en' }), tags.homepage({ locale: 'pl' })],
        paths: [paths.home({ locale: 'en' }), paths.home({ locale: 'pl' })],
      }
      return operations
    }),
    'payload.global.site-settings': on('payload.global.site-settings', () => {
      return { tags: [tags.settings()], paths: [] }
    }),
  }),
})
