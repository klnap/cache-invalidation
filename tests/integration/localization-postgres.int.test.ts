import { afterAll, beforeAll, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload, type Payload } from 'payload'
import type { DispatchInput } from '../../src/core/types.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'

const databaseURL = process.env.CACHE_INVALIDATION_POSTGRES_URL
if (!databaseURL) throw new Error('Set CACHE_INVALIDATION_POSTGRES_URL for the PostgreSQL tests')

const events: DispatchInput[] = []
const uploadDir = mkdtempSync(join(tmpdir(), 'cache-invalidation-localized-postgres-'))
const config = await buildConfig({
  secret: 'cache-invalidation-postgres-localization-secret',
  logger: { options: { level: 'silent' } },
  db: postgresAdapter({
    pool: { connectionString: databaseURL },
    push: true,
    schemaName: 'cache_invalidation_locale_tests',
  }),
  typescript: { autoGenerate: false },
  localization: { locales: ['en', 'pl'], defaultLocale: 'en', fallback: true },
  collections: [
    {
      slug: 'localized-pages',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      versions: { drafts: true },
      fields: [
        { name: 'title', type: 'text', localized: true },
        { name: 'slug', type: 'text', localized: true },
        { name: 'hero', type: 'upload', relationTo: 'media', localized: true },
        { name: 'shared', type: 'text' },
      ],
    },
    {
      slug: 'media',
      upload: { staticDir: uploadDir },
      access: { read: () => true },
      fields: [{ name: 'alt', type: 'text' }],
    },
  ],
  plugins: [
    cacheInvalidation({
      source: 'https://cms.example/postgres-locales',
      dispatcher: {
        async dispatch(input) {
          events.push(input)
          return { status: 'accepted', results: [] }
        },
      },
    }),
  ],
})

let payload: Payload

const changesSince = (start: number) =>
  events
    .slice(start)
    .flatMap(({ events: batch }) => batch)
    .filter((event) => event.type === 'payload.collection.localized-pages')
    .map(
      (event) =>
        event.data as {
          operation: string
          before: Record<string, unknown> | null
          after: Record<string, unknown> | null
        },
    )

const waitForChanges = async (
  start: number,
  predicate: (changes: ReturnType<typeof changesSince>) => boolean,
) => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const changes = changesSince(start)
    if (predicate(changes)) return changes
    await Bun.sleep(10)
  }
  throw new Error('PostgreSQL localized cache invalidation event did not arrive')
}

const createMedia = async (name: string) =>
  payload.create({
    collection: 'media',
    data: { alt: name },
    file: {
      data: Buffer.from(name),
      mimetype: 'text/plain',
      name: `${name}.txt`,
      size: Buffer.byteLength(name),
    },
  })

beforeAll(async () => {
  payload = await getPayload({ config, key: 'cache-invalidation-postgres-locales' })
})

afterAll(async () => {
  try {
    await payload?.destroy()
  } finally {
    rmSync(uploadDir, { recursive: true, force: true })
  }
})

it('invalidates effective PostgreSQL locale representations across publish, fallback, and media changes', async () => {
  const originalMedia = await createMedia('locale-original-media')
  const replacementMedia = await createMedia('locale-replacement-media')

  const createStart = events.length
  const page = await payload.create({
    collection: 'localized-pages',
    locale: 'en',
    draft: false,
    data: {
      title: 'English title',
      slug: 'english-old',
      shared: 'shared-v1',
      hero: originalMedia.id,
      _status: 'published',
    },
  })
  const created = await waitForChanges(createStart, (changes) => changes.length >= 2)
  expect(created.map(({ after }) => after?.locale).sort()).toEqual(['en', 'pl'])
  expect(created.find(({ after }) => after?.locale === 'pl')?.after).toMatchObject({
    slug: 'english-old',
    title: 'English title',
  })

  const polishStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: false,
    data: { title: 'Polski tytuł', slug: 'polski-stary' },
  })
  const polish = await waitForChanges(polishStart, (changes) => changes.length >= 1)
  expect(polish.map(({ after }) => after?.locale)).toEqual(['pl'])
  expect(polish[0]).toMatchObject({
    before: { slug: 'english-old', title: 'English title' },
    after: { slug: 'polski-stary', title: 'Polski tytuł' },
  })

  const draftStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: true,
    data: { title: 'Draft title', slug: 'draft-route' },
  })
  await Bun.sleep(1_200)
  expect(changesSince(draftStart)).toHaveLength(0)

  const publishStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: false,
    data: { title: 'Published again', slug: 'polski-nowy', _status: 'published' },
  })
  const published = await waitForChanges(publishStart, (changes) => changes.length >= 1)
  expect(published.map(({ after }) => after?.locale)).toEqual(['pl'])
  expect(published[0]).toMatchObject({
    before: { slug: 'polski-stary' },
    after: { slug: 'polski-nowy', title: 'Published again' },
  })

  const mediaStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: false,
    data: { hero: replacementMedia.id },
  })
  const mediaChanges = await waitForChanges(mediaStart, (changes) => changes.length >= 1)
  expect(mediaChanges.map(({ after }) => after?.locale)).toEqual(['pl'])
  expect(mediaChanges[0]).toMatchObject({
    before: { hero: originalMedia.id, slug: 'polski-nowy' },
    after: { hero: replacementMedia.id, slug: 'polski-nowy' },
  })

  const sharedStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: false,
    data: { shared: 'shared-v2' },
  })
  const shared = await waitForChanges(sharedStart, (changes) => changes.length >= 2)
  expect(shared.map(({ after }) => after?.locale).sort()).toEqual(['en', 'pl'])
  expect(shared.every(({ after }) => after?.shared === 'shared-v2')).toBe(true)

  const removalStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'pl',
    draft: false,
    data: { title: null, slug: null },
  })
  const removal = await waitForChanges(removalStart, (changes) => changes.length >= 1)
  expect(removal.map(({ after }) => after?.locale)).toEqual(['pl'])
  expect(removal[0]).toMatchObject({
    before: { slug: 'polski-nowy', title: 'Published again' },
    after: { slug: 'english-old', title: 'English title' },
  })

  const fallbackStart = events.length
  await payload.update({
    collection: 'localized-pages',
    id: page.id,
    locale: 'en',
    draft: false,
    data: { slug: 'english-new' },
  })
  const fallback = await waitForChanges(fallbackStart, (changes) => changes.length >= 2)
  expect(fallback.map(({ after }) => after?.locale).sort()).toEqual(['en', 'pl'])
  expect(fallback.find(({ after }) => after?.locale === 'pl')).toMatchObject({
    before: { slug: 'english-old' },
    after: { slug: 'english-new' },
  })
})
