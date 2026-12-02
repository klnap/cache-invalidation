import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import { resolve } from 'node:path'

const nextConfig: NextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  turbopack: { root: resolve(process.cwd(), '../..') },
}

export default withPayload(nextConfig)
