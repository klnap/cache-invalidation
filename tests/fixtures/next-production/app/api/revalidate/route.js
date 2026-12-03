import { cache } from '../../../lib/cache.js'
import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'

const secret = `whsec_${Buffer.from('smoke-secret').toString('base64')}`

const handler = createCacheInvalidationHandler({
  config: cache.config,
  secret,
  maxBodyBytes: 1024,
})

export const POST = async (request) => {
  const cpu = process.cpuUsage()
  const response = await handler(request)
  const used = process.cpuUsage(cpu)
  const headers = new Headers(response.headers)
  headers.set('x-fixture-handler-cpu-us', String(used.user + used.system))
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}
