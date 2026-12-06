export class CacheRequestError extends Error {
  readonly code = 'CACHE_REQUEST_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheRequestError'
  }
}

export class CacheSourceError extends Error {
  readonly code = 'CACHE_SOURCE_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheSourceError'
  }
}

export class CacheSchemaError extends Error {
  readonly code = 'CACHE_SCHEMA_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheSchemaError'
  }
}

export class CacheConfigurationError extends Error {
  readonly code = 'CACHE_CONFIGURATION_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheConfigurationError'
  }
}

/** Authenticated request whose event source or scope is not allowed (HTTP 403). */
export class CacheForbiddenError extends Error {
  readonly code = 'CACHE_FORBIDDEN_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheForbiddenError'
  }
}

/** Authenticated request in a format the ingress cannot read (HTTP 415). */
export class CacheMediaTypeError extends Error {
  readonly code = 'CACHE_MEDIA_TYPE_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheMediaTypeError'
  }
}

/** Application-owned adapter or decoder exceeded its time budget (HTTP 503). */
export class CacheAdapterTimeoutError extends Error {
  readonly code = 'CACHE_ADAPTER_TIMEOUT_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheAdapterTimeoutError'
  }
}

/** Application-owned adapter or decoder broke its contract (HTTP 500). */
export class CacheAdapterContractError extends Error {
  readonly code = 'CACHE_ADAPTER_CONTRACT_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'CacheAdapterContractError'
  }
}
