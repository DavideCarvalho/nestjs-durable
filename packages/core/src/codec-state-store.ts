import type {
  BufferedSignalRow,
  CheckpointQuery,
  CheckpointStat,
  ChildWait,
  OwnedLeaseReclaim,
  RetentionPolicy,
  RunFacetQuery,
  RunFacetRow,
  RunQuery,
  RunStatus,
  RunValueAxis,
  RunValueFacetOptions,
  RunValueFacetRow,
  ScheduleQuery,
  ScheduleRecord,
  SignalWaiter,
  StateStore,
  StepCheckpoint,
  StepResultSettlement,
  StepSettlement,
  StepStart,
  WorkflowRun,
} from './interfaces';

/**
 * Transforms a payload value as it crosses the store boundary — e.g. encrypt-at-rest, compress, or
 * redact PII. `decode` must be the exact inverse of `encode`. Both are synchronous (use a local
 * cipher / codec); wrap an async KMS yourself if you need one.
 */
export interface PayloadCodec {
  encode(value: unknown): unknown;
  decode(value: unknown): unknown;
}

/** What {@link CodecStateStore} runs through the codec. */
export interface CodecStateStoreOptions {
  /**
   * `'payloads'` (default, the historical behaviour): run/step `input` + `output` only (plus a
   * schedule's `input` and buffered signal/event payloads, which are always encoded). **Know what
   * that leaves in the clear**: step `events` (everything step code passes to `ctx.log` and every
   * sub-step outcome) and the structured step/run `error` (message, stack, details). A deployment
   * sold as "encrypted payloads" still leaks whatever its steps log or throw.
   *
   * `'extended'`: also encode step `events`, step `error` and run `error`. Searchable metadata (ids,
   * status, workflow, tags, search attributes, namespace, origin, timestamps) stays clear — it must
   * remain queryable. ONLY enable on a FRESH table, or with a codec whose `decode` recognizes its own
   * ciphertext and passes other values through: rows written before the switch hold those fields as
   * plaintext, and a decode that can't tell would garble them.
   */
  coverage?: 'payloads' | 'extended';
}

/**
 * A `StateStore` decorator that runs run/step **payloads** through a {@link PayloadCodec} — encoded
 * on write, decoded on read — so they're never stored in the clear. Adapter-agnostic: wrap any
 * store. Searchable metadata (id, status, workflow, tags, timestamps) is left untouched so the
 * dashboard, queries, and recovery still work. See {@link CodecStateStoreOptions.coverage} for
 * exactly which fields are covered — the default covers `input`/`output` only.
 *
 * ```ts
 * const store = new CodecStateStore(new TypeOrmStateStore(ds), aesCodec, { coverage: 'extended' });
 * ```
 */
export class CodecStateStore implements StateStore {
  private readonly extended: boolean;

  /** Atomic claims touch only searchable metadata and bypass payload encoding. */
  readonly tryAdmitSingleton?: (
    runId: string,
    tag: string,
    workflow: string,
    limit: number,
    retryWakeAt?: number,
  ) => Promise<boolean>;

  /**
   * Forwarded verbatim — a facet cell counts `status`/`origin`, neither of which the codec touches
   * (it encodes payloads: input/output, plus events/error under `extended` coverage). Bound as a
   * PROPERTY, and only when the inner store actually aggregates, so `store.runFacets?.()` still
   * reports absence through the wrapper instead of resolving to a silently wrong empty result.
   */
  readonly runFacets?: (query: RunFacetQuery) => Promise<RunFacetRow[]>;

  /**
   * Forwarded verbatim, and safe to: the axes a value facet enumerates are searchable metadata
   * (workflow, status, origin, namespace, tags, search attributes), none of which the codec encodes.
   * Bound the same conditional way as {@link runFacets} so absence is reported, not faked.
   */
  readonly runValueFacets?: (
    axis: RunValueAxis,
    query: RunFacetQuery,
    opts?: RunValueFacetOptions,
  ) => Promise<RunValueFacetRow[]>;

