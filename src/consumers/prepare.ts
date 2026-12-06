import type { CloudEvent } from '../core/cloudevents.js'
import { CacheConfigurationError } from '../core/errors.js'
import {
  assertLimit,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_EVENTS,
  MAX_BODY_BYTES_CEILING,
  MAX_EVENTS_CEILING,
} from '../core/event-limits.js'
import {
  isNormalizedWithin,
  isPlain,
  measureEvents,
  normalizeEvents,
  prepareEvents,
  type PreparedEvents,
} from '../core/prepare-events.js'
import type { StandardSchemaMap } from '../core/standard-schema.js'
import { isAbsoluteUri } from '../core/uri.js'
import type { CacheConsumerLimits } from './types.js'

export type ResolvedConsumerLimits = {
  allowedSources: readonly string[] | undefined
  maxEvents: number
  maxOperations: number
  maxNormalizedBytes: number
  executionTimeoutMs: number
}

export const resolveConsumerLimits = (config: CacheConsumerLimits): ResolvedConsumerLimits => {
  if (config.allowedSources?.some((source) => !isAbsoluteUri(source))) {
    throw new CacheConfigurationError('allowedSources must contain absolute URIs')
  }
  return {
    allowedSources:
      config.allowedSources === undefined ? undefined : Object.freeze([...config.allowedSources]),
    maxEvents: assertLimit('maxEvents', config.maxEvents ?? DEFAULT_MAX_EVENTS, MAX_EVENTS_CEILING),
    maxOperations: assertLimit('maxOperations', config.maxOperations ?? 1000, 10_000),
    maxNormalizedBytes: assertLimit(
      'maxNormalizedBytes',
      config.maxNormalizedBytes ?? DEFAULT_MAX_BODY_BYTES,
      MAX_BODY_BYTES_CEILING,
    ),
    executionTimeoutMs: assertLimit(
      'executionTimeoutMs',
      config.executionTimeoutMs ?? 15_000,
      60_000,
    ),
  }
}

/**
 * Entry point shared by direct consumption and HTTP composition. Batches that already passed
 * envelope validation are not copied again; everything else is normalized first, so direct
 * consumption cannot bypass the contract an HTTP delivery must meet.
 */
export const prepareBatch = async (
  events: readonly CloudEvent[],
  limits: ResolvedConsumerLimits,
  schemas: StandardSchemaMap,
  unknownSchemaBehavior: 'preserve' | 'ignore',
): Promise<PreparedEvents> => {
  let normalized: readonly CloudEvent[] = events
  if (isNormalizedWithin(events, limits)) {
    // Already validated under limits at least as strict as these.
  } else if (isPlain(events)) {
    measureEvents(events, limits)
  } else {
    normalized = normalizeEvents(events, limits)
  }
  return prepareEvents(
    normalized,
    { allowedSources: limits.allowedSources, schemas },
    unknownSchemaBehavior,
  )
}
