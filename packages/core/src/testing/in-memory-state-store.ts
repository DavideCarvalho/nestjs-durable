import { applyStepStart, mergeSettledEvents } from '../checkpoints';
import { parseDuration } from '../duration';
import type { AttributeFilter, BufferedSignalRow, OwnedLeaseReclaim } from '../interfaces';
import {
  type CheckpointQuery,
  type CheckpointStat,
  type ChildWait,
  type RetentionPolicy,
  type RunFacetQuery,
  type RunFacetRow,
  type RunQuery,
  type RunStatus,
  type RunValueAxis,
  type RunValueFacetOptions,
  type RunValueFacetRow,
  type ScheduleQuery,
  type ScheduleRecord,
  type SignalWaiter,
  type StateStore,
  type StepCheckpoint,
  type StepResultSettlement,
  type StepSettlement,
  type StepStart,
  TERMINAL_RUN_STATUSES,
  type WorkflowRun,
} from '../interfaces';
import { LIFECYCLE_REGISTRY_WORKFLOW, retentionKeeps } from '../lifecycle-events';
import { checkpointStatsOf, queryCheckpointsOf } from '../run-detail-store';
import { mergeRunFacetRows } from '../run-facets';
import { RUN_VALUE_FACET_SCAN, runValueFacetsFromRuns } from '../run-value-facets';
import {
  attributePredicateOperands,
  normalizeAttributeRows,
  type RunAttributeRow,
} from '../search-attributes';
import {
  singletonAdmissionDenialPatch,
  singletonAdmissionTags,
  withoutSingletonMarkers,
} from '../singleton-admission';
import { matchesTenantPredicates } from '../tenancy';

/**
 * Workflows a retention policy never sees: lifecycle registry runs are neither pruned nor counted
 * toward `maxCount`.
 */
const RETENTION_EXCLUDED = [LIFECYCLE_REGISTRY_WORKFLOW];

/**
 * A non-durable, in-process `StateStore` for tests and local development.
 * The shipped `@dudousxd/nestjs-durable-store` package re-exports an equivalent.
 */
export class InMemoryStateStore implements StateStore {
  private readonly runs = new Map<string, WorkflowRun>();
  private readonly checkpoints = new Map<string, StepCheckpoint>();
  private readonly signalWaiters = new Map<string, SignalWaiter>();

  /**
   * Normalized search-attribute side-table, the in-memory analog of the SQL stores'
   * `durable_run_attributes`: `key -> (runId -> row)`. Maintained on every create/update so an
   * attribute query can be pushed DOWN to a key-indexed candidate set instead of scanning every run
   * and comparing in-process. Mirrors {@link normalizeAttributeRows} so behavior matches the SQL path.
   */
  private readonly attributeIndex = new Map<string, Map<string, RunAttributeRow>>();
  /** Test/observability hook: how many candidate runs the last attribute query's index produced. */
  lastAttributeCandidates = 0;
  /**
   * Test/observability hook: how many checkpoint rows the LAST checkpoint read materialized (the rows
   * actually returned to the caller). `listCheckpoints` returns all rows for the run; the targeted
   * {@link getLatestCheckpointByName} / {@link listCheckpointsByNamePrefix} return only the matches —
   * so this lets the benchmark contrast "fetch N, scan in JS" against "fetch the k that match".
   */
  lastCheckpointRowsRead = 0;
  /**
   * Test/observability hook: checkpoint rows materialized since construction, across every
   * checkpoint read that returns rows — what a run-detail benchmark compares between paths.
   */
  checkpointRowsRead = 0;

  private key(runId: string, seq: number): string {
    return `${runId}:${seq}`;
  }

  /** Drop then re-add a run's normalized attribute rows so the index tracks its current attributes. */
  private reindexAttributes(runId: string, attributes: WorkflowRun['searchAttributes']): void {
    for (const byRun of this.attributeIndex.values()) byRun.delete(runId);
    for (const row of normalizeAttributeRows(runId, attributes)) {
      let byRun = this.attributeIndex.get(row.key);
      if (!byRun) {
        byRun = new Map();
        this.attributeIndex.set(row.key, byRun);
      }
      byRun.set(runId, row);
    }
  }

  async tryAdmitSingleton(
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ): Promise<boolean> {
    // No await between snapshot and claim: JavaScript's synchronous turn is the critical section.
    const runs = [...this.runs.values()];
    const tags = singletonAdmissionTags(runs, runId, tag, workflow, limit);
    if (!tags) {
      const patch = singletonAdmissionDenialPatch(runs, runId, tag, workflow, retryWakeAt);
      const candidate = this.runs.get(runId);
      if (patch && candidate) this.runs.set(runId, { ...candidate, ...patch });
      return false;
    }
    const run = this.runs.get(runId);
    if (!run) return false;
    this.runs.set(runId, { ...run, tags });
    return true;
  }

