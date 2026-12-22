# @dudousxd/nestjs-durable-core

## 1.4.0

### Minor Changes

- [#508](https://github.com/DavideCarvalho/nestjs-durable/pull/508) [`9e66869`](https://github.com/DavideCarvalho/nestjs-durable/commit/9e668690e7648cde2b2e2cc28ce66d4d64fef4dd) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Polling, listing, clean-up and boot on a store with many runs, and two signal races. No breaking change; safe to roll out across instances of mixed versions. Measured results are in `bench/results.md`.
  
  - Fixed: two concurrent signals for one token could both take the same waiter (or the same buffered payload) on TypeORM, MikroORM and drizzle on SQLite, and one payload was lost; on Prisma one of the two calls threw. The row's delete now decides who takes it, as on drizzle on Postgres.
  - Fixed: two runs starting to wait on one token at the same moment failed one of them on TypeORM, and on Prisma with MySQL.
  - Fixed: the execution-timeout sweep no longer overwrites the outcome of a run that settled after it was listed.
  - A poll with nothing to do costs the same however many runs are in flight: the timeout sweep lists only overdue runs, the blocked-run look only due ones, and the `ctx.waitForRun` sweep asks which runs finished in one statement instead of two per run.
  - `workerHealth` (the console's workers view, a metrics scrape) and `purgeRuns` read in batches instead of once or twice per run.
  - New index for the newest-first run listing on every store, and on Postgres one for the waiter lookup each settling run makes. `autoSchema` adds them (on Postgres without blocking writes). Prisma, and drizzle on SQLite: add them with a migration; the Prisma and Drizzle store pages list them, one of them for Postgres only. Nothing breaks without them.
  - Booting on a schema that is current takes no lock on the durable tables (drizzle on Postgres, TypeORM). It used to wait for every open write transaction and hold up new writes meanwhile.
  - `trackStepStart: { afterMs }`: checkpoint `running` only a local step still running after that long, on a store with `insertCheckpointIfAbsent`. The default stays `true`.
  - `StateStore` gains optional `listFinishedRunIds`, `listPendingStepGroups` and `listCheckpointsByNamePrefixOfRuns`, and `RunQuery` gains `createdBefore` and `wakeBefore`. A custom store without them keeps working.

## 1.3.0

### Minor Changes

- [#507](https://github.com/DavideCarvalho/nestjs-durable/pull/507) [`3acbcb3`](https://github.com/DavideCarvalho/nestjs-durable/commit/3acbcb3c114d1b77160afbda04593696597c027b) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Performance, on every store, dialect and transport. No stored-format change, no breaking change; safe to roll out across instances of mixed versions. Measured results are in `bench/results-1x-optimization.md`.
  
  - Engine: a fresh local step reads no checkpoint; a turn's settle releases its lease in the same write; a post-turn re-drive waits for a result settling on the same instance instead of racing it; a run leased for its turn by `runPending` is not leased again; a turn's wake reads ride its lease take and its post-suspend look.
  - `StateStore` gains two optional methods, `tryLockRunAndGetWithEvents` and `listEventIdsAndSettledSeqs`, used when a store has them (all four bundled stores do, on every dialect). The shared store contract in `@dudousxd/nestjs-durable-testing` covers them.
  - SQLite: settle-and-read, insert-if-absent and batched claim on all four stores. drizzle and MikroORM run the per-step statements as constant SQL on cached better-sqlite3 prepared statements; Prisma as constant raw SQL (its query compiler skipped). A Prisma/SQLite run read now handles a JSON column holding a scalar.
  - MikroORM on MySQL: the per-step statements as constant SQL on the ORM's own mysql2 pool, written exactly as the ORM writes them; the checkpoint upsert no longer reads the row back. Off when MikroORM logs queries, inside a MikroORM transaction, and with an `onCreateConnection`/`onReserveConnection` hook or a password callback.
  - `transport-db`: a worker runs a fresh claim without re-checking it, settles in one statement on Postgres, and retries a task insert or a settle rolled back as a deadlock (MySQL).
  - `transport-bullmq`: a step that settles within a second announces no start.

## 1.2.0

### Minor Changes

- [#506](https://github.com/DavideCarvalho/nestjs-durable/pull/506) [`5c190e7`](https://github.com/DavideCarvalho/nestjs-durable/commit/5c190e7cfb9f4886ad47c3fb701273b0f320f3f1) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Singleton queue controls and visibility:
  
  - `singleton.limit` may be `0` (static or answered by a dynamic limit): no new run is admitted until it grows, and holders keep their slots. A pool scaled down to zero machines can say so. `singletonAdmissionTags` accepts `0`, so every bundled store does too.
  - `singleton.maxQueueDepth` accepts a function, `(key, input) => number | Promise<number>`, resolved on each start (`resolveSingletonQueueDepth` is exported). A schedule or a remote start carries the depth resolved then; an announcement states none.
  - `engine.singletonQueue(workflow, key)` reports a key's holders, waiters, the oldest waiter with how long it has waited, and the limit.
  - New engine event `singleton.admitted` (key in `name`, wait in `queueMs`) when a waiting run takes a slot. It is counted by `collectMetrics` (`durable_singleton_admitted_total`, `durable_singleton_wait_ms_sum`) and `attachDurableMetrics` (`singletonWaitMs`), and tagged `singleton:<key>` by the Telescope watcher.

## 1.1.0

### Minor Changes

- [#504](https://github.com/DavideCarvalho/nestjs-durable/pull/504) [`3a7051b`](https://github.com/DavideCarvalho/nestjs-durable/commit/3a7051b2f88769ebe786e47e0abf6218392c3d03) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `singleton.limit` accepts a function, `(key, input) => number | Promise<number>`, resolved on every admission attempt (each gated run's retry, each start's back-pressure check, each release's wake). A queue can then follow something that changes, like the free slots of a pool of machines or a tenant's plan, with no restart. The function must answer a positive integer. A schedule or a remote start carries the value resolved then, and an announcement states no limit.

## 1.0.0

### Major Changes

- [#503](https://github.com/DavideCarvalho/nestjs-durable/pull/503) [`8b7c3bf`](https://github.com/DavideCarvalho/nestjs-durable/commit/8b7c3bff743db21c755b38b60b98cbb5486b9a7c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Refresh dependencies to their latest versions and promote every package still at 0.x to 1.0.0.

## 0.108.0

### Minor Changes

- [#501](https://github.com/DavideCarvalho/nestjs-durable/pull/501) [`faf8dbc`](https://github.com/DavideCarvalho/nestjs-durable/commit/faf8dbc66862e983b2e870d0e8d5511d0c7fc885) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Each attempt of a dispatched step is recorded as it starts, so a step whose worker died mid-run shows the attempt it lost. Before, a step's `startedAt` was written only when its result landed, from the attempt that produced it, and a stalled job redelivered to another worker still read `attempts = 1`: a first attempt killed by a deploy looked like minutes of queue wait.

  - core: a worker announces an attempt before it runs the handler (`StepStart`, sent through the new optional `Transport.publishStepStart` / `onStepStart`; `runStepHandler` takes the announcer as a third argument). The engine records it on the step's `pending` checkpoint with `applyStepStart`: the first start of the row's current attempt sets `startedAt` and adds an `info` `step.attempt.started` event (`data: { attempt, worker }`); a second start of the same attempt (the first one was interrupted) adds one to `attempts`, moves `startedAt` to the new start, and adds a `warn` `step.attempt.interrupted` event (`data: { attempt, startedAt }` of the interrupted one) before the new `step.attempt.started`. A duplicate notice, a start of an older dispatch, or one for a settled step changes nothing. The new optional `StateStore.recordStepStart` applies it atomically; without it the engine reads the row and writes it back with `saveCheckpointIfPending`. A result's `events` are now added after the ones its `pending` row already had (the attempts' trail, a lost dispatch's `step.redispatched`) instead of replacing them, in `settleResultsIfPending` and the engine's own settle (`mergeSettledEvents`); events a codec stores encoded are still replaced. The in-memory transport announces starts, and the in-memory store has `recordStepStart` with `roundTripMethods`.
  - store-drizzle (Postgres): `recordStepStart`, under a row lock; the settle appends a result's events. The core peer floor rises to 0.108.0.
  - store-prisma, store-typeorm, store-mikro-orm: the settle appends a result's events to the stored ones, on Postgres and MySQL.
  - transport-bullmq: `publishStepStart` / `onStepStart` on a `<prefix>-step-starts` queue; a task worker announces each attempt with its `instanceId` before it runs the handler, and only while an engine consumes that queue (checked at most every 5 s), so an older engine never leaves the jobs to pile up.
  - testing: the StateStore contract covers `recordStepStart` and the settle keeping the stored events.

## 0.107.2

### Patch Changes

- [#499](https://github.com/DavideCarvalho/nestjs-durable/pull/499) [`0f42a99`](https://github.com/DavideCarvalho/nestjs-durable/commit/0f42a992fb8369afdaf104a5e19367314ac87e4d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A continued breakpoint keeps its own checkpoint: the `breakpoint:<label>` name it parked under and the time it parked, now completed. It used to be overwritten by a `signal:bp:<run>:<seq>` checkpoint stamped at the moment of Continue, so a timeline lost which breakpoint it was and how long it waited.

## 0.107.1

### Patch Changes

- [#498](https://github.com/DavideCarvalho/nestjs-durable/pull/498) [`a29594c`](https://github.com/DavideCarvalho/nestjs-durable/commit/a29594c08532e52e7c9992444590dacfc300c9d5) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `listRuns` no longer fails on MySQL when one run's payload is larger than the sort buffer.

  - store-mikro-orm, store-prisma: `listRuns` sorts and pages over run ids alone, then loads those rows in chunks of 500. Ordering whole rows made MySQL carry every column, JSON included, through `sort_buffer_size` (256KB by default), so a single run with a large `input`, `output` or `error` failed every page with "Out of sort memory" (the dashboard's run list answered 500).
  - core: a `GatherError` message names the first ten failed child ids and counts the rest ("... and 3319 more"). It is persisted as the run's error, and a large fan used to store every failed id in it twice (message and stack). `failures` still carries every item.
  - testing: the StateStore contract lists runs around one whose error is larger than MySQL's default sort buffer.

## 0.107.0

### Minor Changes

- [#491](https://github.com/DavideCarvalho/nestjs-durable/pull/491) [`b248df8`](https://github.com/DavideCarvalho/nestjs-durable/commit/b248df8fa621c3e25c23a6348b8bf03d8fee52e5) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Dispatched work keeps its context carrier on the worker runtime.

  - core: a dispatched workflow turn carries the engine's `context` carrier (`WorkflowTask.context`), as a dispatched step already did. `WorkflowExecutor.dispatch` takes an optional `{ context }`. The engine keeps the carrier it stamped on each turn in memory (bounded) and applies that turn's decision under it and in the run's tenant, so the steps and children the turn dispatches carry the same carrier. It never reads a carrier back from a worker; a decision applied by another instance, or after a restart, gets that engine's own context. A `rehydrate` that rejects the carrier is logged and the decision applied without it. Trace continuity is first-turn only: a later turn (after a step result, a signal or a timer) carries a fresh carrier from wherever it is dispatched.
  - worker: `new DurableWorkerRuntime({ rehydrate })` restores a dispatched turn's or step's carrier around its replay or handler, outside the durable execution wrappers (which now also receive `context` for a turn). A turn whose carrier `rehydrate` rejects runs without it and is logged, so a changed `deserialize` during a rolling deploy does not fail runs; its local steps then run with no tenant or `userRef` (they fail closed). A step whose carrier is rejected fails retryable (`context_rehydrate_failed`) without running its handler, so its retry policy re-dispatches it with the context the engine has at that point; a deserializer that always rejects fails the step after its `retries`. The core peer floor rises to 0.107.0.
  - nestjs: the auto-fed carrier is built with nestjs-context's `Context.serialize()` when its own accessor is bound, so the app's `carrier: [...]` allowlist or custom `serialize` decides what reaches the broker (the full `tenant` is added only on the allowlist path, when `tenantId` is allowed). The co-located and thin worker runtimes take the same `Context.deserialize` bridge the engine uses around a local step, when a context accessor is bound; what a handler sees is what your `deserialize` restores. Peer floors: `@dudousxd/durable-worker` 0.24.0, `@dudousxd/nestjs-durable-core` 0.107.0.

  **Migration:** this changes what a dispatched task carries. If you set `carrier: [...]` or a custom `serialize` in `ContextModule.forRoot`, include `tenantId` (and `userRef`, if handlers read it), or remote step handlers no longer receive them: before, durable read them from the accessor regardless of the allowlist. In the other direction, any extra field nestjs-context's `serialize` emits (for example `tenantFamilies` in newer versions) now travels too.

## 0.106.3

### Patch Changes

- [#489](https://github.com/DavideCarvalho/nestjs-durable/pull/489) [`a96669f`](https://github.com/DavideCarvalho/nestjs-durable/commit/a96669f9c30b562f9590ea32282465b48e37dd85) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A failed `ctx.step` attempt on an engine with `remoteRedispatchMs` is now retried after its backoff, not after the lost-dispatch lease.

  - **Settling a step clears its `wakeAt`.** With `remoteRedispatchMs` set, every dispatched step is written with its lease in `wakeAt` (and an inline replay stamps it on a step still in flight). A result settled the row without clearing it, and the retry policy reads a failed step's `wakeAt` as its backoff deadline, so the run waited for the lease (ten minutes per attempt with `remoteRedispatchMs: 600_000`) instead of `backoffMs`. `settleCheckpointsIfPending` and `settleResultsIfPending` now clear `wakeAt` in the same conditional write that claims the `pending` row, on every store adapter and every dialect path, and the engine's fallback for a store without them does the same. A settled step has no lease left; a step whose result never arrives is still `pending`, keeps its lease, and is still dispatched again once it passes. Policy `timeoutMs` and inline runs behave as before.
  - **TypeORM and MikroORM write a cleared `wakeAt`.** `saveCheckpoint`, `saveCheckpoints` and the other checkpoint upserts left the stored `wakeAt` in place when the checkpoint had none, so a checkpoint saved without it kept its old value. This affected the engine's `remote_step_lost` and `remote_step_timeout` writes as well. They now write `NULL`.
  - **Contract.** `runStateStoreContract` checks that a settle clears `wakeAt` (and that a row left `pending` keeps it), and that `saveCheckpoint` and `saveCheckpoints` clear a `wakeAt` the checkpoint no longer carries. A store that kept `wakeAt` across a settle now fails it. A third-party adapter whose settle keeps `wakeAt` therefore fails the contract suite after this upgrade: that is the bug this release fixes, and the adapter needs the same change.

  Upgrade the store adapter with the core: a new core on an older adapter keeps the lease on a failed step, as before. A failed attempt settled before this release keeps its lease, so its retry still waits for it once.

## 0.106.2

### Patch Changes

- [#488](https://github.com/DavideCarvalho/nestjs-durable/pull/488) [`5cf81ee`](https://github.com/DavideCarvalho/nestjs-durable/commit/5cf81eee6c6f8cca4f16a878ff00e546bd6149b7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A dispatched turn that went quiet and was dispatched again can no longer write its step checkpoints over the live turn's. `WorkflowStepEvent` carries an optional `taskId`, the dispatched turn whose replay ran the step, and the TypeScript worker sets it on every event it streams. The engine keeps a step event only while the run still awaits that turn (a turn counted lost or graced but not dispatched again yet still counts, as for its decision), and drops the events of a turn it no longer awaits, of a run that awaits no turn, or of a run that is gone. Before, the first copy of a re-dispatched turn kept streaming on its original worker and its events were written with no check, so a stale step output could replace the live one at the same seq. An event without a `taskId` (an older worker, or the Python SDK) is written as before. A worker on this release with an older core is unaffected: the core ignores the field.

## 0.106.1

### Patch Changes

- [#487](https://github.com/DavideCarvalho/nestjs-durable/pull/487) [`44e5d03`](https://github.com/DavideCarvalho/nestjs-durable/commit/44e5d03cab87d0c9d4bdcb0c4388d3db0ed26653) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `requeue` now re-runs the failed step of a run whose turns are dispatched to a workflow worker. The history the engine sends a dispatched turn leaves out the step failure `requeue` reset, so the worker's replay runs the step again instead of throwing the stored error, and a re-emitted `call` is dispatched as a fresh first attempt. Inline and dispatched runs now redrive the same way, including a step with no retry policy, a `localStep`, and a failed child reached through its parent. A dispatched run that was requeued before this upgrade, caught the step's failure and is still live can see that step run once more after the upgrade.

## 0.106.0

### Minor Changes

- [#485](https://github.com/DavideCarvalho/nestjs-durable/pull/485) [`032ee38`](https://github.com/DavideCarvalho/nestjs-durable/commit/032ee380e3359d82238044254e38d8b030fdc7a2) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A dispatched workflow turn that keeps killing its worker now ends `dead`, and a worker role's BullMQ lock and stall settings are configurable.

  - **Lost dispatched turns spend the recovery budget.** `maxRecoveryAttempts` used to count only runs left `running` by a crashed process. A turn dispatched to a worker waits `suspended`, so one that killed its worker every time was re-dispatched by the timer poller (and redelivered by the broker) for ever. Now the due-timer pass counts a dispatched turn as lost when its re-drive deadline (`remoteAdvanceSilenceMs`, else `reconcileMs`) has passed with no decision and no heartbeat, and only then:

    - once per turn: the count marks the awaited turn (`awaitingDecisionTaskId` gains a `:lost` suffix), so a re-drive waiting on the run queue for several leases is not counted again, and the next dispatch replaces the marker;
    - only when a worker took the task: the new optional `WorkflowExecutor.taskState` / `Transport.workflowTaskState` report `queued`, `taken` or `unknown`, and a task still waiting unstarted is neither counted nor dispatched again (its deadline moves out one window). `BullMQTransport` implements it; a workflow task's job id is now `wf-<taskId>`, escaped one-to-one (`_` to `_u`, `:` to `_c`). A transport without it counts every lapse; one whose read fails counts nothing that pass. During a rolling deploy, a task still queued under the random job id an earlier release gave it reads `unknown`, so it is counted once;
    - only by an instance that resolves the workflow, so one that cannot counts nothing and its `workflow_not_registered` grace still runs;
    - not within one turn window of the engine's boot: a deadline that went stale while it was down is pushed out instead, so live workers' beats reach it first. Once per turn (a `:grace` suffix), so a fleet that keeps restarting cannot postpone a lost turn for ever; a heartbeat from the turn's worker gives the grace back (under the run's lease), so a long live turn across several deploys is graced at each.

    A late decision of a turn counted as lost (or graced) is still applied while the re-drive has not dispatched the next turn. A re-drive wake handed to the run queue carries the turn it was for (`RunDispatch.awaiting`), and the engine taking it skips it once the run awaits another turn or none; the in-memory run queue keeps the field only when merged wakes agree, and `DbTransport` does not store it (its wakes run as before).

    An applied decision resets `recoveryAttempts` to 0, so only turns lost in a row add up. Past the limit the run is written `dead` with code `max_recovery_attempts` and announced like an inline run (`onDead`, `run.failed`, `@OnWorkflowFailed`, a waiting parent). Both `countRecovery` writes are now conditional on the run's status (`updateRunIf`), for inline recovery too, so a concurrent cancel is never overwritten. A run that suspends after a re-drive that ran here (an onError handoff) drops a stale awaited-turn marker. A decision that lands while a pass holds the lease (to dead-letter, grace or leave a queued turn waiting) is dropped; the next lapse counts and re-runs the turn. The marker can reach `runId` plus 23 characters, so with TypeORM's `varchar(191)` a run id of 169 to 179 characters is dispatched but cannot be graced or counted. Without `maxRecoveryAttempts` (the default) nothing is ever dead-lettered, as before.

  - **Lock and stall settings.** `runRedisWorker` takes `stalledInterval` and `maxStalledCount` beside `lockDuration`, and `DurableModule.forRoot` takes all three for the co-located and thin worker consumers and passes them to every BullMQ `Worker`. `lockDuration` still defaults to 5 minutes; `stalledInterval` and `maxStalledCount` are sent only when set, so BullMQ's defaults (30 s, 1) apply otherwise. A shorter `lockDuration` lets BullMQ redeliver a crashed worker's task sooner; keep it well above the longest event-loop stall a healthy turn can cause. With an older `@dudousxd/durable-worker`, the module's new options are ignored.

## 0.105.0

### Minor Changes

- [#486](https://github.com/DavideCarvalho/nestjs-durable/pull/486) [`712822f`](https://github.com/DavideCarvalho/nestjs-durable/commit/712822f7e1106126501b4ec09c928a4d711db55c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.localStep` on the worker runtime now honours `retries`, `backoff`/`backoffMs`/`backoffMaxMs`/`jitter` and `compensate`, as it does in-process. Both runtimes run the same retry loop (`retryLocalStep`, exported from core): `retries` is the total attempt count, attempts are spaced by `backoffDelay` with an in-process wait, a `FatalError` is not retried, and once attempts run out the step records the last attempt's error (its `code` and `details`) with the checkpoint's `attempts` set. A worker unwinds registered `compensate` closures in reverse when a turn fails, recording each as `compensate:<step>` at the engine's negative positions; `WorkflowWorker` and `DurableWorkerRuntime` take a `compensationRetries` option (default 1). The `recordStep` command carries an optional `attempts`, which the engine stores on the checkpoint (an older worker that omits it is recorded as 1). `DurableModule.forRoot({ compensationRetries })` now reaches the co-located and thin worker runtimes too. On the worker an unwind is at least once (its undo records ride the failed turn's decision), so compensations must be idempotent. `@dudousxd/durable-worker` now needs `@dudousxd/nestjs-durable-core` >= 0.105.0, the release that adds `retryLocalStep`.

## 0.104.0

### Minor Changes

- [#484](https://github.com/DavideCarvalho/nestjs-durable/pull/484) [`61e8cdd`](https://github.com/DavideCarvalho/nestjs-durable/commit/61e8cdd69fe44ec226d8f1dc57fa22c5fd332571) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `@Workflow({ input })` types and feeds the `singleton` and `concurrency` keys from the input schema.

  - **Typed keys.** `Workflow` and `WorkflowOptions` are generic over the `input` schema. With one, `singleton.key`, `concurrency.key` and `validateInput` take the schema's parsed type (`StandardSchemaV1.InferOutput`, `z.output`, or a DTO class's instance), so `key: (input) => \`company:${input.companyId}\``needs no cast and a wrong property is a compile error. Without a schema they take`unknown`, as before, and `WorkflowOptions`written without a type argument (an annotation, an interface extending it) still accepts any`input`. `SingletonConfig<TInput>`and`ConcurrencyConfig<TInput>`gain a type parameter that defaults to`unknown`. The new `InferWorkflowInput<typeof Schema>`types`run(ctx, input)` from the same schema.
  - **The keys receive the parsed input.** They used to receive the input as sent, while `run` got the parsed value. Now, with an `input` schema, every path that evaluates a key hands it the parsed value: a local start, a schedule, each turn's singleton admission (including a requeued run), a tenant start and a tenant's announced schedule. `start` parses the input once: a parse failure rejects it (a tenant start records it as rejected), and `validateInput` and both keys read that one parsed value. Each turn's admission parses the stored input again and claims under that exact key. A turn whose stored input no longer parses fails the run with `invalid_input` (a `SchemaValidationError`) at admission, before its body runs or a turn is dispatched. A key must not read a field the schema generates (`.default(() => randomUUID())`, `Date.now()` in a transform): each parse yields a new key, so the run never matches the tag `start` stamped and waits forever. The run still stores the input as sent. In core this is the new `register(..., { parseInput })` option (with it, `validateInput` receives the parsed value); without it nothing changes.
  - **Upgrade window.** If the schema transforms or coerces (`.transform()`, `z.coerce.*`, a DTO instance), a run queued before the upgrade keeps the key computed from its raw input, while a new start of the same entity can get a different, parsed key. Until the older runs drain, both can hold a slot. Drain the backlog of such a singleton workflow before upgrading if that matters. An older run still waiting is admitted under the tag it was stamped with, which the engine recomputes the old way, from the stored input as sent: a key that relies on parsed-only fields should tolerate that shape until those runs are gone, or the run keeps waiting.
  - **`singleton:` tags are the engine's.** A `singleton:` tag passed in a start's `tags`, a workflow's static `tags` or a tenant start-run is now dropped, so a caller tag can no longer make a run queue or be admitted under a key its input does not have; `retryWithInput` re-derives the key from the new input instead of carrying the old one. A run started before this release may still carry a caller's `singleton:` tag until it settles; admission, holder counting, wake-ups and convention serving read the last `singleton:` tag (the engine's, `singletonKeyTag`), so such a run holds and waits for its real key only.
  - A run that carries no `singleton:` tag (one started before its workflow became a singleton) is still not admitted, as before this release.
  - The `debounce`/`batch` `key` of `@OnWorkflowCompleted` / `@OnWorkflowFailed` is unchanged: it is typed from the subscription's `input` mapping and receives what that mapping builds.
  - `@dudousxd/nestjs-durable` now needs `@dudousxd/nestjs-durable-core` >= 0.104.0.

## 0.103.0

### Minor Changes

- [#481](https://github.com/DavideCarvalho/nestjs-durable/pull/481) [`f48fa68`](https://github.com/DavideCarvalho/nestjs-durable/commit/f48fa6830d49926bf9cbb63498ac92d0a4c1616a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Workflow code on a `DurableModule` tenant (or any TypeScript thin worker) now runs like it does on a standalone engine. A step's `retries`, `backoff`, `backoffMs`, `backoffMaxMs`, `jitter` and `timeoutMs` (from `@Step({ ... })` or the `ctx.step` options) ride the remote `call` decision as its `policy`, and the control plane enforces them with the in-process rules: a failed attempt is dispatched again after its backoff unless the handler marked it non-retryable, and a `timeoutMs` attempt that returns nothing in time is dispatched again, then fails with `error.code: 'remote_step_timeout'`. `ctx.sleepUntil`, `ctx.waitForSignal(token, { timeoutMs })` (throws `SignalTimeoutError`), `ctx.waitForEvent(name, { match, timeoutMs })`, fire-and-forget `ctx.startChild` (`childId`, `priority`), `ctx.continueAsNew` and `ctx.setEvent` work on the thin worker, through the new `sleepUntil`, `waitSignalTimeout`, `waitEvent`, `spawnChild` and `continueAsNew` decisions. The control plane advertises the decisions it applies on each workflow task (`WorkflowTask.features`, `REMOTE_WORKFLOW_FEATURES`); a worker whose control plane is older fails the turn with `UnsupportedByControlPlane` (`error.code: 'control_plane_unsupported'`) instead of sending a command that would be rejected or ignored, so upgrade the control plane first. An older worker keeps working against a newer control plane. `ctx.patched`, `ctx.upsertSearchAttributes`, `ctx.waitForRun`, `startChild` with `version` or `parentClose`, and the other engine-only ops still throw `UnsupportedOnThinWorker` naming the op. The worker's peer range on core is now `>=0.103.0`.

## 0.102.0

### Minor Changes

- [#482](https://github.com/DavideCarvalho/nestjs-durable/pull/482) [`7835365`](https://github.com/DavideCarvalho/nestjs-durable/commit/783536527652e16609997e07e49e685950c38aa1) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `DurableModule` tenant (a `connection`, no `store`) now gets its `@Workflow` options, dead-letter handlers, interceptors, signals and events through the control plane.

  - **`@Workflow` options.** A tenant start validates the input (`input` schema, `validateInput`) before anything is sent, and evaluates the `singleton` key and the default `concurrency` quota; the start-run carries them (`StartRunMessage.singleton`). The control plane stamps `singleton:<partition>/<key>` and admits the run like a local singleton. Workers announce static `tags`, `executionTimeout` and the singleton `limit` (`WorkflowRegistration.options`); a control plane serving the workflow by convention merges the tags, sweeps the timeout and admits up to the limit. Per-start options beat the workflow's, a registration on the control plane beats anything announced, and when replicas disagree the worker that started last wins. A tenant schedule of a singleton workflow class announces its evaluated key (`AnnouncedSchedule.singleton`).
  - **`@DeadLetter` handlers.** A tenant's inline `@DeadLetter()` method is served as `<name>.dlq` and announced as the workflow's route (`WorkflowRegistration.deadLetter`, else its `deadLetterWorkflow`, else the module default). When a run dead-letters on the control plane, the control plane starts it in the run's partition as `dlq:<runId>`, on the tenant (`WorkflowEngine.announcedDeadLetter`); its own default stands aside for that workflow.
  - **Interceptors and entities.** `@StepInterceptor()` providers wrap the steps a tenant's workers run (`DurableWorkerRuntime.use`, `StepWorker.use`). An `@Entity` on a tenant fails at boot: its state and handlers live in the engine that owns the store.
  - **`signal`, `signalWithStart`, `publishEvent` on a tenant** are run requests to the control plane (new `signalWithStart` and `publishEvent` verbs; `signal` takes `opts`), scoped to the tenant's partition: a signal is delivered only to a run of the partition and never buffered; `signalWithStart` starts the run in the partition and buffers its signal only on a token that contains the run id; `publishEvent` starts the app's own subscribers and resumes the partition's waiting runs (`WorkflowEngine.signalWithStartForTenant`, `publishEventForTenant`).

## 0.101.0

### Minor Changes

- [#479](https://github.com/DavideCarvalho/nestjs-durable/pull/479) [`2469e63`](https://github.com/DavideCarvalho/nestjs-durable/commit/2469e6327a954615dc1698ae520b61d2e58de15f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Schedules declared on a `DurableModule` tenant (a `connection`, no `store`) now fire. A tenant worker announces its app's `schedules` on its worker descriptor (`WorkerDescriptor.schedules`, under the partition or its tenant token), and the control plane adopts them as persisted schedules with id `app:<partition>:<key>`, namespace `<partition>` and tag `schedule:announced` (`WorkflowEngine.syncAnnouncedSchedules`, run by the timer poll every 15 s; `announcedSchedules` option, on by default). Replicas announcing the same set are a no-op; on a key two deploys disagree on, the newer worker wins; a schedule no live worker announces any more is paused after `graceMs` (10 min), never deleted, and resumed if announced again. An adopted schedule fires through the tenant start path: with no live worker of the app its run waits `blocked` (`no_live_worker`) instead of the window being lost, and later windows fold into that waiting run. The console's Schedules page labels announced schedules with their app, and pause, resume and run now work on them. `ScheduleClient.tick` and `nextFireAt` take an optional `tag` filter.

## 0.100.0

### Minor Changes

- [#478](https://github.com/DavideCarvalho/nestjs-durable/pull/478) [`4459117`](https://github.com/DavideCarvalho/nestjs-durable/commit/44591171f3fded28cd34a495ffbb88a9629dffca) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `DurableModule` tenant (a `connection`, no `store`) now behaves like a standalone app for the basics. `MyWorkflow.start()` works on a tenant: the class statics are bound to the tenant's start client. `version`, `priority`, `startAt` and `concurrency` travel on `StartRunMessage` and the control plane applies them. A start whose workflow no live worker serves yet is created `blocked` with `error.code: 'no_live_worker'` and starts once a worker (declaring the pinned version, if any) is live, instead of being dropped. A start the quota refuses, or whose input the control plane's registration rejects, is recorded as a `failed` run (`concurrency_limit` / `invalid_input`). A start the control plane fails to create for a transient reason is redelivered with backoff under one run id. Workflow-level `singleton`, default `concurrency` and input schemas declared only on the tenant are not enforced by the control plane yet. A workflow turn dispatched to a remote worker now takes `reconcileMs` (5 min) as its re-drive deadline when `remoteAdvanceSilenceMs` is unset, so a run whose worker died mid-turn is re-driven instead of hanging; `reconcileMs: 0` keeps the old wait. A pinned start resolved by convention routing is accepted when the live workers declare that version. Due runs nothing can resolve are retried with a back-off instead of on every timer poll.

## 0.99.0

### Minor Changes

- [#477](https://github.com/DavideCarvalho/nestjs-durable/pull/477) [`f32eaf6`](https://github.com/DavideCarvalho/nestjs-durable/commit/f32eaf6b47385891a9dbcdc7916de58040f6dcae) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Federated console: one durable console on a central app shows the runs of several apps, each kept in its own store and executed by its own engine. `DurableDashboardModule.forRoot({ federation: { apps } })` adds an app switcher, with the selected app in the URL (`?app=<name>`, sent to the API as the `x-durable-app` header); every read and action of a request is served by that app's gateway, and an `authorize` `apps` grant names the apps a viewer may select. `federatedAppGateway({ store, transport, tenantToken? })` from `@dudousxd/nestjs-durable` builds that gateway: it reads the app's store (a read-only handle is enough) and sends cancel, retry, continue, retry-with-input, redispatch, republish, signal and schedule pause/resume/trigger to the app over its broker as run requests, which the app's own engine executes; live tails listen on the app's control channel. The run-request protocol gains `signal` and `schedule` requests, scoped to the requester's namespace like every other verb, and `RunGateway` gains optional `listSchedules`, `getSchedule`, `scheduleAction`, `signal` and `signalWaiter`, implemented by `StoreRunGateway`.

## 0.98.0

### Minor Changes

- [#475](https://github.com/DavideCarvalho/nestjs-durable/pull/475) [`b8f33f6`](https://github.com/DavideCarvalho/nestjs-durable/commit/b8f33f6ef7a25415a38456655514a0775a67aca2) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - New `BullMQTransport` option `taskQueues: 'grouped'`: every step handler of a partition shares one queue (`<prefix>-taskgroup`, or `@<partition>`), the AdonisJS durable lib's grouped queue, consumed by one Worker that routes by the job's routing token, instead of one queue, Worker and blocking connection per handler. Each handler keeps its own concurrency limit (fixed or adaptive) through an in-process limiter, and priority, step timeouts and stalled recovery are unchanged. The default stays `'per-handler'`. `taskQueueDrain` (on by default with `'grouped'`) keeps consuming the other layout's queues of served handlers until they are empty, checked once a minute with one batched `EXISTS` while they are empty, so switching layouts in either direction loses no job. `GroupHealth` gains optional `queue`, `queueDepth`, `depthSampled` and `drainingDepth`, and the dashboard counts a shared queue once per partition. With 85 handlers, idle Redis load drops from 43.6 to 1.5 commands/s and connections from 179 to 9.

## 0.97.0

### Minor Changes

- [#474](https://github.com/DavideCarvalho/nestjs-durable/pull/474) [`cc1c332`](https://github.com/DavideCarvalho/nestjs-durable/commit/cc1c332b69e680a96bec171b73d2c30cd179da84) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The BullMQ worker registry (worker liveness, handshake descriptors, run-queue consumers) now lives in one Redis hash per prefix, `<prefix>-workers:instances`, one field per instance, the same layout as the AdonisJS durable lib so both fleets on one Redis see each other. Readers do one `HGETALL`, reused for 30 s by every reader of the process (`readWorkerDescriptors(group, { fresh: true })` reads again, which the engine does before parking a run `blocked`), instead of a `SCAN` of the whole keyspace per read. `runRedisWorker` writes the same hash. The per-instance `-worker-heartbeat:` / `-worker-descriptor:` keys are still written for older readers (`workerRegistry.legacyWrites`, every 30 s) and read from older writers and the Python worker by one throttled `SCAN` walk (`workerRegistry.legacyScan`, at most once per 60 s); `workerRegistry.connection` keeps the hash on another connection. A clean `close()` removes the instance from the registry at once.

## 0.96.0

### Minor Changes

- [#473](https://github.com/DavideCarvalho/nestjs-durable/pull/473) [`4225456`](https://github.com/DavideCarvalho/nestjs-durable/commit/4225456c166e073b584406f255ad5abe8b77adbd) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Lower idle cost of the timer poller. The listing of settled runs that still owe a lifecycle event (a tag filter over the runs table) and the heal of runs that missed a new subscriber now run once per `owedLifecycleSweepMs` (default 10 s) instead of on every 1 s poll; run waits are still swept every poll, and a listing that fails is retried on the next poll (`sweepLifecycleEvents(now, limit, { owed: false })` does the cheap part only). While polls find nothing to do, the wait between them backs off to `maxIdleIntervalMs` (default 5 s), never past the next due timer, blocked-run poll, persisted schedule or in-process schedule window (new `engine.nextDueAt`, `engine.schedules.nextFireAt` and `nextScheduleFireAt`), and any run event or enqueue nudge brings it back to `timerPollMs`. Only recovery (a crashed instance's runs, execution timeouts, housekeeping sweeps) waits up to that long. An engine with neither a control plane nor a run queue (`engine.idleBackoffSupported`) keeps the fixed tick, as does `maxIdleIntervalMs` at or below `timerPollMs`.

## 0.95.0

### Minor Changes

- [#472](https://github.com/DavideCarvalho/nestjs-durable/pull/472) [`f2de316`](https://github.com/DavideCarvalho/nestjs-durable/commit/f2de31668953a7b70f6d5a7dec81f9ae9863f6ea) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - fix: a control plane that runs its own workflows shows up as a live worker

  An engine consuming the run queue executes in-process `@Workflow` bodies, but it takes no task queue, so it never wrote a worker heartbeat. A control plane completing its own runs (a relay workflow every few seconds, say) showed "0 live workers / No worker heartbeat in the last window" on the dashboard's Workers page, while tenant workers on the same Redis showed up fine.

  - **transport-bullmq**: `onDispatchedRun` now stamps a TTL'd liveness key, `<prefix>-runs[-<namespace>]-consumer:<instanceId>` (`EX 35`, refreshed every 10 s, removed when the consumer stops, not written while consumers are deferred), and the new `liveRunConsumers(opts?)` reads them. It is deliberately not a `-worker-heartbeat:` key: those mark a task queue someone consumes, and convention routing would send workflow tasks to a queue nothing reads.
  - **core**: new optional `Transport.liveRunConsumers`. `WorkflowEngine.workerHealth()` reports each in-process workflow (registered with a body, not `__`-internal) under `tenantGroup(name, namespace)` with the live run-queue consumers as its workers, and only while one is live, so a starved queue still reads as starved. Group-served (remote) workflows are unchanged.

## 0.94.0

### Minor Changes

- [#471](https://github.com/DavideCarvalho/nestjs-durable/pull/471) [`1382dff`](https://github.com/DavideCarvalho/nestjs-durable/commit/1382dffc37594a913d42a03a2b666d74d194a03c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The control plane records every tenant's workflow lifecycle, each event attributed to its tenant app.

  - **core**: `runTraceId(runId)` (the run's trace id, the same in every process), `RunAppStamper` (stamps `app: <tenant partition>` on every event of a tenant's run, step events included, through a per-run cache with one store read for an unseen run; emission order kept, a run's events wait only behind its own read, failed or timed-out reads are not cached), `tenantAppOf` and `controlPlaneAttribution(options, getRun)`.
  - **diagnostics**: on `topology: 'control-plane'`, `DurableDiagnosticsModule` emits each tenant event with `app` in the payload and on the envelope (`emit`'s `app` option, stamped by `@dudousxd/nestjs-diagnostics` 0.12+, ignored by older versions) and with the run's trace id. The control plane's own runs are unchanged. A store-less tenant pod emits nothing (it used to fail at bootstrap on the missing `engine.subscribe`). `attachDurableDiagnostics(engine, { tenants })` for manual wiring. Requires core 0.94+.
  - **telescope**: on a control plane the watcher tags every entry of a tenant's run `app:<partition>` (and records `app` in its content). Every `durable.*` data provider accepts `query.app`: store reads by that namespace, worker groups `<name>@<app>`, recorded entries by their `app:<app>` tag. Requires core 0.94+.

## 0.93.0

### Minor Changes

- [#469](https://github.com/DavideCarvalho/nestjs-durable/pull/469) [`885f7b1`](https://github.com/DavideCarvalho/nestjs-durable/commit/885f7b1d4a80e2093c0bd7ad56902fa32589f404) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Fail at boot when two copies of `@dudousxd/nestjs-durable-core` are loaded in one process (for example two pnpm peer-resolution variants). `DurableModule.forRoot` / `forRootAsync` throw a `DuplicateDurableCopyError` naming both installs and the fix (same peer versions in the app and its workspace packages, or pnpm overrides), instead of failing later because each copy has its own `WorkflowEngine` class. A distinct copy that loads after boot throws on load. `@dudousxd/nestjs-durable` now needs `@dudousxd/nestjs-durable-core` 0.93.0 or later.

- [#469](https://github.com/DavideCarvalho/nestjs-durable/pull/469) [`885f7b1`](https://github.com/DavideCarvalho/nestjs-durable/commit/885f7b1d4a80e2093c0bd7ad56902fa32589f404) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Fix `overlap: 'skip'` letting a second run start every other window. It only checked the window just before the current one, which never has a run when it was itself skipped, so a long run had a new copy started next to it every two windows. A schedule with `overlap: 'skip'` now starts no window while any earlier run of it is still in flight (pending, running, suspended, blocked or cancelling), including runs started before a restart or by another instance. `overlap: 'skip'` now also applies to `cron` schedules (it was silently ignored there), and a `backfill` under `'skip'` catches up one window at a time. Adds `WorkflowEngine.listRuns(query)` (tenant-scoped, like `getRun`) and the `ScheduleTickEngine` type `runSchedules` takes. Persisted schedules (`engine.schedules`) were not affected.

## 0.92.0

### Minor Changes

- [#462](https://github.com/DavideCarvalho/nestjs-durable/pull/462) [`93989eb`](https://github.com/DavideCarvalho/nestjs-durable/commit/93989eb5e74fe9cdb0084c8050e7ad2a68398e7f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Data tenancy follows the full nestjs-context 2.1 contract, and still works with older contexts.

  - Nested tenants: `tenancy: { kinds }` stamps and filters by that level of the request's tenant chain,
    so a clinic's runs are shared by its units. `family` reads a secondary tenant instead.
  - `required` (or the context's `tenancy.required`): an app-facing start, read or control call in a
    request with no tenant fails with `TenantRequiredError` (403), returned as a rejection. Durable's own
    work never fails for it: turns, resumes, recovery, schedule fires and worker steps.
  - A run's tenant is restored through the context's tenancy slot when it is published (context 2.1+),
    in the configured `family`.
  - Console: runs with a tenant show an organization chip labelled by the context's `tenancy.label`
    resolver, else the slug, else the id.
  - Tenant processes: `start` sends the customer tenant as an optional `tenantId` / `tenantKind` on the
    start-run message. The control plane keeps it only when the verified token's `capabilities` grant
    `tenancy:*` or `tenancy:<id>`. The process's own run gateway narrows its reads and control calls to
    the request's tenant.

## 0.91.0

### Minor Changes

- [#458](https://github.com/DavideCarvalho/nestjs-durable/pull/458) [`196b2d2`](https://github.com/DavideCarvalho/nestjs-durable/commit/196b2d26006898943468ced8336bde3ae128caf4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Require Node.js 24 or newer: `engines.node` is now `>=24` (was `>=20`, `>=22`, or unset). CI tests on Node 24 and 26, and builds and releases on Node 24. Upgrade Node, then the packages.

  Removed, with no alias (see the docs' Upgrading page):

  - `@dudousxd/nestjs-durable-core`: `RunSchedulesOptions.sleep`, which was no longer called, and the `InternalWorkflowCtx` type (use `WorkflowCtx`).
  - `@dudousxd/nestjs-durable`: `@DurableStep` (use `@Step`), `@OnEvent` (use `@OnDurableEvent`), and `@Workflow({ inputSchema })` (use `input`).
  - `@dudousxd/nestjs-durable-dashboard`: `RUN_GATEWAY`.

  Still exported, deprecated, because published releases of sibling packages import them: `RUN_GATEWAY` from `@dudousxd/nestjs-durable` (it is the `RunGateway` class), and `STATE_STORE`, `TRANSPORT` and `DURABLE_OPTIONS` from `@dudousxd/nestjs-durable-core` (`DurableModule` binds them to the same instances as the `*_CANONICAL` tokens). New code should inject `RunGateway` and the `*_CANONICAL` tokens.

  Fixed: the dual ESM/CJS packages could publish without `index.d.cts`. Their ESM and CJS tsup builds run in parallel, and the cleaning one's declaration step deleted the other's output. `dist` is now cleaned once, before both builds. `@dudousxd/nestjs-durable-eslint-plugin` exports `meta` as a named export too, so an ESM `import durable from …` of the CommonJS plugin carries it.

## 0.90.1

### Patch Changes

- [#459](https://github.com/DavideCarvalho/nestjs-durable/pull/459) [`b454537`](https://github.com/DavideCarvalho/nestjs-durable/commit/b454537386154a86ff80a27fdad5bfd40fbefde9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - An explicit `resume()` of a `failed` run whose lease is still held (the turn that failed it has not released it yet, or another instance holds it) now waits for the lease and re-drives the run, instead of returning `failed` and dropping the retry. A lease that expires is taken over with the usual fenced take. If a live execution keeps the lease for longer than one lease period, `resume()` rejects with an error instead of silently doing nothing. The store contract suite covers the case.

## 0.90.0

### Minor Changes

- [#455](https://github.com/DavideCarvalho/nestjs-durable/pull/455) [`65eac0e`](https://github.com/DavideCarvalho/nestjs-durable/commit/65eac0ebd5531095b1fba3c8b9975b73dbcc1299) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Data tenancy: scope runs by the customer they belong to (`@dudousxd/nestjs-context` ≥ 1.2's tenant). Off unless the context turns tenancy on; `DurableModule.forRoot({ tenancy })` takes `'inherit'` (default), `false`, or `{ enabled, kinds, nullRows }`.

  - Runs and persisted schedules gain nullable `tenant_id` / `tenant_kind` columns (plus an index) in every store adapter, read by every run and schedule query **even with tenancy off**. MikroORM, TypeORM and Drizzle Postgres add them on boot when `autoSchema` is on; Prisma users copy the new fields from `prisma/schema.prisma` and migrate.
  - **Every Drizzle user (Postgres and SQLite/libSQL) with `autoSchema: false` must add the columns before upgrading**: generate a migration with `drizzle-kit generate` (the statements are in the Drizzle store docs). SQLite/libSQL has no auto-schema, so that is every SQLite/libSQL user. An unmigrated Drizzle database now fails at boot with a `MissingTenantColumnsError` that lists the exact `ALTER TABLE … ADD COLUMN …` and `CREATE INDEX …` statements, instead of a bare `column "tenant_id" does not exist`. MikroORM and TypeORM users with `autoSchema: false` add the same columns in their own migration.
  - `StartOptions.tenantId` / `tenantKind`: an explicit value wins, else the request's tenant when tenancy is on, else none. Children, `continueAsNew`, retry-with-input and schedule fires inherit the tenant.
  - The engine restores the run's tenant around every turn (timer, signal, recovery and worker-driven resumes), and a `DurableModule` restores a dispatched step task's tenant around its handler on any transport. The context carrier now also carries `tenant` (with its kind).
  - App-facing reads and control calls (`getRun`, `signal`, `cancel`, `requeue`, `retryWithInput`, `engine.schedules`, …) and the dashboard's run gateway apply the matching rule: another tenant's run reads as not found. `RunQuery` and `ScheduleQuery` gain `tenantId` / `tenantIds`; `engine.scopeRunQuery(query)` narrows a query for your own listings.
  - `waitForRun`, `getRunChildren`, `triggeredRuns` and the dashboard's live run event stream apply it too: `waitForRun` on another tenant's run rejects with `run <id> not found` (a run that does not exist yet is still waited for).
  - Named events are per tenant: a tenant's `publishEvent` resumes only the waiters it may see, and its buffered copy is consumed only by those runs. A publish from `Context.allTenants` or outside a request stays global; with tenancy off nothing changes.
  - `eventBatch` subscribers (debounce or batch) keep one batch run per tenant: a tenant's events go into that tenant's own batch run (id prefix `__evtacc__@<tenant>:`), stamped with it, and a run's lifecycle events into the batch run of the run's tenant. Publishes with no tenant, from `Context.allTenants` or outside a request keep the shared batch run with no tenant; with tenancy off batch run ids and rows are unchanged.
  - The durable wire protocol is unchanged.

## 0.89.0

### Minor Changes

- [#453](https://github.com/DavideCarvalho/nestjs-durable/pull/453) [`c5e29dc`](https://github.com/DavideCarvalho/nestjs-durable/commit/c5e29dc890c92b7f2d5273054e886c3848909745) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `engine.registerStartOnly(name, version, opts?)` lets a process start runs of a workflow it never runs, such as an API pod whose workers register the body. The run is stored and left for an instance that registered the workflow; a start-only instance that picks it up anyway hands it back without logging.

  ```ts
  apiEngine.registerStartOnly("send-invoice", "1");
  await apiEngine.start("send-invoice", { id }, `invoice:${id}`); // a worker runs it
  ```

## 0.88.0

### Minor Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`744d90d`](https://github.com/DavideCarvalho/nestjs-durable/commit/744d90dae3d93c82ad67b25b0aa15f68ce9a72c4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A turn no longer looks for wake requests kept as buffered signals, the format engines before 0.85.10 used; since 0.85.10 they are buffered events. That read was a `DELETE … RETURNING` after every turn (6 statements per 5-step workflow). Upgrading straight from a core older than 0.85.10, don't roll old and new engines together: stop the old ones first, or run 0.85.10–0.87.x in between.

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`71415b7`](https://github.com/DavideCarvalho/nestjs-durable/commit/71415b7d0f150f9bbd7cec6bc6599b26c1092e52) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A migration path from the official `@nestjs/workflows` to nestjs-durable.

  - **Core, `parentClose`** on `ctx.child` / `ctx.startChild` (`'cancel'` | `'terminate'` | `'abandon'`): what happens to a live child when its in-process parent completes or fails; `'abandon'` children are also skipped by the cancel cascade. The child carries the tag `parent-close:<policy>`. Omitted, behaviour is unchanged.
  - **Core, `rrule` schedules**: `engine.schedules.create({ rrule: 'FREQ=MONTHLY;BYDAY=-1FR;BYHOUR=17', timezone })`, an RFC 5545 subset (optional `DTSTART` line) evaluated in the zone with no dependency; unsupported parts are refused by name. Stored in the schedule's JSON spec: no migration. `parseRRule` / `nextRRuleFireMs` / `prevRRuleFireMs` are exported.
  - **`@dudousxd/nestjs-durable/migrate-from-nestjs-workflows`** (new subpath; `@nestjs/workflows` and `@dudousxd/nestjs-durable-workflows-gateway` are optional peers loaded only there): `MigrationClient` (new starts on durable; `signal` / `cancel` / `getStatus` / `result` act on the engine that owns the id; `remainingOnOfficial()` for the drain), `DurableMigrationModule.forRoot()`, and `DurableMigrationModule.console()` + `CombinedRunGateway` for one console over both engines.
  - **CLI**: `durable migrate nestjs-workflows <glob…> [--dry-run]`, a ts-morph codemod for the 1:1 cases that leaves `// TODO(durable-migrate)` comments on the rest.

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`32a2a1b`](https://github.com/DavideCarvalho/nestjs-durable/commit/32a2a1b27d2d6394f2f7287854cfa1dcab82dc68) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Dispatched `ctx.step` gets fast: a step result no longer replays the workflow body over the run's whole history, and costs about half the SQL round trips.

  - **Sticky continuations** (core): a body parked on dispatched `ctx.step` calls stays in memory between turns, and the run's next turn on the same instance continues it instead of replaying from the top, so per-step cost stays flat however long the run gets. It falls back to a normal replay whenever it can't be sure the parked body is current: the turn runs on another instance, another turn settled the run since, a cancel or retry, an eviction, a `ctx` call made while detached, a non-step suspension (sleep/signal/child/fan), or a registered execution wrapper. New engine / `DurableModule` options `stickyRuns` (default 1000 bodies, about 26 KB each; `0` turns it off) and `stickyIdleMs` (default 5 min). See the "Performance" section of the production guide.
  - **Fewer round trips**: new optional `StateStore` methods `settleResultsIfPending` (settle results and read the rows back in one statement, folding in the finished-run check), `tryLockRunAndGet`, `insertCheckpointIfAbsent` and `claimPendingRuns` (batch claim with `FOR UPDATE SKIP LOCKED`). The Drizzle Postgres store, the in-memory store (opt-in via `new InMemoryStateStore({ roundTripMethods: true })`) and the codec wrapper implement them; stores that don't fall back to the existing calls. Single-statement settles and `updateRunIf` no longer open a transaction (Drizzle), and a single step result settles in one conditional UPDATE in the TypeORM, MikroORM and Prisma stores.
  - **Run claiming**: without a run queue, `runPending` claims a batch of pending runs in one statement and runs it concurrently, so several polling replicas split the backlog instead of racing for the same rows.
  - **Drizzle on node-postgres**: the per-step statements are sent as constant SQL text instead of being rebuilt by drizzle's query builder (which was ~40% of the engine's CPU). Values and rows go through drizzle's column encoders/decoders, a drizzle logger still sees every statement, and errors keep the `DrizzleQueryError` shape. New option `preparedStatements` (off by default) sends them as named prepared statements.
  - **Fix**: a run cancelled between being read and its first turn is no longer resurrected to `running` (`markStarted` is a compare-and-set on `pending`).
  - **Testing**: the state-store contract covers the new optional methods, including concurrent claimers.

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`bf93fb8`](https://github.com/DavideCarvalho/nestjs-durable/commit/bf93fb8922c6714d9eebe98401b2ab508b403965) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Step results go back to the engine holding the parked body, and the TypeORM, MikroORM and Prisma stores save the same round trips as the Drizzle one.

  - **Routed replies**: a dispatched `ctx.step` task carries `replyTo` (the dispatching engine instance), and a transport that implements the new optional `Transport.consumeRepliesFor` sends its result back there, so with several engines the sticky continuation keeps hitting instead of replaying elsewhere. Step fans keep the shared results. Engine / `DurableModule` option `routeReplies` (default `true` while the sticky cache is on).
  - **BullMQ** implements it: an engine consumes `<prefix>-results-to-<instance>` and keeps an alive key in Redis; workers send a result there (batched) only while the key exists, else to the shared queue, and every transport moves a dead instance's queue (stalled jobs included) to the shared results, so no result is lost. Options `replyRouting` (default `true`), `replyAliveTtlMs`, `replySweepMs`, `replyDrainIdleMs`. Older engines and workers ignore the field.
  - **TypeORM, MikroORM, Prisma** implement `settleResultsIfPending`, `tryLockRunAndGet` (Postgres), `insertCheckpointIfAbsent` and `claimPendingRuns` on Postgres and MySQL; Prisma also sends the suspend, the lease release and the first-dispatch insert as single statements instead of `updateMany`/`createMany`'s implicit transactions. New core helper `settleResultsWithPlainCalls` for stores without `RETURNING`.
  - **Testing**: the state-store contract pins `updatedAt` to the millisecond, and lets concurrent `claimPendingRuns` leave rows for a later claim (never the same row twice).

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`34342e2`](https://github.com/DavideCarvalho/nestjs-durable/commit/34342e2dcd808307e5d817f3a061db61e5c45068) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The durable dashboard over the official `@nestjs/workflows` engine. New package `@dudousxd/nestjs-durable-workflows-gateway`: `DurableWorkflowsGatewayModule.forRoot()` binds `RunGateway` to `WorkflowClient` (list, detail with the journal as a timeline, children, waits, status counts, retry, cancel = `client.cancel`, plain cancel = `client.terminate`, fix-and-replay) and `WorkflowEvents` (live updates).

  Core: `DurableTopology` gains optional `engine` and `capabilities` (`ConsoleCapabilities`: a `false` key marks a console feature the gateway cannot serve). Dashboard: the SPA hides what a gateway marks unsupported (search-attribute, tag, namespace and origin filters, Continue, Re-dispatch, republish, schedules, workers) and shows the engine in the header. Durable's own gateways send no capabilities, so nothing changes for them.

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`fabb68c`](https://github.com/DavideCarvalho/nestjs-durable/commit/fabb68c4e070d54f1dc0f58af24a18dd6a9fe14d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.waitForAny` and signal dedupe ids, the last two gaps with `@nestjs/workflows`.

  - **`ctx.waitForAny(name, { a: ctx.signalWait(token), t: ctx.timer('3d' | { until }), c: ctx.childWait(runId) })`** resolves with the first condition's `{ key, value }`, typed per key and journaled at one position. Only the winning signal is consumed: a signal on a losing condition stays buffered for the next wait on its token (the wait is settled by a compare-and-set on its checkpoint; a signal that loses it is buffered again). A losing timer never fires; a losing child keeps running. Ties go to the signal sent first, then a finished child, then the earliest timer; a signal sent after a timer's deadline loses to it.
  - **Remote protocol**: a `waitAny` `WorkflowCommand` (`{ seq, name, conditions: [{ key, kind: 'signal' | 'timer' | 'child', … }] }`) the engine resolves like the in-process ctx, replayed as an `any` `HistoryEvent` (`output: { key, value }`; a failed child is the event's `error`). The Node thin worker gains `waitForAny` / `signalWait` / `timer` / `childWait`; the Python SDK (`durable-worker`, released separately) gains `ctx.wait_for_any` / `signal_wait` / `timer` / `child_wait`.
  - **`engine.signal(token, payload, { id, idTtl? })`** (and `WorkflowService.signal`): a re-send with the same token and id is dropped (resolves `null`) while the id is remembered, `signalIdTtl` (engine / `DurableModule` option, default 7 days). The timer poller deletes expired ids (`engine.sweepExpiredSignalIds()`). If storing the signal fails, the id is released so a retry gets through.
  - **StateStore SPI** (all optional): `takeOldestBufferedSignal(tokens)`, `claimSignalId(token, id, expiresAt, now)`, `releaseSignalId(token, id)`, `deleteExpiredSignalIds(now, limit)`, implemented by the in-memory store, the codec wrapper and every bundled adapter, and covered by the state-store conformance suite.
  - **New table `durable_signal_ids`** (`token`, `signal_id`, `expires_at`; primary key `(token, signal_id)`, index on `expires_at`). TypeORM, MikroORM and Drizzle Postgres create it at boot with auto-schema; Drizzle SQLite users get it from `drizzle-kit generate` (`signalIds` in `durableSchema`); Prisma users copy the `DurableSignalId` model and migrate. Only needed for signals sent with an `id`.
  - **Codemod**: `durable migrate nestjs-workflows` now maps `ctx.waitForAny` (signalWait → token, timers kept, child handles → `ctx.childWait`), `WorkflowCondition` / `WorkflowAnyResult`, and `client.signal(…, { key, id })` → `signal(token, payload, { id })` instead of leaving TODOs.

### Patch Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`97ae4b0`](https://github.com/DavideCarvalho/nestjs-durable/commit/97ae4b0e683ae775d21f08fa93f7e2264b650c3b) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The routing guard reuses the worker descriptors it read for a queue token for `workerDescriptorCacheMs` (default 2000; `0` reads on every dispatch), with one read in flight per token. On BullMQ every dispatch used to `SCAN` the whole Redis keyspace (68 SCANs per 5-step workflow in the bench, a quarter of Redis time). It still re-reads before parking a run `blocked`, so a worker that just joined is always seen. `BullMQTransport.readWorkerDescriptors` scans in pages of 1000 and reads each page's matches with one `MGET`.

## 0.87.0

### Minor Changes

- [#443](https://github.com/DavideCarvalho/nestjs-durable/pull/443) [`08a85be`](https://github.com/DavideCarvalho/nestjs-durable/commit/08a85bebd516144fe5e50c72e3b7b0b5182c311f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Start a workflow when another one finishes, without the finishing workflow knowing about it. When a run settles, the engine publishes `run.completed:<workflow>` or `run.failed:<workflow>` with the run's input, output, error, tags and search attributes, and `@OnWorkflowCompleted(Workflow, { where, input })` / `@OnWorkflowFailed(Workflow, { where, input, statuses })` subscribe to it. With a class ref, the subscriber's `run` input is type-checked against the event, or against what `input` builds from it.

  Delivery is exactly once per settled run and subscriber. The terminal status write also tags the run `durable:lifecycle:pending`; once the subscribers are started the engine replaces it with `durable:triggered:<subscriber>` tags, and the new `engine.sweepLifecycleEvents()` (called by the timer poller and the testing harness's `tick`) publishes any run left marked. A subscriber whose `where` throws or whose start fails is reported as `run.trigger_failed`. Nothing is marked or published for a workflow nobody subscribes to.

  `onEvent` entries (in `@Workflow({ onEvent })` and `@OnDurableEvent`) can now be `{ event, where, input }`: `where(payload)` decides per event whether the workflow starts, and `input(payload)` builds its input. `getOnEvents` now returns these entries instead of only names.

  The two runs are linked both ways. The run detail carries `triggered` and `triggeredBy`, and the dashboard's run header lists them. `WorkflowService.triggeredRuns(runId)` (read from the settled run's tags, so any instance can answer it), `lifecycleSourceOf(run)` (read from the started run's id) and `lifecycleRunId(...)` give the same links in code. The engine emits `run.triggered` and `run.trigger_failed`, counted by the OTel metrics (`runs.triggered`, `runs.triggerFailed`) and tagged in Telescope.

  Retention never prunes a run still tagged `durable:lifecycle:pending`, in every store adapter, so a short retention window cannot delete a run before its lifecycle event is published.

  A lifecycle event is owed to every subscriber, not only the ones the settling instance has. The terminal write also tags the run `durable:lifecycle:owed:<subscriber>` (`LIFECYCLE_OWED_TAG_PREFIX`) for each subscriber registered locally or announced by a live worker: TS workers list each workflow's `onEvent` events in their descriptor's new `subscribes` field, read through `engine.lifecycleSubscribers(workflow, kind)` and cached for 5s. Each instance, live or through the sweep, starts only the owed subscribers it has, and `durable:lifecycle:pending` goes with the last owed tag. An owed subscriber nobody announces or has is dropped 24h after settle (`LIFECYCLE_ORPHAN_MS`) and reported as `run.trigger_failed`. A run marked only `pending` has an unresolved owed set (see below).

  `ctx.waitForRun(runId, { timeoutMs })` (or `ctx.waitForRun(WorkflowClass, runId)`, typed by that workflow) waits for any run to settle and resumes with its `WorkflowLifecycleEvent`. It resolves at once for a settled run, follows a continue-as-new chain to its end, throws `SignalTimeoutError` on timeout and fails with a non-retryable `run <id> not found` for an unknown id. Every settle delivers to its waiters, and the lifecycle sweep (`engine.sweepRunWaits`) delivers the ones a crash left behind.

  `engine.republishLifecycle({ runId } | { workflow, kind, since, until, subscriber, limit })` (also on `WorkflowService` and the store-backed `RunGateway`) publishes settled runs again without the marker, to backfill a subscriber added later or retry one that failed; subscribers already started are not started again. The dashboard adds a "Republish lifecycle event" action on a settled run with subscribers (`POST runs/:id/republish-lifecycle`, gated like retry/cancel, with `lifecycleSubscribers` on the run detail), and the CLI adds `durable lifecycle:republish --run | --workflow [--since] [--until] [--subscriber]`, with an `engine` exported from the config.

  `debounce` and `batch` coalescing take a `key`: `EventBatchConfig.key(input)` gives each distinct key its own accumulator run (`accumulatorRunId(target, key)`; the unkeyed id is unchanged). `@OnWorkflowCompleted` / `@OnWorkflowFailed` accept `debounce: { windowMs, key }` or `batch: { maxSize, windowMs, key }`, with `key` typed by the subscriber's input and a batched subscriber's `run` checked against `{ events }`; both at once, or a different `@Workflow({ debounce | batch })`, is rejected.

  A subscriber's trace links to the run that started it. `attachDurableOtel` gives a lifecycle-started run's root span a span link to the source run's span and the attributes `durable.lifecycle.source_run_id` and `durable.lifecycle.kind`. To make that work across processes, the bridge installs a run trace provider (`engine.setRunTraceparent`), the terminal write of a run some workflow subscribes to records the run span's traceparent as a `durable:lifecycle:trace:<traceparent>` tag (`LIFECYCLE_TRACE_TAG_PREFIX`, `lifecycleTraceparentOf`), and the subscriber's `run.started` event carries it as `sourceTraceparent`. Both metrics collectors count `run.triggered` by workflow and subscriber (`triggeredBySubscriber`; Prometheus `durable_runs_triggered_total{workflow,subscriber}`).

  `engine.workflowLifecycle(workflow)` answers who starts whom (`WorkflowLifecycleLinks`: `startsOnSettle` and `startedBy`, each a `LifecycleSubscriptionLink` with its kind and whether it is local or announced, filtered with `where`, mapped with `input`, or debounced/batched and keyed), from the local registry and the fleet's announcements; `parseLifecycleEvent(name)` reads a lifecycle event name. The store-backed `RunGateway` exposes it as `workflowLifecycle(workflow)` and on `RunDetail.workflowLifecycle`. The dashboard adds a workflow page (`#/workflow/<name>`, linked from the run header, served by `GET workflows/:name/lifecycle`) listing "Starts when it settles" and "Started by", each entry linking to that workflow's page.

  Python workflows subscribe too: `@worker.workflow("notify", on_workflow_completed="ingest")`, `on_workflow_failed=` (a name, a registered class, or a list) and `on_event=[...]` (also on `WorkflowWorker.workflow` and `@workflow`), with `run_completed_event` / `run_failed_event` helpers. The Python worker announces them as `subscribes`, pinned by the cross-SDK fixture `descriptor-subscribes.json`. The engine starts a subscriber it knows only from announcements by name, on a live worker group of that name, with the payload as input and the usual deterministic id, from the live publish, the sweep, `republishLifecycle` and `publishEvent`; one registered locally too is started once, and one a Node engine announces is left to that engine, which applies its `where` and `input`. Announced subscribers have no `where` or `input`.

  The lifecycle sweep pages through marked runs, skipping those it cannot act on, until it has acted on `limit` runs or examined 1000, so runs owed only to other instances' subscribers cannot starve it; `sweepRunWaits` likewise skips waits on runs still in flight.

  Subscriptions are announced on every transport. Each engine with `onEvent` subscriptions keeps a lifecycle registry run in the state store (`engine.heartbeatLifecycleRegistry()`, called by `sweepLifecycleEvents`): a completed run of the internal `__lifecycle_registry` workflow (`LIFECYCLE_REGISTRY_WORKFLOW`), id `__lifecycle_registry:<instanceId>` (`lifecycleRegistryRunId`), its subscriptions in `input` (`LifecycleRegistryEntry`) and its `updatedAt` refreshed every 10s (`LIFECYCLE_REGISTRY_HEARTBEAT_MS`). Fresh rows (`LIFECYCLE_REGISTRY_TTL_MS`, 35s) count as subscriptions a Node engine announces, next to worker descriptors' `subscribes`, so with the db, SQS, event-emitter or no transport a subscriber registered on another instance is owed its events too. Any engine deletes rows not refreshed for 10 minutes (`LIFECYCLE_REGISTRY_STALE_MS`). Retention never prunes them and does not count them toward `maxCount` (every store adapter leaves the registry workflow out of a policy's scope, and `retentionKeeps(tags)` also checks `LIFECYCLE_REGISTRY_TAG`), and `RunQuery` gains `excludeWorkflows`, which the store-backed run gateway uses to keep them out of the dashboard's lists, counts and pickers.

  A run some workflow subscribes to records its root span's traceparent with its first suspend as well, so a subscriber's span links to the source run even when the run was resumed and settled in a process that never saw its first turn. No store write is added.

  The tenant proxy carries the lifecycle verbs: `RunRequestKind` gains `{ kind: 'republishLifecycle', target }` and `{ kind: 'workflowLifecycle', workflow }`, answered by `RunRequestResponder` (a one-run republish refuses another tenant's run like `retry`; a by-workflow one is read over the requester's namespace, through the new `namespace` field of `RepublishLifecycleTarget`) and sent by `ProxyRunGateway.republishLifecycle` / `workflowLifecycle`. Over the proxy, `workflowLifecycle` and a run detail's `workflowLifecycle` / `lifecycleSubscribers` list only the tenant namespace's subscribers (`engine.workflowLifecycle(workflow, { namespace })`: registry runs in it, descriptors serving it by `namespace` or `@<tenant>` group, the engine's own when it is that namespace's engine). Against an operator that does not know the verbs the proxy fails with a `RunGatewayError` coded `unsupported-request` instead of timing out, and the dashboard answers 501.

  A settled run is owed only to the subscribers of its own namespace. An engine with no namespace that settles a tenant's run no longer marks it as owed to subscribers announced in other namespaces, which never started and kept the run from being pruned. `engine.lifecycleSubscribers(workflow, kind, namespace?)` takes the run's namespace (without it, every namespace's): this engine's subscribers when it has no namespace or the run's, registry runs written by an engine in that namespace or with none, and worker descriptors serving that namespace. `LifecycleRegistryEntry` gains `engineNamespace: string | null`, read with `lifecycleRegistryNamespace(input, rowNamespace)`, since an engine with no namespace and one in `default` both keep their registry run under `default`; a row written without it under `default` reads as every namespace, so a rolling deploy loses no subscriber. A namespaced engine reads its namespace's registry runs and `default`'s. The orphan check, the live publish, the sweep and `republishLifecycle` use the same scope, so owed tags already written for another namespace are dropped as orphans after 24h.

  The dashboard and Telescope show every lifecycle feature. A run detail carries `lifecycleDeliveries` (a `LifecycleDelivery` per subscriber of a settled run: `started` with its run and status, `owed` with `owedSince` and `orphanAt`, `coalesced` with the accumulator run when derivable through the new `engine.coalescedSubscribers(run)`, or `not-started`; `LifecycleDeliveryState`, `lifecycleDeliveriesOf`), `waitsFor` and `awaitedBy` (`RunWaitLink`, the `ctx.waitForRun` waits on either side), and `triggeredBy` as a `LifecycleSource` with the source run's `status`, `namespace` and trace id (`traceIdOfTraceparent`). The summarized detail's ETag covers what those links read (`extendEtag`). `RunWaiting.on` gains `'run'` for a run parked in `ctx.waitForRun`. Through the tenant proxy, waiting runs of other namespaces are dropped and a linked run in another namespace keeps only its id. The console shows "Lifecycle subscribers", "started by" with the source trace id and a copy button, "Waiting for run" / "Awaited by", a "lifecycle pending" filter chip, and per-subscriber "N started · M failed" counts on the workflow page (`triggerCounts`, `WorkflowLifecyclePage`), counted by the new `MetricsSnapshot.triggerFailedBySubscriber` (Prometheus `durable_runs_trigger_failed_total{workflow,subscriber}`). Telescope records `run.triggered` and `run.trigger_failed` with a family, tags a lifecycle-started run's `run.started` with `lifecycle`, `source:<run id>` and `sourceTrace:<trace id>`, records it under a span linked to the source run's trace (`runSpanContext`), and the Workflows dashboard adds "Failed triggers", "Owed lifecycle events" and "Owed runs" under "Needs attention" and a "Lifecycle" section (`durable.failedTriggers`, `durable.owedLifecycle`, `durable.lifecycleTriggers`).

  A subscriber whose start failed is recorded on the settled run: the update that drops its owed tag (live publish, sweep, republish or orphan drop) adds `durable:trigger_failed:<subscriber>` (`LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX`, read with `triggerFailedSubscribersOf`), and a later successful start removes it, with no extra store write. `LifecycleDeliveryState` gains `'failed'` and `LifecycleDelivery` an optional `error`; the message is not stored, so `lifecycleDeliveriesOf` leaves `error` unset. The tag stays out of the lifecycle event's `tags`. A republish retries a failed debounced/batched subscriber too. The dashboard shows a **failed** row with a per-subscriber **Republish** button (`durableClient.republishLifecycle(id, subscriber)`), filling in the error from a `run.trigger_failed` event seen while the page is open.

  The run view adds an **Events** panel: the run's engine events as the SSE stream delivers them (type, UTC time, links to the run a `run.triggered` started, the subscriber of a `run.trigger_failed` with its error, a child step's child run, and the run that started this one), the last 200 kept in memory and nothing stored. The stream stays open while a settled run is open, refetching its detail on `run.triggered` and `run.trigger_failed`. The client's `EngineEvent` type gains the `run.blocked`, `run.routed`, `run.unrouted`, `run.triggered` and `run.trigger_failed` types and their `namespace`, `error`, `reason` and `triggeredRunId` fields.

  `StateStoreContext` (the store conformance suite) gains `flushStatementLog`, which resolves once `statements` / `statementLog` count every statement sent before it. The Prisma DB spec implements it with a marker query, so a statement Prisma reports late is no longer counted as the next call's, which made the Postgres "settleCheckpointsIfPending sends none of the input" and "listCheckpointsForReplay reads no input column" cases fail intermittently.

  A run that settles before its owed set is known is not lost. The terminal write no longer waits for the fleet's announcements: it uses the last read and refreshes it in the background. With no usable read (an engine that just booted, or whose last read failed) it tags the run `durable:lifecycle:pending` alone, meaning the owed set is unresolved; the first publish with a good read (live or sweep, any instance) resolves it to every subscriber of the run's namespace that has not started or failed, and until then an instance starts only its own subscribers that do not coalesce. Runs marked only `pending` by earlier builds resolve the same way. The sweep also heals runs settled in the last 2 minutes (`LIFECYCLE_HEAL_WINDOW_MS`) that missed a subscriber announced after the settling engine last read the announcements, reading each source workflow's recent runs with the new `RunQuery.updatedAfter` (every store adapter, covered by the conformance suite); a later subscriber is backfilled with `republishLifecycle`. The registry is read a page of 1000 rows at a time to the end. `triggeredSubscribersOf(tags)` reads a run's triggered subscribers.

  Concurrent publishers of one run no longer overwrite each other's tags. Every lifecycle tag update (live publish, sweep, heal, republish, orphan drop) holds the run's lease (`tryLockRun`, owner `<instanceId>#lifecycle#<uuid>`), retrying for about 1.5s; a sweep skips a run it cannot lease until its next tick, and a republish reports it in `failed` as `run <id> is being published elsewhere; try again`. `run.triggered` and `run.trigger_failed` are emitted by the publish whose write recorded them, once per subscriber. A debounce/batch accumulator counts a routed event once by its id (the lifecycle event's source run), remembering the last 1000 ids across bursts (`ACCUMULATOR_SEEN_MAX`), so a lifecycle event published twice never counts twice.

  `republishLifecycle` requires `limit` to be a positive integer. Through the tenant proxy, a `limit` that is not one, or a `subscriber` that does not subscribe to the workflow in the tenant's namespace, is refused with a `RunGatewayError` coded `bad-request` (`BAD_RUN_REQUEST`; HTTP 400 from the dashboard), and a larger `limit` is lowered to 1000 (`TENANT_REPUBLISH_MAX_LIMIT`). The responder checks the subscriber with the new optional `RunGateway.lifecycleSubscribers(workflow, kind, namespace)`, which the store-backed gateway implements.

  Two `@OnWorkflowCompleted` / `@OnWorkflowFailed` decorators on one workflow with the same `debounce` / `batch` settings no longer fail when each writes its own `key` arrow: keys compare by source text. Keys written differently still fail at decoration.
  A delivery into a debounce/batch accumulator is recorded on the settled run: the publish that routes it (live, sweep, resolve, heal or republish) adds `durable:coalesced:<subscriber>` (`LIFECYCLE_COALESCED_TAG_PREFIX`, read with `coalescedSubscribersOf`) in the same tag write, and emits `run.triggered` exactly when it adds that tag, so a healed coalesced delivery is reported once. The heal counts the tag as known and never routes that subscriber again, a republish routes it to a run without the tag (so a coalescing subscriber added later is backfilled, like any subscriber without a `durable:triggered:` tag) and to a run with it only when the run also carries its `durable:trigger_failed:` tag, and never marks a coalesced-tagged run owed again to an instance that cannot deliver it, `lifecycleDeliveriesOf` reports it as `coalesced`, and `isLifecycleTag` keeps it out of the event payload. The heal derives both its subscription filter and its run window from the `nowMs` it is given.

## 0.86.2

### Patch Changes

- [#441](https://github.com/DavideCarvalho/nestjs-durable/pull/441) [`93cd7b8`](https://github.com/DavideCarvalho/nestjs-durable/commit/93cd7b813f941dbe8cce2a4b32f9d92e5f73bf34) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Stop a run executing on two instances after a sleep wakes. A queued wake read the run while the same instance's timer hand-off held its short claim, the hand-off released it, and `execute` trusted the read and started a turn holding no lease, so another instance locked the run and ran beside it, and the first renewal, 15 s later on the default lease, reported the lease lost. `execute` now proves a re-entry with an owner-scoped renewal and never re-enters a claim in flight, and the hand-off's release is owner-scoped.

## 0.86.1

### Patch Changes

- [#439](https://github.com/DavideCarvalho/nestjs-durable/pull/439) [`e90d931`](https://github.com/DavideCarvalho/nestjs-durable/commit/e90d931f513759008056a62b32e9fb691124db6f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Singleton admission no longer deadlocks. A claim row-locked every active run of the workflow in no particular order, so concurrent claims could lock in opposite orders; the database killed one (Postgres `40P01`) and its run stayed leased until the lease lapsed. A claim now locks only the active runs of its own key, ordered by id, on Postgres and MySQL, so claims queue and different keys never wait for each other. SQLite keeps its single-writer lock. The gate retries a claim the database aborts as a lock conflict, then parks the run on its retry timer instead of stranding it.

## 0.86.0

### Minor Changes

- [#438](https://github.com/DavideCarvalho/nestjs-durable/pull/438) [`e01a27c`](https://github.com/DavideCarvalho/nestjs-durable/commit/e01a27c92c7eae891c976b831b0a5b7ff5b02224) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A run whose `workflow@version` is registered on no instance (the workflow was renamed or deleted with runs in flight) no longer loops forever. Once it has been due for `unregisteredWorkflowGraceMs` (default 24h, counted from its `wakeAt` for a parked run), it moves to `dead` with a `workflow_not_registered` error, fires `onDead` and reaches the dead-letter workflow. Before, every poll tick skipped it and logged `is not registered — keep the prior version deployed` again. A rolling deploy's skew, where the pod on the prior version picks the run up within seconds, is unaffected. Set `unregisteredWorkflowGraceMs: 0` to keep the old skip-forever behavior.

## 0.85.12

### Patch Changes

- [#436](https://github.com/DavideCarvalho/nestjs-durable/pull/436) [`bd750af`](https://github.com/DavideCarvalho/nestjs-durable/commit/bd750afb6f1ce3de45beb6eebee5159587a52a89) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Step events reach other instances in batches. The engine published every lifecycle event on the
  control plane, one message each, and a wide fan emits two per step: a 40,000-step fan published 80,000
  messages, each delivered to every pod. In flip dev each Redis `PUBLISH` of them took 10–53 ms (slowlog)
  and stalled every other command behind it. Step events now go out, in emit order, in one
  `{ kind: 'events', events }` message per batch (the events emitted while a publish is in flight share
  the next one, up to 500): 40,000 → ~600 publishes for a 20,000-step fan. A run's own events still go
  out one per message. An instance that does not know the `events` kind ignores it (the Python worker
  reads only `cancel`), and only misses other instances' step events, which no engine logic reads.

## 0.85.11

### Patch Changes

- [#432](https://github.com/DavideCarvalho/nestjs-durable/pull/432) [`268990e`](https://github.com/DavideCarvalho/nestjs-durable/commit/268990e6b3ac004b7b087fd961fab7e2b0592fb3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A wide step fan is written and dispatched in rounds of up to 2,000 steps: a round is dispatched as
  soon as its checkpoints commit, while the next round is written. Workers start on a 40,000-step fan
  after its first round instead of after every checkpoint of it has committed. No result can wake the
  run before the whole fan is written (the run stays `running` under the sending turn's lease), and a
  send cut short leaves the unwritten steps to the replay, which sends them once the written ones
  settle.

## 0.85.10

### Patch Changes

- [#430](https://github.com/DavideCarvalho/nestjs-durable/pull/430) [`73ded3f`](https://github.com/DavideCarvalho/nestjs-durable/commit/73ded3fff4c52154ea3e9741b62677b84460c96c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A step fan's join barrier asks whether any step is still pending instead of counting them. Every batch
  of results asked for a `COUNT(*)` over the fan's whole seq range, about 41 ms on a 40,000-step fan in
  MySQL, from every pod settling results. Stores get an optional `hasCheckpoints` that reads from the top
  of the range down and stops at the first match (a fan's highest seqs settle last): 0.9 ms on the same
  fan. Every bundled store implements it; a store without it is asked `countCheckpoints` as before.

- [#430](https://github.com/DavideCarvalho/nestjs-durable/pull/430) [`cccf750`](https://github.com/DavideCarvalho/nestjs-durable/commit/cccf7505aa92b7bd2519aef844c56c231921cc60) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Lifecycle events are recorded once across a deployment, by the instance that produced them. With a
  control plane every instance hears every event (that is what lets the dashboard live-tail a run from
  any pod), and the Telescope watcher, the core metrics, the OpenTelemetry spans and metrics and the
  diagnostics bridge each recorded every event they heard: once per pod. In a 12-pod deployment one
  40,000-step fan wrote 612,000 Telescope entries instead of about 80,000, and that write load saturated
  the database the run itself was using. The core now marks an event re-delivered from another instance
  (`isRemoteEvent(event)`), and those surfaces skip it. They read the mark by symbol, so an older core
  keeps working as before.

## 0.85.9

### Patch Changes

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`2dddfee`](https://github.com/DavideCarvalho/nestjs-durable/commit/2dddfeebcc97d2025576e62c5d403e3c61fc8e55) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - With `remoteRedispatchMs` set, a step fan's steps are written with their lease already stamped, and
  the run parks on it. Each step's lease was otherwise stamped on the fan's next turn, one write per
  step, and the run had no wake until then. A beat from a step's worker, on the instance that sent the
  fan, no longer reads the step to find its lease.

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`02295ec`](https://github.com/DavideCarvalho/nestjs-durable/commit/02295ecadf2040360a2d85548360d29ae1968508) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A wide step fan no longer spends most of its CPU remembering which results settled here, and the
  adaptive step concurrency no longer collapses to one on fast steps.

  - The engine's "settled here" maps were pruned by walking every entry once a map held 1,024, and in
    a fan every entry is younger than a lease, so each result walked them all: 12% of a 40k fan's CPU.
    Pruning now stops at the first entry still fresh, and a fan's steps are not recorded one by one
    (the fan's barrier covers them).
  - The adaptive controller read latency jitter as queuing: its baseline is the fastest completion of
    the window, and for 1–5 ms steps p50 sits several times above it with nothing queued, so it
    shrank to one or two at a time. p50 may now reach twice the baseline plus 5 ms before it counts
    as queuing. Growth doubles the limit until the first back-off, then adds √limit a tick (it added
    one every 2 s); until that first back-off, growth is re-decided after each limit's worth of
    settled steps instead of waiting for the 2 s tick. Step durations are timed with
    `performance.now()` instead of whole milliseconds.
    The Python worker's controller makes the same decisions (durable-worker 0.26.2).
  - The turn that joins a step fan no longer reads the fan's checkpoints twice: settled ones come from
    the turn's own snapshot, and only those it holds `pending` are read again.
  - The MikroORM store reads and writes checkpoints through the query builder instead of managed
    entities (`listCheckpoints`, `getCheckpoints`, `saveCheckpoints`, `saveCheckpointsIfPending`):
    40k rows read in 0.14 s instead of 0.7 s, written in 1.5 s instead of 2.2 s.

  A 40k-step fan on four local processes (MySQL, BullMQ): 42 s before, 16 s after; one process: 60 s
  before, 28 s after.

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`8c52b4e`](https://github.com/DavideCarvalho/nestjs-durable/commit/8c52b4e6232954b6176b4294f378c1e6a41f2ccf) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ProxyRunGateway` has `getRun`: a store-less pod reads a run without its timeline, through a new
  `getRun` run request the control plane answers from its store, after the same tenant check as every
  run-scoped verb. A caller that only needs a run's status no longer gets the whole run detail over the
  wire (about 8 KB for a 33-step run, against 0.26 KB). A control plane that does not know the verb
  answers with no data or an unsupported-request error, and the proxy then reads the run out of
  `getRunDetail` and keeps doing so for a minute, the way `getFanMembers` falls back.

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`56c5f14`](https://github.com/DavideCarvalho/nestjs-durable/commit/56c5f14f11969048a57c96233c03e7e8bd67997e) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A turn no longer reads the input of every step its run completed. The replay snapshot is read
  through the new optional `StateStore.listCheckpointsForReplay`, which returns `listCheckpoints`'
  rows without the input of a completed step, left out of the query itself; a pending or failed step
  keeps it, for its re-dispatch or retry. Every bundled store implements it and `CodecStateStore`
  decodes what it returns; a custom store without it gets `listCheckpoints`. The check a turn makes
  after suspending on a step, whether that step already settled, is now a `COUNT` where the store has
  `countCheckpoints`, so it no longer reads the step's input either. In a conversation of 100 KB-input
  steps, a resume at turn 20 read about 2.1 MB of checkpoints and now reads about 0.1 MB, whatever the
  turn. The run detail, `engine.listCheckpoints`, retry and re-dispatch still read every input.

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`03c7b01`](https://github.com/DavideCarvalho/nestjs-durable/commit/03c7b012351fbab76eadb0fad7a28c936b11927d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A step result's settle no longer reads the step's input. It reads the step's row through the new
  optional `StateStore.getCheckpointsForSettle`, which returns `getCheckpoints`' rows without their
  input, left out of the query itself; the engine uses it only when the store also settles
  column-wise. Every bundled store implements it and `CodecStateStore` decodes what it returns. A step
  with a 100 KB input read about 100 KB back when its result landed; it now reads a few hundred bytes.

- [#429](https://github.com/DavideCarvalho/nestjs-durable/pull/429) [`0fee814`](https://github.com/DavideCarvalho/nestjs-durable/commit/0fee814f16b888f6a18ada1d7988d7989fddd187) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A step's result settles its checkpoint without writing the step's input again. Through the new
  optional `StateStore.settleCheckpointsIfPending`, the engine writes only what a result changes
  (status, output, error, events and the two timings), with the same claim as
  `saveCheckpointsIfPending`: a duplicate delivery still loses. Every bundled store implements it, and
  `CodecStateStore` encodes what it writes. A step with a 100 KB input wrote about 100 KB of checkpoint
  per result; it now writes a few hundred bytes. A custom store without the method keeps the
  whole-row write. The store contract checks the new method, and checks that it sends none of the
  step's input when the factory returns a `statementLog`.

## 0.85.8

### Patch Changes

- [#428](https://github.com/DavideCarvalho/nestjs-durable/pull/428) [`a8a059c`](https://github.com/DavideCarvalho/nestjs-durable/commit/a8a059c76ca9d61fc5f2e622e637df9a3d991f06) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A worker boots while its first timer poll is still running, and the buffered-signal sweep costs a few queries per page instead of one per row.

  - **Boot no longer waits for the first poll.** `TimerPoller.onApplicationBootstrap` (and `RetentionPoller`'s) started the first poll and awaited it. Nest runs every `onApplicationBootstrap` before the HTTP server listens, so a first poll held up by a backlog kept the pod from passing its readiness probe and the rollout failed. The first poll is now started in the background. Shutdown still waits for the poll in flight, bounded by `shutdownTimeoutMs`.
  - **`engine.sweepBufferedSignals()` decides a page set-based.** For each buffered `child:` row it used to read the parent's checkpoints with a `LIKE` on the checkpoint name, and nothing indexes `(run_id, name)`. On a 40,000-child parent that meant one scan of 40,000 rows per buffered row. Now it reads every parent's run row in one batch: a gone or finished parent condemns its rows with no checkpoint read at all. For each parent that is still open, it reads the checkpoints the child ids point to by `(run_id, seq)` on the primary key, one call per parent per page. A `ctx.all` child `<p>.all.<first>.<i>` settles at seq `first + i`, and its fan's fold is at `first` (for a fan in waves, at `first + k * W`, where `W` is the length of wave 0's fold). A read by name is left only for ids that name no seq (an onError handler, a `ctx.startChild` child whose signal is not at its spawn seq, a fan in waves whose wave 0 did not fold).
  - **The sweep has a time budget.** One call stops starting pages or parent reads after 250 ms of wall-clock time and resumes from there on the next tick. It still never runs concurrently with itself.
  - **The child-completion check on the write path reads by key.** `childCompletionNeedsBuffer` runs on every completion of a wide fan that finds no waiter. It now does `getRun` plus one `getCheckpoints` for the child's seq and the fold's, instead of a `LIKE` over the parent's checkpoints.
  - The shared store contract checks that one sweep of 500 buffered rows of a 4,000-checkpoint parent sends at most 10 statements. It sends 6 on SQLite, Postgres and MySQL; it was 504 before.
  - An opt-in MySQL harness (`packages/store-mikro-orm/src/buffered-sweep.harness.db.spec.ts`, `DURABLE_HARNESS=1 pnpm test:db …`) reproduces the shape that broke a rollout: a 40k-child parent, 20k of its children's completions buffered, 42k buffered rows, ~380k checkpoints and ~167k runs. It measures one sweep tick and the write-path check.

## 0.85.7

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

## 0.85.6

### Patch Changes

- [#424](https://github.com/DavideCarvalho/nestjs-durable/pull/424) [`2bc6b22`](https://github.com/DavideCarvalho/nestjs-durable/commit/2bc6b223691d96e7a01ec4bb822b422c191cf612) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Child completions no longer pile up in `durable_buffered_signals`. A run that finished with no parent waiter buffered its completion on `child:<runId>` unconditionally, unless its parent held a byte-identical `signal:child:` checkpoint. So every root run (a controller start, a schedule) left a row behind, and so did a child of a settled `ctx.all` fan of 100+ children (folded into one `fan:` checkpoint) or one whose parent's copy came back from a MySQL `json`/Postgres `jsonb` column with its keys reordered. Nothing ever read those rows.

  The engine now buffers a child's completion only when its parent can still consume it: the parent exists, is not completed or cancelled, and does not already hold the outcome (compared ignoring key order, and counting a folded fan). A new `engine.sweepBufferedSignals()`, called by the NestJS timer poller, deletes the `child:` rows that fail that test, including ones earlier versions left: a few pages of 500 per tick until a pass ends, then every ten minutes; skipped on a namespaced engine. Stores gain `listBufferedSignals` (paged by id, by token prefix) and `deleteBufferedSignals`, covered by the StateStore contract. No schema change.

  A parent that joins a child which already finished settles it at once: `ctx.child` (a caller-chosen id, or a spawn joined later) in the same turn from the child's run row, a fan's children with a placeholder from an earlier turn likewise (with `failFast` honoured), and any child whose deferred start (in-process or a remote `startChild` command) finds it already finished gets its completion re-delivered to the waiter it now has. Before, such a parent waited for the reconcile wake, or forever with reconcile off.

## 0.85.5

### Patch Changes

- [#421](https://github.com/DavideCarvalho/nestjs-durable/pull/421) [`ee41acd`](https://github.com/DavideCarvalho/nestjs-durable/commit/ee41acd6756b37790dfe00af9a520aa2ead12ec6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Stamp the engine's own built-in workflows with an origin. The `__entity` runner behind durable
  entities and the `__evt_debounce` / `__evt_batch` `onEvent` accumulators now register with
  `origin: '@dudousxd/nestjs-durable-core'` (exported as `CORE_ORIGIN`), so a console's ORIGIN facet
  files that engine plumbing under the engine instead of leaving it unattributed next to the app's runs.

## 0.85.4

### Patch Changes

- [#420](https://github.com/DavideCarvalho/nestjs-durable/pull/420) [`71986d5`](https://github.com/DavideCarvalho/nestjs-durable/commit/71986d5df39662fe59a2dd20472f528cd0b9dbe6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Console ORIGIN facet: the row is now hidden unless at least one run has a named (package) origin, so a deployment where no run carries an origin no longer shows a useless `all N | unknown N`. Runs with no origin are labelled `app` (the app's own workflows) instead of `unknown`, with an updated tooltip, empty-state and run-header wording. The filter kind (`{ kind: 'unknown' }`) and the `?unattributed=true` param are unchanged.

## 0.85.3

### Patch Changes

- [#417](https://github.com/DavideCarvalho/nestjs-durable/pull/417) [`27354f0`](https://github.com/DavideCarvalho/nestjs-durable/commit/27354f0073f78ce524a8d709fc44d1a4e1e4ee57) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A wake that lands while its run's turn is still executing on another instance is no longer lost until the run's `reconcileMs` wake (5 minutes by default).

  - **The wake is kept for the turn.** A wake that cannot take the run's lease because a turn of the run is executing elsewhere (a signal, a child's completion, a step result) records a durable request, and the instance running that turn takes it after it releases the lease and runs the next turn. Before, the instance that received the wake looked again once, found the turn still running and gave up. Runs waiting on a fan of children were covered by a re-check after the turn, but a run waiting on a signal, or on a `ctx.child` whose completion had been overwritten, waited for its reconcile wake.
  - **`ctx.child` writes its timeline placeholder before it starts the child.** A child that finished before the placeholder was written had its completion overwritten by it, and the parent then saw the child as still running.
  - The shared run-dispatch contract (`runRunDispatchContract`) checks a child's completion, a fan's completions and a signal landing mid-turn on the other instance, for every transport.
  - **The SQL transport retries a statement the database rolled back to break a deadlock** (`ER_LOCK_DEADLOCK` on MySQL, `40P01` on Postgres) when it queues, takes or deletes a run, and queues a batch in run-id order. Queueing a batch while another instance took or deleted the same runs could deadlock on MySQL: the starts then waited for the next poll and the wakes resumed on the instance that raised them.

## 0.85.2

### Patch Changes

- [#419](https://github.com/DavideCarvalho/nestjs-durable/pull/419) [`e6ede8d`](https://github.com/DavideCarvalho/nestjs-durable/commit/e6ede8d64a8648e866c4b6e503aa550eb5b0e7c7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Schedule jitter follow-ups: `runSchedules` documents that it must be called with the same `engine` object every time (deferred windows are remembered per engine), and it drops a schedule's jitter memo once the schedule no longer has a jitter.

## 0.85.1

### Patch Changes

- [#418](https://github.com/DavideCarvalho/nestjs-durable/pull/418) [`495b6ca`](https://github.com/DavideCarvalho/nestjs-durable/commit/495b6ca225b66a30ffbda31c6f22b1efa3b59ca6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Schedule `jitter` no longer blocks the timer poll. `runSchedules` used to `sleep` each due schedule's jitter inside the tick, one schedule after another, so every other schedule and the rest of the poll (due timers, retries, timeouts) waited behind it. After a restart, with several jittered windows due at once, schedules fired many minutes late. Each window now gets its own fire time, up to `jitter` after the instance first sees it due, and a later tick starts it once that time has arrived. A window deferred past its interval still fires. Run ids and exactly-once are unchanged. The `sleep` option of `runSchedules` is deprecated and no longer called. Same fix as Agora (adonis-agora-durable#389).

## 0.85.0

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

## 0.84.1

### Patch Changes

- [#416](https://github.com/DavideCarvalho/nestjs-durable/pull/416) [`f0332dc`](https://github.com/DavideCarvalho/nestjs-durable/commit/f0332dcc095bd5fd77507e872a6ddb6e4991d986) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Tenant tokens, follow-ups to `verifyTenant`:

  - `ProxyRunGateway` rejects with an exported `RunGatewayError` whose `code` is typed (`unauthorized`, `cross-tenant`, ...). It used to be a plain `Error` with an untyped `code`.
  - With a `tenantToken` provider, the request timeout now starts once the token has resolved, so a slow provider no longer eats into the control plane's deadline. A provider that rejects fails the request.
  - Documented that `VerifiedTenant.capabilities` is carried but not enforced by the responder yet.

## 0.84.0

### Minor Changes

- [#414](https://github.com/DavideCarvalho/nestjs-durable/pull/414) [`cf36269`](https://github.com/DavideCarvalho/nestjs-durable/commit/cf36269117d17d1e7f742378fe6e5ab9947ce987) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Signed tenant tokens for the store-less cluster, wire-compatible with Agora. A control plane can set `verifyTenant` (e.g. `hmacTenantVerifier(secret)`) on `DurableModule.forRoot`: the `tenant` on each incoming run request and start-run is then treated as a signed token, the tenant is derived from it, and an invalid, tampered or missing token gets an `unauthorized` error reply (run requests) or creates no run (start-runs). Tenant pods present their token with the new `tenantToken` option (a string, or a function called before every request), minted by `signTenantToken(tenant, secret, { ttlMs? })`. Tokens and the `unauthorized` reply are byte-identical to Agora's, so the two libraries interoperate. Both options are optional: without them the wire `tenant` is trusted verbatim, as before. An explicit `topology: { role: 'control-plane' }` without a verifier now logs a warning at boot; a plain operator boots silently. `ProxyRunGateway` errors now carry the reply's `code`.

## 0.83.0

### Minor Changes

- [#410](https://github.com/DavideCarvalho/nestjs-durable/pull/410) [`1b2ad79`](https://github.com/DavideCarvalho/nestjs-durable/commit/1b2ad7970a67fcaa188677ea759afaaa3919a6e9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `schedules` takes the workflow class: `{ key: 'daily-report', workflow: DailyReportWorkflow, cron: '0 2 * * *' }`, the same reference `ctx.child` and `engine.start` take. A registered name still works, for a workflow in another runtime.

  - `ScheduledWorkflow<typeof DailyReportWorkflow>` checks `input` against the class's `run`. The plain `ScheduledWorkflow` accepts any input, as before.
  - A schedule whose class isn't decorated with `@Workflow` makes the app fail to boot, instead of failing on every tick.

- [#411](https://github.com/DavideCarvalho/nestjs-durable/pull/411) [`1fb5681`](https://github.com/DavideCarvalho/nestjs-durable/commit/1fb5681eef1d0cb87bcc71d1573cbae402929008) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `runSchedules` catches up with `@adonis-agora/durable`:

  - **Fix: `jitter` no longer stalls the timer poll.** A schedule with `jitter` slept up to that long on every tick, even when its window had already fired, holding up due timers, retries and timeouts behind it. It now sleeps once per window, only when the window has no run yet.
  - Each engine remembers the windows whose run it has seen exist, so a window that already fired costs no store read on later ticks. Idempotency is unchanged: a window this process has not seen still goes to the store.
  - `runSchedules` returns only the run ids it started. It used to return the current window's id on every call for the rest of the window.
  - `ScheduledWorkflow.namespace` stamps the runs with a namespace instead of the firing instance's own, for a workflow only one pool can run.
  - `runSchedules` stops firing once the engine is draining. `WorkflowEngine.isDraining()` is public.

- [#403](https://github.com/DavideCarvalho/nestjs-durable/pull/403) [`6c881fd`](https://github.com/DavideCarvalho/nestjs-durable/commit/6c881fd2fa5c0d6d4138dc4e15c1738ac3957fdc) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Scheduling helpers for NestJS apps, without reaching into `-core`.

  - `scheduleRunIdAt(schedule, nowMs)` is now public. It returns the run id of a schedule's window at `nowMs`, so `engine.getRun(scheduleRunIdAt(dailyReport, Date.now()))` finds the run a schedule started, from the same `ScheduledWorkflow` object the module was given, without rebuilding the id from its key, cron expression and timezone.
  - `@dudousxd/nestjs-durable` re-exports `runSchedules`, `scheduleRunIdAt`, `scheduledRunId`, `prevCronFireMs` and the `ScheduledWorkflow` / `RunSchedulesOptions` types.

- [#409](https://github.com/DavideCarvalho/nestjs-durable/pull/409) [`1874fd5`](https://github.com/DavideCarvalho/nestjs-durable/commit/1874fd5ed5689fee67b1948af1f292d4bd16a458) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `SchemaValidationError`: schema failures are one error class, with the same codes, message and `details` as `@adonis-agora/durable`.

  - `@Workflow({ input, output })` and `@Step({ input, output })` throw a `SchemaValidationError` (exported from core, a `FatalError`), still with `code: 'invalid_input'` / `'invalid_output'`.
  - `details` changes from the issues array to `{ issues }`, and the error also has `.issues`. Each issue is `{ message, path: string[] }`; `path` is now always present (`[]` for an issue on the value itself). An alert or an onError handler reading `failure.error.details[0]` must read `failure.error.details.issues[0]`.
  - A rejected `ctx.upsertSearchAttributes` write throws a `SchemaValidationError` with `code: 'schema_validation'` (it was a plain `Error`), so it is never retried and can be routed. Its message is now `invalid workflow "<name>" ctx.upsertSearchAttributes: <key>: <message>`.
  - An onError route for `schema_validation` — `@OnError(SchemaValidationError)`, whose `static code` it is — also catches `invalid_input` and `invalid_output` when no route names them.

## 0.82.0

### Minor Changes

- [#406](https://github.com/DavideCarvalho/nestjs-durable/pull/406) [`4d9e840`](https://github.com/DavideCarvalho/nestjs-durable/commit/4d9e8406948130b55de0072e1276bbe06666ddd3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `CodecStateStore` takes an optional third argument, `{ coverage: 'payloads' | 'extended' }`.

  The default, `'payloads'`, keeps today's behaviour: run and step `input`/`output` (plus schedule input and buffered signal/event payloads) go through the codec, and step `events` and step/run `error` are stored as written. `'extended'` also encodes step `events`, step `error` and run `error`, on every write and read path. Ids, status, tags, search attributes and other queryable metadata stay clear in both modes, and a patch with `error: undefined` still clears the error.

  Only enable `'extended'` on a fresh table, or with a codec whose `decode` passes through values it didn't encode: rows written before the switch hold those fields as plaintext.

- [#406](https://github.com/DavideCarvalho/nestjs-durable/pull/406) [`4d9e840`](https://github.com/DavideCarvalho/nestjs-durable/commit/4d9e8406948130b55de0072e1276bbe06666ddd3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Lease takeover fencing, and `drain()` releases leases on timeout.

  **Fencing.** The engine used to ignore the result of its lease renewals. A turn that stalled past `leaseMs` (a blocked event loop, a long GC pause, a store outage) kept running after another instance had taken the run over, and then wrote its outcome over the new owner's work. Now a renewal that reports the lease lost fences that execution: its completion, failure, suspension, continue-as-new, saga undo, blocked park or remote-turn decision is not written (the store's current state is reported instead), and it no longer releases the lease, which belongs to the new owner. It logs `[nestjs-durable] lost the lease of run … while executing it`. A renewal that throws is still not treated as a takeover, and a lease a turn gives away on purpose (a remote turn suspending on its dispatched decision) is not mistaken for one.

  **Drain.** When `drain(timeoutMs)` (`shutdownTimeoutMs` in `DurableModule`) runs out of budget with runs still executing, it now releases their recovery leases, fencing those turns first, so another instance recovers them on its next pass instead of waiting up to `leaseMs`. It logs which runs it released.

  **`StateStore.releaseRunLock(runId, owner?)`.** The new optional `owner` argument makes the release owner-scoped: only a lease `owner` still holds is cleared. The drain uses it so it never frees a lease another instance already took over. Every first-party store, the in-memory store and `CodecStateStore` implement it; a third-party store that ignores the argument keeps working (it releases unconditionally, as before). The state-store conformance suite in `@dudousxd/nestjs-durable-testing` gains a case for it.

  Also adds `engine.listCheckpoints(runId)`, a pass-through to the store.

- [#406](https://github.com/DavideCarvalho/nestjs-durable/pull/406) [`4d9e840`](https://github.com/DavideCarvalho/nestjs-durable/commit/4d9e8406948130b55de0072e1276bbe06666ddd3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Replay fixtures for CI.

  - The testing kit adds `captureHistory(engineOrStore, runId)`, `serializeRunHistory(history)` and `parseRunHistory(json)`. Use them to capture a run with its checkpoints as a JSON fixture, commit it, and assert it with `assertReplayable(register, parseRunHistory(json))`.
  - `durable export <runId> [--out file]` writes the same fixture from your configured store.
  - Both writers stamp core's new `RUN_HISTORY_FIXTURE_VERSION` (re-exported by the testing kit), and `parseRunHistory` rejects a fixture stamped with any other version. A fixture without `version` is read as version 1.

- [#406](https://github.com/DavideCarvalho/nestjs-durable/pull/406) [`4d9e840`](https://github.com/DavideCarvalho/nestjs-durable/commit/4d9e8406948130b55de0072e1276bbe06666ddd3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Stalled-run pager.

  - `engine.onStalled(listener)` reports stranded runs: a run untouched for `stalledAfterMs` (default 15 minutes) that is either suspended with no wake timer, or parked on an old pending remote step that nothing is leasing. `engine.sweepStalled()` does the sweep. It is throttled to one pass a minute, skipped while draining, a no-op without listeners, scoped to the engine's namespace, and it reports each stranded episode once per instance.
  - The NestJS timer poller calls `sweepStalled()` every tick on a driving operator. `DurableModule` gains the `stalledAfterMs` and `onStalled` options.
  - `engine.listStalledRuns(opts)` and the standalone `findStalledRuns(store, opts)` run the same query on demand.
  - CLI: `durable inspect --stale[=<duration>]` lists stranded runs (default threshold 15m), and `--namespace <ns>` narrows any listing.

## 0.81.0

### Minor Changes

- [#401](https://github.com/DavideCarvalho/nestjs-durable/pull/401) [`9032b8c`](https://github.com/DavideCarvalho/nestjs-durable/commit/9032b8c86ce8e7217e6e022e035ea93a0625fedc) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `executionTimeout` now also cancels runs that are `pending` or `blocked`.

  The sweep used to look only at `running` and `suspended` runs. A run no worker ever picked up (`pending`), or one no live worker has the capabilities for (`blocked`), never expired, while a run that started and then hung was cut off at its deadline. All four statuses are now swept, counted from the run's `createdAt` as before. A run in `cancelling` is still left alone, so its saga undo finishes and it ends `cancelled` on its own.

  If a workflow has an `executionTimeout` and its runs can wait in the queue (or `blocked`) longer than that, those runs are now cancelled with `code: 'execution_timeout'` when they used to wait.

- [#405](https://github.com/DavideCarvalho/nestjs-durable/pull/405) [`c6eaaa2`](https://github.com/DavideCarvalho/nestjs-durable/commit/c6eaaa2a1720481ac09e4dd94e8f1626c12431b4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Immediate self-reclaim after a crash, and singleton admission that is safe during a rolling upgrade.

  **Self-reclaim.** Since 0.80, recovery only lists runs whose lease is free or expired. A pod with a stable `instanceId` that was killed without a graceful shutdown (OOM, SIGKILL) therefore waited up to `leaseMs` for its own leases after it restarted. Recovery now also reclaims, right away, the runs still leased by its own `instanceId` whose lease expires before this process's boot time plus `leaseMs`. Those leases were taken by the previous process. Any lease this process takes or renews expires later than that, and a run this process is executing (its in-process run gate is open) is skipped. A gate is held while such a run is recovered, so a resume landing meanwhile queues behind it. Other instances still wait for the lease to expire. `StateStore.listOrphanedRuns` takes an optional fourth argument, `ownedBy: { owner, lockedBefore }`, implemented by every bundled store, the in-memory store and `CodecStateStore`, and covered by the store contract. A custom store that ignores it keeps the 0.80 behaviour. This relies on a live `instanceId` being unique per process.

  **Singleton rolling upgrade.** Replicas older than 0.73 admit singleton runs by a scan and write no `durable:singleton:admitted` tag, so a new replica could start a second run beside an old replica's holder. The holder count now also includes legacy holders: untagged `running`/`suspended`/`cancelling` runs of the key that lack the new reserved `durable:singleton:tracked` marker, or that sit inside the old scan's `limit` window. New replicas write that marker on a singleton run's first execution and on every denial (`singletonAdmissionDenialPatch` now returns `tags`). Admission and terminal settlement remove it, and it is stripped from user start tags (`SINGLETON_RESERVED_TAGS`). Legacy waiters keep their FIFO place, and the new admission takes over once a legacy holder settles. The singleton and production docs no longer tell you to drain singleton runs before upgrading.

### Patch Changes

- [#404](https://github.com/DavideCarvalho/nestjs-durable/pull/404) [`b687ab6`](https://github.com/DavideCarvalho/nestjs-durable/commit/b687ab6e6f432cde1c16bb1cebad24fd3cae5044) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Correctness fixes ported from the AdonisJS sibling's audit.

  - `ctx.callEntity` and `ctx.signalEntity` are exactly once across replay. A replay of a `callEntity` still waiting for its reply used to send the operation again (two replays applied it three times), and a turn that died after a `signalEntity` dispatch applied it twice. The operation is now stored durably in the entity's buffer, tagged with the caller's `<runId>:<seq>`, before the caller checkpoints, and the entity's run is created with it. `callEntity` records a pending intent first and marks it as sent with a conditional write that never overwrites a reply that already landed. The entity skips a copy re-sent with the same id. The wake-up is a no-op message, so ops stay in arrival order, and a lost wake-up is recovered by the `reconcileMs` sweep.
  - `ctx.webhook().wait()` consumes a callback that arrived before the wait. `engine.signal` buffered it, but the wait never read the buffer, so the run waited forever. The wait now checks the buffer, registers, then checks again, like `ctx.waitForSignal`.
  - The dashboard's `POST webhooks/:token` buffers an early callback when the token's run exists and isn't terminal, and answers with the run's status. It answers `404` for a non-webhook token, an unknown or terminal run, or a wait that already resolved, and buffers nothing for those. Before, every unmatched POST left a buffered row behind and still answered `404`. A duplicate that races a callback resolving the same wait takes its buffered row back and answers `404`.
  - A child moved to `dead` by recovery (`maxRecoveryAttempts`) now notifies its parent right away as a failed child (`ctx.child` throws, `ctx.all`/`allSettled` record it). Before, the parent waited for its reconcile wake.
  - An empty-string namespace is the `default` pool. An engine configured with `namespace: ''` stamps and polls `'default'`, a run started with `{ namespace: '' }` is stamped `'default'`, and a run stamped `''` is no longer refused by a `'default'` engine's resume and decision guards. An unset namespace is still the operator. Every store writes `''` as `'default'`. The Drizzle stores (SQLite and Postgres) also read legacy `''` rows back as `'default'` and match them with every `'default'` filter. On the MikroORM, Prisma and TypeORM stores, rewrite legacy rows once with `UPDATE durable_workflow_runs SET namespace = 'default' WHERE namespace = ''`. Such rows exist only if an engine ran with `namespace: ''` before this release.
  - bullmq: a negative, NaN, infinite or above-2^31-1 `pingIntervalMs` falls back to the default instead of PINGing about every millisecond. A rejecting heartbeat handler is logged instead of becoming an unhandled rejection. When one `onDecision` handler fails, every handler runs to completion and each failure is reported before the decision is redelivered; before, the redelivery ran the others again while they were still running.
  - event-emitter transport: a rejection while processing a task goes to `onError` instead of becoming an unhandled rejection.

## 0.80.1

### Patch Changes

- [#398](https://github.com/DavideCarvalho/nestjs-durable/pull/398) [`696b5b9`](https://github.com/DavideCarvalho/nestjs-durable/commit/696b5b9cb4202cf4fcda7a6cb5ba84072803beea) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Follow-ups to the in-process run gate, settle compare-and-set and orphan-only recovery:

  - A run parked `blocked` releases its lease best effort, like every other settle path. A failing release no longer replaces the `blocked` outcome with the lease error (or surfaces as an unhandled rejection for a background turn).
  - Recovery on a store without `listOrphanedRuns` reclaims at most 500 orphans per pass (oldest first), the same bound as the store query, instead of every orphan at once.
  - `updateRunIf` with a patch that maps to no column is a pure compare on the Prisma and TypeORM stores, like the Drizzle and MikroORM ones: Prisma reported `false` on a match and TypeORM threw. The shared store contract gains a case for it.
  - `WorkflowService.waitForRun` accepts `until: 'terminal'` (it already forwarded it to the engine; the type now says so), which is what awaiting a delayed (`startAt`) run needs.

## 0.80.0

### Minor Changes

- [#395](https://github.com/DavideCarvalho/nestjs-durable/pull/395) [`069d58a`](https://github.com/DavideCarvalho/nestjs-durable/commit/069d58a4ee4d6deaab4ea913a06201c7244854c8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Periodic recovery only touches orphaned runs. `recoverIncomplete` runs on every timer tick on every worker, and it listed every `running`/`cancelling` run and issued a lock-attempt UPDATE for each one, including every healthy run whose lease a live turn was renewing. It now asks the store for orphans only, through the new optional `StateStore.listOrphanedRuns(nowMs, limit, namespace?)`: incomplete runs whose lease is free or expired, oldest first, at most 500 per pass. On a healthy fleet that is about zero rows per tick. Every bundled store implements it as one indexed query, `CodecStateStore` forwards it, and the shared `runStateStoreContract` gains a case for it. A store without it still works: the engine lists the incomplete runs as before and skips the leased ones in memory, which still spares the per-run lock attempts.

  With more than 500 orphans at once (a whole fleet restarting with many runs in flight), one pass reclaims 500 and the next tick takes the rest. If you drive `engine.recoverIncomplete()` yourself instead of through the timer poller, call it on an interval, not only once at boot.

- [#395](https://github.com/DavideCarvalho/nestjs-durable/pull/395) [`b30fde6`](https://github.com/DavideCarvalho/nestjs-durable/commit/b30fde6eaff947b2298300157f6c22c6abd7fc93) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A turn's outcome no longer overwrites a run that was cancelled, completed or dead-lettered while the turn ran. A turn settles from a snapshot read before the body ran, and `settleRun` wrote `completed` and `failed` unconditionally (only the `suspended` write re-read the run first, and only looked for `cancelled`). So a plain `cancel()` landing while a step body was still executing was overwritten when the body finished: the run ended `completed` (or `failed`), `run.completed` was emitted and the parent was notified, for a run the operator had cancelled.

  Settling is now a compare-and-set on the run's status through the new optional `StateStore.updateRunIf(runId, expectedStatuses, patch)`, which applies the patch only while the status is one of `expectedStatuses` and resolves whether it wrote. Completed and failed outcomes write over any status except `cancelled`, `completed` and `dead`; a suspend or `blocked` park also leaves a `cancelling` run alone, so a compensating cancel requested mid-turn is finished by its compensation turn instead of parking as `suspended`. A settle that loses the race reports the run's current state and emits nothing.

  Every bundled store implements `updateRunIf` as one conditional `UPDATE … WHERE id = ? AND status IN (…)`: TypeORM, MikroORM, Prisma, Drizzle (SQLite/MySQL and Postgres) and the in-memory store. `CodecStateStore` forwards it, encoding the patch like `updateRun`. A custom store without it still works: the engine re-reads the run and then writes, which narrows the race but cannot close it. The shared `runStateStoreContract` gains `updateRunIf` cases that expect the method, so a custom store running the contract fails them until it adds it.

- [#395](https://github.com/DavideCarvalho/nestjs-durable/pull/395) [`e3e2724`](https://github.com/DavideCarvalho/nestjs-durable/commit/e3e272489df746d640a37289f6de4b9fd342747c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `StartOptions.startAt` (epoch ms or a `Date`) delays a run's start. The run is created `suspended` with its `wakeAt` set to that time, the same durable timer `ctx.sleep` parks on, and the timer poller starts it once due, on any instance. Nothing is held in memory and the delay survives restarts. A time that is not in the future starts the run at once. While it waits the run reads `suspended`, `start` returns `suspended`, and it counts as in flight for singleton back-pressure and concurrency quotas; it skips the `run.started` event's `pending → running` hop.

### Patch Changes

- [#395](https://github.com/DavideCarvalho/nestjs-durable/pull/395) [`25a645c`](https://github.com/DavideCarvalho/nestjs-durable/commit/25a645cf0ea1f263690e68df385c819b49efdbb7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A lease release that fails no longer escapes the end of a turn. The `finally` that ends a turn releases the run's lease on the failure path too, where the thing that failed the run is often the same store the release talks to (a step that violated a DB constraint leaves Postgres refusing every further statement on that connection). The release then threw out of the `finally`: the caller of `resume()`/`signal()` got the lease error instead of the run's outcome, the post-turn re-drives of already-settled children and steps were skipped, and a turn driven as a background resume surfaced it as an unhandled rejection. The release is now best effort and logs a warning; the lease expires on its own and recovery re-drives whatever is still held. The remote-workflow paths that release after settling (cancel finalize, onError handoff, timeout) do the same.

- [#395](https://github.com/DavideCarvalho/nestjs-durable/pull/395) [`f2a3393`](https://github.com/DavideCarvalho/nestjs-durable/commit/f2a3393a50f079e75c9333bd2d648676c2c8152c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A run no longer executes twice at once in one process. The run lease is keyed by engine instance, and `execute()` skipped `tryLockRun` when its snapshot said this instance already held the lease, so a resume landing while this same process was still executing the run (a signal, a late step result, a child wake, an explicit `resume()`) ran the body concurrently and a step whose checkpoint was not written yet ran twice. Resumes of a run are now serialized in-process: one landing mid-execution is queued and re-drives the run once that execution has settled and released its lease (resumes queued meanwhile coalesce into it), so the wake is neither doubled nor lost. A run that calls `engine.resume()` on itself from inside its own execution gets the current status back instead of recursing. Across processes the lease still decides, unchanged.

## 0.79.0

### Minor Changes

- [#382](https://github.com/DavideCarvalho/nestjs-durable/pull/382) [`eefd017`](https://github.com/DavideCarvalho/nestjs-durable/commit/eefd01757304865595a8b32bd96786ed22981a95) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A run's step results are settled in batches. The results of one run that arrive while a batch is being written go into the next one, up to 256. A batch claims its checkpoints with one call to the new optional `StateStore.saveCheckpointsIfPending`, checks a step fan's join barrier once, and resumes the run at most once. With `resultConcurrency: 64`, a 5,000-step fan on SQLite drops from 4 SQL statements and one commit per result to about 2 statements and 1/64 of a commit.

  What stays the same: each step settles exactly once (a duplicate delivery, in the same batch or a later one, is dropped by the compare-and-set), the parent wakes once per settled wave, a failure still wakes it, and a result is acknowledged only after the write holding it commits. If the batched write rejects, the engine writes the batch's rows one by one, so one bad row fails only its own result. A barrier count that fails now resumes the run rather than failing the result. With `resultConcurrency: 1` (the default) every batch holds one result, which is the same path as before.

  `CodecStateStore` forwards `saveCheckpointsIfPending`, encoding every entry, when the store it wraps has it. The in-memory store implements it.

- [#373](https://github.com/DavideCarvalho/nestjs-durable/pull/373) [`4a9aa48`](https://github.com/DavideCarvalho/nestjs-durable/commit/4a9aa48a7a87c1ab263045ee6464547bd152f010) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.allSettled(workflow | step, inputs, { concurrency })`: the same fan as `ctx.all` in `waitAll` mode, resolving with one `{ status: 'fulfilled', value } | { status: 'rejected', id, error }` per input, in input order, instead of throwing a `GatherError`. A `FatalError` thrown in a dispatched step is no longer retried: it carries `retryable: false`, which the step result builders already honour.

- [#378](https://github.com/DavideCarvalho/nestjs-durable/pull/378) [`f4a6674`](https://github.com/DavideCarvalho/nestjs-durable/commit/f4a667449cd12ee7d82da2bf31c592fa8505c9d7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - onError and allSettled follow-ups:

  - Retrying a run whose failure was handed off runs its body again; the previous handoff is retired (renamed `onError:retried:<id>`), and a new failure goes to a new handler run. Handler runs are now `<runId>.onError.<attempt>`, and handoff checkpoints sit at seq 1,000,000,000 and up, past anything a body reaches.
  - `FatalError(message, code?, details?)`: `details` (JSON-serializable) travels on the `StepError` to the run's error, an onError handler's input, and, with `code`, through a child's completion to the parent: `allSettled` rejected items carry `code`/`details`, and a failed `ctx.child` throws a `FatalError` with them. The Python SDK takes `FatalError(..., details=...)` and adds `ctx.all_settled`.
  - A handed-off run is tagged `onError:<code>`, and the engine emits `run.routed`, or `run.unrouted` when the workers announce different routes. Announced routes are read once per 5s.
  - `engine.unservedOnErrorRoutes()`, and a boot warning from the Nest module, for routes whose handler nothing can run.

- [#383](https://github.com/DavideCarvalho/nestjs-durable/pull/383) [`cf54b7a`](https://github.com/DavideCarvalho/nestjs-durable/commit/cf54b7ad7a8eafc33020117ceb2b1ec7e1b37333) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - onError polish:

  - Metrics count `run.routed` / `run.unrouted` (`runs.routed`, `runs.unrouted`, `routedByCode`, Prometheus `durable_runs_routed_total{code}`); the OTel bridge adds `durable.run.routed` / `durable.run.unrouted` span events; Telescope tags them `routed` / `unrouted` and `onError:<code>`, with the `reason`.
  - The console shows a failure's `code` and `details` on the failed step and run.
  - The boot warning for an unserved onError route rechecks after 30s, so handlers whose workers start later are not reported.
  - A retry drops the run's `onError:<code>` tag along with the retired handoff.
  - `listCheckpointsByNamePrefix` and `listSignalWaiters` match a prefix literally on every SQL store: `_` / `%` were read as `LIKE` wildcards (and Prisma's `startsWith` on SQLite). New conformance case.
  - Python: `ctx.gather_calls_settled`.

- [#381](https://github.com/DavideCarvalho/nestjs-durable/pull/381) [`b1e3440`](https://github.com/DavideCarvalho/nestjs-durable/commit/b1e34400fb3f2f9e6c51d3a6309efb99f84bcd1a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A summarized run detail and a fan page no longer read the run's whole checkpoint list.

  - `StateStore` has two new optional methods. `checkpointStats(runId, { group? })` is one `GROUP BY parallel_group, status, <name kind>` that returns counts, seq and timestamp bounds and an attempt sum per bucket. `queryCheckpoints(runId, { group, excludeGroups, statuses, namePrefixes, offset, limit })` pages checkpoints in seq order. Every bundled store implements both, and `CodecStateStore` forwards them.
  - Core's `summarizeRunFromStore` and `pageFanFromStore` build the same `RunDetail` and `FanPage` that `summarizeTimeline` and `pageFan` build from a full read. They read the aggregates, the rows outside wide fans, the folded `fan:` checkpoints, up to 20 failures per fan and the first child edges. While a wide child fan is in flight they also read its completed `signal:child:` rows, because only the payload tells whether a child failed.
  - `StoreRunGateway` uses them when the store has both methods. Otherwise it falls back to the full read. On a 40,000-member step fan, a detail poll now reads 21 rows instead of 40,001, and a page of 100 reads 100.
  - The summarized detail and the fan page carry an `etag`, derived from the run row and the checkpoint buckets. `RunDetailOptions.ifNoneMatch` and `FanPageQuery.ifNoneMatch` let the gateway answer `notModified` after reading only the run and the buckets. The options travel through `ProxyRunGateway` unchanged, so a tenant's poll costs the operator the same.
  - Each store adds a `durable_step_checkpoints_group_idx` index on `(run_id, parallel_group, seq)`.
  - The shared `runStateStoreContract` now expects both methods. It checks them against their in-memory references, and checks that the detail and the pages built on them match the ones built from a full read. The fixture covers step fans, child fans, folded checkpoints, failFast, partial waves and narrow fans.

- [#374](https://github.com/DavideCarvalho/nestjs-durable/pull/374) [`b4ba4c1`](https://github.com/DavideCarvalho/nestjs-durable/commit/b4ba4c1fe3805bbd31ffda81209f36b6c8db8e34) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `onError` routes: when a run ends `failed` with an error whose `code` matches, the engine starts a handler workflow (`<runId>.onError`, input `{ runId, workflow, input, error }`) instead of failing the run, and the run settles with the handler's outcome. The run only follows its handler from then on; its body never runs again. Engine-orchestrated, so it holds for inline, in-app-worker and remote bodies: routes come from the local registration (`@OnError(ErrorClass | code?)` methods, `@Workflow({ onError })`, `register` / `registerRemote({ onError })`) or, for a workflow served by convention, from the `onError` its live workers announce on `WorkflowRegistration` (new golden fixture `descriptor-on-error.json`; the Python SDK announces it via `@worker.workflow(..., on_error=[...])`). `NonDeterminismError` now carries `code: 'non_determinism'`, which is never routed.

### Patch Changes

- [#374](https://github.com/DavideCarvalho/nestjs-durable/pull/374) [`c93d44c`](https://github.com/DavideCarvalho/nestjs-durable/commit/c93d44c78869007c993820cc0d2902a79ab1dba7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The console links an onError handler run (`<runId>.onError`) to the run it handles, and a run waiting on its handler reads "awaiting · failure handler <workflow>". `parentRunIdOf` reads `<parent>.onError` too, so the telescope watcher stamps the handler's `parentRunId`.

## 0.78.0

### Minor Changes

- [#371](https://github.com/DavideCarvalho/nestjs-durable/pull/371) [`c994829`](https://github.com/DavideCarvalho/nestjs-durable/commit/c994829354c64b5196fe4934ab7feef3971044c0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The console handles runs with wide fans. For a 40,000-member fan, a run's detail was a 19MB payload, re-fetched every 1.5s and on every live event. An in-flight child fan also fetched one detail per child, twice, and the view rendered a row, a graph node and a header chip per member.

  - **Summarized detail.** `RunGateway.getRunDetail(runId, { summarizeFansOver })` returns each fan wider than that as one `FanSummary` instead of its members:
    - the summary carries the label, size, counts per status (a failed child counts as failed, a folded checkpoint as the children it stands for), the time span and the first 20 failures;
    - `children` is capped at 200, with `childCount` carrying the real total;
    - the option is unset by default, so existing callers keep the full timeline.
  - **Fan pages.** The new optional `RunGateway.getFanMembers(runId, group, { offset, limit, failedOnly })` pages a fan's members. The store gateway implements both, the tenant proxy and responder carry them, and core exports `summarizeTimeline`, `summarizeFan`, `pageFan` and `childIdsOf`.
  - **Dashboard server.** `GET runs/:id` summarizes fans wider than 50 by default (`?full=true` for everything), and `GET runs/:id/fans/:group` pages one fan's members.
  - **Dashboard client.**
    - A summarized fan is one node in the timeline and the graph: `label ×size`, a progress bar per status, and the failures.
    - Expanding a fan loads its members page by page into a virtualized list, with a failed-only filter.
    - No child detail is fetched for a summarized fan, and other child fetches are capped at 50.
    - The header lists 12 child chips plus `+N more`.
    - Live events refetch at most every 1.5s, and the graph layout is memoized.
  - **A fan's declared size.** A child fan's `parallelGroup` now carries its size (`all:<seq>:n<size>[:failFast]`, still read in its old form), as a step fan's already did. `FanSummary` adds `total`, `notStarted` and `failFast`, and a fan declared wider than the threshold is summarized even when only a few of its members have started. The console shows `started of total`:
    - while the run is live, the members not sent yet (waves under `concurrency`) are **not started**;
    - once it has finished, members still running are **interrupted** and the rest **never ran**, marked `(failFast)` when that is why.

## 0.77.0

### Minor Changes

- [#367](https://github.com/DavideCarvalho/nestjs-durable/pull/367) [`c38e83c`](https://github.com/DavideCarvalho/nestjs-durable/commit/c38e83cd9d8261aac254b654bd47a762b7ea9592) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.all` over a `@Step`: `ctx.all(this.lines.processLine, lines, { concurrency })` runs one durable step per input instead of one child workflow per input, and returns the outputs in input order. A child costs a whole run (row, turn, lease, parent signal); a step costs a checkpoint and a dispatch.

  - The steps share a `parallelGroup` (`steps:<firstSeq>:<size>`), so the dashboard renders them as one fan.
  - The engine adds a join barrier for steps: a result resumes the workflow only when no step of the fan is still `pending`, or when one fails. The workflow replays once per settled wave instead of once per result. `Promise.all` over `ctx.step` replays on every result, which makes a fan of N steps cost O(N²) checkpoint reads.
  - `concurrency` sends the steps in waves of that size; `mode: 'failFast'` throws on the first failed step; `waitAll` (the default) throws a `GatherError` with the failed indexes once every step has settled. Every step uses the `@Step`'s retry policy, or the per-call `retries`/`backoff`. A flow-control `queue` and a liveness `timeoutMs` are rejected.
  - A fan's new steps are written `pending` before any is dispatched, so a turn running concurrently with the dispatching one never sends them twice. After the dispatching turn releases its lease, it re-checks the fan, which covers a last result that another instance settled while that turn held the lease.
  - New optional `StateStore.countCheckpoints(runId, fromSeq, toSeq, statuses)`, which the barrier calls on every result. MikroORM and the in-memory store implement it, `CodecStateStore` forwards it, and the shared store contract covers it. A store without it falls back to loading the run's checkpoints.

- [#368](https://github.com/DavideCarvalho/nestjs-durable/pull/368) [`6588790`](https://github.com/DavideCarvalho/nestjs-durable/commit/6588790f6845318c40f8cc9f3eb1648c09a4fd20) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Throughput for wide fans.

  - **`BullMQTransport({ resultConcurrency })`.** Sets how many step results an instance handles at once (default 1). Each result resumes its run inline, so with one at a time a wide fan's results queued up behind a single run turn per pod.
  - **One run's resumes go in order on an instance.** Settling results still runs in parallel. Only the resume each result triggers — the run's turn — is serialized per run on an instance, so the results of one wide step fan don't queue behind each other, and different runs proceed in parallel. A result resumes its run inline, and `execute` admits an instance into a lease it already holds, so two results of one run handled together ran two turns of that run concurrently. That already happened with an in-process transport, which delivers results concurrently, before this option existed.
  - **Due timers come in batches.** `listDueTimers(nowMs, namespace, limit)` returns the most overdue first, at most `limit`. The engine's `resumeDueTimers` loads at most `timerBatchSize` (a new engine option, default 500) per pass and walks it in a shuffled order. Every driving instance runs that pass each tick, so a wave of thousands of due runs — a recovery after an outage, a fan's children waking together — had every instance load all of it and contend for the same leases row by row.
    - All five bundled stores implement `limit` and the ordering, and the shared store contract covers both. A custom store that ignores `limit` still works; the engine then gets the whole due set as before.

### Patch Changes

- [#370](https://github.com/DavideCarvalho/nestjs-durable/pull/370) [`56f10e3`](https://github.com/DavideCarvalho/nestjs-durable/commit/56f10e3601f9d00e2c4a8e6f80ac02c921bcbd68) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `timerBatchSize` and `resultConcurrency` fall back to their defaults (500, 1) for a non-finite or sub-1 value. Before, `NaN` passed straight through `Math.max`, and a `NaN` timer batch stalled timer recovery on every tick.

## 0.76.1

### Patch Changes

- [#365](https://github.com/DavideCarvalho/nestjs-durable/pull/365) [`0e13a88`](https://github.com/DavideCarvalho/nestjs-durable/commit/0e13a882f4e38e8168234932e667b7713de705c0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The post-release re-check for `ctx.step` results (0.75.2) no longer replays a run whose result was settled on the same instance. That result's own resume already drives the run — `execute` admits it into a lease this instance holds — so the re-drive ran the body an extra time, and concurrently with it when the resume was still in flight. A workflow whose body has effects between steps broke on that: an agent turn on the in-process transport recorded its tool call twice and lost the tool output. The re-drive now skips steps settled here, and takes the lease atomically before resuming, so it only ever drives a run nothing else is driving — the case it exists for, a result settled by another instance while this one held the lease.

## 0.76.0

### Minor Changes

- [#363](https://github.com/DavideCarvalho/nestjs-durable/pull/363) [`8aa3c3e`](https://github.com/DavideCarvalho/nestjs-durable/commit/8aa3c3ecd5753ffee7826fee31fe715b98a45371) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A step result is no longer overwritten back to `pending`. A turn that stamps a pending step's redispatch deadline (or re-dispatches it) wrote the row it had read a moment earlier. If the worker's result landed in between, the step went back to `pending` with no result, the run parked until the deadline, and the step ran a second time.

  - `StateStore.saveCheckpointIfPending` (optional, new) writes only while the stored row is still `pending` and reports whether it wrote. The engine uses it for the redispatch stamp, the redispatch itself, and for settling a step from its result, which also drops a duplicate delivery of the same result. A store without it falls back to `saveCheckpoint`. The MikroORM and in-memory stores implement it, and the shared store contract covers it.
  - BullMQ result jobs are retried (5 attempts, exponential backoff) when the engine's handler throws, failed ones are kept for 24h instead of deleted, and a result given up on is logged. Before, one store error at peak load dropped the result silently.
  - Two starts of the same run id that race between `start`'s existence check and its insert now converge on the winner's run. Before, the loser threw on the primary key; for a `ctx.all`/`ctx.child` child that throw was reported to the parent as "child failed to start", so a child that ran and completed failed the parent's fan.

## 0.75.2

### Patch Changes

- [#361](https://github.com/DavideCarvalho/nestjs-durable/pull/361) [`9257bf2`](https://github.com/DavideCarvalho/nestjs-durable/commit/9257bf234eff5cda94f1f50c5cc3823b83f90707) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `ctx.step` result that lands while the turn that dispatched it still holds the run's lease now resumes the run. Before, that result's wake was dropped on the held lease, and the run stayed `suspended` with its step already `completed` until the reconcile sweep or the step's `remoteRedispatchMs` deadline. After releasing the lease, a turn that suspended on dispatched remote steps now re-checks them and re-drives the run if any has settled, the same way `ctx.all`/`ctx.child` fans already did. Under a 40k-child `ctx.all` on six workers this had parked about 5k children for an hour.

## 0.75.1

### Patch Changes

- [#359](https://github.com/DavideCarvalho/nestjs-durable/pull/359) [`3102694`](https://github.com/DavideCarvalho/nestjs-durable/commit/3102694eaff63cf6c40f69822810d62472f28a15) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Drain budget edge cases. `WorkflowEngine.beginDrain(spentMs)` now ignores non-finite or negative values instead of turning later drains into a ~1 ms wait. A `drain()` already waiting re-reads the reported wait, so a late `beginDrain(spentMs)` shortens it (deadline is its start plus the timeout minus the reported wait). The docs and the retention poller's comment now state that the retention sweep's shutdown wait is bounded by `shutdownTimeoutMs` on its own and is not deducted from the drain.

## 0.75.0

### Minor Changes

- [#356](https://github.com/DavideCarvalho/nestjs-durable/pull/356) [`dbe222d`](https://github.com/DavideCarvalho/nestjs-durable/commit/dbe222de4ac8be195ac9bfd7049e4af3169abaa0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Shutdown now waits for the in-flight timer/retention poll. `TimerPoller` and `RetentionPoller` await their current sweep in `onModuleDestroy`, bounded by `shutdownTimeoutMs` (default 10s) and logging when the bound wins. On a driving operator the timer poller also calls `beginDrain`, so from module destroy the engine starts no new runs in process (they stay pending for the next poll or boot); a non-driving operator is unchanged and still runs work started during shutdown. The wait the poller actually spent is deducted from the registrar's `engine.drain()`, so poll wait plus drain stay within one `shutdownTimeoutMs`; time passing between the two (other hooks, HTTP close) is not charged. Core adds `WorkflowEngine.beginDrain(spentMs?)` and an optional `ScheduleHost.isDraining()`; `resumeLeased`, `recoverIncomplete`, `sweepTimeouts` and `schedules.tick` stop starting work once draining, and `resumeLeased` releases a lease taken as drain began. nestjs calls `beginDrain` optionally, so it still works against an older core.

## 0.74.0

### Minor Changes

- [#355](https://github.com/DavideCarvalho/nestjs-durable/pull/355) [`b54cb40`](https://github.com/DavideCarvalho/nestjs-durable/commit/b54cb40247c37fbdc5fd673b95efd949e7192899) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.all` now costs O(N) for a fan of N children. Before, it cost O(N²). It also sends wide fans in batches, can cap how many children run at once, and folds a settled fan into one checkpoint.

  Previously every settled child woke the parent. The parent then replayed the whole fan, re-registering a waiter (`putSignalWaiter`) and looking up the run (`getRun`) for every child still out. N children meant N replays of N items each. In a local benchmark, 100 children took 9s and about 31k DB calls, and a fan of 1,000 children had finished only 36 of them after 15 minutes. In the in-memory store, a fan of 200 children went from 200 parent replays, 19,900 `putSignalWaiter` calls and 20,700 `getRun` calls to 1 replay, 0 `putSignalWaiter` calls and 402 `getRun` calls.

  - **Join barrier.** A settling child no longer wakes the parent while siblings in the same fan still have waiters. The last child to settle wakes it. A failed child of a `failFast` fan still wakes it immediately.
  - **Batched dispatch.** The fan is registered 500 children at a time through the new `StateStore.registerChildWaits`, which writes the waiters and the `running` placeholders in one transaction. Its existing checkpoints are read with one prefix query instead of one lookup per child, and the redundant per-child `getRun` is gone (`start` is already idempotent by id). Sending a 1,200-child fan now takes 3 store writes and 1 read from the parent.
  - **`concurrency` option.** `ctx.all(wf, inputs, { concurrency: 1000 })` keeps at most 1,000 children running. They go out in waves of `floor(concurrency / 2)`, two waves at a time (an odd limit runs one child under it), and the parent sends the next wave as soon as one settles. Wave children carry the wave in their id (`<runId>.all.<firstSeq>.w<k>.<i>`). A limit at or above the fan size keeps the unbounded ids.
  - **Folding settled fans.** Once a fan of 100+ children (or one wave of it) settles with every child successful, its per-child checkpoints are replaced, atomically, by one `fan:<child id base>` checkpoint holding the outputs in order, through the new `StateStore.compactCheckpoints`. Every later turn of the parent then loads one row for the fan instead of one per child: after a 1,000-child fan, the next turn reads 2 checkpoints instead of 1,001. Replay expands the folded checkpoint back in memory, `getRunChildren`, cancel and purge still see every child, and runs written before the upgrade replay unchanged. A group with a failed child stays unfolded so `requeue` can retry it, and a fan under 100 children keeps per-child checkpoints for the dashboard.
  - **Reads scoped to a run, not every waiter.** A wide fan leaves one live waiter per running child, and several reads used to scan the whole waiter table: `getRunChildren` (run detail, cancel cascade), the purge subtree walk, `findParentRunId`, every `listRuns`/`waitingFor` page of the run gateway, and every `resumeDueTimers` tick. They now read only the runs they need through the new `StateStore.listSignalWaitersByRun`, served by the `runId` index below.
  - **Dashboard.** A folded group renders as its child-run count (`150 child runs`), and a fan of folded waves is labelled `child runs ×N`, instead of the raw `fan:` checkpoint name.
  - **Telescope.** The Backlog gauge and the Runs-by-state donut count through `countRuns` instead of loading up to 10,000 full runs per status and reporting `runs.length`, which capped at 10,000 and read every row. Entries for a child run started by `ctx.all`, `ctx.child` or `ctx.startChild` are tagged `parent:<runId>` and carry `parentRunId`, so every child of a fan is one filter away from the parent. `parentRunIdOf(runId)` is exported from core.
  - **No waiter re-registration on replay.** A child's running placeholder is only written with or after its waiter, so neither `ctx.all` nor `ctx.child` re-puts it on replay. That re-put was wasted work, and it could leave a waiter behind for a child that had already settled. `requeue` (the dashboard retry) now puts the waiter itself when it turns a failed child back into a `running` placeholder. If a successful `~retry~` of that child is already buffered, `requeue` settles the checkpoint with it directly instead of waiting on a waiter nothing would fill.
  - **Lost-wake re-drive.** A wake that finds the parent's lease held is dropped. If a `ctx.all` fan or wave, or a `ctx.child`, settled during such a turn, the parent re-drives itself once the turn releases the lease, instead of waiting for the `reconcileMs` sweep.

  New optional `StateStore` methods, implemented by every bundled store and covered by the shared contract suite: `hasSignalWaiter(runId, tokenPrefix)`, `listSignalWaitersByRun(runIds)`, `registerChildWaits(entries)` and `compactCheckpoints(runId, fromSeq, toSeq, into)`. A custom store without them keeps working: without `hasSignalWaiter` the parent replays once per settled child, without `listSignalWaitersByRun` those reads scan every waiter as before, without `registerChildWaits` the waiters and placeholders are written one by one, and without `compactCheckpoints` settled fans are not folded.

  New index `durable_signal_waiters_run_id_idx` on `durable_signal_waiters (run_id)`, which the barrier's per-child lookup and the run-scoped waiter reads use. MikroORM and TypeORM auto-schema (and their `ensure*` helpers) create it. With Prisma, run `prisma migrate`. With Drizzle on SQLite, run `drizzle-kit generate` + `migrate`; Drizzle on Postgres already had it. If you own the schema by hand:

  ```sql
  CREATE INDEX durable_signal_waiters_run_id_idx ON durable_signal_waiters (run_id); -- the column your naming maps `runId` to
  ```

  A `failFast` fan's `parallelGroup` is now `all:<seq>:failFast` (it was `all:<seq>`), which is how the barrier knows to wake on the first failure. A `failFast` run already suspended before the upgrade is treated as `waitAll` by the barrier: it still throws its `GatherError`, but only once the whole fan has settled.

## 0.73.0

### Minor Changes

- [#344](https://github.com/DavideCarvalho/nestjs-durable/pull/344) [`717fa46`](https://github.com/DavideCarvalho/nestjs-durable/commit/717fa46fdd07993d117ca36047c70e0e45371ef4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Make singleton admission atomic and durable across engine instances. Persist admitted slots in
  reserved run tags so later same-millisecond starts cannot displace existing holders. Preserve slots
  through sleep, signals, blocked routing, cancellation, recovery and expired execution leases; clear
  admission on terminal settlement. Park denied waiters within the admission transaction so concurrent
  cancellation cannot revive a settled run. All bundled stores support the new atomic admission operation.

  Custom stores must implement `StateStore.tryAdmitSingleton` to use singleton workflows; unsupported
  starts fail before creating a run. Drain existing singleton runs and upgrade all workers together
  before resuming starts, because older active rows have no admission marker. No schema migration is
  required.

### Patch Changes

- [#344](https://github.com/DavideCarvalho/nestjs-durable/pull/344) [`717fa46`](https://github.com/DavideCarvalho/nestjs-durable/commit/717fa46fdd07993d117ca36047c70e0e45371ef4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Prevent handled workflow turn failures from creating an unhandled tracking rejection. Reject and clean up waitForRun when its store lookup fails, and contain background tenant-event lookup and initial Redis liveness failures so temporary storage errors do not terminate the worker.

## 0.72.1

### Patch Changes

- [#342](https://github.com/DavideCarvalho/nestjs-durable/pull/342) [`b2fd395`](https://github.com/DavideCarvalho/nestjs-durable/commit/b2fd3954d2269aa59a50d2fe970c2394d38bee37) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Terminal runs are immutable, and workflow primitives fail fast inside step bodies.

  - `cancel()` on a `failed` run is now a no-op, like on `completed`/`cancelled`/`dead`: it returns the current state, never rewrites the run to `cancelled`, and never cascades to the run's children. Previously cancelling a failed run relabelled it and cancelled its live children — e.g. the next queued chat turn an agent queue had already started as a child of the turn that failed. `cancelWhere` inherits the fix.
  - The engine's implicit wake-ups (a delivered signal or child completion, a late step result, a due timer, a redelivered dispatch, a queue-slot wake) no longer re-drive a `failed` run. Only an explicit retry does: `requeue` (dashboard retry) or a direct `resume(runId)` call.
  - New `NestedWorkflowCallError` (a `FatalError`, code `nested_workflow_call`): calling a ctx primitive (`ctx.startChild`, `ctx.child`, `ctx.step`, `ctx.sleep`, `ctx.sideEffect`, …, or a `MyWorkflow.start()`/`.execute()` static through the ambient ctx) from inside a `ctx.localStep`/`ctx.transaction`/`ctx.sideEffect`/`ctx.now` body now throws at the call site. Before, the nested call wrote a journal entry that replay never reproduces, and the run failed later with a `NonDeterminismError`. Journals recorded before this change (where the nested entry is already at that position) still replay unchanged. The thin worker's `WorkflowContext` has the same guard.
  - Dispatched `@Step` handlers run outside the ambient workflow ctx, so in-process transports behave like remote workers: `MyWorkflow.start()` in a handler starts a top-level run and does not write into the suspended parent's journal.

## 0.72.0

### Minor Changes

- [#337](https://github.com/DavideCarvalho/nestjs-durable/pull/337) [`099da78`](https://github.com/DavideCarvalho/nestjs-durable/commit/099da78b831bd85e1778a58bd0eb817d99a7a9c9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - New `DynamicWorkflowCtx<A>` type: `WorkflowCtx` with ONE string-addressed signature for each of its
  overloaded methods (`step`, `child`, `startChild`, `all`). Every `WorkflowCtx<A>` is assignable to it,
  so code that drives the ctx by names (a graph interpreter) and test fakes can depend on it — or on a
  `Pick` of it — instead of re-declaring a narrow interface and reaching for `ctx as unknown as …`.
  A type-test guards that `WorkflowCtx` stays assignable to it and to a hand-written interpreter-style
  interface. Re-exported from `@dudousxd/nestjs-durable`.

- [#338](https://github.com/DavideCarvalho/nestjs-durable/pull/338) [`98072c9`](https://github.com/DavideCarvalho/nestjs-durable/commit/98072c92b4c836d50e36c6df493b9cb0fd7e63f3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Persisted schedules** — Temporal-style schedules managed at runtime and stored next to the runs,
  instead of only the code-registered `schedules` option.

  - `engine.schedules`: `create` / `upsert` / `get` / `list` / `pause(note?)` / `resume` / `trigger` /
    `delete` / `tick`. A schedule starts `workflow` with `input` on a `cron` (+ IANA `timezone`) or a
    fixed `every` interval, with a stable per-window `jitter`, an `overlap` policy (`allow` / `skip`
    while the previous run is in flight), a `catchup` policy (`latest` missed window once, or `skip`),
    `tags` (also stamped on its runs, plus `schedule:<id>`), `searchAttributes`, `priority` and a
    `namespace`. Failed starts are recorded as `lastError`; `get`/`list` report next/last fire, last run
    and fire count.
  - **Multi-worker safe without locks**: a window's run id is deterministic (`sched:<id>:<windowMs>`, so
    racing starts collapse) and advancing a schedule is a compare-and-set on its `next_fire_at`.
  - `DurableModule.forRoot({ persistedSchedules: true })` fires due schedules on every timer-poll tick
    (off by default — a deployment that never uses them doesn't need the new table).
  - New `durable_schedules` table and five optional `StateStore` methods (`saveSchedule`, `getSchedule`,
    `updateSchedule` with CAS, `deleteSchedule`, `listSchedules`), implemented by every bundled store:
    in-memory, Drizzle SQLite + Postgres (pgTable + DDL), TypeORM and MikroORM (auto-schema), Prisma
    (`DurableSchedule` model to copy). `CodecStateStore` forwards them and encodes the schedule input.
    Drizzle SQLite users run `drizzle-kit generate`; Prisma users add the model — only if they use it.
  - Dashboard: a header **schedules** chip listing cadence / next / last / error with pause, resume and
    run-now; API `GET /schedules`, `POST /schedules/:id/{pause,resume,trigger}`.
  - Core exports `nextCronFireMs` (the forward counterpart of `prevCronFireMs`).

- [#340](https://github.com/DavideCarvalho/nestjs-durable/pull/340) [`efd3aba`](https://github.com/DavideCarvalho/nestjs-durable/commit/efd3aba360671fac48fbab851140dea6ef9c1651) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A persisted schedule can carry a **concurrency quota**: `engine.schedules.create/upsert({ …, concurrency: { key, limit, countStatuses? } })` applies it to every run the schedule starts (exactly like `StartOptions.concurrency`). A window whose start would exceed the quota is skipped, recorded as the schedule's `lastError`, and the schedule moves on to its next window; `get`/`list` report the quota.

- [#335](https://github.com/DavideCarvalho/nestjs-durable/pull/335) [`a9d8571`](https://github.com/DavideCarvalho/nestjs-durable/commit/a9d8571fe1231be955a1632c5b675fea37ea228d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Retention can be **scoped**, and a tenant's runs can be **purged** through the engine — no more
  reaching into the `durable_*` tables to do either.

  - **`RetentionPolicy.scope`** confines a policy to the runs matching a `RunScope` — `namespace(s)`,
    `workflow(s)`, `tag`/`tags`, search-attribute `attributes`. A scoped policy only selects, and for
    `maxCount` only counts, runs in its scope ("keep acme's newest 100"). Boot validation now requires
    status sets to be disjoint _per scope_, so a scoped policy can sit next to an unscoped default.
  - **`engine.purgeRuns(scope, opts?)` / `engine.purgeNamespace(ns)`** hard-delete every run matching a
    scope, with their child subtrees (children inherit `namespace`, not `tags` — they go with their root
    either way), in bounded batches. Live runs are cancelled first (`cancelLive: false` keeps them). An
    empty scope is rejected.
  - **`StateStore.deleteRuns(ids)`** (optional): bulk cascading delete, one `IN (...)` per table. The
    engine falls back to per-run `deleteRun` on a store without it.
  - **`pruneTerminalRuns` everywhere.** The in-memory, Drizzle (SQLite), TypeORM and Prisma adapters now
    implement it (MikroORM and Drizzle Postgres already did, and now honor `scope`), so `retention` works
    on every bundled store. `CodecStateStore` now forwards `pruneTerminalRuns` and `deleteRuns` —
    retention used to be silently disabled behind the codec wrapper.
  - The shared StateStore contract covers `deleteRuns`, age/count/scoped pruning and `engine.purgeRuns`.

- [#336](https://github.com/DavideCarvalho/nestjs-durable/pull/336) [`1b7824b`](https://github.com/DavideCarvalho/nestjs-durable/commit/1b7824bbe26dbf503861cadd4388d5dfc9be217e) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Start-time concurrency quotas.** Cap how many runs sharing a key can be in flight, and reject the
  start that would exceed it — "a tenant can have at most 8 turns executing" without a hand-rolled
  `SELECT count(*)` gate.

  - `@Workflow({ concurrency: { key: (input) => …, limit, countStatuses? } })` (also on
    `engine.register` / `registerRemote` / `remote`), or per start with
    `StartOptions.concurrency: { key, limit, countStatuses? }` (overrides the workflow's). The key is
    global, so several workflows can share one quota; `limit` may be an async function of the key
    (per-plan limits); `countStatuses` narrows what occupies a slot (default: every non-terminal
    status — e.g. use `['pending', 'running']` so runs parked on a human don't count).
  - Over the limit, `start` throws **`ConcurrencyLimitError`** (`key`, `limit`, `active`, `workflow`) and
    creates nothing. Quota-bearing runs carry the engine-minted tag `concurrency:<key>`.
  - New optional **`StateStore.countRuns(query)`** — one `COUNT(*)` over the `listRuns` predicates —
    implemented by every bundled store and forwarded by `CodecStateStore`; the engine falls back to
    `runFacets`, then to a listing, for a custom store without it. Covered by the shared contract.

  It is a soft cap under a race (count and insert are separate statements); use `singleton` for a strict,
  queueing per-key limit.

## 0.71.1

### Patch Changes

- [#331](https://github.com/DavideCarvalho/nestjs-durable/pull/331) [`d2f6f07`](https://github.com/DavideCarvalho/nestjs-durable/commit/d2f6f07731dfce30770ee96c9fda78cfcba26ce9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A run is no longer executed twice when a fast step result races the orphan sweep.

  Three fixes to one race, seen as intermittently hung (or failed) durable chat turns in flip's e2e
  suite, where an in-process worker answers a dispatched step in a couple of milliseconds:

  - **A turn releases its lease only after its settled state is written.** `runExecutionTurn` returned
    `this.settleRun(...)` without awaiting it inside `try … finally { releaseRunLock }`, so the
    `finally` ran first: the run sat unlocked while its row still read `running`. Every settle in that
    block is now `return await`ed.
  - **`recoverIncomplete` decides on the run it locked, not the one it listed.** It trusted the status
    from `listIncompleteRuns`, a snapshot taken before it reached the row. A run that had since
    suspended (and whose fast step result had already landed) read as "free lease, `running`, nothing
    in flight" — a crashed turn — so the sweep counted a recovery attempt, rewrote it to `pending` and
    re-enqueued it, starting a second execution beside the one the result had resumed (or resurrecting
    a finished run). It now re-reads the run under the lease and skips it unless it is still
    `running`/`cancelling`.
  - **A replay re-reads a `pending` remote step before acting on it.** With `remoteRedispatchMs` set,
    a replay that found its step pending in its start-of-execution snapshot stamped the lease by
    writing `{ ...snapshot, wakeAt }` back — overwriting a result that had landed since with `pending`
    and parking the run on a lease an hour out. The step is now re-read from the store first; a result
    that has landed is replayed instead.

## 0.71.0

### Minor Changes

- [#327](https://github.com/DavideCarvalho/nestjs-durable/pull/327) [`f877666`](https://github.com/DavideCarvalho/nestjs-durable/commit/f877666d875ee62f088716a477b47f8f1854658d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Re-drive a `gather_calls` step whose worker was killed mid-step, instead of orphaning it forever.

  A polyglot workflow's turn declares its fan-out as `call` commands; `applyCommands` writes a
  `pending` checkpoint and dispatches each one. On every later turn the worker's replay RE-EMITS
  the calls it is still waiting on, and the engine skips a command whose checkpoint already
  exists — the guard that stops a partially-settled fan-out from double-dispatching its live
  siblings.

  That guard had no notion of a LOST job. A worker OOM-killed mid-step takes its in-flight job
  with it, and for a non-TS consumer nothing bridges the job's terminal failure back into a
  `StepResult` (the TypeScript transport has always done this; the Python SDK did not, which is
  why a Python fleet's steps orphan where a Node fleet's do not — fixed on that side too, in
  `durable-worker`). The checkpoint therefore stayed `pending` — "out for delivery" — and every
  turn skipped it: the run woke on the `reconcileMs` sweep, dispatched a turn, had the calls
  re-emitted, skipped them, and slept. Forever. Observed on a six-run fan-out: `pending`,
  `attempts = 1`, checkpoint `wakeAt` NULL, over an hour, no retry, while sibling steps
  dispatched in the same batch completed normally on the restarted worker.

  The two tells name the gap exactly. `callRemote` (the `ctx.step` path) stamps a re-dispatch
  deadline on the pending checkpoint's `wakeAt` and honours `remoteRedispatchMs`; the `call` path
  did neither — so the documented lost-dispatch self-heal **did not exist for a fan-out**, no
  matter how it was configured.

  Now the two paths share one policy, and a pending remote checkpoint's `wakeAt` means the same
  thing in both: the step's LEASE.

  - A settled checkpoint always wins — a step that completed just before the crash is never re-run.
  - `remoteRedispatchMs` unset (still the default) keeps the by-design "re-suspend, never
    re-dispatch": a merely-slow worker is never double-run.
  - Set it and the dispatched step carries a lease, and the run suspends ON it (never later than
    the `reconcileMs` sweep would have woken it anyway). Only a LAPSED lease re-dispatches,
    bounded by `remoteRedispatchMax` (default 10); past the bound the step is failed
    `remote_step_lost`, which enters the run's history so the workflow's own error path surfaces
    it rather than the engine looping.
  - A step-scoped heartbeat now RENEWS that lease durably (`{ runId, seq, stepId, group }` on the
    heartbeat channel), so a worker still holding a long step keeps it — the in-memory rearm only
    ever protected a `timeoutMs` step, and only on the instance that dispatched it.
  - Observability: a re-drive emits `step.started` with `redispatched: true` and appends a `warn`
    `step.redispatched` event to the checkpoint's own trail (`step.lost` at the bound), so
    "re-driven after a lost worker" reads differently from a failure retry — in the dashboard and
    in the database.

  `DurableModule` also **forwards `remoteRedispatchMs` / `remoteRedispatchMax`** for the first
  time. They were engine-only options the Nest module never passed on, so every consumer wiring
  the engine through `DurableModule` was stuck with the orphan-forever default regardless of what
  it set.

### Patch Changes

- [#329](https://github.com/DavideCarvalho/nestjs-durable/pull/329) [`9786c43`](https://github.com/DavideCarvalho/nestjs-durable/commit/9786c431678e4f1e8b657b2265a2fc7792ecd813) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Throttle the two durable deadline renewals a heartbeat performs, so a hot beat loop is not an
  `UPDATE` storm.

  A worker beats while it holds a long step (or replays a long workflow turn) — every couple of
  seconds, and a `gather_calls` fan-out multiplies that by its in-flight steps. Two engine-side rearms
  paid for every one of those beats:

  - `rearmStepLease` (the step-scoped beat, new in 0.71) did a `getCheckpoint` + a `saveCheckpoint`,
    plus a `getRun` + `updateRun` whenever the run happened to be parked exactly on that step's lease.
    Its `cp.wakeAt >= renewed` guard could only ever short-circuit a second beat inside the same clock
    tick, because `renewed` advances with the clock.
  - `rearmDecisionDeadline` (the run-scoped beat for a turn suspended on `remoteAdvanceSilenceMs`) did
    a `getRun` + `updateRun`, with no guard at all.

  Both are now throttled **by the window itself** rather than by a fixed interval: a renewal buys at
  most one window, so it is only worth a write once the window is HALF spent. A beat that finds more
  than half the window still on the clock writes nothing and records the half-spent mark, so later
  beats skip even the read until then; a beat at or past the mark renews, leaving a full half-window of
  headroom — the deadline can never lapse under a worker whose beats are anywhere near their normal
  cadence.

  That bounds the cost at one read + one write per half window per in-flight step (and per suspended
  turn), independent of beat frequency: with a 30-minute `remoteRedispatchMs`, two writes an hour
  instead of ~1800. Measured in the new tests, 120 beats across a full window now cost 2 writes and 3
  reads, down from 120 of each.

  The in-memory mark is a pure optimisation — cold on a fresh instance, or on the one that did not
  dispatch the step — and the durable half-spent check re-derives the same answer from the checkpoint
  (or the run), so nothing depends on it surviving; it is cleared wholesale past 1024 entries.

  Both rearms are also fully best-effort now: every store call they make — the reads AND the writes —
  is swallowed. They run inside the transport's beat handler, which delivers beats serially and does not
  catch, so a throwing store call would take the beat loop down with it (on `bullmq`, where the
  subscriber does `void handler(...)`, as an unhandled rejection that can kill the process). Nothing is
  silently left stale: the half-spent mark is only advanced once the renewal write commits, so the very
  next beat retries, and a skipped beat is harmless by the same headroom argument that justifies the
  throttle.

## 0.70.3

### Patch Changes

- [#315](https://github.com/DavideCarvalho/nestjs-durable/pull/315) [`1499a1b`](https://github.com/DavideCarvalho/nestjs-durable/commit/1499a1b98478c51f8daa138ac8cc730e1a42d677) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Tidy the gather re-drive landed in 0.70.2 — no behaviour change.

  The stale-history rationale had been written out twice in full: seven lines inline in
  `applyDecision` and again in `redriveIfTurnSawStaleHistory`'s JSDoc. Two copies of one
  explanation drift apart, so the inline one is now a pointer to the method that owns it.

  The regression spec's store subclass recorded every suspend and never asserted on it. The
  count is now load-bearing: the spec asserts the run suspended AFTER the stale decision was
  served, which pins down that the engine recovers _out of_ the parked state. Without that,
  the spec would also pass if the engine simply never applied the stale decision — a
  different behaviour that happens to reach the same terminal status.

## 0.70.2

### Patch Changes

- [#311](https://github.com/DavideCarvalho/nestjs-durable/pull/311) [`7c536bb`](https://github.com/DavideCarvalho/nestjs-durable/commit/7c536bbbd6b8caa258aff5063d023f01786e9a3a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Stop a remote `gather_calls` fan-out from orphaning its run for `reconcileMs`.

  A remote workflow turn is dispatched SUSPEND-then-ENQUEUE: the engine marks
  `awaitingDecisionTaskId`, releases the run lease, then enqueues; when the decision comes
  back, `completeRemoteDecision` re-takes the lease to apply it. Meanwhile every settling
  call runs `completeRemoteResult` → `resume` → `execute`, and `execute` gives up silently
  when the lease is contended — no retry, no reschedule.

  So in a fan-out the LAST call can settle while the decision computed WITHOUT it is being
  applied. That call's wake is spent with nothing to show for it, and the stale decision then
  parks the run on a `call` that is already complete. Every call is settled, nothing holds the
  lease, no decision is awaited, and nothing is scheduled to wake it — the run sits `suspended`
  until the `reconcileMs` orphan sweep re-drives it, five minutes later by default. A one-call
  gather has no second settle to race, which is why only fan-outs stall.

  Traced against a BullMQ + MySQL control plane driving a Python `durable-worker` over a
  seven-call `ctx.gather_calls`, this stalled 23% of runs, with a bimodal latency of
  "under a second, or exactly 300 s":

  ```
  DISPATCH_TURN  historySeqs= 0/1/2/3/4/5      <- turn computed without seq 6
  RESULT         seq= 6 completed              <- the last call settles
  DECISION       continue                      <- decision from the older history
  EXECUTE_DROP   lockedBy= undefined           <- seq 6's resume is dropped
  PARK           cmds= call:6                  <- parked on an op already done
  ```

  A turn that declares a blocking op whose checkpoint has already settled was, by definition,
  computed from a history older than the store's — an up-to-date replay has that op in history
  and skips it. The engine now detects exactly that and re-drives the run instead of parking it.
  This is convergent rather than a retry: the re-driven turn sees the op resolved and cannot
  re-declare it, so a lost wake costs one extra turn and never loops.

## 0.70.1

### Patch Changes

- 7ae6bbe: Fix the `runValueFacetsFromRuns` docblock: it linked a non-existent `axisIsGroupable` and said the SQL stores use the in-process path only for `tag`.

## 0.70.0

### Minor Changes

- f7716c2: Value pickers are exact, searchable and paged — not a top-100 sample

  The pickers offered the hundred most common values of an axis and stopped there. On the axis that
  needs them most that is barely a filter: tag cardinality grows with the data, so the value an
  operator is after is routinely outside the hundred — and it was unreachable, because the search box
  filtered the page it already held.

  **`runValueFacets` takes `offset` and `search`**, both applied over the whole matching set and
  before the bound. A picker now pages as it scrolls and narrows as the operator types, against
  everything rather than against its own fetched page.

  **The MikroORM store answers every axis with a real grouped query.** `tag` used to dedupe a bounded
  scan of recent runs in memory — a sample, with counts describing that window and an order that could
  not be paged. It now expands the JSON array in the database (`json_each` on SQLite, `JSON_TABLE` on
  MySQL, `jsonb_array_elements_text` on Postgres) and groups it; the attribute axes join their side
  table. Counts are exact over the whole matching set, and `scan` no longer applies to this adapter at
  all. Verified against real MySQL and Postgres, not only SQLite.

  Which axes need the in-memory fallback is now a property of the ADAPTER rather than of the axis — an
  adapter that can express the expansion answers exactly; the others keep the documented bounded scan.

  **In the console**, every filter is one control (`ValuePicker`): server-side search, debounced,
  paging as it scrolls, and virtualized once enough pages have accumulated to matter. Free text still
  works — the offered list is bounded by construction, so a value it does not carry has to remain
  typable.

## 0.69.1

### Patch Changes

- 7885b5a: Stop a single unrecoverable run from crash-looping every worker.

  `TimerPoller.poll()` and `RetentionPoller.sweep()` are awaited inside
  `onApplicationBootstrap` and fired as `void` on an interval, so a rejection out of
  either one was fatal twice over — it propagated through `NestApplication.init()` into
  the host's `bootstrap()`, and on the interval it surfaced as an unhandled rejection.
  Because the state that caused it survived the restart, one bad row in the run store
  took the pod down on every boot, stopping every other workflow in the deployment with
  it. Both sweeps now absorb and report their failures, per sub-sweep, so a poll that
  goes wrong costs that tick and nothing more.

  `WorkflowEngine.resumeLeased` no longer lets one run end the batch either. A leased
  batch is a mixed bag during a rolling deploy — skew protection makes `resume` throw for
  the workflows a pod does not have — and aborting there meant a single run stopped
  recovery for every run behind it. Such a run is now skipped and left for an instance
  that can drive it, which is what the skew-protection error asks for.

## 0.69.0

### Minor Changes

- 636693e: Three fixes to the console's value pickers, from watching one on real data

  **The attribute filter did not look like a filter.** Tag and tenant render as bordered picker rows;
  search attributes rendered as a small dashed `⛃ attribute` chip, which reads as an empty decoration
  next to them. An operator reported the attribute filter as "empty" without ever opening it — and they
  were right about the affordance, whatever was behind it. It is now the same bordered row as the other
  two, showing its active predicates inline, with the builder behind it.

  **Engine-minted tags drowned the tag picker.** A singleton workflow stamps `singleton:<key>` on every
  run, so that family's cardinality grows with the data. Measured on a 12k-run control plane, **82 of
  the top 100 tags were `singleton:*`**, pushing real tags like `type:mvr` to the edge of the list and
  past it. Those tags now rank after everything else — still offered, since a run row's tag chip sets
  exactly one of them, just no longer ahead of the tags a human wrote. `version:undeclared` is
  engine-minted too but is a single fixed value, so it keeps competing on count.

  **The MikroORM store read payloads to count strings.** The axes that cannot be grouped in the
  database (`tag`, and the two attribute axes) were counted by paging `listRuns`, which fetches
  `input`, `output` and `error` for every run in the scan window — tens of megabytes on a real control
  plane, to produce a list of a hundred short strings, every time a picker opens. They now project only
  what each question needs: the tags column, or the run ids that drive one grouped read of the
  side table.

  A picker also says **"couldn't load values"** now instead of rendering the same empty list a failed
  request produced — the same silence that let a broken filter wire look like a console with nothing to
  offer.

## 0.68.0

### Minor Changes

- 1171860: Multi-value run predicates, and the distinct values behind them

  `RunQuery` could only ever ask for ONE tag, ONE tenant, ONE origin. An operator comparing two
  tenants, or looking at two kinds of run, had to issue two queries and read two lists.

  ```ts
  store.listRuns({ tags: ["etl", "nightly"], namespaces: ["acme", "globex"] });
  store.listRuns({ origins: ["@acme/billing", null] }); // …plus the runs nothing claims
  store.listRuns({
    attributes: [{ key: "tier", op: "in", values: ["pro", "enterprise"] }],
  });
  ```

  `workflows`, `statuses`, `tags`, `namespaces` and `origins` each OR within themselves and AND with
  everything else; an empty set matches nothing, mirroring the `statuses` field that already worked
  this way. `origins` carries `null` as a member, which is the one thing the single `origin` cannot
  express: "this package plus the runs nothing could attribute".

  `AttributeFilter` gains an `in` op, carrying a `values` SET. It needs to be its own operator because
  two `eq` predicates on the same key are ANDed like every other pair, and no run has one attribute
  with two values — so without it, a multi-select over attribute values always returns nothing.

  **`StateStore.runValueFacets`** (optional, like `runFacets`) answers the other half: the distinct
  values of one filter axis over the runs matching a query, with counts. It is what lets a console
  offer a picker instead of a text box — every offered value returns runs, and the counts say how
  many. The run-table axes are an exact `GROUP BY`; `tag` and the search-attribute axes live outside
  the row (a JSON array, a side table) and are counted over a bounded scan of recent matching runs,
  which `RunValueFacetOptions.scan` documents and bounds.

  `RunGateway` gains the same method, so it works on a tenant deployment (no store, proxying over the
  transport) as well as on the control plane.

## 0.67.1

### Patch Changes

- bcd31af: Fix: a singleton run handed a freed slot could be left suspended with no wake time and never resume

  When a singleton run settles, notify-on-release hands the freed slot to the oldest gated waiter. That
  handover cleared the waiter's durable `wakeAt` and then dispatched it — but `dispatch` goes through
  the configured `runDispatcher`, which is legitimately a NO-OP on an instance that must not run
  workflows (an API or dashboard pod), while that same instance still observes settles and so still runs
  the wake. The waiter was then left `suspended` with no wake time: invisible to `listPendingRuns`,
  `listIncompleteRuns` and `listDueTimers` alike, and unreachable forever. Every run behind it correctly
  refused admission, so one orphan wedged its whole singleton key until the `executionTimeout` reaper
  cancelled the queue. Observed in production.

  The handover now stamps a due-NOW `wakeAt` instead of clearing it, so the timer poller is a guaranteed
  pickup regardless of what the dispatcher does — and a gated run that somehow carried no `wakeAt` gets
  one. A dispatch + timer double-drive is safe: the run lock admits one executor and the loser's pickup
  is a cheap no-op. Ports the fix already carried by the AdonisJS port of this engine.

## 0.67.0

### Minor Changes

- 89f9377: The console stays responsive on a control plane with tens of thousands of runs

  Measured against a live deployment holding 9,533 runs, the console was unusable: `GET /runs` returned
  **12.24 MB** (uncompressed) every 3 seconds, the run list mounted **115,636 DOM nodes**, and the tab
  spent **26.9 of every 30 seconds** with its main thread blocked — a 16-second freeze on open, then
  ~4 seconds on every poll. Opening a long run (488 checkpoints) blocked it for another 21 seconds.
  The same measurements now read **0.24 s** and **0 ms of steady-state freeze**.

  What changed:

  - **The run list is a page.** `GET runs` accepts `limit`/`offset` (every store already implemented
    them; the console simply never sent them) and the SPA fetches 100 rows, virtualised so only the
    visible ones are mounted, with "show more" to go further back.
  - **New `runs/facets` endpoint**, backed by `StateStore.runFacets` / `RunGateway.runFacets` — one
    `GROUP BY status, origin` aggregate. This is what makes paging safe: the page bounds what is
    rendered, the status and origin chips still report the whole matching set.
  - **`RunQuery.origin` accepts `null`** to select runs carrying no origin (`origin IS NULL`). The
    console's "unknown" facet used to be applied in the browser precisely because an exact-match filter
    cannot express absence, which meant it needed every run in memory to work. It is now a server-side
    predicate, on the list and on bulk actions alike.
  - **The list endpoint returns rows, not runs.** `input`, `output` and `error` are omitted — on the
    deployment measured, `error` alone (a stack trace per failed run) was 63% of the payload, and no
    list row reads any of the three. `GET runs/:id` is unchanged.
  - **`GET runs` accepts a repeated `status` param** (`?status=running&status=suspended`), ORed into
    `RunQuery.statuses`. A single value still narrows to that status exactly as before.
  - **The detail pane no longer re-lays-out a run on every poll.** It, the workflow graph and the span
    timeline are memoised, the graph culls off-screen nodes, and the run detail's own sibling lookup
    went from listing every run every 3 seconds to a bounded query issued only for singleton runs.
  - **The "no live worker" banner reads worker health** rather than the runs on screen, so it cannot go
    quiet just because the stalled runs fell off the page.

  Nothing is required of consumers: absent `limit`/`offset` still returns the whole listing, and
  `runFacets` is optional on `StateStore` (a store without it falls back to counting a listing).
  `RunGateway` implementors must add `runFacets`.

## 0.66.0

### Minor Changes

- 4c62762: A live worker is visible even when it announces nothing, and a version pin can fail

  `announcedWorkflows()` read only the descriptor advertisement, so a fleet whose SDK predates the
  handshake reported as EMPTY while it was serving work — and `resolveRemoteByConvention`, in the same
  class, was routing calls to those workers off the heartbeat keys the registry ignored. Two answers
  out of one Redis, disagreeing.

  - The heartbeat keyspace is now a second, weaker tier of evidence. An entry exists because a live
    token of that name exists, which is exactly the condition convention routing uses, so listing it
    cannot introduce a failure the dispatcher did not already have. `AnnouncedWorkflow.evidence` says
    which tier an entry rests on: an `'observed'` entry states no version, origin or runtime, because
    a heartbeat holds none of them. A token some worker DECLARED as a step handler is excluded — that
    is a stated negative an observation cannot supply for itself.
  - `engine.workflowDirectory()` adds what a list can never say: whether it is empty because nobody
    asked (no transport here can introspect), because nothing is live, or because the workers are on a
    partition this engine does not route to — the last of which reads identically to absence from the
    caller's side and is now reported instead.
  - `Transport.readAllWorkerHeartbeats()` (optional, implemented by the BullMQ transport) is the read
    behind it: one scan of the liveness keyspace, keeping the instance behind each token.
  - A convention-resolved remote records the version the FLEET declares. `start` used to stamp the
    synthetic run `'1'` before resolving it and the resolver echoed that straight back, so a pin of
    `'1'` could never fail and any other value could never pass. When nobody declares a version the
    routing default is kept — refusing would make an un-upgraded callee uncallable — and the run
    carries the `version:undeclared` tag so a later check can tell an assumed version from a stated
    one. Resume is unchanged: replay is positional, so an in-flight run stays on the version it began
    on.

## 0.65.0

### Minor Changes

- 6402915: Let a deployment answer "what workflows exist here", from what workers announce.

  A console that offers "call this existing workflow" needs a picker, and nothing could build one.
  `engine.workflowBody(name, version)` answers only for the process asking, and a missing body is
  ambiguous BY DESIGN: it means "not registered here", but equally "registered via `registerRemote`
  against another SDK" or "a group this pod resolves by convention against a live worker". A picker
  built on that inference would show different options depending on which replica served the request —
  the same cross-replica incoherence a registry is supposed to remove.

  So registration is now ANNOUNCED. `WorkerDescriptor` gains an optional `registrations` — name,
  version, group, requires, origin — that a worker publishes for the bodies it holds and the queues it
  consumes. The rule is "announce only what you can run": nothing announces a workflow it merely knows
  how to route to, because that claim says nothing about a live executor existing. `runRedisWorker`
  (both the thin worker and the co-located in-app one) now publishes the full descriptor alongside the
  heartbeat it already stamped, and `@Workflow`'s `version`/`requires`/`origin` flow into it — the
  worker states what the decorator states, and an option left off stays un-stated.

  `engine.announcedWorkflows()` folds the live descriptors into one entry per `name@version`. It costs
  one scan of the advertisement keyspace PER CALL: nothing is added to the poll loop, and no pod holds
  a table of the fleet's registrations. It is namespace-scoped like every other poll surface, so an
  operator sees every tenant and a tenant engine sees only its own.

  LIVENESS is the descriptor key's TTL. The announcement rides a key written with the worker-heartbeat
  TTL and refreshed by the same beat, so a worker that dies takes its announcements with it — there is
  no expiry bookkeeping to get wrong, and no way for an announcement to outlive its worker. The
  resolution is the TTL, so an entry can name a worker that died within the last beat window; that is
  the staleness the capability router already accepts when it reads the same keys to decide dispatch.

  DISAGREEMENT is reported, never resolved. Two workers announcing one `name@version` from different
  groups, origins or capability demands produce ONE entry listing every distinct claim plus the axes
  they differ on. Two origins is a name collision between packages; two `requires` sets is two code
  versions under one version tag; two groups means nobody can know which queue to dispatch to. Each is
  a human's call, so the aggregate surfaces it instead of silently picking a winner. Silence is not a
  claim — an announcer that stated no origin does not disagree with one that did.

  CROSS-SDK, today. Every SDK already publishes `workflows: string[]`, and a bare name is accepted as a
  valid unversioned announcement, so a worker that has not adopted `registrations` is listed rather
  than invisible. The Python SDK publishes the richer form too (`@worker.workflow("pipeline",
version="2", origin="...")`), and its hash projection matches the TS one byte for byte — pinned by a
  new golden fixture both suites read. A descriptor that announces nothing hashes EXACTLY as before, so
  every ETag already published stays valid.

  STEPS are deliberately out of scope, and the reason is written down in `handshake/announced` and the
  handshake docs: a step is not addressable from outside a run — it has a `(runId, seq)` position in
  one workflow's history, `ctx.step` is only callable from inside a replaying body, and no engine entry
  point starts one on its own. "Call this step" is not an operation the engine can perform, so a picker
  offering steps would offer something that does not exist.

- baad9a0: Start a specific workflow version, and take a timed-out run's children with it

  `engine.start` could only ever run whatever version was newest — a version was honoured on `resume`
  but nowhere at start — so a caller that recorded the exact `name@version` it meant to run could not
  actually run it. `StartOptions.version` (and `ChildCallOptions.version`, for `ctx.child` /
  `ctx.startChild`) now targets an exact registered version. Omit it and nothing changes: `latest` is
  still the default. A version that is not registered throws before a run row exists rather than
  falling back to the newest — silent fallback is the failure this exists to prevent. It resolves
  against real registrations only (`register` / `registerRemote` / `remote`); the two synthesized paths
  that exist because nothing is registered — a child inheriting its remote ancestor's routing, and
  convention routing to a live worker group — refuse a pin instead of inventing a version nothing has
  verified.

  `sweepTimeouts` marked a timed-out run `cancelled` directly, bypassing `cancel`, and so never
  cascaded: a child outlived the parent that spawned it with nothing pointing at it, invisible until
  somebody read the runs table by hand. It now runs the same recursive child cascade `cancel` does, so
  the whole subtree goes — children of children included — while keeping the direct terminal write that
  gives the parent its `execution_timeout` error code and keeps the per-tick scan cheap. Idempotent
  under concurrent sweeps, never clobbers a child that already finished, and terminates on a cyclic
  parent-child graph.

## 0.64.0

### Minor Changes

- d8dc3cc: Give every workflow turn and every step handler a Telescope batch, so what durable work _does_ is
  correlated to the work that did it.

  `@dudousxd/nestjs-durable-telescope` opened no batch at all. It subscribed to engine events and
  recorded an entry per event, which tells you that `step.failed` happened — and nothing about what the
  step was doing when it failed. The queries it issued, the outbound calls it made and the exception it
  threw were recorded by Telescope's other watchers with no batch and no trace context active, so they
  landed traceless: unfindable from the run, and invisible in the trace waterfall. Recording an event
  after the fact cannot fix that, because by then the body has returned.

  **The seam.** Wrapping execution needed a hook, and the engine's existing one is the wrong shape:
  `engine.use` (`StepInterceptor`) fires only around the in-process `localStep` primitives —
  `ctx.now`, `ctx.sideEffect`, `ctx.task`'s dispatch step, saga compensations — because a user's
  `ctx.step` is _always dispatched_, so its handler runs inside a transport callback or a worker
  process where no engine is in scope at all. So core gains a process-level registry,
  `useDurableExecution(wrapper)`, folded in at the three places a unit of durable work actually
  executes:

  - `WorkflowEngine.runExecution` — one whole TS workflow turn, including the store writes that bracket
    the body, because those are precisely the queries you want attributed to the turn that issued them;
  - `runStepHandler` in core's `protocol.ts` — the one function every transport (BullMQ, SQS,
    event-emitter, DB, in-memory) funnels a step handler through;
  - `StepWorker.processTask` / `WorkflowWorker.processTask` in `@dudousxd/durable-worker` — the same
    two units on the thin/co-located worker path, which has no engine to hang a hook off. That is why
    the registry is process-level rather than per-engine.

  Nothing is registered by default: with an empty registry `runDurableExecution` returns the body's own
  promise without allocating a chain, so a host that wires no observability pays nothing. A wrapper's
  return value and its throws are deliberately discarded — the body's outcome is the only thing that
  can settle the call, so a misbehaving observer can never turn a failed step into a completed one and
  corrupt a run's history.

  **The trace.** The watcher previously held a live root span per run and ended it on `run.suspended`,
  which fragments a durable workflow into one trace per turn — the failing step in a different trace
  from the turn that dispatched it. The trace id is now **derived from the run id**, so a run is one
  trace no matter how many times it suspends, how long it waits, or how many processes execute it — a
  worker elsewhere derives the same id from the same id. Lifecycle entries state that trace id
  explicitly, so an event emitted outside any execution scope (a remote step's result landing in a
  transport callback, a recovery sweep) is still findable from the run.

  **Nesting.** A unit reuses the open batch when _this_ Telescope wiring already has one for _this_ run
  on the current async path; anything else opens a fresh one. The consequence differs by transport and
  is worth knowing before you meet it: with an in-process transport the step handler runs inside the
  turn that dispatched it and its result resumes the next turn on the same path, so the whole run is
  one batch — it genuinely is one causal chain; with a queue-backed transport each turn and each step
  is a separate entry point in a separate process and gets its own. A child workflow is a different
  run, so it always gets its own batch and its own trace. The `traceId` is the invariant that holds
  across every shape.

  **Origin.** Batches are recorded as `origin: 'queue'`. Telescope's `BatchOrigin` is the closed union
  `'http' | 'queue' | 'schedule' | 'cli' | 'manual'` with no durable/workflow member; widening it
  belongs to that repo and a coordinated release, and `'queue'` is accurate anyway — durable work
  reaches an executor by being dispatched over a transport, exactly like the jobs the BullMQ watcher
  marks `'queue'`.

  **New: `durableTraceContext()`.** Telescope resolves an entry's trace id from an ambient OTel span,
  and `@opentelemetry/api` alone propagates nothing — without a registered context manager
  `context.with(...)` is a no-op. An app running no OTel SDK (most of them) would therefore get
  correlated batches and null trace ids. Pass `TelescopeModule.forRoot({ traceContext:
durableTraceContext() })` and entries recorded by the _other_ watchers during a turn or step pick up
  the run's trace too. An app that does run a full OTel SDK keeps `OtelTraceContextProvider` —
  optionally as `durableTraceContext(new OtelTraceContextProvider())`, which consults it first — and
  both agree, because the scope's spans already hang off the run's trace.

  **Not covered, deliberately.** A remote step (a Python handler, say) executes out of process; its
  lifecycle entries carry the run's trace id, but the queries and exceptions inside it are that
  runtime's to record. A remote workflow is likewise unwrapped: the engine dispatches a workflow task
  and awaits a decision rather than executing a body, and a scope around a dispatch would describe the
  wrong thing.

## 0.63.0

### Minor Changes

- 0203613: Stamp every run with the package that declared its workflow.

  `WorkflowRun` gains `origin?: string` and `RunQuery` gains an `origin` predicate, so a deployment can
  finally answer "which lib produced this run" — the agent framework, a catalog pipeline, the app
  itself. It sits next to `namespace` and is stamped the same way: at creation, from the registration,
  never from `StartOptions`. Nothing a caller passes to `start` can make its run claim another lib's
  name, because origin describes the registered code, not whoever pressed the button.

  It is DERIVED, because the alternative does not work. `@Workflow({ tags })` is the only thing that
  already resembles this and it is voluntary, so it is wrong in the field the moment one lib forgets: a
  facet built on tags lists the two libs that opted in and implies the other three are not running,
  which is worse than shipping no facet. So `@Workflow` captures the file it is being applied in — the
  one moment we are provably executing inside the declaring module — and `WorkflowRegistrar` resolves
  that file to the nearest enclosing `package.json` name at registration. A lib that has never heard of
  this feature is attributed anyway, and there is nothing for it to forget.

  `undefined` means UNKNOWN, never "the app". Runs created before this field existed have none; so do
  registration paths that carry none (`registerRemote`, convention routing, a synthesized remote
  child), and any workflow whose declaring package could not be resolved with confidence — a runtime
  without `Error.captureStackTrace`, a frame that is not a real file, no named `package.json` above it.
  Those are named in a single boot warning rather than given a plausible-looking default, because an
  origin filter that quietly drops runs looks exactly like runs that never happened. A UI facet over
  `RunQuery.origin` has to keep an "all origins" option for the same reason: unattributed runs match no
  origin value at all.

## 0.62.1

### Patch Changes

- b1137e3: Read cron schedules through either cron-parser major, not only v4

  `cron-parser` is declared as an optional peer at `^4.0.0 || ^5.0.0`, but `prevCronFireMs`
  only ever called v4's entry point. The two majors do not share one: v4 exports
  `parseExpression`, v5 replaced it with `CronExpressionParser.parse`. Every v5 install
  therefore failed the moment a cron schedule was evaluated:

  ```
  parser.parseExpression is not a function
  ```

  which reads as a missing dependency rather than as the wrong major — and since the
  scheduler probes cron at boot, the symptom was "no connector will run on a schedule" with
  nothing obviously wrong in the install.

  The cause was the type: `typeof import('cron-parser')` pins the module to whichever major
  is dev-installed, so the _other_ major's entry point is a compile error and can never be
  called. The module is now typed `unknown` and narrowed by runtime guards in a new
  `cron-compat.ts`, which picks v4's or v5's entry point and unwraps an ESM `default`
  namespace. Note that v4's CommonJS export is a _function_ carrying `parseExpression`, not
  an object, so the guard admits both.

  Only one major can be installed at a time, so the existing suite can never exercise both:
  `cron-compat.spec.ts` pins the entry-point selection against fake module shapes instead.
  The scheduler suite passes against 4.9.0 and 5.5.0 alike, and now throws a message naming
  the supported range if a module presents neither entry point.

## 0.62.0

### Minor Changes

- 4bc86e4: **A dispatched step now routes by the RUN's tenant, not by the engine's.** This closes a tenant-isolation hole: an operator that had a workflow registered locally executed a tenant's run in-process and dispatched its steps to the BARE group token — so on a shared broker the deployed cluster's workers ran that tenant's work, reaching for the tenant's data in the wrong place.

  **core**

  - Every dispatched-step routing token is now `tenantGroup(sanitizeQueueToken(step.name), step.partition ?? run.namespace)` (the new internal `stepGroup`), applied uniformly across the durable dispatch, the re-dispatch, the `ensureRoutable` guard, the `timeoutMs` in-memory path, and saga compensations. Previously all of these read only `StepDef.partition` — a field no code path has populated since `remoteStep({ group })` was removed, so **every** step dispatched bare regardless of topology.
  - This restores the symmetry the wire always assumed: an out-of-process worker already stamps its own partition onto each `call` command it emits (the worker SDK's `resolveCallGroup`); the in-process executor had no equivalent. Now both derive the same token.
  - Child runs were already inheriting the parent's namespace — unchanged.

  **nestjs**

  - `topology: { role: 'control-plane', tenant }` now maps `tenant` onto the node's worker-routing `partition` as well as its `namespace`, so a tenant-scoped control plane SUBSCRIBES the same `<name>@<tenant>` tokens its engine DISPATCHES to. Without this the node would enqueue onto queues it is not itself consuming.
  - `DurableStepRegistrar` passes that partition when registering each `@Step` on the transport.
  - A node's serving `partition` now also falls back to its own `namespace` when not declared, so the documented local-dev recipe (a namespaced engine on a private Redis, `docs/namespaces.md`) keeps working end-to-end with no extra wiring. An explicit `partition` still wins.

  **transport-bullmq**

  - `handle(name, fn, partition?)` takes an optional per-registration partition that overrides the transport's constructor partition — a tenant-scoped control plane shares ONE transport for dispatch and for serving its handlers.

  **Visibility — a run stuck on an offline tenant now shows as `no-worker` in `/durable`.** `workerHealth()` now also covers the routing groups of in-flight **pending remote steps**, not just registered groups and live heartbeats. A step dispatched to a tenant pool that is offline sits in its queue (correct — the durable queue holds it and the worker consumes it the moment the tenant returns), but that queue was previously invisible to the health scan (no registration, no heartbeat), so the run rendered as "running". Now the scan sees the backlog-with-no-consumer and the dashboard shows the run as **no-worker** — the warm colour, the "N runs have no worker" banner. No dispatch behaviour changes; nothing is parked; recovery/self-heal are unchanged.

  **dashboard**

  - A `blocked` run (no capability/protocol-compatible worker) now renders as the existing **no-worker** display state (colour + attention banner) instead of a flat, uncoloured badge.

  **Compatibility.** `tenantGroup` maps `undefined` / `''` / `'default'` to the bare token, so a single-tenant deployment and every `default`-namespace run keep byte-identical wire names. The behavior changes only for runs stamped with a real tenant — which is the bug. If you set `namespace`/`tenant` purely as a store-partitioning axis while your workers subscribe BARE tokens (e.g. a local stack whose isolation actually comes from a private Redis or a distinct `prefix`), those steps now dispatch to `<name>@<tenant>`: give the worker the matching `partition`, or drop the tenant and keep isolating by transport `prefix`.

## 0.61.0

### Minor Changes

- b7568e3: Ambient step logger — record step events from anywhere inside a handler, without threading the `StepLogger` down.

  The Python SDK has had context-local step access for a while (`current_step`, `log`, `sub`, `sub_event`, `sub_process`); TypeScript only ever handed the `StepLogger` to the step body as its second argument. A generic utility a few layers below the handler (a batch inserter, an HTTP client) therefore could not emit without every signature on the path being edited — which contradicts the library's own goal that "observability is symmetric regardless of where the step ran".

  **core** — new `ambient-step.ts`, mirroring `ambient-ctx.ts` (the `AsyncLocalStorage` lives on `globalThis` under a `Symbol.for` key, so duplicate copies of core in a dependency tree share one storage):

  - `runInStepLogger(logger, fn)` / `currentStep(): StepLogger | undefined`
  - module-level shortcuts for the logger surface: `sub(...)`, `subEvent(...)`, `subProcess(name, body, opts?)`
  - log lines in both spellings: `debug` / `info` / `warn` / `error` (one per `StepLogger` method — the idiomatic TS form, for a level known at the call site) and `log(level, message, data?)` (the literal twin of the Python SDK's `log`, for a level that is computed)

  The engine installs the ALS at every point a logger is born — the local-step path (`ctx.step` in `workflow-ctx.ts`) and the remote-worker path (`runStepHandler`, so every transport gets it) — binding the SAME instance the body already receives as its argument, never a second one. Concurrent step invocations each see their own logger.

  **worker** — the thin worker runtime binds it too, on both its step-handler path (`StepWorker.processTask`) and its local-step path (`WorkflowContext.runStepBody`).

  Outside a step everything is a no-op: `currentStep()` returns `undefined`, `log`/`sub`/`subEvent` do nothing, and `subProcess` still runs its body (and still hands it a handle) but emits nothing. That is what lets a generic utility be instrumented with no `if` at the call site and stay usable in a unit test with no durable run around it.

  Purely additive: the `StepLogger` second argument is unchanged.

### Patch Changes

- d648903: fix(core): retrying a dead-lettered run now actually resurrects it

  `requeue` reset the failure state its docstring promises to reset — the failed checkpoints, the stale
  `error` — but left the run-level `recoveryAttempts` at the cap. A run dead-lettered at
  `maxRecoveryAttempts` therefore came back `pending` and the very next `recoverIncomplete` pass
  computed `cap + 1` and dead-lettered it again within seconds: the retry was accepted, the run was
  re-killed with the same generic `max_recovery_attempts` error, and nothing progressed. Dead runs were
  effectively unrecoverable — including via the dashboard's bulk "retry every dead run matching …",
  which reported every run as applied while each was re-killed moments later.

  Resurrecting a `failed`/`dead` run now clears the counter (`recoveryAttempts: 0`), completing the
  run-level half of the reset the checkpoint loop already did. `0` rather than `undefined`, because
  adapters disagree on what an undefined patch value means (the MikroORM and TypeORM mappers skip it,
  so it would silently leave the old count in place); `0` writes a real value everywhere and reads back
  identically, since `countRecovery` uses `(recoveryAttempts ?? 0) + 1`.

  The reset is scoped to runs that had come to rest: requeueing a run still `running`/`suspended` is
  not a resurrection, and zeroing there would let a retry loop keep a genuinely crash-looping run alive
  forever. A poison pill still dead-letters after a retry spends its fresh budget. The `signal:child:`
  cascade requeues failed/dead children through the same path, so their budgets are restored too.

- 35c7fbd: fix(core): orphan recovery no longer dead-letters a run whose remote step is still in flight

  `recoverIncomplete` inferred "the run lease is acquirable" ⇒ "its worker crashed". That inference
  does not hold for a run awaiting a **dispatched remote step**: the work sits on the transport and
  nobody holds the RUN lease while a worker executes it. Every such pass incremented
  `recoveryAttempts`, so a long-running step could exhaust `maxRecoveryAttempts` and the run was moved
  to `dead` with a generic `max_recovery_attempts` error while its worker was still processing
  normally (seen in production: 10 attempts in 57 seconds, the step's job still `active` on the queue).

  `recoverIncomplete` now checks for an in-flight (`pending`) remote checkpoint before counting. When
  one exists the run is not an orphan, so instead of counting an attempt and re-dispatching, the engine
  re-asserts the state the contract already specifies for it (`StepCheckpoint.status`: `pending` = the
  run is durably suspended) — it parks the run `suspended` on the reconcile timer and hands the lease
  back. The worker's result resumes it as usual, `resumeDueTimers` remains the safety net, and the run
  drops out of the orphan sweep entirely instead of accruing recovery attempts.

  Genuine poison pills are unaffected: a run that crash-loops with no dispatched step in flight (or
  whose remote steps have all settled) still counts attempts and still dead-letters. A LOST dispatch is
  still not this pass's job — `remoteRedispatchMs` and `redispatchPending` own that, unchanged.

## 0.60.0

### Minor Changes

- f0ada3f: Make the `RunGateway` DI token idiomatic. `RunGateway` (in `-core`) is now an **abstract class** that doubles as its own NestJS injection token, so providers bind `{ provide: RunGateway, useFactory/useClass }` and consumers inject `constructor(private readonly gateway: RunGateway)` — no string/symbol token. Because `-core` is a required peer of both `nestjs-durable` and its dashboard, the single abstract class is a shared token across packages, replacing the previous duplicated `Symbol.for('nestjs-durable:run-gateway')` value-sharing hack.

  Non-breaking: the `RUN_GATEWAY` symbol export is kept as a `@deprecated` alias pointing at the `RunGateway` class, so existing `@Inject(RUN_GATEWAY)` / `{ provide: RUN_GATEWAY }` sites resolve the very same token. It will be removed in a future major.

## 0.59.0

### Minor Changes

- 46b3ec4: Store-less cluster handshake & capability negotiation (wire-compatible with the Adonis `@adonis-agora/durable` port and the Python `durable-worker` client — proven with live bidirectional interop).

  **core**

  - New handshake layer: a worker advertises a two-tier `WorkerDescriptor` (a stable `descriptorHash` over its declared capabilities + supported workflow requirements) and the control plane runs `negotiate()`, classifying each worker as `compatible` / `degraded` / `incompatible`. Capability-aware dispatch routing parks a run as `blocked` when no capable/compatible worker is registered instead of hanging or dead-lettering it — the run resumes automatically once a matching worker appears.
  - `LEGACY_V1_CAPABILITIES` lets a pre-handshake worker (no descriptor) be treated as a known-capability baseline rather than rejected, so rolling upgrades never strand runs.

  **transport-bullmq**

  - The BullMQ transport now advertises the handshake descriptor over a `-worker-descriptor:<token>:<instance>` channel and the control plane consumes it during negotiation — byte-compatible with the aviary wire so an Adonis or Python worker can join the same control plane.

  **nestjs**

  - `@Step({ requires })` / `@Workflow({ requires })` capability-authoring surface: declare the capabilities a step/workflow needs so the handshake can route it only to workers that support them.

  Also guards the in-memory (`timeoutMs`) step-dispatch path so a capability mismatch there parks rather than silently mis-dispatches.

## 0.58.0

### Minor Changes

- 6d6b79c: Retry ergonomics + wedged-step ceiling.

  **core**

  - `requeue` now CASCADES: retrying a parent that failed on an awaited child also requeues that failed/dead child, so the dashboard "Retry" on the parent converges by itself (parent-only used to be instantly re-failed by the reconciler re-delivering the child's still-failed terminal state). Skipped when a SUCCESS is already buffered on the child's token (see below) — the origin isn't re-run for nothing.
  - `requeue` clears the stale `run.error`, so a re-executing run no longer shows its previous failure.
  - A `retry-with-input` run's SUCCESS is now also delivered on its ORIGIN's `child:<origin>` token: a parent that failed on that child and is retried later adopts the fix's result instead of waiting on a child nobody re-runs.

  **transport-bullmq**

  - New opt-in `stepTimeoutMs`: a wall-clock ceiling per step handler. A wedged handler (an await that will never settle) used to hold its BullMQ job forever — lock renewal is timer-based, so the job was never reclaimed. At the deadline the transport publishes a RETRYABLE failed StepResult (durable retry re-dispatches) and abandons the orphaned promise.

  **dashboard**

  - A still-pending step no longer shows a `finished` timestamp next to its running duration.

## 0.57.0

### Minor Changes

- 0f8b6ac: **Retry of a FAILED run now re-executes its failed parts** instead of replaying deterministically
  into the same failure within milliseconds. `engine.requeue` (the dashboard's Retry button) resets
  the failure state first: exhausted `failed` checkpoints become retryable-now (attempts 0, wake
  immediately) so the durable-retry machinery re-dispatches them fresh, and an awaited-child
  `signal:child:` checkpoint holding a FAILURE completion returns to its live placeholder so replay
  re-registers the child waiter. Retry a failed parent and its failed child in EITHER order — signal
  buffering makes it converge (`ctx.child` now consumes an already-buffered child completion on
  re-registration, closing a lost-wake where a child retried to completion could never resume its
  later-retried parent).

  **Dashboard: lineage navigation.** A child run's header now has an `↑ parent` chip (back to the
  macro view) and a `~retry~` run links `↩ original` — both derived purely from the run id
  (`<parent>.child.<seq>`, `<original>~retry~<hash>`), no wire changes.

## 0.56.0

### Minor Changes

- 134b706: **One tenant encoding on the wire** — the engine's namespace no longer re-scopes the transport
  keyspace. Per-run tenant routing now has exactly ONE encoding, the cross-SDK canonical convention
  every worker runtime already speaks natively (the Python SDK, the TS tenant role): `@<tenant>`
  GROUP suffixes (`processing@dev-alice`) on the transport's own prefix.

  Previously a tenant-scoped control plane (`topology: { role: 'control-plane', tenant }`) auto-folded
  its namespace into the transport prefix (`durable-<tenant>-*`), encoding the tenant TWICE (prefix on
  the TS side, group suffix on the worker side) — two keyspaces that could never see each other, which
  is why the `tenantWorkers: 'bridge'` pairing existed. With the propagation removed, a scoped control
  plane lives on the same (bare) prefix as its tenant workers and reaches them natively: no bridge, no
  second transport, no config beyond `tenant`.

  The two axes are now fully orthogonal:

  - **`topology.tenant` / engine `namespace`** — STORE axis: which runs this operator drives/recovers,
    and the tenant stamped on runs it starts (routed as `@<tenant>` groups).
  - **Transport `prefix` / `namespace` (constructor options)** — whole-DEPLOYMENT isolation on a
    shared broker. Explicit only, never inferred from the engine.

  Breaking (0.x): removed `Transport.useNamespace` / `TransportPool.useNamespace` (nothing calls them
  — transports take their namespace at construction only), removed `Transport.withNamespace` and
  `BullMQTransport.withNamespace`, and removed the `tenantWorkers: 'bridge'` topology option (all
  introduced for the now-deleted double encoding; drop `tenantWorkers` from your config — `tenant`
  alone now does the whole job). A NAMESPACED BullMQ transport still refuses `@tenant` routing tokens
  loudly (that combination remains a double encoding — now it is always an explicit misconfiguration).

  Deployed operators (namespace unset) were never affected by the propagation: their wire names are
  byte-identical before and after.

## 0.55.1

### Patch Changes

- 79e1ea6: `topology: { role: 'control-plane', tenant, tenantWorkers: 'bridge' }` — one-line preset for the
  tenant-worker bridge. Instead of hand-wiring a two-member `transports` pool (scoped primary +
  bare-prefix secondary) behind an env-var conditional, a control plane declares that its tenant
  workers follow the operator convention and the preset builds the pool itself:

  ```ts
  DurableModule.forRoot({
    store,
    transport: new BullMQTransport({ connection }),
    topology: {
      role: "control-plane",
      tenant: process.env.DURABLE_TENANT, // undefined on deployed pods — bridge is INERT then
      tenantWorkers: "bridge",
    },
  });
  ```

  With `tenant` set, the configured `transport` (namespaced to the tenant by the engine) is paired
  with `transport.withNamespace('default')` — a bare-prefix sibling — so operator-convention tenant
  workers (`<group>@<tenant>` under the bare prefix: the Python SDK, the TS tenant role) are
  discoverable and dispatchable. With `tenant` unset the option is inert, so one static config serves
  both the scoped local stack and the global deployed operator. An explicit `transports` pool wins
  over the sugar; a transport without `withNamespace` fails fast at config time.

  - **transport-bullmq:** new `withNamespace(namespace)` — a sibling `BullMQTransport` on the same
    connection/prefix/partition, pinned to an explicit namespace.
  - **core:** optional `Transport.withNamespace?(namespace)` interface hook.
  - **nestjs:** the preset above; `TRANSPORT_CANONICAL` keeps feeding the step registrar with the
    singular `transport` (or falls back to the pool primary).

## 0.55.0

### Minor Changes

- cb7a104: A child workflow that FAILS TO START no longer hangs its parent in suspended-forever. Both deferred
  child-start paths (the in-process ctx host and the remote `startChild` command) swallowed the
  `engine.start` rejection (`.catch(() => undefined)`) — so an unregistered/unroutable child workflow
  (e.g. a misconfigured remote `processing` group), an input-validation failure, or singleton
  back-pressure left the parent silently parked on its `child:<id>` waiter, invisibly re-attempting on
  every recovery wake. The failure mode looked exactly like a healthy long wait: no error anywhere, on
  any run, ever.

  Now the start failure is delivered to that waiter exactly like a failed child (`notifyParent`
  with `{ ok: false }`): the awaited parent resumes and fails loudly with
  `child workflow "<name>" failed to start: <cause>`. For a fire-and-forget `ctx.startChild` (no
  waiter) the completion is buffered — a later join by the same id consumes it and correctly observes
  the failed start. Shared via a new `startChildDeferred` engine helper; behavior for healthy children
  is unchanged.

- cb7a104: Tenant-scoped control plane ⇄ operator-convention tenant workers: make the two tenant encodings
  interoperate through a mixed transport pool.

  A control plane scoped with `topology: { role: 'control-plane', tenant: X }` namespaces its
  transport keyspace (`durable-X-*`, bare group tokens), while tenant workers — the Python SDK and the
  TS `role: 'tenant'` worker — follow the OPERATOR convention: bare `durable-*` prefix with
  `@X`-suffixed groups (`processing@X`). The two keyspaces couldn't see each other, so a scoped local
  stack could never route a convention-resolved remote workflow to its own tenant worker: the group
  was reported "not registered" (and, combined with the swallowed child-start failure, the parent hung
  suspended forever).

  - **core:** `TransportPool.transportWithLiveGroup(group)` — convention resolution
    (`resolveRemoteByConvention`) now dispatches on the transport whose keyspace actually reports the
    live group, instead of blindly on `pool.primary`. Single-transport pools behave exactly as before.
  - **transport-bullmq:** a NAMESPACED transport now REFUSES to enqueue a `@tenant`-suffixed routing
    token (`dispatch`/`dispatchWorkflowTask`) with an error that names the fix — enqueueing it under
    the scoped prefix (`durable-X-tasks-<name>@X`) double-encodes the tenant axis onto a queue no
    worker anywhere subscribes. The loud throw lets a `TransportPool` fail over to a bare-prefix pool
    member. Un-namespaced (operator) transports and the `'default'` namespace are byte-identical to
    before.
  - **nestjs:** `assertValidRole` accepts `transports` (plural) wherever `transport` was required.

  The supported pairing: give the scoped control plane a pool of its (namespaced) primary plus a
  bare-prefix secondary — `new BullMQTransport({ connection, namespace: 'default' })` (explicit, so
  `useNamespace` never re-scopes it). Discovery, dispatch, results, decisions and heartbeats then
  reach operator-convention tenant workers on the bare prefix. Only pair the bare secondary on a
  PRIVATE broker: it consumes the shared bare control queues.

## 0.54.0

### Minor Changes

- d023e95: **Events gain the same lost-wake protection `ad5c510` gave signals.** Before this release,
  `engine.publishEvent` silently DROPPED a publish that matched no live `ctx.waitForEvent` waiter, and
  `waitForEvent` never consulted any buffer — the same class of bug the prior signal-race fix closed,
  just unfixed for events (e.g. a webhook/event source firing before the workflow reached its
  `waitForEvent` call would lose that event forever).

  Semantics (mirrors `signalWithStart`'s reliability contract for signals, documented on
  `engine.publishEvent`):

  - A publish that resumes ≥1 live waiter, or routes into an `eventBatch` accumulator / starts ≥1
    `onEvent` subscriber, behaves exactly as before and is NOT buffered — fan-out stays live-only.
  - A publish that touches NOBODY buffers ONE copy (`opts.buffer: false` opts out), consumed by the
    FIRST future `waitForEvent(name, { match })` whose match accepts it — point-to-point on redelivery,
    by design, even though the live path above is fan-out. `opts.id` dedupe still applies to subscriber
    starts only.
  - Right after buffering, `publishEvent` re-checks for a waiter that registered in the sliver between
    the initial miss and the buffer write (sandwich parity with `signal`'s own take → buffer → recheck);
    `waitForEvent` does the mirror-image check right after registering. UNLIKE `waitForSignal`, an event
    token embeds the call's own `runId#seq` (never reused across iterations the way a signal token can
    be), so there is no entity-loop-reuse hazard from registering before checking — a single
    post-registration scan closes the race.
  - New engine option `eventBufferTtlMs` (default unset = keep until consumed, like buffered signals):
    when set, the due-timer reconcile pass prunes expired buffered events for the names it already
    touches during its sweep.

  New SPI: `StateStore.bufferEvent`/`listBufferedEvents`/`removeBufferedEvent` (a new
  `durable_buffered_events` table, name-keyed with match-based consumption rather than the token-keyed
  blind-take `bufferSignal`/`takeBufferedSignal` uses — the match predicate belongs to the WAITER, so
  consumption is list + evaluate locally + atomically claim), implemented across every first-party store
  (in-memory, MikroORM, Drizzle, Prisma, TypeORM) with a shared conformance case. The remote/polyglot
  workflow-command protocol has no `waitEvent` command — events remain reachable only from in-process
  `ctx.waitForEvent` and `engine.publishEvent`, not from a remote-executor workflow; extending that
  protocol is future work, not invented here.

  **`nestjs-durable-dashboard` gains first-class `guards`/`imports` options** on
  `DurableDashboardModule.forRoot(...)`, mirroring `@dudousxd/nestjs-agent-dashboard`'s console exactly:
  guard classes are stamped onto BOTH the UI (page) controller and the JSON API controller via
  `@nestjs/common`'s own `@UseGuards` metadata key (replace, not append, on a repeated `forRoot` call),
  and `DurableApiModule` is now a dynamic module so a guard's own dependencies resolve from the host's
  `imports` instead of failing to boot with "Nest can't resolve dependencies ... in the DurableApiModule
  context". Documents the header-vs-cookie reality for the two mount points: the JSON API is fetched by
  the SPA's own JS (a header-based guard works normally), but the UI shell is a full-page browser
  navigation with no custom header — only an ambient cookie (or no guard at all) reaches it there.

## 0.53.0

### Minor Changes

- ad5c510: Fixes a lost-wake race in signal delivery: a signal (e.g. an agent HITL approve/reject) delivered
  in the narrow window between a waiter's buffered-check and its waiter-row registration used to be
  lost forever — the run stayed suspended, the buffered payload sat unpaired, and nothing ever paired
  them (observed in production: the SSE stream never closed).

  Three-piece fix:

  1. **Waiter side** (`waitForSignal`'s both arms, and the remote `waitSignal` command): re-check the
     buffer once more immediately after registering the waiter, so a signal that raced in during the
     initial check is still caught before suspending. On a hit, the waiter removes its OWN row via the
     new exact-match `removeSignalWaiter` — never a blind `takeSignalWaiter(token)`, which deletes ANY
     row for that token and could otherwise steal a different run's waiter that has since claimed the
     same token (`token` is the store's primary key).
  2. **Signal side** (`engine.signal`): after buffering a signal nobody was waiting for, re-check for a
     waiter that registered in that same window; if one appears, reclaim the buffer and deliver
     directly instead of leaving both rows stranded.
  3. **Reconcile safety net**: the due-timer pass that already re-drives event-wait suspends (via their
     `reconcileMs` fallback `wakeAt`) now also pairs a stranded buffer + waiter for a suspended run in
     that batch — closing the residual window where a crash lands between the two ops on either side
     and neither side's own retry logic ever runs again.

  New SPI: `StateStore.removeSignalWaiter(waiter)` deletes the exact `(token, runId, seq)` row (a
  no-op if it no longer matches), implemented across every first-party store (in-memory, MikroORM,
  Drizzle, Prisma, TypeORM) with a shared conformance case.

  Regression-covered: normal (non-racing) signal/`waitForSignal` behavior, the `signalWithStart`
  long-lived entity loop, and the timeout arm (which now cleans up only its own waiter row) are all
  unchanged. Also fixes an unrelated TOCTOU this work surfaced: a `ctx.all` `failFast` cancel landing
  on a sibling mid-turn could be clobbered back to `suspended` by that sibling's own (now-stale) settle
  — `engine`'s suspend-settle re-checks for a concurrent cancel before writing.

## 0.52.0

### Minor Changes

- 161c574: Cross-runtime control-flow recognition: workflow catch blocks that clean up on REAL failures had
  no reliable way to let the engine's control-flow exceptions through — `instanceof
WorkflowSuspended` fails when the workflow executes on the thin worker, whose `ctx.step`/
  `waitForSignal` suspends throw `@dudousxd/durable-worker`'s `Suspend` instead. A consumer that
  misclassified a thin-worker suspend as a failure ran its cleanup DURING the suspend, emitted
  extra checkpoints into history, and the resumed replay died with NondeterminismError.

  All three control-flow signal classes (core's `WorkflowSuspended`/`ContinueAsNew`, worker's
  `Suspend`) now carry the well-known marker `Symbol.for('aviary:durable:control-flow')`, and core
  exports `isWorkflowControlFlowSignal(error)` — the ONE predicate workflow code should use in
  catch paths: recognized signals must be rethrown untouched. `Cancelled` and `StepFailed` are
  deliberately NOT control-flow (a terminal the consumer may handle, and a real failure); the thin
  worker's `continueAsNew` throws `UnsupportedOnThinWorker`, a usage error, also excluded.

## 0.51.0

### Minor Changes

- f40d7bd: New opt-in `WorkflowHandler<TInput, TOutput, A>` interface: `implements` it on a `@Workflow` class to
  pin `run(ctx, input)`'s signature at the declaration site, so a wrong signature (renamed method,
  swapped/missing param, wrong return type) is a compile error at the class instead of a runtime
  discovery failure or a silently-wrong type flowing out of `ctx.child`/`engine.start`. Types-only —
  registration and engine behavior are unchanged. Also extends `@dudousxd/nestjs-durable`'s core facade
  re-exports with `readSearchAttributes`, `StepEvent`, `InferSearchAttributes`, `SearchAttributesSchema`,
  and `WorkflowHandler`.

## 0.50.1

### Patch Changes

- e5ae5ff: `readSearchAttributes` accepts a run whose `searchAttributes` is `null` (the nullable JSON column shape every ORM store entity exposes), not just `undefined`.

## 0.50.0

### Minor Changes

- 25f8000: **Breakpoint-aware `RunWaiting` + bulk `RunGateway.waitingFor`.** `ctx.breakpoint()` registers a
  signal waiter under the hood (`bp:<runId>:<seq>`, resumed by `engine.continue`), but `RunWaiting` —
  what the dashboard/an app names a suspended run as being parked on — had no `breakpoint` case, so a
  paused run showed up as waiting on a raw-token `signal` named `bp:r1:7`. `RunWaiting.on` gains a
  `'breakpoint'` variant (`classifyWaiterToken` now recognises the `bp:` prefix); this also fixes how
  `listRuns` labels breakpoint waiters, since it shares the same classifier.

  New `RunGateway.waitingFor(runIds: string[]): Promise<Record<string, RunWaiting>>` — bulk-resolve
  what a set of runs is currently parked on, for a consumer with its own filtered/paginated run listing
  that needs "which of MY runs are stuck at a breakpoint" without re-deriving the waiter scan or
  querying `durable_step_checkpoints` directly. Implemented on `StoreRunGateway` (two bulk store scans,
  never one query per id) and forwarded by `ProxyRunGateway` over the existing run-request/reply
  transport (one request for the whole id list); the operator-side `RunRequestResponder` scopes the
  reply to runs the requesting tenant actually owns.

- 25f8000: **`RunDetail` single-sourced from core.** `RunDetail` (a run + its timeline + child ids) was
  independently re-declared three times — core's `RunGateway` port, the dashboard server's
  `DashboardService`, and the dashboard client's SPA mirror (with its own client-local `WorkflowRun`/
  `StepCheckpoint` types on top) — free to drift out of sync on any future field addition.

  Core adds `WireDates<T>`, a small mapped type that turns every `Date` (and `Date | undefined`) field
  of a server type into its ISO-string wire form, preserving each field's own optional modifier. The
  dashboard server now imports and re-exports core's `RunDetail` instead of re-declaring it (no behavior
  change — same shape, same export). The dashboard client's SPA `WorkflowRun`/`StepCheckpoint`/
  `RunDetail`/`StepEvent`/`RunWaiting` are now derived from the core types via `WireDates` (type-only
  imports; erased at build) instead of hand-mirrored field by field, so a new core field now shows up on
  the client automatically. A few fields stay deliberately client-local and are documented inline where
  they diverge (`StepCheckpoint.enqueuedAt` and `WorkflowRun.input` stay optional against core's
  required equivalents; `error` widens to the real `StepError` shape; `RunDetail.children` stays
  optional) — none of these change the client's public type surface for existing consumers.

- 25f8000: Typed, validated search attributes. `@Workflow({ searchAttributes })` takes a **Standard Schema** (https://standardschema.dev — zod 3.24+, valibot, arktype, …) whose inferred output must be search-attribute-shaped (flat `string`/`number`/`boolean` values only — enforced at the declaration site, a nested-object schema is a compile error). When declared, `ctx.upsertSearchAttributes` validates the MERGED result (existing attributes shallow-merged with the patch) before writing — an invalid merge throws, naming the workflow, the offending key(s), and the schema's issues. Validation runs once, at the same first-run-only position as the write itself, so it's skipped on replay like the write. `WorkflowCtx` is now generic (`WorkflowCtx<A extends SearchAttributes = SearchAttributes>`, defaulting to the untyped shape, fully backward compatible) — pair it with the new `InferSearchAttributes<typeof mySchema>` helper to type a workflow's `run(ctx: WorkflowCtx<...>, input)`. Core also exports a new `readSearchAttributes(schema, run)` helper for the read side: safe-parse semantics — an invalid or missing `run.searchAttributes` returns `{}` (typed) instead of throwing, since older runs may predate the schema. No schema declared ⇒ unvalidated behavior is unchanged.

## 0.49.4

### Patch Changes

- da80cde: **Recover a remote step whose dispatched job was LOST.** A remote step with no `timeoutMs` dispatches
  its work, persists a `pending` checkpoint, and suspends until the result resumes it. If the worker
  crashed mid-step (no result) or the transport dropped the job (a Redis flush/eviction, or a stalled
  job moved to `failed` and removed), the result never came — and nothing re-dispatched it. Reconcile
  re-drives re-suspend a still-`pending` step by design, `recoverIncomplete` only reclaims leased runs,
  and the dashboard "retry" just replayed back to the same wait. So the run hung on `pending` forever.
  Four independent closes:

  - **`WorkflowEngine.redispatchPending(runId)` (core) + a "Re-dispatch" dashboard action** — the manual
    escape hatch: re-enqueues a run's stuck `pending` remote steps (bumping `attempts`) so the idempotent
    step re-runs and its result resumes the run. Exposed through `RunGateway` and over the tenant proxy.
  - **Opt-in self-heal `remoteRedispatchMs` (core)** — when set, a reconcile re-drive that finds a remote
    step still `pending` past this window re-dispatches it (a clock-space deadline stamped on the
    checkpoint, stable across replays), bounded by `remoteRedispatchMax` (default 10) so a step that never
    settles fails as a `remote_step_lost` error instead of looping. Off by default: re-dispatch can
    double-run a merely-slow step, so the window must exceed the longest such step and steps must be
    idempotent. Prefer a per-step `timeoutMs` where you can; this is the store-driven net for the
    no-timeout steps that must survive a lost dispatch.
  - **BullMQ transport bridges a terminal job failure (`transport-bullmq`)** — a crashed/stalled task job
    now publishes a synthetic failed `StepResult` (via `Worker.on('failed')`), so the engine marks the
    checkpoint `failed` and its normal durable retry re-dispatches — instead of the run hanging on
    `pending`. Requires retaining the failed job's payload briefly (`removeOnFail: { age }`) so the bridge
    can read the task identity before BullMQ GCs it. A handler business-error still succeeds the job (it
    already publishes its own failed result), so there is no double-publish.
  - **Stale-pending visibility (dashboard)** — a remote step `pending` past `STALE_PENDING_MS` (10 min) is
    flagged in the timeline ("awaiting worker result — dispatched Nm ago (possibly lost)") instead of
    masquerading as a healthy in-flight step, so an operator can see and re-dispatch it.

## 0.49.3

### Patch Changes

- fa75b51: Make a suspended run's WHY legible in the `/durable` dashboard. The engine keeps one generic
  `suspended` for every durably-parked run, so the list used to show one flat badge whether a run was
  waiting on a signal, blocked with no worker, or queued behind a singleton leader. Now:

  - **Waiting on what** — the control plane resolves each suspended run's event wait from its signal
    waiters (one bulk `listSignalWaiters` scan, no per-run timeline fetch) and names it in the list row:
    `signal <name>` / `webhook <token>` / `child <id>` (new `RunWaiting` on the gateway's `RunListItem`,
    classified by waiter-token prefix — `wh:` / `child:` / `event:` — via the new `classifyWaiterToken`).
  - **No worker** — a run whose handler has no live worker is flagged `no-worker` (joined against the
    Workers panel's health), with a header banner listing the stalled workflows, so "control plane up
    but nothing consuming the queue" is obvious at a glance instead of looking like a normal sleep.
  - **Queued behind a singleton** — runs sharing a `singleton:<key>` tag show the leader as running and
    the rest as `queued`, naming the leader — derived entirely client-side (the engine already stamps
    the tag), mirroring the admission order.

  All states re-derive on the existing poll, so they flip to `running` on their own the moment a worker
  rejoins or the leader settles. Deliberately event-only on the server (no timer/step guess): `wakeAt`
  alone can't tell a real `ctx.sleep` from the reconcile-fallback `wakeAt` an event/step suspend now
  carries, so a non-event suspend with a live worker shows as `running` rather than a misleading
  "sleeping" — the detail view (which has the timeline) still distinguishes them precisely.

## 0.49.2

### Patch Changes

- 97d43b7: Self-heal runs that suspend waiting on an EVENT (a child's completion, a signal, a remote step with no `timeoutMs`) instead of a `ctx.sleep`. Those suspends carried no `wakeAt`, so if the wake was ever LOST — the delivering pod crashed or rolled mid-handoff — the run sat `suspended` with `wakeAt: null` forever: invisible to the timer poller (no `wakeAt`) AND to crash-recovery (no lease). In a singleton workflow this deadlocked the whole per-key queue behind the orphaned leader.

  The engine now stamps a fallback `wakeAt` (new `reconcileMs` option, default 5 min; set `0` to disable) on any timer-less suspend, so `resumeDueTimers` re-drives it after the window. The re-drive is an idempotent replay guarded by existing checkpoints — a still-pending dependency simply re-suspends, a settled one advances — so it's a safe reconciliation, never a retry that can double-dispatch a step or count against `maxRecoveryAttempts`. A healthy run is still re-driven by its real event long before the fallback fires, so this only ever triggers for a genuinely-orphaned run.

## 0.49.1

### Patch Changes

- 7f3e308: Classify each worker-health group as `'workflow'` or `'step'` on `GroupHealth.kind`. Route-by-handler gives every `@Workflow` and `@Step` its own queue, so a health list mixes both — `workerHealth()` now labels each from the engine's authoritative registry (a group whose base token is a registered workflow name, or a registered remote workflow's group, is a workflow; anything else — an in-process step, a remote `handle_*` — is a step). No name heuristics, no worker/transport/Python changes: the control plane already knows. Lets a dashboard summarise the fleet in domain terms ("N workflows · M steps") instead of leaking the raw queue count. `kind` is optional and only set where a control-plane registry was available to classify.

## 0.49.0

### Minor Changes

- c27c276: The dashboard header now shows the deployment's durable **role** — "control plane" or "tenant · <partition>" — instead of a hardcoded "control plane" label (which was wrong on a tenant). `RunGateway` gains a synchronous `topology(): DurableTopology` (`{ role: 'control-plane' | 'tenant'; tenant? }`): the store-backed gateway reports `control-plane`, the `ProxyRunGateway` reports `tenant` with its partition name. Exposed via `GET /api/durable/topology` and rendered as a header badge (tenant highlighted amber). No round-trip — it's local metadata each gateway already holds.

## 0.48.0

### Minor Changes

- ccd7abc: The dashboard **Workers** panel now works on a tenant deployment. `workerHealth` moves onto the `RunGateway` port (joining the read/control verbs), so a store-less tenant proxies it over the transport instead of hitting the operator-only guard and throwing `This durable dashboard operation requires the control plane`. The `RunRequestResponder` — the tenant boundary — answers it scoped to the requester's own groups by the `<name>@<tenant>` queue convention, so a tenant only ever sees the health of ITS OWN queues, never another tenant's or the operator's bare groups. On the control plane the behaviour is unchanged (every group, unscoped). `metrics`/`getEvent`/`update`/`deliverWebhook` stay control-plane-only.

## 0.47.0

### Minor Changes

- 54dc0af: Class-first workflow API: `@Workflow` classes extending the new `DurableWorkflow` base gain `MyWorkflow.start(input)` (fire-and-forget — `engine.start` outside a workflow, a parent-linked `ctx.startChild` inside one) and `MyWorkflow.execute(input)` (run-and-await the typed output — `ctx.child` inside, start + wait-until-terminal outside), with input/output inferred from the subclass's own `run` signature. Powered by a new ambient workflow context (`AsyncLocalStorage`) the engine and the thin worker install around every body execution (`currentWorkflowCtx()`), per-class engine bindings written by the registrar at boot (`bindWorkflowClass`), and `waitForRun`'s new `until: 'terminal'` option.
- 23325d3: Saga compensation for dispatched steps — `ctx.step(ref, input, { compensate })`.

  The undo is another `@Step` (a method reference, compile-checked to accept the
  `StepUndo<TInput, TOutput>` envelope of the call it undoes — see the new `UndoOf<H>` helper — or a
  name string for a cross-runtime handler, e.g. Python). On failure (or `cancel({ compensate: true })`)
  the engine dispatches the registered undos durably in reverse order, each called with the
  compensated step's `{ input, output }`.

  The whole unwind is now checkpointed at reserved negative seqs (`-1` = first undo executed): a crash
  mid-unwind resumes where it left off instead of re-running completed undos — this also applies to
  `ctx.localStep` closures, whose in-process retry semantics are otherwise unchanged. The
  `compensate:<step>` checkpoints make the saga visible in run detail; the dashboard renders them as
  an amber Compensation section with a `compensated`/`compensating` header chip and banner, and the
  client exports `splitCompensations`/`compensationSummary`/`compensationDisplayName` for consumers
  rendering their own timelines.

- cb0ae92: `ctx.all({ mode: 'failFast' })` now cancels the surviving siblings when it throws (best-effort —
  a child mid-step observes the cancellation at its next checkpoint), instead of leaving them
  running with ignored results. `DurableWebhook.wait()` accepts `{ timeoutMs }` with the same
  durable-deadline semantics as `waitForSignal` (throws `SignalTimeoutError` past the deadline;
  deadline stamped once and stable across replays).

## 0.46.1

### Patch Changes

- 6dfe57a: Fix: a child run now inherits the namespace/partition of the run it was spawned from, instead of
  the namespace of whichever engine executes the parent. Previously, when an operator engine
  (`namespace: undefined` — the control plane that recovery-resumes runs of every namespace) executed
  a tenant-stamped parent's `ctx.child`/`ctx.gather_children` (or a remote workflow's `startChild`),
  the child was stamped `default` and dispatched to the shared/default worker pool. That let a
  tenant's child leak off its partition — e.g. a `davi-local` pipeline's `processing` child escaping
  to the dev Python workers instead of the local tenant's. The child now carries the parent run's
  namespace, so tenant isolation holds regardless of which engine drives the parent. Top-level runs
  and explicit `opts.namespace` are unaffected.

## 0.46.0

### Minor Changes

- ec56a9c: Route durable work by **handler name** instead of a declared `group`, and rename the isolation axis to `partition`. The API surface shrinks and the common case needs no `group`/`groups` ceremony.

  - **`ctx.remote(step, input)`** is the remote-step dispatch method; **`ctx.call` is a deprecated back-compat alias** of it (identical dispatch).
  - **`RemoteStepDef.group` is replaced by optional `RemoteStepDef.partition`.** Routing is now keyed by the step's `name`; `partition` is only an isolation suffix. `remoteStep({ group })` is a deprecated alias mapped onto `partition`. The dispatched queue token is `tenantGroup(sanitizeQueueToken(name), partition)` (new `sanitizeQueueToken` replaces `:` with `-`, which BullMQ forbids in queue names; exported from the package root).
  - **Workers subscribe per registered handler name, not per group.** `DurableWorkerModule` derives its subscriptions from the discovered `@Workflow`/`@Step` — `groups` is now optional/deprecated (ignored) and `tenant` is a deprecated alias for the new `partition`. `BullMQTransport` starts one consumer per registered handler (its `group` option is a deprecated alias for `partition`). The thin `runRedisWorker` and `DurableWorkerRuntime.registeredNames()` back this. In-app group-served workflows dispatch each turn under their own name-derived token.
  - **Execution model is unchanged** (stateless replay-per-turn) and now regression-locked.

  Migration is non-breaking via the deprecation aliases above — each consumer's source migrates independently. **The wire format (queue naming) is a coordinated atomic change:** the durable fleet (operator + every runtime worker, JS and Python) must deploy together for this release, as it already must for any routing change.

  **Known limitation (follow-up):** only `BullMQTransport` is migrated to per-handler subscription. `DbTransport` and `SqsTransport` still use the flat single-`group` consumer model (they interoperate with the new engine because dispatch carries the computed token, but a worker instance serves one token, not one-per-handler). SQS additionally rejects `.` in queue names, which `sanitizeQueueToken` does not strip. Migrate these if/when needed.

- 988ec4c: Collapse the local/remote step split into ONE durable step primitive (breaking, 0.x).

  - **One `ctx.step`, always dispatched, always engine-scheduled.** `ctx.step(handlerRef | name, input, opts?)` is the only step primitive — no author-facing placement choice. Pass a `@Step`-decorated method **reference** (name + types read off the stamped method — refactor-safe, autocompleted) or a **name string** for a cross-runtime handler (e.g. a Python `@step`). Both forms emit the identical dispatch; a step runs on whatever worker serves that name. Crossing a _workflow_ boundary is unchanged — still `ctx.child`.
  - **`@Step` carries the identity.** `@Step()` derives the routing name from the method (`Class.method`); `@Step('custom:name')` overrides it; `@Step({ name?, input?, output?, retries?, backoff?, backoffMs?, backoffMaxMs?, jitter?, timeoutMs? })` adds opt-in runtime zod validation and a **declared retry/timeout policy** the engine applies to every dispatch of that step. `StepDispatchOpts` (the per-call `ctx.step(..., opts)` third argument) can override any of `retries`/`backoff`/`backoffMs`/`backoffMaxMs`/`jitter`/`timeoutMs` field-by-field on top of the `@Step`-declared value, plus the existing `queue`/`priority`/`fairnessKey`/`transport`.
  - **New deterministic-capture primitives.** `ctx.sideEffect(fn)` runs `fn` once, checkpoints the result, and replays the SAME value thereafter (Temporal's `sideEffect`) — the author picks the generator: `ctx.sideEffect(() => uuidv7())`, `() => ulid()`, `() => Math.random()`, a config/env read. `ctx.now()` returns epoch **ms** (like `Date.now()`), the one ubiquitous convenience kept as a lightweight built-in.
  - **Removed, no deprecation aliases:** `ctx.remote` (→ `ctx.step`), the inline `ctx.step(name, closure)` form (→ a `@Step` method dispatched via `ctx.step(this.svc.method, input)`, or `ctx.sideEffect`/`ctx.now()` for a non-dispatched capture), `remoteStep()` and `RemoteStepDef` (identity now lives on the `@Step` method itself — nothing to declare separately), `ctx.uuid()` and `ctx.random()` (→ `ctx.sideEffect(() => ...)`, so the algorithm is exactly what the author chooses). `@DurableStep` stays as a back-compat alias of `@Step` (unaffected).
  - **`@dudousxd/nestjs-durable-eslint-plugin` / the GritQL rule** flag differently: a closure is only treated as checkpointed inside `ctx.sideEffect(...)`/`ctx.task(...)` now (no longer `ctx.step(...)`, which never takes a closure), and the `useRandom`/`useUuid` messages point at `ctx.sideEffect(() => ...)` instead of the removed `ctx.random()`/`ctx.uuid()`.

  No wire/history/protocol change — `ctx.step` emits the same `{ kind: 'call', seq, name, group, input }` decision and `Suspend` that `ctx.remote` emitted, so route-by-handler, partitioning, convention dispatch, and `gather`/`all` fan-out are unchanged; only the authoring surface moved. The durable fleet (engine + JS/Python workers) adopts the new surface together, as every prior routing/surface cut required. Python's `durable-worker` (PyPI) gets the same cut — `.step(name, input)` always dispatched, `.now()`/`.side_effect(fn)` added, `.call`/baked uuid/random removed — bumped separately on PyPI, not through this changeset.

- 6f24040: Collapse the role-declaration surface and drop the Phase-1 deprecation aliases (breaking, 0.x).

  - **One module, role inferred.** `DurableModule.forRoot(options)` is the only entry point. `{ store, transport }` → operator (engine + store + drivers, executes bodies inline). `{ connection }` (no store) → thin worker (store-less start client + `ProxyRunGateway` + one queue subscribed per registered `@Workflow`/`@Step`). `{ store, transport, connection }` → operator that dispatches its own bodies to a co-located per-name worker (uniform dispatch). `partition?` is the only isolation knob; `drive?` (default true for an operator) stays for read-only store replicas. **`DurableWorkerModule`, `DurableControlPlaneModule`, and the `inAppWorker` option are removed** — folded into `DurableModule`.
  - **Convention dispatch is the default.** The `remoteByConvention` flag is removed: an operator with no local body for a workflow and a live worker of that name dispatches to it automatically (route-by-name makes it correct by construction); an unknown workflow still throws `not registered`.
  - **Deprecation aliases removed.** `ctx.call` (use `ctx.remote`), `remoteStep({ group })` (use `partition`), `DurableWorkerModule` `groups`/`tenant`/`concurrencyByGroup`, `BullMQTransport({ group })` (use `partition`), Python `Worker(group=/tenant=)` (use `partition`). Python bumped to `0.21.0b0`.

  Canonical config is now two shapes: operator `{ store, transport }`, worker `{ connection, partition? }` — everything served is derived from the `@Workflow`/`@Step` decorators. Breaking cut; the durable fleet (operator + JS/Python workers) adopts the new surface together, as it already must for any routing change.

- 48b7616: Add operator drive mode: a `WorkflowEngine` constructed with `namespace: undefined` is an
  operator control plane — it drives/recovers/resumes runs of EVERY namespace instead of just
  its own (`runPending`, `recoverIncomplete`, `resumeDueTimers`, `resume`, and
  `completeRemoteDecision` all bypass the namespace guard), and its transport(s) are left on
  their own bare/shared prefix (no `useNamespace` call). `resolveRemoteByConvention` now routes
  a tenant's run to a tenant-suffixed worker group via the new `tenantGroup(baseGroup, tenant)`
  helper: `undefined`/`''`/`'default'` stay bare (`<workflow>`), any other tenant becomes
  `<workflow>@<tenant>`. A namespace-scoped engine (`namespace: 'x'`) behaves exactly as before.

  `retryWithInput` and dead-letter routing now inherit the original run's `namespace`, so on an
  operator a tenant's retry/dead-letter run stays that tenant's (routed to its worker group) instead
  of falling back to the bare `'default'` group.

  **Behavior change — read before upgrading a shared store.** Omitting `namespace` used to mean the
  `'default'` partition; it now means OPERATOR (drives every namespace). A single-pool deployment is
  byte-identical (the only namespace is `'default'`, and runs are still persisted as `'default'`). But
  if you share ONE state store across multiple pools, EVERY pool must set its own `namespace` — a pool
  that omits it will now drive all the other pools' runs. (Correctly-configured shared stores already
  set distinct namespaces, so they are unaffected.)

- ecce3ca: Add `StartRunMessage` interface and `dispatchStartRun`/`onStartRun` optional methods to the `Transport` interface (P4 — start-run over the protocol). A DB-less tenant worker publishes a `StartRunMessage` onto `<effectivePrefix>-start-run`; the control plane consumes it and turns it into a durable run.

  Wire the control-plane consumer end to end: `WorkflowEngine.start` accepts `opts.namespace` and stamps `namespace: opts?.namespace ?? this.namespace` on the created run, and the engine constructor registers `transport.onStartRun` (guarded by the transport capability) to turn each incoming `StartRunMessage` into `start(workflow, input, runId, { namespace: tenant, tags })` — so a start-run for `{ tenant: 't1', ... }` creates a run stamped `namespace: 't1'`.

- b7c63a5: `runRedisWorker` accepts a new `tenant` option, DISTINCT from `prefix` (the transport prefix is
  untouched — typically shared with the operator control plane). Only the worker GROUP it
  registers/heartbeats under is derived via `tenantGroup(group, tenant)`
  (`@dudousxd/nestjs-durable-core`): `undefined`, `''`, or `'default'` stays byte-identical to the
  bare `group` (production unchanged); any other tenant becomes `<group>@<tenant>`, so an
  operator's `listWorkerGroups()`/`resolveRemoteByConvention` can route that tenant's runs to this
  worker instance. `tenantGroup` is now also re-exported from `@dudousxd/nestjs-durable-core`'s
  package root (it was previously only an internal module).
- 1e9155a: Add `remoteByConvention` engine option: when enabled, an unregistered workflow is
  automatically routed to the live worker group of the same name — no `engine.remote()`
  registration boilerplate needed. The worker announcing its group IS the registration.
  Default `false`; existing behavior is unchanged. Requires a transport that implements
  `listWorkerGroups` (e.g. BullMQ).
- b4b8b73: Tenant run gateway: a store-less tenant worker can now read (getRunDetail/listRuns), control
  (cancel/retry/continue/retryWithInput), and live-stream its OWN runs over the shared transport, via a
  new `RunGateway` port. The control plane binds a store-backed gateway and answers tenant requests —
  scoped to the tenant's namespace — over a new run-request queue plus run-reply and per-tenant-event
  pub/sub channels; a tenant binds a `ProxyRunGateway` (given an app-supplied transport). No store and no
  HTTP on the tenant side; every request is namespace-scoped so a tenant can never read or act on another
  tenant's run. `EngineEvent` now carries an optional `namespace` (stamped on `run.*` lifecycle events)
  so the control plane can re-publish a run's events to its owning tenant.
- 45c7d75: Topology-agnostic dashboard: `DashboardService` run views/control/stream now route through the `RUN_GATEWAY` port, so a store-less tenant can mount the same `DurableDashboardModule` the operator uses (backed by `ProxyRunGateway`). `RunGateway.cancel` gains an optional `compensate` opts; `DurableWorkerModule` is now `global` so a globally-mounted dashboard resolves `RUN_GATEWAY` on a tenant. Operator-only operations (metrics, worker health, webhook delivery, live event read, update delivery) require the control plane and throw a clear error on a tenant.
- de58581: Uniform durable start for tenant apps. `engine.start(...)` is now identical across topologies: a
  tenant worker (no store) resolves the same `WorkflowEngine` token to a store-less `DurableStartClient`
  that transparently publishes a start-run message to the control plane instead of touching a DB.
  `searchAttributes` now ride the start-run path (`StartRunMessage` → `startRun` → the created run), so a
  tenant start carries the same queryable data a local start does. Store/driver-bound ops on a tenant
  worker (`cancel`/`deleteRun`/`resume`/`waitForRun`/`signal`/`signalWithStart`/`publishEvent`) throw a
  clear tenant error (the operator owns them). No app-facing `start_run` call is introduced.

## 0.45.0

### Minor Changes

- 69ed5b1: feat: namespace now partitions the transport, not just the store

  A durable `namespace` already isolated the STORE (a worker only recovers/resumes/times-out runs in its
  own namespace). It now ALSO partitions the BullMQ TRANSPORT: every queue/stream/key name is derived
  from the namespace, so multiple logical deployments can safely share ONE Redis — a developer running
  locally against a shared Redis no longer collides with (or steals tasks from) the deployed workers, and
  vice-versa.

  - `BullMQTransport` gains a `namespace` option. All names (`<prefix>-tasks-<group>`, `-results`,
    `-decisions`, `-step-events`, the `-worker-heartbeat:` key, and the `-control` / `-heartbeat` channels)
    become `<prefix>-<namespace>-...` for a non-default namespace. A namespace that is unset or `"default"`
    → names are BYTE-IDENTICAL to before (production unchanged).
  - The engine propagates its own `namespace` to the transport via a new optional `Transport.useNamespace`,
    so you set the namespace ONCE on the engine. An explicit namespace passed to the transport's
    constructor still takes precedence.
  - The Python `durable-worker` gains a matching `namespace` param with the identical derivation
    (`prefix-namespace` for non-default), so a Python worker joins the same namespaced queues. Published
    separately as `durable-worker` 0.17.0.

  Pair the existing store `namespace` with this to get full two-axis isolation on shared infra:
  namespace → store, namespace-derived prefix → transport.

## 0.44.1

### Patch Changes

- ae9a7f9: fix(core): close the dispatch/mark race in the remote workflow-turn decision path

  The multi-instance decision fix (0.44.0) recorded a remote turn's awaited `taskId` on the run
  _after_ calling `executor.dispatch`. In production the worker's reply round-trips the in-cluster
  broker faster than the engine's marker write commits to a remote store — most visibly for a cached
  re-drive replay that returns `completed` in under a millisecond — so the decision reached
  `completeRemoteDecision` before `awaitingDecisionTaskId` was set, failed the marker guard, and was
  dropped, leaving the run stuck `suspended` with the final decision already produced.

  The dispatch-and-suspend path is now SUSPEND-then-ENQUEUE: the engine generates the turn `taskId`,
  writes the awaited marker, and releases the run lease all BEFORE enqueuing the turn, so a decision —
  however fast — always both matches the marker and can acquire the lease. `WorkflowExecutor.dispatch`
  now takes the engine-supplied `taskId` and returns `void` (it only enqueues); `RemoteWorkflowExecutor`
  no longer generates ids. Adds a regression test that delivers the decision synchronously on dispatch.

## 0.44.0

### Minor Changes

- 3de762c: Fix: remote workflow-turn decisions are now applied durably and instance-agnostically, so a
  multi-instance deployment no longer hangs runs after a `gather_calls`/remote child completes.

  Previously `RemoteWorkflowExecutor` awaited each dispatched turn's decision via an in-memory,
  per-instance `pending` map. With multiple engine instances sharing the broker, the `decisions` queue
  is point-to-point: a decision was often consumed by an instance that did NOT dispatch the turn, which
  had no matching waiter → the decision was dropped → the run stayed `suspended` forever with all its
  steps `completed` (and recovery never re-drove suspended runs). Single-instance never hit it, so it
  surfaced only intermittently in multi-pod deployments.

  Now the engine dispatches the turn and SUSPENDS, recording `WorkflowRun.awaitingDecisionTaskId`. A new
  `completeRemoteDecision` (wired on every instance) applies the decision on whichever instance receives
  it — looked up by `decision.runId`, gated on the awaited `taskId` (stale/duplicate/foreign decisions
  ignored), durably — mirroring how remote step results already work. `RemoteWorkflowExecutor` is now a
  fire-and-forget dispatcher (no in-memory await). Liveness moved to recovery: a run awaiting a decision
  past its `remoteAdvanceSilenceMs` window is re-driven by the timer poller (heartbeat-rearmed), which
  also fixes stuck `suspended` runs never being recovered. The store adapters persist the new
  `awaitingDecisionTaskId` column (additive, nullable; mikro-orm/typeorm autoSchema add it on boot).

## 0.43.0

### Minor Changes

- 52a3e67: Unified worker / one group — a much smaller surface for the "workflow + its steps" model.

  - **`engine.remote(name, { group })`** — convenience form of `registerRemote`: it builds the broker
    `RemoteWorkflowExecutor` for you, so a remote (e.g. polyglot/Python) workflow is one line instead of
    hand-wiring an executor. `registerRemote` stays as the low-level escape hatch.
  - **Steps inherit the workflow's group.** A `ctx.call` / `gather_calls` with no explicit group now
    dispatches to the **workflow's own group** (explicit group still wins). This is what lets a workflow
    and its steps collapse onto ONE group / ONE worker — no more "two groups for one workflow". The two
    recon facts that make this cheap: workflow turns and step calls already share one queue
    (`<prefix>-tasks-<group>`, job-name discriminated), and the worker runtime already routes both.
  - **`@Step` decorator** (NestJS) — `@DurableStep` is renamed to `@Step` (kept as a deprecated alias),
    aligning the name with the Python `@worker.step`. `@Workflow` unchanged.
  - **Adaptive concurrency measures only steps.** With one worker carrying both turns and steps on a
    single pool (correct — turns suspend, they don't block), the adaptive controller's latency/throughput
    window now counts only step completions, so a fast workflow turn can't corrupt the gradient.
    `AdaptiveController.onSettle` gains a `kind: 'workflow' | 'step'` argument.

  The Python `durable-worker` client gains the matching unified `Worker` (one worker holds both
  `@worker.workflow` and `@worker.step` on one group; `WorkflowWorker` kept as a deprecated alias for the
  opt-in split). Released separately (0.16.0). See `docs/workers-when-to-use.md`.

## 0.42.0

### Minor Changes

- 4eace00: Observable + adaptive workers. Workers can now self-tune their concurrency and publish a live status
  snapshot on their heartbeat, surfaced per worker in Telescope and the embedded dashboard.

  - **Adaptive concurrency.** The `concurrency` option on every worker surface
    (`BullMQTransport`, `runRedisWorker`, the NestJS in-app worker, the multi-group worker module, and
    the Python `Worker`) now also accepts `'adaptive'` or `{ mode: 'adaptive', min, max, start,
ramCeilingPct, cpuCeilingPct, tickMs }`. A control loop tunes the BullMQ Worker concurrency by an
    AIMD latency-gradient (grows only when saturated, shrinks when latency inflates = queuing), with a
    cgroup-aware RAM ceiling as a hard brake and backpressure on error/stall. A plain number stays
    fixed (default 1) — unchanged. No new dependencies (RAM/CPU read from stdlib + cgroup files).
  - **Worker status on the heartbeat.** The worker-liveness heartbeat value goes from a bare timestamp
    to `{ ts, status }` JSON carrying a `WorkerStatus` (new core type): concurrency mode + live limit,
    in-flight, RSS%, CPU%, throughput/min, p95 latency, and the adaptive controller's last limit change
    (`grow`/`shrink`/`ram_ceiling`/`backpressure`/`cpu_ceiling`). Readers accept both the new JSON and
    the old bare-timestamp form, so a mixed-version fleet reports cleanly.
  - **Telescope + dashboard.** A new `durable.workerStatus` data provider and a "Workers" panel show one
    row per live worker (mode, limit, in-flight/limit saturation, queue depth, RAM%, CPU%, throughput,
    p95, last adjust). The embedded dashboard's worker chips expand to a per-worker breakdown. The
    existing group-level "Worker health" panel is unchanged.

  Note: `@dudousxd/nestjs-durable-transport-bullmq` now depends on `@dudousxd/durable-worker` (it reuses
  the shared adaptive controller). The Python `durable-worker` client gains the same `concurrency`
  knob and status payload (released separately via git tag).

  See `docs/workers-when-to-use.md`.

## 0.41.0

### Minor Changes

- 9ced893: Add parallel remote steps: `ctx.gather_calls([...])` (Python SDK) dispatches N remote steps in parallel within ONE run — each durably checkpointed and idempotent — tagged with a shared `parallelGroup` so they render as a flat parallel fan (no child runs).

  Engine support for the `call` command:

  - **Idempotency:** before persisting + dispatching a `call`, skip when a checkpoint for `(runId, seq)` already exists (pending or terminal). A `gather_calls` fan-out re-emits its still-pending calls on every partial resume, so this prevents a re-emitted call from being double-dispatched (mirrors the `startChild` guard). The result lands independently via `completeRemoteResult`, keyed by seq, so concurrent in-flight calls never clobber each other.
  - **parallelGroup:** the `call` command now carries an optional `parallelGroup`, threaded onto the remote step's checkpoint so the dashboard groups the fan vertically (parity with the gathered `recordStep` / `startChild` tags).

  The Python `durable-worker` SDK ships separately to PyPI (tag `durable-worker-v*`), so its version bump is not changeset-managed.

## 0.40.1

### Patch Changes

- 99e78fb: Remote `startChild` / `gather_children` child-await `signal:child:` checkpoints now carry the command's `parallelGroup`. The fan group is threaded `command → signal waiter → checkpoint`: the engine stamps each child waiter with the awaiting `startChild` command's group, and the resolving `signal:child:<id>` checkpoint (written when the child notifies the parent) inherits it. Each store adapter persists a nullable `parallel_group` column on the signal-waiter row so it round-trips `put → take`. As a result the dashboard renders a cross-SDK parallel child fan-out (e.g. a Python `ctx.gather_children`) stacked vertically as one parallel group instead of a misleading horizontal `start → s1 → … → sN → end` sequential chain. Additive and backward-compatible: existing waiter rows simply have a NULL group.

## 0.40.0

### Minor Changes

- 21d5594: Add `namespace` run partitioning. An engine configured with a `namespace` stamps it on every run it
  creates and only picks up / recovers / resumes-timers-for / times-out runs in that namespace. The
  StateStore list methods (`listPendingRuns`, `listIncompleteRuns`, `listDueTimers`) and `RunQuery`
  gain an optional namespace filter. Default `'default'` — byte-identical to a single-pool deployment.
  Implemented for the MikroORM store; Drizzle/TypeORM/Prisma parity is a follow-up (they ignore the
  filter until then). Read paths (dashboard, `getRun`) are intentionally not namespace-scoped.

## 0.39.0

### Minor Changes

- e6e2fb2: Remote child runs inherit their parent's remote group/executor. When a workflow registered via `registerRemote(...)` spawns a child (a `ctx.start_child` / `gather_children`-style fan-out) of a name the host never registered, the engine now resolves that unregistered child against its nearest registered REMOTE ancestor and drives it as a remote run on the same group, reusing the SAME executor instance — so spawning an unregistered child of a remote workflow no longer requires a redundant `registerRemote(childName, ...)` call just to declare routing. An explicit `registerRemote` for the child still takes precedence (inheritance only kicks in for an unregistered child), and a genuinely unregistered run with no remote ancestor still raises the existing skew-protection "not registered" error. Resolution is recomputed per resume (never memoized into the registry, so synthesized children never leak into `latest`/`knownGroups`/`sweepTimeouts`) and only runs for unregistered runs, so registered workflows are unaffected.
- 7f7faa2: Local workflows can opt into being served via a worker group (uniform dispatch, Phase 2). `register(name, version, fn, { group, executor })` now accepts an optional `group` + `executor`: when both are given, the engine DISPATCHES that workflow's turns to the group via `executor.advance` — the same path a cross-SDK (Python) `registerRemote` body takes — instead of running `fn` inline, while RETAINING `fn` so an in-app worker on that group can fetch it by name (`engine.workflowBody(name, version)`) and replay it. This makes "one app, both roles" possible: the same process owns the engine AND consumes its own group, with recovery, durable timers, singleton admission, cancel-cascade and dead-lettering staying engine concerns identical to a remote run (a group-served local registration carries `remote`, so Phase 1's child-inherits-group resolution and `knownGroups` already cover it). It is strictly opt-in and additive: omitting `group`/`executor` keeps the inline fast path with zero dispatch round-trips and no behavior change, and passing only one of the pair throws at registration. This is the first step toward routing every run through a group with no local/remote flag (Phase 3 wires the default group + in-app worker into the NestJS module and flips the default).

## 0.38.0

### Minor Changes

- a2be405: Add `ctx.upsertSearchAttributes(attrs)` — set a run's indexed `searchAttributes` from inside the workflow, without injecting the store.

  Previously, tagging the run you're executing meant injecting the raw state-store token into a `@Workflow` and calling `store.getRun(ctx.runId)` + `store.updateRun(ctx.runId, { searchAttributes })` — awkward, and it coupled the workflow to store access. Now:

  ```ts
  // before
  @Inject(STATE_STORE) private readonly store: StateStore;
  const run = await this.store.getRun(ctx.runId);
  await this.store.updateRun(ctx.runId, {
    searchAttributes: { ...(run?.searchAttributes ?? {}), key: value },
  });

  // after — no injection at all
  await ctx.upsertSearchAttributes({ key: value });
  ```

  Shallow-merges into the run's `searchAttributes` (keys you don't pass are kept). Durable + **exactly-once**: recorded at its position on the first run and skipped on replay (one write, not one per turn), nondeterminism-guarded like every other ctx primitive — it mirrors `ctx.transaction`'s record-once semantics. On the thin `@dudousxd/durable-worker` (no store) it throws `UnsupportedOnThinWorker` — run such a workflow in-process on the engine.

## 0.37.0

### Minor Changes

- c4b133f: Retention config now accepts `ms`-style duration strings (and no longer leaks raw millisecond magic numbers).

  `RetentionPolicy.maxAgeMs` → **`maxAge`** and `DurableRetentionOptions.sweepIntervalMs` → **`sweepInterval`**, each now `number | string`: a number is still milliseconds, a string is parsed by the library's existing `parseDuration` (the same parser behind `ctx.sleep` / `executionTimeout`), e.g. `'30d'`, `'2w'`, `'5m'`. Note `'m'` is **minutes** (the `ms` convention) — there is no month unit, so use `'30d'` / `'90d'` for a month / quarter. Unparseable strings throw at boot (fail fast).

  ```ts
  retention: {
    sweepInterval: '5m',
    policies: [
      { statuses: ['completed', 'cancelled'], maxAge: '30d', maxCount: 200 },
      { statuses: ['failed'], maxAge: '90d' },
    ],
  }
  ```

  This refines the retention API shipped in the previous minor (`maxAgeMs` / `sweepIntervalMs`); update those two field names if you adopted it.

## 0.36.0

### Minor Changes

- 00713f8: Add terminal-run retention pruning and the missing MikroORM store indexes, so the timer poller's per-tick scans stay cheap as run history grows.

  **Retention.** New `retention` option on `DurableModule.forRoot`, driven by a worker-only `RetentionPoller` on its own interval (default 60s, separate from the 1s timer poll). Configure one or more policies per (disjoint) terminal-status group, each bounded by `maxAgeMs` and/or `maxCount` — composed most-restrictively (a run is pruned if it violates either bound), ranked by `updatedAt`:

  ```ts
  retention: {
    sweepIntervalMs: 60_000,
    batchSize: 1_000,
    policies: [
      { statuses: ['completed', 'cancelled'], maxAgeMs: 14 * 24 * 3600_000, maxCount: 200 },
      { statuses: ['failed'], maxAgeMs: 90 * 24 * 3600_000 }, // keep failures longer
    ],
  }
  ```

  Backed by a new optional `StateStore.pruneTerminalRuns(policy, nowMs, limit)` capability (implemented by the MikroORM adapter; it cascades to child rows like `deleteRun` and self-drains in batches). Config is validated at boot: statuses must be terminal and disjoint, and each policy must set at least one bound. Core also exports `RetentionPolicy` and `TERMINAL_RUN_STATUSES`. Omitting `retention` keeps all history (unchanged default).

  **Indexes.** The MikroORM store now defines the indexes the Prisma adapter already had — `durable_workflow_runs (status, wakeAt)` and `(workflow, status)`, plus `durable_run_attributes (key, numValue)` / `(key, strValue)` — so the poller's status/timer scans and the search-attribute EXISTS join are index-backed instead of full scans on an ever-growing table. `ensureMikroOrmDurableSchema` now also applies standalone `create index ... on durable_*` statements (the Postgres/SQLite index form), which were previously filtered out.

## 0.35.0

### Minor Changes

- c1aaacd: Add a transient `cancelling` run status so a compensating cancel is visible (and durable) instead of looking like a still-`running` run.

  **core:** `RunStatus` gains a non-terminal `'cancelling'`. `cancel(runId, { compensate: true })` now persists `cancelling` immediately (and returns it) while the background saga undo runs, then flips to `cancelled` — previously the run stayed `running`/`suspended` with no outward signal that a cancel was in flight. A repeat compensating cancel is idempotent. The status is treated as in-flight everywhere it must be: the singleton admission gate counts it, and recovery re-drives it — so a crash mid-compensation re-derives the cancel intent from the persisted status and finishes the cancel (a compensating cancel is now crash-durable). A non-compensating `cancel()` is unchanged (straight to `cancelled`). For a remote/polyglot workflow (no TS-side compensations) a `cancelling` run finalizes deterministically to `cancelled`.

  **stores (mikro-orm / typeorm / prisma / drizzle):** `listIncompleteRuns()` now also returns `cancelling` runs so recovery re-drives a compensation interrupted by a crash. Columns are free strings — no migration.

  **dashboard / telescope:** render `cancelling` with a distinct in-progress amber (it pulses like a live run; distinct from the grey terminal `cancelled`), add it to the status filter and the state-breakdown chart.

  **codegen:** generated run-status union types include `'cancelling'`.

### Patch Changes

- a9ad704: Fix remote workflow resurrection when cancelled mid-turn. In `runRemoteExecution`, a `continue`/`suspended` decision from the executor could overwrite a `cancelled` status already written by a parent cancel cascade, causing recovery to re-drive the run forever. The fix re-reads the run from the store before calling `settleRun` and bails if the run is already cancelled/terminal — identical to the guard already present in `completeRemoteResult` for remote step results.

## 0.34.0

### Minor Changes

- 31b1389: Track A liveness-rearm: a per-run heartbeat that lets a remote workflow `advance` self-heal a dead worker without re-driving a live (slow) one.

  - **core:** new opt-in `WorkflowEngineDeps.remoteAdvanceSilenceMs`. When set, the engine wraps the remote workflow `advance` in a heartbeat-rearmed deadline keyed by `runId`: each run-scoped `Heartbeat` (a beat with no `stepId`) rearms the window, and only a genuinely-silent worker trips `RemoteWorkflowTimeout` → lease released → recovery re-drives. This closes the duplicate-side-effect hazard of a fixed `RemoteWorkflowExecutor` `timeoutMs` (which can fire mid-step on a still-working worker). Default unset = prior unbounded await — no behavior change. `Heartbeat.stepId` is now optional to carry run-scoped beats. Internally, the per-step liveness helper was generalized into a single `awaitWithLivenessDeadline` reused by both the step and workflow paths.
  - **durable-worker:** the Node workflow worker now emits a run-scoped heartbeat on the shared `<prefix>-heartbeat` channel while replaying a turn (immediate + every 5s, cleared on settle), so an engine configured with `remoteAdvanceSilenceMs` keeps a slow-but-alive worker alive instead of re-driving it.

## 0.33.0

### Minor Changes

- 256b8c3: Add `ctx.all(workflow, inputs, { mode })` — run N child workflows in parallel and wait for all results (parity with the Python `durable-worker` `gather_children`). `mode: 'waitAll'` (default) aggregates child failures into a `GatherError`; `mode: 'failFast'` rejects on the first failed child. Results are returned in input order.

  Also persist a `parallelGroup` tag on step checkpoints: a worker's `ctx.gather` / `ctx.all` tags every step/child in a parallel fan with the same group, and the engine now carries it from the `recordStep` / `startChild` command onto the checkpoint so the dashboard can render the fan as one group. Additive and optional — ordinary sequential steps are untagged and unaffected.

- 90ba165: A timed-out remote workflow `advance` now **re-drives via recovery instead of marking the run `failed`** (opt-in, default-off). When a `RemoteWorkflowExecutor` is configured with `timeoutMs` and a workflow decision is dropped (a BullMQ stall/redelivery or an engine-instance restart spanning the in-memory `taskId` waiter map), the advance rejects with `RemoteWorkflowTimeout`; the engine releases the run's lease and leaves it recoverable rather than failing it, so `recoverIncomplete` re-drives a deterministic replay that settles the run and notifies its parent. A genuine executor error still fails the run, unchanged.

  Default behavior is unchanged: with no `timeoutMs` set, the advance awaits as before. **Hazard:** a timeout firing while a worker is legitimately mid-step (not yet checkpointed) would re-drive and re-run that step → duplicate side effects, so a configured `timeoutMs` must be set generously (longer than the longest legitimate turn). A liveness/heartbeat-rearmed deadline (so only a genuinely-dead worker re-drives) is the documented follow-up.

### Patch Changes

- 054059c: Add regression tests for the `listRuns({ workflow })` filter on the run-query API.

  The store-level run-query path already supports filtering runs by their registered workflow name via `RunQuery.workflow` — it is implemented across every store adapter (in-memory, MikroORM, Prisma, TypeORM, Drizzle) and surfaced through the dashboard `GET /runs?workflow=` endpoint and `WorkflowEngine.listRuns`. This adds the previously-missing unit coverage proving the in-memory store returns only runs of the named workflow, that the filter composes with `status` (both predicates must hold), and that an unmatched name yields an empty list. No public API or behavior change.

## 0.32.1

### Patch Changes

- 1d76da7: Migrate all internal consumers (engine factory, registrars, timer poller, dashboard service, telescope data providers) to the canonical capability tokens, and flip the dual-bind so the canonical token (`@dudousxd/nestjs-durable:state-store`/`:transport`/`:options`) is the real provider while the legacy `nestjs-durable:*` tokens become `useExisting` back-compat aliases. The legacy tokens are now `@deprecated` but still resolve to the same instances — fully non-breaking.

## 0.32.0

### Minor Changes

- def217f: Add canonical, cross-lib-discoverable aliases for the durable DI tokens — `STATE_STORE_CANONICAL`, `TRANSPORT_CANONICAL`, `DURABLE_OPTIONS_CANONICAL` (`@dudousxd/nestjs-durable:state-store` / `:transport` / `:options`, identical to `capability('durable', …)`). `DurableModule` dual-binds them as `useExisting` aliases of the existing tokens, so an external library can resolve durable's store/transport/options by the canonical capability name without importing durable internals. Fully additive and non-breaking: the legacy `nestjs-durable:*` tokens are unchanged and keep working.

## 0.31.0

### Minor Changes

- a9b0b2e: Pluggable admission backend + Redis-backed global flow control.

  The remote-step flow-control gate (`ctx.call(step, input, { queue })`) is now driven by a pluggable
  `AdmissionBackend` instead of an in-process-only controller:

  - **core** — new `AdmissionBackend` interface; the default `InMemoryAdmissionBackend` preserves the
    existing per-instance behaviour. Inject a custom backend via `new WorkflowEngine({ admission })`.
    The admit/release path is async, and an optional `onFreed` capability lets a freed slot wake this
    instance's blocked runs early instead of waiting for their retry tick.
  - **@dudousxd/nestjs-durable-admission-redis** (new) — `RedisAdmissionBackend` makes `concurrency`,
    `rateLimit`, priority **and** `fairness: 'key'` ordering GLOBAL across engine replicas, enforced by
    one atomic Lua script:

    - **Concurrency** via slot→instance ownership: a slot is reclaimed only when its owner's liveness
      heartbeat lapses, so a live pod holds it for the full step duration (no time-lease false purge)
      while a crashed pod's slots free within `instanceTtlMs`.
    - **Rate limit** via a fixed-window counter.
    - **Ordering** by priority desc → fairness round-robin by `key` → arrival order, with abandoned
      waiters pruned so a cancelled run can't deadlock the rest as a phantom best-waiter.

    The arrival tiebreak direction is configurable per queue via `QueueConfig.order: 'fifo' | 'lifo'`
    (default `fifo`) — `lifo` admits the most recent arrival first (a stack). Honored by both the
    in-process and Redis backends; orthogonal to priority and fairness.

    - **Early wake** by publishing a freed-slot signal on `release` that the engine subscribes to.

  - **nestjs** — `DurableModule.forRoot({ admission })` forwards the backend to the engine.

- f273457: Dispatch priority now reaches the broker, end-to-end.

  - `ctx.call(step, input, { priority })` and `ctx.child(workflow, input, { priority })` carry their
    priority onto the dispatched `RemoteTask` / `WorkflowTask`. The third arg of `ctx.child` /
    `ctx.startChild` accepts `{ childId?, priority? }` (a bare string is still shorthand for `childId`).
  - The BullMQ transport forwards that priority to the job's `priority` option, translating the
    engine's "higher = more urgent" scale onto BullMQ's inverse "lower = more urgent" so one convention
    holds end-to-end. Jobs without a priority keep the FIFO default path.
  - `WorkflowRun.priority` is persisted by every store adapter (MikroORM, Drizzle, TypeORM, Prisma) so
    the priority survives the store round-trip that precedes each remote-workflow advance. Additive,
    nullable column — auto-schema/self-heal adds it to existing tables.

## 0.30.0

### Minor Changes

- 39812a2: Add `deleteRun` to hard-delete a run and its rows.

  New `StateStore.deleteRun(runId)` removes a run plus its checkpoints, signal waiters, and normalized search-attribute rows — implemented in the in-memory store and all four ORM adapters (mikro-orm, typeorm, prisma, drizzle), forwarded by `CodecStateStore`, and covered by the shared store conformance contract. `WorkflowEngine.deleteRun(runId)` builds on it to hard-delete a run and cascade depth-first to its whole subtree (via `getRunChildren`), returning the number of runs removed.

  Unlike `cancel` (which marks a run `cancelled` but keeps it as history), `deleteRun` REMOVES the run — it no longer appears in `getRun`/`listRuns`. Intended for purging a finished run whose data is being deleted; prefer `cancel` first for a live run.

## 0.29.1

### Patch Changes

- 6f4e59e: Fix: map every patchable field in the Prisma and Drizzle `updateRun` implementations (previously a subset of fields could be silently dropped on partial updates).

  Internal engine refactors (behavior-preserving): extract `SingletonGate` to concentrate the singleton feature, funnel run settle/suspend transitions through a single `settleRun()`, and extract a `stepCheckpoint()` factory deduping 8 hand-built literals.

## 0.29.0

### Minor Changes

- a458182: Remote (polyglot) workflows now cancel at op boundaries. `WorkflowDecision.status` gains a `cancelled` variant: when a worker bails at an op boundary because the run was cancelled mid-turn, the engine persists the steps that ran this turn and leaves the run `cancelled` — instead of clobbering it to `failed` or resurrecting it to `suspended` (which a normal turn result would do).

  Pairs with `durable-worker` (Python SDK) 0.10.0, which threads `is_cancelled` through `WorkflowContext` → each `StepContext` and auto-raises `Cancelled` at every `ctx` op boundary. A Python workflow now cancels between steps with no `if ctx.cancelled` checks in user code (mid-step interruption stays cooperative via `current_step().cancelled`). Deploy the core update together with the SDK bump: an older engine would treat a `cancelled` decision as `continue` and resurrect the run.

## 0.28.2

### Patch Changes

- 15ef219: Define the DI tokens (`STATE_STORE`, `TRANSPORT`, `DURABLE_OPTIONS`) with `Symbol.for(...)` (global
  symbol registry) instead of plain `Symbol(...)`.

  A process can hold more than one physical copy of `core` at runtime — pnpm peer-dependency
  multiplexing installs a separate virtual copy per distinct peer set, and the dual ESM/CJS build can
  be evaluated once as `import` (`index.js`) and once as `require` (`index.cjs`). Plain `Symbol()`
  mints a distinct token per copy, so `DurableModule` (which provides the tokens) and an injector in
  another package — `DashboardService` in `@dudousxd/nestjs-durable-dashboard`, or a store adapter —
  could resolve different symbol instances. Nest then can't satisfy the dependency and boot fails with
  `Nest can't resolve dependencies of the DashboardService (?, WorkflowEngine) ... Symbol(nestjs-durable:STATE_STORE) ... is available in the DurableApiModule module`.
  A registered symbol collapses every copy to one identity, mirroring the existing `CONTEXT_ACCESSOR`
  token. No API change.

## 0.28.1

### Patch Changes

- b7267da: perf: `getEvent` and `getRunChildren` use targeted store queries instead of fetching and JS-filtering every checkpoint for a run. Adds two **optional** `StateStore` methods (`getLatestCheckpointByName`, `listCheckpointsByNamePrefix`) implemented by all first-party adapters; the engine falls back to the previous `listCheckpoints` scan when a custom store omits them, so this is non-breaking. Cuts per-call rows fetched from O(N) to O(1)/O(k).

## 0.28.0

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

## 0.27.1

### Patch Changes

- a7a81c6: perf: O(N) replay and single-query TypeORM writes — batch-load checkpoints once per execution into a seq→checkpoint map (serving the completed replay prefix from memory with a store fallback for positions written after the snapshot), replacing the O(N²) per-resume `getCheckpoint` round-trips. TypeORM `updateRun` is now a single `UPDATE` and `saveCheckpoint` an `upsert`.

## 0.27.0

### Minor Changes

- 00d5dcf: Re-hydrate the originating context around a LOCAL step body (consume side). The engine gains an optional `rehydrate` hook (`<T>(carrier, fn) => T`) that wraps the in-process local step-handler invocation, passing the run's `context` carrier; the default is a passthrough, so behavior is byte-identical when unset. `DurableModule` wires it automatically when `@dudousxd/nestjs-context` is installed (an accessor is bound): it resolves nestjs-context's module-level `Context` singleton via a guarded dynamic import at module init and runs each local step inside `Context.deserialize(carrier, fn)`, so `Context.userRef()/tenantId()/traceId()` work ambiently inside a `@DurableStep` handler without the consumer wrapping anything. No handler signature change (the context is ambient via AsyncLocalStorage); `@dudousxd/nestjs-context` stays an optional peer (no hard/static import), and re-hydration is best-effort — an empty/undefined carrier just runs the handler normally.

## 0.26.0

### Minor Changes

- e00d037: Optional opaque context carrier dispatched alongside `traceparent`: `WorkflowEngine`/`DurableModule` gain a `context?: () => Record<string, unknown>` option, injected into `RemoteTask` at all dispatch sites and surfaced in the Python SDK (`StepContext.context` / `current_context()`).

## 0.25.1

### Patch Changes

- 26bab70: Keep an awaited child workflow attached to its parent after it finishes, and stop a child node-click from navigating away.

  - **core:** `getRunChildren` now discovers an awaited `ctx.child` from the persisted `signal:child:<id>` checkpoint, not only the live `child:<id>` signal waiter. The waiter is consumed the instant the child settles, so a completed parent (or completed child) used to drop out of the parent→children tree — making an inline child view vanish the moment its work finished. The checkpoint persists across completion, so the edge is now stable for finished runs too.
  - **dashboard:** clicking a child-workflow node (graph) or row (spans) now opens its step detail like any other step, instead of immediately navigating to the child run. Navigating is the dedicated `child ↗` badge's job — so you can inspect a child step (and inline-expand it) without leaving the run.

## 0.25.0

### Minor Changes

- 882dddd: Show an awaited child workflow LIVE in its parent's timeline. `ctx.child` registered the child's signal waiter and suspended but saved no checkpoint, so the parent showed nothing (and no expandable child node) until the child finished. It now writes a `running` placeholder at the child's seq (the same `signal:child:<id>` name the completion overwrites), so the dashboard renders the child node — and can inline-expand it — while it runs. The placeholder is `running` (ignored by replay history, so determinism is untouched) and is overwritten as `completed`/`failed` when the child settles.

## 0.24.0

### Minor Changes

- 4a9de4a: Live per-step observability for remote (polyglot) workflows. A Python `@workflow` runs its `ctx.step`s inline over a single turn that can last minutes, so previously the engine learned of the steps only when the turn ended — the dashboard showed "no steps yet" the whole run, and when they finally landed they had a 0ms duration and no sub-process trail.

  The worker now streams each local step's lifecycle as it happens, over a dedicated point-to-point `<prefix>-step-events` queue (a single engine instance consumes each event and checkpoints it once — no cross-pod duplicate writes):

  - **core**: `WorkflowStepEvent` + `Transport.dispatchStepEvent`/`onStepEvent`; the engine persists a `running` checkpoint when a step's body begins and resolves it to `completed`/`failed` with the step's real wall-clock window and its sub-process/log `events`. The turn's final `recordStep` command now also carries `startedAt`/`finishedAt`/`events` and `applyCommands` honors them, so the idempotent turn-end persist matches the live one (real duration, not 0ms).
  - **transport-bullmq**: implements `dispatchStepEvent`/`onStepEvent` over the `<prefix>-step-events` queue.

  Result: each handler step appears `running` the moment it starts, then `completed`/`failed` with a true duration and its p-processes shown under it — live, not all at once at the end.

## 0.23.0

### Minor Changes

- 00c4f5f: Worker-health observability: surface per-group queue backlog vs. live workers, so "a worker is alive but consuming nothing" stops being silent.

  - **transport-bullmq**: a worker stamps a TTL'd liveness heartbeat (`<prefix>-worker-heartbeat:<group>:<instance>`, refreshed every 10s / 35s TTL) while it's consuming — the key expiring is the signal it died or stalled. Mirrors the Python SDK's heartbeat key, so a mixed-language group reports all its workers together. Adds `groupHealth(group)` (queue depth via `getJobCounts` + live workers via a non-blocking `SCAN`) and `listWorkerGroups()` (discovers groups from the heartbeat keyspace).
  - **core**: `WorkerHeartbeat`/`GroupHealth` types + an optional `Transport.groupHealth`/`listWorkerGroups`. `WorkflowEngine.workerHealth()` aggregates health across the engine's registered groups (so a registered group with backlog and ZERO workers still reports — the alert case) UNION the groups discovered from live heartbeats (so a local-step group surfaces once its workers beat).
  - **dashboard**: a `/workers` API endpoint + a header "Workers" panel — one chip per group showing live-worker count and backlog, turning red on `depth > 0 && liveWorkers === 0`. The Prometheus `/metrics` scrape also emits `durable_group_queue_depth` and `durable_group_live_workers` gauges, so the same signal can drive an alert rule.

## 0.22.1

### Patch Changes

- 74bd7f2: Record local steps that ran on the same turn a remote (polyglot) workflow terminates. The engine only applied a decision's `recordStep` commands on the `continue`/suspend branch — so a workflow that runs straight to completion (or failure) in a single turn, every step inline and never suspending (e.g. a Python `@workflow` whose body is a sequence of `ctx.step` calls), had all its step checkpoints silently dropped. The run showed `completed` with output but **zero recorded steps**, and a parent that awaited it via `ctx.child` then had nothing to expand inline. The `completed` and `failed` branches now apply the final turn's commands before marking the run terminal, so single-turn workflows persist their steps (including the failed one).

## 0.22.0

### Minor Changes

- 8b307f8: feat(step-logger): ergonomic `log.subProcess(name, body)` for auto-timed sub-processes

  The TS `StepLogger` now has the twin of the Python SDK's `sub_process`: wrap a phase in
  `await log.subProcess('export-file', () => upload())` and it records a terminal `ok` with the
  measured `durationMs` on success — or `failed` (with the error message) on throw, then re-throws. The
  handle exposes `sp.phase(label)` and `sp.skip(reason)`, and logs emitted inside the body are tagged
  to the sub-process so the dashboard groups them under it. Returns whatever the body returns. Replaces
  the manual `Date.now()` + `log.sub(name, 'ok', …, { durationMs })` pattern.

## 0.21.0

### Minor Changes

- 7f7598b: feat(engine): execute remote workflow `waitSignal` and `startChild` commands

  The coordinator-driven (polyglot) engine now drives the last two workflow commands a remote worker
  can emit. `ctx.wait_signal(name)` registers a signal waiter (resolved by `engine.signal(name, …)`,
  with a buffered-before-wait signal re-driven safely after the turn suspends), and
  `ctx.start_child(workflow, input)` starts a child run under a deterministic id and awaits it via the
  existing parent-notify rendezvous — a failed child surfaces as a catchable `StepFailed` in the
  parent's replay. Previously both threw "not supported yet". `call` / `recordStep` / `sleep` are
  unchanged.

## 0.20.0

### Minor Changes

- dcc97fd: Make in-flight local steps visible. A local `ctx.step` now announces its body has started — emitting a `step.started` lifecycle event and (by default) persisting a `running` checkpoint — so a long-running step shows up in the dashboard the moment it begins, not only once it completes. Previously a local step was checkpointed only on completion, so an in-progress step was invisible.

  - New checkpoint status `'running'` for a local step whose body is executing in-process. It's a placeholder overwritten by `completed`/`failed`, and never short-circuits replay (only `completed` does), so a crash mid-body simply re-runs the step.
  - New engine option `trackStepStart` (default `true`). The `step.started` event always fires (the live SSE view sees the start regardless); the flag gates only the extra `running` checkpoint write. Set it to `false` on hot paths with many short local steps to halve their checkpoint writes — at the cost of reload-survivable in-flight visibility.

- 63b0d09: Extensible sub-process model: `StepEvent` gains optional `subId` (run identity), `group`, and `phase`
  fields, and `StepLogger` gains `subEvent()` for emitting per-sub-process phase transitions and a
  terminal outcome. The dashboard renders each sub-process as an expandable lifecycle row (phases,
  duration, status, error, owned logs) grouped by run identity. The existing `sub(name, status)` is
  unchanged.

## 0.19.0

### Minor Changes

- ed4a429: Add the polyglot-workflow protocol types: `WorkflowTask`, `HistoryEvent`, `WorkflowCommand`,
  `WorkflowDecision`, and the `WorkflowExecutor` interface. These define the coordinator-driven contract
  by which a workflow authored in another SDK (e.g. the Python `durable-worker`) is advanced by the
  engine one turn at a time — the engine stays the sole owner of the durable state and applies the
  decisions a remote worker's replay produces. Types only in this release (no behaviour change); the
  engine-side remote executor lands next. See docs/plans/2026-06-15-polyglot-workflows-protocol.md.
- 38f1cc6: Drive remote (cross-SDK) workflows: `engine.registerRemote(name, version, { group, executor })`. The
  engine advances such a run by handing its history to the `WorkflowExecutor` (which dispatches a
  `WorkflowTask` to a worker — e.g. the Python `durable-worker`) and applying the returned
  `WorkflowDecision`: it persists recorded local steps, dispatches `call` commands as remote steps, and
  schedules `sleep` timers, then settles or suspends the run. Everything around it — lease, recovery,
  timers, the resume on a step result — is the same machinery as an in-process workflow, so the worker
  never touches the store. `waitSignal`/`startChild` commands are a follow-up (they fail loudly for now).
- 419facb: Carry remote workflows over the transport: `Transport.dispatchWorkflowTask` / `onDecision` (optional),
  implemented by `BullMQTransport` (dispatch a WorkflowTask on `<prefix>-tasks-<group>`, consume decisions
  on `<prefix>-decisions` — the queues the Python `durable-worker`'s `run_redis_workflow_worker` serves).
  New `RemoteWorkflowExecutor` implements `WorkflowExecutor` over a transport (correlates each turn's
  decision by `taskId`), so `engine.registerRemote(name, version, { group, executor })` drives a workflow
  authored in another SDK over Redis/BullMQ. Verified end-to-end live: a Python `WorkflowWorker` replays
  and the TS engine drives it across real Redis.

## 0.18.0

### Minor Changes

- 56eea68: Close the transport on graceful shutdown, not just drain the engine.

  `WorkflowRegistrar.onApplicationShutdown` drained in-flight runs but left the transport open, so a
  deploy left the broker workers consuming and connections to time out. It now closes the transport(s)
  _after_ the drain (so in-flight runs can still dispatch/await their remote steps while draining). Adds
  an optional `close?()` to the `Transport` interface — a no-op for in-process transports; the BullMQ
  transport already implemented it. Remember this only fires if the app calls `app.enableShutdownHooks()`.

## 0.17.1

### Patch Changes

- 2183174: Internal: extract the durable-entity and event-accumulator subsystems out of the engine.

  Carves the `__entity` runner (now `Entities`) and the `__evt_debounce`/`__evt_batch` accumulators (now `EventAccumulators`) into their own modules, leaving the engine methods as thin delegations. Adds a canonical `engine.getRunChildren(runId)` and uses it for both the cancel cascade and the dashboard run-tree, replacing the child-discovery logic that was copy-pasted across the two. Behavior-preserving — no public API change.

## 0.17.0

### Minor Changes

- e149ec6: Live step progress + per-sub-process log grouping, and a dashboard layout fix.

  - **`step.progress` events**: a running step's log lines / sub-process outcomes are now emitted as
    `step.progress` engine events as they happen (not only batched onto `step.completed`). They ride
    the control plane like any lifecycle event, so the dashboard tails a long step line-by-line. The
    dashboard merges each one into the cached run instead of refetching (no store round-trip per line —
    and the store only has the events at completion anyway). `EngineEvent` gains an optional `event`.
  - **`StepEvent.process`**: a log line emitted inside a sub-process can carry that sub-process's name,
    so the step detail panel groups a fan-out step's trail per sub-process instead of one flat list.
  - **Dashboard layout**: the run-detail spans panel no longer collapses the WorkflowGraph to 0px. Its
    height now lives in the grid track (`1fr clamp(...)`); as an `auto` row it sized to the (tall) span
    content's min-content and stole the whole grid.

  The Python worker client (`durable-worker`) gains the matching `StepContext.process(name)`, an
  `on_event` sink on `process_task`/`aprocess_task`, and live `step.progress` publishing from the Redis
  runner — released separately on its own version.

- a0adc71: Dashboard polish: fix-and-replay, run tree, more metrics.

  - **Fix-and-replay**: `engine.retryWithInput(runId, input)` re-runs a dead/failed run with a corrected input as a fresh linked run (the original stays inspectable). The dashboard run detail gets a **"Fix & replay"** button (edit the input JSON, re-run) for dead/failed runs.
  - **Run tree**: the run detail now lists the run's **children** (`ctx.child` / `ctx.startChild`), clickable to navigate the parent→children tree.
  - **Metrics**: `/metrics` adds a `durable_running_runs` gauge (alongside the `durable_pending_runs` backlog + `durable_dead_runs` DLQ-size gauges).

## 0.16.0

### Minor Changes

- dc5e0f6: Exactly-once transactional steps — `ctx.transaction(name, (tx) => ...)`.

  Runs your DB work and the step's checkpoint in **one** store transaction, so the business write and the "done" marker commit atomically — a crash can never leave the write done-but-not-checkpointed (which a plain `ctx.step` re-runs on recovery). `tx` is the store-native transaction handle (a TypeORM/MikroORM `EntityManager`, a Prisma tx client, or a Drizzle tx); do your writes on it. Needs a SQL store (all bundled SQL adapters implement the new optional `StateStore.transaction`); errors on a store without it. This is the DBOS-style exactly-once guarantee for same-database work.

- 64bfcbe: Durable keyed **entities** (virtual objects) — a per-key actor whose handlers run **serialized over durable state**, exactly once. Generalizes singleton; ideal for counters, carts, rate-limiters, aggregators.

  - **Core**: `engine.registerEntity(name, { initialState, handlers })`; `engine.signalEntity(name, key, op, arg)` (fire) / `engine.getEntityState(name, key)` (read); from a workflow, `ctx.callEntity(name, key, op, arg)` (call + await result) and `ctx.signalEntity(...)`. Each key is one long-lived run processing ops in order.
  - **NestJS**: `@Entity({ name })` on an `@Injectable()` class with `@On(op)` methods over its fields (state); `EntityService.signal/getState`. A fresh instance per key is the initial state; methods are re-attached after replay.

  (Per-key history compaction via continueAsNew for very-hot keys is a follow-up.)

- 8ba981d: Signal-with-start (durable entities), cancel→child propagation, and low-latency dispatch.

  - **Reliable signals + `signalWithStart`**: a signal sent with no waiter is now **buffered** (FIFO per token) and delivered to the next `waitForSignal` — signals are never lost to timing. `engine.signalWithStart(workflow, input, runId, { token, payload })` / `workflowService.signalWithStart(...)` ensures a run exists then delivers a signal, race-free — the canonical **durable-entity / accumulator** pattern (one long-lived run per key fed events by many calls). New `StateStore.bufferSignal` / `takeBufferedSignal` (custom stores must add them; all bundled adapters do).
  - **Cancellation cascades to children**: `engine.cancel(parent)` now cancels the runs it started via `ctx.child` / `ctx.startChild` (recursively), and no longer clobbers an already-finished run.
  - **Low-latency cross-pod dispatch**: a run enqueued on one instance (e.g. an API pod) nudges worker instances over the control plane (`engine.onEnqueued`) to pick it up at once instead of on the next poll. The dashboard `/metrics` adds `durable_pending_runs` (dispatch backlog) + `durable_dead_runs` (DLQ size) gauges.

- fb9746a: Event **debounce** and **batch** for `onEvent` triggers — coalesce a burst of events into fewer runs (Inngest-style).

  - `@Workflow({ onEvent: ['x'], debounce: '30s' })` — start one run with the LAST payload once events have been quiet for the window (resets on each event).
  - `@Workflow({ onEvent: ['x'], batch: { maxSize: 100, within: '10s' } })` — start one run with all payloads (`{ events: [...] }`) once `maxSize` is reached or `within` elapses from the first event.
  - Engine: `register(..., { eventBatch })`. Built on the new signal buffering + `signalWithStart` + `continueAsNew` — a per-target accumulator coalesces and then starts the target.

  (Queue priority from the same roadmap item is deferred: the poll-based flow-control queue model makes strict priority awkward, and soft priority adds little.)

## 0.15.0

### Minor Changes

- 36eb9d7: Crash recovery now **re-enqueues** orphaned runs instead of resuming them inline. Previously `recoverIncomplete()` (run on worker boot and every poll tick) resumed each crashed run synchronously — so a worker booting while a run had a long inline `ctx.step` (e.g. a big export rebuilt from scratch) would block on that step and never become ready (a deploy could time out). Now recovery counts the attempt (still dead-letters a poison pill past `maxRecoveryAttempts`), then sets the run `pending` and dispatches it — a worker re-runs it asynchronously, replaying its checkpoints. Boot and poll ticks return immediately. `recoverIncomplete()` now returns the runs as `{ status: 'pending' }`.

## 0.14.0

### Minor Changes

- c99508d: Self-healing recovery + non-blocking dashboard actions.

  - **Lease renewal**: while a run executes, the engine renews its recovery lease (every `leaseMs/2`), so a live worker keeps a long run while a **crashed** worker's lease still expires. `execute` now holds the lease for the whole run on every entry path (sweep, signal, remote result, dashboard), so a run is never double-executed. New `StateStore.renewRunLock(runId, owner, leaseUntilMs)` — **custom stores must add it**.
  - **Periodic orphan recovery**: the NestJS `TimerPoller` now calls `engine.recoverIncomplete()` each tick, so a run orphaned by a crashed worker self-heals within ~`leaseMs` instead of only on the next boot.
  - **Non-blocking control actions** (fixes the `/durable` retry/cancel request hanging): `retry` now re-enqueues via the new `engine.requeue(runId)` (sets `pending` + dispatches) and `cancel({ compensate })` runs the undo in the background — neither replays the workflow inline in the HTTP request anymore. A worker does the work.

## 0.13.0

### Minor Changes

- a5fd901: **Breaking (0.x minor): `start` now dispatches to a worker instead of running the workflow inline.**

  Previously `engine.start` / `WorkflowService.start` executed the workflow body inline and returned the terminal `RunResult`. Now `start` only **enqueues**: it creates the run as a new `'pending'` status, hands it to a `RunDispatcher`, and returns `{ runId, status: 'pending' }` immediately — the body runs on a worker, so the caller (e.g. an HTTP handler) never blocks on workflow logic.

  **Migration**

  - To await the outcome, use the new `engine.waitForRun(runId)` / `workflowService.waitForRun(runId)` — resolves once the run settles (terminal or suspended). `const { runId } = await start(...); const result = await waitForRun(runId)`.
  - **Default behavior is unchanged for single-process apps**: the default in-process dispatcher executes the run on the same instance (asynchronously), so runs still execute with no extra setup.
  - **Offload to workers**: pass a no-op `runDispatcher` on API/dashboard instances (or set NestJS `worker: false`) so they enqueue-only; worker instances poll `engine.runPending()` (the NestJS `TimerPoller` now does this each tick) to pick up `pending` runs. A broker-backed dispatcher can enqueue to a queue whose workers call `engine.runOne(runId)`.

  New: `RunStatus` gains `'pending'`; engine gains `runOne`, `runPending`, `waitForRun`; `WorkflowEngineDeps.runDispatcher`. The testing harness gains `createTestEngine().run(...)` (start + wait) and the dashboard shows the `pending` state. `StateStore` gains `listPendingRuns(limit)` (oldest-first / FIFO) — **custom store implementations must add it** (all bundled adapters do).

- a5fd901: Event-triggered workflows: a workflow can now **start** on a published event, not just wait for one.

  - **Core**: `engine.register(name, version, fn, { onEvent: ['user.registered'] })` — `publishEvent(name, payload, { id })` now starts a fresh run of every subscribed workflow (payload becomes the input) in addition to resuming `waitForEvent` waiters. Idempotent by `evt:<id>:<workflow>`; the return count includes both resumed and started runs.
  - **NestJS**: `@Workflow({ onEvent: [...] })` **or** a dedicated `@OnEvent('a', 'b')` class decorator (listen to several events; both forms merge). `workflowService.publishEvent(name, payload, { id })` gained the dedup id.

- a5fd901: Input validation at workflow start. The engine now rejects a bad payload **before any run is created**, so invalid input never produces a dead/failed run.

  - **Core** (validator-agnostic): `engine.register(name, version, fn, { validateInput })` — a `(input) => void | Promise<void>` that throws to reject.
  - **NestJS** (class-validator, the controller default): `@Workflow({ inputSchema: CheckoutInput })` validates with the same `plainToInstance` + `validate` NestJS runs in controllers. `class-validator` + `class-transformer` are lazy-required optional peers. For zod/yup/etc. pass `@Workflow({ validateInput })` instead (it wins over `inputSchema`).

- a5fd901: Typed search attributes — query runs by structured data, not just exact-match tag labels.

  - **Start**: `start(wf, input, id, { searchAttributes: { amount: 200, tier: 'pro' } })` stamps typed, queryable data on a run.
  - **Query**: `RunQuery.attributes` takes `{ key, op, value }` predicates ANDed together, with `eq/ne/gt/gte/lt/lte` — so range queries like `amount >= 200 AND tier = 'pro'` work. Applied in-process after the coarse workflow/status/tag filters, so it's portable across all store adapters (typeorm/prisma/mikro-orm/drizzle gain a `searchAttributes` JSON column).
  - **Dashboard**: an attribute filter box (`amount:gte:200, tier:eq:pro`), attribute pills on the run detail, and bulk retry/cancel honoring the same predicates. API: `GET /runs?attr=key:op:value` (repeatable).

- a5fd901: Step interceptors — onion middleware around the real execution of every local `ctx.step` (timing, logging, tracing, error enrichment, context propagation). They fire **only when a step actually executes, never on replay**, so timing/metrics reflect true work.

  - **Core**: `engine.use((invocation, next) => ...)` — `invocation` carries `{ runId, workflow, stepName, seq, attempt }`; `next()` runs the step body / next interceptor and returns its result. First registered is outermost. Returns an unsubscribe.
  - **NestJS**: `@StepInterceptor()` on an `@Injectable()` class implementing `DurableStepInterceptor` (so it can inject loggers/tracers). Discovered and wired on boot.

## 0.12.0

### Minor Changes

- f2260da: feat: named events — ctx.waitForEvent + engine.publishEvent

  Name-based pub/sub on top of the signal machinery, for choreography beyond point-to-point signals. A
  run suspends on `ctx.waitForEvent('payment.settled', { match: { orderId }, timeoutMs })` and resumes
  with the payload; `engine.publishEvent(name, payload)` (also `WorkflowService.publishEvent`) fans out
  to every waiting run whose `match` the payload satisfies, returning how many it resumed. The match is
  encoded in the waiter token, so the only store change is a new `listSignalWaiters(prefix)` method
  (implemented across in-memory, TypeORM, MikroORM, Prisma, Drizzle) — no new schema.

## 0.11.0

### Minor Changes

- c3398be: feat: executionTimeout — cap a run's wall-clock lifetime

  `@Workflow({ executionTimeout: '2h' })` (or ms) moves a run to `cancelled` (`execution_timeout`) once
  it outlives the budget — a backstop for runs that get stuck or loop forever. Enforced by a new
  `engine.sweepTimeouts(now)` the timer poller calls each tick (over the existing workflow+status query;
  no new schema). The terminal `cancelled` state means a late step result can't resurrect it.

- 8b87a16: feat(scheduler): pause + overlap policy

  `ScheduledWorkflow` gains two controls:

  - **`paused`** — temporarily stop firing a schedule (kept registered).
  - **`overlap: 'skip'`** (fixed-interval) — skip a window while the previous window's run is still
    `running`/`suspended`, so a slow run can't pile up overlapping executions (default `'allow'`).

  Also adds a public `engine.getRun(runId)` pass-through.

## 0.10.0

### Minor Changes

- 12c91ff: feat: Prometheus metrics

  `collectMetrics(engine)` subscribes to the engine's lifecycle events and accumulates dependency-free
  counters — runs + steps by outcome, per-workflow run counts, step-duration sum/count. Call
  `.prometheus()` for the text exposition or `.snapshot()` for raw numbers. The dashboard wires it
  automatically and serves it at `GET <apiBasePath>/metrics` for a scrape.

- 4fb5f90: feat: CodecStateStore — encrypt / compress / redact payloads at rest

  A `StateStore` decorator that runs run/step **payloads** (input + output) through a `PayloadCodec`
  (encode on write, decode on read), so they're never stored in the clear — for at-rest encryption,
  compression, or PII redaction. Adapter-agnostic (`new CodecStateStore(innerStore, codec)`).
  Searchable metadata (id, status, workflow, tags, timestamps) and the structured `error` are left
  untouched so the dashboard, queries, and recovery keep working.

- bc4539d: feat: singleton — serialize runs by key (durable FIFO mutex)

  `@Workflow({ singleton: { key: (input) => `base:${input.baseId}` } })` runs at most one run per key
  at a time (e.g. one pipeline per base). Same-key runs queue — suspended, admitted in creation order
  as slots free — instead of running concurrently. `limit` (default 1) raises the concurrency. Race-free
  and FIFO on a consistent store: admission is the same `(createdAt, id)` view for every engine instance,
  implemented over the existing tag+status query (no new schema). Also exposed as
  `engine.register(name, version, fn, { singleton })`.

- b72c20f: feat: ctx.sleepUntil + ctx.continueAsNew

  - **`ctx.sleepUntil(date | epochMs)`** — durable sleep to an absolute deadline (e.g. "resume at
    midnight"), the absolute-time counterpart of `ctx.sleep(duration)`. Replay-stable.
  - **`ctx.continueAsNew(input?)`** — end the current run and hand off to a fresh execution of the same
    workflow with a clean history, for long-running / looping workflows that would otherwise accumulate
    unbounded checkpoints. The next run gets id `<runId>~N`; the handoff is idempotent by that id.

## 0.9.0

### Minor Changes

- 685258f: feat: workflow tags + search

  Label runs and search/filter by them in the dashboard. Tags come from two sources, merged onto each
  run:

  - **Static** — `@Workflow({ name: 'pipeline', tags: ['etl', 'critical'] })` stamps every run of the
    workflow.
  - **Per-run** — `WorkflowService.start(wf, input, runId, { tags: ['nightly'] })` (and
    `engine.start(..., { tags })`) adds run-scoped tags.

  `WorkflowRun.tags` is stored across all store adapters (in-memory, TypeORM, MikroORM, Prisma,
  Drizzle), and `RunQuery.tag` filters by an exact tag. The dashboard shows tags on each run (list +
  detail) and adds a tag filter box; clicking a tag filters the list. The dashboard API gains a
  `?tag=` query param.

## 0.8.1

### Patch Changes

- 6979d60: fix: list runs newest-first

  `store.listRuns` now orders by `createdAt DESC` (was `ASC`) across every adapter (in-memory,
  TypeORM, MikroORM, Prisma, Drizzle), so the dashboard shows the most recent run on top instead of
  buried at the bottom.

## 0.8.0

### Minor Changes

- 2addfd2: feat: pass workflow **classes** instead of name strings, and a fire-and-forget `ctx.startChild`

  **Workflow class refs.** Anywhere you named a workflow by string, you can now pass its class for a
  same-runtime call — refactor-safe and typed — while strings stay for cross-runtime (e.g. a Python
  workflow):

  - `ctx.child(ShippingWorkflow, input)` — input is type-checked and the result is inferred from the
    child's `run` (no manual type parameter).
  - `engine.start(CheckoutWorkflow, input)` / `WorkflowService.start(CheckoutWorkflow, input)`.
  - `@Workflow({ deadLetterWorkflow: PipelineDlqWorkflow })` and the module-level `deadLetterWorkflow`.

  The `@Workflow` decorator stamps the registered name on the class; `workflowName(ref)` (exported)
  resolves a `WorkflowRef` (`string | WorkflowClass`) back to its name. New exported types:
  `WorkflowClass`, `WorkflowRef`, `WorkflowInputOf`, `WorkflowOutputOf`, and `WORKFLOW_NAME_KEY`.

  **`ctx.startChild`.** A fire-and-forget counterpart to `ctx.child`: dispatches a child once
  (checkpointed, replay-safe) and returns its run id immediately instead of suspending — for side work
  the parent doesn't wait on, or scatter-gather (start many, then `ctx.child` each by the same id to
  join; the start is idempotent by id, so each child runs exactly once).

## 0.7.0

### Minor Changes

- e9799ca: feat: dead-letter handler — `engine.onDead` + `deadLetterWorkflow`

  Dead-lettering is no longer only "park the run in `dead`". `engine.onDead((run) => …)` fires when a
  run is moved to `dead` (exceeded `maxRecoveryAttempts`), so a DLQ handler can alert, push to a real
  queue, or compensate. The NestJS module adds a `deadLetterWorkflow` option that routes a dead run to
  a designated workflow with `{ deadRunId, workflow, input, error }` (idempotent by a `dlq:<runId>` id).
  Omitting both keeps the prior behaviour (the run stays parked, inspectable + retriable).

## 0.6.0

### Minor Changes

- 0900830: feat: compensating cancellation — `engine.cancel(runId, { compensate: true })`

  Cancelling a run can now undo its saga first: the suspended run is resumed with a cancellation
  pending, so replay re-registers the saga and its completed steps' compensations run in reverse
  (visible as `compensate:<step>` events) before the run is marked cancelled. Plain `cancel()` is
  unchanged (immediate, no undo). The dashboard's cancel accepts `?compensate=true`
  (`durableClient.cancel(id, { compensate: true })`), and the codegen client exposes the flag.

- df6524f: feat: cron + timezone schedules

  `ScheduledWorkflow` now accepts a `cron` expression with an IANA `timezone` (DST-aware) as an
  alternative to the fixed-interval `everyMs`. The run id is keyed on the most recent fire time, so
  polling repeatedly within an interval — or racing instances on the same tick — starts each fire
  exactly once (idempotent). The NestJS module gains a `schedules` option; the timer poller fires them
  each tick on **worker** instances only. Cron evaluation uses the optional `cron-parser` peer
  dependency, so the core stays dependency-free for users who don't schedule by cron.

- 9f9767e: feat: `ctx.patched(id)` — guard in-place workflow changes

  Migrate a workflow without registering a new version: wrap the changed code in
  `if (await ctx.patched('my-change')) { …new… } else { …old… }`. A fresh run records a `patch:<id>`
  marker and takes the new branch; a run already recorded under the old code keeps the old branch,
  because the marker is **position-transparent** for it (it rolls the logical position back when the
  recorded history has a real step where the marker would sit) — so guarding code never shifts an
  in-flight run's checkpoints and can't corrupt replay. Remove the guard once old runs have drained.

- 3f79533: feat: dead-letter queue — `maxRecoveryAttempts` + `dead` run status

  Crash recovery now counts attempts per run (`WorkflowRun.recoveryAttempts`); once a still-`running`
  run exceeds the engine/module `maxRecoveryAttempts`, it's moved to the new terminal **`dead`** status
  instead of being retried forever — so a poison pill that crashes the process every boot becomes an
  inspectable dead-letter entry, not a crash loop. The new column is persisted by all four store
  adapters (TypeORM auto-schema self-heals it; Prisma/Drizzle/MikroORM schemas updated), and `dead` is
  added to the dashboard/codegen status unions. Omit `maxRecoveryAttempts` for the prior unlimited-retry behaviour.

- fb8a12b: feat: retry with backoff on the durable remote path

  A durable `ctx.call` (no `timeoutMs`) now re-dispatches a **failed** remote step up to `retries`,
  spacing attempts by the configured `backoff`/`backoffMs` — the retry deadline is stamped on the
  failed checkpoint as `wakeAt` (clock-space, persisted), so it's stable across replays and survives a
  crash. A worker can opt out per-failure by throwing an error with `retryable: false` (now carried
  through the wire by the step runner, alongside `code`), which the engine treats as a final verdict.

- 9c4a3cf: feat: durable webhooks (`ctx.webhook()`)

  A first-class, replay-safe "expose a callback URL and wait for it" primitive. `ctx.webhook()` mints
  a deterministic token (`wh:<runId>:<seq>`) and — when the engine has a `webhookUrl` builder — a
  public `url` to hand a third party inside a step; `await handle.wait()` then suspends with zero
  compute until the callback arrives. The dashboard exposes `POST webhooks/:token` (turning the inbound
  POST into `engine.signal`), the NestJS module gains a `webhookUrl` option, and the codegen extension
  emits the `deliverWebhook` (and the previously-missing `continue`) route into the typed client.

- fc9764c: feat: flow control — durable queues for remote steps

  `engine.registerQueue({ name, concurrency, rateLimit })` (or the NestJS module's `queues` option)
  caps how much work `ctx.call(step, input, { queue })` admits at once — a concurrency limit and/or a
  fixed-window rate limit. A call that can't be admitted does **not** dispatch: the run re-suspends
  with the queue's retry time and the timer poller re-tries admission later, so the limit is durable
  (survives crashes) without holding the run in memory. Accounting is per engine instance (the DBOS
  `workerConcurrency` tier); global cross-instance limits remain a follow-up needing a durable counter.

- 7c50198: feat: multiple transports with failover + per-step selection

  The engine now accepts an ordered `transports` pool (`[{ id, transport }]`): it dispatches on the
  first and **fails over to the next on a dispatch error**, and a step can pin one with
  `ctx.call(step, input, { transport: 'sqs' })`. The chosen transport id is stamped on the
  `RemoteTask` (`task.transport`) so a worker that consumes several transports replies on the matching
  one — failover stays symmetric without the worker ever choosing a transport. Results/heartbeats are
  consumed from every transport in the pool. `transport` (single) remains as shorthand for a one-entry
  pool; the NestJS module exposes `transports`. Cross-language note: run one worker/runner per broker
  and the matching one handles each failover hop and replies on its own broker — no worker change
  needed; `task.transport` is there for processes that multiplex brokers.

- 9e36ac0: feat: saga compensation retry + visibility, and a dashboard query index

  - **Compensation retry + visibility** — each saga undo is now retried up to `compensationRetries`
    (engine/module option, default 1) and emits a `compensate:<step>` step event for its outcome, so a
    stranded undo shows up in the dashboard/telescope instead of being silently swallowed. A
    permanently-failing compensation is still skipped so it can't mask the original failure.
  - **TypeORM auto-schema index** — adds `(workflow, status)` alongside the existing `(status, wakeAt)`
    index, so the dashboard's `listRuns` filter hits an index.

- f915e2c: feat: synchronous queries & validated updates

  Two Temporal-style primitives adapted to the suspend/checkpoint model:

  - **Query** — `ctx.setEvent(key, value)` publishes a named, replay-safe value; `engine.getEvent(runId, key)`
    reads the latest value of a live (or finished) run with no side effect. Exposed as
    `GET runs/:id/events/:key`.
  - **Update** — `ctx.onUpdate(name)` is a run-scoped update point; `engine.update(runId, name, arg)`
    delivers to it, gated by a validator registered with `engine.registerUpdateValidator(workflow, name, fn)`
    that can **reject before the run is touched** (`{ accepted: false, reason }`). Exposed as
    `POST runs/:id/updates/:name`. The codegen extension emits both routes into the typed client.

- 6836ace: refactor!: separate the control plane from the Transport

  `publishControl`/`onControl` are no longer part of `Transport`; they form a dedicated `ControlPlane`
  interface, and the engine takes a separate `controlPlane` dependency. This decouples cross-instance
  broadcast (lifecycle events + cancellation) from the point-to-point task transport, so you can run a
  dedicated control plane (e.g. Redis pub/sub) independent of how steps are dispatched. Broadcast-capable
  transports (event-emitter, BullMQ) implement `ControlPlane` too and can be passed as both; the NestJS
  module auto-wires the transport as the control plane when it qualifies, or accepts an explicit
  `controlPlane` option.

- 6b36ffa: feat: propagate W3C traceparent to workers (distributed tracing)

  The engine now stamps a `traceparent` on every dispatched `RemoteTask` from an optional
  `traceparent` provider, so a worker (including the Python SDK) can continue the distributed trace
  instead of starting a detached one. Core stays OTel-free: the otel package exports `otelTraceparent()`
  (reads the active span via the registered W3C propagator) to wire in —
  `new WorkflowEngine({ traceparent: () => otelTraceparent() })` — and the NestJS module exposes a
  `traceparent` option. The wire field already existed; this populates it.

## 0.5.0

### Minor Changes

- **Transport control plane** — a broadcast pub/sub across all engine instances, unlocking the cross-pod features from the durability audit:

  - `Transport.publishControl(msg)` / `onControl(handler)` + a `ControlMessage` type. In-process transports (in-memory, event-emitter) broadcast locally; **BullMQ broadcasts over Redis pub/sub**. Optional — the engine degrades to local-only when a transport doesn't implement it.
  - **Cross-pod live-tail**: the engine now broadcasts lifecycle events, so a dashboard-only pod (`worker: false`) sees events from a run executing on a worker pod. The dashboard exposes `@Sse('runs/:id/stream')` and `durableClient.streamRun(id, onEvent)` — live updates without polling.
  - **Cooperative cancellation**: `engine.cancel(runId)` broadcasts the cancel; `engine.onCancel(fn)` lets a worker bridge abort in-flight work instead of finishing it just to have the result discarded. Events are deduped by originating `instanceId` so a broker echo doesn't double-deliver.

## 0.4.0

### Minor Changes

- Durability hardening (audit follow-up):
  - **Non-determinism detection**: on resume, a step whose name no longer matches the checkpoint recorded at that logical position throws `NonDeterminismError` instead of silently replaying the wrong checkpoint into the wrong step (the classic way a changed-under-flight workflow corrupts a run).
  - **Deterministic sources**: `ctx.now()`, `ctx.random()`, `ctx.uuid()` — checkpointed once and replayed verbatim, so workflows stop being corrupted by raw `Date.now()`/`Math.random()`/`randomUUID()`.
  - **Retry backoff**: `StepOptions` `backoff: 'fixed' | 'exp'` + `backoffMs`/`backoffMaxMs`/`jitter` is now actually applied between local-step retries (it was declared but ignored).
  - **Cancellation safety**: a cancelled/completed run is no longer re-executed by a late worker result or a duplicate `resume()`.
  - **testing**: `assertReplayable(register, history)` replays a recorded run's history against the current workflow code and throws on divergence — a CI guard that catches non-determinism before deploy.
  - **otel**: failed steps now emit a span (with error status), not just completed ones.

## 0.3.1

### Patch Changes

- Hardening from review:
  - TypeORM auto-schema now reads the live columns (`information_schema` / `PRAGMA`) and adds only the missing ones, instead of ALTER-and-swallow — a real ALTER failure now surfaces rather than being hidden as a presumed "column already exists".
  - Breakpoint detection keys off the checkpoint's `breakpoint` name (the explicit marker) rather than the incidentally-reused `signal` kind, so `engine.continue` can't be confused by other pending steps.

## 0.3.0

### Minor Changes

- Step-level observability + breakpoints, as a first-class transport-agnostic, cross-language capability.

  - **Step events**: a step records structured `StepEvent`s — debug/info/warn/error log lines and per-sub-process outcomes (`ok`/`failed`/`skipped`). Local steps get a `StepLogger` (`ctx.step(name, (log) => …)`); remote workers attach the same `StepEvent[]` to their `StepResult` (the Python SDK's `StepContext` is the cross-language twin), so a step that fans out internally — e.g. N parallel p-processes — shows which succeeded, failed, or weren't validated, even when the step itself completes. Events are checkpointed (`StepCheckpoint.events`) and rendered under the step in the dashboard, with at-a-glance sub-process counts on the graph node.
  - **Breakpoints**: `ctx.breakpoint(label?)` pauses a run at a point (a visible `pending` checkpoint, zero compute) until it's resumed from the dashboard's **Continue** button or `engine.continue(runId)`. Gate it on your own config to make breakpoints opt-in per run.
  - **Stores**: added the `events` column to all four adapters. The TypeORM auto-schema is now self-healing — it back-fills additive nullable columns (`input`, `events`, `enqueuedAt`, …) on a table that predates them, so an existing deployment upgrades without a manual migration.

## 0.2.0

### Minor Changes

- `ctx.call` now **suspends the run durably** instead of awaiting the worker result in memory. The
  remote step writes a `pending` checkpoint, the run suspends, and the result resumes it on whichever
  engine instance receives it — so a worker/control-plane pod can scale down or crash mid-step without
  losing the run or re-running completed work. This makes `ctx.call` consistent with `ctx.task` /
  `ctx.sleep` (already durable). A step that sets `timeoutMs` keeps the in-memory await + heartbeat path
  (opt-in liveness, single-instance).

  **Breaking:** `engine.start()` / `WorkflowService.start()` now returns `suspended` (not `completed`)
  for a workflow that hits a remote `ctx.call` — the run finishes asynchronously when the result lands.
  Trigger-and-observe consumers are unaffected; anything that awaited `start()` to completion should
  poll the run status (or react to `run.completed`) instead.

  `StepCheckpoint.status` gains `'pending'` (an in-flight remote step), surfaced in the dashboard as a
  "running" node. In-process transports (event-emitter, the in-memory test transport) now deliver
  results on a later tick so the suspend settles first.

## 0.1.2

### Patch Changes

- Record a step's **input** on its checkpoint, alongside the output. A remote step's `ctx.call` args
  are now persisted and surfaced in the dashboard step panel ("Input" + "Output" shown separately,
  instead of only the output) — so you can see what a step was called with, not just what it returned.
  Stored as a nullable column across all four store adapters; the in-memory store carries it for free.

## 0.1.1

### Patch Changes

- Add native step timing/status: checkpoints now record `enqueuedAt` (dispatch) →
  `startedAt` (worker pickup) → `finishedAt` (done), so you can see how long a step
  waited in the queue before a worker began processing it (queue-wait =
  `startedAt − enqueuedAt`). The worker's start time flows back through the single
  `runStepHandler` choke point, so every transport reports it for free. A new
  `step.started` event announces a remote step as in-flight, and `step.completed` /
  `step.failed` events carry `queueMs`. The dashboard step panel surfaces the queue
  time alongside the processing duration. Stored as a nullable column with a
  back-compat fallback to `startedAt` for rows written before this release.
