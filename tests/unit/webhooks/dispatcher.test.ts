import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import { createWebhookDispatcher } from '../../../src/webhooks/index.ts'
import type { CloudEvent } from '../../../src/core/cloudevents.ts'

const secret = `whsec_${Buffer.from('test-secret').toString('base64')}`
const originalFetch = globalThis.fetch
const event = (
  id: string,
  operation = 'update',
  type = 'payload.collection.pages',
): CloudEvent => ({
  specversion: '1.0',
  id: `rev_${id}`,
  source: 'urn:test:cms',
  type,
  datacontenttype: 'application/json',
  data: {
    operation,
    arbitraryDomainData: { operation },
  },
})

beforeEach(() => {
  mock.restore()
  globalThis.fetch = originalFetch
})

afterEach(() => {
  mock.restore()
  globalThis.fetch = originalFetch
})

describe('http dispatcher', () => {
  it('signs one event using Standard Webhooks headers and raw JSON bytes', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 202 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await createWebhookDispatcher({
      targets: { website: { url: 'https://example.test/revalidate', secret } },
    }).dispatch({ events: [event('one')] })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const headers = new Headers(init.headers)
    const webhook = new Webhook(secret)
    const body = String(init.body)
    const webhookId = headers.get('webhook-id')!
    const timestamp = headers.get('webhook-timestamp')!
    const expectedSignature = createHmac(
      'sha256',
      Buffer.from(secret.slice('whsec_'.length), 'base64'),
    )
      .update(`${webhookId}.${timestamp}.${body}`)
      .digest('base64')
    expect(url).toBe('https://example.test/revalidate')
    expect(headers.get('content-type')).toBe('application/cloudevents+json')
    expect(webhookId).toMatch(/^wh_/)
    expect(headers.get('webhook-signature')?.split(' ')).toContain(`v1,${expectedSignature}`)
    expect(() =>
      webhook.verify(init.body as string, {
        'webhook-id': headers.get('webhook-id')!,
        'webhook-timestamp': headers.get('webhook-timestamp')!,
        'webhook-signature': headers.get('webhook-signature')!,
      }),
    ).not.toThrow()
    expect(result).toMatchObject({
      status: 'accepted',
      results: [{ target: 'website', status: 'accepted', attempts: 1 }],
    })
  })

  it('uses the validated target snapshot if caller configuration is later mutated', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const config = {
      targets: {
        website: {
          url: 'https://original.example/revalidate',
          secret,
          filter: { type: ['payload.collection.pages'] },
        },
      },
    }
    const dispatcher = createWebhookDispatcher(config)
    config.targets.website.url = 'http://changed.example/revalidate'
    config.targets.website.secret = 'not-a-webhook-secret'
    config.targets.website.filter.type.push('payload.collection.products')

    const result = await dispatcher.dispatch({
      events: [event('one', 'update', 'payload.collection.pages')],
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const headers = new Headers(init.headers)

    expect(url).toBe('https://original.example/revalidate')
    expect(() =>
      new Webhook(secret).verify(init.body as string, {
        'webhook-id': headers.get('webhook-id')!,
        'webhook-timestamp': headers.get('webhook-timestamp')!,
        'webhook-signature': headers.get('webhook-signature')!,
      }),
    ).not.toThrow()
    expect(result.status).toBe('accepted')
  })

  it('filters each target before ordered batch chunking', async () => {
    const sent: { url: string; contentType: string; events: CloudEvent[] }[] = []
    globalThis.fetch = mock(async (input, init) => {
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body))
      sent.push({
        url: String(input),
        contentType: headers.get('content-type')!,
        events: Array.isArray(body) ? body : [body],
      })
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch
    const nonMatching = {
      ...event('ignored', 'update', 'payload.collection.products'),
    }

    const result = await createWebhookDispatcher({
      maxEventItems: 2,
      targets: {
        all: { url: 'https://all.test', secret },
        pages: {
          url: 'https://pages.test',
          secret,
          filter: { type: 'payload.collection.pages' },
        },
      },
    }).dispatch({
      events: [event('1'), nonMatching, event('2'), event('3', 'delete')],
      targets: ['pages'],
    })

    expect(sent).toEqual([
      {
        url: 'https://pages.test',
        contentType: 'application/cloudevents-batch+json',
        events: [event('1'), event('2')],
      },
      {
        url: 'https://pages.test',
        contentType: 'application/cloudevents+json',
        events: [event('3', 'delete')],
      },
    ])
    expect(result.status).toBe('accepted')
  })

  it('fans out independently and reports partial outcomes', async () => {
    const calls: string[] = []
    globalThis.fetch = mock(async (input) => {
      calls.push(String(input))
      return new Response(null, { status: String(input).includes('bad') ? 400 : 204 })
    }) as unknown as typeof fetch

    const result = await createWebhookDispatcher({
      targets: {
        good: { url: 'https://good.test', secret },
        bad: { url: 'https://bad.test', secret },
      },
    }).dispatch({ events: [event('one')] })

    expect(calls.sort()).toEqual(['https://bad.test', 'https://good.test'])
    expect(result).toMatchObject({
      status: 'partial',
      results: [
        { target: 'good', status: 'accepted' },
        { target: 'bad', status: 'rejected' },
      ],
    })
  })

  it('rejects an unknown explicit target without making a request', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await createWebhookDispatcher({
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('one')], targets: ['missing'] })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      status: 'rejected',
      results: [{ target: 'missing', status: 'rejected', attempts: 0 }],
    })
  })

  it('retries with a stable body and delivery ID but fresh signature timestamps', async () => {
    const attempts: { body: string; id: string; timestamp: string; signature: string }[] = []
    globalThis.fetch = mock(async (_input, init) => {
      const headers = new Headers(init?.headers)
      attempts.push({
        body: String(init?.body),
        id: headers.get('webhook-id')!,
        timestamp: headers.get('webhook-timestamp')!,
        signature: headers.get('webhook-signature')!,
      })
      return new Response(null, { status: attempts.length === 1 ? 503 : 204 })
    }) as unknown as typeof fetch

    const result = await createWebhookDispatcher({
      retries: 1,
      retryDelayMs: 1,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('one')] })

    expect(attempts).toHaveLength(2)
    expect(attempts[1]!.body).toBe(attempts[0]!.body)
    expect(attempts[1]!.id).toBe(attempts[0]!.id)
    expect(attempts[1]!.timestamp).not.toBe(attempts[0]!.timestamp)
    expect(attempts[1]!.signature).not.toBe(attempts[0]!.signature)
    expect(result).toMatchObject({ status: 'accepted', results: [{ attempts: 2 }] })
  })

  it('names the target and distinguishes missing from malformed signing secrets', () => {
    const url = 'https://example.test/revalidate'
    expect(() =>
      createWebhookDispatcher({
        targets: { website: { url, secret: undefined as unknown as string } },
      }),
    ).toThrow('HTTP target "website" is missing its signing secret')
    expect(() =>
      createWebhookDispatcher({ targets: { website: { url, secret: 'plain-token' } } }),
    ).toThrow('HTTP target "website" has a malformed signing secret')
    expect(() =>
      createWebhookDispatcher({ targets: { website: { url, secret: 'whsec_!!!not-base64' } } }),
    ).toThrow('HTTP target "website" has a malformed signing secret')
  })

  it('rejects inherited target credentials and unsafe dispatcher configuration objects', () => {
    const inheritedTarget = Object.create({ url: 'https://example.test', secret })
    expect(() => createWebhookDispatcher({ targets: { website: inheritedTarget } })).toThrow(
      /plain object/,
    )
    expect(() =>
      createWebhookDispatcher({
        targets: { website: { url: 'https://example.test', secret } },
        allowInsecure: 'yes' as never,
      }),
    ).toThrow(/allowInsecure/)
    const configWithGetter = Object.defineProperty(
      { targets: { website: { url: 'https://example.test', secret } } },
      'timeoutMs',
      {
        enumerable: true,
        get: () => 1,
      },
    )
    expect(() => createWebhookDispatcher(configWithGetter)).toThrow(/data property/)
  })

  it('validates HTTPS targets and bounded event chunk sizes at configuration time', () => {
    expect(() => createWebhookDispatcher({ targets: {} })).toThrow()
    expect(() =>
      createWebhookDispatcher({ targets: { website: { url: 'ftp://example.test', secret } } }),
    ).toThrow()
    expect(() =>
      createWebhookDispatcher({ targets: { website: { url: 'http://example.test', secret } } }),
    ).toThrow()
    for (const retries of [-1, 11, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(() =>
        createWebhookDispatcher({
          targets: { website: { url: 'https://example.test', secret } },
          retries,
        }),
      ).toThrow()
    }
    expect(() =>
      createWebhookDispatcher({
        targets: { website: { url: 'https://example.test', secret } },
        retryDelayMs: -1,
      }),
    ).toThrow()
    expect(() =>
      createWebhookDispatcher({
        targets: { website: { url: 'https://example.test', secret } },
        timeoutMs: 60_001,
      }),
    ).toThrow()
    expect(() =>
      createWebhookDispatcher({
        targets: { website: { url: 'https://example.test', secret } },
        maxEventItems: 1001,
      }),
    ).toThrow()
  })

  it('retries 429 responses and stops at the dispatch deadline', async () => {
    let retryCalls = 0
    globalThis.fetch = mock(async () => {
      retryCalls += 1
      return new Response(null, { status: retryCalls === 1 ? 429 : 204 })
    }) as unknown as typeof fetch
    const retried = await createWebhookDispatcher({
      retries: 1,
      retryDelayMs: 0,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('retry')] })
    expect(retried).toMatchObject({ status: 'accepted', results: [{ attempts: 2 }] })

    let timedOutCalls = 0
    globalThis.fetch = mock(async () => {
      timedOutCalls += 1
      return new Response(null, { status: timedOutCalls === 1 ? 408 : 204 })
    }) as unknown as typeof fetch
    const requestTimeout = await createWebhookDispatcher({
      retries: 1,
      retryDelayMs: 0,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('request-timeout')] })
    expect(timedOutCalls).toBe(2)
    expect(requestTimeout).toMatchObject({ status: 'accepted', results: [{ attempts: 2 }] })

    const retryAfterTimes: number[] = []
    globalThis.fetch = mock(async () => {
      retryAfterTimes.push(Date.now())
      return new Response(null, {
        status: retryAfterTimes.length === 1 ? 429 : 204,
        headers: retryAfterTimes.length === 1 ? { 'retry-after': '1' } : undefined,
      })
    }) as unknown as typeof fetch
    const retryAfter = await createWebhookDispatcher({
      retries: 1,
      retryDelayMs: 0,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('retry-after')] })
    expect(retryAfterTimes[1]! - retryAfterTimes[0]!).toBeGreaterThanOrEqual(950)
    expect(retryAfter).toMatchObject({ status: 'accepted', results: [{ attempts: 2 }] })

    const deadlineFetch = mock(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted')))
        }),
    )
    globalThis.fetch = deadlineFetch as unknown as typeof fetch
    const deadline = await createWebhookDispatcher({
      timeoutMs: 100,
      deadlineMs: 10,
      retries: 10,
      retryDelayMs: 0,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('deadline')] })
    expect(deadline).toMatchObject({ status: 'unknown', results: [{ attempts: 1 }] })
  })

  it('does not send a single event larger than the configured body limit', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const result = await createWebhookDispatcher({
      maxBodyBytes: 100,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: [event('large', 'x'.repeat(200))] })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      status: 'failed',
      results: [{ target: 'website', attempts: 0, error: { code: 'HTTP_BODY_TOO_LARGE' } }],
    })
  })

  it('keeps every batch within the encoded body limit', async () => {
    const sent: string[] = []
    globalThis.fetch = mock(async (_input, init) => {
      sent.push(String(init?.body))
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch
    const maxBodyBytes = new TextEncoder().encode(
      JSON.stringify([event('1'), event('2')]),
    ).byteLength

    const result = await createWebhookDispatcher({
      maxBodyBytes,
      targets: { website: { url: 'https://example.test', secret } },
    }).dispatch({ events: ['1', '2', '3', '4', '5'].map((id) => event(id)) })

    expect(result.status).toBe('accepted')
    expect(sent).toHaveLength(3)
    expect(sent.every((body) => new TextEncoder().encode(body).byteLength <= maxBodyBytes)).toBe(
      true,
    )
    expect(
      sent.map((body) => (Array.isArray(JSON.parse(body)) ? JSON.parse(body).length : 1)),
    ).toEqual([2, 2, 1])
  })
})

