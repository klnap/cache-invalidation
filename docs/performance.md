# Performance

Measurements below describe individual test workloads, not service-level guarantees. Unless a section explicitly says otherwise, these numbers were collected on the pre-0.4.0 candidate on 2026-12-02. They are retained performance evidence, not fresh measurements of the declarative-rule implementation in 0.4.0. Payload mutation timings include database transaction commit but exclude HTTP delivery, signing, consumer processing, cache regeneration and external CDNs.

## Pre-0.4.0 candidate PostgreSQL mutation run

A fresh run on 2026-12-02 used the pre-0.4.0 candidate (0.3.1 source) and a disposable local PostgreSQL 17.6 instance. It used the same Payload mutation fixture for native and configured modes, included transaction commit, excluded HTTP delivery, signing and consumer processing, and interleaved 100 samples per mode at each point. Each mode had five warmups; order alternated across ten rounds of ten pairs. The reported RTT is nominal injected loopback TCP stream delay, not geographic network latency.

| Nominal injected RTT | Native median | Producer median | Native p95 | Producer p95 | Median overhead |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 ms | 16.52 ms | 20.38 ms | 30.58 ms | 32.04 ms | +3.86 ms / 23.4% |
| 2 ms | 45.09 ms | 55.49 ms | 70.98 ms | 84.40 ms | +10.40 ms / 23.1% |
| 5 ms | 66.73 ms | 80.14 ms | 98.20 ms | 120.98 ms | +13.41 ms / 20.1% |
| 10 ms | 123.01 ms | 147.80 ms | 144.67 ms | 168.96 ms | +24.79 ms / 20.2% |

The four points are separate 100-sample runs, not a production latency guarantee. The environment was Bun 1.4.4, Node.js 26.13.1, Payload 3.94.1, PostgreSQL 17.6 in Docker, WSL2 Linux 6.18 x86_64, Intel Core i3-10105 with 8 CPUs exposed. The benchmark used an isolated local database over loopback. Native mutations used 10 SQL statements; configured mutations used 12.

As in the historical run, the two additional statements are the previous and current anonymous public-representation reads. They run with Payload access control, `overrideAccess: false`, depth zero, hidden fields disabled and the active transaction. Reusing privileged hook documents would not preserve the same field and collection access behavior. These reads are required for the producer's confidentiality contract. A separate query profile observed the pair at 2.372, 7.454, 11.641 and 23.975 ms for nominal 0, 2, 5 and 10 ms cases, respectively; this client time includes more than PostgreSQL execution and must not be added directly to mutation medians. Separate `EXPLAIN ANALYZE` server execution times for each read were 0.074, 0.086, 0.108 and 0.147 ms. No separate per-variant CPU or connection-pool wait measurements were collected.

The current runner is [`scripts/performance-postgres-rtt.ts`](../scripts/performance-postgres-rtt.ts) and proxy is [`scripts/postgres-rtt-proxy.ts`](../scripts/postgres-rtt-proxy.ts). The proxy delays each stream read direction while preserving backpressure; TCP chunks are not packets. Sanitized summaries and all 800 timed mutation samples are retained in the maintainer-only `maintainer/evidence/postgres-rtt-2026-12-02.json`, which is not included in the npm package. This is a new reproducible method and does not recreate unavailable historical samples.

Across the four runs, sampled peak increases were 23.1–34.6 MiB RSS, 2.6–4.5 MiB heap and 3.2–5.1 MiB external memory. Post-GC heap and external memory declined across rounds; RSS fluctuated. These sampled values are not exact peaks or proof of leak-free behavior.

## Pre-0.4.0 candidate in-process measurements

A pre-0.4.0 candidate run on 2026-12-02 used Bun 1.4.4, Node.js 26.13.1, WSL2 Linux x86_64, Intel Core i3-10105 (8 CPUs exposed). Each paired variant had 500 warmups and 30 measured samples of 200 sequential operations, with alternating order.

| Operation | Variant | Median | p95 |
| --- | --- | ---: | ---: |
| Construct and dispatch event | direct CloudEvent | 0.581 µs/op | 1.336 µs/op |
| Construct, validate and dispatch event | `producer.emit()` | 6.814 µs/op | 28.875 µs/op |
| Verify and receive signed event | generic HTTP handler | 46.157 µs/op | 69.755 µs/op |
| Verify and plan unmatched event | `createCacheInvalidationHandler()` | 46.001 µs/op | 62.037 µs/op |

These are in-process measurements. The first pair uses a no-op dispatcher; it excludes HTTP delivery. The receiver pair compares two current handlers on the same signed event; it does not isolate the historical cost of extracting shared receiver code. The Next handler has no matching rule, so it does not call native cache APIs.

