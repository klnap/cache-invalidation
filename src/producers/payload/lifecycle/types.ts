import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  GlobalAfterChangeHook,
} from 'payload'

export type RevalidationChange = {
  /** Internal marker for the triggering resource, not a serialized field. */
  root?: boolean
  type: 'collection' | 'global'
  slug: string
  operation: 'create' | 'update' | 'delete'
  locale: string
  doc: Record<string, unknown>
  /** Safe, public snapshots. */
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  affected?: Array<{ type: string; data: Record<string, unknown> }>
}

export type RevalidateArgs =
  | Parameters<CollectionAfterChangeHook>[0]
  | Parameters<CollectionAfterDeleteHook>[0]
  | Parameters<GlobalAfterChangeHook>[0]
