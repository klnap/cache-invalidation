import assert from 'node:assert/strict'
import { resourceChangeV1DataSchema } from '@klnap/cache-invalidation'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { defineCache, cacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { http as dispatchersHttp } from '@klnap/cache-invalidation/dispatchers'
import { http } from '@klnap/cache-invalidation/dispatchers/http'

for (const entry of [
  resourceChangeV1DataSchema,
  cacheInvalidation,
  defineCache,
  cacheInvalidationHandler,
  dispatchersHttp,
  http,
]) {
  assert.ok(entry)
}
