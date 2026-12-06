import type { CacheConsumer } from '../consumers/types.js'
import type { CloudEvent } from '../core/cloudevents.js'
import type { StandardSchemaMap, StandardSchemaOutput } from '../core/standard-schema.js'
import type { Logger } from '../core/types.js'

export type WebhookEvent<TSchemas extends StandardSchemaMap> = keyof TSchemas extends never
  ? CloudEvent<unknown>
  : {
      [TType in keyof TSchemas & string]: CloudEvent<StandardSchemaOutput<TSchemas[TType]>> & {
        type: TType
      }
    }[keyof TSchemas & string]

/**
 * Original, bounded request data handed to application-owned code. The body is the exact byte
 * sequence received; verify signatures against it, never against re-serialized JSON.
 * `url` is the URL the runtime reports for the request. Behind a proxy or rewrite it may differ
 * from the URL the sender signed; the library does not trust forwarding headers to fix that.
 */
export type WebhookAdapterContext = {
  readonly method: 'POST'
  readonly url: string
  readonly headers: Headers
  readonly rawBody: Uint8Array
  /** Aborted when `adapterTimeoutMs` elapses. Cooperative: sync code cannot be interrupted. */
  readonly signal: AbortSignal
}

/** Decoder input: the context plus the Standard Webhooks delivery id the library verified. */
export type WebhookDecoderContext = WebhookAdapterContext & {
  readonly deliveryId: string
}

export type WebhookAdapterResult =
  | {
      ok: true
      /** An empty array is an authenticated delivery that needs no invalidation. */
      events: readonly CloudEvent[]
      /** Correlation only; it never replaces `CloudEvent.id`. */
      deliveryId?: string
    }
  | {
      ok: false
      reason: 'unauthorized' | 'forbidden' | 'invalid-event' | 'unsupported-media-type'
    }

export type WebhookDecoderResult =
  | { ok: true; events: readonly CloudEvent[] }
  | { ok: false; reason: 'forbidden' | 'invalid-event' | 'unsupported-media-type' }

/**
 * Application-owned authentication and normalization. Trusted code: the library validates what
 * it returns but cannot prove the request was authenticated correctly.
 */
export type WebhookAdapter = (
  context: WebhookAdapterContext,
) => WebhookAdapterResult | Promise<WebhookAdapterResult>

/** Converts an already authenticated Standard Webhooks payload into CloudEvents. */
export type WebhookDecoder = (
  context: WebhookDecoderContext,
) => WebhookDecoderResult | Promise<WebhookDecoderResult>

/** Exactly one authentication mode: `{ secret }`, `{ secret, decode }` or `{ adapter }`. */
export type WebhookIngressOptions =
  | { secret: string; decode?: WebhookDecoder; adapter?: never }
  | { adapter: WebhookAdapter; secret?: never; decode?: never }

export type WebhookIngressLimits = {
  maxBodyBytes?: number
  bodyTimeoutMs?: number
  maxEvents?: number
  /** Size of adapter/decoder output; see the README for how it is measured. */
  maxNormalizedBytes?: number
  adapterTimeoutMs?: number
  logger?: Logger
}

type CallbackSink<TSchemas extends StandardSchemaMap> = {
  allowedSources?: readonly string[]
  schemas?: TSchemas
  onEvents: (events: readonly WebhookEvent<TSchemas>[]) => void | Promise<void>
  consumer?: never
}

/** With a consumer, the consumer owns source policy, schemas and operation limits. */
type ConsumerSink = {
  consumer: CacheConsumer
  onEvents?: never
  allowedSources?: never
  schemas?: never
}

export type WebhookHandlerOptions<TSchemas extends StandardSchemaMap = Record<never, never>> =
  WebhookIngressOptions & WebhookIngressLimits & (CallbackSink<TSchemas> | ConsumerSink)
