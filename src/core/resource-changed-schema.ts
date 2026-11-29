import type { StandardSchemaV1 } from '@standard-schema/spec'
import * as v from 'valibot'

export const resourceChangeV1DataSchemaUri = 'urn:klnap:revalidation:resource-change:v1' as const

export type ResourceChangeV1<T = Record<string, unknown>> = {
  operation: string
  before: T | null
  after: T | null
  affected?: Array<{
    type: string
    data: Record<string, unknown>
  }>
}

const resourceSnapshotSchema = v.record(v.string(), v.unknown())

export const resourceChangeV1DataSchema = v.pipe(
  v.object({
    operation: v.pipe(v.string(), v.minLength(1)),
    before: v.nullable(resourceSnapshotSchema),
    after: v.nullable(resourceSnapshotSchema),
    affected: v.optional(
      v.array(
        v.object({
          type: v.pipe(v.string(), v.minLength(1)),
          data: v.record(v.string(), v.unknown()),
        }),
      ),
    ),
  }),
  v.check(
    (value) => value.before !== null || value.after !== null,
    'Resource Change V1 must include a before or after snapshot',
  ),
) satisfies StandardSchemaV1<unknown, ResourceChangeV1>

export type ResourceChangeV1Data = v.InferOutput<typeof resourceChangeV1DataSchema>
