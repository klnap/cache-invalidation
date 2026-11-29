import { describe, expect, it } from 'bun:test'
import { changesToRevalidationEvents } from './schema.ts'

const source = 'https://cms.example/revalidation'

describe('changesToRevalidationEvents', () => {
  it('emits public before and after snapshots with optional affected resources', () => {
    const events = changesToRevalidationEvents(
      [
        {
          type: 'collection',
          slug: 'projects',
          operation: 'update',
          locale: 'en',
          doc: { id: '1', slug: 'doc-slug' },
          before: { id: '1', locale: 'en', slug: 'old' },
          after: { id: '1', locale: 'en', slug: 'new' },
          affected: [{ type: 'payload.collection.articles', data: { id: '9', slug: 'article' } }],
        },
        {
          type: 'global',
          slug: 'settings',
          operation: 'update',
          locale: 'en',
          doc: {},
          before: null,
          after: { id: 'settings', locale: 'en', title: 'Updated' },
        },
      ],
      source,
    )

    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      specversion: '1.0',
      source,
      type: 'payload.collection.projects',
      datacontenttype: 'application/json',
      data: {
        operation: 'update',
        before: { id: '1', locale: 'en', slug: 'old' },
        after: { id: '1', locale: 'en', slug: 'new' },
        affected: [{ type: 'payload.collection.articles', data: { id: '9', slug: 'article' } }],
      },
    })
    expect(events[1]).toMatchObject({
      type: 'payload.global.settings',
      data: {
        operation: 'update',
        before: null,
        after: { id: 'settings', locale: 'en', title: 'Updated' },
      },
    })
    expect(events[0]?.id).toMatch(/^rev_[0-9a-f-]{36}$/)
    expect(events[0]?.time).toBeTruthy()
    expect(events[0]).not.toHaveProperty('dataschema')
  })

  it('includes an explicitly configured application schema URI', () => {
    const [event] = changesToRevalidationEvents(
      [
        {
          type: 'collection',
          slug: 'projects',
          operation: 'update',
          locale: 'en',
          doc: { id: '1' },
          before: { id: '1' },
          after: { id: '1', title: 'Updated' },
        },
      ],
      source,
      'https://example.com/schemas/resource-change/v1',
    )

    expect(event?.dataschema).toBe('https://example.com/schemas/resource-change/v1')
  })

  it('returns an empty batch for an empty change set', () => {
    expect(changesToRevalidationEvents([], source)).toEqual([])
  })
})
