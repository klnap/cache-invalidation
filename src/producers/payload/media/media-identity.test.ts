import { describe, expect, it, mock } from 'bun:test'
import { resolveMediaDependentChanges } from './resolve-media-dependents.js'

const upload = { name: 'hero', type: 'upload', relationTo: 'media' }

describe('media-triggered events carry the parent identity', () => {
  it('keeps the public route slug and stable document identity in the parent document', async () => {
    const find = mock(({ where }: { where?: Record<string, unknown> }) =>
      Promise.resolve({
        docs:
          where && 'hero' in where ? [{ id: 1, slug: 'b', uid: 'a', _status: 'published' }] : [],
      }),
    )
    const payload = {
      config: {
        collections: [
          {
            slug: 'posts',
            custom: { cacheInvalidation: true },
            versions: { drafts: false },
            fields: [upload],
          },
        ],
        globals: [],
      },
      collections: {
        posts: {
          config: { slug: 'posts', custom: { cacheInvalidation: true }, fields: [] },
        },
      },
      find,
      findGlobal: mock(),
    }

    const { changes, complete, failures } = await resolveMediaDependentChanges({
      mediaId: 7,
      mediaSlug: 'media',
      locales: ['en'],
      payload: payload as never,
      revalidationOptions: { collections: { posts: { excludeFields: [] } } },
      req: {} as never,
    })

    expect(changes).toHaveLength(1)
    expect(complete).toBe(true)
    expect(changes[0]?.doc).toMatchObject({ id: 1, slug: 'b' })
    expect(failures).toEqual([])
  })
})
