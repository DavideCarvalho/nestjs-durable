import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  checkpointStatsOf,
  type StepCheckpoint,
  WorkflowEngine,
  type WorkflowRun,
} from '@dudousxd/nestjs-durable-core';
import { runStateStoreContract } from '@dudousxd/nestjs-durable-testing';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { vi } from 'vitest';
import { PrismaStateStore } from './prisma-state-store';

// Each case drives a file-backed SQLite database through one Prisma connection: real disk I/O whose
// latency follows the machine's load, so the 5s default is too tight for the wide-batch cases.
vi.setConfig({ testTimeout: 30_000 });

// The SHARED cross-store behavioral contract, run here against real Prisma + SQLite. Reuses one
// generated client + pushed DB (slow to spin up) and truncates between cases. NOTE on the DB matrix:
// the Prisma client is generated for ONE provider at a time (the committed client targets sqlite), so
// there is no `prisma-state-store.db.spec.ts` — running against a Postgres/MySQL container would need
// a `prisma generate` with a different provider + a fresh `db push` at test time. See the
// `// PRISMA DB MATRIX` note below for why that's flagged rather than wired in.
// ONE shared client + pushed DB for the whole file. SQLite tolerates a single writer connection; a
// second PrismaClient against the same file would lock (P1008), so the contract and the per-store
// tests below both use this one.
let sharedPrisma: any;
let prismaStatements = 0;
const prismaLog: string[] = [];
let prismaReady: Promise<boolean> | undefined;

async function prismaContractSetup(): Promise<boolean> {
  if (!prismaReady) {
    prismaReady = (async () => {
      try {
        execSync('npx prisma db push --schema prisma/test.prisma', {
          cwd: resolve(__dirname, '..'),
          stdio: 'ignore',
        });
        const { PrismaClient } = await import('../generated/client/index.js');
        const adapter = new PrismaBetterSqlite3({
          url: `file:${resolve(__dirname, '..', 'prisma/test.db')}`,
        });
        // Query logging lets the per-store pushdown test below capture the executed SQL.
        sharedPrisma = new PrismaClient({ adapter, log: [{ emit: 'event', level: 'query' }] });
        sharedPrisma.$on('query', (e: { query: string; params: string }) => {
          prismaStatements += 1;
          prismaLog.push(`${e.query} ${e.params}`);
        });
        await sharedPrisma.$connect();
        // SQLite reliability: under the engine's end-to-end write bursts (createRun → saveCheckpoint
        // → updateRun → resume), the default rollback-journal mode does an fsync-heavy journal
        // create/delete per write and takes a coarse file lock, so a query occasionally exceeds
        // Prisma's socket timeout (flaky P1008 / 5s test-timeout / P2025-on-race). WAL makes writes
        // fast and non-blocking for readers; busy_timeout makes a briefly-locked write wait-and-retry
        // instead of erroring. Both are idempotent and DB/connection-scoped.
        await sharedPrisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
        await sharedPrisma.$queryRawUnsafe('PRAGMA busy_timeout = 4000;');
        return true;
      } catch {
        return false;
      }
    })();
  }
  return prismaReady;
}

async function truncatePrisma(): Promise<void> {
  await sharedPrisma.durableStepCheckpoint.deleteMany();
  await sharedPrisma.durableSignalWaiter.deleteMany();
  await sharedPrisma.durableBufferedSignal.deleteMany();
  await sharedPrisma.durableBufferedEvent.deleteMany();
  await sharedPrisma.durableSignalId.deleteMany();
  await sharedPrisma.durableSchedule.deleteMany();
  await sharedPrisma.durableRunAttribute.deleteMany(); // before runs (FK)
  await sharedPrisma.durableWorkflowRun.deleteMany();
}

