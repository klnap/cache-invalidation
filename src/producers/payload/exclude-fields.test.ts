import { describe, expect, it } from 'bun:test'

import {
  normalizeExcludeFields,
  readCacheInvalidationExcludeFields,
  resolveExcludeFields,
} from './exclude-fields.ts'
import { omitFieldPaths } from './lifecycle/doc-content.ts'

describe('readCacheInvalidationExcludeFields', () => {
  it('returns undefined when excludeFields omitted', () => {
    expect(readCacheInvalidationExcludeFields({ cacheInvalidation: true })).toBeUndefined()
    expect(
      readCacheInvalidationExcludeFields({ cacheInvalidation: { projection: () => ({}) } }),
    ).toBeUndefined()
  })

  it('returns explicit list including empty array', () => {
    expect(
      readCacheInvalidationExcludeFields({ cacheInvalidation: { excludeFields: [] } }),
    ).toEqual([])
    expect(
      readCacheInvalidationExcludeFields({ cacheInvalidation: { excludeFields: ['description'] } }),
    ).toEqual(['description'])
  })

  it('reads excludeFields when enabled is false (media dependents)', () => {
    expect(
      readCacheInvalidationExcludeFields({
        cacheInvalidation: { enabled: false, excludeFields: ['name', 'alt'] },
      }),
    ).toEqual(['name', 'alt'])
  })
})

describe('resolveExcludeFields', () => {
  it('uses plugin defaults when schema omits excludeFields', () => {
    expect(
      resolveExcludeFields({
        schemaCustom: { cacheInvalidation: true },
        pluginExcludeFields: ['name'],
      }),
    ).toEqual(['name'])
  })

  it('replaces plugin list when schema sets excludeFields', () => {
    expect(
      resolveExcludeFields({
        schemaCustom: { cacheInvalidation: { excludeFields: ['description'] } },
        pluginExcludeFields: ['name'],
        pluginCollectionExcludeFields: { redirects: ['description'] },
        collectionSlug: 'redirects',
      }),
    ).toEqual(['description'])
  })

  it('uses plugin per-collection list before global plugin default', () => {
    expect(
      resolveExcludeFields({
        schemaCustom: { cacheInvalidation: true },
        collectionSlug: 'redirects',
        pluginCollectionExcludeFields: { redirects: ['description'] },
        pluginExcludeFields: ['name'],
      }),
    ).toEqual(['description'])
  })

  it('CMS collection list wins over plugin per-collection', () => {
    expect(
      resolveExcludeFields({
        schemaCustom: { cacheInvalidation: { excludeFields: ['from'] } },
        collectionSlug: 'redirects',
        pluginCollectionExcludeFields: { redirects: ['description'] },
        pluginExcludeFields: ['name'],
      }),
    ).toEqual(['from'])
  })

  it('uses plugin per-global before global default', () => {
    expect(
      resolveExcludeFields({
        schemaCustom: { cacheInvalidation: true },
        globalSlug: 'home-page',
        pluginGlobalExcludeFields: { 'home-page': ['internalNote'] },
        pluginExcludeFields: ['name'],
      }),
    ).toEqual(['internalNote'])
  })

  it('prefers media schema over plugin for dependents', () => {
    expect(
      resolveExcludeFields({
        isMediaDependent: true,
        mediaSchemaCustom: { cacheInvalidation: { excludeFields: ['name'] } },
        pluginExcludeFields: ['description'],
        mediaPluginExcludeFields: ['alt'],
      }),
    ).toEqual(['name'])
  })

  it('falls back to media plugin then global plugin for dependents', () => {
    expect(
      resolveExcludeFields({
        isMediaDependent: true,
        mediaPluginExcludeFields: ['alt'],
        pluginExcludeFields: ['name'],
      }),
    ).toEqual(['alt'])
  })
})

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
