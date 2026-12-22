import {
  type AttributeFilter,
  attributePredicateOperands,
  axisIsRunColumn,
  type BufferedSignalRow,
  type CheckpointNameKind,
  type CheckpointQuery,
  type CheckpointStat,
  type ChildWait,
  clearTerminalSingletonAdmission,
  ENGINE_MINTED_TAG_PREFIXES,
  facetOrigin,
  LIFECYCLE_REGISTRY_WORKFLOW,
  mergeRunFacetRows,
  normalizeAttributeRows,
  type OwnedLeaseReclaim,
  parseDuration,
  type RetentionPolicy,
  RUN_VALUE_FACET_LIMIT,
  type RunFacetQuery,
  type RunFacetRow,
  type RunQuery,
  type RunStatus,
  type RunValueAxis,
  type RunValueFacetOptions,
  type RunValueFacetRow,
  retentionKeeps,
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
  settleResultsWithPlainCalls,
  singletonAdmissionDenialPatch,
  singletonAdmissionTags,
  singletonClaimantIds,
  TERMINAL_RUN_STATUSES,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';
import type { EntityManager, MikroORM } from '@mikro-orm/core';
import { LockMode, raw, UniqueConstraintViolationException } from '@mikro-orm/core';

/** Minimal structural surface of the SQL EntityManager's QueryBuilder (from `@mikro-orm/knex`),
 *  typed here so the adapter needn't add a hard dependency on the knex types — a real SQL-driver EM
 *  satisfies it at runtime. */
interface DurableQueryBuilder<T> {
  where(cond: Record<string, unknown>): DurableQueryBuilder<T>;
  andWhere(cond: string): DurableQueryBuilder<T>;
  orderBy(cond: Record<string, unknown>): DurableQueryBuilder<T>;
  limit(n: number): DurableQueryBuilder<T>;
  offset(n: number): DurableQueryBuilder<T>;
  getResultList(): Promise<T[]>;
  // Aggregate verbs — used only by `runFacets`' GROUP BY, which returns raw rows rather than entities.
  // `addSelect` takes `unknown` because the count is a `raw()` expression, not a field name: passing
  // it as a string makes the builder qualify it with the root alias (`r.count(*)`), which is not a
  // column and fails on every engine.
  select(fields: string[]): DurableQueryBuilder<T>;
  /** The SQL this builder would run, with its parameters inlined — used to embed the run filter as a
   *  subquery so a grouped value query and the listing it belongs to share one set of predicates. */
  getFormattedQuery(): string;
  addSelect(field: unknown): DurableQueryBuilder<T>;
  groupBy(fields: string[]): DurableQueryBuilder<T>;
  // Upsert verbs — used only by the checkpoint upserts.
  insert(rows: Record<string, unknown>[]): DurableQueryBuilder<T>;
  onConflict(fields: string[]): DurableQueryBuilder<T>;
  merge(fields?: string[]): DurableQueryBuilder<T>;
  execute<R>(method?: 'all' | 'get' | 'run', mapResults?: boolean): Promise<R>;
}
type SqlEm = EntityManager & {
  createQueryBuilder<T>(entity: unknown, alias?: string): DurableQueryBuilder<T>;
};

/** Resolved side-table column names (per the active naming strategy) for the raw EXISTS pushdown. */
interface AttributeColumns {
  table: string;
  /** The side table's schema, when the entities were built with one. */
  schema: string | undefined;
  /** Side-table FK column (the run id on `durable_run_attributes`). */
  runId: string;
  /** Run table PK column (the `id` on `durable_workflow_runs`) used for the outer correlation. */
  runPk: string;
  key: string;
  strValue: string;
  numValue: string;
}

import {
  BufferedEventEntity,
  BufferedSignalEntity,
  RunAttributeEntity,
  ScheduleEntity,
  SignalIdEntity,
  SignalWaiterEntity,
  StepCheckpointEntity,
  WorkflowRunEntity,
} from './entities';
import { type LiteHot, liteHotFor } from './hot-path';
import {
  type DurableSchemaLogger,
  detectSqlDialect,
  durableTableSchema,
  ensureMikroOrmDurableSchema,
} from './schema';

/**
 * The hot path of a store on SQLite or MySQL (see `hot-path.ts`), built on first use; `resolved`
 * once it is known, `undefined` when the connection cannot take it.
 */
class LiteHotHolder {
  private pending?: Promise<LiteHot | undefined>;
  resolved?: LiteHot | undefined;

  private static readonly byOrm = new WeakMap<MikroORM, LiteHotHolder>();

  /** The holder of `orm`, shared by every store on it (a scoped view, an unscoped one). */
  static of(orm: MikroORM, dialect: 'sqlite' | 'mysql'): LiteHotHolder {
    let holder = LiteHotHolder.byOrm.get(orm);
    if (!holder) {
      holder = new LiteHotHolder(orm, dialect);
      LiteHotHolder.byOrm.set(orm, holder);
    }
    return holder;
  }

  private constructor(
    private readonly orm: MikroORM,
    private readonly dialect: 'sqlite' | 'mysql',
  ) {}

  /** The hot path when a statement may take it now (outside a MikroORM transaction). */
  async now(): Promise<LiteHot | undefined> {
    this.pending ??= liteHotFor(this.orm, this.dialect, {
      runs: WorkflowRunEntity,
      cps: StepCheckpointEntity,
      events: BufferedEventEntity,
      attributes: RunAttributeEntity,
    })
      .catch(() => undefined)
      .then((hot) => {
        this.resolved = hot;
        return hot;
      });
    const hot = this.resolved ?? (await this.pending);
    return hot && !hot.path.inTransaction() ? hot : undefined;
  }
}

/** The schema an entity's table lives in (`durableEntities({ schema })`), if any. */
function metaSchema(meta: { schema?: string | undefined }): string | undefined {
  return meta.schema && meta.schema !== '*' ? meta.schema : undefined;
}

/** A table reference, qualified with its schema when it has one. */
function tableRef(
  quote: (id: string) => string,
  table: string,
  schema: string | undefined,
): string {
  return schema === undefined ? quote(table) : `${quote(schema)}.${quote(table)}`;
}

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

/** Options for scoping a `MikroOrmStateStore` to a single tenant namespace. */
export interface MikroOrmStateStoreOptions {
  /**
   * When set, every forked `EntityManager` activates the `namespace` global filter with this value,
   * so reads are confined to the given tenant's rows. Omit (or pass `undefined`) for the operator
   * (control-plane) view that sees all namespaces.
   */
  scope?: {
    namespace?: string;
  };
  /**
   * Where `ensureSchema()` (the boot-time auto-schema) reports a schema repair it actually applied
   * — a missing table, column or index it had to add. Defaults to `console`. NestJS's `Logger`
   * satisfies it.
   */
  schemaLogger?: DurableSchemaLogger | undefined;
  /**
   * MySQL: the largest existing durable table `ensureSchema()` will rebuild for a column type
   * change at boot; bigger ones are logged for you to run out of band. See
   * `blockingAlterRowLimit` on `ensureMikroOrmDurableSchema`.
   */
  schemaBlockingAlterRowLimit?: number | undefined;
  /**
   * The schema (Postgres) or database (MySQL) the durable tables live in. Register the entities with
   * the same one (`durableEntities({ schema })`); a mismatch fails at `ensureSchema()`. Every
   * statement names it, so it works behind PgBouncer in transaction mode; never set `search_path`
   * for this. Default: whatever the registered entities carry (unqualified unless built with one).
   */
  schema?: string | undefined;
}

/**
 * MikroORM-backed `StateStore`. Works on any MikroORM driver — Postgres, MySQL, SQLite (tested);
 * timestamps and `wakeAt` use native datetime columns with microsecond precision (MySQL `datetime(6)`). Each operation runs on a forked
 * EntityManager so it owns its unit of work.
 *
 * Pass `opts.scope.namespace` to confine all reads to a single tenant namespace. Omit for the
 * unscoped operator view (control plane — all namespaces visible).
 */
export class MikroOrmStateStore implements StateStore {
  private readonly scopeNamespace: string | undefined;
  /**
   * The hot path for this store's own statements: SQLite (better-sqlite3) or MySQL (mysql2), and
   * unscoped only (a scoped store's reads go through MikroORM's `namespace` filter).
   */
  private readonly lite?: LiteHotHolder;
  // The round-trip-saving optional methods, bound on Postgres, MySQL and SQLite (see
  // `MikroOrmRoundTrips`); any other platform gets the engine's read-then-write calls.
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

  constructor(
    private readonly orm: MikroORM,
    private readonly opts: MikroOrmStateStoreOptions = {},
  ) {
    this.scopeNamespace = opts.scope?.namespace;
    let platform = '';
    try {
      platform = String(orm.em.getPlatform().constructor.name).toLowerCase();
    } catch {
      return; // a stand-in ORM (tests): keep the plain calls
    }
    // A schema on SQLite, or one the registered entities do not carry, fails here.
    durableTableSchema(orm, opts.schema);
    const dialect = platform.includes('postgre')
      ? 'postgres'
      : platform.includes('mysql')
        ? 'mysql'
        : platform.includes('sqlite')
          ? 'sqlite'
          : undefined;
    if (!dialect) return;
    const holder =
      dialect === 'sqlite' || dialect === 'mysql' ? LiteHotHolder.of(orm, dialect) : undefined;
    if (holder && this.scopeNamespace === undefined) this.lite = holder;
    const fast = new MikroOrmRoundTrips(
      () => this.orm.em.fork(),
      dialect,
      this.scopeNamespace,
      this,
      holder,
    );
    this.insertCheckpointIfAbsent = (cp) => fast.insertCheckpointIfAbsent(cp);
    this.settleResultsIfPending = (results) => fast.settleResultsIfPending(results);
    this.claimPendingRuns = (limit, owner, until, now, ns) =>
      fast.claimPendingRuns(limit, owner, until, now, ns);
    this.tryLockRunAndGetWithEvents = (runId, owner, until, now, eventName, limit) =>
      fast.tryLockRunAndGetWithEvents(runId, owner, until, now, eventName, limit);
    this.listEventIdsAndSettledSeqs = (eventName, limit, runId, seqs) =>
      fast.listEventIdsAndSettledSeqs(eventName, limit, runId, seqs);
    // MySQL has no RETURNING: a lock and a read are two statements either way.
    if (dialect !== 'mysql') {
      this.tryLockRunAndGet = (runId, owner, until, now) =>
        fast.tryLockRunAndGet(runId, owner, until, now);
    }
  }

  /**
   * Derive a store confined to a single tenant `scope.namespace`, sharing this store's ORM (no new
   * connection). Turns the operator (unscoped) store into a tenant-boundary view at wiring time —
   * used by the NestJS module's `scopeReads` option, which receives a pre-built store and can't
   * reconstruct it. Pass `{ namespace: undefined }` for the unscoped operator view.
   */
  withScope(scope: { namespace?: string }): MikroOrmStateStore {
    return new MikroOrmStateStore(this.orm, { ...this.opts, scope });
  }

  private unscopedView?: MikroOrmStateStore;

  /** This store without a read scope (itself when it has none), made once. */
  private unscoped(): MikroOrmStateStore {
    if (this.scopeNamespace === undefined) return this;
    this.unscopedView ??= this.withScope({});
    return this.unscopedView;
  }

  /**
   * Create a forked EntityManager and activate the `namespace` global filter with the store's
   * scope (if any). All read operations go through this so the tenant boundary is applied
   * uniformly. Write operations (nativeDelete, nativeUpdate, upsert, insertMany) bypass global
   * filters in MikroORM and are unaffected.
   */
  private fork() {
    const em = this.orm.em.fork();
    em.setFilterParams('namespace', { namespace: this.scopeNamespace });
    return em;
  }

  async ensureSchema(): Promise<void> {
    await ensureMikroOrmDurableSchema(this.orm, {
      logger: this.opts.schemaLogger,
      blockingAlterRowLimit: this.opts.schemaBlockingAlterRowLimit,
      schema: this.opts.schema,
    });
  }

  async tryAdmitSingleton(
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ): Promise<boolean> {
    const where = {
      workflow,
      status: { $in: SINGLETON_ACTIVE_STATUSES },
      ...(this.scopeNamespace !== undefined ? { namespace: this.scopeNamespace } : {}),
    };
    const reader = this.fork();
    const sqlite = /sqlite|libsql/i.test(reader.getPlatform().constructor.name);
    const claimants = sqlite
      ? []
      : singletonClaimantIds(
          await reader.find(WorkflowRunEntity, where, {
            fields: ['id', 'tags'],
            orderBy: { id: 'ASC' },
            // The primary: a lagging replica would leave rows out of the lock set.
            connectionType: 'write',
          }),
          tag,
        );
    return this.fork().transactional(async (em) => {
      // Acquire locks BEFORE the admission read: SQLite's single writer lock (nativeUpdate bypasses
      // read filters, so namespace is explicit), or this key's rows in one global order, so claims
      // queue instead of deadlocking.
      if (sqlite) await em.nativeUpdate(WorkflowRunEntity, where, { workflow });
      for (let at = 0; at < claimants.length; at += SINGLETON_LOCK_CHUNK) {
        await em.find(
          WorkflowRunEntity,
          { id: { $in: claimants.slice(at, at + SINGLETON_LOCK_CHUNK) } },
          { fields: ['id'], orderBy: { id: 'ASC' }, lockMode: LockMode.PESSIMISTIC_WRITE },
        );
      }
      // The lock reads loaded partial entities; the admission read must see whole, current rows.
      em.clear();
      const rows = await em.find(WorkflowRunEntity, where);
      const runs = rows.map(fromRunEntity);
      const tags = singletonAdmissionTags(runs, runId, tag, workflow, limit);
      if (!tags) {
        const patch = singletonAdmissionDenialPatch(runs, runId, tag, workflow, retryWakeAt);
        if (patch)
          await em.nativeUpdate(
            WorkflowRunEntity,
            { id: runId },
            {
              status: 'suspended',
              wakeAt: new Date(patch.wakeAt),
              tags: patch.tags,
              updatedAt: patch.updatedAt,
            },
          );
        return false;
      }
      await em.nativeUpdate(WorkflowRunEntity, { id: runId }, { tags });
      return true;
    });
  }

  async createRun(run: WorkflowRun): Promise<void> {
    const hot = this.lite && (await this.lite.now());
    if (hot && normalizeAttributeRows(run.id, run.searchAttributes).length === 0) {
      await hot.path.run(
        hot.sql.INSERT_RUN,
        hot.runs.encodeRow(toRunEntity(run) as unknown as Record<string, unknown>),
      );
      await hot.path.run(hot.sql.CLEAR_ATTRIBUTES, [run.id]);
      return;
    }
    // One INSERT: a flush would wrap it in a transaction of its own.
    await this.fork().insert(WorkflowRunEntity, toRunEntity(run));
    await this.reindexAttributes(run.id, run.searchAttributes);
  }

  async updateRun(runId: string, inputPatch: Partial<WorkflowRun>): Promise<void> {
    // Writes are unscoped, so preserve tags even when settling a run outside the read scope.
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) =>
            this.unscoped().getRun(id),
          )
        : inputPatch;
    // One UPDATE of the patched columns, as updateRunIf writes them, instead of a read of the row and
    // a flush in a transaction of its own.
    const data = runUpdateData(patch);
    const em = this.fork();
    if (Object.keys(data).length) {
      const affected = await em.nativeUpdate(WorkflowRunEntity, { id: runId }, data);
      // MySQL counts only rows whose values changed, so a zero is checked against the row.
      if (affected === 0) await em.findOneOrFail(WorkflowRunEntity, { id: runId });
    } else {
      await em.findOneOrFail(WorkflowRunEntity, { id: runId });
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
    // Writes are unscoped, like updateRun.
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) =>
            this.unscoped().getRun(id),
          )
        : inputPatch;
    const data = runUpdateData(patch);
    let applied: boolean;
    const hot = this.lite && Object.keys(data).length ? await this.lite.now() : undefined;
    if (hot) {
      const keys = Object.keys(data);
      applied =
        (await hot.path.run(hot.sql.updateRunIf(keys, expectedStatuses.length), [
          ...keys.map((k) => hot.runs.encode(k, data[k])),
          runId,
          ...expectedStatuses,
        ])) > 0;
    } else if (Object.keys(data).length) {
      // One conditional UPDATE: the status predicate is the compare, the changed-row count the
      // answer, and a missing row matches nothing.
      applied =
        (await this.fork().nativeUpdate(
          WorkflowRunEntity,
          { id: runId, status: { $in: expectedStatuses } },
          data,
        )) > 0;
    } else {
      // Nothing to write but (maybe) the attribute side-table: the compare is a read.
      applied =
        (await this.fork().count(WorkflowRunEntity, {
          id: runId,
          status: { $in: expectedStatuses },
        })) > 0;
    }
    if (applied && 'searchAttributes' in patch)
      await this.reindexAttributes(runId, patch.searchAttributes);
    return applied;
  }

  /** Rewrite a run's normalized attribute rows: delete the old set, insert the current one. Mirrors
   *  the in-memory store's reindex so the side-table always reflects the run's live searchAttributes. */
  private async reindexAttributes(
    runId: string,
    attributes: WorkflowRun['searchAttributes'],
    forked?: EntityManager,
  ): Promise<void> {
    const em = forked ?? this.fork();
    await em.nativeDelete(RunAttributeEntity, { runId });
    const rows = normalizeAttributeRows(runId, attributes);
    if (rows.length) await em.insertMany(RunAttributeEntity, rows);
  }

  async getRun(runId: string): Promise<WorkflowRun | null> {
    const hot = this.lite && (await this.lite.now());
    if (hot) {
      const [raw] = await hot.path.all(hot.sql.SELECT_RUN, [runId]);
      return raw ? fromRunEntity(hot.runs.decode<WorkflowRunEntity>(raw)) : null;
    }
    const em = this.fork();
    const entity = await em.findOne(WorkflowRunEntity, { id: runId });
    return entity ? fromRunEntity(entity) : null;
  }

  async getRuns(runIds: string[]): Promise<WorkflowRun[]> {
    if (runIds.length === 0) return [];
    const rows = await this.fork().find(WorkflowRunEntity, { id: { $in: [...new Set(runIds)] } });
    return rows.map(fromRunEntity);
  }

  /** Ids only: which of `runIds` are finished. */
  async listFinishedRunIds(runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const rows = await this.fork().find(
      WorkflowRunEntity,
      { id: { $in: [...new Set(runIds)] }, status: { $in: [...TERMINAL_RUN_STATUSES] } },
      { fields: ['id'] },
    );
    return rows.map((r) => r.id);
  }

  /** The distinct groups the unfinished runs' pending dispatched steps wait on. */
  async listPendingStepGroups(statuses: RunStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const em = this.fork();
    const runs = await em.find(
      WorkflowRunEntity,
      { status: { $in: statuses } },
      { fields: ['id'], disableIdentityMap: true },
    );
    const groups = new Set<string>();
    for (let at = 0; at < runs.length; at += STEP_GROUP_RUNS) {
      const runIds = runs.slice(at, at + STEP_GROUP_RUNS).map((r) => r.id);
      const rows = await em.find(
        StepCheckpointEntity,
        { runId: { $in: runIds }, kind: 'remote', status: 'pending' },
        { fields: ['workerGroup'], disableIdentityMap: true },
      );
      for (const row of rows) if (row.workerGroup) groups.add(row.workerGroup);
    }
    return [...groups];
  }

  async deleteRun(runId: string): Promise<void> {
    const em = this.fork();
    // Children first, then the run row — checkpoints, signal waiters, and the normalized
    // attribute side-table, so nothing dangles after the run is gone.
    await em.nativeDelete(StepCheckpointEntity, { runId });
    await em.nativeDelete(SignalWaiterEntity, { runId });
    await em.nativeDelete(RunAttributeEntity, { runId });
    await em.nativeDelete(WorkflowRunEntity, { id: runId });
  }

  async deleteRuns(runIds: string[]): Promise<void> {
    if (runIds.length === 0) return;
    const runId = { $in: runIds };
    // Same cascade as deleteRun, one `IN (...)` per table, in one transaction.
    await this.fork().transactional(async (tem) => {
      await tem.nativeDelete(StepCheckpointEntity, { runId });
      await tem.nativeDelete(SignalWaiterEntity, { runId });
      await tem.nativeDelete(RunAttributeEntity, { runId });
      await tem.nativeDelete(WorkflowRunEntity, { id: runId });
    });
  }

  async pruneTerminalRuns(policy: RetentionPolicy, nowMs: number, limit: number): Promise<number> {
    // Only terminal statuses are ever eligible — a policy naming a live status would race the engine.
    const statuses = policy.statuses.filter((s) => TERMINAL_RUN_STATUSES.includes(s));
    if (statuses.length === 0 || limit <= 0) return 0;
    if (policy.maxAge == null && policy.maxCount == null) return 0;
    const em = this.fork();
    const meta = em.getMetadata().get(WorkflowRunEntity);
    const idCol = meta.properties.id?.fieldNames?.[0] ?? 'id';
    // A scoped policy only ever sees (and, for maxCount, counts) the runs its scope matches — the same
    // predicates (tag LIKE, attribute EXISTS) listRuns applies, via the shared query builder.
    const query = { ...(policy.scope ?? {}), statuses, excludeWorkflows: RETENTION_EXCLUDED };
    const tagsCol = meta.properties.tags?.fieldNames?.[0] ?? 'tags';
    const scoped = (extra?: Record<string, unknown>) =>
      this.runQueryBuilder(em, query, { ...this.runWhere(query), ...(extra ?? {}) }).select([
        `r.${idCol}`,
        `r.${tagsCol}`,
      ]);
    // Collect ids that violate EITHER bound (most-restrictive keep): too old, or past the count cap.
    const ids = new Set<string>();

    if (policy.maxAge != null) {
      const cutoff = new Date(nowMs - parseDuration(policy.maxAge));
      const rows = await scoped({ updatedAt: { $lt: cutoff } })
        .orderBy({ 'r.updatedAt': 'asc' }) // oldest first
        .limit(limit)
        .execute<Array<Record<string, unknown>>>();
      // A run whose lifecycle event is still owed is kept until it is published.
      for (const r of rows) {
        if (!retentionKeeps(r[tagsCol] ?? r.tags)) ids.add(String(r[idCol] ?? r.id));
      }
    }

    if (policy.maxCount != null && ids.size < limit) {
      // Everything beyond the newest `maxCount` rows in the scoped status set — skip the kept window.
      const rows = await scoped()
        .orderBy({ 'r.updatedAt': 'desc', 'r.id': 'desc' })
        .limit(limit)
        .offset(policy.maxCount)
        .execute<Array<Record<string, unknown>>>();
      for (const r of rows) {
        if (ids.size >= limit) break;
        if (!retentionKeeps(r[tagsCol] ?? r.tags)) ids.add(String(r[idCol] ?? r.id));
      }
    }

    const idList = [...ids].slice(0, limit);
    // Cascade children then runs (mirrors deleteRun) in one transaction so a pruned run never dangles.
    await this.deleteRuns(idList);
    return idList.length;
  }

  async getCheckpoint(runId: string, seq: number): Promise<StepCheckpoint | null> {
    const em = this.fork();
    const entity = await em.findOne(StepCheckpointEntity, { runId, seq });
    return entity ? fromCheckpointEntity(entity) : null;
  }

  async getCheckpoints(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    if (seqs.length === 0) return [];
    const em = this.fork();
    const unique = [...new Set(seqs)];
    const rows: StepCheckpointEntity[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      const seq = { $in: unique.slice(at, at + 500) };
      rows.push(...(await selectCheckpointRows(em, { runId, seq })));
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointEntity);
  }

  async getCheckpointsForSettle(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    if (seqs.length === 0) return [];
    const em = this.fork();
    const fields = checkpointFieldsWithoutInput(em);
    const unique = [...new Set(seqs)];
    const rows: StepCheckpointEntity[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      const seq = { $in: unique.slice(at, at + 500) };
      rows.push(...(await selectCheckpointRows(em, { runId, seq }, fields)));
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointEntity);
  }

  async saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    const hot = this.lite && (await this.lite.now());
    if (hot) {
      await hot.path.run(
        hot.sql.UPSERT_CHECKPOINT,
        hot.cps.encodeRow(toCheckpointEntity(checkpoint) as unknown as Record<string, unknown>),
      );
      return;
    }
    const em = this.fork();
    await em.upsert(StepCheckpointEntity, toCheckpointEntity(checkpoint));
    await em.flush();
  }

  async saveCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    if (checkpoints.length === 0) return;
    await this.fork().transactional((em) =>
      upsertCheckpointRows(em, checkpoints.map(toCheckpointRow)),
    );
  }

  async saveCheckpointIfPending(checkpoint: StepCheckpoint): Promise<boolean> {
    const { runId: _runId, seq: _seq, ...data } = toCheckpointEntity(checkpoint);
    const affected = await this.fork().nativeUpdate(
      StepCheckpointEntity,
      { runId: checkpoint.runId, seq: checkpoint.seq, status: 'pending' },
      { ...data, wakeAt: checkpoint.wakeAt != null ? new Date(checkpoint.wakeAt) : null },
    );
    return affected > 0;
  }

  async saveCheckpointsIfPending(checkpoints: StepCheckpoint[]): Promise<boolean[]> {
    if (checkpoints.length === 0) return [];
    // In one transaction: lock the batch's rows that are still `pending`, decide each entry in order
    // against them (an entry that settles a row makes a later entry for it lose), then write each
    // row's last winning entry in one upsert per chunk. One commit and a few statements for the
    // batch instead of one UPDATE per entry; a rejection writes nothing.
    return this.fork().transactional(async (em) => {
      const pending = await lockPendingCheckpoints(em, checkpoints, ['runId', 'seq']);
      const wrote: boolean[] = [];
      const writes = new Map<string, StepCheckpoint>();
      for (const checkpoint of checkpoints) {
        const k = checkpointKey(checkpoint.runId, checkpoint.seq);
        if (!pending.has(k)) {
          wrote.push(false);
          continue;
        }
        wrote.push(true);
        writes.set(k, checkpoint);
        if (checkpoint.status !== 'pending') pending.delete(k);
      }
      // A write without a deadline clears the one the pending row held.
      await upsertCheckpointRows(em, [...writes.values()].map(toCheckpointRow));
      return wrote;
    });
  }

  async settleCheckpointsIfPending(settlements: StepSettlement[]): Promise<boolean[]> {
    if (settlements.length === 0) return [];
    if (settlements.length === 1) {
      // One result (a dispatched step's, the common case): one conditional UPDATE is the
      // compare-and-set, its changed-row count the answer. No transaction, no locking read.
      const s = settlements[0] as StepSettlement;
      const changed = await this.fork().nativeUpdate(
        StepCheckpointEntity,
        { runId: s.runId, seq: s.seq, status: 'pending' },
        {
          status: s.status,
          output: s.output ?? null,
          error: s.error ?? null,
          events: s.events ?? null,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
          // A settled step has no dispatch lease left.
          wakeAt: null,
        } as never,
      );
      return [changed === 1];
    }
    // Decided like saveCheckpointsIfPending, against the locked `pending` rows. A settlement never
    // leaves its row `pending`, so a row is won by its first entry only. The upsert's insert never
    // happens (the rows exist and are locked): it carries the row's required columns and no `input`,
    // and its conflict branch writes only what a result changes.
    return this.fork().transactional(async (em) => {
      const pending = await lockPendingCheckpoints(em, settlements, [
        'runId',
        'seq',
        'name',
        'kind',
        'stepId',
        'attempts',
      ]);
      const wrote: boolean[] = [];
      const rows: Record<string, unknown>[] = [];
      for (const s of settlements) {
        const k = checkpointKey(s.runId, s.seq);
        const row = pending.get(k);
        wrote.push(row !== undefined);
        if (!row) continue;
        pending.delete(k);
        rows.push({
          runId: row.runId,
          seq: row.seq,
          name: row.name,
          kind: row.kind,
          stepId: row.stepId,
          attempts: row.attempts,
          status: s.status,
          output: s.output ?? null,
          error: s.error ?? null,
          events: s.events ?? null,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
          wakeAt: null,
        });
      }
      for (let at = 0; at < rows.length; at += 500) {
        await (em as SqlEm)
          .createQueryBuilder<StepCheckpointEntity>(StepCheckpointEntity)
          .insert(rows.slice(at, at + 500))
          .onConflict(['runId', 'seq'])
          .merge([...SETTLED_FIELDS])
          .execute();
      }
      return wrote;
    });
  }

  async transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.fork().transactional(async (em) =>
      work({
        raw: em,
        saveCheckpoint: async (cp) => {
          await em.upsert(StepCheckpointEntity, toCheckpointEntity(cp));
        },
      }),
    );
  }

  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    const em = this.fork();
    const rows = await em.find(WorkflowRunEntity, {
      status: { $in: ['running', 'cancelling'] },
      ...(namespace !== undefined ? { namespace } : {}),
    });
    return rows.map(fromRunEntity);
  }

  async listOrphanedRuns(
    nowMs: number,
    limit: number,
    namespace?: string,
    ownedBy?: OwnedLeaseReclaim,
  ): Promise<WorkflowRun[]> {
    if (limit <= 0) return [];
    const em = this.fork();
    const rows = await em.find(
      WorkflowRunEntity,
      {
        status: { $in: ['running', 'cancelling'] },
        $or: [
          { lockedUntil: null },
          { lockedUntil: { $lte: new Date(nowMs) } },
          // A live lease left by a previous process with the caller's own instance id.
          ...(ownedBy
            ? [{ lockedBy: ownedBy.owner, lockedUntil: { $lt: new Date(ownedBy.lockedBefore) } }]
            : []),
        ],
        ...(namespace !== undefined ? { namespace } : {}),
      },
      { orderBy: { createdAt: 'ASC' }, limit: limit },
    );
    return rows.map(fromRunEntity);
  }

  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    const em = this.fork();
    const rows = await em.find(
      WorkflowRunEntity,
      { status: 'pending', ...(namespace !== undefined ? { namespace } : {}) },
      { orderBy: { createdAt: 'asc' }, limit }, // FIFO dispatch
    );
    return rows.map(fromRunEntity);
  }

  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    const em = this.fork();
    const rows = await em.find(
      WorkflowRunEntity,
      {
        status: 'suspended',
        wakeAt: { $ne: null, $lte: new Date(nowMs) },
        ...(namespace !== undefined ? { namespace } : {}),
      },
      { orderBy: { wakeAt: 'asc' }, ...(limit !== undefined ? { limit } : {}) },
    );
    return rows.map(fromRunEntity);
  }

  async tryLockRun(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    const hot = this.lite && (await this.lite.now());
    if (hot) {
      const at = (ms: number) => hot.runs.encode('lockedUntil', new Date(ms));
      return (
        (await hot.path.run(hot.sql.LOCK_RUN, [owner, at(leaseUntilMs), runId, at(nowMs)])) === 1
      );
    }
    const em = this.fork();
    const affected = await em.nativeUpdate(
      WorkflowRunEntity,
      { id: runId, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date(nowMs) } }] },
      { lockedBy: owner, lockedUntil: new Date(leaseUntilMs) },
    );
    return affected === 1;
  }

  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    const em = this.fork();
    await em.nativeUpdate(
      WorkflowRunEntity,
      owner === undefined ? { id: runId } : { id: runId, lockedBy: owner },
      { lockedBy: null, lockedUntil: null },
    );
  }

  async renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    const em = this.fork();
    const affected = await em.nativeUpdate(
      WorkflowRunEntity,
      { id: runId, lockedBy: owner },
      { lockedUntil: new Date(leaseUntilMs) },
    );
    return affected === 1;
  }

  /** The `where` every run query shares — {@link listRuns} pages it, {@link runFacets} groups it.
   *  Only the predicates MikroORM can express declaratively; `tag`/`attributes` need raw SQL and are
   *  applied by the QueryBuilder path in both callers. */
  private runWhere(query: RunQuery): Record<string, unknown> {
    const where: Record<string, unknown> = {};
    // The single and the plural form of an axis are ANDed when both are set (the single narrows the
    // set), and an empty plural matches nothing — same contract as `status`/`statuses` below. They go
    // through `and()` rather than onto `where` directly because a key can only hold one condition.
    const and: Record<string, unknown>[] = [];
    if (query.workflow) where.workflow = query.workflow;
    if (query.workflows) and.push({ workflow: { $in: query.workflows } });
    if (query.excludeWorkflows?.length) and.push({ workflow: { $nin: query.excludeWorkflows } });
    if (query.updatedAfter !== undefined) {
      and.push({ updatedAt: { $gte: new Date(query.updatedAfter) } });
    }
    if (query.createdBefore !== undefined) {
      and.push({ createdAt: { $lte: new Date(query.createdBefore) } });
    }
    if (query.wakeBefore !== undefined) {
      and.push({ wakeAt: { $lte: new Date(query.wakeBefore) } });
    }
    if (query.namespace !== undefined) where.namespace = query.namespace;
    if (query.namespaces) and.push({ namespace: { $in: query.namespaces } });
    // Plain equality on the origin column, exactly like `namespace` above. A run whose origin is NULL
    // (created before the column existed, or registered through a path the derivation could not
    // classify) matches NO origin value — it is never folded into some bucket to make the facet look
    // complete. Passing `null` asks for exactly that bucket (`origin IS NULL`), which is how a
    // paginated console offers an "unknown" chip without holding every run in the browser.
    if (query.origin !== undefined) where.origin = query.origin;
    // A set of origins may include `null` (the unattributed bucket). SQL `IN` cannot carry it —
    // `IN (NULL)` is never true — so the absent bucket becomes its own ORed `IS NULL` branch and the
    // named values stay in the `IN`. An empty set produces an empty `$or`, which matches nothing.
    if (query.origins) {
      const named = query.origins.filter((o): o is string => o !== null);
      const branches: Record<string, unknown>[] = [];
      if (named.length) branches.push({ origin: { $in: named } });
      if (query.origins.some((o) => o === null)) branches.push({ origin: null });
      and.push(branches.length ? { $or: branches } : { origin: { $in: [] } });
    }
    // The customer (tenancy matching rule): `null` = runs with no tenant.
    and.push(...tenantWhere(query));
    // `status IN (...)`; an empty set matches nothing (mirrors the in-memory store). When both the
    // single `status` and `statuses` are set, AND them so the narrower set wins.
    if (query.status && query.statuses) {
      and.push({ status: query.status }, { status: { $in: query.statuses } });
    } else if (query.status) {
      where.status = query.status;
    } else if (query.statuses) {
      where.status = { $in: query.statuses };
    }
    if (and.length) where.$and = and;
    return where;
  }

  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    const em = this.fork();
    const where = this.runWhere(query);
    const orderBy = { createdAt: 'desc' as const }; // newest first — recent runs on top in the dashboard
    // `tags`/attributes need raw SQL pushed through the QueryBuilder:
    //  - tag: `tags` is a JSON column (native json/jsonb on PG/MySQL), and MikroORM JSON-serializes a
    //    `{ $like }` operand (wrapping/escaping the LIKE pattern) so a plain where corrupts it to no
    //    matches. A raw LIKE on the column-as-text matches the quoted token so `etl` doesn't match
    //    `etl-foo`. Postgres `jsonb` rejects `LIKE` directly, so cast to text per dialect.
    //  - attributes: each filter becomes a raw EXISTS against the normalized side-table, so the DB
    //    filters AND paginates — no full scan + in-process filter (ANDed: one EXISTS per filter).
    // Use a QueryBuilder with a fixed root alias `r` so the raw correlations are stable across drivers.
    //
    // Sort and page over the ids alone, then load those rows. MySQL's filesort carries every selected
    // column (JSON included) in `sort_buffer_size`, so ordering whole rows fails the entire page with
    // "Out of sort memory" as soon as one run's input/output/error outgrows that buffer.
    const idCol = em.getMetadata().get(WorkflowRunEntity).properties.id?.fieldNames?.[0] ?? 'id';
    const qb = this.runQueryBuilder(em, query, where)
      .select([`r.${idCol}`])
      .orderBy(orderBy);
    if (query.limit != null) qb.limit(query.limit);
    if (query.offset != null) qb.offset(query.offset);
    const ids = (await qb.execute<{ id: string }[]>('all', true)).map((row) => row.id);
    const byId = new Map<string, WorkflowRunEntity>();
    for (let at = 0; at < ids.length; at += LIST_RUNS_LOAD_CHUNK) {
      const chunk = ids.slice(at, at + LIST_RUNS_LOAD_CHUNK);
      for (const row of await em.find(WorkflowRunEntity, { id: { $in: chunk } })) {
        byId.set(row.id, row);
      }
    }
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [fromRunEntity(row)] : [];
    });
  }

  /** A QueryBuilder over `durable_workflow_runs` (root alias `r`) carrying `where` plus the two
   *  predicates only raw SQL can express — the `tag` JSON LIKE and one EXISTS per attribute filter.
   *  Shared so a facet count and the page it labels are taken over the SAME set. */
  private runQueryBuilder(
    em: EntityManager,
    query: RunQuery,
    where: Record<string, unknown>,
  ): DurableQueryBuilder<WorkflowRunEntity> {
    // MikroORM global filters do not auto-apply to createQueryBuilder, so enforce the scope here
    // explicitly. Mirrors the filter cond's semantics: undefined = no restriction (operator view).
    if (this.scopeNamespace !== undefined) where.namespace = this.scopeNamespace;
    const quote = this.idQuote(em);
    const cols = this.attributeColumns(em);
    const qb = (em as SqlEm)
      .createQueryBuilder<WorkflowRunEntity>(WorkflowRunEntity, 'r')
      .where(where);
    if (query.tag) qb.andWhere(this.tagLikeSql(em, query.tag, quote));
    // ANY of the tags: one LIKE per tag, ORed. An empty set matches nothing, which has to be said
    // explicitly — skipping the clause would WIDEN the query to every run.
    if (query.tags) {
      const branches = query.tags.map((t) => this.tagLikeSql(em, t, quote));
      qb.andWhere(branches.length ? `(${branches.join(' OR ')})` : '1 = 0');
    }
    for (const f of query.attributes ?? []) {
      qb.andWhere(this.attributeExistsSql(f, quote, 'r', cols));
    }
    return qb;
  }

  /** `tags LIKE '%"etl"%'` — the quoted token, so `etl` doesn't match `etl-foo`. See the note in
   *  {@link listRuns} for why this is raw SQL rather than a MikroORM condition. */
  private tagLikeSql(em: EntityManager, tag: string, quote: (id: string) => string): string {
    const pattern = `%"${tag.replace(/'/g, "''")}"%`;
    const colExpr = this.jsonAsText(em, `${quote('r')}.${quote(this.tagsColumn(em))}`);
    return `${colExpr} LIKE '${pattern}'`;
  }

  async countRuns(query: Omit<RunQuery, 'limit' | 'offset'>): Promise<number> {
    const em = this.fork();
    const rows = await this.runQueryBuilder(em, query, this.runWhere(query))
      .select([])
      .addSelect(raw('count(*) as count'))
      .execute<{ count: number | string }[]>();
    // MySQL returns `count(*)` as a string on some drivers.
    return Number(rows[0]?.count ?? 0);
  }

  /** `GROUP BY status, origin` over the same predicates {@link listRuns} pages — one aggregate, so a
   *  console can show whole-set counts next to a bounded page instead of downloading every run to
   *  count them in the browser. */
  async runFacets(query: RunFacetQuery): Promise<RunFacetRow[]> {
    const em = this.fork();
    const meta = em.getMetadata().get(WorkflowRunEntity);
    const statusCol = meta.properties.status?.fieldNames?.[0] ?? 'status';
    const originCol = meta.properties.origin?.fieldNames?.[0] ?? 'origin';
    const rows = await this.runQueryBuilder(em, query, this.runWhere(query))
      .select([`r.${statusCol}`, `r.${originCol}`])
      .addSelect(raw('count(*) as count'))
      .groupBy([`r.${statusCol}`, `r.${originCol}`])
      .execute<{ status: RunStatus; origin: string | null; count: number | string }[]>();
    // MySQL returns `count(*)` as a string on some drivers; normalise before merging.
    return mergeRunFacetRows(rows.map((r) => ({ ...r, count: Number(r.count) })));
  }

  /**
   * Distinct values of one filter axis over the same predicates {@link listRuns} pages, with counts —
   * what a console's value pickers list.
   *
   * All three axis families are answered by ONE grouped query against the filtered run set, so the
   * counts are exact over that whole set (not a sample), the ordering is stable, and a picker can
   * page and search server-side. That last part is what makes a picker usable on the axis that needs
   * it most: tag cardinality grows with the data, so the values an operator is looking for are
   * routinely outside any top slice, and a search that only filtered the fetched page could never
   * find them.
   *
   * The predicates come from {@link runQueryBuilder} as a subquery rather than being rewritten here,
   * so a picker and the list it filters can never disagree about which runs they are talking about.
   */
  async runValueFacets(
    axis: RunValueAxis,
    query: RunFacetQuery,
    opts?: RunValueFacetOptions,
  ): Promise<RunValueFacetRow[]> {
    const em = this.fork();
    const quote = this.idQuote(em);
    const limit = Math.max(0, opts?.limit ?? RUN_VALUE_FACET_LIMIT);
    const offset = Math.max(0, opts?.offset ?? 0);
    if (limit === 0) return [];

    const runs = this.runSubquery(em, query, axis);
    const { source, valueExpr } = this.valueSource(em, axis, runs, quote);
    const conditions = [this.searchCondition(valueExpr, opts?.search)].filter(
      (part): part is string => part !== undefined,
    );
    const where = conditions.length ? ` where ${conditions.join(' and ')}` : '';
    // Engine-minted per-key tags rank after everything else — see ENGINE_MINTED_TAG_PREFIXES for
    // what they otherwise do to a picker. Expressed in SQL because the ordering is what makes the
    // result pageable, so it cannot be re-applied after the page is cut.
    const engineLast =
      axis.field === 'tag'
        ? `case when ${valueExpr} like '${ENGINE_MINTED_TAG_PREFIXES[0]}%' then 1 else 0 end, `
        : '';
    const sql =
      `select ${valueExpr} as value, count(*) as count from ${source}${where} ` +
      `group by ${valueExpr} ` +
      `order by ${engineLast}count(*) desc, ${valueExpr} asc ` +
      `limit ${limit} offset ${offset}`;

    const rows = (await em.getConnection().execute(sql)) as unknown as {
      value: unknown;
      count: number | string;
    }[];
    return rows.map((row) => ({
      // Blank and absent are the same thing to an operator on the origin axis — see facetOrigin.
      value:
        axis.field === 'origin' ? facetOrigin(row.value as string | null) : this.text(row.value),
      count: Number(row.count),
    }));
  }

  /** The filtered run set as a derived table, carrying only the columns the axis needs. One source
   *  of truth with `listRuns`: the same builder, the same predicates. */
  private runSubquery(em: EntityManager, query: RunFacetQuery, axis: RunValueAxis): string {
    const meta = em.getMetadata().get(WorkflowRunEntity);
    const idCol = meta.properties.id?.fieldNames?.[0] ?? 'id';
    const columns =
      axis.field === 'tag'
        ? [`r.${idCol}`, `r.${this.tagsColumn(em)}`]
        : axisIsRunColumn(axis)
          ? [`r.${meta.properties[axis.field]?.fieldNames?.[0] ?? axis.field}`]
          : [`r.${idCol}`];
    return this.runQueryBuilder(em, query, this.runWhere(query))
      .select(columns)
      .getFormattedQuery();
  }

  /** Where the values of an axis come from, and how to name one — a column of the filtered runs, an
   *  element of their tags array, or a row of the attribute side table. */
  private valueSource(
    em: EntityManager,
    axis: RunValueAxis,
    runs: string,
    quote: (id: string) => string,
  ): { source: string; valueExpr: string } {
    const meta = em.getMetadata().get(WorkflowRunEntity);
    if (axisIsRunColumn(axis)) {
      const col = meta.properties[axis.field]?.fieldNames?.[0] ?? axis.field;
      return { source: `(${runs}) as ${quote('r')}`, valueExpr: `${quote('r')}.${quote(col)}` };
    }
    if (axis.field === 'tag') {
      return {
        source: `(${runs}) as ${quote('r')} ${this.jsonArrayJoin(em, `${quote('r')}.${quote(this.tagsColumn(em))}`, quote)}`,
        valueExpr: `${quote('t')}.${quote('value')}`,
      };
    }
    const cols = this.attributeColumns(em);
    const idCol = meta.properties.id?.fieldNames?.[0] ?? 'id';
    const a = quote('a');
    const join =
      `${tableRef(quote, cols.table, cols.schema)} as ${a} join (${runs}) as ${quote('r')} ` +
      `on ${a}.${quote(cols.runId)} = ${quote('r')}.${quote(idCol)}`;
    if (axis.field === 'attributeKey') {
      return { source: join, valueExpr: `${a}.${quote(cols.key)}` };
    }
    // One key's values: exactly one typed column is set per row (see normalizeAttributeRows), so
    // coalesce them into the one string a picker offers.
    const key = (axis as { field: 'attributeValue'; key: string }).key.replace(/'/g, "''");
    return {
      source: `${join} and ${a}.${quote(cols.key)} = '${key}'`,
      valueExpr: `coalesce(${a}.${quote(cols.strValue)}, cast(${a}.${quote(cols.numValue)} as char))`,
    };
  }

  /**
   * The dialect's way of turning a JSON array column into one row per element — the only portable
   * thing about it being that all three have one. Without it a tag picker cannot be grouped in the
   * database at all, and falls back to deduping a bounded page of runs in memory: counts that
   * describe a sample, and an order that cannot be paged.
   */
  private jsonArrayJoin(em: EntityManager, colRef: string, quote: (id: string) => string): string {
    const platform = String(em.getPlatform().constructor.name).toLowerCase();
    const t = quote('t');
    if (platform.includes('postgre')) {
      return `cross join lateral jsonb_array_elements_text(${colRef}::jsonb) as ${t}(${quote('value')})`;
    }
    if (platform.includes('mysql') || platform.includes('mariadb')) {
      // `cast(… as json)` is not decoration: JSON_TABLE refuses anything it is not already given as
      // JSON ("Incorrect arguments to JSON_TABLE"), and this column is text on a schema created
      // before the JSON type — the cast makes both shapes work.
      return `join json_table(cast(${colRef} as json), '$[*]' columns (${quote('value')} varchar(512) path '$')) as ${t}`;
    }
    return `join json_each(${colRef}) as ${t}`;
  }

  /** `lower(value) like '%needle%'` — the picker's search box, applied BEFORE the page is cut so a
   *  match outside the top slice is still reachable. */
  private searchCondition(valueExpr: string, search?: string): string | undefined {
    const needle = search?.trim().toLowerCase();
    if (!needle) return undefined;
    const escaped = needle.replace(/'/g, "''").replace(/[%_]/g, (c) => `\\${c}`);
    return `lower(${valueExpr}) like '%${escaped}%'`;
  }

  /** A grouped value as the string a picker shows. Drivers return a JSON element or a numeric
   *  attribute as something other than a string; `null` stays null (the absent bucket). */
  private text(value: unknown): string | null {
    return value === null || value === undefined ? null : String(value);
  }

  /** One attribute predicate as a raw EXISTS subquery on the side-table, correlated to the outer run
   *  alias. `<>` (ne) also excludes runs where the attribute is absent (missing-key-never-matches):
   *  EXISTS already requires a present row, so EXISTS(... <> ...) is exactly ne-with-present. Numeric
   *  operands compare the num column, everything else the str column. `in` contributes one comparison
   *  per member, ORed inside the single EXISTS — one subquery either way, and an `in` over no values
   *  yields no comparison and so matches nothing. Identifiers are quoted per driver and operands are
   *  inlined as literals (string operands are escaped by doubling quotes). */
  private attributeExistsSql(
    f: AttributeFilter,
    quote: (id: string) => string,
    alias: string,
    cols: AttributeColumns,
  ): string {
    const comparisons = attributePredicateOperands(f).map(({ column, comparator, operand }) => {
      const col = column === 'numValue' ? cols.numValue : cols.strValue;
      const literal =
        typeof operand === 'number' ? String(operand) : `'${String(operand).replace(/'/g, "''")}'`;
      return `${quote('a')}.${quote(col)} ${comparator} ${literal}`;
    });
    if (comparisons.length === 0) return '1 = 0';
    const a = tableRef(quote, cols.table, cols.schema);
    const sub = quote('a');
    const outerId = `${quote(alias)}.${quote(cols.runPk)}`; // run PK column on the outer alias
    const match = comparisons.length === 1 ? comparisons[0] : `(${comparisons.join(' OR ')})`;
    return `EXISTS (SELECT 1 FROM ${a} ${sub} WHERE ${sub}.${quote(cols.runId)} = ${outerId} AND ${sub}.${quote(cols.key)} = '${f.key.replace(/'/g, "''")}' AND ${match})`;
  }

  /** Resolve the side-table's actual column names from MikroORM metadata, so the raw EXISTS matches
   *  the active naming strategy (underscore vs camelCase) rather than guessing. The run PK column is
   *  reused for BOTH the outer correlation and the side-table FK (they share the same fieldName). */
  private attributeColumns(em: EntityManager): AttributeColumns {
    const meta = em.getMetadata().get(RunAttributeEntity);
    const field = (prop: string) =>
      meta.props.find((p) => p.name === prop)?.fieldNames?.[0] ?? prop;
    const runMeta = em.getMetadata().get(WorkflowRunEntity);
    const runPk = runMeta.properties.id?.fieldNames?.[0] ?? 'id';
    return {
      table: meta.tableName,
      schema: metaSchema(meta),
      runId: field('runId'),
      runPk,
      key: field('key'),
      strValue: field('strValue'),
      numValue: field('numValue'),
    };
  }

  /** Resolve the `tags` column name from metadata (per the active naming strategy), for the raw LIKE. */
  private tagsColumn(em: EntityManager): string {
    const runMeta = em.getMetadata().get(WorkflowRunEntity);
    return runMeta.properties.tags?.fieldNames?.[0] ?? 'tags';
  }

  /** Wrap a JSON column reference so it can be `LIKE`d as text. Postgres `jsonb`/`json` rejects `LIKE`
   *  directly (`operator does not exist: jsonb ~~ unknown`) — cast to `text`; MySQL JSON needs an
   *  explicit `CHAR` cast; SQLite stores JSON as text already, so no cast. */
  private jsonAsText(em: EntityManager, colRef: string): string {
    const platform = String(em.getPlatform().constructor.name).toLowerCase();
    if (platform.includes('postgre')) return `${colRef}::text`;
    if (platform.includes('mysql') || platform.includes('mariadb'))
      return `CAST(${colRef} AS CHAR)`;
    return colRef;
  }

  /** Quote an identifier per the active SQL driver (MySQL/MariaDB backtick, others double-quote). */
  private idQuote(em: EntityManager): (id: string) => string {
    const platform = String(em.getPlatform().constructor.name).toLowerCase();
    const isMysql = platform.includes('mysql') || platform.includes('mariadb');
    const ch = isMysql ? '`' : '"';
    return (id: string) => `${ch}${id}${ch}`;
  }

  // ---- persisted schedules ----------------------------------------------------------------------

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    const em = this.fork();
    await em.upsert(ScheduleEntity, toScheduleEntity(record));
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const entity = await this.fork().findOne(ScheduleEntity, { id });
    return entity ? fromScheduleEntity(entity) : null;
  }

  /** One conditional `nativeUpdate`: the compare-and-set on `next_fire_at` (an exact bigint) is a
   *  single statement. */
  async updateSchedule(
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ): Promise<boolean> {
    const data: Record<string, unknown> = {};
    if (patch.namespace !== undefined) data.namespace = patch.namespace || 'default';
    if (patch.workflow !== undefined) data.workflow = patch.workflow;
    if (patch.paused !== undefined) data.paused = patch.paused;
    if ('nextFireAt' in patch) data.nextFireAt = patch.nextFireAt ?? null;
    if ('tags' in patch) data.tags = patch.tags ?? null;
    if (patch.spec !== undefined) data.spec = patch.spec;
    if (patch.state !== undefined) data.state = patch.state;
    if ('tenantId' in patch) data.tenantId = patch.tenantId ?? null;
    if ('tenantKind' in patch) data.tenantKind = patch.tenantKind ?? null;
    if (patch.updatedAt !== undefined) data.updatedAt = patch.updatedAt;
    if (!Object.keys(data).length) return (await this.getSchedule(id)) !== null;
    const where: Record<string, unknown> = { id };
    if (expectedNextFireAt !== undefined) where.nextFireAt = expectedNextFireAt;
    const affected = await this.fork().nativeUpdate(ScheduleEntity, where, data);
    return affected > 0;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    return (await this.fork().nativeDelete(ScheduleEntity, { id })) > 0;
  }

  async listSchedules(query: ScheduleQuery): Promise<ScheduleRecord[]> {
    const em = this.fork();
    const where: Record<string, unknown> = {};
    if (query.namespace !== undefined) where.namespace = query.namespace;
    if (query.workflow !== undefined) where.workflow = query.workflow;
    if (query.paused !== undefined) where.paused = query.paused;
    const scheduleAnd: Record<string, unknown>[] = tenantWhere(query);
    if (query.dueBy !== undefined) {
      scheduleAnd.push({ paused: false }, { nextFireAt: { $lte: query.dueBy } });
    }
    if (scheduleAnd.length) where.$and = scheduleAnd;
    const quote = this.idQuote(em);
    const meta = em.getMetadata().get(ScheduleEntity);
    const tagsCol = meta.properties.tags?.fieldNames?.[0] ?? 'tags';
    const qb = (em as SqlEm).createQueryBuilder<ScheduleEntity>(ScheduleEntity, 'r').where(where);
    if (query.tag !== undefined) {
      const pattern = `%"${query.tag.replace(/'/g, "''")}"%`;
      qb.andWhere(`${this.jsonAsText(em, `${quote('r')}.${quote(tagsCol)}`)} LIKE '${pattern}'`);
    }
    // Soonest-due first, never-firing (NULL) last, id as the stable tie-break.
    qb.orderBy({ 'r.nextFireAt': 'asc nulls last', 'r.id': 'asc' });
    if (query.limit != null) qb.limit(query.limit);
    if (query.offset != null) qb.offset(query.offset);
    return (await qb.getResultList()).map(fromScheduleEntity);
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const rows = await selectCheckpointRows(this.fork(), { runId });
    return rows.map(fromCheckpointEntity);
  }

  async listCheckpointsForReplay(runId: string): Promise<StepCheckpoint[]> {
    let forked: EntityManager | undefined;
    const fork = () => {
      forked ??= this.fork();
      return forked;
    };
    const hot = this.lite && (await this.lite.now());
    const rows = hot
      ? (await hot.path.all(hot.sql.SELECT_REPLAY, [runId])).map((raw) =>
          hot.cpsNoInput.decode<StepCheckpointEntity>(raw),
        )
      : await selectCheckpointRows(fork(), { runId }, checkpointFieldsWithoutInput(fork()));
    // An open or failed step keeps its input; read by seq, so a row settled since is still filled.
    const open = rows.filter((row) => row.status !== 'completed').map((row) => row.seq);
    if (open.length > 0) {
      const inputs = new Map<number, unknown>();
      for (let at = 0; at < open.length; at += 500) {
        const found = await selectCheckpointRows(
          fork(),
          { runId, seq: { $in: open.slice(at, at + 500) } },
          ['seq', 'input'],
        );
        for (const row of found) inputs.set(row.seq, row.input);
      }
      for (const row of rows) if (inputs.has(row.seq)) row.input = inputs.get(row.seq);
    }
    return rows.map(fromCheckpointEntity);
  }

  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    const em = this.fork();
    const entity = await em.findOne(
      StepCheckpointEntity,
      { runId, name },
      { orderBy: { seq: 'desc' } },
    );
    return entity ? fromCheckpointEntity(entity) : undefined;
  }

  async hasCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<boolean> {
    if (statuses.length === 0) return false;
    const row = await this.fork().findOne(
      StepCheckpointEntity,
      { runId, seq: { $gte: fromSeq, $lte: toSeq }, status: { $in: statuses } },
      { fields: ['seq'], orderBy: { seq: 'desc' } },
    );
    return row !== null;
  }

  async countCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<number> {
    if (statuses.length === 0) return 0;
    return this.fork().count(StepCheckpointEntity, {
      runId,
      seq: { $gte: fromSeq, $lte: toSeq },
      status: { $in: statuses },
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
    const em = this.fork();
    const rows = await em.find(
      StepCheckpointEntity,
      {
        runId: { $in: [...new Set(runIds)] },
        $or: prefixes.map((p) => ({ name: { $like: `${p}%` } })),
      },
      { orderBy: { seq: 'asc' } },
    );
    // `LIKE` reads `_` and `%` in the prefix as wildcards, so it can match more than the prefix: keep
    // only the exact matches.
    return rows.filter((r) => prefixes.some((p) => r.name.startsWith(p))).map(fromCheckpointEntity);
  }

  /** One `GROUP BY parallel_group, status, <name kind>` over the run's checkpoints — the buckets a
   *  run detail summarizes a fan from, without loading its rows. The name-kind `CASE` is the SQL of
   *  `checkpointNameKind`, and `min(coalesce(enqueued_at, started_at))` reads `enqueuedAt` the way
   *  {@link listCheckpoints} does. Raw SQL on metadata-resolved names, so a custom column naming
   *  strategy is honoured. */
  async checkpointStats(
    runId: string,
    opts?: { group?: string | undefined },
  ): Promise<CheckpointStat[]> {
    const em = this.fork();
    const quote = this.idQuote(em);
    const meta = em.getMetadata().get(StepCheckpointEntity);
    const c = (prop: keyof typeof meta.properties) =>
      quote(meta.properties[prop]?.fieldNames?.[0] ?? prop);
    const nameKind =
      `case when ${c('name')} like 'signal:child:%' then 'child' ` +
      `when ${c('name')} like 'fan:%' then 'folded' ` +
      `when ${c('name')} like 'spawn:%' then 'spawn' else 'step' end`;
    const params: unknown[] = [runId];
    let where = `${c('runId')} = ?`;
    if (opts?.group !== undefined) {
      where += ` and ${c('parallelGroup')} = ?`;
      params.push(opts.group);
    }
    const sql =
      `select ${c('parallelGroup')} as ${quote('grp')}, ${c('status')} as ${quote('status')}, ` +
      `${nameKind} as ${quote('name_kind')}, count(*) as ${quote('n')}, ` +
      `min(${c('seq')}) as ${quote('min_seq')}, max(${c('seq')}) as ${quote('max_seq')}, ` +
      `min(${c('name')}) as ${quote('min_name')}, max(${c('name')}) as ${quote('max_name')}, ` +
      `min(coalesce(${c('enqueuedAt')}, ${c('startedAt')})) as ${quote('min_enqueued_at')}, ` +
      `min(${c('startedAt')}) as ${quote('min_started_at')}, ` +
      `max(${c('startedAt')}) as ${quote('max_started_at')}, ` +
      `max(${c('finishedAt')}) as ${quote('max_finished_at')}, ` +
      `sum(${c('attempts')}) as ${quote('sum_attempts')} ` +
      `from ${tableRef(quote, meta.tableName, metaSchema(meta))} where ${where} ` +
      `group by ${c('parallelGroup')}, ${c('status')}, ${nameKind}`;
    const rows = (await em.getConnection().execute(sql, params)) as unknown as Record<
      string,
      unknown
    >[];
    const date = aggregateDateReader(em);
    // pg/mysql return count/sum as strings or bigints, and an aggregated date un-hydrated.
    return rows.map((row) => ({
      group: (row.grp as string | null) ?? null,
      status: row.status as StepCheckpoint['status'],
      nameKind: row.name_kind as CheckpointNameKind,
      count: Number(row.n),
      minSeq: Number(row.min_seq),
      maxSeq: Number(row.max_seq),
      minName: String(row.min_name),
      maxName: String(row.max_name),
      minEnqueuedAt: date(row.min_enqueued_at),
      minStartedAt: date(row.min_started_at),
      maxStartedAt: date(row.max_started_at),
      maxFinishedAt: date(row.max_finished_at),
      sumAttempts: Number(row.sum_attempts),
    }));
  }

  /** The run's checkpoints matching `query`, in `seq` order and paged in the database — a fan's
   *  failures or one page of its members without the rest of the run. An excluded group keeps the
   *  ungrouped rows (`parallel_group is null or not in (...)`); an empty `statuses`/`namePrefixes`
   *  matches nothing, so it returns before querying. */
  async queryCheckpoints(runId: string, query: CheckpointQuery): Promise<StepCheckpoint[]> {
    if (query.statuses?.length === 0 || query.namePrefixes?.length === 0) return [];
    const and: Record<string, unknown>[] = [{ runId }];
    if (query.group !== undefined) and.push({ parallelGroup: query.group });
    if (query.excludeGroups?.length) {
      and.push({
        $or: [{ parallelGroup: null }, { parallelGroup: { $nin: query.excludeGroups } }],
      });
    }
    if (query.statuses) and.push({ status: { $in: query.statuses } });
    if (query.namePrefixes) {
      and.push({ $or: query.namePrefixes.map((p) => ({ name: { $like: `${p}%` } })) });
    }
    const rows = await this.fork().find(
      StepCheckpointEntity,
      { $and: and },
      {
        orderBy: { seq: 'asc' },
        // An offset alone is not valid SQL on SQLite/MySQL, so an unbounded page gets a limit no
        // run reaches.
        ...(query.limit !== undefined || query.offset
          ? { limit: query.limit ?? Number.MAX_SAFE_INTEGER }
          : {}),
        ...(query.offset ? { offset: query.offset } : {}),
      },
    );
    return rows.map(fromCheckpointEntity);
  }

  async putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    const em = this.fork();
    await em.upsert(SignalWaiterEntity, {
      token: waiter.token,
      runId: waiter.runId,
      seq: waiter.seq,
      parallelGroup: waiter.parallelGroup ?? null,
    });
    await em.flush();
  }

  async takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    // The delete's affected count decides who took it, so two concurrent signals never both get the
    // waiter. One that loses reads again: the row is gone, or another waiter's by now.
    for (;;) {
      const em = this.fork();
      const e = await em.findOne(SignalWaiterEntity, { token });
      if (!e) return null;
      const { runId, seq } = e;
      if ((await em.nativeDelete(SignalWaiterEntity, { token, runId, seq })) !== 1) continue;
      return {
        token: e.token,
        runId: e.runId,
        seq: e.seq,
        parallelGroup: e.parallelGroup ?? undefined,
      };
    }
  }

  async listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    const em = this.fork();
    const end = detectSqlDialect(this.orm) === 'sqlite' ? prefixEnd(prefix) : undefined;
    const rows = await em.find(SignalWaiterEntity, {
      token:
        end === undefined
          ? { $like: `${prefix}%` }
          : { $like: `${prefix}%`, $gte: prefix, $lt: end },
    });
    // `LIKE` reads `_` and `%` in the prefix as wildcards, so it can match more than the prefix: keep
    // only the exact matches.
    return rows
      .filter((e) => e.token.startsWith(prefix))
      .map((e) => ({
        token: e.token,
        runId: e.runId,
        seq: e.seq,
        parallelGroup: e.parallelGroup ?? undefined,
      }));
  }

  async registerChildWaits(entries: ChildWait[]): Promise<void> {
    if (entries.length === 0) return;
    await this.fork().transactional(async (em) => {
      await em.upsertMany(
        SignalWaiterEntity,
        entries.map(({ waiter }) => ({
          token: waiter.token,
          runId: waiter.runId,
          seq: waiter.seq,
          parallelGroup: waiter.parallelGroup ?? null,
        })),
      );
      await em.upsertMany(
        StepCheckpointEntity,
        entries.map(({ checkpoint }) => toCheckpointEntity(checkpoint)),
      );
    });
  }

  async compactCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ): Promise<void> {
    await this.fork().transactional(async (em) => {
      await em.nativeDelete(StepCheckpointEntity, { runId, seq: { $gte: fromSeq, $lte: toSeq } });
      await em.upsert(StepCheckpointEntity, toCheckpointEntity(into));
    });
  }

  async listSignalWaitersByRun(runIds: string[]): Promise<SignalWaiter[]> {
    if (runIds.length === 0) return [];
    const rows = await this.fork().find(SignalWaiterEntity, { runId: { $in: runIds } });
    return rows.map((e) => ({
      token: e.token,
      runId: e.runId,
      seq: e.seq,
      parallelGroup: e.parallelGroup ?? undefined,
    }));
  }

  async hasSignalWaiter(runId: string, tokenPrefix: string): Promise<boolean> {
    const em = this.fork();
    // `LIKE` reads `_`/`%` in the prefix as wildcards (and ignores case on some dialects), so a hit is
    // confirmed in JS; only a pattern match that is not a real prefix match pays for the full read.
    const where = { runId, token: { $like: `${tokenPrefix}%` } };
    const first = await em.findOne(SignalWaiterEntity, where, { fields: ['token'] });
    if (!first) return false;
    if (first.token.startsWith(tokenPrefix)) return true;
    const rows = await em.find(SignalWaiterEntity, where, { fields: ['token'] });
    return rows.some((r) => r.token.startsWith(tokenPrefix));
  }

  async removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    const em = this.fork();
    // Exact-match delete (token AND runId AND seq) — deleting by `token` alone would remove whatever
    // row currently owns it, even if a different run has since claimed the same token.
    await em.nativeDelete(SignalWaiterEntity, {
      token: waiter.token,
      runId: waiter.runId,
      seq: waiter.seq,
    });
  }

  async bufferSignal(token: string, payload: unknown): Promise<void> {
    const em = this.fork();
    const e = new BufferedSignalEntity();
    e.token = token;
    e.payload = payload ?? null;
    em.persist(e);
    await em.flush();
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
    // Read the oldest row, then delete it by id: the delete's affected count decides who took it, so
    // a taker that loses the row to a concurrent one reads the next oldest instead.
    for (;;) {
      const em = this.fork();
      const entity = await em.findOne(
        BufferedSignalEntity,
        { token: { $in: unique } },
        { orderBy: { id: 'asc' } },
      );
      if (!entity) return null;
      if ((await em.nativeDelete(BufferedSignalEntity, { id: entity.id })) === 1) {
        return { token: entity.token, payload: entity.payload ?? undefined };
      }
    }
  }

  async claimSignalId(
    token: string,
    id: string,
    expiresAt: number,
    nowMs: number,
  ): Promise<boolean> {
    // Insert first: the primary key decides between concurrent claims. On a duplicate, take the row
    // over only if it expired — a PK-scoped conditional UPDATE, so concurrent takeovers serialize on
    // the one row lock and exactly one sees it expired. (A DELETE-expired-then-INSERT deadlocks on
    // MySQL: the range delete takes gap locks the concurrent inserts wait on.) A row deleted between
    // the duplicate and the update (released, or swept as expired) is inserted again.
    for (;;) {
      const em = this.fork();
      try {
        await em.insert(SignalIdEntity, { token, signalId: id, expiresAt });
        return true;
      } catch (err) {
        if (!(err instanceof UniqueConstraintViolationException)) throw err;
      }
      const taken = await em.nativeUpdate(
        SignalIdEntity,
        { token, signalId: id, expiresAt: { $lte: nowMs } },
        { expiresAt },
      );
      if (taken === 1) return true;
      if ((await em.count(SignalIdEntity, { token, signalId: id })) > 0) return false;
    }
  }

  async releaseSignalId(token: string, id: string): Promise<void> {
    await this.fork().nativeDelete(SignalIdEntity, { token, signalId: id });
  }

  async deleteExpiredSignalIds(nowMs: number, limit: number): Promise<number> {
    const em = this.fork();
    const rows = await em.find(
      SignalIdEntity,
      { expiresAt: { $lte: nowMs } },
      { fields: ['token', 'signalId'], limit },
    );
    if (rows.length === 0) return 0;
    return em.nativeDelete(SignalIdEntity, {
      $or: rows.map((r) => ({ token: r.token, signalId: r.signalId })),
      expiresAt: { $lte: nowMs },
    });
  }

  async listBufferedSignals(
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ): Promise<BufferedSignalRow[]> {
    const em = this.fork();
    const rows = await em.find(
      BufferedSignalEntity,
      {
        token: { $like: `${tokenPrefix}%` },
        ...(afterId !== undefined ? { id: { $gt: Number(afterId) } } : {}),
      },
      { orderBy: { id: 'asc' }, limit },
    );
    // `LIKE` reads `_`/`%` as wildcards and may ignore case: keep only the real prefix matches.
    return rows
      .filter((r) => r.token.startsWith(tokenPrefix))
      .map((r) => ({ id: String(r.id), token: r.token, payload: r.payload ?? undefined }));
  }

  async deleteBufferedSignals(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.fork().nativeDelete(BufferedSignalEntity, { id: { $in: ids.map(Number) } });
  }

  async bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    const em = this.fork();
    const e = new BufferedEventEntity();
    e.id = input.id;
    e.name = input.name;
    e.payload = input.payload ?? null;
    e.publishedAt = new Date(input.publishedAt);
    em.persist(e);
    await em.flush();
  }

  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    const hot = this.lite && (await this.lite.now());
    if (hot) {
      return (await hot.path.all(hot.sql.LIST_BUFFERED_EVENTS, [name, limit])).map((raw) => {
        const e = hot.events.decode<BufferedEventEntity>(raw);
        return { id: e.id, payload: e.payload ?? undefined, publishedAt: e.publishedAt.getTime() };
      });
    }
    const em = this.fork();
    const rows = await em.find(
      BufferedEventEntity,
      { name },
      { orderBy: { publishedAt: 'asc' }, limit }, // oldest first
    );
    return rows.map((e) => ({
      id: e.id,
      payload: e.payload ?? undefined,
      publishedAt: e.publishedAt.getTime(),
    }));
  }

  async removeBufferedEvent(id: string): Promise<boolean> {
    const em = this.fork();
    const affected = await em.nativeDelete(BufferedEventEntity, { id });
    return affected > 0;
  }
}

