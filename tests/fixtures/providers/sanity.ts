import { decodeSignatureHeader, isValidSignature, SIGNATURE_HEADER_NAME } from '@sanity/webhook'
import * as v from 'valibot'
import type { WebhookAdapter } from '../../../src/webhooks/index.js'

// Webhook projection configured in Sanity:
//   { "_id": _id, "_type": _type, "_rev": _rev, "operation": delta::operation() }
const payload = v.object({
  _id: v.pipe(v.string(), v.minLength(1)),
  _type: v.pipe(v.string(), v.minLength(1)),
  _rev: v.pipe(v.string(), v.minLength(1)),
  operation: v.picklist(['create', 'update', 'delete']),
})

export type SanityAdapterOptions = {
  secret: string
  projectId: string
  dataset: string
  /** The SDK has no freshness check, so the adapter enforces one. */
  toleranceMs?: number
  now?: () => number
}

export const createSanityAdapter = (options: SanityAdapterOptions): WebhookAdapter => {
  const now = options.now ?? Date.now
  const tolerance = options.toleranceMs ?? 5 * 60_000
  return async ({ headers, rawBody }) => {
    const header = headers.get(SIGNATURE_HEADER_NAME)
    if (!header) return { ok: false, reason: 'unauthorized' }

    let body: string
    try {
      body = new TextDecoder('utf-8', { fatal: true }).decode(rawBody)
      // Sanity timestamps are in milliseconds; both directions are checked.
      const { timestamp } = decodeSignatureHeader(header)
      if (Math.abs(now() - timestamp) > tolerance) return { ok: false, reason: 'unauthorized' }
      if (!(await isValidSignature(body, header, options.secret))) {
        return { ok: false, reason: 'unauthorized' }
      }
    } catch {
      return { ok: false, reason: 'unauthorized' }
    }

    let parsed: v.InferOutput<typeof payload>
    try {
      parsed = v.parse(payload, JSON.parse(body))
    } catch {
      return { ok: false, reason: 'invalid-event' }
    }

    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          // The sanity-project-id and idempotency-key headers are not signed, so the source is
          // fixed by configuration and the identity comes from the signed document revision.
          id: `${parsed._id}:${parsed._rev}`,
          source: `urn:sanity:${options.projectId}:${options.dataset}`,
          type: 'sanity.document.changed',
          subject: parsed._id,
          data: { id: parsed._id, type: parsed._type, operation: parsed.operation },
        },
      ],
    }
  }
}
