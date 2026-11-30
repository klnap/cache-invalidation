import type { CollectionAfterChangeHook, CollectionBeforeDeleteHook } from 'payload'

import type { Dispatcher } from '../../../core/types.js'
import { nestedReadRequest, type RevalidationChange } from '../lifecycle/helpers.js'
import {
  clearPublicBefore,
  dispatchRevalidationChanges,
  isDraftSave,
  listLocales,
  logRevalidateDispatch,
  mediaSubject,
  projectPayloadSnapshot,
  readPublishedRepresentation,
  revalidationLog,
  revalidationLogError,
  takePublicBefore,
  toTypedLocale,
} from '../lifecycle/helpers.js'
import {
  normalizeCollectionRevalidation,
  normalizeGlobalRevalidation,
  type PayloadCacheInvalidationOptions,
} from '../revalidation-custom.js'
import { resolveMediaAffectedLocales } from './resolve-media-affected-locales.js'
import {
  type MediaDependencyFailure,
  resolveMediaDependentChanges,
} from './resolve-media-dependents.js'

type MediaOptions = {
  source: string
  dataschema?: string
  pluginExcludeFields?: readonly string[]
  pluginCollectionExcludeFields?: Readonly<Record<string, readonly string[]>>
  mediaPluginExcludeFields?: readonly string[]
  collections?: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>
  globals?: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>
}

const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const logResolutionFailures = (
  logger: Parameters<typeof revalidationLogError>[0],
  subject: string,
  failures: MediaDependencyFailure[],
): void => {
  for (const failure of failures) {
    const locale = failure.locale ? ` · locale:${failure.locale}` : ''
    revalidationLogError(
      logger,
      `media dependency resolution incomplete · ${failure.refSlug}${locale} · ${errorDetail(failure.error)}`,
      subject,
    )
  }
}

const projectedDependentSnapshot = async (
  req: Parameters<CollectionAfterChangeHook>[0]['req'],
  type: RevalidationChange['type'],
  slug: string,
  id: string | number | undefined,
  locale: string,
  snapshot: Record<string, unknown>,
  operation: RevalidationChange['operation'],
  options: MediaOptions,
): Promise<Record<string, unknown>> => {
  const raw = (type === 'collection' ? options.collections : options.globals)?.[slug] ?? true
  const effective =
    type === 'collection' ? normalizeCollectionRevalidation(raw) : normalizeGlobalRevalidation(raw)
  const localized = Boolean(req.payload.config.localization)
  return projectPayloadSnapshot(
    {
      ...snapshot,
      ...(id === undefined ? { id: slug } : { id }),
      ...(localized ? { locale } : {}),
    },
    locale,
    operation,
    `${type}.${slug}`,
    localized,
    effective.projection,
  )
}

const readPublicGlobalRepresentation = async (
  req: Parameters<CollectionAfterChangeHook>[0]['req'],
  slug: string,
  locale: string,
): Promise<Record<string, unknown> | null> => {
  const publicReq = nestedReadRequest(req)
  Object.defineProperty(publicReq, 'user', { value: undefined, configurable: true })
  const localization = req.payload.config.localization
  try {
    const result = await req.payload.findGlobal({
      slug,
      locale: toTypedLocale(locale),
      fallbackLocale:
        localization === false || !localization.fallback
          ? false
          : toTypedLocale(localization.defaultLocale),
      depth: 0,
      draft: false,
      overrideAccess: false,
      showHiddenFields: false,
      req: publicReq,
      user: undefined,
    })
    if (!result || typeof result !== 'object') return null
    return result as Record<string, unknown>
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 404) return null
    throw error
  }
}

const safeDependents = async (
  req: Parameters<CollectionAfterChangeHook>[0]['req'],
  changes: RevalidationChange[],
  options: MediaOptions,
): Promise<{
  affected: Array<{ type: string; locale: string; data: Record<string, unknown> }>
  failures: MediaDependencyFailure[]
}> => {
  const affected: Array<{ type: string; locale: string; data: Record<string, unknown> }> = []
  const failures: MediaDependencyFailure[] = []
  for (const change of changes) {
    const id = change.doc.id
    if (change.type === 'collection' && typeof id !== 'string' && typeof id !== 'number') continue
    try {
      const doc =
        change.type === 'collection'
          ? await readPublishedRepresentation(
              req,
              change.slug,
              id as string | number,
              change.locale,
            )
          : await readPublicGlobalRepresentation(req, change.slug, change.locale)
      if (!doc) continue
      const data = await projectedDependentSnapshot(
        req,
        change.type,
        change.slug,
        change.type === 'collection' ? (id as string | number) : undefined,
        change.locale,
        doc,
        'update',
        options,
      )
      affected.push({
        type: `payload.${change.type}.${change.slug}`,
        locale: change.locale,
        data,
      })
    } catch (error) {
      failures.push({ refSlug: change.slug, locale: change.locale, error })
    }
  }
  return { affected, failures }
}

