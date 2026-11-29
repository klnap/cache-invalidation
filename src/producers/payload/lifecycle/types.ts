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
  /** Safe, public snapshots. Undefined only for internal orderable helper records. */
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  affected?: Array<{ type: string; data: Record<string, unknown> }>
  /** Public route slug used to compare orderable neighbors. */
  routeSlug?: string
  /**
   * The same document in this locale before the save: its order key and whether it was published.
   * Present for updates where the previous version is known; enables an exact neighbour diff.
   */
  previousOrder?: {
    key: string
    /** Whether the locale was published before. Undefined when the previous version was not found. */
    visible?: boolean
    routeSlug?: string
    /** The write changed only `_order`: publication and content are unchanged. */
    orderOnly?: boolean
  }
}

export type RevalidateArgs =
  | Parameters<CollectionAfterChangeHook>[0]
  | Parameters<CollectionAfterDeleteHook>[0]
  | Parameters<GlobalAfterChangeHook>[0]
