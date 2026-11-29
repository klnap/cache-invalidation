# Architecture

The package separates event production, delivery, and cache consumption:

```text
Producer → Dispatcher → Consumer → Cache API
```

- **Producer:** detects a change and describes producer-owned event data. Payload CMS is built in.
- **Dispatcher:** delivers CloudEvents, optionally to named destinations. HTTP is built in.
- **Consumer:** authenticates, validates, matches local rules, and performs cache operations. Next.js is built in.
- **Core:** defines framework-independent CloudEvents, Standard Schema validation, and dispatcher contracts.

The producer does not know cache tags, routes, or cache profiles. The dispatcher does not interpret domain data. The consumer does not require the originating framework.

## Event flow

1. The producer creates an event with a stable `(source, id)` identity.
2. The dispatcher filters and batches events for each destination, then signs the exact HTTP body with Standard Webhooks.
3. The consumer enforces limits, verifies the signature, parses CloudEvents, and authorizes sources.
4. Local schemas validate relevant event data. Exact event type rules plan cache operations before execution.
5. The consumer calls native `revalidateTag()` and `revalidatePath()` APIs.

CloudEvents provide the shared envelope. Resource Change V1 is optional. Custom producers can define unrelated event data without a mandatory CMS model.

## Composable commerce

Applications can combine Payload, commerce APIs, and indexing services around their own projection layer. If the frontend reads indexed product data, that layer should emit the event after the public projection is ready. The package delivers events and performs invalidation; the application owns composition, index updates, completion, revisions, and ordering.

## Boundaries

The package does not provide a cache store, event broker, workflow engine, persistent queue, universal dependency graph, or framework adapter beyond Payload, HTTP, and Next.js. See [reliability](../reliability.md) for delivery and transaction limits.