/**
 * A settled step's `events` column (see `mergeSettledEvents` in core): the stored events followed by
 * the result's, or the result's alone when either is not a JSON array (a codec stored them encoded),
 * or the stored ones when the result carries none. `column` is the qualified column and `type` its
 * declared type (json, jsonb or text: the concatenation goes through jsonb and back). The result's
 * events are `v.events`.
 */
function pgSettledEvents(column: string, type: string): string {
  return `CASE WHEN left(${column}::text, 1) = '[' AND left(v.events::text, 1) = '[' THEN (${column}::jsonb || v.events::jsonb)::${type} ELSE COALESCE(v.events, ${column}) END`;
}

/** {@link pgSettledEvents} for MySQL, where the result's events are bound four times (four `?`). */
function mysqlSettledEvents(column: string): string {
  return `CASE WHEN JSON_VALID(${column}) AND JSON_TYPE(${column}) = 'ARRAY' AND JSON_VALID(?) AND JSON_TYPE(?) = 'ARRAY' THEN JSON_MERGE_PRESERVE(${column}, ?) ELSE COALESCE(?, ${column}) END`;
}

/** The `nativeUpdate` data for a run patch: only the patched fields; a cleared one is written NULL. */
function runUpdateData(patch: Partial<WorkflowRun>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if ('workflow' in patch) data.workflow = patch.workflow;
  if ('workflowVersion' in patch) data.workflowVersion = patch.workflowVersion;
  if ('status' in patch) data.status = patch.status;
  if ('input' in patch) data.input = patch.input ?? null;
  if ('output' in patch) data.output = patch.output ?? null;
  if ('error' in patch) data.error = patch.error ?? null;
  if ('wakeAt' in patch) data.wakeAt = patch.wakeAt == null ? null : new Date(patch.wakeAt);
  if ('lockedBy' in patch) data.lockedBy = patch.lockedBy ?? null;
  if ('lockedUntil' in patch)
    data.lockedUntil = patch.lockedUntil == null ? null : new Date(patch.lockedUntil);
  if ('awaitingDecisionTaskId' in patch)
    data.awaitingDecisionTaskId = patch.awaitingDecisionTaskId ?? null;
  if ('recoveryAttempts' in patch) data.recoveryAttempts = patch.recoveryAttempts ?? null;
  if ('tags' in patch) data.tags = patch.tags ?? null;
  if ('searchAttributes' in patch) data.searchAttributes = patch.searchAttributes ?? null;
  if ('priority' in patch) data.priority = patch.priority ?? null;
  // The column is the isolation predicate: a cleared namespace lands on 'default', never NULL.
  if ('namespace' in patch) data.namespace = patch.namespace || 'default';
  if ('origin' in patch) data.origin = patch.origin ?? null;
  if ('tenantId' in patch) data.tenantId = patch.tenantId ?? null;
  if ('tenantKind' in patch) data.tenantKind = patch.tenantKind ?? null;
  if (patch.createdAt != null) data.createdAt = patch.createdAt;
  if (patch.updatedAt != null) data.updatedAt = patch.updatedAt;
  return data;
}