  async createRun(run: WorkflowRun): Promise<void> {
    // Normalize an undefined (or empty-string, see poolNamespace) namespace to 'default', matching the SQL stores' column DEFAULT 'default'
    // (interfaces.ts: "the store persists it as 'default'"). This ensures legacy runs (created without
    // a namespace, e.g. in tests that bypass the engine) are reachable via a namespace='default' filter.
    this.runs.set(run.id, { ...run, namespace: run.namespace || 'default' });
    this.reindexAttributes(run.id, run.searchAttributes);
  }

  async updateRun(runId: string, inputPatch: Partial<WorkflowRun>): Promise<void> {
    this.applyRunPatch(runId, inputPatch);
  }

  updateRunIf(
    runId: string,
    expectedStatuses: RunStatus[],
    patch: Partial<WorkflowRun>,
  ): Promise<boolean> {
    // No await between the compare and the write: the base `updateRun` writes synchronously, so
    // JavaScript's synchronous turn is the critical section. Routed through `updateRun` so a test
    // store that intercepts it still sees every run write.
    const existing = this.runs.get(runId);
    if (!existing || !expectedStatuses.includes(existing.status)) return Promise.resolve(false);
    return this.updateRun(runId, patch).then(() => true);
  }

  private applyRunPatch(runId: string, inputPatch: Partial<WorkflowRun>): void {
    const patch =
      inputPatch.status && TERMINAL_RUN_STATUSES.includes(inputPatch.status)
        ? {
            ...inputPatch,
            tags: withoutSingletonMarkers(
              'tags' in inputPatch ? inputPatch.tags : this.runs.get(runId)?.tags,
            ),
          }
        : inputPatch;
    const existing = this.runs.get(runId);
    if (!existing) throw new Error(`run ${runId} not found`);
    const next = { ...existing, ...patch };
    this.runs.set(runId, next);
    if ('searchAttributes' in patch) this.reindexAttributes(runId, next.searchAttributes);
  }

  async getRun(runId: string): Promise<WorkflowRun | null> {
    const run = this.runs.get(runId);
    return run ? { ...run } : null;
  }

  async getRuns(runIds: string[]): Promise<WorkflowRun[]> {
    const out: WorkflowRun[] = [];
    for (const id of new Set(runIds)) {
      const run = this.runs.get(id);
      if (run) out.push({ ...run });
    }
    return out;
  }

  async listFinishedRunIds(runIds: string[]): Promise<string[]> {
    return [...new Set(runIds)].filter((id) => {
      const run = this.runs.get(id);
      return run !== undefined && TERMINAL_RUN_STATUSES.includes(run.status);
    });
  }

  async listPendingStepGroups(statuses: RunStatus[]): Promise<string[]> {
    const groups = new Set<string>();
    for (const cp of this.checkpoints.values()) {
      if (cp.kind !== 'remote' || cp.status !== 'pending' || !cp.workerGroup) continue;
      const run = this.runs.get(cp.runId);
      if (run && statuses.includes(run.status)) groups.add(cp.workerGroup);
    }
    return [...groups];
  }

  async deleteRun(runId: string): Promise<void> {
    this.runs.delete(runId);
    for (const [key, cp] of this.checkpoints) {
      if (cp.runId === runId) this.checkpoints.delete(key);
    }
    for (const [token, waiter] of this.signalWaiters) {
      if (waiter.runId === runId) this.signalWaiters.delete(token);
    }
    // Drop the run's normalized attribute rows (reindex with no attributes clears them).
    this.reindexAttributes(runId, undefined);
  }

  async deleteRuns(runIds: string[]): Promise<void> {
    for (const runId of runIds) await this.deleteRun(runId);
  }

