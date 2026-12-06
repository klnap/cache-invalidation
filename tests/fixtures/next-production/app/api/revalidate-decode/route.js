import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '../../../lib/cache.js'

const secret = `whsec_${Buffer.from('decode-secret').toString('base64')}`

/** Standard Webhooks authentication with a non-CloudEvents payload. */
export const POST = createCacheInvalidationHandler({
  cache,
  secret,
  maxBodyBytes: 1024,
  decode: ({ rawBody, deliveryId }) => {
    const { page } = JSON.parse(new TextDecoder().decode(rawBody))
    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          id: deliveryId,
          source: 'urn:fixture:decoder',
          type: 'payload.collection.pages',
          data: { operation: 'update', before: null, after: { slug: page } },
        },
      ],
    }
  },
})
