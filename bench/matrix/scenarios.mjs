// Primitive scenarios on one engine process, on any store × dialect (see `_stores.mjs`), with the
// in-process EventEmitter transport for dispatched steps. Reports, per scenario: wf/s, SQL
// statements per workflow (children included) and per step, engine CPU per workflow, workflow
// latency p50/p99 (start → completion event, queueing included), step cycle p50/p99 (dispatched
// steps: one dispatch to the next, the last one to completion), event-loop delay p99, heap peak.
//
//   node bench/matrix/scenarios.mjs <scenario[,scenario]|all> [--json]
//
//   dispatched  five dispatched ctx.step in a row
//   stepfan     ctx.all over ten dispatched steps
//   local       five ctx.localStep in a row
//   sleep       three ctx.sleep(1) (the bench drives resumeDueTimers, as a poller would)
//   signal      wait on a signal, sent by the bench once every run is waiting
//   child       two ctx.child in turn (each child: one local step)
//   fan         ctx.all over ten child runs
//   claim       a backlog of pending five-localStep runs, drained by runPending (no dispatcher)
//
// Env: BENCH_STORE, BENCH_DB, BENCH_ROOT (see `_stores.mjs`), BENCH_WF (runs, default 300),
// BENCH_STARTERS (concurrent starters, 16), BENCH_POOL (10), BENCH_SQL_LOG=1 (Postgres: the
// statements by text, from pg_stat_statements), BENCH_STEP_START_MS (`trackStepStart: { afterMs }`).
import { createRequire } from 'node:module';
import { percentiles, processMeter } from './_metrics.mjs';
import {
  core,
  DB,
  openStore,
  ROOT,
  resetDb,
  STORE,
  sqliteTally,
  statementCounter,
} from './_stores.mjs';

const WF = Number(process.env.BENCH_WF ?? 300);
const STARTERS = Number(process.env.BENCH_STARTERS ?? 16);
const POOL = Number(process.env.BENCH_POOL ?? 10);
const TIMEOUT_MS = Number(process.env.BENCH_TIMEOUT_MS ?? 180_000);
const { WorkflowEngine } = await core();
const { EventEmitterTransport } = await import(
  `${ROOT}packages/transport-event-emitter/dist/index.js`
);
const { EventEmitter2 } = createRequire(`${ROOT}packages/transport-event-emitter/package.json`)(
  'eventemitter2',
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STEP = Symbol.for('durable.step.name');
const ref = (name) => Object.assign(() => {}, { [STEP]: name });
const S = [1, 2, 3, 4, 5].map((i) => ref(`bench.s${i}`));
const INC = ref('bench.inc');

const STEPS_PER_WF = {
  dispatched: 5,
  stepfan: 10,
  local: 5,
  sleep: 3,
  signal: 1,
  child: 2,
  fan: 10,
  claim: 5,
};

// With BENCH_STORE_CALLS=1: the engine's StateStore calls by method, per workflow.
const storeCalls = new Map();
function countCalls(store) {
  if (!process.env.BENCH_STORE_CALLS) return store;
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      return (...args) => {
        storeCalls.set(prop, (storeCalls.get(prop) ?? 0) + 1);
        if (process.env.BENCH_TRACE_RUN && args[0] === process.env.BENCH_TRACE_RUN) {
          const t0 = performance.now();
          const tag = `${prop}(${args
            .slice(1, 3)
            .map((a) => JSON.stringify(a)?.slice(0, 40))
            .join(',')})`;
          const out = value.apply(target, args);
          Promise.resolve(out).then((v) =>
            console.log(
              `  ${t0.toFixed(1)} +${(performance.now() - t0).toFixed(1)} ${tag} -> ${JSON.stringify(v && typeof v === 'object' && 'lockedBy' in v ? { status: v.status, lockedBy: v.lockedBy } : v)?.slice(0, 60)}`,
            ),
          );
          return out;
        }
        if (process.env.BENCH_STORE_STACK === prop && storeCalls.get(prop) <= 3) {
          console.log(`--- ${prop}`, new Error().stack.split('\n').slice(2, 12).join('\n'));
        }
        return value.apply(target, args);
      };
    },
  });
}

