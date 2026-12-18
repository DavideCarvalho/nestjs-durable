// Print `ab.mjs` tables again from its JSON-lines output (`--out`), builds in the order given.
//   node bench/matrix/table.mjs <file.jsonl> <buildA> <buildB> [metric,metric,...]
import { readFileSync } from 'node:fs';

const [file, a, b, only] = process.argv.slice(2);
const wanted = only ? only.split(',') : undefined;
const rows = readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
const groups = new Map();
for (const r of rows) {
  const key = `${r.target} ${r.scenario}`;
  if (!groups.has(key)) groups.set(key, { [a]: [], [b]: [] });
  groups.get(key)[r.build]?.push(r);
}
const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
const fmt = (x) =>
  Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2);
const skip = new Set(['round', 'target', 'scenario', 'build']);
for (const [key, per] of groups) {
  if (per[a].length === 0 || per[b].length === 0) continue;
  console.log(`\n#### ${key} (${per[a].length} rounds)\n`);
  console.log(`| metric | ${a} | ${b} | Δ |`);
  console.log('| --- | --- | --- | --- |');
  for (const metric of Object.keys(per[a][0]).filter((k) => !skip.has(k))) {
    if (wanted && !wanted.includes(metric)) continue;
    const cell = (list) => {
      const xs = list.map((r) => r[metric]).filter((x) => typeof x === 'number');
      return { med: median(xs), min: Math.min(...xs), max: Math.max(...xs) };
    };
    const x = cell(per[a]);
    const y = cell(per[b]);
    const delta = x.med ? `${(((y.med - x.med) / x.med) * 100).toFixed(0)}%` : '';
    console.log(
      `| ${metric} | ${fmt(x.med)} [${fmt(x.min)}–${fmt(x.max)}] | ${fmt(y.med)} [${fmt(y.min)}–${fmt(y.max)}] | ${delta} |`,
    );
  }
}
