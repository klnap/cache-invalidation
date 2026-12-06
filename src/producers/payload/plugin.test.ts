import { describe, expect, it } from 'bun:test'
import type { Config } from 'payload'

import { createWebhookDispatcher } from '../../webhooks/index.js'

import { cacheInvalidation } from './plugin.ts'
import { readCacheInvalidationCustom } from './revalidation-custom.ts'

const source = 'https://cms.example/revalidation'

describe('readCacheInvalidationCustom', () => {
  it('reads true', () => {
    expect(readCacheInvalidationCustom({ cacheInvalidation: true })).toBe(true)
  })

  it('reads options object', () => {
    expect(readCacheInvalidationCustom({ cacheInvalidation: { excludeFields: ['a'] } })).toEqual({
      excludeFields: ['a'],
    })
  })

  it('returns null when absent', () => {
    expect(readCacheInvalidationCustom({})).toBeUndefined()
  })

  it('returns null when enabled false', () => {
    expect(readCacheInvalidationCustom({ cacheInvalidation: { enabled: false } })).toEqual({
      enabled: false,
    })
  })
})

describe('cacheInvalidation plugin', () => {
  it('accepts an explicitly constructed dispatcher without depending on HTTP', () => {
    const plugin = cacheInvalidation({
      source,
      dispatcher: createWebhookDispatcher({
        targets: {
          website: {
            url: 'https://example.test/revalidate',
            secret: `whsec_${Buffer.from('producer-test-secret').toString('base64')}`,
          },
        },
      }),
    })

    expect(plugin({ collections: [] } as unknown as Config)).toBeDefined()
    expect(() =>
      createWebhookDispatcher({
        targets: {
          website: {
            url: 'not a URL',
            secret: `whsec_${Buffer.from('producer-test-secret').toString('base64')}`,
          },
        },
      }),
    ).toThrow()
    expect(() =>
      cacheInvalidation({
        source,
        dispatcher: { targets: {} } as never,
      }),
    ).toThrow('dispatcher must implement Dispatcher')
    expect(() =>
      cacheInvalidation({
        source: 'not-an-absolute-uri',
        dispatcher: { dispatch: async () => ({ status: 'accepted' as const, results: [] }) },
      }),
    ).toThrow('source must be an absolute URI')
    expect(() =>
      cacheInvalidation({
        source: 'https://cms.example/schéma',
        dispatcher: { dispatch: async () => ({ status: 'accepted' as const, results: [] }) },
      }),
    ).toThrow('source must be an absolute URI')
  })

  it('validates an optional application-owned dataschema URI', () => {
    expect(() =>
      cacheInvalidation({
        source,
        dataschema: 'https://example.com/schemas/resource-change/v1',
        dispatcher: {
          dispatch: async () => ({ status: 'accepted' as const, results: [] }),
        },
      }),
    ).not.toThrow()
    expect(() =>
      cacheInvalidation({
        source,
        dataschema: '/schemas/resource-change/v1',
        dispatcher: {
          dispatch: async () => ({ status: 'accepted' as const, results: [] }),
        },
      }),
    ).toThrow('dataschema must be an absolute URI')
    expect(() =>
      cacheInvalidation({
        source,
        dataschema: 'https://example.com/schéma/v1',
        dispatcher: {
          dispatch: async () => ({ status: 'accepted' as const, results: [] }),
        },
      }),
    ).toThrow('dataschema must be an absolute URI')
  })

  it('wires hooks from custom.cacheInvalidation only', () => {
    const plugin = cacheInvalidation({
      source,
      dispatcher: {
        dispatch: async () => ({ status: 'accepted' as const, results: [] }),
      },
    })

    const config = plugin({
      collections: [
        { slug: 'projects', fields: [], custom: { cacheInvalidation: true } },
        { slug: 'users', fields: [] },
      ],
      globals: [
        { slug: 'home-page', fields: [], custom: { cacheInvalidation: true } },
        { slug: 'settings', fields: [] },
      ],
    } as unknown as Config) as Config

    expect(config.collections?.[0]?.hooks?.afterChange).toBeDefined()
    expect(config.collections?.[0]?.hooks?.afterDelete).toBeDefined()
    expect(config.collections?.[1]?.hooks?.afterChange).toBeUndefined()
    expect(config.globals?.[0]?.hooks?.afterChange).toBeDefined()
    expect(config.globals?.[1]?.hooks?.afterChange).toBeUndefined()
  })

  it('preserves host collections and endpoints without adding queue infrastructure', () => {
    const endpoint = { path: '/host-endpoint', method: 'get' } as never
    const plugin = cacheInvalidation({
      source,
      dispatcher: { dispatch: async () => ({ status: 'accepted' as const, results: [] }) },
    })
    const config = plugin({
      collections: [{ slug: 'host-collection', fields: [] }],
      endpoints: [endpoint],
    } as unknown as Config) as Config

    expect(config.collections).toHaveLength(1)
    expect(config.collections?.[0]?.slug).toBe('host-collection')
    expect(config.endpoints).toEqual([endpoint])
  })

  it('rejects applying the plugin twice instead of duplicating cacheInvalidation hooks', () => {
    const plugin = cacheInvalidation({
      source,
      dispatcher: {
        dispatch: async () => ({ status: 'accepted' as const, results: [] }),
      },
    })
    const once = plugin({
      collections: [{ slug: 'projects', fields: [], custom: { cacheInvalidation: true } }],
    } as unknown as Config) as Config

    expect(() => plugin({ ...once })).toThrow('plugin is already applied')
  })

  it('rejects legacy inline transport and fallback configuration', () => {
    expect(() =>
      cacheInvalidation({
        source,
        dispatcher: {
          default: { dispatch: async () => ({ status: 'failed' as const, results: [] }) },
          fallback: { dispatch: async () => ({ status: 'accepted' as const, results: [] }) },
        } as never,
      }),
    ).toThrow('dispatcher must implement Dispatcher')
  })
})

