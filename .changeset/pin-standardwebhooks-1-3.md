---
"@klnap/cache-invalidation": patch
---

Pin `standardwebhooks` to `~1.3.0` so installs no longer pull `@stablelib/ed25519`, which has a known signature malleability advisory (GHSA-x3ff-w252-2g7j). Webhook HMAC signing and verification are unchanged.
