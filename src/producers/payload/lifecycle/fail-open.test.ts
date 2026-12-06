import { describe, expect, it } from 'bun:test'
import { runRevalidationHookFailOpen } from './revalidate.js'
import { snapshotKey } from './public-snapshots.js'

describe('read errors while building an event', () => {
  it('are logged and do not reject the save', async () => {
    const errors: string[] = []
    const logger = { info: () => {}, warn: () => {}, error: (m: string) => errors.push(m) }
    const failing = async () => {
      throw Object.assign(
        new Error('connect postgres://admin:hunter2@db/cms failed: row {"email":"a@b.c"}'),
        { code: 'ECONNREFUSED' },
      )
    }
    const args = {
      doc: { id: 1, slug: 'a', _status: 'published' },
      previousDoc: { id: 1, slug: 'a', _status: 'published' },
      operation: 'update',
      req: {
        payload: {
          logger,
          findByID: failing,
          find: failing,
          config: { localization: { locales: [{ code: 'en' }], defaultLocale: 'en' } },
          collections: {},
        },
        locale: 'en',
        context: {
          __cacheInvalidationPublicSnapshots: Object.assign(Object.create(null), {
            [`${snapshotKey('collection', 'pages', 1)}\u0000en`]: {
              id: 1,
              slug: 'a',
              title: 'Before',
            },
          }),
        },
        query: {},
      },
      collection: {
        slug: 'pages',
        custom: { cacheInvalidation: true },
        versions: { drafts: false },
        fields: [],
      },
    } as never

    const dispatcher = {
      dispatch: async () => ({ status: 'accepted' as const, results: [] }),
    }
    await expect(
      runRevalidationHookFailOpen(args, dispatcher, {
        source: 'https://cms.example/revalidation',
      }),
    ).resolves.toBeUndefined()
    // The failure stays diagnosable (class and machine code) without echoing the message.
    expect(errors.some((m) => m.includes('Error (ECONNREFUSED)'))).toBe(true)
    expect(errors.join('\n')).not.toMatch(/hunter2|postgres:|a@b\.c/)
  })
})
