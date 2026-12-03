import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import type { CollectionConfig, GlobalConfig } from 'payload'

import type { DispatchInput, DispatchOutcome } from '../../src/core/index.js'
import { cacheInvalidation } from '../../src/producers/payload/plugin.js'
import { createTestPayload, type TestPayloadHandle } from './helpers/test-payload.js'

const dispatches: DispatchInput[] = []
const source = 'https://cms.example/revalidation'
let nextOutcome: DispatchOutcome = { status: 'accepted', results: [] }
let handle!: TestPayloadHandle

const dispatcher = {
  async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
    dispatches.push(input)
    return nextOutcome
  },
}

const findItems = (start: number) =>
  dispatches
    .slice(start)
    .flatMap((dispatch) => dispatch.events)
    .filter((event) => event.source === source)
    .flatMap((event) => {
      const change = event.data as {
        operation: string
        before: Record<string, unknown> | null
        after: Record<string, unknown> | null
        affected?: Array<{ type: string; data: Record<string, unknown> }>
      }
      const collection = event.type.split('.').at(-1)
      const rows: Array<{
        operation: string
        collection: string | undefined
        data: Record<string, unknown>
      }> = []
      for (const snapshot of [change.before, change.after]) {
        if (snapshot) rows.push({ operation: change.operation, collection, data: snapshot })
      }
      for (const affected of change.affected ?? []) {
        rows.push({
          operation: change.operation,
          collection: affected.type.split('.').at(-1),
          data: affected.data,
        })
      }
      return rows.map(({ operation, collection: name, data }) => ({
        operation,
        collection: name,
        documentId: data.id,
        slug: data.slug,
      }))
    })

const waitForDispatch = async (start: number): Promise<Array<Record<string, unknown>>> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const items = findItems(start)
    if (items.length) return items
    await Bun.sleep(10)
  }
  throw new Error('Payload cacheInvalidation dispatch did not arrive within 10 seconds')
}

