import { describe, expect, it, mock } from 'bun:test'
import { mediaSharedFieldsEqual } from '../lifecycle/helpers.ts'
import { getAtPath, mediaIdsEqual, resolveMediaId } from './media-references.ts'
import { resolveMediaAffectedLocales } from './resolve-media-affected-locales.ts'
import { resolveMediaDependentChanges } from './resolve-media-dependents.ts'
import { createRevalidateMediaDependentsBeforeDelete } from './revalidate-media-dependents.ts'
import { snapshotKey } from '../lifecycle/public-snapshots.ts'
import { deferCacheInvalidationUntilCommit, takeDeferredDispatches } from '../lifecycle/deferred.ts'

describe('media-references helpers', () => {
  it('resolves media ids from numbers, strings, and objects', () => {
    expect(resolveMediaId(42)).toBe(42)
    expect(resolveMediaId('42')).toBe('42')
    expect(resolveMediaId({ id: 7 })).toBe(7)
    expect(resolveMediaId(null)).toBe(null)
    expect(resolveMediaId({})).toBe(null)
  })

  it('walks nested paths and compares ids loosely', () => {
    expect(
      getAtPath({ socialMedia: { image: { asset: 9 } } }, ['socialMedia', 'image', 'asset']),
    ).toBe(9)
    expect(getAtPath({ hero: {} }, ['hero', 'image'])).toBeUndefined()
    expect(mediaIdsEqual(9, '9')).toBe(true)
    expect(mediaIdsEqual(9, 10)).toBe(false)
  })
})

describe('mediaSharedFieldsEqual', () => {
  const altExcluded = { excludeFields: ['alt'] as const }

  it('ignores excluded fields and technical keys', () => {
    expect(
      mediaSharedFieldsEqual(
        { id: 1, alt: 'new', url: '/a.jpg', filename: 'a.jpg' },
        { id: 2, alt: 'old', url: '/a.jpg', filename: 'a.jpg' },
        altExcluded,
      ),
    ).toBe(true)
    expect(
      mediaSharedFieldsEqual({ alt: 'x', url: '/a.jpg' }, { alt: 'x', url: '/b.jpg' }, altExcluded),
    ).toBe(false)
  })
})

