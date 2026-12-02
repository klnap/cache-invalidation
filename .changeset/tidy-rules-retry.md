---
'@klnap/cache-invalidation': minor
---

Add framework-independent producer and HTTP receiver APIs. Payload integrations now require explicit `Dispatcher` composition and do not use implicit fallback dispatchers; Next.js handlers are created with `cache.handler()`, and intentional no-delivery outcomes use `skipped`. Remove the Orderable-specific integration. Also retry HTTP 408 responses and honor valid `Retry-After` hints within the configured dispatch deadline.
