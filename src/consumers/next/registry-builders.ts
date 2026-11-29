import {
  compileTagTemplate,
  fitTagLength,
  TAG_TEMPLATE_KEYS,
  type TagTemplateMeta,
} from './compile-tag-template.js'
import {
  type BuiltPaths,
  type BuiltTags,
  PATH_SCOPE_SYMBOL,
  PATH_SYMBOL,
  type PathDeclarations,
  type PathTemplate,
  TAG_SYMBOL,
  type TagBuilder,
  type TagDeclarations,
  type TagParamsBag,
} from './host-types.js'
import { assertPathValue, assertTagValue } from './param-values.js'

const tagParamError = (tagId: string, keys: readonly string[], params: TagParamsBag): string => {
  const missing = keys.filter((k) => !params[k])
  return `Tag "${tagId}" missing param(s): ${missing.join(', ')}`
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const entriesOf = (value: Record<string, unknown>, label: string): [string, unknown][] => {
  const entries: [string, unknown][] = []
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor)) {
      throw new TypeError(`${label} declarations must use own data properties`)
    }
    entries.push([key, descriptor.value])
  }
  return entries
}

const defineOwn = <T extends object>(target: T, key: string, value: unknown): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

const displayId = (segments: readonly string[]): string => segments.join('.')
const identityId = (segments: readonly string[]): string => JSON.stringify(segments)

const builderFromTemplate = (
  identity: string,
  template: string,
  fitTag = false,
  validatePath = false,
  label = identity,
): TagBuilder => {
  const compiled = compileTagTemplate(template)
  const render = fitTag
    ? (params: TagParamsBag) => {
        const value = compiled.render(params)
        return value === null ? null : fitTagLength(value)
      }
    : validatePath
      ? (params: TagParamsBag) => {
          const pathParams = Object.create(null) as TagParamsBag
          for (const key of compiled.keys) {
            const value = Object.hasOwn(params, key) ? params[key] : undefined
            if (value !== undefined)
              pathParams[key] = value.replaceAll('[', '%5B').replaceAll(']', '%5D')
          }
          return compiled.render(pathParams)
        }
      : compiled.render
  const meta = { ...compiled, render }
  const fn = (params: TagParamsBag = {}): string => {
    if (validatePath) {
      for (const key of compiled.keys) {
        const value = params[key]
        if (value !== undefined) assertPathValue(key, value)
      }
    } else {
      for (const key of compiled.keys) {
        const value = params[key]
        if (value !== undefined) assertTagValue(key, value)
      }
    }
    const value = render(params)
    if (value === null) {
      throw new Error(tagParamError(label, compiled.keys, params))
    }
    return value
  }

  Object.defineProperty(fn, TAG_SYMBOL, { value: identity, enumerable: false })
  Object.defineProperty(fn, TAG_TEMPLATE_KEYS, {
    value: meta satisfies TagTemplateMeta,
    enumerable: false,
  })

  return fn
}

export const buildTagDefs = <const T extends TagDeclarations>(tags: T): BuiltTags<T> => {
  const ancestors = new WeakSet<object>()
  const build = (group: TagDeclarations, segments: string[]): Record<string, unknown> => {
    if (!isPlainRecord(group)) throw new TypeError('Tag declaration groups must be plain objects')
    if (ancestors.has(group)) throw new TypeError('Tag declaration groups must not be cyclic')
    ancestors.add(group)
    const out: Record<string, unknown> = {}
    for (const [key, declaration] of entriesOf(group, 'Tag')) {
      const path = [...segments, key]
      const label = displayId(path)
      const identity = identityId(path)
      if (typeof declaration === 'string') {
        defineOwn(out, key, builderFromTemplate(identity, declaration, true, false, label))
      } else if (isPlainRecord(declaration)) {
        defineOwn(out, key, build(declaration as TagDeclarations, path))
      } else {
        throw new TypeError(`Tag declaration "${label}" must be a template or plain object`)
      }
    }
    ancestors.delete(group)
    return out
  }
  return build(tags, []) as BuiltTags<T>
}

export const buildPathDefs = <const T extends PathDeclarations>(paths: T): BuiltPaths<T> => {
  const ancestors = new WeakSet<object>()
  const buildPath = (label: string, identity: string, declaration: PathTemplate): TagBuilder => {
    const scoped = Array.isArray(declaration)
    const template = scoped ? declaration[0] : declaration
    const scope = scoped ? declaration[1] : undefined
    if (
      typeof template !== 'string' ||
      !template.startsWith('/') ||
      template.length > 1024 ||
      (scoped && scope !== 'page' && scope !== 'layout')
    ) {
      throw new Error(`Path template "${label}" must start with "/" and fit within 1024 characters`)
    }
    if (scoped && !/^\/(?:[^?#]*)$/.test(template)) {
      throw new Error(`Scoped path pattern "${label}" is invalid`)
    }
    if (scoped) {
      const fn = (() => template) as ReturnType<typeof builderFromTemplate>
      Object.defineProperty(fn, PATH_SYMBOL, { value: identity, enumerable: false })
      Object.defineProperty(fn, PATH_SCOPE_SYMBOL, { value: scope, enumerable: false })
      Object.defineProperty(fn, TAG_TEMPLATE_KEYS, {
        // Scoped route patterns are literal, so route parameters are not tag template keys.
        value: compileTagTemplate(''),
        enumerable: false,
      })
      return fn
    }
    const fn = builderFromTemplate(identity, template, false, true, label)
    Object.defineProperty(fn, PATH_SYMBOL, { value: identity, enumerable: false })
    return fn
  }
  const build = (group: PathDeclarations, segments: string[]): Record<string, unknown> => {
    if (!isPlainRecord(group)) throw new TypeError('Path declaration groups must be plain objects')
    if (ancestors.has(group)) throw new TypeError('Path declaration groups must not be cyclic')
    ancestors.add(group)
    const out: Record<string, unknown> = {}
    for (const [key, declaration] of entriesOf(group, 'Path')) {
      const path = [...segments, key]
      const label = displayId(path)
      const identity = identityId(path)
      if (typeof declaration === 'string' || Array.isArray(declaration)) {
        defineOwn(out, key, buildPath(label, identity, declaration as PathTemplate))
      } else if (isPlainRecord(declaration)) {
        defineOwn(out, key, build(declaration as PathDeclarations, path))
      } else {
        throw new TypeError(
          `Path declaration "${label}" must be a template, route tuple, or plain object`,
        )
      }
    }
    ancestors.delete(group)
    return out
  }
  return build(paths, []) as BuiltPaths<T>
}
