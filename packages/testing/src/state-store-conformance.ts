import {
  LIFECYCLE_PENDING_TAG,
  LIFECYCLE_REGISTRY_TAG,
  LIFECYCLE_REGISTRY_WORKFLOW,
  type RunQuery,
  type ScheduleQuery,
  type ScheduleRecord,
  SINGLETON_ADMITTED_TAG,
  SINGLETON_TRACKED_TAG,
  type StateStore,
  type StepCheckpoint,
  type StepSettlement,
  WorkflowEngine,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerCheckpointAggregationCases } from './checkpoint-aggregation-contract';

/**
 * A freshly provisioned, empty {@link StateStore} plus a `cleanup` to release its resources (close
 * the connection, drop the schema, etc.). The conformance suite asks for one before each test so
 * every case starts from a clean slate — exactly like the per-store specs that build a `:memory:` DB.
 */
export interface StateStoreContext {
  store: StateStore;
  /** A second wrapper sharing the database/pool, used to exercise cross-instance claims. */
  peerStore?: StateStore;
  cleanup: () => Promise<void>;
  /**
   * Whether the store's optional `transaction` can run an ASYNC work callback. Defaults to `true`.
   * Set `false` only for a driver that genuinely can't — e.g. Drizzle on the SYNCHRONOUS
   * `better-sqlite3` driver, whose `transaction()` rejects a promise-returning callback ("Transaction
   * function cannot return a promise"). The same Drizzle adapter on an async driver (libSQL) works,
   * and the contract still asserts `transaction` for every other store, so this never hides drift.
   */
  supportsAsyncTransaction?: boolean;
  /**
   * Whether the store can filter `listRuns({ tag })`. Defaults to `true`. Set `false` ONLY for
   * Prisma-on-SQLite: the Prisma adapter filters tags with the `array_contains` JSON predicate, which
   * Prisma supports on its real targets (Postgres + MySQL) but NOT on SQLite. SQLite is only the
   * adapter's local TEST database, so the tag case is skipped there; every other store (and Prisma on
   * a real engine) still asserts it, so this doesn't hide drift in the supported configurations.
   */
  supportsTagFilter?: boolean;
  /**
   * How many statements the store has sent to its database so far (from the driver's query log).
   * When given, the contract checks that the batched checkpoint methods send a fixed number of them
   * for a wide batch, not one per row.
   */
  statements?: () => number;
  /**
   * Every statement the store has sent to its database so far, each as its SQL text followed by its
   * parameters (from the driver's query log). When given, the contract checks that settling a step
   * sends none of the step's input.
   */
  statementLog?: () => string[];
  /**
   * Resolves once {@link statements} and {@link statementLog} count every statement the store sent
   * before the call. For a driver that reports a statement apart from its result (Prisma's query
   * events), so a count read right after a call can miss it or a later count can pick it up. Without
   * it, the contract waits for the log to stop growing.
   */
  flushStatementLog?: () => Promise<void>;
  /**
   * The store's client opens a transaction around every write of its own (Prisma does, even for one
   * `createMany` or `updateMany`). The contract then checks that a run's row is written without a
   * read of it first, but not that no transaction is opened.
   */
  implicitTransactions?: boolean;
}

/** Builds a fresh, empty store for one test. Called once per `it` (in `beforeEach`). */
export type StateStoreFactory = () => Promise<StateStoreContext>;

/**
 * Thrown by a {@link StateStoreFactory} to SKIP the contract for an unavailable backend instead of
 * failing it — e.g. a testcontainers DB spec when Docker isn't running. Every contract case catches
 * it, logs once, and returns (a no-op pass), so `pnpm test:db` is green-with-skips off a dev box
 * without Docker rather than red.
 */
export class StateStoreUnavailableError extends Error {
  readonly isStateStoreUnavailable = true;
  constructor(message: string) {
    super(message);
    this.name = 'StateStoreUnavailableError';
  }
}

function isUnavailable(err: unknown): err is StateStoreUnavailableError {
  return !!err && typeof err === 'object' && 'isStateStoreUnavailable' in err;
}

const at = new Date('2026-06-11T00:00:00.000Z');
const NOW = Date.parse('2026-06-20T00:00:00.000Z');
const DAY = 86_400_000;

const run = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: 'r1',
  workflow: 'checkout',
  workflowVersion: '1',
  status: 'running',
  input: { orderId: 'o1' },
  createdAt: at,
  updatedAt: at,
  ...over,
});

const checkpoint = (over: Partial<StepCheckpoint> = {}): StepCheckpoint => ({
  runId: 'r1',
  seq: 0,
  name: 'reserve',
  kind: 'local',
  stepId: 'r1:0',
  status: 'completed',
  output: { ok: true },
  attempts: 1,
  enqueuedAt: at,
  startedAt: at,
  finishedAt: at,
  ...over,
});

/** A logged statement as SQL: without the color codes and the `[query]` label a logger may add. */
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function sqlOf(logged: string): string {
  return logged
    .replace(ANSI_COLOR, '')
    .replace(/^\s*\[query\]\s*/i, '')
    .trim();
}

/**
 * Wait until the statement log holds every statement sent so far: through `flush` when the store's
 * context gives one, else until the log stops growing (a driver may report a statement a moment
 * after the call that sent it resolved).
 */
