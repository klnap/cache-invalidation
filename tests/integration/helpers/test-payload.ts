import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteAdapter, type SQLiteAdapterArgs } from '@payloadcms/db-sqlite'
import {
  buildConfig,
  type CollectionConfig,
  type GlobalConfig,
  getPayload,
  type Payload,
  type Plugin,
} from 'payload'

export type TestPayloadHandle = {
  payload: Payload
  destroy: () => Promise<void>
}

export type TestPayloadOptions = Pick<SQLiteAdapterArgs, 'transactionOptions'> & {
  globals?: GlobalConfig[]
  localization?: Parameters<typeof buildConfig>[0]['localization']
}

/** Boots Payload on a throwaway SQLite file so no external database is needed. */
export const createTestPayload = async (
  collections: CollectionConfig[],
  plugins: Plugin[] = [],
  options: TestPayloadOptions = {},
): Promise<TestPayloadHandle> => {
  const dir = mkdtempSync(join(tmpdir(), 'revalidation-int-'))
  const config = await buildConfig({
    secret: 'revalidation-test-secret-32chars!!',
    logger: { options: { level: 'silent' } },
    db: sqliteAdapter({
      client: { url: `file:${join(dir, 'db.sqlite')}` },
      push: true,
      ...(options.transactionOptions === undefined
        ? {}
        : { transactionOptions: options.transactionOptions }),
    }),
    typescript: { autoGenerate: false },
    collections,
    globals: options.globals ?? [],
    ...(options.localization === undefined ? {} : { localization: options.localization }),
    plugins,
  })
  const payload = await getPayload({ config, key: dir })

  return {
    payload,
    destroy: async () => {
      try {
        await payload.destroy()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}
