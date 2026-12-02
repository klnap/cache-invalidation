import { describe, expect, it } from 'bun:test'
import { createCacheInvalidationProducer } from './producer.js'
import type { Dispatcher, DispatchInput } from './types.js'

const accepted = { status: 'accepted' as const, results: [] }

describe('createCacheInvalidationProducer', () => {
  it('constructs a valid source-bound CloudEvent and returns dispatcher outcomes', async () => {
    let received: DispatchInput | undefined
    const dispatcher: Dispatcher = {
      async dispatch(input) {
        received = input
        return accepted
      },
    }
    const producer = createCacheInvalidationProducer({
      source: 'https://catalog.example.com/events',
      dispatcher,
    })

    const outcome = await producer.emit({
      type: 'catalog.product.updated',
      subject: '42',
      data: { productId: '42' },
      extensions: { tenant: 'catalog' },
    })

    expect(outcome).toBe(accepted)
    expect(received?.events).toHaveLength(1)
    expect(received?.events[0]).toMatchObject({
      specversion: '1.0',
      source: 'https://catalog.example.com/events',
      type: 'catalog.product.updated',
      subject: '42',
      datacontenttype: 'application/json',
      tenant: 'catalog',
      data: { productId: '42' },
    })
    expect(received?.events[0]?.id).toMatch(/^rev_[0-9a-f-]{36}$/)
    expect(Number.isNaN(Date.parse(received?.events[0]?.time ?? ''))).toBe(false)
  })

  it('creates a new event identity for each emit call', async () => {
    const events: string[] = []
    const producer = createCacheInvalidationProducer({
      source: 'urn:catalog',
      dispatcher: {
        async dispatch({ events: batch }) {
          events.push(batch[0]!.id)
          return accepted
        },
      },
    })
    await producer.emit({ type: 'catalog.changed' })
    await producer.emit({ type: 'catalog.changed' })
    expect(events).toHaveLength(2)
    expect(new Set(events).size).toBe(2)
  })

  it('reports a thrown custom dispatcher as an ambiguous outcome with event identity', async () => {
    const producer = createCacheInvalidationProducer({
      source: 'urn:catalog',
      dispatcher: {
        async dispatch() {
          throw new Error('private implementation detail')
        },
      },
    })
    const outcome = await producer.emit({ type: 'catalog.changed', data: null })
    expect(outcome.status).toBe('unknown')
    expect(outcome.results).toEqual([])
    expect('event' in outcome && outcome.event).toMatchObject({ source: 'urn:catalog' })
    expect('error' in outcome && outcome.error).toEqual({
      code: 'DISPATCHER_THREW',
      message: 'The dispatcher threw; remote delivery outcome is unknown.',
    })
    expect(JSON.stringify(outcome)).not.toContain('private implementation detail')
  })

  it('rejects invalid source, dispatcher, type, extension, and non-JSON data', async () => {
    expect(() =>
      createCacheInvalidationProducer({
        source: '/relative',
        dispatcher: { dispatch: async () => accepted },
      }),
    ).toThrow('source must be an absolute URI')
    expect(() =>
      createCacheInvalidationProducer({ source: 'urn:catalog', dispatcher: {} as Dispatcher }),
    ).toThrow('dispatcher must implement Dispatcher')

    const producer = createCacheInvalidationProducer({
      source: 'urn:catalog',
      dispatcher: { dispatch: async () => accepted },
    })
    await expect(producer.emit({ type: '' })).rejects.toThrow('Event type')
    await expect(producer.emit({ type: 'catalog.changed', data: Number.NaN })).rejects.toThrow(
      'JSON values',
    )
    await expect(
      producer.emit({ type: 'catalog.changed', extensions: { SpecVersion: '1.0' } }),
    ).rejects.toThrow('extension name')
  })
})
