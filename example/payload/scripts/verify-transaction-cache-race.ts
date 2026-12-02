import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferCacheInvalidationUntilCommit } from '@klnap/cache-invalidation/producers/payload'
import { createLocalReq, getPayload, type Payload } from 'payload'
import config from '../src/payload.config'

const nextURL = `http://127.0.0.1:${process.env.PREVIEW_NEXT_PORT ?? '3210'}`
const authorSlug = `transaction-race-${crypto.randomUUID()}`
const articleSlug = `transaction-race-${crypto.randomUUID()}`
const explicitSlug = `transaction-commit-${crypto.randomUUID()}`
const timePattern = /Cache generated:[\s\S]*?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)/
type ReceivedEvent = {
  id: unknown
  source: unknown
  type: unknown
  operation: unknown
  before: { id?: unknown; slug?: unknown } | null
  after: { id?: unknown; slug?: unknown } | null
}

const assert = (condition: unknown, message: string): asserts condition => {
  if (!condition) throw new Error(message)
}

// This verifier is a privileged local fixture: it creates synthetic content
// directly through the Local API. User-facing writes should pass their
// authenticated request and use overrideAccess: false.

const requestPage = async (locale: string, slug: string) => {
  const response = await fetch(`${nextURL}/${locale}/articles/${slug}`, { cache: 'no-store' })
  const html = await response.text()
  const generatedAt = html.match(timePattern)?.[1]
  return { status: response.status, html, generatedAt }
}

const requestRoute = async (path: string) => {
  const response = await fetch(`${nextURL}${path}`, { cache: 'no-store' })
  const html = await response.text()
  const generatedAt = html.match(timePattern)?.[1]
  return { status: response.status, html, generatedAt }
}

const route = async (path: string) => {
  const result = await requestRoute(path)
  assert(result.status === 200, `Next.js returned ${result.status} for ${path}`)
  assert(result.generatedAt, `The rendered ${path} did not expose its cache generation timestamp`)
  return result
}

const page = async (slug: string, locale = 'en') => {
  const deadline = Date.now() + 15_000
  let response = await requestPage(locale, slug)
  while (response.status === 200 && !response.generatedAt && Date.now() < deadline) {
    await Bun.sleep(50)
    response = await requestPage(locale, slug)
  }
  assert(
    response.status === 200,
    `Next.js returned ${response.status} for /${locale}/articles/${slug}`,
  )
  assert(
    response.generatedAt,
    `The rendered /${locale}/articles/${slug} did not expose its cache generation timestamp (html=${response.html.slice(0, 1800)})`,
  )
  return { html: response.html, generatedAt: response.generatedAt }
}

const assertArticleUnlocked = async (payload: Payload, id: number) => {
  // The adapter's fulfilled rollback promise is not authoritative. A second
  // PostgreSQL connection must acquire the updated row without waiting.
  await payload.db.pool.query('SELECT id FROM articles WHERE id = $1 FOR UPDATE NOWAIT', [id])
}

const updateAndFlushAfterCommit = async <T>(
  label: string,
  mutate: (req: Awaited<ReturnType<typeof createLocalReq>>) => Promise<unknown>,
  confirmCommit: () => Promise<T>,
  isConfirmed: (value: T) => boolean,
  expectedEvent: (event: ReceivedEvent) => boolean,
): Promise<{ confirmed: T; response: Response }> => {
  assert(payload, `${label}: Payload writer is not initialized`)
  const transactionID = await payload.db.beginTransaction()
  assert(transactionID != null, `${label}: could not begin PostgreSQL transaction`)
  const req = await createLocalReq({ req: { transactionID } }, payload)
  const pending = deferCacheInvalidationUntilCommit(req)

  // This fixture deliberately exercises the explicit, application-owned
  // transaction path. Failure before commit leaves pending state unresolved;
  // a rejected commit acknowledgement is also unknown and must not be flushed
  // or discarded without authoritative database evidence.
  await mutate(req)
  await payload.db.commitTransaction(transactionID)

  const confirmed = await confirmCommit()
  assert(isConfirmed(confirmed), `${label}: independent primary read did not confirm commit`)
  if (req.transactionID === transactionID) delete req.transactionID

  const delivery = waitForNextDelivery()
  pendingDelivery = delivery
  const resultOffset = results.length
  const flush = await pending.flush()
  assert(flush.status === 'accepted', `${label}: post-commit flush was ${flush.status}`)
  const response = await delivery.promise
  assert(response.status === 200, `${label}: signed event returned ${response.status}`)
  assert(
    results.slice(resultOffset).some(({ events }) => events.some(expectedEvent)),
    `${label}: signed request did not contain the expected CloudEvent`,
  )
  return { confirmed, response }
}

type DeliveryWaiter = ReturnType<typeof waitForNextDelivery>
const deliveryWaiters = new Map<DeliveryWaiter, string>()

const waitForNextDelivery = () => {
  let resolve!: (response: Response) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Response>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  const timeout = setTimeout(
    () => reject(new Error('Signed invalidation was not delivered to Next.js')),
    15_000,
  )
  const waiter = {
    promise,
    resolve: (response: Response) => {
      clearTimeout(timeout)
      deliveryWaiters.delete(waiter)
      resolve(response)
    },
    reject: (error: Error) => {
      clearTimeout(timeout)
      deliveryWaiters.delete(waiter)
      reject(error)
    },
  }
  deliveryWaiters.set(waiter, new Error('delivery waiter created').stack ?? 'unknown')
  return waiter
}

