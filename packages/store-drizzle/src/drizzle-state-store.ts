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
  type SignalWaiter,
  type StateStore,
  type StepCheckpoint,
  type StepError,
  type StepEvent,
  type StepResultSettlement,
  type StepSettlement,
  singletonAdmissionDenialPatch,
  singletonAdmissionTags,
  TERMINAL_RUN_STATUSES,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';
import {
  and,
  asc,
  type Column,
  desc,
  eq,
  exists,
  getTableColumns,
  getTableName,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
  type Table,
} from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import {
  bufferedEvents,
  bufferedSignals,
  DEFAULT_NAMESPACE,
  durableSchedules,
  runAttributes,
  signalIds,
  signalWaiters,
  stepCheckpoints,
  workflowRuns,
} from './schema';
import { SqliteHotPath } from './sqlite-hot-path';
import { TableCodec } from './table-codec';
import { withTenantColumnsHint } from './tenant-columns';

/**
 * Workflows a retention policy never sees: lifecycle registry runs are neither pruned nor counted
 * toward `maxCount`.
 */
const RETENTION_EXCLUDED = [LIFECYCLE_REGISTRY_WORKFLOW];

type RunRow = typeof workflowRuns.$inferSelect;
type CheckpointRow = typeof stepCheckpoints.$inferSelect;
type DrizzleSqlite = BaseSQLiteDatabase<'sync' | 'async', unknown>;

/**
 * The tenant-isolation predicate on the runs table, shared by every namespace-scoped path: the
 * worker's pick-up (`listPendingRuns`), recovery (`listIncompleteRuns`), timer resume
 * (`listDueTimers`) and timeout sweep (`listRuns({ namespace })`, issued by `engine.sweepTimeouts`).
 *
 * `undefined` means NO RESTRICTION — the operator / control-plane view spanning every tenant — and
 * NOT "namespace IS NULL". Returning an `IS NULL` predicate there would pass a single-tenant test
 * and hide every run in production.
 *
 * A request for `'default'` also matches rows where the column is NULL. Those exist only in a
 * database that adopted this column with a bare `ADD COLUMN namespace TEXT` instead of the
 * `NOT NULL DEFAULT 'default'` form `./schema` prescribes — rows written before the column existed,
 * which ran in the default namespace, so the default worker is precisely who should see them.
 * Without this they would be invisible to EVERY worker: pending forever, and silently. It cannot
 * leak across tenants, because any other namespace is plain equality, which NULL never satisfies.
 */
/** OR a set of conditions, where an EMPTY set means "matches nothing" rather than "no restriction" —
 *  which is what every plural {@link RunQuery} predicate promises, and what dropping the clause (as
 *  `and(...)` does with `undefined`) would silently invert into "matches everything". */
function anyOf(conditions: (SQL | undefined)[]): SQL {
  const present = conditions.filter((c): c is SQL => c !== undefined);
  return present.length ? (or(...present) as SQL) : sql`1 = 0`;
}

/** `tenantId` / `tenantIds` predicates on a `tenant_id` column; `null` = no tenant (`IS NULL`). */
function tenantFilters(
  column: Column,
  query: { tenantId?: string | null | undefined; tenantIds?: Array<string | null> | undefined },
): (SQL | undefined)[] {
  const one = (id: string | null) => (id === null ? isNull(column) : eq(column, id));
  return [
    query.tenantId !== undefined ? one(query.tenantId) : undefined,
    query.tenantIds ? anyOf(query.tenantIds.map(one)) : undefined,
  ];
}

function namespaceFilter(namespace?: string) {
  if (namespace === undefined) return undefined;
  // The default pool folds in legacy NULL rows and legacy '' rows (an engine configured with
  // `namespace: ''` before '' was normalised to 'default').
  if (namespace === DEFAULT_NAMESPACE || namespace === '')
    return or(
      eq(workflowRuns.namespace, DEFAULT_NAMESPACE),
      eq(workflowRuns.namespace, ''),
      isNull(workflowRuns.namespace),
    );
  return eq(workflowRuns.namespace, namespace);
}

/**
 * Drizzle (SQLite / libSQL) `StateStore`. Pass a drizzle db built with `./schema`. Timestamps are
 * epoch-ms integers (SQLite's 64-bit integers hold them fine). For Postgres or MySQL, use the
 * MikroORM, TypeORM or Prisma adapter.
 */
export interface DrizzleStateStoreOptions {
  /**
   * Not supported: SQLite has no schemas. Setting it throws at construction, so a config meant for
   * Postgres never runs against SQLite with its tables somewhere else.
   */
  schema?: string | undefined;
}

export class DrizzleStateStore implements StateStore {
  /** Constant SQL on prepared statements for the per-step statements, on better-sqlite3. */
  private readonly hot: SqliteHotPath | undefined;

  constructor(
    private readonly db: DrizzleSqlite,
    options: DrizzleStateStoreOptions = {},
  ) {
    this.hot = SqliteHotPath.for(db);
    if (options.schema !== undefined) {
      throw new Error(
        `[nestjs-durable] store-drizzle: the schema option (${JSON.stringify(options.schema)}) is not supported on SQLite, which has no schemas. Remove it, or use DrizzlePgStateStore from '@dudousxd/nestjs-durable-store-drizzle/pg'.`,
      );
    }
  }

  async tryAdmitSingleton(
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ): Promise<boolean> {
    // Keep the callback synchronous on better-sqlite3; libSQL returns promises from run/all.
    return this.db.transaction((tx) => {
      const where = and(
        eq(workflowRuns.workflow, workflow),
        inArray(workflowRuns.status, SINGLETON_ACTIVE_STATUSES),
      );
      const claim = (rows: RunRow[]): boolean | Promise<boolean> => {
        const runs = rows.map(fromRunRow);
        const tags = singletonAdmissionTags(runs, runId, tag, workflow, limit);
        if (!tags) {
          const patch = singletonAdmissionDenialPatch(runs, runId, tag, workflow, retryWakeAt);
          if (!patch) return false;
          const parked = tx
            .update(workflowRuns)
            .set(toRunPatch(patch))
            .where(eq(workflowRuns.id, runId))
            .run();
          return parked instanceof Promise ? parked.then(() => false) : false;
        }
        const written = tx
          .update(workflowRuns)
          .set({ tags })
          .where(eq(workflowRuns.id, runId))
          .run();
        return written instanceof Promise ? written.then(() => true) : true;
      };
      const read = (): boolean | Promise<boolean> => {
        const rows = tx.select().from(workflowRuns).where(where).all();
        return rows instanceof Promise ? rows.then(claim) : claim(rows);
      };
      // First acquire SQLite's write lock, then read; never upgrade a stale read transaction.
      const locked = tx.update(workflowRuns).set({ workflow }).where(where).run();
      return locked instanceof Promise ? locked.then(read) : read();
    });
  }

  async createRun(run: WorkflowRun): Promise<void> {
    if (this.hot && normalizeAttributeRows(run.id, run.searchAttributes).length === 0) {
      this.hot.run(HOT.INSERT_RUN, RUNS.encodeRow(toRunRow(run)));
      this.hot.run(HOT.CLEAR_ATTRIBUTES, [run.id]);
      return;
    }
    await this.db.insert(workflowRuns).values(toRunRow(run));
    await this.reindexAttributes(run.id, run.searchAttributes);
  }

  async updateRun(runId: string, inputPatch: Partial<WorkflowRun>): Promise<void> {
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? await clearTerminalSingletonAdmission(runId, inputPatch, (id) => this.getRun(id))
        : inputPatch;
    const row = toRunPatch(patch);
    // Drizzle throws on `.set({})`; skip the UPDATE when no mapped column actually changed.
    if (Object.keys(row).length)
      await this.db.update(workflowRuns).set(row).where(eq(workflowRuns.id, runId));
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
    const row = toRunPatch(patch);
    if (!Object.keys(row).length) {
      // Nothing to write but (maybe) the attribute side-table: the compare is a read.
      const current = await this.getRun(runId);
      if (!current || !expectedStatuses.includes(current.status)) return false;
    } else {
      // One conditional UPDATE: the status predicate is the compare, the changed-row count the
      // answer, and a missing row matches nothing.
      if (this.hot) {
        const keys = Object.keys(row);
        const changed = this.hot.run(
          `UPDATE ${T_RUNS} SET ${keys.map((k) => `${RUNS.name(k)} = ?`).join(', ')} WHERE "id" = ? AND "status" IN (${expectedStatuses.map(() => '?').join(', ')})`,
          [
            ...keys.map((k) => RUNS.encode(k, (row as Record<string, unknown>)[k])),
            runId,
            ...expectedStatuses,
          ],
        );
        if (changed === 0) return false;
        if ('searchAttributes' in patch)
          await this.reindexAttributes(runId, patch.searchAttributes);
        return true;
      }
      const result = await this.db
        .update(workflowRuns)
        .set(row)
        .where(and(eq(workflowRuns.id, runId), inArray(workflowRuns.status, expectedStatuses)));
      // better-sqlite3 reports `changes`, libSQL `rowsAffected`.
      const { changes, rowsAffected } = result as { changes?: number; rowsAffected?: number };
      if ((changes ?? rowsAffected ?? 0) === 0) return false;
    }
    if ('searchAttributes' in patch) await this.reindexAttributes(runId, patch.searchAttributes);
    return true;
  }

  /** Rewrite a run's normalized attribute rows: delete the old set, insert the current one. Mirrors
   *  the in-memory store's reindex so the side-table always reflects the run's live searchAttributes. */
  private async reindexAttributes(
    runId: string,
    attributes: WorkflowRun['searchAttributes'],
  ): Promise<void> {
    await this.db.delete(runAttributes).where(eq(runAttributes.runId, runId));
    const rows = normalizeAttributeRows(runId, attributes);
    if (rows.length) await this.db.insert(runAttributes).values(rows);
  }

