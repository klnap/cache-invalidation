import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { config, paths, tags } from './next-cache.mjs'

export const POST = createCacheInvalidationHandler({
  config,
  secret: 'whsec_c2VjcmV0',
  allowedSources: ['https://cms.example.com'],
})

const productTag: string = tags.product({ id: '42' })
const productPath: string = paths.product({ slug: 'camera' })
void productTag
void productPath

// @ts-expect-error The packed helper declaration requires the [id] parameter.
tags.product({})
