import { decodeSignatureHeader, isValidSignature, SIGNATURE_HEADER_NAME } from '@sanity/webhook'
import * as v from 'valibot'
import type { WebhookAdapter } from '../../../src/webhooks/index.js'

// Webhook projection configured in Sanity: raw snapshots only, no normalization.
//   { "before": before(), "after": after() }
const snapshot = v.looseObject({
  _id: v.pipe(v.string(), v.minLength(1)),
  _type: v.pipe(v.string(), v.minLength(1)),
  _rev: v.pipe(v.string(), v.minLength(1)),
})
const payload = v.object({ before: v.nullable(snapshot), after: v.nullable(snapshot) })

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
      body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBody)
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
    const { before, after } = parsed
    const current = after ?? before
    // A delivery without any snapshot, or whose snapshots disagree, is not a document change.
    if (!current) return { ok: false, reason: 'invalid-event' }
    if (before && after && (before._id !== after._id || before._type !== after._type)) {
      return { ok: false, reason: 'invalid-event' }
    }
    // Draft documents are not public content.
    if (current._id.startsWith('drafts.')) return { ok: true, events: [] }

    const operation = !before ? 'create' : !after ? 'delete' : 'update'
    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          // The operation is part of the identity: a deletion carries the revision the previous
          // update produced, so revision alone would collide with that update.
          id: `${operation}:${current._id}:${current._rev}`,
          // The sanity-project-id header is not signed; the source is bound by configuration.
          source: `urn:sanity:${options.projectId}:${options.dataset}`,
          type: `sanity.document.${current._type}`,
          subject: current._id,
          data: { operation, before, after },
        },
      ],
    }
  }
}