  async getRun(runId: string): Promise<WorkflowRun | null> {
    if (this.hot) {
      const [raw] = this.hot.all(HOT.SELECT_RUN, [runId]);
      return raw ? fromRunRow(RUNS.decode(raw)) : null;
    }
    const rows = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    return rows[0] ? fromRunRow(rows[0]) : null;
  }

  async getRuns(runIds: string[]): Promise<WorkflowRun[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(workflowRuns)
      .where(inArray(workflowRuns.id, [...new Set(runIds)]));
    return rows.map(fromRunRow);
  }

  /** Ids only: which of `runIds` are finished. */
  async listFinishedRunIds(runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          inArray(workflowRuns.id, [...new Set(runIds)]),
          inArray(workflowRuns.status, [...TERMINAL_RUN_STATUSES]),
        ),
      );
    return rows.map((r) => r.id);
  }

  /**
   * The distinct groups the unfinished runs' pending dispatched steps wait on. Two reads, not a join:
   * the planner may take a join as a scan of every checkpoint the store ever kept.
   */
  async listPendingStepGroups(statuses: RunStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const runs = await this.db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(inArray(workflowRuns.status, statuses));
    const groups = new Set<string>();
    for (let at = 0; at < runs.length; at += STEP_GROUP_RUNS) {
      const runIds = runs.slice(at, at + STEP_GROUP_RUNS).map((r) => r.id);
      const rows = await this.db
        .selectDistinct({ group: stepCheckpoints.workerGroup })
        .from(stepCheckpoints)
        .where(
          and(
            inArray(stepCheckpoints.runId, runIds),
            eq(stepCheckpoints.kind, 'remote'),
            eq(stepCheckpoints.status, 'pending'),
          ),
        );
      for (const row of rows) if (row.group) groups.add(row.group);
    }
    return [...groups];
  }

  async deleteRun(runId: string): Promise<void> {
    // Child rows first, then the run — checkpoints, signal waiters, attribute rows.
    await this.db.delete(stepCheckpoints).where(eq(stepCheckpoints.runId, runId));
    await this.db.delete(signalWaiters).where(eq(signalWaiters.runId, runId));
    await this.db.delete(runAttributes).where(eq(runAttributes.runId, runId));
    await this.db.delete(workflowRuns).where(eq(workflowRuns.id, runId));
  }

  async deleteRuns(runIds: string[]): Promise<void> {
    if (runIds.length === 0) return;
    // Same cascade as deleteRun, one `IN (...)` per table. Not wrapped in `db.transaction`: on the
    // synchronous better-sqlite3 driver it cannot take the async callback (see `transaction` below).
    await this.db.delete(stepCheckpoints).where(inArray(stepCheckpoints.runId, runIds));
    await this.db.delete(signalWaiters).where(inArray(signalWaiters.runId, runIds));
    await this.db.delete(runAttributes).where(inArray(runAttributes.runId, runIds));
    await this.db.delete(workflowRuns).where(inArray(workflowRuns.id, runIds));
  }

  async pruneTerminalRuns(policy: RetentionPolicy, nowMs: number, limit: number): Promise<number> {
    // Only terminal statuses are ever eligible — a policy naming a live status would race the engine.
    const statuses = policy.statuses.filter((s) => TERMINAL_RUN_STATUSES.includes(s));
    if (statuses.length === 0 || limit <= 0) return 0;
    if (policy.maxAge == null && policy.maxCount == null) return 0;
    // A scoped policy only ever sees (and, for maxCount, counts) the runs its scope matches.
    const scoped = this.runFilters({
      ...(policy.scope ?? {}),
      statuses,
      excludeWorkflows: RETENTION_EXCLUDED,
    });
    const ids = new Set<string>();
    if (policy.maxAge != null) {
      const cutoff = nowMs - parseDuration(policy.maxAge);
      const rows = await this.db
        .select({ id: workflowRuns.id, tags: workflowRuns.tags })
        .from(workflowRuns)
        .where(and(...scoped, lt(workflowRuns.updatedAt, cutoff)))
        .orderBy(asc(workflowRuns.updatedAt)) // oldest first
        .limit(limit);
      // A run whose lifecycle event is still owed is kept until it is published.
      for (const r of rows) if (!retentionKeeps(r.tags)) ids.add(r.id);
    }
    if (policy.maxCount != null && ids.size < limit) {
      // Everything past the newest `maxCount` rows of the scoped status set (skipped by OFFSET).
      const rows = await this.db
        .select({ id: workflowRuns.id, tags: workflowRuns.tags })
        .from(workflowRuns)
        .where(and(...scoped))
        .orderBy(desc(workflowRuns.updatedAt), desc(workflowRuns.id))
        .limit(limit)
        .offset(policy.maxCount);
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
    const rows = await this.db
      .select()
      .from(stepCheckpoints)
      .where(and(eq(stepCheckpoints.runId, runId), eq(stepCheckpoints.seq, seq)))
      .limit(1);
    return rows[0] ? fromCheckpointRow(rows[0]) : null;
  }

  async getCheckpoints(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const unique = [...new Set(seqs)];
    const rows: (typeof stepCheckpoints.$inferSelect)[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await this.db
          .select()
          .from(stepCheckpoints)
          .where(
            and(
              eq(stepCheckpoints.runId, runId),
              inArray(stepCheckpoints.seq, unique.slice(at, at + 500)),
            ),
          )),
      );
    }
    return rows.sort((a, b) => a.seq - b.seq).map(fromCheckpointRow);
  }

  async getCheckpointsForSettle(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    const unique = [...new Set(seqs)];
    const { input: _input, ...columns } = getTableColumns(stepCheckpoints);
    const rows: Omit<typeof stepCheckpoints.$inferSelect, 'input'>[] = [];
    for (let at = 0; at < unique.length; at += 500) {
      rows.push(
        ...(await this.db
          .select(columns)
          .from(stepCheckpoints)
          .where(
            and(
              eq(stepCheckpoints.runId, runId),
              inArray(stepCheckpoints.seq, unique.slice(at, at + 500)),
            ),
          )),
      );
    }
    return rows
      .sort((a, b) => a.seq - b.seq)
      .map((row) => fromCheckpointRow({ ...row, input: null }));
  }

  async saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    const row = toCheckpointRow(checkpoint);
    if (this.hot) {
      this.hot.run(HOT.UPSERT_CHECKPOINT, CPS.encodeRow(row));
      return;
    }
    await this.db
      .insert(stepCheckpoints)
      .values(row)
      .onConflictDoUpdate({ target: [stepCheckpoints.runId, stepCheckpoints.seq], set: row });
  }

  async saveCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    if (checkpoints.length === 0) return;
    // Keep the callback synchronous on better-sqlite3; libSQL returns promises from run. Chunks stay
    // well under SQLite's bound-parameter limit (a checkpoint row binds ~20).
    await this.db.transaction((tx) => {
      const runFrom = (at: number): undefined | Promise<undefined> => {
        if (at >= checkpoints.length) return undefined;
        const done = tx
          .insert(stepCheckpoints)
          .values(checkpoints.slice(at, at + 100).map(toCheckpointRow))
          .onConflictDoUpdate({
            target: [stepCheckpoints.runId, stepCheckpoints.seq],
            set: excludedSet(stepCheckpoints),
          })
          .run();
        return done instanceof Promise ? done.then(() => runFrom(at + 100)) : runFrom(at + 100);
      };
      return runFrom(0);
    });
  }

  async saveCheckpointIfPending(checkpoint: StepCheckpoint): Promise<boolean> {
    // One conditional UPDATE: the `status = 'pending'` predicate is the compare, the changed-row
    // count the answer, and a missing row matches nothing, so it is never created.
    const { runId, seq, ...set } = toCheckpointRow(checkpoint);
    const result = await this.db
      .update(stepCheckpoints)
      .set(set)
      .where(
        and(
          eq(stepCheckpoints.runId, runId),
          eq(stepCheckpoints.seq, seq),
          eq(stepCheckpoints.status, 'pending'),
        ),
      );
    // better-sqlite3 reports `changes`, libSQL `rowsAffected`.
    const { changes, rowsAffected } = result as { changes?: number; rowsAffected?: number };
    return (changes ?? rowsAffected ?? 0) > 0;
  }

  async saveCheckpointsIfPending(checkpoints: StepCheckpoint[]): Promise<boolean[]> {
    if (checkpoints.length === 0) return [];
    let wrote: boolean[] = [];
    // In one transaction: read the batch's rows that are still `pending`, decide each entry in order
    // against them (an entry that settles a row makes a later entry for it lose), then write each
    // row's last winning entry with one upsert per chunk. SQLite runs one writing transaction at a
    // time, so nothing settles a row between the read and the write. The callback stays synchronous
    // on better-sqlite3; libSQL returns promises.
    await this.db.transaction((tx) => {
      const pending = new Set<string>();
      const steps: Array<() => unknown> = [];
      for (const [runId, seqs] of seqsByRun(checkpoints)) {
        for (let at = 0; at < seqs.length; at += 400) {
          const chunk = seqs.slice(at, at + 400);
          steps.push(() => {
            const rows = tx
              .select({ runId: stepCheckpoints.runId, seq: stepCheckpoints.seq })
              .from(stepCheckpoints)
              .where(
                and(
                  eq(stepCheckpoints.runId, runId),
                  inArray(stepCheckpoints.seq, chunk),
                  eq(stepCheckpoints.status, 'pending'),
                ),
              )
              .all() as unknown;
            const add = (found: { runId: string; seq: number }[]) => {
              for (const row of found) pending.add(checkpointKey(row.runId, row.seq));
            };
            return rows instanceof Promise
              ? rows.then(add)
              : add(rows as { runId: string; seq: number }[]);
          });
        }
      }
      steps.push(() => {
        const decided = decideIfPending(checkpoints, pending);
        wrote = decided.wrote;
        const writes: Array<() => unknown> = [];
        for (let at = 0; at < decided.writes.length; at += 100) {
          const chunk = decided.writes.slice(at, at + 100);
          writes.push(() =>
            tx
              .insert(stepCheckpoints)
              .values(chunk.map(toCheckpointRow))
              .onConflictDoUpdate({
                target: [stepCheckpoints.runId, stepCheckpoints.seq],
                set: excludedSet(stepCheckpoints),
              })
              .run(),
          );
        }
        return inSequence(writes);
      });
      return inSequence(steps);
    });
    return wrote;
  }

  async settleCheckpointsIfPending(settlements: StepSettlement[]): Promise<boolean[]> {
    if (settlements.length === 0) return [];
    const wrote: boolean[] = [];
    // Decided like saveCheckpointsIfPending, against the rows still `pending`. A settlement never
    // leaves its row `pending`, so a row is won by its first entry only. The upsert's insert never
    // happens (the rows exist, and no other writer runs in between): it carries the row's required
    // columns and no `input`, and its conflict branch writes only what a result changes.
    await this.db.transaction((tx) => {
      type Pending = Pick<CheckpointRow, 'runId' | 'seq' | 'name' | 'kind' | 'stepId' | 'attempts'>;
      const pending = new Map<string, Pending>();
      const steps: Array<() => unknown> = [];
      for (const [runId, seqs] of seqsByRun(settlements)) {
        for (let at = 0; at < seqs.length; at += 400) {
          const chunk = seqs.slice(at, at + 400);
          steps.push(() => {
            const rows = tx
              .select({
                runId: stepCheckpoints.runId,
                seq: stepCheckpoints.seq,
                name: stepCheckpoints.name,
                kind: stepCheckpoints.kind,
                stepId: stepCheckpoints.stepId,
                attempts: stepCheckpoints.attempts,
              })
              .from(stepCheckpoints)
              .where(
                and(
                  eq(stepCheckpoints.runId, runId),
                  inArray(stepCheckpoints.seq, chunk),
                  eq(stepCheckpoints.status, 'pending'),
                ),
              )
              .all() as unknown;
            const add = (found: Pending[]) => {
              for (const row of found) pending.set(checkpointKey(row.runId, row.seq), row);
            };
            return rows instanceof Promise ? rows.then(add) : add(rows as Pending[]);
          });
        }
      }
      steps.push(() => {
        const rows: (typeof stepCheckpoints.$inferInsert)[] = [];
        for (const s of settlements) {
          const key = checkpointKey(s.runId, s.seq);
          const row = pending.get(key);
          wrote.push(row !== undefined);
          if (!row) continue;
          pending.delete(key);
          rows.push({
            ...row,
            status: s.status,
            output: s.output ?? null,
            error: s.error ?? null,
            events: s.events ?? null,
            startedAt: s.startedAt.getTime(),
            finishedAt: s.finishedAt.getTime(),
            // A settled step has no dispatch lease left.
            wakeAt: null,
          });
        }
        const writes: Array<() => unknown> = [];
        for (let at = 0; at < rows.length; at += 100) {
          const chunk = rows.slice(at, at + 100);
          writes.push(() =>
            tx
              .insert(stepCheckpoints)
              .values(chunk)
              .onConflictDoUpdate({
                target: [stepCheckpoints.runId, stepCheckpoints.seq],
                set: excludedSet(stepCheckpoints, [...SETTLED_FIELDS]),
              })
              .run(),
          );
        }
        return inSequence(writes);
      });
      return inSequence(steps);
    });
    return wrote;
  }

  async transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) =>
      work({
        raw: tx,
        saveCheckpoint: async (cp) => {
          const row = toCheckpointRow(cp);
          await tx
            .insert(stepCheckpoints)
            .values(row)
            .onConflictDoUpdate({
              target: [stepCheckpoints.runId, stepCheckpoints.seq],
              set: row,
            });
        },
      }),
    );
  }

  /** Recovery on boot. Namespace-scoped: a worker re-drives only its own tenant's crashed runs.
   *  `and(...)` drops an `undefined` predicate, so an unscoped caller recovers every namespace. */
  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    const rows = await withTenantColumnsHint(
      'sqlite',
      this.db
        .select()
        .from(workflowRuns)
        .where(
          and(inArray(workflowRuns.status, ['running', 'cancelling']), namespaceFilter(namespace)),
        ),
    );
    return rows.map(fromRunRow);
  }

  async listOrphanedRuns(
    nowMs: number,
    limit: number,
    namespace?: string,
    ownedBy?: OwnedLeaseReclaim,
  ): Promise<WorkflowRun[]> {
    if (limit <= 0) return [];
    const rows = await withTenantColumnsHint(
      'sqlite',
      this.db
        .select()
        .from(workflowRuns)
        .where(
          and(
            inArray(workflowRuns.status, ['running', 'cancelling']),
            or(
              isNull(workflowRuns.lockedUntil),
              lte(workflowRuns.lockedUntil, nowMs),
              // A live lease left by a previous process with the caller's own instance id.
              ownedBy
                ? and(
                    eq(workflowRuns.lockedBy, ownedBy.owner),
                    lt(workflowRuns.lockedUntil, ownedBy.lockedBefore),
                  )
                : undefined,
            ),
            namespaceFilter(namespace),
          ),
        )
        .orderBy(asc(workflowRuns.createdAt))
        .limit(limit),
    );
    return rows.map(fromRunRow);
  }

  /** Dispatch pick-up. Namespace-scoped — without it a worker serving one tenant drains another
   *  tenant's queue, and the `limit` makes it worse: foreign runs consume the FIFO budget. */
  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    const rows = await withTenantColumnsHint(
      'sqlite',
      this.db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.status, 'pending'), namespaceFilter(namespace)))
        .orderBy(asc(workflowRuns.createdAt)) // FIFO dispatch
        .limit(limit),
    );
    return rows.map(fromRunRow);
  }

  /** Due durable timers. Namespace-scoped: a worker resumes only its own tenant's suspended runs. */
  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    const query = this.db
      .select()
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.status, 'suspended'),
          isNotNull(workflowRuns.wakeAt),
          lte(workflowRuns.wakeAt, nowMs),
          namespaceFilter(namespace),
        ),
      )
      .orderBy(asc(workflowRuns.wakeAt));
    const rows = await withTenantColumnsHint(
      'sqlite',
      limit !== undefined ? query.limit(limit) : query,
    );
    return rows.map(fromRunRow);
  }

  async tryLockRun(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    if (this.hot) return this.hot.run(HOT.LOCK_RUN, [owner, leaseUntilMs, runId, nowMs]) === 1;
    const result = await this.db
      .update(workflowRuns)
      .set({ lockedBy: owner, lockedUntil: leaseUntilMs })
      .where(
        and(
          eq(workflowRuns.id, runId),
          or(isNull(workflowRuns.lockedUntil), lte(workflowRuns.lockedUntil, nowMs)),
        ),
      );
    return (result as { changes?: number }).changes === 1;
  }

  // --- The round-trip-saving optional methods: one `UPDATE … RETURNING` / one read each (SQLite has
  // RETURNING since 3.35, which `insertIfAbsent`-style writes here already required). ------------

  /** The lease-take predicate of {@link tryLockRun}. */
  private lockable(runId: string, nowMs: number): SQL | undefined {
    return and(
      eq(workflowRuns.id, runId),
      or(isNull(workflowRuns.lockedUntil), lte(workflowRuns.lockedUntil, nowMs)),
    );
  }

  async tryLockRunAndGet(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    if (this.hot) {
      const [raw] = this.hot.all(HOT.LOCK_RUN_AND_GET, [owner, leaseUntilMs, runId, nowMs]);
      return raw ? fromRunRow(RUNS.decode(raw)) : null;
    }
    const rows = await this.db
      .update(workflowRuns)
      .set({ lockedBy: owner, lockedUntil: leaseUntilMs })
      .where(this.lockable(runId, nowMs))
      .returning();
    return rows[0] ? fromRunRow(rows[0]) : null;
  }

  async tryLockRunAndGetWithEvents(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ): Promise<{ run: WorkflowRun; eventIds: string[] } | null> {
    if (this.hot) {
      const [raw] = this.hot.all(HOT.LOCK_RUN_WITH_EVENTS, [
        owner,
        leaseUntilMs,
        runId,
        nowMs,
        eventName,
        eventLimit,
      ]);
      if (!raw) return null;
      return { run: fromRunRow(RUNS.decode(raw)), eventIds: parseIds(raw.__event_ids) };
    }
    const rows = await this.db
      .update(workflowRuns)
      .set({ lockedBy: owner, lockedUntil: leaseUntilMs })
      .where(this.lockable(runId, nowMs))
      .returning({
        ...getTableColumns(workflowRuns),
        eventIds: eventIdsJson(eventName, eventLimit),
      });
    const [row] = rows;
    if (!row) return null;
    const { eventIds, ...run } = row;
    return { run: fromRunRow(run as RunRow), eventIds: parseIds(eventIds) };
  }

  async listEventIdsAndSettledSeqs(
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ): Promise<{ eventIds: string[]; settledSeqs: number[] }> {
    if (this.hot) {
      const settledText =
        seqs.length === 0
          ? `'[]'`
          : `(SELECT json_group_array("seq") FROM ${T_CPS} WHERE "run_id" = ? AND "seq" IN (${seqs.map(() => '?').join(', ')}) AND "status" IN ('completed', 'failed'))`;
      const [raw] = this.hot.all(
        `SELECT ${HOT.EVENT_IDS_JSON} AS event_ids, ${settledText} AS settled`,
        [eventName, eventLimit, ...(seqs.length > 0 ? [runId, ...seqs] : [])],
      );
      return {
        eventIds: parseIds(raw?.event_ids),
        settledSeqs: parseIds(raw?.settled).map(Number),
      };
    }
    const settled =
      seqs.length === 0
        ? sql`'[]'`
        : sql`(SELECT json_group_array(${stepCheckpoints.seq}) FROM ${stepCheckpoints} WHERE ${and(
            eq(stepCheckpoints.runId, runId),
            inArray(stepCheckpoints.seq, seqs),
            inArray(stepCheckpoints.status, ['completed', 'failed']),
          )})`;
    const rows = (await this.db.all(
      sql`SELECT ${eventIdsJson(eventName, eventLimit)} AS event_ids, ${settled} AS settled`,
    )) as { event_ids: unknown; settled: unknown }[];
    const [row] = rows;
    return {
      eventIds: parseIds(row?.event_ids),
      settledSeqs: parseIds(row?.settled).map(Number),
    };
  }

  async insertCheckpointIfAbsent(checkpoint: StepCheckpoint): Promise<boolean> {
    if (this.hot) {
      const values = CPS.encodeRow(toCheckpointRow(checkpoint));
      return this.hot.all(HOT.INSERT_CHECKPOINT_IF_ABSENT, values).length === 1;
    }
    const rows = await this.db
      .insert(stepCheckpoints)
      .values(toCheckpointRow(checkpoint))
      .onConflictDoNothing({ target: [stepCheckpoints.runId, stepCheckpoints.seq] })
      .returning({ seq: stepCheckpoints.seq });
    return rows.length === 1;
  }

  async settleResultsIfPending(
    results: StepResultSettlement[],
  ): Promise<(StepCheckpoint | null)[]> {
    const out: (StepCheckpoint | null)[] = results.map(() => null);
    // A later entry for a row an earlier one settles loses: only the first of each row is sent.
    const seen = new Set<string>();
    const sent = results.flatMap((r, i) => {
      const key = checkpointKey(r.runId, r.seq);
      if (seen.has(key)) return [];
      seen.add(key);
      return [i];
    });
    if (sent.length === 0) return out;
    const { input: _input, ...columns } = getTableColumns(stepCheckpoints);
    const settle = (db: DrizzleSqlite, s: StepResultSettlement) =>
      db
        .update(stepCheckpoints)
        .set(settledSet(s))
        .where(
          and(
            eq(stepCheckpoints.runId, s.runId),
            eq(stepCheckpoints.seq, s.seq),
            eq(stepCheckpoints.status, 'pending'),
            notExists(
              this.db
                .select({ id: workflowRuns.id })
                .from(workflowRuns)
                .where(
                  and(
                    eq(workflowRuns.id, s.runId),
                    inArray(workflowRuns.status, ['cancelled', 'completed']),
                  ),
                ),
            ),
          ),
        )
        .returning(columns);
    const take = (i: number, rows: Omit<CheckpointRow, 'input'>[]) => {
      const [row] = rows;
      if (row) out[i] = fromCheckpointRow({ ...row, input: null });
    };
    if (sent.length === 1) {
      const only = sent[0] as number;
      const s = results[only] as StepResultSettlement;
      if (this.hot) {
        const [text, values] = settleText(s);
        const [raw] = this.hot.all(text, values);
        if (raw) out[only] = fromCheckpointRow({ ...CPS_NO_INPUT.decode(raw), input: null });
        return out;
      }
      take(only, await settle(this.db, s));
      return out;
    }
    // Several: in one transaction, so a rejection writes nothing. The callback stays synchronous on
    // better-sqlite3; libSQL returns promises.
    await this.db.transaction((tx) =>
      inSequence(
        sent.map((i) => () => {
          const rows = settle(tx as DrizzleSqlite, results[i] as StepResultSettlement).all();
          return rows instanceof Promise
            ? rows.then((r) => take(i, r as Omit<CheckpointRow, 'input'>[]))
            : take(i, rows as Omit<CheckpointRow, 'input'>[]);
        }),
      ),
    );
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
    // One statement: SQLite runs one writer at a time, so the rows picked are the rows leased.
    const picked = this.db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.status, 'pending'),
          or(isNull(workflowRuns.lockedUntil), lte(workflowRuns.lockedUntil, nowMs)),
          namespaceFilter(namespace),
        ),
      )
      .orderBy(asc(workflowRuns.createdAt), asc(workflowRuns.id))
      .limit(limit);
    const rows = await withTenantColumnsHint(
      'sqlite',
      this.db
        .update(workflowRuns)
        .set({ lockedBy: owner, lockedUntil: leaseUntilMs })
        .where(inArray(workflowRuns.id, picked))
        .returning(),
    );
    return rows
      .map(fromRunRow)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    await this.db
      .update(workflowRuns)
      .set({ lockedBy: null, lockedUntil: null })
      .where(
        owner === undefined
          ? eq(workflowRuns.id, runId)
          : and(eq(workflowRuns.id, runId), eq(workflowRuns.lockedBy, owner)),
      );
  }

  async renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    const result = await this.db
      .update(workflowRuns)
      .set({ lockedUntil: leaseUntilMs })
      .where(and(eq(workflowRuns.id, runId), eq(workflowRuns.lockedBy, owner)));
    return (result as { changes?: number }).changes === 1;
  }

  /** The predicates every run query shares — {@link listRuns} pages them, {@link runFacets} groups
   *  them, so a facet count and the page it labels are always taken over the same set. */
  private runFilters(query: RunQuery) {
    return [
      query.workflow ? eq(workflowRuns.workflow, query.workflow) : undefined,
      // The plural form of each axis below: ORed within itself, ANDed with everything else, and an
      // empty set matches nothing — the same contract `statuses` already had.
      query.workflows ? anyOf(query.workflows.map((w) => eq(workflowRuns.workflow, w))) : undefined,
      query.excludeWorkflows?.length
        ? notInArray(workflowRuns.workflow, query.excludeWorkflows)
        : undefined,
      query.updatedAfter !== undefined
        ? gte(workflowRuns.updatedAt, query.updatedAfter)
        : undefined,
      query.createdBefore !== undefined
        ? lte(workflowRuns.createdAt, query.createdBefore)
        : undefined,
      query.wakeBefore !== undefined ? lte(workflowRuns.wakeAt, query.wakeBefore) : undefined,
      // The tenant boundary, ANDed with everything else. This is not only a dashboard facet: it is
      // the fourth namespace-scoped worker path, because `engine.sweepTimeouts` cancels runs past
      // their `executionTimeout` via `listRuns({ workflow, status, namespace })` — unscoped here, a
      // worker would cancel another tenant's in-flight runs. Undefined = all namespaces.
      namespaceFilter(query.namespace),
      // Per-value `namespaceFilter`, so the default namespace keeps folding in legacy NULL rows.
      query.namespaces ? anyOf(query.namespaces.map(namespaceFilter)) : undefined,
      // Which library registered the workflow. Plain equality, so a run whose origin is NULL (created
      // before the column existed, or registered through a path the derivation could not classify)
      // matches NO origin value — it is never folded into a bucket to make the facet look complete.
      // Unknown-origin runs are reachable only with the filter OFF, so "all origins" must stay the
      // default view; a dashboard that filtered by default would make those runs look deleted.
      // `null` asks for exactly that absent bucket (`origin IS NULL`), which is how a paginated
      // console offers an "unknown" chip without holding every run in the browser to find them.
      query.origin === null
        ? isNull(workflowRuns.origin)
        : query.origin !== undefined
          ? eq(workflowRuns.origin, query.origin)
          : undefined,
      // A set of origins may include `null` (the unattributed bucket), which `IN` cannot carry —
      // `IN (NULL)` is never true — so it becomes its own ORed `IS NULL` branch.
      query.origins
        ? anyOf(
            query.origins.map((o) =>
              o === null ? isNull(workflowRuns.origin) : eq(workflowRuns.origin, o),
            ),
          )
        : undefined,
      // The customer (tenancy matching rule): `null` = runs with no tenant.
      ...tenantFilters(workflowRuns.tenantId, query),
      query.status ? eq(workflowRuns.status, query.status) : undefined,
      // `status IN (...)`; an empty set matches nothing (mirrors the in-memory store).
      query.statuses
        ? query.statuses.length
          ? inArray(workflowRuns.status, query.statuses)
          : sql`1 = 0`
        : undefined,
      // `tags` is JSON text; match the quoted token so `etl` doesn't match `etl-foo`.
      query.tag ? like(workflowRuns.tags, `%"${query.tag}"%`) : undefined,
      query.tags ? anyOf(query.tags.map((t) => like(workflowRuns.tags, `%"${t}"%`))) : undefined,
      // Typed/range attribute predicates push DOWN into SQL: each filter becomes an EXISTS against
      // the normalized `durable_run_attributes` side-table, so the DB filters AND paginates — no
      // full scan + in-process filter. ANDed: a run must satisfy every filter (one EXISTS per filter).
      ...(query.attributes?.map((f) => this.attributeExists(f)) ?? []),
    ].filter((f): f is NonNullable<typeof f> => f !== undefined);
  }

  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    const filters = this.runFilters(query);
    const rows = await this.db
      .select()
      .from(workflowRuns)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(workflowRuns.createdAt)) // newest first — recent runs on top in the dashboard
      .limit(query.limit ?? -1)
      .offset(query.offset ?? 0);
    return rows.map(fromRunRow);
  }

  async countRuns(query: Omit<RunQuery, 'limit' | 'offset'>): Promise<number> {
    const filters = this.runFilters(query);
    const rows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(workflowRuns)
      .where(filters.length ? and(...filters) : undefined);
    return Number(rows[0]?.count ?? 0);
  }

  /** `GROUP BY status, origin` over the same predicates {@link listRuns} pages — one aggregate, so a
   *  console can show whole-set counts next to a bounded page instead of downloading every run to
   *  count them in the browser. */
  async runFacets(query: RunFacetQuery): Promise<RunFacetRow[]> {
    const filters = this.runFilters(query);
    const rows = await this.db
      .select({
        status: workflowRuns.status,
        origin: workflowRuns.origin,
        count: sql<number>`count(*)`,
      })
      .from(workflowRuns)
      .where(filters.length ? and(...filters) : undefined)
      .groupBy(workflowRuns.status, workflowRuns.origin);
    // Some drivers hand `count(*)` back as a string; normalise before merging.
    return mergeRunFacetRows(
      rows.map((r) => ({
        status: r.status as RunStatus,
        origin: r.origin,
        count: Number(r.count),
      })),
    );
  }

  /** Distinct values of one filter axis over the same predicates {@link listRuns} pages. A run-table
   *  column is a `GROUP BY` like {@link runFacets}, exact over the whole matching set; the tag and
   *  attribute axes live outside the row (json array / side table) and are counted from a bounded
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
    const column = workflowRuns[axis.field];
    const filters = this.runFilters(query);
    const rows = await this.db
      .select({ value: column, count: sql<number>`count(*)` })
      .from(workflowRuns)
      .where(filters.length ? and(...filters) : undefined)
      .groupBy(column);
    return mergeRunValueFacetRows(
      rows.map((r) => ({ value: r.value ?? null, count: Number(r.count) })),
      opts,
    );
  }

  /** One attribute predicate as an EXISTS subquery on the side-table, correlated to the outer run.
   *  `<>` (ne) also excludes runs where the attribute is absent (the missing-key-never-matches
   *  contract): EXISTS already requires the key row to be present, so EXISTS(... <> ...) is exactly
   *  ne-with-present. Numeric operands compare `num_value`, everything else `str_value`. */
  private attributeExists(f: AttributeFilter) {
    // One comparison for a scalar op, one per member for `in` — ORed inside the single EXISTS, since
    // `in`'s operands may be of mixed types and so land in different typed columns.
    const comparisons = attributePredicateOperands(f).map(
      ({ column, comparator, operand }) =>
        sql`${column === 'numValue' ? runAttributes.numValue : runAttributes.strValue} ${sql.raw(comparator)} ${operand}`,
    );
    return exists(
      this.db
        .select({ one: sql`1` })
        .from(runAttributes)
        .where(
          and(
            eq(runAttributes.runId, workflowRuns.id),
            eq(runAttributes.key, f.key),
            anyOf(comparisons),
          ),
        ),
    );
  }

  // ---- persisted schedules ----------------------------------------------------------------------

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    const row = toScheduleRow(record);
    await this.db
      .insert(durableSchedules)
      .values(row)
      .onConflictDoUpdate({ target: durableSchedules.id, set: row });
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const rows = await this.db
      .select()
      .from(durableSchedules)
      .where(eq(durableSchedules.id, id))
      .limit(1);
    return rows[0] ? fromScheduleRow(rows[0]) : null;
  }

  async updateSchedule(
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ): Promise<boolean> {
    const set = toSchedulePatch(patch);
    if (!Object.keys(set).length) return (await this.getSchedule(id)) !== null;
    const rows = await this.db
      .update(durableSchedules)
      .set(set)
      .where(
        and(
          eq(durableSchedules.id, id),
          expectedNextFireAt === undefined
            ? undefined
            : expectedNextFireAt === null
              ? isNull(durableSchedules.nextFireAt)
              : eq(durableSchedules.nextFireAt, expectedNextFireAt),
        ),
      )
      .returning({ id: durableSchedules.id });
    return rows.length > 0;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    const rows = await this.db
      .delete(durableSchedules)
      .where(eq(durableSchedules.id, id))
      .returning({ id: durableSchedules.id });
    return rows.length > 0;
  }

  async listSchedules(query: ScheduleQuery): Promise<ScheduleRecord[]> {
    const rows = await withTenantColumnsHint(
      'sqlite',
      this.db
        .select()
        .from(durableSchedules)
        .where(
          and(
            query.namespace !== undefined
              ? eq(durableSchedules.namespace, query.namespace)
              : undefined,
            query.workflow !== undefined
              ? eq(durableSchedules.workflow, query.workflow)
              : undefined,
            query.paused !== undefined ? eq(durableSchedules.paused, query.paused) : undefined,
            query.tag !== undefined ? like(durableSchedules.tags, `%"${query.tag}"%`) : undefined,
            ...tenantFilters(durableSchedules.tenantId, query),
            query.dueBy !== undefined
              ? and(
                  eq(durableSchedules.paused, false),
                  lte(durableSchedules.nextFireAt, query.dueBy),
                )
              : undefined,
          ),
        )
        // Soonest-due first, never-firing (NULL) last, id as the stable tie-break.
        .orderBy(
          sql`${durableSchedules.nextFireAt} IS NULL`,
          asc(durableSchedules.nextFireAt),
          asc(durableSchedules.id),
        )
        .limit(query.limit ?? -1)
        .offset(query.offset ?? 0),
    );
    return rows.map(fromScheduleRow);
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const rows = await this.db
      .select()
      .from(stepCheckpoints)
      .where(eq(stepCheckpoints.runId, runId))
      .orderBy(asc(stepCheckpoints.seq));
    return rows.map(fromCheckpointRow);
  }

  async listCheckpointsForReplay(runId: string): Promise<StepCheckpoint[]> {
    const { input: _input, ...columns } = getTableColumns(stepCheckpoints);
    const rows = this.hot
      ? this.hot
          .all(HOT.SELECT_REPLAY, [runId])
          .map((raw) => CPS_NO_INPUT.decode(raw) as Omit<CheckpointRow, 'input'>)
      : await this.db
          .select(columns)
          .from(stepCheckpoints)
          .where(eq(stepCheckpoints.runId, runId))
          .orderBy(asc(stepCheckpoints.seq));
    // An open or failed step keeps its input; read by seq, so a row settled since is still filled.
    const open = rows.filter((row) => row.status !== 'completed').map((row) => row.seq);
    const inputs = new Map<number, unknown>();
    for (let at = 0; at < open.length; at += 500) {
      const found = await this.db
        .select({ seq: stepCheckpoints.seq, input: stepCheckpoints.input })
        .from(stepCheckpoints)
        .where(
          and(
            eq(stepCheckpoints.runId, runId),
            inArray(stepCheckpoints.seq, open.slice(at, at + 500)),
          ),
        );
      for (const row of found) inputs.set(row.seq, row.input);
    }
    return rows.map((row) => fromCheckpointRow({ ...row, input: inputs.get(row.seq) ?? null }));
  }

  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    const rows = await this.db
      .select()
      .from(stepCheckpoints)
      .where(and(eq(stepCheckpoints.runId, runId), eq(stepCheckpoints.name, name)))
      .orderBy(desc(stepCheckpoints.seq))
      .limit(1);
    return rows[0] ? fromCheckpointRow(rows[0]) : undefined;
  }

  async hasCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<boolean> {
    if (statuses.length === 0) return false;
    const rows = await this.db
      .select({ seq: stepCheckpoints.seq })
      .from(stepCheckpoints)
      .where(
        and(
          eq(stepCheckpoints.runId, runId),
          gte(stepCheckpoints.seq, fromSeq),
          lte(stepCheckpoints.seq, toSeq),
          inArray(stepCheckpoints.status, statuses),
        ),
      )
      .orderBy(desc(stepCheckpoints.seq))
      .limit(1);
    return rows.length > 0;
  }

  async countCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<number> {
    if (statuses.length === 0) return 0;
    const rows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(stepCheckpoints)
      .where(
        and(
          eq(stepCheckpoints.runId, runId),
          gte(stepCheckpoints.seq, fromSeq),
          lte(stepCheckpoints.seq, toSeq),
          inArray(stepCheckpoints.status, statuses),
        ),
      );
    return Number(rows[0]?.count ?? 0);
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
    const rows = await this.db
      .select()
      .from(stepCheckpoints)
      .where(
        and(
          inArray(stepCheckpoints.runId, [...new Set(runIds)]),
          or(...prefixes.map((p) => like(stepCheckpoints.name, `${p}%`))),
        ),
      )
      .orderBy(asc(stepCheckpoints.seq));
    // `LIKE` reads `_` and `%` in the prefix as wildcards, so it can match more than the prefix: keep
    // only the exact matches.
    return rows.filter((r) => prefixes.some((p) => r.name.startsWith(p))).map(fromCheckpointRow);
  }

  /** {@link StateStore.checkpointStats}: one `GROUP BY parallel_group, status, name_kind` over the
   *  run's checkpoints, so a wide fan comes back as a few bucket rows instead of every member. */
  async checkpointStats(
    runId: string,
    opts?: { group?: string | undefined },
  ): Promise<CheckpointStat[]> {
    const c = stepCheckpoints;
    // `substr` rather than `LIKE`: SQLite's LIKE ignores ASCII case, `checkpointNameKind` does not.
    const nameKind = sql<CheckpointNameKind>`CASE
      WHEN substr(${c.name}, 1, 13) = 'signal:child:' THEN 'child'
      WHEN substr(${c.name}, 1, 4) = 'fan:' THEN 'folded'
      WHEN substr(${c.name}, 1, 6) = 'spawn:' THEN 'spawn'
      ELSE 'step' END`.as('name_kind');
    const rows = await this.db
      .select({
        group: c.parallelGroup,
        status: c.status,
        nameKind,
        count: sql<number>`count(*)`,
        minSeq: sql<number>`min(${c.seq})`,
        maxSeq: sql<number>`max(${c.seq})`,
        minName: sql<string>`min(${c.name})`,
        maxName: sql<string>`max(${c.name})`,
        minEnqueuedAt: sql<number>`min(coalesce(${c.enqueuedAt}, ${c.startedAt}))`,
        minStartedAt: sql<number>`min(${c.startedAt})`,
        maxStartedAt: sql<number>`max(${c.startedAt})`,
        maxFinishedAt: sql<number>`max(${c.finishedAt})`,
        sumAttempts: sql<number>`sum(${c.attempts})`,
      })
      .from(c)
      .where(
        and(
          eq(c.runId, runId),
          opts?.group !== undefined ? eq(c.parallelGroup, opts.group) : undefined,
        ),
      )
      .groupBy(c.parallelGroup, c.status, sql`name_kind`);
    return rows.map((r) => ({
      group: r.group ?? null,
      status: r.status as StepCheckpoint['status'],
      nameKind: r.nameKind,
      count: Number(r.count),
      minSeq: Number(r.minSeq),
      maxSeq: Number(r.maxSeq),
      minName: r.minName,
      maxName: r.maxName,
      minEnqueuedAt: new Date(Number(r.minEnqueuedAt)),
      minStartedAt: new Date(Number(r.minStartedAt)),
      maxStartedAt: new Date(Number(r.maxStartedAt)),
      maxFinishedAt: new Date(Number(r.maxFinishedAt)),
      sumAttempts: Number(r.sumAttempts),
    }));
  }

  /** {@link StateStore.queryCheckpoints}: the run's checkpoints narrowed in SQL, in `seq` order and
   *  paged there, so reading one page of a wide fan never loads the rest of it. */
  async queryCheckpoints(runId: string, query: CheckpointQuery): Promise<StepCheckpoint[]> {
    if (query.statuses?.length === 0 || query.namePrefixes?.length === 0) return [];
    const c = stepCheckpoints;
    const rows = await this.db
      .select()
      .from(c)
      .where(
        and(
          eq(c.runId, runId),
          query.group !== undefined ? eq(c.parallelGroup, query.group) : undefined,
          // `NOT IN` is never true for a NULL group, so ungrouped rows are kept explicitly.
          query.excludeGroups?.length
            ? or(isNull(c.parallelGroup), notInArray(c.parallelGroup, query.excludeGroups))
            : undefined,
          query.statuses ? inArray(c.status, query.statuses) : undefined,
          query.namePrefixes
            ? or(...query.namePrefixes.map((p) => sql`substr(${c.name}, 1, length(${p})) = ${p}`))
            : undefined,
        ),
      )
      .orderBy(asc(c.seq))
      // SQLite has no OFFSET without LIMIT, and drizzle drops a negative limit, so "no limit" is max.
      .limit(query.limit ?? Number.MAX_SAFE_INTEGER)
      .offset(query.offset ?? 0);
    return rows.map(fromCheckpointRow);
  }

  async putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    await this.db
      .insert(signalWaiters)
      .values({
        token: waiter.token,
        runId: waiter.runId,
        seq: waiter.seq,
        parallelGroup: waiter.parallelGroup ?? null,
      })
      .onConflictDoUpdate({
        target: signalWaiters.token,
        set: { runId: waiter.runId, seq: waiter.seq, parallelGroup: waiter.parallelGroup ?? null },
      });
  }

  async takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    // One statement, so two concurrent signals never both get the waiter.
    const rows = await this.db
      .delete(signalWaiters)
      .where(eq(signalWaiters.token, token))
      .returning();
    const row = rows[0];
    if (!row) return null;
    return {
      token: row.token,
      runId: row.runId,
      seq: row.seq,
      parallelGroup: row.parallelGroup ?? undefined,
    };
  }

  async listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    const end = prefixEnd(prefix);
    const rows = await this.db
      .select()
      .from(signalWaiters)
      .where(
        and(
          like(signalWaiters.token, `${prefix}%`),
          end !== undefined ? gte(signalWaiters.token, prefix) : undefined,
          end !== undefined ? lt(signalWaiters.token, end) : undefined,
        ),
      );
    // `LIKE` reads `_` and `%` in the prefix as wildcards, so it can match more than the prefix: keep
    // only the exact matches.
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
    // Keep the callback synchronous on better-sqlite3; libSQL returns promises from run.
    await this.db.transaction((tx) => {
      const statements: Array<() => unknown> = [];
      // Kept well under SQLite's bound-parameter limit (a checkpoint row binds ~20).
      for (let at = 0; at < entries.length; at += 100) {
        const chunk = entries.slice(at, at + 100);
        statements.push(() =>
          tx
            .insert(signalWaiters)
            .values(
              chunk.map(({ waiter }) => ({
                token: waiter.token,
                runId: waiter.runId,
                seq: waiter.seq,
                parallelGroup: waiter.parallelGroup ?? null,
              })),
            )
            .onConflictDoUpdate({
              target: signalWaiters.token,
              set: excludedSet(signalWaiters, ['runId', 'seq', 'parallelGroup']),
            })
            .run(),
        );
        statements.push(() =>
          tx
            .insert(stepCheckpoints)
            .values(chunk.map(({ checkpoint }) => toCheckpointRow(checkpoint)))
            .onConflictDoUpdate({
              target: [stepCheckpoints.runId, stepCheckpoints.seq],
              set: excludedSet(stepCheckpoints),
            })
            .run(),
        );
      }
      const runFrom = (i: number): undefined | Promise<undefined> => {
        const statement = statements[i];
        if (!statement) return undefined;
        const done = statement();
        return done instanceof Promise ? done.then(() => runFrom(i + 1)) : runFrom(i + 1);
      };
      return runFrom(0);
    });
  }

  async compactCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ): Promise<void> {
    const row = toCheckpointRow(into);
    // Keep the callback synchronous on better-sqlite3; libSQL returns promises from run.
    await this.db.transaction((tx) => {
      const deleted = tx
        .delete(stepCheckpoints)
        .where(
          and(
            eq(stepCheckpoints.runId, runId),
            gte(stepCheckpoints.seq, fromSeq),
            lte(stepCheckpoints.seq, toSeq),
          ),
        )
        .run();
      const insert = () =>
        tx
          .insert(stepCheckpoints)
          .values(row)
          .onConflictDoUpdate({ target: [stepCheckpoints.runId, stepCheckpoints.seq], set: row })
          .run();
      return deleted instanceof Promise ? deleted.then(insert) : insert();
    });
  }

  async listSignalWaitersByRun(runIds: string[]): Promise<SignalWaiter[]> {
    if (runIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(signalWaiters)
      .where(inArray(signalWaiters.runId, runIds));
    return rows.map((r) => ({
      token: r.token,
      runId: r.runId,
      seq: r.seq,
      parallelGroup: r.parallelGroup ?? undefined,
    }));
  }

  async hasSignalWaiter(runId: string, tokenPrefix: string): Promise<boolean> {
    // `LIKE` reads `_`/`%` in the prefix as wildcards (and ignores case on some dialects), so a hit is
    // confirmed in JS; only a pattern match that is not a real prefix match pays for the full read.
    const where = and(eq(signalWaiters.runId, runId), like(signalWaiters.token, `${tokenPrefix}%`));
    const first = await this.db
      .select({ token: signalWaiters.token })
      .from(signalWaiters)
      .where(where)
      .limit(1);
    if (first.length === 0) return false;
    if (first[0]?.token.startsWith(tokenPrefix)) return true;
    const rows = await this.db
      .select({ token: signalWaiters.token })
      .from(signalWaiters)
      .where(where);
    return rows.some((r) => r.token.startsWith(tokenPrefix));
  }

  async removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    // Exact-match delete (token AND runId AND seq) — deleting on `token` alone would remove whatever
    // row currently owns it, even if a different run has since claimed the same token.
    await this.db
      .delete(signalWaiters)
      .where(
        and(
          eq(signalWaiters.token, waiter.token),
          eq(signalWaiters.runId, waiter.runId),
          eq(signalWaiters.seq, waiter.seq),
        ),
      );
  }

  async bufferSignal(token: string, payload: unknown): Promise<void> {
    await this.db.insert(bufferedSignals).values({ token, payload: payload ?? null });
  }

  async takeBufferedSignal(token: string): Promise<{ payload: unknown } | null> {
    const taken = await this.takeOldestBufferedSignal([token]);
    return taken && { payload: taken.payload };
  }

  async takeOldestBufferedSignal(
    tokens: string[],
  ): Promise<{ token: string; payload: unknown } | null> {
    if (tokens.length === 0) return null;
    // One statement, so two takers can't both read the same row before either deletes it.
    const oldest = this.db
      .select({ id: bufferedSignals.id })
      .from(bufferedSignals)
      .where(inArray(bufferedSignals.token, [...new Set(tokens)]))
      .orderBy(asc(bufferedSignals.id))
      .limit(1);
    const rows = await this.db
      .delete(bufferedSignals)
      .where(inArray(bufferedSignals.id, oldest))
      .returning({ token: bufferedSignals.token, payload: bufferedSignals.payload });
    const row = rows[0];
    return row ? { token: row.token, payload: row.payload ?? undefined } : null;
  }

  async claimSignalId(
    token: string,
    id: string,
    expiresAt: number,
    nowMs: number,
  ): Promise<boolean> {
    // Insert, or take over an expired row; a live row makes the upsert a no-op that returns nothing.
    const rows = await this.db
      .insert(signalIds)
      .values({ token, signalId: id, expiresAt })
      .onConflictDoUpdate({
        target: [signalIds.token, signalIds.signalId],
        set: { expiresAt },
        setWhere: lte(signalIds.expiresAt, nowMs),
      })
      .returning({ token: signalIds.token });
    return rows.length > 0;
  }

  async releaseSignalId(token: string, id: string): Promise<void> {
    await this.db
      .delete(signalIds)
      .where(and(eq(signalIds.token, token), eq(signalIds.signalId, id)));
  }

  async deleteExpiredSignalIds(nowMs: number, limit: number): Promise<number> {
    const rows = await this.db
      .delete(signalIds)
      .where(
        sql`(${signalIds.token}, ${signalIds.signalId}) in (select ${signalIds.token}, ${signalIds.signalId} from ${signalIds} where ${signalIds.expiresAt} <= ${nowMs} limit ${limit})`,
      )
      .returning({ token: signalIds.token });
    return rows.length;
  }

  async listBufferedSignals(
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ): Promise<BufferedSignalRow[]> {
    const rows = await this.db
      .select()
      .from(bufferedSignals)
      .where(
        and(
          like(bufferedSignals.token, `${tokenPrefix}%`),
          afterId !== undefined ? gt(bufferedSignals.id, Number(afterId)) : undefined,
        ),
      )
      .orderBy(asc(bufferedSignals.id))
      .limit(limit);
    // SQLite's `LIKE` has no default escape character, so `_`/`%` in the prefix stay wildcards (and it
    // ignores ASCII case): keep only the real prefix matches.
    return rows
      .filter((r) => r.token.startsWith(tokenPrefix))
      .map((r) => ({ id: String(r.id), token: r.token, payload: r.payload ?? undefined }));
  }

  async deleteBufferedSignals(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.delete(bufferedSignals).where(inArray(bufferedSignals.id, ids.map(Number)));
  }

  async bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    await this.db.insert(bufferedEvents).values({
      id: input.id,
      name: input.name,
      payload: input.payload ?? null,
      publishedAt: input.publishedAt,
    });
  }

  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    if (this.hot) {
      return this.hot.all(HOT.LIST_BUFFERED_EVENTS, [name, limit]).map((raw) => {
        const r = EVENTS.decode(raw);
        return { id: r.id, payload: r.payload ?? undefined, publishedAt: r.publishedAt };
      });
    }
    const rows = await this.db
      .select()
      .from(bufferedEvents)
      .where(eq(bufferedEvents.name, name))
      .orderBy(asc(bufferedEvents.publishedAt)) // oldest first
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      payload: r.payload ?? undefined,
      publishedAt: r.publishedAt,
    }));
  }

  async removeBufferedEvent(id: string): Promise<boolean> {
    const result = await this.db.delete(bufferedEvents).where(eq(bufferedEvents.id, id));
    return (result as { changes?: number }).changes === 1;
  }
}

