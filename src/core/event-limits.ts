/**
 * Shared default for the number of CloudEvents in one batch. The HTTP dispatcher splits larger
 * deliveries into batches, and the consumer rejects oversized batches with HTTP 413. A host that
 * lowers its consumer limit must also lower the dispatcher limit, or batches will be rejected.
 */
export const DEFAULT_MAX_EVENTS = 100

/** Hard upper bound for events in one batch. Configuration above it is rejected at startup. */
export const MAX_EVENTS_CEILING = 1000

/** Request body size the consumer reads by default. */
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024

/** Hardest upper bound for the request body size. Configuration above it is rejected at startup. */
export const MAX_BODY_BYTES_CEILING = 16 * 1024 * 1024

/** Returns `value` when it is an integer from 1 to `ceiling`; otherwise throws a configuration error. */
export const assertLimit = (name: string, value: number, ceiling: number): number => {
  if (!Number.isInteger(value) || value < 1 || value > ceiling) {
    throw new RangeError(`${name} must be an integer from 1 to ${ceiling}; got ${value}`)
  }
  return value
}
