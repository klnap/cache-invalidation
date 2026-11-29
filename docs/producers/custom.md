# Custom producers

A producer detects a change and emits a CloudEvent. It owns domain semantics and does not need Payload or Next.js.

## Emit an event

Use a stable absolute `source`, a generated `rev_` ID, an exact event `type`, and application-owned data. Keep the same event ID when retrying the same delivery.

```ts
import type { CloudEvent, Dispatcher } from '@klnap/cache-invalidation'

declare const dispatcher: Dispatcher

const event: CloudEvent = {
  specversion: '1.0',
  id: `rev_${crypto.randomUUID()}`,
  source: 'https://catalog.example.com',
  type: 'com.example.inventory.updated',
  time: new Date().toISOString(),
  datacontenttype: 'application/json',
  data: {
    productId: 'sku-42',
    revision: 17,
  },
}

await dispatcher.dispatch({ events: [event] })
```

The dispatcher owns delivery. It does not interpret event data. See the [custom dispatcher contract](../dispatchers/custom.md).

## Emit Resource Change V1

Use Resource Change V1 only when before/after snapshots and affected resources suit the producer's domain. It is not required for custom event types.

```ts
import type { CloudEvent, ResourceChangeV1 } from '@klnap/cache-invalidation'

const data: ResourceChangeV1 = {
  operation: 'update',
  before: { id: 'sku-42', price: 12 },
  after: { id: 'sku-42', price: 10 },
}

const event: CloudEvent<ResourceChangeV1> = {
  specversion: '1.0',
  id: `rev_${crypto.randomUUID()}`,
  source: 'https://catalog.example.com',
  type: 'com.example.product.changed',
  dataschema: 'https://catalog.example.com/schemas/resource-change/v1',
  data,
}
```

The event type remains producer-defined. The absolute `dataschema` is optional metadata; the consumer validates by exact event type using its locally configured Standard Schema V1 validator. The identifier does not establish trust and never causes remote schema retrieval.

For composable commerce, notify the frontend after the public projection it consumes is ready. If an application updates a search index first, its indexing layer owns that update and emits the completion event. This package does not provide an index adapter or workflow engine.

See the [event contract](../concepts/event-contract.md) and [Next.js consumer](../consumers/next.md).
