---
'@klnap/cache-invalidation': patch
---

Make normalized event validation and byte accounting identical across native HTTP, decoder, adapter and direct consumption. Non-finite numbers are rejected on the native path, the `data` key and decoded `data_base64` are counted the same everywhere, lone surrogates cost 3 UTF-8 bytes as `TextEncoder` encodes them, an own `__proto__` property is preserved and rejected instead of dropped, and native batches share the depth limit.
