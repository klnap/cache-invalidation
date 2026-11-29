import { describe, expect, it } from 'bun:test'
import { CacheConfigurationError } from '../../../../src/core/errors.js'
import { defineCache } from '../../../../src/consumers/next/define-cache.js'

describe('defineCache configuration', () => {
  it('reports a missing runtime rules function as a configuration error', () => {
    expect(() => defineCache({ rules: undefined as never })).toThrow(
      new CacheConfigurationError('defineCache() requires a rules function'),
    )
  })

  it('names the top-level schemas option when its shape is invalid', () => {
    expect(() => defineCache({ schemas: [] as never, rules: () => ({}) })).toThrow(
      new CacheConfigurationError('schemas must be a plain object'),
    )
  })

  it('rejects invalid execution layers before a request is handled', () => {
    expect(() => defineCache({ rules: () => ({}), execute: { index: null } as never })).toThrow(
      new CacheConfigurationError('execute must be a plain object of functions'),
    )
  })
})
