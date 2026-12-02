import type { CloudEvent } from './cloudevents.js'

export type DispatchError = {
  code: string
  message: string
}

export type DeliveryStatus = 'accepted' | 'rejected' | 'failed' | 'unknown'
export type DispatchSkippedReason =
  | 'empty-events'
  | 'empty-target-selection'
  | 'no-matching-targets'

export type EventReference = { source: string; id: string }

export type TargetDispatchResult = {
  target: string
  deliveryId?: string
  eventIds?: readonly EventReference[]
  attemptOutcomes?: readonly DeliveryStatus[]
  skippedReason?: 'no-matching-events'
  status: DeliveryStatus | 'skipped'
  attempts: number
  error?: DispatchError
}

export type DispatchOutcome =
  | {
      status: 'accepted' | 'partial' | 'rejected' | 'failed' | 'unknown'
      results: readonly TargetDispatchResult[]
      error?: DispatchError
      event?: EventReference
    }
  | {
      status: 'skipped'
      reason: DispatchSkippedReason
      results: readonly TargetDispatchResult[]
    }

export type DispatchInput = {
  events: readonly CloudEvent[]
}

export type Dispatcher = {
  dispatch(input: DispatchInput): Promise<DispatchOutcome>
}

export type Logger = {
  debug?: (entry: Record<string, unknown>, message: string) => void
  info?: (entry: Record<string, unknown>, message: string) => void
  warn?: (entry: Record<string, unknown>, message: string) => void
  error?: (entry: Record<string, unknown>, message: string) => void
}