function toRunRow(run: WorkflowRun): RunRow {
  return {
    id: run.id,
    workflow: run.workflow,
    workflowVersion: run.workflowVersion,
    status: run.status,
    input: run.input ?? null,
    output: run.output ?? null,
    error: run.error ?? null,
    wakeAt: run.wakeAt ?? null,
    lockedBy: run.lockedBy ?? null,
    lockedUntil: run.lockedUntil ?? null,
    awaitingDecisionTaskId: run.awaitingDecisionTaskId ?? null,
    recoveryAttempts: run.recoveryAttempts ?? null,
    tags: run.tags ?? null,
    searchAttributes: run.searchAttributes ?? null,
    priority: run.priority ?? null,
    // A run whose creating engine named no namespace ran in the default one, so it is written as
    // 'default' rather than left blank — the same normalization the MikroORM column default and the
    // in-memory reference store apply, so a run created here is found by a default-scoped worker.
    namespace: run.namespace || DEFAULT_NAMESPACE, // '' is the default pool too
    // Absent origin stays SQL NULL — "unknown", never coerced into a real-looking library name.
    origin: run.origin ?? null,
    tenantId: run.tenantId ?? null,
    tenantKind: run.tenantKind ?? null,
    createdAt: run.createdAt.getTime(),
    updatedAt: run.updatedAt.getTime(),
  };
}

