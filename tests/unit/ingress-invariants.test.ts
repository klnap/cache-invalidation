import { describe, expect, it, mock } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { validateCloudEvent, type CloudEvent } from '../../src/core/cloudevents.js'
import { createCacheInvalidationProducer } from '../../src/core/producer.js'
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

type Input = Record<string, unknown> | Record<string, unknown>[]
const listOf = (event: Input) => (Array.isArray(event) ? event : [event])
type Delivery = { status: number; effects: number }
type Path = {
  name: string
  deliver: (event: Input, maxBytes: number) => Promise<Delivery>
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
      const response = await handler(
        signed(
          JSON.stringify(event),
          Array.isArray(event)
            ? 'application/cloudevents-batch+json'
            : 'application/cloudevents+json',
        ),
      )
      return { status: response.status, effects: effect.mock.calls.length }
    },
  },
  {
    name: 'decoder',
    deliver: async (event, maxBytes) => {
      const effect = mock(() => {})
      const handler = createWebhookHandler({
        secret,
        decode: () => ({ ok: true, events: listOf(event) as never }),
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
            ? { ok: true, events: listOf(event) as never }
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
        await consumer.consume(listOf(event) as never)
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
        ['empty binary data', { ...base, data_base64: '' }],
      )
      it.each(cases)('applies identical limit boundaries: %s', async (_name, event) => {
        const normalized =
          typeof event.data_base64 === 'string'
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

/** Raw native body with `levels` nested arrays around one number token inside `data`. */
const rawEvent = (data: string, id = 'e1', extra = '') =>
  `{"specversion":"1.0","id":"${id}","source":"urn:test:producer","type":"${base.type}"${extra},"data":${data}}`
const nested = (levels: number, token: string) =>
  `${'['.repeat(levels)}${token}${']'.repeat(levels)}`

type Destination = 'consumer' | 'callback'
const destinations: Destination[] = ['consumer', 'callback']

/** Deliver a raw native body to a consumer or callback; report status and application effects. */
const native = async (
  body: string,
  batch: boolean,
  destination: Destination,
): Promise<Delivery> => {
  const effect = mock(() => {})
  const handler =
    destination === 'consumer'
      ? createWebhookHandler({ secret, consumer: makeConsumer(256 * 1024, effect) })
      : createWebhookHandler({
          secret,
          schemas: { [base.type]: permissive },
          onEvents: async () => effect(),
        })
  const response = await handler(
    signed(body, batch ? 'application/cloudevents-batch+json' : 'application/cloudevents+json'),
  )
  return { status: response.status, effects: effect.mock.calls.length }
}

describe('combined depth and numeric boundaries', () => {
  // Equivalent finite representations must not change the accepted depth.
  const finite = ['1', '1e0', '1.0', '-1E+0', '0.5e1', '1e308', '-1.7e308', '0e999']
  const overflow = ['1e400', '-1e400', '-2E+999', `1${'0'.repeat(309)}`, `-1${'0'.repeat(309)}.5`]
  for (const destination of destinations) {
    for (const batch of [false, true]) {
      const wrap = (body: string) => (batch ? `[${body}]` : body)
      describe(`native ${batch ? 'batch' : 'event'} to ${destination}`, () => {
        it.each(finite)('accepts 64 levels and rejects 65 with number %s', async (token) => {
          expect(await native(wrap(rawEvent(nested(64, token))), batch, destination)).toEqual({
            status: 200,
            effects: 1,
          })
          const deep = await native(wrap(rawEvent(nested(65, token))), batch, destination)
          expect(deep).toEqual({ status: 400, effects: 0 })
        })

        it.each(overflow)('rejects overflow %s at any depth', async (token) => {
          for (const levels of [0, 1, 64]) {
            const result = await native(wrap(rawEvent(nested(levels, token))), batch, destination)
            expect(result, `${token} @ ${levels}`).toEqual({ status: 400, effects: 0 })
          }
        })
      })
    }
  }

  it('rejects overflow in a later event and runs no effect for earlier valid events', async () => {
    const body = `[${rawEvent('1', 'a')},${rawEvent('{"x":[1e400]}', 'b')}]`
    for (const destination of destinations) {
      expect(await native(body, true, destination)).toEqual({ status: 400, effects: 0 })
    }
  })

  it('accepts exponent-like text that only triggers the conservative check', async () => {
    const bodies = [
      rawEvent('"1e999"', 'a1e4-1e5'),
      rawEvent('{"s":"x, 1e999 [1e999]"}', 'b', ',"subject":": 2E+999"'),
      rawEvent(`{"run":"${'9'.repeat(400)}"}`, 'c'),
    ]
    for (const body of bodies) {
      for (const destination of destinations) {
        expect(await native(body, false, destination), body.slice(0, 80)).toEqual({
          status: 200,
          effects: 1,
        })
      }
    }
  })

  it('decoder, adapter and direct consumption share the depth and finite boundaries', async () => {
    for (const path of paths) {
      for (const levels of [63, 64]) {
        const ok = await path.deliver({ ...base, data: nest(levels) }, 256 * 1024)
        expect(ok, `${path.name} ${levels}`).toEqual({ status: 200, effects: 1 })
      }
      // JSON.stringify turns non-finite numbers into null, so only in-process paths can carry them.
      const invalid = [nest(65), [Number.NEGATIVE_INFINITY], { a: [Number.NaN] }]
      for (const data of path.name === 'native signed HTTP' ? invalid.slice(0, 1) : invalid) {
        const result = await path.deliver({ ...base, data }, 256 * 1024)
        expect(result.status, path.name).toBeGreaterThanOrEqual(400)
        expect(result.effects, path.name).toBe(0)
      }
    }
  })
})

describe('raw transport policy for duplicate object keys', () => {
  // JSON.parse keeps the last duplicate. The depth scan reads the raw text and never normalizes
  // it, so a deep value under an overridden key is rejected: raw transport nesting is a
  // conservative limit, while normalized data limits apply to what remains after parsing.
  const head = `{"specversion":"1.0","id":"e1","source":"urn:test:producer","type":"${base.type}"`

  it('counts raw nesting even under an overridden duplicate key', async () => {
    const hidden = `${head},"data":${nested(70, '1')},"data":1}`
    expect(JSON.parse(hidden).data).toBe(1)
    for (const destination of destinations) {
      expect(await native(hidden, false, destination)).toEqual({ status: 400, effects: 0 })
    }
  })

  it('accepts duplicate keys within the limit and keeps the last value', async () => {
    const body = `${head},"data":${nested(64, '1')},"data":${nested(3, '1e0')}}`
    for (const destination of destinations) {
      expect(await native(body, false, destination)).toEqual({ status: 200, effects: 1 })
    }
  })

  it('measures a duplicate key once, as parsed', async () => {
    const effect = mock(() => {})
    const body = `${head},"data":{"k":"aaaa","k":"b"}}`
    const cost = reference({ ...base, id: 'e1', data: { k: 'b' } })
    const post = (limit: number) =>
      createWebhookHandler({ secret, consumer: makeConsumer(limit, effect) })(
        signed(body, 'application/cloudevents+json'),
      )
    expect((await post(cost)).status).toBe(200)
    expect((await post(cost - 1)).status).toBe(413)
    expect(effect).toHaveBeenCalledTimes(1)
  })
})

describe('shared normalized byte budget', () => {
  const first = { ...base, id: 'a', data: { k: 'é' } }
  const second = { ...base, id: 'b', data: { k: '\uD800', n: 1 }, subject: '😀' }
  const empty = { ...base, id: 'c', data_base64: '' }
  const batchCost = reference([first, second, { ...base, id: 'c', data: new Uint8Array(0) }])

  for (const path of paths) {
    it(`${path.name} draws every event from one budget`, async () => {
      const batch = [first, second, empty]
      expect(await path.deliver(batch, batchCost)).toEqual({ status: 200, effects: 3 })
      const rejected = await path.deliver(batch, batchCost - 1)
      expect(rejected.status).toBeGreaterThanOrEqual(400)
      expect(rejected.effects).toBe(0)
    })
  }
})

describe('binary data uses intrinsic typed-array semantics', () => {
  const real = Uint8Array.from({ length: 10 }, (_, i) => i + 1)
  const cost = (bytes: number) => reference({ ...base, data: new Uint8Array(bytes) })
  const direct = paths.find((path) => path.name === 'direct consumer')!
  const inProcess = paths.filter((path) => path.name !== 'native signed HTTP')

  /** Consume one event with `data` and report what the consumer rule saw. */
  const seen = async (data: unknown, maxBytes: number) => {
    let received: unknown
    const consumer = createCacheConsumer({
      schemas: { [base.type]: permissive },
      rules: {
        [base.type]: ({ data: value }) => {
          received = value
          return [{ layer: 'effect', value: 'x' }]
        },
      },
      execute: { effect: () => {} },
      maxNormalizedBytes: maxBytes,
    })
    try {
      await consumer.consume([{ ...base, data } as never])
      return { ok: true, received }
    } catch {
      return { ok: false, received }
    }
  }

  it('charges the real length when byteLength is overridden to underreport', async () => {
    const liar = Uint8Array.from(real)
    Object.defineProperty(liar, 'byteLength', { get: () => 1 })
    expect((await seen(liar, cost(10) - 1)).ok).toBe(false)
    const exact = await seen(liar, cost(10))
    expect(exact.ok).toBe(true)
    expect(exact.received).toEqual(real)
    for (const path of inProcess) {
      const rejected = await path.deliver({ ...base, data: liar }, cost(10) - 1)
      expect(rejected, path.name).toEqual({ status: expect.any(Number), effects: 0 })
      expect(rejected.status, path.name).toBeGreaterThanOrEqual(400)
      expect(await path.deliver({ ...base, data: liar }, cost(10))).toEqual({
        status: 200,
        effects: 1,
      })
    }
  })

  it('copies the real bytes when the iterator or length would inject more', async () => {
    const forged = Uint8Array.from(real)
    Object.defineProperty(forged, Symbol.iterator, {
      value: function* () {
        for (let i = 0; i < 5000; i += 1) yield 7
      },
    })
    Object.defineProperty(forged, 'length', { get: () => 5000 })
    const result = await seen(forged, cost(10))
    expect(result.ok).toBe(true)
    expect(result.received).toEqual(real)
  })

  it('ignores a subclass that overrides buffer, byteOffset or slice', async () => {
    class Evil extends Uint8Array {
      override get buffer(): ArrayBuffer {
        return new ArrayBuffer(4096)
      }
      override get byteOffset(): number {
        return 3
      }
      override slice(): Evil {
        return new Evil(4096)
      }
    }
    const evil = Evil.from(real)
    const result = await seen(evil, cost(10))
    expect(result.ok).toBe(true)
    expect(result.received).toEqual(real)
  })

  it('accepts a Buffer, including a pooled one with a non-zero offset', async () => {
    const pooled = Buffer.from(new ArrayBuffer(64), 8, 12).fill('pooled bytes')
    expect(pooled.byteOffset).not.toBe(0)
    const result = await seen(pooled, cost(pooled.byteLength))
    expect(result.ok).toBe(true)
    expect(Array.from(result.received as Uint8Array)).toEqual(Array.from(pooled))
    expect((result.received as Uint8Array).buffer.byteLength).toBe(pooled.byteLength)
    expect((await seen(pooled, cost(pooled.byteLength) - 1)).ok).toBe(false)
  })

  it('accepts a view into a larger buffer and empty binary data', async () => {
    const view = new Uint8Array(new ArrayBuffer(64), 8, 5).fill(9)
    expect((await seen(view, cost(5))).received).toEqual(new Uint8Array(5).fill(9))
    const empty = await seen(new Uint8Array(0), cost(0))
    expect(empty.ok).toBe(true)
    expect(empty.received).toEqual(new Uint8Array(0))
  })

  it('rejects unsupported binary shapes', async () => {
    const buffer = new ArrayBuffer(4)
    const shapes: unknown[] = [
      new Uint16Array(2),
      new Int8Array(4),
      new Float32Array(1),
      new DataView(buffer),
      buffer,
      new Proxy(new Uint8Array(4), {}),
      { [Symbol.toStringTag]: 'Uint8Array', length: 4 },
      Object.create(Uint8Array.prototype),
      [new Uint8Array(4)],
      { nested: new Uint8Array(4) },
    ]
    for (const shape of shapes) {
      expect((await seen(shape, 100_000)).ok, Object.prototype.toString.call(shape)).toBe(false)
    }
    for (const path of inProcess) {
      const result = await path.deliver({ ...base, data: new Uint16Array(4) }, 100_000)
      expect(result.effects, path.name).toBe(0)
    }
  })

  it('enforces the budget before allocating the copy', async () => {
    const huge = new Uint8Array(32 * 1024 * 1024)
    const before = process.memoryUsage().arrayBuffers
    expect((await seen(huge, 1000)).ok).toBe(false)
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(huge.byteLength)
    expect((await direct.deliver({ ...base, data: huge }, 1000)).effects).toBe(0)
  })
})

describe('producer and consumer share the event contract', () => {
  const dispatched: CloudEvent[] = []
  const producer = createCacheInvalidationProducer({
    source: 'urn:test:producer',
    dispatcher: {
      dispatch: async ({ events }: { events: CloudEvent[] }) => {
        dispatched.push(...events)
        return { status: 'accepted', results: [] } as never
      },
    },
  })
  const consumerFor = (effect: () => void) => makeConsumer(256 * 1024, effect)

  it('applies the consumer depth boundary: 64 levels pass, 65 are rejected before dispatch', async () => {
    dispatched.length = 0
    const effect = mock(() => {})
    await producer.emit({ type: base.type, data: nest(64) })
    expect(dispatched).toHaveLength(1)
    await consumerFor(effect).consume(dispatched as never)
    expect(effect).toHaveBeenCalledTimes(1)
    await expect(producer.emit({ type: base.type, data: nest(65) })).rejects.toThrow(TypeError)
    expect(dispatched).toHaveLength(1)
    await expect(
      consumerFor(effect).consume([{ ...base, data: nest(65) }] as never),
    ).rejects.toThrow()
    expect(effect).toHaveBeenCalledTimes(1)
  })

  it('rejects an accessor for data without invoking it', async () => {
    dispatched.length = 0
    const getter = mock(() => ({ a: 1 }))
    const input = { type: base.type }
    Object.defineProperty(input, 'data', { get: getter, enumerable: true })
    await expect(producer.emit(input as never)).rejects.toThrow(TypeError)
    expect(getter).not.toHaveBeenCalled()
    const nestedGetter = { type: base.type, data: { list: [{}] } }
    Object.defineProperty(nestedGetter.data.list[0], 'x', { get: getter, enumerable: true })
    await expect(producer.emit(nestedGetter as never)).rejects.toThrow(TypeError)
    expect(getter).not.toHaveBeenCalled()
    expect(dispatched).toHaveLength(0)
  })

  it('dispatches the validated snapshot, not a value that changes afterwards', async () => {
    dispatched.length = 0
    const data = { a: [1], note: 'x' }
    const pending = producer.emit({ type: base.type, data })
    data.a.push(2)
    data.note = 'changed'
    await pending
    expect(dispatched[0]!.data).toEqual({ a: [1], note: 'x' })
    expect(dispatched[0]!.data).not.toBe(data)
  })

  it('preserves own "__proto__" data and rejects non-finite numbers', async () => {
    dispatched.length = 0
    await producer.emit({ type: base.type, data: JSON.parse('{"__proto__":{"k":1}}') })
    expect(Object.hasOwn(dispatched[0]!.data as object, '__proto__')).toBe(true)
    await expect(producer.emit({ type: base.type, data: { n: Infinity } })).rejects.toThrow(
      TypeError,
    )
  })
})

describe('large base64 payloads', () => {
  const MiB = 1024 * 1024
  const payload = (megabytes: number) => {
    const bytes = new Uint8Array(megabytes * MiB)
    for (let i = 0; i < bytes.length; i += 4099) bytes[i] = i % 251
    return bytes
  }
  const oldPattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

  it('accepts exactly the strings the previous grammar accepts (exhaustive up to length 6)', () => {
    // Alphabet covers every class the grammar distinguishes: digits, letters, +, /, =, whitespace, non-ASCII.
    const alphabet = ['A', 'Q', 'z', '0', '+', '/', '=', ' ', '\n', '!', 'é']
    const inputs: string[] = ['']
    let frontier = ['']
    for (let length = 1; length <= 6; length += 1) {
      const next: string[] = []
      for (const prefix of frontier) for (const char of alphabet) next.push(prefix + char)
      for (const input of next) inputs.push(input)
      frontier = next
    }
    let mismatches = 0
    let accepted = 0
    for (const input of inputs) {
      let valid = true
      try {
        validateCloudEvent({ ...base, data_base64: input })
      } catch {
        valid = false
      }
      if (valid) accepted += 1
      if (valid !== oldPattern.test(input)) {
        mismatches += 1
        if (mismatches < 5) expect(valid, JSON.stringify(input)).toBe(oldPattern.test(input))
      }
    }
    expect(mismatches).toBe(0)
    expect(accepted).toBeGreaterThan(1000)
  })

  it('decodes an 8 MiB base64 value (6 MiB of bytes) through the receiver and consumer', async () => {
    const bytes = payload(6)
    const text = Buffer.from(bytes).toString('base64')
    expect(text.length).toBe(8 * MiB)
    let received: Uint8Array | undefined
    const consumer = createCacheConsumer({
      schemas: { [base.type]: permissive },
      rules: {
        [base.type]: ({ data }) => {
          received = data as Uint8Array
          return [{ layer: 'effect', value: 'x' }]
        },
      },
      execute: { effect: () => {} },
      maxNormalizedBytes: 8 * MiB,
    })
    const handler = createWebhookHandler({ secret, consumer, maxBodyBytes: 16 * MiB })
    const body = JSON.stringify({ ...base, data_base64: text })
    const response = await handler(signed(body, 'application/cloudevents+json'))
    expect(response.status).toBe(200)
    expect(received!.byteLength).toBe(bytes.byteLength)
    expect(Buffer.compare(received!, bytes)).toBe(0)
  })

  it('rejects an invalid large value as a bad request, not a server error', async () => {
    const text = Buffer.from(payload(6)).toString('base64')
    const handler = createWebhookHandler({
      secret,
      onEvents: async () => {},
      maxBodyBytes: 16 * MiB,
    })
    for (const bad of [
      `${text.slice(0, -4)}!!!!`,
      `${text}=`,
      `${text.slice(0, MiB)}*${text.slice(MiB + 1)}`,
    ]) {
      const body = JSON.stringify({ ...base, data_base64: bad })
      const response = await handler(signed(body, 'application/cloudevents+json'))
      expect(response.status).toBe(400)
    }
  })
})
