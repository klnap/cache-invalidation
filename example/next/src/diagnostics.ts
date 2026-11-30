import { AsyncLocalStorage } from 'node:async_hooks'

export type Diagnostic = {
  receivedAt: string
  event: { id?: string; type?: string; source?: string; operation?: string; resource?: unknown }
  resolved?: Array<{ tags: string[]; paths: string[] }>
  response: { status: number; body: unknown }
  logs: Array<{ at: string; level: string; message: string; entry: Record<string, unknown> }>
}

const key = '__cacheInvalidationPlaygroundDiagnostic'
type DiagnosticGlobal = typeof globalThis & { [key: string]: Diagnostic | undefined }
const host = globalThis as DiagnosticGlobal
const operationContext = new AsyncLocalStorage<Array<{ tags: string[]; paths: string[] }>>()

export const setDiagnostic = (value: Diagnostic) => {
  host[key] = value
}
export const getDiagnostic = () => host[key] ?? null
export const recordResolvedOperations = (operations: { tags: string[]; paths: string[] }) => {
  operationContext.getStore()?.push(operations)
}
export const withResolvedOperations = async <T>(run: () => Promise<T>) => {
  const resolved: Array<{ tags: string[]; paths: string[] }> = []
  const result = await operationContext.run(resolved, run)
  return { result, resolved }
}
