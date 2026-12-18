// Dispatched steps over a real transport, across processes: one engine process (any store, see
// `_stores.mjs`) and BENCH_WORKERS step-worker processes. Each workflow runs five dispatched steps.
// Reports wf/s, steps/s, SQL statements per step (engine, and workers for the db transport),
// Redis commands per step (all processes, from INFO commandstats), engine CPU per workflow, worker
// CPU per step, workflow latency p50/p99 (start → completion event), step cycle p50/p99 (one
// dispatch to the next, the last one to completion, timed in the engine), engine event-loop delay
// p99 and heap peak.
//
//   node bench/matrix/transports.mjs <bullmq|worker|db|sqs>
//
//   bullmq  BullMQTransport on both sides (workers: BullMQTransport.handle)
//   worker  BullMQTransport in the engine, @dudousxd/durable-worker's runRedisWorker in the workers
//   db      DbTransport on the store's own database (Postgres or MySQL; executor from the store's ORM)
//   sqs     SqsTransport on ElasticMQ (BENCH_SQS_ENDPOINT)
//
// Env: BENCH_STORE/BENCH_DB/BENCH_ROOT (see `_stores.mjs`), BENCH_WF (300), BENCH_WORKERS (2),
// BENCH_STARTERS (32), BENCH_POOL (10), BENCH_STEP_CONCURRENCY (16), BENCH_REDIS_URL
// (redis://127.0.0.1:56912), BENCH_SQS_ENDPOINT (http://127.0.0.1:59324).
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { percentiles, processMeter } from './_metrics.mjs';
import { core, DB, mysqlUrl, openStore, pgUrl, ROOT, resetDb, STORE } from './_stores.mjs';

const WF = Number(process.env.BENCH_WF ?? 300);
const WORKERS = Number(process.env.BENCH_WORKERS ?? 2);
const STARTERS = Number(process.env.BENCH_STARTERS ?? 32);
const POOL = Number(process.env.BENCH_POOL ?? 10);
const STEP_CONCURRENCY = Number(process.env.BENCH_STEP_CONCURRENCY ?? 16);
const REDIS_URL = new URL(process.env.BENCH_REDIS_URL ?? 'redis://127.0.0.1:56912');
const SQS_ENDPOINT = process.env.BENCH_SQS_ENDPOINT ?? 'http://127.0.0.1:59324';
const STEPS = 5;
const PREFIX = 'durperf';
const connection = {
  host: REDIS_URL.hostname,
  port: Number(REDIS_URL.port),
  maxRetriesPerRequest: null,
};
const here = fileURLToPath(new URL('../../', import.meta.url));
const reqFrom = (pkg) => createRequire(`${ROOT}packages/${pkg}/package.json`);
const helperReq = (pkg) => createRequire(`${here}packages/${pkg}/package.json`);
// No `.` in a step name: the SQS transport names its task queues after them.
const NAMES = [1, 2, 3, 4, 5].map((i) => `bench_s${i}`);
const ref = (name) => Object.assign(() => {}, { [Symbol.for('durable.step.name')]: name });

