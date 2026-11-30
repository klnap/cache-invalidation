import { cacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '@/cache'
import { setDiagnostic, withResolvedOperations } from '@/diagnostics'

const logs: Array<{ at: string; level: string; message: string; entry: Record<string, unknown> }> =
  []
const record = (level: string) => (entry: Record<string, unknown>, message: string) => {
  logs.push({ at: new Date().toISOString(), level, message, entry })
  if (logs.length > 30) logs.shift()
  console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info'](
    `[cache-invalidation] ${message}`,
    entry,
  )
}

const handler = cacheInvalidationHandler({
  config: cache,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cache-invalidation-playground.local/payload'],
  logger: {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  },
})

export async function POST(request: Request) {
  const eventBody = (await request
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null
  const { result: response, resolved } = await withResolvedOperations(() => handler(request))
  const body = await response
    .clone()
    .json()
    .catch(() => null)
  const event = (Array.isArray(eventBody) ? eventBody[0] : eventBody) as Record<
    string,
    unknown
  > | null
  const data = event?.data as Record<string, unknown> | undefined
  const resource = data
    ? { before: data.before, after: data.after, affected: data.affected }
    : undefined
  setDiagnostic({
    receivedAt: new Date().toISOString(),
    event: {
      id: event?.id as string | undefined,
      type: event?.type as string | undefined,
      source: event?.source as string | undefined,
      operation: data?.operation as string | undefined,
      resource,
    },
    resolved,
    response: { status: response.status, body },
    logs: [...logs],
  })
  return response
}
