import { cacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '../../../lib/cache.js'

const secret = `whsec_${Buffer.from('smoke-secret').toString('base64')}`

export const POST = cacheInvalidationHandler({
  config: cache,
  secret,
  maxBodyBytes: 1024,
})
