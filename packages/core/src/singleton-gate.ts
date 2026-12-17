import type { SingletonConfig, SingletonLimit, SingletonQueueSnapshot } from './engine';
import { SchemaValidationError, SingletonQueueFullError } from './errors';
import type { StateStore, WorkflowRun } from './interfaces';
import {
  SINGLETON_ACTIVE_STATUSES,
  SINGLETON_ADMITTED_TAG,
  SINGLETON_TRACKED_TAG,
  singletonKeyTag,
} from './singleton-admission';

const SINGLETON_RETRY_MS = 1000;
/** What a singleton run's key tag starts with: `singleton:<key>`. */
const SINGLETON_TAG_PREFIX = 'singleton:';
/**
 * Max jitter (ms, each direction) added to {@link SINGLETON_RETRY_MS} so a queue of N gated runs
 * doesn't wake in lockstep and stampede the admission scan. Each retry picks an independent offset
 * in `[-SINGLETON_RETRY_JITTER_MS, +SINGLETON_RETRY_JITTER_MS]`.
 */
const SINGLETON_RETRY_JITTER_MS = 250;
/** Claims a database may abort as a lock conflict before the run waits for its retry timer instead. */
const ADMISSION_ATTEMPTS = 3;
const ADMISSION_BACKOFF_MS = 40;

/**
 * Deadlock and serialization failure on Postgres and MySQL, and Prisma's name for either. Prisma's
 * driver adapters report them as a `TransactionWriteConflict` kind or the driver's `originalCode`.
 */
const LOCK_CONFLICT_CODES = new Set([
  '40P01',
  '40001',
  'ER_LOCK_DEADLOCK',
  '1213',
  'P2034',
  'TransactionWriteConflict',
]);

/** Whether a store error, through any driver or ORM wrapper around it, is an aborted lock conflict. */
export function isLockConflict(error: unknown): boolean {
  const seen = new Set<unknown>();
  const pending = [error];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== 'object' || current === null || seen.has(current)) continue;
    seen.add(current);
    const e = current as Record<string, unknown>;
    for (const code of [e.code, e.errno, e.sqlState, e.sqlstate, e.originalCode, e.kind]) {
      if (LOCK_CONFLICT_CODES.has(String(code))) return true;
    }
    pending.push(e.cause, e.driverError, e.originalError, e.meta, e.driverAdapterError);
  }
  return false;
}

export interface SingletonGateDeps {
  store: Pick<StateStore, 'listRuns' | 'updateRun' | 'tryAdmitSingleton'>;
  clock: () => number;
  /** Hand a gated run to the run dispatcher (fire-and-forget, like the engine's other dispatches). */
  dispatch: (runId: string) => void;
  /** Resolve a settled run's singleton config from the engine's workflow registry. */
  configFor: (run: WorkflowRun) => SingletonConfig | undefined;
  /** A run just took a slot (not a holder confirming its own): `waitedMs` since it was created. */
  onAdmitted?: ((run: WorkflowRun, key: string, waitedMs: number) => void) | undefined;
}

/**
 * What {@link SingletonGate.admit} answers for a turn whose stored input no longer parses: the parse
 * error as a {@link SchemaValidationError} coded `invalid_input`. The engine fails the turn with it
 * before the body runs, so no user code runs without a slot.
 */
export class UnparseableStoredInput {
  constructor(readonly error: SchemaValidationError) {}
}

/**
 * The input a turn's singleton key reads: the stored input as sent without `parseInput`, as it
 * always was; with it, the parsed value, or an {@link UnparseableStoredInput} when the stored input
 * no longer parses.
 */
async function admissionInput(
  run: WorkflowRun,
  parseInput: ((input: unknown) => unknown) | undefined,
): Promise<unknown> {
  if (!parseInput) return run.input;
  try {
    return await parseInput(run.input);
  } catch (err) {
    return new UnparseableStoredInput(
      err instanceof SchemaValidationError && err.code === 'invalid_input'
        ? err
        : new SchemaValidationError(
            `workflow "${run.workflow}" input`,
            [{ message: err instanceof Error ? err.message : String(err) }],
            'invalid_input',
          ),
    );
  }
}

