import * as v from 'valibot'
import type { WebhookDecoder } from '../../../src/webhooks/index.js'

// A custom JSON payload delivered over Standard Webhooks. The library has already verified the
// signature and timestamp of the exact body, so everything in `eventId`, `tenant` and `product`
// is covered by that signature.
const payload = v.object({
  eventId: v.pipe(v.string(), v.minLength(1)),
  occurredAt: v.pipe(v.string(), v.isoTimestamp()),
  tenant: v.string(),
  kind: v.picklist(['product.updated', 'product.deleted', 'ping']),
  product: v.optional(v.object({ id: v.pipe(v.string(), v.minLength(1)) })),
})

export const createProductDecoder = (options: { tenant: string }): WebhookDecoder => {
  return ({ rawBody }) => {
    let message: v.InferOutput<typeof payload>
    try {
      message = v.parse(
        payload,
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)),
      )
    } catch {
      return { ok: false, reason: 'invalid-event' }
    }

    // Source policy is application-owned: this endpoint serves one tenant.
    if (message.tenant !== options.tenant) return { ok: false, reason: 'forbidden' }

    // Authenticated, but there is nothing to invalidate.
    if (message.kind === 'ping') return { ok: true, events: [] }

    if (!message.product) return { ok: false, reason: 'invalid-event' }
    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          // The producer's own event id: stable across retries and covered by the signature.
          // The delivery id only correlates one HTTP delivery and is not an event identity.
          id: message.eventId,
          source: `urn:example:${message.tenant}`,
          type: 'shop.product.changed',
          time: message.occurredAt,
          subject: message.product.id,
          data: {
            id: message.product.id,
            operation: message.kind === 'product.deleted' ? 'delete' : 'update',
          },
        },
      ],
    }
  }
}
