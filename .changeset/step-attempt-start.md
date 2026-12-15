---
"@dudousxd/nestjs-durable-core": minor
"@dudousxd/nestjs-durable-store-drizzle": patch
"@dudousxd/nestjs-durable-store-prisma": patch
"@dudousxd/nestjs-durable-store-typeorm": patch
"@dudousxd/nestjs-durable-store-mikro-orm": patch
"@dudousxd/nestjs-durable-transport-bullmq": patch
"@dudousxd/nestjs-durable-testing": patch
---

Each attempt of a dispatched step is recorded as it starts, so a step whose worker died mid-run shows the attempt it lost. Before, a step's `startedAt` was written only when its result landed, from the attempt that produced it, and a stalled job redelivered to another worker still read `attempts = 1`: a first attempt killed by a deploy looked like minutes of queue wait.

- core: a worker announces an attempt before it runs the handler (`StepStart`, sent through the new optional `Transport.publishStepStart` / `onStepStart`; `runStepHandler` takes the announcer as a third argument). The engine records it on the step's `pending` checkpoint with `applyStepStart`: the first start of the row's current attempt sets `startedAt` and adds an `info` `step.attempt.started` event (`data: { attempt, worker }`); a second start of the same attempt (the first one was interrupted) adds one to `attempts`, moves `startedAt` to the new start, and adds a `warn` `step.attempt.interrupted` event (`data: { attempt, startedAt }` of the interrupted one) before the new `step.attempt.started`. A duplicate notice, a start of an older dispatch, or one for a settled step changes nothing. The new optional `StateStore.recordStepStart` applies it atomically; without it the engine reads the row and writes it back with `saveCheckpointIfPending`. A result's `events` are now added after the ones its `pending` row already had (the attempts' trail, a lost dispatch's `step.redispatched`) instead of replacing them, in `settleResultsIfPending` and the engine's own settle (`mergeSettledEvents`); events a codec stores encoded are still replaced. The in-memory transport announces starts, and the in-memory store has `recordStepStart` with `roundTripMethods`.
- store-drizzle (Postgres): `recordStepStart`, under a row lock; the settle appends a result's events. The core peer floor rises to 0.108.0.
- store-prisma, store-typeorm, store-mikro-orm: the settle appends a result's events to the stored ones, on Postgres and MySQL.
- transport-bullmq: `publishStepStart` / `onStepStart` on a `<prefix>-step-starts` queue; a task worker announces each attempt with its `instanceId` before it runs the handler, and only while an engine consumes that queue (checked at most every 5 s), so an older engine never leaves the jobs to pile up.
- testing: the StateStore contract covers `recordStepStart` and the settle keeping the stored events.