function toRunPatch(patch: Partial<WorkflowRun>): Partial<RunRow> {
  // Map EVERY patchable field, using presence (`'x' in patch`) semantics for the nullable ones so a
  // patch can CLEAR a column (e.g. `{ error: undefined }` on completion sets it to NULL — matching
  // the TypeORM / MikroORM / in-memory stores). The two non-null Date fields use a defined-guard
  // since they are never cleared. Previously only 7 fields were mapped, so `updateRun({ tags })` /
  // `{ lockedBy }` / clearing `error` silently no-opped on this adapter.
  const row: Partial<RunRow> = {};
  if ('workflow' in patch) row.workflow = patch.workflow;
  if ('workflowVersion' in patch) row.workflowVersion = patch.workflowVersion;
  if ('status' in patch) row.status = patch.status;
  if ('input' in patch) row.input = patch.input ?? null;
  if ('output' in patch) row.output = patch.output ?? null;
  if ('error' in patch) row.error = patch.error ?? null;
  if ('wakeAt' in patch) row.wakeAt = patch.wakeAt ?? null;
  if ('lockedBy' in patch) row.lockedBy = patch.lockedBy ?? null;
  if ('lockedUntil' in patch) row.lockedUntil = patch.lockedUntil ?? null;
  if ('awaitingDecisionTaskId' in patch)
    row.awaitingDecisionTaskId = patch.awaitingDecisionTaskId ?? null;
  if ('recoveryAttempts' in patch) row.recoveryAttempts = patch.recoveryAttempts ?? null;
  if ('tags' in patch) row.tags = patch.tags ?? null;
  if ('searchAttributes' in patch) row.searchAttributes = patch.searchAttributes ?? null;
  if ('priority' in patch) row.priority = patch.priority ?? null;
  // Presence-based like the rest, but it can never be CLEARED to NULL: a patch that names namespace
  // as undefined means the default namespace, not "no tenant" (matching `toRunRow`). A patch that
  // does not mention it leaves the run in the tenant it was created in.
  if ('namespace' in patch) row.namespace = patch.namespace || DEFAULT_NAMESPACE;
  if ('origin' in patch) row.origin = patch.origin ?? null;
  if ('tenantId' in patch) row.tenantId = patch.tenantId ?? null;
  if ('tenantKind' in patch) row.tenantKind = patch.tenantKind ?? null;
  if (patch.createdAt != null) row.createdAt = patch.createdAt.getTime();
  if (patch.updatedAt != null) row.updatedAt = patch.updatedAt.getTime();
  return row;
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
    wakeAt: row.wakeAt ?? undefined,
    lockedBy: row.lockedBy ?? undefined,
    lockedUntil: row.lockedUntil ?? undefined,
    awaitingDecisionTaskId: row.awaitingDecisionTaskId ?? undefined,
    recoveryAttempts: row.recoveryAttempts ?? undefined,
    tags: row.tags ?? undefined,
    searchAttributes: row.searchAttributes ?? undefined,
    priority: row.priority ?? undefined,
    // The column is declared NOT NULL, but a database that adopted it with a bare `ADD COLUMN
    // namespace TEXT` still hands back NULL for rows written before it existed. Read those as
    // 'default' — the same value `namespaceFilter` matches them with, so what a worker sees on a run
    // it picked up never contradicts why it picked it up.
    namespace: row.namespace || DEFAULT_NAMESPACE,
    // NULL (a row written before the column existed) surfaces as `undefined` = unknown origin.
    origin: row.origin ?? undefined,
    // NULL = no tenant; left off the object entirely so a tenancy-off run reads back unchanged.
    ...(row.tenantId != null ? { tenantId: row.tenantId } : {}),
    ...(row.tenantKind != null ? { tenantKind: row.tenantKind } : {}),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toCheckpointRow(cp: StepCheckpoint): CheckpointRow {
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
    wakeAt: cp.wakeAt ?? null,
    enqueuedAt: (cp.enqueuedAt ?? cp.startedAt).getTime(),
    startedAt: cp.startedAt.getTime(),
    finishedAt: cp.finishedAt.getTime(),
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
    wakeAt: row.wakeAt ?? undefined,
    enqueuedAt: row.enqueuedAt == null ? new Date(row.startedAt) : new Date(row.enqueuedAt),
    startedAt: new Date(row.startedAt),
    finishedAt: new Date(row.finishedAt),
  };
}

