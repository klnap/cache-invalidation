---
'@klnap/cache-invalidation': patch
---

Close the remaining validation gaps. Binary `data` is measured and copied through intrinsic typed-array semantics, so overridden `byteLength`, `buffer` or iterator members can no longer understate its size or inject bytes, and unsupported binary shapes are rejected. The producer enforces the consumer's depth limit, rejects accessor `data`, and dispatches the validated snapshot. Base64 validation is linear, which fixes valid multi-MiB `data_base64` values failing on Node and Bun.
