import { describe, expect, it, mock } from 'bun:test'

import { postRevalidationChanges } from './dispatch.ts'

const source = 'https://cms.example/revalidation'

describe('producer fail-open dispatch', () => {
  it('does not throw when dispatcher returns failed', async () => {
    const errorLog = mock(() => {})

    await expect(
      postRevalidationChanges({
        changes: [
          {
            type: 'global',
            slug: 'home-page',
            operation: 'update',
            locale: 'en',
            doc: { id: '1', title: 'Hi' },
          },
        ],
        source,
        logger: { error: errorLog },
        dispatcher: {
          dispatch: async () => ({
            status: 'failed',
            results: [
              {
                target: 'website',
                deliveryId: 'wh_1',
                status: 'failed',
                attempts: 1,
                error: { code: 'HTTP_DISPATCH_ERROR', message: 'network down' },
              },
            ],
          }),
        },
      }),
    ).resolves.toBeUndefined()

    expect(errorLog).toHaveBeenCalled()
  })

  it('logs dispatcher error codes but never free-form dispatcher messages', async () => {
    const lines: string[] = []
    await postRevalidationChanges({
      changes: [
        {
          type: 'global',
          slug: 'home-page',
          operation: 'update',
          locale: 'en',
          doc: { id: '1' },
          before: { id: '1' },
          after: { id: '1' },
        },
      ],
      source,
      logger: { error: (message: string) => lines.push(message) },
      dispatcher: {
        dispatch: async () => ({
          status: 'failed',
          results: [
            {
              target: 'website',
              status: 'failed',
              attempts: 1,
              error: { code: 'HTTP_FAILED', message: 'Authorization: Bearer sk-live-secret' },
            },
          ],
        }),
      },
    })
    expect(lines.join('\n')).toContain('HTTP_FAILED')
    expect(lines.join('\n')).not.toMatch(/sk-live-secret|Bearer/)
  })

  it('logs a throwing dispatcher by class, not by message', async () => {
    const lines: string[] = []
    await postRevalidationChanges({
      changes: [
        {
          type: 'global',
          slug: 'home-page',
          operation: 'update',
          locale: 'en',
          doc: { id: '1' },
          before: { id: '1' },
          after: { id: '1' },
        },
      ],
      source,
      logger: { error: (message: string) => lines.push(message) },
      dispatcher: {
        dispatch: async () => {
          throw new TypeError('signing secret whsec_abc123 rejected')
        },
      },
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('TypeError')
    expect(lines[0]).not.toMatch(/whsec_|abc123/)
  })
})
