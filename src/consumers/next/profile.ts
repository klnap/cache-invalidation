import type { CacheProfile } from './consumer-types.js'

export const isCacheProfile = (value: unknown): value is CacheProfile => {
  if (typeof value === 'string') return value.length > 0
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'expire') return false
  const descriptor = Object.getOwnPropertyDescriptor(value, 'expire')
  return Boolean(
    descriptor &&
      'value' in descriptor &&
      typeof descriptor.value === 'number' &&
      !Number.isNaN(descriptor.value) &&
      descriptor.value >= 0,
  )
}
