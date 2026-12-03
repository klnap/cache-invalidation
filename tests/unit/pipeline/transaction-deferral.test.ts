import { describe, expect, it, mock } from 'bun:test'

import type { DispatchInput } from '../../../src/core/types'
import {
  deferCacheInvalidationUntilCommit,
  dispatchRevalidationChanges,
  takeDeferredDispatches,
} from '../../../src/producers/payload/lifecycle/deferred'
import type { RevalidationChange } from '../../../src/producers/payload/lifecycle/types'

describe('deferCacheInvalidationUntilCommit', () => {
  it('does not expose a deferred queue when no deferral is active', () => {
    expect(takeDeferredDispatches({ context: {} })).toBeUndefined()
    expect(takeDeferredDispatches({})).toBeUndefined()
  })

  it('uses private request identity instead of trusting client-controlled context', () => {
    const req = { context: { __cacheInvalidationDeferred: [] } }
    expect(takeDeferredDispatches(req)).toBeUndefined()
    const deferral = deferCacheInvalidationUntilCommit(req)
    expect(takeDeferredDispatches(req)).toEqual([])
    expect(() => deferCacheInvalidationUntilCommit(req)).toThrow(
      'this request already has an active or flushing deferral',
    )
    deferral.discard()
    expect(takeDeferredDispatches(req)).toBeUndefined()
    expect(req.context.__cacheInvalidationDeferred).toEqual([])
  })

  it('dispatches deduplicated changes only when the owner flushes after commit', async () => {
    const req: { context: Record<string, unknown> } = { context: {} }
    const dispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'accepted' as const,
        results: [],
      })),
    }
    const change: RevalidationChange = {
      type: 'collection',
      slug: 'projects',
      operation: 'update',
      locale: 'en',
      doc: { id: '1', slug: 'tower' },
      before: { id: '1', slug: 'old-tower' },
      after: { id: '1', slug: 'tower' },
    }
    const deferral = deferCacheInvalidationUntilCommit(req)

    await dispatchRevalidationChanges({
      req,
      changes: [change, change],
      source: 'https://cms.example/revalidation',
      dispatcher,
      logger: { error: () => {} },
    })

    expect(dispatcher.dispatch).not.toHaveBeenCalled()
    const result = await deferral.flush()
    expect(result.status).toBe('accepted')
    expect(result.deliveries).toHaveLength(1)
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1)
    await deferral.flush()
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1)
    expect(dispatcher.dispatch.mock.calls[0]![0].events[0]!.data).toMatchObject({
      operation: 'update',
      before: { id: '1', slug: 'old-tower' },
      after: { id: '1', slug: 'tower' },
    })
  })

  it('discards deferred changes after rollback', async () => {
    const req: { context: Record<string, unknown> } = { context: {} }
    const dispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'accepted' as const,
        results: [],
      })),
    }
    const deferral = deferCacheInvalidationUntilCommit(req)

    await dispatchRevalidationChanges({
      req,
      changes: [
        {
          type: 'global',
          slug: 'home',
          operation: 'update',
          locale: 'en',
          doc: { id: 'home' },
        },
      ],
      source: 'https://cms.example/revalidation',
      dispatcher,
      logger: { error: () => {} },
    })

    deferral.discard()
    expect(await deferral.flush()).toMatchObject({ status: 'discarded', deliveries: [] })
    expect(dispatcher.dispatch).not.toHaveBeenCalled()
  })

  it('keeps deferred changes from distinct producer sources independent', async () => {
    const req: { context: Record<string, unknown> } = { context: {} }
    const dispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'accepted' as const,
        results: [],
      })),
    }
    const change: RevalidationChange = {
      type: 'collection',
      slug: 'projects',
      operation: 'update',
      locale: 'en',
      doc: { id: '1', slug: 'tower' },
      before: { id: '1', slug: 'old-tower' },
      after: { id: '1', slug: 'tower' },
    }
    const deferral = deferCacheInvalidationUntilCommit(req)
    const logger = { error: () => {} }

    await dispatchRevalidationChanges({
      req,
      changes: [change],
      source: 'https://cms-one.example/revalidation',
      dispatcher,
      logger,
    })
    await dispatchRevalidationChanges({
      req,
      changes: [change],
      source: 'https://cms-two.example/revalidation',
      dispatcher,
      logger,
    })
    const result = await deferral.flush()

    expect(dispatcher.dispatch).toHaveBeenCalledTimes(2)
    expect(result.status).toBe('accepted')
    expect(result.deliveries).toHaveLength(2)
    expect(dispatcher.dispatch.mock.calls.map(([input]) => input.events[0]?.source)).toEqual([
      'https://cms-one.example/revalidation',
      'https://cms-two.example/revalidation',
    ])
  })

  it('isolates deferred events for concurrent request objects', async () => {
    const firstReq = {}
    const secondReq = {}
    const firstDispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'accepted' as const,
        results: [],
      })),
    }
    const secondDispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'accepted' as const,
        results: [],
      })),
    }
    const change: RevalidationChange = {
      type: 'global',
      slug: 'homepage',
      operation: 'update',
      locale: 'en',
      doc: { id: 'homepage' },
      before: { title: 'old' },
      after: { title: 'new' },
    }
    const first = deferCacheInvalidationUntilCommit(firstReq)
    const second = deferCacheInvalidationUntilCommit(secondReq)

    await dispatchRevalidationChanges({
      req: firstReq,
      changes: [change],
      source: 'https://one.example/events',
      dispatcher: firstDispatcher,
      logger: { error: () => {} },
    })
    await dispatchRevalidationChanges({
      req: secondReq,
      changes: [{ ...change, after: { title: 'second request' } }],
      source: 'https://two.example/events',
      dispatcher: secondDispatcher,
      logger: { error: () => {} },
    })

    expect(await first.flush()).toMatchObject({ status: 'accepted' })
    expect(await second.flush()).toMatchObject({ status: 'accepted' })
    expect(firstDispatcher.dispatch.mock.calls[0]?.[0].events[0]?.source).toBe(
      'https://one.example/events',
    )
    expect(secondDispatcher.dispatch.mock.calls[0]?.[0].events[0]?.source).toBe(
      'https://two.example/events',
    )
    expect(secondDispatcher.dispatch.mock.calls[0]?.[0].events[0]?.data).toMatchObject({
      after: { title: 'second request' },
    })
  })

  it('shares concurrent flush calls and returns retryable event identity after unknown delivery', async () => {
    const req = {}
    let start!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (start = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const dispatcher = {
      dispatch: mock(async (_input: DispatchInput) => {
        start()
        await blocked
        throw new Error('connection reset after remote acceptance')
      }),
    }
    const change: RevalidationChange = {
      type: 'collection',
      slug: 'projects',
      operation: 'update',
      locale: 'en',
      doc: { id: '1', slug: 'tower' },
      before: { id: '1', slug: 'old-tower' },
      after: { id: '1', slug: 'tower' },
    }
    const deferral = deferCacheInvalidationUntilCommit(req)
    await dispatchRevalidationChanges({
      req,
      changes: [change],
      source: 'https://cms.example/revalidation',
      dispatcher,
      logger: { error: () => {} },
    })

    const first = deferral.flush()
    await started
    expect(deferral.flush()).toBe(first)
    deferral.discard()
    release()

    const result = await first
    expect(result.status).toBe('unknown')
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1)
    expect(result.deliveries[0]?.outcome.status).toBe('unknown')
    expect(result.deliveries[0]?.error).toContain('remote outcome is unknown')
    expect(result.deliveries[0]?.events[0]?.id).toMatch(/^rev_/)
    expect(await deferral.flush()).toBe(result)
  })

  it('reports partial delivery across source groups', async () => {
    const req = {}
    const dispatcher = {
      dispatch: mock(async (input: DispatchInput) => ({
        status:
          input.events[0]?.source === 'https://cms-one.example/events'
            ? ('accepted' as const)
            : ('rejected' as const),
        results: [],
      })),
    }
    const change: RevalidationChange = {
      type: 'global',
      slug: 'home',
      operation: 'update',
      locale: 'en',
      doc: { id: 'home' },
      before: { id: 'home' },
      after: { id: 'home' },
    }
    const deferral = deferCacheInvalidationUntilCommit(req)
    for (const source of ['https://cms-one.example/events', 'https://cms-two.example/events']) {
      await dispatchRevalidationChanges({
        req,
        changes: [change],
        source,
        dispatcher,
        logger: { error: () => {} },
      })
    }

    const result = await deferral.flush()
    expect(result.status).toBe('partial')
    expect(result.deliveries.map(({ outcome }) => outcome.status)).toEqual(['accepted', 'rejected'])
  })

  it('preserves partial target success returned by one dispatcher', async () => {
    const req = {}
    const dispatcher = {
      dispatch: mock(async (_input: DispatchInput) => ({
        status: 'partial' as const,
        results: [
          { target: 'accepted', deliveryId: 'wh_a', status: 'accepted' as const, attempts: 1 },
          { target: 'failed', deliveryId: 'wh_b', status: 'failed' as const, attempts: 2 },
        ],
      })),
    }
    const deferral = deferCacheInvalidationUntilCommit(req)
    await dispatchRevalidationChanges({
      req,
      changes: [
        {
          type: 'global',
          slug: 'homepage',
          operation: 'update',
          locale: 'en',
          doc: { id: 'homepage' },
          before: { id: 'homepage', title: 'old' },
          after: { id: 'homepage', title: 'new' },
        },
      ],
      source: 'https://cms.example/events',
      dispatcher,
      logger: { error: () => {} },
    })

    const result = await deferral.flush()
    expect(result.status).toBe('partial')
    expect(result.deliveries[0]?.outcome.results.map(({ status }) => status)).toEqual([
      'accepted',
      'failed',
    ])
  })

  it('allows a new deferral on a request after its previous deferral finishes', async () => {
    const req = {}
    const first = deferCacheInvalidationUntilCommit(req)
    await first.flush()
    const second = deferCacheInvalidationUntilCommit(req)
    expect(takeDeferredDispatches(req)).toEqual([])
    second.discard()
  })
})