function toRunEntity(run: WorkflowRun): WorkflowRunEntity {
  const e = new WorkflowRunEntity();
  e.id = run.id;
  e.workflow = run.workflow;
  e.workflowVersion = run.workflowVersion;
  e.status = run.status;
  e.input = run.input ?? null;
  e.output = run.output ?? null;
  e.error = run.error ?? null;
  if (run.wakeAt != null) e.wakeAt = new Date(run.wakeAt);
  if (run.lockedBy !== undefined) e.lockedBy = run.lockedBy;
  if (run.lockedUntil != null) e.lockedUntil = new Date(run.lockedUntil);
  // Mirror lockedBy: leave the fresh entity's own-`undefined` field untouched when the patch clears
  // the marker, so Object.assign(entity, e) writes NULL (the engine clears it when a decision lands).
  if (run.awaitingDecisionTaskId !== undefined)
    e.awaitingDecisionTaskId = run.awaitingDecisionTaskId;
  if (run.recoveryAttempts !== undefined) e.recoveryAttempts = run.recoveryAttempts;
  e.tags = run.tags ?? null;
  e.searchAttributes = run.searchAttributes ?? null;
  e.priority = run.priority ?? null;
  e.namespace = run.namespace || 'default'; // '' is the default pool too
  // NOT `?? 'default'` like the line above: an absent origin is genuinely UNKNOWN and must stay NULL
  // (see the column's docblock in ./entities). `null` — not left-undefined — so `Object.assign` in
  // updateRun writes SQL NULL rather than skipping the column.
  e.origin = run.origin ?? null;
  e.tenantId = run.tenantId ?? null;
  e.tenantKind = run.tenantKind ?? null;
  e.createdAt = run.createdAt;
  e.updatedAt = run.updatedAt;
  return e;
}

