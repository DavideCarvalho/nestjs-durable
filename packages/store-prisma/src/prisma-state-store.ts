import {
  type AttributeFilter,
  attributePredicateOperands,
  axisIsRunColumn,
  type CheckpointNameKind,
  type CheckpointQuery,
  type CheckpointStat,
  type ChildWait,
  clearTerminalSingletonAdmission,
  LIFECYCLE_REGISTRY_WORKFLOW,
  mergeRunFacetRows,
  mergeRunValueFacetRows,
  normalizeAttributeRows,
  type OwnedLeaseReclaim,
  parseDuration,
  type RetentionPolicy,
  RUN_VALUE_FACET_SCAN,
  type RunFacetQuery,
  type RunFacetRow,
  type RunQuery,
  type RunStatus,
  type RunValueAxis,
  type RunValueFacetOptions,
  type RunValueFacetRow,
  retentionKeeps,
  runValueFacetsFromRuns,
  type ScheduleQuery,
  type ScheduleRecord,
  SINGLETON_ACTIVE_STATUSES,
  SINGLETON_LOCK_CHUNK,
  type SignalWaiter,
  type StateStore,
  type StepCheckpoint,
  type StepError,
  type StepEvent,
  type StepResultSettlement,
  type StepSettlement,
  type BufferedSignalRow as StoreBufferedSignalRow,
  settleResultsWithPlainCalls,
  singletonAdmissionDenialPatch,
  singletonAdmissionTags,
  singletonClaimantIds,
  TERMINAL_RUN_STATUSES,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';

/**
 * Workflows a retention policy never sees: lifecycle registry runs are neither pruned nor counted
 * toward `maxCount`.
 */
const RETENTION_EXCLUDED = [LIFECYCLE_REGISTRY_WORKFLOW];

/** `listPendingStepGroups`: how many runs' checkpoints one read covers. */
const STEP_GROUP_RUNS = 500;

/** How many run ids `listRuns` loads per `IN (...)`, so an unbounded listing stays under every
 *  engine's bind-parameter limit. */
const LIST_RUNS_LOAD_CHUNK = 500;

/* The Prisma client is generated per-schema, so the adapter can't import a concrete one. Instead
   it depends on this structural surface — the three model delegates and the methods it uses. A
   real `PrismaClient` (with the models from prisma/schema.prisma added) satisfies it. Query-arg
   shapes are Prisma's own generics, so they're left as `any` at this single boundary; the row
   return types are precise, which is what the mapping code below relies on. */

interface RunRow {
  id: string;
  workflow: string;
  workflowVersion: string;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
  wakeAt: bigint | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  awaitingDecisionTaskId: string | null;
  recoveryAttempts: number | null;
  tags: unknown;
  searchAttributes: unknown;
  priority: number | null;
  /** NOT NULL in the schema (defaulted to `'default'`), so every row carries a real namespace. */
  namespace: string;
  origin: string | null;
  /** The customer (tenancy); NULL = none. */
  tenantId: string | null;
  tenantKind: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface CheckpointRow {
  runId: string;
  seq: number;
  name: string;
  kind: string;
  stepId: string;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
  events: unknown;
  attempts: number;
  workerGroup: string | null;
  parallelGroup: string | null;
  wakeAt: bigint | null;
  enqueuedAt: Date | null;
  startedAt: Date;
  finishedAt: Date;
}

interface WaiterRow {
  token: string;
  runId: string;
  seq: number;
  parallelGroup: string | null;
}

interface RunAttributeRow {
  runId: string;
  key: string;
  strValue: string | null;
  numValue: number | null;
}

interface BufferedSignalRow {
  id: bigint;
  token: string;
  payload: unknown;
}

interface BufferedEventRow {
  id: string;
  name: string;
  payload: unknown;
  publishedAt: bigint;
}

// Prisma's per-model query args are generated generics; left as `any` at this single boundary.
type Args = any;

interface Delegate<Row> {
  create(args: Args): Promise<Row>;
  createMany(args: Args): Promise<{ count: number }>;
  findUnique(args: Args): Promise<Row | null>;
  findFirst(args?: Args): Promise<Row | null>;
  findMany(args?: Args): Promise<Row[]>;
  update(args: Args): Promise<Row>;
  updateMany(args: Args): Promise<{ count: number }>;
  upsert(args: Args): Promise<Row>;
  delete(args: Args): Promise<Row>;
  deleteMany(args?: Args): Promise<{ count: number }>;
  count(args?: Args): Promise<number>;
  /** Aggregate form — used by the run facets and `checkpointStats`, whose rows are aggregate cells,
   *  not model rows, so the result type is stated at the call site rather than derived from `Row`. */
  groupBy(args: Args): Promise<Record<string, unknown>[]>;
}

interface SignalIdRow {
  token: string;
  signalId: string;
  expiresAt: bigint;
}

interface ScheduleRow {
  id: string;
  namespace: string;
  workflow: string;
  paused: boolean;
  nextFireAt: bigint | null;
  tags: unknown;
  spec: unknown;
  state: unknown;
  tenantId: string | null;
  tenantKind: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DurablePrismaTx {
  durableWorkflowRun: Delegate<RunRow>;
  durableStepCheckpoint: Delegate<CheckpointRow>;
  durableRunAttribute: Delegate<RunAttributeRow>;
  durableSignalWaiter: Delegate<WaiterRow>;
  durableBufferedSignal: Delegate<BufferedSignalRow>;
  durableBufferedEvent: Delegate<BufferedEventRow>;
  /** Only needed for persisted schedules (`engine.schedules`) — add the `DurableSchedule` model. */
  durableSchedule?: Delegate<ScheduleRow>;
  /** Only needed for signal dedupe (`signal(..., { id })`) — add the `DurableSignalId` model. */
  durableSignalId?: Delegate<SignalIdRow>;
}

export interface DurablePrismaClient extends DurablePrismaTx {
  /** Prisma's interactive-transaction form: runs `fn` with a tx-scoped client and commits on resolve. */
  $transaction<T>(fn: (tx: DurablePrismaTx) => Promise<T>): Promise<T>;
}

/**
 * The `namespace` read boundary as a spreadable Prisma `where` fragment.
 *
 * `undefined` means NO RESTRICTION — `{}` — because that is the operator (control-plane) view that
 * sees every tenant, and it is what the engine passes when it runs unscoped. It does NOT mean
 * "namespace IS NULL": the column is NOT NULL, so `{ namespace: undefined }` would be Prisma's
 * "ignore this predicate" anyway, but `{ namespace: null }` would match nothing in production while
 * still looking correct in a single-tenant test where every worker polls unscoped.
 *
 * A named namespace is plain equality, so a worker sees only its own tenant's rows — the boundary
 * {@link WorkflowRun.namespace} promises for the four worker paths (pick up, recover, resume timers,
 * time out).
 */
/** Options for a {@link PrismaStateStore}. */
export interface PrismaStateStoreOptions {
  /**
   * The schema (Postgres) or database (MySQL) the durable tables live in. Put the same name on the
   * durable models (`@@schema("durable")`, with `schemas = [...]` on your datasource) so the Prisma
   * client qualifies its own queries; this option qualifies the store's raw SQL. Never set
   * `search_path` (or the URL's `?schema=`) for this. Postgres only: Prisma has no `@@schema` on
   * MySQL, and SQLite has no schemas, so either fails at construction. Default: unqualified.
   */
  schema?: string | undefined;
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
 * A durable table as raw SQL names it. `unqualified` is the exact text used without a schema (quoted
 * or bare, as each statement always wrote it); with one, both parts are quoted for the dialect.
 */
function rawTable(
  unqualified: string,
  schema: string | undefined,
  dialect: 'postgres' | 'mysql',
): string {
  if (schema === undefined) return unqualified;
  const name = unqualified.replace(/^["`]|["`]$/g, '');
  return dialect === 'postgres' ? `"${schema}"."${name}"` : `\`${schema}\`.\`${name}\``;
}

function namespaceWhere(namespace?: string): { namespace?: string } {
  if (namespace === undefined) return {};
  return { namespace };
}

/**
 * Prisma-backed `StateStore`. Pass your `PrismaClient` after adding the models from
 * `prisma/schema.prisma` to your schema. JSON columns carry the run/step payloads directly;
 * `wakeAt` is a `BigInt` (epoch ms).
 *
 * Every path a worker acts on is namespace-scoped when it is given one — `listPendingRuns` (pick up),
 * `listIncompleteRuns` (recover), `listDueTimers` (resume timers) and `listRuns`'s `namespace`
 * (the engine's timeout sweep). Omit it for the operator view across all tenants. Point-reads
 * (`getRun`, checkpoints) are deliberately NOT scoped, per {@link StateStore}.
 */
export class PrismaStateStore implements StateStore {
  // The round-trip-saving optional methods, bound on Postgres, MySQL and SQLite (see
  // `PrismaRoundTrips`; on SQLite the lease reads and wake looks are `PrismaSqliteRoundTrips`).
  readonly tryLockRunAndGetWithEvents?: (
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ) => Promise<{ run: WorkflowRun; eventIds: string[] } | null>;
  readonly listEventIdsAndSettledSeqs?: (
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ) => Promise<{ eventIds: string[]; settledSeqs: number[] }>;
  readonly settleResultsIfPending?: (
    results: StepResultSettlement[],
  ) => Promise<(StepCheckpoint | null)[]>;
  readonly insertCheckpointIfAbsent?: (checkpoint: StepCheckpoint) => Promise<boolean>;
  readonly tryLockRunAndGet?: (
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ) => Promise<WorkflowRun | null>;
  readonly claimPendingRuns?: (
    limit: number,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    namespace?: string,
  ) => Promise<WorkflowRun[]>;

  /** Raw single-statement writes on Postgres/MySQL (Prisma wraps `updateMany` in a transaction). */
  private readonly fast?: PrismaRoundTrips;

  private readonly schema: string | undefined;

  constructor(
    private readonly db: DurablePrismaClient,
    options: PrismaStateStoreOptions = {},
  ) {
    const provider = (db as unknown as { _activeProvider?: string })._activeProvider;
    this.schema = durableSchemaName(options.schema);
    if (this.schema !== undefined && provider === 'sqlite') {
      throw new Error(
        `[nestjs-durable] store-prisma: the schema option (${JSON.stringify(this.schema)}) is not supported on SQLite, which has no schemas. Remove it.`,
      );
    }
    if (this.schema !== undefined && provider === 'mysql') {
      // The client could not qualify its own queries: Prisma's `@@schema` is not available on MySQL.
      throw new Error(
        `[nestjs-durable] store-prisma: the schema option (${JSON.stringify(this.schema)}) is not supported on MySQL, where Prisma has no multi-schema support (\`@@schema\`). Point the client's connection at that database instead, or use the MikroORM or TypeORM store.`,
      );
    }
    const raw = typeof (db as unknown as RawPrismaClient).$queryRawUnsafe === 'function';
    if (raw && provider === 'sqlite') {
      // SQLite: the lease reads and the wake looks in one statement each (raw SQL, RETURNING); the
      // settles and claims keep Prisma's own calls.
      const lite = new PrismaSqliteRoundTrips(db);
      this.tryLockRunAndGet = (runId, owner, until, now) =>
        lite.tryLockRunAndGet(runId, owner, until, now);
      this.tryLockRunAndGetWithEvents = (runId, owner, until, now, eventName, limit) =>
        lite.tryLockRunAndGetWithEvents(runId, owner, until, now, eventName, limit);
      this.listEventIdsAndSettledSeqs = (eventName, limit, runId, seqs) =>
        lite.listEventIdsAndSettledSeqs(eventName, limit, runId, seqs);
      const fast = new PrismaRoundTrips(db, 'sqlite', this, undefined);
      this.fast = fast;
      this.insertCheckpointIfAbsent = (cp) => fast.insertCheckpointIfAbsent(cp);
      this.settleResultsIfPending = (results) => fast.settleResultsIfPending(results);
      this.claimPendingRuns = (limit, owner, until, now, ns) =>
        fast.claimPendingRuns(limit, owner, until, now, ns);
      return;
    }
    const dialect =
      raw && provider === 'postgresql'
        ? 'postgres'
        : raw && provider === 'mysql'
          ? 'mysql'
          : undefined;
    if (!dialect) return;
    const fast = new PrismaRoundTrips(db, dialect, this, this.schema);
    this.tryLockRunAndGetWithEvents = (runId, owner, until, now, eventName, limit) =>
      fast.tryLockRunAndGetWithEvents(runId, owner, until, now, eventName, limit);
    this.listEventIdsAndSettledSeqs = (eventName, limit, runId, seqs) =>
      fast.listEventIdsAndSettledSeqs(eventName, limit, runId, seqs);
    this.fast = fast;
    this.insertCheckpointIfAbsent = (cp) => fast.insertCheckpointIfAbsent(cp);
    this.settleResultsIfPending = (results) => fast.settleResultsIfPending(results);
    this.claimPendingRuns = (limit, owner, until, now, ns) =>
      fast.claimPendingRuns(limit, owner, until, now, ns);
    if (dialect === 'postgres') {
      this.tryLockRunAndGet = (runId, owner, until, now) =>
        fast.tryLockRunAndGet(runId, owner, until, now);
    }
  }

  async tryAdmitSingleton(
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ): Promise<boolean> {
    const where = { workflow, status: { in: SINGLETON_ACTIVE_STATUSES } };
    const lockRows = rowLockDialect(this.db, this.schema);
    const claimants = lockRows
      ? singletonClaimantIds(
          // The primary, under the read-replicas extension: a lagging replica would leave rows out.
          await primaryOf(this.db).durableWorkflowRun.findMany({
            where,
            select: { id: true, tags: true },
            orderBy: { id: 'asc' },
          }),
          tag,
        )
      : [];
    return this.db.$transaction(async (tx) => {
      // Lock first, so concurrent claims cannot read the same free slot: this key's rows in one
      // global order, so claims queue instead of deadlocking, or, on a store with a single writer,
      // a locking write that takes its lock.
      if (lockRows) {
        for (let at = 0; at < claimants.length; at += SINGLETON_LOCK_CHUNK) {
          await lockRows(
            tx as unknown as RawPrismaClient,
            claimants.slice(at, at + SINGLETON_LOCK_CHUNK),
          );
        }
      } else {
        await tx.durableWorkflowRun.updateMany({ where, data: { workflow } });
      }
      const rows = await tx.durableWorkflowRun.findMany({ where });
      const runs = rows.map(fromRunRow);
      const tags = singletonAdmissionTags(runs, runId, tag, workflow, limit);
      if (!tags) {
        const patch = singletonAdmissionDenialPatch(runs, runId, tag, workflow, retryWakeAt);
        if (patch)
          await tx.durableWorkflowRun.update({ where: { id: runId }, data: toRunPatch(patch) });
        return false;
      }
      await tx.durableWorkflowRun.update({ where: { id: runId }, data: { tags } });
      return true;
    });
  }

  async createRun(run: WorkflowRun): Promise<void> {
    if (this.fast?.sqlite && normalizeAttributeRows(run.id, run.searchAttributes).length === 0) {
      await this.fast.createRunRaw(run);
      return;
    }
    // One INSERT: `create` also reads the row back to return it, in a transaction on MySQL.
    await this.db.durableWorkflowRun.createMany({ data: [toRunData(run)] });
    await this.reindexAttributes(run.id, run.searchAttributes);
  }

  async updateRun(runId: string, inputPatch: Partial<WorkflowRun>): Promise<void> {
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) => this.getRun(id))
        : inputPatch;
    // One UPDATE: `update` also reads the row back to return it, in a transaction on MySQL. A run
    // that does not exist still throws, as `update` does.
    const { count } = await this.db.durableWorkflowRun.updateMany({
      where: { id: runId },
      data: toRunPatch(patch),
    });
    if (count === 0 && !(await this.db.durableWorkflowRun.findUnique({ where: { id: runId } }))) {
      throw new Error(`run ${runId} not found`);
    }
    // Keep the side-table in step with the run's attributes whenever they're patched.
    if ('searchAttributes' in patch) await this.reindexAttributes(runId, patch.searchAttributes);
  }

  async updateRunIf(
    runId: string,
    expectedStatuses: RunStatus[],
    inputPatch: Partial<WorkflowRun>,
  ): Promise<boolean> {
    if (expectedStatuses.length === 0) return false;
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) => this.getRun(id))
        : inputPatch;
    // One conditional `updateMany` (`UPDATE … WHERE id = ? AND status IN (…)`): the status
    // predicate is the compare, the row count the answer, and a missing row matches nothing.
    const where = { id: runId, status: { in: expectedStatuses } };
    const data = toRunPatch(patch);
    // Nothing to write but (maybe) the attribute side-table: the compare is a read (an `updateMany`
    // with no data would report zero rows even on a match).
    // One raw UPDATE where it can be (Prisma's `updateMany` opens a transaction around it).
    const raw = Object.keys(data).length
      ? this.fast?.updateRunWhere(runId, expectedStatuses, patch)
      : undefined;
    const count = raw
      ? await raw
      : Object.keys(data).length
        ? (await this.db.durableWorkflowRun.updateMany({ where, data })).count
        : await this.db.durableWorkflowRun.count({ where });
    if (count === 0) return false;
    if ('searchAttributes' in patch) await this.reindexAttributes(runId, patch.searchAttributes);
    return true;
  }

  /** Rewrite a run's normalized attribute rows: delete the old set, insert the current one. Mirrors
   *  the in-memory store's reindex so the side-table always reflects the run's live searchAttributes. */
  private async reindexAttributes(
    runId: string,
    attributes: WorkflowRun['searchAttributes'],
  ): Promise<void> {
    await this.db.durableRunAttribute.deleteMany({ where: { runId } });
    const rows = normalizeAttributeRows(runId, attributes);
    if (rows.length) await this.db.durableRunAttribute.createMany({ data: rows });
  }

  async getRun(runId: string): Promise<WorkflowRun | null> {
    if (this.fast?.sqlite) return this.fast.getRunRaw(runId);
    const row = await this.db.durableWorkflowRun.findUnique({ where: { id: runId } });
    return row ? fromRunRow(row) : null;
  }

  async getRuns(runIds: string[]): Promise<WorkflowRun[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db.durableWorkflowRun.findMany({
      where: { id: { in: [...new Set(runIds)] } },
    });
    return rows.map(fromRunRow);
  }

  /** Ids only: which of `runIds` are finished. */
  async listFinishedRunIds(runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db.durableWorkflowRun.findMany({
      where: { id: { in: [...new Set(runIds)] }, status: { in: [...TERMINAL_RUN_STATUSES] } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** The distinct groups the unfinished runs' pending dispatched steps wait on. */
  async listPendingStepGroups(statuses: RunStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const runs = await this.db.durableWorkflowRun.findMany({
      where: { status: { in: statuses } },
      select: { id: true },
    });
    const groups = new Set<string>();
    for (let at = 0; at < runs.length; at += STEP_GROUP_RUNS) {
      const runIds = runs.slice(at, at + STEP_GROUP_RUNS).map((r) => r.id);
      const rows = await this.db.durableStepCheckpoint.findMany({
        where: { runId: { in: runIds }, kind: 'remote', status: 'pending' },
        select: { workerGroup: true },
        distinct: ['workerGroup'],
      });
      for (const row of rows) if (row.workerGroup) groups.add(row.workerGroup);
    }
    return [...groups];
  }

  async deleteRun(runId: string): Promise<void> {
    // Child rows first, then the run — checkpoints, signal waiters, attribute rows.
    await this.db.durableStepCheckpoint.deleteMany({ where: { runId } });
    await this.db.durableSignalWaiter.deleteMany({ where: { runId } });
    await this.db.durableRunAttribute.deleteMany({ where: { runId } });
    await this.db.durableWorkflowRun.deleteMany({ where: { id: runId } });
  }

  async deleteRuns(runIds: string[]): Promise<void> {
    if (runIds.length === 0) return;
    // Same cascade as deleteRun, one `IN (...)` per table, atomically.
    await this.db.$transaction(async (tx) => {
      await tx.durableStepCheckpoint.deleteMany({ where: { runId: { in: runIds } } });
      await tx.durableSignalWaiter.deleteMany({ where: { runId: { in: runIds } } });
      await tx.durableRunAttribute.deleteMany({ where: { runId: { in: runIds } } });
      await tx.durableWorkflowRun.deleteMany({ where: { id: { in: runIds } } });
    });
  }

  async pruneTerminalRuns(policy: RetentionPolicy, nowMs: number, limit: number): Promise<number> {
    // Only terminal statuses are ever eligible — a policy naming a live status would race the engine.
    const statuses = policy.statuses.filter((s) => TERMINAL_RUN_STATUSES.includes(s));
    if (statuses.length === 0 || limit <= 0) return 0;
    if (policy.maxAge == null && policy.maxCount == null) return 0;
    // A scoped policy only ever sees (and, for maxCount, counts) the runs its scope matches.
    const scoped = this.runWhere({
      ...(policy.scope ?? {}),
      statuses,
      excludeWorkflows: RETENTION_EXCLUDED,
    });
    const ids = new Set<string>();
    if (policy.maxAge != null) {
      const cutoff = new Date(nowMs - parseDuration(policy.maxAge));
      const rows = await this.db.durableWorkflowRun.findMany({
        where: { AND: [scoped, { updatedAt: { lt: cutoff } }] },
        select: { id: true, tags: true },
        orderBy: { updatedAt: 'asc' }, // oldest first
        take: limit,
      });
      // A run whose lifecycle event is still owed is kept until it is published.
      for (const r of rows) if (!retentionKeeps(r.tags)) ids.add(r.id);
    }
    if (policy.maxCount != null && ids.size < limit) {
      // Everything past the newest `maxCount` rows of the scoped status set (skipped by OFFSET).
      const rows = await this.db.durableWorkflowRun.findMany({
        where: scoped,
        select: { id: true, tags: true },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: policy.maxCount,
        take: limit,
      });
      for (const r of rows) {
        if (ids.size >= limit) break;
        if (!retentionKeeps(r.tags)) ids.add(r.id);
      }
    }
    const doomed = [...ids].slice(0, limit);
    await this.deleteRuns(doomed);
    return doomed.length;
  }

  async getCheckpoint(runId: string, seq: number): Promise<StepCheckpoint | null> {
    const row = await this.db.durableStepCheckpoint.findUnique({
      where: { runId_seq: { runId, seq } },
    });
    return row ? fromCheckpointRow(row) : null;
  }

  async getCheckpoints(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const unique = [...new Set(seqs)];
    const rows = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await this.db.durableStepCheckpoint.findMany({
          where: { runId, seq: { in: unique.slice(at, at + 500) } },
        })),
      );
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointRow);
  }

  async getCheckpointsForSettle(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const unique = [...new Set(seqs)];
    const rows = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await this.db.durableStepCheckpoint.findMany({
          where: { runId, seq: { in: unique.slice(at, at + 500) } },
          select: CHECKPOINT_SELECT_WITHOUT_INPUT,
        })),
      );
    }
    return rows
      .sort((a, b) => a.seq - b.seq)
      .map((row) => fromCheckpointRow({ ...row, input: null }));
  }

  async saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    if (this.fast?.sqlite) return this.fast.saveCheckpointRaw(checkpoint);
    const data = toCheckpointData(checkpoint);
    await this.db.durableStepCheckpoint.upsert({
      where: { runId_seq: { runId: checkpoint.runId, seq: checkpoint.seq } },
      create: data,
      update: data,
    });
  }

  async saveCheckpointIfPending(checkpoint: StepCheckpoint): Promise<boolean> {
    // One conditional `updateMany` (`UPDATE … WHERE run_id = ? AND seq = ? AND status = 'pending'`):
    // the status predicate is the compare, the row count the answer, and a missing row is never made.
    const { runId, seq, ...data } = toCheckpointData(checkpoint);
    const { count } = await this.db.durableStepCheckpoint.updateMany({
      where: { runId, seq, status: 'pending' },
      data,
    });
    return count > 0;
  }

  async saveCheckpointsIfPending(checkpoints: StepCheckpoint[]): Promise<boolean[]> {
    if (checkpoints.length === 0) return [];
    // Prisma has no multi-row conditional update, so in one transaction: read the batch's rows that
    // are still `pending`, decide each entry in order against them (an entry that settles a row makes
    // a later entry for it lose), then replace each winning row with its last winning entry: one
    // `deleteMany` that only deletes rows still `pending`, and one `createMany`. A row settled by
    // someone else between the read and the delete fails the batch (rolled back, so nothing is
    // written), and the engine settles its entries one by one.
    return this.db.$transaction(async (tx) => {
      const pending = new Set<string>();
      for (const [runId, seqs] of seqsByRun(checkpoints)) {
        for (let at = 0; at < seqs.length; at += 500) {
          const rows = await tx.durableStepCheckpoint.findMany({
            where: { runId, seq: { in: seqs.slice(at, at + 500) }, status: 'pending' },
            select: { runId: true, seq: true },
          });
          for (const row of rows) pending.add(checkpointKey(row.runId, row.seq));
        }
      }
      const { wrote, writes } = decideIfPending(checkpoints, pending);
      for (const [runId, seqs] of seqsByRun(writes)) {
        for (let at = 0; at < seqs.length; at += 500) {
          const chunk = seqs.slice(at, at + 500);
          const { count } = await tx.durableStepCheckpoint.deleteMany({
            where: { runId, seq: { in: chunk }, status: 'pending' },
          });
          if (count !== chunk.length) {
            throw new Error('a checkpoint of the batch was settled while the batch was written');
          }
        }
      }
      for (let at = 0; at < writes.length; at += 500) {
        await tx.durableStepCheckpoint.createMany({
          data: writes.slice(at, at + 500).map(toCheckpointData),
        });
      }
      return wrote;
    });
  }

  async settleCheckpointsIfPending(settlements: StepSettlement[]): Promise<boolean[]> {
    const wrote = settlements.map(() => false);
    if (settlements.length === 0) return wrote;
    // A settlement never leaves its row `pending`, so only the first entry for a row can win.
    const seen = new Set<string>();
    const firsts: number[] = [];
    settlements.forEach((s, i) => {
      const key = checkpointKey(s.runId, s.seq);
      if (seen.has(key)) return;
      seen.add(key);
      firsts.push(i);
    });
    // One result (a dispatched step's, the common case) is one conditional `updateMany`: a single
    // statement, so neither a transaction nor the raw batch statement is worth it.
    const dialect = firsts.length === 1 ? undefined : rawSettleDialect(this.db);
    if (!dialect) {
      // One conditional `updateMany` per entry, in one transaction: the row count is its answer.
      const settle = async (db: Pick<DurablePrismaClient, 'durableStepCheckpoint'>) => {
        for (const i of firsts) {
          const s = settlements[i] as StepSettlement;
          const { count } = await db.durableStepCheckpoint.updateMany({
            where: { runId: s.runId, seq: s.seq, status: 'pending' },
            data: {
              status: s.status,
              output: jsonOrNull(s.output),
              error: jsonOrNull(s.error),
              events: jsonOrNull(s.events),
              startedAt: s.startedAt,
              finishedAt: s.finishedAt,
              // A settled step has no dispatch lease left.
              wakeAt: null,
            },
          });
          wrote[i] = count > 0;
        }
      };
      if (firsts.length === 1) await settle(this.db);
      else await this.db.$transaction((tx) => settle(tx));
      return wrote;
    }
    // Prisma has no multi-row update with a value per row, so a batch is settled with raw SQL on the
    // models' fixed table and column names, 500 rows a statement, in one transaction.
    await this.db.$transaction(async (tx) => {
      const raw = tx as unknown as RawPrismaClient;
      for (let at = 0; at < firsts.length; at += 500) {
        const chunk = firsts.slice(at, at + 500);
        const won = await dialect(
          raw,
          chunk.map((i) => settlements[i] as StepSettlement),
          this.schema,
        );
        for (const i of chunk) {
          const s = settlements[i] as StepSettlement;
          wrote[i] = won.has(checkpointKey(s.runId, s.seq));
        }
      }
    });
    return wrote;
  }

  async saveCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    if (checkpoints.length === 0) return;
    await this.db.$transaction((tx) => replaceCheckpoints(tx, checkpoints));
  }

  async transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.db.$transaction(async (tx) =>
      work({
        raw: tx,
        saveCheckpoint: async (cp) => {
          const data = toCheckpointData(cp);
          await tx.durableStepCheckpoint.upsert({
            where: { runId_seq: { runId: cp.runId, seq: cp.seq } },
            create: data,
            update: data,
          });
        },
      }),
    );
  }

  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    const rows = await this.db.durableWorkflowRun.findMany({
      where: { status: { in: ['running', 'cancelling'] }, ...namespaceWhere(namespace) },
    });
    return rows.map(fromRunRow);
  }

  async listOrphanedRuns(
    nowMs: number,
    limit: number,
    namespace?: string,
    ownedBy?: OwnedLeaseReclaim,
  ): Promise<WorkflowRun[]> {
    if (limit <= 0) return [];
    const rows = await this.db.durableWorkflowRun.findMany({
      where: {
        status: { in: ['running', 'cancelling'] },
        OR: [
          { lockedUntil: null },
          { lockedUntil: { lte: new Date(nowMs) } },
          // A live lease left by a previous process with the caller's own instance id.
          ...(ownedBy
            ? [{ lockedBy: ownedBy.owner, lockedUntil: { lt: new Date(ownedBy.lockedBefore) } }]
            : []),
        ],
        ...namespaceWhere(namespace),
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map(fromRunRow);
  }

  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    const rows = await this.db.durableWorkflowRun.findMany({
      where: { status: 'pending', ...namespaceWhere(namespace) },
      orderBy: { createdAt: 'asc' }, // FIFO dispatch
      take: limit,
    });
    return rows.map(fromRunRow);
  }

  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    const rows = await this.db.durableWorkflowRun.findMany({
      where: {
        status: 'suspended',
        wakeAt: { not: null, lte: BigInt(nowMs) },
        ...namespaceWhere(namespace),
      },
      orderBy: { wakeAt: 'asc' },
      ...(limit !== undefined ? { take: limit } : {}),
    });
    return rows.map(fromRunRow);
  }

  async tryLockRun(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    if (this.fast?.sqlite) return this.fast.tryLockRunRaw(runId, owner, leaseUntilMs, nowMs);
    const result = await this.db.durableWorkflowRun.updateMany({
      where: {
        id: runId,
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date(nowMs) } }],
      },
      data: { lockedBy: owner, lockedUntil: new Date(leaseUntilMs) },
    });
    return result.count === 1;
  }

  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    // Idempotent by design: releasing the lease on a run that no longer exists is a no-op, not an
    // error. The engine calls this best-effort in a `finally` AFTER the run has settled, so it can
    // race a concurrent purge/teardown — Prisma's `update({ where: { id } })` would throw P2025
    // ("No record was found for an update") on that race and, since the call is fire-and-forget on
    // the engine's terminal path, surface as an unhandled rejection. `updateMany` matches a 0-row
    // WHERE to an empty result (no throw), mirroring the in-memory store's `if (run)` guard and the
    // set-where semantics of every sibling adapter (TypeORM/MikroORM/Drizzle).
    if (this.fast) {
      await this.fast.releaseRunLock(runId, owner);
      return;
    }
    await this.db.durableWorkflowRun.updateMany({
      where: owner === undefined ? { id: runId } : { id: runId, lockedBy: owner },
      data: { lockedBy: null, lockedUntil: null },
    });
  }

  async renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    const result = await this.db.durableWorkflowRun.updateMany({
      where: { id: runId, lockedBy: owner },
      data: { lockedUntil: new Date(leaseUntilMs) },
    });
    return result.count === 1;
  }

  /** The `where` every run query shares — {@link listRuns} pages it, {@link runFacets} groups it. */
  private runWhere(query: RunQuery): Record<string, unknown> {
    // The tenant boundary, and NOT only a dashboard facet: the engine's `sweepTimeouts` finds the runs
    // it may cancel through `listRuns({ workflow, status, namespace })`, so an unfiltered `namespace`
    // here lets a worker serving one tenant time out another tenant's runs — a write, not a stale
    // read. Same `undefined` = no restriction rule as the poll paths above (see `namespaceWhere`),
    // which is what keeps the operator's dashboard showing every tenant by default.
    const where: Record<string, unknown> = { ...namespaceWhere(query.namespace) };
    // The plural predicates below can't sit on `where` directly (a key holds one condition, and the
    // single form may already own it), so they accumulate here and are ANDed at the end. Each is ORed
    // within itself and matches NOTHING when empty — the contract `statuses` already had.
    const and: Record<string, unknown>[] = [];
    if (query.workflow) where.workflow = query.workflow;
    if (query.workflows) and.push(anyOf(query.workflows.map((w) => ({ workflow: w }))));
    if (query.excludeWorkflows?.length) and.push({ workflow: { notIn: query.excludeWorkflows } });
    if (query.updatedAfter !== undefined) {
      and.push({ updatedAt: { gte: new Date(query.updatedAfter) } });
    }
    if (query.createdBefore !== undefined) {
      and.push({ createdAt: { lte: new Date(query.createdBefore) } });
    }
    if (query.wakeBefore !== undefined) {
      and.push({ wakeAt: { lte: BigInt(query.wakeBefore) } });
    }
    if (query.namespaces) and.push(anyOf(query.namespaces.map((n) => ({ namespace: n }))));
    // Which library registered the workflow. Plain equality, so a run whose origin is NULL (created
    // before the column existed, or registered through a path the derivation could not classify)
    // matches NO origin value — it is never folded into a bucket to make the facet look complete.
    // Unknown-origin runs are reachable only with the filter OFF, so "all origins" must stay the
    // default view; a dashboard that filtered by default would make those runs look deleted.
    // Passing `null` asks for exactly the unattributed bucket (`origin IS NULL`) — Prisma spells that
    // as the same equality — which is how a paginated console can offer an "unknown" chip.
    if (query.origin !== undefined) where.origin = query.origin;
    // `null` is a member like any other in a set of origins — Prisma spells `origin IS NULL` as the
    // same equality — so one branch per value covers both the named ones and the unattributed bucket.
    if (query.origins) and.push(anyOf(query.origins.map((o) => ({ origin: o }))));
    // The customer (tenancy matching rule): `null` = runs with no tenant, the same equality.
    if (query.tenantId !== undefined) and.push({ tenantId: query.tenantId });
    if (query.tenantIds) and.push(anyOf(query.tenantIds.map((t) => ({ tenantId: t }))));
    // `status IN (...)`; an empty set matches nothing (mirrors the in-memory store). Combined with the
    // single-value `status` via AND when both are present, so the narrower set wins.
    if (query.status && query.statuses) {
      and.push({ status: query.status }, { status: { in: query.statuses } });
    } else if (query.status) {
      where.status = query.status;
    } else if (query.statuses) {
      where.status = { in: query.statuses };
    }
    if (query.tag) where.tags = { array_contains: query.tag };
    if (query.tags) and.push(anyOf(query.tags.map((t) => ({ tags: { array_contains: t } }))));
    // Typed/range attribute predicates push DOWN into SQL: each filter becomes a relation `some`
    // (EXISTS) on the normalized `durable_run_attributes` side-table, so the DB filters AND paginates
    // — no full scan + in-process filter. ANDed: a run must match every filter, so one `some` each.
    if (query.attributes?.length) and.push(...query.attributes.map((f) => attributeSome(f)));
    if (and.length) where.AND = and;
    return where;
  }

  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    // Sort and page over the ids alone, then load those rows. MySQL's filesort carries every selected
    // column (JSON included) in `sort_buffer_size`, so ordering whole rows fails the entire page with
    // "Out of sort memory" as soon as one run's input/output/error outgrows that buffer.
    const page = await this.db.durableWorkflowRun.findMany({
      where: this.runWhere(query),
      select: { id: true },
      take: query.limit,
      skip: query.offset,
      orderBy: { createdAt: 'desc' }, // newest first — recent runs on top in the dashboard
    });
    const ids = page.map((row) => row.id);
    const byId = new Map<string, RunRow>();
    for (let at = 0; at < ids.length; at += LIST_RUNS_LOAD_CHUNK) {
      const chunk = ids.slice(at, at + LIST_RUNS_LOAD_CHUNK);
      for (const row of await this.db.durableWorkflowRun.findMany({
        where: { id: { in: chunk } },
      })) {
        byId.set(row.id, row);
      }
    }
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [fromRunRow(row)] : [];
    });
  }

  async countRuns(query: Omit<RunQuery, 'limit' | 'offset'>): Promise<number> {
    return this.db.durableWorkflowRun.count({ where: this.runWhere(query) });
  }

  /** `GROUP BY status, origin` over the same predicates {@link listRuns} pages — one aggregate, so a
   *  console can show whole-set counts next to a bounded page instead of downloading every run to
   *  count them in the browser. */
  async runFacets(query: RunFacetQuery): Promise<RunFacetRow[]> {
    const rows = (await this.db.durableWorkflowRun.groupBy({
      by: ['status', 'origin'],
      where: this.runWhere(query),
      _count: { _all: true },
    })) as { status: RunStatus; origin: string | null; _count: { _all: number } }[];
    return mergeRunFacetRows(
      rows.map((r) => ({ status: r.status, origin: r.origin, count: r._count._all })),
    );
  }

  /** Distinct values of one filter axis over the same predicates {@link listRuns} pages. A run-table
   *  column is a `groupBy` like {@link runFacets}, exact over the whole matching set; the tag and
   *  attribute axes live outside the row (json column / side table) and are counted from a bounded
   *  page of runs instead — see `RunValueFacetOptions.scan`. */
  async runValueFacets(
    axis: RunValueAxis,
    query: RunFacetQuery,
    opts?: RunValueFacetOptions,
  ): Promise<RunValueFacetRow[]> {
    if (!axisIsRunColumn(axis)) {
      const runs = await this.listRuns({ ...query, limit: opts?.scan ?? RUN_VALUE_FACET_SCAN });
      return runValueFacetsFromRuns(runs, axis, opts);
    }
    const rows = (await this.db.durableWorkflowRun.groupBy({
      by: [axis.field],
      where: this.runWhere(query),
      _count: { _all: true },
    })) as (Record<string, string | null> & { _count: { _all: number } })[];
    return mergeRunValueFacetRows(
      rows.map((r) => ({ value: r[axis.field] ?? null, count: r._count._all })),
      opts,
    );
  }

  // ---- persisted schedules ----------------------------------------------------------------------

  private schedules(): Delegate<ScheduleRow> {
    const delegate = this.db.durableSchedule;
    if (!delegate) {
      throw new Error(
        'persisted schedules need the DurableSchedule model — copy it from prisma/schema.prisma into your schema and re-run `prisma generate`',
      );
    }
    return delegate;
  }

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    const data = toScheduleData(record);
    await this.schedules().upsert({ where: { id: record.id }, create: data, update: data });
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const row = await this.schedules().findUnique({ where: { id } });
    return row ? fromScheduleRow(row) : null;
  }

  /** One conditional `updateMany`: the compare-and-set on `next_fire_at` is a single statement. */
  async updateSchedule(
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ): Promise<boolean> {
    const data: Record<string, unknown> = {};
    if (patch.namespace !== undefined) data.namespace = patch.namespace;
    if (patch.workflow !== undefined) data.workflow = patch.workflow;
    if (patch.paused !== undefined) data.paused = patch.paused;
    if ('nextFireAt' in patch)
      data.nextFireAt = patch.nextFireAt == null ? null : BigInt(patch.nextFireAt);
    if ('tags' in patch) data.tags = jsonOrNull(patch.tags);
    if (patch.spec !== undefined) data.spec = patch.spec;
    if (patch.state !== undefined) data.state = patch.state;
    if ('tenantId' in patch) data.tenantId = patch.tenantId ?? null;
    if ('tenantKind' in patch) data.tenantKind = patch.tenantKind ?? null;
    if (patch.updatedAt !== undefined) data.updatedAt = patch.updatedAt;
    if (!Object.keys(data).length) return (await this.getSchedule(id)) !== null;
    const where: Record<string, unknown> = { id };
    if (expectedNextFireAt !== undefined)
      where.nextFireAt = expectedNextFireAt === null ? null : BigInt(expectedNextFireAt);
    const { count } = await this.schedules().updateMany({ where, data });
    return count > 0;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    const { count } = await this.schedules().deleteMany({ where: { id } });
    return count > 0;
  }

  async listSchedules(query: ScheduleQuery): Promise<ScheduleRecord[]> {
    const where: Record<string, unknown> = {};
    if (query.namespace !== undefined) where.namespace = query.namespace;
    if (query.workflow !== undefined) where.workflow = query.workflow;
    if (query.paused !== undefined) where.paused = query.paused;
    if (query.tag !== undefined) where.tags = { array_contains: query.tag };
    const and: Record<string, unknown>[] = [];
    if (query.tenantId !== undefined) and.push({ tenantId: query.tenantId });
    if (query.tenantIds) and.push(anyOf(query.tenantIds.map((t) => ({ tenantId: t }))));
    if (query.dueBy !== undefined) {
      and.push({ paused: false }, { nextFireAt: { lte: BigInt(query.dueBy) } });
    }
    if (and.length) where.AND = and;
    const rows = await this.schedules().findMany({
      where,
      // Soonest-due first, never-firing (NULL) last, id as the stable tie-break.
      orderBy: [{ nextFireAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      take: query.limit,
      skip: query.offset,
    });
    return rows.map(fromScheduleRow);
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const rows = await this.db.durableStepCheckpoint.findMany({
      where: { runId },
      orderBy: { seq: 'asc' },
    });
    return rows.map(fromCheckpointRow);
  }

  async listCheckpointsForReplay(runId: string): Promise<StepCheckpoint[]> {
    const rows = this.fast?.sqlite
      ? await this.fast.replayRowsRaw(runId)
      : await this.db.durableStepCheckpoint.findMany({
          where: { runId },
          orderBy: { seq: 'asc' },
          select: CHECKPOINT_SELECT_WITHOUT_INPUT,
        });
    // An open or failed step keeps its input; read by seq, so a row settled since is still filled.
    const open = rows.filter((row) => row.status !== 'completed').map((row) => row.seq);
    const inputs = new Map<number, unknown>();
    for (let at = 0; at < open.length; at += 500) {
      const found = await this.db.durableStepCheckpoint.findMany({
        where: { runId, seq: { in: open.slice(at, at + 500) } },
        select: { seq: true, input: true },
      });
      for (const row of found) inputs.set(row.seq, row.input);
    }
    return rows.map((row) => fromCheckpointRow({ ...row, input: inputs.get(row.seq) ?? null }));
  }

  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    const row = await this.db.durableStepCheckpoint.findFirst({
      where: { runId, name },
      orderBy: { seq: 'desc' },
    });
    return row ? fromCheckpointRow(row) : undefined;
  }

  async hasCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<boolean> {
    if (statuses.length === 0) return false;
    const row = await this.db.durableStepCheckpoint.findFirst({
      where: { runId, seq: { gte: fromSeq, lte: toSeq }, status: { in: statuses } },
      select: { seq: true },
      orderBy: { seq: 'desc' },
    });
    return row !== null;
  }

  async countCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<number> {
    if (statuses.length === 0) return 0;
    return this.db.durableStepCheckpoint.count({
      where: { runId, seq: { gte: fromSeq, lte: toSeq }, status: { in: statuses } },
    });
  }

  async listCheckpointsByNamePrefix(runId: string, prefixes: string[]): Promise<StepCheckpoint[]> {
    return this.listCheckpointsByNamePrefixOfRuns([runId], prefixes);
  }

  /** {@link listCheckpointsByNamePrefix} for several runs in one read. */
  async listCheckpointsByNamePrefixOfRuns(
    runIds: string[],
    prefixes: string[],
  ): Promise<StepCheckpoint[]> {
    if (prefixes.length === 0 || runIds.length === 0) return [];
    const rows = await this.db.durableStepCheckpoint.findMany({
      where: {
        runId: { in: [...new Set(runIds)] },
        OR: prefixes.map((p) => ({ name: { startsWith: p } })),
      },
      orderBy: { seq: 'asc' },
    });
    // On some providers (SQLite) `startsWith` compiles to a `LIKE` that reads `_` and `%` as wildcards,
    // so it can match more than the prefix: keep only the exact matches.
    return rows.filter((r) => prefixes.some((p) => r.name.startsWith(p))).map(fromCheckpointRow);
  }

  /**
   * One `groupBy(parallelGroup, status)` per {@link CheckpointNameKind}, each narrowed to its kind by
   * a name-prefix predicate, run concurrently — Prisma cannot group by a `CASE`, so the kind is the
   * `where` instead. `minEnqueuedAt` reads a NULL `enqueuedAt` as `startedAt` (as
   * {@link fromCheckpointRow} does): a bucket whose non-null `enqueuedAt` count falls short of its
   * row count has such rows, and only for those kinds is the NULL subset's `min(startedAt)` asked for.
   *
   * On SQLite `startsWith` is a case-insensitive `LIKE`, as in {@link listCheckpointsByNamePrefix};
   * the kind prefixes are lower-case and wildcard-free, so only a step whose name starts with one of
   * them in another case would be classified differently there.
   */
  async checkpointStats(
    runId: string,
    opts?: { group?: string | undefined },
  ): Promise<CheckpointStat[]> {
    const scope = opts?.group === undefined ? { runId } : { runId, parallelGroup: opts.group };
    const grouped = await Promise.all(
      NAME_KINDS.map(async ({ kind, where }) => ({
        kind,
        where,
        rows: (await this.db.durableStepCheckpoint.groupBy({
          by: ['parallelGroup', 'status'],
          where: { ...scope, ...where },
          _count: { _all: true, enqueuedAt: true },
          _min: { seq: true, name: true, enqueuedAt: true, startedAt: true },
          _max: { seq: true, name: true, startedAt: true, finishedAt: true },
          _sum: { attempts: true },
        })) as CheckpointStatRow[],
      })),
    );
    const stats = await Promise.all(
      grouped.map(async ({ kind, where, rows }) => {
        const unenqueued = rows.some((r) => r._count.enqueuedAt < r._count._all)
          ? await this.unenqueuedStartedAt({ ...scope, ...where })
          : new Map<string, Date>();
        return rows.map((r) => toCheckpointStat(kind, r, unenqueued));
      }),
    );
    return stats.flat();
  }

  /** `min(startedAt)` per `(parallelGroup, status)` over the rows whose `enqueuedAt` is NULL. */
  private async unenqueuedStartedAt(where: Record<string, unknown>): Promise<Map<string, Date>> {
    const rows = (await this.db.durableStepCheckpoint.groupBy({
      by: ['parallelGroup', 'status'],
      where: { ...where, enqueuedAt: null },
      _min: { startedAt: true },
    })) as { parallelGroup: string | null; status: string; _min: { startedAt: Date } }[];
    return new Map(rows.map((r) => [bucketKey(r.parallelGroup, r.status), r._min.startedAt]));
  }

  /** {@link CheckpointQuery} as one `findMany`, in `seq` order, paged by `skip`/`take`. Ungrouped rows
   *  are kept past `excludeGroups` explicitly: `NOT IN` alone drops a NULL `parallelGroup`. */
  async queryCheckpoints(runId: string, query: CheckpointQuery): Promise<StepCheckpoint[]> {
    if (query.statuses?.length === 0 || query.namePrefixes?.length === 0) return [];
    const and: Record<string, unknown>[] = [];
    if (query.excludeGroups?.length) {
      and.push({
        OR: [{ parallelGroup: null }, { parallelGroup: { notIn: query.excludeGroups } }],
      });
    }
    if (query.namePrefixes) {
      and.push({ OR: query.namePrefixes.map((p) => ({ name: { startsWith: p } })) });
    }
    const rows = await this.db.durableStepCheckpoint.findMany({
      where: {
        runId,
        ...(query.group === undefined ? {} : { parallelGroup: query.group }),
        ...(query.statuses ? { status: { in: query.statuses } } : {}),
        ...(and.length ? { AND: and } : {}),
      },
      orderBy: { seq: 'asc' },
      skip: query.offset,
      take: query.limit,
    });
    return rows.map(fromCheckpointRow);
  }

  async putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    const { token, runId, seq } = waiter;
    const update = { runId, seq, parallelGroup: waiter.parallelGroup ?? null };
    for (;;) {
      try {
        await this.db.durableSignalWaiter.upsert({
          where: { token },
          create: { token, ...update },
          update,
        });
        return;
      } catch (err) {
        // Where Prisma has no native upsert (MySQL) it reads, then inserts: two runs starting to wait
        // on one token at once both insert, and the loser finds the row the next time.
        if ((err as { code?: unknown } | null)?.code !== 'P2002') throw err;
      }
    }
  }

  async takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    // The delete's affected count decides who took it, so two concurrent signals never both get the
    // waiter. One that loses reads again: the row is gone, or another waiter's by now.
    for (;;) {
      const row = await this.db.durableSignalWaiter.findUnique({ where: { token } });
      if (!row) return null;
      const { count } = await this.db.durableSignalWaiter.deleteMany({
        where: { token, runId: row.runId, seq: row.seq },
      });
      if (count !== 1) continue;
      return {
        token: row.token,
        runId: row.runId,
        seq: row.seq,
        parallelGroup: row.parallelGroup ?? undefined,
      };
    }
  }

  async listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    const sqlite =
      (this.db as unknown as { _activeProvider?: string })._activeProvider === 'sqlite';
    const end = sqlite ? prefixEnd(prefix) : undefined;
    const rows = await this.db.durableSignalWaiter.findMany({
      where: {
        token: { startsWith: prefix, ...(end !== undefined ? { gte: prefix, lt: end } : {}) },
      },
    });
    // On some providers (SQLite) `startsWith` compiles to a `LIKE` that reads `_` and `%` as wildcards,
    // so it can match more than the prefix: keep only the exact matches.
    return rows
      .filter((r) => r.token.startsWith(prefix))
      .map((r) => ({
        token: r.token,
        runId: r.runId,
        seq: r.seq,
        parallelGroup: r.parallelGroup ?? undefined,
      }));
  }

  async registerChildWaits(entries: ChildWait[]): Promise<void> {
    if (entries.length === 0) return;
    // Prisma has no multi-row upsert: replace the waiters and the placeholders, one `deleteMany`
    // and one `createMany` per chunk of each, inside a single transaction.
    await this.db.$transaction(async (tx) => {
      for (let at = 0; at < entries.length; at += 500) {
        const chunk = entries.slice(at, at + 500);
        await tx.durableSignalWaiter.deleteMany({
          where: { token: { in: chunk.map(({ waiter }) => waiter.token) } },
        });
        await tx.durableSignalWaiter.createMany({
          data: chunk.map(({ waiter }) => ({
            token: waiter.token,
            runId: waiter.runId,
            seq: waiter.seq,
            parallelGroup: waiter.parallelGroup ?? null,
          })),
        });
      }
      await replaceCheckpoints(
        tx,
        entries.map(({ checkpoint }) => checkpoint),
      );
    });
  }

  async compactCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await tx.durableStepCheckpoint.deleteMany({
        where: { runId, seq: { gte: fromSeq, lte: toSeq } },
      });
      const data = toCheckpointData(into);
      await tx.durableStepCheckpoint.upsert({
        where: { runId_seq: { runId: into.runId, seq: into.seq } },
        create: data,
        update: data,
      });
    });
  }

  async listSignalWaitersByRun(runIds: string[]): Promise<SignalWaiter[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db.durableSignalWaiter.findMany({ where: { runId: { in: runIds } } });
    return rows.map((r) => ({
      token: r.token,
      runId: r.runId,
      seq: r.seq,
      parallelGroup: r.parallelGroup ?? undefined,
    }));
  }

  async hasSignalWaiter(runId: string, tokenPrefix: string): Promise<boolean> {
    // On SQLite, Prisma's `startsWith` is a bare `LIKE`: `_`/`%` in the prefix act as wildcards and
    // case is ignored. So a hit is confirmed in JS; only a pattern match that is not a real prefix
    // match pays for the full read.
    const where = { runId, token: { startsWith: tokenPrefix } };
    const first = await this.db.durableSignalWaiter.findFirst({ where, select: { token: true } });
    if (!first) return false;
    if (first.token.startsWith(tokenPrefix)) return true;
    const rows = await this.db.durableSignalWaiter.findMany({ where, select: { token: true } });
    return rows.some((r) => r.token.startsWith(tokenPrefix));
  }

  async removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    // Exact-match delete (token AND runId AND seq): `token` is the only unique column, so a plain
    // `delete({ where: { token } })` would remove whatever row currently owns it, even if a different
    // run has since claimed the same token — `deleteMany` with all three fields is a safe no-op then.
    await this.db.durableSignalWaiter.deleteMany({
      where: { token: waiter.token, runId: waiter.runId, seq: waiter.seq },
    });
  }

  async bufferSignal(token: string, payload: unknown): Promise<void> {
    await this.db.durableBufferedSignal.create({ data: { token, payload: jsonOrNull(payload) } });
  }

  async takeBufferedSignal(token: string): Promise<{ payload: unknown } | null> {
    const taken = await this.takeOldestBufferedSignal([token]);
    return taken && { payload: taken.payload };
  }

  async takeOldestBufferedSignal(
    tokens: string[],
  ): Promise<{ token: string; payload: unknown } | null> {
    if (tokens.length === 0) return null;
    const unique = [...new Set(tokens)];
    // Read the oldest row, then delete it by id: the delete's count decides who took it, so a taker
    // that loses the row to a concurrent one reads the next oldest instead.
    for (;;) {
      const row = await this.db.durableBufferedSignal.findFirst({
        where: { token: { in: unique } },
        orderBy: { id: 'asc' },
      });
      if (!row) return null;
      const { count } = await this.db.durableBufferedSignal.deleteMany({ where: { id: row.id } });
      if (count === 1) return { token: row.token, payload: row.payload ?? undefined };
    }
  }

  private signalIds(): Delegate<SignalIdRow> {
    const delegate = this.db.durableSignalId;
    if (!delegate) {
      throw new Error(
        'signal dedupe (`signal(..., { id })`) needs the DurableSignalId model — copy it from prisma/schema.prisma into your schema and re-run `prisma generate`',
      );
    }
    return delegate;
  }

  async claimSignalId(
    token: string,
    id: string,
    expiresAt: number,
    nowMs: number,
  ): Promise<boolean> {
    // Insert first: the primary key decides between concurrent claims (P2002 for the losers). On a
    // duplicate, take the row over only if it expired — a PK-scoped conditional UPDATE, so concurrent
    // takeovers serialize on the one row lock and exactly one sees it expired. (A DELETE-expired-then-
    // INSERT deadlocks on MySQL: the range delete takes gap locks the concurrent inserts wait on.) A
    // row deleted between the duplicate and the update (released, or swept) is inserted again.
    const ids = this.signalIds();
    for (;;) {
      try {
        await ids.create({ data: { token, signalId: id, expiresAt: BigInt(expiresAt) } });
        return true;
      } catch (err) {
        if ((err as { code?: unknown } | null)?.code !== 'P2002') throw err;
      }
      const { count } = await ids.updateMany({
        where: { token, signalId: id, expiresAt: { lte: BigInt(nowMs) } },
        data: { expiresAt: BigInt(expiresAt) },
      });
      if (count === 1) return true;
      if ((await ids.count({ where: { token, signalId: id } })) > 0) return false;
    }
  }

  async releaseSignalId(token: string, id: string): Promise<void> {
    await this.signalIds().deleteMany({ where: { token, signalId: id } });
  }

  async deleteExpiredSignalIds(nowMs: number, limit: number): Promise<number> {
    const ids = this.signalIds();
    const expired = { lte: BigInt(nowMs) };
    const rows = await ids.findMany({
      where: { expiresAt: expired },
      select: { token: true, signalId: true },
      take: limit,
    });
    if (rows.length === 0) return 0;
    const { count } = await ids.deleteMany({
      where: {
        expiresAt: expired,
        OR: rows.map((r) => ({ token: r.token, signalId: r.signalId })),
      },
    });
    return count;
  }

  async listBufferedSignals(
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ): Promise<StoreBufferedSignalRow[]> {
    // Ids as numbers: Prisma takes a number for a `BigInt` column too, and the SQLite test schema's
    // id is an `Int`. An auto-increment stays far below 2^53.
    const rows = await this.db.durableBufferedSignal.findMany({
      where: {
        token: { startsWith: tokenPrefix },
        ...(afterId !== undefined ? { id: { gt: Number(afterId) } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
    });
    // `startsWith` becomes a `LIKE`, which on SQLite still reads `_`/`%` as wildcards: keep only the
    // real prefix matches.
    return rows
      .filter((r) => r.token.startsWith(tokenPrefix))
      .map((r) => ({ id: String(r.id), token: r.token, payload: r.payload ?? undefined }));
  }

  async deleteBufferedSignals(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.durableBufferedSignal.deleteMany({ where: { id: { in: ids.map(Number) } } });
  }

  async bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    await this.db.durableBufferedEvent.create({
      data: {
        id: input.id,
        name: input.name,
        payload: jsonOrNull(input.payload),
        publishedAt: BigInt(input.publishedAt),
      },
    });
  }

  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    if (this.fast?.sqlite) return this.fast.listBufferedEventsRaw(name, limit);
    const rows = await this.db.durableBufferedEvent.findMany({
      where: { name },
      orderBy: { publishedAt: 'asc' }, // oldest first
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      payload: r.payload ?? undefined,
      publishedAt: Number(r.publishedAt),
    }));
  }

  async removeBufferedEvent(id: string): Promise<boolean> {
    // deleteMany's `where: { id }` matches at most one row (id is the PK) and is a safe no-op if it's
    // already gone — unlike `delete({ where: { id } })`, which throws P2025 on a missing row (the same
    // reasoning as releaseRunLock's updateMany above).
    const result = await this.db.durableBufferedEvent.deleteMany({ where: { id } });
    return result.count === 1;
  }
}

