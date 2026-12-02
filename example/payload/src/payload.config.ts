import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { cacheInvalidation } from '@klnap/cache-invalidation/producers/payload'
import { http } from '@klnap/cache-invalidation/dispatchers/http'
import { buildConfig } from 'payload'
import { Articles } from './collections/Articles'
import { Authors } from './collections/Authors'
import { Categories } from './collections/Categories'
import { Media } from './collections/Media'
import { Users } from './collections/Users'
import { Homepage } from './globals/Homepage'
import { SiteSettings } from './globals/SiteSettings'

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET!,
  serverURL: process.env.NEXT_PUBLIC_SERVER_URL ?? 'http://localhost:3100',
  admin: { user: 'users', importMap: { baseDir: process.cwd() } },
  editor: lexicalEditor(),
  localization: { locales: ['en', 'pl'], defaultLocale: 'en', fallback: true },
  db: postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL! } }),
  collections: [Users, Authors, Categories, Media, Articles],
  globals: [Homepage, SiteSettings],
  plugins: [
    cacheInvalidation({
      source: 'https://cache-invalidation-playground.local/payload',
      collections: { articles: true, categories: true, authors: true, media: true },
      globals: { homepage: true, 'site-settings': true },
      dispatcher: http({
        allowInsecure: process.env.CACHE_INVALIDATION_ALLOW_INSECURE === 'true',
        targets: {
          next: {
            url: process.env.CACHE_INVALIDATION_URL!,
            secret: process.env.CACHE_INVALIDATION_SECRET!,
          },
        },
      }),
    }),
  ],
  typescript: { outputFile: './src/payload-types.ts' },
  telemetry: false,
})