/**
 * The ids `listBufferedEvents(name, limit)` lists, as a JSON array (a scalar subquery, so it rides
 * another statement's `RETURNING` or `SELECT`).
 */
function eventIdsJson(name: string, limit: number): SQL<unknown> {
  return sql<unknown>`(SELECT json_group_array("id") FROM (SELECT "id" FROM ${bufferedEvents} WHERE "name" = ${name} ORDER BY "published_at", "id" LIMIT ${limit}))`;
}

/** A JSON array read back from SQLite (text, or already parsed by the driver). */
function parseIds(value: unknown): string[] {
  const list = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(list) ? list.map(String) : [];
}

/**
 * The columns a step result settles (see `StepResultSettlement`): `output` only for a completed
 * result, `startedAt` only when it has one, `events` merged after the stored ones in SQL exactly as
 * `mergeSettledEvents` merges them (the stored JSON array text, then the result's; the result's when
 * either side is not an array), `wakeAt` cleared.
 */
function settledSet(s: StepResultSettlement): Record<string, unknown> {
  const set: Record<string, unknown> = {
    status: s.status,
    error: s.error ?? null,
    finishedAt: s.finishedAt.getTime(),
    wakeAt: null,
  };
  if (s.status === 'completed') set.output = s.output ?? null;
  if (s.startedAt) set.startedAt = s.startedAt.getTime();
  const events = s.events as unknown;
  if (events == null) return set;
  if (!Array.isArray(events)) {
    set.events = events;
    return set;
  }
  const col = stepCheckpoints.events;
  if (events.length === 0) {
    set.events = sql`CASE WHEN json_valid(${col}) THEN (CASE WHEN json_type(${col}) = 'array' THEN ${col} ELSE '[]' END) ELSE '[]' END`;
    return set;
  }
  const text = JSON.stringify(events);
  set.events = sql`CASE WHEN json_valid(${col}) THEN (CASE WHEN json_type(${col}) = 'array' AND json_array_length(${col}) > 0 THEN substr(${col}, 1, length(${col}) - 1) || ',' || substr(${text}, 2) ELSE ${text} END) ELSE ${text} END`;
  return set;
}

