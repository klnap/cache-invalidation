import { describe, expect, it } from 'bun:test'
import {
  type CloudEvent,
  parseCloudEvents,
  serializeCloudEvent,
} from '../../../src/core/cloudevents.ts'

const event: CloudEvent = {
  specversion: '1.0',
  id: 'rev_123',
  source: 'urn:example:cms',
  type: 'com.example.resource.changed.v1',
  time: '2026-11-26T12:00:00.000Z',
  datacontenttype: 'application/json',
  data: { operation: 'update' },
}

describe('parseCloudEvents', () => {
  it('accepts one structured JSON CloudEvent', () => {
    expect(parseCloudEvents(event, 'application/cloudevents+json')).toEqual([event])
  })

  it('preserves optional absolute dataschema metadata and rejects relative values', () => {
    const withSchema = { ...event, dataschema: 'https://example.com/schemas/event/v1' }
    expect(parseCloudEvents(withSchema, 'application/cloudevents+json')).toEqual([withSchema])
    expect(() =>
      parseCloudEvents(
        { ...event, dataschema: '/schemas/event/v1' },
        'application/cloudevents+json',
      ),
    ).toThrow('dataschema must be an absolute URI')
    expect(() =>
      parseCloudEvents(
        { ...event, dataschema: 'https://example.com/schema with space' },
        'application/cloudevents+json',
      ),
    ).toThrow('dataschema must be an absolute URI')
    expect(() =>
      parseCloudEvents(
        { ...event, dataschema: 'https://example.com/schemas/%GG' },
        'application/cloudevents+json',
      ),
    ).toThrow('dataschema must be an absolute URI')
  })

  it('rejects malformed URI-reference percent escapes in event sources', () => {
    expect(() =>
      parseCloudEvents(
        { ...event, source: 'https://example.com/resources/%' },
        'application/cloudevents+json',
      ),
    ).toThrow('source must be a URI-reference')
    expect(() =>
      parseCloudEvents({ ...event, source: '1:a' }, 'application/cloudevents+json'),
    ).toThrow('source must be a URI-reference')
    expect(() =>
      parseCloudEvents(
        { ...event, source: 'https://example.com/ścieżka' },
        'application/cloudevents+json',
      ),
    ).toThrow('source must be a URI-reference')
  })

  it('accepts RFC 3986 percent-encoded paths and IP-literal authorities', () => {
    expect(
      parseCloudEvents(
        { ...event, source: 'https://example.com/caf%C3%A9' },
        'application/cloudevents+json',
      ),
    ).toHaveLength(1)
    expect(
      parseCloudEvents(
        { ...event, source: 'https://[2001:db8::1]/events' },
        'application/cloudevents+json',
      ),
    ).toHaveLength(1)
    expect(
      parseCloudEvents(
        { ...event, source: 'https://[v1.foo]/events' },
        'application/cloudevents+json',
      ),
    ).toHaveLength(1)
  })

  it('accepts representative RFC 3986 URI-reference forms', () => {
    for (const source of [
      'g:h',
      './g',
      '../g',
      '/g',
      '//authority/path',
      '?y',
      '#fragment',
      'g;x?y#s',
      'urn:example:animal:ferret:nose',
    ]) {
      expect(parseCloudEvents({ ...event, source }, 'application/cloudevents+json')).toHaveLength(1)
    }
  })

  it('accepts a CloudEvents batch and media type parameters', () => {
    expect(
      parseCloudEvents(
        [event, { ...event, id: 'rev_456' }],
        'Application/CloudEvents-Batch+Json; charset=utf-8',
      ),
    ).toEqual([event, { ...event, id: 'rev_456' }])
  })

  it('accepts an empty batch', () => {
    expect(parseCloudEvents([], 'application/cloudevents-batch+json')).toEqual([])
  })

  it('rejects a body shape that does not match the content type', () => {
    expect(() => parseCloudEvents([event], 'application/cloudevents+json')).toThrow()
    expect(() => parseCloudEvents(event, 'application/cloudevents-batch+json')).toThrow()
  })

  it('rejects missing required attributes and accepts omitted optional data', () => {
    const { source: _source, ...withoutSource } = event
    const { data: _data, ...withoutData } = event

    expect(() => parseCloudEvents(withoutSource, 'application/cloudevents+json')).toThrow()
    expect(parseCloudEvents(withoutData, 'application/cloudevents+json')).toEqual([withoutData])
  })

  it('rejects non-JSON content and unsupported CloudEvents versions', () => {
    expect(() => parseCloudEvents(event, 'application/json')).toThrow()
    expect(() =>
      parseCloudEvents({ ...event, specversion: '0.3' }, 'application/cloudevents+json'),
    ).toThrow()
  })

  it('decodes JSON-format binary data and rejects conflicting or malformed data_base64', () => {
    const { data: _data, ...withoutData } = event
    const decoded = parseCloudEvents(
      { ...withoutData, data_base64: 'AQID' },
      'application/cloudevents+json',
    )[0]
    expect(decoded?.data).toEqual(Uint8Array.from([1, 2, 3]))
    expect(decoded).not.toHaveProperty('data_base64')
    expect(
      JSON.parse(
        serializeCloudEvent({
          ...withoutData,
          data: Uint8Array.from([1, 2, 3]),
        } as CloudEvent),
      ),
    ).toMatchObject({ data_base64: 'AQID' })
    expect(() =>
      parseCloudEvents({ ...event, data_base64: 'AQID' }, 'application/cloudevents+json'),
    ).toThrow()
    expect(() =>
      parseCloudEvents({ ...withoutData, data_base64: null }, 'application/cloudevents+json'),
    ).toThrow('data_base64 must be valid base64')
  })

  it('accepts valid scalar extension attributes', () => {
    expect(
      parseCloudEvents(
        { ...event, traceid: 'abc', attempt: 2.5, retry: true },
        'application/cloudevents+json',
      ),
    ).toHaveLength(1)
  })

  it('rejects invalid extension attributes and malformed data content types', () => {
    expect(() =>
      parseCloudEvents({ ...event, TraceId: 'abc' }, 'application/cloudevents+json'),
    ).toThrow()
    expect(() =>
      parseCloudEvents({ ...event, traceid: { value: 'abc' } }, 'application/cloudevents+json'),
    ).toThrow()
    expect(() =>
      parseCloudEvents(
        { ...event, datacontenttype: 'not a media type' },
        'application/cloudevents+json',
      ),
    ).toThrow()
  })

  it('rejects malformed RFC 3339 timestamps and accepts null optional attributes', () => {
    expect(() =>
      parseCloudEvents({ ...event, time: '2026-02-30T12:00:00Z' }, 'application/cloudevents+json'),
    ).toThrow()
    expect(
      parseCloudEvents({ ...event, subject: null }, 'application/cloudevents+json'),
    ).toHaveLength(1)
  })
})
