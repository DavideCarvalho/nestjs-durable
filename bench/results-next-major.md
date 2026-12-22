# Next major: breaking performance changes

Branch `perf/next-major`, on top of `perf/2026-12`; its baseline here is that branch. One round of counts per
store (`bench/matrix/scenarios.mjs local`, `bench/scale/scale.mjs` with 30,000 finished and 5,000 in-flight
runs). Counts are the server's own. No wall-clock claim is made: it was not measured under the bench lock.

## 1. `trackStepStart` defaults to `{ afterMs: 1000 }` (was `true`)

A local step that finishes within a second writes its result only.

| Five local steps, SQL statements per workflow | 1.x | next |
| --- | --- | --- |
| drizzle/Postgres, TypeORM/MySQL, MikroORM/Postgres | 23 | 18 |

**Breaks:** code that reads a `running` checkpoint of a step younger than a second. A crash within that
second leaves no row for the step, so a changed workflow body is not reported as non-deterministic at that
position. `step.started` still fires at once. A custom store without
`insertCheckpointIfAbsent` shows no `running` checkpoint at all. **Migrate:** `trackStepStart: true` restores 1.x.

## 2. `(workflow, status, created_at)` replaces `(workflow, status)` on the runs table

| `sweepTimeouts`, nothing overdue | 1.x | next |
| --- | --- | --- |
| drizzle and TypeORM on Postgres, buffers touched | 721 | 3 |
| TypeORM/MySQL, InnoDB rows read | 5,000 | 0 |
| MikroORM/MySQL, InnoDB rows read | 5,000 | 4 |

Listing one workflow's runs did not improve.

**Breaks:** the old index is gone from the schema, so a migration tool drops it. `autoSchema` creates the
new one and never drops anything; drop the old one by hand, or every write maintains both:

    DROP INDEX CONCURRENTLY IF EXISTS durable_runs_workflow_status_idx;           -- drizzle, TypeORM
    DROP INDEX CONCURRENTLY IF EXISTS durable_workflow_runs_workflow_status_idx;  -- MikroORM, Prisma

## Not done

- **Lease, start and history in one statement** (`beginTurn` in the sibling Adonis library), and a step's
  row written with the suspend. The largest saving left per step; it needs its own crash-test round.
- **Grouped BullMQ task queues by default.** Workers from before `taskQueues` would not see the tasks.
- **`(status, updated_at)` for retention** on TypeORM, MikroORM and Prisma: another index on every write.
