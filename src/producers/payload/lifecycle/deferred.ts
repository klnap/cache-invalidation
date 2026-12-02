/**
 * A caller that owns the transaction can defer revalidation until commit. It begins deferral, runs its
 * writes, then calls `flush()` after commit or `discard()` after rollback.
 *
 * Changes are deduplicated by (type, collection/global, locale, document, operation) before they are
 * dispatched, so a document in a locale is named once even when several writes in the transaction touched it.
 */
import type { Dispatcher, DispatchOutcome } from '../../../core/types.js'
import type { CloudEvent } from '../../../core/cloudevents.js'
import { changesToRevalidationEvents } from '../schema.js'
import { postRevalidationChanges } from './dispatch.js'
import { revalidationLogError } from './log.js'
import type { RevalidationChange } from './types.js'

type DeferredRequest = { context?: Record<string, unknown> }

type RevalidationLogger = {
  error: (message: string) => void
  warn?: (message: string) => void
  info?: (message: string) => void
}

type DeferredChanges = {
  changes: RevalidationChange[]
  source: string
  dataschema?: string
  logger: RevalidationLogger
  dispatcher: Dispatcher
}

export type CacheInvalidationDeferral = {
  /**
   * Dispatches this request's captured changes. The transaction owner must call this only after the
   * outermost transaction commits. The result includes events and delivery outcomes for recovery.
   */
  flush: () => Promise<CacheInvalidationDeferralResult>
  /** Drops captured changes after rollback. It cannot retract a flush that has already started. */
  discard: () => void
}

export type CacheInvalidationDeferralResult = {
  status: DispatchOutcome['status'] | 'discarded'
  deliveries: readonly {
    source: string
    dataschema?: string
    events: readonly CloudEvent[]
    outcome: DispatchOutcome
    /** Present when the dispatcher threw; remote acceptance is unknown. */
    error?: string
  }[]
}

type DeferredQueue = {
  changes: DeferredChanges[]
  seen: Set<string>
  phase: 'active' | 'flushing'
}

/** Private request identity prevents request context from manufacturing a deferral. */
const deferredByRequest = new WeakMap<DeferredRequest, DeferredQueue>()

/** Starts deferral for this request. Nested writes in the same request queue into it. */
export const deferCacheInvalidationUntilCommit = (
  req: DeferredRequest,
): CacheInvalidationDeferral => {
  if (deferredByRequest.has(req)) {
    throw new Error('cacheInvalidation: this request already has an active or flushing deferral')
  }
  const queue: DeferredQueue = { changes: [], seen: new Set(), phase: 'active' }
  deferredByRequest.set(req, queue)
  let state: 'active' | 'flushing' | 'finished' | 'discarded' = 'active'
  let flushPromise: Promise<CacheInvalidationDeferralResult> | undefined

  const release = () => {
    if (deferredByRequest.get(req) === queue) deferredByRequest.delete(req)
  }

  return {
    flush: () => {
      if (flushPromise) return flushPromise
      if (state === 'discarded') return Promise.resolve({ status: 'discarded', deliveries: [] })
      if (state === 'finished') return Promise.resolve({ status: 'accepted', deliveries: [] })
      state = 'flushing'
      queue.phase = 'flushing'
      const pending = queue.changes.splice(0)
      queue.seen.clear()
      const byDispatcher = new Map<Dispatcher, Map<string, DeferredChanges[]>>()
      for (const entry of pending) {
        const bySource = byDispatcher.get(entry.dispatcher) ?? new Map()
        const destination = `${entry.source}\u0000${entry.dataschema ?? ''}`
        bySource.set(destination, [...(bySource.get(destination) ?? []), entry])
        byDispatcher.set(entry.dispatcher, bySource)
      }
      flushPromise = (async () => {
        const deliveries: Array<CacheInvalidationDeferralResult['deliveries'][number]> = []
        try {
          for (const bySource of byDispatcher.values()) {
            for (const entries of bySource.values()) {
              const first = entries[0]
              if (!first) continue
              let events: CloudEvent[]
              try {
                events = changesToRevalidationEvents(
                  entries.flatMap((entry) => entry.changes),
                  first.source,
                  first.dataschema,
                )
              } catch {
                const error = 'Could not create CloudEvents from captured Payload changes.'
                safeLogDeferralError(first.logger, error)
                deliveries.push({
                  source: first.source,
                  ...(first.dataschema === undefined ? {} : { dataschema: first.dataschema }),
                  events: [],
                  outcome: { status: 'failed', results: [] },
                  error,
                })
                continue
              }
              try {
                const outcome = await first.dispatcher.dispatch({ events })
                if (outcome.status !== 'accepted') {
                  const errors = outcome.results.flatMap((result) => result.error?.message ?? [])
                  safeLogDeferralError(
                    first.logger,
                    `dispatcher ${outcome.status}${errors.length ? ` · ${errors.join('; ')}` : ''}`,
                  )
                }
                deliveries.push({
                  source: first.source,
                  ...(first.dataschema === undefined ? {} : { dataschema: first.dataschema }),
                  events,
                  outcome,
                })
              } catch {
                const error =
                  'Dispatcher threw during post-commit delivery; remote outcome is unknown.'
                safeLogDeferralError(first.logger, error)
                deliveries.push({
                  source: first.source,
                  ...(first.dataschema === undefined ? {} : { dataschema: first.dataschema }),
                  events,
                  outcome: { status: 'unknown', results: [] },
                  error,
                })
              }
            }
          }
        } finally {
          state = 'finished'
          release()
        }
        return { status: aggregateDeferredStatus(deliveries), deliveries }
      })()
      return flushPromise
    },
    discard: () => {
      if (state !== 'active') return
      state = 'discarded'
      release()
      queue.changes.length = 0
      queue.seen.clear()
    },
  }
}

