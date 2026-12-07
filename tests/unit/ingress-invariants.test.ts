import { describe, expect, it, mock } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { createCacheConsumer } from '../../src/consumers/index.js'
import { copyJsonValue, measureJsonValue, utf8Length } from '../../src/core/json-value.js'
import { normalizeEvents } from '../../src/core/prepare-events.js'
import { createWebhookHandler } from '../../src/webhooks/index.js'

const secret = `whsec_${Buffer.from('ingress invariants secret').toString('base64')}`
const encoder = new TextEncoder()

/** Independent reference for the normalized size: TextEncoder lengths, bytes counted decoded. */
const reference = (value: unknown): number => {
  if (value === null || typeof value === 'boolean') return 1
  if (typeof value === 'number') return 8
  if (typeof value === 'string') return encoder.encode(value).byteLength
  if (value instanceof Uint8Array) return value.byteLength
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + reference(item), 0)
  return Object.entries(value as object).reduce(
    (sum, [key, item]) => sum + encoder.encode(key).byteLength + reference(item),
    0,
  )
}

const base = {
  specversion: '1.0',
  id: 'e1',
  source: 'urn:test:producer',
  type: 'catalog.product.changed',
}

const permissive: StandardSchemaV1 = {
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) },
}

const nest = (levels: number): unknown => {
  let value: unknown = 1
  for (let i = 0; i < levels; i += 1) value = [value]
  return value
}

type Delivery = { status: number; effects: number }
type Path = {
  name: string
  deliver: (event: Record<string, unknown>, maxBytes: number) => Promise<Delivery>
}

const signed = (payload: string, contentType: string): Request => {
  const timestamp = new Date()
  return new Request('https://receiver.test/hook', {
    method: 'POST',
    headers: {
      'content-type': contentType,
      'webhook-id': 'msg-1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('msg-1', timestamp, payload),
    },
    body: payload,
  })
}

const makeConsumer = (maxBytes: number, effect: () => void) =>
  createCacheConsumer({
    schemas: { [base.type]: permissive },
    rules: { [base.type]: () => [{ layer: 'effect', value: 'x' }] },
    execute: { effect },
    maxNormalizedBytes: maxBytes,
  })

const paths: Path[] = [
  {
    name: 'native signed HTTP',
    deliver: async (event, maxBytes) => {
      const effect = mock(() => {})
      const handler = createWebhookHandler({
        secret,
        consumer: makeConsumer(maxBytes, effect),
        maxNormalizedBytes: maxBytes,
      })
      const response = await handler(signed(JSON.stringify(event), 'application/cloudevents+json'))
      return { status: response.status, effects: effect.mock.calls.length }
    },
  },
  {
    name: 'decoder',
    deliver: async (event, maxBytes) => {
      const effect = mock(() => {})
      const handler = createWebhookHandler({
        secret,
        decode: () => ({ ok: true, events: [event] as never }),
        consumer: makeConsumer(maxBytes, effect),
        maxNormalizedBytes: maxBytes,
      })
      const response = await handler(signed('{}', 'application/json'))
      return { status: response.status, effects: effect.mock.calls.length }
    },
  },
  {
    name: 'adapter',
    deliver: async (event, maxBytes) => {
      const effect = mock(() => {})
      const handler = createWebhookHandler({
        adapter: ({ headers, rawBody }) =>
          headers.get('x-signature') === createHmac('sha256', 'k').update(rawBody).digest('hex')
            ? { ok: true, events: [event] as never }
            : { ok: false, reason: 'unauthorized' },
        consumer: makeConsumer(maxBytes, effect),
        maxNormalizedBytes: maxBytes,
      })
      const response = await handler(
        new Request('https://receiver.test/hook', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-signature': createHmac('sha256', 'k').update('{}').digest('hex'),
          },
          body: '{}',
        }),
      )
      return { status: response.status, effects: effect.mock.calls.length }
    },
  },
  {
    name: 'direct consumer',
    deliver: async (event, maxBytes) => {
      const effect = mock(() => {})
      const consumer = makeConsumer(maxBytes, effect)
      try {
        await consumer.consume([event as never])
        return { status: 200, effects: effect.mock.calls.length }
      } catch {
        return { status: 400, effects: effect.mock.calls.length }
      }
    },
  },
]

const strings = {
  ascii: 'product-1',
  unicode: 'héllo 日本語',
  pair: 'a😀b',
  loneHigh: '\uD800é',
  loneHighEnd: 'x\uD800',
  loneLow: 'x\uDC00y',
  reversed: '\uDC00\uD800',
}