runStateStoreContract('Prisma (SQLite)', async () => {
  const ok = await prismaContractSetup();
  if (!ok) throw new Error('Prisma client/DB not available (run prisma:generate)');
  await truncatePrisma();
  return {
    store: new PrismaStateStore(sharedPrisma),
    // `listRuns({ tag })` uses Prisma's `array_contains`, which Prisma supports on its real targets
    // (Postgres/MySQL) but NOT on SQLite, the adapter's test DB only. Skipped here; asserted elsewhere.
    supportsTagFilter: false,
    statements: () => prismaStatements,
    statementLog: () => prismaLog,
    implicitTransactions: true,
    cleanup: async () => undefined,
  };
});

// Integration test against real Prisma + SQLite. Skips cleanly if the client hasn't been
// generated (run `pnpm --filter @dudousxd/nestjs-durable-store-prisma prisma:generate`).
// The client is generated at test time, so it's untyped here.
let prisma: any;
let store: PrismaStateStore;
let available = false;

beforeAll(async () => {
  available = await prismaContractSetup(); // reuse the single shared client (avoids SQLite P1008 locks)
  if (available) {
    prisma = sharedPrisma;
    store = new PrismaStateStore(prisma);
  }
}, 60_000);

afterAll(async () => {
  await sharedPrisma?.$disconnect?.();
});

beforeEach(async () => {
  if (!available) return;
  await truncatePrisma();
});

const at = new Date('2026-06-11T00:00:00.000Z');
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
  startedAt: at,
  finishedAt: at,
  ...over,
});

