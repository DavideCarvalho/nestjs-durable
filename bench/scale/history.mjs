// How the cost of a step grows with the run's own history: one run of N dispatched steps in a row,
// for several N. With the parked body kept in memory (`sticky`, the default) and without it
// (`replay`: every turn replays from the store, as when results land on another instance or after a
// restart).
//
//   node bench/scale/history.mjs [N,N,...]
//
// Per run: SQL statements, rows the server returned and engine CPU, each per step. Env: as
// `scale.mjs`. Postgres only (the row counts come from pg_stat_statements).
import { createRequire } from 'node:module';
import { core, openStore, pgUrl, ROOT, resetDb, STORE } from '../matrix/_stores.mjs';

const sizes = (process.argv[2] ?? '50,200,800').split(',').map(Number);
const { WorkflowEngine } = await core();
const { EventEmitterTransport } = await import(
  `${ROOT}packages/transport-event-emitter/dist/index.js`
);
const { EventEmitter2 } = createRequire(`${ROOT}packages/transport-event-emitter/package.json`)(
  'eventemitter2',
);
const pg = createRequire(new URL('../../packages/store-drizzle/package.json', import.meta.url))(
  'pg',
);
const ref = Object.assign(() => {}, { [Symbol.for('durable.step.name')]: 'bench.step' });

await resetDb();
const { store, close } = await openStore(5);
const admin = new pg.Client({ connectionString: pgUrl });
await admin.connect();
for (const [mode, stickyRuns] of [
  ['sticky', undefined],
  ['replay', 0],
]) {
  const transport = new EventEmitterTransport(new EventEmitter2());
  transport.handle('bench.step', async () => ({ ok: 'x'.repeat(200) }));
  const engine = new WorkflowEngine({
    store,
    transport,
    ...(stickyRuns === undefined ? {} : { stickyRuns }),
  });
  const done = new Map();
  engine.subscribe((e) => {
    if (e.type === 'run.completed' || e.type === 'run.failed') done.get(e.runId)?.(e.type);
  });
  engine.register('long', '1', async (ctx, n) => {
    for (let i = 0; i < n; i += 1) await ctx.step(ref, i);
    return n;
  });
  for (const n of sizes) {
    const id = `${mode}-${n}`;
    const ended = new Promise((resolve) => done.set(id, resolve));
    await admin.query('SELECT pg_stat_statements_reset()');
    const c0 = process.cpuUsage();
    const t0 = performance.now();
    await engine.start('long', n, id);
    if ((await ended) !== 'run.completed') throw new Error(`${id} failed`);
    const ms = performance.now() - t0;
    const c = process.cpuUsage(c0);
    const { rows } = await admin.query(
      `SELECT sum(calls)::int AS sql, sum(rows)::int AS rows FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND query NOT ILIKE '%pg_stat_statements%'`,
    );
    const per = (x) => Number((x / n).toFixed(2));
    console.log(
      `history ${STORE} ${mode} n=${n} ${JSON.stringify({
        sqlPerStep: per(rows[0].sql),
        rowsPerStep: per(rows[0].rows),
        cpuMsPerStep: per((c.user + c.system) / 1000),
        msPerStep: per(ms),
      })}`,
    );
  }
}
await admin.end();
await close();
process.exit(0);