The same run sampled memory in ten batches of 100 producer emits and 100 generic handler calls. It sampled every tenth operation and forced GC between batches. Sampled increases over baseline were 0.5 MiB RSS, 0.05 MiB heap and 0.13 MiB external. Post-GC heap moved from about 2.76 to 2.79 MiB; external memory moved from about 1.25 to 1.27 MiB, then stabilized. RSS fell from about 59.8 to 55.3 MiB after four batches and remained near that level. These sparse samples are not exact peaks or proof about Payload, network, or application workloads.

## Pre-0.4.0 candidate concurrent PostgreSQL workload

A pre-0.4.0 candidate local PostgreSQL profile used 12 concurrent updates to independent documents per batch, one warmup batch and five measured batches (60 mutations per mode). It included commits, used the adapter's default pool, and drained automatic delivery timers outside the timed interval. The test ran on the same Bun, Payload, PostgreSQL and host versions listed above. It was one bounded run, not a concurrency capacity test.

| Mode | Per-mutation median | p95 | Throughput | Client CPU/op | Pool connect wait, total | Maximum sampled waiters |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Native Payload | 40.69 ms | 54.79 ms | 235 ops/s | 5.244 ms | 347.89 ms / 60 connects | 2 |
| Payload producer | 51.29 ms | 97.16 ms | 170.9 ops/s | 6.618 ms | 485.05 ms / 60 connects | 2 |

The configured mode performs the same mutation plus the two public-state reads. This run showed a higher tail and lower throughput under this concurrency level; it does not isolate an exact per-read contribution or establish a pool-sizing recommendation. Client CPU is process CPU, and connect wait is cumulative across concurrent operations. Sampled batch-end RSS increases were 14.2 MiB native and 24.5 MiB configured; heap increases were about 0.43 MiB for each and external-memory increases were 0.36 MiB and 0.49 MiB. In a separate sequential 10-round profile, sampled peak increases were 21.7 MiB RSS, 0.12 MiB heap and 0.30 MiB external. The final post-GC values differed from the first by +0.60 MiB RSS, -0.49 MiB heap and -0.22 MiB external. These are sampled observations, not exact peaks or a leak test.

## Pre-0.4.0 candidate HTTP and production Next.js workloads

The pre-0.4.0 candidate loopback HTTP run on 2026-12-02 used Bun 1.4.4 on Linux x64 with 8 CPUs exposed. Real local HTTP receivers used `createWebhookHandler()` to verify Standard Webhooks signatures, parse complete CloudEvents batches and execute a small callback. Delivery includes serialization, signing, loopback HTTP, verification, parsing and callback work; receiver and sender share a process, so CPU and memory are process-wide. Each case had five warmups. The 10-event/one-target case was repeated 11 times with 50 measured dispatches per repetition; other cases were measured separately.

| Workload | Median dispatch | p95 | Throughput | Client+receiver CPU/op |
| --- | ---: | ---: | ---: | ---: |
| One event, one target (100 measured) | 1.228 ms | 2.310 ms | 686.8 ops/s | 2.480 ms |
| Batch of 10, one target (11 × 50 measured) | 0.786–1.276 ms | 1.352–2.542 ms | 690–1,056 ops/s | 1.047–1.784 ms |
| Batch of 10, three targets (30 measured) | 2.444 ms | 3.948 ms | 358.1 ops/s | 3.540 ms |
| Four concurrent single-event dispatches (100 measured) | 1.946 ms | 2.713 ms | 1,597 ops/s overall | 2.919 ms |

Across all cases the receivers recorded 865 HTTP requests and 6,625 events, including warmups. The run's sampled RSS increase was 26.3 MiB; heap was 2.19 MiB and external memory 2.17 MiB. Post-GC heap rose across the ordered scenarios from 3.26 to 3.62 MiB and external memory from 2.03 to 2.28 MiB, while RSS fluctuated. This is a bounded same-process workload; it does not establish a leak or long-running service behavior. The reproducible runner is `scripts/performance-http.ts` (`bun run performance:http`).

The pre-0.4.0 production Next.js consumer fixture used a packed candidate, a production build and actual cache-tag invalidation. Each run had five warmups and 30 measured cycles; each cycle sent one signed webhook matching a before/after rule, then made two requests to verify cached content and regeneration. Across seven runs, total delivery-plus-regeneration medians ranged from 9.99 to 19.01 ms and p95 from 11.46 to 29.44 ms. One CPU-instrumented exact-tarball run measured handler response at p50 3.44 ms / p95 4.32 ms and handler process CPU at p50 0.51 ms / p95 0.85 ms; the two cache reads and regeneration were p50 8.14 ms / p95 10.01 ms, and the complete cycle was p50 11.45 ms / p95 13.49 ms (87.3 cycles/s). It sampled driver-process increases of 16.4 MiB RSS, 5.70 MiB heap and 2.31 MiB external memory; the Next server's sampled RSS high-water mark was 138.4 MiB from a 122.7 MiB baseline. These bounded fixture observations show substantial run-to-run variation and are not service guarantees. A response alone was not counted as cache success: the fixture asserted returned content after invalidation.

