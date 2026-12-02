import type {
  CollectionBeforeChangeHook,
  CollectionBeforeDeleteHook,
  GlobalBeforeChangeHook,
  PayloadRequest,
  TypedLocale,
} from 'payload'
import type { PayloadCacheInvalidationOptions } from '../revalidation-custom.js'

import { isDraftSave, listLocales, toTypedLocale } from './locale.js'
import { draftVersionsEnabled } from './skip-rules.js'
import { hasLocalizedDraftStatus, isLocalePublished } from './locale-published.js'
import { revalidationLogError } from './log.js'
import type { RevalidateArgs } from './types.js'

export type PublicSnapshot = Record<string, unknown>

export const isPublicSnapshot = (
  args: RevalidateArgs,
  snapshot: PublicSnapshot,
  locale: string,
): boolean => {
  const schema = 'collection' in args ? args.collection : args.global
  if (!draftVersionsEnabled(schema)) return true
  return isLocalePublished(snapshot._status, locale, hasLocalizedDraftStatus(schema))
}

export const projectPayloadSnapshot = (
  data: PublicSnapshot,
  locale: string,
  operation: 'create' | 'update' | 'delete',
  resource: string,
  localized: boolean,
  projection?: PayloadCacheInvalidationOptions['projection'],
): PublicSnapshot => {
  const projected = projection ? projection({ data, locale, operation, resource }) : data
  if (!projected || typeof projected !== 'object' || Array.isArray(projected)) {
    throw new TypeError('revalidation: projection must return an object')
  }
  const result = { ...projected }
  if (result.id === undefined && data.id !== undefined) result.id = data.id
  if (localized) result.locale = locale
  return result
}

// Payload copies request context through enumerable string keys in nested Local API calls.
const SNAPSHOT_KEY = '__cacheInvalidationPublicSnapshots'
type SnapshotStore = Record<string, PublicSnapshot | null>

const storeFor = (req: PayloadRequest): SnapshotStore => {
  req.context ??= {}
  const context = req.context as Record<string, unknown>
  const existing = context[SNAPSHOT_KEY]
  if (existing && typeof existing === 'object') return existing as SnapshotStore
  const store: SnapshotStore = Object.create(null) as SnapshotStore
  context[SNAPSHOT_KEY] = store
  return store
}

export const snapshotKey = (type: 'collection' | 'global', slug: string, id: unknown): string =>
  `${type}\u0000${slug}\u0000${String(id ?? '')}`

/** Creates a nested Local API request that cannot claim ownership of the host transaction. */
export const nestedReadRequest = (req: PayloadRequest): PayloadRequest => {
  const nested = Object.create(req) as PayloadRequest
  const transactionID = req.transactionID
  if (transactionID !== undefined) {
    // Payload's Local API rolls back a string-valued transaction ID when a nested read fails.
    // Keep the outer operation's transaction while making this read's ID pending to Payload's
    // cleanup guard; transaction adapters await Promise-valued IDs before resolving the session.
    Object.defineProperty(nested, 'transactionID', {
      value: transactionID instanceof Promise ? transactionID : Promise.resolve(transactionID),
      writable: true,
      configurable: true,
    })
  }
  return nested
}

const anonymousRequest = (req: PayloadRequest): PayloadRequest => {
  const anonymous = nestedReadRequest(req)
  Object.defineProperty(anonymous, 'user', { value: undefined, writable: true, configurable: true })
  return anonymous
}

const fallbackLocaleFor = (req: PayloadRequest): TypedLocale | false => {
  const localization = req.payload.config.localization
  if (localization === false || !localization.fallback) return false
  return toTypedLocale(localization.defaultLocale)
}

/** Reads a public collection representation, bypassing the caller's authenticated identity. */
export const readPublishedRepresentation = async (
  req: PayloadRequest,
  collection: string,
  id: string | number,
  locale: string,
): Promise<PublicSnapshot | null> => {
  try {
    const result = await req.payload.findByID({
      collection,
      id,
      locale: toTypedLocale(locale),
      fallbackLocale: fallbackLocaleFor(req),
      depth: 0,
      draft: false,
      overrideAccess: false,
      showHiddenFields: false,
      req: anonymousRequest(req),
      user: undefined,
    })
    if (!result || typeof result !== 'object') return null
    return result as PublicSnapshot
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
      return null
    }
    throw error
  }
}