/** Resolve a static or dynamic singleton number, checking it is a non-negative integer. */
async function resolveSingletonNumber(
  value: number | SingletonLimit,
  field: 'limit' | 'maxQueueDepth',
  key: string,
  input: unknown,
): Promise<number> {
  const resolved = typeof value === 'number' ? value : await value(key, input);
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new Error(
      `singleton ${field} must be a non-negative integer; for key "${key}" it answered ${String(resolved)}`,
    );
  }
  return resolved;
}

/**
 * The limit a singleton admits against now: the number it states, 1 when it states none, or what its
 * dynamic limit answers for this key and input. Anything but a non-negative integer throws. `0`
 * admits no new run until it grows; holders keep their slots.
 */
export async function resolveSingletonLimit(
  cfg: SingletonConfig,
  key: string,
  input: unknown,
): Promise<number> {
  if (cfg.limit === undefined) return 1;
  return resolveSingletonNumber(cfg.limit as number | SingletonLimit, 'limit', key, input);
}

/** The `maxQueueDepth` a start is checked against now, `undefined` when the queue is unbounded. */
export async function resolveSingletonQueueDepth(
  cfg: SingletonConfig,
  key: string,
  input: unknown,
): Promise<number | undefined> {
  if (cfg.maxQueueDepth == null) return undefined;
  return resolveSingletonNumber(
    cfg.maxQueueDepth as number | SingletonLimit,
    'maxQueueDepth',
    key,
    input,
  );
}

/**
 * Per-key serialization for singleton workflows — start-time back-pressure, durable atomic
 * admission, and notify-on-release wakeups. Extracted from {@link WorkflowEngine} so the whole
 * singleton feature lives in one place instead of being smeared across `start`, `execute`, both run
 * loops, and `cancel`.
 */
export class SingletonGate {
  constructor(private readonly deps: SingletonGateDeps) {}

  /** The tag a singleton run carries, so the gate can find others sharing its key. */
  tag(cfg: SingletonConfig, input: unknown): string {
    if (!this.deps.store.tryAdmitSingleton) {
      throw new Error(
        'Singleton workflows require StateStore.tryAdmitSingleton for atomic durable admission',
      );
    }
    return `singleton:${cfg.key(input)}`;
  }

  /** Next wake time for a gated run: the base retry delay jittered to avoid a wakeup stampede. */
  retryWakeAt(): number {
    return (
      this.deps.clock() +
      SINGLETON_RETRY_MS +
      Math.floor((Math.random() * 2 - 1) * SINGLETON_RETRY_JITTER_MS)
    );
  }

  /**
   * Reject a start that would grow the same-key backlog past `limit + maxQueueDepth` (counting
   * `pending`/`running`/`suspended`/`blocked`/`cancelling` runs sharing the key in one scan). No-op when no `maxQueueDepth`
   * is configured.
   */
  async assertCapacity(workflow: string, cfg: SingletonConfig, input: unknown): Promise<void> {
    if (cfg.maxQueueDepth == null) return;
    const key = cfg.key(input);
    const depth = (await resolveSingletonQueueDepth(cfg, key, input)) as number;
    const cap = (await resolveSingletonLimit(cfg, key, input)) + depth;
    const queued = await this.deps.store.listRuns({
      tag: this.tag(cfg, input),
      workflow,
      statuses: SINGLETON_ACTIVE_STATUSES,
    });
    if (queued.length >= cap) {
      throw new SingletonQueueFullError(workflow, key, depth);
    }
  }