/**
 * One attribute predicate as a Prisma relation `some` filter on the side-table — compiles to an
 * EXISTS, so the predicate runs in SQL. `<>` (ne) maps to `{ not }`, which under `some` also excludes
 * runs where the attribute is absent (the missing-key-never-matches contract): `some` already
 * requires a matching row to exist. Numeric operands compare `numValue`, everything else `strValue`.
 */
function attributeSome(f: AttributeFilter): Record<string, unknown> {
  // One comparison for a scalar op, one per member for `in` — ORed inside the single `some`, since
  // `in`'s operands may be of mixed types and so land in different typed columns. No comparisons at
  // all (an `in` over no values) can match no run, which is a run-level fact, not a side-table one.
  const comparisons = attributePredicateOperands(f).map(({ column, comparator, operand }) => ({
    [column]:
      comparator === '=' ? operand : comparator === '<>' ? { not: operand } : { [f.op]: operand },
  }));
  if (comparisons.length === 0) return MATCHES_NOTHING;
  return { attributes: { some: { key: f.key, ...anyOf(comparisons) } } };
}

/** A where fragment no run satisfies — what a plural predicate over an EMPTY set means. Spelled as an
 *  impossible `id` rather than `OR: []` so it does not depend on how a Prisma version reads an empty
 *  disjunction. */
