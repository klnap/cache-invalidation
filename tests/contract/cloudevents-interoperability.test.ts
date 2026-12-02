import { describe, expect, it } from 'bun:test'
import { CloudEvent as ReferenceCloudEvent, HTTP as ReferenceHTTP } from 'cloudevents'
import {
  CLOUDEVENTS_BATCH_JSON,
  CLOUDEVENTS_JSON,
  parseCloudEvents,
  serializeCloudEvent,
  serializeCloudEventBatch,
  type CloudEvent,
} from '../../src/core/cloudevents.ts'

describe('CloudEvents 1.0 interoperability', () => {
  it('accepts library structured events with the independent JavaScript SDK', () => {
    const event: CloudEvent = {
      specversion: '1.0',
      id: 'revision-42',
      source: 'https://cms.example/cache-invalidation',
      type: 'payload.collection.articles',
      subject: 'articles/42',
      time: '2026-12-01T10:00:00Z',
      datacontenttype: 'application/json',
      dataschema: 'https://cms.example/schemas/revalidation-v1.json',
      data: { operation: 'update', before: { slug: 'old' }, after: { slug: 'new' } },
    }

    const reference = new ReferenceCloudEvent(JSON.parse(serializeCloudEvent(event)))
    expect(reference.validate()).toBe(true)
    expect(reference.toJSON()).toMatchObject({
      specversion: '1.0',
      id: event.id,
      source: event.source,
      type: event.type,
      subject: event.subject,
      data: event.data,
    })

    const batch = JSON.parse(serializeCloudEventBatch([event]))
    expect(new ReferenceCloudEvent(batch[0]).validate()).toBe(true)
  })

  it('accepts independently created structured events and batches', () => {
    const reference = new ReferenceCloudEvent({
      specversion: '1.0',
      id: 'external-17',
      source: '/external/publisher',
      type: 'example.created',
      subject: 'items/17',
      datacontenttype: 'application/json',
      data: { value: 'independent' },
    })
    const message = ReferenceHTTP.structured(reference)
    const contentType = String(message.headers['content-type'])
    expect(contentType).toContain(CLOUDEVENTS_JSON)

    expect(parseCloudEvents(JSON.parse(String(message.body)), contentType)[0]).toMatchObject({
      specversion: '1.0',
      id: 'external-17',
      source: '/external/publisher',
      type: 'example.created',
      data: { value: 'independent' },
    })

    const batch = parseCloudEvents([JSON.parse(String(message.body))], CLOUDEVENTS_BATCH_JSON)
    expect(batch).toHaveLength(1)
    expect(batch[0]?.id).toBe('external-17')
  })
})
