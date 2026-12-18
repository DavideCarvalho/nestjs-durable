---
"@dudousxd/nestjs-durable-core": minor
"@dudousxd/nestjs-durable-testing": minor
"@dudousxd/nestjs-durable-store-drizzle": minor
"@dudousxd/nestjs-durable-store-mikro-orm": minor
"@dudousxd/nestjs-durable-store-prisma": minor
"@dudousxd/nestjs-durable-store-typeorm": minor
"@dudousxd/nestjs-durable-transport-db": patch
"@dudousxd/nestjs-durable-transport-bullmq": patch
---

Performance, on every store, dialect and transport. No stored-format change, no breaking change; safe to roll out across instances of mixed versions. Measured results are in `bench/results-1x-optimization.md`.

- Engine: a fresh local step reads no checkpoint; a turn's settle releases its lease in the same write; a post-turn re-drive waits for a result settling on the same instance instead of racing it; a run leased for its turn by `runPending` is not leased again; a turn's wake reads ride its lease take and its post-suspend look.
- `StateStore` gains two optional methods, `tryLockRunAndGetWithEvents` and `listEventIdsAndSettledSeqs`, used when a store has them (all four bundled stores do, on every dialect). The shared store contract in `@dudousxd/nestjs-durable-testing` covers them.
- SQLite: settle-and-read, insert-if-absent and batched claim on all four stores. drizzle and MikroORM run the per-step statements as constant SQL on cached better-sqlite3 prepared statements; Prisma as constant raw SQL (its query compiler skipped). A Prisma/SQLite run read now handles a JSON column holding a scalar.
- MikroORM on MySQL: the per-step statements as constant SQL on the ORM's own mysql2 pool, written exactly as the ORM writes them; the checkpoint upsert no longer reads the row back. Off when MikroORM logs queries, inside a MikroORM transaction, and with an `onCreateConnection`/`onReserveConnection` hook or a password callback.
- `transport-db`: a worker runs a fresh claim without re-checking it, settles in one statement on Postgres, and retries a task insert or a settle rolled back as a deadlock (MySQL).
- `transport-bullmq`: a step that settles within a second announces no start.