const waitForCommitBarrier = (barrier: Promise<void>) =>
  Promise.race([
    barrier,
    new Promise<never>((_, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Payload mutation did not reach the controlled commit barrier')),
        15_000,
      )
      barrier.finally(() => clearTimeout(timeout))
    }),
  ])

let payload: Payload | undefined
let reader: Payload | undefined
let mediaFixtureDirectory: string | undefined
const originalFetch = globalThis.fetch
const results: Array<{ status: number; body: string; events: ReceivedEvent[] }> = []
let pendingDelivery: ReturnType<typeof waitForNextDelivery> | undefined
let exitCode = 0

globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  try {
    const response = await originalFetch(input, init)
    if (url === `${nextURL}/api/invalidate` && init?.method === 'POST') {
      const body = await response.clone().text()
      let events: ReceivedEvent[] = []
      if (typeof init.body === 'string') {
        try {
          const parsed: unknown = JSON.parse(init.body)
          const candidates = Array.isArray(parsed) ? parsed : [parsed]
          events = candidates.flatMap((candidate): ReceivedEvent[] => {
            if (typeof candidate !== 'object' || candidate === null) return []
            const event = candidate as Record<string, unknown>
            const data =
              typeof event.data === 'object' && event.data !== null
                ? (event.data as Record<string, unknown>)
                : {}
            const snapshot = (value: unknown): ReceivedEvent['before'] => {
              if (typeof value !== 'object' || value === null) return null
              const record = value as Record<string, unknown>
              return { id: record.id, slug: record.slug }
            }
            return [
              {
                id: event.id,
                source: event.source,
                type: event.type,
                operation: data.operation,
                before: snapshot(data.before),
                after: snapshot(data.after),
              },
            ]
          })
        } catch {
          events = []
        }
      }
      results.push({ status: response.status, body, events })
      console.info(`[race verifier] Next invalidation responded ${response.status}: ${body}`)
      pendingDelivery?.resolve(response)
      pendingDelivery = undefined
    }
    return response
  } catch (error) {
    if (url === `${nextURL}/api/invalidate` && init?.method === 'POST') {
      pendingDelivery?.reject(error instanceof Error ? error : new Error(String(error)))
      pendingDelivery = undefined
      console.error('[race verifier] Next invalidation request failed:', error)
    }
    throw error
  }
}

