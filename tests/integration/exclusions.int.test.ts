import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DispatchInput } from '../../src/core/index.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createTestPayload, type TestPayloadHandle } from './helpers/test-payload.js'

const dispatches: DispatchInput[] = []
const dispatcher = {
  async dispatch(input: DispatchInput) {
    dispatches.push(input)
    return { status: 'accepted' as const, results: [] }
  },
}
const types = () => dispatches.flatMap((dispatch) => dispatch.events.map((event) => event.type))

let handle!: TestPayloadHandle
let uploadDir = ''

const settle = () => Bun.sleep(1600)

describe('effective configuration with real Payload', () => {
  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'exclusions-media-'))
    const access = { read: () => true }
    handle = await createTestPayload(
      [
        {
          slug: 'pages',
          access,
          // Local level: `localNote` is ignored for this collection only.
          custom: { cacheInvalidation: { excludeFields: ['localNote'] } },
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'title', type: 'text' },
            { name: 'globalNote', type: 'text' },
            { name: 'centralNote', type: 'text' },
            { name: 'localNote', type: 'text' },
          ],
        },
        {
          slug: 'auditLogs',
          access,
          fields: [{ name: 'image', type: 'upload', relationTo: 'media' }],
        },
        {
          slug: 'articles',
          access,
          fields: [
            { name: 'slug', type: 'text', required: true },
            { name: 'image', type: 'upload', relationTo: 'media' },
          ],
        },
        { slug: 'media', upload: { staticDir: uploadDir }, access, fields: [] },
      ],
      [
        cacheInvalidation({
          source: 'https://cms.example',
          dispatcher,
          collections: {
            pages: { excludeFields: ['centralNote'] },
            articles: true,
            auditLogs: true,
          },
          exclude: { collections: ['auditLogs'] },
          // Plugin level: `globalNote` is ignored everywhere.
          excludeFields: ['globalNote'],
        }),
      ],
    )
  })

  afterAll(async () => {
    await handle?.destroy()
    rmSync(uploadDir, { recursive: true, force: true })
  })

  it('combines plugin, central and local excludeFields instead of replacing them', async () => {
    const page = await handle.payload.create({
      collection: 'pages',
      data: { slug: 'home', title: 'Home' },
    })
    await settle()
    const before = types().length
    expect(before).toBeGreaterThan(0)

    for (const field of ['globalNote', 'centralNote', 'localNote']) {
      await handle.payload.update({
        collection: 'pages',
        id: page.id,
        data: { [field]: `changed ${field}` },
      })
    }
    await settle()
    expect(types().length).toBe(before)

    await handle.payload.update({ collection: 'pages', id: page.id, data: { title: 'New' } })
    await settle()
    expect(types().length).toBe(before + 1)
  })

  it('never emits for an excluded model, even when it is enabled centrally', async () => {
    const start = types().length
    await handle.payload.create({ collection: 'auditLogs', data: {} })
    await settle()
    expect(types().slice(start)).toEqual([])
  })

  it('keeps an excluded model out of the affected list of a media change', async () => {
    const media = await handle.payload.create({
      collection: 'media',
      data: {},
      file: { data: Buffer.from('v1'), mimetype: 'text/plain', name: 'a.txt', size: 2 },
    })
    await handle.payload.create({ collection: 'articles', data: { slug: 'a', image: media.id } })
    await handle.payload.create({ collection: 'auditLogs', data: { image: media.id } })
    await settle()
    dispatches.length = 0

    await handle.payload.update({
      collection: 'media',
      id: media.id,
      data: {},
      file: { data: Buffer.from('v22'), mimetype: 'text/plain', name: 'a.txt', size: 3 },
    })
    for (let i = 0; i < 100 && !types().includes('payload.collection.media'); i += 1) {
      await Bun.sleep(50)
    }
    const mediaEvent = dispatches
      .flatMap((dispatch) => dispatch.events)
      .find((event) => event.type === 'payload.collection.media')
    const affected = (mediaEvent?.data as { affected?: { type: string }[] } | undefined)?.affected
    expect(affected?.map((entry) => entry.type)).toEqual(['payload.collection.articles'])
  })
})
