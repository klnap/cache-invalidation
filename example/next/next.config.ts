import type { NextConfig } from 'next'
import { resolve } from 'node:path'

const config: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  turbopack: { root: resolve(process.cwd(), '../..') },
}

export default config