async function boot({ idle = false } = {}) {
  const opened = await openStore(POOL);
  const store = countCalls(opened.store);
  const close = opened.close;
  const transport = new EventEmitterTransport(new EventEmitter2());
  // Step cycle: per run, when each of its dispatched steps was sent.
  const dispatchedAt = new Map();
  const dispatch = transport.dispatch.bind(transport);
  transport.dispatch = (task) => {
    const list = dispatchedAt.get(task.runId) ?? [];
    list.push(performance.now());
    dispatchedAt.set(task.runId, list);
    return dispatch(task);
  };
  for (const s of [...S, INC]) transport.handle(s[STEP], async (n) => n + 1);
  const engine = new WorkflowEngine({
    store,
    transport,
    reconcileMs: 60_000,
    ...(process.env.BENCH_STEP_START_MS
      ? { trackStepStart: { afterMs: Number(process.env.BENCH_STEP_START_MS) } }
      : {}),
    ...(idle ? { runDispatcher: { dispatch: () => undefined } } : {}),
  });
  engine.register('leaf', '1', async (ctx, n) => ctx.localStep('leaf', async () => n + 1));
  engine.register('dispatched', '1', async (ctx, input) => {
    let last = input.i;
    for (const s of S) last = await ctx.step(s, last);
    return last;
  });
  engine.register('stepfan', '1', async (ctx, input) =>
    ctx.all(
      INC,
      Array.from({ length: 10 }, (_, k) => input.i * 10 + k),
    ),
  );
  const local = async (ctx, input) => {
    let last = input.i;
    for (let k = 0; k < 5; k += 1) {
      const prev = last;
      last = await ctx.localStep(`l${k}`, async () => prev + 1);
    }
    return last;
  };
  engine.register('local', '1', local);
  engine.register('claim', '1', local);
  engine.register('sleep', '1', async (ctx) => {
    for (let k = 0; k < 3; k += 1) await ctx.sleep(1);
    return 'slept';
  });
  engine.register('signal', '1', async (ctx, input) => ctx.waitForSignal(`go:${input.i}`));
  engine.register('child', '1', async (ctx, input) => {
    const a = await ctx.child('leaf', input.i);
    return ctx.child('leaf', a);
  });
  engine.register('fan', '1', async (ctx, input) =>
    ctx.all(
      'leaf',
      Array.from({ length: 10 }, (_, k) => input.i * 10 + k),
    ),
  );
  const done = new Map();
  const failed = [];
  engine.subscribe((event) => {
    if (
      event.type === 'run.completed' ||
      event.type === 'run.failed' ||
      event.type === 'run.dead'
    ) {
      if (event.type !== 'run.completed' && done.has(event.runId)) failed.push(event);
      done.get(event.runId)?.(performance.now());
      done.delete(event.runId);
    }
  });
  const whenDone = (runId) => new Promise((resolve) => done.set(runId, resolve));
  return { engine, store, close, whenDone, failed, dispatchedAt };
}

async function startAll(engine, name, ids, startedAt) {
  let next = 0;
  await Promise.all(
    Array.from({ length: STARTERS }, async () => {
      while (next < ids.length) {
        const i = next++;
        startedAt[i] = performance.now();
        await engine.start(name, { i }, ids[i]);
      }
    }),
  );
}

