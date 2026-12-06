import { CacheConfigurationError } from '../core/errors.js'
import type { StandardSchemaMap } from '../core/standard-schema.js'
import {
  errorStatus,
  receiveWebhook,
  validateWebhookReceiverConfig,
  webhookErrorResponse,
} from './receiver.js'
import type { WebhookEvent, WebhookHandlerOptions } from './types.js'

const json = (status: number, requestId: string, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
  })

/**
 * Framework-independent webhook endpoint. Authenticate with `{ secret }`, `{ secret, decode }`
 * or `{ adapter }`, then hand the validated CloudEvents to `onEvents` or to a consumer.
 */
export const createWebhookHandler = <TSchemas extends StandardSchemaMap = Record<never, never>>(
  input: WebhookHandlerOptions<TSchemas>,
): ((request: Request) => Promise<Response>) => {
  const hasCallback = typeof input.onEvents === 'function'
  const hasConsumer = input.consumer !== undefined
  if (hasCallback === hasConsumer) {
    throw new CacheConfigurationError(
      'createWebhookHandler() requires exactly one of onEvents or consumer',
    )
  }
  if (
    hasConsumer &&
    (typeof input.consumer?.consume !== 'function' || input.schemas || input.allowedSources)
  ) {
    throw new CacheConfigurationError(
      'A consumer owns its own schemas and allowedSources; configure them on the consumer',
    )
  }
  const config = validateWebhookReceiverConfig(input)
  const hasSchemas = Object.keys(config.schemas ?? {}).length > 0

  return async (request: Request): Promise<Response> => {
    const received = await receiveWebhook(
      request,
      config,
      hasConsumer ? 'none' : hasSchemas ? 'ignore' : 'preserve',
    )
    if (!received.ok) return received.response
    const { requestId, webhookId, events, ignoredEventIds } = received.value
    try {
      if (input.consumer) {
        const result = await input.consumer.consume(events, {
          context: { requestId, webhookId },
        })
        return json(result.status === 'failed' ? 500 : 200, requestId, {
          requestId,
          results: result.results,
        })
      }
      if (events.length > 0) {
        await input.onEvents!(events as readonly WebhookEvent<TSchemas>[])
      }
      return json(200, requestId, {
        requestId,
        accepted: events.length,
        ignored: ignoredEventIds.length,
      })
    } catch (error) {
      const status = hasConsumer ? errorStatus(error) : 500
      try {
        input.logger?.error?.(
          { requestId, status, error: error instanceof Error ? error.name : 'UnknownError' },
          hasConsumer ? 'webhook.consumer.failed' : 'webhook.application.failed',
        )
      } catch {
        // Logging cannot change the callback outcome.
      }
      return webhookErrorResponse(
        status,
        requestId,
        status >= 500 ? 'Internal server error' : 'Invalid request',
      )
    }
  }
}

export type { WebhookHandlerOptions } from './types.js'
