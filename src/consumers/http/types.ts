import type { StandardSchemaMap, StandardSchemaOutput } from '../../core/standard-schema.js'
import type { CloudEvent } from '../../core/cloudevents.js'
import type { Logger } from '../../core/types.js'

export type WebhookEvent<TSchemas extends StandardSchemaMap> = keyof TSchemas extends never
  ? CloudEvent<unknown>
  : {
      [TType in keyof TSchemas & string]: CloudEvent<StandardSchemaOutput<TSchemas[TType]>> & {
        type: TType
      }
    }[keyof TSchemas & string]

export type WebhookHandlerOptions<TSchemas extends StandardSchemaMap = Record<never, never>> = {
  secret: string
  allowedSources?: readonly string[]
  schemas?: TSchemas
  maxBodyBytes?: number
  bodyTimeoutMs?: number
  maxEvents?: number
  logger?: Logger
  onEvents: (events: readonly WebhookEvent<TSchemas>[]) => void | Promise<void>
}
