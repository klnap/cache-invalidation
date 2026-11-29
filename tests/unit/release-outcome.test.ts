import { describe, expect, it } from 'bun:test'
import { releaseOutcome } from '../../scripts/release-outcome.ts'

describe('release workflow outcomes', () => {
  it('reports publication only after package and release metadata both succeed', () => {
    expect(
      releaseOutcome({
        prepare: 'success',
        mode: 'publish',
        version: 'skipped',
        pack: 'success',
        publish: 'success',
        metadata: 'success',
        published: 'true',
      }),
    ).toBe('published')
  })

  it('fails the release outcome when automatic metadata finalization fails', () => {
    expect(() =>
      releaseOutcome({
        prepare: 'success',
        mode: 'publish',
        version: 'skipped',
        pack: 'success',
        publish: 'success',
        metadata: 'failure',
        published: '',
      }),
    ).toThrow('The release was not packed, published, and finalized successfully.')
  })
})
