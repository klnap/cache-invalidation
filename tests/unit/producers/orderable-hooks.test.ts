import { describe, expect, it } from 'bun:test'
import { cacheInvalidationOrderableHooks } from '../../../src/producers/payload/lifecycle/orderable-hooks'

describe('cacheInvalidationOrderableHooks', () => {
  it('marks a global reorder as order-only and all-locales on the request', () => {
    const hooks = cacheInvalidationOrderableHooks()
    const req = { context: {} as Record<string, unknown> }
    hooks.beforeWrite(req, { orderScope: 'global' })
    expect(req.context.__cacheInvalidationAllLocales).toBe(true)
    expect(req.context.__cacheInvalidationOrderOnly).toBe(true)
  })

  it('marks a locale reorder as order-only without all-locales', () => {
    const hooks = cacheInvalidationOrderableHooks()
    const req = { context: {} as Record<string, unknown> }
    hooks.beforeWrite(req, { orderScope: 'locale' })
    expect(req.context.__cacheInvalidationAllLocales).toBeUndefined()
    expect(req.context.__cacheInvalidationOrderOnly).toBe(true)
  })

  it('resolves committed and rolled-back requests without throwing when nothing was queued', async () => {
    const hooks = cacheInvalidationOrderableHooks()
    const req = { context: {} }
    await expect(hooks.onCommitted({}, req)).resolves.toBeUndefined()
    expect(() => hooks.onRolledBack(new Error('x'), req)).not.toThrow()
  })
})
