import { describe, expect, it } from 'bun:test'
import type { CollectionConfig, GlobalConfig } from 'payload'

import { resolveEffectiveConfig } from './effective-config.ts'
import { discoverMediaReferences } from './media/media-references.ts'

const upload = (name: string) => ({ name, type: 'upload', relationTo: 'media' }) as never

const collection = (slug: string, extra: Record<string, unknown> = {}): CollectionConfig =>
  ({ slug, fields: [], ...extra }) as unknown as CollectionConfig
const global = (slug: string, extra: Record<string, unknown> = {}): GlobalConfig =>
  ({ slug, fields: [], ...extra }) as unknown as GlobalConfig

const site = {
  collections: [
    collection('pages'),
    collection('products'),
    collection('users', { auth: true }),
    collection('media', { upload: true }),
    collection('payload-preferences'),
  ],
  globals: [global('navigation'), global('internalSettings')],
}

const keys = (map: ReadonlyMap<string, unknown>) => [...map.keys()].sort()

describe('resolveEffectiveConfig selection', () => {
  it('selects nothing unless a model opts in', () => {
    const effective = resolveEffectiveConfig(site, {})
    expect(keys(effective.collections)).toEqual([])
    expect(keys(effective.globals)).toEqual([])
    expect(effective.media?.slug).toBe('media')
  })

  it('selects explicit models only', () => {
    const effective = resolveEffectiveConfig(site, {
      collections: { pages: true, products: false },
      globals: { navigation: {} },
    })
    expect(keys(effective.collections)).toEqual(['pages'])
    expect(keys(effective.globals)).toEqual(['navigation'])
  })

  it('selects automatically without auth, system and media collections', () => {
    const effective = resolveEffectiveConfig(site, { collections: true, globals: true })
    expect(keys(effective.collections)).toEqual(['pages', 'products'])
    expect(keys(effective.globals)).toEqual(['internalSettings', 'navigation'])
    expect(effective.emitting.collections.has('media')).toBe(true)
    expect(effective.emitting.collections.has('users')).toBe(false)
  })

  it('lets a model opt back in to what automatic selection skipped', () => {
    const withAuth = {
      ...site,
      collections: [
        ...site.collections.slice(0, 2),
        collection('users', { auth: true, custom: { cacheInvalidation: true } }),
      ],
    }
    const effective = resolveEffectiveConfig(withAuth, { collections: true })
    expect(keys(effective.collections)).toContain('users')
  })

  it('applies local configuration over central configuration', () => {
    const local = {
      ...site,
      collections: [
        collection('pages', { custom: { cacheInvalidation: false } }),
        collection('products', { custom: { cacheInvalidation: true } }),
      ],
    }
    const effective = resolveEffectiveConfig(local, {
      collections: { pages: true, products: false },
    })
    expect(keys(effective.collections)).toEqual(['products'])
  })

  it('treats an options object without `enabled` as enabled, and enabled:false as disabled', () => {
    const effective = resolveEffectiveConfig(site, {
      collections: { pages: { excludeFields: ['a'] }, products: { enabled: false } },
    })
    expect(keys(effective.collections)).toEqual(['pages'])
  })
})

describe('resolveEffectiveConfig exclusion is absolute', () => {
  it('beats central, automatic and local enablement', () => {
    const local = {
      ...site,
      collections: [
        collection('pages', { custom: { cacheInvalidation: true } }),
        ...site.collections.slice(1),
      ],
      globals: [global('navigation', { custom: { cacheInvalidation: true } })],
    }
    const effective = resolveEffectiveConfig(local, {
      collections: true,
      globals: { navigation: true },
      exclude: { collections: ['pages'], globals: ['navigation'] },
    })
    expect(effective.collections.has('pages')).toBe(false)
    expect(effective.globals.has('navigation')).toBe(false)
    expect(effective.emitting.collections.has('pages')).toBe(false)
  })

  it('removes an excluded media collection from every path', () => {
    const local = {
      ...site,
      collections: site.collections.map((entry) =>
        entry.slug === 'media'
          ? collection('media', { upload: true, custom: { cacheInvalidation: true } })
          : entry,
      ),
    }
    const effective = resolveEffectiveConfig(local, {
      collections: { media: true },
      exclude: { collections: ['media'] },
    })
    expect(effective.media).toBeUndefined()
    expect(effective.collections.has('media')).toBe(false)
    expect(effective.emitting.collections.has('media')).toBe(false)
  })

  it('keeps an excluded model out of media dependents even if it references media', () => {
    const config = {
      collections: [
        collection('media', { upload: true }),
        collection('pages', { fields: [upload('hero')] }),
        collection('audit', { fields: [upload('hero')] }),
      ],
      globals: [],
    }
    const effective = resolveEffectiveConfig(config, {
      collections: true,
      exclude: { collections: ['audit'] },
    })
    const refs = discoverMediaReferences(config as never, 'media', {
      collections: Object.fromEntries(effective.collections),
      globals: Object.fromEntries(effective.globals),
    })
    expect(refs.map((ref) => ref.slug)).toEqual(['pages'])
  })

  it('rejects unknown models', () => {
    expect(() => resolveEffectiveConfig(site, { exclude: { collections: ['nope'] } })).toThrow(
      /unknown/,
    )
    expect(() => resolveEffectiveConfig(site, { collections: { nope: true } })).toThrow(/unknown/)
  })
})

