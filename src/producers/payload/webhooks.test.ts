import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { CollectionConfig, GlobalConfig } from 'payload'

import type { CloudEvent } from '../../core/cloudevents.ts'
import { resolveEffectiveConfig } from './effective-config.ts'
import { createPayloadWebhookDispatcher } from './webhooks.ts'

const secret = `whsec_${Buffer.from('routing-secret').toString('base64')}`
const originalFetch = globalThis.fetch

const collection = (slug: string, extra: Record<string, unknown> = {}) =>
  ({ slug, fields: [], ...extra }) as unknown as CollectionConfig
const global = (slug: string) => ({ slug, fields: [] }) as unknown as GlobalConfig

const incoming = {
  collections: [
    collection('pages'),
    collection('products'),
    collection('articles'),
    collection('navigation'),
    collection('auditLogs'),
    collection('media', { upload: true }),
  ],
  globals: [global('navigation'), global('internalSettings')],
}
const effective = resolveEffectiveConfig(incoming, {
  collections: true,
  globals: true,
  exclude: { collections: ['auditLogs'], globals: ['internalSettings'] },
})

const event = (id: string, type: string, affected: string[] = []): CloudEvent =>
  ({
    specversion: '1.0',
    id,
    source: 'https://cms.example',
    type,
    data: {
      operation: 'update',
      before: { id },
      after: { id },
      ...(affected.length ? { affected: affected.map((t) => ({ type: t, data: { id: t } })) } : {}),
    },
  }) as CloudEvent

