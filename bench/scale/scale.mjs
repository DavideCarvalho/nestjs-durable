// What the periodic sweeps, the listings and the clean-up cost on a store that already holds a lot
// of runs. One engine that has nothing to do, over a seeded database (any store x dialect, see
// `../matrix/_stores.mjs`):
//
//   history   finished runs, three checkpoints each, spread over 30 days
//   inflight  suspended runs of a workflow with an `executionTimeout` none of them reached
//   blocked   runs parked `blocked` whose next look is an hour away
//   waits     runs suspended in `ctx.waitForRun` on runs that have not settled
//
//   node bench/scale/scale.mjs [op,op|all]
//
// Per operation: SQL statements, rows the server returned, Postgres buffers touched (shared hits +
// reads) or InnoDB rows read, wall-clock ms and client CPU ms. The counts are the server's own.
//
// Env: BENCH_STORE, BENCH_DB, BENCH_ROOT, BENCH_PG_URL, BENCH_MYSQL_URL (see `_stores.mjs`),
// BENCH_HISTORY (100000), BENCH_INFLIGHT (5000), BENCH_BLOCKED (1000), BENCH_WAITS (300),
// BENCH_REPEAT (5: the median of that many calls is reported for time, one call for counts).
import { createRequire } from 'node:module';
import {
  core,
  DB,
  mysqlUrl,
  openStore,
  pgUrl,
  resetDb,
  STORE,
  sqliteFile,
} from '../matrix/_stores.mjs';

const HISTORY = Number(process.env.BENCH_HISTORY ?? 100_000);
const INFLIGHT = Number(process.env.BENCH_INFLIGHT ?? 5_000);
const BLOCKED = Number(process.env.BENCH_BLOCKED ?? 1_000);
const WAITS = Number(process.env.BENCH_WAITS ?? 300);
const REPEAT = Number(process.env.BENCH_REPEAT ?? 5);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const { WorkflowEngine } = await core();
const NOW = Date.now();

/** The bench's own connection: runs the seed and reads the server's counters. */
async function admin() {
  const here = (pkg) =>
    createRequire(new URL(`../../packages/${pkg}/package.json`, import.meta.url));
  if (DB === 'postgres') {
    const c = new (here('store-drizzle')('pg').Client)({ connectionString: pgUrl });
    await c.connect();
    return { q: async (sql) => (await c.query(sql)).rows, end: () => c.end() };
  }
  if (DB === 'mysql') {
    const c = await here('store-typeorm')('mysql2/promise').createConnection({ uri: mysqlUrl });
    return { q: async (sql) => (await c.query(sql))[0], end: () => c.end() };
  }
  const c = new (here('store-drizzle')('better-sqlite3'))(sqliteFile);
  return {
    q: async (sql) => (/^\s*(select|pragma)/i.test(sql) ? c.prepare(sql).all() : c.exec(sql)),
    end: async () => c.close(),
  };
}

const quote = (name) => (DB === 'mysql' ? `\`${name}\`` : `"${name}"`);

async function columnsOf(a, table) {
  if (DB === 'sqlite') return (await a.q(`PRAGMA table_info(${table})`)).map((r) => r.name);
  const schema = DB === 'postgres' ? 'current_schema()' : 'database()';
  return (
    await a.q(
      `SELECT column_name AS n FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = '${table}' ORDER BY ordinal_position`,
    )
  ).map((r) => r.n);
}

/**
 * Multiply the one row (or the few rows) of `table` whose run id is `<name>-0` into `count` more,
 * `<name>-1`..., each `stepMs` older than the last. Works on the row as the store itself wrote it,
 * so it needs to know no column type.
 */
async function multiply(a, table, idColumn, name, count, stepMs) {
  if (count < 1) return;
  const columns = await columnsOf(a, table);
  const shifted = new Set(['created_at', 'updated_at', 'createdAt', 'updatedAt']);
  const concat = (x) => (DB === 'mysql' ? `CONCAT('${name}-', ${x})` : `'${name}-' || ${x}`);
  const select = columns.map((c) => {
    const col = `t.${quote(c)}`;
    if (c === idColumn) return concat('g.n');
    if (c === 'token') return DB === 'mysql' ? `CONCAT(${col}, g.n)` : `${col} || g.n`;
    if (!shifted.has(c)) return col;
    if (DB === 'postgres') return `${col} - g.n * interval '${stepMs} milliseconds'`;
    if (DB === 'mysql') return `${col} - INTERVAL g.n * ${stepMs * 1000} MICROSECOND`;
    return `CASE WHEN typeof(${col}) = 'integer' THEN ${col} - g.n * ${stepMs} ELSE ${col} END`;
  });
  const numbers =
    DB === 'postgres'
      ? `generate_series(1, ${count}) AS g(n)`
      : `(WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ${count}) SELECT n FROM s) AS g`;
  if (DB === 'mysql') await a.q(`SET SESSION cte_max_recursion_depth = ${count + 1}`);
  await a.q(
    `INSERT INTO ${table} (${columns.map(quote).join(', ')}) SELECT ${select.join(', ')} FROM ${table} t CROSS JOIN ${numbers} WHERE t.${quote(idColumn)} = '${name}-0'`,
  );
}

