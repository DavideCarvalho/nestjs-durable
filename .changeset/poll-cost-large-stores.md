---
"@dudousxd/nestjs-durable-core": minor
"@dudousxd/nestjs-durable": patch
"@dudousxd/nestjs-durable-testing": minor
"@dudousxd/nestjs-durable-store-drizzle": minor
"@dudousxd/nestjs-durable-store-mikro-orm": minor
"@dudousxd/nestjs-durable-store-prisma": minor
"@dudousxd/nestjs-durable-store-typeorm": minor
"@dudousxd/nestjs-durable-workflows-gateway": patch
---

Polling, listing, clean-up and boot on a store with many runs, and two signal races. No breaking change; safe to roll out across instances of mixed versions. Measured results are in `bench/results.md`.

- Fixed: two concurrent signals for one token could both take the same waiter (or the same buffered payload) on TypeORM, MikroORM and drizzle on SQLite, and one payload was lost; on Prisma one of the two calls threw. The row's delete now decides who takes it, as on drizzle on Postgres.
- Fixed: two runs starting to wait on one token at the same moment failed one of them on TypeORM, and on Prisma with MySQL.
- Fixed: the execution-timeout sweep no longer overwrites the outcome of a run that settled after it was listed.
- A poll with nothing to do costs the same however many runs are in flight: the timeout sweep lists only overdue runs, the blocked-run look only due ones, and the `ctx.waitForRun` sweep asks which runs finished in one statement instead of two per run.
- `workerHealth` (the console's workers view, a metrics scrape) and `purgeRuns` read in batches instead of once or twice per run.
- New index for the newest-first run listing on every store, and on Postgres one for the waiter lookup each settling run makes. `autoSchema` adds them (on Postgres without blocking writes). Prisma, and drizzle on SQLite: add them with a migration; the Prisma and Drizzle store pages list them, one of them for Postgres only. Nothing breaks without them.
- Booting on a schema that is current takes no lock on the durable tables (drizzle on Postgres, TypeORM). It used to wait for every open write transaction and hold up new writes meanwhile.
- `trackStepStart: { afterMs }`: checkpoint `running` only a local step still running after that long, on a store with `insertCheckpointIfAbsent`. The default stays `true`.
- `StateStore` gains optional `listFinishedRunIds`, `listPendingStepGroups` and `listCheckpointsByNamePrefixOfRuns`, and `RunQuery` gains `createdBefore` and `wakeBefore`. A custom store without them keeps working.
