const MAX_DEPTH = 64
const encoder = new TextEncoder()

export type JsonCopyOptions = {
  /** Accept a `Uint8Array` as the root value (CloudEvents binary `data`). */
  allowBytes?: boolean
  /** Upper bound on the measured size; see {@link copyJsonValue}. */
  maxBytes?: number
  /** Shared counter so several values draw from one budget. */
  counter?: { used: number }
}

const isPlainRecord = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Validate untrusted plain data and return a fresh copy.
 *
 * Only own enumerable data properties are read, so accessors and inherited behavior never run.
 * Size is the UTF-8 length of every key and string, 8 per number, 1 per boolean or null, and the
 * byte length of a root `Uint8Array`. It is checked while copying, so oversized input is rejected
 * before the whole value is allocated.
 */
export const copyJsonValue = (value: unknown, options: JsonCopyOptions = {}): unknown => {
  const limit = options.maxBytes ?? Number.POSITIVE_INFINITY
  const counter = options.counter ?? { used: 0 }
  const spend = (amount: number): void => {
    counter.used += amount
    if (counter.used > limit) throw new RangeError('Event data exceeds the normalized size limit')
  }
  const ancestors = new WeakSet<object>()

  const visit = (input: unknown, depth: number, root: boolean): unknown => {
    if (input === null || typeof input === 'boolean') {
      spend(1)
      return input
    }
    if (typeof input === 'string') {
      spend(encoder.encode(input).byteLength)
      return input
    }
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new TypeError('Event data must contain only JSON values')
      spend(8)
      return input
    }
    if (typeof input !== 'object') throw new TypeError('Event data must contain only JSON values')
    if (root && options.allowBytes && input instanceof Uint8Array) {
      spend(input.byteLength)
      return Uint8Array.from(input)
    }
    if (depth > MAX_DEPTH) throw new TypeError('Event data is nested too deeply')
    if (ancestors.has(input)) throw new TypeError('Event data must not be cyclic')
    ancestors.add(input)
    try {
      if (Array.isArray(input)) {
        if (Object.getPrototypeOf(input) !== Array.prototype) {
          throw new TypeError('Event data arrays must be ordinary arrays')
        }
        const keys = Reflect.ownKeys(input)
        if (keys.some((key) => key !== 'length' && typeof key !== 'string')) {
          throw new TypeError('Event data must not contain symbol properties')
        }
        if (keys.length !== input.length + 1) {
          throw new TypeError('Event data arrays must not have custom properties')
        }
        const copy: unknown[] = []
        for (let index = 0; index < input.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(input, String(index))
          if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
            throw new TypeError('Event data arrays must not be sparse or contain accessors')
          }
          copy.push(visit(descriptor.value, depth + 1, false))
        }
        return copy
      }
      if (!isPlainRecord(input)) {
        throw new TypeError('Event data objects must be plain JSON objects')
      }
      const copy: Record<string, unknown> = {}
      for (const key of Reflect.ownKeys(input)) {
        if (typeof key !== 'string') throw new TypeError('Event data must not contain symbol keys')
        const descriptor = Object.getOwnPropertyDescriptor(input, key)
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
          throw new TypeError('Event data objects must contain enumerable data properties')
        }
        spend(encoder.encode(key).byteLength)
        Object.defineProperty(copy, key, {
          value: visit(descriptor.value, depth + 1, false),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return copy
    } finally {
      ancestors.delete(input)
    }
  }

  return visit(value, 0, true)
}

export const assertJsonValue = (value: unknown): void => {
  copyJsonValue(value)
}

/** UTF-8 byte length without allocating, matching `TextEncoder` for well-formed strings. */
export const utf8Length = (value: string): number => {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

/**
 * Measure data that is already known to be plain JSON (it came from `JSON.parse`) with the same
 * rules as {@link copyJsonValue}, without copying it. Throws `RangeError` over the limit.
 */
export const measureJsonValue = (
  value: unknown,
  counter: { used: number },
  limit: number,
  depth = 0,
): void => {
  if (depth > MAX_DEPTH) throw new TypeError('Event data is nested too deeply')
  let cost = 8
  if (value === null || typeof value === 'boolean') cost = 1
  else if (typeof value === 'string') cost = utf8Length(value)
  else if (value instanceof Uint8Array) cost = value.byteLength
  else if (typeof value === 'object') {
    cost = 0
    if (Array.isArray(value)) {
      for (const item of value) measureJsonValue(item, counter, limit, depth + 1)
    } else {
      for (const key of Object.keys(value)) {
        counter.used += utf8Length(key)
        if (counter.used > limit)
          throw new RangeError('Event data exceeds the normalized size limit')
        measureJsonValue(Reflect.get(value, key), counter, limit, depth + 1)
      }
    }
  }
  counter.used += cost
  if (counter.used > limit) throw new RangeError('Event data exceeds the normalized size limit')
}