// --- The hot path's statements (better-sqlite3; see sqlite-hot-path.ts) -----------------------
const RUNS = new TableCodec<RunRow>(workflowRuns);
const CPS = new TableCodec<CheckpointRow>(stepCheckpoints);
const CPS_NO_INPUT = new TableCodec<CheckpointRow>(stepCheckpoints, ['input']);
const EVENTS = new TableCodec<typeof bufferedEvents.$inferSelect>(bufferedEvents);
const T_RUNS = `"${getTableName(workflowRuns)}"`;
const T_CPS = `"${getTableName(stepCheckpoints)}"`;
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
const LOCK_RUN_TEXT = `UPDATE ${T_RUNS} SET ${RUNS.name('lockedBy')} = ?, ${RUNS.name('lockedUntil')} = ? WHERE "id" = ? AND (${RUNS.name('lockedUntil')} IS NULL OR ${RUNS.name('lockedUntil')} <= ?)`;
/** The ids `listBufferedEvents(?, ?)` lists, as a JSON array (see `eventIdsJson`). */
const EVENT_IDS_JSON_TEXT = `(SELECT json_group_array("id") FROM (SELECT "id" FROM "${getTableName(bufferedEvents)}" WHERE "name" = ? ORDER BY "published_at", "id" LIMIT ?))`;
const HOT = {
  SELECT_RUN: `SELECT ${RUNS.list} FROM ${T_RUNS} WHERE "id" = ? LIMIT 1`,
  INSERT_RUN: `INSERT INTO ${T_RUNS} (${RUNS.list}) VALUES (${marks(RUNS.columns.length)})`,
  CLEAR_ATTRIBUTES: `DELETE FROM "${getTableName(runAttributes)}" WHERE "run_id" = ?`,
  LOCK_RUN: LOCK_RUN_TEXT,
  LOCK_RUN_AND_GET: `${LOCK_RUN_TEXT} RETURNING ${RUNS.list}`,
  LOCK_RUN_WITH_EVENTS: `${LOCK_RUN_TEXT} RETURNING ${RUNS.list}, ${EVENT_IDS_JSON_TEXT} AS "__event_ids"`,
  EVENT_IDS_JSON: EVENT_IDS_JSON_TEXT,
  UPSERT_CHECKPOINT: `INSERT INTO ${T_CPS} (${CPS.list}) VALUES (${marks(CPS.columns.length)}) ON CONFLICT ("run_id", "seq") DO UPDATE SET ${CPS.columns
    .map(([, c]) => `"${c.name}" = excluded."${c.name}"`)
    .join(', ')}`,
  INSERT_CHECKPOINT_IF_ABSENT: `INSERT INTO ${T_CPS} (${CPS.list}) VALUES (${marks(CPS.columns.length)}) ON CONFLICT ("run_id", "seq") DO NOTHING RETURNING "seq"`,
  SELECT_REPLAY: `SELECT ${CPS_NO_INPUT.list} FROM ${T_CPS} WHERE "run_id" = ? ORDER BY "seq"`,
  LIST_BUFFERED_EVENTS: `SELECT ${EVENTS.list} FROM "${getTableName(bufferedEvents)}" WHERE "name" = ? ORDER BY "published_at", "id" LIMIT ?`,
};

