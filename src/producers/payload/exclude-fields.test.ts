import { describe, expect, it } from 'bun:test'

import { normalizeExcludeFields } from './exclude-fields.ts'
import { omitFieldPaths } from './lifecycle/doc-content.ts'

describe('normalizeExcludeFields', () => {
  it('trims and deduplicates excluded field paths', () => {
    expect(normalizeExcludeFields([' title ', 'title', 'slug'])).toEqual(['title', 'slug'])
  })
})

describe('omitFieldPaths', () => {
  it('removes nested paths', () => {
    const doc = { title: 'A', seo: { internalNote: 'x', title: 'SEO' } }
    expect(omitFieldPaths(doc, ['seo.internalNote'])).toEqual({
      title: 'A',
      seo: { title: 'SEO' },
    })
  })
})
