// Markdown tables for the results document from `ab.mjs --out` files: one row per target and
// scenario, `base median [min–max] → tip median [min–max] (Δ)` per metric.
//
//   node bench/matrix/report.mjs <a> <b> <metric,metric,...> <file.jsonl> [file.jsonl ...]
import { readFileSync } from 'node:fs';

const [a, b, metricList, ...files] = process.argv.slice(2);
const metrics = metricList.split(',');
const rows = files.flatMap((f) =>
  readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l)),
);
const groups = new Map();
for (const r of rows) {
  const key = `${r.target} ${r.scenario}`;
  if (!groups.has(key)) groups.set(key, { [a]: [], [b]: [] });
  groups.get(key)[r.build]?.push(r);
}
const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
const fmt = (x) =>
  Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2);
const LABEL = {
  wfPerSec: 'wf/s',
  stepsPerSec: 'steps/s',
  sqlPerWf: 'SQL/wf',
  sqlPerStep: 'SQL/step',
  workerSqlPerStep: 'worker SQL/step',
  redisPerStep: 'Redis cmds/step',
  cpuMsPerWf: 'CPU ms/wf',
  engineCpuMsPerWf: 'engine CPU ms/wf',
  workerCpuMsPerStep: 'worker CPU ms/step',
  wfP50: 'wf p50 ms',
  wfP99: 'wf p99 ms',
  stepP50: 'step p50 ms',
  stepP99: 'step p99 ms',
  loopP99: 'loop p99 ms',
  heapMb: 'heap MB',
};
console.log(`| target | scenario | rounds | ${metrics.map((m) => LABEL[m] ?? m).join(' | ')} |`);
console.log(`| --- | --- | --- | ${metrics.map(() => '---').join(' | ')} |`);
for (const [key, per] of groups) {
  if (per[a].length === 0 || per[b].length === 0) continue;
  const [target, scenario] = key.split(' ');
  const cells = metrics.map((m) => {
    const xs = per[a].map((r) => r[m]).filter((x) => typeof x === 'number');
    const ys = per[b].map((r) => r[m]).filter((x) => typeof x === 'number');
    if (xs.length === 0 || ys.length === 0) return '–';
    const x = median(xs);
    const y = median(ys);
    const spread = (v) => (v.length > 1 ? ` [${fmt(Math.min(...v))}–${fmt(Math.max(...v))}]` : '');
    const delta = x ? ` (${y >= x ? '+' : ''}${(((y - x) / x) * 100).toFixed(0)}%)` : '';
    return `${fmt(x)}${spread(xs)} → ${fmt(y)}${spread(ys)}${delta}`;
  });
  const n = Math.min(per[a].length, per[b].length);
  console.log(`| ${target} | ${scenario} | ${n} | ${cells.join(' | ')} |`);
}