  /** Forwarded verbatim (deletes touch no payload). Bound only when the inner store has it, so the
   *  engine's per-run fallback still kicks in through the wrapper. */
  readonly deleteRuns?: (runIds: string[]) => Promise<void>;

  /** Decodes the runs like {@link listIncompleteRuns}. Bound only when the inner store has it, so
   *  the engine's list-and-filter fallback still kicks in through the wrapper. */
  readonly listOrphanedRuns?: (
    nowMs: number,
    limit: number,
    namespace?: string,
    ownedBy?: OwnedLeaseReclaim,
  ) => Promise<WorkflowRun[]>;

  /** Encodes the patch like {@link updateRun}. Bound only when the inner store has it, so the
   *  engine's read-then-write fallback still kicks in through the wrapper. */
  readonly updateRunIf?: (
    runId: string,
    expectedStatuses: RunStatus[],
    patch: Partial<WorkflowRun>,
  ) => Promise<boolean>;

  /** Encodes like {@link saveCheckpoint}. Bound only when the inner store has it, so the engine's
   *  plain-save fallback still kicks in through the wrapper. */
  readonly saveCheckpointIfPending?: (checkpoint: StepCheckpoint) => Promise<boolean>;
  /** Encodes each checkpoint like {@link saveCheckpoint}. Bound only when the inner store has it. */
  readonly saveCheckpointsIfPending?: (checkpoints: StepCheckpoint[]) => Promise<boolean[]>;
  /** Encodes each settlement's payloads like {@link saveCheckpoint}. Bound only when the inner store
   *  has it, so the engine's whole-row fallback still kicks in through the wrapper. */
  readonly settleCheckpointsIfPending?: (settlements: StepSettlement[]) => Promise<boolean[]>;
  /** Encodes each result's payloads, decodes each row read back. Bound only when the inner store
   *  has it. */
  readonly settleResultsIfPending?: (
    results: StepResultSettlement[],
  ) => Promise<(StepCheckpoint | null)[]>;
  /** Encodes like {@link saveCheckpoint}. Bound only when the inner store has it. */
  readonly insertCheckpointIfAbsent?: (checkpoint: StepCheckpoint) => Promise<boolean>;
  /** Decodes the row read back. Bound only when the inner store has it and step `events` are stored
   *  in the clear (the inner store appends to them); under `'extended'` coverage the engine's
   *  read-apply-write fallback runs through this wrapper's decoding reads and encoding writes. */
  readonly recordStepStart?: (start: StepStart) => Promise<StepCheckpoint | null>;
  /** Decodes each run claimed. Bound only when the inner store has it. */
  readonly claimPendingRuns?: (
    limit: number,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    namespace?: string,
  ) => Promise<WorkflowRun[]>;
  /** Decodes the run read. Bound only when the inner store has it. */
  readonly tryLockRunAndGet?: (
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
  ) => Promise<WorkflowRun | null>;
  /** Decodes the run read; event ids carry no payload. Bound only when the inner store has it. */
  readonly tryLockRunAndGetWithEvents?: (
    runId: string,
    owner: string,
    leaseUntilMs: number,
    nowMs: number,
    eventName: string,
    eventLimit: number,
  ) => Promise<{ run: WorkflowRun; eventIds: string[] } | null>;
  /** Forwarded verbatim: ids and seqs carry no payload. Bound only when the inner store has it. */
  readonly listEventIdsAndSettledSeqs?: (
    eventName: string,
    eventLimit: number,
    runId: string,
    seqs: number[],
  ) => Promise<{ eventIds: string[]; settledSeqs: number[] }>;
  /** Encodes each checkpoint written. Bound only when the inner store has it. */
  readonly saveCheckpoints?: (checkpoints: StepCheckpoint[]) => Promise<void>;
  /** Decodes each checkpoint read like {@link listCheckpoints}. Bound only when the inner store has
   *  it, so the engine's full-read fallback still kicks in through the wrapper. */
  readonly listCheckpointsForReplay?: (runId: string) => Promise<StepCheckpoint[]>;
  /** Decodes each checkpoint read. Bound only when the inner store has it. */
  readonly getCheckpointsForSettle?: (runId: string, seqs: number[]) => Promise<StepCheckpoint[]>;
  /** Decodes each checkpoint read. Bound only when the inner store has it. */
  readonly getCheckpoints?: (runId: string, seqs: number[]) => Promise<StepCheckpoint[]>;
  /** Forwarded verbatim — reads no payload. Bound only when the inner store has it. */
  readonly hasCheckpoints?: (
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ) => Promise<boolean>;
  /** Forwarded verbatim — a count reads no payload. Bound only when the inner store has it. */
  readonly countCheckpoints?: (
    runId: string,
    fromSeq: number,
    toSeq: number,
    statuses: StepCheckpoint['status'][],
  ) => Promise<number>;

