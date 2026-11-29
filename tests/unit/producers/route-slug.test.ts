import { describe, expect, it } from 'bun:test'

import { readIdentifierAtPath } from '../../../src/producers/payload/lifecycle/identifier-field'

describe('readIdentifierAtPath for public route fields', () => {
  it('reads a scalar route field', () => {
    expect(readIdentifierAtPath({ slug: 'tower-1' }, 'slug', 'en', false)).toBe('tower-1')
  })

  it('reads a nested and localized route field', () => {
    expect(
      readIdentifierAtPath(
        { route: { slug: { en: 'tower-1', pl: 'wieza-1' } } },
        'route.slug',
        'pl',
        true,
      ),
    ).toBe('wieza-1')
  })

  it('returns undefined when a route field cannot be represented as a string', () => {
    expect(readIdentifierAtPath({ slug: { nested: true } }, 'slug', 'en', false)).toBeUndefined()
  })
})