describe('normalized size accounting', () => {
  it.each(Object.entries(strings))('utf8Length matches TextEncoder for %s', (_name, text) => {
    expect(utf8Length(text)).toBe(encoder.encode(text).byteLength)
  })

  it('measures "\\uD800é" as five bytes', () => {
    expect(utf8Length('\uD800é')).toBe(5)
  })

  it('direct normalization and native measurement agree on the 40 versus 44 byte example', () => {
    const event = { ...base, data: { a: 1 } }
    const parsed = JSON.parse(JSON.stringify(event))
    const direct = { used: 0 }
    normalizeEvents([event], { maxEvents: 1, maxNormalizedBytes: 1000 })
    copyJsonValue(event, { event: true, counter: direct })
    const measured = { used: 0 }
    measureJsonValue(parsed, measured, Number.POSITIVE_INFINITY)
    expect(direct.used).toBe(measured.used)
    expect(direct.used).toBe(reference(event))
  })

  for (const path of paths) {
    describe(path.name, () => {
      const cases: [string, Record<string, unknown>][] = Object.entries(strings).flatMap(
        ([name, text]) => [
          [`${name} value`, { ...base, data: { k: text } }],
          [`${name} key`, { ...base, data: { [text]: 1 } }],
          [`${name} extension and subject`, { ...base, subject: text, data: 1 }],
        ],
      )
      cases.push(
        ['no data', { ...base }],
        ['null data', { ...base, data: null }],
        ['nested data', { ...base, data: { a: [1, 'x', null, true, { b: 'é' }] } }],
        ['binary data', { ...base, data_base64: btoa('\u0001\u0002\u0003\u0004\u0005') }],
        ['binary data, padded', { ...base, data_base64: btoa('abcd') }],
      )
      it.each(cases)('applies identical limit boundaries: %s', async (_name, event) => {
        const normalized = event.data_base64
          ? {
              ...Object.fromEntries(Object.entries(event).filter(([k]) => k !== 'data_base64')),
              data: Uint8Array.from(atob(event.data_base64 as string), (c) => c.charCodeAt(0)),
            }
          : event
        const cost = reference(normalized)
        const accepted = await path.deliver(event, cost)
        expect(accepted).toEqual({ status: 200, effects: 1 })
        const rejected = await path.deliver(event, cost - 1)
        expect(rejected.status).toBeGreaterThanOrEqual(400)
        expect(rejected.effects).toBe(0)
      })
    })
  }

  it('accepts binary data as a Uint8Array at the same boundary as data_base64', async () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5])
    const cost = reference({ ...base, data: bytes })
    const direct = paths.find((path) => path.name === 'direct consumer')!
    expect(await direct.deliver({ ...base, data: bytes }, cost)).toEqual({
      status: 200,
      effects: 1,
    })
    expect((await direct.deliver({ ...base, data: bytes }, cost - 1)).effects).toBe(0)
  })
})

describe('finite numbers', () => {
  const payload =
    '{"specversion":"1.0","id":"e1","source":"urn:test:producer","type":"catalog.product.changed","data":{"n":1e400}}'

  it('rejects a non-finite number before any consumer effect', async () => {
    const effect = mock(() => {})
    const handler = createWebhookHandler({ secret, consumer: makeConsumer(256 * 1024, effect) })
    const response = await handler(signed(payload, 'application/cloudevents+json'))
    expect(response.status).toBe(400)
    expect(effect).not.toHaveBeenCalled()
  })

  it('rejects a non-finite number before any callback', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({
      secret,
      schemas: { [base.type]: permissive },
      onEvents,
    })
    const response = await handler(signed(payload, 'application/cloudevents+json'))
    expect(response.status).toBe(400)
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('rejects overflow without an exponent and inside batches', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, onEvents })
    const digits = `1${'0'.repeat(309)}`
    for (const body of [
      `[{"specversion":"1.0","id":"e1","source":"urn:test:producer","type":"t","data":[ ${digits}]}]`,
      `[{"specversion":"1.0","id":"e1","source":"urn:test:producer","type":"t","data":{"n":-2E+999}}]`,
    ]) {
      const response = await handler(signed(body, 'application/cloudevents-batch+json'))
      expect(response.status).toBe(400)
    }
    expect(onEvents).not.toHaveBeenCalled()
  })

  it('still accepts finite exponents and exponent-like text', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, onEvents })
    const body = `{"specversion":"1.0","id":"a1e4-1e5","source":"urn:test:producer","type":"t","data":{"n":1e300,"s":"1e999"}}`
    expect((await handler(signed(body, 'application/cloudevents+json'))).status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(1)
  })

  it('rejects non-finite numbers from the decoder, adapter and direct consumer', async () => {
    for (const path of paths.slice(1)) {
      const result = await path.deliver({ ...base, data: { n: Number.POSITIVE_INFINITY } }, 1000)
      expect(result.status, path.name).toBeGreaterThanOrEqual(400)
      expect(result.effects, path.name).toBe(0)
    }
  })
})

