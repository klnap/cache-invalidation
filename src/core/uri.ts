const UNRESERVED = 'A-Za-z0-9._~\\-'
const SUB_DELIMS = "!$&'()*+,;="
const PCT_ENCODED = '%[0-9A-Fa-f]{2}'
const PCHAR = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS}:@]|${PCT_ENCODED})$`)
const QUERY_OR_FRAGMENT_CHAR = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS}:@/?]|${PCT_ENCODED})$`)
const IPV_FUTURE_CHAR = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS}:])$`)
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/

const validComponent = (value: string, character: RegExp): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '%') {
      if (!/^[0-9A-Fa-f]{2}$/.test(value.slice(index + 1, index + 3))) return false
      index += 2
    } else if (!character.test(value[index] ?? '')) {
      return false
    }
  }
  return true
}

const validIpLiteral = (literal: string): boolean => {
  const ipvFuture = /^v[0-9A-Fa-f]+\.(.+)$/i.exec(literal)
  if (ipvFuture?.[1] && validComponent(ipvFuture[1], IPV_FUTURE_CHAR)) return true
  try {
    new URL(`http://[${literal}]/`)
    return true
  } catch {
    return false
  }
}

const validAuthority = (authority: string): boolean => {
  const at = authority.indexOf('@')
  if (at !== authority.lastIndexOf('@')) return false
  const hostAndPort = at < 0 ? authority : authority.slice(at + 1)
  if (at >= 0 && !validComponent(authority.slice(0, at), PCHAR)) return false

  if (hostAndPort.startsWith('[')) {
    const close = hostAndPort.indexOf(']')
    if (close < 0 || !validIpLiteral(hostAndPort.slice(1, close))) return false
    const port = hostAndPort.slice(close + 1)
    return port === '' || /^:\d*$/.test(port)
  }

  if (hostAndPort.includes('[') || hostAndPort.includes(']')) return false
  const colon = hostAndPort.lastIndexOf(':')
  const host = colon < 0 ? hostAndPort : hostAndPort.slice(0, colon)
  const port = colon < 0 ? undefined : hostAndPort.slice(colon + 1)
  const regNameCharacter = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS}]|${PCT_ENCODED})$`)
  return validComponent(host, regNameCharacter) && (port === undefined || /^\d*$/.test(port))
}

const validPath = (path: string, allowColonInFirstSegment: boolean): boolean => {
  if (!path.split('/').every((segment) => validComponent(segment, PCHAR))) return false
  if (!allowColonInFirstSegment && !path.startsWith('/')) {
    const firstSegment = path.split('/', 1)[0] ?? ''
    if (firstSegment.includes(':')) return false
  }
  return true
}

/** RFC 3986 URI-reference syntax validation, including percent escapes and IP literals. */
export const isUriReference = (value: string): boolean => {
  if (!value || /[^\x21-\x7E]/.test(value) || /%(?![0-9A-Fa-f]{2})/.test(value)) return false

  const hash = value.indexOf('#')
  const fragment = hash < 0 ? undefined : value.slice(hash + 1)
  const beforeFragment = hash < 0 ? value : value.slice(0, hash)
  if (fragment !== undefined && !validComponent(fragment, QUERY_OR_FRAGMENT_CHAR)) return false

  const question = beforeFragment.indexOf('?')
  const query = question < 0 ? undefined : beforeFragment.slice(question + 1)
  let hierPart = question < 0 ? beforeFragment : beforeFragment.slice(0, question)
  if (query !== undefined && !validComponent(query, QUERY_OR_FRAGMENT_CHAR)) return false

  const schemeMatch = SCHEME.exec(hierPart)
  const hasScheme = schemeMatch !== null
  if (schemeMatch) hierPart = hierPart.slice(schemeMatch[0].length)

  if (hierPart.startsWith('//')) {
    const authorityAndPath = hierPart.slice(2)
    const slash = authorityAndPath.indexOf('/')
    const authority = slash < 0 ? authorityAndPath : authorityAndPath.slice(0, slash)
    const path = slash < 0 ? '' : authorityAndPath.slice(slash)
    return validAuthority(authority) && validPath(path, true)
  }

  return validPath(hierPart, hasScheme)
}

export const isAbsoluteUri = (value: string): boolean => isUriReference(value) && SCHEME.test(value)