  /** Forwarded verbatim — retention selects by status/updatedAt/scope, never by payload. Bound only
   *  when the inner store prunes, so the retention poller still sees (and warns about) its absence. */
  readonly pruneTerminalRuns?: (
    policy: RetentionPolicy,
    nowMs: number,
    limit: number,
  ) => Promise<number>;

  /** Forwarded verbatim — the buckets aggregate names, statuses and timestamps, never a payload.
   *  Bound only when the inner store aggregates, so the run detail's fallback still applies. */
  readonly checkpointStats?: (
    runId: string,
    opts?: { group?: string | undefined },
  ) => Promise<CheckpointStat[]>;
  /** Filters on unencoded columns, then decodes the rows like {@link listCheckpoints}. Bound only
   *  when the inner store has it. */
  readonly queryCheckpoints?: (runId: string, query: CheckpointQuery) => Promise<StepCheckpoint[]>;

  /** Forwarded verbatim — a count reads no payload. Bound only when the inner store counts, so the
   *  engine's facet/listing fallback still applies through the wrapper. */
  readonly countRuns?: (query: Omit<RunQuery, 'limit' | 'offset'>) => Promise<number>;
  /** The placeholder checkpoints are encoded like any other checkpoint. */
  readonly registerChildWaits?: (entries: ChildWait[]) => Promise<void>;
  /** The folded checkpoint carries the children's outputs, so it is encoded. */
  readonly compactCheckpoints?: (
    runId: string,
    fromSeq: number,
    toSeq: number,
    into: StepCheckpoint,
  ) => Promise<void>;
  /** Decodes each run like {@link getRun}. Bound only when the inner store has it. */
  readonly getRuns?: (runIds: string[]) => Promise<WorkflowRun[]>;
  /** Forwarded verbatim: ids carry no payload. */
  readonly listFinishedRunIds?: (runIds: string[]) => Promise<string[]>;
  /** Forwarded verbatim: a group name is not encoded. */
  readonly listPendingStepGroups?: (statuses: RunStatus[]) => Promise<string[]>;
  /** Decodes each checkpoint. Bound only when the inner store has it. */
  readonly listCheckpointsByNamePrefixOfRuns?: (
    runIds: string[],
    prefixes: string[],
  ) => Promise<StepCheckpoint[]>;
  /** Decodes each payload like {@link takeBufferedSignal}. Bound only when the inner store has it. */
  readonly listBufferedSignals?: (
    tokenPrefix: string,
    afterId: string | undefined,
    limit: number,
  ) => Promise<BufferedSignalRow[]>;
  /** Forwarded verbatim — deletes by row id. */
  readonly deleteBufferedSignals?: (ids: string[]) => Promise<void>;
  /** Decodes the payload like {@link takeBufferedSignal}. Bound only when the inner store has it. */
  readonly takeOldestBufferedSignal?: (
    tokens: string[],
  ) => Promise<{ token: string; payload: unknown } | null>;
  /** Forwarded verbatim — a signal id record carries no payload. */
  readonly claimSignalId?: (
    token: string,
    id: string,
    expiresAt: number,
    nowMs: number,
  ) => Promise<boolean>;
  /** Forwarded verbatim. */
  readonly releaseSignalId?: (token: string, id: string) => Promise<void>;
  /** Forwarded verbatim. */
  readonly deleteExpiredSignalIds?: (nowMs: number, limit: number) => Promise<number>;
  /** Forwarded verbatim — a waiter carries no payload. */
  readonly listSignalWaitersByRun?: (runIds: string[]) => Promise<SignalWaiter[]>;
  /** Forwarded verbatim — a waiter carries no payload. */
  readonly hasSignalWaiter?: (runId: string, tokenPrefix: string) => Promise<boolean>;

