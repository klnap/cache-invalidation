import { cache } from '@/cache'
import { setDiagnostic } from '@/diagnostics'
import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'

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

const handler = createCacheInvalidationHandler({
  config: cache.config,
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
  let response: Response
  try {
    response = await handler(request)
  } catch {
    response = new Response('Internal server error', { status: 500 })
  }

  if (process.env.NODE_ENV === 'development') {
    let responseBody: unknown
    try {
      responseBody = await response.clone().json()
    } catch {
      responseBody = undefined
    }
    setDiagnostic({
      receivedAt: new Date().toISOString(),
      response: { status: response.status, body: responseBody },
      logs: [...logs],
    })
  }

  return response
}
