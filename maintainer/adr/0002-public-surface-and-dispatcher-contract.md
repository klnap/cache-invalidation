# ADR-0002: Public surface and dispatcher contract

## Status

Superseded by ADRs 0003–0005 and the current candidate specification.

## Public subpaths

Defined in `package.json` `exports` (do not deep-import `src/`):

| Subpath | Purpose |
| :--- | :--- |
| `@klnap/cache-invalidation` | CloudEvents, optional Resource Change V1, errors, and dispatcher types |
| `@klnap/cache-invalidation/producers/payload` | `cacheInvalidation()` Payload plugin |
| `@klnap/cache-invalidation/consumers/next` | `defineCache()` and `createCacheInvalidationHandler()` |
| `@klnap/cache-invalidation/dispatchers` | Dispatcher barrel |
| `@klnap/cache-invalidation/dispatchers/http` | HTTP dispatcher only |

The package manifest defines the explicit public export map.

Exports point to compiled `dist/` entry points. Run `bun run build` before packing; the package lifecycle does not rebuild them. CI verifies the built output and packs that same artifact, preventing a second build during release preparation.

## Dispatcher contract

The historical export and dispatcher contract was replaced by the CloudEvents contract in ADRs
0003–0005. See [1.0 architecture and contracts](../specification/1.0.0.md) and the package manifest
for the current surface.

## Peer dependencies

`payload` and `next` are optional peer dependencies. `@standard-schema/spec` defines the public
schema interface. The built-in Resource Change V1 validator implements that interface directly;
application schemas may use any Standard Schema implementation. Valibot remains a development
dependency for schema tests and examples, not a package runtime dependency.

## Runtime

`@klnap/cache-invalidation/consumers/next` uses `crypto.randomUUID()` (Web Crypto). Route handlers follow the host’s Next/Payload runtime.
