import { describe, expect, it } from 'bun:test'
import { Webhook } from 'standardwebhooks'
import { createCacheConsumer } from '../../../src/consumers/index.js'
import {
  describeError,
  describeOutcomeErrors,
  PluginDiagnosticError,
} from '../../../src/producers/payload/diagnostics.js'
import { createWebhookHandler } from '../../../src/webhooks/index.js'

const SECRET_TEXT = 'hunter2-whsec_TOPSECRET-Bearer-abc123'
const BODY_MARKER = 'confidential-document-body'
const secret = `whsec_${Buffer.from('logging test secret').toString('base64')}`

const recorder = () => {
  const entries: string[] = []
  const log = (entry: Record<string, unknown>, message: string) => {
    entries.push(JSON.stringify({ entry, message }))
  }
  return {
    entries,
    logger: { debug: log, info: log, warn: log, error: log },
  }
}

const event = (data: unknown = { note: BODY_MARKER }) => ({
  specversion: '1.0',
  id: 'evt-1',
  source: 'urn:test:producer',
  type: 'a.b',
  data,
})

const signed = (body: string): Request => {
  const timestamp = new Date()
  return new Request('https://receiver.test/hook', {
    method: 'POST',
    headers: {
      'content-type': 'application/cloudevents+json',
      'webhook-id': 'msg-1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('msg-1', timestamp, body),
    },
    body,
  })
}

const expectClean = (entries: string[], response: string) => {
  const everything = `${entries.join('\n')}\n${response}`
  expect(everything).not.toContain(SECRET_TEXT)
  expect(everything).not.toContain('TOPSECRET')
  expect(everything).not.toContain(BODY_MARKER)
  expect(everything).not.toContain(secret)
  expect(everything).not.toMatch(/v1,[A-Za-z0-9+/=]{20,}/)
}

describe('receiver and consumer logging never leak sensitive values', () => {
  it('callback failure', async () => {
    const { entries, logger } = recorder()
    const handler = createWebhookHandler({
      secret,
      logger,
      onEvents: async () => {
        throw new Error(SECRET_TEXT)
      },
    })
    const response = await handler(signed(JSON.stringify(event())))
    expect(response.status).toBe(500)
    expect(entries.length).toBeGreaterThan(0)
    expectClean(entries, await response.text())
  })

  it('adapter failure and malformed adapter output', async () => {
    for (const adapter of [
      () => {
        throw new Error(SECRET_TEXT)
      },
      () => ({ ok: true, events: [{ ...event(), data: { f: () => BODY_MARKER } }] }),
      () => ({ ok: false, reason: SECRET_TEXT }),
    ]) {
      const { entries, logger } = recorder()
      const handler = createWebhookHandler({
        adapter: adapter as never,
        logger,
        onEvents: async () => {},
      })
      const response = await handler(signed(JSON.stringify(event())))
      expect(response.status).toBeGreaterThanOrEqual(400)
      expectClean(entries, await response.text())
    }
  })

  it('authentication failure, invalid payload and schema failure', async () => {
    const { entries, logger } = recorder()
    const handler = createWebhookHandler({ secret, logger, onEvents: async () => {} })
    const forged = new Request('https://receiver.test/hook', {
      method: 'POST',
      headers: {
        'content-type': 'application/cloudevents+json',
        'webhook-id': 'm',
        'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
        'webhook-signature': `v1,${'A'.repeat(44)}`,
      },
      body: JSON.stringify(event()),
    })
    const bad = await handler(forged)
    const invalid = await handler(signed(`{"specversion":"1.0","note":"${BODY_MARKER}"}`))
    expect(bad.status).toBe(401)
    expect(invalid.status).toBe(400)
    expectClean(entries, `${await bad.text()}${await invalid.text()}`)
  })

  it('executor and rule failures through a consumer', async () => {
    const { entries, logger } = recorder()
    const consumer = createCacheConsumer({
      schemas: {},
      logger,
      rules: {},
      execute: {},
    })
    const failing = createCacheConsumer({
      schemas: {
        'a.b': {
          '~standard': { version: 1, vendor: 't', validate: (v: unknown) => ({ value: v }) },
        },
      },
      logger,
      rules: { 'a.b': () => [{ layer: 'redis', value: BODY_MARKER }] },
      execute: {
        redis: () => {
          throw new Error(SECRET_TEXT)
        },
      },
    })
    void consumer
    const handler = createWebhookHandler({ secret, consumer: failing, logger })
    const response = await handler(signed(JSON.stringify(event())))
    expect(response.status).toBe(500)
    expect(entries.length).toBeGreaterThan(0)
    expectClean(entries, await response.text())
  })
})

describe('Payload log descriptions', () => {
  it('keep the class and a short machine code, never the message', () => {
    const driver = Object.assign(new Error(`password=${SECRET_TEXT} row=${BODY_MARKER}`), {
      code: '23505',
    })
    expect(describeError(driver)).toBe('Error (23505)')
    expect(describeError(new TypeError(SECRET_TEXT))).toBe('TypeError')
    expect(describeError(SECRET_TEXT)).toBe('Error')
    expect(describeError(Object.assign(new Error('x'), { code: SECRET_TEXT }))).toBe('Error')
    const named = new Error('x')
    named.name = SECRET_TEXT
    expect(describeError(named)).toBe('Error')
  })

  it('keeps messages authored by this package', () => {
    expect(describeError(new PluginDiagnosticError('Public previous state unavailable'))).toBe(
      'Public previous state unavailable',
    )
  })

  it('reports dispatcher outcome codes only', () => {
    const text = describeOutcomeErrors([
      {
        target: 'a',
        status: 'failed',
        attempts: 1,
        error: { code: 'HTTP_FAILED', message: SECRET_TEXT },
      },
      { target: 'b', status: 'failed', attempts: 1, error: { code: SECRET_TEXT, message: 'x' } },
    ])
    expect(text).toBe(' · HTTP_FAILED')
  })
})
