# Polling, listing, clean-up and boot on a large store

Branch `perf/2026-12` against `origin/main` (`e433e26`, core 1.3.0). The cost of a step was the subject of
the previous round (`results-1x-optimization.md`); this one is about what the library does around the
steps, which that round did not measure and which grows with the number of runs a store holds.

## Setup

Postgres 17, MySQL 8.4 in containers of this run's own, Node 24.22, a shared 8-core machine.
`bench/scale/scale.mjs` seeds one database through the store under test (30,000 finished runs with three
checkpoints each, 5,000 suspended runs of a workflow with an `executionTimeout` none has reached, 1,000
`blocked` runs due in a month, 300 runs in `ctx.waitForRun` on unfinished ones), then calls each operation
of an engine with nothing to do. Statements, rows and buffers are the server's own counters and are the
evidence here; they are exact, and do not depend on the load of the machine.

    node bench/scale/ab.mjs --builds base=../perf-2026-12-base,new=. --targets drizzle/postgres --rounds 5

## Results

**SQL statements per call**, base → branch:

| operation | drizzle/postgres | typeorm/postgres | mikro/postgres | prisma/postgres | typeorm/mysql | mikro/mysql | prisma/mysql |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `resumeDueTimers` | 2 → 2 | 2 → 2 | 4 → 2 | 4 → 2 | 2 → 2 | 4 → 2 | 4 → 2 |
| `sweepTimeouts` | 1 → 1 | 1 → 1 | 11 → 1 | 11 → 1 | 1 → 1 | 11 → 1 | 11 → 1 |
| `sweepRunWaits` | 601 → 2 | 601 → 2 | 601 → 2 | 601 → 2 | 601 → 2 | 601 → 2 | 601 → 2 |
| `nextDueAt` | 2 → 2 | 2 → 2 | 4 → 2 | 4 → 2 | 2 → 2 | 4 → 2 | 4 → 2 |
| newest 50 runs | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2\* | 1 → 1 | 2 → 2 | 2 → 2\* |
| newest 50 completed | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2\* | 1 → 1 | 2 → 2 | 2 → 2\* |
| `workerHealth` | 6301 → 14 | 6301 → 14 | 6314 → 14 | 6314 → 14 | 6301 → 14 | 6314 → 14 | 6314 → 14 |
| `purgeRuns`, 500 runs | 1009 → 11 | 1008 → 10 | 1009 → 11 | 1009 → 11 | 1008 → 10 | 1009 → 11 | 1009 → 11 |

**Rows the server returned per call (Postgres)**, base → branch:

| operation | drizzle/postgres | typeorm/postgres | mikro/postgres | prisma/postgres |
| --- | --- | --- | --- | --- |
| `resumeDueTimers` | 1000 → 0 | 1000 → 0 | 2000 → 0 | 2000 → 0 |
| `sweepTimeouts` | 5000 → 0 | 5000 → 0 | 10000 → 0 | 10000 → 0 |
| `sweepRunWaits` | 900 → 300 | 900 → 300 | 900 → 300 | 900 → 300 |
| `nextDueAt` | 1000 → 0 | 1000 → 0 | 2000 → 0 | 2000 → 0 |
| newest 50 runs | 50 → 50 | 50 → 50 | 100 → 100 | 100 → 100\* |
| newest 50 completed | 50 → 50 | 50 → 50 | 100 → 100 | 100 → 100\* |
| `workerHealth` | 6300 → 6300 | 6300 → 6300 | 12600 → 6300 | 12600 → 6300 |
| `purgeRuns`, 500 runs | 3000 → 3000 | 2500 → 2500 | 3000 → 3000 | 3000 → 3000 |

**Buffers touched per call (Postgres, 8 kB each)**, base → branch:

| operation | drizzle/postgres | typeorm/postgres | mikro/postgres | prisma/postgres |
| --- | --- | --- | --- | --- |
| `resumeDueTimers` | 177 → 4 | 177 → 4 | 340 → 4 | 342 → 4 |
| `sweepTimeouts` | 721 → 721 | 721 → 721 | 1561 → 721 | 1560 → 721 |
| `sweepRunWaits` | 3609 → 112 | 2706 → 112 | 2405 → 111 | 2111 → 112 |
| `nextDueAt` | 177 → 4 | 177 → 4 | 340 → 4 | 345 → 7 |
| newest 50 runs | 5144 → 102 | 5143 → 116 | 5192 → 139 | 128 → 210\* |
| newest 50 completed | 5144 → 2975 | 5143 → 2985 | 5236 → 3061 | 3095 → 3126\* |
| `workerHealth` | 24134 → 907 | 24117 → 1015 | 21046 → 938 | 21005 → 988 |
| `purgeRuns`, 500 runs | 7378 → 3700 | 6718 → 3025 | 8374 → 3182 | 8047 → 4362 |