async function scenario(name) {
  await resetDb();
  const counter = await statementCounter();
  const ids = Array.from({ length: WF }, (_, i) => `${name}-${i}`);
  const startedAt = [];
  let env;
  let meter;
  let t0;
  let waits;
  if (name === 'claim') {
    // The backlog is written by an engine that runs nothing; the measured engine only claims.
    const writer = await boot({ idle: true });
    await startAll(writer.engine, name, ids, startedAt);
    await writer.engine.drain?.(2000).catch(() => undefined);
    await writer.close();
    env = await boot({ idle: true });
    waits = ids.map((id) => env.whenDone(id));
    await counter.reset();
    sqliteTally.clear();
    storeCalls.clear();
    meter = processMeter();
    t0 = performance.now();
    for (let i = 0; i < WF; i += 1) startedAt[i] = t0;
    let finished = false;
    Promise.all(waits).then(() => {
      finished = true;
    });
    while (!finished) {
      const r = await env.engine.runPending();
      if (r.length === 0) await sleep(1);
    }
  } else {
    env = await boot();
    waits = ids.map((id) => env.whenDone(id));
    await counter.reset();
    sqliteTally.clear();
    storeCalls.clear();
    meter = processMeter();
    t0 = performance.now();
    let finished = false;
    const all = Promise.all(waits).then(() => {
      finished = true;
    });
    await startAll(env.engine, name, ids, startedAt);
    if (name === 'signal') {
      for (let i = 0; i < WF; i += 1) await env.engine.signal(`go:${i}`, { ok: i });
    }
    if (name === 'sleep') {
      (async () => {
        while (!finished) {
          await env.engine.resumeDueTimers().catch(() => undefined);
          await sleep(2);
        }
      })();
    }
    const deadline = sleep(TIMEOUT_MS).then(() => {
      if (!finished) throw new Error(`${name}: timed out`);
    });
    await Promise.race([all, deadline]);
  }
  const ends = await Promise.all(waits);
  const ms = performance.now() - t0;
  const measured = meter.stop();
  // Writes that trail the last completion (wake-request clean-up, lifecycle) are part of the cost.
  await env.engine.drain?.(5000).catch(() => undefined);
  const statements = await counter.count();
  if (env.failed.length) throw new Error(`${env.failed.length} ${name} runs failed`);
  const wfMs = ends.map((end, i) => end - startedAt[i]);
  const cycles = [];
  for (const [i, id] of ids.entries()) {
    const list = env.dispatchedAt.get(id);
    if (!list || name !== 'dispatched') continue;
    for (let k = 0; k < list.length; k += 1) cycles.push((list[k + 1] ?? ends[i]) - list[k]);
  }
  const lat = percentiles(wfMs);
  const stepLat = percentiles(cycles);
  const out = {
    wfPerSec: Number(((WF * 1000) / ms).toFixed(1)),
    sqlPerWf: Number((statements / WF).toFixed(2)),
    sqlPerStep: Number((statements / (WF * STEPS_PER_WF[name])).toFixed(2)),
    cpuMsPerWf: Number((measured.cpuMs / WF).toFixed(2)),
    wfP50: lat.p50,
    wfP99: lat.p99,
    ...(name === 'dispatched' ? { stepP50: stepLat.p50, stepP99: stepLat.p99 } : {}),
    loopP99: measured.loopP99Ms,
    heapMb: measured.heapPeakMb,
  };
  console.log(`scenario ${STORE}/${DB} ${name}`, JSON.stringify(out));
  if (process.env.BENCH_STORE_CALLS) {
    const calls = [...storeCalls].sort((a, b) => b[1] - a[1]);
    console.log(
      `  store calls / wf: ${calls.map(([m, n]) => `${m} ${(n / WF).toFixed(2)}`).join(', ')}`,
    );
  }
  if (process.env.BENCH_SQL_LOG && DB === 'postgres') await sqlLog(statements);
  if (process.env.BENCH_SQL_LOG && DB === 'sqlite') {
    for (const [q, n] of [...sqliteTally].sort((a, b) => b[1] - a[1]).slice(0, 30)) {
      console.log(`  ${(n / WF).toFixed(2).padStart(7)}  ${q}`);
    }
  }
  await counter.close();
  await env.close();
  return out;
}

async function sqlLog() {
  const { pgUrl } = await import('./_stores.mjs');
  const pg = createRequire(new URL('../../packages/store-drizzle/package.json', import.meta.url))(
    'pg',
  );
  const c = new pg.Client({ connectionString: pgUrl });
  await c.connect();
  const { rows } = await c.query(
    `SELECT calls, left(regexp_replace(query, '\\s+', ' ', 'g'), 160) AS q FROM pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND query NOT ILIKE '%pg_stat_statements%' ORDER BY calls DESC LIMIT 30`,
  );
  for (const r of rows) console.log(`  ${(Number(r.calls) / WF).toFixed(2).padStart(7)}  ${r.q}`);
  await c.end();
}

const which = process.argv[2] ?? 'all';
const names = which === 'all' ? Object.keys(STEPS_PER_WF) : which.split(',');
for (const name of names) await scenario(name);
process.exit(0);