describe('Payload cacheInvalidation (SQLite integration)', () => {
  beforeAll(async () => {
    const collection: CollectionConfig = {
      slug: 'articles',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
        { name: 'metadata', type: 'json' },
      ],
    }
    const draftCollection: CollectionConfig = {
      slug: 'draft-articles',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      versions: { drafts: true },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
      ],
    }
    handle = await createTestPayload(
      [collection, draftCollection],
      [cacheInvalidation({ source, dispatcher })],
    )
  })

  afterAll(async () => {
    await handle?.destroy()
  })

  it('dispatches creates and updates without delaying Payload writes', async () => {
    const dispatchStart = dispatches.length
    const created = await handle.payload.create({
      collection: 'articles',
      data: { title: 'Original', slug: 'original' },
    })
    const createItems = await waitForDispatch(dispatchStart)
    const createEvent = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.articles')
    expect(createEvent).toBeDefined()
    expect(createEvent).not.toHaveProperty('dataschema')
    expect(createItems).toContainEqual(
      expect.objectContaining({
        operation: 'create',
        collection: 'articles',
        documentId: created.id,
        slug: 'original',
      }),
    )
    expect(await handle.payload.findByID({ collection: 'articles', id: created.id })).toMatchObject(
      { title: 'Original' },
    )

    const updateStart = dispatches.length
    await handle.payload.update({
      collection: 'articles',
      id: created.id,
      data: { title: 'Updated', slug: 'updated' },
    })
    const updateItems = await waitForDispatch(updateStart)
    expect(updateItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'update',
          collection: 'articles',
          documentId: created.id,
          slug: 'original',
        }),
        expect.objectContaining({
          operation: 'update',
          collection: 'articles',
          documentId: created.id,
          slug: 'updated',
        }),
      ]),
    )
  })

  it('emits changes to meaningful nested JSON identifiers', async () => {
    const createStart = dispatches.length
    const created = await handle.payload.create({
      collection: 'articles',
      data: {
        title: 'Metadata',
        slug: 'metadata',
        metadata: { nested: { id: 'old', value: 'same' } },
      },
    })
    await waitForDispatch(createStart)
    const start = dispatches.length
    await handle.payload.update({
      collection: 'articles',
      id: created.id,
      data: { metadata: { nested: { id: 'new', value: 'same' } } },
    })

    const deadline = Date.now() + 10_000
    let event = dispatches
      .slice(start)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.articles')
    while (!event && Date.now() < deadline) {
      await Bun.sleep(10)
      event = dispatches
        .slice(start)
        .flatMap((dispatch) => dispatch.events)
        .find((candidate) => candidate.type === 'payload.collection.articles')
    }
    expect(event?.data).toMatchObject({
      before: { metadata: { nested: { id: 'old' } } },
      after: { metadata: { nested: { id: 'new' } } },
    })
  })

  it('matches emitted locale snapshots to Payload public reads with fallback and shared fields', async () => {
    const localeEvents: DispatchInput[] = []
    const localizedHandle = await createTestPayload(
      [
        {
          slug: 'localized-pages',
          custom: { cacheInvalidation: true },
          access: { read: () => true },
          fields: [
            { name: 'title', type: 'text', localized: true, required: true },
            { name: 'slug', type: 'text', localized: true, required: true },
            { name: 'shared', type: 'text' },
          ],
        },
      ],
      [
        cacheInvalidation({
          source,
          dispatcher: {
            async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
              localeEvents.push(input)
              return { status: 'accepted', results: [] }
            },
          },
        }),
      ],
      { localization: { locales: ['en', 'pl'], defaultLocale: 'en', fallback: true } },
    )

    try {
      const created = await localizedHandle.payload.create({
        collection: 'localized-pages',
        locale: 'en',
        data: { title: 'English', slug: 'english', shared: 'shared value' },
      })
      const createdDispatchStart = 0
      const eventDeadline = Date.now() + 10_000
      let createdEvents = localeEvents
        .slice(createdDispatchStart)
        .flatMap((dispatch) => dispatch.events)
        .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      while (createdEvents.length === 0 && Date.now() < eventDeadline) {
        await Bun.sleep(10)
        createdEvents = localeEvents
          .slice(createdDispatchStart)
          .flatMap((dispatch) => dispatch.events)
          .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      }

      const english = await localizedHandle.payload.findByID({
        collection: 'localized-pages',
        id: created.id,
        locale: 'en',
        fallbackLocale: false,
      })
      const polishFallback = await localizedHandle.payload.findByID({
        collection: 'localized-pages',
        id: created.id,
        locale: 'pl',
        fallbackLocale: 'en',
      })
      const createAfter = createdEvents
        .map((candidate) => (candidate.data as { after: Record<string, unknown> | null }).after)
        .filter((value): value is Record<string, unknown> => value !== null)
      expect(createAfter).toContainEqual(
        expect.objectContaining({ id: created.id, locale: 'en', slug: english.slug }),
      )
      expect(createAfter).toContainEqual(
        expect.objectContaining({ id: created.id, locale: 'pl', slug: polishFallback.slug }),
      )

      const polishStart = localeEvents.length
      await localizedHandle.payload.update({
        collection: 'localized-pages',
        id: created.id,
        locale: 'pl',
        data: { title: 'Polski', slug: 'polski' },
      })
      const polishDeadline = Date.now() + 10_000
      let polishEvents = localeEvents
        .slice(polishStart)
        .flatMap((dispatch) => dispatch.events)
        .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      while (polishEvents.length === 0 && Date.now() < polishDeadline) {
        await Bun.sleep(10)
        polishEvents = localeEvents
          .slice(polishStart)
          .flatMap((dispatch) => dispatch.events)
          .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      }
      expect(polishEvents).toHaveLength(1)
      expect(polishEvents[0]?.data).toMatchObject({
        before: { locale: 'pl', slug: 'english' },
        after: { locale: 'pl', slug: 'polski' },
      })

      const sharedStart = localeEvents.length
      await localizedHandle.payload.update({
        collection: 'localized-pages',
        id: created.id,
        locale: 'pl',
        data: { shared: 'updated shared value' },
      })
      const sharedDeadline = Date.now() + 10_000
      let sharedEvents = localeEvents
        .slice(sharedStart)
        .flatMap((dispatch) => dispatch.events)
        .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      while (sharedEvents.length < 2 && Date.now() < sharedDeadline) {
        await Bun.sleep(10)
        sharedEvents = localeEvents
          .slice(sharedStart)
          .flatMap((dispatch) => dispatch.events)
          .filter((candidate) => candidate.type === 'payload.collection.localized-pages')
      }
      expect(
        sharedEvents
          .map((candidate) => (candidate.data as { after: { locale: string } }).after.locale)
          .sort(),
      ).toEqual(['en', 'pl'])
      expect(
        sharedEvents.every(
          (candidate) =>
            (candidate.data as { after: { shared: string } }).after.shared ===
            'updated shared value',
        ),
      ).toBe(true)
    } finally {
      await localizedHandle.destroy()
    }
  })

  it('keeps a stable global identity in first-write before and after snapshots', async () => {
    const globalEvents: DispatchInput[] = []
    const globalDispatcher = {
      async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
        globalEvents.push(input)
        return { status: 'accepted', results: [] }
      },
    }
    const navigation: GlobalConfig = {
      slug: 'navigation',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      fields: [{ name: 'title', type: 'text' }],
    }
    const globalHandle = await createTestPayload(
      [],
      [cacheInvalidation({ source, dispatcher: globalDispatcher })],
      { globals: [navigation] },
    )

    try {
      await globalHandle.payload.updateGlobal({
        slug: 'navigation',
        data: { title: 'Welcome' },
      })
      const deadline = Date.now() + 10_000
      let event: DispatchInput['events'][number] | undefined
      while (!event && Date.now() < deadline) {
        event = globalEvents
          .flatMap((dispatch) => dispatch.events)
          .find((candidate) => candidate.type === 'payload.global.navigation')
        if (!event) await Bun.sleep(10)
      }
      const change = event?.data as {
        before: Record<string, unknown> | null
        after: Record<string, unknown> | null
      }

      expect(change.before).toMatchObject({ id: 'navigation' })
      expect(change.after).toMatchObject({ id: 'navigation' })
    } finally {
      await globalHandle.destroy()
    }
  })

  it('isolates hook options when one plugin instance is applied to separate Payload configs', async () => {
    const isolatedEvents: DispatchInput[] = []
    const sharedPlugin = cacheInvalidation({
      source,
      dispatcher: {
        async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
          isolatedEvents.push(input)
          return { status: 'accepted', results: [] }
        },
      },
    })
    const privateCollection: CollectionConfig = {
      slug: 'shared-slug',
      custom: {
        cacheInvalidation: {
          projection: ({ data }: { data: Record<string, unknown> }) => ({
            id: data.id,
            slug: data.slug,
          }),
        },
      },
      access: { read: () => true },
      fields: [
        { name: 'slug', type: 'text', required: true },
        { name: 'privateToProjection', type: 'text', required: true },
      ],
    }
    const optedOutCollection: CollectionConfig = {
      slug: 'shared-slug',
      custom: { cacheInvalidation: false },
      access: { read: () => true },
      fields: [
        { name: 'slug', type: 'text', required: true },
        { name: 'privateToProjection', type: 'text', required: true },
      ],
    }
    const first = await createTestPayload([privateCollection], [sharedPlugin])
    const second = await createTestPayload([optedOutCollection], [sharedPlugin])

    try {
      await first.payload.create({
        collection: 'shared-slug',
        data: { slug: 'public-route', privateToProjection: 'must stay out of event' },
      })
      const deadline = Date.now() + 10_000
      let event: DispatchInput['events'][number] | undefined
      while (!event && Date.now() < deadline) {
        event = isolatedEvents
          .flatMap((dispatch) => dispatch.events)
          .find((candidate) => candidate.type === 'payload.collection.shared-slug')
        if (!event) await Bun.sleep(10)
      }
      expect(event?.data).toMatchObject({
        after: { slug: 'public-route' },
      })
      expect(event?.data).not.toHaveProperty('after.privateToProjection')
    } finally {
      await Promise.all([first.destroy(), second.destroy()])
    }
  })

  it('does not let a failed public snapshot read roll back the host Payload transaction', async () => {
    const observed = {
      snapshotReadAttempted: false,
      snapshotReadSession: false,
      applicationHookSession: false,
    }
    const transactionEvents: DispatchInput[] = []
    const transactionDispatcher = {
      async dispatch(input: DispatchInput): Promise<DispatchOutcome> {
        transactionEvents.push(input)
        return { status: 'accepted', results: [] }
      },
    }
    let failSnapshotRead = false
    const collection: CollectionConfig = {
      slug: 'transaction-checks',
      custom: { cacheInvalidation: true },
      access: { read: () => true },
      hooks: {
        beforeRead: [
          async ({ req }) => {
            const context = req.context as Record<string, unknown>
            if (failSnapshotRead && Object.hasOwn(context, '__cacheInvalidationPublicSnapshots')) {
              observed.snapshotReadAttempted = true
              const transactionID =
                req.transactionID instanceof Promise ? await req.transactionID : req.transactionID
              observed.snapshotReadSession =
                transactionID !== undefined &&
                Boolean(
                  (req.payload.db as unknown as { sessions: Record<string, unknown> }).sessions[
                    String(transactionID)
                  ],
                )
              failSnapshotRead = false
              throw new Error('intentional public snapshot read failure')
            }
          },
        ],
        beforeChange: [
          ({ req, operation }) => {
            if (operation !== 'update') return
            const transactionID = req.transactionID
            observed.applicationHookSession =
              typeof transactionID === 'string' &&
              Boolean(
                (req.payload.db as unknown as { sessions: Record<string, unknown> }).sessions[
                  transactionID
                ],
              )
          },
        ],
      },
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'slug', type: 'text', required: true },
      ],
    }
    const transactionHandle = await createTestPayload(
      [collection],
      [cacheInvalidation({ source, dispatcher: transactionDispatcher })],
      { transactionOptions: {} },
    )

    try {
      const created = await transactionHandle.payload.create({
        collection: 'transaction-checks',
        data: { title: 'Original', slug: 'original' },
      })
      failSnapshotRead = true
      await transactionHandle.payload.update({
        collection: 'transaction-checks',
        id: created.id,
        data: { title: 'Updated' },
      })

      expect(observed.snapshotReadAttempted).toBe(true)
      expect(observed.snapshotReadSession).toBe(true)
      expect(observed.applicationHookSession).toBe(true)
      expect(
        await transactionHandle.payload.findByID({
          collection: 'transaction-checks',
          id: created.id,
        }),
      ).toMatchObject({ title: 'Updated' })
    } finally {
      await transactionHandle.destroy()
    }
  })

  it('dispatches deletes and keeps writes successful when delivery fails', async () => {
    nextOutcome = {
      status: 'failed',
      results: [
        {
          target: 'website',
          deliveryId: 'wh_test',
          status: 'failed',
          attempts: 1,
          error: { code: 'TEST_FAILURE', message: 'simulated dispatch failure' },
        },
      ],
    }
    const dispatchStart = dispatches.length
    const created = await handle.payload.create({
      collection: 'articles',
      data: { title: 'Keep me', slug: 'keep-me' },
    })
    expect(await handle.payload.findByID({ collection: 'articles', id: created.id })).toMatchObject(
      { title: 'Keep me' },
    )
    expect(await waitForDispatch(dispatchStart)).toContainEqual(
      expect.objectContaining({ operation: 'create', documentId: created.id }),
    )

    nextOutcome = { status: 'accepted', results: [] }
    const deleteStart = dispatches.length
    await handle.payload.delete({ collection: 'articles', id: created.id })
    expect(await waitForDispatch(deleteStart)).toContainEqual(
      expect.objectContaining({
        operation: 'delete',
        collection: 'articles',
        documentId: created.id,
      }),
    )
    await expect(
      handle.payload.findByID({ collection: 'articles', id: created.id }),
    ).rejects.toThrow()
  })

  it('does not dispatch when a versioned collection creates an unpublished draft', async () => {
    const dispatchStart = dispatches.length
    await handle.payload.create({
      collection: 'draft-articles',
      data: { title: 'Draft only', slug: 'draft-only' },
      draft: true,
    })

    // Payload's public Local API read can return the draft for a document without a published version.
    await Bun.sleep(1_200)
    const events = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .filter((event) => event.source === source)
    expect(events).toHaveLength(0)
  })

  it('emits only published before/after transitions for a versioned collection', async () => {
    const created = await handle.payload.create({
      collection: 'draft-articles',
      data: { title: 'Draft version', slug: 'draft-version' },
      draft: true,
    })

    let dispatchStart = dispatches.length
    await handle.payload.update({
      collection: 'draft-articles',
      id: created.id,
      data: { _status: 'published' },
      draft: false,
    })
    await waitForDispatch(dispatchStart)
    let event = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.draft-articles')
    let change = event?.data as {
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }
    expect(change.before).toBeNull()
    expect(change.after).toMatchObject({ title: 'Draft version', _status: 'published' })

    dispatchStart = dispatches.length
    await handle.payload.update({
      collection: 'draft-articles',
      id: created.id,
      data: { title: 'Published update' },
      draft: false,
    })
    await waitForDispatch(dispatchStart)
    event = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.draft-articles')
    change = event?.data as {
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }
    expect(change.before).toMatchObject({ title: 'Draft version', _status: 'published' })
    expect(change.after).toMatchObject({ title: 'Published update', _status: 'published' })

    dispatchStart = dispatches.length
    await handle.payload.update({
      collection: 'draft-articles',
      id: created.id,
      data: { title: 'Pending draft' },
      draft: true,
    })
    await Bun.sleep(1_200)
    expect(dispatches.slice(dispatchStart).flatMap((dispatch) => dispatch.events)).toHaveLength(0)
    expect(
      await handle.payload.findByID({ collection: 'draft-articles', id: created.id }),
    ).toMatchObject({ title: 'Published update' })

    dispatchStart = dispatches.length
    await handle.payload.update({
      collection: 'draft-articles',
      id: created.id,
      data: { _status: 'draft' },
      draft: false,
    })
    await waitForDispatch(dispatchStart)
    event = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.draft-articles')
    change = event?.data as {
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }
    expect(change.before).toMatchObject({ title: 'Published update' })
    expect(change.after).toBeNull()

    dispatchStart = dispatches.length
    await handle.payload.update({
      collection: 'draft-articles',
      id: created.id,
      data: { _status: 'published' },
      draft: false,
    })
    await waitForDispatch(dispatchStart)
    event = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.draft-articles')
    change = event?.data as {
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }
    expect(change.before).toBeNull()
    expect(change.after).toMatchObject({ title: 'Pending draft', _status: 'published' })

    dispatchStart = dispatches.length
    await handle.payload.delete({ collection: 'draft-articles', id: created.id })
    await waitForDispatch(dispatchStart)
    event = dispatches
      .slice(dispatchStart)
      .flatMap((dispatch) => dispatch.events)
      .find((candidate) => candidate.type === 'payload.collection.draft-articles')
    change = event?.data as {
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }
    expect(change.before).toMatchObject({ title: 'Pending draft', _status: 'published' })
    expect(change.after).toBeNull()
  })
})