describe('functional target filters', () => {
  const targets = (website: unknown, shop: unknown) => ({
    website: { url: 'https://website.test/hook', secret, filter: website },
    shop: { url: 'https://shop.test/hook', secret, filter: shop },
  })
  const urls = (fetchMock: ReturnType<typeof mock>) =>
    fetchMock.mock.calls.map(([url]) => String(url))

  it('delivers only the events a predicate selects and sends no request when none match', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 202 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const result = await createWebhookDispatcher({
      targets: targets(
        (e: CloudEvent) => e.id === 'rev_a',
        (e: CloudEvent) => e.id === 'rev_none',
      ),
    } as never).dispatch({ events: [event('a'), event('b')] })

    expect(urls(fetchMock)).toEqual(['https://website.test/hook'])
    expect(result.status).toBe('accepted')
    expect(result.results.find((r) => r.target === 'shop')).toMatchObject({
      status: 'skipped',
      skippedReason: 'no-matching-events',
    })
    expect(result.results.find((r) => r.target === 'website')?.eventIds).toEqual([
      { source: 'urn:test:cms', id: 'rev_a' },
    ])
  })

  it('reports a throwing or non-boolean predicate as a target failure, not a skip', async () => {
    for (const bad of [
      () => {
        throw new Error('boom')
      },
      () => 'yes',
      () => undefined,
    ]) {
      const fetchMock = mock(async () => new Response(null, { status: 202 }))
      globalThis.fetch = fetchMock as unknown as typeof fetch
      const result = await createWebhookDispatcher({
        targets: targets(undefined, bad),
      } as never).dispatch({ events: [event('a')] })

      expect(urls(fetchMock)).toEqual(['https://website.test/hook'])
      expect(result.status).toBe('partial')
      const shop = result.results.find((r) => r.target === 'shop')
      expect(shop).toMatchObject({ status: 'failed', attempts: 0 })
      expect(shop?.error?.code).toBe('FILTER_FAILED')
      expect(JSON.stringify(result)).not.toContain('boom')
    }
  })

  it('isolates predicate mutations from other targets', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 202 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await createWebhookDispatcher({
      targets: targets(
        (e: { type: string; data: { operation: string } }) => {
          e.type = 'tampered'
          e.data.operation = 'tampered'
          return true
        },
        () => true,
      ),
    } as never).dispatch({ events: [event('a')] })
    for (const [, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(String(init.body)).not.toContain('tampered')
    }
  })

  it('still accepts selector objects', async () => {
    const fetchMock = mock(async () => new Response(null, { status: 202 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await createWebhookDispatcher({
      targets: targets({ type: 'payload.collection.pages' }, { type: 'other' }),
    } as never).dispatch({ events: [event('a')] })
    expect(urls(fetchMock)).toEqual(['https://website.test/hook'])
  })
})