beforeEach(() => {
  globalThis.fetch = originalFetch
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

const delivered = (fetchMock: ReturnType<typeof mock>): Map<string, string[]> => {
  const byUrl = new Map<string, string[]>()
  for (const [url, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
    const body = JSON.parse(String(init.body)) as CloudEvent | CloudEvent[]
    const ids = (Array.isArray(body) ? body : [body]).map((entry) => entry.id)
    byUrl.set(url, [...(byUrl.get(url) ?? []), ...ids])
  }
  return byUrl
}

const dispatchThrough = async (
  targets: Record<string, { filter?: unknown }>,
  events: CloudEvent[],
) => {
  const fetchMock = mock(async () => new Response(null, { status: 202 }))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  const dispatcher = createPayloadWebhookDispatcher(
    {
      targets: Object.fromEntries(
        Object.entries(targets).map(([name, target]) => [
          name,
          { url: `https://${name}.test/hook`, secret, ...target },
        ]),
      ),
    } as never,
    effective,
  )
  const outcome = await dispatcher.dispatch({ events })
  return { outcome, deliveries: delivered(fetchMock), requests: fetchMock.mock.calls.length }
}

describe('Payload webhook model routing', () => {
  const targets = {
    website: { filter: { collections: ['pages'], globals: ['navigation'] } },
    shop: { filter: { collections: ['products'], globals: ['navigation'] } },
    magazine: { filter: { collections: ['articles'], globals: ['navigation'] } },
  }

  it('routes each model to exactly the subscribed targets, with no wasted requests', async () => {
    const events = [
      event('page', 'payload.collection.pages'),
      event('product', 'payload.collection.products'),
      event('article', 'payload.collection.articles'),
      event('nav', 'payload.global.navigation'),
      event('unrelated', 'payload.collection.navigation'),
    ]
    const { deliveries, requests } = await dispatchThrough(targets, events)
    expect(deliveries.get('https://website.test/hook')).toEqual(['page', 'nav'])
    expect(deliveries.get('https://shop.test/hook')).toEqual(['product', 'nav'])
    expect(deliveries.get('https://magazine.test/hook')).toEqual(['article', 'nav'])
    expect(requests).toBe(3)
  })

  it('keeps a collection and a global with the same slug distinct', async () => {
    const { deliveries } = await dispatchThrough(
      { onlyGlobal: { filter: { globals: ['navigation'] } } },
      [event('c', 'payload.collection.navigation'), event('g', 'payload.global.navigation')],
    )
    expect(deliveries.get('https://onlyGlobal.test/hook')).toEqual(['g'])
  })

  it('delivers media events through affected models, once per target', async () => {
    const media = event('media-1', 'payload.collection.media', [
      'payload.collection.products',
      'payload.collection.articles',
    ])
    const { deliveries, requests } = await dispatchThrough(targets, [media])
    expect(deliveries.get('https://website.test/hook')).toBeUndefined()
    expect(deliveries.get('https://shop.test/hook')).toEqual(['media-1'])
    expect(deliveries.get('https://magazine.test/hook')).toEqual(['media-1'])
    expect(requests).toBe(2)
  })

  it('does not duplicate an event matched directly and through several affected entries', async () => {
    const media = event('media-2', 'payload.collection.media', [
      'payload.collection.products',
      'payload.collection.products',
      'payload.collection.articles',
    ])
    const { deliveries } = await dispatchThrough(
      { shop: { filter: { collections: ['media', 'products', 'articles'] } } },
      [media],
    )
    expect(deliveries.get('https://shop.test/hook')).toEqual(['media-2'])
  })

  it('ignores malformed affected data when routing', async () => {
    const bad = event('bad', 'payload.collection.media')
    ;(bad.data as Record<string, unknown>).affected = [null, 1, { type: 5 }, { type: {} }, 'x']
    const worse = event('worse', 'payload.collection.media')
    ;(worse.data as Record<string, unknown>).affected = { type: 'payload.collection.products' }
    const { requests } = await dispatchThrough(targets, [bad, worse])
    expect(requests).toBe(0)
  })

  it('sends everything to targets without a filter', async () => {
    const { deliveries } = await dispatchThrough({ all: {} }, [
      event('a', 'payload.collection.pages'),
      event('b', 'payload.global.navigation'),
    ])
    expect(deliveries.get('https://all.test/hook')).toEqual(['a', 'b'])
  })

  it('supports a functional filter for models shared between sites', async () => {
    const belongs = (site: string) => (e: Readonly<CloudEvent>) => {
      const data = e.data as { before?: { site?: string }; after?: { site?: string } }
      return data.before?.site === site || data.after?.site === site
    }
    const moved = {
      ...event('moved', 'payload.collection.pages'),
      data: { operation: 'update', before: { site: 'a' }, after: { site: 'b' } },
    } as CloudEvent
    const { deliveries } = await dispatchThrough(
      {
        siteA: { filter: belongs('a') },
        siteB: { filter: belongs('b') },
        siteC: { filter: belongs('c') },
      },
      [moved],
    )
    expect([...deliveries.keys()].sort()).toEqual([
      'https://siteA.test/hook',
      'https://siteB.test/hook',
    ])
  })

  it('matches exhaustively over every non-empty model subset and media dependency set', async () => {
    const collections = ['pages', 'products', 'articles'] as const
    const subsets = <T>(items: readonly T[]): T[][] => {
      const all: T[][] = [[]]
      for (const item of items) for (const set of [...all]) all.push([...set, item])
      return all
    }
    const events: CloudEvent[] = [
      ...collections.map((slug) => event(`direct-${slug}`, `payload.collection.${slug}`)),
      event('direct-global', 'payload.global.navigation'),
      ...subsets(collections).map((set) =>
        event(
          `media-${set.join('+') || 'none'}`,
          'payload.collection.media',
          set.map((slug) => `payload.collection.${slug}`),
        ),
      ),
    ]
    for (const wanted of subsets(collections)) {
      for (const withGlobal of [false, true]) {
        if (wanted.length === 0 && !withGlobal) continue
        const { deliveries } = await dispatchThrough(
          {
            t: {
              filter: {
                ...(wanted.length ? { collections: wanted } : {}),
                ...(withGlobal ? { globals: ['navigation'] } : {}),
              },
            },
          },
          events,
        )
        const expected = events
          .filter((entry) => {
            const direct = entry.type
              .replace('payload.collection.', '')
              .replace('payload.global.', '')
            const affected = ((entry.data as { affected?: { type: string }[] }).affected ?? []).map(
              (item) => item.type.replace('payload.collection.', ''),
            )
            const matchesDirect = entry.type.startsWith('payload.global.')
              ? withGlobal
              : (wanted as readonly string[]).includes(direct)
            return (
              matchesDirect || affected.some((slug) => (wanted as readonly string[]).includes(slug))
            )
          })
          .map((entry) => entry.id)
        expect(deliveries.get('https://t.test/hook') ?? []).toEqual(expected)
      }
    }
  })
})

describe('Payload webhook target validation', () => {
  const build = (filter: unknown) =>
    createPayloadWebhookDispatcher(
      { targets: { t: { url: 'https://t.test/hook', secret, filter } } } as never,
      effective,
    )

  it.each([
    ['an unknown model', { collections: ['nope'] }, /unknown model/],
    ['an excluded model', { collections: ['auditLogs'] }, /excluded model/],
    ['an excluded global', { globals: ['internalSettings'] }, /excluded model/],
    ['an empty filter', {}, /selects no models/],
    ['empty lists', { collections: [], globals: [] }, /selects no models/],
    ['an unsupported option', { collections: ['pages'], type: 'x' }, /unsupported option/],
    ['a flat list', ['pages'], /model filter or a function/],
    ['non-string slugs', { collections: [1] }, /non-empty strings/],
  ])('rejects %s', (_name, filter, message) => {
    expect(() => build(filter)).toThrow(message)
  })

  it('rejects a model that does not emit events because it is not enabled', () => {
    const quiet = resolveEffectiveConfig(incoming, { collections: { pages: true } })
    expect(() =>
      createPayloadWebhookDispatcher(
        {
          targets: {
            t: { url: 'https://t.test/hook', secret, filter: { collections: ['products'] } },
          },
        } as never,
        quiet,
      ),
    ).toThrow(/does not emit events/)
  })

  it('accepts a media-only subscription because media emits through dependency handling', () => {
    expect(() => build({ collections: ['media'] })).not.toThrow()
  })

  it('accepts duplicate slugs without duplicating delivery', async () => {
    const { deliveries } = await dispatchThrough(
      { t: { filter: { collections: ['pages', 'pages'] } } },
      [event('p', 'payload.collection.pages')],
    )
    expect(deliveries.get('https://t.test/hook')).toEqual(['p'])
  })
})