/**
 * {@link settledSet} as constant SQL for the hot path: the UPDATE settling `s`'s row while it is
 * `pending` and its run is not finished, returning the row without its input, and its values.
 */
function settleText(s: StepResultSettlement): [string, unknown[]] {
  const sets = ['"status" = ?', '"error" = ?', '"finished_at" = ?', '"wake_at" = NULL'];
  const values: unknown[] = [s.status, CPS.encode('error', s.error), s.finishedAt.getTime()];
  if (s.status === 'completed') {
    sets.push('"output" = ?');
    values.push(CPS.encode('output', s.output));
  }
  if (s.startedAt) {
    sets.push('"started_at" = ?');
    values.push(s.startedAt.getTime());
  }
  const events = s.events as unknown;
  if (events != null) {
    const ev = '"events"';
    if (!Array.isArray(events)) {
      sets.push(`${ev} = ?`);
      values.push(CPS.encode('events', events));
    } else if (events.length === 0) {
      sets.push(
        `${ev} = CASE WHEN json_valid(${ev}) THEN (CASE WHEN json_type(${ev}) = 'array' THEN ${ev} ELSE '[]' END) ELSE '[]' END`,
      );
    } else {
      const text = JSON.stringify(events);
      sets.push(
        `${ev} = CASE WHEN json_valid(${ev}) THEN (CASE WHEN json_type(${ev}) = 'array' AND json_array_length(${ev}) > 0 THEN substr(${ev}, 1, length(${ev}) - 1) || ',' || substr(?, 2) ELSE ? END) ELSE ? END`,
      );
      values.push(text, text, text);
    }
  }
  return [
    `UPDATE ${T_CPS} SET ${sets.join(', ')} WHERE "run_id" = ? AND "seq" = ? AND "status" = 'pending' AND NOT EXISTS (SELECT 1 FROM ${T_RUNS} AS r WHERE r."id" = ${T_CPS}."run_id" AND r."status" IN ('cancelled', 'completed')) RETURNING ${CPS_NO_INPUT.list}`,
    [...values, s.runId, s.seq],
  ];
}

