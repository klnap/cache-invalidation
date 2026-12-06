import assert from 'node:assert/strict'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { createWebhookDispatcher, createWebhookHandler } from '@klnap/cache-invalidation/webhooks'

for (const entry of [
  resourceChangeV1DataSchema,
  cacheInvalidation,
  defineCache,
  createCacheInvalidationProducer,
  createWebhookHandler,
  createWebhookDispatcher,
]) {
  assert.ok(entry)
}