const MATCHES_NOTHING: Record<string, unknown> = { id: { in: [] as string[] } };

/** OR a set of where fragments, where an EMPTY set matches nothing rather than everything. */
function anyOf(branches: Record<string, unknown>[]): Record<string, unknown> {
  return branches.length ? { OR: branches } : MATCHES_NOTHING;
}

const bigOrNull = (n: number | undefined) => (n == null ? null : BigInt(n));
const numOrUndef = (n: bigint | null) => (n == null ? undefined : Number(n));
const jsonOrNull = (v: unknown) => v ?? null;

function toRunData(run: WorkflowRun) {
  return {
    id: run.id,
    workflow: run.workflow,
    workflowVersion: run.workflowVersion,
    status: run.status,
    input: jsonOrNull(run.input),
    output: jsonOrNull(run.output),
    error: jsonOrNull(run.error),
    wakeAt: bigOrNull(run.wakeAt),
    lockedBy: run.lockedBy ?? null,
    lockedUntil: run.lockedUntil == null ? null : new Date(run.lockedUntil),
    awaitingDecisionTaskId: run.awaitingDecisionTaskId ?? null,
    recoveryAttempts: run.recoveryAttempts ?? null,
    tags: jsonOrNull(run.tags),
    searchAttributes: jsonOrNull(run.searchAttributes),
    priority: run.priority ?? null,
    // An absent namespace IS `'default'` — unlike `origin` below, this is a reconstruction and not a
    // guess: an engine started without a namespace stamps its runs and routes its workers as
    // `'default'`, so writing anything else (or NULL) would put the run in a partition no worker polls.
    namespace: run.namespace || 'default', // '' is the default pool too
    // Absent origin stays SQL NULL — "unknown", never coerced into a real-looking library name.
    origin: run.origin ?? null,
    tenantId: run.tenantId ?? null,
    tenantKind: run.tenantKind ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

function toRunPatch(patch: Partial<WorkflowRun>) {
  // Map EVERY patchable field, using presence (`'x' in patch`) semantics for the nullable ones so a
  // patch can CLEAR a column (e.g. `{ error: undefined }` on completion sets it to NULL — matching
  // the TypeORM / MikroORM / in-memory stores). The two non-null Date fields use a defined-guard
  // since they are never cleared. Previously only 7 fields were mapped, so `updateRun({ tags })` /
  // `{ lockedBy }` / clearing `error` silently no-opped on this adapter.
  const data: Record<string, unknown> = {};
  if ('workflow' in patch) data.workflow = patch.workflow;
  if ('workflowVersion' in patch) data.workflowVersion = patch.workflowVersion;
  if ('status' in patch) data.status = patch.status;
  if ('input' in patch) data.input = jsonOrNull(patch.input);
  if ('output' in patch) data.output = jsonOrNull(patch.output);
  if ('error' in patch) data.error = jsonOrNull(patch.error);
  if ('wakeAt' in patch) data.wakeAt = bigOrNull(patch.wakeAt);
  if ('lockedBy' in patch) data.lockedBy = patch.lockedBy ?? null;
  if ('lockedUntil' in patch)
    data.lockedUntil = patch.lockedUntil == null ? null : new Date(patch.lockedUntil);
  if ('awaitingDecisionTaskId' in patch)
    data.awaitingDecisionTaskId = patch.awaitingDecisionTaskId ?? null;
  if ('recoveryAttempts' in patch) data.recoveryAttempts = patch.recoveryAttempts ?? null;
  if ('tags' in patch) data.tags = jsonOrNull(patch.tags);
  if ('searchAttributes' in patch) data.searchAttributes = jsonOrNull(patch.searchAttributes);
  if ('priority' in patch) data.priority = patch.priority ?? null;
  // `?? 'default'` rather than `?? null` like its neighbours: the column is NOT NULL, and clearing a
  // run's namespace means "back to the unscoped partition", which is what `'default'` names. A patch
  // that does not mention `namespace` leaves the stored one alone — a status update must never move a
  // run between tenants.
  if ('namespace' in patch) data.namespace = patch.namespace || 'default';
  if ('origin' in patch) data.origin = patch.origin ?? null;
  if ('tenantId' in patch) data.tenantId = patch.tenantId ?? null;
  if ('tenantKind' in patch) data.tenantKind = patch.tenantKind ?? null;
  if (patch.createdAt != null) data.createdAt = patch.createdAt;
  if (patch.updatedAt != null) data.updatedAt = patch.updatedAt;
  return data;
}

function fromRunRow(row: RunRow): WorkflowRun {
  return {
    id: row.id,
    workflow: row.workflow,
    workflowVersion: row.workflowVersion,
    status: row.status as WorkflowRun['status'],
    input: row.input ?? undefined,
    output: row.output ?? undefined,
    error: (row.error ?? undefined) as StepError | undefined,
    wakeAt: numOrUndef(row.wakeAt),
    lockedBy: row.lockedBy ?? undefined,
    lockedUntil: row.lockedUntil == null ? undefined : row.lockedUntil.getTime(),
    awaitingDecisionTaskId: row.awaitingDecisionTaskId ?? undefined,
    recoveryAttempts: row.recoveryAttempts ?? undefined,
    tags: (row.tags as string[] | null) ?? undefined,
    searchAttributes:
      (row.searchAttributes as Record<string, string | number | boolean> | null) ?? undefined,
    priority: row.priority ?? undefined,
    // Read back verbatim, with NO `?? 'default'` fallback. The column is NOT NULL and the migration
    // back-fills old rows, so there is nothing legitimate to fall back FROM; a fallback would only fire
    // on a deployment that added the column nullable without back-filling, and there it would lie —
    // the dashboard would show `default` for a row whose stored NULL keeps every `default` worker's
    // `WHERE namespace = 'default'` from ever picking it up.
    namespace: row.namespace,
    // NULL (a row written before the column existed) surfaces as `undefined` = unknown origin.
    origin: row.origin ?? undefined,
    // NULL = no tenant; left off entirely so a tenancy-off run reads back unchanged.
    ...(row.tenantId != null ? { tenantId: row.tenantId } : {}),
    ...(row.tenantKind != null ? { tenantKind: row.tenantKind } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The name prefix each non-`step` {@link CheckpointNameKind} is, as `checkpointNameKind` reads it. */
const KIND_PREFIXES: [CheckpointNameKind, string][] = [
  ['child', 'signal:child:'],
  ['folded', 'fan:'],
  ['spawn', 'spawn:'],
];

/** Each {@link CheckpointNameKind} as the `where` that selects its rows; `step` is "none of the others". */
const NAME_KINDS: { kind: CheckpointNameKind; where: Record<string, unknown> }[] = [
  ...KIND_PREFIXES.map(([kind, prefix]) => ({ kind, where: { name: { startsWith: prefix } } })),
  {
    kind: 'step',
    where: { NOT: KIND_PREFIXES.map(([, prefix]) => ({ name: { startsWith: prefix } })) },
  },
];

/** One `groupBy` row of {@link PrismaStateStore.checkpointStats}. */
type CheckpointStatRow = {
  parallelGroup: string | null;
  status: string;
  _count: { _all: number; enqueuedAt: number };
  _min: { seq: number; name: string; enqueuedAt: Date | null; startedAt: Date };
  _max: { seq: number; name: string; startedAt: Date; finishedAt: Date };
  _sum: { attempts: number | bigint | null };
};

function bucketKey(group: string | null, status: string): string {
  return JSON.stringify([group, status]);
}

function toCheckpointStat(
  nameKind: CheckpointNameKind,
  r: CheckpointStatRow,
  unenqueued: Map<string, Date>,
): CheckpointStat {
  const fallback = unenqueued.get(bucketKey(r.parallelGroup, r.status));
  const enqueued = r._min.enqueuedAt;
  const minEnqueuedAt =
    enqueued && fallback
      ? enqueued.getTime() < fallback.getTime()
        ? enqueued
        : fallback
      : (enqueued ?? fallback);
  return {
    group: r.parallelGroup,
    status: r.status as StepCheckpoint['status'],
    nameKind,
    count: r._count._all,
    minSeq: r._min.seq,
    maxSeq: r._max.seq,
    minName: r._min.name,
    maxName: r._max.name,
    // Every row has `enqueuedAt` or is in the NULL subset, so one of the two is set.
    minEnqueuedAt: minEnqueuedAt as Date,
    minStartedAt: r._min.startedAt,
    maxStartedAt: r._max.startedAt,
    maxFinishedAt: r._max.finishedAt,
    sumAttempts: Number(r._sum.attempts ?? 0),
  };
}

/** `checkpoints`' distinct seqs, by run. */
function seqsByRun(checkpoints: { runId: string; seq: number }[]): Map<string, number[]> {
  const byRun = new Map<string, Set<number>>();
  for (const { runId, seq } of checkpoints) {
    const seqs = byRun.get(runId) ?? new Set<number>();
    seqs.add(seq);
    byRun.set(runId, seqs);
  }
  return new Map([...byRun].map(([runId, seqs]) => [runId, [...seqs]]));
}

const checkpointKey = (runId: string, seq: number): string => `${runId}\u0000${seq}`;

/**
 * `saveCheckpointsIfPending`'s answers for `checkpoints` against the rows that were `pending` before
 * the batch (`pending`, by {@link checkpointKey}), in order: an entry wins while its row is still
 * pending, and an entry that is not `pending` itself settles the row. `writes` holds each row's
 * last winning entry.
 */
function decideIfPending(
  checkpoints: StepCheckpoint[],
  pending: Set<string>,
): { wrote: boolean[]; writes: StepCheckpoint[] } {
  const wrote: boolean[] = [];
  const writes = new Map<string, StepCheckpoint>();
  for (const checkpoint of checkpoints) {
    const key = checkpointKey(checkpoint.runId, checkpoint.seq);
    if (!pending.has(key)) {
      wrote.push(false);
      continue;
    }
    wrote.push(true);
    writes.set(key, checkpoint);
    if (checkpoint.status !== 'pending') pending.delete(key);
  }
  return { wrote, writes: [...writes.values()] };
}

/**
 * Write `checkpoints` (distinct rows), inserting or overwriting each. Prisma has no multi-row
 * upsert, so the rows are replaced: one `deleteMany` and one `createMany` per chunk. Call inside a
 * transaction.
 */
async function replaceCheckpoints(
  tx: DurablePrismaTx,
  checkpoints: StepCheckpoint[],
): Promise<void> {
  for (const [runId, seqs] of seqsByRun(checkpoints)) {
    for (let at = 0; at < seqs.length; at += 500) {
      await tx.durableStepCheckpoint.deleteMany({
        where: { runId, seq: { in: seqs.slice(at, at + 500) } },
      });
    }
  }
  for (let at = 0; at < checkpoints.length; at += 500) {
    await tx.durableStepCheckpoint.createMany({
      data: checkpoints.slice(at, at + 500).map(toCheckpointData),
    });
  }
}

/** Every checkpoint column but `input`, as a Prisma `select`. */
const CHECKPOINT_SELECT_WITHOUT_INPUT = {
  runId: true,
  seq: true,
  name: true,
  kind: true,
  stepId: true,
  status: true,
  output: true,
  error: true,
  events: true,
  attempts: true,
  workerGroup: true,
  parallelGroup: true,
  wakeAt: true,
  enqueuedAt: true,
  startedAt: true,
  finishedAt: true,
} satisfies Record<Exclude<keyof CheckpointRow, 'input'>, true>;

/** The raw-query half of a Prisma client (or of its interactive-transaction client). */
interface RawPrismaClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

/** Settles distinct rows with raw SQL and resolves the keys ({@link checkpointKey}) it wrote. */
type RawSettle = (
  db: RawPrismaClient,
  settlements: StepSettlement[],
  schema: string | undefined,
) => Promise<Set<string>>;

const jsonText = (v: unknown): string | null => (v == null ? null : JSON.stringify(v));

/**
 * The raw settle for the client's database, or `undefined` (a client without raw queries, or a
 * provider without one here), which settles row by row through `updateMany`.
 */
/** `$primary()` when `@prisma/extension-read-replicas` is on the client, else the client itself. */
function primaryOf(db: DurablePrismaClient): DurablePrismaClient {
  const client = db as unknown as { $primary?: () => DurablePrismaClient };
  return typeof client.$primary === 'function' ? client.$primary() : db;
}

/** `SELECT … ORDER BY id FOR UPDATE` on the run rows, where the provider has row locks. */
function rowLockDialect(
  db: DurablePrismaClient,
  schema: string | undefined,
): ((tx: RawPrismaClient, ids: string[]) => Promise<unknown>) | undefined {
  const client = db as unknown as Partial<RawPrismaClient> & { _activeProvider?: string };
  if (typeof client.$queryRawUnsafe !== 'function') return undefined;
  if (client._activeProvider === 'postgresql') {
    return (tx, ids) =>
      tx.$queryRawUnsafe(
        `SELECT id FROM ${rawTable('"durable_workflow_runs"', schema, 'postgres')} WHERE id IN (${ids
          .map((_, i) => `$${i + 1}`)
          .join(', ')}) ORDER BY id FOR UPDATE`,
        ...ids,
      );
  }
  if (client._activeProvider === 'mysql') {
    return (tx, ids) =>
      tx.$queryRawUnsafe(
        `SELECT id FROM ${rawTable('durable_workflow_runs', schema, 'mysql')} WHERE id IN (${ids
          .map(() => '?')
          .join(', ')}) ORDER BY id FOR UPDATE`,
        ...ids,
      );
  }
  return undefined;
}

function rawSettleDialect(db: DurablePrismaClient): RawSettle | undefined {
  const client = db as unknown as Partial<RawPrismaClient> & { _activeProvider?: string };
  if (typeof client.$queryRawUnsafe !== 'function') return undefined;
  if (client._activeProvider === 'postgresql') return settleRowsPostgres;
  if (client._activeProvider === 'mysql') return settleRowsMysql;
  if (client._activeProvider === 'sqlite') return settleRowsSqlite;
  return undefined;
}

/**
 * One `UPDATE … FROM (VALUES …) WHERE status = 'pending' RETURNING`: the predicate is each row's
 * compare-and-set, and `RETURNING` names the rows written. Prisma's `DateTime` is a `timestamp(3)`
 * holding UTC, hence the conversion from the exact instant.
 */
const settleRowsPostgres: RawSettle = async (db, settlements, schema) => {
  const values: unknown[] = [];
  const rows = settlements.map((s) => {
    const n = values.length;
    values.push(
      s.runId,
      s.seq,
      s.status,
      jsonText(s.output),
      jsonText(s.error),
      jsonText(s.events),
      s.startedAt.toISOString(),
      s.finishedAt.toISOString(),
    );
    const p = (k: number) => `$${n + k}`;
    return `(${p(1)}::text, ${p(2)}::integer, ${p(3)}::text, ${p(4)}::jsonb, ${p(5)}::jsonb, ${p(6)}::jsonb, (${p(7)}::timestamptz AT TIME ZONE 'UTC'), (${p(8)}::timestamptz AT TIME ZONE 'UTC'))`;
  });
  const written = await db.$queryRawUnsafe<{ run_id: string; seq: number }[]>(
    `UPDATE ${rawTable('"durable_step_checkpoints"', schema, 'postgres')} AS c SET status = v.status, output = v.output,
      error = v.error, events = v.events, started_at = v.started_at, finished_at = v.finished_at,
      wake_at = NULL
    FROM (VALUES ${rows.join(', ')}) AS v(run_id, seq, status, output, error, events, started_at,
      finished_at)
    WHERE c.run_id = v.run_id AND c.seq = v.seq AND c.status = 'pending'
    RETURNING c.run_id, c.seq`,
    ...values,
  );
  return new Set(written.map((row) => checkpointKey(row.run_id, Number(row.seq))));
};

/**
 * MySQL has no `RETURNING`: lock the rows still `pending` (`SELECT … FOR UPDATE`), then update
 * those from a derived table of the values. Prisma's `DateTime` is a `DATETIME(3)` holding UTC.
 */
const settleRowsMysql: RawSettle = async (db, settlements, schema) => {
  const pending = new Set<string>();
  for (const [runId, seqs] of seqsByRun(settlements)) {
    const rows = await db.$queryRawUnsafe<{ run_id: string; seq: number }[]>(
      `SELECT run_id, seq FROM ${rawTable('durable_step_checkpoints', schema, 'mysql')} WHERE run_id = ? AND seq IN (${seqs
        .map(() => '?')
        .join(', ')}) AND status = 'pending' FOR UPDATE`,
      runId,
      ...seqs,
    );
    for (const row of rows) pending.add(checkpointKey(row.run_id, Number(row.seq)));
  }
  const won = settlements.filter((s) => pending.has(checkpointKey(s.runId, s.seq)));
  if (won.length === 0) return pending;
  const at = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '');
  const values: unknown[] = [];
  const rows = won.map((s, i) => {
    values.push(
      s.runId,
      s.seq,
      s.status,
      jsonText(s.output),
      jsonText(s.error),
      jsonText(s.events),
      at(s.startedAt),
      at(s.finishedAt),
    );
    return i === 0
      ? 'SELECT ? AS run_id, ? AS seq, ? AS status, ? AS output, ? AS error, ? AS events, ? AS started_at, ? AS finished_at'
      : 'SELECT ?, ?, ?, ?, ?, ?, ?, ?';
  });
  const updated = await db.$executeRawUnsafe(
    `UPDATE ${rawTable('durable_step_checkpoints', schema, 'mysql')} AS c JOIN (${rows.join(' UNION ALL ')}) AS v
      ON c.run_id = v.run_id AND c.seq = v.seq
    SET c.status = v.status, c.output = CAST(v.output AS JSON), c.error = CAST(v.error AS JSON),
      c.events = CAST(v.events AS JSON), c.started_at = v.started_at, c.finished_at = v.finished_at,
      c.wake_at = NULL
    WHERE c.status = 'pending'`,
    ...values,
  );
  if (updated !== won.length) {
    throw new Error('a checkpoint of the batch was settled while the batch was written');
  }
  return pending;
};

/**
 * SQLite's `UPDATE … FROM … RETURNING` (3.35+), as on Postgres. Prisma keeps a `DateTime` as epoch
 * milliseconds and a `Json` as text there.
 */
const settleRowsSqlite: RawSettle = async (db, settlements) => {
  const values: unknown[] = [];
  const rows = settlements.map((s) => {
    values.push(
      s.runId,
      s.seq,
      s.status,
      jsonText(s.output),
      jsonText(s.error),
      jsonText(s.events),
      s.startedAt.getTime(),
      s.finishedAt.getTime(),
    );
    return '(?, ?, ?, ?, ?, ?, ?, ?)';
  });
  const written = await db.$queryRawUnsafe<{ run_id: string; seq: number | bigint }[]>(
    `WITH v(run_id, seq, status, output, error, events, started_at, finished_at) AS (VALUES ${rows.join(', ')})
    UPDATE durable_step_checkpoints SET status = v.status, output = v.output, error = v.error,
      events = v.events, started_at = v.started_at, finished_at = v.finished_at, wake_at = NULL
    FROM v
    WHERE durable_step_checkpoints.run_id = v.run_id AND durable_step_checkpoints.seq = v.seq
      AND durable_step_checkpoints.status = 'pending'
    RETURNING run_id, seq`,
    ...values,
  );
  return new Set(written.map((row) => checkpointKey(row.run_id, Number(row.seq))));
};

function toCheckpointData(cp: StepCheckpoint) {
  return {
    runId: cp.runId,
    seq: cp.seq,
    name: cp.name,
    kind: cp.kind,
    stepId: cp.stepId,
    status: cp.status,
    input: jsonOrNull(cp.input),
    output: jsonOrNull(cp.output),
    error: jsonOrNull(cp.error),
    events: jsonOrNull(cp.events),
    attempts: cp.attempts,
    workerGroup: cp.workerGroup ?? null,
    parallelGroup: cp.parallelGroup ?? null,
    wakeAt: bigOrNull(cp.wakeAt),
    enqueuedAt: cp.enqueuedAt,
    startedAt: cp.startedAt,
    finishedAt: cp.finishedAt,
  };
}

function fromCheckpointRow(row: CheckpointRow): StepCheckpoint {
  return {
    runId: row.runId,
    seq: row.seq,
    name: row.name,
    kind: row.kind as StepCheckpoint['kind'],
    stepId: row.stepId,
    status: row.status as StepCheckpoint['status'],
    input: row.input ?? undefined,
    output: row.output ?? undefined,
    error: (row.error ?? undefined) as StepError | undefined,
    events: (row.events ?? undefined) as StepEvent[] | undefined,
    attempts: row.attempts,
    workerGroup: row.workerGroup ?? undefined,
    parallelGroup: row.parallelGroup ?? undefined,
    wakeAt: numOrUndef(row.wakeAt),
    enqueuedAt: row.enqueuedAt ?? row.startedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

function toScheduleData(r: ScheduleRecord) {
  return {
    id: r.id,
    namespace: r.namespace,
    workflow: r.workflow,
    paused: r.paused,
    nextFireAt: r.nextFireAt == null ? null : BigInt(r.nextFireAt),
    tags: jsonOrNull(r.tags),
    spec: r.spec,
    state: r.state,
    tenantId: r.tenantId ?? null,
    tenantKind: r.tenantKind ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function fromScheduleRow(row: ScheduleRow): ScheduleRecord {
  const tags = Array.isArray(row.tags) ? (row.tags as string[]) : undefined;
  return {
    id: row.id,
    namespace: row.namespace,
    workflow: row.workflow,
    paused: row.paused,
    nextFireAt: row.nextFireAt == null ? null : Number(row.nextFireAt),
    ...(tags?.length ? { tags } : {}),
    spec: (row.spec ?? {}) as Record<string, unknown>,
    state: (row.state ?? {}) as Record<string, unknown>,
    ...(row.tenantId != null ? { tenantId: row.tenantId } : {}),
    ...(row.tenantKind != null ? { tenantKind: row.tenantKind } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A raw row (columns as stored, snake_case) under the model's field names. */
function fromRawRow<T>(raw: Record<string, unknown>): T {
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    row[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
  }
  return row as T;
}

/** How a raw statement binds a column's value (see `PrismaRoundTrips.param`). */
type ColumnKind = 'text' | 'int' | 'bigint' | 'json' | 'date';

/** The run reads waiting for the end of a tick, by run id (see `PrismaRoundTrips.getRunRaw`). */
type RunReads = Map<
  string,
  Array<{ resolve: (run: WorkflowRun | null) => void; reject: (err: unknown) => void }>
>;

/**
 * SQLite raw reads: Prisma's raw path cannot hand back a JSON column holding a JSON scalar ("Cannot
 * serialize value of type number as Json"), so the JSON columns are read as text (see the
 * `LITE_*_SELECT` lists) and parsed here.
 */
const LITE_JSON_COLUMNS = new Set([
  'input',
  'output',
  'error',
  'events',
  'tags',
  'search_attributes',
  'payload',
]);
const liteSelect = (columns: string[]): string =>
  columns.map((c) => (LITE_JSON_COLUMNS.has(c) ? `CAST(${c} AS TEXT) AS ${c}` : c)).join(', ');
const LITE_RUN_SELECT = liteSelect([
  'id',
  'workflow',
  'workflow_version',
  'status',
  'input',
  'output',
  'error',
  'wake_at',
  'locked_by',
  'locked_until',
  'awaiting_decision_task_id',
  'recovery_attempts',
  'tags',
  'search_attributes',
  'priority',
  'namespace',
  'origin',
  'tenant_id',
  'tenant_kind',
  'created_at',
  'updated_at',
]);
// The SETTLED_CHECKPOINT_COLUMNS, listed here because that constant is declared further down.
const LITE_SETTLED_SELECT = liteSelect([
  'run_id',
  'seq',
  'name',
  'kind',
  'step_id',
  'status',
  'output',
  'error',
  'events',
  'attempts',
  'worker_group',
  'parallel_group',
  'wake_at',
  'enqueued_at',
  'started_at',
  'finished_at',
]);

/** A SQLite raw row with its JSON columns (read as text) parsed. */
function liteJson(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const [key, value] of Object.entries(row)) {
    if (LITE_JSON_COLUMNS.has(key) && typeof value === 'string') out[key] = JSON.parse(value);
  }
  return out;
}

/**
 * The first string after every string that starts with `prefix`, in SQLite's byte order; undefined
 * when its last character has no plain successor. SQLite's `LIKE` ignores ASCII case, so no index
 * serves it: with this range next to it, the primary key does.
 */
function prefixEnd(prefix: string): string | undefined {
  const last = prefix.charCodeAt(prefix.length - 1);
  if (!(last < 0x7f)) return undefined;
  return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}

/** An aggregate read back: a Postgres array, or a JSON array (text, or parsed by the driver). */
function aggregated(value: unknown): unknown[] {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * The SQLite raw statements: the lease take that reads the run (and the wakes kept for it) back with
 * `RETURNING`, and the post-turn look. Timestamps are bound in the text form Prisma stores on SQLite
 * (`2026-01-02T03:04:05.678+00:00`), so a raw comparison orders them as the stored ones.
 */
class PrismaSqliteRoundTrips {
  constructor(private readonly db: DurablePrismaClient) {}

  private get raw(): RawPrismaClient {
    return this.db as unknown as RawPrismaClient;
  }

  private at(ms: number): string {
    return new Date(ms).toISOString().replace('Z', '+00:00');
  }

  private static readonly LOCK =
    `UPDATE "durable_workflow_runs" SET locked_by = ?, locked_until = ? WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)`;

  private static eventIdsJson(): string {
    return `(SELECT json_group_array(id) FROM (SELECT id FROM "durable_buffered_events" WHERE name = ? ORDER BY published_at, id LIMIT ?) AS picked)`;
  }

  async tryLockRunAndGet(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    const [row] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `${PrismaSqliteRoundTrips.LOCK} RETURNING ${LITE_RUN_SELECT}`,
      owner,
      this.at(leaseUntilMs),
      runId,
      this.at(nowMs),
    );
    return row ? fromRunRow(fromRawRow<RunRow>(liteJson(row))) : null;
  }

  async tryLockRunAndGetWithEvents(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ): Promise<{ run: WorkflowRun; eventIds: string[] } | null> {
    const [raw] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `${PrismaSqliteRoundTrips.LOCK} RETURNING ${LITE_RUN_SELECT}, ${PrismaSqliteRoundTrips.eventIdsJson()} AS __event_ids`,
      owner,
      this.at(leaseUntilMs),
      runId,
      this.at(nowMs),
      eventName,
      eventLimit,
    );
    if (!raw) return null;
    const { __event_ids: ids, ...row } = raw;
    return {
      run: fromRunRow(fromRawRow<RunRow>(liteJson(row))),
      eventIds: aggregated(ids).map(String),
    };
  }

  async listEventIdsAndSettledSeqs(
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ): Promise<{ eventIds: string[]; settledSeqs: number[] }> {
    const settled =
      seqs.length === 0
        ? `'[]'`
        : `(SELECT json_group_array(seq) FROM "durable_step_checkpoints" WHERE run_id = ? AND seq IN (${seqs.map(() => '?').join(', ')}) AND status IN ('completed', 'failed'))`;
    const [raw] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT ${PrismaSqliteRoundTrips.eventIdsJson()} AS event_ids, ${settled} AS settled`,
      eventName,
      eventLimit,
      ...(seqs.length > 0 ? [runId, ...seqs] : []),
    );
    return {
      eventIds: aggregated(raw?.event_ids).map(String),
      settledSeqs: aggregated(raw?.settled).map(Number),
    };
  }
}

/** The checkpoint columns a settle reads back: every one but `input`. */
/**
 * A settled step's `events` (see `mergeSettledEvents` in core): the stored ones followed by the
 * result's, or the result's alone when either is not a JSON array (a codec stored them encoded), or
 * the stored ones when the result carries none. The MySQL form binds the result's events three times.
 */
const PG_SETTLED_EVENTS = `CASE WHEN jsonb_typeof(c.events) = 'array' AND jsonb_typeof(v.events) = 'array' THEN c.events || v.events ELSE COALESCE(v.events, c.events) END`;
const MYSQL_SETTLED_EVENTS = `CASE WHEN JSON_TYPE(c.events) = 'ARRAY' AND JSON_TYPE(CAST(? AS JSON)) = 'ARRAY' THEN JSON_MERGE_PRESERVE(c.events, CAST(? AS JSON)) ELSE COALESCE(CAST(? AS JSON), c.events) END`;

const SETTLED_CHECKPOINT_COLUMNS =
  'run_id, seq, name, kind, step_id, status, output, error, events, attempts, worker_group, parallel_group, wake_at, enqueued_at, started_at, finished_at';

/**
 * The optional round-trip-saving `StateStore` methods. On Postgres, raw SQL on the models' fixed
 * tables and columns, each in one statement (`RETURNING`); timestamps converted as the raw batch
 * settle converts them (the models' `DateTime` is a `timestamp(3)` holding UTC). On MySQL, which has
 * no `RETURNING`, the ones that still save a statement there.
 */
class PrismaRoundTrips {
  private readonly pg: boolean;
  readonly sqlite: boolean;

  constructor(
    private readonly db: DurablePrismaClient,
    dialect: 'postgres' | 'mysql' | 'sqlite',
    /** The store itself, whose batched plain calls settle a MySQL batch. */
    private readonly store: StateStore,
    /** The durable tables' schema (`PrismaStateStoreOptions.schema`). */
    private readonly schema: string | undefined,
  ) {
    this.pg = dialect === 'postgres';
    this.sqlite = dialect === 'sqlite';
  }

  // --- SQLite: the store's per-step statements as constant raw SQL (see PrismaStateStore). Prisma's
  // raw path skips its query compiler, and goes through the same adapter (and its transaction lock).

  /** Run reads asked for in this tick, read together at its end (see getRunRaw). */
  private runReads?: RunReads | undefined;

  /**
   * A run read, coalesced with the others asked for in the same tick into one `IN (…)` read, as
   * Prisma's own `findUnique` batches them (a read asked for later never sees an older row).
   */
  getRunRaw(runId: string): Promise<WorkflowRun | null> {
    return new Promise((resolve, reject) => {
      let reads = this.runReads;
      if (!reads) {
        reads = new Map();
        this.runReads = reads;
        process.nextTick(() => void this.readRuns());
      }
      const waiting = reads.get(runId) ?? [];
      waiting.push({ resolve, reject });
      reads.set(runId, waiting);
    });
  }

  private async readRuns(): Promise<void> {
    const reads = this.runReads;
    this.runReads = undefined;
    if (!reads) return;
    const ids = [...reads.keys()];
    try {
      const found = new Map<string, WorkflowRun>();
      for (let at = 0; at < ids.length; at += 500) {
        const chunk = ids.slice(at, at + 500);
        const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
          `SELECT ${LITE_RUN_SELECT} FROM "durable_workflow_runs" WHERE id IN (${chunk.map(() => '?').join(', ')})`,
          ...chunk,
        );
        for (const row of rows) {
          const run = fromRunRow(fromRawRow<RunRow>(liteJson(row)));
          found.set(run.id, run);
        }
      }
      for (const [id, waiting] of reads) {
        for (const w of waiting) {
          const run = found.get(id);
          // Each caller gets its own copy, as each `findUnique` does.
          w.resolve(run ? { ...run } : null);
        }
      }
    } catch (err) {
      for (const waiting of reads.values()) for (const w of waiting) w.reject(err);
    }
  }

  async tryLockRunRaw(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    const changed = await this.raw.$executeRawUnsafe(
      'UPDATE "durable_workflow_runs" SET locked_by = ?, locked_until = ? WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)',
      owner,
      this.value('date', leaseUntilMs),
      runId,
      this.value('date', nowMs),
    );
    return changed === 1;
  }

  /** The run row's columns, kinds and values, as `toRunData` writes them. */
  private runColumns(run: WorkflowRun): [string, ColumnKind, unknown][] {
    return [
      ['id', 'text', run.id],
      ['workflow', 'text', run.workflow],
      ['workflow_version', 'text', run.workflowVersion],
      ['status', 'text', run.status],
      ['input', 'json', run.input],
      ['output', 'json', run.output],
      ['error', 'json', run.error],
      ['wake_at', 'bigint', run.wakeAt],
      ['locked_by', 'text', run.lockedBy],
      ['locked_until', 'date', run.lockedUntil],
      ['awaiting_decision_task_id', 'text', run.awaitingDecisionTaskId],
      ['recovery_attempts', 'int', run.recoveryAttempts],
      ['tags', 'json', run.tags],
      ['search_attributes', 'json', run.searchAttributes],
      ['priority', 'int', run.priority],
      ['namespace', 'text', run.namespace || 'default'],
      ['origin', 'text', run.origin],
      ['tenant_id', 'text', run.tenantId],
      ['tenant_kind', 'text', run.tenantKind],
      ['created_at', 'date', run.createdAt],
      ['updated_at', 'date', run.updatedAt],
    ];
  }

  /** A run without search attributes: its insert and the clear of any attribute rows. */
  async createRunRaw(run: WorkflowRun): Promise<void> {
    const columns = this.runColumns(run);
    await this.raw.$executeRawUnsafe(
      `INSERT INTO "durable_workflow_runs" (${columns.map(([n]) => this.q(n)).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...columns.map(([, kind, v]) => this.value(kind, v)),
    );
    await this.raw.$executeRawUnsafe(
      'DELETE FROM "durable_run_attributes" WHERE run_id = ?',
      run.id,
    );
  }

  async saveCheckpointRaw(checkpoint: StepCheckpoint): Promise<void> {
    const columns = this.checkpointColumns(checkpoint);
    await this.raw.$executeRawUnsafe(
      `INSERT INTO "durable_step_checkpoints" (${columns.map(([n]) => this.q(n)).join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT (run_id, seq) DO UPDATE SET ${columns
        .map(([n]) => `${this.q(n)} = excluded.${this.q(n)}`)
        .join(', ')}`,
      ...columns.map(([, kind, v]) => this.value(kind, v)),
    );
  }

  /** The replay read's rows (no input), as `listCheckpointsForReplay` reads them first. */
  async replayRowsRaw(runId: string): Promise<CheckpointRow[]> {
    const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT ${LITE_SETTLED_SELECT} FROM "durable_step_checkpoints" WHERE run_id = ? ORDER BY seq`,
      runId,
    );
    return rows.map((row) => fromRawRow<CheckpointRow>({ ...liteJson(row), input: null }));
  }

  async listBufferedEventsRaw(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      'SELECT id, CAST(payload AS TEXT) AS payload, published_at FROM "durable_buffered_events" WHERE name = ? ORDER BY published_at, id LIMIT ?',
      name,
      limit,
    );
    return rows.map((r) => ({
      id: String(r.id),
      payload: (liteJson(r).payload as unknown) ?? undefined,
      publishedAt: Number(r.published_at),
    }));
  }

  /** One result settled on SQLite: the conditional UPDATE, returning the row without its input. */
  private async settleOneSqlite(
    raw: RawPrismaClient,
    s: StepResultSettlement,
  ): Promise<StepCheckpoint | null> {
    const sets = ['status = ?', 'error = ?', 'finished_at = ?', 'wake_at = NULL'];
    const values: unknown[] = [s.status, jsonText(s.error), this.value('date', s.finishedAt)];
    if (s.status === 'completed') {
      sets.push('output = ?');
      values.push(jsonText(s.output));
    }
    if (s.startedAt) {
      sets.push('started_at = ?');
      values.push(this.value('date', s.startedAt));
    }
    const events = s.events as unknown;
    if (events != null) {
      // As mergeSettledEvents merges them, on the JSON text the column stores.
      if (!Array.isArray(events)) {
        sets.push('events = ?');
        values.push(jsonText(events));
      } else if (events.length === 0) {
        sets.push(
          `events = CASE WHEN json_valid(events) THEN (CASE WHEN json_type(events) = 'array' THEN events ELSE '[]' END) ELSE '[]' END`,
        );
      } else {
        const text = JSON.stringify(events);
        sets.push(
          `events = CASE WHEN json_valid(events) THEN (CASE WHEN json_type(events) = 'array' AND json_array_length(events) > 0 THEN substr(events, 1, length(events) - 1) || ',' || substr(?, 2) ELSE ? END) ELSE ? END`,
        );
        values.push(text, text, text);
      }
    }
    const [row] = await raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `UPDATE "durable_step_checkpoints" SET ${sets.join(', ')} WHERE run_id = ? AND seq = ? AND status = 'pending' AND NOT EXISTS (SELECT 1 FROM "durable_workflow_runs" AS r WHERE r.id = "durable_step_checkpoints".run_id AND r.status IN ('cancelled', 'completed')) RETURNING ${LITE_SETTLED_SELECT}`,
      ...values,
      s.runId,
      s.seq,
    );
    return row
      ? fromCheckpointRow(fromRawRow<CheckpointRow>({ ...liteJson(row), input: null }))
      : null;
  }

  /** A durable table as this statement wrote it unqualified, with the schema when one is set. */
  private t(unqualified: string): string {
    return rawTable(unqualified, this.schema, this.pg ? 'postgres' : 'mysql');
  }

  private get raw(): RawPrismaClient {
    return this.db as unknown as RawPrismaClient;
  }

  async tryLockRunAndGet(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `UPDATE ${this.t('"durable_workflow_runs"')} SET locked_by = $1, locked_until = ($2::timestamptz AT TIME ZONE 'UTC') WHERE id = $3 AND (locked_until IS NULL OR locked_until <= ($4::timestamptz AT TIME ZONE 'UTC')) RETURNING *`,
      owner,
      new Date(leaseUntilMs).toISOString(),
      runId,
      new Date(nowMs).toISOString(),
    );
    const [row] = rows;
    return row ? fromRunRow(fromRawRow<RunRow>(row)) : null;
  }

  /**
   * The ids `listBufferedEvents(name, limit)` lists, as a scalar subquery aggregating them (a
   * Postgres array, a MySQL JSON array), from the placeholders given.
   */
  private eventIdsAgg(name: string, limit: string): string {
    const picked = `SELECT id FROM ${this.t(this.q('durable_buffered_events'))} WHERE name = ${name} ORDER BY published_at, id LIMIT ${limit}`;
    return this.pg
      ? `ARRAY(${picked})`
      : `(SELECT JSON_ARRAYAGG(picked.id) FROM (${picked}) AS picked)`;
  }

  async tryLockRunAndGetWithEvents(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ): Promise<{ run: WorkflowRun; eventIds: string[] } | null> {
    let raw: Record<string, unknown> | undefined;
    if (this.pg) {
      [raw] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `UPDATE ${this.t('"durable_workflow_runs"')} SET locked_by = $1, locked_until = ($2::timestamptz AT TIME ZONE 'UTC') WHERE id = $3 AND (locked_until IS NULL OR locked_until <= ($4::timestamptz AT TIME ZONE 'UTC')) RETURNING *, ${this.eventIdsAgg('$5', '$6')} AS __event_ids`,
        owner,
        new Date(leaseUntilMs).toISOString(),
        runId,
        new Date(nowMs).toISOString(),
        eventName,
        eventLimit,
      );
    } else {
      // MySQL: no RETURNING, so the lock and then the read, which takes the ids along.
      const at = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
      const locked = await this.raw.$executeRawUnsafe(
        `UPDATE ${this.t('durable_workflow_runs')} SET locked_by = ?, locked_until = ? WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)`,
        owner,
        at(leaseUntilMs),
        runId,
        at(nowMs),
      );
      if (locked !== 1) return null;
      [raw] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `SELECT r.*, ${this.eventIdsAgg('?', '?')} AS __event_ids FROM ${this.t('durable_workflow_runs')} r WHERE r.id = ?`,
        eventName,
        eventLimit,
        runId,
      );
    }
    if (!raw) return null;
    const { __event_ids: ids, ...row } = raw;
    return { run: fromRunRow(fromRawRow<RunRow>(row)), eventIds: aggregated(ids).map(String) };
  }

  async listEventIdsAndSettledSeqs(
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ): Promise<{ eventIds: string[]; settledSeqs: number[] }> {
    const p = (n: number) => (this.pg ? `$${n}` : '?');
    let settled = this.pg ? `'{}'::integer[]` : `'[]'`;
    if (seqs.length > 0) {
      const picked = `SELECT seq FROM ${this.t(this.q('durable_step_checkpoints'))} WHERE run_id = ${p(3)} AND seq IN (${seqs.map((_, i) => (this.pg ? `$${4 + i}::integer` : '?')).join(', ')}) AND status IN ('completed', 'failed')`;
      settled = this.pg
        ? `ARRAY(${picked})`
        : `(SELECT JSON_ARRAYAGG(picked.seq) FROM (${picked}) AS picked)`;
    }
    const [raw] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT ${this.eventIdsAgg(p(1), p(2))} AS event_ids, ${settled} AS settled`,
      eventName,
      eventLimit,
      ...(seqs.length > 0 ? [runId, ...seqs] : []),
    );
    return {
      eventIds: aggregated(raw?.event_ids).map(String),
      settledSeqs: aggregated(raw?.settled).map(Number),
    };
  }

  /** A parameter placeholder for `kind` at position `n` (1-based), in this dialect. */
  private param(kind: ColumnKind, n: number): string {
    if (this.pg) {
      const p = `$${n}`;
      if (kind === 'json') return `${p}::jsonb`;
      if (kind === 'date') return `(${p}::timestamptz AT TIME ZONE 'UTC')`;
      if (kind === 'bigint') return `${p}::bigint`;
      if (kind === 'int') return `${p}::integer`;
      return p;
    }
    if (this.sqlite) return '?';
    return kind === 'json' ? 'CAST(? AS JSON)' : '?';
  }

  /** A value of `kind` as the raw statement binds it (dates as UTC, JSON as text). */
  private value(kind: ColumnKind, v: unknown): unknown {
    if (v == null) return null;
    if (kind === 'json') return JSON.stringify(v);
    if (kind === 'date') {
      const iso = (v instanceof Date ? v : new Date(v as number)).toISOString();
      // SQLite: the text form Prisma itself stores (`…+00:00`), so raw comparisons order alike.
      if (this.sqlite) return iso.replace('Z', '+00:00');
      return this.pg ? iso : iso.replace('T', ' ').replace('Z', '');
    }
    return v;
  }

  private q(name: string): string {
    return this.pg || this.sqlite ? `"${name}"` : `\`${name}\``;
  }

  async insertCheckpointIfAbsent(checkpoint: StepCheckpoint): Promise<boolean> {
    // One INSERT: Prisma's `createMany` would wrap it in a transaction.
    const columns = this.checkpointColumns(checkpoint);
    const names = columns.map(([name]) => this.q(name)).join(', ');
    const marks = columns.map(([, kind], i) => this.param(kind, i + 1)).join(', ');
    const values = columns.map(([, kind, v]) => this.value(kind, v));
    const insert = `INSERT INTO ${this.t(this.q('durable_step_checkpoints'))} (${names}) VALUES (${marks})`;
    if (this.pg || this.sqlite) {
      const rows = await this.raw.$queryRawUnsafe<unknown[]>(
        `${insert} ON CONFLICT (run_id, seq) DO NOTHING RETURNING seq`,
        ...values,
      );
      return rows.length === 1;
    }
    try {
      await this.raw.$executeRawUnsafe(insert, ...values);
      return true;
    } catch (err) {
      const code = String((err as { meta?: { code?: unknown } }).meta?.code ?? '');
      if (code === '1062' || /Duplicate entry/i.test(String((err as Error).message))) return false;
      throw err;
    }
  }

  /** A checkpoint row's columns, kinds and values, as `toCheckpointData` writes them. */
  private checkpointColumns(checkpoint: StepCheckpoint): [string, ColumnKind, unknown][] {
    return [
      ['run_id', 'text', checkpoint.runId],
      ['seq', 'int', checkpoint.seq],
      ['name', 'text', checkpoint.name],
      ['kind', 'text', checkpoint.kind],
      ['step_id', 'text', checkpoint.stepId],
      ['status', 'text', checkpoint.status],
      ['input', 'json', checkpoint.input],
      ['output', 'json', checkpoint.output],
      ['error', 'json', checkpoint.error],
      ['events', 'json', checkpoint.events],
      ['attempts', 'int', checkpoint.attempts],
      ['worker_group', 'text', checkpoint.workerGroup],
      ['parallel_group', 'text', checkpoint.parallelGroup],
      ['wake_at', 'bigint', checkpoint.wakeAt],
      ['enqueued_at', 'date', checkpoint.enqueuedAt ?? checkpoint.startedAt],
      ['started_at', 'date', checkpoint.startedAt],
      ['finished_at', 'date', checkpoint.finishedAt],
    ];
  }

  /** The run columns a raw patch may write, with their kinds; any other goes through `updateMany`. */
  private static readonly RUN_COLUMNS: Record<string, [string, ColumnKind]> = {
    workflow: ['workflow', 'text'],
    workflowVersion: ['workflow_version', 'text'],
    status: ['status', 'text'],
    input: ['input', 'json'],
    output: ['output', 'json'],
    error: ['error', 'json'],
    wakeAt: ['wake_at', 'bigint'],
    lockedBy: ['locked_by', 'text'],
    lockedUntil: ['locked_until', 'date'],
    awaitingDecisionTaskId: ['awaiting_decision_task_id', 'text'],
    recoveryAttempts: ['recovery_attempts', 'int'],
    tags: ['tags', 'json'],
    priority: ['priority', 'int'],
    origin: ['origin', 'text'],
    tenantId: ['tenant_id', 'text'],
    tenantKind: ['tenant_kind', 'text'],
    updatedAt: ['updated_at', 'date'],
  };

  /**
   * `updateRunIf`'s compare-and-set as one raw UPDATE (Prisma's `updateMany` opens a transaction
   * around it), resolving the rows it changed; `undefined` for a patch left to `updateMany` (search
   * attributes, which reindex a side table, namespace, createdAt).
   */
  updateRunWhere(
    runId: string,
    expected: RunStatus[],
    patch: Partial<WorkflowRun>,
  ): Promise<number> | undefined {
    const keys = Object.keys(patch).filter(
      // A non-null date field left undefined is left alone, as toRunPatch does.
      (k) => !(k === 'updatedAt' && patch.updatedAt == null),
    );
    if (keys.length === 0 || keys.some((k) => !PrismaRoundTrips.RUN_COLUMNS[k])) return undefined;
    const values: unknown[] = [];
    const set = keys.map((k) => {
      const [column, kind] = PrismaRoundTrips.RUN_COLUMNS[k] as [string, ColumnKind];
      values.push(this.value(kind, (patch as Record<string, unknown>)[k]));
      return `${this.q(column)} = ${this.param(kind, values.length)}`;
    });
    values.push(runId);
    const id = this.param('text', values.length);
    const statuses = expected.map((status) => {
      values.push(status);
      return this.param('text', values.length);
    });
    return this.raw.$executeRawUnsafe(
      `UPDATE ${this.t(this.q('durable_workflow_runs'))} SET ${set.join(', ')} WHERE id = ${id} AND status IN (${statuses.join(', ')})`,
      ...values,
    );
  }

  /** `releaseRunLock` as one raw UPDATE (no transaction around it). */
  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    const where = owner === undefined ? '' : ` AND locked_by = ${this.param('text', 2)}`;
    await this.raw.$executeRawUnsafe(
      `UPDATE ${this.t(this.q('durable_workflow_runs'))} SET locked_by = NULL, locked_until = NULL WHERE id = ${this.param('text', 1)}${where}`,
      runId,
      ...(owner === undefined ? [] : [owner]),
    );
  }

  async settleResultsIfPending(
    results: StepResultSettlement[],
  ): Promise<(StepCheckpoint | null)[]> {
    const out: (StepCheckpoint | null)[] = results.map(() => null);
    const seen = new Set<string>();
    const sent = results.flatMap((r, i) => {
      const key = checkpointKey(r.runId, r.seq);
      if (seen.has(key)) return [];
      seen.add(key);
      return [i];
    });
    if (sent.length === 0) return out;
    if (this.sqlite) {
      // One `UPDATE … RETURNING` per result; several in one transaction, so a rejection writes
      // nothing (SQLite runs one writer at a time either way).
      if (sent.length === 1) {
        const only = sent[0] as number;
        out[only] = await this.settleOneSqlite(this.raw, results[only] as StepResultSettlement);
        return out;
      }
      await this.db.$transaction(async (tx) => {
        for (const i of sent) {
          out[i] = await this.settleOneSqlite(
            tx as unknown as RawPrismaClient,
            results[i] as StepResultSettlement,
          );
        }
      });
      return out;
    }
    const finished = `NOT EXISTS (SELECT 1 FROM ${this.t('durable_workflow_runs')} r WHERE r.id = c.run_id AND r.status IN ('cancelled', 'completed'))`;
    if (!this.pg) {
      if (sent.length > 1) return settleResultsWithPlainCalls(this.store, results);
      // MySQL, one result: one conditional UPDATE and a read of the row.
      const i = sent[0] as number;
      const s = results[i] as StepResultSettlement;
      const done = s.status === 'completed';
      const at = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '');
      const wrote = await this.raw.$executeRawUnsafe(
        `UPDATE ${this.t('durable_step_checkpoints')} c SET c.status = ?, c.output = ${done ? 'CAST(? AS JSON)' : 'c.output'}, c.error = CAST(? AS JSON), c.events = ${MYSQL_SETTLED_EVENTS}, c.started_at = COALESCE(?, c.started_at), c.finished_at = ?, c.wake_at = NULL WHERE c.run_id = ? AND c.seq = ? AND c.status = 'pending' AND ${finished}`,
        s.status,
        ...(done ? [jsonText(s.output)] : []),
        jsonText(s.error),
        jsonText(s.events),
        jsonText(s.events),
        jsonText(s.events),
        s.startedAt ? at(s.startedAt) : null,
        at(s.finishedAt),
        s.runId,
        s.seq,
      );
      if (wrote !== 1) return out;
      const [row] = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `SELECT ${SETTLED_CHECKPOINT_COLUMNS} FROM ${this.t('durable_step_checkpoints')} WHERE run_id = ? AND seq = ?`,
        s.runId,
        s.seq,
      );
      out[i] = row ? fromCheckpointRow(fromRawRow<CheckpointRow>({ ...row, input: null })) : null;
      return out;
    }
    for (let at = 0; at < sent.length; at += 500) {
      const chunk = sent.slice(at, at + 500);
      const values: unknown[] = [];
      const rows = chunk.map((i) => {
        const s = results[i] as StepResultSettlement;
        const n = values.length;
        values.push(
          s.runId,
          s.seq,
          s.status,
          jsonText(s.status === 'completed' ? s.output : null),
          jsonText(s.error),
          jsonText(s.events),
          s.startedAt ? s.startedAt.toISOString() : null,
          s.finishedAt.toISOString(),
        );
        const p = (k: number) => `$${n + k}`;
        return `(${p(1)}::text, ${p(2)}::integer, ${p(3)}::text, ${p(4)}::jsonb, ${p(5)}::jsonb, ${p(6)}::jsonb, (${p(7)}::timestamptz AT TIME ZONE 'UTC'), (${p(8)}::timestamptz AT TIME ZONE 'UTC'))`;
      });
      const settled = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `UPDATE ${this.t('"durable_step_checkpoints"')} AS c SET status = v.status, output = CASE WHEN v.status = 'completed' THEN v.output ELSE c.output END, error = v.error, events = ${PG_SETTLED_EVENTS}, started_at = COALESCE(v.started_at, c.started_at), finished_at = v.finished_at, wake_at = NULL FROM (VALUES ${rows.join(', ')}) AS v(run_id, seq, status, output, error, events, started_at, finished_at) WHERE c.run_id = v.run_id AND c.seq = v.seq AND c.status = 'pending' AND ${finished} RETURNING ${SETTLED_CHECKPOINT_COLUMNS.split(
          ', ',
        )
          .map((col) => `c.${col}`)
          .join(', ')}`,
        ...values,
      );
      const byKey = new Map(
        chunk.map((i) => {
          const s = results[i] as StepResultSettlement;
          return [checkpointKey(s.runId, s.seq), i];
        }),
      );
      for (const raw of settled) {
        const cp = fromCheckpointRow(fromRawRow<CheckpointRow>({ ...raw, input: null }));
        const i = byKey.get(checkpointKey(cp.runId, cp.seq));
        if (i !== undefined) out[i] = cp;
      }
    }
    return out;
  }

  async claimPendingRuns(
    limit: number,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    namespace?: string,
  ): Promise<WorkflowRun[]> {
    if (limit <= 0) return [];
    const sort = (runs: WorkflowRun[]) =>
      runs.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
    if (this.pg) {
      const ns = namespace !== undefined ? ' AND namespace = $5' : '';
      const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `WITH claimed AS MATERIALIZED (SELECT id AS claimed_id FROM ${this.t('"durable_workflow_runs"')} WHERE status = 'pending' AND (locked_until IS NULL OR locked_until <= ($3::timestamptz AT TIME ZONE 'UTC'))${ns} ORDER BY created_at, id LIMIT $4 FOR UPDATE SKIP LOCKED) UPDATE ${this.t('"durable_workflow_runs"')} AS r SET locked_by = $1, locked_until = ($2::timestamptz AT TIME ZONE 'UTC') FROM claimed WHERE r.id = claimed.claimed_id RETURNING r.*`,
        owner,
        new Date(leaseUntilMs).toISOString(),
        new Date(nowMs).toISOString(),
        limit,
        ...(namespace !== undefined ? [namespace] : []),
      );
      return sort(rows.map((raw) => fromRunRow(fromRawRow<RunRow>(raw))));
    }
    if (this.sqlite) {
      // One statement: SQLite runs one writer at a time, so the rows picked are the rows leased.
      const ns = namespace !== undefined ? ' AND namespace = ?' : '';
      const rows = await this.raw.$queryRawUnsafe<Record<string, unknown>[]>(
        `UPDATE "durable_workflow_runs" SET locked_by = ?, locked_until = ? WHERE id IN (SELECT id FROM "durable_workflow_runs" WHERE status = 'pending' AND (locked_until IS NULL OR locked_until <= ?)${ns} ORDER BY created_at, id LIMIT ?) RETURNING ${LITE_RUN_SELECT}`,
        owner,
        this.value('date', leaseUntilMs),
        this.value('date', nowMs),
        ...(namespace !== undefined ? [namespace] : []),
        limit,
      );
      return sort(rows.map((raw) => fromRunRow(fromRawRow<RunRow>(liteJson(raw)))));
    }
    // MySQL (8.0+): lock the oldest free pending rows, skipping rows another claimer holds, then
    // lease them, in one transaction.
    return this.db.$transaction(async (tx) => {
      const raw = tx as unknown as RawPrismaClient;
      const at = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
      const ns = namespace !== undefined ? ' AND namespace = ?' : '';
      const picked = (
        await raw.$queryRawUnsafe<Record<string, unknown>[]>(
          `SELECT * FROM ${this.t('durable_workflow_runs')} WHERE status = 'pending' AND (locked_until IS NULL OR locked_until <= ?)${ns} ORDER BY created_at, id LIMIT ? FOR UPDATE SKIP LOCKED`,
          at(nowMs),
          ...(namespace !== undefined ? [namespace] : []),
          limit,
        )
      ).map((row) => fromRunRow(fromRawRow<RunRow>(row)));
      if (picked.length === 0) return [];
      await raw.$executeRawUnsafe(
        `UPDATE ${this.t('durable_workflow_runs')} SET locked_by = ?, locked_until = ? WHERE id IN (${picked.map(() => '?').join(', ')})`,
        owner,
        at(leaseUntilMs),
        ...picked.map((run) => run.id),
      );
      return sort(picked.map((run) => ({ ...run, lockedBy: owner, lockedUntil: leaseUntilMs })));
    });
  }
}