describe('cacheInvalidation delivery configuration', () => {
  const accepted = { dispatch: async () => ({ status: 'accepted' as const, results: [] }) }
  const webhooks = {
    targets: {
      website: {
        url: 'https://example.test/revalidate',
        secret: `whsec_${Buffer.from('plugin-test-secret').toString('base64')}`,
      },
    },
  }

  it('requires exactly one of webhooks and dispatcher', () => {
    expect(() => cacheInvalidation({ source } as never)).toThrow(
      'exactly one of webhooks or dispatcher',
    )
    expect(() => cacheInvalidation({ source, webhooks, dispatcher: accepted } as never)).toThrow(
      'exactly one of webhooks or dispatcher',
    )
    expect(() => cacheInvalidation({ source, webhooks })).not.toThrow()
    expect(() => cacheInvalidation({ source, dispatcher: accepted })).not.toThrow()
  })

  it('needs no delivery configuration when disabled', () => {
    const plugin = cacheInvalidation({ source, enabled: false } as never)
    const incoming = { collections: [{ slug: 'pages', fields: [] }] } as unknown as Config
    expect(plugin(incoming)).toBe(incoming)
  })

  it('builds the native dispatcher from webhooks and validates routing against the config', () => {
    const pages = [
      { slug: 'pages', fields: [] },
      { slug: 'products', fields: [] },
    ]
    const incoming = { collections: pages, globals: [] } as unknown as Config
    const ok = cacheInvalidation({
      source,
      collections: true,
      webhooks: {
        targets: {
          website: { ...webhooks.targets.website, filter: { collections: ['pages'] } },
        },
      },
    })
    expect(ok(incoming)).toBeDefined()

    const unknown = cacheInvalidation({
      source,
      collections: true,
      webhooks: {
        targets: {
          website: { ...webhooks.targets.website, filter: { collections: ['missing'] as never } },
        },
      },
    })
    expect(() => unknown(incoming)).toThrow(/unknown model/)

    const excluded = cacheInvalidation({
      source,
      collections: true,
      exclude: { collections: ['pages'] },
      webhooks: {
        targets: { website: { ...webhooks.targets.website, filter: { collections: ['pages'] } } },
      },
    })
    expect(() => excluded(incoming)).toThrow(/excluded model/)
  })

  it('installs every lifecycle hook for selected models and none for excluded ones', () => {
    const plugin = cacheInvalidation({
      source,
      collections: true,
      globals: true,
      exclude: { collections: ['audit'], globals: ['internal'] },
      dispatcher: accepted,
    })
    const config = plugin({
      collections: [
        { slug: 'pages', fields: [] },
        { slug: 'audit', fields: [] },
        { slug: 'users', fields: [], auth: true },
      ],
      globals: [
        { slug: 'navigation', fields: [] },
        { slug: 'internal', fields: [] },
      ],
    } as unknown as Config) as Config
    const [pages, audit, users] = config.collections ?? []
    expect(pages?.hooks?.afterChange).toBeDefined()
    expect(pages?.hooks?.afterDelete).toBeDefined()
    expect(pages?.hooks?.beforeDelete).toBeDefined()
    expect(audit?.hooks?.afterChange).toBeUndefined()
    expect(users?.hooks?.afterChange).toBeUndefined()
    expect(config.globals?.[0]?.hooks?.afterChange).toBeDefined()
    expect(config.globals?.[1]?.hooks?.afterChange).toBeUndefined()
  })

  it('keeps application hooks and installs media dependency hooks on the upload collection', () => {
    const own = async () => undefined
    const plugin = cacheInvalidation({
      source,
      dispatcher: accepted,
      globals: { footer: true },
    })
    const config = plugin({
      collections: [{ slug: 'media', upload: true, fields: [], hooks: { afterChange: [own] } }],
      globals: [{ slug: 'footer', fields: [] }],
    } as unknown as Config) as Config
    const afterChange = config.collections?.[0]?.hooks?.afterChange as unknown[]
    expect(afterChange[0]).toBe(own)
    expect(afterChange).toHaveLength(2)
  })

  it('does not install media hooks when the media collection is excluded', () => {
    const plugin = cacheInvalidation({
      source,
      dispatcher: accepted,
      exclude: { collections: ['media'] },
    })
    const config = plugin({
      collections: [{ slug: 'media', upload: true, fields: [] }],
    } as unknown as Config) as Config
    expect(config.collections?.[0]?.hooks?.afterChange).toBeUndefined()
  })

  it('rejects the removed hook selection option', () => {
    const plugin = cacheInvalidation({
      source,
      dispatcher: accepted,
      collections: { pages: { hooks: ['afterChange'] } as never },
    })
    expect(() =>
      plugin({ collections: [{ slug: 'pages', fields: [] }] } as unknown as Config),
    ).toThrow(/removed in 0\.5\.0/)
  })
})