describe('resolveMediaAffectedLocales', () => {
  const localization = {
    locales: [
      { code: 'en', label: 'English' },
      { code: 'de', label: 'German' },
    ],
  }

  const mediaAltExcluded = {
    excludeFields: ['alt'],
  }

  it('returns empty when only excluded name changes', async () => {
    const locales = await resolveMediaAffectedLocales({
      mediaCollectionSlug: 'media',
      mediaId: 1,
      doc: { id: 1, name: 'New label', url: '/a.jpg' },
      previousDoc: { id: 1, name: 'Old label', url: '/a.jpg' },
      excludeFields: ['name'],
      req: {
        locale: 'en',
        query: {},
        payload: {
          config: { localization },
          logger: { info: mock(() => {}) },
        },
      } as never,
    })

    expect(locales).toEqual([])
  })

  it('returns empty when single-locale content unchanged', async () => {
    const locales = await resolveMediaAffectedLocales({
      mediaCollectionSlug: 'media',
      mediaId: 1,
      doc: { id: 1, alt: 'Hi', url: '/a.jpg' },
      previousDoc: { id: 1, alt: 'Hi', url: '/a.jpg' },
      ...mediaAltExcluded,
      req: {
        locale: 'en',
        query: {},
        payload: {
          config: { localization },
          logger: { info: mock(() => {}) },
        },
      } as never,
    })

    expect(locales).toEqual([])
  })

  it('scopes to edited locale when only alt changed and alt is not excluded', async () => {
    const locales = await resolveMediaAffectedLocales({
      mediaCollectionSlug: 'media',
      mediaId: 1,
      doc: { id: 1, alt: 'New', url: '/a.jpg' },
      previousDoc: { id: 1, alt: 'Old', url: '/a.jpg' },
      req: {
        locale: 'en',
        query: {},
        payload: {
          config: { localization },
          logger: { info: mock(() => {}) },
        },
      } as never,
    })

    expect(locales).toEqual(['en'])
  })

  it('skips parent revalidation when only excluded alt changes', async () => {
    const locales = await resolveMediaAffectedLocales({
      mediaCollectionSlug: 'media',
      mediaId: 1,
      doc: { id: 1, alt: 'New', url: '/a.jpg' },
      previousDoc: { id: 1, alt: 'Old', url: '/a.jpg' },
      ...mediaAltExcluded,
      req: {
        locale: 'en',
        query: {},
        payload: {
          config: { localization },
          logger: { info: mock(() => {}) },
        },
      } as never,
    })

    expect(locales).toEqual([])
  })

  it('fans out to all locales when shared fields change', async () => {
    const locales = await resolveMediaAffectedLocales({
      mediaCollectionSlug: 'media',
      mediaId: 1,
      doc: { id: 1, alt: 'Same', url: '/new.jpg' },
      previousDoc: { id: 1, alt: 'Same', url: '/old.jpg' },
      ...mediaAltExcluded,
      req: {
        locale: 'en',
        query: {},
        payload: {
          config: { localization },
          logger: { info: mock(() => {}) },
        },
      } as never,
    })

    expect(locales).toEqual(['en', 'de'])
  })

  describe('Sanity-style alt map (payload-storage-sanity API shape)', () => {
    const plEnDe = {
      locales: [
        { code: 'pl', label: 'Polish' },
        { code: 'en', label: 'English' },
        { code: 'de', label: 'German' },
      ],
    }

    const reqPlTab = {
      locale: 'pl',
      query: { locale: 'pl', publishSpecificLocale: 'pl' },
      payload: {
        config: { localization: plEnDe },
        logger: { info: mock(() => {}) },
      },
    } as never

    it('scopes to pl when only alt.pl changes and alt is not excluded', async () => {
      const locales = await resolveMediaAffectedLocales({
        mediaCollectionSlug: 'media',
        mediaId: 'media-1',
        doc: {
          id: 'media-1',
          url: '/a.jpg',
          alt: { pl: 'new-pl', en: 'en-alt', de: 'de-alt' },
        },
        previousDoc: {
          id: 'media-1',
          url: '/a.jpg',
          alt: { pl: 'old-pl', en: 'en-alt', de: 'de-alt' },
        },
        req: reqPlTab,
      })

      expect(locales).toEqual(['pl'])
    })

    it('skips when alt is excluded on media schema', async () => {
      const locales = await resolveMediaAffectedLocales({
        mediaCollectionSlug: 'media',
        mediaId: 'media-1',
        doc: {
          id: 'media-1',
          url: '/a.jpg',
          alt: { pl: 'new-pl', en: 'en-alt', de: 'de-alt' },
        },
        previousDoc: {
          id: 'media-1',
          url: '/a.jpg',
          alt: { pl: 'old-pl', en: 'en-alt', de: 'de-alt' },
        },
        excludeFields: ['alt'],
        req: reqPlTab,
      })

      expect(locales).toEqual([])
    })

    it('does not treat alt map-only diff as shared file change', async () => {
      expect(
        mediaSharedFieldsEqual(
          { url: '/a.jpg', alt: { pl: 'a', en: 'b', de: 'c' } },
          { url: '/a.jpg', alt: { pl: 'x', en: 'b', de: 'c' } },
          { excludeFields: ['alt'] },
        ),
      ).toBe(true)
    })

    it('fans out to all site locales when url changes alongside alt map', async () => {
      const locales = await resolveMediaAffectedLocales({
        mediaCollectionSlug: 'media',
        mediaId: 'media-1',
        doc: {
          id: 'media-1',
          url: '/new.jpg',
          alt: { pl: 'pl', en: 'en', de: 'de' },
        },
        previousDoc: {
          id: 'media-1',
          url: '/old.jpg',
          alt: { pl: 'pl', en: 'en', de: 'de' },
        },
        excludeFields: ['alt'],
        req: reqPlTab,
      })

      expect(locales).toEqual(['pl', 'en', 'de'])
    })
  })
})