## Retained isolated microbenchmarks

`bun run performance:baseline` ran on Bun 1.4.4, Linux x64, with 8 logical CPUs exposed. It used 100 warmups and 100 rounds of 100 operations per case against synthetic Resource Change V1 data.

| Operation | Median | p95 |
| --- | ---: | ---: |
| Serialize one CloudEvent | 0.735 µs | 2.169 µs |
| Serialize batch of 10 | 4.467 µs | 13.033 µs |
| Serialize batch of 100 | 46.557 µs | 61.649 µs |
| Validate Resource Change V1 | 0.871 µs | 1.618 µs |
| Standard Webhooks sign | 8.155 µs | 23.622 µs |
| Standard Webhooks verify | 10.658 µs | 31.487 µs |
| Standard Schema async wrapper | 1.144 µs | 3.451 µs |

These isolated functions do not measure a Payload request, a real HTTP connection, or cache invalidation.

## Historical context

Earlier reports before the 2026-12-02 pre-0.4.0 run recorded native/producer medians of 13.49/15.87 ms, 37.94/46.07 ms, 73.91/90.53 ms and 137.40/165.36 ms at nominal 0/2/5/10 ms injected RTT, with 10 versus 12 SQL statements. The old proxy and raw samples were not retained, so these results are not directly comparable or reproducible. The 2026-12-02 pre-0.4.0 measurements above are the latest retained measurements; detailed archival figures are maintainer-only.

## Reproduction

Run in-process benchmarks from the package root:

```sh
bun run performance:baseline
bun run performance:api
bun run performance:http
```

The checked-in PostgreSQL runner requires a disposable PostgreSQL database and creates a test Payload fixture. Never point it at production data:

```sh
export CACHE_INVALIDATION_POSTGRES_URL='postgres://USER:PASSWORD@127.0.0.1:5432/DISPOSABLE_DATABASE'
bun run performance:postgres-rtt
```

The PostgreSQL suite also contains the bounded concurrency and memory profile. Start the task-owned disposable database, then run:

```sh
bun run db:up
CACHE_INVALIDATION_POSTGRES_URL='postgres://cache_dev:cache_dev_only@127.0.0.1:55431/cache_invalidation_dev' \
  bun test --timeout=90000 \
  --test-name-pattern='profiles PostgreSQL mutation SQL separately from interleaved latency samples' \
  tests/integration/transaction-postgres.int.test.ts
bun run db:down
```

The HTTP runner creates and closes loopback receivers itself. The production Next.js cache scenario is part of `bun run test:consumer-smoke`; it requires a packed package and a production build. These workloads measure different boundaries and should not be combined into one end-to-end latency number.

It runs direct connection and nominal 2, 5 and 10 ms loopback stream-delay cases sequentially. Run one case with `bun run performance:postgres-rtt --rtts=5`; `--rtts=0` is direct local PostgreSQL. The proxy delays socket read chunks in each direction and preserves stream backpressure; TCP chunks are not packets, so it is a controlled stream-delay experiment rather than a packet-level emulator. The checked-in proxy differs from the unrecoverable historical proxy and will produce a new, separately labeled run.

The fixture prints samples, SQL profiles, separate `EXPLAIN ANALYZE` results and sampled memory. The production integration and cache fixture instructions are in [`example/README.md`](../example/README.md); those cache observations are separate from mutation timing.

## 0.4.0 verification boundary

The previously accepted 0.3.1 candidate PostgreSQL suite reported 12 tests and 89 assertions; the four-point RTT, in-process, HTTP and production Next.js measurements above also belong to that pre-0.4.0 candidate. They are not measurements of the new declarative-rule implementation. On the 0.4.0 source, a focused PostgreSQL correctness run passed 11 tests with 95 assertions. The broader run timed out in its profiling test, so that test was not verified again. No new performance campaign was run for 0.4.0.

In a focused 0.4.0-source run on 2026-12-03, the packed Payload/PostgreSQL/production-Next fixture used stable generation IDs inside cached computations and inspected rendered DOM markers. A signed article update changed the article detail and listing content. The category listing also regenerated as expected: `getCategories()` tags its result with each category's detail tag, and the article rule invalidates the tag for its related category. It was therefore a shared dependency, not an independent negative control. The separate `homepage-global` cached computation had no overlap with the article event's planned tags or paths; its generation ID remained unchanged. A subsequent signed category update changed the category listing's generation and rendered title (positive control), while `homepage-global` remained unchanged. The captured article batch contained English and Polish events and planned 10 unique native invalidation operations; all 10 succeeded. The category batch planned seven operations; all seven succeeded. This focused correctness run is not a performance measurement. It establishes behavior only for this fixture and does not establish geographic remote-database latency or multi-instance cache coordination.