describe('own properties', () => {
  const hostile = (): Record<string, unknown> => {
    const event = { ...base, data: 1 } as Record<string, unknown>
    Object.defineProperty(event, '__proto__', {
      value: 'x',
      enumerable: true,
      configurable: true,
      writable: true,
    })
    return event
  }

  it('rejects an own "__proto__" string on every path', async () => {
    const native = `{"specversion":"1.0","id":"e1","source":"urn:test:producer","type":"${base.type}","__proto__":"x","data":1}`
    const effect = mock(() => {})
    const handler = createWebhookHandler({ secret, consumer: makeConsumer(1000, effect) })
    expect((await handler(signed(native, 'application/cloudevents+json'))).status).toBe(400)
    expect(Object.hasOwn(JSON.parse(native), '__proto__')).toBe(true)
    for (const path of paths.slice(1)) {
      const result = await path.deliver(hostile(), 1000)
      expect(result.status, path.name).toBeGreaterThanOrEqual(400)
      expect(result.effects, path.name).toBe(0)
    }
    expect(effect).not.toHaveBeenCalled()
  })

  it('preserves an own "__proto__" property inside data without running setters', () => {
    const data = JSON.parse('{"__proto__":{"polluted":true},"a":1}')
    const [event] = normalizeEvents([{ ...base, data }], { maxEvents: 1, maxNormalizedBytes: 1000 })
    const copied = event!.data as object
    expect(Object.hasOwn(copied, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('runs no getter or inherited setter while copying', () => {
    const getter = mock(() => 1)
    const setter = mock(() => {})
    Object.defineProperty(Object.prototype, 'trap', { set: setter, configurable: true })
    try {
      const withGetter = { ...base }
      Object.defineProperty(withGetter, 'data', { get: getter, enumerable: true })
      expect(() =>
        normalizeEvents([withGetter], { maxEvents: 1, maxNormalizedBytes: 1000 }),
      ).toThrow()
      const withNested = { ...base, data: { trap: 1, list: [{ trap: 2 }] } }
      Object.defineProperty(withNested.data, 'late', { get: getter, enumerable: true })
      expect(() =>
        normalizeEvents([withNested], { maxEvents: 1, maxNormalizedBytes: 1000 }),
      ).toThrow()
      const clean = { ...base, trap: 1, data: { trap: 1 } }
      normalizeEvents([clean], { maxEvents: 1, maxNormalizedBytes: 1000 })
    } finally {
      delete (Object.prototype as Record<string, unknown>).trap
    }
    expect(getter).not.toHaveBeenCalled()
    expect(setter).not.toHaveBeenCalled()
  })
})

describe('depth and binary boundaries', () => {
  it('copy and measure share the depth limit', () => {
    for (const levels of [63, 64, 65, 66]) {
      const event = { ...base, data: nest(levels) }
      let copied = true
      let measured = true
      try {
        copyJsonValue(event, { event: true })
      } catch {
        copied = false
      }
      try {
        measureJsonValue(JSON.parse(JSON.stringify(event)), { used: 0 }, Number.POSITIVE_INFINITY)
      } catch {
        measured = false
      }
      expect(measured, `levels ${levels}`).toBe(copied)
      expect(copied, `levels ${levels}`).toBe(levels <= 64)
    }
  })

  for (const path of paths) {
    it(`${path.name} applies the same depth boundary`, async () => {
      const ok = await path.deliver({ ...base, data: nest(64) }, 256 * 1024)
      expect(ok).toEqual({ status: 200, effects: 1 })
      const deep = await path.deliver({ ...base, data: nest(65) }, 256 * 1024)
      expect(deep.status).toBeGreaterThanOrEqual(400)
      expect(deep.effects).toBe(0)
    })
  }

  it('applies the same native depth boundary to batches and ignores brackets inside strings', async () => {
    const onEvents = mock(async () => {})
    const handler = createWebhookHandler({ secret, onEvents })
    const post = (data: unknown, batch: boolean) =>
      handler(
        signed(
          JSON.stringify(batch ? [{ ...base, data }] : { ...base, data }),
          batch ? 'application/cloudevents-batch+json' : 'application/cloudevents+json',
        ),
      )
    expect((await post(nest(64), true)).status).toBe(200)
    expect((await post(nest(65), true)).status).toBe(400)
    expect((await post({ s: '[[[[{{{{'.repeat(40), q: '\\"[[[[' }, false)).status).toBe(200)
    expect(onEvents).toHaveBeenCalledTimes(2)
  })

  it('accepts binary data only at the event root', () => {
    const limits = { maxEvents: 1, maxNormalizedBytes: 1000 }
    expect(() => normalizeEvents([{ ...base, data: new Uint8Array(3) }], limits)).not.toThrow()
    expect(() => normalizeEvents([{ ...base, data: { b: new Uint8Array(3) } }], limits)).toThrow()
    expect(() => normalizeEvents([{ ...base, data: [new Uint8Array(3)] }], limits)).toThrow()
    expect(() => normalizeEvents([{ ...base, extra: new Uint8Array(3) }], limits)).toThrow()
  })
})