function fromRunEntity(e: WorkflowRunEntity): WorkflowRun {
  return {
    id: e.id,
    workflow: e.workflow,
    workflowVersion: e.workflowVersion,
    status: e.status,
    input: e.input ?? undefined,
    output: e.output ?? undefined,
    error: (e.error ?? undefined) as StepError | undefined,
    wakeAt: e.wakeAt?.getTime(),
    lockedBy: e.lockedBy ?? undefined,
    lockedUntil: e.lockedUntil?.getTime(),
    awaitingDecisionTaskId: e.awaitingDecisionTaskId ?? undefined,
    recoveryAttempts: e.recoveryAttempts ?? undefined,
    tags: e.tags ?? undefined,
    searchAttributes: e.searchAttributes ?? undefined,
    priority: e.priority ?? undefined,
    namespace: e.namespace,
    // NULL (a row written before the column existed) surfaces as `undefined` = unknown origin.
    origin: e.origin ?? undefined,
    // NULL = no tenant; left off entirely so a tenancy-off run reads back unchanged.
    ...(e.tenantId != null ? { tenantId: e.tenantId } : {}),
    ...(e.tenantKind != null ? { tenantKind: e.tenantKind } : {}),
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/**
 * Read an aggregated date column (`min`/`max` of a `Date` property) into the `Date` hydration would
 * produce: a raw query skips the entity mapper, so drivers hand back a `Date`, an epoch number, a
 * bigint or a zone-less string (MySQL's `dateStrings`). Zone-less strings get the platform's
 * configured timezone appended, as MikroORM's result mapper does.
 */
function aggregateDateReader(em: EntityManager): (value: unknown) => Date {
  const platform = em.getPlatform();
  const tz = platform.getTimezone();
  return (value) => {
    if (value instanceof Date) return value;
    if (typeof value === 'bigint') return platform.parseDate(Number(value)) as Date;
    if (typeof value === 'number' || !tz || tz === 'local') {
      return platform.parseDate(value as string | number) as Date;
    }
    const text = String(value);
    const zoned = text.includes('+') || text.lastIndexOf('-') > 10 || text.endsWith('Z');
    return platform.parseDate(zoned ? text : `${text}${tz}`) as Date;
  };
}

/**
 * {@link toCheckpointEntity} with every nullable column set, for a multi-row upsert: it writes the
 * columns of its first row to every row, so an absent value must be an explicit `null`.
 */
/**
 * Checkpoint rows by `where`, in seq order, through the query builder: mapped to entity properties
 * with the same type conversions as `em.find`, but not turned into managed entities, which for a
 * 40k-step fan took five times as long as the query.
 */
/** Every checkpoint property but `input`, for a read that leaves the column out. */
function checkpointFieldsWithoutInput(em: EntityManager): string[] {
  return Object.keys(em.getMetadata().get(StepCheckpointEntity).properties).filter(
    (name) => name !== 'input',
  );
}

async function selectCheckpointRows(
  em: EntityManager,
  where: Record<string, unknown>,
  fields?: string[],
): Promise<StepCheckpointEntity[]> {
  const query = (em as SqlEm).createQueryBuilder<StepCheckpointEntity>(StepCheckpointEntity);
  if (fields) query.select(fields);
  const rows = await query
    .where(where)
    .orderBy({ seq: 'asc' })
    .execute<Record<string, unknown>[]>('all', true);
  // The mapping renames columns and parses dates; a custom type (JSON) is converted here, as
  // hydrating an entity would, since some drivers (SQLite) hand it over as text.
  const platform = em.getPlatform();
  const custom = Object.values(em.getMetadata().get(StepCheckpointEntity).properties).filter(
    (prop) => prop.customType,
  );
  for (const row of rows) {
    for (const prop of custom) {
      const value = row[prop.name];
      if (value != null) row[prop.name] = prop.customType?.convertToJSValue(value, platform);
    }
  }
  return rows as unknown as StepCheckpointEntity[];
}

/** The checkpoint columns a step's result writes (see `settleCheckpointsIfPending`); `wakeAt` is
 *  cleared, since a settled step has no dispatch lease left. */
const SETTLED_FIELDS = [
  'status',
  'output',
  'error',
  'events',
  'startedAt',
  'finishedAt',
  'wakeAt',
] as const;

const checkpointKey = (runId: string, seq: number) => `${runId}\u0000${seq}`;

/**
 * Lock the rows of `entries` that are still `pending` (`SELECT … FOR UPDATE`, in chunks), reading
 * `fields` of each, keyed by {@link checkpointKey}.
 */
async function lockPendingCheckpoints(
  em: EntityManager,
  entries: { runId: string; seq: number }[],
  fields: (keyof StepCheckpointEntity & string)[],
): Promise<Map<string, StepCheckpointEntity>> {
  const seqsByRun = new Map<string, Set<number>>();
  for (const { runId, seq } of entries) {
    const seqs = seqsByRun.get(runId) ?? new Set<number>();
    seqs.add(seq);
    seqsByRun.set(runId, seqs);
  }
  const pending = new Map<string, StepCheckpointEntity>();
  for (const [runId, seqSet] of seqsByRun) {
    const seqs = [...seqSet];
    for (let at = 0; at < seqs.length; at += 500) {
      const rows = await em.find(
        StepCheckpointEntity,
        { runId, seq: { $in: seqs.slice(at, at + 500) }, status: 'pending' },
        {
          fields: fields as never,
          lockMode: LockMode.PESSIMISTIC_WRITE,
          disableIdentityMap: true,
        },
      );
      for (const row of rows) pending.set(checkpointKey(row.runId, row.seq), row);
    }
  }
  return pending;
}

/**
 * Insert-or-overwrite checkpoint rows, 500 a statement, through the query builder: the rows are not
 * turned into managed entities, which for a 40k-step fan cost more than the inserts themselves.
 */
async function upsertCheckpointRows(
  em: EntityManager,
  rows: StepCheckpointEntity[],
): Promise<void> {
  for (let at = 0; at < rows.length; at += 500) {
    await (em as SqlEm)
      .createQueryBuilder<StepCheckpointEntity>(StepCheckpointEntity)
      .insert(rows.slice(at, at + 500).map((row) => ({ ...row })))
      .onConflict(['runId', 'seq'])
      .merge()
      .execute();
  }
}

function toCheckpointRow(cp: StepCheckpoint): StepCheckpointEntity {
  const row = toCheckpointEntity(cp) as unknown as Record<string, unknown>;
  for (const key of ['workerGroup', 'parallelGroup', 'wakeAt', 'enqueuedAt']) {
    if (row[key] === undefined) row[key] = null;
  }
  return row as unknown as StepCheckpointEntity;
}

function toCheckpointEntity(cp: StepCheckpoint): StepCheckpointEntity {
  const e = new StepCheckpointEntity();
  e.runId = cp.runId;
  e.seq = cp.seq;
  e.name = cp.name;
  e.kind = cp.kind;
  e.stepId = cp.stepId;
  e.status = cp.status;
  e.input = cp.input ?? null;
  e.output = cp.output ?? null;
  e.error = cp.error ?? null;
  e.events = cp.events ?? null;
  e.attempts = cp.attempts;
  if (cp.workerGroup !== undefined) e.workerGroup = cp.workerGroup;
  if (cp.parallelGroup !== undefined) e.parallelGroup = cp.parallelGroup;
  // Always set, null when unset: an upsert leaves a property it is not given as stored, so a
  // checkpoint saved without its `wakeAt` (a lease cleared, a timeout settled) must write NULL.
  e.wakeAt = cp.wakeAt != null ? new Date(cp.wakeAt) : null;
  e.enqueuedAt = cp.enqueuedAt;
  e.startedAt = cp.startedAt;
  e.finishedAt = cp.finishedAt;
  return e;
}

function fromCheckpointEntity(e: StepCheckpointEntity): StepCheckpoint {
  return {
    runId: e.runId,
    seq: e.seq,
    name: e.name,
    kind: e.kind,
    stepId: e.stepId,
    status: e.status,
    input: e.input ?? undefined,
    output: e.output ?? undefined,
    error: (e.error ?? undefined) as StepError | undefined,
    events: (e.events ?? undefined) as StepEvent[] | undefined,
    attempts: e.attempts,
    workerGroup: e.workerGroup ?? undefined,
    parallelGroup: e.parallelGroup ?? undefined,
    wakeAt: e.wakeAt?.getTime(),
    enqueuedAt: e.enqueuedAt ?? e.startedAt,
    startedAt: e.startedAt,
    finishedAt: e.finishedAt,
  };
}

/** `tenantId` / `tenantIds` as MikroORM `where` clauses; `null` = no tenant (`IS NULL`). SQL `IN`
 *  cannot carry NULL, so the no-tenant bucket is its own ORed branch, as for `origins`. */
function tenantWhere(query: {
  tenantId?: string | null | undefined;
  tenantIds?: Array<string | null> | undefined;
}): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (query.tenantId !== undefined) out.push({ tenantId: query.tenantId });
  if (query.tenantIds) {
    const named = query.tenantIds.filter((t): t is string => t !== null);
    const branches: Record<string, unknown>[] = [];
    if (named.length) branches.push({ tenantId: { $in: named } });
    if (query.tenantIds.some((t) => t === null)) branches.push({ tenantId: null });
    out.push(branches.length ? { $or: branches } : { tenantId: { $in: [] } });
  }
  return out;
}

function toScheduleEntity(r: ScheduleRecord): ScheduleEntity {
  const e = new ScheduleEntity();
  e.id = r.id;
  e.namespace = r.namespace;
  e.workflow = r.workflow;
  e.paused = r.paused;
  e.nextFireAt = r.nextFireAt;
  e.tags = r.tags ?? null;
  e.spec = r.spec;
  e.state = r.state;
  e.tenantId = r.tenantId ?? null;
  e.tenantKind = r.tenantKind ?? null;
  e.createdAt = r.createdAt;
  e.updatedAt = r.updatedAt;
  return e;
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

function fromScheduleEntity(e: ScheduleEntity): ScheduleRecord {
  return {
    id: e.id,
    namespace: e.namespace,
    workflow: e.workflow,
    paused: Boolean(e.paused),
    nextFireAt: e.nextFireAt == null ? null : Number(e.nextFireAt),
    ...(e.tags?.length ? { tags: e.tags } : {}),
    spec: e.spec ?? {},
    state: e.state ?? {},
    ...(e.tenantId != null ? { tenantId: e.tenantId } : {}),
    ...(e.tenantKind != null ? { tenantKind: e.tenantKind } : {}),
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/**
 * The optional round-trip-saving `StateStore` methods, as raw SQL on the entities' own tables and
 * columns, with values bound by each property's own type converter and rows hydrated by `em.map`,
 * as MikroORM's own reads and writes do. Postgres gets each in one statement (`RETURNING`); MySQL,
 * which has none, gets the ones that still save a statement there.
 */
class MikroOrmRoundTrips {
  private readonly pg: boolean;
  private readonly sqlite: boolean;
  private cpTypes?: Promise<Map<string, string>>;

  constructor(
    private readonly fork: () => EntityManager,
    dialect: 'postgres' | 'mysql' | 'sqlite',
    private readonly scope: string | undefined,
    /** The store itself, whose batched plain calls settle a MySQL batch. */
    private readonly store: StateStore,
    /** The SQLite or MySQL hot path its raw statements take when they can. */
    private readonly lite?: LiteHotHolder,
  ) {
    this.pg = dialect === 'postgres';
    this.sqlite = dialect === 'sqlite';
  }

  /**
   * The ids `listBufferedEvents(name, limit)` lists, as a scalar subquery aggregating them (a
   * Postgres array, a MySQL or SQLite JSON array); its two `?` are the name and the limit.
   */
  private eventIdsAgg(em: EntityManager): string {
    const E = BufferedEventEntity;
    const id = this.c(em, E, 'id');
    const picked = `SELECT ${id} FROM ${this.table(em, E)} WHERE ${this.c(em, E, 'name')} = ? ORDER BY ${this.c(em, E, 'publishedAt')}, ${id} LIMIT ?`;
    if (this.pg) return `ARRAY(${picked})`;
    if (this.sqlite) return `(SELECT json_group_array(${id}) FROM (${picked}) AS picked)`;
    return `(SELECT JSON_ARRAYAGG(picked.${id}) FROM (${picked}) AS picked)`;
  }

  /** An aggregate read back: a Postgres array, or a JSON array (text, or parsed by the driver). */
  private list(value: unknown): unknown[] {
    const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
    return Array.isArray(parsed) ? parsed : [];
  }

  async tryLockRunAndGetWithEvents(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ): Promise<{ run: WorkflowRun; eventIds: string[] } | null> {
    const em = this.fork();
    const R = WorkflowRunEntity;
    const until = this.c(em, R, 'lockedUntil');
    const scope = this.scope !== undefined ? ` AND ${this.c(em, R, 'namespace')} = ?` : '';
    const lock = `UPDATE ${this.table(em, R)} SET ${this.c(em, R, 'lockedBy')} = ?, ${until} = ? WHERE ${this.c(em, R, 'id')} = ? AND (${until} IS NULL OR ${until} <= ?)${scope}`;
    const params = [
      owner,
      this.bind(em, R, 'lockedUntil', new Date(leaseUntilMs)),
      runId,
      this.bind(em, R, 'lockedUntil', new Date(nowMs)),
      ...(this.scope !== undefined ? [this.scope] : []),
    ];
    let raw: Record<string, unknown> | undefined;
    if (this.pg || this.sqlite) {
      [raw] = this.rows(
        await this.run(em, `${lock} RETURNING *, ${this.eventIdsAgg(em)} AS __event_ids`, [
          ...params,
          eventName,
          eventLimit,
        ]),
      );
    } else {
      // MySQL: no RETURNING, so the lock and then the read, which takes the ids along.
      if (!this.affected(await this.run(em, lock, params, 'run'))) return null;
      [raw] = this.rows(
        await this.run(
          em,
          `SELECT r.*, ${this.eventIdsAgg(em)} AS __event_ids FROM ${this.table(em, R)} r WHERE r.${this.c(em, R, 'id')} = ?`,
          [eventName, eventLimit, runId],
        ),
      );
    }
    if (!raw) return null;
    const { __event_ids: ids, ...row } = raw;
    return { run: this.runFromRow(em, row), eventIds: this.list(ids).map(String) };
  }

  async listEventIdsAndSettledSeqs(
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ): Promise<{ eventIds: string[]; settledSeqs: number[] }> {
    const em = this.fork();
    const K = StepCheckpointEntity;
    const seq = this.c(em, K, 'seq');
    let settled = this.pg ? `'{}'::integer[]` : `'[]'`;
    if (seqs.length > 0) {
      const picked = `SELECT ${seq} FROM ${this.table(em, K)} WHERE ${this.c(em, K, 'runId')} = ? AND ${seq} IN (${seqs.map(() => '?').join(', ')}) AND ${this.c(em, K, 'status')} IN ('completed', 'failed')`;
      settled = this.pg
        ? `ARRAY(${picked})`
        : this.sqlite
          ? `(SELECT json_group_array(${seq}) FROM (${picked}) AS picked)`
          : `(SELECT JSON_ARRAYAGG(picked.${seq}) FROM (${picked}) AS picked)`;
    }
    const [raw] = this.rows(
      await this.run(em, `SELECT ${this.eventIdsAgg(em)} AS event_ids, ${settled} AS settled`, [
        eventName,
        eventLimit,
        ...(seqs.length > 0 ? [runId, ...seqs] : []),
      ]),
    );
    return {
      eventIds: this.list(raw?.event_ids).map(String),
      settledSeqs: this.list(raw?.settled).map(Number),
    };
  }

  /**
   * One result settled on SQLite: the conditional UPDATE, returning the row without its input. The
   * events merge as `mergeSettledEvents` merges them, on the JSON text the column stores: the
   * stored array's text, then the result's; the result's when either side is not an array.
   */
  private async settleOneSqlite(
    em: EntityManager,
    s: StepResultSettlement,
  ): Promise<StepCheckpoint | null> {
    const K = StepCheckpointEntity;
    const R = WorkflowRunEntity;
    const c = (prop: string) => this.c(em, K, prop);
    const sets = [`${c('status')} = ?`, `${c('error')} = ?`, `${c('finishedAt')} = ?`];
    const values: unknown[] = [
      s.status,
      this.bind(em, K, 'error', s.error),
      this.bind(em, K, 'finishedAt', s.finishedAt),
    ];
    sets.push(`${c('wakeAt')} = NULL`);
    if (s.status === 'completed') {
      sets.push(`${c('output')} = ?`);
      values.push(this.bind(em, K, 'output', s.output));
    }
    if (s.startedAt) {
      sets.push(`${c('startedAt')} = ?`);
      values.push(this.bind(em, K, 'startedAt', s.startedAt));
    }
    const events = s.events as unknown;
    if (events != null) {
      const ev = c('events');
      const text = this.bind(em, K, 'events', events);
      if (!Array.isArray(events)) {
        sets.push(`${ev} = ?`);
        values.push(text);
      } else if (events.length === 0) {
        sets.push(
          `${ev} = CASE WHEN json_valid(${ev}) THEN (CASE WHEN json_type(${ev}) = 'array' THEN ${ev} ELSE '[]' END) ELSE '[]' END`,
        );
      } else {
        sets.push(
          `${ev} = CASE WHEN json_valid(${ev}) THEN (CASE WHEN json_type(${ev}) = 'array' AND json_array_length(${ev}) > 0 THEN substr(${ev}, 1, length(${ev}) - 1) || ',' || substr(?, 2) ELSE ? END) ELSE ? END`,
        );
        values.push(text, text, text);
      }
    }
    const table = this.table(em, K);
    const [row] = this.rows(
      await this.run(
        em,
        `UPDATE ${table} SET ${sets.join(', ')} WHERE ${c('runId')} = ? AND ${c('seq')} = ? AND ${c('status')} = 'pending' AND NOT EXISTS (SELECT 1 FROM ${this.table(em, R)} r WHERE r.${this.c(em, R, 'id')} = ${table}.${c('runId')} AND r.${this.c(em, R, 'status')} IN ('cancelled', 'completed')) RETURNING ${this.settledColumns(em, '')}`,
        [...values, s.runId, s.seq],
      ),
    );
    return row ? this.checkpointFromRow(em, row) : null;
  }

  private q(em: EntityManager, name: string): string {
    return em.getPlatform().quoteIdentifier(name);
  }

  private meta(em: EntityManager, entity: unknown) {
    return em.getMetadata().get(entity as never) as unknown as {
      tableName: string;
      schema?: string | undefined;
      properties: Record<
        string,
        {
          fieldNames: string[];
          customType?: {
            convertToDatabaseValue(value: unknown, platform: unknown, ctx?: unknown): unknown;
          };
        }
      >;
    };
  }

  private field(em: EntityManager, entity: unknown, property: string): string {
    const prop = this.meta(em, entity).properties[property];
    const name = prop?.fieldNames[0];
    if (!name) throw new Error(`no column for ${property}`);
    return name;
  }

  /** Quoted names by entity, then property (`''` for the table): the metadata does not change. */
  private readonly names = new Map<unknown, Map<string, string>>();

  private named(entity: unknown, key: string, make: () => string): string {
    let per = this.names.get(entity);
    if (!per) {
      per = new Map();
      this.names.set(entity, per);
    }
    let name = per.get(key);
    if (name === undefined) {
      name = make();
      per.set(key, name);
    }
    return name;
  }

  private c(em: EntityManager, entity: unknown, property: string): string {
    return this.named(entity, property, () => this.q(em, this.field(em, entity, property)));
  }

  private table(em: EntityManager, entity: unknown): string {
    return this.named(entity, '', () => {
      const meta = this.meta(em, entity);
      return tableRef((id) => this.q(em, id), meta.tableName, metaSchema(meta));
    });
  }

  /**
   * `value` as a raw-SQL parameter for `property` (its custom type's conversion, if any).
   *
   * No `mode: 'query'`: in that mode MySQL's JSON conversion returns the value unserialized, for the
   * query builder to handle, and a raw parameter that is an array is then expanded into a value list.
   */
  private bind(em: EntityManager, entity: unknown, property: string, value: unknown): unknown {
    if (value == null) return null;
    const type = this.meta(em, entity).properties[property]?.customType;
    return type ? type.convertToDatabaseValue(value, em.getPlatform()) : value;
  }

  private async run(
    em: EntityManager,
    sql: string,
    params: unknown[],
    method: 'all' | 'run' = 'all',
  ): Promise<unknown> {
    // On SQLite or MySQL, outside a transaction: the hot path's connection (hot-path.ts).
    if (this.lite && !em.getTransactionContext()) {
      const hot = await this.lite.now();
      if (hot) {
        const values = params.map(hot.value);
        return method === 'all'
          ? hot.path.all(sql, values)
          : { affectedRows: await hot.path.run(sql, values) };
      }
    }
    const connection = em.getConnection() as unknown as {
      execute(sql: string, params: unknown[], method: string, ctx?: unknown): Promise<unknown>;
    };
    // Inside `em.transactional` the statement must run on the transaction's connection: without
    // the context it goes to another pooled connection in autocommit, so a `FOR UPDATE` lock is
    // released at once and two claimers can take the same rows.
    return connection.execute(sql, params, method, em.getTransactionContext());
  }

  private rows(out: unknown): Record<string, unknown>[] {
    if (Array.isArray(out)) return out as Record<string, unknown>[];
    const rows = (out as { rows?: unknown } | undefined)?.rows;
    return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
  }

  private affected(out: unknown): number {
    return Number((out as { affectedRows?: number } | undefined)?.affectedRows ?? 0);
  }

  private runFromRow(em: EntityManager, raw: Record<string, unknown>): WorkflowRun {
    const hot = this.lite?.resolved;
    if (hot) return fromRunEntity(hot.runs.decode<WorkflowRunEntity>(raw));
    return fromRunEntity(em.map(WorkflowRunEntity, raw) as WorkflowRunEntity);
  }

  private checkpointFromRow(em: EntityManager, raw: Record<string, unknown>): StepCheckpoint {
    const hot = this.lite?.resolved;
    if (hot) return fromCheckpointEntity(hot.cps.decode<StepCheckpointEntity>(raw));
    return fromCheckpointEntity(em.map(StepCheckpointEntity, raw) as StepCheckpointEntity);
  }

  /** The checkpoint columns but `input`, quoted, each prefixed with `prefix`. */
  private settledColumns(em: EntityManager, prefix: string): string {
    return Object.keys(this.meta(em, StepCheckpointEntity).properties)
      .filter((p) => p !== 'input')
      .map((p) => `${prefix}${this.c(em, StepCheckpointEntity, p)}`)
      .join(', ');
  }

  async tryLockRunAndGet(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    const em = this.fork();
    const R = WorkflowRunEntity;
    const until = this.c(em, R, 'lockedUntil');
    const scope = this.scope !== undefined ? ` AND ${this.c(em, R, 'namespace')} = ?` : '';
    const out = await this.run(
      em,
      `UPDATE ${this.table(em, R)} SET ${this.c(em, R, 'lockedBy')} = ?, ${until} = ? WHERE ${this.c(em, R, 'id')} = ? AND (${until} IS NULL OR ${until} <= ?)${scope} RETURNING *`,
      [
        owner,
        this.bind(em, R, 'lockedUntil', new Date(leaseUntilMs)),
        runId,
        this.bind(em, R, 'lockedUntil', new Date(nowMs)),
        ...(this.scope !== undefined ? [this.scope] : []),
      ],
    );
    const [row] = this.rows(out);
    return row ? this.runFromRow(em, row) : null;
  }

  async insertCheckpointIfAbsent(checkpoint: StepCheckpoint): Promise<boolean> {
    const hot = await this.lite?.now();
    if (hot) {
      return hot.insertCheckpointIfAbsent(
        hot.cps.encodeRow(toCheckpointEntity(checkpoint) as unknown as Record<string, unknown>),
      );
    }
    // A plain insert: a row already there fails the primary key, which MikroORM reports as a
    // unique-constraint violation on every dialect.
    try {
      await this.fork().insert(StepCheckpointEntity, toCheckpointEntity(checkpoint));
      return true;
    } catch (err) {
      if (err instanceof UniqueConstraintViolationException) return false;
      throw err;
    }
  }

  private async cpType(em: EntityManager, property: string): Promise<string> {
    const field = this.field(em, StepCheckpointEntity, property);
    this.cpTypes ??= (
      this.run(
        em,
        metaSchema(this.meta(em, StepCheckpointEntity)) === undefined
          ? 'SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = ? AND table_schema = current_schema()'
          : 'SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = ? AND table_schema = ?',
        [
          this.meta(em, StepCheckpointEntity).tableName,
          ...(metaSchema(this.meta(em, StepCheckpointEntity)) === undefined
            ? []
            : [metaSchema(this.meta(em, StepCheckpointEntity))]),
        ],
      ) as Promise<unknown>
    ).then((out) => new Map(this.rows(out).map((r) => [String(r.name), String(r.type)])));
    return (await this.cpTypes).get(field) ?? 'text';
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
    const em = this.fork();
    const K = StepCheckpointEntity;
    const R = WorkflowRunEntity;
    const c = (prop: string) => this.c(em, K, prop);
    const finished = `NOT EXISTS (SELECT 1 FROM ${this.table(em, R)} r WHERE r.${this.c(em, R, 'id')} = c.${c('runId')} AND r.${this.c(em, R, 'status')} IN ('cancelled', 'completed'))`;
    if (this.sqlite) {
      // One `UPDATE … RETURNING` per result; several in one transaction, so a rejection writes
      // nothing (SQLite runs one writer at a time either way).
      if (sent.length === 1) {
        const only = sent[0] as number;
        out[only] = await this.settleOneSqlite(em, results[only] as StepResultSettlement);
        return out;
      }
      await em.transactional(async (tx) => {
        for (const i of sent) {
          out[i] = await this.settleOneSqlite(tx, results[i] as StepResultSettlement);
        }
      });
      return out;
    }
    if (!this.pg && sent.length > 1) {
      // MySQL batch: the store's batched calls, a fixed number of statements however wide it is.
      return settleResultsWithPlainCalls(this.store, results);
    }
    if (!this.pg) {
      // MySQL, one result: one conditional UPDATE and a read of the row.
      for (const i of sent) {
        const s = results[i] as StepResultSettlement;
        const done = s.status === 'completed';
        const wrote = this.affected(
          await this.run(
            em,
            `UPDATE ${this.table(em, K)} c SET c.${c('status')} = ?, c.${c('output')} = ${done ? '?' : `c.${c('output')}`}, c.${c('error')} = ?, c.${c('events')} = ${mysqlSettledEvents(`c.${c('events')}`)}, c.${c('startedAt')} = COALESCE(?, c.${c('startedAt')}), c.${c('finishedAt')} = ?, c.${c('wakeAt')} = NULL WHERE c.${c('runId')} = ? AND c.${c('seq')} = ? AND c.${c('status')} = 'pending' AND ${finished}`,
            [
              s.status,
              ...(done ? [this.bind(em, K, 'output', s.output)] : []),
              this.bind(em, K, 'error', s.error),
              ...Array.from({ length: 4 }, () => this.bind(em, K, 'events', s.events)),
              this.bind(em, K, 'startedAt', s.startedAt),
              this.bind(em, K, 'finishedAt', s.finishedAt),
              s.runId,
              s.seq,
            ],
            'run',
          ),
        );
        if (!wrote) continue;
        const [row] = this.rows(
          await this.run(
            em,
            `SELECT ${this.settledColumns(em, '')} FROM ${this.table(em, K)} WHERE ${c('runId')} = ? AND ${c('seq')} = ?`,
            [s.runId, s.seq],
          ),
        );
        out[i] = row ? this.checkpointFromRow(em, row) : null;
      }
      return out;
    }
    const props = [
      'runId',
      'seq',
      'status',
      'output',
      'error',
      'events',
      'startedAt',
      'finishedAt',
    ];
    const types = new Map(
      await Promise.all(props.map(async (p) => [p, await this.cpType(em, p)] as const)),
    );
    for (let at = 0; at < sent.length; at += 500) {
      const chunk = sent.slice(at, at + 500);
      const params: unknown[] = [];
      const rows = chunk.map((i) => {
        const s = results[i] as StepResultSettlement;
        params.push(
          s.runId,
          s.seq,
          s.status,
          this.bind(em, K, 'output', s.status === 'completed' ? s.output : null),
          this.bind(em, K, 'error', s.error),
          this.bind(em, K, 'events', s.events),
          this.bind(em, K, 'startedAt', s.startedAt),
          this.bind(em, K, 'finishedAt', s.finishedAt),
        );
        return `(${props.map((p) => `?::${types.get(p)}`).join(', ')})`;
      });
      const settled = this.rows(
        await this.run(
          em,
          `UPDATE ${this.table(em, K)} AS c SET ${c('status')} = v.status, ${c('output')} = CASE WHEN v.status = 'completed' THEN v.output ELSE c.${c('output')} END, ${c('error')} = v.error, ${c('events')} = ${pgSettledEvents(`c.${c('events')}`, types.get('events') as string)}, ${c('startedAt')} = COALESCE(v.started_at, c.${c('startedAt')}), ${c('finishedAt')} = v.finished_at, ${c('wakeAt')} = NULL FROM (VALUES ${rows.join(', ')}) AS v(run_id, seq, status, output, error, events, started_at, finished_at) WHERE c.${c('runId')} = v.run_id AND c.${c('seq')} = v.seq AND c.${c('status')} = 'pending' AND ${finished} RETURNING ${this.settledColumns(em, 'c.')}`,
          params,
        ),
      );
      const byKey = new Map(
        chunk.map((i) => {
          const s = results[i] as StepResultSettlement;
          return [checkpointKey(s.runId, s.seq), i];
        }),
      );
      for (const raw of settled) {
        const cp = this.checkpointFromRow(em, raw);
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
    const em = this.fork();
    const R = WorkflowRunEntity;
    const c = (prop: string) => this.c(em, R, prop);
    const until = this.bind(em, R, 'lockedUntil', new Date(leaseUntilMs));
    const now = this.bind(em, R, 'lockedUntil', new Date(nowMs));
    const filters = [
      ...(namespace !== undefined ? [namespace] : []),
      ...(this.scope !== undefined ? [this.scope] : []),
    ];
    const where = `${c('status')} = 'pending' AND (${c('lockedUntil')} IS NULL OR ${c('lockedUntil')} <= ?)${filters.map(() => ` AND ${c('namespace')} = ?`).join('')}`;
    const sort = (runs: WorkflowRun[]) =>
      runs.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
    if (this.pg) {
      const out = await this.run(
        em,
        `WITH claimed AS MATERIALIZED (SELECT ${c('id')} AS claimed_id FROM ${this.table(em, R)} WHERE ${where} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT ? FOR UPDATE SKIP LOCKED) UPDATE ${this.table(em, R)} AS r SET ${c('lockedBy')} = ?, ${c('lockedUntil')} = ? FROM claimed WHERE r.${c('id')} = claimed.claimed_id RETURNING r.*`,
        // `?` placeholders bind in order: the CTE's (now, namespace filters, limit) come first.
        [now, ...filters, limit, owner, until],
      );
      return sort(this.rows(out).map((raw) => this.runFromRow(em, raw)));
    }
    if (this.sqlite) {
      // One statement: SQLite runs one writer at a time, so the rows picked are the rows leased.
      const out = await this.run(
        em,
        `UPDATE ${this.table(em, R)} SET ${c('lockedBy')} = ?, ${c('lockedUntil')} = ? WHERE ${c('id')} IN (SELECT ${c('id')} FROM ${this.table(em, R)} WHERE ${where} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT ?) RETURNING *`,
        [owner, until, now, ...filters, limit],
      );
      return sort(this.rows(out).map((raw) => this.runFromRow(em, raw)));
    }
    // MySQL (8.0+): lock the oldest free pending rows, skipping rows another claimer holds, then
    // lease them, in one transaction.
    return em.transactional(async (tx) => {
      const picked = this.rows(
        await this.run(
          tx,
          `SELECT * FROM ${this.table(tx, R)} WHERE ${where} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT ? FOR UPDATE SKIP LOCKED`,
          [now, ...filters, limit],
        ),
      ).map((raw) => this.runFromRow(tx, raw));
      if (picked.length === 0) return [];
      await this.run(
        tx,
        `UPDATE ${this.table(tx, R)} SET ${c('lockedBy')} = ?, ${c('lockedUntil')} = ? WHERE ${c('id')} IN (${picked.map(() => '?').join(', ')})`,
        [owner, until, ...picked.map((run) => run.id)],
        'run',
      );
      return sort(picked.map((run) => ({ ...run, lockedBy: owner, lockedUntil: leaseUntilMs })));
    });
  }
}
