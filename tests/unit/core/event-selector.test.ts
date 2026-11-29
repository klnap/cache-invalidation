import { describe, expect, it } from 'bun:test'
import type { CloudEvent } from '../../../src/core/cloudevents.ts'
import { matchesEventSelector } from '../../../src/core/event-selector.ts'

const event: CloudEvent = {
  specversion: '1.0',
  id: 'rev_1',
  source: 'urn:example:cms',
  type: 'payload.collection.media',
  data: { arbitraryDomainData: true },
}

describe('event selectors', () => {
  it('combines selector fields with AND and list values with OR', () => {
    expect(
      matchesEventSelector(event, {
        source: ['urn:other:cms', 'urn:example:cms'],
        type: 'payload.collection.media',
      }),
    ).toBe(true)

    expect(
      matchesEventSelector(event, {
        type: 'payload.collection.pages',
      }),
    ).toBe(false)
  })

  it('matches custom CloudEvents by source and type without interpreting their data', () => {
    const custom = { ...event, data: { key: 'catalog' } }

    expect(matchesEventSelector(custom, { source: event.source })).toBe(true)
    expect(matchesEventSelector(custom, { type: 'payload.collection.media' })).toBe(true)
  })
})
