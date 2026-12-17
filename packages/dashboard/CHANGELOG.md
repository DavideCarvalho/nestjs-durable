# @dudousxd/nestjs-durable-dashboard

## 1.0.1

### Patch Changes

- [#506](https://github.com/DavideCarvalho/nestjs-durable/pull/506) [`5c190e7`](https://github.com/DavideCarvalho/nestjs-durable/commit/5c190e7cfb9f4886ad47c3fb701273b0f320f3f1) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Singleton queue controls and visibility:
  
  - `singleton.limit` may be `0` (static or answered by a dynamic limit): no new run is admitted until it grows, and holders keep their slots. A pool scaled down to zero machines can say so. `singletonAdmissionTags` accepts `0`, so every bundled store does too.
  - `singleton.maxQueueDepth` accepts a function, `(key, input) => number | Promise<number>`, resolved on each start (`resolveSingletonQueueDepth` is exported). A schedule or a remote start carries the depth resolved then; an announcement states none.
  - `engine.singletonQueue(workflow, key)` reports a key's holders, waiters, the oldest waiter with how long it has waited, and the limit.
  - New engine event `singleton.admitted` (key in `name`, wait in `queueMs`) when a waiting run takes a slot. It is counted by `collectMetrics` (`durable_singleton_admitted_total`, `durable_singleton_wait_ms_sum`) and `attachDurableMetrics` (`singletonWaitMs`), and tagged `singleton:<key>` by the Telescope watcher.

## 1.0.0

### Major Changes

- [#503](https://github.com/DavideCarvalho/nestjs-durable/pull/503) [`8b7c3bf`](https://github.com/DavideCarvalho/nestjs-durable/commit/8b7c3bff743db21c755b38b60b98cbb5486b9a7c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Refresh dependencies to their latest versions and promote every package still at 0.x to 1.0.0.

## 0.70.1

### Patch Changes

- [#500](https://github.com/DavideCarvalho/nestjs-durable/pull/500) [`53c236a`](https://github.com/DavideCarvalho/nestjs-durable/commit/53c236a82a82b243807307feb13db392b5a5fdd0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Accept `@nestjs/authorization` 1.0: the optional peer range is now `^0.1.0 || ^1.0.0`.

## 0.70.0

### Minor Changes

- [#479](https://github.com/DavideCarvalho/nestjs-durable/pull/479) [`2469e63`](https://github.com/DavideCarvalho/nestjs-durable/commit/2469e6327a954615dc1698ae520b61d2e58de15f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Schedules declared on a `DurableModule` tenant (a `connection`, no `store`) now fire. A tenant worker announces its app's `schedules` on its worker descriptor (`WorkerDescriptor.schedules`, under the partition or its tenant token), and the control plane adopts them as persisted schedules with id `app:<partition>:<key>`, namespace `<partition>` and tag `schedule:announced` (`WorkflowEngine.syncAnnouncedSchedules`, run by the timer poll every 15 s; `announcedSchedules` option, on by default). Replicas announcing the same set are a no-op; on a key two deploys disagree on, the newer worker wins; a schedule no live worker announces any more is paused after `graceMs` (10 min), never deleted, and resumed if announced again. An adopted schedule fires through the tenant start path: with no live worker of the app its run waits `blocked` (`no_live_worker`) instead of the window being lost, and later windows fold into that waiting run. The console's Schedules page labels announced schedules with their app, and pause, resume and run now work on them. `ScheduleClient.tick` and `nextFireAt` take an optional `tag` filter.

## 0.69.0

### Minor Changes

- [#477](https://github.com/DavideCarvalho/nestjs-durable/pull/477) [`f32eaf6`](https://github.com/DavideCarvalho/nestjs-durable/commit/f32eaf6b47385891a9dbcdc7916de58040f6dcae) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Federated console: one durable console on a central app shows the runs of several apps, each kept in its own store and executed by its own engine. `DurableDashboardModule.forRoot({ federation: { apps } })` adds an app switcher, with the selected app in the URL (`?app=<name>`, sent to the API as the `x-durable-app` header); every read and action of a request is served by that app's gateway, and an `authorize` `apps` grant names the apps a viewer may select. `federatedAppGateway({ store, transport, tenantToken? })` from `@dudousxd/nestjs-durable` builds that gateway: it reads the app's store (a read-only handle is enough) and sends cancel, retry, continue, retry-with-input, redispatch, republish, signal and schedule pause/resume/trigger to the app over its broker as run requests, which the app's own engine executes; live tails listen on the app's control channel. The run-request protocol gains `signal` and `schedule` requests, scoped to the requester's namespace like every other verb, and `RunGateway` gains optional `listSchedules`, `getSchedule`, `scheduleAction`, `signal` and `signalWaiter`, implemented by `StoreRunGateway`.

## 0.68.0

### Minor Changes

- [#476](https://github.com/DavideCarvalho/nestjs-durable/pull/476) [`a462be3`](https://github.com/DavideCarvalho/nestjs-durable/commit/a462be30c0f81e99fe42f2e786891c6c03be5248) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The Runs board's filters now live in the URL, so a filtered view can be shared, bookmarked and reloaded, and Back/Forward step through it: status, tag, namespace, attribute predicates and origin sit in the hash's query (`#?status=failed&tag=vip`, `#/run/<id>?status=failed`), read and written with nuqs through the console kit's hash adapter. A value at its default is left out, so existing `#/run/<id>` links open as before, and the filters still survive a trip to Workers and back.

## 0.67.0

### Minor Changes

- [#475](https://github.com/DavideCarvalho/nestjs-durable/pull/475) [`b8f33f6`](https://github.com/DavideCarvalho/nestjs-durable/commit/b8f33f6ef7a25415a38456655514a0775a67aca2) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - New `BullMQTransport` option `taskQueues: 'grouped'`: every step handler of a partition shares one queue (`<prefix>-taskgroup`, or `@<partition>`), the AdonisJS durable lib's grouped queue, consumed by one Worker that routes by the job's routing token, instead of one queue, Worker and blocking connection per handler. Each handler keeps its own concurrency limit (fixed or adaptive) through an in-process limiter, and priority, step timeouts and stalled recovery are unchanged. The default stays `'per-handler'`. `taskQueueDrain` (on by default with `'grouped'`) keeps consuming the other layout's queues of served handlers until they are empty, checked once a minute with one batched `EXISTS` while they are empty, so switching layouts in either direction loses no job. `GroupHealth` gains optional `queue`, `queueDepth`, `depthSampled` and `drainingDepth`, and the dashboard counts a shared queue once per partition. With 85 handlers, idle Redis load drops from 43.6 to 1.5 commands/s and connections from 179 to 9.

## 0.66.0

### Minor Changes

- [#471](https://github.com/DavideCarvalho/nestjs-durable/pull/471) [`1382dff`](https://github.com/DavideCarvalho/nestjs-durable/commit/1382dffc37594a913d42a03a2b666d74d194a03c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Console `apps` grant: `authorize` may return `{ allowed: true, apps: '*' | string[] }`. A list confines the console to those tenant apps (partitions): run listings, counts, facets and filter pickers, run reads and the live tail (another app's run answers 404), every action including bulk ones, worker health (`<name>@<app>` groups) and schedules (by namespace). `/metrics` answers 403 for such a viewer and a workflow's lifecycle page lists only those apps' subscriptions, without its process-wide trigger counts. `'*'` or no `apps` is every app plus the control plane's own runs, as before. `@UseConsoleAuthorize()` now also applies the `ConsoleAppScopeInterceptor` that enforces it.

## 0.65.0

### Minor Changes

- [#470](https://github.com/DavideCarvalho/nestjs-durable/pull/470) [`e819305`](https://github.com/DavideCarvalho/nestjs-durable/commit/e8193054ef40387fb0c1fc6dfa2ea7dc90e7464a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Console kit r3. ⌘K now navigates: it lists every page of the sidebar (Runs, Workers, Schedules; also found by "executions", "nodes", "cron") and every other Aviary console you can open ("Go to Agents", found by "agent" too), matched case- and accent-insensitively and forgiving plural endings, before the cross-console search hits. ⌘K keeps working for pages and consoles when the app doesn't serve `/consoles/search`; the trigger is then labelled "Search". The sidebar spacing matches the authkit admin console (32px nav rows, 69px brand header, left-aligned theme toggle). The kit also gains charts on TanStack Charts (`aviary-kit/charts`: TimeSeriesChart, BarChart, Sparkline, DonutChart) with a themed tooltip on hover and keyboard focus; this console draws no chart yet, so its JS bundle stays the same.

## 0.64.1

### Patch Changes

- [#468](https://github.com/DavideCarvalho/nestjs-durable/pull/468) [`9354fab`](https://github.com/DavideCarvalho/nestjs-durable/commit/9354fab05bf987e3890759a0e2f58cebd9f51fe8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - ⌘K console search now degrades gracefully when the app doesn't serve the search endpoint (a console mounted with `routes: false` and the host's own controllers). A 404/405/501 from `/consoles/search` marks search as not enabled for the page's life: the dialog says "Search isn't enabled in this app." once (never "Nothing found" or a retry loop), the endpoint is not asked again, and the ⌘K trigger and shortcut are hidden (kept for console-local commands). A 404 from `/consoles` keeps the plain brand and is no longer re-requested on every search. Other failures (5xx, network) keep the quiet error line with Retry.

## 0.64.0

### Minor Changes

- [#467](https://github.com/DavideCarvalho/nestjs-durable/pull/467) [`7b82971`](https://github.com/DavideCarvalho/nestjs-durable/commit/7b829719a506e2b85dabb5f8002c0d5985a133d4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `GET workers` follows the console's list wire like the other list endpoints: it answers `{ data: GroupHealth[] }` (was a bare array) and 400 for any query param, since it reads none (`?limit=1` was silently ignored; the 400 says `limit` has no replacement here). `durableClient.workers()` unwraps `{ data }`, so the Workers page, the runs board and the spans timeline are unchanged.

## 0.63.0

### Minor Changes

- [#466](https://github.com/DavideCarvalho/nestjs-durable/pull/466) [`83b5b0b`](https://github.com/DavideCarvalho/nestjs-durable/commit/83b5b0bd489ec7c3e728e315fc64d8d84c7ed59f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Every HTTP list endpoint of the console API now speaks Aviary's list wire (`filter[field]=v` / `filter[field][op]=v`, `page` + `size`, `{ data, meta }`). The old spellings are removed, not aliased.

  - `GET runs`: filters are `filter[status]`, `filter[workflow]`, `filter[namespace]`, `filter[tag]`, `filter[origin]` (one value, `a,b` or `[]` for a set, or `[eq]`/`[in]`), `filter[unattributed]=true`, and `filter[attr.<key>][eq|ne|gt|gte|lt|lte|in]`. Paging is `page` (default 1) and `size` (default 100, at most 500); the answer is `{ data, meta: { total, perPage, currentPage, lastPage, firstPage } }`, with `total` from the facet aggregate. `sort` accepts only `-createdAt`. An unknown field, an unsupported operator or a bad `page`/`size` is a 400. The flat `?status=`/`?tag=`/`?attr=key:op:value`/`?unattributed=`, `limit`/`offset` and the structured `filter[where][...]` form are gone. Filtering still runs through `@dudousxd/nestjs-filter`'s `RunFilter`.
  - `GET runs/facets` takes the same filters and answers `{ data: RunFacetRow[] }`.
  - `GET runs/values` keeps `groupByCount[...]`; its scope filters use the `filter[...]` wire above.
  - `GET runs/:id/fans/:group` takes `page`/`size` (default 100, at most 500) and `filter[failed]=true`, and answers `{ data, meta }` (was `{ items, total }`). The ETag is unchanged.
  - `GET schedules` takes `filter[namespace|workflow|tag|paused]` and `size` (default 200, at most 1000), and answers `{ data }`. It is not paged: the store cannot count schedules and their soonest-due order moves on every fire.
  - `POST bulk/:action` takes the same `filter[...]` params as `GET runs`.
  - Every one of these answers 400 for a query param it does not read (`limit`, `offset`, `cursor`, a bare `?status=`, `where[...]`, paging on `facets` / `bulk`, …), naming the replacement where there is one, instead of ignoring it.
  - The client sends an attribute `in` set as repeated `filter[attr.<key>][in][]=` params, so a value holding a comma stays one value.

  The `./client` follows: `durableClient.runs()` takes `{ page, size }` and returns `OffsetPage<WorkflowRun>`, `fanMembers()` takes `{ page, size, failed }` and returns `{ data, meta }`, and `facets()` / `schedules()` unwrap `{ data }`. `RunFilter` no longer has `@FilterFor` methods and the API controller no longer binds `ApplyFilterInterceptor`. The Runs page loads more by `page`.

## 0.62.0

### Minor Changes

- [#465](https://github.com/DavideCarvalho/nestjs-durable/pull/465) [`041a094`](https://github.com/DavideCarvalho/nestjs-durable/commit/041a0947b30fc7dfeec19720772c79b685138a1e) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The console moves onto the shared Aviary console kit: a sidebar shell (console switcher, MONITOR · Runs / Workers and OPERATIONS · Schedules, signed-in user, light/dark toggle, sign-out), a topbar with ⌘K, bundled Sora + JetBrains Mono, Tailwind 4 + React 19, skeletons, error boundaries and empty states on every page, light mode, and a phone-width drawer. Workers and Schedules are now pages (metric cards + tables) instead of header popovers; bulk retry/cancel asks for confirmation first.

  ⌘K searches each console on its own and streams the groups in as they answer (`GET <api>/consoles/search?q=&console=<id>` answers for one console). New `DurableDashboardModule.forRoot` options feed the sidebar footer: `viewer: (request) => ({ label, email?, role? })` (default: `request.user` read structurally) and `signOut: '/path' | { href } | { action, csrfToken? } | false` (default: the `account.signOut` an account console announces on the Aviary consoles registry). `DurableUiControllerBase.index()` is now async: a host subclass that overrides `index()` must make its override async too (`async index(request?): Promise<string>`).

## 0.61.1

### Patch Changes

- [#463](https://github.com/DavideCarvalho/nestjs-durable/pull/463) [`a19c47d`](https://github.com/DavideCarvalho/nestjs-durable/commit/a19c47dd9e6a765e237fdfb21ef799df6320fff6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `anyAuthorize` keeps a `redirectTo` from any form. Before, when an earlier form answered `unauthenticated` without one (a guest with no token, in `anyAuthorize(authorizeByToken(...), SessionAuthorizer)`), the console answered a bare 401 and ignored a later form's redirect to the sign-in page.

## 0.61.0

### Minor Changes

- [#462](https://github.com/DavideCarvalho/nestjs-durable/pull/462) [`93989eb`](https://github.com/DavideCarvalho/nestjs-durable/commit/93989eb5e74fe9cdb0084c8050e7ad2a68398e7f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Global search across the Aviary consoles. With another console mounted, Ctrl/Cmd+K (or "Search all
  consoles" in the switcher menu) searches every console the viewer may open. Here it finds a run by id
  and workflows by name. The endpoint is `GET <api>/consoles/search?q=`: 300 ms and 5 hits per console,
  and `partial: true` when a console didn't answer in time. A registry entry can now carry
  `search(context, q, limit)`.

  While the switcher runs another console's `authorize` (or `search`), the request carries
  `aviaryProbe: true`, so an authorizer that writes audit logs can skip those checks.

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

## 0.60.0

### Minor Changes

- [#461](https://github.com/DavideCarvalho/nestjs-durable/pull/461) [`1918363`](https://github.com/DavideCarvalho/nestjs-durable/commit/19183630de82fef6da708c2b3051445ae49c6bed) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Global search across the Aviary consoles. With another console mounted, Ctrl/Cmd+K (or "Search all
  consoles" in the switcher menu) searches every console the viewer may open. Here it finds a run by id
  and workflows by name. The endpoint is `GET <api>/consoles/search?q=`: 300 ms and 5 hits per console,
  and `partial: true` when a console didn't answer in time. A registry entry can now carry
  `search(context, q, limit)`.

  While the switcher runs another console's `authorize` (or `search`), the request carries
  `aviaryProbe: true`, so an authorizer that writes audit logs can skip those checks.

## 0.59.0

### Minor Changes

- [#458](https://github.com/DavideCarvalho/nestjs-durable/pull/458) [`196b2d2`](https://github.com/DavideCarvalho/nestjs-durable/commit/196b2d26006898943468ced8336bde3ae128caf4) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Require Node.js 24 or newer: `engines.node` is now `>=24` (was `>=20`, `>=22`, or unset). CI tests on Node 24 and 26, and builds and releases on Node 24. Upgrade Node, then the packages.

  Removed, with no alias (see the docs' Upgrading page):

  - `@dudousxd/nestjs-durable-core`: `RunSchedulesOptions.sleep`, which was no longer called, and the `InternalWorkflowCtx` type (use `WorkflowCtx`).
  - `@dudousxd/nestjs-durable`: `@DurableStep` (use `@Step`), `@OnEvent` (use `@OnDurableEvent`), and `@Workflow({ inputSchema })` (use `input`).
  - `@dudousxd/nestjs-durable-dashboard`: `RUN_GATEWAY`.

  Still exported, deprecated, because published releases of sibling packages import them: `RUN_GATEWAY` from `@dudousxd/nestjs-durable` (it is the `RunGateway` class), and `STATE_STORE`, `TRANSPORT` and `DURABLE_OPTIONS` from `@dudousxd/nestjs-durable-core` (`DurableModule` binds them to the same instances as the `*_CANONICAL` tokens). New code should inject `RunGateway` and the `*_CANONICAL` tokens.

  Fixed: the dual ESM/CJS packages could publish without `index.d.cts`. Their ESM and CJS tsup builds run in parallel, and the cleaning one's declaration step deleted the other's output. `dist` is now cleaned once, before both builds. `@dudousxd/nestjs-durable-eslint-plugin` exports `meta` as a named export too, so an ESM `import durable from …` of the CommonJS plugin carries it.

## 0.58.1

### Patch Changes

- [#457](https://github.com/DavideCarvalho/nestjs-durable/pull/457) [`80d6fb2`](https://github.com/DavideCarvalho/nestjs-durable/commit/80d6fb241dafb73dd26c0873d4387fbfac683457) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Accept `@dudousxd/nestjs-filter` and `@dudousxd/nestjs-filter-client` 2.x as peers (tested against 2.0.1).

## 0.58.0

### Minor Changes

- [#456](https://github.com/DavideCarvalho/nestjs-durable/pull/456) [`b36e098`](https://github.com/DavideCarvalho/nestjs-durable/commit/b36e098f63d94d71cd4b4c905bee8f0a8e401147) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The console registers its reads (runs, a run, fan members, counts, health, workers, schedules, run events) and its run and schedule actions (retry, cancel, continue, signal, trigger, pause) as developer tools on the agent MCP server's dev endpoint, gated by its `authorize` and served through `DashboardService`. New `devTools` option. It joins the Aviary console switcher: `GET <api>/consoles`, a `switcher` field in the page's `durable-dashboard-config` block, and the brand becomes a menu of the consoles the viewer may open. New `anyAuthorize(...forms)`; an allow may name its `caller`.

## 0.57.0

### Minor Changes

- [#452](https://github.com/DavideCarvalho/nestjs-durable/pull/452) [`d2804f2`](https://github.com/DavideCarvalho/nestjs-durable/commit/d2804f263ebebbf9970bcde41da1fcdf7c175a5d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The `ctx.webhook()` callback route (`POST <apiBasePath>/webhooks/:token`) is no longer gated by the console's `authorize`: a third party cannot sign in, and the token in the URL is the secret. A production app with no `authorize` now receives webhook callbacks while its console answers `403`. The guards in `decorators` still apply to the route, and a self-mounted API controller with `@UseConsoleAuthorize()` leaves its inherited webhook route open the same way. On a tenant deployment, operations only the control plane serves (webhook delivery among them) answer `501` with a clear message instead of a `500`: point third-party webhooks at the control plane.

## 0.56.0

### Minor Changes

- [#451](https://github.com/DavideCarvalho/nestjs-durable/pull/451) [`000b19f`](https://github.com/DavideCarvalho/nestjs-durable/commit/000b19f5161887c44a595d9df49835a6ae95af1c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - One `authorize` option decides who may use the console (the SPA, its JSON API, the run stream and the webhook route).

  ```ts
  DurableDashboardModule.forRoot({
    decorators: [UseGuards(AuthenticationGuard)], // runs first
    authorize: { policy: ConsolePolicy, ability: "view" },
  });
  ```

  `authorize` takes a function `(ctx) => boolean | { allowed } | { redirectTo }`, an `@Injectable()` class implementing `ConsoleAuthorizer`, a lazy import of one, an `@nestjs/authorization` `{ policy, ability }`, or a gate name resolved by `@dudousxd/nestjs-authz`. `authorizeByToken({ token })` allows an `Authorization: Bearer` token. A denial answers `403 { error: 'forbidden' }` (an access-denied page for a browser navigation), an unauthenticated result `401 { error: 'unauthenticated' }` (a "Sign in required" page for a browser navigation), and `{ redirectTo }` a `302` for a navigation or a `401` carrying `redirectTo` for an API call. The SPA follows that `redirectTo` and otherwise shows an access-denied screen. With `routes: false`, apply it to your own controllers with `@UseConsoleAuthorize()`, listed above your authentication guard (class decorators apply bottom-up).

  **Breaking:** the production boot refusal is removed (`UNPROTECTED_CONSOLE_IN_PRODUCTION`, `DASHBOARD_PROTECTION_CHECK`), and `decorators` no longer counts as protection. Without `authorize`, the console is open outside production and answers `403` to every request with `NODE_ENV=production`; one warning is logged at boot (also with `routes: false`). Move the access check from `decorators` to `authorize` (for example `Can(ConsolePolicy, 'view')` becomes `authorize: { policy: ConsolePolicy, ability: 'view' }`). The mounted controllers are now always per-registration subclasses, so `app.get(DurableApiController)` no longer finds the mounted instance.

## 0.55.1

### Patch Changes

- [#448](https://github.com/DavideCarvalho/nestjs-durable/pull/448) [`3b6a8f2`](https://github.com/DavideCarvalho/nestjs-durable/commit/3b6a8f22674ebbe7da09f9543b1a3fcf3982c4a9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Accept `@dudousxd/nestjs-filter-client` `>=1.33.0 <2.0.0` instead of exactly `1.33.0`, so an app on a newer filter-client keeps one copy.

## 0.55.0

### Minor Changes

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`f9b72b0`](https://github.com/DavideCarvalho/nestjs-durable/commit/f9b72b0ec5ee49809ec0afcc77986af6a4aa591d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Breaking (0.x minor).** The console is now protected only with NestJS's first-party tools
  (`@nestjs/authentication`, `@nestjs/authorization`), one of two ways, and the dashboard's own
  access-control options are removed.

  - **`decorators`** on `DurableDashboardModule.forRoot` takes class decorators and applies them to
    both mounted controllers (the SPA and its JSON API), like `@nestjs/mcp`'s option, e.g.
    `decorators: [UseGuards(AuthenticationGuard), Can(ConsolePolicy, 'view')]`. Each registration
    that passes it mounts fresh subclasses, so decorators never leak into another registration or
    onto the exported classes.
  - **`routes: false`** mounts no controllers while every provider still registers (the run
    read/action service, the run filter, the SPA's paths). Serve the console from your own
    controllers by extending the new exported bases, `DurableUiControllerBase` and
    `DurableApiControllerBase`, decorated with `@UseGuards` / `@Can`. The bases carry no guards and
    no `Can.Anyone()` mark, so a subclass without a `@Can()` is denied by `AuthorizationModule`'s
    global guard. `decorators` throws at boot when combined with `routes: false`.
  - **Production rule.** With `NODE_ENV=production` (read at boot), a mounted console with no
    `decorators` (an empty array counts as none) fails the boot with an error naming both ways, with
    an example of each. Outside production it is served open, with one warning, and the mounted
    controllers are marked `Can.Anyone()` (the `authorization:can-anyone` metadata, written with no
    dependency on `@nestjs/authorization`) so the official deny-by-default guard does not lock it.
  - **Removed:** `guards`, `dashboardAuth` (session cookie, built-in login page,
    `DurableAuthController`, the session guards, `DashboardAuthOptions` and related types),
    `forRootAsync` (it only existed to build `dashboardAuth` from DI), `token` and the
    `DURABLE_DASHBOARD_TOKEN` env var, `allowUnauthenticated`, the fail-closed gate
    (`DurableDashboardGateGuard` and its exports), and the cookie launcher (the `./react` subpath and
    `openDurableConsole` / `mintDurableConsoleSession` / `durableConsoleSessionUrl` /
    `durableConsoleUrl` / `ConsoleSessionError` from `./client`). `react` / `react-dom` are no longer
    peer dependencies. On a `401` from the API, the SPA now reloads `basePath` so your guard decides
    what happens next.

  Migration:

  | Before                                                  | Now                                                                                                   |
  | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | `guards: [JwtAuthGuard]`                                | `decorators: [UseGuards(JwtAuthGuard)]` (keep `imports` for its dependencies)                         |
  | `dashboardAuth: { ... }`                                | `@nestjs/authentication` + `decorators: [UseGuards(AuthenticationGuard), Can(ConsolePolicy, 'view')]` |
  | `forRootAsync({ useDashboardAuth, ... })`               | `forRoot({ decorators, ... })`; guards get their services by DI                                       |
  | `token` / `DURABLE_DASHBOARD_TOKEN`                     | your own header-checking guard through `decorators`                                                   |
  | `allowUnauthenticated: true`                            | a decorator that states the protection (e.g. `UseGuards(ProxyAuthGuard)`), or `routes: false`         |
  | `openDurableConsole()` / `<OpenDurableConsoleButton />` | link to `basePath`; your guard authenticates the navigation                                           |

- [#444](https://github.com/DavideCarvalho/nestjs-durable/pull/444) [`34342e2`](https://github.com/DavideCarvalho/nestjs-durable/commit/34342e2dcd808307e5d817f3a061db61e5c45068) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The durable dashboard over the official `@nestjs/workflows` engine. New package `@dudousxd/nestjs-durable-workflows-gateway`: `DurableWorkflowsGatewayModule.forRoot()` binds `RunGateway` to `WorkflowClient` (list, detail with the journal as a timeline, children, waits, status counts, retry, cancel = `client.cancel`, plain cancel = `client.terminate`, fix-and-replay) and `WorkflowEvents` (live updates).

  Core: `DurableTopology` gains optional `engine` and `capabilities` (`ConsoleCapabilities`: a `false` key marks a console feature the gateway cannot serve). Dashboard: the SPA hides what a gateway marks unsupported (search-attribute, tag, namespace and origin filters, Continue, Re-dispatch, republish, schedules, workers) and shows the engine in the header. Durable's own gateways send no capabilities, so nothing changes for them.

## 0.54.0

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

## 0.53.0

### Minor Changes

- [#437](https://github.com/DavideCarvalho/nestjs-durable/pull/437) [`b967b54`](https://github.com/DavideCarvalho/nestjs-durable/commit/b967b54f8fc339f62493357e781254662ea05a31) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `@dudousxd/nestjs-filter` is now a peer dependency (`>=1.33.0 <2.0.0`) instead of a pinned dependency, so hosts must install it themselves (`pnpm add @dudousxd/nestjs-filter`), including hosts that do not use the filter library. Filter state lives in that package's module-level AsyncLocalStorage, so when the host app ran a different nestjs-filter version, pnpm installed two copies and every `filter[...]` key on the runs API returned a 500: the runner wrapped the `FilterStateUnavailableException` thrown by `RunFilter` in a `FilterMethodException`. The dashboard now uses the host's copy.

## 0.52.1

### Patch Changes

- [#420](https://github.com/DavideCarvalho/nestjs-durable/pull/420) [`71986d5`](https://github.com/DavideCarvalho/nestjs-durable/commit/71986d5df39662fe59a2dd20472f528cd0b9dbe6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Console ORIGIN facet: the row is now hidden unless at least one run has a named (package) origin, so a deployment where no run carries an origin no longer shows a useless `all N | unknown N`. Runs with no origin are labelled `app` (the app's own workflows) instead of `unknown`, with an updated tooltip, empty-state and run-header wording. The filter kind (`{ kind: 'unknown' }`) and the `?unattributed=true` param are unchanged.

## 0.52.0

### Minor Changes

- [#406](https://github.com/DavideCarvalho/nestjs-durable/pull/406) [`4d9e840`](https://github.com/DavideCarvalho/nestjs-durable/commit/4d9e8406948130b55de0072e1276bbe06666ddd3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Behaviour change:** the console now fails closed in production when no authentication is configured.

  Before, `DurableDashboardModule.forRoot()` / `forRootAsync()` with no `guards` and no `dashboardAuth` served the console (UI and JSON API, including retry/cancel) with no authentication in every environment. Now:

  - With `NODE_ENV=production` (case-insensitive), an unconfigured console answers `403` on every UI and API request, and one error is logged at boot (context `DurableDashboard`) explaining how to configure it.
  - In any other environment it is still served open, and one warning is logged at boot saying it will be denied in production.

  The console counts as configured when any of these is set: a non-empty `guards`, `dashboardAuth` (or a `useDashboardAuth` that returns a config), `allowUnauthenticated: true`, or a token.

  Two new options on `DurableDashboardOptions` and `DurableDashboardAsyncOptions`:

  - `allowUnauthenticated?: boolean` serves the console with no auth from this module, in every environment, and logs a boot warning. Use it when a global guard, a reverse proxy or a private network already protects the mount.
  - `token?: string` (defaults to `process.env.DURABLE_DASHBOARD_TOKEN`) requires every console request to carry the token as `Authorization: Bearer <token>`, `x-durable-token`, or `?token=` on GET/HEAD only, compared in constant time; otherwise `401`. It applies only when neither `guards` nor `dashboardAuth` is configured.

  The gate is the new exported `DurableDashboardGateGuard`. It runs after the `dashboardAuth` session guard and before host `guards`, on the UI and API controllers only; the `/login`, `/session` and `/logout` routes are not gated.

  Migration for production deployments that mount the console with no `guards` and no `dashboardAuth`, before upgrading:

  1. Behind a global guard or authenticating proxy: add `allowUnauthenticated: true`.
  2. Machine access only: set `DURABLE_DASHBOARD_TOKEN` (or the `token` option).
  3. Browser operators: configure `dashboardAuth` or `guards`.

  Apps that already pass `guards`, `dashboardAuth`, or a `forRootAsync` whose `useDashboardAuth` returns a config need no change.

  The guard metadata stamped on `DurableUiController` / `DurableApiController` now includes `DurableDashboardGateGuard` when neither `guards` nor a static `dashboardAuth` is passed. Code that asserted those arrays exactly needs updating.

## 0.51.1

### Patch Changes

- [#404](https://github.com/DavideCarvalho/nestjs-durable/pull/404) [`b687ab6`](https://github.com/DavideCarvalho/nestjs-durable/commit/b687ab6e6f432cde1c16bb1cebad24fd3cae5044) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Correctness fixes ported from the AdonisJS sibling's audit.

  - `ctx.callEntity` and `ctx.signalEntity` are exactly once across replay. A replay of a `callEntity` still waiting for its reply used to send the operation again (two replays applied it three times), and a turn that died after a `signalEntity` dispatch applied it twice. The operation is now stored durably in the entity's buffer, tagged with the caller's `<runId>:<seq>`, before the caller checkpoints, and the entity's run is created with it. `callEntity` records a pending intent first and marks it as sent with a conditional write that never overwrites a reply that already landed. The entity skips a copy re-sent with the same id. The wake-up is a no-op message, so ops stay in arrival order, and a lost wake-up is recovered by the `reconcileMs` sweep.
  - `ctx.webhook().wait()` consumes a callback that arrived before the wait. `engine.signal` buffered it, but the wait never read the buffer, so the run waited forever. The wait now checks the buffer, registers, then checks again, like `ctx.waitForSignal`.
  - The dashboard's `POST webhooks/:token` buffers an early callback when the token's run exists and isn't terminal, and answers with the run's status. It answers `404` for a non-webhook token, an unknown or terminal run, or a wait that already resolved, and buffers nothing for those. Before, every unmatched POST left a buffered row behind and still answered `404`. A duplicate that races a callback resolving the same wait takes its buffered row back and answers `404`.
  - A child moved to `dead` by recovery (`maxRecoveryAttempts`) now notifies its parent right away as a failed child (`ctx.child` throws, `ctx.all`/`allSettled` record it). Before, the parent waited for its reconcile wake.
  - An empty-string namespace is the `default` pool. An engine configured with `namespace: ''` stamps and polls `'default'`, a run started with `{ namespace: '' }` is stamped `'default'`, and a run stamped `''` is no longer refused by a `'default'` engine's resume and decision guards. An unset namespace is still the operator. Every store writes `''` as `'default'`. The Drizzle stores (SQLite and Postgres) also read legacy `''` rows back as `'default'` and match them with every `'default'` filter. On the MikroORM, Prisma and TypeORM stores, rewrite legacy rows once with `UPDATE durable_workflow_runs SET namespace = 'default' WHERE namespace = ''`. Such rows exist only if an engine ran with `namespace: ''` before this release.
  - bullmq: a negative, NaN, infinite or above-2^31-1 `pingIntervalMs` falls back to the default instead of PINGing about every millisecond. A rejecting heartbeat handler is logged instead of becoming an unhandled rejection. When one `onDecision` handler fails, every handler runs to completion and each failure is reported before the decision is redelivered; before, the redelivery ran the others again while they were still running.
  - event-emitter transport: a rejection while processing a task goes to `onError` instead of becoming an unhandled rejection.

## 0.51.0

### Minor Changes

- [#381](https://github.com/DavideCarvalho/nestjs-durable/pull/381) [`b1e3440`](https://github.com/DavideCarvalho/nestjs-durable/commit/b1e34400fb3f2f9e6c51d3a6309efb99f84bcd1a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `GET runs/:id` and `GET runs/:id/fans/:group` send an `ETag` with `Cache-Control: private, no-cache` whenever the gateway can version the response. A poll whose `If-None-Match` still names that ETag gets a bare `304`, and the timeline is never read. The browser adds `If-None-Match` to the console's `fetch` polls by itself and hands TanStack Query the cached body, so the client needs no change. A gateway that cannot version a response (an older operator, a custom store without the aggregates, `?full=true`) answers in full as before.

### Patch Changes

- [#374](https://github.com/DavideCarvalho/nestjs-durable/pull/374) [`c93d44c`](https://github.com/DavideCarvalho/nestjs-durable/commit/c93d44c78869007c993820cc0d2902a79ab1dba7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The console links an onError handler run (`<runId>.onError`) to the run it handles, and a run waiting on its handler reads "awaiting · failure handler <workflow>". `parentRunIdOf` reads `<parent>.onError` too, so the telescope watcher stamps the handler's `parentRunId`.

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

## 0.50.0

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

## 0.49.0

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

## 0.48.0

### Minor Changes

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

## 0.47.0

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

## 0.46.1

### Patch Changes

- 5f17363: `useOpenDurableConsole` stops sticking on `isPending` when the caller navigates

  The launcher left `isPending` set after a successful mint, on the reasoning that the navigation was
  underway and the page was about to be torn down — flipping the button back to idle first shows a
  flicker of "ready to click again" on a document that is leaving.

  That reasoning only holds for the DEFAULT navigation. `OpenConsoleOptions.navigate` is documented as
  the way to "route through your own router, **or to open in a new tab**" — and a new tab leaves the
  launcher page exactly where it was, on screen, with a button now `disabled` forever. The launcher
  worked once per page load; a reload was the only way back.

  Success now clears the flag when the caller supplied a `navigate`, and keeps today's behaviour (and
  the anti-flicker guarantee, plus its `pageshow` counterpart for a back/forward-cache restore) for the
  default. The pinned anti-flicker test now exercises the default navigation, which is the case it was
  always about.

## 0.46.0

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

## 0.45.1

### Patch Changes

- 0f67ad8: Require the filter release that makes the console's own URLs parse

  The console sends its predicates as bracket notation on a GET
  (`filter[where][0][field]=tag`). Express 5 changed its default `query parser` to `simple`, which
  leaves those as literal flat keys — so on NestJS 12 every predicate was dropped in silence: the run
  list answered 200 with every run, unfiltered, and the value pickers came back empty. Fixed in
  `@dudousxd/nestjs-filter@1.32.1`, which this package now requires.

  The dashboard's own tests all passed while that shipped, because each covered one hop: the client
  building a query string, or the controller receiving an already-parsed object. Nothing exercised an
  HTTP layer parsing the one into the other. A new spec boots the console on a real server — with the
  query parser left at its DEFAULT, since a host should not have to configure one — drives it with the
  URLs its own client builds, and asserts the `RunQuery` the gateway receives.

## 0.45.0

### Minor Changes

- 382f34d: The console wires its filter library privately — `filterModule` is gone

  0.44.0 asked hosts that already call `FilterModule.forRoot(...)` to pass
  `filterModule: 'host'`, so the dashboard would not register a second global one. That option should
  never have existed: it made the DEFAULT wrong for exactly the apps most likely to hit it, and wrong
  SILENTLY — a second `forRoot` shadows the first's module options (validation policy, input format,
  page-size ceiling) and adds a second app-wide interceptor that runs every filter in the app twice.
  Nothing fails; the app just quietly stops honouring its own settings.

  The dashboard now provides its own `FilterRunner` and binds `ApplyFilterInterceptor` to its own
  controller, both scoped to its module. It never touches the global registration, so:

  - an app that uses `@dudousxd/nestjs-filter` needs no configuration — its adapter keeps answering for
    its filters while the run gateway answers for the console's, in one process;
  - an app that has never heard of the library needs no configuration either.

  **Remove `filterModule` if you set it** — it was released hours ago and no longer exists.

## 0.44.0

### Minor Changes

- 1171860: The console's tag, tenant and attribute filters are pickers now, and take several values

  They were free-text boxes. An operator had to already know a tenant name or a tag to use one, and a
  typo returned an empty list that reads exactly like "no runs match" — worst of all for search
  attributes, where both the key and the value are data nobody memorises.

  Each control now lists what the runs actually contain, counted server-side over the runs the OTHER
  filters already select: pick a tenant, and the tag picker narrows to that tenant's tags. Every
  control takes several values (ORed within the axis, ANDed across them), and clicking a tag on a run
  row ADDS it to the selection instead of replacing it. Typed text still works — the offered list is a
  bounded top-N, so a rare value can be real and absent, and Enter takes it as typed.

  The predicates themselves are now parsed, validated and translated by
  [`@dudousxd/nestjs-filter`](https://www.npmjs.com/package/@dudousxd/nestjs-filter): the console sends
  its structured wire, `RunFilter` declares the surface, and a `RunQueryAdapter` translates it into a
  `RunQuery` against the run gateway — so it still works on every store adapter AND on a tenant
  deployment with no store at all. A field/operator pair the run store cannot answer is REJECTED by
  name rather than dropped, because a dropped predicate returns a wider result set that looks like a
  successful query.

  Two notes for hosts:

  - `GET runs/values` is new: `?groupByCount[field]=tag&groupByCount[limit]=20` plus the usual
    filters, answering `{ value, count }[]`.
  - If your app already calls `FilterModule.forRoot(...)`, pass `filterModule: 'host'` to
    `DurableDashboardModule.forRoot` so this module registers only its own filter and adapter. That
    adapter is bound to its own token either way, so your global adapter keeps answering for your
    filters and the run gateway answers for the console's, in one process.

  Every existing query-string spelling still works, including the repeated-param form
  (`?tag=etl&tag=nightly` is the flat spelling of a set) and `?attr=tier:in:pro|enterprise`.

## 0.43.2

### Patch Changes

- 4559f11: Add NestJS 12 to the supported peer range

  NestJS 12 ships its core packages as pure ESM and requires Node >= 20.19. These packages are already
  `"type": "module"`, so nothing in the source had to change — but their `@nestjs/*` peer ranges topped
  out at `^11`, which is enough for a host app on 12 to get an unmet-peer warning or, on a strict
  installer, a refused install.

  `@nestjs/common` and `@nestjs/core` now accept `^10.0.0 || ^11.0.0 || ^12.0.0`, and
  `@nestjs/event-emitter` — whose own line jumped straight from 3.x to 12.x to track the framework —
  accepts `^2.0.0 || ^3.0.0 || ^12.0.0`. The dev dependencies moved to the 12.x line as well, so the
  suite that guards the module wiring, the lifecycle hooks and the in-app worker now runs against
  NestJS 12 rather than only claiming to support it.

## 0.43.1

### Patch Changes

- bcd31af: Fix the console's run list rendering with overlapping rows and gaps after a filter change

  Picking a facet — an origin chip, a status, a tag — left the sidebar's run list drawn from stale row
  heights: rows sat on top of each other, gaps opened between them, and the scroll height did not match
  the content. It did not recover on its own.

  The virtualiser was keying its size and element caches by array index while React reconciles the rows
  by `run.id`. A filter change moves surviving runs to new indices without remounting their nodes, so
  no measurement was ever re-attributed: index _n_ kept the height of whichever run used to sit there,
  and every row offset plus the list's total height was computed from those. The same condition arises
  with no filter change at all — the list polls, and a run that starts pushes every row down one index.
  The virtualiser now keys by run id, so a measurement follows the row.

  The list also remounts when the filters change, which starts the new result set at the top instead of
  at an arbitrary offset into a set the operator has never seen, and the loaded page count is now held
  against the filters it was loaded for — so re-scoping costs one request rather than two.

## 0.43.0

### Minor Changes

- 39955d4: The console's run list scrolls infinitely instead of asking for the next page

  The paged list landed with a **show more** button. Scrolling is what an operator is already doing to
  reach the bottom of it, so the button was a second thing to do at the moment the intent was already
  unambiguous. The page now extends itself as the last rows come into view, and the footer says
  `N of TOTAL` with `loading…` while the next one is in flight.

  The load starts a lookahead (12 rows) before the bottom, so the list reads as continuous rather than
  stalling at every page boundary. It is driven off the virtualiser's rendered range rather than a
  scroll handler or a sentinel element — the virtualiser is the only thing that knows which rows are
  on screen while they are still being measured.

  Two guards, and the second is the one that matters: a request is never stacked behind one already in
  flight, and never re-fired at a loaded count it already fired at. A control plane's `total` can sit
  ahead of what its listing returns for a moment — a run settling between the count query and the page
  query — and then the list never reaches the promised count. Without that guard the watcher re-fires on
  every render and walks the page size up until the tab is unusable again, which is the exact failure
  the paging exists to prevent. `shouldLoadMore` is a pure function with a spec covering both, because
  a virtualiser measures real element heights and a DOM with no layout reports every row as zero-high.

  Measured on the scale harness (10,000 runs, 4x CPU throttle): scrolling grows the list 100 → 500 with
  no button; left alone it stays at 100 through 13 polls over 30s; and at 1,000 rows loaded the steady
  state is 0 ms of blocked main thread, 25 rows mounted, 462 DOM nodes.

## 0.42.0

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

## 0.41.0

### Minor Changes

- 0203613: Say which tenant and which library produced a run — and filter by both.

  `/durable` now shows a run's `namespace` and `origin`, and lets an operator narrow by each. The two
  halves are wired differently, on purpose.

  **Tenant** was pure plumbing: `WorkflowRun.namespace` has always held it and `RunQuery.namespace` has
  always filtered on it, but the dashboard never sent one. `GET runs` and `POST bulk/:action` now take a
  `namespace` param, `durableClient.runs`/`bulk` send it, and the sidebar has a tenant box (the tenant
  chip on a run row is a click-shortcut for it, like the tag chips). The default is unchanged and
  deliberately so: no param means EVERY tenant, because read paths are not namespace-scoped and quietly
  scoping them would have hidden other tenants' runs from every existing operator. A blank param is
  treated as absent, so a cleared box does not become an exact match on a tenant nobody has.

  **Origin** needed more than plumbing, because `RunQuery.origin` is an exact-match string and a run
  with no origin matches no value at all. So the origin facet is applied in the browser, over the list
  the console already holds: `all` (the default), one chip per package, and `unknown` — with counts, and
  with the unknown count staying on screen while a package is selected. A store-side facet would have
  reported zero unattributed runs the moment an operator picked a library, which reads as "those runs do
  not exist". An origin filter that comes back empty says which of the two things happened, and offers a
  jump into the unclassified runs. The run detail header states `origin unknown` outright rather than
  omitting it; the server-side `origin` param is wired too, so a bulk action stays scoped to the list it
  was launched from (and the bulk buttons refuse, visibly, under the `unknown` facet — the one filter
  the server cannot be told about).

  `@dudousxd/nestjs-durable-dashboard/client` also exports the origin helpers (`originLabel`,
  `originFacets`, `filterByOrigin`, `emptyRunsNotice`, …) so an embedded run view spells an
  unattributed run the same way the console does: `unknown`, never "app" and never blank.

## 0.40.0

### Minor Changes

- 65a759f: Adopt the shared Aviary console tokens and put the console's primitives on shadcn + Base UI.

  The four Aviary consoles (agent, durable, media, telescope) are meant to read as siblings, and the
  only way that survives four separate repos is a written definition plus honest copies of it. The
  console now carries the canonical token block from `AVIARY-UI.md` — the neutrals it already had,
  plus the `--panel-2` elevated surface and the `--good` / `--warn` / `--bad` / `--live` status set it
  was missing — with a comment naming the source, so the next person copying knows where it came from.
  The status hues in `index.css` are built from those tokens instead of repeating their hex values,
  and the brand accent (logo, primary action, selection ring, background glow) now resolves through
  `--accent` rather than a hard-coded emerald, so changing the accent is one line.

  Adopting `--live` (in flight) settled a disagreement the console had with itself: a running step was
  blue in the run list and in the step badges, but amber in the workflow graph — where amber is
  `--warn`'s job (suspended / awaiting). The graph's in-flight node and its animated edge are now the
  same `--live` blue as everything else that means "a worker is running this right now".

  Tailwind maps shadcn's semantic colour names onto those tokens, so a vendored primitive's
  `bg-background` / `border-border` / `text-muted-foreground` lands on the Aviary neutrals rather than
  shadcn's defaults. The primitives live in `src/app/ui/` (Button, Badge, Input, Tabs, Tooltip,
  Popover, Dialog) and are used across the console.

  Behaviour that changes for the better:

  - The pod / partition / overflow popovers in the header are real popovers: they dismiss on an
    outside click and on Escape, return focus to their trigger, and are portalled, so they can no
    longer be clipped by the header's fixed-width slot.
  - The workers panel toggle is a real tab list — arrow-key navigation, `role="tablist"`, tab/panel
    wiring — instead of three plain buttons.
  - Tooltips are portalled and collision-aware instead of hard-pinned below-right.
  - Fix &amp; replay edits the run input in a proper dialog with a resizable JSON editor. It used to be
    `window.prompt`: a single-line box for a multi-line document, with `window.alert` reporting a parse
    error only _after_ the edit had already been discarded. The dialog keeps the draft and shows the
    parse error inline.

  New explicitly-declared packages: `@base-ui-components/react`, `class-variance-authority`, `clsx`,
  `tailwind-merge`. They are bundled into the shipped SPA and are not part of any published entry
  point, so they are dev dependencies — nothing is added to what a host application installs.

  `preview.html` gains a `?view=console` mode that renders the whole console against a stubbed API, so
  the full screen can be reviewed and screenshotted without a server, a database or a worker.

  The console's accent is unchanged. It is currently the same value as `--good`, which is a real
  ambiguity in a console whose primary information is run status — that is a brand decision, not a
  refactor, so it is flagged rather than made.

  `reflect-metadata` is now declared as a peer dependency. The server entry has always imported it
  (`durable-dashboard.module.ts` line 1) while only listing it as a dev dependency — the same shape as
  the `telescope-ui` incident, just benign in practice because every NestJS host already installs it.
  A new test bundles each published entry with esbuild and asserts that every package the bundler
  actually resolves is declared; that is what found it.

### Patch Changes

- f18b909: Durable console accent moves from emerald `#34d399` to lime `#a3e635`.

  Emerald _is_ `--good`. Using it as the accent gave one hue two jobs — "this step succeeded" and "this is interactive".

  Durable picked last and had the least room left on the wheel, because its own local hues consume space too: bad 0°, no-worker 25°, warn 45°, good 160°, media cyan 187°, live 217°, sleeping 239°, agent violet 258°, telescope magenta 300°, dead 347°. Only two arcs survived. Lime sits mid-arc at 82° — 37° from `--warn`, 78° from `--good`.

  Pink `#f472b6` separates further and was rejected on purpose: a pink primary action sits on the same row as a red FAILED badge and borrows an alarm it does not mean.

## 0.39.2

### Patch Changes

- 0989247: Fix the console launcher hanging on a spinner after the user presses Back.

  `useOpenDurableConsole` leaves `isPending` set after a successful mint on purpose — the navigation to
  the console is already underway, and going back to idle first flickers "ready to click again" on a
  page that is leaving. That assumed the page is discarded, which the browser's back/forward cache
  makes untrue: pressing Back restores the launcher page from memory with React state intact, so the
  user returns to a spinner that never stops on a button that is `disabled` by that flag.

  The hook now listens for `pageshow` and clears `isPending` only when `event.persisted` is true — the
  signal browsers fire exclusively on a bfcache restore. An ordinary load and a mint that is genuinely
  still in flight are both untouched, so the anti-flicker behaviour is unchanged. SSR-safe, and the
  listener is removed on unmount.

## 0.39.1

### Patch Changes

- 83662c1: **Fix: the `./client` subpath could not be imported outside a bundler.**

  `src/client` is compiled with `moduleResolution: 'Bundler'`, which allows extensionless relative
  imports and emits them verbatim — so `dist/client/durable-client.js` shipped
  `from './group-subprocesses'` and Node's ESM resolver threw `ERR_MODULE_NOT_FOUND` on it. A bundler
  (Vite, webpack) papered over it, so the entry appeared to work everywhere it had been used; anything
  resolving with real Node semantics — SSR, a vitest suite that doesn't pre-bundle, a plain script —
  could not import it at all.

  That matters more now than it did: `./client` is where the headless console launcher
  (`openDurableConsole`) lives, and the whole point of a headless primitive is that it works outside a
  browser bundle.

  Relative imports under `src/client` now carry explicit `.js` extensions. No API change; the built
  output is otherwise identical. Verified by importing the built entry from Node directly.

## 0.39.0

### Minor Changes

- 2564a0f: **Headless console launcher: `openDurableConsole` / `mintDurableConsoleSession` / `durableConsoleSessionUrl`, exported from `@dudousxd/nestjs-durable-dashboard/client`.**

  The console is entered from the HOST's app: a browser navigation to it carries no identity, so
  something inside the host has to mint the Mode A session cookie first (an XHR that _does_ carry the
  host's auth), then navigate. Every host was writing that by hand, which meant hardcoding two things
  this package owns:

  - **the session endpoint's path** — `<basePath>/session`. Nothing tells a host when that moves; the break
    only shows up as a runtime 404 after a version bump.
  - **`redirect: 'manual'`** — and this one is a real trap. `fetch` follows redirects by default, so a
    host whose auth layer rewrites a 401 into a sign-in redirect gets a resolved 200 against the
    sign-in HTML. `response.ok` reads true, the caller navigates, and the user lands in a console with
    no session — indistinguishable from a permissions bug. The helper detects the redirect (browser
    opaque response _and_ Node/undici 3xx) and throws a message naming the likely cause.

  ```ts
  import { openDurableConsole } from "@dudousxd/nestjs-durable-dashboard/client";

  await openDurableConsole({
    headers: () => ({ Authorization: `Bearer ${token()}` }),
  });
  ```

  No UI: the host owns the button, the page and the copy. `headers` accepts a sync or async function
  so a refreshing token is read at call time rather than captured at wiring time. `fetch` and
  `navigate` are injectable (tests, routers, non-browser callers). A refused mint throws
  `ConsoleSessionError` (carrying `status` and `url`) and **does not navigate** — a denied user gets a
  real error instead of the console's "no session" page.

  Additive only: nothing existing changes.

- 2564a0f: **A React tier at the new `./react` subpath — so the console launcher has all three levels, not just the headless one.**

  `@dudousxd/nestjs-durable-dashboard` had no React surface at all (unlike telescope's `./react`,
  `nestjs-media-react` and `nestjs-agent-react`), so a host wiring a launcher had to build the UI from
  scratch even though every host builds the same one. Now:

  | Level    | Import                                        | You own    |
  | -------- | --------------------------------------------- | ---------- |
  | headless | `openDurableConsole` from `./client`          | everything |
  | hook     | `useOpenDurableConsole()` from `./react`      | the markup |
  | drop-in  | `<OpenDurableConsoleButton />` from `./react` | nothing    |

  ```tsx
  import { OpenDurableConsoleButton } from "@dudousxd/nestjs-durable-dashboard/react";

  <OpenDurableConsoleButton
    className="btn btn-primary"
    headers={() => authHeaders()}
  />;
  ```

  The button is **unstyled** and forwards `className`/`style`/every other button prop, so it inherits
  the host's design system rather than importing CSS that would fight it. It renders the refusal by
  default (a launcher that silently does nothing reads as broken rather than forbidden); pass
  `renderError` to render your own node, or `renderError={null}` to opt out. It disables itself while
  in flight so a double-click cannot fire a second mint that lands after the navigation.

  `openDurableConsoleMutationOptions()` gives **TanStack Query integration without a TanStack
  dependency**: it returns the object `useMutation` takes, so a host already using Query gets the
  launcher in its cache, devtools and error handling, and a host that isn't pays nothing.

  React and react-dom are **optional** peer dependencies, and the React code lives behind its own
  subpath — a host that only mounts the NestJS module never pulls React in.

  Also widens the repo's vitest `include` to `.tsx`: the `.ts`-only glob silently collected no specs
  for these components.

## 0.38.0

### Minor Changes

- 99f80e2: **`dashboardAuth.unauthenticatedPage` — hosts can now render the console's unauthenticated page themselves.**

  Under Mode A, a browser reaching `/durable` without a session got a fixed, library-rendered card:
  _"Open this console from your application."_ Deliberately generic, because the library cannot know
  who hosts it — it can't name the host's launcher, link to it, or look like the rest of the host's
  product.

  The new `unauthenticatedPage` hook hands the whole response to the host:

  ```ts
  dashboardAuth: {
    secret: process.env.DURABLE_AUTH_SECRET,
    session: (request) => resolveAdmin(request),
    unauthenticatedPage: ({ request, response, basePath }) => {
      (response as Response).status(401).render('console-locked', { returnTo: basePath });
    },
  }
  ```

  It receives the platform-native request/response (Express, Fastify — same `unknown` typing as
  `session`, for the same reason) plus `basePath`, and owns the response: it must write AND end it.
  The page is served at the console's own URL, so `/durable` stays `/durable` — no redirect, no
  second route for the host to own.

  Fail-closed by construction: the hook only ever runs on a request that has ALREADY been denied, so
  it cannot grant access. A hook that throws, or that returns without writing, logs one warning and
  falls back to the built-in page rather than hanging the request or turning a denial into a `500`.
  It is also not a mode — `unauthenticatedPage` alone still fails boot with the existing "needs at
  least one of `session` or `login`" error, since a page that renders a denial can never mint a
  session.

  Not a replacement for Mode B's built-in login form. A host that wants its own _login_ UI combines
  Mode A with this hook and posts to `<basePath>/session` from its own page; that mint endpoint is
  the supported primitive for it.

  Fully backward compatible — omit the option and the built-in page is unchanged.

## 0.37.1

### Patch Changes

- 135684d: **Three follow-ups from Mode A / `revalidate` code review, all backward compatible.**

  - **Console auto-redirects on a mid-session 401.** Before `revalidate`, a mid-session 401 was rare; now it's routine (a deactivated/demoted operator's cookie is cleared on their next sliding renewal). The console's fetch wrapper used to surface that as a raw `401 Unauthorized` query error. It now sends the operator to the matching auth surface instead — the built-in login page (with `returnTo` back to where they were) under Mode B, or the Mode-A session-required page under Mode A. `DurableApiSessionGuard`'s 401 body now carries `{ auth: { modes } }` (mirroring `@dudousxd/nestjs-telescope`'s dashboardAuth 401) so the console can tell which mode is configured without guessing; an older/unaffected 401 (no body, or a body without `auth.modes`) still gets a safe fallback, not an error.
  - **Concurrent `revalidate` calls for the same session are now de-duplicated.** `RevalidateHook`'s doc promises hosts "runs at most once per `ttl/2` per session, so a DB round-trip is cheap" — under real console traffic (a page load firing several parallel API calls) that wasn't quite true: each in-flight request independently called the hook before the first renewal's cookie landed. Concurrent renewals of the same session now share one host call; every caller still gets its own renewed (or cleared) cookie.
  - **`ResolvedDashboardAuth.modes` is now the single source of truth for auth-mode decisions.** It was computed and exported but never read outside its own resolver — every runtime branch (the UI guard's redirect-vs-session-required choice, the auth controller's login/session/logout handlers) independently re-derived the same fact from hook-presence truthiness. Those now read `auth.modes`. No type or behavior change for existing configs.

  No API changes — `dashboardAuth: { secret, login }` / `{ secret, session }` / `{ secret, session, revalidate }` configs are unaffected.

## 0.37.0

### Minor Changes

- c7ce744: **Dashboard auth gains Mode A (`session`) and a `revalidate` hook; `login` is now optional.** Previously the durable console could only be gated by the built-in, server-rendered `login` page — forcing a host that already has its own identity provider (SSO/OIDC/whatever) to invent a shared credential this library could check. And once a session cookie was minted, the sliding renewal that kept an active tab logged in never re-checked the user, so a deactivated or demoted operator kept console access for as long as the tab stayed open.

  - `dashboardAuth.session?: (request) => SessionUser | null` — the host frontend, already carrying its own auth, POSTs to `<basePath>/session`; the hook validates the raw request and returns the session user (or `null` to deny), and the library mints its usual signed cookie from that. No credential this library understands ever exists.
  - `dashboardAuth.login` is now optional (Mode B, a standalone fallback with no host frontend/IdP to lean on) — at least one of `session`/`login` is still required, or `DurableDashboardModule.forRoot`/`forRootAsync` throws at boot (an un-mintable gate is a boot error, not a silently-open or silently-stuck console).
  - A Mode-A-only mount serves a small instruction page in place of the login redirect (there is no login page to redirect to) when a page-level request has no valid session.
  - `dashboardAuth.revalidate?: (session) => Promise<boolean> | boolean` — re-checks a _live_ session on the sliding renewal path (at most once per `ttl/2` per session, so a DB round-trip is cheap). Returning `false`, or throwing, clears the cookie and denies the request in place — the same treatment as an absent cookie. Distinct from `session`: that hook reads the host's own auth off a fresh request, which a console XHR does not carry; `revalidate` receives the already-minted session instead. `revalidate` alone cannot mint a session, so it doesn't count toward the `session`/`login` "at least one" requirement. **It only runs on renewal, not on every request** — a revoked operator keeps console access for up to `ttl/2` (4 hours at the default 8h TTL) after the last renewal, not instantly.

  `DurableUiSessionGuard.canActivate`/`DurableApiSessionGuard.canActivate` (both exported from `@dudousxd/nestjs-durable-dashboard`) are now `async` (`Promise<boolean>`, previously `boolean`) to support the `revalidate` round-trip. Nest itself always awaits an enhancer's return value, so this is inert through the framework — but if you wrap either exported guard class in your own code (`if (guard.canActivate(ctx))`), that now needs an `await`: a bare truthy `Promise` will fail open.

  Compatible with existing `dashboardAuth: { secret, login }` configs unchanged.

## 0.36.0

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

## 0.35.0

### Minor Changes

- f0ada3f: Make the `RunGateway` DI token idiomatic. `RunGateway` (in `-core`) is now an **abstract class** that doubles as its own NestJS injection token, so providers bind `{ provide: RunGateway, useFactory/useClass }` and consumers inject `constructor(private readonly gateway: RunGateway)` — no string/symbol token. Because `-core` is a required peer of both `nestjs-durable` and its dashboard, the single abstract class is a shared token across packages, replacing the previous duplicated `Symbol.for('nestjs-durable:run-gateway')` value-sharing hack.

  Non-breaking: the `RUN_GATEWAY` symbol export is kept as a `@deprecated` alias pointing at the `RunGateway` class, so existing `@Inject(RUN_GATEWAY)` / `{ provide: RUN_GATEWAY }` sites resolve the very same token. It will be removed in a future major.

## 0.34.1

### Patch Changes

- 6d6b79c: Retry ergonomics + wedged-step ceiling.

  **core**

  - `requeue` now CASCADES: retrying a parent that failed on an awaited child also requeues that failed/dead child, so the dashboard "Retry" on the parent converges by itself (parent-only used to be instantly re-failed by the reconciler re-delivering the child's still-failed terminal state). Skipped when a SUCCESS is already buffered on the child's token (see below) — the origin isn't re-run for nothing.
  - `requeue` clears the stale `run.error`, so a re-executing run no longer shows its previous failure.
  - A `retry-with-input` run's SUCCESS is now also delivered on its ORIGIN's `child:<origin>` token: a parent that failed on that child and is retried later adopts the fix's result instead of waiting on a child nobody re-runs.

  **transport-bullmq**

  - New opt-in `stepTimeoutMs`: a wall-clock ceiling per step handler. A wedged handler (an await that will never settle) used to hold its BullMQ job forever — lock renewal is timer-based, so the job was never reclaimed. At the deadline the transport publishes a RETRYABLE failed StepResult (durable retry re-dispatches) and abandons the orphaned promise.

  **dashboard**

  - A still-pending step no longer shows a `finished` timestamp next to its running duration.

## 0.34.0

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

## 0.33.0

### Minor Changes

- 434e642: The stale-pending step row now consults the group's live worker heartbeats instead of the wall
  clock alone. "dispatched 33m ago (possibly lost)" was a pure time heuristic — a long-running step
  (a 100MB ingestion read) looked identical to a genuinely lost dispatch. The row now joins the
  step's `workerGroup` against `/workers` (`GroupHealth.liveWorkers`, shared react-query cache,
  fetched only while a stale row is on screen):

  - live heartbeat on the group ⇒ calm `⚙ being worked by <instance> — heartbeat Ns ago · K in
flight` (no warning; long steps are expected to sit here);
  - no live heartbeat ⇒ the original `⚠ … no live worker (possibly lost)` warning, which is when
    re-dispatch is actually warranted.

  Applies to inline-expanded child timelines too (same row component). Honest limitation, documented
  in the presentation helper: a fresh heartbeat proves the WORKER is alive, not that the step
  progresses — work-level progress reporting needs a worker-SDK API and is future work.

## 0.32.1

### Patch Changes

- 08fa12e: Fix the built-in `dashboardAuth` login page so **password is optional end-to-end**, matching the
  `login` hook's own contract: the password `<input>` no longer carries HTML `required`, and the
  page forwards it to `POST <basePath>/login` verbatim — including an empty string when left blank
  — so the `login` hook (not the page) decides whether a password matters. This unblocks hosts that
  gate on username/email alone (e.g. any active admin, password ignored): previously the browser's
  own `required` validation blocked the empty submission before it ever reached the hook.

  Also restyled the login page to visually match `@dudousxd/nestjs-agent`'s dashboard login screen
  (dark zinc card, mono type, emerald accent) so the two consoles read as one family. The page keeps
  its own JSON `fetch` submit flow (this dashboard's `POST /login` returns a JSON `redirectTo` rather
  than issuing a server redirect) and its title, `Sign in — Durable`, is unchanged.

## 0.32.0

### Minor Changes

- 498fad9: **`dashboardAuth` — a built-in login screen for the console**, mirroring
  `@dudousxd/nestjs-telescope`'s `dashboardAuth` mechanism (same HMAC-SHA256 signed session cookie,
  same fail-closed validation) adapted to this dashboard's split UI/API controller topology. Unlike
  Telescope's client-rendered login screen, the durable dashboard's login page is a small,
  dependency-free, **server-rendered** HTML page served by a new `DurableAuthController` — the
  bundled React SPA itself never changes.

  ```ts
  DurableDashboardModule.forRoot({
    dashboardAuth: {
      secret: process.env.DURABLE_AUTH_SECRET, // required, 32+ bytes recommended
      ttl: "8h", // optional, default 8h
      login: (username, password) =>
        isValid(username, password) ? { id: "ops" } : null,
    },
  });
  ```

  - `GET <basePath>/login` — the login page; `POST <basePath>/login` — validates credentials via the
    `login` hook and mints a `durable_dashboard_session` cookie (`HttpOnly`, `SameSite=Lax`, `Secure`
    over https), with a uniform `401` on any failure (unknown user, wrong password, a throwing hook)
    so there is no user-enumeration; `GET <basePath>/logout` clears it.
  - **Page vs API gate:** a missing/invalid/expired session on a full-page navigation to `basePath`
    redirects (`302`) to the login page carrying `?returnTo=<original url>`; the same failure on the
    JSON API (`apiBasePath`) is a plain `401` — the built-in guards are `DurableUiSessionGuard` and
    `DurableApiSessionGuard`, both no-ops when `dashboardAuth` is unset.
  - **Composes with the existing `guards` option** (added in the prior release): the built-in session
    guard is prepended to whatever `guards` you pass, so a request must clear the session check AND
    every host guard (logical AND, same as `@UseGuards` with multiple guards).
  - **`DurableDashboardModule.forRootAsync(...)`** (new): resolves `dashboardAuth` from an injected
    factory (`inject` + `useDashboardAuth`) so the `login` hook can reach your DB/services (e.g. an
    `EntityManager` to look up a real admin user) instead of only closing over env vars.
  - Omitting `dashboardAuth` (a plain `forRoot()` or `forRoot({ guards })`) reproduces today's
    behavior byte-for-byte — no new routes, no guard stamped.

  Auth here is mount-level and role-agnostic — it has no notion of the dashboard's control-plane vs
  tenant topology; nothing role-specific changes based on who logs in. Documented in a new "Console
  auth" section (`dashboardAuth` vs `guards` vs open) in the dashboard docs.

## 0.31.0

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

## 0.30.0

### Minor Changes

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

## 0.29.7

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

## 0.29.6

### Patch Changes

- fcf4925: **`no-worker` is now gated on a real queue backlog, not bare `liveWorkers === 0`.**

  A worker only heartbeats for a group while it's actively serving it, so an IDLE group — a suspended
  run parked on its reconcile timer with nothing enqueued, or a scheduled workflow between its cron runs
  — legitimately reports zero live workers even though nothing is blocked. The old check mislabelled
  those runs `no-worker` even when every step was complete and the run was simply waiting to be
  replayed/finalized.

  `deriveRunState` now flags `no-worker` only when a group is STALLED — `depth > 0 && liveWorkers === 0`,
  a backlog with no consumer (the alert condition `GroupHealth` itself documents). A parked/settled run
  with no backlog reads `running` (open, in flight) and flips to `no-worker` only once its resume
  actually enqueues with no consumer. This also corrects the header banner, which was counting
  completed-work orphans as stalled.

## 0.29.5

### Patch Changes

- 1175765: Follow-ups to the legible waiting-run states:

  - **List ↔ detail now agree.** The detail header derived its status from the timeline alone, so a run
    that had settled a step and was waiting for its workflow worker to advance showed `awaiting` in the
    detail while the list correctly showed `no-worker`. Both now use the same health-aware
    `deriveRunState` (the detail just also passes the `timeline` for step-level precision — an in-flight
    step reads `running` when its group has a worker, `no-worker` when it doesn't; a pending signal
    checkpoint reads `awaiting` named the same way as the list; a pending sleep reads `sleeping`). The
    graph's end node takes the same resolved status.
  - **Tenant shown.** A run's worker-pool partition (`namespace`) is shown as a chip in the list row and
    the detail header when it's a real named tenant (hidden for the single-pool `default`).
  - **English copy.** The no-worker banner and the singleton-queued label are in English
    ("Runs waiting on handlers with no live worker…", "behind leader …").

## 0.29.4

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

## 0.29.3

### Patch Changes

- 59ac614: Make the pods inside the Workers panel's "+N" overflow popover click-to-expand, exactly like the visible pod chips: clicking a hidden pod's row now reveals the same detail (live status cells + the full list of handlers it serves) inline, instead of showing only its one-line summary. The shared body is factored into a `PodDetail` component so a pod behind "+N" and a visible chip reveal identical detail.

## 0.29.2

### Patch Changes

- 7f3e308: Workers panel: summarise in domain terms + styled tooltips + a clickable overflow.

  - **"N workflows · M steps"** replaces the raw "76 queues" in the alerts summary — deduped by base name across partitions, driven by the new `GroupHealth.kind` from the control plane. A hover tooltip explains route-by-handler and still shows the underlying queue count.
  - **Styled tooltips** replace the browser's native `title=` bubble on the pod, partition, starved, and summary chips — same dark surface as the panel's popovers, positioned below-right so they never clip the header edge, and suppressed while a chip's own click-popover is open.
  - **The "+N" overflow chip is now clickable**: it opens a popover listing exactly which pods it hides (instanceId · partition · handler count · load), instead of hiding them behind an unreadable multi-line `title`.

## 0.29.1

### Patch Changes

- 7c5ae39: Fix the Workers panel's "pods" view overflowing its fixed-width header slot and painting over the pods/parts/alerts toggle. With several live pods, the right-justified `flex-nowrap` row of chips (which must keep `overflow: visible` for the per-pod expand popover) grew far past the 300px slot and spilled left over the toggle. The row now caps to a couple of narrower chips and collapses the rest into a `+N` chip (full instanceIds in its tooltip), so it can never exceed the slot regardless of pod count.

## 0.29.0

### Minor Changes

- c27c276: The dashboard header now shows the deployment's durable **role** — "control plane" or "tenant · <partition>" — instead of a hardcoded "control plane" label (which was wrong on a tenant). `RunGateway` gains a synchronous `topology(): DurableTopology` (`{ role: 'control-plane' | 'tenant'; tenant? }`): the store-backed gateway reports `control-plane`, the `ProxyRunGateway` reports `tenant` with its partition name. Exposed via `GET /api/durable/topology` and rendered as a header badge (tenant highlighted amber). No round-trip — it's local metadata each gateway already holds.

## 0.28.0

### Minor Changes

- ccd7abc: The dashboard **Workers** panel now works on a tenant deployment. `workerHealth` moves onto the `RunGateway` port (joining the read/control verbs), so a store-less tenant proxies it over the transport instead of hitting the operator-only guard and throwing `This durable dashboard operation requires the control plane`. The `RunRequestResponder` — the tenant boundary — answers it scoped to the requester's own groups by the `<name>@<tenant>` queue convention, so a tenant only ever sees the health of ITS OWN queues, never another tenant's or the operator's bare groups. On the control plane the behaviour is unchanged (every group, unscoped). `metrics`/`getEvent`/`update`/`deliverWebhook` stay control-plane-only.

## 0.27.0

### Minor Changes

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

## 0.26.1

### Patch Changes

- 2737043: Dashboard polish: kill two layout shifts. The Workers panel toggle now swaps views inside a
  fixed-width, right-justified slot (`flex-nowrap`), so switching between pods/parts/alerts no longer
  wraps the header onto a second line or jumps its width. The runs list shows a skeleton while the
  first `/runs` fetch is in flight instead of flashing "No runs yet." before real data lands.

## 0.26.0

### Minor Changes

- 1de45da: Rework the `/durable` Workers panel into three toggleable views. After route-by-handler,
  every `@Step`/`@Workflow` became its own queue, so the old panel showed one chip per handler
  and buried the fact that a single worker pod serves dozens of them. The panel now defaults to a
  **by-pod** view (one chip per live worker instance, with its partition, handler count, in-flight
  saturation, and adaptive-concurrency status) and offers **by-partition** and **health-first
  (starvation alerts)** views via a toggle. The alerts toggle surfaces a red count badge whenever a
  served queue has depth but no live workers.

## 0.25.0

### Minor Changes

- 45c7d75: Topology-agnostic dashboard: `DashboardService` run views/control/stream now route through the `RUN_GATEWAY` port, so a store-less tenant can mount the same `DurableDashboardModule` the operator uses (backed by `ProxyRunGateway`). `RunGateway.cancel` gains an optional `compensate` opts; `DurableWorkerModule` is now `global` so a globally-mounted dashboard resolves `RUN_GATEWAY` on a tenant. Operator-only operations (metrics, worker health, webhook delivery, live event read, update delivery) require the control plane and throw a clear error on a tenant.

## 0.24.0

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

## 0.23.2

### Patch Changes

- de1dfdc: Run-detail graph: single-step child runs (e.g. `ctx.gather_children` handler wrappers) now render collapsed as their lone inner step — named directly (`handle_AF_FLEET`), one level, with the inner step's status/duration/sub-counts. No more generic "child workflow" node to expand to reach the handler, and the fan reads as the handlers themselves. The `child ↗` affordance is kept; only the (now pointless) inline-expand chevron is hidden. Visible children are fetched eagerly so the collapse also applies when viewing the parent run with a child expanded.

## 0.23.1

### Patch Changes

- a2a6350: Stack parallel-fan steps vertically in the run-detail workflow graph. The `WorkflowGraph` (ReactFlow) laid every step out left-to-right and chained them with solid main-flow edges, so a `ctx.gather`/`ctx.all` fan-out — N siblings the engine tags with the same `parallelGroup` (e.g. a `processing` run's 7 `handle_*` handlers, or a `Promise.all` of `ctx.child` siblings) — rendered as a misleading horizontal `start → s1 → … → sN → end` chain, reading as if each step spawned the next. The graph now reuses `groupParallelSpans` (already powering the spans gantt) and lays each fan's members in a single column, stacked one below the other, with `start`/previous step fanning OUT to every member and every member fanning IN to whatever follows — so concurrent steps read as concurrent, not as a parent→child sequence. Sequential steps are unchanged.

## 0.23.0

### Minor Changes

- c1aaacd: Add a transient `cancelling` run status so a compensating cancel is visible (and durable) instead of looking like a still-`running` run.

  **core:** `RunStatus` gains a non-terminal `'cancelling'`. `cancel(runId, { compensate: true })` now persists `cancelling` immediately (and returns it) while the background saga undo runs, then flips to `cancelled` — previously the run stayed `running`/`suspended` with no outward signal that a cancel was in flight. A repeat compensating cancel is idempotent. The status is treated as in-flight everywhere it must be: the singleton admission gate counts it, and recovery re-drives it — so a crash mid-compensation re-derives the cancel intent from the persisted status and finishes the cancel (a compensating cancel is now crash-durable). A non-compensating `cancel()` is unchanged (straight to `cancelled`). For a remote/polyglot workflow (no TS-side compensations) a `cancelling` run finalizes deterministically to `cancelled`.

  **stores (mikro-orm / typeorm / prisma / drizzle):** `listIncompleteRuns()` now also returns `cancelling` runs so recovery re-drives a compensation interrupted by a crash. Columns are free strings — no migration.

  **dashboard / telescope:** render `cancelling` with a distinct in-progress amber (it pulses like a live run; distinct from the grey terminal `cancelled`), add it to the status filter and the state-breakdown chart.

  **codegen:** generated run-status union types include `'cancelling'`.

## 0.22.4

### Patch Changes

- 1d76da7: Migrate all internal consumers (engine factory, registrars, timer poller, dashboard service, telescope data providers) to the canonical capability tokens, and flip the dual-bind so the canonical token (`@dudousxd/nestjs-durable:state-store`/`:transport`/`:options`) is the real provider while the legacy `nestjs-durable:*` tokens become `useExisting` back-compat aliases. The legacy tokens are now `@deprecated` but still resolve to the same instances — fully non-breaking.

## 0.22.3

### Patch Changes

- d0ff566: Ship the dashboard server build as dual ESM + CJS (was ESM-only), matching every other package in
  the ecosystem.

  The server entry was compiled with `tsc` to ESM only, and `package.json#exports` exposed just an
  `import` condition. A CommonJS host (e.g. a NestJS app built with `nest build` → CommonJS) that
  `require`s this package would load the ESM build, while it `require`s `@dudousxd/nestjs-durable` as
  CJS. ESM and CJS are separate module instances, so the dashboard pulled a SECOND copy of
  `@dudousxd/nestjs-durable-core`. The DI symbol tokens survive that split (they're `Symbol.for`), but
  `WorkflowEngine` — a class used as an injection token — does not: each core copy exposes a distinct
  class object, so `DashboardService`'s `WorkflowEngine` (and `STATE_STORE`) no longer matched the
  providers exported by `DurableModule`, and boot failed with `Nest can't resolve dependencies of the
DashboardService (?, WorkflowEngine) ... in the DurableApiModule module`. App-internal test runners
  (Vitest/swc) load everything as one module system, so this only surfaced in built CJS apps.

  The server now builds through the shared decorator-aware tsup config (dual format, SWC so DI
  metadata survives), `import.meta.url` is shimmed in the CJS output (the UI controller uses it to
  locate the bundled SPA), and `exports["."]` gains a `require` condition. A CJS host now resolves the
  dashboard — and therefore core — in the same module system as the rest of the durable packages, so
  they share one `WorkflowEngine`. No API change. The `./client` (browser) entry stays ESM.

## 0.22.2

### Patch Changes

- de857de: Polish the dashboard: a proper SVG brand mark (a workflow glyph) replaces the bare `◆` in the header and the empty state. The spans waterfall now sizes every bar by the window that matches the rest of the UI — a child-ref step uses the child run's full window (no more 0ms on an awaited child), a fan-out step uses its sub-process span (min start → max end) — and each sub-process row shows its own duration. Bars animate smoothly (CSS width transition) as live durations grow.

## 0.22.1

### Patch Changes

- 7bb830e: Child nodes/rows read the child's real workflow name (fetched for every visible child), not the raw `signal:child:<id>` / `spawn:<id>` checkpoint name — in both the graph and the spans waterfall. The spans waterfall now sizes each bar by the step's own `[startedAt, finishedAt]` window (a true gantt) instead of the inter-checkpoint gap, so a bar's width is the step's real duration and waits between steps read as gaps.

## 0.22.0

### Minor Changes

- 70a14a8: Deep-link the open run and let nested child steps open their detail.

  - The open run is now stored in the URL hash (`#/run/<id>`) — reload-safe and shareable; back/forward navigates run history.
  - Clicking a step **inside an expanded child sub-flow** (graph node or spans row) now opens its detail panel, rendering from the child run it belongs to (not only the root run's timeline). Selection is keyed by `runId#seq` across lanes.

## 0.21.0

### Minor Changes

- e5451e1: Expand a child workflow inline **in the React Flow graph**. A child-workflow node now has an expand chevron (next to its `child ↗` badge); expanding renders the child run's whole flow as a lane below the parent, recursively (grandchildren get deeper lanes). An awaited child (`ctx.child`) rejoins the parent — its last step links into the parent's next node via a dashed branch — while a fire-and-forget child (`ctx.startChild`) branches below without rejoining. The step-detail panel also gains an inline child-run waterfall (and an "open ↗" link), so you can drill into a child without leaving the run.

## 0.20.2

### Patch Changes

- 26bab70: Keep an awaited child workflow attached to its parent after it finishes, and stop a child node-click from navigating away.

  - **core:** `getRunChildren` now discovers an awaited `ctx.child` from the persisted `signal:child:<id>` checkpoint, not only the live `child:<id>` signal waiter. The waiter is consumed the instant the child settles, so a completed parent (or completed child) used to drop out of the parent→children tree — making an inline child view vanish the moment its work finished. The checkpoint persists across completion, so the edge is now stable for finished runs too.
  - **dashboard:** clicking a child-workflow node (graph) or row (spans) now opens its step detail like any other step, instead of immediately navigating to the child run. Navigating is the dedicated `child ↗` badge's job — so you can inspect a child step (and inline-expand it) without leaving the run.

- 26bab70: Re-export `groupSubProcesses` (and the `SubProcess` type) from the `./client` entry. External consumers embedding the timeline (e.g. flip's `pipeline-runs` view) can now reconstruct a step's sub-processes the exact same way the dashboard does — grouping by run identity (`subId`/`name`) and treating `phase` events as a sub-process's lifecycle — instead of re-implementing it against the deprecated `process` tag and dropping `phase` events into a flat log list.

## 0.20.1

### Patch Changes

- b8f8ebb: Re-export `groupSubProcesses` (and the `SubProcess` type) from the `./client` entry. External consumers embedding the timeline (e.g. flip's `pipeline-runs` view) can now reconstruct a step's sub-processes the exact same way the dashboard does — grouping by run identity (`subId`/`name`) and treating `phase` events as a sub-process's lifecycle — instead of re-implementing it against the deprecated `process` tag and dropping `phase` events into a flat log list.

## 0.20.0

### Minor Changes

- 16419df: `/durable` spans panel UX: the spans panel is now **user-resizable** (drag the divider above it; clamped so neither the graph nor the spans collapse to nothing), and each step's **sub-process waterfall is collapsible** (a chevron per fan-out step hides/shows its p-process rows — handy when a step fans out into dozens).

## 0.19.0

### Minor Changes

- 00c4f5f: Worker-health observability: surface per-group queue backlog vs. live workers, so "a worker is alive but consuming nothing" stops being silent.

  - **transport-bullmq**: a worker stamps a TTL'd liveness heartbeat (`<prefix>-worker-heartbeat:<group>:<instance>`, refreshed every 10s / 35s TTL) while it's consuming — the key expiring is the signal it died or stalled. Mirrors the Python SDK's heartbeat key, so a mixed-language group reports all its workers together. Adds `groupHealth(group)` (queue depth via `getJobCounts` + live workers via a non-blocking `SCAN`) and `listWorkerGroups()` (discovers groups from the heartbeat keyspace).
  - **core**: `WorkerHeartbeat`/`GroupHealth` types + an optional `Transport.groupHealth`/`listWorkerGroups`. `WorkflowEngine.workerHealth()` aggregates health across the engine's registered groups (so a registered group with backlog and ZERO workers still reports — the alert case) UNION the groups discovered from live heartbeats (so a local-step group surfaces once its workers beat).
  - **dashboard**: a `/workers` API endpoint + a header "Workers" panel — one chip per group showing live-worker count and backlog, turning red on `depth > 0 && liveWorkers === 0`. The Prometheus `/metrics` scrape also emits `durable_group_queue_depth` and `durable_group_live_workers` gauges, so the same signal can drive an alert rule.

## 0.18.0

### Minor Changes

- 95cc4c1: Dashboard: child workflows can now be expanded inline in the spans view — a child step nests the
  child run's spans beneath it (recursively), so you can drill into child workflows without leaving
  the parent run. The "open ↗" affordance still opens the child's full run view.

## 0.17.1

### Patch Changes

- 777cc82: fix(dashboard): stop sub-processes flickering on in-flight runs

  The 1.5s poll (and lifecycle invalidations) refetched a still-running step with empty `events` — the
  store only persists a step's events at completion — and React Query replaced the cache, wiping the
  trail the live `step.progress` stream had appended. Sub-processes appeared, vanished, then reappeared
  on the next stream event. The run query now merges over the cache (`mergeLiveEvents`): an in-flight
  step keeps its streamed events, while a completed/failed step's fetched events stay authoritative.

## 0.17.0

### Minor Changes

- dcc97fd: Make in-flight local steps visible. A local `ctx.step` now announces its body has started — emitting a `step.started` lifecycle event and (by default) persisting a `running` checkpoint — so a long-running step shows up in the dashboard the moment it begins, not only once it completes. Previously a local step was checkpointed only on completion, so an in-progress step was invisible.

  - New checkpoint status `'running'` for a local step whose body is executing in-process. It's a placeholder overwritten by `completed`/`failed`, and never short-circuits replay (only `completed` does), so a crash mid-body simply re-runs the step.
  - New engine option `trackStepStart` (default `true`). The `step.started` event always fires (the live SSE view sees the start regardless); the flag gates only the extra `running` checkpoint write. Set it to `false` on hot paths with many short local steps to halve their checkpoint writes — at the cost of reload-survivable in-flight visibility.

- 63b0d09: Extensible sub-process model: `StepEvent` gains optional `subId` (run identity), `group`, and `phase`
  fields, and `StepLogger` gains `subEvent()` for emitting per-sub-process phase transitions and a
  terminal outcome. The dashboard renders each sub-process as an expandable lifecycle row (phases,
  duration, status, error, owned logs) grouped by run identity. The existing `sub(name, status)` is
  unchanged.

## 0.16.0

### Minor Changes

- f884452: Refine a suspended run's displayed status by _why_ it's parked, instead of the catch-all `suspended`.

  The engine stores one generic `suspended` for every durably-parked run (it drives recovery, timers
  and queries — unchanged). But to a human those situations read very differently, so the dashboard now
  derives a display status (`runDisplayStatus`): a run whose remote step a worker is executing right now
  shows as **running**, a durable sleep as **sleeping**, and a wait on a signal as **awaiting**. The run
  badge (list + detail) and the workflow graph's end node all use it. No engine/store change — purely
  how the open run is labelled, so "a step is running but the run says suspended" stops being confusing.

## 0.15.0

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

## 0.14.0

### Minor Changes

- 8ba981d: Signal-with-start (durable entities), cancel→child propagation, and low-latency dispatch.

  - **Reliable signals + `signalWithStart`**: a signal sent with no waiter is now **buffered** (FIFO per token) and delivered to the next `waitForSignal` — signals are never lost to timing. `engine.signalWithStart(workflow, input, runId, { token, payload })` / `workflowService.signalWithStart(...)` ensures a run exists then delivers a signal, race-free — the canonical **durable-entity / accumulator** pattern (one long-lived run per key fed events by many calls). New `StateStore.bufferSignal` / `takeBufferedSignal` (custom stores must add them; all bundled adapters do).
  - **Cancellation cascades to children**: `engine.cancel(parent)` now cancels the runs it started via `ctx.child` / `ctx.startChild` (recursively), and no longer clobbers an already-finished run.
  - **Low-latency cross-pod dispatch**: a run enqueued on one instance (e.g. an API pod) nudges worker instances over the control plane (`engine.onEnqueued`) to pick it up at once instead of on the next poll. The dashboard `/metrics` adds `durable_pending_runs` (dispatch backlog) + `durable_dead_runs` (DLQ size) gauges.

## 0.13.0

### Minor Changes

- c99508d: Self-healing recovery + non-blocking dashboard actions.

  - **Lease renewal**: while a run executes, the engine renews its recovery lease (every `leaseMs/2`), so a live worker keeps a long run while a **crashed** worker's lease still expires. `execute` now holds the lease for the whole run on every entry path (sweep, signal, remote result, dashboard), so a run is never double-executed. New `StateStore.renewRunLock(runId, owner, leaseUntilMs)` — **custom stores must add it**.
  - **Periodic orphan recovery**: the NestJS `TimerPoller` now calls `engine.recoverIncomplete()` each tick, so a run orphaned by a crashed worker self-heals within ~`leaseMs` instead of only on the next boot.
  - **Non-blocking control actions** (fixes the `/durable` retry/cancel request hanging): `retry` now re-enqueues via the new `engine.requeue(runId)` (sets `pending` + dispatches) and `cancel({ compensate })` runs the undo in the background — neither replays the workflow inline in the HTTP request anymore. A worker does the work.

## 0.12.0

### Minor Changes

- a5fd901: **Breaking (0.x minor): `start` now dispatches to a worker instead of running the workflow inline.**

  Previously `engine.start` / `WorkflowService.start` executed the workflow body inline and returned the terminal `RunResult`. Now `start` only **enqueues**: it creates the run as a new `'pending'` status, hands it to a `RunDispatcher`, and returns `{ runId, status: 'pending' }` immediately — the body runs on a worker, so the caller (e.g. an HTTP handler) never blocks on workflow logic.

  **Migration**

  - To await the outcome, use the new `engine.waitForRun(runId)` / `workflowService.waitForRun(runId)` — resolves once the run settles (terminal or suspended). `const { runId } = await start(...); const result = await waitForRun(runId)`.
  - **Default behavior is unchanged for single-process apps**: the default in-process dispatcher executes the run on the same instance (asynchronously), so runs still execute with no extra setup.
  - **Offload to workers**: pass a no-op `runDispatcher` on API/dashboard instances (or set NestJS `worker: false`) so they enqueue-only; worker instances poll `engine.runPending()` (the NestJS `TimerPoller` now does this each tick) to pick up `pending` runs. A broker-backed dispatcher can enqueue to a queue whose workers call `engine.runOne(runId)`.

  New: `RunStatus` gains `'pending'`; engine gains `runOne`, `runPending`, `waitForRun`; `WorkflowEngineDeps.runDispatcher`. The testing harness gains `createTestEngine().run(...)` (start + wait) and the dashboard shows the `pending` state. `StateStore` gains `listPendingRuns(limit)` (oldest-first / FIFO) — **custom store implementations must add it** (all bundled adapters do).

- a5fd901: Typed search attributes — query runs by structured data, not just exact-match tag labels.

  - **Start**: `start(wf, input, id, { searchAttributes: { amount: 200, tier: 'pro' } })` stamps typed, queryable data on a run.
  - **Query**: `RunQuery.attributes` takes `{ key, op, value }` predicates ANDed together, with `eq/ne/gt/gte/lt/lte` — so range queries like `amount >= 200 AND tier = 'pro'` work. Applied in-process after the coarse workflow/status/tag filters, so it's portable across all store adapters (typeorm/prisma/mikro-orm/drizzle gain a `searchAttributes` JSON column).
  - **Dashboard**: an attribute filter box (`amount:gte:200, tier:eq:pro`), attribute pills on the run detail, and bulk retry/cancel honoring the same predicates. API: `GET /runs?attr=key:op:value` (repeatable).

## 0.11.0

### Minor Changes

- c776428: feat(dashboard): bulk retry/cancel by filter

  Act on many runs at once: when a status or tag filter is active, the run list shows **retry all** /
  **cancel all** buttons that apply to every matching run (e.g. "retry every `dead` run tagged
  `type:mel`"). Backed by a new `POST bulk/:action?status=&tag=&workflow=` endpoint + `DashboardService.bulk()`
  (capped at 500, terminal runs skipped, returns matched/applied counts).

- 12c91ff: feat: Prometheus metrics

  `collectMetrics(engine)` subscribes to the engine's lifecycle events and accumulates dependency-free
  counters — runs + steps by outcome, per-workflow run counts, step-duration sum/count. Call
  `.prometheus()` for the text exposition or `.snapshot()` for raw numbers. The dashboard wires it
  automatically and serves it at `GET <apiBasePath>/metrics` for a scrape.

## 0.10.0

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

## 0.9.0

### Minor Changes

- 6979d60: feat(dashboard): per-sub-process spans in the timeline waterfall

  A step that fans out into sub-processes (e.g. parallel p-processes recorded via the step logger) now
  expands into a mini-waterfall under its bar — one sub-bar per sub-process, placed across the step's
  own window and colored by outcome (ok / failed / skipped) — instead of a single opaque bar. Steps
  with no sub-processes render exactly as before.

## 0.8.0

### Minor Changes

- 7a8d5b8: feat(dashboard): give dead-letter runs a distinct look

  A dead-letter run is a recovery path, not the happy flow — so it now reads as one instead of
  looking like a normal run. A `dlq:<id>` handler run shows a rose **DLQ** pill next to its title and
  a prominent banner ("Dead-letter handler — started because run X was dead-lettered" + open-dead-run
  button); a `dead` run that was routed to a handler shows the mirror banner ("Dead-lettered — routed
  to a DLQ handler" + open-handler button). Dead-letter handler runs are also tagged **dlq** in the
  runs list so they stand out among normal runs. Replaces the old single inline link.

## 0.7.0

### Minor Changes

- de951cf: feat(dashboard): child-workflow nodes link to their child run

  Child workflows are now first-class in the run view. A step that ran another workflow —
  `ctx.child` (awaited) or `ctx.startChild` (fire-and-forget) — is rendered with a distinct
  child glyph and an indigo "child ↗" marker in both the graph and the spans timeline.
  Clicking it opens the child's run, so you can walk parent → child the same way the
  dead-letter link walks dead → handler. Detection is by checkpoint name (`spawn:<id>` /
  `signal:child:<id>`), so no API/wire change is needed.

## 0.6.1

### Patch Changes

- f0621a6: feat(dashboard): link the two ends of a dead-letter relationship

  A run's detail now shows the DLQ relationship both ways: a `dead` run that was routed to a
  `dlq:<id>` handler links forward to it (probed so the link only shows when the handler exists), and a
  `dlq:<id>` handler run links back to the dead run it's handling. Makes the "normal path failed → went
  to the DLQ" flow navigable instead of two disconnected runs.

## 0.6.0

### Minor Changes

- 0900830: feat: compensating cancellation — `engine.cancel(runId, { compensate: true })`

  Cancelling a run can now undo its saga first: the suspended run is resumed with a cancellation
  pending, so replay re-registers the saga and its completed steps' compensations run in reverse
  (visible as `compensate:<step>` events) before the run is marked cancelled. Plain `cancel()` is
  unchanged (immediate, no undo). The dashboard's cancel accepts `?compensate=true`
  (`durableClient.cancel(id, { compensate: true })`), and the codegen client exposes the flag.

- 3f79533: feat: dead-letter queue — `maxRecoveryAttempts` + `dead` run status

  Crash recovery now counts attempts per run (`WorkflowRun.recoveryAttempts`); once a still-`running`
  run exceeds the engine/module `maxRecoveryAttempts`, it's moved to the new terminal **`dead`** status
  instead of being retried forever — so a poison pill that crashes the process every boot becomes an
  inspectable dead-letter entry, not a crash loop. The new column is persisted by all four store
  adapters (TypeORM auto-schema self-heals it; Prisma/Drizzle/MikroORM schemas updated), and `dead` is
  added to the dashboard/codegen status unions. Omit `maxRecoveryAttempts` for the prior unlimited-retry behaviour.

- 9c4a3cf: feat: durable webhooks (`ctx.webhook()`)

  A first-class, replay-safe "expose a callback URL and wait for it" primitive. `ctx.webhook()` mints
  a deterministic token (`wh:<runId>:<seq>`) and — when the engine has a `webhookUrl` builder — a
  public `url` to hand a third party inside a step; `await handle.wait()` then suspends with zero
  compute until the callback arrives. The dashboard exposes `POST webhooks/:token` (turning the inbound
  POST into `engine.signal`), the NestJS module gains a `webhookUrl` option, and the codegen extension
  emits the `deliverWebhook` (and the previously-missing `continue`) route into the typed client.

- f915e2c: feat: synchronous queries & validated updates

  Two Temporal-style primitives adapted to the suspend/checkpoint model:

  - **Query** — `ctx.setEvent(key, value)` publishes a named, replay-safe value; `engine.getEvent(runId, key)`
    reads the latest value of a live (or finished) run with no side effect. Exposed as
    `GET runs/:id/events/:key`.
  - **Update** — `ctx.onUpdate(name)` is a run-scoped update point; `engine.update(runId, name, arg)`
    delivers to it, gated by a validator registered with `engine.registerUpdateValidator(workflow, name, fn)`
    that can **reject before the run is touched** (`{ accepted: false, reason }`). Exposed as
    `POST runs/:id/updates/:name`. The codegen extension emits both routes into the typed client.

### Patch Changes

- 792639d: feat(dashboard): "Cancel + Undo" action and the `dead` status

  The run view gains a **Cancel + Undo** button that cancels with saga compensation
  (`durableClient.cancel(id, { compensate: true })`) alongside the plain Cancel, and the new `dead`
  dead-letter status is rendered (filter chip + badge colour).

## 0.5.1

### Patch Changes

- The `/durable` run view now live-tails over the SSE stream (`streamRun`): it refreshes the instant an event lands instead of waiting for the poll, with the 1.5s poll kept as a fallback. Cross-pod when the server transport has a control plane.

## 0.5.0

### Minor Changes

- **Transport control plane** — a broadcast pub/sub across all engine instances, unlocking the cross-pod features from the durability audit:

  - `Transport.publishControl(msg)` / `onControl(handler)` + a `ControlMessage` type. In-process transports (in-memory, event-emitter) broadcast locally; **BullMQ broadcasts over Redis pub/sub**. Optional — the engine degrades to local-only when a transport doesn't implement it.
  - **Cross-pod live-tail**: the engine now broadcasts lifecycle events, so a dashboard-only pod (`worker: false`) sees events from a run executing on a worker pod. The dashboard exposes `@Sse('runs/:id/stream')` and `durableClient.streamRun(id, onEvent)` — live updates without polling.
  - **Cooperative cancellation**: `engine.cancel(runId)` broadcasts the cancel; `engine.onCancel(fn)` lets a worker bridge abort in-flight work instead of finishing it just to have the result discarded. Events are deduped by originating `instanceId` so a broker echo doesn't double-deliver.

## 0.4.1

### Patch Changes

- Fix the `./client` SDK export: the build now rebuilds `dist/client` (it was stale — shipping the pre-0.2.0 `StepCheckpoint` with no `input`/`events`/`pending`) and `package.json` declares the `./client` subpath export so `@dudousxd/nestjs-durable-dashboard/client` resolves with the current types (`StepEvent`, `StepCheckpoint.events`, the `pending` status).

## 0.4.0

### Minor Changes

- Step-level observability + breakpoints, as a first-class transport-agnostic, cross-language capability.

  - **Step events**: a step records structured `StepEvent`s — debug/info/warn/error log lines and per-sub-process outcomes (`ok`/`failed`/`skipped`). Local steps get a `StepLogger` (`ctx.step(name, (log) => …)`); remote workers attach the same `StepEvent[]` to their `StepResult` (the Python SDK's `StepContext` is the cross-language twin), so a step that fans out internally — e.g. N parallel p-processes — shows which succeeded, failed, or weren't validated, even when the step itself completes. Events are checkpointed (`StepCheckpoint.events`) and rendered under the step in the dashboard, with at-a-glance sub-process counts on the graph node.
  - **Breakpoints**: `ctx.breakpoint(label?)` pauses a run at a point (a visible `pending` checkpoint, zero compute) until it's resumed from the dashboard's **Continue** button or `engine.continue(runId)`. Gate it on your own config to make breakpoints opt-in per run.
  - **Stores**: added the `events` column to all four adapters. The TypeORM auto-schema is now self-healing — it back-fills additive nullable columns (`input`, `events`, `enqueuedAt`, …) on a table that predates them, so an existing deployment upgrades without a manual migration.

## 0.3.0

### Minor Changes

- Add `apiBasePath` to `DurableDashboardModule.forRoot` so the UI and its JSON API can mount on
  different paths: serve the SPA at a page-friendly `basePath` (e.g. `/durable`) while the API lives
  under your app's `/api` prefix (e.g. `apiBasePath: '/api/durable'`) to inherit its auth/proxy. The
  SPA is told its API base at serve time. Defaults to `<basePath>/api`, so existing mounts are
  unchanged.

## 0.2.2

### Patch Changes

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

## 0.2.1

### Patch Changes

- Record a step's **input** on its checkpoint, alongside the output. A remote step's `ctx.call` args
  are now persisted and surfaced in the dashboard step panel ("Input" + "Output" shown separately,
  instead of only the output) — so you can see what a step was called with, not just what it returned.
  Stored as a nullable column across all four store adapters; the in-memory store carries it for free.

## 0.2.0

### Minor Changes

- Make the dashboard mount path configurable via `DurableDashboardModule.forRoot({ basePath })`.
  Previously the control plane was hardcoded to `/durable`; now you can mount it anywhere — e.g.
  `forRoot({ basePath: '/api/durable' })` to bring it under your app's `/api` prefix so its auth/proxy
  rules cover the dashboard API too. The SPA's asset URLs and API base are derived from `basePath` at
  serve time, so the bundle works at any mount point.

  **Breaking:** import via `DurableDashboardModule.forRoot()` instead of the bare `DurableDashboardModule`
  (`forRoot()` with no args keeps the previous `/durable` default). Requires `@nestjs/core` as a peer
  (for `RouterModule`) — already present in every NestJS app.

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
