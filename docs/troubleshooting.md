# Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `401 Unauthorized` | Standard Webhooks signature is missing, invalid, or outside the accepted timestamp window. | Check that the producer and `cacheInvalidationHandler` use the same secret and that the original request body reaches the handler. |
| `403 Event source not allowed` | The event source is not in the handler's `allowedSources`. | Add the exact CloudEvents `source` URI to the local allowlist. |
| `415 Unsupported media type` | Request content type is not a supported CloudEvents JSON format. | Send `application/cloudevents+json` or `application/cloudevents-batch+json`. |
| `413 Request limit exceeded` | Body or event count exceeds the configured handler limit. | Reduce the batch size or set an appropriate transport limit. |
| `400 Invalid request` | The body is malformed, an event is invalid, or recognized data fails local schema or planning validation. | Inspect consumer diagnostics without exposing them to the caller; correct the producer payload or local rule. |
| `500 Internal server error` | Cache operation or custom execution failed. | Inspect consumer logs and the failed operation outcome. |
| No cache change after delivery | The event type has no rule, the cached function lacks the matching tag, or its tag differs from the planned tag. | Check ignored-event outcomes, rule keys, and `cacheTag()` values. |
| Old route remains cached | A concrete path or route-pattern scope does not match the intended Next.js route. | Check path parameters and use a scoped tuple for literal `page` or `layout` invalidation. |
| Media edit misses dependent content | The media field shape is unsupported or the dependent resource is not enabled for cache invalidation. | Check [media dependency support](producers/payload-media-dependencies.md#supported-relationships) and resource configuration. |
| Payload logs a delivery failure | Synchronous best-effort dispatch failed or exhausted bounded retries. | Check target URL, timeout, secret, and dispatcher logs. The Payload save remains fail-open. |