/** Reads the representation through Payload's normal read access and field visibility. */
export const readPublicSnapshot = async (
  args: RevalidateArgs,
  locale: string,
): Promise<PublicSnapshot | null> => {
  const { req, doc } = args
  const publicReq = anonymousRequest(req)
  const common = {
    locale: toTypedLocale(locale),
    fallbackLocale: fallbackLocaleFor(req),
    depth: 0,
    draft: false,
    overrideAccess: false,
    showHiddenFields: false,
    req: publicReq,
    user: undefined,
  }
  try {
    const result =
      'collection' in args
        ? await req.payload.findByID({
            ...common,
            collection: args.collection.slug,
            id: doc.id,
          })
        : await req.payload.findGlobal({
            ...common,
            slug: args.global.slug,
          })
    if (!result || typeof result !== 'object') return null
    const snapshot = result as PublicSnapshot
    return snapshot
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
      return null
    }
    throw error
  }
}

const readLocalesBeforeWrite = async (args: RevalidateArgs): Promise<void> => {
  const type = 'collection' in args ? 'collection' : 'global'
  const slug = 'collection' in args ? args.collection.slug : args.global.slug
  const key = snapshotKey(type, slug, 'collection' in args ? args.doc?.id : undefined)
  const store = storeFor(args.req)
  for (const locale of listLocales(args.req)) {
    const entryKey = `${key}\u0000${locale}`
    if (!Object.hasOwn(store, entryKey)) {
      const snapshot = await readPublicSnapshot(args, locale)
      store[entryKey] = snapshot && isPublicSnapshot(args, snapshot, locale) ? snapshot : null
    }
  }
}

export const takePublicBefore = (
  req: PayloadRequest,
  type: 'collection' | 'global',
  slug: string,
  id: unknown,
  locale: string,
): PublicSnapshot | null | undefined => {
  const store = storeFor(req)
  const key = `${snapshotKey(type, slug, id)}\u0000${locale}`
  if (!Object.hasOwn(store, key)) return undefined
  const value = store[key]
  return value ?? null
}

export const clearPublicBefore = (
  req: PayloadRequest,
  type: 'collection' | 'global',
  slug: string,
  id: unknown,
  locales: readonly string[],
): void => {
  const store = storeFor(req)
  for (const locale of locales) delete store[`${snapshotKey(type, slug, id)}\u0000${locale}`]
}

export const createCaptureCollectionPublicBeforeChange =
  (): CollectionBeforeChangeHook => async (args) => {
    if (
      args.operation === 'update' &&
      args.originalDoc?.id !== undefined &&
      !isDraftSave(args.req)
    ) {
      try {
        await readLocalesBeforeWrite({
          ...args,
          doc: args.originalDoc,
          operation: args.operation,
        } as unknown as RevalidateArgs)
      } catch (error) {
        revalidationLogError(
          args.req.payload.logger,
          error instanceof Error ? error.message : String(error),
          'snapshot',
        )
      }
    }
    return args.data
  }

export const createCaptureCollectionPublicBeforeDelete =
  (): CollectionBeforeDeleteHook => async (args) => {
    try {
      const synthetic = {
        ...args,
        doc: { id: args.id },
        operation: 'delete',
      } as unknown as RevalidateArgs
      await readLocalesBeforeWrite(synthetic)
    } catch (error) {
      revalidationLogError(
        args.req.payload.logger,
        error instanceof Error ? error.message : String(error),
        'snapshot',
      )
    }
  }

export const createCaptureGlobalPublicBeforeChange = (): GlobalBeforeChangeHook => async (args) => {
  if (isDraftSave(args.req)) return args.data
  try {
    await readLocalesBeforeWrite({
      ...args,
      doc: {},
      operation: 'update',
    } as unknown as RevalidateArgs)
  } catch (error) {
    revalidationLogError(
      args.req.payload.logger,
      error instanceof Error ? error.message : String(error),
      'snapshot',
    )
  }
  return args.data
}