// --- SQL counted on the server, per DB user: the engine connects as the admin user, the db
// transport's workers as `bench_worker`. --------------------------------------------------------
const WORKER_USER = 'bench_worker';
const workerUrl = (url) => {
  const u = new URL(url);
  u.username = WORKER_USER;
  u.password = 'p';
  return u.toString();
};
async function sqlCounter() {
  if (DB === 'postgres') {
    const pg = helperReq('store-drizzle')('pg');
    const a = new pg.Client({ connectionString: pgUrl });
    await a.connect();
    await a.query(`CREATE ROLE ${WORKER_USER} LOGIN PASSWORD 'p'`).catch(() => undefined);
    await a.query(`GRANT ALL ON SCHEMA public TO ${WORKER_USER}`);
    await a.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${WORKER_USER}`,
    );
    await a.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${WORKER_USER}`,
    );
    await a.query(`GRANT ALL ON DATABASE ${new URL(pgUrl).pathname.slice(1)} TO ${WORKER_USER}`);
    const read = async () => {
      const { rows } = await a.query(
        `SELECT r.rolname AS who, coalesce(sum(s.calls), 0)::bigint AS n FROM pg_stat_statements s
           JOIN pg_roles r ON r.oid = s.userid
          WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND s.query NOT ILIKE '%pg_stat_statements%' GROUP BY r.rolname`,
      );
      const by = Object.fromEntries(rows.map((r) => [r.who, Number(r.n)]));
      return { engine: by.postgres ?? 0, workers: by[WORKER_USER] ?? 0 };
    };
    return {
      grant: async () => {
        await a.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO ${WORKER_USER}`);
        await a.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${WORKER_USER}`);
      },
      reset: () => a.query('SELECT pg_stat_statements_reset()'),
      read,
      close: () => a.end(),
    };
  }
  if (DB === 'mysql') {
    const mysql = helperReq('store-typeorm')('mysql2/promise');
    const a = await mysql.createConnection({ uri: mysqlUrl });
    await a.query(`CREATE USER IF NOT EXISTS '${WORKER_USER}'@'%' IDENTIFIED BY 'p'`);
    await a.query(`GRANT ALL ON *.* TO '${WORKER_USER}'@'%'`);
    const read = async () => {
      const [rows] = await a.query(
        `SELECT USER AS who, SUM(COUNT_STAR) AS n FROM performance_schema.events_statements_summary_by_user_by_event_name
          WHERE USER IN ('root', '${WORKER_USER}') GROUP BY USER`,
      );
      const by = Object.fromEntries(rows.map((r) => [r.who, Number(r.n)]));
      return { engine: by.root ?? 0, workers: by[WORKER_USER] ?? 0 };
    };
    let base = { engine: 0, workers: 0 };
    return {
      grant: async () => undefined,
      reset: async () => {
        base = await read();
      },
      // This read and the one that took `base` are the admin's own.
      read: async () => {
        const now = await read();
        return { engine: now.engine - base.engine - 1, workers: now.workers - base.workers };
      },
      close: () => a.end(),
    };
  }
  return {
    grant: async () => undefined,
    reset: async () => undefined,
    read: async () => ({ engine: Number.NaN, workers: 0 }),
    close: async () => undefined,
  };
}

async function redisCommands(redis) {
  const info = await redis.info('commandstats');
  const out = {};
  for (const m of info.matchAll(/cmdstat_(\w+):calls=(\d+)/g)) out[m[1]] = Number(m[2]);
  return out;
}

/** The transport for this process; `role` is 'engine' or 'worker'. */
async function makeTransport(kind, role, opts = {}) {
  if (kind === 'bullmq' || (kind === 'worker' && role === 'engine')) {
    const { BullMQTransport } = await import(`${ROOT}packages/transport-bullmq/dist/index.js`);
    return new BullMQTransport({
      connection,
      prefix: PREFIX,
      ...(role === 'worker' ? { concurrency: STEP_CONCURRENCY } : {}),
    });
  }
  if (kind === 'sqs') {
    const { SqsTransport } = await import(`${ROOT}packages/transport-sqs/dist/index.js`);
    return new SqsTransport({
      prefix: process.env.BENCH_SQS_PREFIX ?? PREFIX,
      autoCreate: true,
      ...(opts.group ? { group: opts.group } : {}),
      waitTimeSeconds: 1,
      clientConfig: {
        endpoint: SQS_ENDPOINT,
        region: 'elasticmq',
        credentials: { accessKeyId: 'x', secretAccessKey: 'x' },
      },
    });
  }
  if (kind === 'db') {
    const { DbTransport } = await import(`${ROOT}packages/transport-db/dist/index.js`);
    const executor = opts.executor ?? (await dbExecutor(role));
    const t = new DbTransport({
      executor: executor.exec,
      pollMs: 20,
      ...(opts.group ? { group: opts.group } : {}),
      ...(role === 'worker' ? { concurrency: STEP_CONCURRENCY, batchSize: STEP_CONCURRENCY } : {}),
    });
    if (!opts.executor) {
      const closeTransport = t.close.bind(t);
      t.close = async () => {
        await closeTransport();
        await executor.close();
      };
    }
    return t;
  }
  throw new Error(`unknown transport ${kind}`);
}

