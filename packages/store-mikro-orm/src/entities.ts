import type { RunStatus, StepKind } from '@dudousxd/nestjs-durable-core';
import { EntityRepositoryType, EntitySchema } from '@mikro-orm/core';
import {
  BufferedEventRepository,
  BufferedSignalRepository,
  RunAttributeRepository,
  ScheduleRepository,
  SignalIdRepository,
  SignalWaiterRepository,
  StepCheckpointRepository,
  WorkflowRunRepository,
} from './repositories';

/**
 * How property names map to physical column names. The durable tables are adapter-agnostic: a run
 * written by one store adapter must be readable by another, so every adapter has to agree on the
 * physical column names. The default is `'snake_case'` (the canonical, matched by the TypeORM,
 * Prisma and Drizzle adapters). `'preserve'` keeps the camelCase property name verbatim (what the
 * old TypeORM/Prisma adapters produced before they were pinned). A function lets you supply any
 * custom mapping.
 *
 * The choice is pinned EXPLICITLY onto the entity schema rather than left to the host ORM's naming
 * strategy — depending on the host strategy is what silently diverged the adapters and broke a store
 * swap against an existing table.
 */
export type DurableColumnNaming = 'snake_case' | 'preserve' | ((property: string) => string);

function snakeCase(property: string): string {
  return property.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/**
 * Fractional-second digits on every timestamp column. MySQL's `datetime` defaults to 0 and ROUNDS
 * the milliseconds away, which moves leases, timers and event order by up to half a second. 6 rather
 * than 3 because it is Postgres's default `timestamptz` precision, so pinning it changes no
 * Postgres column; SQLite ignores it.
 */
export const DATETIME_PRECISION = 6;

function columnNamer(naming: DurableColumnNaming): (property: string) => string {
  if (naming === 'snake_case') return snakeCase;
  if (naming === 'preserve') return (property) => property;
  return naming;
}

// Plain classes (no decorators): the schema/column mapping lives on the EntitySchema built by
// `durableEntities`, so the same class can be registered under different column names. The store
// still references these classes for `em.create`/`getMetadata`.

export class WorkflowRunEntity {
  [EntityRepositoryType]?: WorkflowRunRepository;

  id!: string;
  workflow!: string;
  workflowVersion!: string;
  status!: RunStatus;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  wakeAt?: Date;
  lockedBy?: string;
  lockedUntil?: Date;
  awaitingDecisionTaskId?: string;
  recoveryAttempts?: number;
  tags?: string[] | null;
  searchAttributes?: Record<string, string | number | boolean> | null;
  priority?: number | null;
  namespace!: string;
  origin?: string | null;
  tenantId?: string | null;
  tenantKind?: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class StepCheckpointEntity {
  [EntityRepositoryType]?: StepCheckpointRepository;

  runId!: string;
  seq!: number;
  name!: string;
  kind!: StepKind;
  stepId!: string;
  status!: 'pending' | 'running' | 'completed' | 'failed';
  input?: unknown;
  output?: unknown;
  error?: unknown;
  events?: unknown;
  attempts!: number;
  workerGroup?: string;
  parallelGroup?: string;
  wakeAt?: Date | null;
  enqueuedAt?: Date;
  startedAt!: Date;
  finishedAt!: Date;
}

/**
 * Normalized side-table for search attributes: one row per (run, key), so range/equality predicates
 * push DOWN into SQL (an EXISTS join indexed on `(key, numValue)` / `(key, strValue)`) instead of a
 * coarse scan + in-process filter. Maintained on every createRun/updateRun. Numbers land in
 * `numValue`, strings/booleans in `strValue` (booleans as "true"/"false"); see normalizeAttributeRows.
 */
export class RunAttributeEntity {
  [EntityRepositoryType]?: RunAttributeRepository;

  runId!: string;
  key!: string;
  strValue?: string | null;
  numValue?: number | null;
}

export class SignalWaiterEntity {
  [EntityRepositoryType]?: SignalWaiterRepository;

  token!: string;
  runId!: string;
  seq!: number;
  parallelGroup?: string | null;
}

export class BufferedSignalEntity {
  [EntityRepositoryType]?: BufferedSignalRepository;

  id!: number;
  token!: string;
  payload?: unknown;
}

/** A published event that matched no live waiter (see `engine.publishEvent`'s buffering). Keyed by a
 *  caller-minted `id` (a uuid, not autoincrement — `removeBufferedEvent` targets it directly), not by
 *  `runId`: events are name-based pub/sub, not tied to any one run. */
export class BufferedEventEntity {
  [EntityRepositoryType]?: BufferedEventRepository;

  id!: string;
  name!: string;
  payload?: unknown;
  publishedAt!: Date;
}

/** A signal dedupe id (`engine.signal(token, payload, { id })`): deduplicates until `expiresAt`. */
export class SignalIdEntity {
  [EntityRepositoryType]?: SignalIdRepository;

  token!: string;
  signalId!: string;
  /** Epoch ms as a `bigint` column — exact, unlike a DATETIME. Drivers may hand it back as a string. */
  expiresAt!: number | string | bigint;
}

/** A persisted schedule (`engine.schedules`). `spec`/`state` are engine-owned JSON documents. */
export class ScheduleEntity {
  [EntityRepositoryType]?: ScheduleRepository;

  id!: string;
  namespace!: string;
  workflow!: string;
  paused!: boolean;
  /** Epoch ms as a `bigint` column — exact, so `updateSchedule`'s compare-and-set can't be defeated
   *  by a DATETIME's truncated milliseconds. Drivers may hand it back as a string. */
  nextFireAt?: number | string | bigint | null;
  tags?: string[] | null;
  spec!: Record<string, unknown>;
  state!: Record<string, unknown>;
  tenantId?: string | null;
  tenantKind?: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

/** Postgres identifiers are at most 63 bytes; the name is written into every statement, quoted. */
const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * Validate a durable `schema` option: an identifier of at most 63 characters. Returns it, or
 * `undefined` when none is set.
 */
export function durableSchemaName(schema: string | undefined): string | undefined {
  if (schema === undefined) return undefined;
  if (!SCHEMA_NAME.test(schema) || schema.length > 63) {
    throw new Error(
      `[nestjs-durable] invalid schema ${JSON.stringify(schema)}: use letters, digits, _ or $ (not first), at most 63 characters.`,
    );
  }
  return schema;
}

/**
 * MikroORM global filter condition for the `namespace` read boundary. Returns `{}` (no restriction)
 * when `namespace` is undefined — the operator (control plane) sees all tenants. Returns a
 * `{ namespace }` equality predicate otherwise, confining the query to that tenant's rows.
 */
function namespaceFilterCond(args?: { namespace?: string }): { namespace?: string } {
  if (args?.namespace === undefined) return {};
  return { namespace: args.namespace };
}

/**
 * Build the durable MikroORM entity schemas with column names pinned per `naming` (default
 * `'snake_case'`). Register the result in your MikroORM config / `MikroOrmModule.forFeature`.
 *
 * ```ts
 * entities: durableEntities({ naming: 'snake_case' })
 * ```
 *
 * `schema` puts every durable table in that database schema (Postgres) or database (MySQL):
 * `durableEntities({ schema: 'durable' })`. Not supported on SQLite.
 */
export function durableEntities(
  options: { naming?: DurableColumnNaming; schema?: string } = {},
): EntitySchema[] {
  const col = columnNamer(options.naming ?? 'snake_case');
  // The database schema (Postgres) or database (MySQL) every durable table lives in, named in every
  // statement. Absent, the tables stay unqualified exactly as before.
  const schema = durableSchemaName(options.schema);
  const where = schema === undefined ? {} : { schema };

  const workflowRuns = new EntitySchema<WorkflowRunEntity>({
    class: WorkflowRunEntity,
    tableName: 'durable_workflow_runs',
    ...where,
    // Wired per schema rather than once on the class: `durableEntities` can be called again with a
    // different `naming`, and each call builds a distinct EntitySchema over the same class.
    repository: () => WorkflowRunRepository,
    // Global filter: confines every read to the tenant's namespace when the store is scoped.
    // The `cond` returns `{}` (no-op) when the `namespace` arg is `undefined`, so an unscoped
    // (operator / control-plane) store sees all rows unchanged — existing behaviour is preserved.
    filters: {
      namespace: {
        name: 'namespace',
        cond: namespaceFilterCond,
        default: true,
        // Optional args: the store's own forks set the scope via `setFilterParams` (undefined =
        // operator, sees all), but an external consumer that shares this ORM (an operator app reading
        // WorkflowRunEntity through its own EntityManager) never sets it. Without this, MikroORM
        // throws "No arguments provided for filter 'namespace'" on those queries. `args: false` makes
        // the param optional — cond then receives `undefined` and no-ops (sees all), which is exactly
        // the operator view, while a scoped store still passes its namespace through.
        args: false,
      },
    },
    // Indexes mirror the Prisma adapter so a store swap keeps the same plan. The poller hits these
    // every tick: `(status, wakeAt)` serves both the due-timer scan (status='suspended' AND wakeAt<=now)
    // and, via its `status` prefix, the pending/incomplete status lookups; `(workflow, status)` serves
    // the per-workflow timeout sweep. Without them every poll is a full scan of a table that only grows.
    indexes: [
      { name: 'durable_workflow_runs_status_wake_at_idx', properties: ['status', 'wakeAt'] },
      {
        name: 'durable_workflow_runs_workflow_status_created_idx',
        properties: ['workflow', 'status', 'createdAt'],
      },
      {
        name: 'durable_workflow_runs_namespace_status_idx',
        properties: ['namespace', 'status', 'createdAt'],
      },
      // App-facing reads with tenancy on: `tenant_id = ? ORDER BY created_at DESC`.
      { name: 'durable_workflow_runs_tenant_idx', properties: ['tenantId', 'createdAt'] },
      // `listRuns` pages newest first: a console's page reads its rows off this index instead of
      // sorting every run that matches.
      { name: 'durable_workflow_runs_created_at_idx', properties: ['createdAt', 'id'] },
    ],
    properties: {
      id: { type: 'string', primary: true, fieldName: col('id') },
      workflow: { type: 'string', fieldName: col('workflow') },
      workflowVersion: { type: 'string', fieldName: col('workflowVersion') },
      status: { type: 'string', fieldName: col('status') },
      input: { type: 'json', nullable: true, fieldName: col('input') },
      output: { type: 'json', nullable: true, fieldName: col('output') },
      error: { type: 'json', nullable: true, fieldName: col('error') },
      wakeAt: {
        type: 'Date',
        length: DATETIME_PRECISION,
        nullable: true,
        fieldName: col('wakeAt'),
      },
      lockedBy: { type: 'string', nullable: true, fieldName: col('lockedBy') },
      lockedUntil: {
        type: 'Date',
        length: DATETIME_PRECISION,
        nullable: true,
        fieldName: col('lockedUntil'),
      },
      // REMOTE turn the engine suspended on awaiting a decision; matched by completeRemoteDecision so
      // only the currently-awaited turn's decision is applied. Nullable: cleared when a decision lands.
      awaitingDecisionTaskId: {
        type: 'string',
        nullable: true,
        fieldName: col('awaitingDecisionTaskId'),
      },
      recoveryAttempts: { type: 'integer', nullable: true, fieldName: col('recoveryAttempts') },
      tags: { type: 'json', nullable: true, fieldName: col('tags') },
      searchAttributes: { type: 'json', nullable: true, fieldName: col('searchAttributes') },
      priority: { type: 'integer', nullable: true, fieldName: col('priority') },
      namespace: { type: 'string', default: 'default', fieldName: col('namespace') },
      // Which library/module registered the workflow this run belongs to (e.g.
      // `@dudousxd/nestjs-catalog-pipeline`), derived at registration time — never caller input.
      //
      // NULLABLE WITH NO DEFAULT, deliberately unlike `namespace` above. `namespace` can honestly
      // default a pre-existing row to `'default'` (that IS the namespace an unscoped engine ran it
      // in); an origin cannot be reconstructed after the fact, so a row written before this column
      // existed must read back as `undefined` = "unknown". Stamping it `'app'`/`'unknown'` would be
      // indistinguishable from a real registration in the dashboard's facet — a wrong origin is worse
      // than an absent one. Two MikroORM specifics reinforce it: a `default` here would NOT be
      // back-filled onto existing rows anyway (the DDL default only applies to new inserts, and a
      // TypeScript field initialiser never runs for rows the ORM did not create), so a default would
      // buy nothing but a lie for future rows.
      //
      // No index, unlike `namespace`. That one is on the HOT path — every poll tick filters
      // `listPendingRuns`/`listDueTimers`/`listIncompleteRuns` by it, hence
      // `durable_workflow_runs_namespace_status_idx`. Nothing filters by `origin` except the
      // dashboard's `listRuns`, where it is ANDed with the `status`/`workflow` predicates that
      // `durable_workflow_runs_status_wake_at_idx` / `..._workflow_status_idx` already bound. If a
      // deployment ever makes origin-filtered listings hot, add the composite index in your own
      // migration rather than here.
      origin: { type: 'string', nullable: true, fieldName: col('origin') },
      // The CUSTOMER (tenancy) the run belongs to — not the worker-pool `namespace`. Nullable, no
      // default: NULL = no tenant, which is every run while tenancy is off. Added in place by the
      // boot-time schema heal.
      tenantId: { type: 'string', nullable: true, fieldName: col('tenantId') },
      tenantKind: { type: 'string', nullable: true, fieldName: col('tenantKind') },
      createdAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('createdAt') },
      updatedAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('updatedAt') },
    },
  });

  const stepCheckpoints = new EntitySchema<StepCheckpointEntity>({
    class: StepCheckpointEntity,
    tableName: 'durable_step_checkpoints',
    ...where,
    repository: () => StepCheckpointRepository,
    // `(runId, parallelGroup, seq)` serves the run detail's per-group reads — `checkpointStats` with a
    // group and `queryCheckpoints` paging one fan in `seq` order — without scanning the whole run.
    // Mirrors the Prisma adapter's index of the same name.
    indexes: [
      {
        name: 'durable_step_checkpoints_group_idx',
        properties: ['runId', 'parallelGroup', 'seq'],
      },
    ],
    properties: {
      runId: { type: 'string', primary: true, fieldName: col('runId') },
      seq: { type: 'integer', primary: true, fieldName: col('seq') },
      name: { type: 'string', fieldName: col('name') },
      kind: { type: 'string', fieldName: col('kind') },
      stepId: { type: 'string', fieldName: col('stepId') },
      status: { type: 'string', fieldName: col('status') },
      input: { type: 'json', nullable: true, fieldName: col('input') },
      output: { type: 'json', nullable: true, fieldName: col('output') },
      error: { type: 'json', nullable: true, fieldName: col('error') },
      events: { type: 'json', nullable: true, fieldName: col('events') },
      attempts: { type: 'integer', fieldName: col('attempts') },
      workerGroup: { type: 'string', nullable: true, fieldName: col('workerGroup') },
      // A ctx.gather/ctx.all fan tags every sibling step with the same group string so the dashboard
      // renders them as one "ran in parallel" group. The core engine sets it (incl. from a remote
      // worker's recordStep), but it was never persisted here — so the fan always rendered as N
      // sequential singles. Nullable: only fan-out steps carry it.
      parallelGroup: { type: 'string', nullable: true, fieldName: col('parallelGroup') },
      wakeAt: {
        type: 'Date',
        length: DATETIME_PRECISION,
        nullable: true,
        fieldName: col('wakeAt'),
      },
      enqueuedAt: {
        type: 'Date',
        length: DATETIME_PRECISION,
        nullable: true,
        fieldName: col('enqueuedAt'),
      },
      startedAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('startedAt') },
      finishedAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('finishedAt') },
    },
  });

  const runAttributes = new EntitySchema<RunAttributeEntity>({
    class: RunAttributeEntity,
    tableName: 'durable_run_attributes',
    ...where,
    repository: () => RunAttributeRepository,
    // The search-attribute EXISTS join (see the class docstring) pushes equality/range predicates down
    // onto `(key, numValue)` / `(key, strValue)`; mirror the Prisma adapter so those scans stay indexed.
    indexes: [
      { name: 'durable_run_attributes_key_num_idx', properties: ['key', 'numValue'] },
      { name: 'durable_run_attributes_key_str_idx', properties: ['key', 'strValue'] },
    ],
    properties: {
      runId: { type: 'string', primary: true, fieldName: col('runId') },
      key: { type: 'string', primary: true, fieldName: col('key') },
      strValue: { type: 'string', nullable: true, fieldName: col('strValue') },
      // `float`/`double` is portable across SQLite/MySQL/Postgres for numeric range scans.
      numValue: { type: 'float', nullable: true, fieldName: col('numValue') },
    },
  });

  const signalWaiters = new EntitySchema<SignalWaiterEntity>({
    class: SignalWaiterEntity,
    tableName: 'durable_signal_waiters',
    ...where,
    repository: () => SignalWaiterRepository,
    // A run's waiters: the `ctx.all` join barrier probes them once per settled child.
    indexes: [{ name: 'durable_signal_waiters_run_id_idx', properties: ['runId'] }],
    properties: {
      token: { type: 'string', primary: true, fieldName: col('token') },
      runId: { type: 'string', fieldName: col('runId') },
      seq: { type: 'integer', fieldName: col('seq') },
      // A ctx.gather_children/ctx.all child fan-out tags every awaited child with the same group; the
      // engine threads it onto the waiter so the resolving `signal:child:` checkpoint carries it and the
      // dashboard renders the fan as one parallel group. Nullable: only fan-out child waiters carry it.
      parallelGroup: { type: 'string', nullable: true, fieldName: col('parallelGroup') },
    },
  });

  const bufferedSignals = new EntitySchema<BufferedSignalEntity>({
    class: BufferedSignalEntity,
    tableName: 'durable_buffered_signals',
    ...where,
    repository: () => BufferedSignalRepository,
    properties: {
      id: { type: 'integer', primary: true, autoincrement: true, fieldName: col('id') },
      token: { type: 'string', index: true, fieldName: col('token') },
      payload: { type: 'json', nullable: true, fieldName: col('payload') },
    },
  });

  const bufferedEvents = new EntitySchema<BufferedEventEntity>({
    class: BufferedEventEntity,
    tableName: 'durable_buffered_events',
    ...where,
    repository: () => BufferedEventRepository,
    // `(name, publishedAt)` serves both `listBufferedEvents`'s name-scoped scan and its oldest-first
    // ordering in one index.
    indexes: [
      {
        name: 'durable_buffered_events_name_published_at_idx',
        properties: ['name', 'publishedAt'],
      },
    ],
    properties: {
      // Caller-minted uuid (engine.publishEvent), not autoincrement — removeBufferedEvent targets it
      // directly and needs to be handed the SAME id it was buffered with.
      id: { type: 'string', primary: true, fieldName: col('id') },
      name: { type: 'string', fieldName: col('name') },
      payload: { type: 'json', nullable: true, fieldName: col('payload') },
      publishedAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('publishedAt') },
    },
  });

  const signalIds = new EntitySchema<SignalIdEntity>({
    class: SignalIdEntity,
    tableName: 'durable_signal_ids',
    ...where,
    repository: () => SignalIdRepository,
    // The expired-id sweep (`expires_at <= now`).
    indexes: [{ name: 'durable_signal_ids_expires_at_idx', properties: ['expiresAt'] }],
    properties: {
      token: { type: 'string', primary: true, fieldName: col('token') },
      signalId: { type: 'string', primary: true, fieldName: col('signalId') },
      expiresAt: { type: 'bigint', fieldName: col('expiresAt') },
    },
  });

  const schedules = new EntitySchema<ScheduleEntity>({
    class: ScheduleEntity,
    tableName: 'durable_schedules',
    ...where,
    repository: () => ScheduleRepository,
    // The poll's "due by T" scan: `paused = false AND next_fire_at <= T ORDER BY next_fire_at`.
    indexes: [
      { name: 'durable_schedules_due_idx', properties: ['paused', 'nextFireAt'] },
      { name: 'durable_schedules_tenant_idx', properties: ['tenantId'] },
    ],
    properties: {
      id: { type: 'string', primary: true, fieldName: col('id') },
      namespace: { type: 'string', default: 'default', fieldName: col('namespace') },
      workflow: { type: 'string', fieldName: col('workflow') },
      paused: { type: 'boolean', default: false, fieldName: col('paused') },
      nextFireAt: { type: 'bigint', nullable: true, fieldName: col('nextFireAt') },
      tags: { type: 'json', nullable: true, fieldName: col('tags') },
      spec: { type: 'json', fieldName: col('spec') },
      state: { type: 'json', fieldName: col('state') },
      // The customer the schedule (and every run it starts) belongs to. NULL = none.
      tenantId: { type: 'string', nullable: true, fieldName: col('tenantId') },
      tenantKind: { type: 'string', nullable: true, fieldName: col('tenantKind') },
      createdAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('createdAt') },
      updatedAt: { type: 'Date', length: DATETIME_PRECISION, fieldName: col('updatedAt') },
    },
  });

  return [
    workflowRuns,
    stepCheckpoints,
    runAttributes,
    signalWaiters,
    bufferedSignals,
    bufferedEvents,
    signalIds,
    schedules,
  ];
}

/** Durable entity schemas with the canonical `'snake_case'` column names. */
export const ENTITIES = durableEntities();
