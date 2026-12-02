export type Diagnostic = {
  receivedAt: string
  response: { status: number; body: unknown }
  logs: Array<{ at: string; level: string; message: string; entry: Record<string, unknown> }>
}

const key = '__cacheInvalidationPlaygroundDiagnostic'
type DiagnosticGlobal = typeof globalThis & { [key: string]: Diagnostic | undefined }
const host = globalThis as DiagnosticGlobal

export const setDiagnostic = (value: Diagnostic) => {
  host[key] = value
}
export const getDiagnostic = () => host[key] ?? null
