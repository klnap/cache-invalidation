import 'server-only'
import { randomUUID } from 'node:crypto'
import { cacheLife, cacheTag } from 'next/cache'
import { cache } from '@/cache'

const payloadURL = process.env.PAYLOAD_URL ?? 'http://localhost:3100'
type Article = {
  id: number | string
  slug: string
  title: string
  excerpt?: string
  hero?: { url: string; alt: string }
  author?: { id: number | string; name: string }
  categories: Array<{ id: number | string; title: string; slug: string }>
}
type Category = {
  id: number | string
  slug: string
  title: string
  description?: string
}
type Result<T> = { docs: T[] }
type Homepage = { title?: string; intro?: string }
type Settings = { siteName?: string; description?: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readId = (value: unknown): number | string | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? value
    : typeof value === 'string' && value.length > 0
      ? value
      : undefined

const readText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

async function read(path: string): Promise<unknown> {
  const response = await fetch(new URL(`/api/${path}`, payloadURL))
  if (!response.ok) throw new Error(`Payload request failed (${response.status}) for ${path}`)
  const body: unknown = await response.json()
  return body
}

function parseDocuments<T>(value: unknown, parseDocument: (document: unknown) => T): Result<T> {
  if (!isRecord(value) || !Array.isArray(value.docs)) {
    throw new TypeError('Payload returned an invalid collection response')
  }
  return { docs: value.docs.map(parseDocument) }
}

function parseArticle(value: unknown): Article {
  if (!isRecord(value)) throw new TypeError('Payload returned an invalid article')
  const id = readId(value.id)
  const slug = readText(value.slug)
  const title = readText(value.title)
  if (id === undefined || !slug || title === undefined) {
    throw new TypeError('Payload article is missing its id, slug, or title')
  }
  const author = isRecord(value.author) ? value.author : undefined
  const authorId = readId(author?.id)
  const authorName = readText(author?.name)
  const hero = isRecord(value.hero) ? value.hero : undefined
  const heroUrl = readText(hero?.url)
  const heroAlt = readText(hero?.alt)
  let publicHero: Article['hero']
  if (heroUrl) {
    const url = new URL(heroUrl, payloadURL)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      publicHero = { url: url.toString(), alt: heroAlt ?? title }
    }
  }
  const categories = Array.isArray(value.categories)
    ? value.categories.flatMap((item) => {
        if (!isRecord(item)) return []
        const categoryId = readId(item.id)
        const categoryTitle = readText(item.title)
        const categorySlug = readText(item.slug)
        return categoryId === undefined || categoryTitle === undefined || !categorySlug
          ? []
          : [{ id: categoryId, title: categoryTitle, slug: categorySlug }]
      })
    : []
  return {
    id,
    slug,
    title,
    excerpt: readText(value.excerpt),
    ...(publicHero ? { hero: publicHero } : {}),
    ...(authorId !== undefined && authorName !== undefined
      ? { author: { id: authorId, name: authorName } }
      : {}),
    categories,
  }
}

function parseCategory(value: unknown): Category {
  if (!isRecord(value)) throw new TypeError('Payload returned an invalid category')
  const id = readId(value.id)
  const slug = readText(value.slug)
  const title = readText(value.title)
  if (id === undefined || !slug || title === undefined) {
    throw new TypeError('Payload category is missing its id, slug, or title')
  }
  return { id, slug, title, description: readText(value.description) }
}

function parseGlobal(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError('Payload returned an invalid global')
  return {
    title: readText(value.title),
    intro: readText(value.intro),
    siteName: readText(value.siteName),
    description: readText(value.description),
  }
}

function parseHomepage(value: unknown): Homepage {
  const global = parseGlobal(value)
  return {
    title: readText(global.title),
    intro: readText(global.intro),
  }
}

function parseSettings(value: unknown): Settings {
  const global = parseGlobal(value)
  return {
    siteName: readText(global.siteName),
    description: readText(global.description),
  }
}

export async function getArticles(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.articles.list({ locale }))
  cacheTag(cache.tags.categories.list({ locale }))
  const result = parseDocuments(
    await read(`articles?locale=${encodeURIComponent(locale)}&depth=1&limit=50&sort=-updatedAt`),
    parseArticle,
  )
  const items = result.docs.map((article) => {
    cacheTag(cache.tags.articles.detail({ id: String(article.id) }))
    cacheTag(cache.tags.articles.route({ locale, slug: article.slug }))
    if (article.author?.id) cacheTag(cache.tags.authors.detail({ id: String(article.author.id) }))
    for (const category of article.categories)
      cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
    return article
  })
  return { items, generatedAt: new Date().toISOString() }
}

export async function getArticle(locale: string, slug: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.articles.list({ locale }))
  cacheTag(cache.tags.articles.route({ locale, slug }))
  const result = parseDocuments(
    await read(
      `articles?locale=${encodeURIComponent(locale)}&where[slug][equals]=${encodeURIComponent(slug)}&depth=1&limit=1`,
    ),
    parseArticle,
  )
  const article = result.docs[0]
  if (!article) return null
  cacheTag(cache.tags.articles.detail({ id: String(article.id) }))
  if (article.author?.id) cacheTag(cache.tags.authors.detail({ id: String(article.author.id) }))
  for (const category of article.categories)
    cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
  return { ...article, generatedAt: new Date().toISOString() }
}

export async function getCategories(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.categories.list({ locale }))
  const result = parseDocuments(
    await read(`categories?locale=${encodeURIComponent(locale)}&limit=50&sort=title`),
    parseCategory,
  )
  const items = result.docs.map((category) => {
    cacheTag(cache.tags.categories.detail({ id: String(category.id) }))
    cacheTag(cache.tags.categories.route({ locale, slug: category.slug }))
    return category
  })
  return { items, generatedAt: new Date().toISOString(), generationId: randomUUID() }
}

export async function getCategory(locale: string, slug: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.categories.list({ locale }))
  cacheTag(cache.tags.categories.route({ locale, slug }))
  const result = parseDocuments(
    await read(
      `categories?locale=${encodeURIComponent(locale)}&where[slug][equals]=${encodeURIComponent(slug)}&limit=1`,
    ),
    parseCategory,
  )
  const category = result.docs[0]
  return category ? { ...category, generatedAt: new Date().toISOString() } : null
}

export async function getHomepage(locale: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(cache.tags.homepage({ locale }))
  cacheTag(cache.tags.settings())
  const [homepageValue, settingsValue] = await Promise.all([
    read(`globals/homepage?locale=${encodeURIComponent(locale)}`),
    read(`globals/site-settings?locale=${encodeURIComponent(locale)}`),
  ])
  const homepage = parseHomepage(homepageValue)
  const settings = parseSettings(settingsValue)
  return {
    ...homepage,
    settings,
    generatedAt: new Date().toISOString(),
    generationId: randomUUID(),
  }
}
