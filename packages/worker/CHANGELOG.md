# @dudousxd/durable-worker

## 1.0.0

### Major Changes

- [#503](https://github.com/DavideCarvalho/nestjs-durable/pull/503) [`8b7c3bf`](https://github.com/DavideCarvalho/nestjs-durable/commit/8b7c3bff743db21c755b38b60b98cbb5486b9a7c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Refresh dependencies to their latest versions and promote every package still at 0.x to 1.0.0.

## 0.24.0

### Minor Changes

- [#491](https://github.com/DavideCarvalho/nestjs-durable/pull/491) [`b248df8`](https://github.com/DavideCarvalho/nestjs-durable/commit/b248df8fa621c3e25c23a6348b8bf03d8fee52e5) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Dispatched work keeps its context carrier on the worker runtime.

  - core: a dispatched workflow turn carries the engine's `context` carrier (`WorkflowTask.context`), as a dispatched step already did. `WorkflowExecutor.dispatch` takes an optional `{ context }`. The engine keeps the carrier it stamped on each turn in memory (bounded) and applies that turn's decision under it and in the run's tenant, so the steps and children the turn dispatches carry the same carrier. It never reads a carrier back from a worker; a decision applied by another instance, or after a restart, gets that engine's own context. A `rehydrate` that rejects the carrier is logged and the decision applied without it. Trace continuity is first-turn only: a later turn (after a step result, a signal or a timer) carries a fresh carrier from wherever it is dispatched.
  - worker: `new DurableWorkerRuntime({ rehydrate })` restores a dispatched turn's or step's carrier around its replay or handler, outside the durable execution wrappers (which now also receive `context` for a turn). A turn whose carrier `rehydrate` rejects runs without it and is logged, so a changed `deserialize` during a rolling deploy does not fail runs; its local steps then run with no tenant or `userRef` (they fail closed). A step whose carrier is rejected fails retryable (`context_rehydrate_failed`) without running its handler, so its retry policy re-dispatches it with the context the engine has at that point; a deserializer that always rejects fails the step after its `retries`. The core peer floor rises to 0.107.0.
  - nestjs: the auto-fed carrier is built with nestjs-context's `Context.serialize()` when its own accessor is bound, so the app's `carrier: [...]` allowlist or custom `serialize` decides what reaches the broker (the full `tenant` is added only on the allowlist path, when `tenantId` is allowed). The co-located and thin worker runtimes take the same `Context.deserialize` bridge the engine uses around a local step, when a context accessor is bound; what a handler sees is what your `deserialize` restores. Peer floors: `@dudousxd/durable-worker` 0.24.0, `@dudousxd/nestjs-durable-core` 0.107.0.

  **Migration:** this changes what a dispatched task carries. If you set `carrier: [...]` or a custom `serialize` in `ContextModule.forRoot`, include `tenantId` (and `userRef`, if handlers read it), or remote step handlers no longer receive them: before, durable read them from the accessor regardless of the allowlist. In the other direction, any extra field nestjs-context's `serialize` emits (for example `tenantFamilies` in newer versions) now travels too.

## 0.23.0

### Minor Changes

- [#490](https://github.com/DavideCarvalho/nestjs-durable/pull/490) [`edc70d1`](https://github.com/DavideCarvalho/nestjs-durable/commit/edc70d1d2b19db239f51972b08375dbefa2edcd8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Per-name worker concurrency. `runRedisWorker({ concurrencyByHandler })` and `DurableModule.forRoot({ concurrencyByHandler })` give the BullMQ Worker of each named workflow or step queue its own concurrency (a number or an adaptive config), on the co-located and the thin worker alike. Every other queue keeps `concurrency` (default 1), so nothing changes unless the map is set. The key is the exact `@Workflow({ name })` / `@Step(name)` string, namespace included. Each overridden queue runs on its own controller and reports its own limit and in-flight count on the worker heartbeat. A name the process does not register is ignored, with one warning per name per process. The nestjs package's `@dudousxd/durable-worker` peer floor rises to 0.23.0, the first worker that reads the map.

## 0.22.1

### Patch Changes

- [#488](https://github.com/DavideCarvalho/nestjs-durable/pull/488) [`5cf81ee`](https://github.com/DavideCarvalho/nestjs-durable/commit/5cf81eee6c6f8cca4f16a878ff00e546bd6149b7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A dispatched turn that went quiet and was dispatched again can no longer write its step checkpoints over the live turn's. `WorkflowStepEvent` carries an optional `taskId`, the dispatched turn whose replay ran the step, and the TypeScript worker sets it on every event it streams. The engine keeps a step event only while the run still awaits that turn (a turn counted lost or graced but not dispatched again yet still counts, as for its decision), and drops the events of a turn it no longer awaits, of a run that awaits no turn, or of a run that is gone. Before, the first copy of a re-dispatched turn kept streaming on its original worker and its events were written with no check, so a stale step output could replace the live one at the same seq. An event without a `taskId` (an older worker, or the Python SDK) is written as before. A worker on this release with an older core is unaffected: the core ignores the field.

## 0.22.0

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

## 0.21.0

### Minor Changes

- [#486](https://github.com/DavideCarvalho/nestjs-durable/pull/486) [`712822f`](https://github.com/DavideCarvalho/nestjs-durable/commit/712822f7e1106126501b4ec09c928a4d711db55c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.localStep` on the worker runtime now honours `retries`, `backoff`/`backoffMs`/`backoffMaxMs`/`jitter` and `compensate`, as it does in-process. Both runtimes run the same retry loop (`retryLocalStep`, exported from core): `retries` is the total attempt count, attempts are spaced by `backoffDelay` with an in-process wait, a `FatalError` is not retried, and once attempts run out the step records the last attempt's error (its `code` and `details`) with the checkpoint's `attempts` set. A worker unwinds registered `compensate` closures in reverse when a turn fails, recording each as `compensate:<step>` at the engine's negative positions; `WorkflowWorker` and `DurableWorkerRuntime` take a `compensationRetries` option (default 1). The `recordStep` command carries an optional `attempts`, which the engine stores on the checkpoint (an older worker that omits it is recorded as 1). `DurableModule.forRoot({ compensationRetries })` now reaches the co-located and thin worker runtimes too. On the worker an unwind is at least once (its undo records ride the failed turn's decision), so compensations must be idempotent. `@dudousxd/durable-worker` now needs `@dudousxd/nestjs-durable-core` >= 0.105.0, the release that adds `retryLocalStep`.

## 0.20.0

### Minor Changes

- [#481](https://github.com/DavideCarvalho/nestjs-durable/pull/481) [`f48fa68`](https://github.com/DavideCarvalho/nestjs-durable/commit/f48fa6830d49926bf9cbb63498ac92d0a4c1616a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Workflow code on a `DurableModule` tenant (or any TypeScript thin worker) now runs like it does on a standalone engine. A step's `retries`, `backoff`, `backoffMs`, `backoffMaxMs`, `jitter` and `timeoutMs` (from `@Step({ ... })` or the `ctx.step` options) ride the remote `call` decision as its `policy`, and the control plane enforces them with the in-process rules: a failed attempt is dispatched again after its backoff unless the handler marked it non-retryable, and a `timeoutMs` attempt that returns nothing in time is dispatched again, then fails with `error.code: 'remote_step_timeout'`. `ctx.sleepUntil`, `ctx.waitForSignal(token, { timeoutMs })` (throws `SignalTimeoutError`), `ctx.waitForEvent(name, { match, timeoutMs })`, fire-and-forget `ctx.startChild` (`childId`, `priority`), `ctx.continueAsNew` and `ctx.setEvent` work on the thin worker, through the new `sleepUntil`, `waitSignalTimeout`, `waitEvent`, `spawnChild` and `continueAsNew` decisions. The control plane advertises the decisions it applies on each workflow task (`WorkflowTask.features`, `REMOTE_WORKFLOW_FEATURES`); a worker whose control plane is older fails the turn with `UnsupportedByControlPlane` (`error.code: 'control_plane_unsupported'`) instead of sending a command that would be rejected or ignored, so upgrade the control plane first. An older worker keeps working against a newer control plane. `ctx.patched`, `ctx.upsertSearchAttributes`, `ctx.waitForRun`, `startChild` with `version` or `parentClose`, and the other engine-only ops still throw `UnsupportedOnThinWorker` naming the op. The worker's peer range on core is now `>=0.103.0`.

## 0.19.0

### Minor Changes

- [#482](https://github.com/DavideCarvalho/nestjs-durable/pull/482) [`7835365`](https://github.com/DavideCarvalho/nestjs-durable/commit/783536527652e16609997e07e49e685950c38aa1) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `DurableModule` tenant (a `connection`, no `store`) now gets its `@Workflow` options, dead-letter handlers, interceptors, signals and events through the control plane.

  - **`@Workflow` options.** A tenant start validates the input (`input` schema, `validateInput`) before anything is sent, and evaluates the `singleton` key and the default `concurrency` quota; the start-run carries them (`StartRunMessage.singleton`). The control plane stamps `singleton:<partition>/<key>` and admits the run like a local singleton. Workers announce static `tags`, `executionTimeout` and the singleton `limit` (`WorkflowRegistration.options`); a control plane serving the workflow by convention merges the tags, sweeps the timeout and admits up to the limit. Per-start options beat the workflow's, a registration on the control plane beats anything announced, and when replicas disagree the worker that started last wins. A tenant schedule of a singleton workflow class announces its evaluated key (`AnnouncedSchedule.singleton`).
  - **`@DeadLetter` handlers.** A tenant's inline `@DeadLetter()` method is served as `<name>.dlq` and announced as the workflow's route (`WorkflowRegistration.deadLetter`, else its `deadLetterWorkflow`, else the module default). When a run dead-letters on the control plane, the control plane starts it in the run's partition as `dlq:<runId>`, on the tenant (`WorkflowEngine.announcedDeadLetter`); its own default stands aside for that workflow.
  - **Interceptors and entities.** `@StepInterceptor()` providers wrap the steps a tenant's workers run (`DurableWorkerRuntime.use`, `StepWorker.use`). An `@Entity` on a tenant fails at boot: its state and handlers live in the engine that owns the store.
  - **`signal`, `signalWithStart`, `publishEvent` on a tenant** are run requests to the control plane (new `signalWithStart` and `publishEvent` verbs; `signal` takes `opts`), scoped to the tenant's partition: a signal is delivered only to a run of the partition and never buffered; `signalWithStart` starts the run in the partition and buffers its signal only on a token that contains the run id; `publishEvent` starts the app's own subscribers and resumes the partition's waiting runs (`WorkflowEngine.signalWithStartForTenant`, `publishEventForTenant`).

## 0.18.0

### Minor Changes

- [#479](https://github.com/DavideCarvalho/nestjs-durable/pull/479) [`2469e63`](https://github.com/DavideCarvalho/nestjs-durable/commit/2469e6327a954615dc1698ae520b61d2e58de15f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Schedules declared on a `DurableModule` tenant (a `connection`, no `store`) now fire. A tenant worker announces its app's `schedules` on its worker descriptor (`WorkerDescriptor.schedules`, under the partition or its tenant token), and the control plane adopts them as persisted schedules with id `app:<partition>:<key>`, namespace `<partition>` and tag `schedule:announced` (`WorkflowEngine.syncAnnouncedSchedules`, run by the timer poll every 15 s; `announcedSchedules` option, on by default). Replicas announcing the same set are a no-op; on a key two deploys disagree on, the newer worker wins; a schedule no live worker announces any more is paused after `graceMs` (10 min), never deleted, and resumed if announced again. An adopted schedule fires through the tenant start path: with no live worker of the app its run waits `blocked` (`no_live_worker`) instead of the window being lost, and later windows fold into that waiting run. The console's Schedules page labels announced schedules with their app, and pause, resume and run now work on them. `ScheduleClient.tick` and `nextFireAt` take an optional `tag` filter.

## 0.17.0

### Minor Changes

- [#478](https://github.com/DavideCarvalho/nestjs-durable/pull/478) [`4459117`](https://github.com/DavideCarvalho/nestjs-durable/commit/44591171f3fded28cd34a495ffbb88a9629dffca) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `DurableModule` tenant (a `connection`, no `store`) now behaves like a standalone app for the basics. `MyWorkflow.start()` works on a tenant: the class statics are bound to the tenant's start client. `version`, `priority`, `startAt` and `concurrency` travel on `StartRunMessage` and the control plane applies them. A start whose workflow no live worker serves yet is created `blocked` with `error.code: 'no_live_worker'` and starts once a worker (declaring the pinned version, if any) is live, instead of being dropped. A start the quota refuses, or whose input the control plane's registration rejects, is recorded as a `failed` run (`concurrency_limit` / `invalid_input`). A start the control plane fails to create for a transient reason is redelivered with backoff under one run id. Workflow-level `singleton`, default `concurrency` and input schemas declared only on the tenant are not enforced by the control plane yet. A workflow turn dispatched to a remote worker now takes `reconcileMs` (5 min) as its re-drive deadline when `remoteAdvanceSilenceMs` is unset, so a run whose worker died mid-turn is re-driven instead of hanging; `reconcileMs: 0` keeps the old wait. A pinned start resolved by convention routing is accepted when the live workers declare that version. Due runs nothing can resolve are retried with a back-off instead of on every timer poll.

## 0.16.0

### Minor Changes

- [#474](https://github.com/DavideCarvalho/nestjs-durable/pull/474) [`cc1c332`](https://github.com/DavideCarvalho/nestjs-durable/commit/cc1c332b69e680a96bec171b73d2c30cd179da84) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The BullMQ worker registry (worker liveness, handshake descriptors, run-queue consumers) now lives in one Redis hash per prefix, `<prefix>-workers:instances`, one field per instance, the same layout as the AdonisJS durable lib so both fleets on one Redis see each other. Readers do one `HGETALL`, reused for 30 s by every reader of the process (`readWorkerDescriptors(group, { fresh: true })` reads again, which the engine does before parking a run `blocked`), instead of a `SCAN` of the whole keyspace per read. `runRedisWorker` writes the same hash. The per-instance `-worker-heartbeat:` / `-worker-descriptor:` keys are still written for older readers (`workerRegistry.legacyWrites`, every 30 s) and read from older writers and the Python worker by one throttled `SCAN` walk (`workerRegistry.legacyScan`, at most once per 60 s); `workerRegistry.connection` keeps the hash on another connection. A clean `close()` removes the instance from the registry at once.

## 0.15.0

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

## 0.14.0

### Minor Changes

- [#458](https://github.com/DavideCarvalho/nestjs-durable/pull/458) [`196b2d2`](https://github.com/DavideCarvalho/nestjs-durable/commit/196b2d26006898943468ced8336bde3ae128caf4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Require Node.js 24 or newer: `engines.node` is now `>=24` (was `>=20`, `>=22`, or unset). CI tests on Node 24 and 26, and builds and releases on Node 24. Upgrade Node, then the packages.

  Removed, with no alias (see the docs' Upgrading page):

  - `@dudousxd/nestjs-durable-core`: `RunSchedulesOptions.sleep`, which was no longer called, and the `InternalWorkflowCtx` type (use `WorkflowCtx`).
  - `@dudousxd/nestjs-durable`: `@DurableStep` (use `@Step`), `@OnEvent` (use `@OnDurableEvent`), and `@Workflow({ inputSchema })` (use `input`).
  - `@dudousxd/nestjs-durable-dashboard`: `RUN_GATEWAY`.

  Still exported, deprecated, because published releases of sibling packages import them: `RUN_GATEWAY` from `@dudousxd/nestjs-durable` (it is the `RunGateway` class), and `STATE_STORE`, `TRANSPORT` and `DURABLE_OPTIONS` from `@dudousxd/nestjs-durable-core` (`DurableModule` binds them to the same instances as the `*_CANONICAL` tokens). New code should inject `RunGateway` and the `*_CANONICAL` tokens.

  Fixed: the dual ESM/CJS packages could publish without `index.d.cts`. Their ESM and CJS tsup builds run in parallel, and the cleaning one's declaration step deleted the other's output. `dist` is now cleaned once, before both builds. `@dudousxd/nestjs-durable-eslint-plugin` exports `meta` as a named export too, so an ESM `import durable from …` of the CommonJS plugin carries it.

## 0.13.0

### Minor Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`fabb68c`](https://github.com/DavideCarvalho/nestjs-durable/commit/fabb68c4e070d54f1dc0f58af24a18dd6a9fe14d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.waitForAny` and signal dedupe ids, the last two gaps with `@nestjs/workflows`.

  - **`ctx.waitForAny(name, { a: ctx.signalWait(token), t: ctx.timer('3d' | { until }), c: ctx.childWait(runId) })`** resolves with the first condition's `{ key, value }`, typed per key and journaled at one position. Only the winning signal is consumed: a signal on a losing condition stays buffered for the next wait on its token (the wait is settled by a compare-and-set on its checkpoint; a signal that loses it is buffered again). A losing timer never fires; a losing child keeps running. Ties go to the signal sent first, then a finished child, then the earliest timer; a signal sent after a timer's deadline loses to it.
  - **Remote protocol**: a `waitAny` `WorkflowCommand` (`{ seq, name, conditions: [{ key, kind: 'signal' | 'timer' | 'child', … }] }`) the engine resolves like the in-process ctx, replayed as an `any` `HistoryEvent` (`output: { key, value }`; a failed child is the event's `error`). The Node thin worker gains `waitForAny` / `signalWait` / `timer` / `childWait`; the Python SDK (`durable-worker`, released separately) gains `ctx.wait_for_any` / `signal_wait` / `timer` / `child_wait`.
  - **`engine.signal(token, payload, { id, idTtl? })`** (and `WorkflowService.signal`): a re-send with the same token and id is dropped (resolves `null`) while the id is remembered, `signalIdTtl` (engine / `DurableModule` option, default 7 days). The timer poller deletes expired ids (`engine.sweepExpiredSignalIds()`). If storing the signal fails, the id is released so a retry gets through.
  - **StateStore SPI** (all optional): `takeOldestBufferedSignal(tokens)`, `claimSignalId(token, id, expiresAt, now)`, `releaseSignalId(token, id)`, `deleteExpiredSignalIds(now, limit)`, implemented by the in-memory store, the codec wrapper and every bundled adapter, and covered by the state-store conformance suite.
  - **New table `durable_signal_ids`** (`token`, `signal_id`, `expires_at`; primary key `(token, signal_id)`, index on `expires_at`). TypeORM, MikroORM and Drizzle Postgres create it at boot with auto-schema; Drizzle SQLite users get it from `drizzle-kit generate` (`signalIds` in `durableSchema`); Prisma users copy the `DurableSignalId` model and migrate. Only needed for signals sent with an `id`.
  - **Codemod**: `durable migrate nestjs-workflows` now maps `ctx.waitForAny` (signalWait → token, timers kept, child handles → `ctx.childWait`), `WorkflowCondition` / `WorkflowAnyResult`, and `client.signal(…, { key, id })` → `signal(token, payload, { id })` instead of leaving TODOs.

### Patch Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`8a8917b`](https://github.com/DavideCarvalho/nestjs-durable/commit/8a8917bcbc94c34ec3503dff84cc32d2d71f71b5) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A step worker now sends results the way `BullMQTransport` does: back to the engine instance holding the workflow body parked (`replyTo`, while its alive key exists), batched on `<prefix>-results-batch` while an engine reads batches, else one job each on the shared results. With several engines, Nest thin workers and raw `runRedisWorker` fleets no longer make another engine replay the body. The control-channel listener skips the JSON parse for broadcasts that can't be a cancel.

## 0.12.0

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

## 0.11.5

### Patch Changes

- [#435](https://github.com/DavideCarvalho/nestjs-durable/pull/435) [`40aaa16`](https://github.com/DavideCarvalho/nestjs-durable/commit/40aaa163af2acc2ab09108826b8f092df635dc6a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The adaptive concurrency controller's no-queuing baseline is the window's median latency, smoothed
  (it follows a drop at once and a rise slowly), instead of the window's fastest step. In a fleet sharing
  one Redis and one database, a step that landed on a quiet moment set the baseline ten times below a
  steady p50, so the gradient read the shared latency as this worker's queuing and held workers at one or
  two slots: in flip dev, 4 of 6 workers ran a 40,000-step fan at 1–2 slots. A latency that holds now
  becomes the baseline within a few ticks, and only a rise past twice the baseline shrinks the limit.

  A tick with no settled step no longer moves the limit: the window still holds the last burst, and read
  again tick after tick it cut an idle worker's limit to a few slots before the next burst began.

  40,000-step fan, six processes, a Redis capped at 0.15 CPU behind 3 ± 15 ms of latency, after a warm-up
  fan in the same processes: 61–67 s → 26 s, level with a fixed concurrency of 32. With MySQL's CPU
  saturated by the steps it ties the previous controller and fixed 4 and 32. The Python `durable-worker`
  0.26.4 makes the same decisions.

## 0.11.4

### Patch Changes

- [#431](https://github.com/DavideCarvalho/nestjs-durable/pull/431) [`3733cce`](https://github.com/DavideCarvalho/nestjs-durable/commit/3733ccef07cf3bb908de9ed4d0b0a3d93735012d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A queuing tick takes at most a quarter off the adaptive concurrency limit (and at least one slot),
  instead of cutting it to `limit × gradient`. The window is the last 100 steps, a fraction of a second
  of a busy worker's work, so one slow moment read as deep queuing and dropped a worker to one or two
  slots, which then took ten ticks to grow back by √limit. Queuing that persists still halves the limit
  in under three ticks. The Python `durable-worker` 0.26.3 makes the same decision.

## 0.11.3

### Patch Changes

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

## 0.11.2

### Patch Changes

- [#394](https://github.com/DavideCarvalho/nestjs-durable/pull/394) [`e078eff`](https://github.com/DavideCarvalho/nestjs-durable/commit/e078effbee012b444558f5425db8d122c4c61c15) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - BullMQ consumer fixes, and a way to keep CLI/REPL processes from consuming.

  - `onDecision` delivers every decision to every handler registered on the transport. It used to keep only the first, so a second engine sharing the transport never received decisions.
  - `onResult` delivers every result to every handler, over one results worker. A second call used to start another results worker that replaced the first, and `close()` never closed the first one, so it kept consuming after shutdown. Two engines sharing a transport don't settle a result twice: the engine claims the step's pending checkpoint.
  - A `redis://` / `rediss://` connection string works. BullMQ copied a bare string onto its defaults character by character and connected to `127.0.0.1:6379` instead. This affected `BullMQTransport` and `runRedisWorker` / `startRun` (which `DurableModule`'s `connection` option feeds). The URL's host, port, credentials, db and TLS are read; query parameters are refused. New `redisUrlToOptions` / `normalizeRedisConnection` exports in `@dudousxd/durable-worker`.
  - New `BullMQTransport.deferConsumers()` / `startConsumers()` and a `deferConsumers` option. They park every point-to-point consumer (tasks, results, decisions, step events, start-run, run-request), and the worker-liveness advertisement, until started.
  - New `DurableModule` option `consumers: false` for producer-only processes (CLI commands, REPLs, scripts). It defers the transports' consumers before the engine subscribes and starts no co-located or thin worker consumer. The default is unchanged.

## 0.11.1

### Patch Changes

- [#387](https://github.com/DavideCarvalho/nestjs-durable/pull/387) [`d075b35`](https://github.com/DavideCarvalho/nestjs-durable/commit/d075b351e77dbb4da3eaac534969f1d42547f985) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Adaptive concurrency controller fixes:

  - `throughputPerMin` on the worker heartbeat is now a rate over the trailing minute. It decays while a worker sits idle and reads 0 once a minute passes with no completion, instead of reporting the last burst's rate forever.
  - In fixed mode (`concurrency` is a plain number) the controller no longer runs its control-loop timer. The limit stays the fixed value; the heartbeat snapshot samples CPU itself, at most once per 2s, so `cpuPct` is still reported.
  - `AdaptiveController` takes optional `readCpuUsage` and `readCpuCount` readers (defaults `process.cpuUsage()` and `os.cpus().length`), so the CPU ceiling can be driven in tests. A non-finite core count falls back to 1.

## 0.11.0

### Minor Changes

- [#373](https://github.com/DavideCarvalho/nestjs-durable/pull/373) [`4a9aa48`](https://github.com/DavideCarvalho/nestjs-durable/commit/4a9aa48a7a87c1ab263045ee6464547bd152f010) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ctx.allSettled(workflow | step, inputs, { concurrency })`: the same fan as `ctx.all` in `waitAll` mode, resolving with one `{ status: 'fulfilled', value } | { status: 'rejected', id, error }` per input, in input order, instead of throwing a `GatherError`. A `FatalError` thrown in a dispatched step is no longer retried: it carries `retryable: false`, which the step result builders already honour.

- [#378](https://github.com/DavideCarvalho/nestjs-durable/pull/378) [`f4a6674`](https://github.com/DavideCarvalho/nestjs-durable/commit/f4a667449cd12ee7d82da2bf31c592fa8505c9d7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - onError and allSettled follow-ups:
  - Retrying a run whose failure was handed off runs its body again; the previous handoff is retired (renamed `onError:retried:<id>`), and a new failure goes to a new handler run. Handler runs are now `<runId>.onError.<attempt>`, and handoff checkpoints sit at seq 1,000,000,000 and up, past anything a body reaches.
  - `FatalError(message, code?, details?)`: `details` (JSON-serializable) travels on the `StepError` to the run's error, an onError handler's input, and, with `code`, through a child's completion to the parent: `allSettled` rejected items carry `code`/`details`, and a failed `ctx.child` throws a `FatalError` with them. The Python SDK takes `FatalError(..., details=...)` and adds `ctx.all_settled`.
  - A handed-off run is tagged `onError:<code>`, and the engine emits `run.routed`, or `run.unrouted` when the workers announce different routes. Announced routes are read once per 5s.
  - `engine.unservedOnErrorRoutes()`, and a boot warning from the Nest module, for routes whose handler nothing can run.

### Patch Changes

- [#374](https://github.com/DavideCarvalho/nestjs-durable/pull/374) [`b4ba4c1`](https://github.com/DavideCarvalho/nestjs-durable/commit/b4ba4c1fe3805bbd31ffda81209f36b6c8db8e34) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `onError` routes: when a run ends `failed` with an error whose `code` matches, the engine starts a handler workflow (`<runId>.onError`, input `{ runId, workflow, input, error }`) instead of failing the run, and the run settles with the handler's outcome. The run only follows its handler from then on; its body never runs again. Engine-orchestrated, so it holds for inline, in-app-worker and remote bodies: routes come from the local registration (`@OnError(ErrorClass | code?)` methods, `@Workflow({ onError })`, `register` / `registerRemote({ onError })`) or, for a workflow served by convention, from the `onError` its live workers announce on `WorkflowRegistration` (new golden fixture `descriptor-on-error.json`; the Python SDK announces it via `@worker.workflow(..., on_error=[...])`). `NonDeterminismError` now carries `code: 'non_determinism'`, which is never routed.

## 0.10.4

### Patch Changes

- [#377](https://github.com/DavideCarvalho/nestjs-durable/pull/377) [`b02f7ad`](https://github.com/DavideCarvalho/nestjs-durable/commit/b02f7adb7bd1ac85c8d9c030f6e3c738de10dbe9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A `concurrency` that is not a finite number of at least 1 falls back to its default instead of reaching BullMQ, which throws on it. The adaptive config gets the same guard: a bad `min`, `max`, `start` or `tickMs` uses its default (a `NaN` `tickMs` ran the control loop every millisecond), a bad `ramCeilingPct` uses 85 (a `NaN` one never braked), and a bad `cpuCeilingPct` turns the CPU ceiling off. Fractional counts are rounded down.

## 0.10.3

### Patch Changes

- [#356](https://github.com/DavideCarvalho/nestjs-durable/pull/356) [`dbe222d`](https://github.com/DavideCarvalho/nestjs-durable/commit/dbe222de4ac8be195ac9bfd7049e4af3169abaa0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Closing while a pub/sub subscribe is still queued no longer raises an unhandled "Connection is closed." rejection; other subscribe/unsubscribe failures are logged (the worker control channel carries cancellations, so its failure is now visible). `BullMQTransport.close()` now closes workers first and the queues after them, under one `closeTimeoutMs` deadline, so a job finishing during SIGTERM can still publish its result instead of failing with "Connection is closed.".

## 0.10.2

### Patch Changes

- [#353](https://github.com/DavideCarvalho/nestjs-durable/pull/353) [`314c13e`](https://github.com/DavideCarvalho/nestjs-durable/commit/314c13efa7820c95a15eb710bce3f18c0af158ee) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Support ioredis 6 and bullmq 6 alongside 5: the `ioredis` / `bullmq` peer ranges are now `^5.0.0 || ^6.0.0`, and the packages are built and tested against ioredis 6.0.0 + bullmq 6.3.17.

  The only code change is a type-level one. ioredis 6 types `RedisOptions.replyMapping` as `T | undefined` but its constructor overloads as `replyMapping?: T`, so under `exactOptionalPropertyTypes` a plain `RedisOptions` matched no `new Redis(...)` overload; `BullMQTransport` and `RedisAdmissionBackend` now narrow that one key away at the call site. Runtime behaviour is unchanged, and none of bullmq 6's removed APIs (legacy repeatables, `Queue#client`, `Worker#blockingClient`, the `paused` job state, `debounce`, `Job#discard`) were in use.

  Note that ioredis 6 speaks RESP3 by default; the transport's pub/sub, PING watchdog, SCAN/GET and the admission Lua script all behave the same under it. Pass `protocol: 2` in your connection options if you need the v5 wire protocol.

## 0.10.1

### Patch Changes

- [#342](https://github.com/DavideCarvalho/nestjs-durable/pull/342) [`b2fd395`](https://github.com/DavideCarvalho/nestjs-durable/commit/b2fd3954d2269aa59a50d2fe970c2394d38bee37) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Terminal runs are immutable, and workflow primitives fail fast inside step bodies.

  - `cancel()` on a `failed` run is now a no-op, like on `completed`/`cancelled`/`dead`: it returns the current state, never rewrites the run to `cancelled`, and never cascades to the run's children. Previously cancelling a failed run relabelled it and cancelled its live children — e.g. the next queued chat turn an agent queue had already started as a child of the turn that failed. `cancelWhere` inherits the fix.
  - The engine's implicit wake-ups (a delivered signal or child completion, a late step result, a due timer, a redelivered dispatch, a queue-slot wake) no longer re-drive a `failed` run. Only an explicit retry does: `requeue` (dashboard retry) or a direct `resume(runId)` call.
  - New `NestedWorkflowCallError` (a `FatalError`, code `nested_workflow_call`): calling a ctx primitive (`ctx.startChild`, `ctx.child`, `ctx.step`, `ctx.sleep`, `ctx.sideEffect`, …, or a `MyWorkflow.start()`/`.execute()` static through the ambient ctx) from inside a `ctx.localStep`/`ctx.transaction`/`ctx.sideEffect`/`ctx.now` body now throws at the call site. Before, the nested call wrote a journal entry that replay never reproduces, and the run failed later with a `NonDeterminismError`. Journals recorded before this change (where the nested entry is already at that position) still replay unchanged. The thin worker's `WorkflowContext` has the same guard.
  - Dispatched `@Step` handlers run outside the ambient workflow ctx, so in-process transports behave like remote workers: `MyWorkflow.start()` in a handler starts a top-level run and does not write into the suspended parent's journal.

## 0.10.0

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

## 0.9.0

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

## 0.8.0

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

## 0.7.1

### Patch Changes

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

## 0.7.0

### Minor Changes

- 54dc0af: Class-first workflow API: `@Workflow` classes extending the new `DurableWorkflow` base gain `MyWorkflow.start(input)` (fire-and-forget — `engine.start` outside a workflow, a parent-linked `ctx.startChild` inside one) and `MyWorkflow.execute(input)` (run-and-await the typed output — `ctx.child` inside, start + wait-until-terminal outside), with input/output inferred from the subclass's own `run` signature. Powered by a new ambient workflow context (`AsyncLocalStorage`) the engine and the thin worker install around every body execution (`currentWorkflowCtx()`), per-class engine bindings written by the registrar at boot (`bindWorkflowClass`), and `waitForRun`'s new `until: 'terminal'` option.

## 0.6.0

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

- ecce3ca: Add `startRun(connection, opts)` function (P4 — tenant worker → control plane). Publishes a `StartRunMessage` onto `<effectivePrefix>-start-run` using BullMQ, supporting the namespace-prefix rule via the new `effectivePrefixOf` helper. Also exports `effectivePrefixOf` and `startRunName` from `runner-core` for callers that need to compute names directly.
- b7c63a5: `runRedisWorker` accepts a new `tenant` option, DISTINCT from `prefix` (the transport prefix is
  untouched — typically shared with the operator control plane). Only the worker GROUP it
  registers/heartbeats under is derived via `tenantGroup(group, tenant)`
  (`@dudousxd/nestjs-durable-core`): `undefined`, `''`, or `'default'` stays byte-identical to the
  bare `group` (production unchanged); any other tenant becomes `<group>@<tenant>`, so an
  operator's `listWorkerGroups()`/`resolveRemoteByConvention` can route that tenant's runs to this
  worker instance. `tenantGroup` is now also re-exported from `@dudousxd/nestjs-durable-core`'s
  package root (it was previously only an internal module).
- de58581: Uniform durable start for tenant apps. `engine.start(...)` is now identical across topologies: a
  tenant worker (no store) resolves the same `WorkflowEngine` token to a store-less `DurableStartClient`
  that transparently publishes a start-run message to the control plane instead of touching a DB.
  `searchAttributes` now ride the start-run path (`StartRunMessage` → `startRun` → the created run), so a
  tenant start carries the same queryable data a local start does. Store/driver-bound ops on a tenant
  worker (`cancel`/`deleteRun`/`resume`/`waitForRun`/`signal`/`signalWithStart`/`publishEvent`) throw a
  clear tenant error (the operator owns them). No app-facing `start_run` call is introduced.

## 0.5.0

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

## 0.4.0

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

- e228dcd: Add a `concurrency` option to every worker surface (BullMQ Worker concurrency). Defaults to 1
  (unchanged), so a fanned-out batch — e.g. the N remote steps of a `gather` — can run in parallel
  instead of serially. Available on `BullMQTransport({ concurrency })`, `runRedisWorker({ concurrency })`,
  the NestJS in-app worker (`concurrency`), and the multi-group worker module (`concurrency` +
  per-group `concurrencyByGroup`). The Python SDK gains the same knob (`Worker(concurrency=…)`).
  Total parallelism is `concurrency × replicas`. See `docs/workers-when-to-use.md`.

## 0.3.4

### Patch Changes

- 3f8595f: Uniform dispatch, Phase 3: an opt-in in-app worker, plus the single-context-contract guarantee that makes it safe. The default is NOT flipped — group-routed dispatch stays strictly opt-in.

  **`@dudousxd/nestjs-durable` — in-app worker (opt-in).** `DurableModule.forRoot({ ..., inAppWorker: { group, connection } })` turns one Nest app into both roles: every discovered `@Workflow` is registered GROUP-SERVED (its turns are dispatched to the app's own `group` over the transport via a `RemoteWorkflowExecutor`, instead of run inline), and a co-located `DurableWorkerRuntime` consumes that group (`runRedisWorker`) and replays the SAME discovered TS bodies; `@DurableStep` handlers register on the same runtime. This is the uniform-dispatch "one app, both roles, own group" shape — every turn pays a broker round-trip even though the worker is the same process. It requires a workflow-task transport (BullMQ) and fails fast otherwise. Strictly additive and isolated: the providers are inert when `inAppWorker` is unset (the binding resolves to `null`, the bootstrap no-ops), so a plain `DurableModule` and the inline fast path are byte-for-byte unchanged. New exports: `DurableInAppWorkerOptions`, `InAppWorkerBootstrap`, and the `IN_APP_*` tokens (incl. `IN_APP_RUN_REDIS_WORKER` for testing without Redis).

  **`@dudousxd/durable-worker` — the one-contract guarantee.** The inline runtime (`createWorkflowCtx`, store-coupled) and the replay runtime (`WorkflowContext`, store-less) are two intentionally distinct implementations of ONE `WorkflowCtx` contract; they must agree wherever the contract is observable or a run checkpointed on one and resumed on the other corrupts. New conformance specs pin that: (a) the full inline `WorkflowCtx` surface exists on `WorkflowContext` — the exact drift that surfaced as the `durable-worker.module.ts:76` typecheck failure when `ctx.upsertSearchAttributes` was added to the contract but a stale build of the replay runtime lacked it (now resolved); and (b) both runtimes allocate identical seqs and record identical `(seq, name, output)` for local steps across a suspend, plus the unbounded-wait one-seq rule. An end-to-end spec proves "engine + worker in one app, own group" through the REAL `RemoteWorkflowExecutor` + `WorkflowWorker` over a transport seam, across complete / suspend-resume / recovery / cancel.

  **Default not flipped (deliberate).** Benchmarked the per-turn cost: an in-process (loopback) hop is within noise of zero, but over a real BullMQ/Redis broker each turn costs ~4–6 ms (local Redis, serialized) and that multiplies by a workflow's turn count and grows on networked/loaded production Redis. Flipping the default would also break every consuming app not configured with a workflow-task transport + in-app worker. So uniform dispatch ships opt-in; flipping the default would additionally require engine-level default-group resolution in `execute()`/`resume()` (the highest-risk, replay-path change) and is left for a future, separately-benchmarked phase.

## 0.3.3

### Patch Changes

- 0e55a3f: Propagate a step handler's `retryable` verdict on the thin-worker path. `toError` (used by `StepWorker.processTask`) copied `message`/`code`/`stack` off a thrown `Error` but dropped `retryable`, so a thin worker that threw a non-retryable error (e.g. `Object.assign(new Error('declined'), { retryable: false })`) was retried anyway — inconsistent with the in-process/transport path (`runStepHandler` in core's `protocol.ts`), which honours it. `toError` now carries `retryable` onto the wire `StepError` when present, so the engine's durable retry (`existing.error?.retryable !== false`) respects a worker's "don't retry this" verdict.

## 0.3.2

### Patch Changes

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

## 0.3.1

### Patch Changes

- 27e79cc: Ship `@dudousxd/durable-worker` as a dual ESM + CJS build (was ESM-only).

  A NestJS app compiled to CommonJS (SWC's default) reaches this package through
  `@dudousxd/nestjs-durable`'s `DurableWorkerModule`, which `require()`s it. With an
  ESM-only `exports` (no `require`/`default` condition), that `require` threw
  `ERR_PACKAGE_PATH_NOT_EXPORTED` at boot → CrashLoopBackOff for any CJS consumer.
  The package now publishes `dist/index.cjs` + `dist/index.js` with matching
  `import`/`require` export conditions (mirroring `@dudousxd/nestjs-durable`), so both
  CJS and ESM consumers load it. No API change.

## 0.3.0

### Minor Changes

- 31b1389: Track A liveness-rearm: a per-run heartbeat that lets a remote workflow `advance` self-heal a dead worker without re-driving a live (slow) one.

  - **core:** new opt-in `WorkflowEngineDeps.remoteAdvanceSilenceMs`. When set, the engine wraps the remote workflow `advance` in a heartbeat-rearmed deadline keyed by `runId`: each run-scoped `Heartbeat` (a beat with no `stepId`) rearms the window, and only a genuinely-silent worker trips `RemoteWorkflowTimeout` → lease released → recovery re-drives. This closes the duplicate-side-effect hazard of a fixed `RemoteWorkflowExecutor` `timeoutMs` (which can fire mid-step on a still-working worker). Default unset = prior unbounded await — no behavior change. `Heartbeat.stepId` is now optional to carry run-scoped beats. Internally, the per-step liveness helper was generalized into a single `awaitWithLivenessDeadline` reused by both the step and workflow paths.
  - **durable-worker:** the Node workflow worker now emits a run-scoped heartbeat on the shared `<prefix>-heartbeat` channel while replaying a turn (immediate + every 5s, cleared on settle), so an engine configured with `remoteAdvanceSilenceMs` keeps a slow-but-alive worker alive instead of re-driving it.

## 0.2.0

### Minor Changes

- 256b8c3: Add a **thin Node/NestJS worker** — a control-plane-less worker (the Node analog of the Python `durable-worker`), so a plain Node/NestJS service can be a pure worker with no store, no engine, no recovery, and no dashboard. The single control-plane engine remains the sole owner of state; N thin workers (Python and now Node) just consume tasks → run handlers / replay workflow bodies → return `StepResult`/`WorkflowDecision` over BullMQ.

  New package `@dudousxd/durable-worker`:

  - `WorkflowContext` — `implements WorkflowCtx`, so a `@Workflow` body written against the engine's authoring API runs unchanged on the thin worker (history → commands replay). Wire-expressible ops (`step`, `call`, `sleep`, `waitForSignal`, `child`, `all`, `now/random/uuid`, plus a `gather` extension) are supported; ops needing engine/store features (`transaction`, `callEntity`, `webhook`, `setEvent`, `onUpdate`, `patched`, `task`, `continueAsNew`, `sleepUntil`, `waitForEvent`, fire-and-forget `startChild`) throw `UnsupportedOnThinWorker`.
  - `WorkflowWorker.processTask` / `StepWorker.processTask` — pure, transport-free decision/result producers.
  - A BullMQ runner that consumes the engine's task queues and returns decisions/results (queue names match `@dudousxd/nestjs-durable-transport-bullmq` exactly).

  `@dudousxd/nestjs-durable` gains `DurableWorkerModule.forRoot({ connection, groups })`: discovers `@Workflow`/`@DurableStep` providers and runs them on the thin worker runtime + BullMQ runner — a NestJS worker process with no `WorkflowEngine`/store bound. A conformance test proves the same `@Workflow` produces identical output and ordered `(seq, name, kind)` on the engine and the thin worker.
