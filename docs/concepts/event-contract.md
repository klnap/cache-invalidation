# Event contract

The package root exposes framework-independent CloudEvents 1.0 and dispatcher contracts. Producers own event data. Consumers validate it with local Standard Schema V1 validators.

## CloudEvents

Use structured JSON for one event (`application/cloudevents+json`) or an ordered batch (`application/cloudevents-batch+json`). Required CloudEvents attributes are `specversion`, `id`, `source`, and `type`. `subject` and `data` are optional. A CloudEvent may contain JSON `data` or `data_base64`, not both.

Producer configuration requires an absolute `source` URI. The event identity is `(source, id)`. Generate the ID once for an event and preserve it when retrying delivery. The built-in Payload producer uses event types such as `payload.collection.articles` and puts the operation in event data.

CloudEvents `type` identifies the event contract and selects consumer rules. A consumer can restrict accepted source URIs with `allowedSources`; that check is authorization policy, not sender authentication. HTTP authentication uses Standard Webhooks signatures.

## Optional Resource Change V1

The root exports `ResourceChangeV1<T>` and `resourceChangeV1DataSchema`. This contract is optional for custom producers. CloudEvents `dataschema` is also optional: built-in Payload events omit it by default, and applications may include their own absolute schema URI.

```ts
type ResourceChangeV1<T> = {
  operation: string
  before: T | null
  after: T | null
  affected?: Array<{ type: string; data: Record<string, unknown> }>
}
```

`before` and `after` are independent snapshots of the primary resource. `null` means that representation genuinely did not exist. Both snapshots cannot be `null`. An unavailable or unknown state is an acquisition failure; it must not be encoded as `null`.

Snapshots keep domain fields directly in their objects. For localized content, `locale` belongs in each snapshot. The core does not define a locale scope, resource registry, or CMS model.

`affected` lists dependent resources whose invalidation rules should run. Each item has its own event `type` and `data`, but no before/after snapshots. A resource that changed its own state can also have its own event in the same batch.

The Next.js consumer recognizes built-in Payload resource-change events from their event type and validates them locally. A custom producer can opt into Resource Change V1 by registering `resourceChangeV1DataSchema` under its exact event type in `defineCache({ schemas })`. A schema URI does not establish trust or select a validator: schemas are configured locally by event type, and remote schemas are never fetched. Affected resources activate matching declarative cache rules; they do not run programmable event rules or custom execution.

## Custom event contracts

Custom producers can use any CloudEvents event type and data shape. Consumers add a Standard Schema V1 validator in `defineCache({ schemas })` and write a rule for the exact event type. Unknown data stays `unknown` until validated.

See [custom producers](../producers/custom.md), [custom consumers](../consumers/custom.md), and the [architecture](./architecture.md).