  async pruneTerminalRuns(policy: RetentionPolicy, nowMs: number, limit: number): Promise<number> {
    // Only terminal statuses are ever eligible — a policy naming a live status would race the engine.
    const statuses = policy.statuses.filter((s) => TERMINAL_RUN_STATUSES.includes(s));
    if (statuses.length === 0 || limit <= 0) return 0;
    if (policy.maxAge == null && policy.maxCount == null) return 0;
    const inScope = this.matching({
      ...(policy.scope ?? {}),
      statuses,
      excludeWorkflows: RETENTION_EXCLUDED,
    });
    const ids = new Set<string>();
    if (policy.maxAge != null) {
      const cutoff = nowMs - parseDuration(policy.maxAge);
      const expired = inScope
        .filter((r) => r.updatedAt.getTime() < cutoff && !retentionKeeps(r.tags))
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime()) // oldest first
        .slice(0, limit);
      for (const r of expired) ids.add(r.id);
    }
    if (policy.maxCount != null && ids.size < limit) {
      // Everything past the newest `maxCount` runs of the (scoped) status set.
      const byRecency = [...inScope].sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
      );
      for (const r of byRecency.slice(policy.maxCount)) {
        if (ids.size >= limit) break;
        if (retentionKeeps(r.tags)) continue;
        ids.add(r.id);
      }
    }
    const doomed = [...ids].slice(0, limit);
    await this.deleteRuns(doomed);
    return doomed.length;
  }

  async getCheckpoint(runId: string, seq: number): Promise<StepCheckpoint | null> {
    const cp = this.checkpoints.get(this.key(runId, seq));
    return cp ? { ...cp } : null;
  }

  async getCheckpoints(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    return [...new Set(seqs)]
      .sort((a, b) => a - b)
      .flatMap((seq) => {
        const cp = this.checkpoints.get(this.key(runId, seq));
        return cp ? [{ ...cp }] : [];
      });
  }

  async getCheckpointsForSettle(runId: string, seqs: number[]): Promise<StepCheckpoint[]> {
    return [...new Set(seqs)]
      .sort((a, b) => a - b)
      .flatMap((seq) => {
        const cp = this.checkpoints.get(this.key(runId, seq));
        if (!cp) return [];
        const { input: _input, ...rest } = cp;
        return [rest];
      });
  }

  async saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    this.checkpoints.set(this.key(checkpoint.runId, checkpoint.seq), { ...checkpoint });
  }

  async saveCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    for (const checkpoint of checkpoints) {
      this.checkpoints.set(this.key(checkpoint.runId, checkpoint.seq), { ...checkpoint });
    }
  }

  async saveCheckpointIfPending(checkpoint: StepCheckpoint): Promise<boolean> {
    const key = this.key(checkpoint.runId, checkpoint.seq);
    if (this.checkpoints.get(key)?.status !== 'pending') return false;
    this.checkpoints.set(key, { ...checkpoint });
    return true;
  }

  async saveCheckpointsIfPending(checkpoints: StepCheckpoint[]): Promise<boolean[]> {
    return checkpoints.map((checkpoint) => {
      const key = this.key(checkpoint.runId, checkpoint.seq);
      if (this.checkpoints.get(key)?.status !== 'pending') return false;
      this.checkpoints.set(key, { ...checkpoint });
      return true;
    });
  }

  async settleCheckpointsIfPending(settlements: StepSettlement[]): Promise<boolean[]> {
    return settlements.map((settlement) => {
      const key = this.key(settlement.runId, settlement.seq);
      const cp = this.checkpoints.get(key);
      if (cp?.status !== 'pending') return false;
      this.checkpoints.set(key, { ...cp, ...settlement, wakeAt: undefined });
      return true;
    });
  }

  // The three round-trip-saving methods below are built on the plain ones, so a test store that
  // overrides `tryLockRun`, `getRun`, `getCheckpoint` or a settle to stage a race keeps staging it.
  // They are OFF unless asked for (`roundTripMethods`, or `DURABLE_TEST_ROUND_TRIP_METHODS=1` for a
  // whole suite): many specs pin the store calls the engine makes without them.
  readonly settleResultsIfPending?: (
    results: StepResultSettlement[],
  ) => Promise<(StepCheckpoint | null)[]>;
  readonly insertCheckpointIfAbsent?: (checkpoint: StepCheckpoint) => Promise<boolean>;
  readonly recordStepStart?: (start: StepStart) => Promise<StepCheckpoint | null>;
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

  constructor(opts: { roundTripMethods?: boolean } = {}) {
    const on =
      opts.roundTripMethods ??
      (typeof process !== 'undefined' && process.env.DURABLE_TEST_ROUND_TRIP_METHODS === '1');
    if (on) {
      this.settleResultsIfPending = (results) => this.settleResultsFallback(results);
      this.insertCheckpointIfAbsent = (cp) => this.insertIfAbsentFallback(cp);
      this.recordStepStart = (start) => this.recordStartFallback(start);
      this.tryLockRunAndGet = (runId, owner, until, now) =>
        this.lockAndGetFallback(runId, owner, until, now);
      this.tryLockRunAndGetWithEvents = async (runId, owner, until, now, eventName, limit) => {
        const run = await this.lockAndGetFallback(runId, owner, until, now);
        if (!run) return null;
        const events = await this.listBufferedEvents(eventName, limit);
        return { run, eventIds: events.map((e) => e.id) };
      };
      this.listEventIdsAndSettledSeqs = async (eventName, limit, runId, seqs) => {
        const events = await this.listBufferedEvents(eventName, limit);
        const settled: number[] = [];
        for (const seq of seqs) {
          const cp = await this.getCheckpoint(runId, seq);
          if (cp?.status === 'completed' || cp?.status === 'failed') settled.push(seq);
        }
        return { eventIds: events.map((e) => e.id), settledSeqs: settled };
      };
      this.claimPendingRuns = async (limit, owner, until, now, namespace) => {
        const claimed: WorkflowRun[] = [];
        for (const run of await this.listPendingRuns(Number.MAX_SAFE_INTEGER, namespace)) {
          if (claimed.length >= limit) break;
          const locked = await this.lockAndGetFallback(run.id, owner, until, now);
          if (locked) claimed.push(locked);
        }
        return claimed;
      };
    }
  }

  private async settleResultsFallback(
    results: StepResultSettlement[],
  ): Promise<(StepCheckpoint | null)[]> {
    const out: (StepCheckpoint | null)[] = results.map(() => null);
    // One read per run, then one settle for the batch: the calls the engine makes without this.
    const before = new Map<string, StepCheckpoint>();
    const seqsByRun = new Map<string, number[]>();
    for (const r of results) seqsByRun.set(r.runId, [...(seqsByRun.get(r.runId) ?? []), r.seq]);
    for (const [runId, seqs] of seqsByRun) {
      for (const cp of await this.getCheckpointsForSettle(runId, seqs)) {
        before.set(this.key(runId, cp.seq), cp);
      }
    }
    const claimed = new Set<string>();
    const settlements: StepSettlement[] = [];
    const at: number[] = [];
    for (const [i, r] of results.entries()) {
      const key = this.key(r.runId, r.seq);
      const cp = before.get(key);
      if (cp?.status !== 'pending' || claimed.has(key)) continue;
      const status = (await this.getRun(r.runId))?.status;
      if (status === 'cancelled' || status === 'completed') continue;
      claimed.add(key);
      settlements.push({
        runId: r.runId,
        seq: r.seq,
        status: r.status,
        output: r.status === 'completed' ? r.output : cp.output,
        error: r.error,
        events: mergeSettledEvents(cp.events, r.events),
        startedAt: r.startedAt ?? cp.startedAt,
        finishedAt: r.finishedAt,
      });
      at.push(i);
    }
    if (settlements.length === 0) return out;
    const wrote = await this.settleCheckpointsIfPending(settlements);
    settlements.forEach((settlement, k) => {
      if (!wrote[k]) return;
      const cp = before.get(this.key(settlement.runId, settlement.seq)) as StepCheckpoint;
      out[at[k] as number] = { ...cp, ...settlement, wakeAt: undefined };
    });
    return out;
  }

  private async recordStartFallback(start: StepStart): Promise<StepCheckpoint | null> {
    const next = applyStepStart(await this.getCheckpoint(start.runId, start.seq), start);
    if (next) await this.saveCheckpoint(next);
    return next;
  }

  private async insertIfAbsentFallback(checkpoint: StepCheckpoint): Promise<boolean> {
    if (await this.getCheckpoint(checkpoint.runId, checkpoint.seq)) return false;
    await this.saveCheckpoint(checkpoint);
    return true;
  }

  private async lockAndGetFallback(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<WorkflowRun | null> {
    if (!(await this.tryLockRun(runId, owner, leaseUntilMs, nowMs))) return null;
    return this.getRun(runId);
  }

  async listOrphanedRuns(
    nowMs: number,
    limit: number,
    namespace?: string,
    ownedBy?: OwnedLeaseReclaim,
  ): Promise<WorkflowRun[]> {
    return [...this.runs.values()]
      .filter(
        (r) =>
          (r.status === 'running' || r.status === 'cancelling') &&
          (r.lockedUntil == null ||
            r.lockedUntil <= nowMs ||
            (ownedBy !== undefined &&
              r.lockedBy === ownedBy.owner &&
              r.lockedUntil < ownedBy.lockedBefore)) &&
          (namespace === undefined || r.namespace === namespace),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, Math.max(0, limit))
      .map((r) => ({ ...r }));
  }

  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    return [...this.runs.values()]
      .filter(
        (r) =>
          (r.status === 'running' || r.status === 'cancelling') &&
          (namespace === undefined || r.namespace === namespace),
      )
      .map((r) => ({ ...r }));
  }

  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    return [...this.runs.values()]
      .filter(
        (r) => r.status === 'pending' && (namespace === undefined || r.namespace === namespace),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    const due = [...this.runs.values()]
      .filter(
        (r) =>
          r.status === 'suspended' &&
          r.wakeAt !== undefined &&
          r.wakeAt <= nowMs &&
          (namespace === undefined || r.namespace === namespace),
      )
      .sort((a, b) => (a.wakeAt ?? 0) - (b.wakeAt ?? 0));
    return (limit === undefined ? due : due.slice(0, limit)).map((r) => ({ ...r }));
  }

  async tryLockRun(
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run) return false;
    if (run.lockedUntil !== undefined && run.lockedUntil > nowMs) return false;
    run.lockedBy = owner;
    run.lockedUntil = leaseUntilMs;
    return true;
  }

  async releaseRunLock(runId: string, owner?: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run && (owner === undefined || run.lockedBy === owner)) {
      run.lockedBy = undefined;
      run.lockedUntil = undefined;
    }
  }

  async renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run || run.lockedBy !== owner) return false;
    run.lockedUntil = leaseUntilMs;
    return true;
  }

  async putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    this.signalWaiters.set(waiter.token, { ...waiter });
  }

  async takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    const waiter = this.signalWaiters.get(token);
    if (!waiter) return null;
    this.signalWaiters.delete(token);
    return { ...waiter };
  }

  async listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    return [...this.signalWaiters.values()]
      .filter((w) => w.token.startsWith(prefix))
      .map((w) => ({ ...w }));
  }

  async registerChildWaits(entries: ChildWait[]): Promise<void> {
    for (const { waiter } of entries) this.signalWaiters.set(waiter.token, { ...waiter });
    for (const { checkpoint } of entries) await this.saveCheckpoint(checkpoint);
  }

  async compactCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ): Promise<void> {
    for (let seq = fromSeq; seq <= toSeq; seq += 1) this.checkpoints.delete(this.key(runId, seq));
    this.checkpoints.set(this.key(runId, into.seq), { ...into, runId });
  }

  async listSignalWaitersByRun(runIds: string[]): Promise<SignalWaiter[]> {
    const ids = new Set(runIds);
    return [...this.signalWaiters.values()].filter((w) => ids.has(w.runId)).map((w) => ({ ...w }));
  }

  async hasSignalWaiter(runId: string, tokenPrefix: string): Promise<boolean> {
    for (const w of this.signalWaiters.values()) {
      if (w.runId === runId && w.token.startsWith(tokenPrefix)) return true;
    }
    return false;
  }

  async removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    // Keyed by token only (one row per token) — only delete if the CURRENT row still matches this
    // exact (runId, seq); a later putSignalWaiter for the same token may have already replaced it
    // with a different run's row, which must be left alone.
    const current = this.signalWaiters.get(waiter.token);
    if (current && current.runId === waiter.runId && current.seq === waiter.seq) {
      this.signalWaiters.delete(waiter.token);
    }
  }

  // No real DB transaction (there's no DB) — run the work and save the checkpoint. Exactly-once
  // across a crash needs a SQL store; this keeps `ctx.transaction` usable in tests / local dev.
  async transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    return work({ raw: this, saveCheckpoint: (cp) => this.saveCheckpoint(cp) });
  }

  private readonly bufferedSignals = new Map<string, Array<{ id: number; payload: unknown }>>();
  private bufferedSignalSeq = 0;
  async bufferSignal(token: string, payload: unknown): Promise<void> {
    const queue = this.bufferedSignals.get(token) ?? [];
    queue.push({ id: ++this.bufferedSignalSeq, payload });
    this.bufferedSignals.set(token, queue);
  }
  async takeBufferedSignal(token: string): Promise<{ payload: unknown } | null> {
    const queue = this.bufferedSignals.get(token);
    if (!queue || queue.length === 0) return null;
    const head = queue.shift() as { payload: unknown };
    if (queue.length === 0) this.bufferedSignals.delete(token);
    return { payload: head.payload };
  }
  async takeOldestBufferedSignal(
    tokens: string[],
  ): Promise<{ token: string; payload: unknown } | null> {
    let oldest: { token: string; id: number } | undefined;
    for (const token of new Set(tokens)) {
      const head = this.bufferedSignals.get(token)?.[0];
      if (head && (!oldest || head.id < oldest.id)) oldest = { token, id: head.id };
    }
    if (!oldest) return null;
    const taken = await this.takeBufferedSignal(oldest.token);
    return taken ? { token: oldest.token, payload: taken.payload } : null;
  }

  /** `token \u0000 id -> expiresAt` of the signal ids {@link claimSignalId} recorded. */
  private readonly signalIds = new Map<string, number>();
  async claimSignalId(
    token: string,
    id: string,
    expiresAt: number,
    nowMs: number,
  ): Promise<boolean> {
    const key = `${token}\u0000${id}`;
    const existing = this.signalIds.get(key);
    if (existing !== undefined && existing > nowMs) return false;
    this.signalIds.set(key, expiresAt);
    return true;
  }
  async releaseSignalId(token: string, id: string): Promise<void> {
    this.signalIds.delete(`${token}\u0000${id}`);
  }
  async deleteExpiredSignalIds(nowMs: number, limit: number): Promise<number> {
    let deleted = 0;
    for (const [key, expiresAt] of this.signalIds) {
      if (deleted >= limit) break;
      if (expiresAt <= nowMs) {
        this.signalIds.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  async listBufferedSignals(
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ): Promise<BufferedSignalRow[]> {
    const after = afterId === undefined ? 0 : Number(afterId);
    const rows: BufferedSignalRow[] = [];
    for (const [token, queue] of this.bufferedSignals) {
      if (!token.startsWith(tokenPrefix)) continue;
      for (const { id, payload } of queue) {
        if (id > after) rows.push({ id: String(id), token, payload });
      }
    }
    return rows.sort((a, b) => Number(a.id) - Number(b.id)).slice(0, limit);
  }
  async deleteBufferedSignals(ids: string[]): Promise<void> {
    const doomed = new Set(ids.map(Number));
    for (const [token, queue] of this.bufferedSignals) {
      const kept = queue.filter((row) => !doomed.has(row.id));
      if (kept.length === 0) this.bufferedSignals.delete(token);
      else this.bufferedSignals.set(token, kept);
    }
  }

  /** `id -> row`, so {@link removeBufferedEvent} can delete an exact row regardless of iteration
   *  order — mirrors the SQL stores' PK-by-id delete. */
  private readonly bufferedEvents = new Map<
    string,
    { name: string; payload: unknown; publishedAt: number }
  >();
  async bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    this.bufferedEvents.set(input.id, {
      name: input.name,
      payload: input.payload,
      publishedAt: input.publishedAt,
    });
  }
  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    return [...this.bufferedEvents.entries()]
      .filter(([, e]) => e.name === name)
      .sort((a, b) => a[1].publishedAt - b[1].publishedAt) // oldest first
      .slice(0, limit)
      .map(([id, e]) => ({ id, payload: e.payload, publishedAt: e.publishedAt }));
  }
  async removeBufferedEvent(id: string): Promise<boolean> {
    return this.bufferedEvents.delete(id);
  }

  /**
   * Candidate run ids satisfying ONE attribute predicate, served from {@link attributeIndex} — the
   * pushdown step. Numeric predicates scan only `numValue` rows under the key; string/boolean ones
   * scan `strValue` rows. This is the in-memory analog of the SQL EXISTS on `durable_run_attributes`.
   */
  private candidatesForFilter(f: AttributeFilter): Set<string> {
    const byRun = this.attributeIndex.get(f.key);
    const out = new Set<string>();
    if (!byRun) return out;
    // One comparison per operand — a scalar op has exactly one, `in` has one per member — ORed, the
    // same shape the SQL stores emit inside their EXISTS. An `in` over no values compares nothing and
    // so matches nothing, which is why this ORs a possibly-empty list instead of skipping the filter.
    const comparisons = attributePredicateOperands(f);
    for (const row of byRun.values()) {
      const matched = comparisons.some(({ column, comparator, operand }) => {
        const actual = column === 'numValue' ? row.numValue : row.strValue;
        if (actual == null) return false;
        switch (comparator) {
          case '=':
            return actual === operand;
          case '<>':
            return actual !== operand;
          case '>':
            return actual > operand;
          case '>=':
            return actual >= operand;
          case '<':
            return actual < operand;
          default:
            return actual <= operand;
        }
      });
      if (matched) out.add(row.runId);
    }
    return out;
  }

  /** Every run satisfying `query`'s predicates, unsorted and unpaged — the shared body of
   *  {@link listRuns} (which then sorts + pages it) and {@link runFacets} (which groups it). */
  private matching(query: RunQuery): WorkflowRun[] {
    let runs = [...this.runs.values()];
    if (query.workflow) runs = runs.filter((r) => r.workflow === query.workflow);
    if (query.workflows) runs = runs.filter((r) => query.workflows?.includes(r.workflow));
    if (query.excludeWorkflows?.length) {
      runs = runs.filter((r) => !query.excludeWorkflows?.includes(r.workflow));
    }
    if (query.updatedAfter !== undefined) {
      const after = query.updatedAfter;
      runs = runs.filter((r) => r.updatedAt.getTime() >= after);
    }
    if (query.createdBefore !== undefined) {
      const before = query.createdBefore;
      runs = runs.filter((r) => r.createdAt.getTime() <= before);
    }
    if (query.wakeBefore !== undefined) {
      const before = query.wakeBefore;
      runs = runs.filter((r) => r.wakeAt != null && r.wakeAt <= before);
    }
    if (query.status) runs = runs.filter((r) => r.status === query.status);
    if (query.statuses) runs = runs.filter((r) => query.statuses?.includes(r.status));
    if (query.tag) runs = runs.filter((r) => r.tags?.includes(query.tag as string));
    // ANY of the tags, against a run that carries a SET of them — see `RunQuery.tags`.
    if (query.tags) runs = runs.filter((r) => r.tags?.some((t) => query.tags?.includes(t)));
    if (query.namespace !== undefined) runs = runs.filter((r) => r.namespace === query.namespace);
    if (query.namespaces) {
      runs = runs.filter(
        (r) => r.namespace !== undefined && query.namespaces?.includes(r.namespace),
      );
    }
    // Exact match on a value; `null` selects the runs carrying NO origin — see `RunQuery.origin`.
    if (query.origin === null) runs = runs.filter((r) => r.origin == null);
    else if (query.origin !== undefined) runs = runs.filter((r) => r.origin === query.origin);
    // `null` is a member like any other here, so a set can ask for named origins AND the
    // unattributed bucket in one predicate.
    if (query.origins) {
      runs = runs.filter((r) => query.origins?.includes(r.origin ?? null));
    }
    // Tenant: `null` = runs with no tenant, a member like any other in `tenantIds`.
    if (query.tenantId !== undefined || query.tenantIds !== undefined) {
      runs = runs.filter((r) => matchesTenantPredicates(r, query));
    }
    if (query.attributes?.length) {
      // Pushdown: intersect per-predicate candidate sets from the key-indexed side-table, so we only
      // ever materialize the runs that already satisfy EVERY attribute filter (no full per-run scan).
      let candidates: Set<string> | null = null;
      for (const f of query.attributes) {
        const next = this.candidatesForFilter(f);
        if (candidates == null) {
          candidates = next;
        } else {
          const prev: Set<string> = candidates;
          candidates = new Set([...prev].filter((id) => next.has(id)));
        }
        if (candidates.size === 0) break;
      }
      const ids = candidates ?? new Set<string>();
      this.lastAttributeCandidates = ids.size;
      runs = runs.filter((r) => ids.has(r.id));
    }
    return runs;
  }

  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    const runs = this.matching(query);
    // Newest first (matches the store adapters' `createdAt DESC`) — recent runs on top in the dashboard.
    runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const offset = query.offset ?? 0;
    const limit = query.limit ?? runs.length;
    return runs.slice(offset, offset + limit).map((r) => ({ ...r }));
  }

  async countRuns(query: Omit<RunQuery, 'limit' | 'offset'>): Promise<number> {
    return this.matching(query).length;
  }

  async runFacets(query: RunFacetQuery): Promise<RunFacetRow[]> {
    return mergeRunFacetRows(
      this.matching(query).map((run) => ({ status: run.status, origin: run.origin, count: 1 })),
    );
  }

  /** Counted over the newest `scan` matching runs for EVERY axis, not just `tag`: this store holds
   *  its runs in a Map with no index to group by, so the bound that the SQL stores need only for tags
   *  is the honest one to apply here throughout. */
  async runValueFacets(
    axis: RunValueAxis,
    query: RunFacetQuery,
    opts?: RunValueFacetOptions,
  ): Promise<RunValueFacetRow[]> {
    const runs = await this.listRuns({ ...query, limit: opts?.scan ?? RUN_VALUE_FACET_SCAN });
    return runValueFacetsFromRuns(runs, axis, opts);
  }

  private readonly schedules = new Map<string, ScheduleRecord>();

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    this.schedules.set(record.id, structuredClone(record));
  }

  async getSchedule(id: string): Promise<ScheduleRecord | null> {
    const record = this.schedules.get(id);
    return record ? structuredClone(record) : null;
  }

  async updateSchedule(
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ): Promise<boolean> {
    const record = this.schedules.get(id);
    if (!record) return false;
    if (expectedNextFireAt !== undefined && record.nextFireAt !== expectedNextFireAt) return false;
    this.schedules.set(id, { ...record, ...structuredClone(patch) });
    return true;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    return this.schedules.delete(id);
  }

  async listSchedules(query: ScheduleQuery): Promise<ScheduleRecord[]> {
    const rows = [...this.schedules.values()]
      .filter((s) => query.namespace === undefined || s.namespace === query.namespace)
      .filter((s) => query.workflow === undefined || s.workflow === query.workflow)
      .filter((s) => query.tag === undefined || (s.tags ?? []).includes(query.tag))
      .filter((s) => query.paused === undefined || s.paused === query.paused)
      .filter((s) => matchesTenantPredicates(s, query))
      .filter(
        (s) =>
          query.dueBy === undefined ||
          (!s.paused && s.nextFireAt !== null && s.nextFireAt <= query.dueBy),
      )
      .sort(
        (a, b) =>
          (a.nextFireAt ?? Number.POSITIVE_INFINITY) - (b.nextFireAt ?? Number.POSITIVE_INFINITY) ||
          a.id.localeCompare(b.id),
      );
    const offset = query.offset ?? 0;
    return rows
      .slice(offset, query.limit != null ? offset + query.limit : undefined)
      .map((s) => structuredClone(s));
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const rows = [...this.checkpoints.values()]
      .filter((cp) => cp.runId === runId)
      .sort((a, b) => a.seq - b.seq)
      .map((cp) => ({ ...cp }));
    this.lastCheckpointRowsRead = rows.length;
    this.checkpointRowsRead += rows.length;
    return rows;
  }

  async listCheckpointsForReplay(runId: string): Promise<StepCheckpoint[]> {
    return (await this.listCheckpoints(runId)).map((cp) => {
      if (cp.status !== 'completed') return cp;
      const { input: _input, ...rest } = cp;
      return rest;
    });
  }

  private runCheckpoints(runId: string): StepCheckpoint[] {
    return [...this.checkpoints.values()].filter((cp) => cp.runId === runId);
  }

  async checkpointStats(
    runId: string,
    opts?: { group?: string | undefined },
  ): Promise<CheckpointStat[]> {
    return checkpointStatsOf(this.runCheckpoints(runId), opts);
  }

  async queryCheckpoints(runId: string, query: CheckpointQuery): Promise<StepCheckpoint[]> {
    const rows = queryCheckpointsOf(this.runCheckpoints(runId), query).map((cp) => ({ ...cp }));
    this.lastCheckpointRowsRead = rows.length;
    this.checkpointRowsRead += rows.length;
    return rows;
  }

  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    let latest: StepCheckpoint | undefined;
    for (const cp of this.checkpoints.values()) {
      if (cp.runId !== runId || cp.name !== name) continue;
      if (!latest || cp.seq > latest.seq) latest = cp;
    }
    this.lastCheckpointRowsRead = latest ? 1 : 0;
    return latest ? { ...latest } : undefined;
  }

  async hasCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<boolean> {
    return (await this.countCheckpoints(runId, fromSeq, toSeq, statuses)) > 0;
  }

  async countCheckpoints(
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ): Promise<number> {
    let n = 0;
    for (const cp of this.checkpoints.values()) {
      if (
        cp.runId === runId &&
        cp.seq >= fromSeq &&
        cp.seq <= toSeq &&
        statuses.includes(cp.status)
      )
        n += 1;
    }
    return n;
  }

  async listCheckpointsByNamePrefixOfRuns(
    runIds: string[],
    prefixes: string[],
  ): Promise<StepCheckpoint[]> {
    const rows: StepCheckpoint[] = [];
    for (const id of new Set(runIds)) {
      rows.push(...(await this.listCheckpointsByNamePrefix(id, prefixes)));
    }
    return rows;
  }

  async listCheckpointsByNamePrefix(runId: string, prefixes: string[]): Promise<StepCheckpoint[]> {
    const rows = [...this.checkpoints.values()]
      .filter((cp) => cp.runId === runId && prefixes.some((p) => cp.name.startsWith(p)))
      .sort((a, b) => a.seq - b.seq)
      .map((cp) => ({ ...cp }));
    this.lastCheckpointRowsRead = rows.length;
    this.checkpointRowsRead += rows.length;
    return rows;
  }
}
