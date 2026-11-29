import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  GlobalAfterChangeHook,
} from 'payload'

import type { Dispatcher } from '../../../core/index.js'
import { resolveExcludeFields } from '../exclude-fields.js'
import { isLocaleRestoreReq } from '../publish-all/restore-guard.js'
import type { PayloadCacheInvalidationOptions } from '../revalidation-custom.js'
import {
  normalizeCollectionRevalidation,
  normalizeGlobalRevalidation,
} from '../revalidation-custom.js'
import { dispatchRevalidationChanges, isRevalidationOrderOnly } from './deferred.js'
import { docsContentEqual } from './doc-content.js'
import { getOperation, isDraftSave, listLocales } from './helpers.js'
import {
  logRevalidateDispatch,
  revalidationLog,
  revalidationLogError,
  revalidationSubject,
} from './log.js'
import { resolveOrderableNeighborChanges } from './orderable-neighbors.js'
import {
  clearPublicBefore,
  isPublicSnapshot,
  type PublicSnapshot,
  projectPayloadSnapshot,
  readPublicSnapshot,
  readPublishedRepresentation,
  takePublicBefore,
} from './public-snapshots.js'
import type { RevalidateArgs, RevalidationChange } from './types.js'

export type RevalidationHookOptions = {
  source: string
  dataschema?: string
  pluginExcludeFields?: readonly string[]
  pluginCollectionExcludeFields?: Readonly<Record<string, readonly string[]>>
  pluginGlobalExcludeFields?: Readonly<Record<string, readonly string[]>>
  collections?: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>
  globals?: Readonly<Record<string, true | PayloadCacheInvalidationOptions>>
}

const optionsFor = (args: RevalidateArgs, options: RevalidationHookOptions) => {
  const collection = 'collection' in args
  const slug = collection ? args.collection.slug : args.global.slug
  const raw = (collection ? options.collections : options.globals)?.[slug] ?? true
  return collection ? normalizeCollectionRevalidation(raw) : normalizeGlobalRevalidation(raw)
}

const resourceType = (args: RevalidateArgs): 'collection' | 'global' =>
  'collection' in args ? 'collection' : 'global'

const resourceSlug = (args: RevalidateArgs): string =>
  'collection' in args ? args.collection.slug : args.global.slug

const resourceId = (args: RevalidateArgs): string | number | undefined =>
  'collection' in args ? ('id' in args ? args.id : args.doc?.id) : undefined

const addRepresentationFields = (
  snapshot: PublicSnapshot,
  args: RevalidateArgs,
  locale: string,
): PublicSnapshot => {
  const output = { ...snapshot }
  if (!('collection' in args)) output.id = resourceSlug(args)
  if (args.req.payload.config.localization) output.locale = locale
  return output
}

const project = (
  data: PublicSnapshot,
  args: RevalidateArgs,
  locale: string,
  operation: RevalidationChange['operation'],
  options: PayloadCacheInvalidationOptions,
): PublicSnapshot => {
  return projectPayloadSnapshot(
    data,
    locale,
    operation,
    `${resourceType(args)}.${resourceSlug(args)}`,
    Boolean(args.req.payload.config.localization),
    options.projection,
  )
}

const previousSnapshot = (
  args: RevalidateArgs,
  locale: string,
): PublicSnapshot | null | undefined =>
  takePublicBefore(args.req, resourceType(args), resourceSlug(args), resourceId(args), locale)

const compareOptions = (args: RevalidateArgs, options: RevalidationHookOptions) => {
  const meta = optionsFor(args, options)
  return resolveExcludeFields({
    schemaCustom: 'collection' in args ? args.collection.custom : args.global.custom,
    pluginExcludeFields:
      meta.excludeFields !== undefined ? meta.excludeFields : options.pluginExcludeFields,
  })
}