describe('PrismaStateStore', () => {
  it('reads JSON scalars back through the SQLite raw statements', async (ctx) => {
    // Prisma's raw path cannot return a JSON column holding a scalar; the SQLite statements read
    // those columns as text and parse them.
    if (!available) ctx.skip();
    await store.createRun(run({ input: 5, tags: ['t'] }));
    expect((await store.getRun('r1'))?.input).toBe(5);
    const leased = await store.tryLockRunAndGetWithEvents?.('r1', 'a', 2_000, 1_000, 'none', 5);
    expect(leased?.run.input).toBe(5);
    expect(leased?.run.tags).toEqual(['t']);
    await store.saveCheckpoint(
      checkpoint({ kind: 'remote', status: 'pending', input: 'x', output: undefined }),
    );
    const [settled] = (await store.settleResultsIfPending?.([
      { runId: 'r1', seq: 0, status: 'completed', output: 2, finishedAt: new Date() },
    ])) ?? [null];
    expect(settled?.output).toBe(2);
    expect((await store.listCheckpointsForReplay?.('r1'))?.[0]?.output).toBe(2);
    expect((await store.getCheckpoint('r1', 0))?.output).toBe(2);
  });

  it('persists a run with JSON input and reads it back', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run());
    const loaded = await store.getRun('r1');
    expect(loaded?.workflow).toBe('checkout');
    expect(loaded?.input).toEqual({ orderId: 'o1' });
  });

  it('upserts checkpoints and reads them by (runId, seq)', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run());
    await store.saveCheckpoint(checkpoint());
    await store.saveCheckpoint(
      checkpoint({ seq: 1, name: 'charge', output: { chargeId: 'ch_1' } }),
    );
    expect((await store.getCheckpoint('r1', 0))?.output).toEqual({ ok: true });
    expect((await store.getCheckpoint('r1', 1))?.name).toBe('charge');
    expect(await store.listCheckpoints('r1')).toHaveLength(2);
  });

  it('lists incomplete runs and due timers', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'running1', status: 'running' }));
    await store.createRun(run({ id: 'suspended1', status: 'suspended', wakeAt: 5_000 }));
    await store.createRun(run({ id: 'done1', status: 'completed' }));
    expect((await store.listIncompleteRuns()).map((r) => r.id)).toEqual(['running1']);
    expect((await store.listDueTimers(10_000)).map((r) => r.id)).toEqual(['suspended1']);
    expect(await store.listDueTimers(1_000)).toHaveLength(0);
  });

  it('tryLockRun is atomic and respects lease expiry', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'r1' }));
    expect(await store.tryLockRun('r1', 'A', 2_000, 1_000)).toBe(true);
    expect(await store.tryLockRun('r1', 'B', 3_000, 1_500)).toBe(false);
    expect(await store.tryLockRun('r1', 'B', 4_000, 2_500)).toBe(true);
    await store.releaseRunLock('r1');
    expect(await store.tryLockRun('r1', 'C', 9_000, 2_600)).toBe(true);
  });

  it('stores and atomically takes a signal waiter', async (ctx) => {
    if (!available) ctx.skip();
    await store.putSignalWaiter({ token: 'approve-1', runId: 'r1', seq: 3 });
    expect((await store.takeSignalWaiter('approve-1'))?.seq).toBe(3);
    expect(await store.takeSignalWaiter('approve-1')).toBeNull();
  });

  it('round-trips searchAttributes and answers equality + range queries (pushdown)', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', searchAttributes: { amount: 30, tier: 'free' } }));
    await store.createRun(run({ id: 'b', searchAttributes: { amount: 200, tier: 'pro' } }));
    await store.createRun(run({ id: 'c', searchAttributes: { amount: 500, tier: 'pro' } }));

    expect((await store.getRun('b'))?.searchAttributes).toEqual({ amount: 200, tier: 'pro' });
    const big = await store.listRuns({ attributes: [{ key: 'amount', op: 'gte', value: 200 }] });
    expect(big.map((r) => r.id).sort()).toEqual(['b', 'c']);
    const proSmall = await store.listRuns({
      attributes: [
        { key: 'tier', op: 'eq', value: 'pro' },
        { key: 'amount', op: 'lt', value: 300 },
      ],
    });
    expect(proSmall.map((r) => r.id)).toEqual(['b']);
    // `ne` excludes the matching value AND absent keys (missing-key-never-matches contract).
    const notFree = await store.listRuns({
      attributes: [{ key: 'tier', op: 'ne', value: 'free' }],
    });
    expect(notFree.map((r) => r.id).sort()).toEqual(['b', 'c']);
  });

  it('pushes attribute predicates DOWN into SQL via EXISTS on the side-table', async (ctx) => {
    if (!available) ctx.skip();
    const queries: string[] = [];
    const onQuery = (e: { query: string }) => queries.push(e.query);
    prisma.$on('query', onQuery);
    try {
      await store.createRun(run({ id: 'a', searchAttributes: { amount: 30 } }));
      await store.createRun(run({ id: 'b', searchAttributes: { amount: 200 } }));
      queries.length = 0;
      const res = await store.listRuns({
        attributes: [{ key: 'amount', op: 'gte', value: 100 }],
        limit: 10,
      });
      expect(res.map((r) => r.id)).toEqual(['b']);
      const select = queries.find((q) => /select/i.test(q) && /durable_workflow_runs/i.test(q));
      expect(select).toBeDefined();
      // Prisma compiles a relation `some` filter to a correlated EXISTS on the side-table.
      expect(select).toMatch(/exists/i);
      expect(select).toMatch(/durable_run_attributes/i);
      expect(select).toMatch(/limit/i); // pagination pushed to the DB
    } finally {
      prisma.$off?.('query', onQuery);
    }
  });

  it('runs the checkpoint compare-and-set and the fan count as one statement each', async (ctx) => {
    if (!available) ctx.skip();
    // The client is shared with the contract cases above, whose background statements can land
    // while this case runs: count only the statements bound to this case's own run id.
    const runId = `stmt-${globalThis.crypto.randomUUID()}`;
    await store.createRun(run({ id: runId }));
    const pending = checkpoint({
      runId,
      stepId: `${runId}:0`,
      status: 'pending',
      output: undefined,
    });
    await store.saveCheckpoint(pending);
    const queries: string[] = [];
    const onQuery = (e: { query: string; params: string }) => {
      if (e.params.includes(runId)) queries.push(e.query);
    };
    prisma.$on('query', onQuery);
    try {
      const sql = () => queries.filter((q) => /durable_step_checkpoints/i.test(q));
      // Prisma emits its query events apart from the result, so a statement can be counted late. Wait for
      // the first, then long enough for a second one to show up if there were two.
      const settled = async () => {
        await vi.waitFor(() => expect(sql().length).toBeGreaterThan(0), { timeout: 5_000 });
        await new Promise((resolve) => setTimeout(resolve, 100));
      };
      queries.length = 0;
      expect(await store.saveCheckpointIfPending({ ...pending, status: 'completed' })).toBe(true);
      await settled();
      // No read before the write: the status predicate rides on the UPDATE itself.
      expect(sql()).toHaveLength(1);
      expect(sql()[0]).toMatch(/^update/i);
      expect(sql()[0]).toMatch(/status/i);

      queries.length = 0;
      expect(await store.countCheckpoints(runId, 0, 5, ['completed'])).toBe(1);
      await settled();
      expect(sql()).toHaveLength(1);
      expect(sql()[0]).toMatch(/count\(/i);
    } finally {
      prisma.$off?.('query', onQuery);
    }
  });

  it('maintains the side-table on create and re-indexes on update', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', searchAttributes: { tier: 'free', amount: 10 } }));
    const created = await prisma.durableRunAttribute.findMany({
      where: { runId: 'a' },
      orderBy: { key: 'asc' },
      select: { key: true, strValue: true, numValue: true },
    });
    expect(created).toEqual([
      { key: 'amount', strValue: null, numValue: 10 },
      { key: 'tier', strValue: 'free', numValue: null },
    ]);

    await store.updateRun('a', { searchAttributes: { tier: 'pro' } });
    expect(
      (await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'pro' }] })).map(
        (r) => r.id,
      ),
    ).toEqual(['a']);
    expect(
      await store.listRuns({ attributes: [{ key: 'amount', op: 'eq', value: 10 }] }),
    ).toHaveLength(0);
    expect(
      await store.listRuns({ attributes: [{ key: 'tier', op: 'eq', value: 'free' }] }),
    ).toHaveLength(0);
  });

  it('runs the engine end-to-end durably, resuming without re-running steps', async (ctx) => {
    if (!available) ctx.skip();
    const engine = new WorkflowEngine({ store });
    let aRuns = 0;
    let failOnce = true;
    engine.register('wf', '1', async (c) => {
      const a = await c.localStep('a', async () => {
        aRuns += 1;
        return 10;
      });
      return c.localStep('b', async () => {
        if (failOnce) {
          failOnce = false;
          throw new Error('boom');
        }
        return a + 5;
      });
    });
    await engine.start('wf', { x: 1 }, 'run1');
    expect((await engine.waitForRun('run1')).status).toBe('failed');
    const resumed = await engine.resume('run1');
    expect(resumed.status).toBe('completed');
    expect(resumed.output).toBe(15);
    expect(aRuns).toBe(1);
  });
});

