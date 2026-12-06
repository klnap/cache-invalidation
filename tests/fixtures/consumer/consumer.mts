import type { CloudEvent, DispatchOutcome, Dispatcher } from '@klnap/cache-invalidation'
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { createWebhookHandler } from '@klnap/cache-invalidation/webhooks'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import {
  createCacheInvalidationHandler,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import type { CollectionConfig, GlobalConfig } from 'payload'
import * as v from 'valibot'

const inventorySchema = v.object({ productId: v.string(), revision: v.number() })
const cache = defineCache({
  config: {
    tags: { profile: 'max' },
  },
  schemas: { 'com.example.inventory.updated': inventorySchema },
  tags: {
    pages: { list: 'pages:[locale]', detail: 'page:[id]' },
    products: { detail: 'product:[id]' },
  },
  paths: { pages: { detail: '/[locale]/pages/[slug]', all: ['/[locale]/pages/[slug]', 'page'] } },
  rules: ({ tags, paths }) => ({
    payload: {
      content: {
        'payload.collection.pages': {
          tags: [tags.pages.detail, ['hours', [tags.pages.list]]],
          paths: [paths.pages.detail],
        },
      },
    },
    'com.example.inventory.updated': ({ data }) => ({
      tags: [tags.products.detail({ id: data.productId })],
      operations: [{ layer: 'search', value: data.revision }],
    }),
  }),
  execute: {
    search: ({ value, signal }) => {
      signal.throwIfAborted()
      void value
    },
  },
})

const POST = createCacheInvalidationHandler({
  cache,
  secret: 'whsec_c2VjcmV0',
  allowedSources: ['https://cms.example.com', 'https://index.example.com'],
})
void POST

const dispatcher: Dispatcher = createWebhookDispatcher({
  targets: {
    website: { url: 'https://example.test/api/invalidate', secret: 'whsec_c2VjcmV0' },
    indexing: { url: 'https://index.example.test/events', secret: 'whsec_c2VjcmV0' },
  },
})

cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { pages: true },
  globals: { navigation: true },
  dispatcher,
})
cacheInvalidation({
  source: 'https://cms.example.com',
  collections: { pages: true },
  dispatcher,
})
const localCollection: CollectionConfig = {
  slug: 'articles',
  custom: {
    cacheInvalidation: {
      projection: ({ data }: { data: Record<string, unknown> }) => ({
        id: data.id,
        slug: data.slug,
      }),
    },
  },
  fields: [{ name: 'slug', type: 'text' }],
}
const localGlobal: GlobalConfig = {
  slug: 'navigation',
  custom: { cacheInvalidation: true },
  fields: [{ name: 'title', type: 'text' }],
}
void localCollection
void localGlobal

const change = resourceChangeV1DataSchema['~standard'].validate({
  operation: 'update',
  before: { id: '42', slug: 'old' },
  after: { id: '42', slug: 'new' },
})
void change
const event: CloudEvent = {
  specversion: '1.0',
  id: 'rev_test',
  source: 'https://index.example.com',
  type: 'catalog.product.indexed',
  data: { productId: '42', revision: 3 },
}
const outcome: DispatchOutcome = { status: 'accepted', results: [] }
const customDispatcher: Dispatcher = {
  async dispatch({ events }) {
    const first: CloudEvent | undefined = events[0]
    void first
    return outcome
  },
}
void customDispatcher
void event
const producer = createCacheInvalidationProducer({ source: 'https://cms.example.com', dispatcher })
void producer.emit({ type: 'catalog.product.updated', data: { id: '42' } })
const genericHandler = createWebhookHandler({
  secret: 'whsec_c2VjcmV0',
  onEvents: async (events) => {
    const unknownPayload: unknown = events[0]?.data
    void unknownPayload
  },
})
const typedHandler = createWebhookHandler({
  secret: 'whsec_c2VjcmV0',
  schemas: { 'catalog.product.stocked': v.object({ productId: v.string(), quantity: v.number() }) },
  onEvents: async (events) => {
    const data = events[0]!.data
    if (data) {
      const quantity: number = data.quantity
      void quantity
      // @ts-expect-error Schema output inference rejects values outside the validated output.
      const invalid: string = data.quantity
      void invalid
    }
  },
})
void typedHandler
void genericHandler
