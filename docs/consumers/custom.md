# Custom consumers

A custom consumer authenticates deliveries, validates its local event contracts, resolves rules, plans operations, and invokes its cache platform's APIs. The package does not provide a generic consumer factory.

The package root exports `parseCloudEvents`, CloudEvents content types, `validateStandardSchema`, Resource Change V1 types/schema, and the framework-independent dispatcher and error contracts.

## Receive HTTP events

Verify Standard Webhooks against the exact received body before parsing. Enforce body and event limits. Then parse CloudEvents, authorize sources, validate schemas from a local registry, and plan all effects before executing any. Never fetch schemas using an incoming `dataschema` URI.

Treat `(source, id)` as event identity. Reject conflicting event content under one identity in a delivery. Make duplicate invalidation idempotent; the protocol does not provide durable replay storage.

## Handle Resource Change V1

Resource Change V1 is optional. Validate its data with the exported `resourceChangeV1DataSchema` from a locally configured event-type schema. `before` and `after` are full independent snapshots, and both cannot be `null`. Expand each separately. Affected records contain `{ type, data }` and should activate declarative invalidation only. An optional CloudEvents `dataschema` is metadata; it does not establish trust or trigger remote retrieval.

Custom event producers can use any CloudEvents `type` and data contract. Keep unknown data unknown until a local Standard Schema V1 validator has validated it.

See the [event contract](../concepts/event-contract.md), [custom producers](../producers/custom.md), and the [Next.js consumer](./next.md) for the built-in pipeline.
