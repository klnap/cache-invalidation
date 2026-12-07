# Performance

Measured workloads for `@klnap/cache-invalidation`.

These results describe specific local test environments and workloads. They are not service-level guarantees.

## Current results: 0.5.0 compared with 0.4.3

A controlled comparison of the receiver paths changed by 0.5.0 against the `0.4.3` source tree. These numbers are not comparable with the [historical measurements](#historical-measurements) below.

Environment: Intel Core i3-10105 with eight exposed logical CPUs, WSL2 Linux 6.18, Bun 1.4.5, one host.

Method: the trees run alternately (six alternating pairs, the order swapped between rounds), `bun run performance:api` in each checkout, per-run medians of 30 samples × 200 operations. The host was not isolated, so single runs vary widely (for example 31–54 µs/op for the same code); compare the median of the run medians, not single runs. To reproduce, check out both versions and alternate `bun run performance:api` (and `bun run performance:receiver`, an isolated 4,000-request loop) between them.

| Workload | 0.4.3 | 0.5.0 | Per-run medians, µs/op (0.4.3 / 0.5.0) |
| --- | ---: | ---: | --- |
| Native receiver with callback (generic handler) | 33.5 | 34.2 | 34.1 32.5 33.9 30.2 36.2 33.0 / 33.7 32.4 32.3 34.8 39.7 37.1 |
| Native receiver with callback, isolated loop (three pairs) | 27.2–27.5 | 26.9–30.1 | n/a |
| Next.js handler, unmatched event | 35.4 | 38.7 | 34.5 47.8 36.0 36.2 33.2 34.7 / 45.5 37.9 38.5 38.9 42.7 37.8 |

The callback path is within run-to-run noise of 0.4.3. The Next.js handler is about 9% slower (about 3 µs absolute): it now runs through the shared receiver, the common preparation step and the operation runner, and a validated batch is marked so the consumer does not copy it again.

The first comparison found real regressions, and three causes were fixed before the final numbers:

- De-duplication canonicalized every event; it now canonicalizes only when two events share `(source, id)`, as 0.4.3 did.
- Marking a batch as already validated (a frozen array in a `WeakMap`) cost several microseconds on a path that never reads the marker. It is now set only when the batch is handed to a consumer.
- Re-validating native batches inside a consumer (needed so the consumer's own size limit applies) copied every event and raised the Next.js path by about 48%. Native batches are plain parsed JSON, so the consumer now measures their size without copying them, and skips even that when the body size already proves the batch is within its limit (normalized size is at most four times the body size).

No further optimization was attempted.

Limitations: the host was shared and not isolated, there are six pairs of runs per workload, and only the receiver and Next.js handler paths were compared. Adapter and decoder paths have no 0.4.3 counterpart and were not measured, so their cost is unknown. Payload, PostgreSQL and signed delivery over HTTP were not re-measured for 0.5.0.

## Ingress validation: 0.5.1 compared with 0.5.0

The 0.5.1 native receive path additionally rejects non-finite numbers and bounds nesting before a consumer may skip measuring. Two checks were added: a regex that runs a per-event finite-number walk only when the body contains an exponent or a 309-digit run, and a linear bracket scan that bounds nesting (skipped for bodies too short to nest deeply).

Environment: as above (shared WSL2 host, Bun 1.4.5). Method: `bun run scripts/performance-receiver.ts <checkout> <profile> <destination>`, alternating the two trees (order swapped between rounds), three runs per cell, each run the median of 15 rounds. The table gives the median of the run medians in µs per request; the loop includes request construction, Standard Webhooks verification, parsing and the destination.

| Body | Destination | 0.5.0 | 0.5.1 |
| --- | --- | ---: | ---: |
| Small ASCII, 172 B | callback | 26.2 | 31.5 |
| Small ASCII, 172 B | consumer | 35.0 | 37.9 |
| Unicode, 242 B | callback | 32.1 | 31.8 |
| Unicode, 242 B | consumer | 41.2 | 41.7 |
| Exponent numbers, 653 B | callback | 32.4 | 37.9 |
| Exponent numbers, 653 B | consumer | 47.5 | 46.5 |
| Nested 30 levels, 339 B | callback | 30.9 | 32.7 |
| Nested 30 levels, 339 B | consumer | 42.2 | 41.3 |
| Large, 130 KB | callback | 1,661 | 2,055 |
| Large, 130 KB | consumer | 2,057 | 2,481 |

Interpretation: single runs on this host vary by 10–30% (the small callback cell ranged 25.8–27.2 µs for 0.5.0 and 26.6–33.0 µs for 0.5.1), so differences of a few microseconds on small bodies are not distinguishable from noise. The 130 KB body shows a measured regression of about 0.4 ms (20–24%), consistent with a linear cost of about 3 µs per KB for the nesting scan plus the number regex. Together they cost about as much as one walk of the parsed batch (about 0.6 ms for 200 KB), which the previous version avoided for consumers whose limit exceeds four times the body size. Nothing further was optimized.

Limitations: three runs per cell, one shared host, native receiver only. Decoder and adapter paths were not benchmarked against 0.5.0; their correctness is covered by tests, and their cost is dominated by the existing single copy pass.

## Measurement boundaries

The package has several independent performance boundaries:

| Workload | Included work |
| --- | --- |
| In-process operations | Event creation, validation, serialization, or receiver processing |
| Payload mutations | Database mutation, public snapshot reads, and commit |
| HTTP delivery | Serialization, signing, network delivery, verification, parsing, and callback |
| Production Next.js | Signed delivery, matching cache invalidation, subsequent reads, and regeneration |

The workloads were measured separately. Do not add their medians together to construct an end-to-end latency claim.

## Historical measurements

These measurements were recorded on December 2, 2026, before the published `0.4.0` baseline existed. They describe the tested architecture and workloads, not a specific published artifact.

The evidence files were committed in this revision and remain available through Git history, but are no longer in the current tree:

```text
02e1bef79e42d4b6186a73b80fa65d827c88d87b
```

The package manifest at that commit identifies version `0.2.0`, and the production Next.js benchmark records a packed candidate identified as `0.2.0` whose artifact hashes do not match the published `0.4.0` archive. The commit does not establish the exact source revision of every individual measurement, so none of these timings can be attributed to an exact published artifact.

### Environment

The principal API and PostgreSQL measurements used:

| Component | Environment |
| --- | --- |
| CPU | Intel Core i3-10105 |
| Exposed CPUs | 8 |
| Operating system | WSL2 Linux x86_64 |
| Linux kernel | 6.18 for the PostgreSQL RTT run |
| Bun | 1.4.4 |
| Node.js | 26.13.1 |
| Payload | 3.94.1 |
| PostgreSQL | 17.6, local Docker instance |
| Next.js production fixture | 16.4.6 |

The historical HTTP measurements record Bun 1.4.4 and Node.js 26.3.0 on Linux x64 with eight exposed CPUs.

The benchmark environment is not a statement of the package's current compatibility requirements.

See the [README](README.md#compatibility) for supported versions.

### Payload and PostgreSQL

#### Mutation latency

The December 2, 2026 RTT experiment compared native Payload mutations with mutations using the configured cache-invalidation producer.

Each nominal latency point used:

- The same mutation fixture for both variants.
- A disposable local PostgreSQL database.
- Five warmups per variant.
- 100 measured mutations per variant.
- Interleaved measurements across ten rounds of ten pairs.
- Alternating execution order.

The four points produced 800 timed mutation samples.

Mutation timing includes transaction commit. It excludes HTTP delivery, signing, consumer processing, cache regeneration, and external CDNs.

| Nominal injected RTT | Native median | Producer median | Native p95 | Producer p95 | Median overhead |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 ms | 16.52 ms | 20.38 ms | 30.58 ms | 32.04 ms | +3.86 ms / 23.4% |
| 2 ms | 45.09 ms | 55.49 ms | 70.98 ms | 84.40 ms | +10.40 ms / 23.1% |
| 5 ms | 66.73 ms | 80.14 ms | 98.20 ms | 120.98 ms | +13.41 ms / 20.1% |
| 10 ms | 123.01 ms | 147.80 ms | 144.67 ms | 168.96 ms | +24.79 ms / 20.2% |

The nominal RTT values describe controlled loopback TCP stream delay, not geographic database latency.

The proxy delays socket stream reads in each direction and preserves backpressure. TCP chunks are not packets, so this is not a packet-level network emulator.

Each latency point is a separate bounded experiment.

#### Database query overhead

The measured native mutation executed 10 SQL statements. The configured mutation executed 12.

The two additional statements retrieve previous and current anonymous public representations.

These reads use Payload access control, `overrideAccess: false`, depth zero, hidden fields disabled, and the active transaction context.

Reusing privileged lifecycle hook documents would not preserve the same access-control behavior.

| Nominal injected RTT | Client-observed public-read pair | PostgreSQL server execution per read |
| ---: | ---: | ---: |
| 0 ms | 2.372 ms | 0.074 ms |
| 2 ms | 7.454 ms | 0.086 ms |
| 5 ms | 11.641 ms | 0.108 ms |
| 10 ms | 23.975 ms | 0.147 ms |

Server execution values come from separate `EXPLAIN ANALYZE` observations.

Client-observed duration includes more than PostgreSQL execution time.

These timing boundaries overlap and were measured separately. Do not add them to mutation medians or subtract their medians to claim an exact implementation cost.

Separate per-variant CPU and connection-pool wait measurements were not collected for this RTT experiment.

The two-statement difference describes this specific fixture. Localized and media-dependent workloads can perform additional reads.

#### Concurrent mutations

A separate experiment used 12 concurrent updates to independent documents.

Each variant included one warmup batch and five measured batches, producing 60 measured mutations per variant.

The experiment used the adapter's default connection pool and included transaction commits. Automatic delivery timers were drained outside the measured interval.

| Metric | Native Payload | Configured producer |
| --- | ---: | ---: |
| Median mutation | 40.69 ms | 51.29 ms |
| p95 mutation | 54.79 ms | 97.16 ms |
| Throughput | 235 ops/s | 170.9 ops/s |
| Client CPU/op | 5.244 ms | 6.618 ms |
| Total pool connect wait | 347.89 ms | 485.05 ms |
| Connections measured | 60 | 60 |
| Maximum sampled waiters | 2 | 2 |

The configured variant showed higher tail latency and lower throughput under this concurrency level.

Process CPU and cumulative connection wait have different timing boundaries.

This is one bounded run, not a pool-capacity benchmark, saturation study, or pool-sizing recommendation.

#### PostgreSQL workload memory

Across the four RTT cases, sampled increases were:

| Metric | Sampled increase |
| --- | ---: |
| RSS | 23.1–34.6 MiB |
| Heap | 2.6–4.5 MiB |
| External memory | 3.2–5.1 MiB |

Post-GC heap and external memory declined across rounds, while RSS fluctuated.

Concurrent batch-end measurements:

| Metric | Native Payload | Configured producer |
| --- | ---: | ---: |
| RSS increase | 14.2 MiB | 24.5 MiB |
| Heap increase | Approximately 0.43 MiB | Approximately 0.43 MiB |
| External memory increase | 0.36 MiB | 0.49 MiB |

A separate sequential ten-round profile observed sampled peak increases of:

- RSS: 21.7 MiB.
- Heap: 0.12 MiB.
- External memory: 0.30 MiB.

The final post-GC values differed from the first by:

- RSS: +0.60 MiB.
- Heap: -0.49 MiB.
- External memory: -0.22 MiB.

These are sampled process measurements, not exact peaks or proof of leak-free behavior.

### Framework-independent API

The in-process comparison used 500 warmups and 30 measured samples of 200 sequential operations per variant, with alternating order.

| Operation | Median | p95 |
| --- | ---: | ---: |
| Direct CloudEvent construction and dispatch | 0.581 µs/op | 1.336 µs/op |
| `producer.emit()` | 6.814 µs/op | 28.875 µs/op |
| Generic signed HTTP receiver | 46.157 µs/op | 69.755 µs/op |
| Next.js receiver with unmatched event | 46.001 µs/op | 62.037 µs/op |

The direct construction and producer variants use a no-op dispatcher. Neither includes network delivery.

The two receiver variants process the same signed event in-process. They do not isolate the historical cost of shared receiver extraction.

The Next.js event has no matching rule and does not invoke native cache APIs.

#### In-process memory

The historical run measured ten batches of 100 producer emits and 100 generic handler calls.

It sampled every tenth operation and forced garbage collection between batches.

Sampled increases over baseline:

| Metric | Increase |
| --- | ---: |
| RSS | 0.50 MiB |
| Heap | 0.05 MiB |
| External memory | 0.13 MiB |

Post-GC heap moved from approximately 2.76 to 2.79 MiB.

External memory moved from approximately 1.25 to 1.27 MiB, then stabilized.

RSS fell from approximately 59.8 to 55.3 MiB after four batches and remained near that level.

These sparse samples do not establish memory behavior for network, Payload, or long-running production workloads.

### Signed HTTP delivery

The local HTTP workload used real loopback receivers with Standard Webhooks verification, CloudEvents parsing, and a small application callback.

It includes serialization, signing, loopback network delivery, signature verification, parsing, and callback execution.

Sender and receivers shared a process. CPU and memory measurements are process-wide.

Each scenario used five warmups.

The ten-event single-target workload was repeated 11 times with 50 measured dispatches per repetition.

| Workload | Median dispatch | p95 | Throughput | Process CPU/op |
| --- | ---: | ---: | ---: | ---: |
| One event, one target; 100 measured | 1.228 ms | 2.310 ms | 686.8 ops/s | 2.480 ms |
| Ten events, one target; 11 × 50 measured | 0.786–1.276 ms | 1.352–2.542 ms | 690–1,056 ops/s | 1.047–1.784 ms |
| Ten events, three targets; 30 measured | 2.444 ms | 3.948 ms | 358.1 ops/s | 3.540 ms |
| Four concurrent single-event dispatches; 100 measured | 1.946 ms | 2.713 ms | 1,597 ops/s overall | 2.919 ms |

Throughput is measured in dispatch operations, not individual events.

Across the workloads, receivers recorded 865 HTTP requests and 6,625 events, including warmups.

#### HTTP workload memory

| Metric | Sampled increase |
| --- | ---: |
| RSS | 26.3 MiB |
| Heap | 2.19 MiB |
| External memory | 2.17 MiB |

Post-GC heap increased across ordered scenarios from 3.26 to 3.62 MiB.

External memory increased from 2.03 to 2.28 MiB, while RSS fluctuated.

This bounded same-process workload does not establish long-running service behavior or prove a memory leak.

### Production Next.js cache invalidation

The production fixture used a packed candidate package and a production Next.js build.

Each run included five warmups and 30 measured cycles.

Each cycle:

1. Delivered a signed webhook matching a before/after cache rule.
2. Performed subsequent cache reads.
3. Verified returned content after invalidation and regeneration.

A webhook response alone was not counted as cache success.

The fixture excludes Payload and PostgreSQL.

Across seven runs:

| Metric | Observed range |
| --- | ---: |
| Delivery plus regeneration median | 9.99–19.01 ms |
| Delivery plus regeneration p95 | 11.46–29.44 ms |

One CPU-instrumented packed-candidate run measured:

| Metric | p50 | p95 |
| --- | ---: | ---: |
| Handler response | 3.44 ms | 4.32 ms |
| Handler process CPU | 0.51 ms | 0.85 ms |
| Cache reads and regeneration | 8.14 ms | 10.01 ms |
| Complete measured cycle | 11.45 ms | 13.49 ms |

The complete measured cycle achieved 87.3 cycles/s.

These figures show variation between individual runs. The component medians are not additive guarantees.

#### Production fixture memory

Sampled driver-process increases:

- RSS: 16.4 MiB.
- Heap: 5.70 MiB.
- External memory: 2.31 MiB.

The Next.js server's sampled RSS high-water mark was 138.4 MiB from a 122.7 MiB baseline.

These are observations of a bounded production fixture, not a general deployment memory requirement.

The packed-candidate measurements are not attributable to the published `0.4.0` artifact.

### Isolated microbenchmarks

The isolated baseline used Bun 1.4.4 on Linux x64 with eight exposed logical CPUs.

Each case included 100 warmups and 100 rounds of 100 operations against synthetic data.

| Operation | Median | p95 |
| --- | ---: | ---: |
| Serialize one CloudEvent | 0.735 µs | 2.169 µs |
| Serialize ten-event batch | 4.467 µs | 13.033 µs |
| Serialize 100-event batch | 46.557 µs | 61.649 µs |
| Validate Resource Change V1 | 0.871 µs | 1.618 µs |
| Standard Webhooks signing | 8.155 µs | 23.622 µs |
| Standard Webhooks verification | 10.658 µs | 31.487 µs |
| Standard Schema async wrapper | 1.144 µs | 3.451 µs |

These function-level measurements exclude complete Payload requests, real HTTP connections, and cache regeneration.

### Earlier historical PostgreSQL measurements

An earlier candidate report recorded:

| Nominal injected RTT | Native median | Producer median | Native p95 | Producer p95 | Median overhead |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 ms | 13.49 ms | 15.87 ms | 20.06 ms | 24.23 ms | +2.38 ms / 17.6% |
| 2 ms | 37.94 ms | 46.07 ms | 48.09 ms | 53.56 ms | +8.13 ms / 21.4% |
| 5 ms | 73.91 ms | 90.53 ms | 99.84 ms | 133.15 ms | +16.62 ms / 22.5% |
| 10 ms | 137.40 ms | 165.36 ms | 179.27 ms | 258.42 ms | +27.96 ms / 20.3% |

The native and configured variants executed 10 and 12 SQL statements respectively.

A separate earlier profile reported 1.73–1.79 ms client-observed duration for the public-read pair, and 0.05–0.08 ms server execution per read.

The original raw samples and temporary proxy source for this earlier experiment are not available in the current repository tree.

These results are historical report values. They are not independently replayable or directly comparable to the later reproducible RTT experiment.

## Reproduction

Run benchmarks from a repository checkout with dependencies installed.

The npm distribution does not include benchmark scripts or raw measurement data.

### In-process and HTTP workloads

```sh
bun run performance:baseline
bun run performance:api
bun run performance:receiver
bun run performance:http
```

To compare two versions, check out both and alternate the same command between them; single runs on a shared host vary widely.

The HTTP runner creates and closes its loopback receivers.

### PostgreSQL RTT workload

Use an isolated, disposable PostgreSQL database.

Never point benchmark or test fixtures at production data.

```sh
export CACHE_INVALIDATION_POSTGRES_URL='postgres://USER:PASSWORD@127.0.0.1:5432/DISPOSABLE_DATABASE'

bun run performance:postgres-rtt
```

Run an individual nominal latency case:

```sh
bun run performance:postgres-rtt --rtts=5
```

Use `--rtts=0` for the direct local database case.

The current runner is `scripts/performance-postgres-rtt.ts`.

The controlled stream-delay proxy is `scripts/postgres-rtt-proxy.ts`.

The runner reports mutation samples, SQL profiles, separate server execution measurements, and sampled memory.

A new run is a new measurement of the checked-out implementation. Record its own commit, package version, environment, and artifact identity where applicable.

### PostgreSQL concurrency and profiling

The repository includes a local disposable PostgreSQL development fixture.

```sh
bun run db:up
```

Run the focused profiling test:

```sh
CACHE_INVALIDATION_POSTGRES_URL='postgres://cache_dev:cache_dev_only@127.0.0.1:55431/cache_invalidation_dev' \
  bun test --timeout=90000 \
  --test-name-pattern='profiles PostgreSQL mutation SQL separately from interleaved latency samples' \
  tests/integration/transaction-postgres.int.test.ts
```

When finished with the task-owned database:

```sh
bun run db:down
```

Do not stop a database being used by unrelated work.

### Production cache fixture

See the [playground instructions](example/README.md) for local production preview.

Packed-package consumer verification is available through:

```sh
bun run test:consumer-smoke
```

This command builds the package and exercises consumer fixtures, including real production Next.js cache behavior.

The transaction/cache race fixture is located at:

```text
example/payload/scripts/verify-transaction-cache-race.ts
```

Correctness verification and performance measurement are separate activities.

## Correctness verification

The published `0.4.0` release had successful release, CI, and CodeQL workflow runs.

The release verification record reports focused PostgreSQL correctness verification of 11 tests with 95 assertions. The broader profiling test timed out and is not a passing verification result.

The historical production verification record covers automatic pre-commit race reproduction, explicit post-commit invalidation, rollback preservation, localized route changes, shared category dependencies, and independent cache negative controls. The supporting evidence files are available in Git history, not in the current repository tree.

These checks establish behavior under the exercised fixtures. They do not establish production latency guarantees, geographically remote database performance, or multi-instance coordination.

No complete raw performance dataset for the exact published `0.4.0` artifact is available or established by the retained history.