type ScheduleRow = typeof durableSchedules.$inferSelect;

function toScheduleRow(r: ScheduleRecord): ScheduleRow {
  return {
    id: r.id,
    namespace: r.namespace,
    workflow: r.workflow,
    paused: r.paused,
    nextFireAt: r.nextFireAt,
    tags: r.tags ?? null,
    spec: r.spec,
    state: r.state,
    tenantId: r.tenantId ?? null,
    tenantKind: r.tenantKind ?? null,
    createdAt: r.createdAt.getTime(),
    updatedAt: r.updatedAt.getTime(),
  };
}

function toSchedulePatch(
  patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
): Partial<ScheduleRow> {
  const set: Partial<ScheduleRow> = {};
  if ('namespace' in patch && patch.namespace !== undefined) set.namespace = patch.namespace;
  if ('workflow' in patch && patch.workflow !== undefined) set.workflow = patch.workflow;
  if ('paused' in patch && patch.paused !== undefined) set.paused = patch.paused;
  if ('nextFireAt' in patch) set.nextFireAt = patch.nextFireAt ?? null;
  if ('tags' in patch) set.tags = patch.tags ?? null;
  if ('spec' in patch && patch.spec !== undefined) set.spec = patch.spec;
  if ('state' in patch && patch.state !== undefined) set.state = patch.state;
  if ('tenantId' in patch) set.tenantId = patch.tenantId ?? null;
  if ('tenantKind' in patch) set.tenantKind = patch.tenantKind ?? null;
  if ('updatedAt' in patch && patch.updatedAt !== undefined)
    set.updatedAt = patch.updatedAt.getTime();
  return set;
}

function fromScheduleRow(row: ScheduleRow): ScheduleRecord {
  return {
    id: row.id,
    namespace: row.namespace,
    workflow: row.workflow,
    paused: row.paused,
    nextFireAt: row.nextFireAt ?? null,
    ...(row.tags ? { tags: row.tags } : {}),
    spec: row.spec ?? {},
    state: row.state ?? {},
    ...(row.tenantId != null ? { tenantId: row.tenantId } : {}),
    ...(row.tenantKind != null ? { tenantKind: row.tenantKind } : {}),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/**
 * The `ON CONFLICT DO UPDATE` set for a multi-row upsert: each column (or each of `only`) takes the
 * value the conflicting row proposed.
 */
/** Run `steps` one after another, synchronously while each returns synchronously. */
/** The checkpoint columns a step's result writes (see `settleCheckpointsIfPending`); `wakeAt` is
 *  cleared, since a settled step has no dispatch lease left. */
const SETTLED_FIELDS = ['status', 'output', 'error', 'events', 'startedAt', 'finishedAt', 'wakeAt'];

function inSequence(steps: Array<() => unknown>, from = 0): undefined | Promise<undefined> {
  for (let i = from; i < steps.length; i += 1) {
    const done = (steps[i] as () => unknown)();
    if (done instanceof Promise) return done.then(() => inSequence(steps, i + 1));
  }
  return undefined;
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

function excludedSet<T extends Table>(table: T, only?: string[]): Record<string, SQL> {
  return Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([key]) => !only || only.includes(key))
      .map(([key, column]) => [key, sql.raw(`excluded."${column.name}"`)]),
  );
}
