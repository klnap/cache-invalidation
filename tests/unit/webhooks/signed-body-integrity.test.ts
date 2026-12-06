import { describe, expect, it, mock } from 'bun:test'
import { signRequest } from '@contentful/node-apps-toolkit'
import { encodeSignatureHeader } from '@sanity/webhook'
import { Webhook } from 'standardwebhooks'
import type { CloudEvent } from '../../../src/core/cloudevents.js'
import { createWebhookHandler } from '../../../src/webhooks/index.js'
import { createContentfulAdapter, signedHeaderNames } from '../../fixtures/providers/contentful.js'
import { createSanityAdapter } from '../../fixtures/providers/sanity.js'

const BOM = new Uint8Array([0xef, 0xbb, 0xbf])
const withBom = (text: string): ArrayBuffer => {
  const bytes = new TextEncoder().encode(text)
  const out = new Uint8Array(BOM.length + bytes.length)
  out.set(BOM)
  out.set(bytes, BOM.length)
  return out.buffer
}

describe('signed UTF-8 body integrity', () => {
  it('reproduces the representation hazard: the default decoder hides a leading BOM', () => {
    const text = '{"a":1}'
    expect(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(withBom(text)))).toBe(
      text,
    )
    expect(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        new Uint8Array(withBom(text)),
      ),
    ).not.toBe(text)
  })

  it('Contentful: a BOM added after signing is not the authenticated request', async () => {
    const secret = 'c0ntentful'.padEnd(64, 'x')
    const body = JSON.stringify({
      sys: {
        id: 'entry-1',
        space: { sys: { id: 'space1' } },
        environment: { sys: { id: 'master' } },
        revision: 4,
      },
    })
    const topic = 'ContentManagement.Entry.publish'
    const signed = signRequest(
      secret,
      { method: 'POST', path: '/hook', headers: { 'x-contentful-topic': topic }, body },
      Date.now(),
    )
    const onEvents = mock(async (_events: readonly CloudEvent[]) => {})
    const handler = createWebhookHandler({
      adapter: createContentfulAdapter({ secret, spaceId: 'space1', environmentId: 'master' }),
      onEvents,
    })
    const request = (bytes: BodyInit) =>
      new Request('https://app.test/hook', {
        method: 'POST',
        headers: { ...signed, 'x-contentful-topic': topic },
        body: bytes,
      })

    expect((await handler(request(body))).status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(1)
    expect((await handler(request(withBom(body)))).status).toBe(401)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('Sanity: a BOM added after signing is not the authenticated request', async () => {
    const secret = 'sanity-webhook-secret'
    const doc = { _id: 'd', _type: 'article', _rev: 'r1' }
    const body = JSON.stringify({ before: null, after: doc })
    const signature = await encodeSignatureHeader(body, Date.now(), secret)
    const onEvents = mock(async (_events: readonly CloudEvent[]) => {})
    const handler = createWebhookHandler({
      adapter: createSanityAdapter({ secret, projectId: 'p', dataset: 'd' }),
      onEvents,
    })
    const request = (bytes: BodyInit) =>
      new Request('https://app.test/hook', {
        method: 'POST',
        headers: { 'sanity-webhook-signature': signature },
        body: bytes,
      })

    expect((await handler(request(body))).status).toBe(200)
    expect((await handler(request(withBom(body)))).status).toBe(401)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('native Standard Webhooks verifies the bytes, so a BOM added after signing is rejected', async () => {
    const secret = `whsec_${Buffer.from('native bom test').toString('base64')}`
    const body = JSON.stringify({
      specversion: '1.0',
      id: 'e1',
      source: 'urn:t',
      type: 'a.b',
      data: {},
    })
    const timestamp = new Date()
    const headers = {
      'content-type': 'application/cloudevents+json',
      'webhook-id': 'm1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('m1', timestamp, body),
    }
    const onEvents = mock(async (_events: readonly CloudEvent[]) => {})
    const handler = createWebhookHandler({ secret, onEvents })
    const request = (bytes: BodyInit) =>
      new Request('https://app.test/hook', { method: 'POST', headers, body: bytes })

    expect((await handler(request(body))).status).toBe(200)
    expect((await handler(request(withBom(body)))).status).toBe(401)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('Contentful: signed-header selection matches the verifier, not a more permissive reading', () => {
    const exact = signedHeaderNames(
      'x-contentful-signed-headers,x-contentful-timestamp,x-contentful-topic',
    )
    expect(exact.has('x-contentful-topic')).toBe(true)
    expect(
      signedHeaderNames('x-contentful-timestamp,X-Contentful-Topic').has('x-contentful-topic'),
    ).toBe(false)
    expect(
      signedHeaderNames('x-contentful-timestamp, x-contentful-topic').has('x-contentful-topic'),
    ).toBe(false)
    expect(signedHeaderNames(null).has('x-contentful-topic')).toBe(false)
  })
})