**kB sent to the client per call (MySQL)**, base → branch:

| operation | typeorm/mysql | mikro/mysql | prisma/mysql |
| --- | --- | --- | --- |
| `resumeDueTimers` | 1123 → 4 | 1140 → 2 | 1140 → 5 |
| `sweepTimeouts` | 5597 → 2 | 5684 → 0 | 5669 → 1 |
| `sweepRunWaits` | 1211 → 15 | 1069 → 14 | 1852 → 24 |
| `nextDueAt` | 1123 → 4 | 1140 → 2 | 1140 → 5 |
| newest 50 runs | 9 → 9 | 10 → 10 | 12 → 12\* |
| newest 50 completed | 106 → 106 | 107 → 107 | 110 → 110\* |
| `workerHealth` | 19315 → 88 | 15139 → 90 | 28281 → 274 |
| `purgeRuns`, 500 runs | 2273 → 1049 | 1866 → 1054 | 3255 → 1142 |

\* Prisma's schema comes from this checkout in both builds, so its base already has the new index; the
listing gains there what the other stores show, once the index is migrated.

### Wall-clock time per call, ms

Base → branch, median [min–max] of 5 interleaved rounds under the machine's bench lock, each round the
median of three calls.

| operation | drizzle/Postgres | TypeORM/MySQL |
| --- | --- | --- |
| `resumeDueTimers` | 14.2 [11.5–21] → 2.2 [1.5–2.8] | 16.8 [12.7–22.6] → 0.8 [0.7–1] |
| `sweepTimeouts` | 63.7 [58–68.5] → 2.7 [1.7–3.8] | 59.4 [51.4–72.3] → 14.3 [13.5–16.6] |
| `sweepRunWaits` | 116.9 [84–215.2] → 5.7 [3.7–8.8] | 155.4 [144.6–186.2] → 5.4 [4.6–8.5] |
| `nextDueAt` | 13.8 [9–14.7] → 2.4 [1.4–2.8] | 9.9 [9.5–11.1] → 0.8 [0.5–1.5] |
| newest 50 runs | 16.7 [14.8–18] → 1.4 [1.2–2.5] | 307.9 [285.8–396.9] → 0.8 [0.7–0.9] |
| newest 50 completed | 15.4 [14.4–19.1] → 4.9 [2.8–5.9] | 242.1 [216.4–262.7] → 16.3 [14.9–20.6] |
| `workerHealth` | 1915.3 [1705.6–2588.3] → 54 [34.5–60] | 1438.5 [1067.8–1746.7] → 50 [46.8–85.2] |
| `purgeRuns`, 500 runs | 370.9 [317.9–440.5] → 35.4 [31.7–49.2] | 376.5 [300.6–500.6] → 129.2 [106.4–152.6] |
| `runFacets` | 13.8 [9.6–14.3] → 15.2 [12.9–21.6] | 154.6 [134.6–203.8] → 215.1 [168.7–235.8] |
| retention by age, 500 runs | 17 [14.8–19.9] → 21.3 [17.4–41.8] | 372 [101.9–441] → 293.5 [251.1–427.6] |
| the same, all finished statuses | 31 [26.2–46.1] → 33.7 [31.9–41.1] | 275.9 [67.6–354] → 332.9 [213.6–371.1] |
| retention by count, 500 runs | 34.9 [33.6–51.1] → 42.7 [40.2–72.6] | 174.5 [158.8–266.1] → 218.8 [175.3–399.4] |

The last four rows are not improvements. `runFacets` on MySQL and most retention passes have a slower median
with overlapping ranges; deleting a run now also removes an entry from the new index.

### Boot on a current schema while a transaction holds writes on the runs table

| | base | branch |
| --- | --- | --- |
| drizzle/Postgres, another session's write transaction open for 1.5 s | waits for it: 1,523 ms | does not wait |
| TypeORM/Postgres, `lock_timeout` 2 s, transaction never ends | 12.1 s (six lock waits given up) | under 2 s, no lock wait |
| MikroORM | already skipped by its fingerprint | same |

While base waited, new writes to those tables queued behind it.

### Signals

300 pairs of concurrent calls per store, base → branch:

| | both took the same waiter | one of the two threw | statements per take |
| --- | --- | --- | --- |
| TypeORM Postgres / MySQL / SQLite | 296 / 296 / 300 → 0 | 0 → 0 | 2 → 2 |
| MikroORM Postgres / MySQL / SQLite | 295 / 297 / 300 → 0 | 0 → 0 | 4 → 2 (Postgres, SQLite) |
| Prisma Postgres / MySQL / SQLite | 0 / 277 / 0 → 0 | 300 / 23 / 300 → 0 | 2 / 5 / 2 → 2 / 5 / 2 |
| drizzle SQLite | 300 → 0 | 0 → 0 | 2 → 1 |
| drizzle Postgres | 0 → 0 | 0 → 0 | 1 → 1 |

Two runs starting to wait on one token at once: one failed in 299 of 300 pairs on TypeORM/Postgres, 295 on
TypeORM/MySQL and 286 on Prisma/MySQL; none now. TypeORM writes a waiter in 1 statement, not 4.

### Per workflow (`bench/matrix/scenarios.mjs`, SQL statements per workflow)

| | drizzle/pg | typeorm/pg | typeorm/mysql | mikro/pg |
| --- | --- | --- | --- | --- |
| 5 dispatched steps | 38 → 38 | 38 → 38 | 48 → 48 | 38 → 38 |
| 5 local steps | 23 → 23 | 23 → 23 | 23 → 23 | 23 → 23 |
| 5 local steps, `trackStepStart: { afterMs: 1000 }` | 23 → 18 | | | |
| 1 signal wait | 23 → 23 | 27 → 24 | 28 → 25 | 26 → 24 |
| 2 children in turn | 65 → 65 | 73 → 67 | 75 → 69 | 71 → 67 |

## What it costs

The two indexes add WAL on Postgres (drizzle): 10.4 → 11.0 kB per workflow of five dispatched steps
(+5.6%), 4.3 → 4.7 kB per workflow of one signal wait (+8.8%).

## What did not improve

- **Dispatched steps**: the same statements as before. That was the previous round.
- **Replay without the in-memory continuation**: rows read per step grow with the run's history (31, 106
  and 406 per step at 50, 200 and 800 steps), which is what replaying means; engine CPU per step goes from
  1.7 to 3.1 ms. With the default sticky continuation it is flat: 5 statements and 5 rows per step at any
  length (`bench/scale/history.mjs`).
- **Idle Redis traffic**: about one command a second for an engine and a worker with five step queues.
- **`runFacets` / `countRuns`** still read every matching run. **Retention** on TypeORM, MikroORM and
  Prisma still scans the finished runs (no `(status, updated_at)` index), once per `sweepInterval`.
- **The owed-lifecycle listing on MySQL** still scans the finished runs every 10 s (no partial index).
- **`sweepTimeouts`** still reads the in-flight index entries of the workflow in the database, and MySQL
  sometimes prefers a table scan for it. An index with `created_at` in it fixes both; it is on
  `perf/next-major`, because it replaces an existing index.

## Upgrade notes

- Rolling deploy: safe. No stored-format or wire change; the Python and Adonis workers are unaffected.
- With `autoSchema`, drizzle/Postgres, TypeORM and MikroORM create the indexes at boot; on Postgres with
  `CREATE INDEX CONCURRENTLY`, one at a time, and a failure is a warning and tried again on the next boot.
- Prisma: add `@@index([createdAt, id], map: "durable_workflow_runs_created_at_idx")` to
  `DurableWorkflowRun`, and on Postgres also
  `@@index([token(ops: raw("text_pattern_ops"))], map: "durable_signal_waiters_token_prefix_idx")` to
  `DurableSignalWaiter` (a comment in `prisma/schema.prisma`, since other providers reject it); then migrate.
- drizzle on SQLite:

      CREATE INDEX IF NOT EXISTS durable_workflow_runs_created_at_idx ON durable_workflow_runs (created_at, id);

- With `autoSchema` off on Postgres:

      CREATE INDEX CONCURRENTLY IF NOT EXISTS durable_workflow_runs_created_at_idx
        ON durable_workflow_runs (created_at, id);
      CREATE INDEX CONCURRENTLY IF NOT EXISTS durable_signal_waiters_token_prefix_idx
        ON durable_signal_waiters (token text_pattern_ops);

- Custom stores: the new `StateStore` methods and `RunQuery` fields are optional. `takeSignalWaiter` and
  `takeBufferedSignal` must hand a row to one caller only, and concurrent `putSignalWaiter` calls for one
  token must both succeed; the shared contract now checks it.
