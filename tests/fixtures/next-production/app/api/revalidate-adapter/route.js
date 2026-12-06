import { createHmac, timingSafeEqual } from 'node:crypto'
import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '../../../lib/cache.js'

/** Application-owned HMAC protocol with its own payload format. */
export const POST = createCacheInvalidationHandler({
  cache,
  maxBodyBytes: 1024,
  adapter: ({ headers, rawBody }) => {
    const expected = createHmac('sha256', 'adapter-secret').update(rawBody).digest()
    const given = Buffer.from(headers.get('x-signature') ?? '', 'hex')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return { ok: false, reason: 'unauthorized' }
    }
    const { page, delivery } = JSON.parse(new TextDecoder().decode(rawBody))
    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          id: delivery,
          source: 'urn:fixture:adapter',
          type: 'payload.collection.pages',
          data: { operation: 'update', before: null, after: { slug: page } },
        },
      ],
    }
  },
})
