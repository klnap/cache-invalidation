import type { CloudEvent } from '@klnap/cache-invalidation'
import { createCacheConsumer } from '@klnap/cache-invalidation/consumers'
import {
  createCacheInvalidationHandler,
  createNextCacheConsumer,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import {
  createWebhookDispatcher,
  createWebhookHandler,
  type WebhookAdapter,
  type WebhookDecoder,
} from '@klnap/cache-invalidation/webhooks'
import * as v from 'valibot'

const secret = 'whsec_c2VjcmV0'
const onEvents = async (_events: readonly CloudEvent[]) => {}
const adapter: WebhookAdapter = ({ rawBody, headers, method, url, signal }) => {
  void [
    rawBody satisfies Uint8Array,
    headers satisfies Headers,
    method satisfies 'POST',
    url,
    signal,
  ]
  return { ok: true, events: [] }
}
const decode: WebhookDecoder = ({ deliveryId }) => {
  void (deliveryId satisfies string)
  return { ok: true, events: [] }
}

// Ingress modes: exactly one of { secret }, { secret, decode } and { adapter }.
createWebhookHandler({ secret, onEvents })
createWebhookHandler({ secret, decode, onEvents })
createWebhookHandler({ adapter, onEvents })
// @ts-expect-error authentication is required
createWebhookHandler({ onEvents })
// @ts-expect-error decode needs the native secret
createWebhookHandler({ decode, onEvents })
// @ts-expect-error secret and adapter are mutually exclusive
createWebhookHandler({ secret, adapter, onEvents })
// @ts-expect-error adapter and decode are mutually exclusive
createWebhookHandler({ adapter, decode, onEvents })
// @ts-expect-error a sink is required
createWebhookHandler({ secret })

// An adapter may report only the documented rejections, and a decoder cannot claim "unauthorized".
// @ts-expect-error unknown reason
const badReason: WebhookAdapter = () => ({ ok: false, reason: 'maybe' })
// @ts-expect-error the library already authenticated the delivery
const decoderUnauthorized: WebhookDecoder = () => ({ ok: false, reason: 'unauthorized' })
// @ts-expect-error an adapter cannot return an arbitrary Response
const adapterResponse: WebhookAdapter = () => new Response('ok')
void [badReason, decoderUnauthorized, adapterResponse]

// Consumer composition: a consumer owns schemas and source policy.
const schemas = { 'catalog.product.changed': v.object({ id: v.string() }) }
const consumer = createCacheConsumer({
  schemas,
  rules: {
    'catalog.product.changed': ({ data }) => {
      void (data.id satisfies string)
      return [{ layer: 'redis', value: `product:${data.id}` }]
    },
  },
  execute: {
    redis: async ({ value, signal }) => {
      void [value, signal satisfies AbortSignal]
    },
  },
})
createWebhookHandler({ secret, consumer })
createWebhookHandler({ adapter, consumer })
// @ts-expect-error consumer and onEvents are mutually exclusive
createWebhookHandler({ secret, consumer, onEvents })
// @ts-expect-error the consumer owns schemas
createWebhookHandler({ secret, consumer, schemas })
// @ts-expect-error the consumer owns the source policy
createWebhookHandler({ secret, consumer, allowedSources: ['https://cms.example.com'] })
void consumer.consume([])

createCacheConsumer({
  schemas,
  rules: {
    // @ts-expect-error data is typed from the schema
    'catalog.product.changed': ({ data }) => [{ layer: 'redis', value: data.missing }],
  },
  execute: { redis: () => {} },
})
createCacheConsumer({
  schemas,
  rules: {
    // @ts-expect-error a rule may only target configured layers
    'catalog.product.changed': () => [{ layer: 'cdn', value: 'x' }],
  },
  execute: { redis: () => {} },
})
createCacheConsumer({
  schemas,
  rules: {
    // @ts-expect-error a rule needs a schema for the same event type
    'other.type': () => [],
  },
  execute: { redis: () => {} },
})

// Native Next.js: the handler takes the cache definition and any ingress mode.
const cache = defineCache({
  tags: { page: 'page:[id]' },
  rules: ({ tags }) => ({ 'payload.collection.pages': [tags.page] }),
})
createCacheInvalidationHandler({ cache, secret })
createCacheInvalidationHandler({ cache, secret, decode })
createCacheInvalidationHandler({ cache, adapter, allowedSources: ['https://cms.example.com'] })
// @ts-expect-error a cache definition is required
createCacheInvalidationHandler({ secret })
// @ts-expect-error the prepared state is not accepted as `config` any more
createCacheInvalidationHandler({ config: cache, secret })
// @ts-expect-error secret and adapter are mutually exclusive
createCacheInvalidationHandler({ cache, secret, adapter })
void createNextCacheConsumer({ cache }).consume([])
// @ts-expect-error the definition no longer exposes a `config` property
void cache.config

// Webhook dispatcher: selector objects and predicates are both valid filters.
createWebhookDispatcher({
  targets: {
    a: { url: 'https://a.test', secret, filter: { type: ['x'] } },
    b: { url: 'https://b.test', secret, filter: (event) => event.type === 'x' },
  },
})
createWebhookDispatcher({
  targets: {
    // @ts-expect-error the predicate must return a boolean
    a: { url: 'https://a.test', secret, filter: () => 'yes' },
  },
})

// Payload: exactly one delivery mode, typed exclusions and model filters.
const dispatcher = createWebhookDispatcher({ targets: { a: { url: 'https://a.test', secret } } })
cacheInvalidation({
  source: 'https://cms.example.com',
  collections: true,
  globals: true,
  exclude: { collections: ['users'], globals: ['settings'] },
  excludeFields: ['internalNotes'],
  webhooks: {
    targets: {
      website: {
        url: 'https://website.test',
        secret,
        filter: { collections: ['pages'], globals: ['navigation'] },
      },
      shop: { url: 'https://shop.test', secret, filter: (event) => event.type === 'x' },
    },
  },
})
cacheInvalidation({ source: 'https://cms.example.com', dispatcher })
// @ts-expect-error a delivery mode is required
cacheInvalidation({ source: 'https://cms.example.com' })
// @ts-expect-error webhooks and dispatcher are mutually exclusive
cacheInvalidation({ source: 'https://cms.example.com', dispatcher, webhooks: { targets: {} } })
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error a flat model list is not a valid filter shape
  webhooks: { targets: { a: { url: 'https://a.test', secret, filter: ['pages'] } } },
})
cacheInvalidation({
  source: 'https://cms.example.com',
  dispatcher,
  // @ts-expect-error hook selection was removed
  collections: { pages: { hooks: ['afterChange'] } },
})