/**
 * `WorkflowRun.origin` — which library/module registered the workflow. The cases that matter are the
 * ones about ABSENCE: `origin` is the one durable column that must never be defaulted, because a run
 * written before the column existed has no recoverable origin and a plausible-looking stand-in would
 * be indistinguishable from a real registration in the dashboard's facet.
 *
 * Lives in this file (rather than its own) so it reuses the single shared PrismaClient — a second
 * client against the same SQLite file locks (P1008), as the setup above notes.
 */
describe('PrismaStateStore origin', () => {
  it('persists origin and leaves it undefined when the run has none', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', origin: '@dudousxd/nestjs-catalog-pipeline' }));
    await store.createRun(run({ id: 'b' }));

    expect((await store.getRun('a'))?.origin).toBe('@dudousxd/nestjs-catalog-pipeline');
    expect((await store.getRun('b'))?.origin).toBeUndefined();
  });

  it('does not lose the origin when an unrelated field is patched', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', origin: '@dudousxd/nestjs-agent' }));

    await store.updateRun('a', { status: 'completed' });

    expect((await store.getRun('a'))?.origin).toBe('@dudousxd/nestjs-agent');

    // ...and a patch that DOES name it is mapped like every other run column.
    await store.updateRun('a', { origin: '@dudousxd/nestjs-catalog-pipeline' });
    expect((await store.getRun('a'))?.origin).toBe('@dudousxd/nestjs-catalog-pipeline');
  });

  it('reads a row that predates the column as undefined, never a defaulted value', async (ctx) => {
    if (!available) ctx.skip();
    // Written straight through the client, by an INSERT that never names `origin` — exactly what a
    // row inserted before the migration looks like once `ALTER TABLE ... ADD COLUMN` has run.
    await prisma.durableWorkflowRun.create({
      data: {
        id: 'old',
        workflow: 'checkout',
        workflowVersion: '1',
        status: 'running',
        createdAt: at,
        updatedAt: at,
      },
    });

    expect((await store.getRun('old'))?.origin).toBeUndefined();
  });

  it('filters listRuns by origin, excluding other origins AND unknown-origin runs', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', origin: '@dudousxd/nestjs-catalog-pipeline' }));
    await store.createRun(run({ id: 'b', origin: '@dudousxd/nestjs-agent' }));
    await store.createRun(run({ id: 'c' })); // unknown origin

    expect(
      (await store.listRuns({ origin: '@dudousxd/nestjs-catalog-pipeline' })).map((r) => r.id),
    ).toEqual(['a']);
    // An unknown origin is never folded into some bucket to make the facet look complete...
    expect(await store.listRuns({ origin: 'unknown' })).toEqual([]);
    // ...it is reachable only with the filter off, which is why "all origins" stays the default view.
    expect((await store.listRuns({})).map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
  });
});