  /**
   * Preserve durable holders and atomically claim one of the remaining slots. With `parseInput` (the
   * workflow's input schema), the key reads the parsed input, the value `run(ctx, input)` gets; a
   * stored input that no longer parses answers {@link UnparseableStoredInput}, which the caller
   * must fail the turn with (never run it).
   */
  async admit(
    run: WorkflowRun,
    cfg: SingletonConfig,
    parseInput?: ((input: unknown) => unknown) | undefined,
  ): Promise<boolean | UnparseableStoredInput> {
    if (!this.deps.store.tryAdmitSingleton) {
      throw new Error(
        'Singleton workflows require StateStore.tryAdmitSingleton for atomic durable admission',
      );
    }
    const keyInput = await admissionInput(run, parseInput);
    // A stored input that no longer parses has no key, and parking it would leave it waiting on a
    // slot it can never claim. The engine fails the turn with the parse error instead, before the
    // body (or a remote dispatch) runs.
    if (keyInput instanceof UnparseableStoredInput) return keyInput;
    const tag = this.admissionTag(run, cfg, keyInput, parseInput);
    const key = tag.slice(SINGLETON_TAG_PREFIX.length);
    const limit = await resolveSingletonLimit(cfg, key, keyInput);
    const admitted = await this.claim(run, tag, limit);
    if (admitted && !run.tags?.includes(SINGLETON_ADMITTED_TAG)) {
      run.tags = [
        ...(run.tags ?? []).filter((tag) => tag !== SINGLETON_TRACKED_TAG),
        SINGLETON_ADMITTED_TAG,
      ];
      // `createdAt` is wall-clock time (not the engine's injectable clock), so the wait is measured on it.
      this.deps.onAdmitted?.(run, key, Math.max(0, Date.now() - run.createdAt.getTime()));
    }
    return admitted;
  }

  /**
   * The exact tag a turn claims under: the key of the parsed input, the tag `start` stamps. A run
   * queued by an engine that predates `parseInput` was stamped with the key of its RAW input
   * instead; when the run carries that tag and not the parsed one, it claims under it, so an
   * upgrade does not strand it. Both are computed from this run's own input, never read off a tag.
   * Only that case calls the key with the raw input (what the older engine always did), and only
   * for a run that carries a `singleton:` tag at all; a key that throws on it gets the parsed tag.
   */
  private admissionTag(
    run: WorkflowRun,
    cfg: SingletonConfig,
    keyInput: unknown,
    parseInput: ((input: unknown) => unknown) | undefined,
  ): string {
    const parsed = this.tag(cfg, keyInput);
    const stamped = singletonKeyTag(run.tags);
    if (!parseInput || stamped === undefined || stamped === parsed) return parsed;
    let raw: string;
    try {
      raw = this.tag(cfg, run.input);
    } catch {
      return parsed;
    }
    return stamped === raw ? raw : parsed;
  }

