import { defineCache } from '@klnap/cache-invalidation/consumers/next'

export const cache = defineCache({
  tags: { product: 'product:[id]' },
  paths: {
    product: '/products/[slug]',
    productPage: ['/products/[slug]', 'page'],
  },
  rules: ({ tags, paths }) => ({
    'catalog.product.tag': [tags.product],
    'catalog.product.path': { paths: [paths.product] },
    'catalog.product.tag-and-path': {
      tags: [tags.product, ['max', [tags.product]]],
      paths: [paths.productPage],
    },
  }),
})

export const { tags, paths } = cache

defineCache({
  paths: { product: '/products/[slug]' },
  rules: ({ paths }) => ({
    // @ts-expect-error The invalid path reference is rejected by the packed declaration.
    'catalog.product.invalid-tag-array': [paths.product],
  }),
})

defineCache({
  tags: { product: 'product:[id]' },
  rules: ({ tags }) => ({
    'catalog.product.invalid-paths': {
      // @ts-expect-error The invalid tag reference is rejected by the packed declaration.
      paths: [tags.product],
    },
  }),
})