async function settleLog(log: () => string[], flush?: () => Promise<void>): Promise<void> {
  if (flush) return flush();
  let seen = -1;
  for (let i = 0; i < 50 && log().length !== seen; i += 1) {
    seen = log().length;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * How long the statement log is once it holds every statement sent so far, so a count taken after
 * a test's setup leaves out that setup's statements however late the driver reports them.
 */
async function loggedLength(log: () => string[], flush?: () => Promise<void>): Promise<number> {
  await settleLog(log, flush);
  return log().length;
}

/** The statements logged after the first `before`, once the log holds every statement sent. */
async function loggedSince(
  log: () => string[],
  before: number,
  flush?: () => Promise<void>,
): Promise<string[]> {
  await settleLog(log, flush);
  return log().slice(before);
}

/**
 * The SHARED behavioral contract every `StateStore` must satisfy — in-memory and each ORM adapter
 * alike. Registered as a vitest `describe`; pass a `name` and a {@link StateStoreFactory} that builds
 * a fresh, empty store. The same assertions run against SQLite/in-memory under `pnpm test` and
 * against real Postgres/MySQL (via testcontainers) under `pnpm test:db`, so any drift between an
 * adapter and the canonical (in-memory) semantics — especially the search-attribute side-table
 * pushdown, which is implemented per-store — fails here instead of silently in production.
 *
 * Each adapter's own spec keeps its dialect-specific tests (DDL/longtext/EXISTS-SQL/JSON-tolerance);
 * this suite owns the cross-store behavior so those never drift apart.
 */
export function runStateStoreContract(name: string, makeStore: StateStoreFactory): void {
  describe(`StateStore contract: ${name}`, () => {
    let store: StateStore;
    let peerStore: StateStore;
    let cleanup: (() => Promise<void>) | undefined;
    let supportsAsyncTransaction = true;
    let supportsTagFilter = true;
    let statements: (() => number) | undefined;
    let statementLog: (() => string[]) | undefined;
    let flushStatementLog: (() => Promise<void>) | undefined;
    let implicitTransactions = false;
    let skipReason: string | undefined;
    let loggedSkip = false;

    beforeEach(async () => {
      try {
        const ctx = await makeStore();
        store = ctx.store;
        peerStore = ctx.peerStore ?? ctx.store;
        cleanup = ctx.cleanup;
        supportsAsyncTransaction = ctx.supportsAsyncTransaction ?? true;
        supportsTagFilter = ctx.supportsTagFilter ?? true;
        statements = ctx.statements;
        statementLog = ctx.statementLog;
        flushStatementLog = ctx.flushStatementLog;
        implicitTransactions = ctx.implicitTransactions ?? false;
        skipReason = undefined;
      } catch (err) {
        // Backend unavailable (e.g. no Docker for a testcontainers spec): skip — don't fail. Unless
        // the run demands its backends (CI), where a silent pass would hide a container that never
        // started.
        if (isUnavailable(err) && !process.env.DURABLE_TEST_REQUIRE_BACKENDS) {
          skipReason = err.message;
          if (!loggedSkip) {
            console.warn(`[state-store-contract] SKIPPING "${name}": ${skipReason}`);
            loggedSkip = true;
          }
          return;
        }
        throw err;
      }
      return async () => {
        await cleanup?.();
      };
    });

    /** Register a contract case that no-ops (passes) when the backend was reported unavailable. */
    const t = (label: string, fn: () => Promise<void>): void => {
      it(label, async () => {
        if (skipReason) return;
        await fn();
      });
    };

    t('atomically admits holders without displacement by later same-millisecond IDs', async () => {
      expect(store.tryAdmitSingleton).toBeTypeOf('function');
      const claim = (id: string, limit = 1) =>
        store.tryAdmitSingleton?.(id, 'singleton:k', 'checkout', limit);
      await store.createRun(run({ id: 'z-holder', tags: ['singleton:k', 'user-tag'] }));
      expect(await claim('z-holder')).toBe(true);
      await store.updateRun('z-holder', { status: 'suspended', wakeAt: 10_000 });
      expect(await claim('z-holder')).toBe(true);
      await store.updateRun('z-holder', { status: 'blocked', lockedBy: 'expired', lockedUntil: 0 });
      await store.createRun(run({ id: 'a-waiter', tags: ['singleton:k'] }));
      expect(await claim('a-waiter')).toBe(false);
      expect(await claim('z-holder')).toBe(true);
      await store.updateRun('z-holder', { status: 'cancelling' });
      expect(await claim('a-waiter')).toBe(false);
      await store.updateRun('z-holder', { status: 'completed' });
      expect((await store.getRun('z-holder'))?.tags).toEqual(['singleton:k', 'user-tag']);
      expect(await claim('a-waiter')).toBe(true);
      await store.updateRun('z-holder', { status: 'running' });
      expect(await claim('z-holder')).toBe(false);
      expect(await claim('missing')).toBe(false);
    });

    t(
      'singleton denial atomically parks waiters and preserves cancelling/terminal state',
      async () => {
        await store.createRun(run({ id: 'holder', tags: ['singleton:k'] }));
        expect(await store.tryAdmitSingleton?.('holder', 'singleton:k', 'checkout', 1)).toBe(true);
        await store.createRun(run({ id: 'waiter', tags: ['singleton:k'] }));
        expect(
          await peerStore.tryAdmitSingleton?.('waiter', 'singleton:k', 'checkout', 1, 12000),
        ).toBe(false);
        expect(await store.getRun('waiter')).toMatchObject({ status: 'suspended', wakeAt: 12000 });
        await store.updateRun('waiter', { status: 'cancelling', wakeAt: undefined });
        expect(
          await peerStore.tryAdmitSingleton?.('waiter', 'singleton:k', 'checkout', 1, 14000),
        ).toBe(false);
        expect(await store.getRun('waiter')).toMatchObject({ status: 'cancelling' });
        expect((await store.getRun('waiter'))?.wakeAt).toBeUndefined();
        await store.updateRun('waiter', { status: 'cancelled' });
        expect(
          await peerStore.tryAdmitSingleton?.('waiter', 'singleton:k', 'checkout', 1, 16000),
        ).toBe(false);
        expect((await store.getRun('waiter'))?.status).toBe('cancelled');
        await store.updateRun('holder', { status: 'completed' });
        await store.createRun(
          run({ id: 'cancelling', status: 'cancelling', tags: ['singleton:k'] }),
        );
        expect(
          await store.tryAdmitSingleton?.('cancelling', 'singleton:k', 'checkout', 1, 18000),
        ).toBe(false);
        expect((await store.getRun('cancelling'))?.tags).not.toContain(SINGLETON_ADMITTED_TAG);
      },
    );

    t('competing store instances atomically claim an empty singleton slot', async () => {
      // `running` and tracked: the engine stamps SINGLETON_TRACKED_TAG on a run's first execution,
      // before it claims (an untracked untagged running run reads as a pre-0.73 holder, below).
      for (const id of ['a-first', 'b-second', 'c-third']) {
        await store.createRun(run({ id, tags: ['singleton:k', SINGLETON_TRACKED_TAG] }));
      }
      const results = await Promise.all([
        peerStore.tryAdmitSingleton?.('b-second', 'singleton:k', 'checkout', 1),
        store.tryAdmitSingleton?.('a-first', 'singleton:k', 'checkout', 1),
        peerStore.tryAdmitSingleton?.('c-third', 'singleton:k', 'checkout', 1),
      ]);
      expect(results).toEqual([false, true, false]);
      expect(await peerStore.tryAdmitSingleton?.('a-first', 'singleton:k', 'checkout', 1)).toBe(
        true,
      );
      expect((await store.getRun('a-first'))?.tags).toContain(SINGLETON_ADMITTED_TAG);
    });

    t('concurrent singleton claims honor limits and independent keys/workflows', async () => {
      const claim = (id: string, tag = 'singleton:k', workflow = 'checkout') =>
        store.tryAdmitSingleton?.(id, tag, workflow, 2);
      for (const id of ['z-holder', 'y-holder']) {
        await store.createRun(run({ id, tags: ['singleton:k'] }));
        expect(await claim(id)).toBe(true);
      }
      for (const id of ['a-waiter', 'b-waiter', 'c-waiter']) {
        await store.createRun(run({ id, status: 'pending', tags: ['singleton:k'] }));
      }
      expect(
        await Promise.all(['a-waiter', 'b-waiter', 'c-waiter'].map((id) => claim(id))),
      ).toEqual([false, false, false]);
      await store.updateRun('z-holder', { status: 'failed' });
      expect(
        await Promise.all(['c-waiter', 'b-waiter', 'a-waiter'].map((id) => claim(id))),
      ).toEqual([false, false, true]);
      const active = await store.listRuns({
        workflow: 'checkout',
        statuses: ['running', 'pending'],
      });
      expect(active.filter((r) => r.tags?.includes(SINGLETON_ADMITTED_TAG))).toHaveLength(2);
      await store.createRun(run({ id: 'other-key', tags: ['singleton:other'] }));
      expect(await claim('other-key', 'singleton:other')).toBe(true);
      await store.createRun(
        run({ id: 'other-workflow', workflow: 'other', tags: ['singleton:k'] }),
      );
      expect(await claim('other-workflow', 'singleton:k', 'other')).toBe(true);
    });

    // A replica older than 0.73 admits by a scan (the `limit` oldest running/suspended/cancelling
    // runs of the key) and writes no admission tag. During a rolling upgrade such a holder must
    // still occupy its slot for the new replicas.
    const created = (offset: number) => new Date(at.getTime() + offset * 1_000);

    t('singleton admission counts an untagged pre-0.73 holder (rolling upgrade)', async () => {
      const claim = (id: string, wakeAt?: number) =>
        store.tryAdmitSingleton?.(id, 'singleton:k', 'checkout', 1, wakeAt);
      // Written by an old replica: admitted by its scan, running, no admission tag. It is NEWER
      // than the run below, which was still `pending` (invisible to the old scan) back then.
      await store.createRun(run({ id: 'legacy', tags: ['singleton:k'], createdAt: created(1) }));
      // The older run, now picked up by a new replica: tracked from its first execution.
      await store.createRun(
        run({ id: 'new', tags: ['singleton:k', SINGLETON_TRACKED_TAG], createdAt: created(0) }),
      );
      expect(await claim('new', 12_000)).toBe(false);
      expect(await store.getRun('new')).toMatchObject({ status: 'suspended', wakeAt: 12_000 });
      expect((await store.getRun('new'))?.tags).toContain(SINGLETON_TRACKED_TAG);
      // A legacy holder parked on its own sleep still holds the slot.
      await store.updateRun('legacy', { status: 'suspended', wakeAt: 20_000 });
      expect(await claim('new')).toBe(false);
      // Once it settles, the new admission takes over.
      await store.updateRun('legacy', { status: 'completed' });
      expect(await claim('new')).toBe(true);
      expect((await store.getRun('new'))?.tags).toEqual(['singleton:k', SINGLETON_ADMITTED_TAG]);
      await store.updateRun('new', { status: 'completed' });
      expect((await store.getRun('new'))?.tags).toEqual(['singleton:k']);
    });

    t('legacy singleton waiters keep their FIFO place across the upgrade', async () => {
      const claim = (id: string) => store.tryAdmitSingleton?.(id, 'singleton:k', 'checkout', 1);
      await store.createRun(run({ id: 'holder', tags: ['singleton:k'], createdAt: created(0) }));
      // Denied by an old replica: suspended on its retry timer, no tag.
      await store.createRun(
        run({
          id: 'old-waiter',
          status: 'suspended',
          wakeAt: 5_000,
          tags: ['singleton:k'],
          createdAt: created(1),
        }),
      );
      await store.createRun(
        run({ id: 'new-run', tags: ['singleton:k', SINGLETON_TRACKED_TAG], createdAt: created(2) }),
      );
      expect(await claim('new-run')).toBe(false);
      expect(await claim('old-waiter')).toBe(false);
      // A legacy waiter re-checked by a new replica is tracked from then on; it keeps its place.
      expect(
        await store.tryAdmitSingleton?.('old-waiter', 'singleton:k', 'checkout', 1, 6_000),
      ).toBe(false);
      expect((await store.getRun('old-waiter'))?.tags).toContain(SINGLETON_TRACKED_TAG);
      await store.updateRun('holder', { status: 'completed' });
      expect(await claim('new-run')).toBe(false);
      expect(await claim('old-waiter')).toBe(true);
      expect(await claim('new-run')).toBe(false);
      await store.updateRun('old-waiter', { status: 'completed' });
      expect(await claim('new-run')).toBe(true);
    });

    t('concurrent claims never over-admit beside an untagged legacy holder', async () => {
      await store.createRun(run({ id: 'legacy', tags: ['singleton:k'], createdAt: created(0) }));
      const ids = ['c1', 'c2', 'c3', 'c4'];
      for (const [i, id] of ids.entries()) {
        await store.createRun(
          run({ id, tags: ['singleton:k', SINGLETON_TRACKED_TAG], createdAt: created(i + 1) }),
        );
      }
      const results = await Promise.all(
        [...ids]
          .reverse()
          .map((id, i) =>
            (i % 2 ? peerStore : store).tryAdmitSingleton?.(id, 'singleton:k', 'checkout', 2),
          ),
      );
      // One slot is the legacy holder's; only the oldest new run takes the other.
      expect(results).toEqual([false, false, false, true]);
      const active = await store.listRuns({ workflow: 'checkout', statuses: ['running'] });
      expect(
        active.filter((r) => r.tags?.includes(SINGLETON_ADMITTED_TAG)).map((r) => r.id),
      ).toEqual(['c1']);
    });

    t('concurrent claims across many runs of one key all answer, one winning', async () => {
      if (!supportsTagFilter) return;
      const ids = Array.from({ length: 24 }, (_, i) => `run-${String(i).padStart(2, '0')}`);
      for (const [i, id] of ids.entries()) {
        await store.createRun(run({ id, tags: ['singleton:k'], createdAt: new Date(1_000 + i) }));
      }
      for (let round = 0; round < 3; round += 1) {
        const order = [...ids].sort(() => Math.random() - 0.5);
        await Promise.all(
          order.map((id, i) =>
            (i % 2 ? peerStore : store).tryAdmitSingleton?.(
              id,
              'singleton:k',
              'checkout',
              1,
              Date.now() + 1_000,
            ),
          ),
        );
      }
      const active = await store.listRuns({ workflow: 'checkout', tag: 'singleton:k' });
      expect(
        active.filter((r) => r.tags?.includes(SINGLETON_ADMITTED_TAG)).map((r) => r.id),
      ).toEqual(['run-00']);
    });

    // ---- create / get / update --------------------------------------------------------------

    t('creates a run and reads it back with its JSON input', async () => {
      await store.createRun(run());
      const loaded = await store.getRun('r1');
      expect(loaded?.workflow).toBe('checkout');
      expect(loaded?.input).toEqual({ orderId: 'o1' });
    });

    t('returns null for a missing run', async () => {
      expect(await store.getRun('nope')).toBeNull();
    });

    t('updates a run (status/output) and round-trips recoveryAttempts + dead status', async () => {
      await store.createRun(run({ recoveryAttempts: 3 }));
      await store.updateRun('r1', {
        status: 'completed',
        output: { total: 42 },
        updatedAt: at,
      });
      const done = await store.getRun('r1');
      expect(done?.status).toBe('completed');
      expect(done?.output).toEqual({ total: 42 });
      expect(done?.recoveryAttempts).toBe(3);

      await store.updateRun('r1', { status: 'dead', recoveryAttempts: 4 });
      const dead = await store.getRun('r1');
      expect(dead?.status).toBe('dead');
      expect(dead?.recoveryAttempts).toBe(4);
    });

    t('round-trips a run dispatch priority', async () => {
      await store.createRun(run({ id: 'withprio', priority: 7 }));
      await store.createRun(run({ id: 'noprio' }));
      expect((await store.getRun('withprio'))?.priority).toBe(7);
      expect((await store.getRun('noprio'))?.priority).toBeUndefined();
    });

    t('deleteRun removes the run and all its rows (checkpoints, waiters, attributes)', async () => {
      await store.createRun(run({ searchAttributes: { tier: 'pro' } }));
      await store.saveCheckpoint(checkpoint());
      await store.putSignalWaiter({ token: 'approve-r1', runId: 'r1', seq: 0 });

      await store.deleteRun('r1');

      // The run and every child row are gone — not merely marked terminal.
      expect(await store.getRun('r1')).toBeNull();
      expect(await store.listCheckpoints('r1')).toEqual([]);
      expect(await store.listSignalWaiters('approve-')).toEqual([]);
      // The normalized attribute side-table no longer matches it.
      expect(
        await store.listRuns({
          attributes: [{ key: 'tier', op: 'eq', value: 'pro' }],
        }),
      ).toEqual([]);
    });

    t('deleteRun is a no-op for a missing run', async () => {
      await expect(store.deleteRun('nope')).resolves.toBeUndefined();
    });

    // ---- bulk delete / retention ------------------------------------------------------------

    t('deleteRuns removes every listed run with its rows and ignores missing ids', async () => {
      await store.createRun(run({ id: 'd1', searchAttributes: { tier: 'pro' } }));
      await store.createRun(run({ id: 'd2' }));
      await store.createRun(run({ id: 'keep' }));
      await store.saveCheckpoint(checkpoint({ runId: 'd1', stepId: 'd1:0' }));
      await store.putSignalWaiter({ token: 'approve-d2', runId: 'd2', seq: 0 });

      expect(typeof store.deleteRuns).toBe('function');
      await store.deleteRuns?.(['d1', 'd2', 'ghost']);

      expect(await store.getRun('d1')).toBeNull();
      expect(await store.getRun('d2')).toBeNull();
      expect(await store.getRun('keep')).not.toBeNull();
      expect(await store.listCheckpoints('d1')).toEqual([]);
      expect(await store.listSignalWaiters('approve-')).toEqual([]);
      expect(
        await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'pro' }] }),
      ).toEqual([]);
      await expect(store.deleteRuns?.([])).resolves.toBeUndefined();
    });

    const aged = (id: string, ageDays: number, over: Partial<WorkflowRun> = {}): WorkflowRun =>
      run({
        id,
        status: 'completed',
        createdAt: new Date(NOW - ageDays * DAY),
        updatedAt: new Date(NOW - ageDays * DAY),
        ...over,
      });
    const ids = async (): Promise<string[]> => (await store.listRuns({})).map((r) => r.id).sort();

    t('pruneTerminalRuns drops terminal runs past maxAge and never touches live ones', async () => {
      await store.createRun(aged('old-done', 10));
      await store.createRun(aged('old-failed', 10, { status: 'failed' }));
      await store.createRun(aged('old-live', 10, { status: 'suspended' }));
      await store.createRun(aged('fresh-done', 1));
      await store.saveCheckpoint(checkpoint({ runId: 'old-done', stepId: 'old-done:0' }));

      expect(typeof store.pruneTerminalRuns).toBe('function');
      const deleted = await store.pruneTerminalRuns?.(
        { statuses: ['completed', 'failed', 'suspended'], maxAge: '7d' },
        NOW,
        100,
      );

      expect(deleted).toBe(2);
      expect(await ids()).toEqual(['fresh-done', 'old-live']);
      expect(await store.listCheckpoints('old-done')).toEqual([]);
    });

    t(
      'pruneTerminalRuns keeps only the newest maxCount and drains in batches of limit',
      async () => {
        for (let i = 1; i <= 5; i++) await store.createRun(aged(`c${i}`, i));

        // Keep the 2 newest (c1, c2); 3 are over the cap, but one call deletes at most `limit` = 2.
        const policy = { statuses: ['completed' as const], maxCount: 2 };
        expect(await store.pruneTerminalRuns?.(policy, NOW, 2)).toBe(2);
        expect(await store.pruneTerminalRuns?.(policy, NOW, 2)).toBe(1);
        expect(await store.pruneTerminalRuns?.(policy, NOW, 2)).toBe(0);
        expect(await ids()).toEqual(['c1', 'c2']);
      },
    );

    t('pruneTerminalRuns keeps a run whose lifecycle event is still owed', async () => {
      await store.createRun(aged('owed', 10, { tags: ['etl', LIFECYCLE_PENDING_TAG] }));
      await store.createRun(aged('published', 10, { tags: ['etl', 'durable:triggered:refresh'] }));
      await store.createRun(aged('owed-over-cap', 2, { tags: [LIFECYCLE_PENDING_TAG] }));
      await store.createRun(aged('old', 8));
      await store.createRun(aged('newest', 1));

      // By age: the two old runs without the marker go, the owed ones stay.
      await store.pruneTerminalRuns?.({ statuses: ['completed'], maxAge: '7d' }, NOW, 100);
      expect(await ids()).toEqual(['newest', 'owed', 'owed-over-cap']);

      // By count: only the newest is kept, apart from the owed ones.
      await store.createRun(aged('mid', 2));
      await store.pruneTerminalRuns?.({ statuses: ['completed'], maxCount: 1 }, NOW, 100);
      expect(await ids()).toEqual(['newest', 'owed', 'owed-over-cap']);
    });

    t('pruneTerminalRuns keeps lifecycle registry runs', async () => {
      await store.createRun(
        aged('__lifecycle_registry:a', 10, {
          workflow: LIFECYCLE_REGISTRY_WORKFLOW,
          tags: [LIFECYCLE_REGISTRY_TAG],
        }),
      );
      await store.createRun(aged('old', 10));

      await store.pruneTerminalRuns?.({ statuses: ['completed'], maxAge: '7d' }, NOW, 100);
      expect(await ids()).toEqual(['__lifecycle_registry:a']);
      await store.pruneTerminalRuns?.({ statuses: ['completed'], maxCount: 0 }, NOW, 100);
      expect(await ids()).toEqual(['__lifecycle_registry:a']);
    });

    t('pruneTerminalRuns does not count lifecycle registry runs toward maxCount', async () => {
      // Registry runs are the newest rows, so if they counted they would fill the kept window.
      for (const instance of ['a', 'b']) {
        await store.createRun(
          aged(`__lifecycle_registry:${instance}`, 0, {
            workflow: LIFECYCLE_REGISTRY_WORKFLOW,
            tags: [LIFECYCLE_REGISTRY_TAG],
          }),
        );
      }
      await store.createRun(aged('owed', 1, { tags: [LIFECYCLE_PENDING_TAG] }));
      for (let i = 2; i <= 4; i++) await store.createRun(aged(`c${i}`, i));

      // The two newest app runs are kept: `owed` (still counted, never pruned) and c2.
      await store.pruneTerminalRuns?.({ statuses: ['completed'], maxCount: 2 }, NOW, 100);
      expect(await ids()).toEqual([
        '__lifecycle_registry:a',
        '__lifecycle_registry:b',
        'c2',
        'owed',
      ]);
    });

    t('a scoped retention policy only prunes (and counts) the runs its scope matches', async () => {
      await store.createRun(aged('acme-old', 10, { namespace: 'acme' }));
      await store.createRun(aged('acme-new', 1, { namespace: 'acme' }));
      await store.createRun(aged('beta-old', 10, { namespace: 'beta' }));
      await store.createRun(aged('report-old', 10, { workflow: 'report' }));

      // By namespace: beta's equally old run survives.
      await store.pruneTerminalRuns?.(
        { statuses: ['completed'], maxAge: '7d', scope: { namespace: 'acme' } },
        NOW,
        100,
      );
      expect(await ids()).toEqual(['acme-new', 'beta-old', 'report-old']);

      // By workflow set.
      await store.pruneTerminalRuns?.(
        { statuses: ['completed'], maxAge: '7d', scope: { workflows: ['report'] } },
        NOW,
        100,
      );
      expect(await ids()).toEqual(['acme-new', 'beta-old']);

      // maxCount is counted WITHIN the scope: acme keeps its 1 newest even though other runs exist.
      await store.createRun(aged('acme-mid', 3, { namespace: 'acme' }));
      await store.pruneTerminalRuns?.(
        { statuses: ['completed'], maxCount: 1, scope: { namespace: 'acme' } },
        NOW,
        100,
      );
      expect(await ids()).toEqual(['acme-new', 'beta-old']);
    });

    t('a retention scope can select by tag and by search attribute', async () => {
      if (!supportsTagFilter) return;
      await store.createRun(aged('chat-old', 10, { tags: ['chat', 'tenant:t1'] }));
      await store.createRun(aged('chatty-old', 10, { tags: ['chatty'] }));
      await store.createRun(aged('attr-old', 10, { searchAttributes: { tenantId: 't2' } }));
      await store.createRun(aged('attr-other', 10, { searchAttributes: { tenantId: 't3' } }));

      await store.pruneTerminalRuns?.(
        { statuses: ['completed'], maxAge: '7d', scope: { tags: ['chat'] } },
        NOW,
        100,
      );
      expect(await ids()).toEqual(['attr-old', 'attr-other', 'chatty-old']);

      await store.pruneTerminalRuns?.(
        {
          statuses: ['completed'],
          maxAge: '7d',
          scope: { attributes: [{ key: 'tenantId', op: 'eq', value: 't2' }] },
        },
        NOW,
        100,
      );
      expect(await ids()).toEqual(['attr-other', 'chatty-old']);
    });

    t('a parent joining children that already finished settles them from their rows', async () => {
      const engine = new WorkflowEngine({ store, reconcileMs: 0 });
      engine.register('j-child', '1', async (_ctx, input) => ({ n: (input as { n: number }).n }));
      engine.register('j-parent', '1', async (ctx) => {
        const lone = await ctx.child('j-child', { n: 9 }, 'j-own-id');
        const fan = await ctx.allSettled('j-child', [{ n: 0 }, { n: 1 }]);
        return { lone, fan };
      });
      // Both finish before the parent exists: their notifications find no waiter.
      await engine.start('j-child', { n: 9 }, 'j-own-id');
      await engine.start('j-child', { n: 1 }, 'jp.all.1.1');
      expect((await engine.waitForRun('j-own-id', { timeoutMs: 20_000 })).status).toBe('completed');
      expect((await engine.waitForRun('jp.all.1.1', { timeoutMs: 20_000 })).status).toBe(
        'completed',
      );

      await engine.start('j-parent', {}, 'jp');
      const deadline = Date.now() + 20_000;
      while ((await store.getRun('jp'))?.status !== 'completed') {
        if (Date.now() > deadline) throw new Error('parent never completed');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect((await store.getRun('jp'))?.output).toEqual({
        lone: { n: 9 },
        fan: [
          { status: 'fulfilled', value: { n: 0 } },
          { status: 'fulfilled', value: { n: 1 } },
        ],
      });
      await engine.drain(5_000);
    });

    t(
      'engine.purgeRuns deletes a scope with its child subtrees and cancels live runs',
      async () => {
        const engine = new WorkflowEngine({ store });
        engine.register('p-child', '1', async (ctx) => ctx.waitForSignal('never'));
        engine.register('p-root', '1', async (ctx) => {
          await ctx.startChild('p-child', {}, 'pc');
          return ctx.waitForSignal('never');
        });
        engine.register('p-other', '1', async () => 'done');

        await engine.start('p-root', {}, 'pr');
        await engine.start('p-other', {}, 'po');
        // Wait for the ROOT to park too, not only the child: the root's `spawn:pc` checkpoint (the
        // edge purge follows to find `pc`) is written after the child is started, so the child can
        // reach `suspended` first on a slow store, and a purge then would not see the edge yet.
        expect((await engine.waitForRun('pr', { timeoutMs: 20_000 })).status).toBe('suspended');
        expect((await engine.waitForRun('pc', { timeoutMs: 20_000 })).status).toBe('suspended');
        expect((await engine.waitForRun('po', { timeoutMs: 20_000 })).status).toBe('completed');

        await expect(engine.purgeRuns({})).rejects.toThrow(/empty scope/);
        // `p-child` is not in the scope: it goes because its root does.
        expect(await engine.purgeRuns({ workflows: ['p-root'] })).toBe(2);

        expect(await store.getRun('pr')).toBeNull();
        expect(await store.getRun('pc')).toBeNull();
        expect(await store.getRun('po')).not.toBeNull();
      },
    );

    t(
      'updateRun maps every patchable field — clears error and patches tags/lockedBy/input/timers',
      async () => {
        // Guards against per-adapter patch-whitelist drift: a store that maps only a subset of fields
        // (or ignores `undefined` instead of clearing) would silently no-op these and fail here.
        await store.createRun(
          run({ status: 'failed', error: { message: 'boom' }, tags: ['old'], lockedBy: 'owner-1' }),
        );
        await store.updateRun('r1', {
          status: 'completed',
          output: { ok: true },
          error: undefined, // completion CLEARS the prior error
          input: { orderId: 'o2' },
          tags: ['x', 'y'],
          lockedBy: 'owner-2',
          wakeAt: 123_456,
          lockedUntil: 222_222,
          updatedAt: at,
        });
        const r = await store.getRun('r1');
        expect(r?.status).toBe('completed');
        expect(r?.output).toEqual({ ok: true });
        expect(r?.error).toBeUndefined();
        expect(r?.input).toEqual({ orderId: 'o2' });
        expect(r?.tags).toEqual(['x', 'y']);
        expect(r?.lockedBy).toBe('owner-2');
        expect(r?.wakeAt).toBe(123_456);
        expect(r?.lockedUntil).toBe(222_222);

        // The multi-instance REMOTE-decision marker must round-trip AND clear: the engine sets it
        // when it suspends on an awaited turn and clears it (`undefined`) when the decision lands. An
        // adapter that drops it on read, or ignores `undefined` instead of writing NULL, would silently
        // break completeRemoteDecision (it reads back the stale/absent marker and discards the decision).
        await store.updateRun('r1', { awaitingDecisionTaskId: 'turn-7' });
        expect((await store.getRun('r1'))?.awaitingDecisionTaskId).toBe('turn-7');
        await store.updateRun('r1', { awaitingDecisionTaskId: undefined });
        expect((await store.getRun('r1'))?.awaitingDecisionTaskId).toBeUndefined();
      },
    );

    // ---- checkpoints ------------------------------------------------------------------------

    t('listDueTimers returns the most overdue first, capped at limit', async () => {
      for (const [id, wakeAt] of [
        ['late', 3_000],
        ['earliest', 1_000],
        ['middle', 2_000],
        ['future', 9_000],
      ] as const) {
        await store.createRun(run({ id, status: 'suspended', wakeAt }));
      }

      expect((await store.listDueTimers(5_000)).map((r) => r.id)).toEqual([
        'earliest',
        'middle',
        'late',
      ]);
      expect((await store.listDueTimers(5_000, undefined, 2)).map((r) => r.id)).toEqual([
        'earliest',
        'middle',
      ]);
    });

    t('countCheckpoints counts a seq range by status', async () => {
      // Optional on the interface (the engine has a fallback), but a conformant store MUST provide
      // it — assert presence, then exercise the fast path.
      expect(store.countCheckpoints).toBeDefined();
      if (!store.countCheckpoints) return;
      await store.createRun(run());
      for (const [seq, status] of [
        [0, 'completed'],
        [1, 'pending'],
        [2, 'pending'],
        [3, 'failed'],
        [4, 'pending'],
      ] as const) {
        await store.saveCheckpoint(checkpoint({ seq, status, stepId: `r1:${seq}` }));
      }
      await store.createRun(run({ id: 'other' }));
      await store.saveCheckpoint(
        checkpoint({ runId: 'other', seq: 2, status: 'pending', stepId: 'other:2' }),
      );

      expect(await store.countCheckpoints('r1', 1, 3, ['pending'])).toBe(2);
      expect(await store.countCheckpoints('r1', 0, 4, ['pending', 'failed'])).toBe(4);
      // Both bounds are inclusive.
      expect(await store.countCheckpoints('r1', 2, 2, ['pending'])).toBe(1);
      expect(await store.countCheckpoints('r1', 1, 4, ['pending'])).toBe(3);
      expect(await store.countCheckpoints('r1', 0, 0, ['completed'])).toBe(1);
      // `other` has a pending row at seq 2: a count is scoped to its run.
      expect(await store.countCheckpoints('other', 0, 4, ['pending'])).toBe(1);
      expect(await store.countCheckpoints('r1', 5, 9, ['pending'])).toBe(0);
      expect(await store.countCheckpoints('r1', 0, 4, [])).toBe(0);
    });

    t('hasCheckpoints answers whether a seq range holds a status', async () => {
      expect(store.hasCheckpoints).toBeDefined();
      if (!store.hasCheckpoints) return;
      await store.createRun(run());
      for (const [seq, status] of [
        [0, 'completed'],
        [1, 'pending'],
        [2, 'completed'],
        [3, 'failed'],
        [4, 'completed'],
      ] as const) {
        await store.saveCheckpoint(checkpoint({ seq, status, stepId: `r1:${seq}` }));
      }
      await store.createRun(run({ id: 'other' }));
      await store.saveCheckpoint(
        checkpoint({ runId: 'other', seq: 4, status: 'pending', stepId: 'other:4' }),
      );

      expect(await store.hasCheckpoints('r1', 0, 4, ['pending'])).toBe(true);
      // Both bounds are inclusive.
      expect(await store.hasCheckpoints('r1', 1, 1, ['pending'])).toBe(true);
      expect(await store.hasCheckpoints('r1', 2, 4, ['pending'])).toBe(false);
      expect(await store.hasCheckpoints('r1', 2, 4, ['pending', 'failed'])).toBe(true);
      // `other` has a pending row at seq 4: the answer is scoped to its run.
      expect(await store.hasCheckpoints('r1', 4, 4, ['pending'])).toBe(false);
      expect(await store.hasCheckpoints('other', 0, 9, ['pending'])).toBe(true);
      expect(await store.hasCheckpoints('r1', 5, 9, ['completed'])).toBe(false);
      expect(await store.hasCheckpoints('r1', 0, 4, [])).toBe(false);
    });

    registerCheckpointAggregationCases(t, () => store, run);

    t(
      'listOrphanedRuns returns incomplete runs with a free or expired lease, oldest first',
      async () => {
        // Optional on the interface (the engine falls back to listing every incomplete run and
        // filtering in process), but a conformant store MUST provide it.
        expect(store.listOrphanedRuns).toBeDefined();
        if (!store.listOrphanedRuns) return;
        // Whole seconds apart: MySQL's DATETIME drops milliseconds, which would tie the ordering.
        const created = (offset: number) => new Date(at.getTime() + offset * 1_000);
        await store.createRun(run({ id: 'held', createdAt: created(1) }));
        expect(await store.tryLockRun('held', 'live', NOW + 30_000, NOW)).toBe(true);
        await store.createRun(run({ id: 'expired', createdAt: created(3) }));
        expect(await store.tryLockRun('expired', 'dead', NOW, NOW - 1)).toBe(true);
        await store.createRun(run({ id: 'free', createdAt: created(2) }));
        await store.createRun(
          run({ id: 'compensating', status: 'cancelling', createdAt: created(4) }),
        );
        await store.createRun(run({ id: 'parked', status: 'suspended', createdAt: created(0) }));
        await store.createRun(run({ id: 'done', status: 'completed', createdAt: created(0) }));
        await store.createRun(run({ id: 'tenant', namespace: 'beta', createdAt: created(5) }));

        expect((await store.listOrphanedRuns(NOW, 10)).map((r) => r.id)).toEqual([
          'free',
          'expired',
          'compensating',
          'tenant',
        ]);
        // Capped, oldest first.
        expect((await store.listOrphanedRuns(NOW, 2)).map((r) => r.id)).toEqual([
          'free',
          'expired',
        ]);
        // Namespace-scoped.
        expect((await store.listOrphanedRuns(NOW, 10, 'beta')).map((r) => r.id)).toEqual([
          'tenant',
        ]);
        // Once the live lease lapses, that run is an orphan too.
        expect((await store.listOrphanedRuns(NOW + 30_000, 10)).map((r) => r.id)).toContain('held');
        expect(await store.listOrphanedRuns(NOW, 0)).toEqual([]);
      },
    );

    t("listOrphanedRuns also returns the owner's live leases taken before its cutoff", async () => {
      if (!store.listOrphanedRuns) return;
      const created = (offset: number) => new Date(at.getTime() + offset * 1_000);
      // Live leases (expiring after NOW) left by a previous process of instance `pod-a`.
      await store.createRun(run({ id: 'own-old', createdAt: created(1) }));
      expect(await store.tryLockRun('own-old', 'pod-a', NOW + 10_000, NOW)).toBe(true);
      await store.createRun(run({ id: 'own-new', createdAt: created(2) }));
      expect(await store.tryLockRun('own-new', 'pod-a', NOW + 30_000, NOW)).toBe(true);
      await store.createRun(run({ id: 'foreign', createdAt: created(3) }));
      expect(await store.tryLockRun('foreign', 'pod-b', NOW + 10_000, NOW)).toBe(true);
      await store.createRun(run({ id: 'own-parked', status: 'suspended', createdAt: created(4) }));
      expect(await store.tryLockRun('own-parked', 'pod-a', NOW + 10_000, NOW)).toBe(true);
      await store.createRun(run({ id: 'free', createdAt: created(5) }));

      const ownedBy = { owner: 'pod-a', lockedBefore: NOW + 30_000 };
      expect((await store.listOrphanedRuns(NOW, 10)).map((r) => r.id)).toEqual(['free']);
      expect((await store.listOrphanedRuns(NOW, 10, undefined, ownedBy)).map((r) => r.id)).toEqual([
        'own-old',
        'free',
      ]);
      expect((await store.listOrphanedRuns(NOW, 1, undefined, ownedBy)).map((r) => r.id)).toEqual([
        'own-old',
      ]);
      expect((await store.listOrphanedRuns(NOW, 10, 'beta', ownedBy)).map((r) => r.id)).toEqual([]);
    });

    t('updateRunIf writes only over an expected status', async () => {
      // Optional on the interface (the engine falls back to read-then-write, which keeps a race
      // window), but a conformant store MUST provide it: assert presence, then exercise it.
      expect(store.updateRunIf).toBeDefined();
      if (!store.updateRunIf) return;
      await store.createRun(run({ error: { message: 'earlier attempt' } }));

      // A status outside the expected set: refused, nothing written.
      expect(
        await store.updateRunIf('r1', ['suspended', 'blocked'], {
          status: 'completed',
          output: { total: 1 },
        }),
      ).toBe(false);
      let current = await store.getRun('r1');
      expect(current?.status).toBe('running');
      expect(current?.output).toBeUndefined();

      // In the set: the whole patch lands, clears included.
      expect(
        await store.updateRunIf('r1', ['pending', 'running'], {
          status: 'suspended',
          wakeAt: 7_000,
          error: undefined,
          updatedAt: new Date(at.getTime() + 1_000),
        }),
      ).toBe(true);
      current = await store.getRun('r1');
      expect(current?.status).toBe('suspended');
      expect(current?.wakeAt).toBe(7_000);
      expect(current?.error).toBeUndefined();
      expect(current?.updatedAt.getTime()).toBe(at.getTime() + 1_000);

      // A run that went terminal meanwhile keeps its state.
      await store.updateRun('r1', { status: 'cancelled', error: { message: 'cancelled' } });
      expect(
        await store.updateRunIf('r1', ['running', 'suspended'], {
          status: 'completed',
          output: { total: 2 },
        }),
      ).toBe(false);
      current = await store.getRun('r1');
      expect(current?.status).toBe('cancelled');
      expect(current?.error).toEqual({ message: 'cancelled' });
      expect(current?.output).toBeUndefined();

      // No row: nothing to compare against, never throws, never creates one.
      expect(await store.updateRunIf('missing', ['running'], { status: 'completed' })).toBe(false);
      expect(await store.getRun('missing')).toBeNull();
    });

    t(
      "updateRunIf lets go of the run's lease when the patch clears it, and only when it applies",
      async () => {
        // The engine settles a turn (suspended, completed, failed) and lets go of its lease in that
        // one write, by clearing `lockedBy`/`lockedUntil` in the patch.
        expect(store.updateRunIf).toBeDefined();
        if (!store.updateRunIf) return;
        await store.createRun(run({ lockedBy: 'owner-1', lockedUntil: 9_000_000 }));
        const release = { lockedBy: undefined, lockedUntil: undefined };
        expect(await store.updateRunIf('r1', ['suspended'], { status: 'failed', ...release })).toBe(
          false,
        );
        let current = await store.getRun('r1');
        expect(current?.lockedBy).toBe('owner-1');
        expect(current?.lockedUntil).toBe(9_000_000);
        expect(
          await store.updateRunIf('r1', ['running'], {
            status: 'suspended',
            wakeAt: 8_000,
            updatedAt: new Date(at.getTime() + 1_000),
            ...release,
          }),
        ).toBe(true);
        current = await store.getRun('r1');
        expect(current?.status).toBe('suspended');
        expect(current?.wakeAt).toBe(8_000);
        expect(current?.lockedBy).toBeUndefined();
        expect(current?.lockedUntil).toBeUndefined();
        // The lease is free: anyone takes it.
        expect(await store.tryLockRun('r1', 'owner-2', 9_500_000, 1_000)).toBe(true);
      },
    );

    t(
      'updateRunIf with an empty patch is a pure compare: never throws, writes nothing',
      async () => {
        expect(store.updateRunIf).toBeDefined();
        if (!store.updateRunIf) return;
        await store.createRun(run({ output: { kept: true } }));
        expect(await store.updateRunIf('r1', ['running'], {})).toBe(true);
        expect(await store.updateRunIf('r1', ['suspended'], {})).toBe(false);
        expect(await store.updateRunIf('missing', ['running'], {})).toBe(false);
        const current = await store.getRun('r1');
        expect(current?.status).toBe('running');
        expect(current?.output).toEqual({ kept: true });
      },
    );

    t(
      'updateRunIf settling a run terminal drops its singleton admission like updateRun',
      async () => {
        expect(store.updateRunIf).toBeDefined();
        if (!store.updateRunIf) return;
        await store.createRun(run({ tags: ['singleton:k', SINGLETON_ADMITTED_TAG] }));
        expect(
          await store.updateRunIf('r1', ['running'], { status: 'completed', output: { ok: true } }),
        ).toBe(true);
        const settled = await store.getRun('r1');
        expect(settled?.status).toBe('completed');
        expect(settled?.output).toEqual({ ok: true });
        expect(settled?.tags).toEqual(['singleton:k']);
      },
    );

    t('saveCheckpointIfPending writes over a pending row only', async () => {
      // Optional on the interface (the engine falls back to a blind save, which can clobber a settled
      // row), but a conformant store MUST provide it — assert presence, then exercise it.
      expect(store.saveCheckpointIfPending).toBeDefined();
      if (!store.saveCheckpointIfPending) return;
      await store.createRun(run());
      const pending = checkpoint({ status: 'pending', output: undefined });
      await store.saveCheckpoint(pending);

      expect(await store.saveCheckpointIfPending({ ...pending, wakeAt: 5_000 })).toBe(true);
      expect((await store.getCheckpoint('r1', 0))?.wakeAt).toBe(5_000);

      const done = { ...pending, status: 'completed' as const, output: { ok: true } };
      expect(await store.saveCheckpointIfPending(done)).toBe(true);
      // A stale pending copy no longer lands on the settled row.
      expect(await store.saveCheckpointIfPending({ ...pending, wakeAt: 9_000 })).toBe(false);
      const after = await store.getCheckpoint('r1', 0);
      expect(after?.status).toBe('completed');
      expect(after?.output).toEqual({ ok: true });
      // The settling write carried no deadline, so the one the pending row held is cleared.
      expect(after?.wakeAt).toBeUndefined();
      // A refused write is refused for every status that is not `pending`.
      await store.saveCheckpoint(checkpoint({ seq: 1, status: 'failed', stepId: 'r1:1' }));
      expect(await store.saveCheckpointIfPending({ ...pending, seq: 1, stepId: 'r1:1' })).toBe(
        false,
      );
      expect((await store.getCheckpoint('r1', 1))?.status).toBe('failed');
      // No row to compare against: nothing is written.
      expect(await store.saveCheckpointIfPending({ ...pending, seq: 9 })).toBe(false);
      expect(await store.getCheckpoint('r1', 9)).toBeNull();
    });

    t('saveCheckpointsIfPending settles a batch row by row, in order', async () => {
      // Optional on the interface (the engine falls back to one saveCheckpointIfPending per entry),
      // but a conformant store MUST provide it — assert presence, then exercise it.
      expect(store.saveCheckpointsIfPending).toBeDefined();
      if (!store.saveCheckpointsIfPending) return;
      expect(await store.saveCheckpointsIfPending([])).toEqual([]);
      await store.createRun(run());
      await store.createRun(run({ id: 'r2' }));
      const pending = (runId: string, seq: number) =>
        checkpoint({
          runId,
          seq,
          stepId: `${runId}:${seq}`,
          status: 'pending',
          output: undefined,
          wakeAt: 5_000,
        });
      for (const seq of [0, 1, 2, 3]) await store.saveCheckpoint(pending('r1', seq));
      await store.saveCheckpoint(pending('r2', 0));
      // seq 1 already settled: a stale write must not land on it.
      await store.saveCheckpoint({
        ...pending('r1', 1),
        status: 'completed',
        output: { first: 1 },
      });
      const done = (runId: string, seq: number, output: unknown) => ({
        ...pending(runId, seq),
        status: 'completed' as const,
        output,
        wakeAt: undefined,
      });

      const wrote = await store.saveCheckpointsIfPending([
        done('r1', 0, { n: 0 }),
        done('r1', 1, { n: 1 }),
        // A second copy of the same row: compared against the first copy's write, so refused.
        done('r1', 0, { n: 'dup' }),
        { ...pending('r1', 2), status: 'failed', error: { message: 'boom' }, wakeAt: undefined },
        // No such row: nothing is written.
        done('r1', 9, { n: 9 }),
        // Another run's row, same seq as one above.
        done('r2', 0, { n: 'r2' }),
      ]);
      expect(wrote).toEqual([true, false, false, true, false, true]);

      const r1 = await store.listCheckpoints('r1');
      expect(r1.map((c) => [c.seq, c.status, c.output])).toEqual([
        [0, 'completed', { n: 0 }],
        [1, 'completed', { first: 1 }],
        [2, 'failed', undefined],
        [3, 'pending', undefined],
      ]);
      expect(r1[2]?.error).toEqual({ message: 'boom' });
      // The settling write carried no deadline, so the one the pending row held is cleared.
      expect(r1[0]?.wakeAt).toBeUndefined();
      expect(r1[3]?.wakeAt).toBe(5_000);
      expect(await store.getCheckpoint('r1', 9)).toBeNull();
      expect((await store.getCheckpoint('r2', 0))?.output).toEqual({ n: 'r2' });

      // A pending-to-pending write keeps the row pending, so a later entry still lands on it.
      expect(
        await store.saveCheckpointsIfPending([
          { ...pending('r1', 3), wakeAt: 9_000 },
          done('r1', 3, { n: 3 }),
        ]),
      ).toEqual([true, true]);
      expect((await store.getCheckpoint('r1', 3))?.output).toEqual({ n: 3 });
    });

    t("getCheckpoints reads many of a run's checkpoints at once, in seq order", async () => {
      // Optional on the interface (the engine falls back to one getCheckpoint per seq), but a
      // conformant store MUST provide it.
      expect(store.getCheckpoints).toBeDefined();
      if (!store.getCheckpoints) return;
      await store.createRun(run());
      await store.createRun(run({ id: 'r2' }));
      expect(await store.getCheckpoints('r1', [])).toEqual([]);
      for (const seq of [0, 1, 2, 5]) {
        await store.saveCheckpoint(
          checkpoint({
            seq,
            stepId: `r1:${seq}`,
            output: { seq },
            wakeAt: seq === 2 ? 7_000 : undefined,
          }),
        );
      }
      await store.saveCheckpoint(checkpoint({ runId: 'r2', seq: 3, stepId: 'r2:3' }));
      // A seq with no checkpoint (3 belongs to r2 only) is left out; a repeated seq is read once.
      const read = await store.getCheckpoints('r1', [5, 0, 3, 2, 0]);
      expect(read.map((c) => [c.runId, c.seq, c.output])).toEqual([
        ['r1', 0, { seq: 0 }],
        ['r1', 2, { seq: 2 }],
        ['r1', 5, { seq: 5 }],
      ]);
      expect(read[1]).toEqual(await store.getCheckpoint('r1', 2));
      // Wider than one statement's parameter list.
      const n = 1_200;
      for (let seq = 10; seq < 10 + n; seq += 1) {
        await store.saveCheckpoint(checkpoint({ seq, stepId: `r1:${seq}` }));
      }
      const wide = await store.getCheckpoints(
        'r1',
        Array.from({ length: n }, (_, i) => 10 + i),
      );
      expect(wide.map((c) => c.seq)).toEqual(Array.from({ length: n }, (_, i) => 10 + i));
    });

    t(
      'saveCheckpoints writes many checkpoints at once, inserting or overwriting each',
      async () => {
        // Optional on the interface (the engine falls back to one saveCheckpoint per row), but a
        // conformant store MUST provide it.
        expect(store.saveCheckpoints).toBeDefined();
        if (!store.saveCheckpoints) return;
        await store.saveCheckpoints([]);
        await store.createRun(run());
        await store.saveCheckpoint(checkpoint({ seq: 1, stepId: 'r1:1', output: { old: true } }));
        await store.saveCheckpoints([
          checkpoint({
            seq: 0,
            stepId: 'r1:0',
            status: 'pending',
            output: undefined,
            wakeAt: 4_000,
          }),
          checkpoint({ seq: 1, stepId: 'r1:1', output: { new: true }, parallelGroup: 'g' }),
          checkpoint({ seq: 2, stepId: 'r1:2', input: { i: 2 }, workerGroup: 'w' }),
        ]);
        const rows = await store.listCheckpoints('r1');
        expect(rows.map((c) => [c.seq, c.status, c.output])).toEqual([
          [0, 'pending', undefined],
          [1, 'completed', { new: true }],
          [2, 'completed', { ok: true }],
        ]);
        expect(rows[0]?.wakeAt).toBe(4_000);
        expect(rows[1]?.parallelGroup).toBe('g');
        expect(rows[2]?.input).toEqual({ i: 2 });
        expect(rows[2]?.workerGroup).toBe('w');
      },
    );

    t(
      'the batched checkpoint methods send a fixed number of statements for a wide batch',
      async () => {
        if (!statements || !store.saveCheckpoints || !store.saveCheckpointsIfPending) return;
        if (!store.getCheckpoints) return;
        await store.createRun(run());
        const n = 600;
        // A few statements per chunk of rows (a driver may split a multi-row insert to fit its
        // parameter limit), never one per row.
        const limit = n / 20;
        const rows = Array.from({ length: n }, (_, seq) =>
          checkpoint({ seq, stepId: `r1:${seq}`, status: 'pending', output: undefined }),
        );
        const sent = async (work: () => Promise<unknown>): Promise<number> => {
          await flushStatementLog?.();
          const before = (statements as () => number)();
          await work();
          await flushStatementLog?.();
          return (statements as () => number)() - before;
        };
        expect(
          await sent(() => store.saveCheckpoints?.(rows) as Promise<void>),
        ).toBeLessThanOrEqual(limit);
        const seqs = rows.map((r) => r.seq);
        expect(
          await sent(() => store.getCheckpoints?.('r1', seqs) as Promise<unknown>),
        ).toBeLessThanOrEqual(limit);
        const settled = rows.map((row) => ({
          ...row,
          status: 'completed' as const,
          output: { seq: row.seq },
        }));
        let wrote: boolean[] = [];
        expect(
          await sent(async () => {
            wrote = (await store.saveCheckpointsIfPending?.(settled)) ?? [];
          }),
        ).toBeLessThanOrEqual(limit);
        expect(wrote.every((w) => w)).toBe(true);
        expect(await store.countCheckpoints?.('r1', 0, n - 1, ['completed'])).toBe(n);
        if (!store.settleCheckpointsIfPending) return;
        await store.saveCheckpoints?.(rows.map((row) => ({ ...row, seq: row.seq + n })));
        const settlements = rows.map((row) => ({
          runId: 'r1',
          seq: row.seq + n,
          status: 'completed' as const,
          output: { seq: row.seq },
          startedAt: row.startedAt,
          finishedAt: row.finishedAt,
        }));
        expect(
          await sent(async () => {
            wrote = (await store.settleCheckpointsIfPending?.(settlements)) ?? [];
          }),
        ).toBeLessThanOrEqual(limit);
        expect(wrote.every((w) => w)).toBe(true);
        expect(await store.countCheckpoints?.('r1', n, 2 * n - 1, ['completed'])).toBe(n);
      },
    );

    t('saveCheckpointsIfPending writes a wide batch', async () => {
      if (!store.saveCheckpointsIfPending) return;
      await store.createRun(run());
      const n = 600;
      const rows = Array.from({ length: n }, (_, seq) =>
        checkpoint({ seq, stepId: `r1:${seq}`, status: 'pending', output: undefined }),
      );
      for (const row of rows) await store.saveCheckpoint(row);
      const wrote = await store.saveCheckpointsIfPending(
        rows.map((row) => ({ ...row, status: 'completed' as const, output: { seq: row.seq } })),
      );
      expect(wrote.every((w) => w === true)).toBe(true);
      expect(wrote).toHaveLength(n);
      expect(await store.countCheckpoints?.('r1', 0, n - 1, ['completed'])).toBe(n);
      expect((await store.getCheckpoint('r1', n - 1))?.output).toEqual({ seq: n - 1 });
    });

    t(
      'saveCheckpoint and saveCheckpoints clear a wakeAt the checkpoint no longer carries',
      async () => {
        await store.createRun(run());
        const leased = (seq: number) =>
          checkpoint({
            runId: 'r1',
            seq,
            name: 'ask',
            kind: 'remote',
            stepId: `r1:${seq}`,
            status: 'failed',
            error: { message: 'boom' },
            wakeAt: 600_000,
          });
        // One row at a time.
        await store.saveCheckpoint(leased(0));
        expect((await store.getCheckpoint('r1', 0))?.wakeAt).toBe(600_000);
        await store.saveCheckpoint({ ...leased(0), wakeAt: undefined });
        expect((await store.getCheckpoint('r1', 0))?.wakeAt).toBeUndefined();
        // A batch (optional on the interface; exercised when present).
        if (!store.saveCheckpoints) return;
        await store.saveCheckpoints([leased(1), leased(2)]);
        expect((await store.getCheckpoint('r1', 1))?.wakeAt).toBe(600_000);
        await store.saveCheckpoints([
          { ...leased(1), wakeAt: undefined },
          { ...leased(2), wakeAt: 700_000 },
        ]);
        expect((await store.getCheckpoint('r1', 1))?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 2))?.wakeAt).toBe(700_000);
      },
    );

    t('settleCheckpointsIfPending writes only what a result changes, row by row', async () => {
      // Optional on the interface (the engine falls back to saveCheckpointsIfPending with the whole
      // rows), but a conformant store MUST provide it — assert presence, then exercise it.
      expect(store.settleCheckpointsIfPending).toBeDefined();
      if (!store.settleCheckpointsIfPending) return;
      expect(await store.settleCheckpointsIfPending([])).toEqual([]);
      await store.createRun(run());
      await store.createRun(run({ id: 'r2' }));
      const pending = (runId: string, seq: number) =>
        checkpoint({
          runId,
          seq,
          name: 'ask',
          kind: 'remote',
          stepId: `${runId}:${seq}`,
          status: 'pending',
          input: { prompt: `p${seq}` },
          output: undefined,
          attempts: 2,
          workerGroup: 'llm',
          parallelGroup: 'all:0:2',
          wakeAt: 5_000,
        });
      for (const seq of [0, 1, 2, 3]) await store.saveCheckpoint(pending('r1', seq));
      await store.saveCheckpoint(pending('r2', 0));
      await store.saveCheckpoint({
        ...pending('r1', 1),
        status: 'completed',
        output: { first: 1 },
      });
      const later = new Date(at.getTime() + 60_000);
      const done = (runId: string, seq: number, output: unknown): StepSettlement => ({
        runId,
        seq,
        status: 'completed',
        output,
        startedAt: new Date(at.getTime() + 1_000),
        finishedAt: later,
      });

      const wrote = await store.settleCheckpointsIfPending([
        done('r1', 0, { n: 0 }),
        // Already settled: refused.
        done('r1', 1, { n: 1 }),
        // A second settlement of the same row: the first one settled it, so refused.
        done('r1', 0, { n: 'dup' }),
        {
          runId: 'r1',
          seq: 2,
          status: 'failed',
          error: { message: 'boom' },
          events: [{ at: 7, level: 'error', message: 'boom' }],
          startedAt: at,
          finishedAt: later,
        },
        // No such row: nothing is written.
        done('r1', 9, { n: 9 }),
        // Another run's row, same seq as one above.
        done('r2', 0, { n: 'r2' }),
      ]);
      expect(wrote).toEqual([true, false, false, true, false, true]);

      const r1 = await store.listCheckpoints('r1');
      expect(r1.map((c) => [c.seq, c.status, c.output])).toEqual([
        [0, 'completed', { n: 0 }],
        [1, 'completed', { first: 1 }],
        [2, 'failed', undefined],
        [3, 'pending', undefined],
      ]);
      const [first, , failed] = r1;
      // What a result does not change stays as stored.
      expect(first?.input).toEqual({ prompt: 'p0' });
      expect(first?.name).toBe('ask');
      expect(first?.kind).toBe('remote');
      expect(first?.stepId).toBe('r1:0');
      expect(first?.attempts).toBe(2);
      expect(first?.workerGroup).toBe('llm');
      expect(first?.parallelGroup).toBe('all:0:2');
      // A settled step has no dispatch lease left: its `wakeAt` is cleared, whatever the outcome,
      // so a failed step's `wakeAt` can only be its retry's backoff. A row left pending keeps it.
      expect(first?.wakeAt).toBeUndefined();
      expect(r1[2]?.wakeAt).toBeUndefined();
      expect(r1[3]?.wakeAt).toBe(5_000);
      expect(first?.enqueuedAt.getTime()).toBe(at.getTime());
      expect(first?.startedAt.getTime()).toBe(at.getTime() + 1_000);
      expect(first?.finishedAt.getTime()).toBe(later.getTime());
      expect(first?.error).toBeUndefined();
      expect(failed?.input).toEqual({ prompt: 'p2' });
      expect(failed?.error).toEqual({ message: 'boom' });
      expect(failed?.events).toEqual([{ at: 7, level: 'error', message: 'boom' }]);
      expect(await store.getCheckpoint('r1', 9)).toBeNull();
      expect((await store.getCheckpoint('r2', 0))?.output).toEqual({ n: 'r2' });
      expect((await store.getCheckpoint('r2', 0))?.input).toEqual({ prompt: 'p0' });
    });

    t('settleCheckpointsIfPending of one row clears its wakeAt, failed or completed', async () => {
      // One entry takes a store's single-row branch (a dispatched step's result, the common case),
      // apart from the batch above.
      if (!store.settleCheckpointsIfPending) return;
      await store.createRun(run());
      const leased = (seq: number) =>
        checkpoint({
          runId: 'r1',
          seq,
          name: 'ask',
          kind: 'remote',
          stepId: `r1:${seq}`,
          status: 'pending',
          attempts: 1,
          wakeAt: 600_000,
        });
      await store.saveCheckpoint(leased(0));
      await store.saveCheckpoint(leased(1));
      const later = new Date(at.getTime() + 60_000);
      expect(
        await store.settleCheckpointsIfPending([
          {
            runId: 'r1',
            seq: 0,
            status: 'failed',
            error: { message: 'boom' },
            startedAt: at,
            finishedAt: later,
          },
        ]),
      ).toEqual([true]);
      const failed = await store.getCheckpoint('r1', 0);
      expect(failed?.status).toBe('failed');
      expect(failed?.error).toEqual({ message: 'boom' });
      expect(failed?.wakeAt).toBeUndefined();
      expect(
        await store.settleCheckpointsIfPending([
          {
            runId: 'r1',
            seq: 1,
            status: 'completed',
            output: { ok: true },
            startedAt: at,
            finishedAt: later,
          },
        ]),
      ).toEqual([true]);
      const done = await store.getCheckpoint('r1', 1);
      expect(done?.status).toBe('completed');
      expect(done?.wakeAt).toBeUndefined();
    });

    t(
      'settleResultsIfPending of one row clears its wakeAt, as read back and as stored',
      async () => {
        if (!store.settleResultsIfPending) return;
        await store.createRun(run());
        const leased = (seq: number) =>
          checkpoint({
            runId: 'r1',
            seq,
            name: 'ask',
            kind: 'remote',
            stepId: `r1:${seq}`,
            status: 'pending',
            attempts: 1,
            wakeAt: 600_000,
          });
        await store.saveCheckpoint(leased(0));
        await store.saveCheckpoint(leased(1));
        const later = new Date(at.getTime() + 60_000);
        const [failed] = await store.settleResultsIfPending([
          { runId: 'r1', seq: 0, status: 'failed', error: { message: 'boom' }, finishedAt: later },
        ]);
        expect(failed?.status).toBe('failed');
        expect(failed?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 0))?.wakeAt).toBeUndefined();
        const [done] = await store.settleResultsIfPending([
          { runId: 'r1', seq: 1, status: 'completed', output: { ok: true }, finishedAt: later },
        ]);
        expect(done?.status).toBe('completed');
        expect(done?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 1))?.wakeAt).toBeUndefined();
      },
    );

    t(
      'settleResultsIfPending keeps the stored events when a result carries none, and adds to none',
      async () => {
        if (!store.settleResultsIfPending) return;
        await store.createRun(run());
        const later = new Date(at.getTime() + 60_000);
        const trail = [{ at: 1, level: 'warn' as const, message: 'attempt 1 interrupted' }];
        await store.saveCheckpoint(
          checkpoint({ kind: 'remote', status: 'pending', events: trail, output: undefined }),
        );
        await store.saveCheckpoint(
          checkpoint({ seq: 1, stepId: 'r1:1', kind: 'remote', status: 'pending' }),
        );
        const mine = [{ at: 2, level: 'info' as const, message: 'done' }];
        const [kept, own] = await store.settleResultsIfPending([
          { runId: 'r1', seq: 0, status: 'completed', output: 1, finishedAt: later },
          { runId: 'r1', seq: 1, status: 'completed', output: 2, events: mine, finishedAt: later },
        ]);
        expect(kept?.events).toEqual(trail);
        expect(own?.events).toEqual(mine);
        expect((await store.getCheckpoint('r1', 1))?.events).toEqual(mine);
      },
    );

    t(
      'recordStepStart records each start of a dispatched step and counts an interrupted one',
      async () => {
        // Optional (the engine falls back to a read and a compare-and-set): exercised when present.
        if (!store.recordStepStart) return;
        await store.createRun(run());
        const pending = checkpoint({
          kind: 'remote',
          status: 'pending',
          input: { prompt: 'p' },
          output: undefined,
          workerGroup: 'llm',
          wakeAt: 5_000,
        });
        await store.saveCheckpoint(pending);
        const start = (ms: number, worker: string, attempt = 1) => ({
          runId: 'r1',
          seq: 0,
          stepId: 'r1:0',
          startedAt: at.getTime() + ms,
          attempt,
          worker,
        });

        const first = await store.recordStepStart(start(1_000, 'a'));
        expect(first?.attempts).toBe(1);
        expect(first?.startedAt.getTime()).toBe(at.getTime() + 1_000);
        expect(first?.events?.map((e) => e.name)).toEqual(['step.attempt.started']);
        // The same notice again, a start of an older dispatch, and another step's id: nothing.
        expect(await store.recordStepStart(start(1_000, 'a'))).toBeNull();
        expect(await store.recordStepStart(start(2_000, 'c', 0))).toBeNull();
        expect(await store.recordStepStart({ ...start(2_000, 'c'), stepId: 'r1:9' })).toBeNull();
        expect(await store.recordStepStart({ ...start(2_000, 'c'), seq: 9 })).toBeNull();

        // A second start of the same dispatch: the first attempt was interrupted.
        const second = await store.recordStepStart(start(300_000, 'b'));
        expect(second?.attempts).toBe(2);
        expect(second?.startedAt.getTime()).toBe(at.getTime() + 300_000);
        expect(second?.events?.map((e) => [e.name, e.data])).toEqual([
          ['step.attempt.started', { attempt: 1, worker: 'a' }],
          ['step.attempt.interrupted', { attempt: 1, startedAt: at.getTime() + 1_000 }],
          ['step.attempt.started', { attempt: 2, worker: 'b' }],
        ]);
        // As stored, every other column as it was.
        const stored = await store.getCheckpoint('r1', 0);
        expect(stored?.attempts).toBe(2);
        expect(stored?.startedAt.getTime()).toBe(at.getTime() + 300_000);
        expect(stored?.events).toEqual(second?.events);
        expect(stored?.status).toBe('pending');
        expect(stored?.input).toEqual({ prompt: 'p' });
        expect(stored?.workerGroup).toBe('llm');
        expect(stored?.wakeAt).toBe(5_000);
        expect(stored?.enqueuedAt.getTime()).toBe(at.getTime());

        // A settled step keeps its result.
        await store.saveCheckpoint({ ...pending, seq: 1, stepId: 'r1:1', status: 'completed' });
        expect(
          await store.recordStepStart({ ...start(400_000, 'b'), seq: 1, stepId: 'r1:1' }),
        ).toBeNull();
        expect((await store.getCheckpoint('r1', 1))?.events).toBeUndefined();
      },
    );

    t(
      'settleResultsIfPending settles pending rows and reads them back without their input',
      async () => {
        // Optional (the engine falls back to a read and settleCheckpointsIfPending): exercised when present.
        if (!store.settleResultsIfPending) return;
        expect(await store.settleResultsIfPending([])).toEqual([]);
        await store.createRun(run());
        await store.createRun(run({ id: 'r2' }));
        await store.createRun(run({ id: 'gone', status: 'cancelled' }));
        const pending = (runId: string, seq: number) =>
          checkpoint({
            runId,
            seq,
            name: 'ask',
            kind: 'remote',
            stepId: `${runId}:${seq}`,
            status: 'pending',
            input: { prompt: `p${seq}` },
            output: { partial: seq },
            events: [{ at: 1, level: 'info', message: 'queued' }],
            attempts: 2,
            workerGroup: 'llm',
            parallelGroup: 'all:0:2',
            wakeAt: 5_000,
          });
        for (const seq of [0, 1, 2, 3]) await store.saveCheckpoint(pending('r1', seq));
        await store.saveCheckpoint(pending('r2', 0));
        await store.saveCheckpoint(pending('gone', 0));
        await store.saveCheckpoint({
          ...pending('r1', 1),
          status: 'completed',
          output: { first: 1 },
        });
        const later = new Date(at.getTime() + 60_000);
        const settled = await store.settleResultsIfPending([
          {
            runId: 'r1',
            seq: 0,
            status: 'completed',
            output: { n: 0 },
            startedAt: new Date(at.getTime() + 1_000),
            finishedAt: later,
          },
          // Already settled: nothing written.
          { runId: 'r1', seq: 1, status: 'completed', output: { n: 1 }, finishedAt: later },
          // A second result for the row the first one settles: loses.
          { runId: 'r1', seq: 0, status: 'completed', output: { n: 'dup' }, finishedAt: later },
          // A failure keeps the stored output, events and start; records the error.
          { runId: 'r1', seq: 2, status: 'failed', error: { message: 'boom' }, finishedAt: later },
          // No such row.
          { runId: 'r1', seq: 9, status: 'completed', output: { n: 9 }, finishedAt: later },
          // Another run's row at the same seq.
          { runId: 'r2', seq: 0, status: 'completed', output: { n: 'r2' }, finishedAt: later },
          // A finished run's step settles nothing.
          { runId: 'gone', seq: 0, status: 'completed', output: { n: 'late' }, finishedAt: later },
        ]);
        expect(settled.map((cp) => (cp ? [cp.runId, cp.seq, cp.status] : null))).toEqual([
          ['r1', 0, 'completed'],
          null,
          null,
          ['r1', 2, 'failed'],
          null,
          ['r2', 0, 'completed'],
          null,
        ]);
        const [first, , , failed] = settled;
        expect(first?.output).toEqual({ n: 0 });
        expect(first?.input).toBeUndefined();
        expect(first?.name).toBe('ask');
        expect(first?.stepId).toBe('r1:0');
        expect(first?.attempts).toBe(2);
        expect(first?.parallelGroup).toBe('all:0:2');
        expect(first?.events).toEqual([{ at: 1, level: 'info', message: 'queued' }]);
        expect(first?.startedAt.getTime()).toBe(at.getTime() + 1_000);
        expect(first?.finishedAt.getTime()).toBe(later.getTime());
        expect(first?.enqueuedAt.getTime()).toBe(at.getTime());
        expect(failed?.output).toEqual({ partial: 2 });
        expect(failed?.error).toEqual({ message: 'boom' });
        expect(failed?.startedAt.getTime()).toBe(at.getTime());
        // The dispatch lease is cleared on the settled rows, as read back and as stored.
        expect(first?.wakeAt).toBeUndefined();
        expect(failed?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 0))?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 2))?.wakeAt).toBeUndefined();
        expect((await store.getCheckpoint('r1', 3))?.wakeAt).toBe(5_000);

        // JSON values that are arrays bind as one JSON document, not as a SQL value list.
        await store.saveCheckpoint(pending('r1', 4));
        const events = [
          { at: 2, level: 'info' as const, message: 'started' },
          { at: 3, level: 'info' as const, message: 'done' },
        ];
        const [arrays] = await store.settleResultsIfPending([
          {
            runId: 'r1',
            seq: 4,
            status: 'completed',
            output: [{ row: 1 }, { row: 2 }],
            events,
            finishedAt: later,
          },
        ]);
        expect(arrays?.status).toBe('completed');
        expect(arrays?.output).toEqual([{ row: 1 }, { row: 2 }]);
        // The result's events follow the ones the row already had.
        const trail = [{ at: 1, level: 'info', message: 'queued' }, ...events];
        expect(arrays?.events).toEqual(trail);
        expect((await store.getCheckpoint('r1', 4))?.events).toEqual(trail);
        // What was read back is what is stored, input included.
        const stored = await store.getCheckpoint('r1', 0);
        expect(stored?.output).toEqual({ n: 0 });
        expect(stored?.input).toEqual({ prompt: 'p0' });
        expect((await store.getCheckpoint('r1', 1))?.output).toEqual({ first: 1 });
        expect((await store.getCheckpoint('r1', 3))?.status).toBe('pending');
        expect((await store.getCheckpoint('gone', 0))?.status).toBe('pending');
        expect(await store.getCheckpoint('r1', 9)).toBeNull();
      },
    );

    t('insertCheckpointIfAbsent writes a position only once', async () => {
      if (!store.insertCheckpointIfAbsent) return;
      await store.createRun(run());
      const first = checkpoint({ seq: 4, status: 'pending', input: { a: 1 }, output: undefined });
      expect(await store.insertCheckpointIfAbsent(first)).toBe(true);
      expect(
        await store.insertCheckpointIfAbsent({ ...first, status: 'completed', output: { b: 2 } }),
      ).toBe(false);
      const stored = await store.getCheckpoint('r1', 4);
      expect(stored?.status).toBe('pending');
      expect(stored?.input).toEqual({ a: 1 });
      expect(stored?.output).toBeUndefined();
    });

    t(
      'claimPendingRuns leases the oldest free pending runs, and concurrent claims never overlap',
      async () => {
        if (!store.claimPendingRuns) return;
        const created = (i: number) => new Date(at.getTime() + i * 1_000);
        for (let i = 0; i < 6; i += 1) {
          await store.createRun(run({ id: `p${i}`, status: 'pending', createdAt: created(i) }));
        }
        await store.createRun(run({ id: 'busy', status: 'pending', createdAt: created(-2) }));
        await store.updateRun('busy', { lockedBy: 'other', lockedUntil: 5_000 });
        await store.createRun(run({ id: 'stale', status: 'pending', createdAt: created(-1) }));
        await store.updateRun('stale', { lockedBy: 'gone', lockedUntil: 500 });
        await store.createRun(run({ id: 'done', status: 'completed', createdAt: created(-3) }));

        const first = await store.claimPendingRuns(3, 'a', 9_000, 1_000);
        // Oldest first; a held lease is skipped, an expired one taken over.
        expect(first.map((r) => r.id)).toEqual(['stale', 'p0', 'p1']);
        for (const r of first) {
          expect(r.status).toBe('pending');
          expect(r.lockedBy).toBe('a');
          expect(r.lockedUntil).toBe(9_000);
        }
        expect((await store.getRun('p0'))?.lockedBy).toBe('a');
        expect((await store.getRun('busy'))?.lockedBy).toBe('other');
        expect(await store.claimPendingRuns(0, 'a', 9_000, 1_000)).toEqual([]);

        // Two claimers at once never take the same run. One may come back short of what is left
        // (a row the other's scan locked is skipped, not waited on); a later claim takes the rest.
        const [x, y] = await Promise.all([
          store.claimPendingRuns(3, 'x', 9_000, 1_000),
          peerStore.claimPendingRuns?.(3, 'y', 9_000, 1_000) ?? Promise.resolve([]),
        ]);
        const ids = [...x, ...y].map((r) => r.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBeGreaterThan(0);
        const rest = await store.claimPendingRuns(10, 'z', 9_000, 1_000);
        expect([...ids, ...rest.map((r) => r.id)].sort()).toEqual(['p2', 'p3', 'p4', 'p5']);
      },
    );

    t(
      'keeps updatedAt to the millisecond, through createRun, updateRun and updateRunIf',
      async () => {
        // The engine recognizes its own suspend by the exact `updatedAt` it wrote (the sticky
        // continuation's stamp): a store that rounds it to the second never matches, and replays.
        const created = new Date(at.getTime() + 123);
        await store.createRun(run({ updatedAt: created }));
        expect((await store.getRun('r1'))?.updatedAt.getTime()).toBe(created.getTime());
        const patched = new Date(at.getTime() + 60_456);
        await store.updateRun('r1', { status: 'suspended', updatedAt: patched });
        expect((await store.getRun('r1'))?.updatedAt.getTime()).toBe(patched.getTime());
        if (store.updateRunIf) {
          const stamped = new Date(at.getTime() + 120_789);
          expect(await store.updateRunIf('r1', ['suspended'], { updatedAt: stamped })).toBe(true);
          expect((await store.getRun('r1'))?.updatedAt.getTime()).toBe(stamped.getTime());
        }
      },
    );

    t('tryLockRunAndGet takes a free or expired lease and reads the run', async () => {
      if (!store.tryLockRunAndGet) return;
      await store.createRun(run({ status: 'suspended' }));
      const locked = await store.tryLockRunAndGet('r1', 'a', 2_000, 1_000);
      expect(locked?.id).toBe('r1');
      expect(locked?.status).toBe('suspended');
      expect(locked?.lockedBy).toBe('a');
      expect(locked?.lockedUntil).toBe(2_000);
      // Held: another owner gets nothing, and the lease is unchanged.
      expect(await store.tryLockRunAndGet('r1', 'b', 3_000, 1_500)).toBeNull();
      expect((await store.getRun('r1'))?.lockedBy).toBe('a');
      // Expired: taken over.
      expect((await store.tryLockRunAndGet('r1', 'b', 4_000, 2_000))?.lockedBy).toBe('b');
      expect(await store.tryLockRunAndGet('missing', 'a', 2_000, 1_000)).toBeNull();
    });

    t(
      'tryLockRunAndGetWithEvents takes the lease, reads the run and lists the event ids',
      async () => {
        if (!store.tryLockRunAndGetWithEvents) return;
        await store.createRun(run({ status: 'suspended' }));
        for (const [id, publishedAt, name] of [
          ['w2', 200, 'wake:r1'],
          ['w1', 100, 'wake:r1'],
          ['w3', 300, 'wake:r1'],
          ['x1', 50, 'wake:r2'],
        ] as const) {
          await store.bufferEvent({ name, payload: { fans: [] }, id, publishedAt });
        }
        const leased = await store.tryLockRunAndGetWithEvents(
          'r1',
          'a',
          2_000,
          1_000,
          'wake:r1',
          2,
        );
        expect(leased?.run.id).toBe('r1');
        expect(leased?.run.status).toBe('suspended');
        expect(leased?.run.lockedBy).toBe('a');
        expect(leased?.run.lockedUntil).toBe(2_000);
        // The oldest ones (listBufferedEvents order), at most the limit; returned in any order.
        expect([...(leased?.eventIds ?? [])].sort()).toEqual(['w1', 'w2']);
        // Held: another owner gets nothing, the lease is unchanged and nothing is consumed.
        expect(
          await store.tryLockRunAndGetWithEvents('r1', 'b', 3_000, 1_500, 'wake:r1', 10),
        ).toBeNull();
        expect((await store.getRun('r1'))?.lockedBy).toBe('a');
        expect(await store.listBufferedEvents('wake:r1', 10)).toHaveLength(3);
        // Expired: taken over; no event under the name reads as none.
        const taken = await store.tryLockRunAndGetWithEvents('r1', 'b', 4_000, 2_000, 'none', 10);
        expect(taken?.run.lockedBy).toBe('b');
        expect(taken?.eventIds).toEqual([]);
        expect(
          await store.tryLockRunAndGetWithEvents('missing', 'a', 2_000, 1_000, 'wake:r1', 10),
        ).toBeNull();
      },
    );

    t('listEventIdsAndSettledSeqs lists event ids and the settled seqs in one read', async () => {
      if (!store.listEventIdsAndSettledSeqs) return;
      await store.createRun(run({ status: 'suspended' }));
      const statuses = ['pending', 'completed', 'failed', 'running'] as const;
      for (const [seq, status] of statuses.entries()) {
        await store.saveCheckpoint(
          checkpoint({ seq, kind: 'remote', stepId: `r1:${seq}`, status, output: undefined }),
        );
      }
      await store.bufferEvent({ name: 'wake:r1', payload: null, id: 'w2', publishedAt: 200 });
      await store.bufferEvent({ name: 'wake:r1', payload: null, id: 'w1', publishedAt: 100 });
      const read = await store.listEventIdsAndSettledSeqs('wake:r1', 10, 'r1', [0, 1, 2, 3, 9]);
      expect([...read.eventIds].sort()).toEqual(['w1', 'w2']);
      expect([...read.settledSeqs].sort((a, b) => a - b)).toEqual([1, 2]);
      const none = await store.listEventIdsAndSettledSeqs('other', 10, 'r1', []);
      expect(none).toEqual({ eventIds: [], settledSeqs: [] });
      const limited = await store.listEventIdsAndSettledSeqs('wake:r1', 1, 'missing', [1]);
      expect(limited).toEqual({ eventIds: ['w1'], settledSeqs: [] });
    });

    t('settleCheckpointsIfPending sends none of the input of the steps it settles', async () => {
      if (!statementLog || !store.settleCheckpointsIfPending) return;
      await store.createRun(run());
      const prompt = `prompt-${'x'.repeat(100_000)}`;
      for (const seq of [0, 1]) {
        await store.saveCheckpoint(
          checkpoint({
            seq,
            kind: 'remote',
            stepId: `r1:${seq}`,
            status: 'pending',
            input: { prompt },
            output: undefined,
          }),
        );
      }
      const before = await loggedLength(statementLog, flushStatementLog);
      const settle = (seqs: number[]) =>
        store.settleCheckpointsIfPending?.(
          seqs.map((seq) => ({
            runId: 'r1',
            seq,
            status: 'completed' as const,
            output: { answer: seq },
            startedAt: at,
            finishedAt: at,
          })),
        );
      expect(await settle([0])).toEqual([true]);
      expect(await settle([1, 0])).toEqual([true, false]);
      const sent = await loggedSince(statementLog, before, flushStatementLog);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.some((statement) => statement.includes('xxxxxxxxxx'))).toBe(false);
      expect(sent.join('').length).toBeLessThan(20_000);
      expect((await store.getCheckpoint('r1', 1))?.input).toEqual({ prompt });
    });

    t('getCheckpointsForSettle reads getCheckpoints rows without their input', async () => {
      // Optional on the interface (the engine falls back to getCheckpoints), but a conformant store
      // MUST provide it — assert presence, then exercise it.
      expect(store.getCheckpointsForSettle).toBeDefined();
      if (!store.getCheckpointsForSettle) return;
      expect(await store.getCheckpointsForSettle('r1', [])).toEqual([]);
      await store.createRun(run());
      for (const seq of [0, 1, 2]) {
        await store.saveCheckpoint(
          checkpoint({
            seq,
            kind: 'remote',
            stepId: `r1:${seq}`,
            status: seq === 0 ? 'completed' : 'pending',
            input: { prompt: `p${seq}` },
            output: seq === 0 ? { answer: 0 } : undefined,
            events: [{ at: seq, level: 'info', message: `m${seq}` }],
            workerGroup: 'llm',
            parallelGroup: 'all:0:3',
            wakeAt: 5_000 + seq,
          }),
        );
      }
      const full = await store.getCheckpoints?.('r1', [2, 0, 9]);
      const read = await store.getCheckpointsForSettle('r1', [2, 0, 9]);
      expect(read.map((c) => c.seq)).toEqual([0, 2]);
      expect(read.map((c) => c.input)).toEqual([undefined, undefined]);
      const withoutInput = ({ input: _input, ...rest }: StepCheckpoint) => rest;
      expect(read.map(withoutInput)).toEqual((full ?? []).map(withoutInput));
      expect((await store.getCheckpoint('r1', 2))?.input).toEqual({ prompt: 'p2' });
    });

    t(
      'createRun of a run without search attributes reads nothing and opens no transaction',
      async () => {
        if (!statementLog) return;
        await store.createRun(run({ id: 'warm' }));
        const before = await loggedLength(statementLog, flushStatementLog);
        await store.createRun(run());
        const sent = await loggedSince(statementLog, before, flushStatementLog);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.map(sqlOf).filter((q) => /^select/i.test(q))).toEqual([]);
        if (!implicitTransactions) {
          expect(sent.map(sqlOf).filter((q) => /^(begin|start transaction)/i.test(q))).toEqual([]);
        }
        expect((await store.getRun('r1'))?.status).toBe(run().status);
      },
    );

    t('updateRun with a non-terminal patch is one UPDATE, with no read of the row', async () => {
      if (!statementLog) return;
      await store.createRun(run());
      await store.updateRun('r1', { status: 'running', updatedAt: new Date() });
      const before = await loggedLength(statementLog, flushStatementLog);
      await store.updateRun('r1', { status: 'suspended', wakeAt: 5_000, updatedAt: new Date() });
      const sent = await loggedSince(statementLog, before, flushStatementLog);
      expect(sent.map(sqlOf).filter((q) => /^update/i.test(q))).toHaveLength(1);
      expect(sent.map(sqlOf).filter((q) => /^select/i.test(q))).toEqual([]);
      if (!implicitTransactions) {
        expect(sent.map(sqlOf).filter((q) => /^(begin|start transaction)/i.test(q))).toEqual([]);
      }
      const read = await store.getRun('r1');
      expect(read?.status).toBe('suspended');
      expect(read?.wakeAt).toBe(5_000);
    });

    t('getCheckpointsForSettle reads no input column', async () => {
      if (!statementLog || !store.getCheckpointsForSettle) return;
      await store.createRun(run());
      for (const seq of [0, 1]) {
        await store.saveCheckpoint(
          checkpoint({
            seq,
            kind: 'remote',
            stepId: `r1:${seq}`,
            status: 'pending',
            input: { prompt: 'x'.repeat(100_000) },
            output: undefined,
          }),
        );
      }
      const before = await loggedLength(statementLog, flushStatementLog);
      const read = await store.getCheckpointsForSettle('r1', [0, 1]);
      const sent = await loggedSince(statementLog, before, flushStatementLog);
      expect(read).toHaveLength(2);
      expect(sent.length).toBeGreaterThan(0);
      // Neither the input column nor every column (`*`) is selected.
      expect(sent.filter((statement) => /\binput\b|\*\s+from/i.test(statement))).toEqual([]);
    });

    t('settleCheckpointsIfPending settles a wide batch', async () => {
      if (!store.settleCheckpointsIfPending) return;
      await store.createRun(run());
      const n = 600;
      const rows = Array.from({ length: n }, (_, seq) =>
        checkpoint({
          seq,
          stepId: `r1:${seq}`,
          status: 'pending',
          input: { seq },
          output: undefined,
        }),
      );
      if (store.saveCheckpoints) await store.saveCheckpoints(rows);
      else for (const row of rows) await store.saveCheckpoint(row);
      const wrote = await store.settleCheckpointsIfPending(
        rows.map((row) => ({
          runId: row.runId,
          seq: row.seq,
          status: 'completed' as const,
          output: { seq: row.seq },
          startedAt: at,
          finishedAt: at,
        })),
      );
      expect(wrote).toHaveLength(n);
      expect(wrote.every((w) => w === true)).toBe(true);
      expect(await store.countCheckpoints?.('r1', 0, n - 1, ['completed'])).toBe(n);
      const last = await store.getCheckpoint('r1', n - 1);
      expect(last?.output).toEqual({ seq: n - 1 });
      expect(last?.input).toEqual({ seq: n - 1 });
    });

    t(
      'listCheckpointsForReplay lists every checkpoint, a completed one without its input',
      async () => {
        // Optional on the interface (the engine falls back to listCheckpoints), but a conformant store
        // MUST provide it — assert presence, then exercise it.
        expect(store.listCheckpointsForReplay).toBeDefined();
        if (!store.listCheckpointsForReplay) return;
        await store.createRun(run());
        await store.createRun(run({ id: 'r2' }));
        const remote = (seq: number, over: Partial<StepCheckpoint>) =>
          checkpoint({
            seq,
            name: `ask-${seq}`,
            kind: 'remote',
            stepId: `r1:${seq}`,
            input: { prompt: `p${seq}` },
            workerGroup: 'llm',
            ...over,
          });
        await store.saveCheckpoint(remote(0, { output: { answer: 0 } }));
        await store.saveCheckpoint(
          remote(1, { status: 'pending', output: undefined, wakeAt: 9_000 }),
        );
        await store.saveCheckpoint(
          remote(2, { status: 'failed', output: undefined, error: { message: 'boom' } }),
        );
        await store.saveCheckpoint(checkpoint({ seq: 3, stepId: 'r1:3', status: 'running' }));
        await store.saveCheckpoint(remote(4, { output: { answer: 4 }, parallelGroup: 'all:4:1' }));
        await store.saveCheckpoint(
          checkpoint({ runId: 'r2', stepId: 'r2:0', input: { other: true } }),
        );

        const full = await store.listCheckpoints('r1');
        const replay = await store.listCheckpointsForReplay('r1');
        expect(replay.map((c) => c.seq)).toEqual([0, 1, 2, 3, 4]);
        expect(replay.map((c) => c.input)).toEqual([
          undefined,
          { prompt: 'p1' },
          { prompt: 'p2' },
          undefined,
          undefined,
        ]);
        // Everything else is what listCheckpoints reads.
        const withoutInput = ({ input: _input, ...rest }: StepCheckpoint) => rest;
        expect(replay.map(withoutInput)).toEqual(full.map(withoutInput));
        // The full read still has the completed steps' inputs.
        expect(full[0]?.input).toEqual({ prompt: 'p0' });
        expect((await store.getCheckpoint('r1', 4))?.input).toEqual({ prompt: 'p4' });
        expect(await store.listCheckpointsForReplay('missing')).toEqual([]);
      },
    );

    t(
      'listCheckpointsForReplay reads no input column for a run whose steps completed',
      async () => {
        if (!statementLog || !store.listCheckpointsForReplay) return;
        await store.createRun(run());
        for (const seq of [0, 1]) {
          await store.saveCheckpoint(
            checkpoint({
              seq,
              kind: 'remote',
              stepId: `r1:${seq}`,
              input: { prompt: 'x'.repeat(100_000) },
              output: { answer: seq },
            }),
          );
        }
        const before = await loggedLength(statementLog, flushStatementLog);
        const replay = await store.listCheckpointsForReplay('r1');
        const sent = await loggedSince(statementLog, before, flushStatementLog);
        expect(replay.map((c) => c.output)).toEqual([{ answer: 0 }, { answer: 1 }]);
        expect(sent.length).toBeGreaterThan(0);
        // Neither the input column nor every column (`*`) is selected.
        expect(sent.filter((statement) => /\binput\b|\*\s+from/i.test(statement))).toEqual([]);
      },
    );

    t(
      'upserts checkpoints, reads them by (runId, seq), and lists them ordered by seq',
      async () => {
        await store.createRun(run());
        await store.saveCheckpoint(checkpoint());
        await store.saveCheckpoint(
          checkpoint({ seq: 1, name: 'charge', output: { chargeId: 'ch_1' } }),
        );
        // Re-save seq 0 with a new output — upsert, not a duplicate row.
        await store.saveCheckpoint(checkpoint({ output: { ok: true, again: true } }));

        expect((await store.getCheckpoint('r1', 0))?.output).toEqual({ ok: true, again: true });
        expect((await store.getCheckpoint('r1', 1))?.name).toBe('charge');
        const list = await store.listCheckpoints('r1');
        expect(list.map((c) => c.seq)).toEqual([0, 1]);
      },
    );

    t(
      'getLatestCheckpointByName returns the highest-seq match (and undefined for none)',
      async () => {
        await store.createRun(run());
        await store.saveCheckpoint(
          checkpoint({ seq: 0, name: 'event:progress', output: { pct: 10 } }),
        );
        await store.saveCheckpoint(checkpoint({ seq: 1, name: 'charge', output: { id: 'c1' } }));
        await store.saveCheckpoint(
          checkpoint({ seq: 2, name: 'event:progress', output: { pct: 50 } }),
        );
        await store.saveCheckpoint(
          checkpoint({ seq: 3, name: 'event:progress', output: { pct: 90 } }),
        );

        // Optional on the interface (the engine has a fallback), but a conformant store MUST provide
        // it — assert presence, then exercise the fast path.
        const getLatestCheckpointByName = store.getLatestCheckpointByName;
        expect(getLatestCheckpointByName).toBeDefined();
        if (!getLatestCheckpointByName) return;

        const latest = await getLatestCheckpointByName.call(store, 'r1', 'event:progress');
        expect(latest?.seq).toBe(3);
        expect(latest?.output).toEqual({ pct: 90 });
        expect(await getLatestCheckpointByName.call(store, 'r1', 'event:missing')).toBeUndefined();
      },
    );

    t(
      'listCheckpointsByNamePrefix returns prefix matches ordered by seq (empty => none)',
      async () => {
        await store.createRun(run());
        await store.saveCheckpoint(checkpoint({ seq: 0, name: 'reserve' }));
        await store.saveCheckpoint(checkpoint({ seq: 1, name: 'spawn:0', output: 'child-a' }));
        await store.saveCheckpoint(checkpoint({ seq: 2, name: 'signal:child:c2' }));
        await store.saveCheckpoint(checkpoint({ seq: 3, name: 'event:progress' }));
        await store.saveCheckpoint(checkpoint({ seq: 4, name: 'spawn:1', output: 'child-b' }));

        // Optional on the interface (the engine has a fallback), but a conformant store MUST provide
        // it — assert presence, then exercise the fast path.
        const listCheckpointsByNamePrefix = store.listCheckpointsByNamePrefix;
        expect(listCheckpointsByNamePrefix).toBeDefined();
        if (!listCheckpointsByNamePrefix) return;

        const matches = await listCheckpointsByNamePrefix.call(store, 'r1', [
          'signal:child:',
          'spawn:',
        ]);
        expect(matches.map((c) => c.name)).toEqual(['spawn:0', 'signal:child:c2', 'spawn:1']);
        expect(await listCheckpointsByNamePrefix.call(store, 'r1', [])).toEqual([]);
      },
    );

    t('listCheckpointsByNamePrefixOfRuns reads several runs, each in seq order', async () => {
      if (!store.listCheckpointsByNamePrefixOfRuns) return;
      for (const id of ['r1', 'r2', 'r3']) await store.createRun(run({ id }));
      await store.saveCheckpoint(checkpoint({ runId: 'r1', seq: 2, name: 'spawn:1' }));
      await store.saveCheckpoint(checkpoint({ runId: 'r1', seq: 0, name: 'spawn:0' }));
      await store.saveCheckpoint(checkpoint({ runId: 'r1', seq: 1, name: 'reserve' }));
      await store.saveCheckpoint(checkpoint({ runId: 'r2', seq: 0, name: 'signal:child:c' }));
      await store.saveCheckpoint(checkpoint({ runId: 'r3', seq: 0, name: 'spawn:0' }));

      const rows = await store.listCheckpointsByNamePrefixOfRuns(
        ['r1', 'r2', 'r1'],
        ['spawn:', 'signal:child:'],
      );
      const of = (id: string) => rows.filter((c) => c.runId === id).map((c) => c.name);
      expect(rows).toHaveLength(3);
      expect(of('r1')).toEqual(['spawn:0', 'spawn:1']);
      expect(of('r2')).toEqual(['signal:child:c']);
      expect(await store.listCheckpointsByNamePrefixOfRuns([], ['spawn:'])).toEqual([]);
      expect(await store.listCheckpointsByNamePrefixOfRuns(['r1'], [])).toEqual([]);
    });

    t('a token prefix finds every token under it and none beside it', async () => {
      await store.createRun(run());
      const under = ['runwait:a#', 'runwait:a#b#0', 'runwait:a#~', 'runwait:a#é', 'runwait:a#Z'];
      const beside = ['runwait:a$', 'runwait:a"', 'runwait:a', 'runwait:ab#b#0', 'runwait:B#b#0'];
      const tokens = [...under, ...beside];
      let seq = 0;
      for (const token of tokens) await store.putSignalWaiter({ token, runId: 'r1', seq: seq++ });
      expect((await store.listSignalWaiters('runwait:a#')).map((w) => w.token).sort()).toEqual(
        [...under].sort(),
      );
    });

    t('a name or token prefix matches literally — `_` and `%` are not wildcards', async () => {
      await store.createRun(run());
      await store.saveCheckpoint(checkpoint({ seq: 0, name: 'signal:child:job_1.onError.0' }));
      await store.saveCheckpoint(checkpoint({ seq: 1, name: 'signal:child:jobX1.onError.0' }));
      await store.putSignalWaiter({ token: 'child:job_1.child.0', runId: 'r1', seq: 2 });
      await store.putSignalWaiter({ token: 'child:jobX1.child.0', runId: 'r1', seq: 3 });

      const matches = await store.listCheckpointsByNamePrefix?.('r1', ['signal:child:job_1.']);
      expect(matches?.map((c) => c.name)).toEqual(['signal:child:job_1.onError.0']);
      expect((await store.listSignalWaiters('child:job_1.')).map((w) => w.token)).toEqual([
        'child:job_1.child.0',
      ]);
    });

    t('round-trips checkpoint events and reads back a missing checkpoint as null', async () => {
      await store.createRun(run());
      await store.saveCheckpoint(
        checkpoint({
          events: [{ at: 1, level: 'error', message: 'p-3 failed', name: 'p-3', status: 'failed' }],
        }),
      );
      expect((await store.getCheckpoint('r1', 0))?.events).toEqual([
        { at: 1, level: 'error', message: 'p-3 failed', name: 'p-3', status: 'failed' },
      ]);
      expect(await store.getCheckpoint('r1', 99)).toBeNull();
    });

    // ---- recovery / dispatch / timer scans --------------------------------------------------

    t('lists incomplete runs, pending runs (FIFO), and due timers', async () => {
      await store.createRun(run({ id: 'running1', status: 'running' }));
      await store.createRun(run({ id: 'suspended1', status: 'suspended', wakeAt: 5_000 }));
      await store.createRun(run({ id: 'done1', status: 'completed' }));
      await store.createRun(
        run({ id: 'pending2', status: 'pending', createdAt: new Date('2026-06-11T00:00:02.000Z') }),
      );
      await store.createRun(
        run({ id: 'pending1', status: 'pending', createdAt: new Date('2026-06-11T00:00:01.000Z') }),
      );

      expect((await store.listIncompleteRuns()).map((r) => r.id)).toEqual(['running1']);
      // FIFO by createdAt.
      expect((await store.listPendingRuns(10)).map((r) => r.id)).toEqual(['pending1', 'pending2']);
      expect((await store.listPendingRuns(1)).map((r) => r.id)).toEqual(['pending1']);
      expect((await store.listDueTimers(10_000)).map((r) => r.id)).toEqual(['suspended1']);
      expect(await store.listDueTimers(1_000)).toHaveLength(0);
    });

    t('keeps a worker inside its own namespace on every path that picks work up', async () => {
      // The boundary `WorkflowRun.namespace` documents: "A worker only picks up /
      // recovers / resumes-timers-for / times-out runs in its own namespace."
      //
      // This case exists because that sentence was true of exactly one adapter. The
      // other three did not declare the `namespace` parameter at all — and TypeScript
      // lets an implementation take fewer parameters than the interface promises, so
      // three stores silently ignored the argument and still satisfied `StateStore`.
      // A worker serving one tenant listed, recovered and — through `sweepTimeouts`,
      // which selects its cancellation candidates with `listRuns` — CANCELLED another
      // tenant's runs. The last of those is a write, which is why this is asserted on
      // all four paths rather than on the two that name `namespace` in their signature.
      await store.createRun(run({ id: 'a-pending', status: 'pending', namespace: 'alpha' }));
      await store.createRun(run({ id: 'b-pending', status: 'pending', namespace: 'beta' }));
      await store.createRun(run({ id: 'a-running', status: 'running', namespace: 'alpha' }));
      await store.createRun(run({ id: 'b-running', status: 'running', namespace: 'beta' }));
      await store.createRun(
        run({ id: 'a-timer', status: 'suspended', wakeAt: 5_000, namespace: 'alpha' }),
      );
      await store.createRun(
        run({ id: 'b-timer', status: 'suspended', wakeAt: 5_000, namespace: 'beta' }),
      );

      expect((await store.listPendingRuns(10, 'alpha')).map((r) => r.id)).toEqual(['a-pending']);
      expect((await store.listIncompleteRuns('alpha')).map((r) => r.id)).toEqual(['a-running']);
      expect((await store.listDueTimers(10_000, 'alpha')).map((r) => r.id)).toEqual(['a-timer']);
      expect(
        (await store.listRuns({ namespace: 'alpha', status: 'running' })).map((r) => r.id),
      ).toEqual(['a-running']);

      // Foreign runs must not eat the FIFO budget either. Asking for one row while
      // `beta` holds the oldest pending run has to return `alpha`'s, not nothing:
      // a store that filtered AFTER applying the limit would answer with an empty
      // page and look exactly like an idle tenant.
      expect((await store.listPendingRuns(1, 'alpha')).map((r) => r.id)).toEqual(['a-pending']);

      // `undefined` is NOT "namespace is null" — it is the operator view, every
      // tenant at once. A store that read it as a null predicate would pass every
      // single-tenant test written above and hide every run in a deployment that
      // actually sets `DURABLE_TENANT`.
      expect((await store.listPendingRuns(10)).map((r) => r.id).sort()).toEqual([
        'a-pending',
        'b-pending',
      ]);
      expect((await store.listIncompleteRuns()).map((r) => r.id).sort()).toEqual([
        'a-running',
        'b-running',
      ]);
      expect((await store.listDueTimers(10_000)).map((r) => r.id).sort()).toEqual([
        'a-timer',
        'b-timer',
      ]);
    });

    // ---- lease / lock -----------------------------------------------------------------------

    t('tryLockRun is atomic and respects lease expiry', async () => {
      await store.createRun(run({ id: 'r1' }));
      expect(await store.tryLockRun('r1', 'A', 2_000, 1_000)).toBe(true);
      // B can't take it while A's lease is live.
      expect(await store.tryLockRun('r1', 'B', 3_000, 1_500)).toBe(false);
      // Once A's lease (2_000) has passed, B reclaims it.
      expect(await store.tryLockRun('r1', 'B', 4_000, 2_500)).toBe(true);
      // Release lets anyone re-acquire immediately.
      await store.releaseRunLock('r1');
      expect(await store.tryLockRun('r1', 'C', 9_000, 2_600)).toBe(true);
    });

    t('releaseRunLock with an owner clears only a lease that owner still holds', async () => {
      await store.createRun(run({ id: 'r1' }));
      expect(await store.tryLockRun('r1', 'A', 2_000, 1_000)).toBe(true);
      // A's lease lapsed and B took the run over: A's owner-scoped release must not free B's lease.
      expect(await store.tryLockRun('r1', 'B', 4_000, 2_500)).toBe(true);
      await store.releaseRunLock('r1', 'A');
      expect(await store.tryLockRun('r1', 'C', 9_000, 3_000)).toBe(false);
      expect((await store.getRun('r1'))?.lockedBy).toBe('B');
      // The holder's own owner-scoped release does clear it.
      await store.releaseRunLock('r1', 'B');
      expect(await store.tryLockRun('r1', 'C', 9_000, 3_000)).toBe(true);
    });

    t('renewRunLock only succeeds for the current owner', async () => {
      await store.createRun(run({ id: 'r1' }));
      expect(await store.tryLockRun('r1', 'A', 2_000, 1_000)).toBe(true);
      // The holder heartbeats and keeps the lease.
      expect(await store.renewRunLock('r1', 'A', 5_000)).toBe(true);
      // A different instance can't renew a lease it doesn't hold.
      expect(await store.renewRunLock('r1', 'B', 9_000)).toBe(false);
      // And the renewed lease is honored: B still can't steal it before it expires.
      expect(await store.tryLockRun('r1', 'B', 6_000, 4_000)).toBe(false);
    });

    // ---- list filters: status / statuses / tag / origin --------------------------------------

    t('filters listRuns by workflow and by status', async () => {
      await store.createRun(run({ id: 'a', workflow: 'checkout', status: 'running' }));
      await store.createRun(run({ id: 'b', workflow: 'refund', status: 'running' }));
      await store.createRun(run({ id: 'c', workflow: 'checkout', status: 'completed' }));

      expect((await store.listRuns({ workflow: 'checkout' })).map((r) => r.id).sort()).toEqual([
        'a',
        'c',
      ]);
      expect((await store.listRuns({ status: 'running' })).map((r) => r.id).sort()).toEqual([
        'a',
        'b',
      ]);
      expect(
        (await store.listRuns({ workflow: 'checkout', status: 'running' })).map((r) => r.id),
      ).toEqual(['a']);
    });

    t('filters listRuns by a status set (status IN ...) for singleton admission', async () => {
      await store.createRun(run({ id: 'a', status: 'running' }));
      await store.createRun(run({ id: 'b', status: 'suspended' }));
      await store.createRun(run({ id: 'c', status: 'completed' }));
      await store.createRun(run({ id: 'd', status: 'pending' }));

      expect(
        (await store.listRuns({ statuses: ['running', 'suspended'] })).map((r) => r.id).sort(),
      ).toEqual(['a', 'b']);
      // Single + set are ANDed (the narrower set wins).
      expect(
        (await store.listRuns({ status: 'running', statuses: ['running', 'suspended'] })).map(
          (r) => r.id,
        ),
      ).toEqual(['a']);
      // Empty set matches nothing.
      expect(await store.listRuns({ statuses: [] })).toHaveLength(0);
    });

    t('filters listRuns by an exact tag (no substring match)', async () => {
      if (!supportsTagFilter) return; // Prisma + SQLite: array_contains is unsupported there (see flag doc)
      await store.createRun(run({ id: 'a', tags: ['etl', 'critical'] }));
      await store.createRun(run({ id: 'b', tags: ['etl-foo'] }));
      await store.createRun(run({ id: 'c' })); // no tags

      expect((await store.getRun('a'))?.tags).toEqual(['etl', 'critical']);
      expect((await store.listRuns({ tag: 'etl' })).map((r) => r.id)).toEqual(['a']);
      expect((await store.listRuns({ tag: 'etl-foo' })).map((r) => r.id)).toEqual(['b']);
      expect(await store.listRuns({ tag: 'nope' })).toHaveLength(0);
    });

    t(
      'round-trips a run origin and filters listRuns by it, never matching an absent one',
      async () => {
        // `origin` (which library registered the workflow) is derived at registration, never declared,
        // so ABSENCE is a first-class value: `undefined` means UNKNOWN — a row written before the
        // column existed, a `registerRemote`, convention routing, an unresolvable package. It must
        // survive the round trip as `undefined` rather than as any plausible-looking stand-in, which a
        // real registration would then be indistinguishable from.
        await store.createRun(run({ id: 'a', origin: '@dudousxd/nestjs-catalog-pipeline' }));
        await store.createRun(run({ id: 'b', origin: '@dudousxd/nestjs-agent' }));
        await store.createRun(run({ id: 'c' })); // unattributed — unknown origin

        expect((await store.getRun('a'))?.origin).toBe('@dudousxd/nestjs-catalog-pipeline');
        expect((await store.getRun('c'))?.origin).toBeUndefined();

        // `RunQuery.origin` is plain equality, so the unattributed run matches NO origin value — it is
        // excluded here exactly as `b` is, and is never folded into a bucket to make a facet look
        // complete. A store that widened this to `= x OR IS NULL` would return `c` and fail.
        expect(
          (await store.listRuns({ origin: '@dudousxd/nestjs-catalog-pipeline' })).map((r) => r.id),
        ).toEqual(['a']);
        // Nor does it answer to a name invented for it.
        expect(await store.listRuns({ origin: 'unknown' })).toEqual([]);
        // Which is why "all origins" has to stay the default view: with the filter off — and only
        // then — the unattributed run is reachable.
        expect((await store.listRuns({})).map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
      },
    );

    t(
      'selects the UNATTRIBUTED runs when `origin` is null — the one thing a value cannot',
      async () => {
        // The console needs an "unknown origin" facet, and the same absence that makes `origin` match
        // no value makes it unfilterable by one. `null` asks for `origin IS NULL` instead, which is what
        // lets that facet page server-side rather than by holding every run in the browser.
        await store.createRun(run({ id: 'a', origin: '@dudousxd/nestjs-agent' }));
        await store.createRun(run({ id: 'b' }));
        await store.createRun(run({ id: 'c' }));

        expect((await store.listRuns({ origin: null })).map((r) => r.id).sort()).toEqual([
          'b',
          'c',
        ]);
        // And it stays ANDed with the other predicates rather than replacing them.
        await store.createRun(run({ id: 'd', status: 'dead' }));
        expect((await store.listRuns({ origin: null, status: 'dead' })).map((r) => r.id)).toEqual([
          'd',
        ]);
      },
    );

    t(
      'round-trips a run tenant and filters by tenantId / tenantIds (null = no tenant)',
      async () => {
        // Tenancy (the customer a run belongs to). A run with no tenant reads back with NO tenant keys,
        // so a tenancy-off deployment's runs are unchanged; the matching rule narrows reads through
        // `tenantIds`, where `null` is the no-tenant bucket (`IN (NULL)` is never true in SQL).
        await store.createRun(run({ id: 'a', tenantId: 'acme', tenantKind: 'organization' }));
        await store.createRun(run({ id: 'b', tenantId: 'globex' }));
        await store.createRun(run({ id: 'c' }));

        const a = await store.getRun('a');
        expect(a?.tenantId).toBe('acme');
        expect(a?.tenantKind).toBe('organization');
        expect((await store.getRun('b'))?.tenantKind ?? undefined).toBeUndefined();
        const c = await store.getRun('c');
        expect(c?.tenantId ?? undefined).toBeUndefined();
        expect(c?.tenantKind ?? undefined).toBeUndefined();

        const ids = async (q: Parameters<typeof store.listRuns>[0]) =>
          (await store.listRuns(q)).map((r) => r.id).sort();
        expect(await ids({ tenantId: 'acme' })).toEqual(['a']);
        expect(await ids({ tenantId: null })).toEqual(['c']);
        expect(await ids({ tenantIds: ['acme'] })).toEqual(['a']);
        expect(await ids({ tenantIds: ['acme', null] })).toEqual(['a', 'c']);
        expect(await ids({ tenantIds: [null] })).toEqual(['c']);
        expect(await ids({ tenantIds: [] })).toEqual([]);
        expect(await ids({})).toEqual(['a', 'b', 'c']);
        // ANDed with a concurrent single tenantId and the other predicates.
        expect(await ids({ tenantIds: ['acme', null], tenantId: 'acme' })).toEqual(['a']);
        expect(await ids({ tenantIds: ['acme', 'globex'], workflow: 'nope' })).toEqual([]);

        // A patch can set and clear it.
        await store.updateRun('c', { tenantId: 'acme', tenantKind: 'organization' });
        expect(await ids({ tenantId: 'acme' })).toEqual(['a', 'c']);
        await store.updateRun('c', { tenantId: null, tenantKind: null });
        expect(await ids({ tenantId: null })).toEqual(['c']);
        // A patch that does not name it leaves it alone.
        await store.updateRun('a', { status: 'completed' });
        expect((await store.getRun('a'))?.tenantId).toBe('acme');

        if (store.runFacets) {
          const facets = await store.runFacets({ tenantIds: ['acme'] });
          expect(facets.reduce((n, f) => n + f.count, 0)).toBe(1);
        }
      },
    );

    t('counts runs by (status, origin) without returning them', async () => {
      // The aggregate behind a console's chips. It exists so the run LIST can be paged: the page
      // bounds what is rendered, this bounds nothing — so a store that quietly applied the same limit
      // would report the page size as the deployment's totals.
      if (!store.runFacets) return; // optional on the port; every SQL adapter implements it
      await store.createRun(run({ id: 'a', status: 'completed', origin: 'pkg-a' }));
      await store.createRun(run({ id: 'b', status: 'completed', origin: 'pkg-a' }));
      await store.createRun(run({ id: 'c', status: 'failed', origin: 'pkg-b' }));
      await store.createRun(run({ id: 'd', status: 'failed' })); // unattributed
      await store.createRun(run({ id: 'e', status: 'failed' })); // unattributed

      const facets = await store.runFacets({});

      expect(facets).toContainEqual({ status: 'completed', origin: 'pkg-a', count: 2 });
      expect(facets).toContainEqual({ status: 'failed', origin: 'pkg-b', count: 1 });
      // Runs with no origin are a real, countable cell here — `null`, not a stand-in name.
      expect(facets).toContainEqual({ status: 'failed', origin: null, count: 2 });
      expect(facets.reduce((n, f) => n + f.count, 0)).toBe(5);
    });

    t('narrows runFacets on the same predicates listRuns pages', async () => {
      // A facet count that did not obey the tenant/tag the operator has typed would label the page
      // with a number taken over a different set.
      if (!store.runFacets) return;
      await store.createRun(run({ id: 'a', status: 'failed', namespace: 'acme' }));
      await store.createRun(run({ id: 'b', status: 'failed', namespace: 'globex' }));

      expect(await store.runFacets({ namespace: 'acme' })).toEqual([
        { status: 'failed', origin: null, count: 1 },
      ]);
    });

    // ---- multi-value predicates (the console's multi-selects) -------------------------------

    t('matches ANY of a set of statuses, workflows, tenants or origins', async () => {
      // One control, several values. Each plural field ORs within itself and ANDs with the rest, so
      // an operator comparing two tenants sees both without issuing two queries.
      await store.createRun(run({ id: 'a', status: 'failed', namespace: 'acme', workflow: 'wa' }));
      await store.createRun(run({ id: 'b', status: 'dead', namespace: 'globex', workflow: 'wb' }));
      await store.createRun(
        run({ id: 'c', status: 'completed', namespace: 'initech', workflow: 'wc' }),
      );

      expect(
        (await store.listRuns({ statuses: ['failed', 'dead'] })).map((r) => r.id).sort(),
      ).toEqual(['a', 'b']);
      expect(
        (await store.listRuns({ namespaces: ['acme', 'globex'] })).map((r) => r.id).sort(),
      ).toEqual(['a', 'b']);
      expect((await store.listRuns({ workflows: ['wa', 'wc'] })).map((r) => r.id).sort()).toEqual([
        'a',
        'c',
      ]);
    });

    t('keeps only the runs updated at or after updatedAfter', async () => {
      const at = (ms: number) => new Date(1_700_000_000_000 + ms);
      await store.createRun(
        run({ id: 'old', status: 'completed', createdAt: at(0), updatedAt: at(0) }),
      );
      await store.createRun(
        run({ id: 'edge', status: 'completed', createdAt: at(0), updatedAt: at(5_000) }),
      );
      await store.createRun(
        run({ id: 'new', status: 'failed', createdAt: at(0), updatedAt: at(9_000) }),
      );

      const after = at(5_000).getTime();
      expect((await store.listRuns({ updatedAfter: after })).map((r) => r.id).sort()).toEqual([
        'edge',
        'new',
      ]);
      expect(
        (await store.listRuns({ updatedAfter: after, statuses: ['completed'] })).map((r) => r.id),
      ).toEqual(['edge']);
      if (store.countRuns) expect(await store.countRuns({ updatedAfter: after })).toBe(2);
    });

    t('keeps only the runs created at or before createdBefore, or due by wakeBefore', async () => {
      const base = 1_700_000_000_000;
      const at = (ms: number) => new Date(base + ms);
      const add = (id: string, created: number, wake?: number) =>
        store.createRun(
          run({
            id,
            status: 'blocked',
            createdAt: at(created),
            updatedAt: at(created),
            ...(wake !== undefined ? { wakeAt: base + wake } : {}),
          }),
        );
      await add('a', 0);
      await add('b', 1_000, 5_000);
      await add('c', 2_000, 6_000);

      const ids = async (query: RunQuery) => (await store.listRuns(query)).map((r) => r.id).sort();
      expect(await ids({ createdBefore: base + 1_000 })).toEqual(['a', 'b']);
      expect(await ids({ createdBefore: base - 1 })).toEqual([]);
      // A run without a wake time is never due.
      expect(await ids({ wakeBefore: base + 5_000 })).toEqual(['b']);
      expect(await ids({ wakeBefore: base + 6_000, statuses: ['blocked'] })).toEqual(['b', 'c']);
      expect(await ids({ wakeBefore: base + 9_000, createdBefore: base + 1_000 })).toEqual(['b']);
      if (store.countRuns) expect(await store.countRuns({ wakeBefore: base + 5_000 })).toBe(1);
    });

    t('listPendingStepGroups returns the groups unfinished runs wait on, once each', async () => {
      if (!store.listPendingStepGroups) return;
      const add = async (
        id: string,
        status: WorkflowRun['status'],
        over: Partial<StepCheckpoint>,
      ) => {
        await store.createRun(run({ id, status }));
        await store.saveCheckpoint(
          checkpoint({ runId: id, kind: 'remote', status: 'pending', ...over }),
        );
      };
      await add('a', 'suspended', { workerGroup: 'g1' });
      await add('b', 'running', { workerGroup: 'g1' });
      await add('c', 'suspended', { workerGroup: 'g2' });
      await add('settled', 'suspended', { workerGroup: 'g3', status: 'completed' });
      await add('local', 'suspended', { workerGroup: 'g4', kind: 'local' });
      await add('over', 'completed', { workerGroup: 'g5' });
      await add('plain', 'suspended', {});

      expect((await store.listPendingStepGroups(['running', 'suspended'])).sort()).toEqual([
        'g1',
        'g2',
      ]);
      expect(await store.listPendingStepGroups(['running'])).toEqual(['g1']);
      expect(await store.listPendingStepGroups([])).toEqual([]);
    });

    t('listFinishedRunIds returns the finished runs among the ids asked for', async () => {
      if (!store.listFinishedRunIds) return;
      for (const status of ['completed', 'failed', 'cancelled', 'dead'] as const) {
        await store.createRun(run({ id: status, status }));
      }
      for (const status of ['pending', 'running', 'suspended', 'blocked'] as const) {
        await store.createRun(run({ id: status, status }));
      }
      const asked = ['completed', 'failed', 'cancelled', 'pending', 'running', 'suspended'];
      expect(
        (await store.listFinishedRunIds([...asked, 'completed', 'blocked', 'nobody'])).sort(),
      ).toEqual(['cancelled', 'completed', 'failed']);
      expect(await store.listFinishedRunIds([])).toEqual([]);
    });

    t('leaves out the runs of excludeWorkflows, in lists and in counts', async () => {
      await store.createRun(run({ id: 'a', status: 'failed', workflow: 'wa' }));
      await store.createRun(run({ id: 'b', status: 'completed', workflow: 'wb' }));
      await store.createRun(run({ id: 'c', status: 'completed', workflow: 'wc' }));

      expect(
        (await store.listRuns({ excludeWorkflows: ['wb', 'wc'] })).map((r) => r.id).sort(),
      ).toEqual(['a']);
      expect(
        (await store.listRuns({ excludeWorkflows: ['wb'], statuses: ['completed'] })).map(
          (r) => r.id,
        ),
      ).toEqual(['c']);
      expect((await store.listRuns({ excludeWorkflows: [] })).map((r) => r.id).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);
      if (store.countRuns) expect(await store.countRuns({ excludeWorkflows: ['wa'] })).toBe(2);
      if (store.runFacets) {
        const rows = await store.runFacets({ excludeWorkflows: ['wb'] });
        expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(2);
      }
      if (store.runValueFacets) {
        const rows = await store.runValueFacets(
          { field: 'workflow' },
          { excludeWorkflows: ['wb'] },
        );
        expect(rows.map((row) => row.value).sort()).toEqual(['wa', 'wc']);
      }
    });

    t(
      'holds a lifecycle registry run: created, refreshed in place, listed by workflow',
      async () => {
        const id = '__lifecycle_registry:instance-1';
        const subscriptions = [{ workflow: 'notify', events: ['run.completed:ingest'] }];
        expect(await store.updateRunIf?.(id, ['completed'], { updatedAt: new Date(NOW) })).not.toBe(
          true,
        );
        await store.createRun(
          run({
            id,
            workflow: LIFECYCLE_REGISTRY_WORKFLOW,
            status: 'completed',
            input: { instanceId: 'instance-1', runtime: 'node', subscriptions },
            tags: [LIFECYCLE_REGISTRY_TAG],
            createdAt: new Date(NOW - 20_000),
            updatedAt: new Date(NOW - 20_000),
          }),
        );
        await store.createRun(run({ id: 'app', workflow: 'ingest', status: 'completed' }));

        const more = [...subscriptions, { workflow: 'audit', events: ['run.failed:ingest'] }];
        const input = { instanceId: 'instance-1', runtime: 'node', subscriptions: more };
        if (store.updateRunIf) {
          expect(
            await store.updateRunIf(id, ['completed'], { input, updatedAt: new Date(NOW) }),
          ).toBe(true);
        } else {
          await store.updateRun(id, { input, updatedAt: new Date(NOW) });
        }

        const listed = await store.listRuns({ workflow: LIFECYCLE_REGISTRY_WORKFLOW });
        expect(listed.map((r) => r.id)).toEqual([id]);
        expect(listed[0]?.input).toEqual(input);
        expect(listed[0]?.updatedAt.getTime()).toBe(NOW);
        expect(listed[0]?.status).toBe('completed');
        expect(listed[0]?.tags).toEqual([LIFECYCLE_REGISTRY_TAG]);
        expect(await store.listIncompleteRuns()).toEqual([]);
        expect(
          (await store.listRuns({ excludeWorkflows: [LIFECYCLE_REGISTRY_WORKFLOW] })).map(
            (r) => r.id,
          ),
        ).toEqual(['app']);
      },
    );

    t('carries the absent-origin bucket INSIDE a set of origins', async () => {
      // "This package plus the runs nothing claims" — a view the single `origin` cannot express at
      // all, and the reason `null` is a member of the set rather than a separate flag.
      await store.createRun(run({ id: 'a', origin: 'pkg-a' }));
      await store.createRun(run({ id: 'b', origin: 'pkg-b' }));
      await store.createRun(run({ id: 'c' }));

      expect((await store.listRuns({ origins: ['pkg-a', null] })).map((r) => r.id).sort()).toEqual([
        'a',
        'c',
      ]);
      expect(
        (await store.listRuns({ origins: ['pkg-a', 'pkg-b'] })).map((r) => r.id).sort(),
      ).toEqual(['a', 'b']);
    });

    t('ANDs a plural predicate with everything else, and matches nothing when empty', async () => {
      // An empty set is a real answer — "none of these" — and must not widen to every run, which is
      // what dropping the clause would do.
      await store.createRun(run({ id: 'a', status: 'failed', namespace: 'acme' }));
      await store.createRun(run({ id: 'b', status: 'dead', namespace: 'acme' }));

      expect(
        (await store.listRuns({ namespaces: ['acme'], statuses: ['dead'] })).map((r) => r.id),
      ).toEqual(['b']);
      expect(await store.listRuns({ namespaces: [] })).toEqual([]);
      expect(await store.listRuns({ statuses: [] })).toEqual([]);
      expect(await store.listRuns({ origins: [] })).toEqual([]);
    });

    t('matches runs carrying ANY of a set of tags', async () => {
      if (!supportsTagFilter) return;
      // A run holds a SET of tags, so the useful multi-value question is membership in the union —
      // asking for the intersection would return nothing for tags that never co-occur.
      await store.createRun(run({ id: 'a', tags: ['etl'] }));
      await store.createRun(run({ id: 'b', tags: ['nightly', 'batch'] }));
      await store.createRun(run({ id: 'c', tags: ['adhoc'] }));

      expect((await store.listRuns({ tags: ['etl', 'nightly'] })).map((r) => r.id).sort()).toEqual([
        'a',
        'b',
      ]);
      expect(await store.listRuns({ tags: [] })).toEqual([]);
    });

    t('matches a search attribute against a SET of values (the `in` predicate)', async () => {
      // Two `eq` predicates on one key are ANDed like every other pair, and no run has one attribute
      // with two values — so a multi-select over attribute values needs its own operator.
      await store.createRun(run({ id: 'a', searchAttributes: { tier: 'pro' } }));
      await store.createRun(run({ id: 'b', searchAttributes: { tier: 'enterprise' } }));
      await store.createRun(run({ id: 'c', searchAttributes: { tier: 'free' } }));
      await store.createRun(run({ id: 'd', searchAttributes: { amount: 200 } }));

      const inSet = await store.listRuns({
        attributes: [{ key: 'tier', op: 'in', values: ['pro', 'enterprise'] }],
      });
      expect(inSet.map((r) => r.id).sort()).toEqual(['a', 'b']);

      // Mixed operand types land in different typed columns and still OR together.
      const mixed = await store.listRuns({
        attributes: [{ key: 'amount', op: 'in', values: [200, 'none'] }],
      });
      expect(mixed.map((r) => r.id)).toEqual(['d']);

      // Empty set matches nothing, and a run missing the key never matches.
      expect(await store.listRuns({ attributes: [{ key: 'tier', op: 'in', values: [] }] })).toEqual(
        [],
      );
      expect(
        (await store.listRuns({ attributes: [{ key: 'tier', op: 'in', values: ['pro'] }] })).map(
          (r) => r.id,
        ),
      ).toEqual(['a']);
    });

    // ---- value facets (what fills a console's pickers) ---------------------------------------

    t(
      'enumerates the distinct values of a run column, counted and ordered by frequency',
      async () => {
        if (!store.runValueFacets) return; // optional on the port, like runFacets
        await store.createRun(run({ id: 'a', namespace: 'acme' }));
        await store.createRun(run({ id: 'b', namespace: 'acme' }));
        await store.createRun(run({ id: 'c', namespace: 'globex' }));

        expect(await store.runValueFacets({ field: 'namespace' }, {})).toEqual([
          { value: 'acme', count: 2 },
          { value: 'globex', count: 1 },
        ]);
      },
    );

    t('reports the unattributed bucket as a `null` value, not as a name', async () => {
      if (!store.runValueFacets) return;
      await store.createRun(run({ id: 'a', origin: 'pkg-a' }));
      await store.createRun(run({ id: 'b' }));

      const values = await store.runValueFacets({ field: 'origin' }, {});
      expect(values).toContainEqual({ value: 'pkg-a', count: 1 });
      expect(values).toContainEqual({ value: null, count: 1 });
    });

    t('scopes the values to the SAME predicates the list is under', async () => {
      // The point of a picker: choose a tenant, and the tag picker offers that tenant's tags. A
      // picker that ignored the active filters would offer values whose result set is empty.
      if (!store.runValueFacets) return;
      if (!supportsTagFilter) return;
      await store.createRun(run({ id: 'a', namespace: 'acme', tags: ['etl'] }));
      await store.createRun(run({ id: 'b', namespace: 'globex', tags: ['nightly'] }));

      expect(await store.runValueFacets({ field: 'tag' }, { namespace: 'acme' })).toEqual([
        { value: 'etl', count: 1 },
      ]);
    });

    t('enumerates tags, attribute keys and the values under one key', async () => {
      if (!store.runValueFacets) return;
      await store.createRun(run({ id: 'a', tags: ['etl'], searchAttributes: { tier: 'pro' } }));
      await store.createRun(
        run({ id: 'b', tags: ['etl', 'nightly'], searchAttributes: { tier: 'free' } }),
      );

      expect(await store.runValueFacets({ field: 'tag' }, {})).toEqual([
        { value: 'etl', count: 2 },
        { value: 'nightly', count: 1 },
      ]);
      expect(await store.runValueFacets({ field: 'attributeKey' }, {})).toEqual([
        { value: 'tier', count: 2 },
      ]);
      expect(
        (await store.runValueFacets({ field: 'attributeValue', key: 'tier' }, {}))
          .map((r) => r.value)
          .sort(),
      ).toEqual(['free', 'pro']);
    });

    t('searches values server-side, BEFORE the bound', async () => {
      // The search box exists because the list was cut to fit. Filtering the already-cut page would
      // make the values it was cut from unfindable — searchable only among what already survived,
      // which is exactly backwards on the axes with enough values to need searching.
      if (!store.runValueFacets) return;
      await store.createRun(run({ id: 'a', namespace: 'acme-prod' }));
      await store.createRun(run({ id: 'b', namespace: 'acme-staging' }));
      await store.createRun(run({ id: 'c', namespace: 'globex' }));
      await store.createRun(run({ id: 'd', namespace: 'globex' }));

      const matches = await store.runValueFacets({ field: 'namespace' }, {}, { search: 'acme' });
      expect(matches.map((row) => row.value).sort()).toEqual(['acme-prod', 'acme-staging']);

      // `globex` has the higher count, so it owns the only slot when nothing is searched — and the
      // searched value would be unreachable if the search ran after that cut.
      expect(
        (await store.runValueFacets({ field: 'namespace' }, {}, { limit: 1 })).map((r) => r.value),
      ).toEqual(['globex']);
      expect(
        (
          await store.runValueFacets({ field: 'namespace' }, {}, { limit: 1, search: 'staging' })
        ).map((r) => r.value),
      ).toEqual(['acme-staging']);
    });

    t('pages values in a stable order, so page two continues page one', async () => {
      // A picker that loads as it scrolls asks for the next slice of the SAME answer. Without a
      // fixed order, page two is taken over a different arrangement and both repeats and skips.
      if (!store.runValueFacets) return;
      await store.createRun(run({ id: 'a', namespace: 'one' }));
      await store.createRun(run({ id: 'b', namespace: 'one' }));
      await store.createRun(run({ id: 'c', namespace: 'one' }));
      await store.createRun(run({ id: 'd', namespace: 'two' }));
      await store.createRun(run({ id: 'e', namespace: 'two' }));
      await store.createRun(run({ id: 'f', namespace: 'three' }));

      const first = await store.runValueFacets({ field: 'namespace' }, {}, { limit: 2 });
      const second = await store.runValueFacets(
        { field: 'namespace' },
        {},
        { limit: 2, offset: 2 },
      );

      expect(first).toEqual([
        { value: 'one', count: 3 },
        { value: 'two', count: 2 },
      ]);
      expect(second).toEqual([{ value: 'three', count: 1 }]);
      // The two pages together are the whole answer, with nothing repeated between them.
      expect(new Set([...first, ...second].map((r) => r.value)).size).toBe(3);
    });

    t('searches and pages the tag axis too, where the values actually pile up', async () => {
      if (!store.runValueFacets) return;
      if (!supportsTagFilter) return;
      await store.createRun(run({ id: 'a', tags: ['type:mvr', 'etl'] }));
      await store.createRun(run({ id: 'b', tags: ['type:mel', 'etl'] }));
      await store.createRun(run({ id: 'c', tags: ['etl'] }));

      expect(
        (await store.runValueFacets({ field: 'tag' }, {}, { search: 'type:' }))
          .map((r) => r.value)
          .sort(),
      ).toEqual(['type:mel', 'type:mvr']);
      expect(await store.runValueFacets({ field: 'tag' }, {}, { limit: 1 })).toEqual([
        { value: 'etl', count: 3 },
      ]);
    });

    t('bounds the values it returns, keeping the most common ones', async () => {
      // Tag and attribute cardinality grows with the data (a `singleton:<key>` tag is minted per
      // key), so the unbounded answer is a listing wearing an aggregate's shape.
      if (!store.runValueFacets) return;
      await store.createRun(run({ id: 'a', namespace: 'acme' }));
      await store.createRun(run({ id: 'b', namespace: 'acme' }));
      await store.createRun(run({ id: 'c', namespace: 'globex' }));

      expect(await store.runValueFacets({ field: 'namespace' }, {}, { limit: 1 })).toEqual([
        { value: 'acme', count: 2 },
      ]);
    });

    t('countRuns counts the same set listRuns returns, without the paging', async () => {
      expect(typeof store.countRuns).toBe('function');
      await store.createRun(run({ id: 'n1', status: 'running', namespace: 'a', tags: ['q'] }));
      await store.createRun(run({ id: 'n2', status: 'pending', namespace: 'a' }));
      await store.createRun(run({ id: 'n3', status: 'completed', namespace: 'a', tags: ['q'] }));
      await store.createRun(run({ id: 'n4', status: 'running', namespace: 'b', tags: ['q'] }));

      expect(await store.countRuns?.({})).toBe(4);
      expect(await store.countRuns?.({ namespace: 'a' })).toBe(3);
      expect(await store.countRuns?.({ namespace: 'a', statuses: ['pending', 'running'] })).toBe(2);
      expect(await store.countRuns?.({ statuses: [] })).toBe(0);
      if (supportsTagFilter) {
        expect(await store.countRuns?.({ tag: 'q', statuses: ['running', 'pending'] })).toBe(2);
      }
    });

    t(
      'engine rejects a start over its concurrency quota and frees the slot once a run settles',
      async () => {
        if (!supportsTagFilter) return;
        const engine = new WorkflowEngine({ store });
        engine.register('q-wait', '1', async (ctx) => ctx.waitForSignal('never'));
        const quota = {
          key: 'tenant:a',
          limit: 1,
          countStatuses: ['pending' as const, 'running' as const, 'suspended' as const],
        };

        await engine.start('q-wait', {}, 'q1', { concurrency: quota });
        expect((await engine.waitForRun('q1', { timeoutMs: 20_000 })).status).toBe('suspended');
        await expect(engine.start('q-wait', {}, 'q2', { concurrency: quota })).rejects.toThrow(
          /concurrency limit/,
        );
        expect(await store.getRun('q2')).toBeNull(); // nothing was created
        // A different key is its own bucket.
        await engine.start('q-wait', {}, 'q3', { concurrency: { ...quota, key: 'tenant:b' } });

        expect((await engine.waitForRun('q1', { timeoutMs: 20_000 })).status).toBe('suspended');
        // Settling the run (here: cancelling it) frees its slot for the next start.
        await engine.cancel('q1');
        expect((await store.getRun('q1'))?.status).toBe('cancelled');
        await engine.start('q-wait', {}, 'q4', { concurrency: quota });
        expect(await store.getRun('q4')).not.toBeNull();
        // Let every started run park (and its execution settle) before the store is torn down.
        for (const id of ['q3', 'q4']) await engine.waitForRun(id, { timeoutMs: 20_000 });
        await engine.drain();
      },
    );

    // ---- persisted schedules ----------------------------------------------------------------

    const schedule = (over: Partial<ScheduleRecord> = {}): ScheduleRecord => ({
      id: 's1',
      namespace: 'default',
      workflow: 'digest',
      paused: false,
      nextFireAt: NOW + 60_000,
      tags: ['tenant:a'],
      spec: { v: 1, cron: '0 9 * * *', input: { userId: 'u1', deep: [1, { x: true }] } },
      state: { window: NOW + 60_000 },
      createdAt: at,
      updatedAt: at,
      ...over,
    });

    t('saves, reads back, replaces and deletes a schedule', async () => {
      expect(typeof store.saveSchedule).toBe('function');
      await store.saveSchedule?.(schedule());
      const loaded = await store.getSchedule?.('s1');
      expect(loaded).toMatchObject({
        id: 's1',
        namespace: 'default',
        workflow: 'digest',
        paused: false,
        nextFireAt: NOW + 60_000,
        tags: ['tenant:a'],
        spec: { v: 1, cron: '0 9 * * *', input: { userId: 'u1', deep: [1, { x: true }] } },
        state: { window: NOW + 60_000 },
      });
      expect(loaded?.createdAt.getTime()).toBe(at.getTime());

      // saveSchedule is an upsert: a second save replaces the row.
      await store.saveSchedule?.(
        schedule({ workflow: 'digest2', nextFireAt: null, tags: undefined }),
      );
      const replaced = await store.getSchedule?.('s1');
      expect(replaced?.workflow).toBe('digest2');
      expect(replaced?.nextFireAt).toBeNull();
      expect(replaced?.tags ?? []).toEqual([]);

      expect(await store.getSchedule?.('nope')).toBeNull();
      expect(await store.deleteSchedule?.('s1')).toBe(true);
      expect(await store.deleteSchedule?.('s1')).toBe(false);
      expect(await store.getSchedule?.('s1')).toBeNull();
    });

    t('round-trips a schedule tenant and filters listSchedules by it', async () => {
      if (!store.saveSchedule || !store.listSchedules) return;
      await store.saveSchedule(
        schedule({ id: 's1', tenantId: 'acme', tenantKind: 'organization' }),
      );
      await store.saveSchedule(schedule({ id: 's2' }));
      const s1 = await store.getSchedule?.('s1');
      expect(s1?.tenantId).toBe('acme');
      expect(s1?.tenantKind).toBe('organization');
      expect((await store.getSchedule?.('s2'))?.tenantId ?? undefined).toBeUndefined();
      const ids = async (q: Parameters<NonNullable<typeof store.listSchedules>>[0]) =>
        ((await store.listSchedules?.(q)) ?? []).map((r) => r.id).sort();
      expect(await ids({ tenantId: 'acme' })).toEqual(['s1']);
      expect(await ids({ tenantIds: [null] })).toEqual(['s2']);
      expect(await ids({ tenantIds: ['acme', null] })).toEqual(['s1', 's2']);
      expect(await ids({ tenantIds: [] })).toEqual([]);
      // ANDed with the due scan (which has its own clauses).
      expect(await ids({ tenantId: 'acme', dueBy: NOW + 120_000 })).toEqual(['s1']);
      expect(await store.updateSchedule?.('s2', { tenantId: 'globex' })).toBe(true);
      expect(await ids({ tenantId: 'globex' })).toEqual(['s2']);
    });

    t('updateSchedule patches, and compare-and-sets on nextFireAt', async () => {
      await store.saveSchedule?.(schedule());
      expect(await store.updateSchedule?.('s1', { paused: true })).toBe(true);
      expect((await store.getSchedule?.('s1'))?.paused).toBe(true);

      // CAS: only the caller that saw the current nextFireAt wins.
      const next = { nextFireAt: NOW + 120_000, state: { window: NOW + 120_000, fires: 1 } };
      expect(await store.updateSchedule?.('s1', next, NOW + 60_000)).toBe(true);
      expect(await store.updateSchedule?.('s1', next, NOW + 60_000)).toBe(false);
      const after = await store.getSchedule?.('s1');
      expect(after?.nextFireAt).toBe(NOW + 120_000);
      expect(after?.state).toEqual({ window: NOW + 120_000, fires: 1 });

      // CAS against NULL.
      await store.updateSchedule?.('s1', { nextFireAt: null });
      expect(await store.updateSchedule?.('s1', { nextFireAt: NOW }, NOW + 1)).toBe(false);
      expect(await store.updateSchedule?.('s1', { nextFireAt: NOW }, null)).toBe(true);
      expect(await store.updateSchedule?.('ghost', { paused: true })).toBe(false);
    });

    t('lists schedules by namespace/workflow/tag/paused and answers "due by"', async () => {
      await store.saveSchedule?.(schedule({ id: 'a', nextFireAt: NOW - 10 }));
      await store.saveSchedule?.(schedule({ id: 'b', nextFireAt: NOW - 20, namespace: 'x' }));
      await store.saveSchedule?.(schedule({ id: 'c', nextFireAt: NOW - 30, paused: true }));
      await store.saveSchedule?.(schedule({ id: 'd', nextFireAt: NOW + 10, workflow: 'other' }));
      await store.saveSchedule?.(schedule({ id: 'e', nextFireAt: null, tags: ['tenant:b'] }));
      const ids = async (q: ScheduleQuery) =>
        ((await store.listSchedules?.(q)) ?? []).map((r) => r.id);

      // Soonest-due first; never-firing last.
      expect(await ids({})).toEqual(['c', 'b', 'a', 'd', 'e']);
      expect(await ids({ dueBy: NOW })).toEqual(['b', 'a']);
      expect(await ids({ dueBy: NOW, namespace: 'default' })).toEqual(['a']);
      expect(await ids({ dueBy: NOW, limit: 1 })).toEqual(['b']);
      expect(await ids({ workflow: 'other' })).toEqual(['d']);
      expect(await ids({ paused: true })).toEqual(['c']);
      if (supportsTagFilter) expect(await ids({ tag: 'tenant:b' })).toEqual(['e']);
      expect(await ids({ limit: 2, offset: 1 })).toEqual(['b', 'a']);
    });

    t('orders listRuns newest-first and paginates with limit/offset', async () => {
      await store.createRun(run({ id: 'old', createdAt: new Date('2026-06-11T00:00:00.000Z') }));
      await store.createRun(run({ id: 'mid', createdAt: new Date('2026-06-11T00:00:01.000Z') }));
      await store.createRun(run({ id: 'new', createdAt: new Date('2026-06-11T00:00:02.000Z') }));

      expect((await store.listRuns({})).map((r) => r.id)).toEqual(['new', 'mid', 'old']);
      expect((await store.listRuns({ limit: 2 })).map((r) => r.id)).toEqual(['new', 'mid']);
      expect((await store.listRuns({ limit: 2, offset: 1 })).map((r) => r.id)).toEqual([
        'mid',
        'old',
      ]);
    });

    // MySQL's filesort carries every selected column, JSON included, in a 256KB buffer by default:
    // one run whose payload outgrows it fails the whole page with "Out of sort memory".
    t('pages listRuns around a run whose payload is larger than the sort buffer', async () => {
      const largeMessage = 'x'.repeat(400_000);
      await store.createRun(run({ id: 'old', createdAt: new Date('2026-06-11T00:00:00.000Z') }));
      await store.createRun(
        run({
          id: 'large',
          status: 'failed',
          tags: ['etl'],
          error: { message: largeMessage },
          createdAt: new Date('2026-06-11T00:00:01.000Z'),
        }),
      );
      await store.createRun(
        run({ id: 'new', tags: ['etl'], createdAt: new Date('2026-06-11T00:00:02.000Z') }),
      );

      const page = await store.listRuns({ limit: 2 });
      expect(page.map((r) => r.id)).toEqual(['new', 'large']);
      expect(page[1]?.error?.message).toBe(largeMessage);
      expect((await store.listRuns({ limit: 2, offset: 1 })).map((r) => r.id)).toEqual([
        'large',
        'old',
      ]);
      if (supportsTagFilter) {
        expect((await store.listRuns({ tag: 'etl', limit: 2 })).map((r) => r.id)).toEqual([
          'new',
          'large',
        ]);
      }
    });

    // ---- search-attribute pushdown (range + equality + the missing-key contract) ------------

    t('round-trips searchAttributes and answers equality + range attribute queries', async () => {
      await store.createRun(run({ id: 'a', searchAttributes: { amount: 30, tier: 'free' } }));
      await store.createRun(run({ id: 'b', searchAttributes: { amount: 200, tier: 'pro' } }));
      await store.createRun(run({ id: 'c', searchAttributes: { amount: 500, tier: 'pro' } }));

      expect((await store.getRun('b'))?.searchAttributes).toEqual({ amount: 200, tier: 'pro' });

      // Range (numeric).
      expect(
        (await store.listRuns({ attributes: [{ key: 'amount', op: 'gte', value: 200 }] }))
          .map((r) => r.id)
          .sort(),
      ).toEqual(['b', 'c']);
      // Two ANDed predicates (string eq + numeric range).
      expect(
        (
          await store.listRuns({
            attributes: [
              { key: 'tier', op: 'eq', value: 'pro' },
              { key: 'amount', op: 'lt', value: 300 },
            ],
          })
        ).map((r) => r.id),
      ).toEqual(['b']);
      // `ne` excludes the matching value AND absent keys (missing-key-never-matches contract).
      expect(
        (await store.listRuns({ attributes: [{ key: 'tier', op: 'ne', value: 'free' }] }))
          .map((r) => r.id)
          .sort(),
      ).toEqual(['b', 'c']);
    });

    t('matches a boolean search attribute by eq/ne', async () => {
      await store.createRun(run({ id: 'a', searchAttributes: { vip: true } }));
      await store.createRun(run({ id: 'b', searchAttributes: { vip: false } }));
      await store.createRun(run({ id: 'c', searchAttributes: { other: 1 } })); // no `vip`

      expect(
        (await store.listRuns({ attributes: [{ key: 'vip', op: 'eq', value: true }] })).map(
          (r) => r.id,
        ),
      ).toEqual(['a']);
      // ne=true matches the explicit false but NOT the run missing `vip` (missing-key contract).
      expect(
        (await store.listRuns({ attributes: [{ key: 'vip', op: 'ne', value: true }] })).map(
          (r) => r.id,
        ),
      ).toEqual(['b']);
    });

    t('a predicate on an absent key matches nothing (every op)', async () => {
      await store.createRun(run({ id: 'a', searchAttributes: { amount: 100 } }));
      for (const op of ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const) {
        expect(
          await store.listRuns({ attributes: [{ key: 'missing', op, value: 1 }] }),
        ).toHaveLength(0);
      }
    });

    t(
      're-indexes the search-attribute side-table on update (old values stop matching)',
      async () => {
        await store.createRun(run({ id: 'a', searchAttributes: { tier: 'free', amount: 10 } }));
        expect(
          (await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'free' }] })).map(
            (r) => r.id,
          ),
        ).toEqual(['a']);

        await store.updateRun('a', { searchAttributes: { tier: 'pro' } });
        expect(
          (await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'pro' }] })).map(
            (r) => r.id,
          ),
        ).toEqual(['a']);
        // Old key/value pairs are gone.
        expect(
          await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'free' }] }),
        ).toHaveLength(0);
        expect(
          await store.listRuns({ attributes: [{ key: 'amount', op: 'eq', value: 10 }] }),
        ).toHaveLength(0);
      },
    );

    t('combines an attribute predicate with a coarse status filter and paginates', async () => {
      await store.createRun(run({ id: 'a', status: 'running', searchAttributes: { amount: 300 } }));
      await store.createRun(
        run({ id: 'b', status: 'completed', searchAttributes: { amount: 400 } }),
      );
      await store.createRun(run({ id: 'c', status: 'running', searchAttributes: { amount: 50 } }));

      const res = await store.listRuns({
        status: 'running',
        attributes: [{ key: 'amount', op: 'gte', value: 100 }],
        limit: 10,
      });
      expect(res.map((r) => r.id)).toEqual(['a']);
    });

    // ---- signal waiters & buffered signals --------------------------------------------------

    t('stores, lists by prefix, and atomically takes a signal waiter', async () => {
      await store.putSignalWaiter({ token: 'approve-1', runId: 'r1', seq: 3 });
      await store.putSignalWaiter({ token: 'approve-2', runId: 'r2', seq: 4 });
      await store.putSignalWaiter({ token: 'other-1', runId: 'r3', seq: 5 });

      expect((await store.listSignalWaiters('approve-')).map((w) => w.token).sort()).toEqual([
        'approve-1',
        'approve-2',
      ]);
      expect((await store.takeSignalWaiter('approve-1'))?.seq).toBe(3);
      // Taken exactly once.
      expect(await store.takeSignalWaiter('approve-1')).toBeNull();
    });

    t(
      'round-trips a signal waiter parallelGroup (child-fan tag) through put → take → list',
      async () => {
        // A remote `gather_children` fan threads its group onto each child waiter so the resolving
        // `signal:child:` checkpoint carries it; the store must persist it on the waiter row.
        await store.putSignalWaiter({
          token: 'child:r.child.0',
          runId: 'r',
          seq: 0,
          parallelGroup: 'gather:0',
        });
        // A lone (non-fan) child await carries no group.
        await store.putSignalWaiter({ token: 'child:r.child.9', runId: 'r', seq: 9 });

        const listed = await store.listSignalWaiters('child:');
        expect(listed.find((w) => w.token === 'child:r.child.0')?.parallelGroup).toBe('gather:0');
        expect(listed.find((w) => w.token === 'child:r.child.9')?.parallelGroup).toBeUndefined();

        expect((await store.takeSignalWaiter('child:r.child.0'))?.parallelGroup).toBe('gather:0');
        expect((await store.takeSignalWaiter('child:r.child.9'))?.parallelGroup).toBeUndefined();
      },
    );

    t('registerChildWaits writes every waiter and placeholder, and upserts on repeat', async () => {
      expect(store.registerChildWaits).toBeTypeOf('function');
      await store.createRun(run({ id: 'p' }));
      const entry = (i: number, status: StepCheckpoint['status']) => ({
        waiter: { token: `child:p.all.0.${i}`, runId: 'p', seq: i, parallelGroup: 'all:0' },
        checkpoint: checkpoint({
          runId: 'p',
          seq: i,
          stepId: `p:${i}`,
          name: `signal:child:p.all.0.${i}`,
          kind: 'signal',
          status,
          parallelGroup: 'all:0',
        }),
      });
      // Wider than one statement on stores that split the batch.
      const entries = Array.from({ length: 250 }, (_, i) => entry(i, 'running'));
      await store.registerChildWaits?.(entries);

      const waiters = await store.listSignalWaiters('child:p.all.0.');
      expect(waiters).toHaveLength(250);
      expect(waiters.find((w) => w.token === 'child:p.all.0.7')).toEqual(entries[7]?.waiter);
      const cps = await store.listCheckpoints('p');
      expect(cps).toHaveLength(250);
      expect(cps[7]).toMatchObject({ name: 'signal:child:p.all.0.7', status: 'running' });
      expect(cps[7]?.parallelGroup).toBe('all:0');

      await store.registerChildWaits?.([entry(7, 'completed')]);
      expect((await store.getCheckpoint('p', 7))?.status).toBe('completed');
      expect(await store.listCheckpoints('p')).toHaveLength(250);
      await expect(store.registerChildWaits?.([])).resolves.toBeUndefined();
    });

    t('compactCheckpoints replaces a seq range with one checkpoint, atomically', async () => {
      expect(store.compactCheckpoints).toBeTypeOf('function');
      await store.createRun(run({ id: 'r' }));
      await store.createRun(run({ id: 'other' }));
      for (let seq = 0; seq < 10; seq += 1) {
        await store.saveCheckpoint(checkpoint({ runId: 'r', seq, stepId: `r:${seq}` }));
      }
      await store.saveCheckpoint(checkpoint({ runId: 'other', seq: 3, stepId: 'other:3' }));
      const into = checkpoint({
        runId: 'r',
        seq: 2,
        stepId: 'r:2',
        name: 'fan:r.all.2.',
        kind: 'signal',
        output: { from: 0, values: [{ n: 1 }, 'two', null] },
        parallelGroup: 'all:2',
      });

      await store.compactCheckpoints?.('r', 2, 7, into);

      const left = await store.listCheckpoints('r');
      expect(left.map((cp) => cp.seq)).toEqual([0, 1, 2, 8, 9]);
      expect(left[2]).toMatchObject({ name: 'fan:r.all.2.', parallelGroup: 'all:2' });
      expect(left[2]?.output).toEqual({ from: 0, values: [{ n: 1 }, 'two', null] });
      expect(await store.listCheckpoints('other')).toHaveLength(1);
    });

    t('getRuns returns the existing runs among the given ids', async () => {
      expect(store.getRuns).toBeTypeOf('function');
      await store.createRun(run({ id: 'p.all.0.0', status: 'completed', output: { n: 1 } }));
      await store.createRun(run({ id: 'p.all.0.1', status: 'suspended' }));
      await store.createRun(run({ id: 'other' }));

      const got =
        (await store.getRuns?.(['p.all.0.0', 'p.all.0.1', 'p.all.0.2', 'p.all.0.0'])) ?? [];
      expect(got.map((r) => r.id).sort()).toEqual(['p.all.0.0', 'p.all.0.1']);
      const done = got.find((r) => r.id === 'p.all.0.0');
      expect(done?.status).toBe('completed');
      expect(done?.output).toEqual({ n: 1 });
      expect(await store.getRuns?.([])).toEqual([]);
      expect(await store.getRuns?.(['missing'])).toEqual([]);
    });

    t("listSignalWaitersByRun returns only the given runs' waiters", async () => {
      expect(store.listSignalWaitersByRun).toBeTypeOf('function');
      await store.putSignalWaiter({
        token: 'child:a.all.0.0',
        runId: 'a',
        seq: 0,
        parallelGroup: 'all:0',
      });
      await store.putSignalWaiter({ token: 'approve-a', runId: 'a', seq: 1 });
      await store.putSignalWaiter({ token: 'approve-b', runId: 'b', seq: 0 });
      await store.putSignalWaiter({ token: 'approve-c', runId: 'c', seq: 0 });

      const tokens = async (ids: string[]) =>
        ((await store.listSignalWaitersByRun?.(ids)) ?? []).map((w) => w.token).sort();
      expect(await tokens(['a', 'b'])).toEqual(['approve-a', 'approve-b', 'child:a.all.0.0']);
      expect(await tokens(['missing'])).toEqual([]);
      expect(await tokens([])).toEqual([]);
      expect((await store.listSignalWaitersByRun?.(['a']))?.find((w) => w.seq === 0)).toEqual({
        token: 'child:a.all.0.0',
        runId: 'a',
        seq: 0,
        parallelGroup: 'all:0',
      });
    });

    t('hasSignalWaiter answers by run and exact token prefix', async () => {
      expect(store.hasSignalWaiter).toBeTypeOf('function');
      const has = (runId: string, prefix: string) => store.hasSignalWaiter?.(runId, prefix);
      await store.putSignalWaiter({
        token: 'child:p_1.all.3.0',
        runId: 'p_1',
        seq: 3,
        parallelGroup: 'all:3',
      });
      // A grandchild's waiter shares the token prefix but belongs to another run.
      await store.putSignalWaiter({
        token: 'child:p_1.all.4.0.all.0.0',
        runId: 'p_1.all.4.0',
        seq: 0,
      });
      // Matches `child:p_1.all.3.%` as a LIKE pattern (`_` is a wildcard there) but not as a prefix.
      await store.putSignalWaiter({ token: 'child:pX1.all.3.0', runId: 'p_1', seq: 9 });

      expect(await has('p_1', 'child:p_1.all.3.')).toBe(true);
      expect(await has('p_1', 'child:p_1.all.4.')).toBe(false);
      expect(await has('other', 'child:p_1.all.3.')).toBe(false);
      // `_` and `%` are literal, not wildcards, and the match is case-sensitive.
      expect(await has('p_1', 'child:p%.all.3.')).toBe(false);
      expect(await has('p_1', 'CHILD:p_1.all.3.')).toBe(false);

      await store.takeSignalWaiter('child:p_1.all.3.0');
      expect(await has('p_1', 'child:p_1.all.3.')).toBe(false);
    });

    t(
      "removeSignalWaiter deletes only the exact (token, runId, seq) row, never a different run's",
      async () => {
        // A stale identity for a token that's since been superseded (`token` is the store's primary
        // key — a later `putSignalWaiter` for the same token replaces the row) must be a no-op: it
        // must NOT steal the new owner's row out from under it.
        await store.putSignalWaiter({ token: 'approve-1', runId: 'r1', seq: 3 });
        await store.putSignalWaiter({ token: 'approve-1', runId: 'r2', seq: 7 });
        await store.removeSignalWaiter({ token: 'approve-1', runId: 'r1', seq: 3 });
        expect((await store.listSignalWaiters('approve-')).map((w) => w.runId)).toEqual(['r2']);

        // A mismatched runId/seq against the CURRENT row is also a no-op.
        await store.removeSignalWaiter({ token: 'approve-1', runId: 'r2', seq: 999 });
        expect((await store.listSignalWaiters('approve-')).map((w) => w.runId)).toEqual(['r2']);

        // The exact match deletes it.
        await store.removeSignalWaiter({ token: 'approve-1', runId: 'r2', seq: 7 });
        expect(await store.listSignalWaiters('approve-')).toEqual([]);

        // Removing an absent row entirely is a no-op, not an error.
        await store.removeSignalWaiter({ token: 'never-registered', runId: 'r1', seq: 0 });
      },
    );

    t('lists buffered signals by token prefix in insertion order, a page at a time', async () => {
      expect(store.listBufferedSignals).toBeTypeOf('function');
      const list = (prefix: string, after: string | undefined, limit: number) =>
        store.listBufferedSignals?.(prefix, after, limit) ?? Promise.resolve([]);
      await store.bufferSignal('child:a', { ok: true, value: { n: 1 } });
      await store.bufferSignal('order:1', { paid: true });
      await store.bufferSignal('child:b', { ok: false, error: 'x' });
      await store.bufferSignal('child:a', { ok: true, value: { n: 2 } });
      // `_` and `%` in a prefix are literal, not LIKE wildcards.
      await store.bufferSignal('wake_x:1', null);
      await store.bufferSignal('wakeyx:1', null);

      const all = await list('child:', undefined, 10);
      expect(all.map((r) => [r.token, r.payload])).toEqual([
        ['child:a', { ok: true, value: { n: 1 } }],
        ['child:b', { ok: false, error: 'x' }],
        ['child:a', { ok: true, value: { n: 2 } }],
      ]);
      expect(all.map((r) => typeof r.id)).toEqual(['string', 'string', 'string']);

      const first = await list('child:', undefined, 2);
      expect(first.map((r) => r.id)).toEqual(all.slice(0, 2).map((r) => r.id));
      const rest = await list('child:', first.at(-1)?.id, 2);
      expect(rest.map((r) => r.id)).toEqual([all[2]?.id]);
      expect(await list('child:', all[2]?.id, 2)).toEqual([]);

      expect((await list('wake_x:', undefined, 10)).map((r) => r.token)).toEqual(['wake_x:1']);
    });

    t('deletes buffered signals by id and leaves the rest in FIFO order', async () => {
      expect(store.deleteBufferedSignals).toBeTypeOf('function');
      await store.bufferSignal('child:a', { n: 1 });
      await store.bufferSignal('child:a', { n: 2 });
      await store.bufferSignal('child:a', { n: 3 });
      await store.bufferSignal('child:b', { n: 4 });
      const rows = (await store.listBufferedSignals?.('child:', undefined, 10)) ?? [];
      await store.deleteBufferedSignals?.([
        rows[1]?.id as string,
        rows[3]?.id as string,
        '999999999',
      ]);
      await store.deleteBufferedSignals?.([]);

      expect(await store.takeBufferedSignal('child:a')).toEqual({ payload: { n: 1 } });
      expect(await store.takeBufferedSignal('child:a')).toEqual({ payload: { n: 3 } });
      expect(await store.takeBufferedSignal('child:a')).toBeNull();
      expect(await store.takeBufferedSignal('child:b')).toBeNull();
    });

    t(
      'a sweep of buffered child completions sends a few statements per page, not one per row',
      async () => {
        if (!statements || !store.listBufferedSignals || !store.deleteBufferedSignals) return;
        if (!store.saveCheckpoints) return;
        // A wide fan's parent, still open, that has settled every child whose completion is still
        // buffered: the rows must go, decided without one checkpoint read per row.
        const parent = 'wide';
        await store.createRun(run({ id: parent, status: 'suspended' }));
        const fan = 4_000;
        for (let from = 0; from < fan; from += 500) {
          await store.saveCheckpoints(
            Array.from({ length: 500 }, (_, k) => {
              const i = from + k;
              return checkpoint({
                runId: parent,
                seq: i,
                stepId: `${parent}:${i}`,
                name: `signal:child:${parent}.all.0.${i}`,
                kind: 'signal',
                output: { ok: true, value: { i } },
                parallelGroup: `all:0:n${fan}`,
              });
            }),
          );
        }
        const rows = 500;
        for (let k = 0; k < rows; k++) {
          const i = 2_000 + k;
          await store.bufferSignal(`child:${parent}.all.0.${i}`, { ok: true, value: { i } });
        }
        const engine = new WorkflowEngine({ store });

        await flushStatementLog?.();
        const before = statements();
        const deleted = await engine.sweepBufferedSignals();
        await flushStatementLog?.();
        const sent = statements() - before;

        expect(deleted).toBe(rows);
        expect(await store.listBufferedSignals('child:', undefined, 10)).toEqual([]);
        // The page, the parent's run row, its checkpoints by seq, the delete, the next (empty) page:
        // a few statements each, against one per buffered row.
        expect(sent).toBeLessThanOrEqual(10);
      },
    );

    t('buffers signals and takes them FIFO per token', async () => {
      await store.bufferSignal('sig', { n: 1 });
      await store.bufferSignal('sig', { n: 2 });
      await store.bufferSignal('other', { n: 9 });

      expect(await store.takeBufferedSignal('sig')).toEqual({ payload: { n: 1 } });
      expect(await store.takeBufferedSignal('sig')).toEqual({ payload: { n: 2 } });
      expect(await store.takeBufferedSignal('sig')).toBeNull();
      expect(await store.takeBufferedSignal('other')).toEqual({ payload: { n: 9 } });
    });

    t('takes the oldest buffered signal among several tokens (waitForAny)', async () => {
      const take = store.takeOldestBufferedSignal?.bind(store);
      expect(take).toBeTypeOf('function');
      if (!take) return;
      expect(await take([])).toBeNull();
      expect(await take(['a', 'b'])).toBeNull();
      await store.bufferSignal('b', { n: 1 });
      await store.bufferSignal('a', { n: 2 });
      await store.bufferSignal('c', { n: 3 });
      await store.bufferSignal('b', { n: 4 });
      await store.bufferSignal('a_', { n: 5 });
      expect(await take(['a', 'b'])).toEqual({ token: 'b', payload: { n: 1 } });
      expect(await take(['a', 'b', 'a'])).toEqual({ token: 'a', payload: { n: 2 } });
      expect(await take(['a', 'b'])).toEqual({ token: 'b', payload: { n: 4 } });
      // Exact tokens: `a_` is not `a`, and `c` was never asked for.
      expect(await take(['a', 'b'])).toBeNull();
      expect(await store.takeBufferedSignal('c')).toEqual({ payload: { n: 3 } });
      expect(await store.takeBufferedSignal('a_')).toEqual({ payload: { n: 5 } });
    });

    t('two concurrent takers of one waiter: exactly one gets it', async () => {
      for (let i = 0; i < 20; i += 1) {
        const waiter = { token: `w-${i}`, runId: `r-${i}`, seq: i };
        await store.putSignalWaiter(waiter);
        const taken = await Promise.all([
          store.takeSignalWaiter(waiter.token),
          peerStore.takeSignalWaiter(waiter.token),
          store.takeSignalWaiter(waiter.token),
        ]);
        expect(taken.filter((w) => w !== null)).toEqual([expect.objectContaining(waiter)]);
        expect(await store.takeSignalWaiter(waiter.token)).toBeNull();
      }
    });

    t(
      'two runs starting to wait on one token at once both write, and one waiter stays',
      async () => {
        for (let i = 0; i < 20; i += 1) {
          const token = `same-${i}`;
          await Promise.all([
            store.putSignalWaiter({ token, runId: 'a', seq: 1 }),
            peerStore.putSignalWaiter({ token, runId: 'b', seq: 2 }),
          ]);
          expect(await store.listSignalWaiters(token)).toHaveLength(1);
          await store.takeSignalWaiter(token);
        }
      },
    );

    t('never hands one buffered signal to two concurrent takers of its token', async () => {
      for (let i = 0; i < 6; i += 1) await store.bufferSignal('one', i);
      const taken = await Promise.all(
        Array.from({ length: 10 }, (_, i) => (i % 2 ? store : peerStore).takeBufferedSignal('one')),
      );
      expect(taken.flatMap((t) => (t ? [t.payload as number] : [])).sort()).toEqual([
        0, 1, 2, 3, 4, 5,
      ]);
    });

    t('two instances signalling one token at once lose neither payload', async () => {
      const engines = [store, peerStore].map((own, i) => {
        const engine = new WorkflowEngine({ store: own, instanceId: `signaller-${i}` });
        engine.register('two-signals', '1', async (ctx) => [
          await ctx.waitForSignal<number>(`both:${ctx.runId}`),
          await ctx.waitForSignal<number>(`both:${ctx.runId}`),
        ]);
        return engine;
      });
      const [a, b] = engines as [WorkflowEngine, WorkflowEngine];
      for (let i = 0; i < 5; i += 1) {
        const id = `two-${i}`;
        await a.start('two-signals', {}, id);
        await expect.poll(async () => (await store.getRun(id))?.status).toBe('suspended');
        await Promise.all([a.signal(`both:${id}`, 1), b.signal(`both:${id}`, 2)]);
        await expect
          .poll(async () => (await store.getRun(id))?.status, { timeout: 15_000 })
          .toBe('completed');
        const got = (await store.getRun(id))?.output as number[];
        expect([...got].sort()).toEqual([1, 2]);
      }
    });

    t('never hands one buffered signal to two concurrent takers among tokens', async () => {
      const take = store.takeOldestBufferedSignal?.bind(store);
      const peerTake = peerStore.takeOldestBufferedSignal?.bind(peerStore);
      if (!take || !peerTake) return;
      for (let i = 0; i < 6; i += 1) await store.bufferSignal(i % 2 ? 'x' : 'y', i);
      const taken = await Promise.all(
        Array.from({ length: 10 }, (_, i) => (i % 2 ? take : peerTake)(['x', 'y'])),
      );
      const payloads = taken.flatMap((t) => (t ? [t.payload as number] : []));
      expect(payloads.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    });

    t('records a signal id once per token until it expires (signal dedupe)', async () => {
      const claim = store.claimSignalId?.bind(store);
      expect(claim).toBeTypeOf('function');
      expect(store.releaseSignalId).toBeTypeOf('function');
      expect(store.deleteExpiredSignalIds).toBeTypeOf('function');
      if (!claim) return;
      expect(await claim('paid:o1', 'evt-1', NOW + DAY, NOW)).toBe(true);
      expect(await claim('paid:o1', 'evt-1', NOW + 2 * DAY, NOW + 1000)).toBe(false);
      // Per token: the same id on another token is another signal.
      expect(await claim('paid:o2', 'evt-1', NOW + DAY, NOW)).toBe(true);
      // Expired (expiresAt <= now) counts as absent and is replaced, with the new expiry.
      expect(await claim('paid:o1', 'evt-1', NOW + 3 * DAY, NOW + DAY)).toBe(true);
      expect(await claim('paid:o1', 'evt-1', NOW + 4 * DAY, NOW + 2 * DAY)).toBe(false);
      // Released: claimable again at once.
      await store.releaseSignalId?.('paid:o1', 'evt-1');
      expect(await claim('paid:o1', 'evt-1', NOW + DAY, NOW)).toBe(true);
      await store.releaseSignalId?.('never', 'claimed');
    });

    t('records a signal id for exactly one of several concurrent claims', async () => {
      const claim = store.claimSignalId?.bind(store);
      const peerClaim = peerStore.claimSignalId?.bind(peerStore);
      if (!claim || !peerClaim) return;
      const fresh = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? claim : peerClaim)('t', 'race', NOW + DAY, NOW),
        ),
      );
      expect(fresh.filter(Boolean)).toHaveLength(1);
      // Concurrent takeovers of an expired record: still exactly one.
      const later = NOW + 2 * DAY;
      const again = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? claim : peerClaim)('t', 'race', later + DAY, later),
        ),
      );
      expect(again.filter(Boolean)).toHaveLength(1);
    });

    t('deletes expired signal ids in bounded batches', async () => {
      const claim = store.claimSignalId?.bind(store);
      const sweep = store.deleteExpiredSignalIds?.bind(store);
      if (!claim || !sweep) return;
      for (let i = 0; i < 5; i += 1) await claim('t', `old-${i}`, NOW + i, NOW - DAY);
      await claim('t', 'fresh', NOW + DAY, NOW);
      expect(await sweep(NOW + 4, 3)).toBe(3);
      expect(await sweep(NOW + 4, 3)).toBe(2);
      expect(await sweep(NOW + 4, 3)).toBe(0);
      expect(await claim('t', 'fresh', NOW + DAY, NOW)).toBe(false);
      expect(await claim('t', 'old-0', NOW + DAY, NOW + 5)).toBe(true);
    });

    t('buffers events per name, oldest-first, and lists them without consuming', async () => {
      await store.bufferEvent({
        name: 'order.paid',
        payload: { n: 1 },
        id: 'e1',
        publishedAt: 100,
      });
      await store.bufferEvent({
        name: 'order.paid',
        payload: { n: 2 },
        id: 'e2',
        publishedAt: 200,
      });
      await store.bufferEvent({
        name: 'other.event',
        payload: { n: 9 },
        id: 'e3',
        publishedAt: 50,
      });

      const listed = await store.listBufferedEvents('order.paid', 10);
      expect(listed.map((e) => e.payload)).toEqual([{ n: 1 }, { n: 2 }]); // oldest (publishedAt) first
      expect(listed.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(listed[0]?.publishedAt).toBe(100);
      // listing does not consume — the same rows are still there.
      expect(await store.listBufferedEvents('order.paid', 10)).toHaveLength(2);
      expect(await store.listBufferedEvents('other.event', 10)).toEqual([
        { id: 'e3', payload: { n: 9 }, publishedAt: 50 },
      ]);
    });

    t('listBufferedEvents caps at `limit`', async () => {
      await store.bufferEvent({ name: 'evt', payload: 1, id: 'a', publishedAt: 1 });
      await store.bufferEvent({ name: 'evt', payload: 2, id: 'b', publishedAt: 2 });
      await store.bufferEvent({ name: 'evt', payload: 3, id: 'c', publishedAt: 3 });

      expect(await store.listBufferedEvents('evt', 2)).toHaveLength(2);
    });

    t(
      'removeBufferedEvent atomically deletes by id — true iff a row existed, false on a repeat/absent id',
      async () => {
        await store.bufferEvent({ name: 'evt', payload: { ok: true }, id: 'x1', publishedAt: 1 });

        expect(await store.removeBufferedEvent('x1')).toBe(true);
        expect(await store.listBufferedEvents('evt', 10)).toEqual([]);
        // Already gone — a second attempt (the concurrent-claim arbiter) reports false, not an error.
        expect(await store.removeBufferedEvent('x1')).toBe(false);
        expect(await store.removeBufferedEvent('never-buffered')).toBe(false);
      },
    );

    // ---- transaction (optional) -------------------------------------------------------------

    t('transaction commits the checkpoint atomically and returns the work result', async () => {
      if (!store.transaction) return; // store without transactions (rare); skip
      if (!supportsAsyncTransaction) return; // sync driver (Drizzle + better-sqlite3); skip — see flag doc
      await store.createRun(run());
      const result = await store.transaction(async (tx) => {
        await tx.saveCheckpoint(checkpoint({ seq: 7, name: 'tx-step', output: { paid: true } }));
        return 'ok';
      });
      expect(result).toBe('ok');
      const cp = await store.getCheckpoint('r1', 7);
      expect(cp?.name).toBe('tx-step');
      expect(cp?.output).toEqual({ paid: true });
    });

    // ---- engine end-to-end durability -------------------------------------------------------

    t(
      'runs the engine end-to-end durably, resuming without re-running completed steps',
      async () => {
        const engine = new WorkflowEngine({ store });
        let aRuns = 0;
        let failOnce = true;
        engine.register('wf', '1', async (ctx) => {
          const a = await ctx.localStep('a', async () => {
            aRuns += 1;
            return 10;
          });
          const b = await ctx.localStep('b', async () => {
            if (failOnce) {
              failOnce = false;
              throw new Error('boom');
            }
            return a + 5;
          });
          return b;
        });
        await engine.start('wf', { x: 1 }, 'run1');
        expect((await engine.waitForRun('run1')).status).toBe('failed');
        const resumed = await engine.resume('run1');
        expect(resumed.status).toBe('completed');
        expect(resumed.output).toBe(15);
        // Step `a` checkpointed `completed` the first turn, so replay returns it instead of re-running.
        expect(aRuns).toBe(1);
      },
    );

    t(
      'retries a failed run whose lease is still held, once the holder releases it or it expires',
      async () => {
        const engine = new WorkflowEngine({ store });
        const failing = new Set(['held', 'expiring']);
        engine.register('wf', '1', async (ctx) => {
          const a = await ctx.localStep('a', async () => 10);
          return ctx.localStep('b', async () => {
            if (failing.delete(ctx.runId)) throw new Error('boom');
            return a + 5;
          });
        });
        for (const id of ['held', 'expiring']) {
          await engine.start('wf', {}, id);
          expect((await engine.waitForRun(id)).status).toBe('failed');
        }

        // The failing turn's release has not landed yet: another owner still holds the lease, and
        // releases it while the retry waits.
        expect(await store.tryLockRun('held', 'holder', Date.now() + 60_000, Date.now())).toBe(
          true,
        );
        const held = engine.resume('held');
        setTimeout(() => void store.releaseRunLock('held', 'holder'), 150);
        expect(await held).toMatchObject({ status: 'completed', output: 15 });

        // A holder that went down: its lease expires and the retry takes it over (fenced).
        expect(await store.tryLockRun('expiring', 'gone', Date.now() + 200, Date.now())).toBe(true);
        expect(await engine.resume('expiring')).toMatchObject({ status: 'completed', output: 15 });
        expect((await store.getRun('expiring'))?.status).toBe('completed');
        await engine.drain();
      },
    );

    t('starts the version the caller pinned, and refuses one that is not registered', async () => {
      const engine = new WorkflowEngine({ store });
      const ran: string[] = [];
      engine.register('vwf', '1', async () => {
        ran.push('v1');
        return 'v1-output';
      });
      engine.register('vwf', '2', async () => {
        ran.push('v2');
        return 'v2-output';
      });

      await engine.start('vwf', {}, 'pinned-run', { version: '1' });
      const pinned = await engine.waitForRun('pinned-run', { timeoutMs: 20_000 });

      // The OLDER body ran and the store recorded the older version — so this run's every future
      // resume replays v1 too. Asserted against a real store because the version is what the row
      // must carry, not just what the in-process registry believed at start.
      expect(pinned.output).toBe('v1-output');
      expect(ran).toEqual(['v1']);
      expect((await store.getRun('pinned-run'))?.workflowVersion).toBe('1');

      // Unpinned is unchanged: newest wins.
      await engine.start('vwf', {}, 'newest-run');
      expect((await engine.waitForRun('newest-run', { timeoutMs: 20_000 })).output).toBe(
        'v2-output',
      );

      // An unregistered version fails BEFORE a row exists — never a silent fall back to v2.
      await expect(engine.start('vwf', {}, 'ghost-run', { version: '9' })).rejects.toThrow(
        /vwf@9 is not registered/,
      );
      expect(await store.getRun('ghost-run')).toBeNull();
    });

    t(
      'times out every unfinished run of its workflow and namespace, except one compensating',
      async () => {
        // `sweepTimeouts` selects its candidates with ONE `listRuns({ workflow, statuses, namespace })`,
        // so this is the store answering that combined filter, not just the engine deciding.
        const engine = new WorkflowEngine({ store, namespace: 'alpha' });
        engine.register('t-capped', '1', async () => undefined, { executionTimeout: '1h' });
        const old = { workflow: 't-capped', namespace: 'alpha', createdAt: new Date(1000) };
        await store.createRun(run({ ...old, id: 'tc-pending', status: 'pending' }));
        await store.createRun(run({ ...old, id: 'tc-running', status: 'running' }));
        await store.createRun(run({ ...old, id: 'tc-suspended', status: 'suspended' }));
        await store.createRun(run({ ...old, id: 'tc-blocked', status: 'blocked' }));
        await store.createRun(run({ ...old, id: 'tc-cancelling', status: 'cancelling' }));
        await store.createRun(run({ ...old, id: 'tc-done', status: 'completed' }));
        await store.createRun(
          run({ ...old, id: 'tc-other-tenant', status: 'pending', namespace: 'beta' }),
        );
        await store.createRun(
          run({ ...old, id: 'tc-other-workflow', status: 'pending', workflow: 't-uncapped' }),
        );

        await engine.sweepTimeouts(1000 + 3_700_000);

        for (const id of ['tc-pending', 'tc-running', 'tc-suspended', 'tc-blocked']) {
          const swept = await store.getRun(id);
          expect(swept?.status, id).toBe('cancelled');
          expect(swept?.error?.code, id).toBe('execution_timeout');
        }
        expect((await store.getRun('tc-cancelling'))?.status).toBe('cancelling');
        expect((await store.getRun('tc-done'))?.status).toBe('completed');
        expect((await store.getRun('tc-other-tenant'))?.status).toBe('pending');
        expect((await store.getRun('tc-other-workflow'))?.status).toBe('pending');
      },
    );

    t('cancels a timed-out run’s live child subtree, not just the run itself', async () => {
      const engine = new WorkflowEngine({ store });
      // Only the parent is timed: a child reaching a terminal state can only be the cascade.
      engine.register('t-grandchild', '1', async (ctx) => ctx.waitForSignal('never'));
      engine.register('t-child', '1', async (ctx) => {
        await ctx.startChild('t-grandchild', {}, 'tgc');
        return ctx.waitForSignal('never');
      });
      engine.register(
        't-parent',
        '1',
        async (ctx) => {
          await ctx.startChild('t-child', {}, 'tc');
          return ctx.waitForSignal('never');
        },
        { executionTimeout: '1h' },
      );

      await engine.start('t-parent', {}, 'tp');
      for (const id of ['tp', 'tc', 'tgc']) {
        expect((await engine.waitForRun(id, { timeoutMs: 20_000 })).status).toBe('suspended');
      }

      await engine.sweepTimeouts(Date.now() + 3_700_000);

      const parent = await store.getRun('tp');
      expect(parent?.status).toBe('cancelled');
      expect(parent?.error?.code).toBe('execution_timeout');
      // Both levels — the cascade is the same recursive walk an explicit `cancel` uses.
      expect((await store.getRun('tc'))?.status).toBe('cancelled');
      expect((await store.getRun('tgc'))?.status).toBe('cancelled');
    });
  });
}
