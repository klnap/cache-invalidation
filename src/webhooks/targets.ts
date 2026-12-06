import type { EventFilter } from '../core/event-selector.js'

export type WebhookTarget = {
  url: string
  secret: string
  filter?: EventFilter
}

export type WebhookTargetConfig = Record<string, WebhookTarget>

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const normalizeSelector = (
  value: unknown,
  label: string,
): string | readonly string[] | undefined => {
  if (value === undefined) return undefined
  const values = Array.isArray(value) ? value : [value]
  if (
    values.length === 0 ||
    values.some((entry) => typeof entry !== 'string' || entry.length === 0)
  ) {
    throw new TypeError(`${label} must be a non-empty string or non-empty array of strings`)
  }
  return Array.isArray(value) ? (Object.freeze([...values]) as string[]) : (value as string)
}

export const toTargetList = (config: WebhookTargetConfig) => {
  if (!isPlainRecord(config)) throw new TypeError('HTTP targets must be a plain record')
  return Reflect.ownKeys(config).map((key) => {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError('HTTP target names must be non-empty strings')
    }
    const descriptor = Object.getOwnPropertyDescriptor(config, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
      throw new TypeError(`HTTP target "${key}" must be an enumerable data property`)
    }
    const value = descriptor.value
    if (!isPlainRecord(value)) throw new TypeError(`HTTP target "${key}" must be a plain object`)
    if (!Object.hasOwn(value, 'url') || !Object.hasOwn(value, 'secret')) {
      throw new TypeError(`HTTP target "${key}" requires own url and secret properties`)
    }
    for (const property of Reflect.ownKeys(value)) {
      if (typeof property !== 'string' || !['url', 'secret', 'filter'].includes(property)) {
        throw new TypeError(`HTTP target "${key}" has an unsupported option`)
      }
      const field = Object.getOwnPropertyDescriptor(value, property)
      if (!field || !('value' in field) || !field.enumerable) {
        throw new TypeError(`HTTP target "${key}" options must be enumerable data properties`)
      }
    }
    let filter: EventFilter | undefined
    if (typeof value.filter === 'function') {
      filter = value.filter as EventFilter
    } else if (value.filter !== undefined) {
      if (!isPlainRecord(value.filter))
        throw new TypeError(`HTTP target "${key}" filter must be a plain object`)
      for (const property of Reflect.ownKeys(value.filter)) {
        if (typeof property !== 'string' || !['source', 'type'].includes(property)) {
          throw new TypeError(`HTTP target "${key}" filter has an unsupported option`)
        }
        const field = Object.getOwnPropertyDescriptor(value.filter, property)
        if (!field || !('value' in field) || !field.enumerable) {
          throw new TypeError(`HTTP target "${key}" filter must use data properties`)
        }
      }
      const source = normalizeSelector(value.filter.source, `HTTP target "${key}" filter.source`)
      const type = normalizeSelector(value.filter.type, `HTTP target "${key}" filter.type`)
      filter = {
        ...(source === undefined ? {} : { source }),
        ...(type === undefined ? {} : { type }),
      }
    }
    return {
      name: key,
      url: value.url as string,
      secret: value.secret as string,
      ...(filter === undefined ? {} : { filter }),
    }
  })
}

export const validateTarget = (
  name: string,
  target: WebhookTarget,
  allowInsecure = false,
): void => {
  if (!name) throw new TypeError('HTTP target name must be non-empty')
  if (typeof target.url !== 'string') {
    throw new TypeError(`HTTP target "${name}" must use a valid HTTPS URL`)
  }
  let url: URL
  try {
    url = new URL(target.url)
  } catch {
    throw new TypeError(`HTTP target "${name}" must use a valid HTTPS URL`)
  }
  if (
    url.protocol !== 'https:' &&
    !(
      url.protocol === 'http:' &&
      (allowInsecure || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new TypeError(`HTTP target "${name}" must use HTTPS`)
  }
  if (url.username || url.password) {
    throw new TypeError(`HTTP target "${name}" URL must not contain credentials`)
  }
  if (typeof target.secret !== 'string' || target.secret === '') {
    throw new TypeError(
      `HTTP target "${name}" is missing its signing secret; set a Standard Webhooks secret ("whsec_" followed by base64)`,
    )
  }
  if (
    typeof target.secret !== 'string' ||
    !target.secret.startsWith('whsec_') ||
    target.secret.length <= 6
  ) {
    throw new TypeError(
      `HTTP target "${name}" has a malformed signing secret; expected "whsec_" followed by base64`,
    )
  }
}
