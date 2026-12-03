---
'@klnap/cache-invalidation': minor
---

Make declarative Next.js rule arrays tag-only and require explicit `tags` and/or `paths` properties for object rules. `defineCache()` now returns `{ config, tags, paths }`; create Route Handlers with `createCacheInvalidationHandler({ config: cache.config, ... })` instead of the removed `.handler()` method.