  /** Schedules persist their run `input` inside `spec` — encoded like any other payload. Bound only
   *  when the inner store persists schedules, so `engine.schedules` reports absence faithfully. */
  readonly saveSchedule?: (record: ScheduleRecord) => Promise<void>;
  readonly getSchedule?: (id: string) => Promise<ScheduleRecord | null>;
  readonly updateSchedule?: (
    id: string,
    patch: Partial<Omit<ScheduleRecord, 'id' | 'createdAt'>>,
    expectedNextFireAt?: number | null,
  ) => Promise<boolean>;
  readonly deleteSchedule?: (id: string) => Promise<boolean>;
  readonly listSchedules?: (query: ScheduleQuery) => Promise<ScheduleRecord[]>;

  constructor(
    private readonly inner: StateStore,
    private readonly codec: PayloadCodec,
    options: CodecStateStoreOptions = {},
  ) {
    this.extended = options.coverage === 'extended';
    if (inner.tryAdmitSingleton) this.tryAdmitSingleton = inner.tryAdmitSingleton.bind(inner);
    const deleteRuns = inner.deleteRuns;
    if (deleteRuns) this.deleteRuns = (ids) => deleteRuns.call(inner, ids);
    const orphans = inner.listOrphanedRuns;
    if (orphans)
      this.listOrphanedRuns = async (nowMs, limit, namespace, ownedBy) =>
        (await orphans.call(inner, nowMs, limit, namespace, ownedBy)).map(
          (r) => this.decRun(r) as WorkflowRun,
        );
    const updateIf = inner.updateRunIf;
    if (updateIf)
      this.updateRunIf = (runId, expected, patch) =>
        updateIf.call(inner, runId, expected, this.encRunPatch(patch));
    const saveIfPending = inner.saveCheckpointIfPending;
    if (saveIfPending)
      this.saveCheckpointIfPending = (cp) => saveIfPending.call(inner, this.encCp(cp));
    const saveManyIfPending = inner.saveCheckpointsIfPending;
    if (saveManyIfPending)
      this.saveCheckpointsIfPending = (cps) =>
        saveManyIfPending.call(
          inner,
          cps.map((cp) => this.encCp(cp)),
        );
    const settleMany = inner.settleCheckpointsIfPending;
    if (settleMany)
      this.settleCheckpointsIfPending = (settlements) =>
        settleMany.call(
          inner,
          settlements.map((s) => this.encSettlement(s)),
        );
    const settleResults = inner.settleResultsIfPending;
    if (settleResults)
      this.settleResultsIfPending = async (results) =>
        (
          await settleResults.call(
            inner,
            results.map((r) => this.encSettlement(r)),
          )
        ).map((cp) => this.decCp(cp));
    const recordStart = inner.recordStepStart;
    if (recordStart && !this.extended)
      this.recordStepStart = async (start) => this.decCp(await recordStart.call(inner, start));
    const insertIfAbsent = inner.insertCheckpointIfAbsent;
    if (insertIfAbsent)
      this.insertCheckpointIfAbsent = (cp) => insertIfAbsent.call(inner, this.encCp(cp));
    const claim = inner.claimPendingRuns;
    if (claim)
      this.claimPendingRuns = async (limit, owner, leaseUntilMs, nowMs, namespace) =>
        (await claim.call(inner, limit, owner, leaseUntilMs, nowMs, namespace)).map(
          (r) => this.decRun(r) as WorkflowRun,
        );
    const lockAndGet = inner.tryLockRunAndGet;
    if (lockAndGet)
      this.tryLockRunAndGet = async (runId, owner, leaseUntilMs, nowMs) =>
        this.decRun(await lockAndGet.call(inner, runId, owner, leaseUntilMs, nowMs));
    const lockWithEvents = inner.tryLockRunAndGetWithEvents;
    if (lockWithEvents)
      this.tryLockRunAndGetWithEvents = async (runId, owner, until, now, eventName, limit) => {
        const leased = await lockWithEvents.call(inner, runId, owner, until, now, eventName, limit);
        return leased
          ? { run: this.decRun(leased.run) as WorkflowRun, eventIds: leased.eventIds }
          : null;
      };
    const look = inner.listEventIdsAndSettledSeqs;
    if (look)
      this.listEventIdsAndSettledSeqs = (eventName, limit, runId, seqs) =>
        look.call(inner, eventName, limit, runId, seqs);
    const saveMany = inner.saveCheckpoints;
    if (saveMany)
      this.saveCheckpoints = (cps) =>
        saveMany.call(
          inner,
          cps.map((cp) => this.encCp(cp)),
        );
    const listForReplay = inner.listCheckpointsForReplay;
    if (listForReplay)
      this.listCheckpointsForReplay = async (runId) =>
        (await listForReplay.call(inner, runId)).map((cp) => this.decCp(cp));
    const getForSettle = inner.getCheckpointsForSettle;
    if (getForSettle)
      this.getCheckpointsForSettle = async (runId, seqs) =>
        (await getForSettle.call(inner, runId, seqs)).map((cp) => this.decCp(cp));
    const getMany = inner.getCheckpoints;
    if (getMany)
      this.getCheckpoints = async (runId, seqs) =>
        (await getMany.call(inner, runId, seqs)).map((cp) => this.decCp(cp));
    const hasCps = inner.hasCheckpoints;
    if (hasCps)
      this.hasCheckpoints = (runId, from, to, statuses) =>
        hasCps.call(inner, runId, from, to, statuses);
    const countCps = inner.countCheckpoints;
    if (countCps)
      this.countCheckpoints = (runId, from, to, statuses) =>
        countCps.call(inner, runId, from, to, statuses);
    const stats = inner.checkpointStats;
    if (stats) this.checkpointStats = (runId, opts) => stats.call(inner, runId, opts);
    const queryCps = inner.queryCheckpoints;
    if (queryCps)
      this.queryCheckpoints = async (runId, query) =>
        (await queryCps.call(inner, runId, query)).map((c) => this.decCp(c));
    const prune = inner.pruneTerminalRuns;
    if (prune)
      this.pruneTerminalRuns = (policy, now, limit) => prune.call(inner, policy, now, limit);
    const count = inner.countRuns;
    if (count) this.countRuns = (query) => count.call(inner, query);
    const registerChildWaits = inner.registerChildWaits;
    if (registerChildWaits)
      this.registerChildWaits = (entries) =>
        registerChildWaits.call(
          inner,
          entries.map((e) => ({ waiter: e.waiter, checkpoint: this.encCp(e.checkpoint) })),
        );
    const compact = inner.compactCheckpoints;
    if (compact)
      this.compactCheckpoints = (runId, fromSeq, toSeq, into) =>
        compact.call(inner, runId, fromSeq, toSeq, this.encCp(into));
    const getRuns = inner.getRuns;
    if (getRuns)
      this.getRuns = async (runIds) =>
        (await getRuns.call(inner, runIds)).map((r) => this.decRun(r) as WorkflowRun);
    const finished = inner.listFinishedRunIds;
    if (finished) this.listFinishedRunIds = (runIds) => finished.call(inner, runIds);
    const stepGroups = inner.listPendingStepGroups;
    if (stepGroups) this.listPendingStepGroups = (statuses) => stepGroups.call(inner, statuses);
    const prefixedOfRuns = inner.listCheckpointsByNamePrefixOfRuns;
    if (prefixedOfRuns)
      this.listCheckpointsByNamePrefixOfRuns = async (runIds, prefixes) =>
        (await prefixedOfRuns.call(inner, runIds, prefixes)).map((c) => this.decCp(c));
    const listBuffered = inner.listBufferedSignals;
    if (listBuffered)
      this.listBufferedSignals = async (tokenPrefix, afterId, limit) =>
        (await listBuffered.call(inner, tokenPrefix, afterId, limit)).map((row) => ({
          ...row,
          payload: this.dec(row.payload),
        }));
    const deleteBuffered = inner.deleteBufferedSignals;
    if (deleteBuffered) this.deleteBufferedSignals = (ids) => deleteBuffered.call(inner, ids);
    const takeOldest = inner.takeOldestBufferedSignal;
    if (takeOldest)
      this.takeOldestBufferedSignal = async (tokens) => {
        const taken = await takeOldest.call(inner, tokens);
        return taken ? { token: taken.token, payload: this.dec(taken.payload) } : null;
      };
    const { claimSignalId, releaseSignalId, deleteExpiredSignalIds } = inner;
    if (claimSignalId)
      this.claimSignalId = (token, id, expiresAt, nowMs) =>
        claimSignalId.call(inner, token, id, expiresAt, nowMs);
    if (releaseSignalId)
      this.releaseSignalId = (token, id) => releaseSignalId.call(inner, token, id);
    if (deleteExpiredSignalIds)
      this.deleteExpiredSignalIds = (nowMs, limit) =>
        deleteExpiredSignalIds.call(inner, nowMs, limit);
    const byRun = inner.listSignalWaitersByRun;
    if (byRun) this.listSignalWaitersByRun = (runIds) => byRun.call(inner, runIds);
    const hasWaiter = inner.hasSignalWaiter;
    if (hasWaiter)
      this.hasSignalWaiter = (runId, tokenPrefix) => hasWaiter.call(inner, runId, tokenPrefix);

    const { saveSchedule, getSchedule, updateSchedule, deleteSchedule, listSchedules } = inner;
    if (saveSchedule && getSchedule && updateSchedule && deleteSchedule && listSchedules) {
      this.saveSchedule = (r) => saveSchedule.call(inner, this.encSchedule(r));
      this.getSchedule = async (id) => this.decSchedule(await getSchedule.call(inner, id));
      this.updateSchedule = (id, patch, expected) =>
        updateSchedule.call(
          inner,
          id,
          patch.spec ? { ...patch, spec: this.encSpec(patch.spec) } : patch,
          expected,
        );
      this.deleteSchedule = (id) => deleteSchedule.call(inner, id);
      this.listSchedules = async (q) =>
        (await listSchedules.call(inner, q)).map((r) => this.decSchedule(r) as ScheduleRecord);
    }
    const facets = inner.runFacets;
    if (facets) this.runFacets = (query) => facets.call(inner, query);
    const valueFacets = inner.runValueFacets;
    if (valueFacets) {
      this.runValueFacets = (axis, query, opts) => valueFacets.call(inner, axis, query, opts);
    }
  }

