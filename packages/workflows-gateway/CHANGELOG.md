# @dudousxd/nestjs-durable-workflows-gateway

## 1.0.1

### Patch Changes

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

## 1.0.0

### Major Changes

- [#503](https://github.com/DavideCarvalho/nestjs-durable/pull/503) [`8b7c3bf`](https://github.com/DavideCarvalho/nestjs-durable/commit/8b7c3bff743db21c755b38b60b98cbb5486b9a7c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Refresh dependencies to their latest versions and promote every package still at 0.x to 1.0.0.

## 0.2.0

### Minor Changes

- [#458](https://github.com/DavideCarvalho/nestjs-durable/pull/458) [`196b2d2`](https://github.com/DavideCarvalho/nestjs-durable/commit/196b2d26006898943468ced8336bde3ae128caf4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Require Node.js 24 or newer: `engines.node` is now `>=24` (was `>=20`, `>=22`, or unset). CI tests on Node 24 and 26, and builds and releases on Node 24. Upgrade Node, then the packages.

  Removed, with no alias (see the docs' Upgrading page):

  - `@dudousxd/nestjs-durable-core`: `RunSchedulesOptions.sleep`, which was no longer called, and the `InternalWorkflowCtx` type (use `WorkflowCtx`).
  - `@dudousxd/nestjs-durable`: `@DurableStep` (use `@Step`), `@OnEvent` (use `@OnDurableEvent`), and `@Workflow({ inputSchema })` (use `input`).
  - `@dudousxd/nestjs-durable-dashboard`: `RUN_GATEWAY`.

  Still exported, deprecated, because published releases of sibling packages import them: `RUN_GATEWAY` from `@dudousxd/nestjs-durable` (it is the `RunGateway` class), and `STATE_STORE`, `TRANSPORT` and `DURABLE_OPTIONS` from `@dudousxd/nestjs-durable-core` (`DurableModule` binds them to the same instances as the `*_CANONICAL` tokens). New code should inject `RunGateway` and the `*_CANONICAL` tokens.

  Fixed: the dual ESM/CJS packages could publish without `index.d.cts`. Their ESM and CJS tsup builds run in parallel, and the cleaning one's declaration step deleted the other's output. `dist` is now cleaned once, before both builds. `@dudousxd/nestjs-durable-eslint-plugin` exports `meta` as a named export too, so an ESM `import durable from …` of the CommonJS plugin carries it.

## 0.1.0

### Minor Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`34342e2`](https://github.com/DavideCarvalho/nestjs-durable/commit/34342e2dcd808307e5d817f3a061db61e5c45068) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The durable dashboard over the official `@nestjs/workflows` engine. New package `@dudousxd/nestjs-durable-workflows-gateway`: `DurableWorkflowsGatewayModule.forRoot()` binds `RunGateway` to `WorkflowClient` (list, detail with the journal as a timeline, children, waits, status counts, retry, cancel = `client.cancel`, plain cancel = `client.terminate`, fix-and-replay) and `WorkflowEvents` (live updates).

  Core: `DurableTopology` gains optional `engine` and `capabilities` (`ConsoleCapabilities`: a `false` key marks a console feature the gateway cannot serve). Dashboard: the SPA hides what a gateway marks unsupported (search-attribute, tag, namespace and origin filters, Continue, Re-dispatch, republish, schedules, workers) and shows the engine in the header. Durable's own gateways send no capabilities, so nothing changes for them.
