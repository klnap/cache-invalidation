import { describe, expect, it } from 'bun:test'
import { readFile } from 'node:fs/promises'
import {
  createCacheInvalidationHandler,
  defineCache,
} from '@klnap/cache-invalidation/consumers/next'

const publicExports = {
  '.': [
    'CacheConfigurationError',
    'CacheRequestError',
    'CacheSchemaError',
    'CacheSourceError',
    'CLOUDEVENTS_BATCH_JSON',
    'CLOUDEVENTS_JSON',
    'CloudEventParseError',
    'aggregateDispatchOutcomes',
    'createDispatchError',
    'createCacheInvalidationProducer',
    'matchesEventSelector',
    'parseCloudEvents',
    'resourceChangeV1DataSchema',
    'serializeCloudEvent',
    'serializeCloudEventBatch',
    'validateStandardSchema',
  ],
  './producers/payload': [
    'normalizeExcludeFields',
    'readCacheInvalidationExcludeFields',
    'resolveExcludeFields',
    'deferCacheInvalidationUntilCommit',
    'cacheInvalidation',
  ],
  './webhooks': ['createWebhookDispatcher', 'createWebhookHandler'],
  './consumers': ['createCacheConsumer'],
  './consumers/next': ['createCacheInvalidationHandler', 'createNextCacheConsumer', 'defineCache'],
} as const

describe('package export subpaths', () => {
  it('keeps the public package paths explicit', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { exports: Record<string, unknown> }
    expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(publicExports).sort())
  })

  for (const [subpath, names] of Object.entries(publicExports)) {
    it(`resolves ${subpath}`, async () => {
      const specifier =
        subpath === '.'
          ? '@klnap/cache-invalidation'
          : `@klnap/cache-invalidation${subpath.slice(1)}`
      const mod = await import(specifier)
      expect(Object.keys(mod).sort()).toEqual([...names].sort())
      if (subpath === './consumers/next') {
        expect(mod).not.toHaveProperty('cacheInvalidationHandler')
        expect(mod).not.toHaveProperty('revalidationHandler')
        expect(mod).not.toHaveProperty('defineRevalidation')
        const cache = defineCache({
          tags: { pages: 'pages' },
          rules: ({ tags }) => ({ 'payload.collection.pages': [tags.pages] }),
        })
        expect(Object.keys(cache)).toEqual(['tags', 'paths'])
        expect(cache).not.toHaveProperty('handler')
        expect(
          typeof createCacheInvalidationHandler({
            cache,
            secret: 'whsec_c2VjcmV0',
          }),
        ).toBe('function')
      }
      if (subpath === './producers/payload') {
        expect(mod).not.toHaveProperty('revalidation')
      }
    })
  }

  it('webhooks entrypoint exposes only the current transport API', async () => {
    const mod = await import('@klnap/cache-invalidation/webhooks')
    expect(mod).not.toHaveProperty('http')
    expect(mod).not.toHaveProperty('normalizeTargets')
    expect(mod).not.toHaveProperty('resolveRevalidationTargets')
  })

  it('does not expose an unbound route handler or module registry', async () => {
    const mod = await import('@klnap/cache-invalidation/consumers/next')
    expect(mod).not.toHaveProperty('POST')
    expect(mod).not.toHaveProperty('getDefinedCache')
    expect(mod).not.toHaveProperty('resetDefinedCache')
    expect(mod).not.toHaveProperty('createCache')
    expect(mod).not.toHaveProperty('createHandler')
  })
})