async function seed(store, a) {
  const at = (ago) => new Date(NOW - ago);
  const run = (id, workflow, status, ago, extra = {}) =>
    store.createRun({
      id,
      workflow,
      workflowVersion: '1',
      status,
      input: { note: 'x'.repeat(1_000) },
      namespace: 'default',
      createdAt: at(ago),
      updatedAt: at(ago),
      ...extra,
    });
  await run('done-0', 'bulk', 'completed', HOUR, { output: { note: 'y'.repeat(1_000) } });
  for (let seq = 0; seq < 3; seq += 1) {
    await store.saveCheckpoint({
      runId: 'done-0',
      seq,
      name: `step${seq}`,
      kind: 'local',
      stepId: `done:${seq}`,
      status: 'completed',
      input: { seq },
      output: { note: 'z'.repeat(300) },
      attempts: 1,
      enqueuedAt: at(HOUR),
      startedAt: at(HOUR),
      finishedAt: at(HOUR),
    });
  }
  await run('slow-0', 'slow', 'suspended', 60_000, { wakeAt: NOW + 10 * DAY });
  await run('parked-0', 'later', 'blocked', 60_000, { wakeAt: NOW + 30 * DAY });
  // A waiter's token names the run it waits for: `run-wait` tokens are made by the engine, so let a
  // real run write the first one.
  const runs = 'durable_workflow_runs';
  await multiply(a, runs, 'id', 'done', HISTORY - 1, Math.floor((30 * DAY) / HISTORY));
  const cps = 'durable_step_checkpoints';
  const runId = (await columnsOf(a, cps)).find((c) => c === 'run_id' || c === 'runId');
  await multiply(a, cps, runId, 'done', HISTORY - 1, 1);
  await multiply(a, runs, 'id', 'slow', INFLIGHT - 1, 1);
  await multiply(a, runs, 'id', 'parked', BLOCKED - 1, 1);
}

/** `count` runs waiting (`ctx.waitForRun`) on in-flight ones, written by the engine itself. */
async function seedWaits(engine) {
  engine.register('waiter', '1', async (ctx, target) => ctx.waitForRun(target));
  const ids = Array.from({ length: Math.min(WAITS, INFLIGHT) }, (_, i) => i);
  for (let i = 0; i < ids.length; i += 20) {
    await Promise.all(
      ids.slice(i, i + 20).map((k) => engine.start('waiter', `slow-${k}`, `waiter-${k}`)),
    );
  }
}

async function analyze(a) {
  if (DB === 'postgres') {
    await a.q('VACUUM ANALYZE');
  } else if (DB === 'mysql') {
    await a.q('ANALYZE TABLE durable_workflow_runs, durable_step_checkpoints');
  } else await a.q('ANALYZE');
}

/** Statements, rows returned and rows/buffers read since `reset`, off the server's own counters. */
function counters(a) {
  if (DB === 'postgres') {
    return {
      reset: () => a.q('SELECT pg_stat_statements_reset()'),
      async read() {
        const [r] = await a.q(
          `SELECT coalesce(sum(calls),0)::int AS sql, coalesce(sum(rows),0)::int AS rows,
                  coalesce(sum(shared_blks_hit + shared_blks_read),0)::int AS buffers
             FROM pg_stat_statements
            WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND query NOT ILIKE '%pg_stat_statements%'`,
        );
        return r;
      },
      top: () =>
        a.q(
          `SELECT calls, rows, round(total_exec_time::numeric, 1) AS ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 260) AS q
             FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND query NOT ILIKE '%pg_stat_statements%' ORDER BY total_exec_time DESC LIMIT 4`,
        ),
    };
  }
  if (DB === 'mysql') {
    let base = {};
    const status = async () =>
      Object.fromEntries(
        (
          await a.q(
            "SHOW GLOBAL STATUS WHERE Variable_name IN ('Questions','Innodb_rows_read','Bytes_sent')",
          )
        ).map((r) => [r.Variable_name, Number(r.Value)]),
      );
    return {
      async reset() {
        base = await status();
      },
      async read() {
        const s = await status();
        return {
          sql: s.Questions - base.Questions - 1,
          rowsRead: s.Innodb_rows_read - base.Innodb_rows_read,
          kbSent: Math.round((s.Bytes_sent - base.Bytes_sent) / 1024),
        };
      },
    };
  }
  return { reset: async () => undefined, read: async () => ({}) };
}

