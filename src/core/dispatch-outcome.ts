import type {
  DispatchError,
  DispatchOutcome,
  DispatchSkippedReason,
  TargetDispatchResult,
} from './types.js'

export const createDispatchError = (code: string, message: string): DispatchError => ({
  code,
  message,
})

/** Merge per-target-chunk outcomes into one dispatcher result. */
export const aggregateDispatchOutcomes = (
  results: readonly TargetDispatchResult[],
  skippedReason: DispatchSkippedReason = 'no-matching-targets',
): DispatchOutcome => {
  const attempted = results.filter(({ status }) => status !== 'skipped')
  if (attempted.length === 0) {
    return { status: 'skipped', reason: skippedReason, results }
  }
  if (attempted.every(({ status }) => status === 'accepted')) {
    return { status: 'accepted', results }
  }
  if (attempted.some(({ status }) => status === 'accepted')) return { status: 'partial', results }
  if (attempted.some(({ status }) => status === 'unknown')) return { status: 'unknown', results }
  if (attempted.every(({ status }) => status === 'rejected')) return { status: 'rejected', results }
  return { status: 'failed', results }
}
