const MAX_DEPTH = 64

// Intrinsic typed-array accessors: they read internal slots, so a subclass or instance that
// overrides `byteLength`, `buffer`, `length` or the iterator cannot misreport or inject bytes.
const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object
const intrinsic = (key: string | symbol): ((this: unknown) => unknown) =>
  Object.getOwnPropertyDescriptor(typedArray, key)!.get as (this: unknown) => unknown
const typedArrayTag = intrinsic(Symbol.toStringTag)
const typedArrayBuffer = intrinsic('buffer')
const typedArrayOffset = intrinsic('byteOffset')
const typedArrayBytes = intrinsic('byteLength')

/** True only for a real `Uint8Array` or `Buffer`; other typed arrays and look-alikes are not bytes. */
const isUint8Array = (value: object): boolean => typedArrayTag.call(value) === 'Uint8Array'

/** Copy the real bytes of a `Uint8Array` after `spend` has charged their intrinsic length. */
const copyBytes = (input: object, spend: (amount: number) => void): Uint8Array => {
  const length = typedArrayBytes.call(input) as number
  spend(length)
  const view = new Uint8Array(
    typedArrayBuffer.call(input) as ArrayBufferLike,
    typedArrayOffset.call(input) as number,
    length,
  )
  const copy = new Uint8Array(length)
  copy.set(view)
  return copy
}

export type JsonCopyOptions = {
  /** Accept a `Uint8Array` as the root value (CloudEvents binary `data`). */
  allowBytes?: boolean
  /**
   * Treat the root as a CloudEvent: its own `data` may be a `Uint8Array`, and `data_base64` costs
   * what its decoded `data` costs, so every ingestion path measures one normalized event.
   */
  event?: boolean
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
 * Size is the UTF-8 length of every key and string (a lone surrogate costs 3, as `TextEncoder`
 * encodes it), 8 per number, 1 per boolean or null, and the byte length of binary data. It is checked while copying, so oversized input is rejected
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

  const visit = (input: unknown, depth: number, bytesAllowed: boolean): unknown => {
    if (input === null || typeof input === 'boolean') {
      spend(1)
      return input
    }
    if (typeof input === 'string') {
      spend(utf8Length(input))
      return input
    }
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new TypeError('Event data must contain only JSON values')
      spend(8)
      return input
    }
    if (typeof input !== 'object') throw new TypeError('Event data must contain only JSON values')
    if (bytesAllowed && isUint8Array(input)) return copyBytes(input, spend)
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
        const binaryEvent = options.event === true && depth === 0
        let entry: unknown
        if (binaryEvent && key === 'data_base64' && typeof descriptor.value === 'string') {
          // Costs its decoded size; invalid base64 is rejected by the envelope check afterwards.
          const text = descriptor.value
          const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
          spend(utf8Length('data') + Math.max(0, Math.floor(text.length / 4) * 3 - padding))
          entry = text
        } else {
          spend(utf8Length(key))
          entry = visit(descriptor.value, depth + 1, binaryEvent && key === 'data')
        }
        Object.defineProperty(copy, key, {
          value: entry,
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

  return visit(value, 0, options.allowBytes === true)
}

/**
 * True when parsed-valid JSON text nests containers more than `levels` deep. The data rules allow
 * `MAX_DEPTH + 1` levels (the root is level one), which `levels` is derived from by the caller.
 */
export const nestsDeeperThan = (text: string, levels: number): boolean => {
  let depth = 0
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (inString) {
      if (code === 0x5c) index += 1
      else if (code === 0x22) inString = false
    } else if (code === 0x22) inString = true
    else if (code === 0x5b || code === 0x7b) {
      depth += 1
      if (depth > levels) return true
    } else if (code === 0x5d || code === 0x7d) depth -= 1
  }
  return false
}

/** Container levels an event may nest, counting the event object itself as level one. */
export const MAX_EVENT_LEVELS = MAX_DEPTH + 1

/** UTF-8 byte length without allocating; a lone surrogate costs 3, as `TextEncoder` encodes it. */
export const utf8Length = (value: string): number => {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else bytes += 3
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
  let cost = 8
  if (value === null || typeof value === 'boolean') cost = 1
  else if (typeof value === 'string') cost = utf8Length(value)
  else if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Event data must contain only JSON values')
  } else if (value instanceof Uint8Array) cost = value.byteLength
  else if (typeof value === 'object') {
    if (depth > MAX_DEPTH) throw new TypeError('Event data is nested too deeply')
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