  private enc(v: unknown): unknown {
    return v === undefined ? undefined : this.codec.encode(v);
  }
  private dec(v: unknown): unknown {
    return v === undefined ? undefined : this.codec.decode(v);
  }

  private encRun(run: WorkflowRun): WorkflowRun {
    const next = { ...run, input: this.enc(run.input), output: this.enc(run.output) };
    if (this.extended && run.error !== undefined) {
      next.error = this.enc(run.error) as WorkflowRun['error'];
    }
    return next;
  }
  private decRun<T extends WorkflowRun | null>(run: T): T {
    if (!run) return run;
    const next = { ...run, input: this.dec(run.input), output: this.dec(run.output) };
    if (this.extended && run.error !== undefined) {
      next.error = this.dec(run.error) as WorkflowRun['error'];
    }
    return next;
  }
  private encCp(cp: StepCheckpoint): StepCheckpoint {
    const next = { ...cp, input: this.enc(cp.input), output: this.enc(cp.output) };
    if (this.extended) {
      if (cp.events !== undefined) next.events = this.enc(cp.events) as StepCheckpoint['events'];
      if (cp.error !== undefined) next.error = this.enc(cp.error) as StepCheckpoint['error'];
    }
    return next;
  }
  private encSettlement<S extends StepSettlement | StepResultSettlement>(settlement: S): S {
    const next = { ...settlement, output: this.enc(settlement.output) };
    if (this.extended) {
      if (settlement.events !== undefined) {
        next.events = this.enc(settlement.events) as StepSettlement['events'];
      }
      if (settlement.error !== undefined) {
        next.error = this.enc(settlement.error) as StepSettlement['error'];
      }
    }
    return next;
  }
  private decCp<T extends StepCheckpoint | null>(cp: T): T {
    if (!cp) return cp;
    const next = { ...cp, input: this.dec(cp.input), output: this.dec(cp.output) };
    if (this.extended) {
      if (cp.events !== undefined) next.events = this.dec(cp.events) as StepCheckpoint['events'];
      if (cp.error !== undefined) next.error = this.dec(cp.error) as StepCheckpoint['error'];
    }
    return next;
  }