try {
  payload = await getPayload({ config, key: 'transaction-cache-race-writer' })
  reader = await getPayload({ config, key: 'transaction-cache-race-reader' })

  const authorDelivery = waitForNextDelivery()
  pendingDelivery = authorDelivery
  const author = await payload.create({
    collection: 'authors',
    locale: 'en',
    overrideAccess: true,
    data: { name: 'Transaction Race Author', slug: authorSlug },
  })
  assert((await authorDelivery.promise).status === 200, 'Author event was not accepted')

  const articleDelivery = waitForNextDelivery()
  pendingDelivery = articleDelivery
  const article = await payload.create({
    collection: 'articles',
    locale: 'en',
    draft: false,
    overrideAccess: true,
    data: {
      title: 'Cached value A',
      slug: articleSlug,
      author: author.id,
      _status: 'published',
    },
  })
  assert((await articleDelivery.promise).status === 200, 'Article event was not accepted')

  // Exercise an actual uploaded relationship. The cached HTML must render the
  // public image, then change when Payload discovers the article dependency.
  mediaFixtureDirectory = await mkdtemp(join(tmpdir(), 'cache-invalidation-media-'))
  const imagePath = join(mediaFixtureDirectory, 'hero.png')
  await writeFile(
    imagePath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const media = await payload.create({
    collection: 'media',
    locale: 'en',
    overrideAccess: true,
    data: { alt: 'Synthetic hero A' },
    filePath: imagePath,
  })
  const mediaArticleSlug = `media-article-${crypto.randomUUID()}`
  const mediaArticleDelivery = waitForNextDelivery()
  pendingDelivery = mediaArticleDelivery
  const mediaArticle = await payload.create({
    collection: 'articles',
    locale: 'en',
    draft: false,
    overrideAccess: true,
    data: {
      title: 'Media dependency article',
      slug: mediaArticleSlug,
      author: author.id,
      hero: media.id,
      _status: 'published',
    },
  })
  assert(
    (await mediaArticleDelivery.promise).status === 200,
    'Media article event was not accepted',
  )
  const mediaWarm = await page(mediaArticleSlug)
  assert(
    mediaWarm.html.includes('<img') && mediaWarm.html.includes('alt="Synthetic hero A"'),
    'Production response did not render the public hero image and initial alt text',
  )
  const mediaUpdateDelivery = waitForNextDelivery()
  pendingDelivery = mediaUpdateDelivery
  await payload.update({
    collection: 'media',
    id: media.id,
    locale: 'en',
    overrideAccess: true,
    data: { alt: 'Synthetic hero B' },
  })
  const mediaInvalidation = await mediaUpdateDelivery.promise
  assert(
    mediaInvalidation.status === 200,
    `Media dependency invalidation returned ${mediaInvalidation.status}`,
  )
  const mediaAfter = await page(mediaArticleSlug)
  assert(
    mediaAfter.html.includes('<img') && mediaAfter.html.includes('alt="Synthetic hero B"'),
    'Media invalidation did not regenerate the cached public hero representation',
  )
  assert(
    mediaAfter.generatedAt !== mediaWarm.generatedAt,
    'Media dependency request reused the old production cache entry',
  )
  console.log(
    JSON.stringify(
      {
        productionMediaDependency: {
          cachedHeroRendered: true,
          altBefore: 'Synthetic hero A',
          altAfter: 'Synthetic hero B',
          invalidationStatus: mediaInvalidation.status,
          cacheRegenerated: mediaAfter.generatedAt !== mediaWarm.generatedAt,
        },
      },
      null,
      2,
    ),
  )

  const warm = await page(articleSlug)
  assert(warm.html.includes('Cached value A'), 'Initial production response did not contain A')
  const warmAgain = await page(articleSlug)
  assert(
    warmAgain.generatedAt === warm.generatedAt,
    'Initial requests did not reuse cached content',
  )

  const originalCommit = payload.db.commitTransaction.bind(payload.db)
  let enterCommit!: () => void
  let releaseCommit!: () => void
  const commitEntered = new Promise<void>((resolve) => (enterCommit = resolve))
  const commitRelease = new Promise<void>((resolve) => (releaseCommit = resolve))
  payload.db.commitTransaction = async (id) => {
    enterCommit()
    await commitRelease
    return originalCommit(id)
  }

  const delivery = waitForNextDelivery()
  pendingDelivery = delivery
  const update = payload.update({
    collection: 'articles',
    id: article.id,
    locale: 'en',
    draft: false,
    overrideAccess: true,
    data: { title: 'Uncommitted value B' },
  })

  try {
    await waitForCommitBarrier(commitEntered)
    const invalidation = await delivery.promise
    const responseBody = await invalidation.clone().text()
    assert(
      invalidation.status === 200,
      `Invalidation returned ${invalidation.status}: ${responseBody}`,
    )

    const independentRead = await reader.findByID({
      collection: 'articles',
      id: article.id,
      locale: 'en',
      overrideAccess: true,
      draft: false,
    })
    assert(
      independentRead.title === 'Cached value A',
      'Independent PostgreSQL reader observed uncommitted B',
    )

    const repopulated = await page(articleSlug)
    assert(repopulated.html.includes('Cached value A'), 'Expected the pre-commit read to observe A')
    assert(
      repopulated.generatedAt !== warm.generatedAt,
      'The first post-invalidation request did not regenerate the cached resource',
    )

    releaseCommit()
    await update
    const committedRead = await reader.findByID({
      collection: 'articles',
      id: article.id,
      locale: 'en',
      overrideAccess: true,
      draft: false,
    })
    assert(committedRead.title === 'Uncommitted value B', 'Post-commit reader did not observe B')

    const afterCommit = await page(articleSlug)
    assert(
      afterCommit.html.includes('Cached value A'),
      'Expected to reproduce stale cache after commit',
    )
    assert(
      afterCommit.generatedAt === repopulated.generatedAt,
      'Post-commit response was not a cache hit on the pre-commit regenerated value',
    )

    console.log(
      JSON.stringify(
        {
          route: `/en/articles/${articleSlug}`,
          warmTitle: 'Cached value A',
          warmCacheGeneration: warm.generatedAt,
          automaticEventDeliveredBeforeCommit: true,
          invalidationStatus: invalidation.status,
          independentReadBeforeCommit: independentRead.title,
          postInvalidationRegenerationBeforeCommit: repopulated.generatedAt,
          databaseAfterCommit: committedRead.title,
          cachedResponseAfterCommit: afterCommit.html.includes('Cached value A')
            ? 'Cached value A'
            : 'different',
          staleCacheHitAfterCommit: afterCommit.generatedAt === repopulated.generatedAt,
          receivedWebhookStatus: results.at(-1)?.status,
          receivedWebhookResponse: results.at(-1)?.body,
        },
        null,
        2,
      ),
    )

    const explicitArticleDelivery = waitForNextDelivery()
    pendingDelivery = explicitArticleDelivery
    const explicitArticle = await payload.create({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Explicit value A',
        slug: explicitSlug,
        author: author.id,
        _status: 'published',
      },
    })
    assert(
      (await explicitArticleDelivery.promise).status === 200,
      'Explicit article event was not accepted',
    )
    const explicitWarm = await page(explicitSlug)
    assert(explicitWarm.html.includes('Explicit value A'), 'Explicit flow did not warm value A')

    const transactionID = await payload.db.beginTransaction()
    assert(
      transactionID != null,
      'PostgreSQL adapter did not start an application-owned transaction',
    )
    const req = await createLocalReq({ req: { transactionID } }, payload)
    const pending = deferCacheInvalidationUntilCommit(req)
    let explicitCommitted = false
    let commitAttempted = false
    const explicitUpdate = payload.update({
      collection: 'articles',
      id: explicitArticle.id,
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: { title: 'Explicit value B' },
      req,
    })
    try {
      await explicitUpdate
      const stillCached = await page(explicitSlug)
      assert(
        stillCached.html.includes('Explicit value A'),
        'Explicit deferral invalidated before commit',
      )
      const independentBeforeCommit = await reader.findByID({
        collection: 'articles',
        id: explicitArticle.id,
        locale: 'en',
        overrideAccess: true,
        draft: false,
      })
      assert(
        independentBeforeCommit.title === 'Explicit value A',
        'Independent reader saw uncommitted B',
      )

      commitAttempted = true
      await payload.db.commitTransaction(transactionID)
      const independentAfterCommit = await reader.findByID({
        collection: 'articles',
        id: explicitArticle.id,
        locale: 'en',
        overrideAccess: true,
        draft: false,
      })
      assert(
        independentAfterCommit.title === 'Explicit value B',
        'Authoritative primary read did not confirm the committed mutation',
      )
      explicitCommitted = true
      delete req.transactionID
      const commitDelivery = waitForNextDelivery()
      pendingDelivery = commitDelivery
      const flushResult = await pending.flush()
      assert(
        flushResult.status === 'accepted',
        `Post-commit flush outcome was ${flushResult.status}`,
      )
      const delivered = await commitDelivery.promise
      assert(delivered.status === 200, `Post-commit invalidation returned ${delivered.status}`)

      const regenerated = await page(explicitSlug)
      assert(
        regenerated.html.includes('Explicit value B'),
        'Production cache did not regenerate committed B',
      )
      assert(
        regenerated.generatedAt !== explicitWarm.generatedAt,
        'Post-commit request reused the old cache',
      )
      console.log(
        JSON.stringify(
          {
            explicitPostCommit: {
              cachedBeforeCommit: stillCached.html.includes('Explicit value A'),
              independentReadBeforeCommit: independentBeforeCommit.title,
              deliveryAfterCommitStatus: delivered.status,
              independentReadAfterCommit: independentAfterCommit.title,
              cachedValueAfterCommit: regenerated.html.includes('Explicit value B')
                ? 'Explicit value B'
                : 'different',
              cacheRegeneratedAfterCommit: regenerated.generatedAt !== explicitWarm.generatedAt,
            },
          },
          null,
          2,
        ),
      )
    } catch (error) {
      if (explicitCommitted) {
        if (req.transactionID === transactionID) delete req.transactionID
        const delivery = await pending.flush()
        console.error(
          `[race verifier] transaction committed; post-commit delivery outcome: ${delivery.status}`,
        )
      } else if (commitAttempted) {
        // A rejected commit call has an unknown outcome. Do not retry rollback or discard the events.
        throw new AggregateError(
          [error],
          'Commit acknowledgement is ambiguous; resolve the database outcome before flush or discard.',
        )
      } else {
        try {
          await payload.db.rollbackTransaction(transactionID)
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'Rollback acknowledgement is ambiguous; pending events and transaction context were retained.',
          )
        }
        if (req.transactionID === transactionID) delete req.transactionID
        pending.discard()
      }
      throw error
    }

    const rollbackSlug = `transaction-rollback-${crypto.randomUUID()}`
    const rollbackCreateDelivery = waitForNextDelivery()
    pendingDelivery = rollbackCreateDelivery
    const rollbackArticle = await payload.create({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Rollback value A',
        slug: rollbackSlug,
        author: author.id,
        _status: 'published',
      },
    })
    assert(
      (await rollbackCreateDelivery.promise).status === 200,
      'Rollback fixture event was not accepted',
    )
    const rollbackWarm = await page(rollbackSlug)
    assert(rollbackWarm.html.includes('Rollback value A'), 'Rollback fixture did not cache A')

    const rollbackTransaction = await payload.db.beginTransaction()
    assert(rollbackTransaction != null, 'PostgreSQL adapter did not start rollback transaction')
    const rollbackReq = await createLocalReq(
      { req: { transactionID: rollbackTransaction } },
      payload,
    )
    const rollbackPending = deferCacheInvalidationUntilCommit(rollbackReq)
    const deliveryCountBeforeRollback = results.length
    let rollbackConfirmed = false
    let rollbackAttempted = false
    try {
      await payload.update({
        collection: 'articles',
        id: rollbackArticle.id,
        locale: 'en',
        draft: false,
        overrideAccess: true,
        data: { title: 'Rollback value B' },
        req: rollbackReq,
      })
      const cachedBeforeRollback = await page(rollbackSlug)
      assert(
        cachedBeforeRollback.generatedAt === rollbackWarm.generatedAt &&
          cachedBeforeRollback.html.includes('Rollback value A'),
        'Deferred rollback candidate changed the production cache before resolution',
      )
      rollbackAttempted = true
      await payload.db.rollbackTransaction(rollbackTransaction)
      await assertArticleUnlocked(reader, rollbackArticle.id)
      const databaseAfterRollback = await reader.findByID({
        collection: 'articles',
        id: rollbackArticle.id,
        locale: 'en',
        overrideAccess: true,
        draft: false,
      })
      assert(databaseAfterRollback.title === 'Rollback value A', 'Rollback did not preserve A')
      rollbackConfirmed = true
      delete rollbackReq.transactionID
      rollbackPending.discard()

      const cacheAfterRollback = await page(rollbackSlug)
      assert(
        cacheAfterRollback.generatedAt === rollbackWarm.generatedAt &&
          cacheAfterRollback.html.includes('Rollback value A'),
        'Rollback cache state was not preserved',
      )
      assert(
        results.length === deliveryCountBeforeRollback,
        'Discarded transaction unexpectedly sent an invalidation request',
      )
      console.log(
        JSON.stringify(
          {
            explicitRollback: {
              databaseValue: databaseAfterRollback.title,
              cachedValue: cacheAfterRollback.html.includes('Rollback value A')
                ? 'Rollback value A'
                : 'different',
              cacheGenerationUnchanged: cacheAfterRollback.generatedAt === rollbackWarm.generatedAt,
              deliveryCountUnchanged: results.length === deliveryCountBeforeRollback,
            },
          },
          null,
          2,
        ),
      )
    } catch (error) {
      if (!rollbackConfirmed) {
        if (rollbackAttempted) {
          throw new AggregateError(
            [error],
            'Rollback acknowledgement is ambiguous; resolve the database outcome before flush or discard.',
          )
        }
        try {
          rollbackAttempted = true
          await payload.db.rollbackTransaction(rollbackTransaction)
          rollbackConfirmed = true
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'Rollback acknowledgement is ambiguous; pending events and transaction context were retained.',
          )
        }
      }
      if (rollbackReq.transactionID === rollbackTransaction) delete rollbackReq.transactionID
      rollbackPending.discard()
      throw error
    }

    const localizedEnglishSlug = `locale-source-${crypto.randomUUID()}`
    const localizedOldPolishSlug = `locale-polish-old-${crypto.randomUUID()}`
    const localizedPolishSlug = `locale-target-${crypto.randomUUID()}`
    const localizedCreateDelivery = waitForNextDelivery()
    pendingDelivery = localizedCreateDelivery
    const localizedArticle = await payload.create({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Localized English A',
        slug: localizedEnglishSlug,
        author: author.id,
        _status: 'published',
      },
    })
    assert(
      (await localizedCreateDelivery.promise).status === 200,
      'Localized article event was not accepted',
    )
    const localizedSetupDelivery = waitForNextDelivery()
    pendingDelivery = localizedSetupDelivery
    await payload.update({
      collection: 'articles',
      id: localizedArticle.id,
      locale: 'pl',
      publishSpecificLocale: 'pl',
      draft: false,
      overrideAccess: true,
      data: { title: 'Polski A', slug: localizedOldPolishSlug, _status: 'published' },
    })
    assert(
      (await localizedSetupDelivery.promise).status === 200,
      'Initial Polish publication event was not accepted',
    )
    const englishWarm = await page(localizedEnglishSlug, 'en')
    const polishFallbackWarm = await page(localizedOldPolishSlug, 'pl')
    assert(englishWarm.html.includes('Localized English A'), 'English locale did not render A')
    assert(
      polishFallbackWarm.html.includes('Polski A'),
      'Polish route did not render its published representation',
    )
    const localizedDelivery = waitForNextDelivery()
    pendingDelivery = localizedDelivery
    await payload.update({
      collection: 'articles',
      id: localizedArticle.id,
      locale: 'pl',
      publishSpecificLocale: 'pl',
      draft: false,
      overrideAccess: true,
      data: { title: 'Polski B', slug: localizedPolishSlug, _status: 'published' },
    })
    const localizedResponse = await localizedDelivery.promise
    assert(
      localizedResponse.status === 200,
      `Localized invalidation returned ${localizedResponse.status}`,
    )
    const oldPolishRoute = await requestPage('pl', localizedOldPolishSlug)
    assert(
      !oldPolishRoute.html.includes('Polski A'),
      `Old Polish route served its cached representation after invalidation (status=${oldPolishRoute.status})`,
    )
    const newPolishRoute = await page(localizedPolishSlug, 'pl')
    assert(newPolishRoute.html.includes('Polski B'), 'New Polish route did not render B')
    const englishAfter = await page(localizedEnglishSlug, 'en')
    assert(
      englishAfter.html.includes('Localized English A'),
      'English representation changed during a Polish-only mutation',
    )
    console.log(
      JSON.stringify(
        {
          localizedProductionCache: {
            initialEnglish: 'Localized English A',
            initialPolish: 'Polski A',
            invalidatedOldPolishRouteStatus: oldPolishRoute.status,
            oldPolishContentRemoved: !oldPolishRoute.html.includes('Polski A'),
            newPolishRoute: newPolishRoute.html.includes('Polski B') ? 'Polski B' : 'different',
            englishRepresentationPreserved: englishAfter.html.includes('Localized English A'),
            localeInvalidationStatus: localizedResponse.status,
          },
        },
        null,
        2,
      ),
    )
    const controlAuthorDelivery = waitForNextDelivery()
    pendingDelivery = controlAuthorDelivery
    const controlAuthor = await payload.create({
      collection: 'authors',
      locale: 'en',
      overrideAccess: true,
      data: { name: 'Unrelated Control Author', slug: `unrelated-${crypto.randomUUID()}` },
    })
    assert(
      (await controlAuthorDelivery.promise).status === 200,
      'Control author event was not accepted',
    )
    const controlSlug = `unrelated-control-${crypto.randomUUID()}`
    const controlArticleDelivery = waitForNextDelivery()
    pendingDelivery = controlArticleDelivery
    await payload.create({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: {
        title: 'Unrelated control article',
        slug: controlSlug,
        author: controlAuthor.id,
        _status: 'published',
      },
    })
    assert(
      (await controlArticleDelivery.promise).status === 200,
      'Control article event was not accepted',
    )

    const targetDetailBeforeAuthor = await page(mediaArticleSlug)
    const targetListBeforeAuthor = await route('/en/articles')
    const controlBeforeAuthor = await page(controlSlug)
    assert(
      targetDetailBeforeAuthor.html.includes('Transaction Race Author'),
      'Author baseline is absent',
    )
    assert(
      targetListBeforeAuthor.html.includes('Transaction Race Author'),
      'Author is absent from listing',
    )
    const { confirmed: persistedAuthor, response: authorResponse } =
      await updateAndFlushAfterCommit(
        'Author update',
        async (req) => {
          await payload.update({
            collection: 'authors',
            id: author.id,
            locale: 'en',
            overrideAccess: true,
            data: { name: 'Updated Transaction Author' },
            req,
          })
        },
        () =>
          reader.findByID({
            collection: 'authors',
            id: author.id,
            locale: 'en',
            overrideAccess: true,
          }),
        (value) => value.name === 'Updated Transaction Author',
        (event) =>
          event.type === 'payload.collection.authors' &&
          event.operation === 'update' &&
          event.before?.id === author.id,
      )
    assert(
      persistedAuthor.name === 'Updated Transaction Author',
      'Independent reader did not confirm author update',
    )
    const targetDetailAfterAuthor = await page(mediaArticleSlug)
    const targetListAfterAuthor = await route('/en/articles')
    const controlAfterAuthor = await page(controlSlug)
    assert(
      targetDetailAfterAuthor.html.includes('Updated Transaction Author'),
      'Article detail retained the old author',
    )
    assert(
      targetListAfterAuthor.html.includes('Updated Transaction Author'),
      'Article listing retained the old author',
    )
    assert(
      targetDetailAfterAuthor.generatedAt !== targetDetailBeforeAuthor.generatedAt &&
        targetListAfterAuthor.generatedAt !== targetListBeforeAuthor.generatedAt,
      'Author-dependent detail and listing caches were not regenerated',
    )
    assert(
      controlAfterAuthor.generatedAt === controlBeforeAuthor.generatedAt &&
        controlAfterAuthor.html.includes('Unrelated Control Author'),
      'Author update invalidated or changed an unrelated article',
    )
    console.log(
      JSON.stringify(
        {
          productionAuthorDependency: {
            deliveryStatus: authorResponse.status,
            committedAuthor: persistedAuthor.name,
            detailAndListingUpdated: true,
            unrelatedArticlePreserved: true,
          },
        },
        null,
        2,
      ),
    )

    const categorySlug = `transaction-category-${crypto.randomUUID()}`
    let categoryID = 0
    await updateAndFlushAfterCommit(
      'Category fixture creation',
      async (req) => {
        const category = await payload.create({
          collection: 'categories',
          locale: 'en',
          overrideAccess: true,
          data: { title: 'Transaction Category A', slug: categorySlug },
          req,
        })
        categoryID = category.id
      },
      () =>
        reader.find({
          collection: 'categories',
          locale: 'en',
          overrideAccess: true,
          where: { slug: { equals: categorySlug } },
          limit: 1,
        }),
      (value) => value.docs.length === 1,
      (event) =>
        event.type === 'payload.collection.categories' &&
        event.operation === 'create' &&
        event.after?.slug === categorySlug,
    )
    assert(categoryID > 0, 'Category fixture creation did not return an ID')
    const relationshipDelivery = waitForNextDelivery()
    pendingDelivery = relationshipDelivery
    await payload.update({
      collection: 'articles',
      id: mediaArticle.id,
      locale: 'en',
      draft: false,
      overrideAccess: true,
      data: { categories: [categoryID] },
    })
    assert(
      (await relationshipDelivery.promise).status === 200,
      'Article category relationship event was not accepted',
    )
    const targetDetailBeforeCategory = await page(mediaArticleSlug)
    const targetListBeforeCategory = await route('/en/articles')
    const categoryDetailBefore = await route(`/en/categories/${categorySlug}`)
    const categoryListBefore = await route('/en/categories')
    const controlBeforeCategory = await page(controlSlug)
    assert(
      targetDetailBeforeCategory.html.includes('Transaction Category A'),
      'Category baseline is absent from article detail',
    )
    assert(
      categoryDetailBefore.html.includes('Transaction Category A') &&
        categoryListBefore.html.includes('Transaction Category A'),
      'Category baseline is absent from category detail or listing',
    )
    const { confirmed: persistedCategory, response: categoryResponse } =
      await updateAndFlushAfterCommit(
        'Category update',
        async (req) => {
          await payload.update({
            collection: 'categories',
            id: categoryID,
            locale: 'en',
            overrideAccess: true,
            data: { title: 'Transaction Category B' },
            req,
          })
        },
        () =>
          reader.findByID({
            collection: 'categories',
            id: categoryID,
            locale: 'en',
            overrideAccess: true,
          }),
        (value) => value.title === 'Transaction Category B',
        (event) =>
          event.type === 'payload.collection.categories' &&
          event.operation === 'update' &&
          event.before?.id === categoryID,
      )
    assert(
      persistedCategory.title === 'Transaction Category B',
      'Independent reader did not confirm category update',
    )
    const targetDetailAfterCategory = await page(mediaArticleSlug)
    const targetListAfterCategory = await route('/en/articles')
    const categoryDetailAfter = await route(`/en/categories/${categorySlug}`)
    const categoryListAfter = await route('/en/categories')
    const controlAfterCategory = await page(controlSlug)
    assert(
      targetDetailAfterCategory.html.includes('Transaction Category B'),
      'Article detail retained the old category',
    )
    assert(
      categoryDetailAfter.html.includes('Transaction Category B') &&
        categoryListAfter.html.includes('Transaction Category B'),
      'Category detail or listing retained the old title',
    )
    assert(
      targetDetailAfterCategory.generatedAt !== targetDetailBeforeCategory.generatedAt &&
        targetListAfterCategory.generatedAt !== targetListBeforeCategory.generatedAt &&
        categoryDetailAfter.generatedAt !== categoryDetailBefore.generatedAt &&
        categoryListAfter.generatedAt !== categoryListBefore.generatedAt,
      'Category-dependent article detail/listing or category detail/listing was not regenerated',
    )
    assert(
      controlAfterCategory.generatedAt === controlBeforeCategory.generatedAt,
      'Category update invalidated an unrelated article detail',
    )
    console.log(
      JSON.stringify(
        {
          productionCategoryDependency: {
            deliveryStatus: categoryResponse.status,
            committedCategory: persistedCategory.title,
            articleAndCategoryDetailListingsUpdated: true,
            unrelatedArticlePreserved: true,
          },
        },
        null,
        2,
      ),
    )

    const unrelatedDetailBeforeGlobal = await page(controlSlug)
    await updateAndFlushAfterCommit(
      'Homepage baseline publication',
      async (req) => {
        await payload.updateGlobal({
          slug: 'homepage',
          locale: 'en',
          overrideAccess: true,
          draft: false,
          data: {
            title: 'Transaction Homepage A',
            intro: 'Global before update.',
            _status: 'published',
          },
          req,
        })
      },
      () =>
        reader.findGlobal({
          slug: 'homepage',
          locale: 'en',
          overrideAccess: true,
          draft: false,
        }),
      (value) => value.title === 'Transaction Homepage A',
      (event) => event.type === 'payload.global.homepage' && event.operation === 'update',
    )
    const homeWarm = await route('/en')
    assert(
      homeWarm.html.includes('Transaction Homepage A'),
      'Homepage cache did not render the initial global',
    )
    const { confirmed: persistedHomepage, response: globalResponse } =
      await updateAndFlushAfterCommit(
        'Homepage global update',
        async (req) => {
          await payload.updateGlobal({
            slug: 'homepage',
            locale: 'en',
            overrideAccess: true,
            draft: false,
            data: {
              title: 'Transaction Homepage B',
              intro: 'Global after update.',
              _status: 'published',
            },
            req,
          })
        },
        () =>
          reader.findGlobal({
            slug: 'homepage',
            locale: 'en',
            overrideAccess: true,
            draft: false,
          }),
        (value) => value.title === 'Transaction Homepage B',
        (event) => event.type === 'payload.global.homepage' && event.operation === 'update',
      )
    assert(
      persistedHomepage.title === 'Transaction Homepage B',
      'Independent reader did not confirm global update',
    )
    const homeAfter = await route('/en')
    const unrelatedDetailAfterGlobal = await page(controlSlug)
    assert(
      homeAfter.html.includes('Transaction Homepage B'),
      'Homepage cache retained the old global content',
    )
    assert(
      homeAfter.generatedAt !== homeWarm.generatedAt,
      'Homepage global cache was not regenerated',
    )
    assert(
      unrelatedDetailAfterGlobal.generatedAt === unrelatedDetailBeforeGlobal.generatedAt,
      'Homepage global update invalidated an unrelated article detail',
    )
    console.log(
      JSON.stringify(
        {
          productionHomepageGlobal: {
            deliveredStatus: globalResponse.status,
            committedTitle: persistedHomepage.title,
            renderedTitle: 'Transaction Homepage B',
            cacheRegenerated: homeAfter.generatedAt !== homeWarm.generatedAt,
            unrelatedArticlePreserved: true,
          },
        },
        null,
        2,
      ),
    )

    const unpublishSlug = `transaction-unpublish-${crypto.randomUUID()}`
    let unpublishArticleID = 0
    await updateAndFlushAfterCommit(
      'Published article fixture creation',
      async (req) => {
        const created = await payload.create({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: true,
          data: {
            title: 'Public before unpublish',
            slug: unpublishSlug,
            author: author.id,
            _status: 'published',
          },
          req,
        })
        unpublishArticleID = created.id
      },
      () =>
        reader.find({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: true,
          where: { slug: { equals: unpublishSlug } },
          limit: 1,
        }),
      (value) => value.docs.length === 1,
      (event) =>
        event.type === 'payload.collection.articles' &&
        event.operation === 'create' &&
        event.after?.slug === unpublishSlug,
    )
    assert(unpublishArticleID > 0, 'Published fixture creation did not return an ID')
    const unpublishBefore = await page(unpublishSlug)
    const listingBeforeUnpublish = await route('/en/articles')
    const controlCategoryBeforeUnpublish = await route(`/en/categories/${categorySlug}`)
    assert(
      unpublishBefore.html.includes('Public before unpublish'),
      'Published fixture did not render',
    )
    assert(
      listingBeforeUnpublish.html.includes(unpublishSlug),
      'Published fixture was absent from listing',
    )
    const { response: unpublishResponse } = await updateAndFlushAfterCommit(
      'Article unpublication',
      async (req) => {
        await payload.update({
          collection: 'articles',
          id: unpublishArticleID,
          locale: 'en',
          draft: false,
          overrideAccess: true,
          data: { _status: 'draft' },
          req,
        })
      },
      () =>
        reader.find({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: false,
          where: { slug: { equals: unpublishSlug } },
          limit: 1,
        }),
      (value) => value.docs.length === 0,
      (event) =>
        event.type === 'payload.collection.articles' &&
        event.operation === 'update' &&
        event.before?.slug === unpublishSlug,
    )
    const publicAfterUnpublish = await reader.find({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: false,
      where: { slug: { equals: unpublishSlug } },
      limit: 1,
    })
    assert(
      publicAfterUnpublish.docs.length === 0,
      'Independent reader still sees the unpublished article',
    )
    const unpublishRoute = await requestRoute(`/en/articles/${unpublishSlug}`)
    const listingAfterUnpublish = await route('/en/articles')
    const unrelatedAfterUnpublish = await route(`/en/categories/${categorySlug}`)
    assert(
      unpublishRoute.html.includes('Article not found') &&
        !unpublishRoute.html.includes('Public before unpublish'),
      `Unpublished article did not render its not-found UI (status=${unpublishRoute.status})`,
    )
    assert(
      !listingAfterUnpublish.html.includes(unpublishSlug),
      'Unpublished article remained in listing',
    )
    assert(
      listingAfterUnpublish.generatedAt !== listingBeforeUnpublish.generatedAt &&
        unrelatedAfterUnpublish.generatedAt === controlCategoryBeforeUnpublish.generatedAt,
      'Unpublish did not refresh the listing or changed an unrelated detail cache',
    )
    console.log(
      JSON.stringify(
        {
          productionUnpublish: {
            deliveryStatus: unpublishResponse.status,
            publicDatabaseRows: publicAfterUnpublish.docs.length,
            detailStatus: unpublishRoute.status,
            notFoundUI: unpublishRoute.html.includes('Article not found'),
            removedFromListing: !listingAfterUnpublish.html.includes(unpublishSlug),
            unrelatedArticlePreserved: true,
          },
        },
        null,
        2,
      ),
    )

    const deleteSlug = `transaction-delete-${crypto.randomUUID()}`
    let deleteArticleID = 0
    await updateAndFlushAfterCommit(
      'Published deletion fixture creation',
      async (req) => {
        const created = await payload.create({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: true,
          data: {
            title: 'Public before deletion',
            slug: deleteSlug,
            author: author.id,
            _status: 'published',
          },
          req,
        })
        deleteArticleID = created.id
      },
      () =>
        reader.find({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: true,
          where: { slug: { equals: deleteSlug } },
          limit: 1,
        }),
      (value) => value.docs.length === 1,
      (event) =>
        event.type === 'payload.collection.articles' &&
        event.operation === 'create' &&
        event.after?.slug === deleteSlug,
    )
    assert(deleteArticleID > 0, 'Deletion fixture creation did not return an ID')
    const deleteBefore = await page(deleteSlug)
    const listingBeforeDelete = await route('/en/articles')
    const controlCategoryBeforeDelete = await route(`/en/categories/${categorySlug}`)
    assert(deleteBefore.html.includes('Public before deletion'), 'Deletion fixture did not render')
    assert(
      listingBeforeDelete.html.includes(deleteSlug),
      'Deletion fixture was absent from listing',
    )
    const { response: deleteResponse } = await updateAndFlushAfterCommit(
      'Article deletion',
      async (req) => {
        await payload.delete({
          collection: 'articles',
          id: deleteArticleID,
          overrideAccess: true,
          req,
        })
      },
      () =>
        reader.find({
          collection: 'articles',
          locale: 'en',
          draft: false,
          overrideAccess: true,
          where: { slug: { equals: deleteSlug } },
          limit: 1,
        }),
      (value) => value.docs.length === 0,
      (event) =>
        event.type === 'payload.collection.articles' &&
        event.operation === 'delete' &&
        event.before?.slug === deleteSlug,
    )
    const deletedRows = await reader.find({
      collection: 'articles',
      locale: 'en',
      draft: false,
      overrideAccess: true,
      where: { slug: { equals: deleteSlug } },
      limit: 1,
    })
    assert(deletedRows.docs.length === 0, 'Independent reader still sees the deleted article')
    const deletedRoute = await requestRoute(`/en/articles/${deleteSlug}`)
    const listingAfterDelete = await route('/en/articles')
    const unrelatedAfterDelete = await route(`/en/categories/${categorySlug}`)
    assert(
      deletedRoute.html.includes('Article not found') &&
        !deletedRoute.html.includes('Public before deletion'),
      `Deleted article did not render its not-found UI (status=${deletedRoute.status})`,
    )
    assert(!listingAfterDelete.html.includes(deleteSlug), 'Deleted article remained in listing')
    assert(
      listingAfterDelete.generatedAt !== listingBeforeDelete.generatedAt &&
        unrelatedAfterDelete.generatedAt === controlCategoryBeforeDelete.generatedAt,
      'Delete did not refresh the listing or changed an unrelated detail cache',
    )
    console.log(
      JSON.stringify(
        {
          productionDelete: {
            deliveryStatus: deleteResponse.status,
            publicDatabaseRows: deletedRows.docs.length,
            detailStatus: deletedRoute.status,
            notFoundUI: deletedRoute.html.includes('Article not found'),
            removedFromListing: !listingAfterDelete.html.includes(deleteSlug),
            unrelatedArticlePreserved: true,
          },
        },
        null,
        2,
      ),
    )
  } catch (error) {
    exitCode = 1
    console.error('[race verifier] transaction cache verification failed:', error)
  } finally {
    releaseCommit()
    await update.catch(() => undefined)
    payload.db.commitTransaction = originalCommit
  }
} finally {
  if (deliveryWaiters.size) {
    console.error(
      `[race verifier] ${deliveryWaiters.size} delivery waiter(s) remained unresolved at cleanup:\n${[...deliveryWaiters.values()].join('\n---\n')}`,
    )
    exitCode = 1
  }
  pendingDelivery?.reject(new Error('Transaction race verifier exited before delivery'))
  globalThis.fetch = originalFetch
  try {
    await Promise.all([payload?.destroy(), reader?.destroy()])
  } catch (error) {
    console.error('[race verifier] Payload cleanup failed:', error)
    exitCode = 1
  }
  if (mediaFixtureDirectory) await rm(mediaFixtureDirectory, { recursive: true, force: true })
  process.exitCode = exitCode
}