const updateAfterChange = async (
  args: Parameters<CollectionAfterChangeHook>[0],
  dispatcher: Dispatcher,
  options: MediaOptions,
): Promise<void> => {
  const { doc, previousDoc, operation, req, collection } = args
  if (operation !== 'update') return
  const mediaId = doc.id
  if (mediaId === undefined || mediaId === null) return
  const subject = mediaSubject(mediaId)
  if (isDraftSave(req)) {
    revalidationLog.skip(req.payload.logger, subject, 'autosave')
    return
  }
  const affectedLocales = await resolveMediaAffectedLocales({
    doc: doc as Record<string, unknown>,
    previousDoc: previousDoc as Record<string, unknown> | undefined,
    req,
    mediaId,
    mediaCollectionSlug: collection.slug,
    mediaSchemaCustom: collection.custom,
    pluginExcludeFields: options.pluginExcludeFields,
    pluginCollectionExcludeFields: options.pluginCollectionExcludeFields,
    mediaPluginExcludeFields: options.mediaPluginExcludeFields,
  })
  if (!affectedLocales.length) {
    revalidationLog.skip(req.payload.logger, subject, 'unchanged')
    return
  }
  const resolution = await resolveMediaDependentChanges({
    mediaId,
    mediaSlug: collection.slug,
    payload: req.payload,
    req,
    locales: affectedLocales,
    operation: 'update',
    revalidationOptions: options,
  })
  logResolutionFailures(req.payload.logger, subject, resolution.failures)
  const safeResolution = await safeDependents(req, resolution.changes, options)
  logResolutionFailures(req.payload.logger, subject, safeResolution.failures)
  const dependents = safeResolution.affected
  const changes: RevalidationChange[] = []
  for (const locale of affectedLocales) {
    const before = takePublicBefore(req, 'collection', collection.slug, mediaId, locale)
    if (before === undefined) throw new Error(`Public previous media state unavailable (${locale})`)
    const after = await readPublishedRepresentation(req, collection.slug, mediaId, locale)
    if (!before && !after) continue
    const projectedBefore = before
      ? await projectedDependentSnapshot(
          req,
          'collection',
          collection.slug,
          mediaId,
          locale,
          before,
          'update',
          options,
        )
      : null
    const projectedAfter = after
      ? await projectedDependentSnapshot(
          req,
          'collection',
          collection.slug,
          mediaId,
          locale,
          after,
          'update',
          options,
        )
      : null
    const affected = dependents
      .filter((entry) => entry.locale === locale)
      .map(({ type, data }) => ({ type, data }))
    changes.push({
      type: 'collection',
      slug: collection.slug,
      operation,
      locale,
      doc: (projectedAfter ?? projectedBefore ?? {}) as Record<string, unknown>,
      before: projectedBefore,
      after: projectedAfter,
      ...(affected.length ? { affected } : {}),
    })
  }
  if (!changes.length) {
    revalidationLog.skip(req.payload.logger, subject, 'no public representation')
    return
  }
  logRevalidateDispatch(req.payload.logger, subject, affectedLocales)
  await dispatchRevalidationChanges({
    req,
    changes,
    source: options.source,
    ...(options.dataschema === undefined ? {} : { dataschema: options.dataschema }),
    logger: req.payload.logger,
    dispatcher,
  })
}

export const createRevalidateMediaDependentsAfterChange =
  (dispatcher: Dispatcher, options: MediaOptions): CollectionAfterChangeHook =>
  async (args) => {
    try {
      await updateAfterChange(args, dispatcher, options)
    } catch (error) {
      revalidationLogError(args.req.payload.logger, errorDetail(error), 'build')
    } finally {
      clearPublicBefore(
        args.req,
        'collection',
        args.collection.slug,
        args.doc?.id,
        listLocales(args.req),
      )
    }
    return args.doc
  }

export const createRevalidateMediaDependentsBeforeDelete =
  (
    dispatcher: Dispatcher,
    source: string,
    options: MediaOptions = { source },
  ): CollectionBeforeDeleteHook =>
  async ({ id, req, collection }) => {
    const subject = mediaSubject(id)
    try {
      const locales = listLocales(req)
      const resolution = await resolveMediaDependentChanges({
        mediaId: id,
        mediaSlug: collection.slug,
        payload: req.payload,
        req,
        locales,
        operation: 'update',
        revalidationOptions: options,
      })
      logResolutionFailures(req.payload.logger, subject, resolution.failures)
      const safeResolution = await safeDependents(req, resolution.changes, options)
      logResolutionFailures(req.payload.logger, subject, safeResolution.failures)
      const dependents = safeResolution.affected
      const changes: RevalidationChange[] = []
      for (const locale of locales) {
        const before = takePublicBefore(req, 'collection', collection.slug, id, locale)
        if (before === undefined)
          throw new Error(`Public previous media state unavailable (${locale})`)
        if (!before) continue
        const projectedBefore = await projectedDependentSnapshot(
          req,
          'collection',
          collection.slug,
          id,
          locale,
          before,
          'delete',
          options,
        )
        changes.push({
          type: 'collection',
          slug: collection.slug,
          operation: 'delete',
          locale,
          doc: projectedBefore,
          before: projectedBefore,
          after: null,
          affected: dependents
            .filter((entry) => entry.locale === locale)
            .map(({ type, data }) => ({ type, data })),
        })
      }
      if (!changes.length) return
      logRevalidateDispatch(req.payload.logger, subject, locales)
      await dispatchRevalidationChanges({
        req,
        changes,
        source,
        ...(options.dataschema === undefined ? {} : { dataschema: options.dataschema }),
        logger: req.payload.logger,
        dispatcher,
      })
    } catch (error) {
      revalidationLogError(req.payload.logger, errorDetail(error), 'build')
    } finally {
      clearPublicBefore(req, 'collection', collection.slug, id, listLocales(req))
    }
  }