const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];

await resetDb();
const opened = await openStore(5);
const { store } = opened;
const a = await admin();
const t0 = performance.now();
await seed(store, a);
const engine = new WorkflowEngine({ store, runDispatcher: undefined });
engine.register('slow', '1', async (ctx) => ctx.sleep('10d'), { executionTimeout: '5d' });
await seedWaits(engine);
await analyze(a);
// The starts above left work behind (wake requests, lifecycle): do not count it.
await new Promise((resolve) => setTimeout(resolve, 1_000));
console.error(`seeded in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

const console50 = { limit: 50, offset: 0, excludeWorkflows: ['__durable.lifecycle'] };
const OPS = {
  // --- one poll of each sweep, with nothing to do ---
  runPending: () => engine.runPending(),
  recoverIncomplete: () => engine.recoverIncomplete(),
  resumeDueTimers: () => engine.resumeDueTimers(),
  sweepTimeouts: () => engine.sweepTimeouts(),
  runWaits: () => engine.sweepRunWaits(),
  owedLifecycle: () => engine.sweepLifecycleEvents(undefined, undefined, { owed: true }),
  nextDueAt: () => engine.nextDueAt(Date.now() + 5_000),
  // --- a console's reads ---
  listNewest: () => store.listRuns(console50),
  listNewestInNamespace: () => store.listRuns({ ...console50, namespace: 'default' }),
  listCompleted: () => store.listRuns({ ...console50, status: 'completed' }),
  listByWorkflow: () => store.listRuns({ ...console50, workflow: 'bulk' }),
  facets: () => store.runFacets({}),
  workerHealth: () => engine.workerHealth(),
  countCompleted: () => store.countRuns({ status: 'completed' }),
  // --- clean-up: 500 runs a batch, each call deletes the next batch ---
  pruneAge: () => store.pruneTerminalRuns({ statuses: ['completed'], maxAge: '20d' }, NOW, 500),
  pruneAgeAllTerminal: () =>
    store.pruneTerminalRuns(
      { statuses: ['completed', 'failed', 'cancelled', 'dead'], maxAge: '20d' },
      NOW,
      500,
    ),
  pruneCount: () =>
    store.pruneTerminalRuns({ statuses: ['completed'], maxCount: HISTORY / 2 }, NOW, 500),
  purge500: async () => {
    // One batch of a purge: a scope only 500 runs match.
    const page = await store.listRuns({ workflow: 'bulk', limit: 500, offset: 1000 });
    for (const r of page) await store.updateRun(r.id, { workflow: 'purged' });
    return () => engine.purgeRuns({ workflow: 'purged' });
  },
};

const which = process.argv[2] ?? 'all';
const out = {};
const counter = counters(a);
for (const name of which === 'all' ? Object.keys(OPS) : which.split(',')) {
  const times = [];
  const cpus = [];
  let counts;
  for (let r = 0; r < REPEAT; r += 1) {
    let op = OPS[name];
    if (name === 'purge500') op = await op();
    await counter.reset();
    const c0 = process.cpuUsage();
    const s = performance.now();
    await op();
    times.push(performance.now() - s);
    const c = process.cpuUsage(c0);
    cpus.push((c.user + c.system) / 1000);
    counts = await counter.read();
  }
  out[name] = {
    ...counts,
    ms: Number(median(times).toFixed(1)),
    cpuMs: Number(median(cpus).toFixed(1)),
  };
  console.log(`scale ${STORE}/${DB} ${name.padEnd(22)} ${JSON.stringify(out[name])}`);
  if (process.env.BENCH_SQL_LOG && counter.top)
    for (const q of await counter.top()) console.log('   ', q);
}
console.log(`scale-json ${JSON.stringify({ store: STORE, db: DB, ops: out })}`);
await a.end();
await opened.close();
process.exit(0);
