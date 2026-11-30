import 'server-only'
import { cacheLife, cacheTag } from 'next/cache'
import { cache } from '@/cache'

const payloadURL = process.env.PAYLOAD_URL ?? 'http://localhost:3100'
type Article = {
  id: number | string
  slug: string
  title: string
  excerpt?: string
  author?: { id: number | string; name: string }
  categories?: Array<{ id: number | string; title: string; slug: string }>
  body?: { root?: unknown }
  generatedAt?: string
}
type Category = {
  id: number | string
  slug: string
  title: string
  description?: string
  generatedAt?: string
}
type Result<T> = { docs: T[] }
type Homepage = { title?: string; intro?: string }
type Settings = { siteName?: string; description?: string }

async function read<T>(path: string): Promise<T> {
  const response = await fetch(`${payloadURL}/api/${path}`)
  if (!response.ok) throw new Error(`Payload request failed (${response.status}) for ${path}`)
  return response.json() as Promise<T>
}

export async function getArticles(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.articles.list({ locale }))
  cacheTag(cache.tags.categories.list({ locale }))
  const result = await read<Result<Article>>(
    `articles?locale=${encodeURIComponent(locale)}&depth=1&limit=50&sort=-updatedAt`,
  )
  const items = result.docs.map((article) => {
    if (article.id) cacheTag(cache.tags.articles.detail({ id: String(article.id) }))
    if (article.slug) cacheTag(cache.tags.articles.route({ locale, slug: article.slug }))
    if (article.author?.id) cacheTag(cache.tags.authors.detail({ id: String(article.author.id) }))
    for (const category of article.categories ?? [])
      if (category.id) cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
    return article
  })
  return { items, generatedAt: new Date().toISOString() }
}

export async function getArticle(locale: string, slug: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.articles.list({ locale }))
  cacheTag(cache.tags.articles.route({ locale, slug }))
  const result = await read<Result<Article>>(
    `articles?locale=${encodeURIComponent(locale)}&where[slug][equals]=${encodeURIComponent(slug)}&depth=1&limit=1`,
  )
  const article = result.docs[0]
  if (!article) return null
  cacheTag(cache.tags.articles.detail({ id: String(article.id) }))
  if (article.author?.id) cacheTag(cache.tags.authors.detail({ id: String(article.author.id) }))
  for (const category of article.categories ?? [])
    if (category.id) cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
  return { ...article, generatedAt: new Date().toISOString() }
}

export async function getCategories(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.categories.list({ locale }))
  const result = await read<Result<Category>>(
    `categories?locale=${encodeURIComponent(locale)}&limit=50&sort=title`,
  )
  const items = result.docs.map((category) => {
    cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
    if (category.slug) cacheTag(cache.tags.categories.route({ locale, slug: category.slug }))
    return category
  })
  return { items, generatedAt: new Date().toISOString() }
}

export async function getCategory(locale: string, slug: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.categories.list({ locale }))
  cacheTag(cache.tags.categories.route({ locale, slug }))
  const result = await read<Result<Category>>(
    `categories?locale=${encodeURIComponent(locale)}&where[slug][equals]=${encodeURIComponent(slug)}&limit=1`,
  )
  const category = result.docs[0]
  return category ? { ...category, generatedAt: new Date().toISOString() } : null
}

export async function getHomepage(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.homepage({ locale }))
  cacheTag(cache.tags.settings())
  const [homepage, settings] = await Promise.all([
    read<Homepage>(`globals/homepage?locale=${encodeURIComponent(locale)}`),
    read<Settings>(`globals/site-settings?locale=${encodeURIComponent(locale)}`),
  ])
  return { ...homepage, settings, generatedAt: new Date().toISOString() }
}
