import { describe, expect, it } from 'bun:test'
import { CacheConfigurationError } from '../../../../src/core/errors.js'
import { CACHE_DEFINITION } from '../../../../src/consumers/next/consumer-types.js'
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

  it('returns only the declared helpers, without a bound handler method', () => {
    const cache = defineCache({
      tags: { page: 'page:[id]' },
      paths: { page: '/pages/[id]' },
      rules: ({ tags, paths }) => ({
        tagsOnly: { tags: [tags.page] },
        pathsOnly: { paths: [paths.page] },
      }),
    })

    expect(cache).toBeDefined()
    expect(cache.tags.page({ id: '42' })).toBe('page:42')
    expect(cache.paths.page({ id: '42' })).toBe('/pages/42')
    expect(Object.keys(cache)).toEqual(['tags', 'paths'])
    expect(cache).not.toHaveProperty('config')
  })

  it('prepares one immutable config from the helpers returned to the caller', () => {
    const cache = defineCache({
      tags: { page: 'page:[id]' },
      paths: { page: '/pages/[slug]' },
      rules: ({ tags, paths }) => ({
        page: { tags: [tags.page], paths: [paths.page] },
      }),
    })
    const state = cache[CACHE_DEFINITION]

    expect(state.tagHelpers).toBe(cache.tags)
    expect(state.pathHelpers).toBe(cache.paths)
    expect(Object.isFrozen(cache)).toBe(true)
    expect(Object.isFrozen(state)).toBe(true)
    expect(Object.isFrozen(state.rules)).toBe(true)
  })

  it('keeps object-valued recursive rule groups named tags or paths', () => {
    expect(() =>
      defineCache({
        tags: { page: 'page' },
        rules: ({ tags }) => ({
          tags: { 'example.tag-group': [tags.page] },
          paths: { 'example.path-group': [tags.page] },
        }),
      }),
    ).not.toThrow()
  })

  it('rejects path references in tag arrays and legacy mixed arrays', () => {
    const invalidRules = [
      ({ paths }: { paths: { page: () => string } }) => ({ page: [paths.page] }),
      ({ tags, paths }: { tags: { page: () => string }; paths: { page: () => string } }) => ({
        page: [tags.page, paths.page],
      }),
    ]

    for (const rules of invalidRules) {
      expect(() =>
        defineCache({
          tags: { page: 'page' },
          paths: { page: '/pages/[id]' },
          rules: rules as never,
        }),
      ).toThrow(CacheConfigurationError)
    }
  })

  it('rejects tag references in paths and path references inside tag profiles', () => {
    expect(() =>
      defineCache({
        tags: { page: 'page' },
        paths: { page: '/pages/[id]' },
        rules: ({ tags }) => ({ page: { paths: [tags.page] } as never }),
      }),
    ).toThrow(CacheConfigurationError)

    expect(() =>
      defineCache({
        tags: { page: 'page' },
        paths: { page: '/pages/[id]' },
        rules: ({ paths }) => ({ page: { tags: [['max', [paths.page]]] } as never }),
      }),
    ).toThrow(CacheConfigurationError)
  })
})
