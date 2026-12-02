# ADR-0003: CloudEvents and Standard Schema

## Status

Accepted. The 1.0 redesign supersedes the former mandatory Payload resource-change event type and resource-centric data model.

## Decision

- Use CloudEvents 1.0 structured JSON events and JSON batches.
- Keep the event envelope generic. Producer domain data is not constrained by the core package.
- Require Payload producers to configure an explicit stable absolute-URI source and generate `rev_`-prefixed event IDs.
- Treat `(source, id)` as the event identity.
- Use Standard Schema V1 for locally trusted event data contracts, keyed by CloudEvents type in the Next.js cache definition.
- Provide Resource Change V1 as an optional shared contract. Payload events omit `dataschema` by default; custom producers may provide an application-owned absolute URI as optional metadata.
- Resolve validators only from local event-type configuration. Never fetch a schema from an incoming event URI or treat its identifier as trust.
- Keep producer event types domain-owned. Payload emits `payload.collection.<slug>` and `payload.global.<slug>`.
- Use Standard Webhooks for HTTP signing and verification.
- Keep core free from Payload, Next.js, and HTTP dispatcher dependencies.

The old `com.klnap.revalidation.resource.changed.v1` event type and `{ resource, affected }` data model are removed. Historical 0.4/0.5 specifications describe prior releases only.

## References

- [CloudEvents 1.0.2 core specification](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md)
- [CloudEvents JSON format](https://github.com/cloudevents/spec/blob/main/cloudevents/formats/json-format.md)
- [Standard Schema V1](https://standardschema.dev/)
- [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks)
- [1.0 architecture and contracts](../specification/1.0.0.md)