const run = async (
  args: RevalidateArgs,
  dispatcher: Dispatcher,
  hookOptions: RevalidationHookOptions,
): Promise<void> => {
  const { req } = args
  const logger = req.payload.logger
  const operation = getOperation(args)
  if (isLocaleRestoreReq(req) || isDraftSave(req)) return

  const effective = optionsFor(args, hookOptions)
  if (!effective.enabled) return
  const type = resourceType(args)
  const slug = resourceSlug(args)
  const locales = listLocales(req)
  const excludeFields = compareOptions(args, hookOptions)
  const changes: RevalidationChange[] = []
  const seen = new Set<string>()

  for (const locale of locales) {
    const beforeValue = operation === 'create' ? null : previousSnapshot(args, locale)
    if (operation !== 'create' && beforeValue === undefined) {
      throw new Error(`Public previous state unavailable for ${type}.${slug} (${locale})`)
    }
    const before = beforeValue ? addRepresentationFields(beforeValue, args, locale) : null
    const afterRead = operation === 'delete' ? null : await readPublicSnapshot(args, locale)
    const afterValue = afterRead && isPublicSnapshot(args, afterRead, locale) ? afterRead : null
    const after = afterValue ? addRepresentationFields(afterValue, args, locale) : null

    if (before === null && after === null) continue
    if (before && after && docsContentEqual(before, after, { excludeFields })) continue
    if (
      effective.filter &&
      !effective.filter({ before, after, locale, operation, resource: `${type}.${slug}` })
    ) {
      continue
    }

    const identity = String((after ?? before)?.id ?? slug)
    const key = `${locale}\u0000${identity}`
    if (seen.has(key)) continue
    seen.add(key)
    const projectedBefore = before ? project(before, args, locale, operation, effective) : null
    const projectedAfter = after ? project(after, args, locale, operation, effective) : null
    const previousOrderKey = before?.[effective.orderField ?? '_order']
    changes.push({
      type,
      slug,
      operation,
      locale,
      doc: (after ?? before ?? {}) as Record<string, unknown>,
      before: projectedBefore,
      after: projectedAfter,
      ...(typeof previousOrderKey === 'string'
        ? {
            previousOrder: {
              key: previousOrderKey,
              visible: before !== null,
              orderOnly: isRevalidationOrderOnly(req),
            },
          }
        : {}),
    })
  }

  if (!changes.length) {
    revalidationLog.skip(logger, revalidationSubject(args), 'unchanged public state')
    return
  }

  if ('collection' in args && (args.collection.orderable || effective.orderField)) {
    const neighbors = await resolveOrderableNeighborChanges({
      req,
      collectionSlug: slug,
      changes,
      orderField: effective.orderField ?? '_order',
      draftsEnabled: Boolean(
        args.collection.versions &&
          typeof args.collection.versions === 'object' &&
          args.collection.versions.drafts,
      ),
      toChange: (neighbor, locale) => ({
        type: 'collection',
        slug,
        operation: 'update',
        locale,
        doc: neighbor,
      }),
    })
    for (const neighbor of neighbors) {
      const parent = changes.find((change) => change.locale === neighbor.locale)
      const id = neighbor.doc.id
      if (!parent || (typeof id !== 'string' && typeof id !== 'number')) continue
      const publicNeighbor = await readPublishedRepresentation(req, slug, id, neighbor.locale)
      if (!publicNeighbor) continue
      const snapshot = addRepresentationFields(publicNeighbor, args, neighbor.locale)
      const data = project(snapshot, args, neighbor.locale, 'update', effective)
      parent.affected = [...(parent.affected ?? []), { type: `payload.collection.${slug}`, data }]
    }
  }

  logRevalidateDispatch(
    logger,
    revalidationSubject(args),
    changes.map((change) => change.locale),
  )
  await dispatchRevalidationChanges({
    req,
    changes,
    source: hookOptions.source,
    ...(hookOptions.dataschema === undefined ? {} : { dataschema: hookOptions.dataschema }),
    logger,
    dispatcher,
  })
  clearPublicBefore(req, type, slug, resourceId(args), locales)
}

export const runRevalidationHookFailOpen = async (
  args: RevalidateArgs,
  dispatcher: Dispatcher,
  options: RevalidationHookOptions,
): Promise<void> => {
  try {
    await run(args, dispatcher, options)
  } catch (error) {
    revalidationLogError(
      args.req.payload.logger,
      error instanceof Error ? error.message : String(error),
      'build',
    )
  } finally {
    clearPublicBefore(
      args.req,
      resourceType(args),
      resourceSlug(args),
      resourceId(args),
      listLocales(args.req),
    )
  }
}

export const createCollectionRevalidateAfterChange =
  (dispatcher: Dispatcher, options: RevalidationHookOptions): CollectionAfterChangeHook =>
  async (args) => {
    await runRevalidationHookFailOpen(args, dispatcher, options)
    return args.doc
  }

export const createCollectionRevalidateAfterDelete =
  (dispatcher: Dispatcher, options: RevalidationHookOptions): CollectionAfterDeleteHook =>
  async (args) => {
    await runRevalidationHookFailOpen(args as RevalidateArgs, dispatcher, options)
  }

export const createGlobalRevalidateAfterChange =
  (dispatcher: Dispatcher, options: RevalidationHookOptions): GlobalAfterChangeHook =>
  async (args) => {
    await runRevalidationHookFailOpen(
      { ...args, operation: 'update' } as RevalidateArgs,
      dispatcher,
      options,
    )
    return args.doc
  }