/** A SqlExecutor on the store's database, from the store's own ORM. */
async function dbExecutor(role) {
  const url = (u) => (role === 'worker' ? workerUrl(u) : u);
  if (STORE === 'drizzle' && DB === 'postgres') {
    const req = reqFrom('store-drizzle');
    const pg = req('pg');
    const { drizzle } = req('drizzle-orm/node-postgres');
    const { drizzlePgExecutor } = await import(`${ROOT}packages/store-drizzle/dist/pg/index.js`);
    const p = new pg.Pool({ connectionString: url(pgUrl), max: POOL });
    return { exec: drizzlePgExecutor(drizzle(p)), close: () => p.end() };
  }
  if (STORE === 'typeorm') {
    const { DataSource } = reqFrom('store-typeorm')('typeorm');
    const { typeOrmExecutor } = await import(`${ROOT}packages/transport-db/dist/index.js`);
    const ds = new DataSource(
      DB === 'postgres'
        ? { type: 'postgres', url: url(pgUrl), extra: { max: POOL } }
        : {
            type: 'mysql',
            url: url(mysqlUrl),
            // The bench's worker user on the local container: no TLS, so the key is fetched.
            extra: { connectionLimit: POOL, allowPublicKeyRetrieval: true },
          },
    );
    await ds.initialize();
    return { exec: typeOrmExecutor(ds), close: () => ds.destroy() };
  }
  throw new Error(`db transport bench: no executor for ${STORE}/${DB}`);
}

const kind = process.argv[2] ?? 'bullmq';
const role = process.argv[3];

