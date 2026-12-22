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
  settleResultsWithPlainCalls,
  singletonAdmissionDenialPatch,
  singletonAdmissionTags,
  singletonClaimantIds,
  TERMINAL_RUN_STATUSES,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';
import {
  Between,
  Brackets,
  type DataSource,
  type EntityManager,
  type EntityMetadata,
  type FindOptionsSelect,
  type FindOptionsWhere,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  Like,
  MoreThan,
  type QueryDeepPartialEntity,
  type Repository,
  type SelectQueryBuilder,
} from 'typeorm';

type ColumnMetadata = EntityMetadata['columns'][number];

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
import { LIFECYCLE_PENDING_LIKE, LIFECYCLE_PENDING_TAG } from './lifecycle-index';
import {
  type DurableSchemaLogger,
  durableColumnResolver,
  durableTableSchema,
  ensureTypeOrmDurableSchema,
} from './schema';

/**
 * Workflows a retention policy never sees: lifecycle registry runs are neither pruned nor counted
 * toward `maxCount`.
 */
const RETENTION_EXCLUDED = [LIFECYCLE_REGISTRY_WORKFLOW];

/** {@link checkpointNameKind} as a SQL expression over the `cp` alias, for selecting and grouping. */
const CHECKPOINT_NAME_KIND_SQL =
  "CASE WHEN cp.name LIKE 'signal:child:%' THEN 'child' WHEN cp.name LIKE 'fan:%' THEN 'folded'" +
  " WHEN cp.name LIKE 'spawn:%' THEN 'spawn' ELSE 'step' END";

/** A {@link TypeOrmStateStore.checkpointStats} row as the driver returns it, before conversion. */
interface RawCheckpointStat {
  group: string | null;
  status: StepCheckpoint['status'];
  nameKind: CheckpointNameKind;
  count: number | string;
  minSeq: number | string;
  maxSeq: number | string;
  minName: string;
  maxName: string;
  minEnqueuedAt: unknown;
  minStartedAt: unknown;
  maxStartedAt: unknown;
  maxFinishedAt: unknown;
  sumAttempts: number | string;
}

// SQLite exposes one transaction connection per DataSource. Share this queue across store wrappers
// so simultaneous async claims cannot issue overlapping BEGIN statements on that connection.
const sqliteSingletonClaims = new WeakMap<DataSource, Promise<void>>();

/** Options for a {@link TypeOrmStateStore}. */
export interface TypeOrmStateStoreOptions {
  /**
   * Where `ensureSchema()` (the boot-time auto-schema) reports a schema repair it actually applied
   * — a missing table, column or index it had to add. Defaults to `console`. NestJS's `Logger`
   * satisfies it.
   */
  schemaLogger?: DurableSchemaLogger | undefined;
  /**
   * MySQL: the largest existing durable table `ensureSchema()` will rebuild for a column type
   * change at boot; bigger ones are logged for you to run out of band. See
   * `blockingAlterRowLimit` on `ensureTypeOrmDurableSchema`.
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
 * TypeORM-backed `StateStore`. Works on any TypeORM driver — Postgres, MySQL, SQLite (tested);
 * timestamps use native datetime columns (MySQL `datetime(6)`) and `wakeAt` is stored as a datetime too.
 */
export class TypeOrmStateStore implements StateStore {
  // The round-trip-saving optional methods, bound per dialect where they save a statement (see
  // `TypeOrmRoundTrips`): Postgres, MySQL and SQLite on better-sqlite3. Any other driver gets the
  // engine's read-then-write calls.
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

  constructor(
    private readonly dataSource: DataSource,
    private readonly options: TypeOrmStateStoreOptions = {},
  ) {
    // Fail at construction when the DataSource is already up (the usual NestJS order), else on the
    // first statement / `ensureSchema()`.
    if (dataSource.isInitialized) this.tableSchema();
    const type = String(dataSource.options.type);
    const dialect =
      type === 'postgres'
        ? 'postgres'
        : type === 'mysql'
          ? 'mysql'
          : type === 'better-sqlite3'
            ? 'sqlite'
            : undefined;
    if (!dialect) return;
    const fast = new TypeOrmRoundTrips(dataSource, dialect, this, () => this.tableSchema());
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

  async ensureSchema(): Promise<void> {
    await ensureTypeOrmDurableSchema(this.dataSource, {
      logger: this.options.schemaLogger,
      blockingAlterRowLimit: this.options.schemaBlockingAlterRowLimit,
      schema: this.options.schema,
    });
  }

  private resolvedSchema?: { schema: string | undefined };

  /** The durable tables' schema (see {@link TypeOrmStateStoreOptions.schema}), resolved once. */
  private tableSchema(): string | undefined {
    this.resolvedSchema ??= { schema: durableTableSchema(this.dataSource, this.options.schema) };
    return this.resolvedSchema.schema;
  }

  private runs() {
    return this.dataSource.getRepository(WorkflowRunEntity);
  }
  private checkpoints() {
    return this.dataSource.getRepository(StepCheckpointEntity);
  }
  private waiters() {
    return this.dataSource.getRepository(SignalWaiterEntity);
  }
  private buffered() {
    return this.dataSource.getRepository(BufferedSignalEntity);
  }
  private bufferedEvents() {
    return this.dataSource.getRepository(BufferedEventEntity);
  }
  private signalIds() {
    return this.dataSource.getRepository(SignalIdEntity);
  }
  private attributes() {
    return this.dataSource.getRepository(RunAttributeEntity);
  }
  private schedules() {
    return this.dataSource.getRepository(ScheduleEntity);
  }

  /** Rewrite a run's normalized attribute rows: delete the old set, insert the current one. Mirrors
   *  the in-memory store's reindex so the side-table always reflects the run's live searchAttributes. */
  private async reindexAttributes(
    runId: string,
    attributes: WorkflowRun['searchAttributes'],
    em?: EntityManager,
  ): Promise<void> {
    const repo = em ? em.getRepository(RunAttributeEntity) : this.attributes();
    await repo.delete({ runId });
    const rows = normalizeAttributeRows(runId, attributes);
    if (rows.length) await repo.insert(rows);
  }

  async tryAdmitSingleton(
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ): Promise<boolean> {
    const previous = sqliteSingletonClaims.get(this.dataSource) ?? Promise.resolve();
    const sqlite = ['sqlite', 'better-sqlite3', 'sqljs'].includes(this.dataSource.options.type);
    let release: (() => void) | undefined;
    if (sqlite) {
      const next = new Promise<void>((resolve) => {
        release = resolve;
      });
      sqliteSingletonClaims.set(
        this.dataSource,
        previous.then(() => next),
      );
      await previous;
    }
    try {
      const where = { workflow, status: In(SINGLETON_ACTIVE_STATUSES) };
      const claimants = sqlite ? [] : await this.singletonClaimants(where, tag);
      return await this.dataSource.transaction(async (em) => {
        const repo = em.getRepository(WorkflowRunEntity);
        // Acquire locks BEFORE taking the admission snapshot: SQLite's single writer lock, or this
        // key's rows in one global order, so claims queue instead of deadlocking.
        if (sqlite) await repo.update(where, { workflow });
        for (let at = 0; at < claimants.length; at += SINGLETON_LOCK_CHUNK) {
          await repo
            .createQueryBuilder('r')
            .select(['r.id'])
            .where('r.id IN (:...ids)', { ids: claimants.slice(at, at + SINGLETON_LOCK_CHUNK) })
            .orderBy('r.id', 'ASC')
            .setLock('pessimistic_write')
            .getMany();
        }
        const runs = (await repo.find({ where })).map(fromRunEntity);
        const tags = singletonAdmissionTags(runs, runId, tag, workflow, limit);
        if (!tags) {
          const patch = singletonAdmissionDenialPatch(runs, runId, tag, workflow, retryWakeAt);
          if (patch)
            await repo.update(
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
        await repo.update({ id: runId }, { tags });
        return true;
      });
    } finally {
      release?.();
    }
  }

  /** Read on the primary: a lagging replica would leave rows out of the lock set. */
  private async singletonClaimants(
    where: FindOptionsWhere<WorkflowRunEntity>,
    tag: string,
  ): Promise<string[]> {
    const runner = this.dataSource.createQueryRunner('master');
    try {
      return singletonClaimantIds(
        await runner.manager
          .getRepository(WorkflowRunEntity)
          .find({ select: { id: true, tags: true }, where, order: { id: 'ASC' } }),
        tag,
      );
    } finally {
      await runner.release();
    }
  }

  async createRun(run: WorkflowRun): Promise<void> {
    // One INSERT: `save` reads the row first and writes it in a transaction, and would overwrite a run
    // that already has this id.
    await this.runs()
      .createQueryBuilder()
      .insert()
      .values(toRunEntity(run) as QueryDeepPartialEntity<WorkflowRunEntity>)
      // Without this, MySQL reads the row back after the insert for its column defaults.
      .updateEntity(false)
      .execute();
    await this.reindexAttributes(run.id, run.searchAttributes);
  }

  async updateRun(runId: string, inputPatch: Partial<WorkflowRun>): Promise<void> {
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) => this.getRun(id))
        : inputPatch;
    // Single UPDATE (no pre-SELECT + save round-trips): map only the patched fields. The query
    // builder still applies the entities' JSON column transformers to the `set` values (as in
    // listRuns/tryLockRun). Preserve the not-found throw any caller may rely on.
    const update = runUpdateSet(patch);
    const result = await this.runs()
      .createQueryBuilder()
      .update()
      .set(update)
      .where({ id: runId })
      .execute();
    if (!result.affected) throw new Error(`run ${runId} not found`);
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
    // The status predicate is part of the UPDATE itself: the database arbitrates the race, and the
    // changed-row count is the answer (a missing row matches nothing).
    const set = runUpdateSet(patch);
    const where = { id: runId, status: In(expectedStatuses) };
    // Nothing to write but (maybe) the attribute side-table: the compare is a read (TypeORM refuses
    // an UPDATE with no values).
    const matched = Object.keys(set).length
      ? ((await this.runs().createQueryBuilder().update().set(set).where(where).execute())
          .affected ?? 0)
      : await this.runs().countBy(where);
    if (!matched) return false;
    if ('searchAttributes' in patch) await this.reindexAttributes(runId, patch.searchAttributes);
    return true;
  }

  async getRun(runId: string): Promise<WorkflowRun | null> {
    const e = await this.runs().findOneBy({ id: runId });
    return e ? fromRunEntity(e) : null;
  }

  async getRuns(runIds: string[]): Promise<WorkflowRun[]> {
    if (runIds.length === 0) return [];
    const rows = await this.runs().find({ where: { id: In([...new Set(runIds)]) } });
    return rows.map(fromRunEntity);
  }

  /** Ids only: which of `runIds` are finished. */
  async listFinishedRunIds(runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const rows = await this.runs().find({
      select: { id: true },
      where: { id: In([...new Set(runIds)]), status: In([...TERMINAL_RUN_STATUSES]) },
    });
    return rows.map((r) => r.id);
  }

  /**
   * The distinct groups the unfinished runs' pending dispatched steps wait on. Two reads, not a join:
   * the planner may take a join as a scan of every checkpoint the store ever kept.
   */
  async listPendingStepGroups(statuses: RunStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const runs = await this.runs().find({
      select: { id: true },
      where: { status: In(statuses) },
    });
    const groups = new Set<string>();
    for (let at = 0; at < runs.length; at += STEP_GROUP_RUNS) {
      const runIds = runs.slice(at, at + STEP_GROUP_RUNS).map((r) => r.id);
      const rows = await this.checkpoints()
        .createQueryBuilder('cp')
        .select('DISTINCT cp.workerGroup', 'group')
        .where({ runId: In(runIds), kind: 'remote', status: 'pending' })
        .getRawMany<{ group: string | null }>();
      for (const row of rows) if (row.group) groups.add(row.group);
    }
    return [...groups];
  }

  async deleteRun(runId: string): Promise<void> {
    // Child rows first, then the run — checkpoints, signal waiters, attribute rows.
    await this.checkpoints().delete({ runId });
    await this.waiters().delete({ runId });
    await this.attributes().delete({ runId });
    await this.runs().delete({ id: runId });
  }

  async deleteRuns(runIds: string[]): Promise<void> {
    if (runIds.length === 0) return;
    // Same cascade as deleteRun, one `IN (...)` per table, atomically.
    await this.dataSource.transaction(async (em) => {
      await em.getRepository(StepCheckpointEntity).delete({ runId: In(runIds) });
      await em.getRepository(SignalWaiterEntity).delete({ runId: In(runIds) });
      await em.getRepository(RunAttributeEntity).delete({ runId: In(runIds) });
      await em.getRepository(WorkflowRunEntity).delete({ id: In(runIds) });
    });
  }

  async pruneTerminalRuns(policy: RetentionPolicy, nowMs: number, limit: number): Promise<number> {
    // Only terminal statuses are ever eligible — a policy naming a live status would race the engine.
    const statuses = policy.statuses.filter((s) => TERMINAL_RUN_STATUSES.includes(s));
    if (statuses.length === 0 || limit <= 0) return 0;
    if (policy.maxAge == null && policy.maxCount == null) return 0;
    // A scoped policy only ever sees (and, for maxCount, counts) the runs its scope matches.
    const scoped = () =>
      this.runQueryBuilder({
        ...(policy.scope ?? {}),
        statuses,
        excludeWorkflows: RETENTION_EXCLUDED,
      })
        .select('r.id', 'id')
        .addSelect('r.tags', 'tags');
    const ids = new Set<string>();
    if (policy.maxAge != null) {
      const cutoff = new Date(nowMs - parseDuration(policy.maxAge));
      const rows: Array<{ id: string; tags: unknown }> = await scoped()
        .andWhere('r.updatedAt < :cutoff', { cutoff })
        .orderBy('r.updatedAt', 'ASC') // oldest first
        .limit(limit)
        .getRawMany();
      // A run whose lifecycle event is still owed is kept until it is published.
      for (const r of rows) if (!retentionKeeps(r.tags)) ids.add(r.id);
    }
    if (policy.maxCount != null && ids.size < limit) {
      // Everything past the newest `maxCount` rows of the scoped status set (skipped by OFFSET).
      const rows: Array<{ id: string; tags: unknown }> = await scoped()
        .orderBy('r.updatedAt', 'DESC')
        .addOrderBy('r.id', 'DESC')
        .limit(limit)
        .offset(policy.maxCount)
        .getRawMany();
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
    const e = await this.checkpoints().findOneBy({ runId, seq });
    return e ? fromCheckpointEntity(e) : null;
  }

  async getCheckpoints(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const unique = [...new Set(seqs)];
    const rows: StepCheckpointEntity[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await this.checkpoints().findBy({ runId, seq: In(unique.slice(at, at + 500)) })),
      );
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointEntity);
  }

