# Security

## Webhook authentication

The HTTP dispatcher signs the exact serialized request body with Standard Webhooks. The Next.js handler verifies the received body and timestamp before parsing CloudEvents or running operations.

- Use HTTPS between producer and consumer.
- Keep secrets in server-only environment variables. Never expose them in client bundles.
- Use Standard Webhooks `whsec_`-encoded secrets.
- Keep target URLs trusted. HTTPS does not provide destination allowlisting.
- Plain HTTP is limited to loopback unless `allowInsecure: true` is enabled.
- Captured signed requests can be replayed within the accepted timestamp window. The handler has no persistent replay store.

`allowedSources` restricts CloudEvents source values after signature verification. It does not identify which holder of a shared signing secret sent a request.

## Input boundaries

The handler checks the content type and bounded request body, verifies the signature, parses the CloudEvents envelope, authorizes sources, validates relevant local schemas, and preflights operations before side effects.

Default limits are 256 KiB per body and 100 events per request. Generated tags are limited to Next.js's 256-character constraint. Paths must be valid rooted paths within the configured path length limit. See the [Next.js consumer guide](consumers/next.md).

Schemas are resolved from local configuration. The handler never downloads a schema based on an incoming `dataschema` URI. Unknown data stays unknown unless a local Standard Schema V1 validator accepts it.

## Payload snapshots

Payload hook documents can contain hidden or privileged fields. The producer reads snapshots through Payload's normal access control and field visibility, with relation depth zero. It does not fall back to raw hook documents if safe reads fail. Projection reduces fields only after public-state comparison; it is not an access-control mechanism.

Treat event data and logs as potentially sensitive. Do not include secrets, credentials, or private application fields in public snapshots.

## Logging and deployment controls

Do not log webhook secrets, signatures, raw request bodies, or confidential event content. The built-in handler logs request identifiers, statuses, outcomes, and error names. HTTP responses use sanitized error messages.

The package does not provide rate limiting, destination allowlisting, a durable queue, or replay storage. Apply infrastructure controls when the deployment requires them.
