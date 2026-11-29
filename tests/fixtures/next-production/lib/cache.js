import { readFile } from 'node:fs/promises'
import { cacheTag } from 'next/cache'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const cache = defineCache({
  tags: { item: 'test:[slug]' },
  paths: { report: ['/reports/[slug]', 'page'] },
  rules: ({ tags, paths }) => ({
    'payload.collection.pages': ({ data }) => {
      const snapshots = [data.before, data.after].filter(
        (snapshot) => snapshot !== null && typeof snapshot === 'object',
      )
      const slugs = [...new Set(snapshots.map((snapshot) => snapshot.slug).filter(Boolean))]
      return {
        tags: slugs.map((slug) =>
          slug === 'stale' ? ['max', [tags.item({ slug })]] : tags.item({ slug }),
        ),
        operations: snapshots.some((snapshot) => snapshot.slug === 'partial')
          ? [{ layer: 'index', value: 'partial' }]
          : [],
        paths: slugs.includes('report') ? [paths.report] : [],
      }
    },
  }),
  execute: {
    index: async () => {
      throw new Error('private index failure')
    },
  },
})

export async function cachedValue(key, file) {
  'use cache'
  cacheTag(cache.tags.item({ slug: key }))
  return JSON.parse(await readFile(file, 'utf8'))[key]
}

export async function cachedReport(file) {
  'use cache'
  return JSON.parse(await readFile(file, 'utf8')).other
}