describe('resolveEffectiveConfig media', () => {
  it('lets an unselected media collection take part through dependency handling', () => {
    expect(resolveEffectiveConfig(site, {}).media?.slug).toBe('media')
  })

  it('does not re-enable an explicitly disabled media collection', () => {
    for (const input of [
      { collections: { media: false } },
      { collections: { media: { enabled: false } } },
    ]) {
      const effective = resolveEffectiveConfig(site, input as never)
      expect(effective.media).toBeUndefined()
      expect(effective.collections.has('media')).toBe(false)
    }
    const local = {
      ...site,
      collections: site.collections.map((entry) =>
        entry.slug === 'media'
          ? collection('media', { upload: true, custom: { cacheInvalidation: false } })
          : entry,
      ),
    }
    expect(resolveEffectiveConfig(local, {}).media).toBeUndefined()
  })

  it('media:false turns dependency handling off but keeps ordinary media events when enabled', () => {
    const off = resolveEffectiveConfig(site, { media: false })
    expect(off.media).toBeUndefined()
    expect(off.emitting.collections.has('media')).toBe(false)

    const ordinary = resolveEffectiveConfig(site, { media: false, collections: { media: true } })
    expect(ordinary.media).toBeUndefined()
    expect(ordinary.collections.has('media')).toBe(true)
  })

  it('dependency handling replaces the ordinary hook instead of duplicating it', () => {
    const effective = resolveEffectiveConfig(site, { collections: { media: true } })
    expect(effective.media?.slug).toBe('media')
    expect(effective.collections.has('media')).toBe(false)
    expect(effective.emitting.collections.has('media')).toBe(true)
  })

  it('includes centrally enabled globals in dependency discovery', () => {
    const config = {
      collections: [collection('media', { upload: true })],
      globals: [global('footer', { fields: [upload('logo')] })],
    }
    const effective = resolveEffectiveConfig(config, { globals: { footer: true } })
    const refs = discoverMediaReferences(config as never, 'media', {
      collections: Object.fromEntries(effective.collections),
      globals: Object.fromEntries(effective.globals),
    })
    expect(refs).toEqual([{ type: 'global', slug: 'footer', path: ['logo'] }])
  })
})

describe('resolveEffectiveConfig excludeFields', () => {
  it('combines global, central, local and media lists instead of replacing them', () => {
    const config = {
      collections: [
        collection('products', {
          custom: { cacheInvalidation: { excludeFields: ['local', 'shared'] } },
        }),
        collection('media', {
          upload: true,
          custom: { cacheInvalidation: { excludeFields: ['mediaLocal'] } },
        }),
      ],
      globals: [
        global('navigation', { custom: { cacheInvalidation: { excludeFields: ['gLocal'] } } }),
      ],
    }
    const effective = resolveEffectiveConfig(config, {
      excludeFields: ['global', ' shared '],
      collections: { products: { excludeFields: ['central'] } },
      globals: { navigation: true },
      media: { collection: config.collections[1]!, excludeFields: ['mediaPlugin'] },
    })
    expect(effective.collections.get('products')?.excludeFields).toEqual([
      'global',
      'shared',
      'central',
      'local',
    ])
    expect(effective.globals.get('navigation')?.excludeFields).toEqual([
      'global',
      'shared',
      'gLocal',
    ])
    expect(effective.media?.model.excludeFields).toEqual([
      'global',
      'shared',
      'mediaPlugin',
      'mediaLocal',
    ])
  })

  it('local projection and filter win over central ones', () => {
    const central = () => ({ id: 'central' })
    const local = () => ({ id: 'local' })
    const config = {
      collections: [collection('pages', { custom: { cacheInvalidation: { projection: local } } })],
      globals: [],
    }
    const effective = resolveEffectiveConfig(config, {
      collections: { pages: { projection: central } },
    })
    expect(effective.collections.get('pages')?.projection).toBe(local)
  })
})

describe('resolveEffectiveConfig removed options', () => {
  it('rejects hook selection loudly instead of ignoring it', () => {
    const config = {
      collections: [
        collection('pages', { custom: { cacheInvalidation: { hooks: ['afterChange'] } } }),
      ],
      globals: [],
    }
    expect(() => resolveEffectiveConfig(config, {})).toThrow(/removed in 0\.5\.0/)
    expect(() =>
      resolveEffectiveConfig(
        { collections: [collection('pages')], globals: [] },
        { collections: { pages: { hooks: ['afterChange'] } as never } },
      ),
    ).toThrow(/removed in 0\.5\.0/)
  })
})
