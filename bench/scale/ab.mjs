// Interleaved A/B over `scale.mjs`: every round runs each build once per target, in alternating
// order, each in its own process on a freshly seeded database. Prints `median [min–max]` over the
// rounds. Runs already in `--out` are kept, so a session can add a round at a time.
//
//   node bench/scale/ab.mjs --builds base=../base,new=. --targets drizzle/postgres,typeorm/mysql \
//     [--rounds 5] [--ops all] [--out runs.jsonl]
//   node bench/scale/ab.mjs --builds base=x,new=x --targets … --out runs.jsonl --rounds 0   (print only)
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const builds = arg('builds', '')
  .split(',')
  .map((spec) => spec.split('='));
const targets = arg('targets', 'drizzle/postgres').split(',');
const out = arg('out', '/tmp/scale-runs.jsonl');
const read = () =>
  existsSync(out)
    ? readFileSync(out, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

for (let round = 0; round < Number(arg('rounds', 5)); round += 1) {
  for (const target of targets) {
    const [store, db] = target.split('/');
    const done = read().filter((r) => r.target === target).length / builds.length;
    for (const [name, root] of done % 2 === 0 ? builds : [...builds].reverse()) {
      const stdout = execFileSync(
        'node',
        [fileURLToPath(new URL('./scale.mjs', import.meta.url)), arg('ops', 'all')],
        {
          env: { ...process.env, BENCH_ROOT: resolve(root), BENCH_STORE: store, BENCH_DB: db },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      const line = stdout.split('\n').find((l) => l.startsWith('scale-json '));
      const { ops } = JSON.parse(line.slice('scale-json '.length));
      appendFileSync(out, `${JSON.stringify({ target, build: name, ops })}\n`);
    }
  }
}

const cell = (values) => {
  const v = values.filter((x) => x !== undefined).sort((a, b) => a - b);
  if (v.length === 0) return '–';
  const median = v[Math.floor(v.length / 2)];
  return v[0] === v[v.length - 1] ? `${median}` : `${median} [${v[0]}–${v[v.length - 1]}]`;
};
for (const target of targets) {
  const runs = read().filter((r) => r.target === target);
  if (runs.length === 0) continue;
  const of = (build) => runs.filter((r) => r.build === build);
  const metrics = Object.keys(Object.values(runs[0].ops)[0]);
  console.log(`\n### ${target} (${of(builds[0][0]).length} rounds)\n`);
  console.log(
    `| operation | ${metrics.join(' | ')} |\n| --- |${metrics.map(() => ' --- |').join('')}`,
  );
  for (const op of Object.keys(runs[0].ops)) {
    const cells = metrics.map((m) =>
      builds.map(([name]) => cell(of(name).map((r) => r.ops[op]?.[m]))).join(' → '),
    );
    console.log(`| ${op} | ${cells.join(' | ')} |`);
  }
}