  /**
   * One claim, retried when the database aborts it as a lock conflict. A conflict that outlasts the
   * retries answers "not admitted", so the engine releases this turn's lease, instead of stranding
   * the run until the lease lapses. It writes nothing to the run: this turn's lease may have lapsed
   * during the claim, and another instance may now hold the run, its slot and newer tags. A later
   * sweep re-drives the run: recovery once it is unleased, or its timer if it is parked.
   *
   * The claim is under the tag the key computes NOW, the one `start` stamped from the same input
   * (the schema is deterministic). The store admits a run only when it carries that exact tag, so
   * a run whose stored tags lack it (a caller tag from before callers' `singleton:` tags were
   * dropped, a run started before the workflow became a singleton) is never admitted under some
   * other key; it waits instead.
   */
  private async claim(run: WorkflowRun, tag: string, limit: number): Promise<boolean> {
    const admit = this.deps.store.tryAdmitSingleton as NonNullable<StateStore['tryAdmitSingleton']>;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await admit.call(
          this.deps.store,
          run.id,
          tag,
          run.workflow,
          limit,
          this.retryWakeAt(),
        );
      } catch (error) {
        if (!isLockConflict(error)) throw error;
        if (attempt >= ADMISSION_ATTEMPTS) return false;
        const backoff = ADMISSION_BACKOFF_MS * attempt * (0.5 + Math.random());
        await new Promise((resolve) => setTimeout(resolve, backoff));
      }
    }
  }

  /**
   * The queue of `key` now: holders, waiters, the oldest waiter and the limit. One read of the key's
   * active runs. A run created with `startAt` counts as a waiter from its creation.
   */
  async snapshot(
    workflow: string,
    cfg: SingletonConfig,
    key: string,
    parseInput?: ((input: unknown) => unknown) | undefined,
  ): Promise<SingletonQueueSnapshot> {
    const active = (
      await this.deps.store.listRuns({
        tag: `${SINGLETON_TAG_PREFIX}${key}`,
        workflow,
        statuses: SINGLETON_ACTIVE_STATUSES,
      })
    ).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const waiters = active.filter((r) => !r.tags?.includes(SINGLETON_ADMITTED_TAG));
    const oldest = waiters[0];
    const first = active[0];
    let limit: number | undefined;
    if (typeof cfg.limit !== 'function') limit = cfg.limit ?? 1;
    else if (first) {
      const input = await admissionInput(first, parseInput);
      if (!(input instanceof UnparseableStoredInput)) {
        limit = await resolveSingletonLimit(cfg, key, input).catch(() => undefined);
      }
    }
    return {
      workflow,
      key,
      limit,
      holders: active.length - waiters.length,
      waiting: waiters.length,
      oldestWaiting: oldest
        ? {
            runId: oldest.id,
            since: oldest.createdAt,
            waitedMs: Math.max(0, Date.now() - oldest.createdAt.getTime()),
          }
        : undefined,
    };
  }

  /**
   * How many waiters a release wakes: the limit, resolved for the settled run's key from its stored
   * input. A dynamic limit that throws here wakes one; each woken run re-checks admission itself, and
   * the rest still wake on their timers.
   */
  private async wakeCount(
    cfg: SingletonConfig,
    tag: string,
    settled: WorkflowRun,
  ): Promise<number> {
    try {
      return await resolveSingletonLimit(
        cfg,
        tag.slice(SINGLETON_TAG_PREFIX.length),
        settled.input,
      );
    } catch {
      return 1;
    }
  }

  /**
   * Notify-on-release: a singleton run settled (freeing a slot), so dispatch the oldest gated
   * (`suspended` + same tag) waiters now instead of waiting for their ~1s retry timer. Each re-checks
   * admission in the executor and runs only if it actually wins a slot, so FIFO/race-free guarantees
   * hold; the durable timer remains the cross-instance/crash fallback.
   */
  async wakeNext(settled: WorkflowRun): Promise<void> {
    const cfg = this.deps.configFor(settled);
    if (!cfg) return;
    const tag = singletonKeyTag(settled.tags);
    if (!tag) return;
    const gated = (
      await this.deps.store.listRuns({ tag, workflow: settled.workflow, statuses: ['suspended'] })
    ).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    for (const next of gated.slice(0, await this.wakeCount(cfg, tag, settled))) {
      // Stamp a due-NOW wakeAt as the run is handed over. `dispatch` goes through the configured
      // `runDispatcher`, which may legitimately be a NO-OP (an API/dashboard pod that must not run
      // workflows still settles runs it observes, so it still lands here), which makes the durable
      // timer the only guaranteed pickup: a `suspended` run carrying no `wakeAt` is invisible to
      // every poll path — `listPendingRuns`, `listIncompleteRuns` and `listDueTimers` alike — and
      // never resumes. A dispatch + timer double-drive is safe: the run lock admits one executor and
      // the loser's pickup is a cheap no-op.
      await this.deps.store
        .updateRun(next.id, { wakeAt: this.deps.clock(), updatedAt: new Date() })
        .catch(() => undefined);
      this.deps.dispatch(next.id);
    }
  }
}
