# Historical Payload/PostgreSQL mutation report

This report preserves the measured values from an earlier candidate. Its raw samples and temporary proxy source were not retained, so these numbers cannot be independently replayed or treated as a current-candidate comparison.

| Injected PostgreSQL RTT | Native median | Producer median | Native p95 | Producer p95 | Median overhead |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 ms | 13.49 ms | 15.87 ms | 20.06 ms | 24.23 ms | +2.38 ms / 17.6% |
| 2 ms | 37.94 ms | 46.07 ms | 48.09 ms | 53.56 ms | +8.13 ms / 21.4% |
| 5 ms | 73.91 ms | 90.53 ms | 99.84 ms | 133.15 ms | +16.62 ms / 22.5% |
| 10 ms | 137.40 ms | 165.36 ms | 179.27 ms | 258.42 ms | +27.96 ms / 20.3% |

Each point was one interleaved run of 100 native and 100 configured Payload mutations, with five warmups per variant. The run used Bun 1.4.4, Payload 3.94.1, PostgreSQL 17.6, WSL2 Linux, an Intel Core i3-10105 and 8 exposed CPUs. It used a local disposable database and included transaction commit; HTTP delivery, signing and consumer processing were excluded. Native mode ran 10 SQL statements; configured mode ran 12.

The extra statements were the previous and current public representation reads using anonymous Payload access control, `overrideAccess: false`, depth zero, hidden fields disabled and the active transaction. A separate profile reported 1.73–1.79 ms total client-observed duration for the pair; `EXPLAIN ANALYZE` reported 0.05–0.08 ms server time per read. Client time includes more than server execution and should not be added directly to mutation medians.

The injected latency used an unrecoverable loopback TCP stream-delay proxy. It was not a geographic network measurement. The samples are historical report values, not retained raw data.
