# @dudousxd/nestjs-durable-transport-db

## 1.0.1

### Patch Changes

- [#507](https://github.com/DavideCarvalho/nestjs-durable/pull/507) [`3acbcb3`](https://github.com/DavideCarvalho/nestjs-durable/commit/3acbcb3c114d1b77160afbda04593696597c027b) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Performance, on every store, dialect and transport. No stored-format change, no breaking change; safe to roll out across instances of mixed versions. Measured results are in `bench/results-1x-optimization.md`.
  
  - Engine: a fresh local step reads no checkpoint; a turn's settle releases its lease in the same write; a post-turn re-drive waits for a result settling on the same instance instead of racing it; a run leased for its turn by `runPending` is not leased again; a turn's wake reads ride its lease take and its post-suspend look.
  - `StateStore` gains two optional methods, `tryLockRunAndGetWithEvents` and `listEventIdsAndSettledSeqs`, used when a store has them (all four bundled stores do, on every dialect). The shared store contract in `@dudousxd/nestjs-durable-testing` covers them.
  - SQLite: settle-and-read, insert-if-absent and batched claim on all four stores. drizzle and MikroORM run the per-step statements as constant SQL on cached better-sqlite3 prepared statements; Prisma as constant raw SQL (its query compiler skipped). A Prisma/SQLite run read now handles a JSON column holding a scalar.
  - MikroORM on MySQL: the per-step statements as constant SQL on the ORM's own mysql2 pool, written exactly as the ORM writes them; the checkpoint upsert no longer reads the row back. Off when MikroORM logs queries, inside a MikroORM transaction, and with an `onCreateConnection`/`onReserveConnection` hook or a password callback.
  - `transport-db`: a worker runs a fresh claim without re-checking it, settles in one statement on Postgres, and retries a task insert or a settle rolled back as a deadlock (MySQL).
  - `transport-bullmq`: a step that settles within a second announces no start.

## 1.0.0

### Major Changes

- [#503](https://github.com/DavideCarvalho/nestjs-durable/pull/503) [`8b7c3bf`](https://github.com/DavideCarvalho/nestjs-durable/commit/8b7c3bff743db21c755b38b60b98cbb5486b9a7c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Refresh dependencies to their latest versions and promote every package still at 0.x to 1.0.0.

## 0.5.0

### Minor Changes

- [#460](https://github.com/DavideCarvalho/nestjs-durable/pull/460) [`4cdf724`](https://github.com/DavideCarvalho/nestjs-durable/commit/4cdf7240c142c2da717ae79858e821cb555b0f1a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - New `schema` option: keep the durable tables in a database schema of their own (on MySQL, a database)
  while your app stays in `public`. Every statement names it (`"durable"."durable_workflow_runs"`), so it
  works behind PgBouncer in transaction mode; don't use `search_path` for this.

  - Drizzle (Postgres): `new DrizzlePgStateStore(db, { schema })`, with your drizzle-kit tables from
    `durablePgTables(schema)`. `durablePgDdl(schema)` is the DDL for a hand-written migration. The SQLite
    `DrizzleStateStore` throws when `schema` is set.
  - TypeORM and MikroORM: `durableEntities({ schema })` plus the store's `schema` option (Postgres and
    MySQL). A store whose `schema` doesn't match the entities fails with a message naming the fix.
  - Prisma (Postgres): `new PrismaStateStore(prisma, { schema })` with `@@schema` on the durable models.
    It throws on MySQL (Prisma has no `@@schema` there) and SQLite.
  - `DbTransport`: `new DbTransport({ ..., schema })`.

  Auto-schema creates the schema when it is missing. Catalog lookups, the heal's advisory lock and
  MikroORM's marker table all use the configured schema. Without `schema`, every statement is the same
  as before. The name must be a plain identifier of at most 63 characters.

## 0.4.0

### Minor Changes

- [#458](https://github.com/DavideCarvalho/nestjs-durable/pull/458) [`196b2d2`](https://github.com/DavideCarvalho/nestjs-durable/commit/196b2d26006898943468ced8336bde3ae128caf4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Require Node.js 24 or newer: `engines.node` is now `>=24` (was `>=20`, `>=22`, or unset). CI tests on Node 24 and 26, and builds and releases on Node 24. Upgrade Node, then the packages.

  Removed, with no alias (see the docs' Upgrading page):

  - `@dudousxd/nestjs-durable-core`: `RunSchedulesOptions.sleep`, which was no longer called, and the `InternalWorkflowCtx` type (use `WorkflowCtx`).
  - `@dudousxd/nestjs-durable`: `@DurableStep` (use `@Step`), `@OnEvent` (use `@OnDurableEvent`), and `@Workflow({ inputSchema })` (use `input`).
  - `@dudousxd/nestjs-durable-dashboard`: `RUN_GATEWAY`.

  Still exported, deprecated, because published releases of sibling packages import them: `RUN_GATEWAY` from `@dudousxd/nestjs-durable` (it is the `RunGateway` class), and `STATE_STORE`, `TRANSPORT` and `DURABLE_OPTIONS` from `@dudousxd/nestjs-durable-core` (`DurableModule` binds them to the same instances as the `*_CANONICAL` tokens). New code should inject `RunGateway` and the `*_CANONICAL` tokens.

  Fixed: the dual ESM/CJS packages could publish without `index.d.cts`. Their ESM and CJS tsup builds run in parallel, and the cleaning one's declaration step deleted the other's output. `dist` is now cleaned once, before both builds. `@dudousxd/nestjs-durable-eslint-plugin` exports `meta` as a named export too, so an ESM `import durable from …` of the CommonJS plugin carries it.

## 0.3.2

### Patch Changes

- [#423](https://github.com/DavideCarvalho/nestjs-durable/pull/423) [`6b24c80`](https://github.com/DavideCarvalho/nestjs-durable/commit/6b24c80e8e9a01f187a86ed5214870690a1b389b) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A wide step fan's results are applied at the rate its steps finish, instead of piling up on the results queue while the workers sit idle.

  - **The results consumers take many results at once.** The engine settles one run's waiting results together (one `saveCheckpointsIfPending` per batch of up to 256), but a batch can only hold the results the transport has handed over. BullMQ handed over `resultConcurrency` results per instance (default 1), and the SQS and SQL transports one at a time, so a 40,000-step fan was settled a handful of results per write, each write followed by a barrier `COUNT` over the whole fan. The BullMQ results consumer now works on up to 512 results at once per instance; the SQS transport runs eight receive loops that each hand over every message of a receive at once; the SQL transport claims rounds of up to 256 result rows, hands them over at once, deletes the settled ones in one statement, and claims the next round while one runs (up to 512 in flight). A result is still acknowledged only after its write committed.
  - **A step fan's barrier is read once a backlog drains, not once per batch.** A batch with another of the fan's results already queued behind it on the same instance leaves the barrier to that result, which reads it once its own batch is written (as a settle, or as a redelivery of a settled step). Under a backlog the fan's barrier is read about once per instance instead of once per batch, and the parent still wakes once per settled wave.
  - **A batch reads its checkpoints with one query.** The new optional `StateStore.getCheckpoints(runId, seqs)` reads one run's checkpoints at many seqs at once; the engine reads a batch's checkpoints through it instead of one `getCheckpoint` per result, which on a connection pool of 10 queued each read behind the batch's others. Every bundled store implements it (MikroORM, TypeORM, Prisma, Drizzle on SQLite and Postgres, and the in-memory and codec stores); a store without it keeps one read per result. The shared store contract checks it.
  - **The MikroORM store writes a batch in a few statements.** `saveCheckpointsIfPending` locks the batch's still-`pending` rows with one `SELECT … FOR UPDATE`, decides each entry against them in order, and writes the winners with one upsert per 500 rows, instead of one conditional `UPDATE` per entry inside the transaction.
  - **The TypeORM, Prisma and Drizzle (SQLite) stores write a batch in a few statements too.** TypeORM locks the still-`pending` rows with one `SELECT … FOR UPDATE` and writes the winners with one upsert per 500 rows. Prisma, which has no multi-row conditional update, reads them, deletes the still-`pending` ones and re-creates them with `createMany`; a row settled by someone else in between rolls the batch back and the engine settles it row by row. Drizzle on SQLite reads them and upserts the winners in its one writing transaction. Prisma's `registerChildWaits` replaces a child fan's waiters and placeholders the same way, instead of one upsert per row, which on MySQL ran a 500-child fan past Prisma's 5 s transaction timeout. The store contract checks it, with a statement counter, on SQLite and on real Postgres and MySQL.
  - **The dispatching turn sends a fan in bulk.** New optional `StateStore.saveCheckpoints(checkpoints)` writes a fan's new `pending` checkpoints in one call (a few statements, one transaction) instead of one `saveCheckpoint` per step: every bundled store implements it and the store contract checks it. New optional `Transport.dispatchMany(tasks)` sends the fan's tasks in a few broker calls: BullMQ `addBulk` (500 jobs a call, four in flight), SQS `SendMessageBatch` (ten a call, ten in flight), the SQL transport one multi-row insert per 200 tasks. A transport without it, or a batch it refuses, gets one `dispatch` per task. In the MySQL harness below, the dispatching turn of a 20,000-step fan takes about 4 s instead of about 45 s, and a 40,000-step fan about 7 s.
  - **Two instances that see a fan's barrier open at once run one parent turn, not two.** The one that could not take the run's lease keeps its wake tagged with the fan; the turn holding the lease drops a kept wake for a fan it read settled at least that far, instead of running the parent again. A turn that runs while a fan is out no longer re-reads each pending step of it either: such a turn costs a fixed number of store calls.
  - **A wake kept for a turn survives the instance that looks at it going down.** A wake that finds the run leased by a turn on another instance is kept as a buffered event, and it is now deleted only once a turn that started after it has settled, instead of being taken by the instance that looks at it. The instance that decides to run the turn for it first brings the run's timer forward to when its own hold on the run would lapse, and the instance that kept the wake does the same for the holder's lease. A turn that suspends while a wake it did not see is kept also keeps the run due by its lease's end, since its suspension overwrites the timer the keeping instance set. So if either goes down before the turn runs, any instance's timer poll resumes the run then, instead of its reconcile wake (5 minutes by default). Wakes kept as buffered signals by an older engine are still taken.
  - `resultConcurrency` on `BullMQTransport` now only raises the limit above 512; there is no need to set it for wide fans.
  - The new shared contract `runStepFanResultsContract` checks, for a transport, that a `ctx.all` / `ctx.allSettled` step fan (with and without `concurrency`) whose results back up on the broker is settled over two instances in batches, every step once, with O(1) parent turns per wave. It also checks that a transport with `dispatchMany` sends the fan's steps through it. It runs against BullMQ (Redis), the SQL transport (Postgres and MySQL), SQS (ElasticMQ) and the in-memory transport.
  - An opt-in throughput harness (`packages/store-mikro-orm/src/fan-throughput.harness.db.spec.ts`, `DURABLE_HARNESS=1 pnpm test:db …`) runs a wide fan on MikroORM over MySQL and BullMQ over Redis across several instances and prints where the time went.

## 0.3.1

### Patch Changes

- [#417](https://github.com/DavideCarvalho/nestjs-durable/pull/417) [`27354f0`](https://github.com/DavideCarvalho/nestjs-durable/commit/27354f0073f78ce524a8d709fc44d1a4e1e4ee57) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A wake that lands while its run's turn is still executing on another instance is no longer lost until the run's `reconcileMs` wake (5 minutes by default).

  - **The wake is kept for the turn.** A wake that cannot take the run's lease because a turn of the run is executing elsewhere (a signal, a child's completion, a step result) records a durable request, and the instance running that turn takes it after it releases the lease and runs the next turn. Before, the instance that received the wake looked again once, found the turn still running and gave up. Runs waiting on a fan of children were covered by a re-check after the turn, but a run waiting on a signal, or on a `ctx.child` whose completion had been overwritten, waited for its reconcile wake.
  - **`ctx.child` writes its timeline placeholder before it starts the child.** A child that finished before the placeholder was written had its completion overwritten by it, and the parent then saw the child as still running.
  - The shared run-dispatch contract (`runRunDispatchContract`) checks a child's completion, a fan's completions and a signal landing mid-turn on the other instance, for every transport.
  - **The SQL transport retries a statement the database rolled back to break a deadlock** (`ER_LOCK_DEADLOCK` on MySQL, `40P01` on Postgres) when it queues, takes or deletes a run, and queues a batch in run-id order. Queueing a batch while another instance took or deleted the same runs could deadlock on MySQL: the starts then waited for the next poll and the wakes resumed on the instance that raised them.

## 0.3.0

### Minor Changes

- [#392](https://github.com/DavideCarvalho/nestjs-durable/pull/392) [`274c0f3`](https://github.com/DavideCarvalho/nestjs-durable/commit/274c0f33ca49f5dd1c2c02b08f164b61b54d7a3f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Wide `ctx.all` fans survive crashes and scale-downs, and their children run across every instance of the deployment instead of on the one running the parent.

  - **Runs spread over the deployment.** A new optional transport capability, `Transport.dispatchRuns(runs, { namespace })` and `Transport.onDispatchedRun(handler, { concurrency, namespace })`, is a run queue every driving instance consumes. Once an engine consumes it (`engine.consumeRuns()`, which the Nest module calls on every driving operator, never on `drive: false` or a thin worker), every run it starts or re-drives goes there instead of executing on the instance that triggered it: `start`, `ctx.child` and a `ctx.all` fan's children (in bulk writes of up to 500), event and schedule triggers, `signalWithStart` and entity runners, continue-as-new, `requeue`/`retryWithInput`, `recoverIncomplete`, a freed singleton slot's next run, and the pending runs and due timers the poll finds. Each instance takes at most 256 at once; a queued run is not also announced over the control plane. A run whose queueing fails stays `pending` and the next poll queues it again, or runs it itself while the broker is down. At shutdown an instance stops taking runs and waits for the ones it holds within `shutdownTimeoutMs`. Wakes of a run (step results, signals, a child reaching its parent) still resume it where they land. BullMQ (`<prefix>-runs`, job id = run id, `addBulk`, priority), SQS (`<prefix>-runs`, `SendMessageBatch`, FIFO-aware, new `runsQueueUrl` option) and the SQL transport (`<prefix>_transport_runs`, `SKIP LOCKED`) implement it; the event-emitter transport stays in-process. Workflow code and configuration are unchanged. `runRunDispatchContract` in the testing package is the shared contract for a transport's run queue, and `InMemoryRunQueue` in core is its reference implementation.
  - **The SQL transport tolerates two instances creating its tables at once**, which Postgres reported as a unique violation that also stuck: the failed schema promise was cached for the life of the transport.

  - **A child completion that never reached its parent is delivered by the parent.** A child persists `completed`/`failed` and then notifies its parent. A crash, scale-down or store error between the two left the parent's `running` placeholder and `child:<id>` waiter behind, and the parent's reconcile wake replayed straight back to the same wait, forever. Each turn of a run now reads the children it waits on (one batched read per 500, from its `running` placeholders, or from its `child:` waiters for a remote workflow) and settles the finished ones exactly as the notification would have. The notification itself retries a store error a few times, and a graceful shutdown waits for notifications in flight.
  - **A step result whose resume was lost still resumes the run.** A redelivered result whose step had already settled was dropped, so a transport retry of a result whose resume failed, or whose instance went down after the write, left the run `suspended` on a finished step. It now resumes a `suspended` run (subject to a step fan's barrier). A resume that found the run leased by another instance looks again once that lease is free, so a holder that went down mid-turn costs one lease period. With `remoteRedispatchMs` set, a run waiting on a dispatched step parks no later than `reconcileMs` instead of on the redispatch deadline (an hour, say).
  - **One instance never runs two turns of the same run side by side.** `execute` admits an instance into a lease it already holds, so wakes landing together each ran a whole turn: the last few hundred children of a fan settling at once replayed the parent hundreds of times concurrently, each with every checkpoint loaded. Wakes that arrive while a turn executes now share one more turn after it. A 5,000-child fan on a pooled store: 509 parent turns and a 1.86 GB heap peak before, 2 turns and 22 MB after.
  - **One in-process budget of 256 per instance** covers the runs it takes off the run queue, a fan's child starts and, on a transport without a run queue, the runs it starts and those announced to it as enqueued (`engine.runEnqueued`, which the Nest timer poller now uses and which skips a run already taken). The bound is internal; there is no option to set.
  - **A cancelled child tells its parent**, like a failed or dead one: `ctx.all` / `ctx.child` fail on it, `ctx.allSettled` reports a rejected entry coded `cancelled`, and a parent's turn reconciles cancelled and dead children it never heard from. A child cancelled because its parent was does not write to the cancelled parent. A `failFast` fan keeps reporting the failure that failed it when the siblings it cancelled report back.
  - **A late child notification leaves no stray buffered completion** once the parent already settled that child on its own.
  - **Reconciling a fan on a store without `getRuns`** settles every child it could read; a child whose `getRun` failed is left to the next turn instead of deferring its whole batch of 50.
  - **Wakes go through the run queue too**: a signal, a child's completion reaching its parent, a due timer (claimed for one lease period while its wake waits), a freed singleton or queue slot, a lease that came free. `RunDispatch` carries `reason: 'start' | 'wake'` and a start's `key` (its `pending` state). Step results and decisions still resume their run where they land. **Behavior change:** while the engine consumes a run queue, `engine.signal` (and `signalWithStart`, entity operations) resolves once the wake is queued, with the run's status at that moment; use `waitForRun` for the outcome. A wake the transport refuses resumes the run locally.
  - **No dispatch is lost to deduplication**: BullMQ gives a start the job id `start-<runId>-<key>` (the scheme adonis-agora-durable uses) and a wake none, so a run that went `pending` again, or a wake, landing while its previous job is being handled is a new job. The SQL transport's upsert releases a held claim (and keeps a wake a wake); SQS delivers at least once. The shared contract checks all three.
  - **`StateStore.getRuns(runIds)`** (optional): the existing runs among the ids, in one `IN (...)` read. Every bundled store implements it, `CodecStateStore` forwards it, and the shared store contract covers it. A replaying fan uses it instead of one `getRun` per child; without it the engine falls back to `getRun`, 50 at a time.

## 0.2.2

### Patch Changes

- [#394](https://github.com/DavideCarvalho/nestjs-durable/pull/394) [`6625d13`](https://github.com/DavideCarvalho/nestjs-durable/commit/6625d13a8fa0bfabbe7573a4620f8e240350d966) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - DbTransport no longer runs a task twice when it outlives `leaseMs`, and a worker that lost its claim no longer deletes another instance's row.

  - Every claim the instance holds is renewed every `leaseMs / 3` (the running row and the rows waiting behind it), so only a crashed or event-loop-blocked worker loses its rows.
  - The task loop claims only as many rows as it has free slots. New `concurrency` option (default 1) sets how many tasks run at once.
  - Claims are stamped with a per-round token. A claim is re-checked before the handler runs, and the task row is deleted and its result written in one transaction, only while that token still holds the row. The engine deletes a result row only under its own claim token.
  - A result already waiting for the same `step_id` is replaced instead of kept, so a retry's result is never dropped.
  - New `onError` option. A throwing result handler is reported and its row re-delivered after the lease; the rest of the batch continues.
  - `instanceId` defaults to a random UUID (two instances booted in the same millisecond used to share one).
  - A failed `CREATE TABLE` (two instances racing it on a fresh database) is retried instead of breaking the transport until restart.
  - A non-finite numeric option (`NaN`, `Infinity`) falls back to its default instead of reaching the SQL as `LIMIT NaN`.

## 0.2.1

### Patch Changes

- [#333](https://github.com/DavideCarvalho/nestjs-durable/pull/333) [`6d3c877`](https://github.com/DavideCarvalho/nestjs-durable/commit/6d3c877ef7608ee7809b884c3e919716fc7b480f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The Drizzle store now runs on **PostgreSQL**, and accepts drizzle-orm 0.45.

  `@dudousxd/nestjs-durable-store-drizzle/pg` is a new entry point with a `DrizzlePgStateStore` that
  takes any drizzle Postgres db (node-postgres, postgres-js, PGlite, Neon, …). The package root is
  unchanged and stays the SQLite / libSQL store.

  - **Schema both ways.** The six `durable_*` tables ship as `pgTable`s (`durableWorkflowRuns`, …,
    bundled as `durablePgSchema`) to re-export into your drizzle-kit schema, and as idempotent DDL
    (`DURABLE_PG_DDL`, `ensureDrizzlePgDurableSchema(db)`) that `ensureSchema()` runs on boot under an
    advisory lock when `autoSchema` is on. The two are identical — `drizzle-kit push` against an
    auto-schema database reports no changes — and a real-Postgres spec pins them together.
  - **Postgres-native.** `jsonb` payloads, `timestamptz` timers, canonical column names. Leases are a
    single conditional `UPDATE … RETURNING`; `takeSignalWaiter` is one `DELETE … RETURNING`;
    `takeBufferedSignal` claims with `FOR UPDATE SKIP LOCKED`. Tag filters are jsonb containment
    (`@>`) over a GIN index, so singleton gates stay index probes.
  - **Retention and tenant scoping.** Implements `pruneTerminalRuns` (batches selected with
    `SKIP LOCKED`, terminal statuses only), so the module's `retention` option works, and `withScope`,
    so `scopeReads` confines reads to a namespace.
  - **Broker-less remote steps.** `drizzlePgExecutor(db)` plugs the drizzle db into `DbTransport`.
    `transport-db` now marks its `typeorm` peer optional, since it only ever needed the executor.

  Passes the shared StateStore contract on node-postgres and postgres-js against real Postgres.

  The drizzle-orm peer range now includes `^0.45.0`; the SQLite store is tested on 0.45.3.

## 0.2.0

### Minor Changes

- 687face: Ecosystem improvements across the durable runtime, stores, transports, and tooling.

  ### Scheduling

  - **Schedule jitter + backfill.** Cron/interval schedules can now spread fire
    times with configurable jitter to avoid thundering-herd dispatch, and missed
    occurrences (e.g. while a worker was down) can be backfilled deterministically.

  ### Cancellation

  - **Cancel-by-event.** New `cancelWhere(filter)` cancels all matching runs by a
    declarative filter, complementing single-run cancellation.

  ### Search attributes

  - **Indexed search-attribute side-table pushdown.** Equality and range queries
    over search attributes are pushed down into an indexed side-table across every
    store — TypeORM, MikroORM, Prisma, Drizzle, and the in-memory store — instead
    of scanning and filtering in application code. The side-table is re-indexed on
    update so stale attribute values stop matching.

  ### Singleton admission

  - **Backpressure + notify-on-release + `maxQueueDepth`.** Singleton admission now
    applies backpressure with a configurable `maxQueueDepth`, and waiters are
    notified on release rather than polling.

  ### Queue

  - **Priority + per-key fairness.** The work queue supports per-message priority
    together with per-key fairness so that one busy key cannot starve others.

  ### Context propagation

  - **Opaque context carrier.** Context is now propagated through an opaque carrier,
    decoupling callers from the underlying transport/trace representation.

  ### Packaging

  - **Dual ESM/CJS publish.** Packages now ship both ESM and CJS builds. Decorator
    packages are built via SWC with `legacyDecorator` + `decoratorMetadata` to
    preserve emitted metadata; `testing`, `cli`, and `eslint-plugin` remain
    CJS/ESM as appropriate by design.

  ### Testing

  - **Testcontainers-backed integration specs.** BullMQ, SQS, DB, and Prisma now
    have testcontainers-backed integration specs that run under `test:db`, plus a
    fix to the BullMQ dispatch test shape.

## 0.1.1

### Patch Changes

- Carry `startedAt` through the SQL transport so queue-wait works over it too: the results table gains
  a nullable `started_at` column, written from the worker's pickup time and surfaced on the polled
  `StepResult`. Brings the DB transport in line with BullMQ/SQS (which already forwarded it) and with
  the Python `db_runner`. The column is added to the auto-created schema; an existing
  `*_transport_results` table from a prior release should be dropped (it's transient) so it picks up
  the new column.
