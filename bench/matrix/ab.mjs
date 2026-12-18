// Interleaved A/B over the matrix benches: for each round, each (store/db, scenario) runs once per
// build, builds alternating, each in its own process (fresh JIT, fresh database). Prints
// `median [min–max]` per metric and build, and appends every raw run to a JSON-lines file.
//
//   node bench/matrix/ab.mjs --builds base=/tmp/nd-base,new=. --targets drizzle/postgres,typeorm/mysql \
//     --scenarios dispatched,local [--rounds 5] [--bench scenarios|transports] [--out file.jsonl]
//
// Env passed through (BENCH_WF, BENCH_POOL, …). Pinned like the parent (run it under taskset).
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const builds = arg('builds', '')
  .split(',')
  .map((spec) => {
    const [name, path] = spec.split('=');
    return { name, root: resolve(path) };
  });
const targets = arg('targets', 'drizzle/postgres').split(',');
const scenarios = arg('scenarios', 'dispatched').split(',');
const rounds = Number(arg('rounds', 5));
const bench = arg('bench', 'scenarios');
const out = arg('out', undefined);
const runner = fileURLToPath(new URL(`./${bench}.mjs`, import.meta.url));

const results = new Map();
for (let r = 0; r < rounds; r += 1) {
  for (const target of targets) {
    const [store, db, ...rest] = target.split('/');
    for (const scenario of scenarios) {
      const order = r % 2 === 0 ? builds : [...builds].reverse();
      for (const b of order) {
        let line;
        try {
          const stdout = execFileSync('node', [runner, scenario, ...rest], {
            env: { ...process.env, BENCH_ROOT: b.root, BENCH_STORE: store, BENCH_DB: db },
            encoding: 'utf8',
            maxBuffer: 1 << 26,
            timeout: 15 * 60_000,
          });
          line = stdout
            .split('\n')
            .find((l) => l.startsWith(`${bench === 'scenarios' ? 'scenario' : 'transport'} `));
        } catch (err) {
          console.error(
            `round ${r} ${target} ${scenario} ${b.name} failed: ${String(err.stderr ?? err).slice(-800)}`,
          );
          continue;
        }
        if (!line) continue;
        const m = JSON.parse(line.slice(line.indexOf('{')));
        const key = `${target} ${scenario}`;
        if (!results.has(key)) results.set(key, new Map());
        const per = results.get(key);
        if (!per.has(b.name)) per.set(b.name, []);
        per.get(b.name).push(m);
        if (out)
          appendFileSync(
            out,
            `${JSON.stringify({ round: r, target, scenario, build: b.name, ...m })}\n`,
          );
        console.error(`round ${r} ${key} ${b.name} ${JSON.stringify(m)}`);
      }
    }
  }
}

const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
};
const fmt = (x) =>
  Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2);
for (const [key, per] of results) {
  console.log(`\n## ${key}`);
  const metrics = Object.keys([...per.values()][0][0]);
  const names = builds.map((b) => b.name).filter((n) => per.has(n));
  console.log(`| metric | ${names.join(' | ')} | Δ |`);
  console.log(`| --- | ${names.map(() => '---').join(' | ')} | --- |`);
  for (const metric of metrics) {
    const cells = names.map((n) => {
      const xs = per.get(n).map((m) => m[metric]);
      return { med: median(xs), min: Math.min(...xs), max: Math.max(...xs) };
    });
    const [a, b] = cells;
    const delta = a && b && a.med ? `${(((b.med - a.med) / a.med) * 100).toFixed(0)}%` : '';
    console.log(
      `| ${metric} | ${cells.map((c) => `${fmt(c.med)} [${fmt(c.min)}–${fmt(c.max)}]`).join(' | ')} | ${delta} |`,
    );
  }
}
