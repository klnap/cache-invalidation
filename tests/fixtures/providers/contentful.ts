import { verifyRequest } from '@contentful/node-apps-toolkit'
import * as v from 'valibot'
import type { WebhookAdapter } from '../../../src/webhooks/index.js'

const payload = v.object({
  sys: v.object({
    id: v.pipe(v.string(), v.minLength(1)),
    space: v.object({ sys: v.object({ id: v.string() }) }),
    environment: v.object({ sys: v.object({ id: v.string() }) }),
    // Present on published entries; deletion tombstones carry fewer fields.
    revision: v.optional(v.number()),
    version: v.optional(v.number()),
    updatedAt: v.optional(v.string()),
    deletedAt: v.optional(v.string()),
    contentType: v.optional(v.object({ sys: v.object({ id: v.string() }) })),
  }),
})

const OPERATIONS: Record<string, 'publish' | 'unpublish' | 'delete'> = {
  'ContentManagement.Entry.publish': 'publish',
  'ContentManagement.Entry.unpublish': 'unpublish',
  'ContentManagement.Entry.delete': 'delete',
}

/**
 * The headers the SDK treats as signed. It splits the list on ',' and matches names exactly as
 * written, so trimming or lower-casing entries would call a header signed that it ignores.
 */
export const signedHeaderNames = (list: string | null): ReadonlySet<string> =>
  new Set((list ?? '').trim().split(','))

export type ContentfulAdapterOptions = {
  secret: string
  spaceId: string
  environmentId: string
  /** Contentful signatures older than this are rejected. */
  maxAgeSeconds?: number
  now?: () => number
}

export const createContentfulAdapter = (options: ContentfulAdapterOptions): WebhookAdapter => {
  const now = options.now ?? Date.now
  return ({ method, url, headers, rawBody }) => {
    let body: string
    try {
      body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBody)
    } catch {
      return { ok: false, reason: 'unauthorized' }
    }

    // The SDK rejects old signatures but accepts timestamps in the future.
    const timestamp = headers.get('x-contentful-timestamp') ?? ''
    if (!/^\d+$/.test(timestamp) || Number(timestamp) > now() + 5_000) {
      return { ok: false, reason: 'unauthorized' }
    }

    const signed = signedHeaderNames(headers.get('x-contentful-signed-headers'))
    if (!signed.has('x-contentful-topic')) return { ok: false, reason: 'unauthorized' }

    const target = new URL(url)
    try {
      const authentic = verifyRequest(
        options.secret,
        {
          method,
          // The signature covers the query string as well as the path.
          path: `${target.pathname}${target.search}`,
          headers: Object.fromEntries(headers),
          body,
        },
        options.maxAgeSeconds ?? 60,
      )
      if (!authentic) return { ok: false, reason: 'unauthorized' }
    } catch {
      return { ok: false, reason: 'unauthorized' }
    }

    const operation = OPERATIONS[headers.get('x-contentful-topic') ?? '']
    // Authenticated but irrelevant topics (for example Entry.save) need no invalidation.
    if (!operation) return { ok: true, events: [] }

    let parsed: v.InferOutput<typeof payload>
    try {
      parsed = v.parse(payload, JSON.parse(body))
    } catch {
      return { ok: false, reason: 'invalid-event' }
    }
    const { sys } = parsed
    if (sys.space.sys.id !== options.spaceId || sys.environment.sys.id !== options.environmentId) {
      return { ok: false, reason: 'forbidden' }
    }

    // Identity: a provider-defined idempotency key, but only when the signature covers it.
    // Otherwise it is derived from the signed body. Unsigned headers are never used.
    const signedKey = signed.has('x-contentful-idempotency-key')
      ? headers.get('x-contentful-idempotency-key')
      : null
    const marker = sys.revision ?? sys.version ?? sys.updatedAt ?? sys.deletedAt
    if (!signedKey && marker === undefined) return { ok: false, reason: 'invalid-event' }
    const id = signedKey ?? `${operation}:${sys.id}:${marker}`

    return {
      ok: true,
      events: [
        {
          specversion: '1.0',
          id,
          source: `urn:contentful:${options.spaceId}:${options.environmentId}`,
          type: 'contentful.entry.changed',
          subject: sys.id,
          data: {
            id: sys.id,
            operation,
            ...(sys.contentType ? { contentType: sys.contentType.sys.id } : {}),
          },
        },
      ],
    }
  }
}
