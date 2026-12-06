import type { CloudEvent } from '../core/cloudevents.js'
import type { Logger } from '../core/types.js'
import type { ExecutorMap, Operation, OperationResult } from './types.js'

export type OperationBudget = { limit: number; used: number }

export const spendOperation = (
  budget: OperationBudget,
  onExceeded: (limit: number) => Error,
): void => {
  if (budget.used >= budget.limit) throw onExceeded(budget.limit)
  budget.used += 1
}

export const logErrorSafely = (
  logger: Logger | undefined,
  context: Record<string, unknown>,
  message: string,
): void => {
  try {
    logger?.error?.(context, message)
  } catch {
    // Observability callbacks must not interrupt invalidation or failure reporting.
  }
}

type RunInput = {
  event: CloudEvent
  data: unknown
  operations: readonly Operation[]
  execute: ExecutorMap | undefined
  timeoutMs: number
  signal?: AbortSignal
  logger?: Logger
  context?: Readonly<Record<string, unknown>>
}

/**
 * Run one event's application-owned operations in order. A failure skips the remaining
 * operations of that event and is reported; effects already applied are not rolled back.
 */
export const runOperations = async (
  input: RunInput,
): Promise<{ succeeded: boolean; results: OperationResult[] }> => {
  const results: OperationResult[] = []
  const { event, operations } = input
  for (const [index, operation] of operations.entries()) {
    const executor = input.execute?.[operation.layer]
    const controller = new AbortController()
    const abortFromParent = () => controller.abort()
    input.signal?.addEventListener('abort', abortFromParent, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      if (input.signal?.aborted) throw new Error('Cache execution cancelled')
      await Promise.race([
        executor!({
          event,
          data: input.data,
          value: operation.value,
          signal: controller.signal,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            reject(new Error('Custom cache execution timed out'))
            controller.abort()
          }, input.timeoutMs)
        }),
      ])
      results.push({ layer: operation.layer, operation: event.id, status: 'success' })
    } catch (error) {
      const cancelled = !timedOut && input.signal?.aborted === true
      results.push({
        layer: operation.layer,
        operation: event.id,
        status: 'failed',
        error: {
          code: timedOut
            ? 'CUSTOM_EXECUTION_TIMEOUT'
            : cancelled
              ? 'CUSTOM_EXECUTION_CANCELLED'
              : 'CUSTOM_EXECUTION_FAILED',
          message: timedOut
            ? 'Custom cache execution timed out'
            : cancelled
              ? 'Custom cache execution cancelled'
              : 'Custom cache execution failed',
        },
      })
      for (const skipped of operations.slice(index + 1)) {
        results.push({
          layer: skipped.layer,
          operation: event.id,
          status: 'skipped',
          error: { code: 'DEPENDENCY_FAILED', message: 'A preceding custom operation failed' },
        })
      }
      logErrorSafely(
        input.logger,
        {
          ...input.context,
          eventId: event.id,
          error: error instanceof Error ? error.name : 'UnknownError',
        },
        'cache.layer.failed',
      )
      return { succeeded: false, results }
    } finally {
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', abortFromParent)
    }
  }
  return { succeeded: true, results }
}
