import { describe, expect, it } from 'bun:test'
import { postRevalidationChanges } from './dispatch.ts'
import type { RevalidationChange } from './types.ts'

const logger = { error: () => undefined }
const source = 'https://cms.example/revalidation'

describe('postRevalidationChanges', () => {
  it('sends grouped root and affected resources in one CloudEvent', async () => {
    const sent: { events: unknown[] }[] = []
    const dispatcher = {
      dispatch: async (input: { events: unknown[] }) => {
        sent.push(input)
        return { status: 'accepted' as const, results: [] }
      },
    }
    const changes: RevalidationChange[] = Array.from({ length: 250 }, (_, index) => ({
      type: 'collection',
      slug: 'pages',
      operation: 'update',
      locale: 'en',
      doc: { id: index, slug: `page-${index}` },
      before: { id: index, slug: `old-page-${index}` },
      after: { id: index, slug: `page-${index}` },
    }))

    await postRevalidationChanges({ changes, source, logger, dispatcher: dispatcher as never })

    expect(sent).toHaveLength(1)
    expect(sent[0]!.events).toHaveLength(250)
    expect(
      (sent[0]!.events as Array<{ data: { before: unknown; after: unknown } }>).every(
        (event) => event.data.before !== undefined && event.data.after !== undefined,
      ),
    ).toBe(true)
  })

  it('sends nothing when no changes exist', async () => {
    const sent: unknown[] = []
    await postRevalidationChanges({
      changes: [],
      source,
      logger,
      dispatcher: { dispatch: async (input: unknown) => sent.push(input) } as never,
    })
    expect(sent).toHaveLength(0)
  })
})