  async getCheckpointsForSettle(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const repo = this.checkpoints();
    const select = this.checkpointSelectWithoutInput();
    const unique = [...new Set(seqs)];
    const rows: StepCheckpointEntity[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await repo.find({ select, where: { runId, seq: In(unique.slice(at, at + 500)) } })),
      );
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointEntity);
  }

  /** Every checkpoint property but `input`, for a read that leaves the column out. */
  private checkpointSelectWithoutInput(): FindOptionsSelect<StepCheckpointEntity> {
    const select: Record<string, boolean> = {};
    for (const column of this.checkpoints().metadata.columns) {
      if (column.propertyName !== 'input') select[column.propertyName] = true;
    }
    return select as FindOptionsSelect<StepCheckpointEntity>;
  }

  async saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    // upsert = INSERT ... ON CONFLICT DO UPDATE on the (runId, seq) key — drops the pre-SELECT that
    // `.save()` does on each write. JSON column transformers still apply for upsert.
    const entity = toCheckpointEntity(checkpoint) as QueryDeepPartialEntity<StepCheckpointEntity>;
    await this.checkpoints().upsert(entity, ['runId', 'seq']);
  }

  async saveCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    if (checkpoints.length === 0) return;
    await this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(StepCheckpointEntity);
      for (let at = 0; at < checkpoints.length; at += 500) {
        await repo.upsert(
          checkpoints
            .slice(at, at + 500)
            .map((cp) => toCheckpointEntity(cp) as QueryDeepPartialEntity<StepCheckpointEntity>),
          ['runId', 'seq'],
        );
      }
    });
  }

  async saveCheckpointIfPending(checkpoint: StepCheckpoint): Promise<boolean> {
    return updateIfPending(this.checkpoints(), checkpoint);
  }

  async saveCheckpointsIfPending(checkpoints: StepCheckpoint[]): Promise<boolean[]> {
    if (checkpoints.length === 0) return [];
    // In one transaction: lock the batch's rows that are still `pending`, decide each entry in order
    // against them (an entry that settles a row makes a later entry for it lose), then write each
    // row's last winning entry with one upsert per chunk. A rejection writes nothing.
    return this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(StepCheckpointEntity);
      const pending = new Set((await this.lockPendingCheckpoints(repo, checkpoints, [])).keys());
      const { wrote, writes } = decideIfPending(checkpoints, pending);
      for (let at = 0; at < writes.length; at += 500) {
        await repo.upsert(
          writes.slice(at, at + 500).map(
            (cp) =>
              ({
                ...toCheckpointEntity(cp),
                wakeAt: cp.wakeAt != null ? new Date(cp.wakeAt) : null,
              }) as QueryDeepPartialEntity<StepCheckpointEntity>,
          ),
          ['runId', 'seq'],
        );
      }
      return wrote;
    });
  }

  async settleCheckpointsIfPending(settlements: StepSettlement[]): Promise<boolean[]> {
    if (settlements.length === 0) return [];
    if (settlements.length === 1) {
      // One result (a dispatched step's, the common case): one conditional UPDATE is the
      // compare-and-set, its changed-row count the answer. No transaction, no locking read.
      const s = settlements[0] as StepSettlement;
      const result = await this.checkpoints()
        .createQueryBuilder()
        .update()
        .set({
          status: s.status,
          output: s.output ?? null,
          error: s.error ?? null,
          events: s.events ?? null,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
          // A settled step has no dispatch lease left.
          wakeAt: () => 'NULL',
        } as QueryDeepPartialEntity<StepCheckpointEntity>)
        .where({ runId: s.runId, seq: s.seq, status: 'pending' })
        .execute();
      return [result.affected === 1];
    }
    // Decided like saveCheckpointsIfPending, against the locked `pending` rows. A settlement never
    // leaves its row `pending`, so a row is won by its first entry only. The upsert's insert never
    // happens (the rows exist and are locked): it carries the row's required columns and no `input`,
    // and its conflict branch writes only what a result changes.
    return this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(StepCheckpointEntity);
      const pending = await this.lockPendingCheckpoints(repo, settlements, [
        'name',
        'kind',
        'stepId',
        'attempts',
      ]);
      const wrote: boolean[] = [];
      const rows: QueryDeepPartialEntity<StepCheckpointEntity>[] = [];
      for (const s of settlements) {
        const key = checkpointKey(s.runId, s.seq);
        const row = pending.get(key);
        wrote.push(row !== undefined);
        if (!row) continue;
        pending.delete(key);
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
        } as QueryDeepPartialEntity<StepCheckpointEntity>);
      }
      const column = (property: string) =>
        repo.metadata.findColumnWithPropertyName(property)?.databaseName ?? property;
      for (let at = 0; at < rows.length; at += 500) {
        await repo
          .createQueryBuilder()
          .insert()
          .values(rows.slice(at, at + 500))
          .orUpdate(SETTLED_FIELDS.map(column), ['runId', 'seq'].map(column))
          .execute();
      }
      return wrote;
    });
  }

  /**
   * Lock the rows of `entries` that are still `pending` (`SELECT … FOR UPDATE` in chunks, except on
   * SQLite, whose write transaction already excludes other writers), reading their key and `fields`,
   * keyed by {@link checkpointKey}. Runs inside the caller's transaction.
   */
  private async lockPendingCheckpoints(
    repo: Repository<StepCheckpointEntity>,
    entries: { runId: string; seq: number }[],
    fields: (keyof StepCheckpointEntity & string)[],
  ): Promise<Map<string, StepCheckpointEntity>> {
    const lock = !['sqlite', 'better-sqlite3', 'sqljs'].includes(this.dataSource.options.type);
    const pending = new Map<string, StepCheckpointEntity>();
    for (const [runId, seqs] of seqsByRun(entries)) {
      for (let at = 0; at < seqs.length; at += 500) {
        const query = repo
          .createQueryBuilder('c')
          .select(['c.runId', 'c.seq', ...fields.map((f) => `c.${f}`)])
          .where('c.runId = :runId', { runId })
          .andWhere('c.seq IN (:...seqs)', { seqs: seqs.slice(at, at + 500) })
          .andWhere('c.status = :status', { status: 'pending' });
        if (lock) query.setLock('pessimistic_write');
        for (const row of await query.getMany()) {
          pending.set(checkpointKey(row.runId, row.seq), row);
        }
      }
    }
    return pending;
  }

  async transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (em) =>
      work({
        raw: em,
        saveCheckpoint: async (cp) => {
          await em.getRepository(StepCheckpointEntity).save(toCheckpointEntity(cp));
        },
      }),
    );
  }

  /**
   * The three worker-poll predicates below (recover / pick up / resume timers) each AND in
   * `namespace` when one is given, and omit the predicate entirely when it is `undefined`. Omitting
   * is NOT the same as `namespace IS NULL`: `undefined` means "no restriction" — the operator /
   * control-plane view that legitimately sees every tenant — whereas a NULL-matching predicate would
   * hide every real run behind an empty result while looking correct in a single-tenant test.
   */
  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    const rows = await this.runs().findBy({
      status: In(['running', 'cancelling']),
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
    const now = new Date(nowMs);
    const rows = await this.runs().find({
      where: [
        {
          status: In(['running', 'cancelling']),
          lockedUntil: IsNull(),
          ...(namespace !== undefined ? { namespace } : {}),
        },
        {
          status: In(['running', 'cancelling']),
          lockedUntil: LessThanOrEqual(now),
          ...(namespace !== undefined ? { namespace } : {}),
        },
        // A live lease left by a previous process with the caller's own instance id.
        ...(ownedBy
          ? [
              {
                status: In(['running', 'cancelling']),
                lockedBy: ownedBy.owner,
                lockedUntil: LessThan(new Date(ownedBy.lockedBefore)),
                ...(namespace !== undefined ? { namespace } : {}),
              },
            ]
          : []),
      ],
      order: { createdAt: 'ASC' },
      take: limit,
    });
    return rows.map(fromRunEntity);
  }

  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    const rows = await this.runs().find({
      where: { status: 'pending', ...(namespace !== undefined ? { namespace } : {}) },
      order: { createdAt: 'ASC' }, // FIFO dispatch
      take: limit,
    });
    return rows.map(fromRunEntity);
  }

  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    const rows = await this.runs().find({
      where: {
        status: 'suspended',
        wakeAt: LessThanOrEqual(new Date(nowMs)),
        ...(namespace !== undefined ? { namespace } : {}),
      },
      order: { wakeAt: 'ASC' },
      ...(limit !== undefined ? { take: limit } : {}),
    });
    return rows.map(fromRunEntity);
  }

  async tryLockRun(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    const result = await this.runs()
      .createQueryBuilder()
      .update()
      .set({ lockedBy: owner, lockedUntil: new Date(leaseUntilMs) })
      .where({ id: runId })
      .andWhere(
        new Brackets((qb) =>
          qb
            .where({ lockedUntil: IsNull() })
            .orWhere({ lockedUntil: LessThanOrEqual(new Date(nowMs)) }),
        ),
      )
      .execute();
    return result.affected === 1;
  }

  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    await this.runs().update(owner === undefined ? { id: runId } : { id: runId, lockedBy: owner }, {
      lockedBy: null,
      lockedUntil: () => 'NULL',
    });
  }

  async renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    const result = await this.runs()
      .createQueryBuilder()
      .update()
      .set({ lockedUntil: new Date(leaseUntilMs) })
      .where({ id: runId, lockedBy: owner })
      .execute();
    return result.affected === 1;
  }

  /** A query builder (root alias `r`) carrying the predicates every run query shares —
   *  {@link listRuns} orders + pages it, {@link runFacets} groups it, so a facet count and the page
   *  it labels are always taken over the same set. */
  private runQueryBuilder(query: RunQuery): SelectQueryBuilder<WorkflowRunEntity> {
    // `tags` carries a custom JSON transformer, and TypeORM applies a column transformer's `to()` to
    // FindOperator values too — so a `Like('%"etl"%')` in a plain `where` would be JSON-stringified
    // and corrupt the LIKE pattern. Use the query builder with a raw parameter to bypass that.
    const qb = this.runs().createQueryBuilder('r');
    if (query.workflow) qb.andWhere('r.workflow = :workflow', { workflow: query.workflow });
    // The plural form of each axis: ORed within itself, ANDed with everything else, and an empty set
    // matches nothing — the contract `statuses` already had, spelled the same way (`1 = 0`).
    if (query.workflows)
      qb.andWhere(
        query.workflows.length ? 'r.workflow IN (:...workflows)' : '1 = 0',
        query.workflows.length ? { workflows: query.workflows } : {},
      );
    if (query.excludeWorkflows?.length)
      qb.andWhere('r.workflow NOT IN (:...excludeWorkflows)', {
        excludeWorkflows: query.excludeWorkflows,
      });
    if (query.updatedAfter !== undefined) {
      qb.andWhere('r.updatedAt >= :updatedAfter', { updatedAfter: new Date(query.updatedAfter) });
    }
    if (query.createdBefore !== undefined) {
      qb.andWhere('r.createdAt <= :createdBefore', {
        createdBefore: new Date(query.createdBefore),
      });
    }
    if (query.wakeBefore !== undefined) {
      qb.andWhere('r.wakeAt <= :wakeBefore', { wakeBefore: new Date(query.wakeBefore) });
    }
    // The tenant partition. This is not only a dashboard facet: the engine's execution-timeout sweep
    // finds its in-flight runs through `listRuns({ workflow, status, namespace })`, so without this
    // predicate a namespaced worker would cancel ANOTHER tenant's long-running runs. `undefined`
    // leaves the predicate off = every namespace (the operator view), exactly as in the list methods.
    if (query.namespace !== undefined)
      qb.andWhere('r.namespace = :namespace', { namespace: query.namespace });
    if (query.namespaces)
      qb.andWhere(
        query.namespaces.length ? 'r.namespace IN (:...namespaces)' : '1 = 0',
        query.namespaces.length ? { namespaces: query.namespaces } : {},
      );
    // Which library registered the workflow. Plain equality, so a run whose origin is NULL (created
    // before the column existed, or registered through a path the derivation could not classify)
    // matches NO origin value — it is never folded into a bucket to make the facet look complete.
    // Unknown-origin runs are reachable only with the filter OFF, so "all origins" must stay the
    // default view; a dashboard that filtered by default would make those runs look deleted.
    // `null` asks for exactly that absent bucket, which is how a paginated console offers an
    // "unknown" chip without holding every run in the browser to find them.
    if (query.origin === null) qb.andWhere('r.origin IS NULL');
    else if (query.origin !== undefined)
      qb.andWhere('r.origin = :origin', { origin: query.origin });
    // A set of origins may include `null` (the unattributed bucket), which `IN` cannot carry —
    // `IN (NULL)` is never true — so it becomes its own ORed `IS NULL` branch.
    if (query.origins) {
      const named = query.origins.filter((o): o is string => o !== null);
      const branches: string[] = [];
      if (named.length) branches.push('r.origin IN (:...origins)');
      if (query.origins.some((o) => o === null)) branches.push('r.origin IS NULL');
      qb.andWhere(
        branches.length ? `(${branches.join(' OR ')})` : '1 = 0',
        named.length ? { origins: named } : {},
      );
    }
    // The customer (tenancy matching rule): `null` = runs with no tenant.
    applyTenantWhere(qb, 'r', query);
    if (query.status) qb.andWhere('r.status = :status', { status: query.status });
    if (query.statuses)
      qb.andWhere(
        query.statuses.length ? 'r.status IN (:...statuses)' : '1 = 0',
        query.statuses.length ? { statuses: query.statuses } : {},
      );
    // `tags` is a JSON-text column; match the quoted token so `etl` doesn't match `etl-foo`. NOTE: a
    // leading-wildcard LIKE on JSON text is NOT index-friendly (no B-tree index can serve `%"x"%`), so
    // tag-filtered scans (e.g. singleton admission) are sequential over `durable_runs_workflow_status_idx`'s
    // result set. The `statuses`/`workflow` predicates above bound that scan; if tag scans ever dominate,
    // promote tags to a normalized join table or a JSON/GIN index — a schema change, intentionally not done here.
    // The owed-lifecycle listing's tag goes in as a literal, so Postgres can match its partial index
    // (`durable_runs_lifecycle_pending_idx`) whatever plan it picks; see `lifecycle-index.ts`.
    if (query.tag === LIFECYCLE_PENDING_TAG) qb.andWhere(`r.tags LIKE '${LIFECYCLE_PENDING_LIKE}'`);
    else if (query.tag) qb.andWhere('r.tags LIKE :tagPattern', { tagPattern: `%"${query.tag}"%` });
    if (query.tags) {
      const branches = query.tags.map((_, i) => `r.tags LIKE :tagPattern${i}`);
      qb.andWhere(
        branches.length ? `(${branches.join(' OR ')})` : '1 = 0',
        Object.fromEntries(query.tags.map((t, i) => [`tagPattern${i}`, `%"${t}"%`])),
      );
    }
    // Typed/range attribute predicates push DOWN into SQL: each filter becomes an EXISTS against the
    // normalized `durable_run_attributes` side-table (indexed on (key, numValue)/(key, strValue)), so
    // the DB does the filtering AND the LIMIT/OFFSET — no full scan + in-process filter. ANDed: a run
    // must satisfy every filter, so one EXISTS per filter.
    if (query.attributes?.length) {
      query.attributes.forEach((f, i) => {
        this.applyAttributeExists(qb, f, i);
      });
    }
    return qb;
  }

  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    const qb = this.runQueryBuilder(query);
    qb.orderBy('r.createdAt', 'DESC'); // newest first — recent runs on top in the dashboard
    if (query.limit != null) qb.take(query.limit);
    if (query.offset != null) qb.skip(query.offset);
    const rows = await qb.getMany();
    return rows.map(fromRunEntity);
  }

  async countRuns(query: Omit<RunQuery, 'limit' | 'offset'>): Promise<number> {
    return this.runQueryBuilder(query).getCount();
  }

  /** `GROUP BY status, origin` over the same predicates {@link listRuns} pages — one aggregate, so a
   *  console can show whole-set counts next to a bounded page instead of downloading every run to
   *  count them in the browser. */
  async runFacets(query: RunFacetQuery): Promise<RunFacetRow[]> {
    const rows = await this.runQueryBuilder(query)
      .select('r.status', 'status')
      .addSelect('r.origin', 'origin')
      .addSelect('COUNT(*)', 'count')
      .groupBy('r.status')
      .addGroupBy('r.origin')
      .getRawMany<{ status: RunStatus; origin: string | null; count: number | string }>();
    // Most drivers hand `COUNT(*)` back as a string through `getRawMany`; normalise before merging.
    return mergeRunFacetRows(rows.map((r) => ({ ...r, count: Number(r.count) })));
  }

  /** Distinct values of one filter axis over the same predicates {@link listRuns} pages. A run-table
   *  column is a `GROUP BY` like {@link runFacets}, exact over the whole matching set; the tag and
   *  attribute axes live outside the row (json text / side table) and are counted from a bounded page
   *  of runs instead — see `RunValueFacetOptions.scan`. */
  async runValueFacets(
    axis: RunValueAxis,
    query: RunFacetQuery,
    opts?: RunValueFacetOptions,
  ): Promise<RunValueFacetRow[]> {
    if (!axisIsRunColumn(axis)) {
      const runs = await this.listRuns({ ...query, limit: opts?.scan ?? RUN_VALUE_FACET_SCAN });
      return runValueFacetsFromRuns(runs, axis, opts);
    }
    const rows = await this.runQueryBuilder(query)
      .select(`r.${axis.field}`, 'value')
      .addSelect('COUNT(*)', 'count')
      .groupBy(`r.${axis.field}`)
      .getRawMany<{ value: string | null; count: number | string }>();
    return mergeRunValueFacetRows(
      rows.map((r) => ({ value: r.value ?? null, count: Number(r.count) })),
      opts,
    );
  }

  /** Add one attribute predicate to `qb` as an EXISTS subquery on the side-table. `i` namespaces the
   *  bind params so multiple ANDed filters don't collide. */
  private applyAttributeExists(
    qb: SelectQueryBuilder<WorkflowRunEntity>,
    f: AttributeFilter,
    i: number,
  ): void {
    // One comparison for a scalar op, one per member for `in` — ORed inside the single EXISTS, since
    // `in`'s operands may be of mixed types and so land in different typed columns.
    const comparisons = attributePredicateOperands(f);
    const keyParam = `attrKey${i}`;
    // Resolve the PHYSICAL column names from the entity metadata so this raw subquery tracks the
    // configured naming (canonical snake_case by default) instead of hardcoding camelCase — which
    // would break the EXISTS pushdown the moment the table is snake_case.
    const resolve = durableColumnResolver(this.dataSource);
    const q = this.idQuote();
    const wrap = (name: string) => `${q}${name}${q}`;
    const runIdCol = wrap(resolve('durable_run_attributes', 'runId'));
    const keyCol = wrap(resolve('durable_run_attributes', 'key'));
    const runPkCol = wrap(resolve('durable_workflow_runs', 'id'));
    const schema = this.tableSchema();
    const table =
      schema === undefined
        ? wrap('durable_run_attributes')
        : `${wrap(schema)}.${wrap('durable_run_attributes')}`;
    // `<>` (ne) must also exclude rows where the attribute is absent: the missing-key-never-matches
    // contract (see core matchesAttributes). EXISTS already requires the key row to be present, and a
    // row only exists when the value is non-null, so EXISTS(... <> ...) gives exactly ne-with-present.
    const a = `a${i}`;
    const params: Record<string, unknown> = { [keyParam]: f.key };
    const branches = comparisons.map(({ column, comparator, operand }, j) => {
      const valParam = `attrVal${i}_${j}`;
      params[valParam] = operand;
      return `${a}.${wrap(resolve('durable_run_attributes', column))} ${comparator} :${valParam}`;
    });
    if (branches.length === 0) {
      qb.andWhere('1 = 0');
      return;
    }
    const match = branches.length === 1 ? branches[0] : `(${branches.join(' OR ')})`;
    const sql = `EXISTS (SELECT 1 FROM ${table} ${a} WHERE ${a}.${runIdCol} = r.${runPkCol} AND ${a}.${keyCol} = :${keyParam} AND ${match})`;
    qb.andWhere(sql, params);
  }

  /** The identifier quote char for the active driver (MySQL backtick, others double-quote). */
  private idQuote(): string {
    const type = String(this.dataSource.options.type);
    return type === 'mysql' || type === 'mariadb' || type === 'aurora-mysql' ? '`' : '"';
  }

  // ---- persisted schedules ----------------------------------------------------------------------

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    await this.schedules().save(toScheduleEntity(record));
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const e = await this.schedules().findOneBy({ id });
    return e ? fromScheduleEntity(e) : null;
  }

  /** One conditional UPDATE: the compare-and-set on `next_fire_at` (an exact bigint) is atomic. */
  async updateSchedule(
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ): Promise<boolean> {
    const set: QueryDeepPartialEntity<ScheduleEntity> = {};
    if (patch.namespace !== undefined) set.namespace = patch.namespace;
    if (patch.workflow !== undefined) set.workflow = patch.workflow;
    if (patch.paused !== undefined) set.paused = patch.paused;
    if ('nextFireAt' in patch) set.nextFireAt = patch.nextFireAt ?? null;
    if ('tags' in patch) set.tags = (patch.tags ?? null) as never;
    if (patch.spec !== undefined) set.spec = patch.spec as never;
    if (patch.state !== undefined) set.state = patch.state as never;
    if ('tenantId' in patch) set.tenantId = patch.tenantId ?? null;
    if ('tenantKind' in patch) set.tenantKind = patch.tenantKind ?? null;
    if (patch.updatedAt !== undefined) set.updatedAt = patch.updatedAt;
    if (!Object.keys(set).length) return (await this.getSchedule(id)) !== null;
    const qb = this.schedules().createQueryBuilder().update().set(set).where({ id });
    if (expectedNextFireAt === null) qb.andWhere({ nextFireAt: IsNull() });
    else if (expectedNextFireAt !== undefined) qb.andWhere({ nextFireAt: expectedNextFireAt });
    const result = await qb.execute();
    return (result.affected ?? 0) > 0;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    const result = await this.schedules().delete({ id });
    return (result.affected ?? 0) > 0;
  }

  async listSchedules(query: ScheduleQuery): Promise<ScheduleRecord[]> {
    const qb = this.schedules().createQueryBuilder('s');
    if (query.namespace !== undefined)
      qb.andWhere('s.namespace = :namespace', { namespace: query.namespace });
    if (query.workflow !== undefined)
      qb.andWhere('s.workflow = :workflow', { workflow: query.workflow });
    if (query.paused !== undefined) qb.andWhere('s.paused = :paused', { paused: query.paused });
    if (query.tag !== undefined) qb.andWhere('s.tags LIKE :tag', { tag: `%"${query.tag}"%` });
    applyTenantWhere(qb, 's', query);
    if (query.dueBy !== undefined)
      qb.andWhere('s.paused = :notPaused AND s.nextFireAt <= :dueBy', {
        notPaused: false,
        dueBy: query.dueBy,
      });
    // Soonest-due first, never-firing (NULL) last, id as the stable tie-break.
    qb.orderBy('CASE WHEN s.nextFireAt IS NULL THEN 1 ELSE 0 END', 'ASC')
      .addOrderBy('s.nextFireAt', 'ASC')
      .addOrderBy('s.id', 'ASC');
    if (query.limit != null) qb.take(query.limit);
    if (query.offset != null) qb.skip(query.offset);
    return (await qb.getMany()).map(fromScheduleEntity);
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const rows = await this.checkpoints().find({ where: { runId }, order: { seq: 'ASC' } });
    return rows.map(fromCheckpointEntity);
  }

  async listCheckpointsForReplay(runId: string): Promise<StepCheckpoint[]> {
    const repo = this.checkpoints();
    const rows = await repo.find({
      select: this.checkpointSelectWithoutInput(),
      where: { runId },
      order: { seq: 'ASC' },
    });
    // An open or failed step keeps its input; read by seq, so a row settled since is still filled.
    const open = rows.filter((row) => row.status !== 'completed').map((row) => row.seq);
    const inputs = new Map<number, unknown>();
    for (let at = 0; at < open.length; at += 500) {
      const found = await repo.find({
        select: { seq: true, input: true },
        where: { runId, seq: In(open.slice(at, at + 500)) },
      });
      for (const row of found) inputs.set(row.seq, row.input);
    }
    return rows.map((row) => fromCheckpointEntity({ ...row, input: inputs.get(row.seq) ?? null }));
  }

  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    const e = await this.checkpoints().findOne({ where: { runId, name }, order: { seq: 'DESC' } });
    return e ? fromCheckpointEntity(e) : undefined;
  }

  async hasCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<boolean> {
    if (statuses.length === 0) return false;
    const row = await this.checkpoints()
      .createQueryBuilder('cp')
      .select('cp.seq', 'seq')
      .where({ runId, seq: Between(fromSeq, toSeq), status: In(statuses) })
      .orderBy('cp.seq', 'DESC')
      .limit(1)
      .getRawOne<{ seq: number }>();
    return row !== undefined;
  }

  async countCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<number> {
    if (statuses.length === 0) return 0;
    // A plain `COUNT(*)` over the `(runId, seq)` primary key; `Repository.count` would emit a
    // `COUNT(DISTINCT …)` over the composite key instead.
    const row = await this.checkpoints()
      .createQueryBuilder('cp')
      .select('COUNT(*)', 'count')
      .where({ runId, seq: Between(fromSeq, toSeq), status: In(statuses) })
      .getRawOne<{ count: number | string }>();
    return Number(row?.count ?? 0);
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
    const runId = In([...new Set(runIds)]);
    const rows = await this.checkpoints().find({
      where: prefixes.map((p) => ({ runId, name: Like(`${p}%`) })),
      order: { seq: 'ASC' },
    });
    // `LIKE` reads `_` and `%` in the prefix as wildcards, so it can match more than the prefix: keep
    // only the exact matches.
    return rows.filter((r) => prefixes.some((p) => r.name.startsWith(p))).map(fromCheckpointEntity);
  }

  /** `GROUP BY parallelGroup, status, nameKind` over one run's checkpoints — one aggregate, so a run
   *  detail draws a wide fan from a few bucket rows instead of loading every member. The `CASE` is
   *  {@link checkpointNameKind} in SQL, and the date aggregates are hydrated through the driver the
   *  way an entity read hydrates the column, so a bucket compares equal to the in-memory reference. */
  async checkpointStats(
    runId: string,
    opts?: { group?: string | undefined },
  ): Promise<CheckpointStat[]> {
    const qb = this.checkpoints()
      .createQueryBuilder('cp')
      .select('cp.parallelGroup', 'group')
      .addSelect('cp.status', 'status')
      .addSelect(CHECKPOINT_NAME_KIND_SQL, 'nameKind')
      .addSelect('COUNT(*)', 'count')
      .addSelect('MIN(cp.seq)', 'minSeq')
      .addSelect('MAX(cp.seq)', 'maxSeq')
      .addSelect('MIN(cp.name)', 'minName')
      .addSelect('MAX(cp.name)', 'maxName')
      // `listCheckpoints` reads a row without `enqueuedAt` as enqueued when it started.
      .addSelect('MIN(COALESCE(cp.enqueuedAt, cp.startedAt))', 'minEnqueuedAt')
      .addSelect('MIN(cp.startedAt)', 'minStartedAt')
      .addSelect('MAX(cp.startedAt)', 'maxStartedAt')
      .addSelect('MAX(cp.finishedAt)', 'maxFinishedAt')
      .addSelect('SUM(cp.attempts)', 'sumAttempts')
      .where('cp.runId = :runId', { runId });
    if (opts?.group !== undefined) qb.andWhere('cp.parallelGroup = :group', { group: opts.group });
    const rows = await qb
      .groupBy('cp.parallelGroup')
      .addGroupBy('cp.status')
      .addGroupBy(CHECKPOINT_NAME_KIND_SQL)
      .getRawMany<RawCheckpointStat>();
    // A raw aggregate skips entity hydration: drivers hand COUNT/SUM back as strings, and a date
    // aggregate as whatever the driver yields for that column (an ISO-ish string on SQLite).
    const dateColumn = this.dataSource
      .getMetadata(StepCheckpointEntity)
      .findColumnWithPropertyName('startedAt');
    const toDate = (raw: unknown): Date =>
      dateColumn
        ? this.dataSource.driver.prepareHydratedValue(raw, dateColumn)
        : new Date(raw as string);
    return rows.map((r) => ({
      group: r.group ?? null,
      status: r.status,
      nameKind: r.nameKind,
      count: Number(r.count),
      minSeq: Number(r.minSeq),
      maxSeq: Number(r.maxSeq),
      minName: r.minName,
      maxName: r.maxName,
      minEnqueuedAt: toDate(r.minEnqueuedAt),
      minStartedAt: toDate(r.minStartedAt),
      maxStartedAt: toDate(r.maxStartedAt),
      maxFinishedAt: toDate(r.maxFinishedAt),
      sumAttempts: Number(r.sumAttempts),
    }));
  }

  /** One run's checkpoints matching `query`, in `seq` order and paged in SQL — the read the run
   *  detail uses for a fan's failures, its folded checkpoints and one page of members. An empty
   *  `statuses`/`namePrefixes` matches nothing; an empty `excludeGroups` excludes nothing. */
  async queryCheckpoints(runId: string, query: CheckpointQuery): Promise<StepCheckpoint[]> {
    if (query.statuses?.length === 0 || query.namePrefixes?.length === 0) return [];
    const qb = this.checkpoints().createQueryBuilder('cp').where('cp.runId = :runId', { runId });
    if (query.group !== undefined) qb.andWhere('cp.parallelGroup = :group', { group: query.group });
    // `NOT IN` is never true for NULL, so ungrouped rows need their own branch to be kept.
    if (query.excludeGroups?.length) {
      qb.andWhere('(cp.parallelGroup IS NULL OR cp.parallelGroup NOT IN (:...excludeGroups))', {
        excludeGroups: query.excludeGroups,
      });
    }
    if (query.statuses) qb.andWhere('cp.status IN (:...statuses)', { statuses: query.statuses });
    if (query.namePrefixes) {
      // Escaped, so a prefix is matched literally (as `startsWith`) rather than as a LIKE pattern.
      const prefixes = query.namePrefixes.map((p) => `${p.replace(/[!%_]/g, '!$&')}%`);
      const branches = prefixes.map((_, i) => `cp.name LIKE :namePrefix${i} ESCAPE '!'`);
      qb.andWhere(
        `(${branches.join(' OR ')})`,
        Object.fromEntries(prefixes.map((p, i) => [`namePrefix${i}`, p])),
      );
    }
    qb.orderBy('cp.seq', 'ASC');
    if (query.offset != null) qb.offset(query.offset);
    // MySQL has no OFFSET without LIMIT, so an open-ended page gets an unreachable limit.
    if (query.limit != null || query.offset != null) {
      qb.limit(query.limit ?? Number.MAX_SAFE_INTEGER);
    }
    return (await qb.getMany()).map(fromCheckpointEntity);
  }

  async putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    // One upsert. `save` reads the row, then inserts or updates it in a transaction of its own: two
    // runs starting to wait on one token at once both read none, and one of them failed.
    await this.waiters().upsert(
      {
        token: waiter.token,
        runId: waiter.runId,
        seq: waiter.seq,
        parallelGroup: waiter.parallelGroup ?? null,
      },
      ['token'],
    );
  }

  async listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    const sqlite = ['sqlite', 'better-sqlite3', 'sqljs'].includes(this.dataSource.options.type);
    const end = sqlite ? prefixEnd(prefix) : undefined;
    // A query builder: the `And` operator a `find` would need is not in every TypeORM of the peer range.
    const query = this.waiters()
      .createQueryBuilder('w')
      .where('w.token LIKE :like', { like: `${prefix}%` });
    if (end !== undefined) query.andWhere('w.token >= :prefix AND w.token < :end', { prefix, end });
    const rows = await query.getMany();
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
    await this.dataSource.transaction(async (em) => {
      await em.getRepository(SignalWaiterEntity).upsert(
        entries.map(({ waiter }) => ({
          token: waiter.token,
          runId: waiter.runId,
          seq: waiter.seq,
          parallelGroup: waiter.parallelGroup ?? null,
        })),
        ['token'],
      );
      await em.getRepository(StepCheckpointEntity).upsert(
        entries.map(
          ({ checkpoint }) =>
            toCheckpointEntity(checkpoint) as QueryDeepPartialEntity<StepCheckpointEntity>,
        ),
        ['runId', 'seq'],
      );
    });
  }

  async compactCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const checkpoints = em.getRepository(StepCheckpointEntity);
      await checkpoints.delete({ runId, seq: Between(fromSeq, toSeq) });
      await checkpoints.upsert(
        toCheckpointEntity(into) as QueryDeepPartialEntity<StepCheckpointEntity>,
        ['runId', 'seq'],
      );
    });
  }

  async listSignalWaitersByRun(runIds: string[]): Promise<SignalWaiter[]> {
    if (runIds.length === 0) return [];
    const rows = await this.waiters().find({ where: { runId: In(runIds) } });
    return rows.map((e) => ({
      token: e.token,
      runId: e.runId,
      seq: e.seq,
      parallelGroup: e.parallelGroup ?? undefined,
    }));
  }

  async hasSignalWaiter(runId: string, tokenPrefix: string): Promise<boolean> {
    // `LIKE` reads `_`/`%` in the prefix as wildcards (and ignores case on some dialects), so a hit is
    // confirmed in JS; only a pattern match that is not a real prefix match pays for the full read.
    const where = { runId, token: Like(`${tokenPrefix}%`) };
    const first = await this.waiters().findOne({ where, select: { token: true } });
    if (!first) return false;
    if (first.token.startsWith(tokenPrefix)) return true;
    const rows = await this.waiters().find({ where, select: { token: true } });
    return rows.some((r) => r.token.startsWith(tokenPrefix));
  }

  async takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    // The delete's affected count decides who took it, so two concurrent signals never both get the
    // waiter. One that loses reads again: the row is gone, or another waiter's by now.
    for (;;) {
      const e = await this.waiters().findOneBy({ token });
      if (!e) return null;
      const { runId, seq } = e;
      const deleted = await this.waiters().delete({ token, runId, seq });
      if (deleted.affected !== 1) continue;
      return {
        token: e.token,
        runId: e.runId,
        seq: e.seq,
        parallelGroup: e.parallelGroup ?? undefined,
      };
    }
  }

  async removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    // Exact-match delete (token AND runId AND seq) — a plain `delete({ token })` would remove
    // whatever row currently owns the token, even if a different run has since claimed it.
    await this.waiters().delete({ token: waiter.token, runId: waiter.runId, seq: waiter.seq });
  }

  async bufferSignal(token: string, payload: unknown): Promise<void> {
    await this.buffered().save({ token, payload: payload ?? null });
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
      const e = await this.buffered().findOne({
        where: { token: In(unique) },
        order: { id: 'ASC' },
      });
      if (!e) return null;
      const deleted = await this.buffered().delete({ id: e.id });
      if (deleted.affected === 1) return { token: e.token, payload: e.payload ?? undefined };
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
      try {
        await this.signalIds().insert({ token, signalId: id, expiresAt });
        return true;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
      const taken = await this.signalIds().update(
        { token, signalId: id, expiresAt: LessThanOrEqual(nowMs) },
        { expiresAt },
      );
      if (taken.affected === 1) return true;
      if (await this.signalIds().exists({ where: { token, signalId: id } })) return false;
    }
  }

  async releaseSignalId(token: string, id: string): Promise<void> {
    await this.signalIds().delete({ token, signalId: id });
  }

  async deleteExpiredSignalIds(nowMs: number, limit: number): Promise<number> {
    const rows = await this.signalIds().find({
      select: { token: true, signalId: true },
      where: { expiresAt: LessThanOrEqual(nowMs) },
      take: limit,
    });
    if (rows.length === 0) return 0;
    // The IN pairs can cross-match other rows, but only expired ones, which are doomed anyway.
    const result = await this.signalIds().delete({
      token: In([...new Set(rows.map((r) => r.token))]),
      signalId: In([...new Set(rows.map((r) => r.signalId))]),
      expiresAt: LessThanOrEqual(nowMs),
    });
    return result.affected ?? rows.length;
  }

  async listBufferedSignals(
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ): Promise<BufferedSignalRow[]> {
    const rows = await this.buffered().find({
      where: {
        token: Like(`${tokenPrefix}%`),
        ...(afterId !== undefined ? { id: MoreThan(Number(afterId)) } : {}),
      },
      order: { id: 'ASC' },
      take: limit,
    });
    // `LIKE` reads `_`/`%` as wildcards and may ignore case: keep only the real prefix matches.
    return rows
      .filter((r) => r.token.startsWith(tokenPrefix))
      .map((r) => ({ id: String(r.id), token: r.token, payload: r.payload ?? undefined }));
  }

  async deleteBufferedSignals(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.buffered().delete({ id: In(ids.map(Number)) });
  }

  async bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    await this.bufferedEvents().save({
      id: input.id,
      name: input.name,
      payload: input.payload ?? null,
      publishedAt: new Date(input.publishedAt),
    });
  }

  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    const rows = await this.bufferedEvents().find({
      where: { name },
      order: { publishedAt: 'ASC' }, // oldest first
      take: limit,
    });
    return rows.map((e) => ({
      id: e.id,
      payload: e.payload ?? undefined,
      publishedAt: e.publishedAt.getTime(),
    }));
  }

  async removeBufferedEvent(id: string): Promise<boolean> {
    const result = await this.bufferedEvents().delete({ id });
    return result.affected === 1;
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

function toRunEntity(run: WorkflowRun): WorkflowRunEntity {
  return {
    id: run.id,
    workflow: run.workflow,
    workflowVersion: run.workflowVersion,
    status: run.status,
    input: run.input ?? null,
    output: run.output ?? null,
    error: run.error ?? null,
    ...(run.wakeAt == null ? {} : { wakeAt: new Date(run.wakeAt) }),
    lockedBy: run.lockedBy ?? null,
    ...(run.lockedUntil == null ? {} : { lockedUntil: new Date(run.lockedUntil) }),
    awaitingDecisionTaskId: run.awaitingDecisionTaskId ?? null,
    ...(run.recoveryAttempts === undefined ? {} : { recoveryAttempts: run.recoveryAttempts }),
    tags: run.tags ?? null,
    searchAttributes: run.searchAttributes ?? null,
    priority: run.priority ?? null,
    // An absent namespace is persisted as `'default'` (what the core `WorkflowRun.namespace` docblock
    // promises), so the column is always a value a worker can match on — the opposite of `origin`
    // below, where NULL is the only honest answer.
    namespace: run.namespace || 'default', // '' is the default pool too
    // Absent origin stays SQL NULL — "unknown", never coerced into a real-looking library name.
    origin: run.origin ?? null,
    tenantId: run.tenantId ?? null,
    tenantKind: run.tenantKind ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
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
    wakeAt: e.wakeAt == null ? undefined : e.wakeAt.getTime(),
    lockedBy: e.lockedBy ?? undefined,
    lockedUntil: e.lockedUntil == null ? undefined : e.lockedUntil.getTime(),
    awaitingDecisionTaskId: e.awaitingDecisionTaskId ?? undefined,
    recoveryAttempts: e.recoveryAttempts ?? undefined,
    tags: e.tags ?? undefined,
    searchAttributes: e.searchAttributes ?? undefined,
    priority: e.priority ?? undefined,
    // Reported verbatim. A row can only be NULL here if the column was added by hand without the
    // `'default'` back-fill the schema helper applies, and reading it back as `'default'` would then
    // LIE: the row would claim a namespace that its own SQL predicate does not match.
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

function toCheckpointEntity(cp: StepCheckpoint): StepCheckpointEntity {
  return {
    runId: cp.runId,
    seq: cp.seq,
    name: cp.name,
    kind: cp.kind,
    stepId: cp.stepId,
    status: cp.status,
    input: cp.input ?? null,
    output: cp.output ?? null,
    error: cp.error ?? null,
    events: cp.events ?? null,
    attempts: cp.attempts,
    workerGroup: cp.workerGroup ?? null,
    parallelGroup: cp.parallelGroup ?? null,
    // Always present, null when unset: an upsert leaves a column it is not given as stored, so a
    // checkpoint saved without its `wakeAt` (a lease cleared, a timeout settled) must write NULL.
    wakeAt: cp.wakeAt == null ? null : new Date(cp.wakeAt),
    enqueuedAt: cp.enqueuedAt,
    startedAt: cp.startedAt,
    finishedAt: cp.finishedAt,
  };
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
    wakeAt: e.wakeAt == null ? undefined : e.wakeAt.getTime(),
    // Older rows predate enqueuedAt; treat the worker start as enqueue time (queue-wait reads zero).
    enqueuedAt: e.enqueuedAt ?? e.startedAt,
    startedAt: e.startedAt,
    finishedAt: e.finishedAt,
  };
}

/**
 * `tenantId` / `tenantIds` on `alias.tenantId`; `null` = no tenant. `IN (NULL)` is never true, so the
 * no-tenant bucket is its own ORed `IS NULL` branch, as for `origins`. An empty set matches nothing.
 */
function applyTenantWhere(
  qb: { andWhere(where: string, params?: Record<string, unknown>): unknown },
  alias: string,
  query: { tenantId?: string | null | undefined; tenantIds?: Array<string | null> | undefined },
): void {
  if (query.tenantId === null) qb.andWhere(`${alias}.tenantId IS NULL`);
  else if (query.tenantId !== undefined)
    qb.andWhere(`${alias}.tenantId = :tenantId`, { tenantId: query.tenantId });
  if (query.tenantIds) {
    const named = query.tenantIds.filter((t): t is string => t !== null);
    const branches: string[] = [];
    if (named.length) branches.push(`${alias}.tenantId IN (:...tenantIds)`);
    if (query.tenantIds.some((t) => t === null)) branches.push(`${alias}.tenantId IS NULL`);
    qb.andWhere(
      branches.length ? `(${branches.join(' OR ')})` : '1 = 0',
      named.length ? { tenantIds: named } : {},
    );
  }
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

function fromScheduleEntity(e: ScheduleEntity): ScheduleRecord {
  return {
    id: e.id,
    namespace: e.namespace,
    workflow: e.workflow,
    // SQLite/MySQL hand a boolean column back as 0/1.
    paused: Boolean(e.paused),
    nextFireAt: e.nextFireAt == null ? null : Number(e.nextFireAt),
    ...(e.tags ? { tags: e.tags } : {}),
    spec: e.spec ?? {},
    state: e.state ?? {},
    ...(e.tenantId != null ? { tenantId: e.tenantId } : {}),
    ...(e.tenantKind != null ? { tenantKind: e.tenantKind } : {}),
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/**
 * One conditional UPDATE: the `status = 'pending'` predicate is the compare, the affected-row count
 * the answer. A missing row matches nothing, so it is never created.
 */
/** The UPDATE `set` for a run patch: only the patched fields, mapped to their columns. */
function runUpdateSet(patch: Partial<WorkflowRun>): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  if ('workflow' in patch) update.workflow = patch.workflow;
  if ('workflowVersion' in patch) update.workflowVersion = patch.workflowVersion;
  if ('status' in patch) update.status = patch.status;
  if ('input' in patch) update.input = patch.input ?? null;
  if ('output' in patch) update.output = patch.output ?? null;
  if ('error' in patch) update.error = patch.error ?? null;
  if ('wakeAt' in patch) update.wakeAt = patch.wakeAt == null ? null : new Date(patch.wakeAt);
  if ('lockedBy' in patch) update.lockedBy = patch.lockedBy ?? null;
  if ('lockedUntil' in patch)
    update.lockedUntil = patch.lockedUntil == null ? null : new Date(patch.lockedUntil);
  if ('awaitingDecisionTaskId' in patch)
    update.awaitingDecisionTaskId = patch.awaitingDecisionTaskId ?? null;
  if ('recoveryAttempts' in patch) update.recoveryAttempts = patch.recoveryAttempts;
  if ('tags' in patch) update.tags = patch.tags ?? null;
  if ('searchAttributes' in patch) update.searchAttributes = patch.searchAttributes ?? null;
  if ('priority' in patch) update.priority = patch.priority ?? null;
  // A patch that clears the namespace still lands on `'default'`, never NULL — the column is the
  // isolation predicate, and a NULL there would match no worker's namespace at all.
  if ('namespace' in patch) update.namespace = patch.namespace || 'default';
  if ('origin' in patch) update.origin = patch.origin ?? null;
  if ('tenantId' in patch) update.tenantId = patch.tenantId ?? null;
  if ('tenantKind' in patch) update.tenantKind = patch.tenantKind ?? null;
  if ('createdAt' in patch) update.createdAt = patch.createdAt;
  if ('updatedAt' in patch) update.updatedAt = patch.updatedAt;
  return update;
}

/** `checkpoints`' distinct seqs, by run. */
/** The checkpoint columns a step's result writes (see `settleCheckpointsIfPending`); `wakeAt` is
 *  cleared, since a settled step has no dispatch lease left. */
const SETTLED_FIELDS = ['status', 'output', 'error', 'events', 'startedAt', 'finishedAt', 'wakeAt'];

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

async function updateIfPending(
  repo: Repository<StepCheckpointEntity>,
  checkpoint: StepCheckpoint,
): Promise<boolean> {
  const { runId, seq, ...data } = toCheckpointEntity(checkpoint);
  const set: QueryDeepPartialEntity<StepCheckpointEntity> = {
    ...(data as QueryDeepPartialEntity<StepCheckpointEntity>),
    wakeAt: checkpoint.wakeAt != null ? new Date(checkpoint.wakeAt) : () => 'NULL',
  };
  for (const key of Object.keys(set) as (keyof typeof set)[]) {
    if (set[key] === undefined) delete set[key];
  }
  const result = await repo
    .createQueryBuilder()
    .update()
    .set(set)
    .where({ runId, seq, status: 'pending' })
    .execute();
  return (result.affected ?? 0) > 0;
}

/** `listPendingStepGroups`: how many runs' checkpoints one read covers. */
const STEP_GROUP_RUNS = 500;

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

/** Whether `err` is the driver's duplicate-key error (Postgres, MySQL/MariaDB, SQLite). */
function isUniqueViolation(err: unknown): boolean {
  const driverError = (err as { driverError?: unknown } | null)?.driverError ?? err;
  const e = driverError as { code?: unknown; errno?: unknown } | null;
  const code = String(e?.code ?? '');
  return (
    code === '23505' ||
    code === 'ER_DUP_ENTRY' ||
    e?.errno === 1062 ||
    code.startsWith('SQLITE_CONSTRAINT')
  );
}

/**
 * The optional round-trip-saving `StateStore` methods, as raw SQL on the entities' own tables and
 * columns (names from the metadata, so a custom column naming holds), with values bound and rows
 * hydrated by TypeORM's driver exactly as its repositories do. Postgres gets each in one statement
 * (`RETURNING`); MySQL, which has none, gets the ones that still save a statement there.
 */
class TypeOrmRoundTrips {
  private readonly pg: boolean;
  private readonly sqlite: boolean;
  /** The checkpoint columns' actual Postgres types (what the schema created), read once. */
  private cpTypes?: Promise<Map<string, string>>;

  constructor(
    private readonly ds: DataSource,
    dialect: 'postgres' | 'mysql' | 'sqlite',
    /** The store itself, whose batched plain calls settle a MySQL batch. */
    private readonly store: StateStore,
    /** The durable tables' schema, resolved by the store. */
    private readonly schema: () => string | undefined,
  ) {
    this.pg = dialect === 'postgres';
    this.sqlite = dialect === 'sqlite';
  }

  private get runs(): EntityMetadata {
    return this.ds.getMetadata(WorkflowRunEntity);
  }

  private get cps(): EntityMetadata {
    return this.ds.getMetadata(StepCheckpointEntity);
  }

  private get events(): EntityMetadata {
    return this.ds.getMetadata(BufferedEventEntity);
  }

  /**
   * The ids `listBufferedEvents(name, limit)` lists, as a scalar subquery aggregating them: a
   * Postgres array, a MySQL or SQLite JSON array. `name` and `limit` are the placeholders given.
   */
  private eventIdsAgg(name: string, limit: string): string {
    const e = this.events;
    const id = this.c(e, 'id');
    const picked = `SELECT ${id} FROM ${this.table(e)} WHERE ${this.c(e, 'name')} = ${name} ORDER BY ${this.c(e, 'publishedAt')}, ${id} LIMIT ${limit}`;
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
    const r = this.runs;
    const until = this.c(r, 'lockedUntil');
    const lock = `UPDATE ${this.table(r)} SET ${this.c(r, 'lockedBy')} = ${this.p(1)}, ${until} = ${this.p(2)} WHERE ${this.c(r, 'id')} = ${this.p(3)} AND (${until} IS NULL OR ${until} <= ${this.p(4)})`;
    const params = [
      owner,
      this.bind(r, 'lockedUntil', new Date(leaseUntilMs)),
      runId,
      this.bind(r, 'lockedUntil', new Date(nowMs)),
    ];
    let raw: Record<string, unknown> | undefined;
    if (this.pg || this.sqlite) {
      [raw] = this.rows(
        await this.ds.query(
          `${lock} RETURNING *, ${this.eventIdsAgg(this.p(5), this.p(6))} AS __event_ids`,
          [...params, eventName, eventLimit],
        ),
      );
    } else {
      // MySQL: no RETURNING, so the lock and then the read, which takes the ids along.
      const locked = (await this.ds.query(lock, params)) as { affectedRows?: number };
      if (!locked?.affectedRows) return null;
      [raw] = this.rows(
        await this.ds.query(
          `SELECT r.*, ${this.eventIdsAgg('?', '?')} AS __event_ids FROM ${this.table(r)} AS r WHERE r.${this.c(r, 'id')} = ?`,
          [eventName, eventLimit, runId],
        ),
      );
    }
    if (!raw) return null;
    return {
      run: fromRunEntity(this.hydrate<WorkflowRunEntity>(r, raw)),
      eventIds: this.list(raw.__event_ids).map(String),
    };
  }

  async listEventIdsAndSettledSeqs(
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ): Promise<{ eventIds: string[]; settledSeqs: number[] }> {
    const k = this.cps;
    let settled = this.pg ? `'{}'::integer[]` : `'[]'`;
    const params: unknown[] = [eventName, eventLimit];
    if (seqs.length > 0) {
      const marks = seqs.map((_, i) => this.p(4 + i)).join(', ');
      const picked = `SELECT ${this.c(k, 'seq')} FROM ${this.table(k)} WHERE ${this.c(k, 'runId')} = ${this.p(3)} AND ${this.c(k, 'seq')} IN (${marks}) AND ${this.c(k, 'status')} IN ('completed', 'failed')`;
      settled = this.pg
        ? `ARRAY(${picked})`
        : this.sqlite
          ? `(SELECT json_group_array(${this.c(k, 'seq')}) FROM (${picked}) AS picked)`
          : `(SELECT JSON_ARRAYAGG(picked.${this.c(k, 'seq')}) FROM (${picked}) AS picked)`;
      params.push(runId, ...seqs);
    }
    const [raw] = this.rows(
      await this.ds.query(
        `SELECT ${this.eventIdsAgg(this.p(1), this.p(2))} AS event_ids, ${settled} AS settled`,
        params,
      ),
    );
    return {
      eventIds: this.list(raw?.event_ids).map(String),
      settledSeqs: this.list(raw?.settled).map(Number),
    };
  }

  /**
   * The Postgres type to cast a `VALUES` parameter of checkpoint `property` to: the column's actual
   * type in the database (a `timestamptz` the schema helper created, or a `timestamp` from
   * `synchronize`), so the value converts exactly as the repository's own writes convert it.
   */
  private async cpType(property: string): Promise<string> {
    this.cpTypes ??= this.ds
      .query(
        this.schema() === undefined
          ? 'SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema()'
          : 'SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = $1 AND table_schema = $2',
        this.schema() === undefined ? [this.cps.tableName] : [this.cps.tableName, this.schema()],
      )
      .then((rows: { name: string; type: string }[]) => new Map(rows.map((r) => [r.name, r.type])));
    const column = this.col(this.cps, property);
    return (await this.cpTypes).get(column.databaseName) ?? this.ds.driver.normalizeType(column);
  }

  private q(name: string): string {
    return this.pg ? `"${name.replace(/"/g, '""')}"` : `\`${name.replace(/`/g, '``')}\``;
  }

  private p(i: number): string {
    return this.pg ? `$${i}` : '?';
  }

  private col(meta: EntityMetadata, property: string): ColumnMetadata {
    const column = meta.findColumnWithPropertyName(property);
    if (!column) throw new Error(`no column for ${property}`);
    return column;
  }

  private c(meta: EntityMetadata, property: string): string {
    return this.q(this.col(meta, property).databaseName);
  }

  private table(meta: EntityMetadata): string {
    const schema = this.schema();
    return schema === undefined
      ? this.q(meta.tableName)
      : `${this.q(schema)}.${this.q(meta.tableName)}`;
  }

  /** `value` as the driver binds it for `property` (transformers and type conversion included). */
  private bind(meta: EntityMetadata, property: string, value: unknown): unknown {
    if (value == null) return null;
    return this.ds.driver.preparePersistentValue(value, this.col(meta, property));
  }

  /** A raw row as the repository would hydrate it; a column the row lacks reads `null`. */
  private hydrate<T>(meta: EntityMetadata, raw: Record<string, unknown>): T {
    const entity: Record<string, unknown> = {};
    for (const column of meta.columns) {
      const value = raw[column.databaseName];
      entity[column.propertyName] =
        value === undefined ? null : this.ds.driver.prepareHydratedValue(value, column);
    }
    return entity as T;
  }

  /** Rows of a statement: Postgres `UPDATE … RETURNING` comes back as `[rows, count]`. */
  private rows(out: unknown): Record<string, unknown>[] {
    if (Array.isArray(out) && Array.isArray(out[0])) return out[0] as Record<string, unknown>[];
    return Array.isArray(out) ? (out as Record<string, unknown>[]) : [];
  }

  private cpColumns(withInput: boolean): ColumnMetadata[] {
    return this.cps.columns.filter((c) => withInput || c.propertyName !== 'input');
  }

  async tryLockRunAndGet(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    const r = this.runs;
    const until = this.c(r, 'lockedUntil');
    const out = await this.ds.query(
      `UPDATE ${this.table(r)} SET ${this.c(r, 'lockedBy')} = ${this.p(1)}, ${until} = ${this.p(2)} WHERE ${this.c(r, 'id')} = ${this.p(3)} AND (${until} IS NULL OR ${until} <= ${this.p(4)}) RETURNING *`,
      [
        owner,
        this.bind(r, 'lockedUntil', new Date(leaseUntilMs)),
        runId,
        this.bind(r, 'lockedUntil', new Date(nowMs)),
      ],
    );
    const [row] = this.rows(out);
    return row ? fromRunEntity(this.hydrate<WorkflowRunEntity>(r, row)) : null;
  }

  async insertCheckpointIfAbsent(checkpoint: StepCheckpoint): Promise<boolean> {
    const entity = toCheckpointEntity(checkpoint) as unknown as Record<string, unknown>;
    const columns = this.cps.columns;
    const names = columns.map((c) => this.q(c.databaseName)).join(', ');
    const values = columns.map((c) => this.bind(this.cps, c.propertyName, entity[c.propertyName]));
    const marks = columns.map((_, i) => this.p(i + 1)).join(', ');
    const insert = `INSERT INTO ${this.table(this.cps)} (${names}) VALUES (${marks})`;
    if (this.pg || this.sqlite) {
      const key = `${this.c(this.cps, 'runId')}, ${this.c(this.cps, 'seq')}`;
      const out = await this.ds.query(
        `${insert} ON CONFLICT (${key}) DO NOTHING RETURNING ${this.c(this.cps, 'seq')}`,
        values,
      );
      return this.rows(out).length === 1;
    }
    try {
      await this.ds.query(insert, values);
      return true;
    } catch (err) {
      const driver = (err as { driverError?: { errno?: number; code?: string } }).driverError;
      if (driver?.errno === 1062 || driver?.code === 'ER_DUP_ENTRY') return false;
      throw err;
    }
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
        out[only] = await this.settleOneSqlite(this.ds, results[only] as StepResultSettlement);
        return out;
      }
      await this.ds.transaction(async (em) => {
        for (const i of sent) {
          out[i] = await this.settleOneSqlite(em, results[i] as StepResultSettlement);
        }
      });
      return out;
    }
    if (!this.pg) {
      // MySQL: one result is one conditional UPDATE and a read of the row; a batch goes through
      // the store's batched calls, a fixed number of statements however wide it is.
      if (sent.length > 1) return settleResultsWithPlainCalls(this.store, results);
      const only = sent[0] as number;
      out[only] = await this.settleOneMysql(results[only] as StepResultSettlement);
      return out;
    }
    const k = this.cps;
    const r = this.runs;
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
      await Promise.all(props.map(async (prop) => [prop, await this.cpType(prop)] as const)),
    );
    const type = (property: string) => types.get(property) as string;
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
          this.bind(k, 'output', s.status === 'completed' ? s.output : null),
          this.bind(k, 'error', s.error),
          this.bind(k, 'events', s.events),
          this.bind(k, 'startedAt', s.startedAt),
          this.bind(k, 'finishedAt', s.finishedAt),
        );
        const p = (j: number) => `$${n + j}`;
        return `(${p(1)}::${type('runId')}, ${p(2)}::${type('seq')}, ${p(3)}::${type('status')}, ${p(4)}::${type('output')}, ${p(5)}::${type('error')}, ${p(6)}::${type('events')}, ${p(7)}::${type('startedAt')}, ${p(8)}::${type('finishedAt')})`;
      });
      const c = (prop: string) => this.c(k, prop);
      const returning = this.cpColumns(false)
        .map((col) => `c.${this.q(col.databaseName)}`)
        .join(', ');
      const settled = this.rows(
        await this.ds.query(
          `UPDATE ${this.table(k)} AS c SET ${c('status')} = v.status, ${c('output')} = CASE WHEN v.status = 'completed' THEN v.output ELSE c.${c('output')} END, ${c('error')} = v.error, ${c('events')} = ${pgSettledEvents(`c.${c('events')}`, type('events'))}, ${c('startedAt')} = COALESCE(v.started_at, c.${c('startedAt')}), ${c('finishedAt')} = v.finished_at, ${c('wakeAt')} = NULL FROM (VALUES ${rows.join(', ')}) AS v(run_id, seq, status, output, error, events, started_at, finished_at) WHERE c.${c('runId')} = v.run_id AND c.${c('seq')} = v.seq AND c.${c('status')} = 'pending' AND NOT EXISTS (SELECT 1 FROM ${this.table(r)} AS r WHERE r.${this.c(r, 'id')} = c.${c('runId')} AND r.${this.c(r, 'status')} IN ('cancelled', 'completed')) RETURNING ${returning}`,
          values,
        ),
      );
      const byKey = new Map(
        chunk.map((i) => {
          const s = results[i] as StepResultSettlement;
          return [checkpointKey(s.runId, s.seq), i];
        }),
      );
      for (const raw of settled) {
        const cp = fromCheckpointEntity(this.hydrate<StepCheckpointEntity>(k, raw));
        const i = byKey.get(checkpointKey(cp.runId, cp.seq));
        if (i !== undefined) out[i] = cp;
      }
    }
    return out;
  }

  /**
   * One result settled on SQLite: the conditional UPDATE, returning the row without its input. The
   * events merge as `mergeSettledEvents` merges them, on the JSON text the column stores: the
   * stored array's text, then the result's; the result's when either side is not an array.
   */
  private async settleOneSqlite(
    q: Pick<DataSource, 'query'>,
    s: StepResultSettlement,
  ): Promise<StepCheckpoint | null> {
    const k = this.cps;
    const r = this.runs;
    const c = (prop: string) => this.c(k, prop);
    const sets = [`${c('status')} = ?`, `${c('error')} = ?`, `${c('finishedAt')} = ?`];
    const values: unknown[] = [
      s.status,
      this.bind(k, 'error', s.error),
      this.bind(k, 'finishedAt', s.finishedAt),
    ];
    sets.push(`${c('wakeAt')} = NULL`);
    if (s.status === 'completed') {
      sets.push(`${c('output')} = ?`);
      values.push(this.bind(k, 'output', s.output));
    }
    if (s.startedAt) {
      sets.push(`${c('startedAt')} = ?`);
      values.push(this.bind(k, 'startedAt', s.startedAt));
    }
    const events = s.events as unknown;
    if (events != null) {
      const ev = c('events');
      const text = this.bind(k, 'events', events);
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
    const returning = this.cpColumns(false)
      .map((col) => this.q(col.databaseName))
      .join(', ');
    const [row] = this.rows(
      await q.query(
        `UPDATE ${this.table(k)} SET ${sets.join(', ')} WHERE ${c('runId')} = ? AND ${c('seq')} = ? AND ${c('status')} = 'pending' AND NOT EXISTS (SELECT 1 FROM ${this.table(r)} AS r WHERE r.${this.c(r, 'id')} = ${this.table(k)}.${c('runId')} AND r.${this.c(r, 'status')} IN ('cancelled', 'completed')) RETURNING ${returning}`,
        [...values, s.runId, s.seq],
      ),
    );
    return row ? fromCheckpointEntity(this.hydrate<StepCheckpointEntity>(k, row)) : null;
  }

  private async settleOneMysql(s: StepResultSettlement): Promise<StepCheckpoint | null> {
    const k = this.cps;
    const r = this.runs;
    const c = (prop: string) => `c.${this.c(k, prop)}`;
    const done = s.status === 'completed';
    const result = (await this.ds.query(
      `UPDATE ${this.table(k)} AS c SET ${c('status')} = ?, ${c('output')} = ${done ? '?' : c('output')}, ${c('error')} = ?, ${c('events')} = ${mysqlSettledEvents(c('events'))}, ${c('startedAt')} = COALESCE(?, ${c('startedAt')}), ${c('finishedAt')} = ?, ${c('wakeAt')} = NULL WHERE ${c('runId')} = ? AND ${c('seq')} = ? AND ${c('status')} = 'pending' AND NOT EXISTS (SELECT 1 FROM ${this.table(r)} AS r WHERE r.${this.c(r, 'id')} = ${c('runId')} AND r.${this.c(r, 'status')} IN ('cancelled', 'completed'))`,
      [
        s.status,
        ...(done ? [this.bind(k, 'output', s.output)] : []),
        this.bind(k, 'error', s.error),
        ...Array.from({ length: 4 }, () => this.bind(k, 'events', s.events)),
        this.bind(k, 'startedAt', s.startedAt),
        this.bind(k, 'finishedAt', s.finishedAt),
        s.runId,
        s.seq,
      ],
    )) as { affectedRows?: number };
    if (!result?.affectedRows) return null;
    const list = this.cpColumns(false)
      .map((col) => this.q(col.databaseName))
      .join(', ');
    const [row] = this.rows(
      await this.ds.query(
        `SELECT ${list} FROM ${this.table(k)} WHERE ${this.c(k, 'runId')} = ? AND ${this.c(k, 'seq')} = ?`,
        [s.runId, s.seq],
      ),
    );
    return row ? fromCheckpointEntity(this.hydrate<StepCheckpointEntity>(k, row)) : null;
  }

  async claimPendingRuns(
    limit: number,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    namespace?: string,
  ): Promise<WorkflowRun[]> {
    if (limit <= 0) return [];
    const r = this.runs;
    const c = (prop: string) => this.c(r, prop);
    const until = this.bind(r, 'lockedUntil', new Date(leaseUntilMs));
    const now = this.bind(r, 'lockedUntil', new Date(nowMs));
    const sort = (runs: WorkflowRun[]) =>
      runs.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
    if (this.pg) {
      const ns = namespace !== undefined ? ` AND ${c('namespace')} = $5` : '';
      const out = await this.ds.query(
        `WITH claimed AS MATERIALIZED (SELECT ${c('id')} AS claimed_id FROM ${this.table(r)} WHERE ${c('status')} = 'pending' AND (${c('lockedUntil')} IS NULL OR ${c('lockedUntil')} <= $3)${ns} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT $4 FOR UPDATE SKIP LOCKED) UPDATE ${this.table(r)} AS r SET ${c('lockedBy')} = $1, ${c('lockedUntil')} = $2 FROM claimed WHERE r.${c('id')} = claimed.claimed_id RETURNING r.*`,
        [owner, until, now, limit, ...(namespace !== undefined ? [namespace] : [])],
      );
      return sort(this.rows(out).map((raw) => fromRunEntity(this.hydrate(r, raw))));
    }
    if (this.sqlite) {
      // One statement: SQLite runs one writer at a time, so the rows picked are the rows leased.
      const ns = namespace !== undefined ? ` AND ${c('namespace')} = ?` : '';
      const out = await this.ds.query(
        `UPDATE ${this.table(r)} SET ${c('lockedBy')} = ?, ${c('lockedUntil')} = ? WHERE ${c('id')} IN (SELECT ${c('id')} FROM ${this.table(r)} WHERE ${c('status')} = 'pending' AND (${c('lockedUntil')} IS NULL OR ${c('lockedUntil')} <= ?)${ns} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT ?) RETURNING *`,
        [owner, until, now, ...(namespace !== undefined ? [namespace] : []), limit],
      );
      return sort(this.rows(out).map((raw) => fromRunEntity(this.hydrate(r, raw))));
    }
    // MySQL (8.0+): lock the oldest free pending rows, skipping rows another claimer holds, then
    // lease them, in one transaction.
    return this.ds.transaction(async (em) => {
      const ns = namespace !== undefined ? ` AND ${c('namespace')} = ?` : '';
      const picked = this.rows(
        await em.query(
          `SELECT * FROM ${this.table(r)} WHERE ${c('status')} = 'pending' AND (${c('lockedUntil')} IS NULL OR ${c('lockedUntil')} <= ?)${ns} ORDER BY ${c('createdAt')}, ${c('id')} LIMIT ? FOR UPDATE SKIP LOCKED`,
          [now, ...(namespace !== undefined ? [namespace] : []), limit],
        ),
      ).map((raw) => fromRunEntity(this.hydrate(r, raw)));
      if (picked.length === 0) return [];
      await em.query(
        `UPDATE ${this.table(r)} SET ${c('lockedBy')} = ?, ${c('lockedUntil')} = ? WHERE ${c('id')} IN (${picked.map(() => '?').join(', ')})`,
        [owner, until, ...picked.map((run) => run.id)],
      );
      return sort(picked.map((run) => ({ ...run, lockedBy: owner, lockedUntil: leaseUntilMs })));
    });
  }
}
