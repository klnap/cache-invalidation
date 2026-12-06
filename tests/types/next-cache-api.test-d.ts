import {
  createCacheInvalidationProducer,
  type CloudEvent,
  type DispatchOutcome,
  type Dispatcher,
} from '@klnap/cache-invalidation'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import {
  createCacheInvalidationHandler,
  defineCache,
  type CacheProfile,
} from '@klnap/cache-invalidation/consumers/next'
import * as v from 'valibot'

const cacheProfile: CacheProfile = { expire: 0 }
const inventorySchema = v.object({ productId: v.string(), revision: v.number() })
const inventoryDeletedSchema = v.object({ productId: v.string() })

export const cache = defineCache({
  config: {
    tags: { profile: 'max' },
  },
  schemas: {
    'com.example.inventory.updated': inventorySchema,
    'com.example.inventory.deleted': inventoryDeletedSchema,
  },
  tags: {
    articles: {
      list: 'articles:[locale]',
      detail: 'article:[id]',
      route: 'article-route:[locale]:[slug]',
    },
    commerce: {
      products: {
        detail: 'product:[id]',
      },
    },
    staticTag: 'static',
  },
  paths: {
    articles: {
      detail: '/[locale]/articles/[slug]',
      all: ['/[locale]/articles/[slug]', 'page'],
    },
  },
  rules: ({ tags, paths, on }) => ({
    payload: {
      content: {
        'payload.collection.articles': {
          tags: [
            tags.articles.detail,
            ['max', [tags.articles.list]],
            [{ expire: 0 }, [tags.articles.route]],
          ],
          paths: [paths.articles.detail],
        },
      },
    },
    'com.example.inventory.updated': on('com.example.inventory.updated', ({ data }) => ({
      tags: [tags.commerce.products.detail({ id: data.productId })],
      operations: [{ layer: 'search', value: data.revision }],
    })),
    'com.example.inventory.deleted': on('com.example.inventory.deleted', ({ data }) => ({
      tags: [tags.commerce.products.detail({ id: data.productId })],
    })),
  }),
  execute: { search: ({ value }) => void value },
})

cache.tags.articles.detail({ id: '42' })
cache.tags.articles.route({ locale: 'pl', slug: 'hello' })
cache.tags.commerce.products.detail({ id: '123' })
cache.paths.articles.detail({ locale: 'pl', slug: 'hello' })
cache.paths.articles.all()

// @ts-expect-error Template arguments must match the declaration.
cache.tags.articles.detail({ slug: 'hello' })
// @ts-expect-error All required template values are required.
cache.tags.articles.route({ locale: 'pl' })
// @ts-expect-error Unknown nested helpers are not available.
cache.tags.unknown.detail()

defineCache({
  tags: { article: 'article:[id]' },
  paths: { article: '/articles/[id]' },
  rules: ({ tags, paths }) => ({
    article: [tags.article],
    advanced: { paths: [paths.article] },
    // @ts-expect-error Legacy mixed arrays are not reinterpreted.
    mixedArray: [tags.article, paths.article],
    invalidTag: {
      // @ts-expect-error Path references are not accepted in tag arrays.
      tags: [paths.article],
    },
    invalidPath: {
      // @ts-expect-error Tag references are not accepted in paths arrays.
      paths: [tags.article],
    },
    invalidProfile: {
      tags: [
        // @ts-expect-error Tag profile groups accept tag references only.
        ['max', [paths.article]],
      ],
    },
  }),
})

const POST = createCacheInvalidationHandler({
  cache,
  secret: 'whsec_c2VjcmV0',
})
void POST

const dispatcher: Dispatcher = createWebhookDispatcher({
  targets: { website: { url: 'https://example.test/api/invalidate', secret: 'whsec_c2VjcmV0' } },
})
const outcome: DispatchOutcome = { status: 'accepted', results: [] }
const event: CloudEvent = {
  specversion: '1.0',
  id: 'rev_example',
  source: 'https://example.test',
  type: 'com.example.event',
}
void dispatcher
void outcome
void event
void cacheProfile

const producer = createCacheInvalidationProducer({ source: 'urn:catalog', dispatcher })
void producer.emit({ type: 'catalog.product.updated', data: { productId: '42' } })
// @ts-expect-error emit() requires a domain event type.
void producer.emit({ data: { productId: '42' } })
