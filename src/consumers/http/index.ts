import type { StandardSchemaMap } from '../../core/standard-schema.js'
import { CacheConfigurationError } from '../../core/errors.js'
import { validateWebhookReceiverConfig, receiveWebhook } from './receiver.js'
import type { WebhookHandlerOptions, WebhookEvent } from './types.js'
import { webhookErrorResponse } from './receiver.js'

/** Create a framework-independent Standard Webhooks + CloudEvents HTTP endpoint. */
export const createWebhookHandler = <TSchemas extends StandardSchemaMap = Record<never, never>>(
  input: WebhookHandlerOptions<TSchemas>,
): ((request: Request) => Promise<Response>) => {
  if (typeof input.onEvents !== 'function') {
    throw new CacheConfigurationError('createWebhookHandler() requires an onEvents callback')
  }
  const config = validateWebhookReceiverConfig(input)
  const hasSchemas = Object.keys(config.schemas ?? {}).length > 0

  return async (request: Request): Promise<Response> => {
    const received = await receiveWebhook(request, config, hasSchemas ? 'ignore' : 'preserve')
    if (!received.ok) return received.response
    const { requestId, events, ignoredEventIds } = received.value
    try {
      if (events.length > 0) {
        await input.onEvents(events as readonly WebhookEvent<TSchemas>[])
      }
      return new Response(
        JSON.stringify({ requestId, accepted: events.length, ignored: ignoredEventIds.length }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Cache-Request-Id': requestId },
        },
      )
    } catch (error) {
      try {
        input.logger?.error?.(
          { requestId, error: error instanceof Error ? error.name : 'UnknownError' },
          'webhook.application.failed',
        )
      } catch {
        // Logging cannot change the callback outcome.
      }
      return webhookErrorResponse(500, requestId, 'Internal server error')
    }
  }
}

export type { WebhookHandlerOptions } from './types.js'