const upload = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  type: 'upload',
  relationTo: 'media',
  ...extra,
})
const socialMedia = {
  name: 'socialMedia',
  type: 'group',
  fields: [{ name: 'image', type: 'group', fields: [upload('asset')] }],
}
const optedIn = { cacheInvalidation: true }
const testConfig = {
  collections: [
    { slug: 'media', fields: [], custom: optedIn },
    {
      slug: 'projects',
      custom: optedIn,
      versions: { drafts: true },
      fields: [upload('image'), upload('gallery', { hasMany: true }), socialMedia],
    },
  ],
  globals: ['home-page', 'work-page', 'about-page', 'privacy-policy-page'].map((slug) => ({
    slug,
    custom: optedIn,
    fields: [socialMedia],
  })),
}

const activeModels = {
  collections: { projects: { excludeFields: [] } },
  globals: Object.fromEntries(testConfig.globals.map(({ slug }) => [slug, { excludeFields: [] }])),
}

describe('resolveMediaDependentChanges', () => {
  it('threads the hook request through collection and global reads', async () => {
    const req = { context: { transaction: 'current' }, transactionID: 'transaction-1' }
    const find = mock((_args: { req?: unknown }) =>
      Promise.resolve({ docs: [], hasNextPage: false }),
    )
    const findGlobal = mock((_args: { req?: unknown }) => Promise.resolve({}))

    await resolveMediaDependentChanges({
      mediaId: 99,
      locales: ['en'],
      mediaSlug: 'media',
      req: req as never,
      payload: { find, findGlobal, config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    const collectionReq = find.mock.calls[0]?.[0].req as typeof req
    const globalReq = findGlobal.mock.calls[0]?.[0].req as typeof req
    expect(collectionReq).not.toBe(req)
    expect(globalReq).not.toBe(req)
    expect(Object.getPrototypeOf(collectionReq)).toBe(req)
    expect(Object.getPrototypeOf(globalReq)).toBe(req)
    expect(collectionReq.context).toBe(req.context)
    expect(globalReq.context).toBe(req.context)
    expect(collectionReq.transactionID).toBeInstanceOf(Promise)
    expect(globalReq.transactionID).toBeInstanceOf(Promise)
    await expect(collectionReq.transactionID).resolves.toBe('transaction-1')
    await expect(globalReq.transactionID).resolves.toBe('transaction-1')
    expect(req.transactionID).toBe('transaction-1')
  })

  it('builds parent changes for matching collections and globals', async () => {
    const find = mock(() =>
      Promise.resolve({
        docs: [
          { id: 1, slug: 'tower', title: 'Tower', _status: 'published' },
          { id: 2, slug: 'drafty', title: 'Draft', _status: 'draft' },
        ],
      }),
    )
    const findGlobal = mock(({ slug }: { slug: string }) => {
      if (slug === 'work-page') {
        return Promise.resolve({
          id: 1,
          socialMedia: { image: { asset: 99 } },
          title: 'Projects',
        })
      }
      if (slug === 'home-page') {
        return Promise.resolve({
          id: 1,
          socialMedia: { image: { asset: 99 } },
          title: 'Home',
        })
      }
      return Promise.resolve({ id: 1, socialMedia: { image: { asset: 1 } } })
    })

    const { changes } = await resolveMediaDependentChanges({
      mediaId: 99,
      locales: ['en'],
      mediaSlug: 'media',
      req: {} as never,
      payload: { find, findGlobal, config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    expect(find).toHaveBeenCalled()
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'collection',
          slug: 'projects',
          locale: 'en',
          doc: expect.objectContaining({ slug: 'tower' }),
        }),
        expect.objectContaining({
          type: 'global',
          slug: 'work-page',
          locale: 'en',
        }),
        expect.objectContaining({
          type: 'global',
          slug: 'home-page',
          locale: 'en',
        }),
      ]),
    )
    expect(changes.some((c) => c.doc.slug === 'drafty')).toBe(false)
    expect(changes.some((c) => c.slug === 'about-page' || c.slug === 'privacy-policy-page')).toBe(
      false,
    )
  })

  it('returns empty when no locales', async () => {
    const resolution = await resolveMediaDependentChanges({
      mediaId: 1,
      locales: [],
      mediaSlug: 'media',
      req: {} as never,
      payload: { find: mock(), findGlobal: mock(), config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    expect(resolution).toEqual({ complete: true, changes: [], failures: [] })
  })

  it('includes published collection dependents for image', async () => {
    const heroMediaId = 42
    const find = mock(({ where }: { where?: Record<string, { equals: number }> }) => {
      const path = Object.keys(where ?? {})[0]
      if (path === 'image') {
        return Promise.resolve({
          docs: [{ id: 'p1', slug: 'alpha', _status: 'published', title: 'Alpha' }],
        })
      }
      return Promise.resolve({ docs: [] })
    })

    const { changes } = await resolveMediaDependentChanges({
      mediaId: heroMediaId,
      locales: ['pl'],
      mediaSlug: 'media',
      req: {} as never,
      payload: { find, findGlobal: mock(), config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    expect(changes).toEqual([
      expect.objectContaining({
        type: 'collection',
        slug: 'projects',
        locale: 'pl',
        doc: expect.objectContaining({ slug: 'alpha' }),
      }),
    ])
    expect(find).toHaveBeenCalled()
  })

  it('uses in operator for hasMany gallery registry path', async () => {
    const find = mock<
      (args: { where?: Record<string, { in?: number[]; equals?: number }> }) => Promise<{
        docs: never[]
      }>
    >(() => Promise.resolve({ docs: [] }))

    await resolveMediaDependentChanges({
      mediaId: 77,
      locales: ['en'],
      mediaSlug: 'media',
      req: {} as never,
      payload: { find, findGlobal: mock(), config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    const galleryCall = find.mock.calls.find(([args]) => args?.where && 'gallery' in args.where)
    expect(galleryCall?.[0]?.where?.gallery).toEqual({ in: [77] })
  })

  it('dedupes parent when image and gallery refs match same document', async () => {
    const doc = { id: 'same', slug: 'one', _status: 'published' }
    const find = mock(
      ({ where }: { where?: Record<string, { equals?: number; in?: number[] }> }) => {
        const path = Object.keys(where ?? {})[0]
        if (path === 'image' || path === 'gallery') {
          return Promise.resolve({ docs: [doc] })
        }
        return Promise.resolve({ docs: [] })
      },
    )

    const { changes } = await resolveMediaDependentChanges({
      mediaId: 5,
      locales: ['pl'],
      mediaSlug: 'media',
      req: {} as never,
      payload: { find, findGlobal: mock(), config: testConfig } as never,
      revalidationOptions: activeModels,
    })

    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ type: 'collection', slug: 'projects', locale: 'pl' })
  })

  it('keeps successful dependents when another media reference query fails', async () => {
    const doc = { id: 'gallery-parent', slug: 'gallery-parent', _status: 'published' }
    const error = mock(() => {})
    const find = mock(({ where }: { where?: Record<string, unknown> }) => {
      if ('image' in (where ?? {})) return Promise.reject(new Error('image query failed'))
      if ('gallery' in (where ?? {})) return Promise.resolve({ docs: [doc] })
      return Promise.resolve({ docs: [] })
    })

    const resolution = await resolveMediaDependentChanges({
      mediaId: 5,
      locales: ['en'],
      mediaSlug: 'media',
      req: {} as never,
      payload: {
        find,
        findGlobal: mock(() => Promise.resolve({})),
        config: testConfig,
        logger: { error },
      } as never,
      revalidationOptions: activeModels,
    })

    expect(resolution.changes.map((change) => change.doc.id)).toContain('gallery-parent')
    expect(resolution.complete).toBe(false)
    expect(resolution.failures).toHaveLength(1)
    expect(resolution.failures[0]).toMatchObject({ refSlug: 'projects', locale: 'en' })
    expect(error).not.toHaveBeenCalled()
  })
})

const mediaOptions = {
  source: 'https://cms.example/revalidation',
  media: { slug: 'media', model: { excludeFields: [] } },
  collections: activeModels.collections,
  globals: activeModels.globals,
}

describe('media dependency resolution failures', () => {
  const createRequest = (find: (args: { where?: Record<string, unknown> }) => Promise<unknown>) => {
    const errors = mock(() => {})
    const infos = mock(() => {})
    const payload = {
      config: { ...testConfig, localization: false },
      collections: {},
      find,
      findByID: mock(() =>
        Promise.resolve({ id: 'resolved-parent', slug: 'resolved', title: 'Parent' }),
      ),
      findGlobal: mock(() => Promise.resolve({})),
      logger: { error: errors, info: infos },
    }
    const req = {
      payload,
      locale: 'en',
      query: {},
      context: {
        __cacheInvalidationPublicSnapshots: Object.assign(Object.create(null), {
          [`${snapshotKey('collection', 'media', 5)}\u0000en`]: {
            id: 5,
            url: '/media.jpg',
          },
        }),
      },
    }
    deferCacheInvalidationUntilCommit(req as never)
    const queued = takeDeferredDispatches(req as never)!
    return { deferred: queued, errors, infos, payload, req }
  }

  it('logs incomplete resolution and defers successfully resolved targets', async () => {
    const parent = {
      id: 'resolved-parent',
      slug: 'resolved',
      _status: 'published',
      gallery: [5],
    }
    const { deferred, errors, infos, req } = createRequest(({ where }) => {
      if ('image' in (where ?? {})) return Promise.reject(new Error('image query failed'))
      if ('gallery' in (where ?? {})) return Promise.resolve({ docs: [parent] })
      return Promise.resolve({ docs: [] })
    })
    const dispatcher = {
      dispatch: mock(() => Promise.resolve({ status: 'accepted' as const, results: [] })),
    }

    await createRevalidateMediaDependentsBeforeDelete(
      dispatcher as never,
      mediaOptions,
    )({
      id: 5,
      context: {},
      req: req as never,
      collection: { slug: 'media' } as never,
    })

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('media dependency resolution incomplete'),
    )
    expect(infos).toHaveBeenCalledWith(expect.stringContaining('dispatch'))
    const dispatchedChanges = deferred.flatMap((entry) => entry.changes)
    expect(dispatchedChanges).toHaveLength(1)
    expect(dispatchedChanges[0]?.doc.id).toBe(5)
    expect(dispatchedChanges[0]?.affected?.map((resource) => resource.data.id)).toContain(
      'resolved-parent',
    )
  })

  it('does not report no references when every dependency query fails', async () => {
    const { deferred, errors, infos, req } = createRequest(() =>
      Promise.reject(new Error('dependency query failed')),
    )

    await createRevalidateMediaDependentsBeforeDelete(
      {
        dispatch: mock(() => Promise.resolve({ status: 'accepted' as const, results: [] })),
      } as never,
      mediaOptions,
    )({
      id: 5,
      context: {},
      req: req as never,
      collection: { slug: 'media' } as never,
    })

    expect(errors).toHaveBeenCalled()
    expect(infos).not.toHaveBeenCalledWith(expect.stringContaining('no references'))
    const dispatchedChanges = deferred.flatMap((entry) => entry.changes)
    expect(dispatchedChanges).toHaveLength(1)
    expect(dispatchedChanges[0]?.affected).toEqual([])
  })
})