const safeLogDeferralError = (logger: RevalidationLogger, message: string): void => {
  try {
    revalidationLogError(logger, message)
  } catch {
    // Logging failures must not hide a committed mutation's delivery outcome.
  }
}

const aggregateDeferredStatus = (
  deliveries: readonly CacheInvalidationDeferralResult['deliveries'][number][],
): CacheInvalidationDeferralResult['status'] => {
  if (deliveries.length === 0 || deliveries.every(({ outcome }) => outcome.status === 'accepted')) {
    return 'accepted'
  }
  if (
    deliveries.some(({ outcome }) => outcome.status === 'accepted' || outcome.status === 'partial')
  ) {
    return 'partial'
  }
  if (deliveries.some(({ outcome }) => outcome.status === 'unknown')) return 'unknown'
  if (deliveries.every(({ outcome }) => outcome.status === 'rejected')) return 'rejected'
  return 'failed'
}

/**
 * Defers changes until `flush()` when a transaction owner is active. Otherwise, dispatch follows a
 * fixed-delay best-effort attempt; Payload hooks do not expose a general post-commit callback.
 */
export const dispatchRevalidationChanges = async ({
  req,
  changes,
  source,
  dataschema,
  logger,
  dispatcher,
}: {
  req: DeferredRequest
  changes: RevalidationChange[]
  source: string
  dataschema?: string
  logger: RevalidationLogger
  dispatcher: Dispatcher
}): Promise<void> => {
  const foundQueue = deferredByRequest.get(req)
  const queueState = foundQueue?.phase === 'active' ? foundQueue : undefined
  const queue = queueState?.changes
  let fresh = changes
  if (queue) {
    fresh = changes.filter((change) => {
      const key = `${source}\u0000${changeKey(change)}`
      if (queueState!.seen.has(key)) return false
      queueState!.seen.add(key)
      return true
    })
  }
  if (fresh.length === 0) return

  if (queue) {
    queue.push({
      changes: fresh,
      source,
      ...(dataschema === undefined ? {} : { dataschema }),
      logger,
      dispatcher,
    })
    return
  }
  scheduleBestEffortDispatch({
    changes: fresh,
    source,
    ...(dataschema === undefined ? {} : { dataschema }),
    dispatcher,
    logger,
  })
}

/**
 * Dispatches after a fixed delay as best effort. The delay does not establish transaction
 * completion or prevent delivery from racing a rollback.
 */
const scheduleBestEffortDispatch = (args: {
  changes: RevalidationChange[]
  source: string
  dataschema?: string
  dispatcher: Dispatcher
  logger: RevalidationLogger
}): void => {
  const timer = setTimeout(async () => {
    await postRevalidationChanges(args)
  }, 1_000)
  timer.unref?.()
}

/** Returns the active deferred queue for this request, if any. */
export const takeDeferredDispatches = (req: DeferredRequest): DeferredChanges[] | undefined => {
  const queue = deferredByRequest.get(req)
  return queue?.phase === 'active' ? queue.changes : undefined
}

const changeKey = (change: RevalidationChange): string =>
  [
    change.type,
    change.slug,
    change.locale,
    String(change.doc.id),
    change.operation,
    JSON.stringify(change.before ?? null),
    JSON.stringify(change.after ?? null),
  ].join('\u0000')
