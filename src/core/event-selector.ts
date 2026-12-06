import type { CloudEvent } from './cloudevents.js'

type Selectable<T extends string> = T | readonly T[]

/** Filters CloudEvents by protocol attributes without interpreting domain data. */
export type EventSelector = {
  source?: Selectable<string>
  type?: Selectable<string>
}

const includes = <T extends string>(expected: Selectable<T>, actual: unknown): boolean =>
  typeof expected === 'string'
    ? expected === actual
    : expected.some((candidate) => candidate === actual)

export const matchesEventSelector = (event: CloudEvent, selector: EventSelector): boolean =>
  (selector.source === undefined || includes(selector.source, event.source)) &&
  (selector.type === undefined || includes(selector.type, event.type))

/**
 * Selector, or a synchronous side-effect-free predicate owned by the application. The predicate
 * receives a private copy of the event, so mutating it cannot affect other targets.
 */
export type EventFilter = EventSelector | ((event: Readonly<CloudEvent>) => boolean)