if (role === '--worker') {
  const meter = processMeter();
  let close;
  if (kind === 'worker') {
    const w = await import(`${ROOT}packages/worker/dist/index.js`);
    const runtime = new w.DurableWorkerRuntime();
    for (const name of NAMES) runtime.registerStep(name, async (n) => n + 1);
    const running = await w.runRedisWorker({
      runtime,
      connection,
      prefix: PREFIX,
      concurrency: STEP_CONCURRENCY,
    });
    close = () => running.close();
  } else if (kind === 'bullmq') {
    const t = await makeTransport(kind, 'worker');
    for (const name of NAMES) t.handle(name, async (n) => n + 1);
    close = () => t.close?.();
  } else {
    // The db and SQS transports serve one group each: a step's group is its name.
    const shared = kind === 'db' ? await dbExecutor('worker') : undefined;
    const ts = [];
    for (const name of NAMES) {
      const t = await makeTransport(kind, 'worker', { group: name, executor: shared });
      t.handle(name, async (n) => n + 1);
      ts.push(t);
    }
    close = async () => {
      await Promise.all(ts.map((t) => t.close?.()));
      await shared?.close();
    };
  }
  process.send('ready');
  process.on('message', async (m) => {
    if (m === 'stop') {
      const measured = meter.stop();
      await close();
      process.send({ cpuMs: measured.cpuMs });
      process.exit(0);
    }
  });
} else if (role === '--engine') {
  const { WorkflowEngine } = await core();
  const { store, close } = await openStore(POOL);
  const transport = await makeTransport(kind, 'engine');
  const dispatchedAt = new Map();
  const dispatch = transport.dispatch.bind(transport);
  transport.dispatch = (task) => {
    const list = dispatchedAt.get(task.runId) ?? [];
    list.push(performance.now());
    dispatchedAt.set(task.runId, list);
    return dispatch(task);
  };
  if (transport.dispatchMany) {
    const many = transport.dispatchMany.bind(transport);
    transport.dispatchMany = (tasks) => {
      for (const task of tasks) {
        const list = dispatchedAt.get(task.runId) ?? [];
        list.push(performance.now());
        dispatchedAt.set(task.runId, list);
      }
      return many(tasks);
    };
  }
  const engine = new WorkflowEngine({ store, transport, reconcileMs: 60_000 });
  const S = NAMES.map(ref);
  engine.register('five', '1', async (ctx, input) => {
    let last = input.i;
    for (const s of S) last = await ctx.step(s, last);
    return last;
  });
  const ends = new Map();
  let failed = 0;
  let onAll;
  const allDone = new Promise((r) => {
    onAll = r;
  });
  engine.subscribe((event) => {
    if (event.type === 'run.completed' || event.type === 'run.failed') {
      if (event.type === 'run.failed') {
        failed += 1;
        if (failed <= 2) console.error(`run ${event.runId} failed:`, event.error?.stack);
      }
      ends.set(event.runId, performance.now());
      if (ends.size === WF) onAll();
    }
  });
  engine.consumeRuns?.();
  process.send('ready');
  process.on('message', async (m) => {
    if (m !== 'go') return;
    const ids = Array.from({ length: WF }, (_, i) => `five-${i}`);
    const startedAt = new Map();
    const meter = processMeter();
    const t0 = performance.now();
    let next = 0;
    await Promise.all(
      Array.from({ length: STARTERS }, async () => {
        while (next < ids.length) {
          const i = next++;
          startedAt.set(ids[i], performance.now());
          await engine.start('five', { i }, ids[i]);
        }
      }),
    );
    await allDone;
    const ms = performance.now() - t0;
    const measured = meter.stop();
    await engine.drain?.(5000).catch(() => undefined);
    const wfMs = ids.map((id) => ends.get(id) - startedAt.get(id));
    const cycles = [];
    for (const id of ids) {
      const list = dispatchedAt.get(id) ?? [];
      for (let k = 0; k < list.length; k += 1) cycles.push((list[k + 1] ?? ends.get(id)) - list[k]);
    }
    process.send({ ms, failed, measured, wf: percentiles(wfMs), step: percentiles(cycles) });
    await transport.close?.();
    await close();
    process.exit(0);
  });
} else {
  // The parent: fresh database, queues and counters; the worker and engine processes; the report.
  process.env.BENCH_SQS_PREFIX = `${PREFIX}${Date.now() % 1_000_000}`;
  await resetDb();
  {
    const { store, close } = await openStore(2);
    await close();
    void store;
  }
  const sql = await sqlCounter();
  await sql.grant();
  const { Redis } = helperReq('transport-bullmq')('ioredis');
  const redis = new Redis(connection);
  await redis.flushall();
  const spawn = async (r) => {
    const child = fork(fileURLToPath(import.meta.url), [kind, r], { env: process.env });
    await new Promise((res, rej) => {
      child.once('message', res);
      child.once('exit', (code) => rej(new Error(`${r} exited ${code}`)));
    });
    return child;
  };
  const workers = await Promise.all(Array.from({ length: WORKERS }, () => spawn('--worker')));
  const engine = await spawn('--engine');
  await sql.reset();
  await redis.config('RESETSTAT');
  const report = await new Promise((res) => {
    engine.once('message', res);
    engine.send('go');
  });
  const statements = await sql.read();
  const cmds = await redisCommands(redis);
  const workerCpu = await Promise.all(
    workers.map(
      (w) =>
        new Promise((res) => {
          w.once('message', (m) => res(m.cpuMs));
          w.send('stop');
        }),
    ),
  );
  await sql.close();
  redis.disconnect();
  if (report.failed) throw new Error(`${report.failed} runs failed`);
  const steps = WF * STEPS;
  const redisTotal = Object.entries(cmds)
    .filter(([k]) => !['info', 'config', 'flushall'].includes(k))
    .reduce((a, [, n]) => a + n, 0);
  const out = {
    wfPerSec: Number(((WF * 1000) / report.ms).toFixed(1)),
    stepsPerSec: Number(((steps * 1000) / report.ms).toFixed(0)),
    sqlPerStep: Number((statements.engine / steps).toFixed(2)),
    ...(kind === 'db' ? { workerSqlPerStep: Number((statements.workers / steps).toFixed(2)) } : {}),
    redisPerStep: Number((redisTotal / steps).toFixed(1)),
    engineCpuMsPerWf: Number((report.measured.cpuMs / WF).toFixed(2)),
    workerCpuMsPerStep: Number((workerCpu.reduce((a, b) => a + b, 0) / steps).toFixed(2)),
    wfP50: report.wf.p50,
    wfP99: report.wf.p99,
    stepP50: report.step.p50,
    stepP99: report.step.p99,
    loopP99: report.measured.loopP99Ms,
    heapMb: report.measured.heapPeakMb,
  };
  console.log(`transport ${STORE}/${DB} ${kind}`, JSON.stringify(out));
  if (process.env.BENCH_REDIS_LOG) {
    for (const [k, n] of Object.entries(cmds)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)) {
      console.log(`  ${(n / steps).toFixed(2).padStart(7)}  ${k}`);
    }
  }
  process.exit(0);
}
