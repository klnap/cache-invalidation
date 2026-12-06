import type { DispatchOutcome } from '../../core/types.js'

/** An error whose message is authored by this package and contains no document data. */
export class PluginDiagnosticError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginDiagnosticError'
  }
}

const SAFE_NAME = /^[A-Z][A-Za-z0-9]{0,40}$/
const SAFE_CODE = /^[A-Z0-9_.:-]{1,32}$/

/**
 * Describe a failure for logs without its message. Messages from Payload, database drivers and
 * application hooks can echo document values, SQL parameters or connection strings, so only the
 * error class and a short machine code are kept.
 */
export const describeError = (error: unknown): string => {
  if (error instanceof PluginDiagnosticError) return error.message
  const rawName = error instanceof Error ? error.name : typeof error
  const name = SAFE_NAME.test(rawName) ? rawName : 'Error'
  const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined
  return typeof code === 'string' && SAFE_CODE.test(code) ? `${name} (${code})` : name
}

/** Dispatcher error codes only; a custom dispatcher's free-form messages are not logged. */
export const describeOutcomeErrors = (results: DispatchOutcome['results']): string => {
  const codes = results.flatMap((result) =>
    result.error && SAFE_CODE.test(result.error.code) ? [result.error.code] : [],
  )
  return codes.length ? ` · ${[...new Set(codes)].join(', ')}` : ''
}
