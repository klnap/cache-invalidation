import { describe, expect, it } from 'bun:test'
import { aggregateDispatchOutcomes } from '../../src/core/dispatch-outcome.js'
import type { TargetDispatchResult } from '../../src/core/types.js'

const result = (status: TargetDispatchResult['status'], target: string): TargetDispatchResult => ({
  target,
  status,
  attempts: status === 'skipped' ? 0 : 1,
  eventIds: [],
})

describe('aggregateDispatchOutcomes', () => {
  it('distinguishes no delivery from accepted delivery', () => {
    expect(aggregateDispatchOutcomes([])).toMatchObject({
      status: 'skipped',
      reason: 'no-matching-targets',
    })
    expect(aggregateDispatchOutcomes([result('skipped', 'filtered')])).toMatchObject({
      status: 'skipped',
    })
    expect(aggregateDispatchOutcomes([result('accepted', 'website')]).status).toBe('accepted')
  })

  it('preserves partial and ambiguous delivery instead of treating them as acceptance', () => {
    expect(
      aggregateDispatchOutcomes([
        result('accepted', 'website'),
        result('failed', 'search'),
        result('unknown', 'shop'),
      ]).status,
    ).toBe('partial')
    expect(
      aggregateDispatchOutcomes([result('unknown', 'shop'), result('rejected', 'search')]).status,
    ).toBe('unknown')
    expect(
      aggregateDispatchOutcomes([result('rejected', 'website'), result('rejected', 'search')])
        .status,
    ).toBe('rejected')
    expect(
      aggregateDispatchOutcomes([result('failed', 'website'), result('rejected', 'search')]).status,
    ).toBe('failed')
  })
})
