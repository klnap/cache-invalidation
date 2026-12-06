import { describe, expect, it } from 'bun:test'
import type { CloudEvent } from '../../../src/core/cloudevents.js'
import { belongsToSite } from '../../fixtures/routing/site-filter.js'

const event = (type: string, data: unknown): Readonly<CloudEvent> =>
  ({ specversion: '1.0', id: 'e', source: 'https://cms.example', type, data }) as CloudEvent

const forA = belongsToSite('a', ['pages'])
const forB = belongsToSite('b', ['pages'])

describe('application-owned shared-collection routing predicate', () => {
  it('routes create, update, delete and unpublish by previous and current membership', () => {
    const page = (before: unknown, after: unknown) =>
      event('payload.collection.pages', { operation: 'update', before, after })
    const create = page(null, { site: 'a' })
    const update = page({ site: 'a' }, { site: 'a' })
    const move = page({ site: 'a' }, { site: 'b' })
    const remove = page({ site: 'b' }, null)
    const unpublish = page({ site: 'a' }, null)
    expect([create, update, move, remove, unpublish].map((e) => [forA(e), forB(e)])).toEqual([
      [true, false],
      [true, false],
      [true, true],
      [false, true],
      [true, false],
    ])
  })

  it('routes a media event through affected resources that currently belong to the site', () => {
    const media = (affected: unknown) =>
      event('payload.collection.media', { operation: 'update', before: {}, after: {}, affected })
    const mixed = media([
      { type: 'payload.collection.pages', data: { site: 'a' } },
      { type: 'payload.collection.pages', data: { site: 'b' } },
      { type: 'payload.collection.articles', data: { site: 'a' } },
    ])
    expect([forA(mixed), forB(mixed)]).toEqual([true, true])
    const onlyArticles = media([{ type: 'payload.collection.articles', data: { site: 'a' } }])
    expect(forA(onlyArticles)).toBe(false)
  })

  it('treats missing or malformed data as not applicable and never throws', () => {
    const bad: unknown[] = [
      undefined,
      null,
      'text',
      42,
      [],
      {},
      { before: 'x', after: 7 },
      { before: { site: 3 }, after: [] },
      { affected: 'nope' },
      { affected: [null, 1, 'x', { type: 5 }, { type: 'payload.collection.pages' }] },
    ]
    for (const data of bad) {
      for (const type of ['payload.collection.pages', 'payload.collection.media', 'other.type']) {
        expect(forA(event(type, data))).toBe(false)
      }
    }
  })

  it('ignores event types it does not own, including other collections', () => {
    const other = event('payload.collection.articles', {
      before: { site: 'a' },
      after: { site: 'a' },
    })
    expect(forA(other)).toBe(false)
    expect(forA(event('payload.global.pages', { before: { site: 'a' }, after: null }))).toBe(false)
  })
})
