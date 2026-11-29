import { describe, expect, it } from 'bun:test'

import {
  normalizeCollectionRevalidation,
  normalizeGlobalRevalidation,
} from './revalidation-custom.ts'

describe('Payload cache invalidation options', () => {
  it('defaults collections to enabled with both lifecycle hooks', () => {
    expect(normalizeCollectionRevalidation(true)).toEqual({
      enabled: true,
      hooks: ['afterChange', 'afterDelete'],
    })
  })

  it('preserves filtering, projection, exclusions, and explicit hook selection', () => {
    const filter = () => true
    const projection = ({ data }: { data: Record<string, unknown> }) => data
    expect(
      normalizeCollectionRevalidation({
        filter,
        projection,
        excludeFields: ['updatedAt'],
        hooks: ['afterChange'],
      }),
    ).toEqual({
      enabled: true,
      hooks: ['afterChange'],
      filter,
      projection,
      excludeFields: ['updatedAt'],
    })
  })

  it('keeps globals limited to afterChange', () => {
    expect(normalizeGlobalRevalidation(true)).toEqual({
      enabled: true,
      hooks: ['afterChange'],
    })
  })
})
