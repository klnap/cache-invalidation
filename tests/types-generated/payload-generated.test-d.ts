import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'

// Simulates the module augmentation that Payload's generated types file performs.
declare module 'payload' {
  interface GeneratedTypes {
    collections: { pages: { id: string }; products: { id: string }; media: { id: string } }
    globals: { navigation: { id: string }; footer: { id: string } }
  }
}

const secret = 'whsec_c2VjcmV0'
const dispatcher = createWebhookDispatcher({ targets: { a: { url: 'https://a.test', secret } } })

cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  collections: { pages: true, products: { excludeFields: ['x'] } },
  globals: { navigation: true },
  exclude: { collections: ['media'], globals: ['footer'] },
})

cacheInvalidation({
  source: 'https://cms.example.com',
  webhooks: {
    targets: {
      website: {
        url: 'https://website.test',
        secret,
        filter: { collections: ['pages', 'media'], globals: ['navigation'] },
      },
    },
  },
})

cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error unknown collection
  collections: { articles: true },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error a global slug is not a collection slug
  collections: { navigation: true },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error a collection slug is not a global slug
  globals: { pages: true },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error unknown excluded collection
  exclude: { collections: ['nope'] },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error a collection slug is not a global slug
  exclude: { globals: ['pages'] },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  webhooks: {
    targets: {
      // @ts-expect-error unknown model in a target filter
      website: { url: 'https://website.test', secret, filter: { collections: ['nope'] } },
    },
  },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  webhooks: {
    targets: {
      // @ts-expect-error a collection slug is not valid in the globals filter
      website: { url: 'https://website.test', secret, filter: { globals: ['pages'] } },
    },
  },
})