/**
 * `WorkflowRun.namespace` — the tenant boundary, not a dashboard facet. A worker only picks up,
 * recovers, resumes-timers-for and times-out runs in its OWN namespace, so each of those four paths
 * gets a case here proving the negative: the run belonging to the other tenant must be absent from
 * the result, not merely ranked lower. The store took no `namespace` argument at all before this,
 * which TypeScript accepts silently (an implementation may declare fewer parameters than its
 * interface), so nothing but a behavioural assertion catches the regression.
 *
 * Lives in this file (rather than its own) so it reuses the single shared PrismaClient — a second
 * client against the same SQLite file locks (P1008), as the setup above notes.
 */
describe('PrismaStateStore namespace', () => {
  it('persists the namespace and defaults an unstamped run to "default"', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', namespace: 'alpha' }));
    await store.createRun(run({ id: 'b' })); // unstamped — an engine started without a namespace

    expect((await store.getRun('a'))?.namespace).toBe('alpha');
    expect((await store.getRun('b'))?.namespace).toBe('default');
  });

  it('does not pick up (listPendingRuns) another namespace run', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', status: 'pending', namespace: 'alpha' }));
    await store.createRun(run({ id: 'b', status: 'pending', namespace: 'beta' }));

    expect((await store.listPendingRuns(10, 'alpha')).map((r) => r.id)).toEqual(['a']);
    expect((await store.listPendingRuns(10, 'beta')).map((r) => r.id)).toEqual(['b']);
    // `undefined` = no restriction: the operator/control-plane view over every tenant.
    expect((await store.listPendingRuns(10)).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('does not recover (listIncompleteRuns) another namespace run', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', status: 'running', namespace: 'alpha' }));
    await store.createRun(run({ id: 'b', status: 'cancelling', namespace: 'beta' }));

    expect((await store.listIncompleteRuns('alpha')).map((r) => r.id)).toEqual(['a']);
    expect((await store.listIncompleteRuns('beta')).map((r) => r.id)).toEqual(['b']);
    expect((await store.listIncompleteRuns()).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('does not resume timers (listDueTimers) for another namespace run', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', status: 'suspended', wakeAt: 5_000, namespace: 'alpha' }));
    await store.createRun(run({ id: 'b', status: 'suspended', wakeAt: 5_000, namespace: 'beta' }));

    expect((await store.listDueTimers(10_000, 'alpha')).map((r) => r.id)).toEqual(['a']);
    expect((await store.listDueTimers(10_000, 'beta')).map((r) => r.id)).toEqual(['b']);
    expect((await store.listDueTimers(10_000)).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('does not time out (listRuns) another namespace run', async (ctx) => {
    if (!available) ctx.skip();
    // The engine's `sweepTimeouts` selects its cancellation candidates with exactly this query, so an
    // unscoped `namespace` here is a cross-tenant WRITE, not a leaky read.
    await store.createRun(run({ id: 'a', status: 'running', namespace: 'alpha' }));
    await store.createRun(run({ id: 'b', status: 'running', namespace: 'beta' }));

    const candidates = await store.listRuns({
      workflow: 'checkout',
      status: 'running',
      namespace: 'alpha',
    });
    expect(candidates.map((r) => r.id)).toEqual(['a']);
    // Unfiltered stays the operator view — the dashboard lists every tenant by default.
    expect((await store.listRuns({})).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('treats a row that predates the column as "default", so a default worker still sees it', async (ctx) => {
    if (!available) ctx.skip();
    // Written by an INSERT that never names `namespace` — exactly what a row inserted before the
    // migration looks like once `ALTER TABLE ... ADD COLUMN namespace TEXT NOT NULL DEFAULT 'default'`
    // has run and back-filled it. The value is not a guess: an engine with no namespace stamps and
    // polls as 'default', so that IS the partition this run executed in.
    await prisma.$executeRawUnsafe(
      `INSERT INTO durable_workflow_runs (id, workflow, workflow_version, status, created_at, updated_at)
       VALUES ('old', 'checkout', '1', 'running', ${at.getTime()}, ${at.getTime()})`,
    );

    expect((await store.getRun('old'))?.namespace).toBe('default');
    // The clause that matters: the pre-migration row and a 'default' worker must not miss each other.
    expect((await store.listIncompleteRuns('default')).map((r) => r.id)).toEqual(['old']);
  });

  it('keeps a run in its namespace across an unrelated patch', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run({ id: 'a', status: 'pending', namespace: 'alpha' }));

    await store.updateRun('a', { status: 'running' });
    expect((await store.getRun('a'))?.namespace).toBe('alpha');

    // ...and a patch that DOES name it is mapped like every other run column.
    await store.updateRun('a', { namespace: 'beta' });
    expect((await store.getRun('a'))?.namespace).toBe('beta');
    expect(await store.listIncompleteRuns('alpha')).toEqual([]);
  });
});

describe('PrismaStateStore checkpointStats', () => {
  it('reads a NULL enqueuedAt as startedAt, as listCheckpoints does', async (ctx) => {
    if (!available) ctx.skip();
    await store.createRun(run());
    const ms = (n: number) => new Date(at.getTime() + n);
    // Bucket A mixes enqueued rows with older NULL rows, one of which started earliest of all;
    // bucket B is NULL rows only.
    await store.saveCheckpoint(
      checkpoint({ seq: 0, parallelGroup: 'g', enqueuedAt: ms(50), startedAt: ms(60) }),
    );
    await store.saveCheckpoint(checkpoint({ seq: 1, parallelGroup: 'g', startedAt: ms(20) }));
    await store.saveCheckpoint(
      checkpoint({ seq: 2, parallelGroup: 'g', enqueuedAt: ms(30), startedAt: ms(40) }),
    );
    await store.saveCheckpoint(checkpoint({ seq: 3, status: 'failed', startedAt: ms(70) }));
    await store.saveCheckpoint(checkpoint({ seq: 4, status: 'failed', startedAt: ms(80) }));
    await prisma.durableStepCheckpoint.updateMany({
      where: { runId: 'r1', seq: { in: [1, 3, 4] } },
      data: { enqueuedAt: null },
    });

    const stats = await store.checkpointStats('r1');
    const byGroup = (g: string | null) => stats.find((s) => s.group === g)?.minEnqueuedAt;
    expect(stats).toHaveLength(2);
    expect(byGroup('g')).toEqual(ms(20));
    expect(byGroup(null)).toEqual(ms(70));
    expect(stats).toEqual(
      expect.arrayContaining(checkpointStatsOf(await store.listCheckpoints('r1'))),
    );
  });
});
