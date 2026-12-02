import assert from 'node:assert/strict'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'
import { createCacheInvalidationProducer } from '@klnap/cache-invalidation'
import { createWebhookHandler } from '@klnap/cache-invalidation/consumers/http'
import { http as dispatchersHttp } from '@klnap/cache-invalidation/dispatchers'
import { http } from '@klnap/cache-invalidation/dispatchers/http'

for (const entry of [
  resourceChangeV1DataSchema,
  cacheInvalidation,
  defineCache,
  createCacheInvalidationProducer,
  createWebhookHandler,
  dispatchersHttp,
  http,
]) {
  assert.ok(entry)
}
