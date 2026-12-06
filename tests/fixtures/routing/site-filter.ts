import type { CloudEvent } from '../../../src/core/cloudevents.js'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const siteOf = (snapshot: unknown): string | undefined =>
  isRecord(snapshot) && typeof snapshot.site === 'string' ? snapshot.site : undefined

/**
 * Application-owned routing predicate for models that several sites share. It reads only
 * what the event contains, treats anything unexpected as "not for this site", and never throws.
 *
 * - A shared model's own event is for `site` when its previous or current snapshot is.
 *   Create has only `after`; delete and unpublish have only `before`; a move has both.
 * - A media event is for `site` when a supported affected resource of a shared model
 *   currently belongs to it. `affected` carries current public state only.
 *
 * The model's `projection` must keep `site`, or neither check can see it.
 */
export const belongsToSite =
  (site: string, sharedCollections: readonly string[]) =>
  (event: Readonly<CloudEvent>): boolean => {
    const data: unknown = event.data
    if (!isRecord(data)) return false
    const shared = sharedCollections.map((slug) => `payload.collection.${slug}`)
    if (shared.includes(event.type)) {
      return siteOf(data.before) === site || siteOf(data.after) === site
    }
    if (event.type === 'payload.collection.media' && Array.isArray(data.affected)) {
      return data.affected.some(
        (entry: unknown) =>
          isRecord(entry) &&
          typeof entry.type === 'string' &&
          shared.includes(entry.type) &&
          siteOf(entry.data) === site,
      )
    }
    return false
  }