  private encSpec(spec: Record<string, unknown>): Record<string, unknown> {
    return 'input' in spec ? { ...spec, input: this.enc(spec.input) } : spec;
  }
  private encSchedule(r: ScheduleRecord): ScheduleRecord {
    return { ...r, spec: this.encSpec(r.spec) };
  }
  private decSchedule(r: ScheduleRecord | null): ScheduleRecord | null {
    if (!r || !('input' in r.spec)) return r;
    return { ...r, spec: { ...r.spec, input: this.dec(r.spec.input) } };
  }

  ensureSchema(): Promise<void> {
    return this.inner.ensureSchema?.() ?? Promise.resolve();
  }

  createRun(run: WorkflowRun): Promise<void> {
    return this.inner.createRun(this.encRun(run));
  }
  updateRun(runId: string, patch: Partial<WorkflowRun>): Promise<void> {
    return this.inner.updateRun(runId, this.encRunPatch(patch));
  }
  private encRunPatch(patch: Partial<WorkflowRun>): Partial<WorkflowRun> {
    const next = { ...patch };
    if ('input' in patch) next.input = this.enc(patch.input);
    if ('output' in patch) next.output = this.enc(patch.output);
    // An explicit `error: undefined` clears the column — leave it undefined, never encode it.
    if (this.extended && patch.error !== undefined) {
      next.error = this.enc(patch.error) as WorkflowRun['error'];
    }
    return next;
  }
  async getRun(runId: string): Promise<WorkflowRun | null> {
    return this.decRun(await this.inner.getRun(runId));
  }
  deleteRun(runId: string): Promise<void> {
    return this.inner.deleteRun(runId);
  }
  async getCheckpoint(runId: string, seq: number): Promise<StepCheckpoint | null> {
    return this.decCp(await this.inner.getCheckpoint(runId, seq));
  }
  saveCheckpoint(checkpoint: StepCheckpoint): Promise<void> {
    return this.inner.saveCheckpoint(this.encCp(checkpoint));
  }
  transaction<T>(
    work: (tx: {
      raw: unknown;
      saveCheckpoint: (cp: StepCheckpoint) => Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    if (!this.inner.transaction) {
      throw new Error('the wrapped store does not support transactions');
    }
    // Encode the checkpoint inside the tx, so payloads stay encoded at rest like the normal path.
    return this.inner.transaction((tx) =>
      work({ raw: tx.raw, saveCheckpoint: (cp) => tx.saveCheckpoint(this.encCp(cp)) }),
    );
  }
  async listIncompleteRuns(namespace?: string): Promise<WorkflowRun[]> {
    return (await this.inner.listIncompleteRuns(namespace)).map((r) => this.decRun(r));
  }
  async listPendingRuns(limit: number, namespace?: string): Promise<WorkflowRun[]> {
    return (await this.inner.listPendingRuns(limit, namespace)).map((r) => this.decRun(r));
  }
  async listDueTimers(nowMs: number, namespace?: string, limit?: number): Promise<WorkflowRun[]> {
    return (await this.inner.listDueTimers(nowMs, namespace, limit)).map((r) => this.decRun(r));
  }
  tryLockRun(runId: string, owner: string, leaseUntilMs: number, nowMs: number): Promise<boolean> {
    return this.inner.tryLockRun(runId, owner, leaseUntilMs, nowMs);
  }
  releaseRunLock(runId: string, owner?: string): Promise<void> {
    return owner === undefined
      ? this.inner.releaseRunLock(runId)
      : this.inner.releaseRunLock(runId, owner);
  }
  renewRunLock(runId: string, owner: string, leaseUntilMs: number): Promise<boolean> {
    return this.inner.renewRunLock(runId, owner, leaseUntilMs);
  }
  putSignalWaiter(waiter: SignalWaiter): Promise<void> {
    return this.inner.putSignalWaiter(waiter);
  }
  takeSignalWaiter(token: string): Promise<SignalWaiter | null> {
    return this.inner.takeSignalWaiter(token);
  }
  listSignalWaiters(prefix: string): Promise<SignalWaiter[]> {
    return this.inner.listSignalWaiters(prefix);
  }
  removeSignalWaiter(waiter: SignalWaiter): Promise<void> {
    return this.inner.removeSignalWaiter(waiter);
  }
  bufferSignal(token: string, payload: unknown): Promise<void> {
    return this.inner.bufferSignal(token, this.enc(payload));
  }
  async takeBufferedSignal(token: string): Promise<{ payload: unknown } | null> {
    const buffered = await this.inner.takeBufferedSignal(token);
    return buffered && { payload: this.dec(buffered.payload) };
  }
  bufferEvent(input: {
    name: string;
    payload: unknown;
    id: string;
    publishedAt: number;
  }): Promise<void> {
    return this.inner.bufferEvent({ ...input, payload: this.enc(input.payload) });
  }
  async listBufferedEvents(
    name: string,
    limit: number,
  ): Promise<Array<{ id: string; payload: unknown; publishedAt: number }>> {
    const events = await this.inner.listBufferedEvents(name, limit);
    return events.map((e) => ({ ...e, payload: this.dec(e.payload) }));
  }
  removeBufferedEvent(id: string): Promise<boolean> {
    return this.inner.removeBufferedEvent(id);
  }
  async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    return (await this.inner.listRuns(query)).map((r) => this.decRun(r));
  }

  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    return (await this.inner.listCheckpoints(runId)).map((c) => this.decCp(c));
  }
  async getLatestCheckpointByName(
    runId: string,
    name: string,
  ): Promise<StepCheckpoint | undefined> {
    // Forward the targeted read when the inner store implements it; otherwise fall back to the
    // (always-present) listCheckpoints scan so wrapping a legacy custom store keeps working.
    if (this.inner.getLatestCheckpointByName) {
      const cp = await this.inner.getLatestCheckpointByName(runId, name);
      return cp ? this.decCp(cp) : undefined;
    }
    let latest: StepCheckpoint | undefined;
    for (const cp of await this.inner.listCheckpoints(runId)) if (cp.name === name) latest = cp;
    return latest ? this.decCp(latest) : undefined;
  }
  async listCheckpointsByNamePrefix(runId: string, prefixes: string[]): Promise<StepCheckpoint[]> {
    const matches = this.inner.listCheckpointsByNamePrefix
      ? await this.inner.listCheckpointsByNamePrefix(runId, prefixes)
      : (await this.inner.listCheckpoints(runId)).filter((cp) =>
          prefixes.some((p) => cp.name.startsWith(p)),
        );
    return matches.map((c) => this.decCp(c));
  }
}
