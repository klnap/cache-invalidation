import type { StandardSchemaV1 } from '@standard-schema/spec'

export type ResourceChangeV1<T = Record<string, unknown>> = {
  operation: string
  before: T | null
  after: T | null
  affected?: Array<{
    type: string
    data: Record<string, unknown>
  }>
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const copyRecord = (value: Record<string, unknown>): Record<string, unknown> => {
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key !== '__proto__' && key !== 'prototype' && key !== 'constructor') copy[key] = entry
  }
  return copy
}

const issue = (message: string): StandardSchemaV1.FailureResult => ({
  issues: [{ message }],
})

const validateResourceChange = (value: unknown): StandardSchemaV1.Result<ResourceChangeV1> => {
  if (!isRecord(value)) return issue('Expected a Resource Change V1 object')
  if (
    !Object.hasOwn(value, 'operation') ||
    !Object.hasOwn(value, 'before') ||
    !Object.hasOwn(value, 'after')
  ) {
    return issue('Expected operation, before, and after fields')
  }

  const { operation, before, after } = value
  if (typeof operation !== 'string' || operation.length === 0) {
    return issue('Expected a non-empty operation')
  }
  if (before !== null && !isRecord(before)) return issue('Expected before to be an object or null')
  if (after !== null && !isRecord(after)) return issue('Expected after to be an object or null')
  if (before === null && after === null) {
    return issue('Resource Change V1 must include a before or after snapshot')
  }

  let affectedOutput: ResourceChangeV1['affected']
  const affected = Object.hasOwn(value, 'affected') ? value.affected : undefined
  if (affected !== undefined) {
    if (!Array.isArray(affected)) return issue('Expected affected to be an array')
    affectedOutput = []
    for (const resource of affected) {
      if (!isRecord(resource)) return issue('Expected each affected resource to be an object')
      if (!Object.hasOwn(resource, 'type') || !Object.hasOwn(resource, 'data')) {
        return issue('Expected each affected resource to have own type and data fields')
      }
      const { type, data } = resource
      if (typeof type !== 'string' || type.length === 0) {
        return issue('Expected each affected resource to have a non-empty type')
      }
      if (!isRecord(data)) {
        return issue('Expected each affected resource to have object data')
      }
      affectedOutput.push({ type, data: copyRecord(data) })
    }
  }

  return {
    value: {
      operation,
      before: before === null ? null : copyRecord(before),
      after: after === null ? null : copyRecord(after),
      ...(affectedOutput === undefined ? {} : { affected: affectedOutput }),
    },
  }
}

/** Local Standard Schema validator for the optional Resource Change V1 contract. */
export const resourceChangeV1DataSchema: StandardSchemaV1<unknown, ResourceChangeV1> = {
  '~standard': {
    version: 1,
    vendor: 'cache-invalidation',
    validate: validateResourceChange,
  },
}

export type ResourceChangeV1Data = ResourceChangeV1
