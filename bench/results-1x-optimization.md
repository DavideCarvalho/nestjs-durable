# 1.x optimization results

Branch `perf/durable-max-optimization` against `origin/main` (`7dfb585`, core 1.2.0). No architecture
change, no public API break, no persisted-format change, no migration, no new index: see
[Upgrade notes](#upgrade-notes).

## Setup

- Postgres 17, MySQL 8.4, Redis 7 and ElasticMQ 1.6.7 in containers of this run's own
  (`nestjs-durable-perf-*`); SQLite through better-sqlite3 (13.2 for drizzle/TypeORM/MikroORM, the
  12.11 build Prisma's adapter pins) on a WAL file in tmpfs. Node 24.22.
- The box is shared (8 cores, other projects' containers, another agent benchmarking on CPUs 4–7).
  Every bench process and every bench container is pinned to CPUs 0–3 (`taskset -c 0-3`,
  `docker run --cpuset-cpus 0-3`). Wall-clock numbers still move between rounds; statement counts are
  deterministic, and CPU per workflow is far steadier than throughput.
- The baseline is `origin/main` built in its own worktree; both builds run the same bench scripts
  (`BENCH_ROOT`). Builds alternate run by run and round by round (`bench/matrix/ab.mjs`), each run in
  a fresh process on a freshly dropped database. Tables show **median [min–max]** over the rounds.
- **Statements** are counted on the server for Postgres (`pg_stat_statements`, BEGIN/COMMIT
  included) and MySQL (the `Questions` counter; per database user in the transport bench), so every
  driver — Prisma's adapters included — is counted the same way, and the bench's own reads are not.
  SQLite counts better-sqlite3 statement executions (`run`/`get`/`all`/`iterate`/`exec`) in the
  engine process. Completion is observed through engine events, never by polling the database.
- **Latency**: workflow = start call → completion event (queueing included: all runs are started at
  once by 16 starters, 32 in the transport bench); step cycle = one dispatch of a run to its next
  (the last one to completion). **Loop p99** is `monitorEventLoopDelay` (10 ms resolution, so short
  quiet runs read 0). **Heap** is the peak `heapUsed` sampled every 50 ms. **Redis commands** are
  `INFO commandstats` deltas over the whole bench (every process; commands run inside BullMQ's Lua
  scripts included).

| Bench | What |
| --- | --- |
| `scenarios.mjs dispatched` | 300 workflows of five dispatched `ctx.step`s, in-process EventEmitter transport |
| `scenarios.mjs stepfan` | 300 × `ctx.all` over ten dispatched steps |
| `scenarios.mjs local` | 300 × five `ctx.localStep` |
| `scenarios.mjs sleep` | 300 × three `ctx.sleep(1)` (the bench drives `resumeDueTimers` every 2 ms, as a poller would) |
| `scenarios.mjs signal` | 300 × `ctx.waitForSignal`, signalled by the bench once all are started |
| `scenarios.mjs child` | 300 × two `ctx.child` in turn (each child one local step) |
| `scenarios.mjs fan` | 300 × `ctx.all` over ten child runs |
| `scenarios.mjs claim` | a backlog of 300 pending five-local-step runs drained by one `runPending` poller |
| `transports.mjs bullmq / worker / db / sqs` | 1 engine process + 2 worker processes over the transport, 300 five-step workflows |

`BENCH_SQL_LOG=1` breaks a run down by statement text; `BENCH_STORE_CALLS=1` by StateStore method.

## End to end, origin/main → branch

Scenario benches: 300 runs each; the main target of each dialect ran every scenario for 5
interleaved rounds (on MySQL, MikroORM too), MikroORM and Prisma on SQLite five scenarios for 5,
the other stores `dispatched`, `signal` and `claim` for 3. `stepP50/99` is only measured for
`dispatched`.

### Postgres

Throughput, statements and CPU:

| target | scenario | rounds | wf/s | SQL/wf | SQL/step | CPU ms/wf |
| --- | --- | --- | --- | --- | --- | --- |
| drizzle/postgres | dispatched | 5 | 141 [129–148] → 163 [135–194] (+16%) | 60.0 [60.0–60.0] → 38.0 [38.0–38.0] (-37%) | 12.0 [12.0–12.0] → 7.60 [7.60–7.60] (-37%) | 5.57 [5.10–5.76] → 5.23 [4.52–5.39] (-6%) |
| drizzle/postgres | stepfan | 5 | 224 [195–246] → 239 [224–259] (+7%) | 30.5 [30.5–30.7] → 25.1 [25.0–25.2] (-18%) | 3.05 [3.05–3.07] → 2.51 [2.50–2.52] (-18%) | 4.96 [4.61–5.03] → 4.72 [4.69–5.10] (-5%) |
| drizzle/postgres | local | 5 | 250 [234–277] → 277 [270–306] (+11%) | 30.0 [30.0–30.0] → 23.0 [23.0–23.0] (-23%) | 6.00 [6.00–6.00] → 4.60 [4.60–4.60] (-23%) | 3.14 [2.80–3.26] → 2.77 [2.69–2.96] (-12%) |
| drizzle/postgres | sleep | 5 | 58.7 [53.8–59.7] → 71.4 [66.8–77.7] (+22%) | 51.0 [51.0–51.0] → 40.0 [40.0–40.0] (-22%) | 17.0 [17.0–17.0] → 13.3 [13.3–13.3] (-22%) | 5.41 [4.88–5.62] → 4.97 [4.50–5.24] (-8%) |
| drizzle/postgres | signal | 5 | 103 [101–126] → 131 [117–147] (+27%) | 28.0 [28.0–28.0] → 23.0 [23.0–23.0] (-18%) | 28.0 [28.0–28.0] → 23.0 [23.0–23.0] (-18%) | 3.79 [3.25–4.13] → 3.48 [3.14–3.71] (-8%) |
| drizzle/postgres | child | 5 | 115 [111–132] → 130 [111–146] (+13%) | 79.0 [79.0–79.0] → 65.0 [65.0–65.0] (-18%) | 39.5 [39.5–39.5] → 32.5 [32.5–32.5] (-18%) | 7.22 [6.38–7.38] → 6.68 [6.52–7.08] (-7%) |
| drizzle/postgres | fan | 5 | 38.5 [31.0–40.5] → 43.1 [42.4–43.8] (+12%) | 230 [230–230] → 195 [195–195] (-15%) | 23.0 [23.0–23.0] → 19.5 [19.5–19.5] (-15%) | 17.5 [16.8–18.7] → 15.3 [14.9–16.4] (-12%) |
| drizzle/postgres | claim | 5 | 303 [255–323] → 346 [334–379] (+14%) | 24.0 [24.0–24.0] → 18.0 [18.0–18.0] (-25%) | 4.80 [4.80–4.80] → 3.60 [3.60–3.60] (-25%) | 2.03 [1.84–2.12] → 1.61 [1.55–1.74] (-21%) |
| typeorm/postgres | dispatched | 3 | 99.6 [79.2–110] → 135 [98.6–148] (+36%) | 60.0 [60.0–60.0] → 38.0 [38.0–38.0] (-37%) | 12.0 [12.0–12.0] → 7.60 [7.60–7.60] (-37%) | 9.45 [9.43–10.7] → 7.42 [6.93–8.27] (-21%) |
| typeorm/postgres | signal | 3 | 66.1 [65.1–88.6] → 93.9 [85.0–101] (+42%) | 32.0 [32.0–32.0] → 27.0 [27.0–27.0] (-16%) | 32.0 [32.0–32.0] → 27.0 [27.0–27.0] (-16%) | 6.90 [5.96–7.83] → 5.91 [5.66–6.49] (-14%) |
| typeorm/postgres | claim | 3 | 214 [202–238] → 261 [206–263] (+22%) | 24.0 [24.0–24.0] → 18.0 [18.0–18.0] (-25%) | 4.80 [4.80–4.80] → 3.60 [3.60–3.60] (-25%) | 4.52 [4.14–4.65] → 3.56 [3.45–4.07] (-21%) |
| mikro/postgres | dispatched | 3 | 78.8 [77.0–79.0] → 108 [104–115] (+37%) | 60.0 [60.0–60.0] → 38.0 [38.0–38.0] (-37%) | 12.0 [12.0–12.0] → 7.60 [7.60–7.60] (-37%) | 15.6 [15.1–15.8] → 11.1 [10.5–11.2] (-28%) |
| mikro/postgres | signal | 3 | 64.1 [63.8–66.3] → 75.2 [72.7–85.0] (+17%) | 31.0 [31.0–31.0] → 26.0 [26.0–26.0] (-16%) | 31.0 [31.0–31.0] → 26.0 [26.0–26.0] (-16%) | 9.97 [9.89–10.2] → 8.81 [8.02–8.97] (-12%) |
| mikro/postgres | claim | 3 | 167 [163–180] → 218 [210–223] (+31%) | 24.0 [24.0–24.0] → 18.0 [18.0–18.0] (-25%) | 4.80 [4.80–4.80] → 3.60 [3.60–3.60] (-25%) | 6.98 [6.96–7.10] → 5.57 [5.56–5.90] (-20%) |
| prisma/postgres | dispatched | 3 | 84.0 [76.1–92.5] → 114 [112–118] (+35%) | 60.0 [60.0–60.0] → 38.0 [38.0–38.0] (-37%) | 12.0 [12.0–12.0] → 7.59 [7.59–7.59] (-37%) | 12.9 [12.9–13.0] → 9.92 [9.81–10.3] (-23%) |
| prisma/postgres | signal | 3 | 71.7 [67.4–74.6] → 85.3 [81.8–86.5] (+19%) | 28.9 [28.9–28.9] → 23.0 [23.0–23.0] (-21%) | 28.9 [28.9–28.9] → 23.0 [23.0–23.0] (-21%) | 8.15 [8.00–8.41] → 7.75 [7.68–8.00] (-5%) |
| prisma/postgres | claim | 3 | 149 [135–154] → 169 [152–170] (+13%) | 24.0 [24.0–24.0] → 18.0 [18.0–18.0] (-25%) | 4.80 [4.80–4.80] → 3.60 [3.60–3.60] (-25%) | 8.21 [8.13–8.61] → 7.77 [7.29–8.18] (-5%) |

Latency, event loop and heap:

| target | scenario | rounds | wf p50 ms | wf p99 ms | step p50 ms | step p99 ms | loop p99 ms | heap MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drizzle/postgres | dispatched | 5 | 1159 [1110–1274] → 690 [582–774] (-40%) | 1372 [1287–1458] → 822 [655–1140] (-40%) | 185 [171–203] → 85.9 [68.5–96.1] (-54%) | 285 [269–313] → 158 [137–416] (-44%) | 12.1 [11.7–18.3] → 15.9 [13.1–19.6] (+31%) | 101 [100–103] → 100 [100–104] (-1%) |
| drizzle/postgres | stepfan | 5 | 408 [352–493] → 332 [299–340] (-19%) | 474 [435–556] → 408 [365–551] (-14%) | – | – | 19.3 [13.3–27.5] → 21.0 [17.0–26.1] (+9%) | 101 [100–104] → 100 [100–100] (-1%) |
| drizzle/postgres | local | 5 | 433 [416–471] → 330 [303–351] (-24%) | 521 [481–610] → 369 [342–399] (-29%) | – | – | 16.9 [15.7–36.6] → 18.7 [17.0–23.8] (+11%) | 100 [100–101] → 101 [100–104] (+0%) |
| drizzle/postgres | sleep | 5 | 4068 [4048–4472] → 3460 [3115–3636] (-15%) | 4829 [4759–5249] → 3997 [3660–4279] (-17%) | – | – | 11.3 [11.0–12.0] → 11.8 [11.3–12.9] (+4%) | 100 [100–101] → 100 [100–100] (-0%) |
| drizzle/postgres | signal | 5 | 1463 [1164–1505] → 1151 [1084–1261] (-21%) | 2235 [1963–2316] → 1833 [1617–2026] (-18%) | – | – | 12.6 [11.2–14.0] → 14.1 [11.9–18.5] (+12%) | 102 [100–105] → 100 [100–104] (-1%) |
| drizzle/postgres | child | 5 | 1743 [1542–1876] → 1458 [1314–1812] (-16%) | 1930 [1675–2049] → 1663 [1442–1974] (-14%) | – | – | 14.6 [13.4–15.1] → 13.2 [12.8–14.6] (-10%) | 100 [100–101] → 100 [100–101] (-0%) |
| drizzle/postgres | fan | 5 | 4138 [4088–5751] → 3703 [3418–3979] (-11%) | 5963 [5652–7723] → 5089 [4797–5169] (-15%) | – | – | 13.3 [12.7–16.6] → 12.7 [12.3–13.5] (-5%) | 116 [114–133] → 110 [100–114] (-5%) |
| drizzle/postgres | claim | 5 | 639 [613–756] → 582 [513–615] (-9%) | 984 [921–1164] → 858 [787–897] (-13%) | – | – | 11.4 [10.9–13.7] → 11.6 [10.9–12.3] (+2%) | 66.5 [64.0–67.3] → 66.3 [64.3–66.7] (-0%) |
| typeorm/postgres | dispatched | 3 | 1616 [1531–2210] → 880 [772–1230] (-46%) | 1859 [1777–2441] → 1025 [914–1511] (-45%) | 244 [234–305] → 114 [99.8–130] (-53%) | 389 [352–637] → 185 [159–411] (-52%) | 13.1 [12.9–13.6] → 13.8 [13.2–18.0] (+5%) | 115 [110–117] → 106 [105–106] (-8%) |
| typeorm/postgres | signal | 3 | 2172 [1768–2560] → 1667 [1475–1828] (-23%) | 3626 [2678–3660] → 2342 [2299–2631] (-35%) | – | – | 12.5 [12.0–13.4] → 12.2 [11.8–13.8] (-2%) | 83.7 [82.9–84.7] → 71.5 [71.3–72.8] (-15%) |
| typeorm/postgres | claim | 3 | 932 [825–992] → 786 [770–893] (-16%) | 1391 [1233–1465] → 1148 [1130–1455] (-17%) | – | – | 13.2 [12.4–14.7] → 14.1 [13.0–19.7] (+7%) | 79.4 [79.4–83.3] → 64.8 [63.9–71.0] (-18%) |
| mikro/postgres | dispatched | 3 | 2148 [2117–2233] → 1072 [987–1134] (-50%) | 2460 [2423–2550] → 1238 [1126–1324] (-50%) | 336 [326–353] → 134 [131–141] (-60%) | 497 [493–539] → 213 [202–248] (-57%) | 14.5 [14.1–14.8] → 14.7 [14.6–15.6] (+1%) | 112 [110–118] → 113 [112–113] (+1%) |
| mikro/postgres | signal | 3 | 2376 [2267–2567] → 2068 [1751–2073] (-13%) | 3514 [3343–3539] → 2973 [2656–3031] (-15%) | – | – | 13.5 [13.0–14.0] → 13.4 [12.8–13.9] (-1%) | 85.8 [85.6–88.6] → 77.4 [76.7–79.3] (-10%) |
| mikro/postgres | claim | 3 | 1162 [1145–1298] → 936 [918–958] (-19%) | 1777 [1646–1816] → 1376 [1345–1426] (-23%) | – | – | 15.5 [15.0–19.2] → 14.7 [13.6–16.7] (-5%) | 95.3 [94.5–97.1] → 92.0 [92.0–92.6] (-3%) |
| prisma/postgres | dispatched | 3 | 1899 [1731–2260] → 980 [976–1009] (-48%) | 2138 [1979–2618] → 1190 [1128–1243] (-44%) | 296 [265–335] → 120 [115–122] (-59%) | 408 [380–552] → 224 [217–265] (-45%) | 14.6 [13.5–15.3] → 14.5 [14.4–17.9] (-1%) | 114 [113–116] → 96.3 [88.7–98.2] (-15%) |
| prisma/postgres | signal | 3 | 2056 [1999–2239] → 1890 [1764–1905] (-8%) | 3227 [3044–3467] → 2587 [2586–2665] (-20%) | – | – | 18.3 [12.9–19.0] → 13.1 [13.0–13.4] (-28%) | 75.0 [74.8–75.3] → 72.1 [70.2–72.7] (-4%) |
| prisma/postgres | claim | 3 | 1369 [1363–1615] → 1265 [1248–1271] (-8%) | 1988 [1930–2214] → 1771 [1763–1977] (-11%) | – | – | 17.0 [16.6–19.9] → 18.8 [17.0–20.7] (+11%) | 101 [100–106] → 94.5 [92.8–98.2] (-7%) |

### MySQL

Throughput, statements and CPU:

| target | scenario | rounds | wf/s | SQL/wf | SQL/step | CPU ms/wf |
| --- | --- | --- | --- | --- | --- | --- |
| typeorm/mysql | dispatched | 5 | 36.6 [34.4–37.1] → 43.4 [41.7–45.2] (+19%) | 69.0 [69.0–69.0] → 48.0 [48.0–48.0] (-30%) | 13.8 [13.8–13.8] → 9.60 [9.60–9.60] (-30%) | 12.7 [12.4–13.3] → 9.98 [9.75–10.4] (-22%) |
| typeorm/mysql | stepfan | 5 | 87.9 [81.3–89.7] → 96.6 [89.5–104] (+10%) | 37.0 [37.0–37.0] → 33.0 [33.0–33.0] (-11%) | 3.70 [3.70–3.70] → 3.30 [3.30–3.30] (-11%) | 9.21 [8.59–9.48] → 8.35 [7.87–8.95] (-9%) |
| typeorm/mysql | local | 5 | 80.5 [71.0–85.9] → 86.6 [80.2–93.2] (+8%) | 29.0 [29.0–29.0] → 23.0 [23.0–23.0] (-21%) | 5.80 [5.80–5.80] → 4.60 [4.60–4.60] (-21%) | 6.46 [6.19–7.17] → 5.58 [5.17–6.13] (-14%) |
| typeorm/mysql | sleep | 5 | 18.0 [17.4–19.1] → 23.8 [19.6–24.1] (+32%) | 47.0 [47.0–47.0] → 40.0 [40.0–40.0] (-15%) | 15.7 [15.7–15.7] → 13.3 [13.3–13.3] (-15%) | 12.0 [11.7–12.2] → 10.9 [10.5–12.1] (-9%) |
| typeorm/mysql | signal | 5 | 36.0 [33.4–39.6] → 45.0 [43.0–47.9] (+25%) | 32.0 [32.0–32.0] → 28.0 [28.0–28.0] (-12%) | 32.0 [32.0–32.0] → 28.0 [28.0–28.0] (-12%) | 7.55 [7.20–8.08] → 6.49 [6.33–6.72] (-14%) |
| typeorm/mysql | child | 5 | 35.5 [34.1–37.0] → 40.6 [38.7–41.3] (+14%) | 86.0 [86.0–86.0] → 75.0 [75.0–75.0] (-13%) | 43.0 [43.0–43.0] → 37.5 [37.5–37.5] (-13%) | 16.1 [15.7–16.4] → 15.3 [14.6–15.4] (-5%) |
| typeorm/mysql | fan | 5 | 11.8 [11.7–12.5] → 13.2 [10.4–13.7] (+12%) | 229 [229–229] → 207 [207–207] (-10%) | 22.9 [22.9–22.9] → 20.7 [20.7–20.7] (-10%) | 36.2 [35.0–37.4] → 33.9 [33.2–36.0] (-6%) |
| typeorm/mysql | claim | 5 | 88.6 [83.0–90.8] → 98.9 [95.9–99.7] (+12%) | 24.0 [24.0–24.0] → 18.0 [18.0–18.0] (-25%) | 4.81 [4.81–4.81] → 3.61 [3.61–3.61] (-25%) | 4.66 [4.41–4.84] → 4.06 [3.84–4.23] (-13%) |
| mikro/mysql | dispatched | 5 | 27.3 [27.3–33.4] → 38.7 [31.4–46.0] (+42%) | 69.0 [69.0–69.0] → 48.0 [48.0–48.0] (-30%) | 13.8 [13.8–13.8] → 9.60 [9.60–9.60] (-30%) | 21.3 [20.4–21.5] → 8.59 [8.03–9.37] (-60%) |
| mikro/mysql | local | 5 | 58.8 [56.4–65.8] → 78.4 [72.0–82.6] (+33%) | 39.0 [39.0–39.0] → 23.0 [23.0–23.0] (-41%) | 7.81 [7.81–7.81] → 4.60 [4.60–4.60] (-41%) | 12.6 [11.7–13.0] → 4.39 [4.36–4.62] (-65%) |
| mikro/mysql | claim | 5 | 64.5 [57.4–70.7] → 95.7 [82.7–104] (+48%) | 34.0 [34.0–34.0] → 18.0 [18.0–18.0] (-47%) | 6.81 [6.81–6.81] → 3.61 [3.61–3.61] (-47%) | 9.82 [9.64–11.0] → 3.08 [2.79–3.38] (-69%) |
| mikro/mysql | signal | 5 | 29.4 [23.6–30.9] → 34.2 [30.6–43.3] (+16%) | 32.0 [32.0–32.0] → 27.0 [27.0–27.0] (-16%) | 32.0 [32.0–32.0] → 27.0 [27.0–27.0] (-16%) | 12.0 [11.4–13.7] → 7.41 [6.76–8.14] (-38%) |
| mikro/mysql | sleep | 5 | 12.6 [10.7–15.3] → 23.7 [17.4–25.9] (+88%) | 50.1 [50.1–50.1] → 40.0 [40.0–40.0] (-20%) | 16.7 [16.7–16.7] → 13.3 [13.3–13.3] (-20%) | 21.0 [19.0–24.1] → 8.63 [7.85–11.4] (-59%) |
| mikro/mysql | child | 5 | 31.0 [29.1–32.9] → 38.1 [21.3–43.6] (+23%) | 92.0 [92.0–92.0] → 73.0 [73.0–73.0] (-21%) | 46.0 [46.0–46.0] → 36.5 [36.5–36.5] (-21%) | 26.1 [24.6–26.8] → 14.2 [12.0–16.4] (-46%) |
| mikro/mysql | fan | 5 | 9.60 [8.40–11.0] → 12.2 [9.50–12.6] (+27%) | 280 [280–280] → 228 [228–228] (-19%) | 28.0 [28.0–28.0] → 22.8 [22.8–22.8] (-19%) | 67.7 [60.8–72.2] → 35.5 [34.2–36.7] (-48%) |
| mikro/mysql | stepfan | 5 | 69.4 [55.9–77.8] → 91.1 [75.7–99.8] (+31%) | 37.0 [37.0–37.0] → 33.0 [33.0–33.0] (-11%) | 3.70 [3.70–3.70] → 3.30 [3.30–3.30] (-11%) | 13.7 [12.7–14.6] → 9.25 [9.02–9.82] (-32%) |
| prisma/mysql | dispatched | 3 | 32.7 [30.0–33.3] → 40.2 [39.4–41.5] (+23%) | 69.0 [69.0–69.0] → 48.0 [48.0–48.0] (-30%) | 13.8 [13.8–13.8] → 9.59 [9.59–9.59] (-30%) | 20.5 [20.1–20.9] → 15.6 [15.3–16.6] (-24%) |
| prisma/mysql | signal | 3 | 29.8 [28.6–32.1] → 37.2 [35.5–37.9] (+25%) | 40.0 [40.0–40.0] → 35.0 [35.0–35.0] (-13%) | 40.0 [40.0–40.0] → 35.0 [35.0–35.0] (-13%) | 12.4 [11.6–12.5] → 11.1 [11.0–11.6] (-11%) |
| prisma/mysql | claim | 3 | 51.8 [51.2–56.4] → 63.8 [60.8–65.0] (+23%) | 64.0 [64.0–64.0] → 58.0 [58.0–58.0] (-9%) | 12.8 [12.8–12.8] → 11.6 [11.6–11.6] (-9%) | 15.4 [15.0–15.6] → 13.4 [13.3–14.2] (-13%) |

Latency, event loop and heap:

| target | scenario | rounds | wf p50 ms | wf p99 ms | step p50 ms | step p99 ms | loop p99 ms | heap MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typeorm/mysql | dispatched | 5 | 5042 [4984–5305] → 3640 [3428–3811] (-28%) | 5735 [5715–6123] → 4299 [4014–4604] (-25%) | 865 [838–940] → 579 [555–624] (-33%) | 1184 [1154–1241] → 809 [746–885] (-32%) | 12.1 [11.8–12.7] → 12.0 [11.8–13.6] (-1%) | 97.1 [92.0–98.2] → 85.9 [84.5–86.9] (-12%) |
| typeorm/mysql | stepfan | 5 | 1295 [1260–1402] → 1096 [1062–1232] (-15%) | 1416 [1362–1599] → 1209 [1128–1326] (-15%) | – | – | 12.8 [12.1–13.4] → 12.5 [12.0–13.1] (-2%) | 88.9 [86.5–91.3] → 84.5 [82.9–84.9] (-5%) |
| typeorm/mysql | local | 5 | 1478 [1407–1727] → 1222 [1138–1275] (-17%) | 1655 [1583–1954] → 1323 [1193–1452] (-20%) | – | – | 12.3 [11.5–13.7] → 12.4 [11.5–14.9] (+1%) | 73.8 [72.1–82.8] → 56.4 [55.9–57.9] (-24%) |
| typeorm/mysql | sleep | 5 | 13556 [12984–14403] → 10417 [9966–12796] (-23%) | 15832 [15054–16485] → 12023 [11906–14684] (-24%) | – | – | 12.0 [11.5–12.2] → 12.0 [11.4–17.4] (+0%) | 76.7 [76.3–77.2] → 74.3 [73.0–74.5] (-3%) |
| typeorm/mysql | signal | 5 | 4268 [4129–4783] → 3399 [3277–3591] (-20%) | 6893 [6209–7366] → 5385 [4995–5542] (-22%) | – | – | 12.0 [11.2–13.1] → 11.8 [11.3–13.0] (-2%) | 59.6 [59.3–59.7] → 55.6 [55.4–55.8] (-7%) |
| typeorm/mysql | child | 5 | 5964 [5715–6211] → 5087 [4953–5240] (-15%) | 6424 [6150–6838] → 5521 [5469–5868] (-14%) | – | – | 12.2 [12.2–12.7] → 13.2 [12.5–13.7] (+8%) | 115 [108–118] → 102 [99.2–113] (-12%) |
| typeorm/mysql | fan | 5 | 13372 [13069–14417] → 12299 [11812–15825] (-8%) | 19701 [18511–20302] → 17060 [16188–22173] (-13%) | – | – | 12.5 [11.8–12.6] → 12.3 [12.0–14.0] (-2%) | 134 [113–187] → 154 [133–170] (+14%) |
| typeorm/mysql | claim | 5 | 2208 [2141–2355] → 2042 [1977–2083] (-7%) | 3368 [3279–3596] → 3031 [3007–3129] (-10%) | – | – | 12.0 [11.9–13.6] → 12.3 [12.3–12.7] (+3%) | 62.6 [60.3–63.2] → 59.2 [56.7–60.1] (-5%) |
| mikro/mysql | dispatched | 5 | 6580 [5430–6806] → 4027 [3404–5145] (-39%) | 7361 [6135–7950] → 4787 [4030–6186] (-35%) | 1073 [965–1156] → 628 [553–807] (-41%) | 1550 [1254–1821] → 948 [755–1301] (-39%) | 15.1 [13.9–15.8] → 13.8 [12.4–16.3] (-9%) | 103 [99.8–105] → 118 [117–119] (+15%) |
| mikro/mysql | local | 5 | 2528 [2306–2637] → 1325 [1285–1397] (-48%) | 2937 [2716–3050] → 1556 [1423–1663] (-47%) | – | – | 13.4 [12.6–15.3] → 15.6 [11.9–15.9] (+16%) | 94.4 [93.4–95.8] → 80.5 [72.2–80.7] (-15%) |
| mikro/mysql | claim | 5 | 3164 [2805–3391] → 2087 [1875–2442] (-34%) | 4640 [4231–5198] → 3130 [2893–3626] (-33%) | – | – | 14.8 [14.0–16.4] → 13.7 [11.9–15.6] (-7%) | 95.7 [93.7–97.4] → 68.6 [68.2–69.2] (-28%) |
| mikro/mysql | signal | 5 | 5361 [4970–6261] → 4858 [3671–5198] (-9%) | 8341 [8147–10660] → 7174 [5685–8124] (-14%) | – | – | 12.6 [12.2–13.0] → 12.7 [11.5–17.5] (+1%) | 66.5 [66.0–67.4] → 80.0 [79.5–80.4] (+20%) |
| mikro/mysql | sleep | 5 | 19818 [16585–23159] → 10681 [9667–14455] (-46%) | 22578 [18602–26277] → 12100 [11091–16537] (-46%) | – | – | 13.2 [12.3–15.2] → 12.4 [11.4–13.9] (-6%) | 96.6 [95.9–96.7] → 91.3 [91.1–92.2] (-5%) |
| mikro/mysql | child | 5 | 7014 [6679–7447] → 5348 [4721–10589] (-24%) | 7561 [7107–7936] → 5943 [5188–11522] (-21%) | – | – | 14.1 [12.5–15.4] → 15.0 [13.0–20.8] (+6%) | 130 [122–134] → 159 [151–162] (+23%) |
| mikro/mysql | fan | 5 | 17359 [14758–20015] → 13291 [12983–16740] (-23%) | 23930 [21661–28358] → 18186 [17183–23760] (-24%) | – | – | 15.9 [14.1–16.7] → 14.0 [13.6–15.4] (-12%) | 219 [164–232] → 185 [177–188] (-15%) |
| mikro/mysql | stepfan | 5 | 1583 [1405–1989] → 1200 [1133–1489] (-24%) | 1905 [1520–2264] → 1422 [1305–1606] (-25%) | – | – | 14.9 [13.7–17.8] → 14.0 [13.1–15.6] (-6%) | 97.5 [96.0–99.5] → 108 [102–109] (+11%) |
| prisma/mysql | dispatched | 3 | 5645 [5605–6214] → 3872 [3762–3949] (-31%) | 6385 [6302–7084] → 4476 [4354–4703] (-30%) | 909 [898–1023] → 623 [599–636] (-31%) | 1442 [1415–1524] → 828 [819–881] (-43%) | 13.4 [13.0–15.0] → 12.8 [12.0–12.9] (-4%) | 112 [110–115] → 105 [101–107] (-6%) |
| prisma/mysql | signal | 3 | 5278 [4735–5710] → 4260 [4114–4432] (-19%) | 8200 [7644–8552] → 6473 [6449–6836] (-21%) | – | – | 12.2 [11.7–12.8] → 12.4 [11.8–12.7] (+2%) | 94.9 [94.4–96.3] → 92.5 [92.1–93.1] (-3%) |
| prisma/mysql | claim | 3 | 3683 [3493–3832] → 3250 [3201–3359] (-12%) | 5767 [5259–5786] → 4698 [4611–4930] (-19%) | – | – | 16.5 [15.0–16.5] → 14.6 [14.1–15.1] (-12%) | 158 [156–166] → 158 [133–159] (+0%) |

### SQLite

Throughput, statements and CPU:

| target | scenario | rounds | wf/s | SQL/wf | SQL/step | CPU ms/wf |
| --- | --- | --- | --- | --- | --- | --- |
| drizzle/sqlite | dispatched | 5 | 117 [112–129] → 580 [546–629] (+395%) | 99.0 [99.0–99.0] → 38.0 [38.0–38.0] (-62%) | 19.8 [19.8–19.8] → 7.60 [7.60–7.60] (-62%) | 10.1 [9.35–10.5] → 2.05 [1.87–2.19] (-80%) |
| drizzle/sqlite | stepfan | 5 | 143 [130–145] → 412 [363–458] (+188%) | 97.0 [97.0–97.0] → 42.0 [42.0–42.0] (-57%) | 9.70 [9.70–9.70] → 4.20 [4.20–4.20] (-57%) | 8.30 [8.26–8.97] → 3.30 [3.02–3.67] (-60%) |
| drizzle/sqlite | local | 5 | 320 [307–343] → 1841 [1799–1986] (+475%) | 29.0 [29.0–29.0] → 23.0 [23.0–23.0] (-21%) | 5.80 [5.80–5.80] → 4.60 [4.60–4.60] (-21%) | 3.95 [3.77–4.17] → 0.71 [0.67–0.75] (-82%) |
| drizzle/sqlite | sleep | 5 | 240 [229–250] → 701 [683–767] (+192%) | 47.0 [47.0–47.0] → 40.0 [40.0–40.0] (-15%) | 15.7 [15.7–15.7] → 13.3 [13.3–13.3] (-15%) | 5.09 [4.86–5.16] → 1.90 [1.79–1.91] (-63%) |
| drizzle/sqlite | signal | 5 | 441 [399–466] → 952 [925–995] (+116%) | 29.0 [29.0–29.0] → 24.0 [24.0–24.0] (-17%) | 29.0 [29.0–29.0] → 24.0 [24.0–24.0] (-17%) | 2.94 [2.76–3.09] → 1.41 [1.34–1.45] (-52%) |
| drizzle/sqlite | child | 5 | 153 [143–163] → 408 [342–439] (+166%) | 80.0 [80.0–80.0] → 67.0 [67.0–67.0] (-16%) | 40.0 [40.0–40.0] → 33.5 [33.5–33.5] (-16%) | 7.70 [7.40–8.26] → 3.12 [2.93–3.49] (-59%) |
| drizzle/sqlite | fan | 5 | 53.2 [52.1–56.9] → 164 [160–174] (+208%) | 229 [229–229] → 205 [205–205] (-10%) | 22.9 [22.9–22.9] → 20.5 [20.5–20.5] (-10%) | 20.9 [20.0–21.3] → 7.14 [6.87–7.24] (-66%) |
| drizzle/sqlite | claim | 5 | 330 [288–383] → 2014 [1840–2229] (+510%) | 26.0 [26.0–26.0] → 18.0 [18.0–18.0] (-31%) | 5.20 [5.20–5.20] → 3.60 [3.60–3.60] (-31%) | 3.62 [3.16–3.94] → 0.62 [0.60–0.71] (-83%) |
| typeorm/sqlite | dispatched | 3 | 181 [179–188] → 298 [269–308] (+65%) | 84.0 [84.0–84.0] → 38.0 [38.0–38.0] (-55%) | 16.8 [16.8–16.8] → 7.60 [7.60–7.60] (-55%) | 7.09 [7.06–7.26] → 4.42 [4.24–4.64] (-38%) |
| typeorm/sqlite | signal | 3 | 499 [495–502] → 516 [463–545] (+3%) | 30.1 [30.1–30.1] → 25.1 [25.1–25.1] (-17%) | 30.1 [30.1–30.1] → 25.1 [25.1–25.1] (-17%) | 2.82 [2.82–2.86] → 2.72 [2.59–2.95] (-4%) |
| typeorm/sqlite | claim | 3 | 541 [516–592] → 854 [813–906] (+58%) | 26.0 [26.0–26.0] → 18.0 [18.0–18.0] (-31%) | 5.20 [5.20–5.20] → 3.60 [3.60–3.60] (-31%) | 2.39 [2.21–2.55] → 1.68 [1.54–1.76] (-30%) |
| mikro/sqlite | dispatched | 5 | 65.4 [62.4–68.1] → 328 [298–353] (+402%) | 84.0 [84.0–84.0] → 38.0 [38.0–38.0] (-55%) | 16.8 [16.8–16.8] → 7.60 [7.60–7.60] (-55%) | 18.9 [18.4–19.6] → 3.89 [3.68–4.27] (-79%) |
| mikro/sqlite | local | 5 | 155 [123–157] → 639 [565–684] (+314%) | 29.0 [29.0–29.0] → 23.0 [23.0–23.0] (-21%) | 5.79 [5.79–5.79] → 4.60 [4.60–4.60] (-21%) | 8.10 [8.00–9.25] → 2.11 [1.86–2.21] (-74%) |
| mikro/sqlite | signal | 5 | 171 [168–180] → 332 [286–348] (+94%) | 31.0 [31.0–31.0] → 26.0 [26.0–26.0] (-16%) | 31.0 [31.0–31.0] → 26.0 [26.0–26.0] (-16%) | 7.54 [7.42–7.77] → 3.72 [3.64–4.29] (-51%) |
| mikro/sqlite | child | 5 | 56.1 [54.6–56.8] → 129 [126–131] (+129%) | 84.0 [84.0–84.0] → 71.0 [71.0–71.0] (-15%) | 42.0 [42.0–42.0] → 35.5 [35.5–35.5] (-15%) | 21.8 [21.7–22.5] → 9.70 [9.52–9.82] (-55%) |
| mikro/sqlite | claim | 5 | 190 [184–213] → 813 [766–862] (+329%) | 26.0 [26.0–26.0] → 18.0 [18.0–18.0] (-31%) | 5.20 [5.20–5.20] → 3.60 [3.60–3.60] (-31%) | 6.60 [5.89–6.71] → 1.64 [1.53–1.80] (-75%) |
| prisma/sqlite | dispatched | 5 | 78.9 [61.9–84.9] → 189 [183–229] (+140%) | 81.4 [81.4–81.4] → 36.2 [36.2–36.2] (-56%) | 16.3 [16.3–16.3] → 7.24 [7.24–7.24] (-56%) | 16.5 [15.7–18.2] → 6.40 [5.37–6.45] (-61%) |
| prisma/sqlite | local | 5 | 192 [179–208] → 679 [594–739] (+253%) | 20.2 [20.2–20.2] → 19.1 [19.1–19.1] (-5%) | 4.05 [4.05–4.05] → 3.83 [3.83–3.83] (-5%) | 7.90 [7.71–8.49] → 1.97 [1.85–2.18] (-75%) |
| prisma/sqlite | signal | 5 | 313 [299–327] → 433 [386–466] (+38%) | 25.1 [25.1–25.1] → 20.1 [20.1–20.1] (-20%) | 25.1 [25.1–25.1] → 20.1 [20.1–20.1] (-20%) | 5.03 [4.87–5.10] → 3.09 [3.00–3.36] (-39%) |
| prisma/sqlite | child | 5 | 127 [116–130] → 249 [247–253] (+97%) | 60.3 [60.3–60.3] → 51.3 [51.3–51.3] (-15%) | 30.2 [30.2–30.2] → 25.6 [25.6–25.6] (-15%) | 11.7 [11.4–12.5] → 5.93 [5.80–6.14] (-49%) |
| prisma/sqlite | claim | 5 | 146 [123–149] → 674 [585–773] (+361%) | 26.0 [26.0–26.0] → 16.0 [16.0–16.0] (-38%) | 5.20 [5.20–5.20] → 3.21 [3.21–3.21] (-38%) | 9.11 [8.98–10.2] → 2.58 [2.38–2.76] (-72%) |

Latency, event loop and heap:

| target | scenario | rounds | wf p50 ms | wf p99 ms | step p50 ms | step p99 ms | loop p99 ms | heap MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drizzle/sqlite | dispatched | 5 | 2155 [1969–2265] → 410 [380–442] (-81%) | 2289 [2078–2390] → 468 [424–491] (-80%) | 414 [384–450] → 78.0 [72.3–79.8] (-81%) | 487 [454–560] → 146 [133–153] (-70%) | 473 [456–554] → 150 [135–157] (-68%) | 98.2 [79.5–101] → 72.9 [72.6–74.9] (-26%) |
| drizzle/sqlite | stepfan | 5 | 1128 [1116–1149] → 428 [385–483] (-62%) | 1701 [1621–1868] → 481 [427–545] (-72%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 59.8 [59.1–61.8] → 90.3 [86.8–91.7] (+51%) |
| drizzle/sqlite | local | 5 | 361 [330–366] → 65.0 [59.3–65.4] (-82%) | 402 [377–431] → 81.2 [75.9–84.5] (-80%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 44.6 [44.1–46.6] → 25.6 [25.0–26.6] (-43%) |
| drizzle/sqlite | sleep | 5 | 936 [892–961] → 331 [301–338] (-65%) | 1176 [1125–1229] → 408 [366–420] (-65%) | – | – | 294 [277–305] → 106 [99.5–113] (-64%) | 57.7 [56.9–58.8] → 73.4 [47.0–76.2] (+27%) |
| drizzle/sqlite | signal | 5 | 365 [352–418] → 171 [169–180] (-53%) | 383 [367–432] → 182 [179–189] (-53%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 68.9 [66.9–70.3] → 32.7 [31.3–33.7] (-53%) |
| drizzle/sqlite | child | 5 | 1265 [1172–1390] → 552 [505–652] (-56%) | 1389 [1295–1513] → 591 [539–710] (-57%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 92.4 [90.5–98.4] → 88.1 [85.2–89.4] (-5%) |
| drizzle/sqlite | fan | 5 | 3149 [2887–3365] → 1038 [994–1110] (-67%) | 4375 [4071–4498] → 1463 [1378–1495] (-67%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 105 [89.7–145] → 57.6 [54.4–58.6] (-45%) |
| drizzle/sqlite | claim | 5 | 476 [421–545] → 92.8 [83.9–103] (-80%) | 904 [779–1035] → 137 [125–151] (-85%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 83.1 [81.6–85.3] → 28.2 [27.9–29.4] (-66%) |
| typeorm/sqlite | dispatched | 3 | 1395 [1340–1400] → 801 [777–881] (-43%) | 1453 [1390–1453] → 820 [791–899] (-44%) | 265 [254–269] → 163 [149–180] (-38%) | 322 [311–323] → 219 [190–224] (-32%) | 303 [273–308] → 217 [190–218] (-28%) | 77.4 [73.0–77.7] → 75.5 [74.6–76.4] (-2%) |
| typeorm/sqlite | signal | 3 | 336 [332–340] → 324 [298–338] (-4%) | 351 [344–354] → 339 [326–381] (-3%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 41.3 [41.1–47.3] → 39.2 [37.3–51.7] (-5%) |
| typeorm/sqlite | claim | 3 | 329 [288–367] → 256 [232–276] (-22%) | 552 [505–578] → 346 [326–364] (-37%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 25.0 [24.5–40.5] → 52.0 [43.1–52.0] (+108%) |
| mikro/sqlite | dispatched | 5 | 3792 [3663–3998] → 707 [664–763] (-81%) | 3909 [3725–4098] → 796 [750–853] (-80%) | 729 [697–772] → 126 [119–143] (-83%) | 838 [794–875] → 271 [256–303] (-68%) | 849 [779–874] → 279 [263–309] (-67%) | 111 [111–112] → 68.8 [65.7–75.9] (-38%) |
| mikro/sqlite | local | 5 | 755 [708–971] → 125 [118–130] (-83%) | 875 [846–1214] → 161 [131–206] (-82%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 93.6 [93.2–94.0] → 54.1 [40.3–59.8] (-42%) |
| mikro/sqlite | signal | 5 | 940 [886–964] → 501 [453–571] (-47%) | 1065 [1006–1123] → 563 [545–661] (-47%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 71.0 [58.0–81.6] → 54.5 [51.6–54.7] (-23%) |
| mikro/sqlite | child | 5 | 3711 [3640–3804] → 1581 [1558–1645] (-57%) | 4083 [4014–4193] → 1764 [1726–1834] (-57%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 110 [102–111] → 121 [121–122] (+10%) |
| mikro/sqlite | claim | 5 | 900 [803–910] → 247 [229–251] (-73%) | 1575 [1401–1625] → 368 [347–390] (-77%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 45.3 [45.1–45.6] → 42.8 [41.4–60.1] (-6%) |
| prisma/sqlite | dispatched | 5 | 3151 [2914–4138] → 1301 [1063–1313] (-59%) | 3184 [2972–4232] → 1395 [1158–1461] (-56%) | 562 [533–793] → 244 [205–250] (-57%) | 873 [770–1118] → 390 [327–450] (-55%) | 878 [753–1058] → 390 [326–449] (-56%) | 131 [129–131] → 91.4 [79.4–97.8] (-30%) |
| prisma/sqlite | local | 5 | 545 [504–568] → 58.9 [54.6–68.8] (-89%) | 620 [537–657] → 91.1 [82.9–103] (-85%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 131 [109–132] → 45.4 [32.2–45.9] (-65%) |
| prisma/sqlite | signal | 5 | 474 [465–532] → 347 [334–412] (-27%) | 527 [506–564] → 407 [380–462] (-23%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 62.9 [54.5–63.0] → 43.8 [37.7–63.9] (-30%) |
| prisma/sqlite | child | 5 | 1563 [1501–1711] → 678 [662–710] (-57%) | 1722 [1677–1849] → 764 [760–811] (-56%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 136 [130–145] → 111 [101–113] (-18%) |
| prisma/sqlite | claim | 5 | 1121 [1073–1291] → 312 [276–379] (-72%) | 2041 [2004–2427] → 437 [380–499] (-79%) | – | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 96.3 [85.6–105] → 47.6 [42.0–49.6] (-51%) |

### Transports

1 engine process (drizzle/postgres; typeorm/mysql for the second db row; mikro/mysql for the last two) and 2 worker
processes, 300 five-step workflows, 5 interleaved rounds (the MySQL db row: 3, because 2 of the
5 baseline rounds failed runs on a deadlock the branch fixes; see below). `SQL/step` is the
engine's; `worker SQL/step` the db transport workers', counted on their own database user.

| target | scenario | rounds | wf/s | SQL/step | worker SQL/step | Redis cmds/step | engine CPU ms/wf | worker CPU ms/step |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drizzle/postgres | bullmq | 5 | 109 [100–116] → 143 [96.3–148] (+31%) | 12.3 [12.3–12.3] → 7.80 [7.80–7.80] (-37%) | – | 73.9 [68.8–104] → 61.9 [59.6–80.1] (-16%) | 7.16 [6.55–8.14] → 5.55 [5.45–6.86] (-22%) | 0.76 [0.73–1.08] → 0.68 [0.64–0.94] (-11%) |
| drizzle/postgres | worker | 5 | 117 [103–127] → 143 [128–154] (+22%) | 12.2 [12.2–12.2] → 7.80 [7.80–7.80] (-36%) | – | 64.9 [60.3–70.6] → 59.7 [55.0–62.2] (-8%) | 6.66 [6.07–6.68] → 5.56 [5.43–5.96] (-17%) | 0.72 [0.67–0.77] → 0.67 [0.62–0.70] (-7%) |
| drizzle/postgres | db | 5 | 93.0 [65.9–97.1] → 113 [97.9–124] (+22%) | 14.7 [14.7–14.9] → 10.2 [10.1–10.2] (-31%) | 12.4 [12.2–13.3] → 4.06 [3.88–4.28] (-67%) | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 6.65 [6.60–8.94] → 6.38 [5.71–6.66] (-4%) | 2.02 [1.90–2.64] → 1.57 [1.48–1.64] (-22%) |
| typeorm/mysql | db | 3 | 31.7 [31.2–32.9] → 41.8 [40.5–43.8] (+32%) | 17.2 [17.2–17.5] → 12.3 [12.2–12.3] (-29%) | 17.8 [17.3–17.9] → 11.9 [11.5–12.1] (-33%) | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 13.7 [13.7–14.3] → 9.44 [9.21–9.92] (-31%) | 1.97 [1.92–2.13] → 1.47 [1.40–1.51] (-25%) |
| drizzle/postgres | sqs | 5 | 72.3 [60.8–77.6] → 84.5 [74.9–85.0] (+17%) | 12.2 [12.2–12.2] → 7.80 [7.80–7.80] (-36%) | – | 0.00 [0.00–0.00] → 0.00 [0.00–0.00] | 12.0 [11.5–12.8] → 11.2 [11.1–11.6] (-6%) | 2.05 [1.95–2.19] → 2.01 [1.94–2.10] (-2%) |
| mikro/mysql | bullmq | 5 | 27.8 [22.2–31.1] → 35.7 [32.3–40.0] (+28%) | 14.1 [14.1–14.1] → 9.80 [9.80–9.80] (-30%) | – | 114 [108–115] → 106 [104–112] (-7%) | 25.1 [23.4–27.3] → 12.4 [11.6–12.9] (-50%) | 1.54 [1.44–1.71] → 1.53 [1.38–1.55] (-1%) |
| mikro/mysql | worker | 5 | 25.5 [22.3–26.3] → 36.9 [31.7–43.9] (+45%) | 14.0 [14.0–14.0] → 9.80 [9.80–9.80] (-30%) | – | 103 [91.2–108] → 110 [104–111] (+6%) | 26.4 [22.3–28.2] → 12.2 [11.2–12.9] (-54%) | 1.59 [1.17–1.79] → 1.46 [1.36–1.57] (-8%) |

| target | scenario | rounds | wf p50 ms | wf p99 ms | step p50 ms | step p99 ms | loop p99 ms | heap MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drizzle/postgres | bullmq | 5 | 2304 [2261–2689] → 1798 [1788–2261] (-22%) | 2453 [2404–2789] → 1920 [1878–2565] (-22%) | 381 [352–444] → 291 [269–305] (-24%) | 477 [423–607] → 347 [313–602] (-27%) | 13.0 [12.8–15.6] → 14.2 [13.7–15.7] (+9%) | 99.7 [96.9–110] → 109 [102–114] (+9%) |
| drizzle/postgres | worker | 5 | 2282 [2120–2603] → 1853 [1706–2064] (-19%) | 2402 [2182–2763] → 1940 [1804–2195] (-19%) | 388 [329–410] → 290 [266–335] (-25%) | 436 [414–624] → 364 [311–384] (-17%) | 13.3 [12.2–14.7] → 16.0 [14.0–17.0] (+20%) | 102 [96.3–104] → 107 [100–114] (+4%) |
| drizzle/postgres | db | 5 | 3008 [2797–4230] → 2288 [1977–2586] (-24%) | 3072 [2922–4327] → 2349 [2065–2687] (-24%) | 147 [78.0–194] → 41.9 [29.0–49.7] (-72%) | 611 [537–1052] → 508 [458–622] (-17%) | 14.2 [12.1–14.4] → 13.4 [12.4–21.3] (-6%) | 91.3 [89.8–94.2] → 100 [87.1–102] (+10%) |
| typeorm/mysql | db | 3 | 7699 [7506–8078] → 5947 [5661–6229] (-23%) | 8739 [8391–8773] → 6496 [5936–7010] (-26%) | 501 [377–523] → 350 [217–412] (-30%) | 1927 [1861–2096] → 1355 [1248–1722] (-30%) | 14.1 [13.7–14.5] → 13.0 [12.1–14.3] (-8%) | 95.8 [95.1–102] → 94.5 [90.6–97.0] (-1%) |
| drizzle/postgres | sqs | 5 | 3610 [3350–4387] → 2870 [2797–3273] (-21%) | 3824 [3529–4591] → 3061 [3020–3537] (-20%) | 635 [595–777] → 483 [457–513] (-24%) | 829 [820–1112] → 690 [654–870] (-17%) | 16.5 [16.1–22.3] → 19.4 [16.3–20.1] (+18%) | 105 [101–106] → 105 [101–107] (+0%) |
| mikro/mysql | bullmq | 5 | 8953 [8001–11185] → 6774 [5774–7392] (-24%) | 9571 [8371–11698] → 7131 [6199–7849] (-25%) | 1600 [1386–2040] → 1130 [944–1229] (-29%) | 1998 [1709–2614] → 1455 [1305–1826] (-27%) | 18.2 [15.5–19.2] → 15.7 [14.1–19.3] (-14%) | 145 [126–168] → 158 [151–160] (+9%) |
| mikro/mysql | worker | 5 | 10380 [9414–11161] → 6319 [5429–7505] (-39%) | 10859 [9969–11596] → 6927 [5805–8153] (-36%) | 1766 [1605–2043] → 1011 [900–1232] (-43%) | 2079 [1940–2400] → 1461 [1390–1698] (-30%) | 18.6 [17.0–22.0] → 17.2 [16.3–27.0] (-8%) | 134 [128–151] → 153 [152–154] (+15%) |

### Reading the tables

- **Statements** are exact and repeat to the decimal run after run; they are the most reliable
  column. Per dispatched step the branch is at 7.6 statements on every store and dialect but MySQL
  (9.6) and Prisma/SQLite (7.2), from 12.0 on Postgres, 13.8 on MySQL and 16.3–19.8 on SQLite: per step a lease take that reads the
  run and the wakes kept for it, a settle that reads the row back, the next step's pending write, the
  suspend that lets go of the lease, and one look after it (wakes and settled steps together). That
  is the floor of the current protocol; the rest per workflow is its start and its finish.
- **Wall-clock** (wf/s, latency) moves between rounds on this shared box, most on MySQL; read the
  [min–max]. CPU per workflow is steadier than throughput.
- **Heap peak** is sampled every 50 ms, so on runs that now finish in well under a second it moves
  with GC timing (drizzle/SQLite stepfan 60 → 90 MB, sleep 58 → 73 MB, while local, signal, fan and
  claim fell 43–66%). Where throughput rose a lot with a remote transport (BullMQ +31%), more runs are
  in flight at once and the peak is ~9% higher. The branch adds three small per-run maps
  (`settlingHere`, `wakesAtLease`, `awaitedAfterTurn`), each emptied when the turn or the settle that
  filled it ends; no growth across rounds was seen.
- **Event-loop p99** has a 10 ms resolution: 0 means the run was too short to sample. With the BullMQ
  and durable-worker transports it rose 1–3 ms while the same process handled ~25% more workflows per
  second.
- **SQLite `RETURNING` and `json_group_array`**: the SQLite paths rely on the JSON1 functions
  (`json_valid`, `json_type`, `json_array_length`, `json_group_array`), built into SQLite since 3.38 and
  into every better-sqlite3 release of the supported range.

## Per optimization

Each commit measured against the one before it (same machine, same scripts, interleaved; rounds as
noted). Statement counts are exact; wall-clock is the median of the rounds.

| Commit | What | Measured (vs the commit before) |
| --- | --- | --- |
| `perf(core): a fresh local step reads no checkpoint` | the turn's checkpoint snapshot is complete for local-step positions, so a fresh `localStep` takes "absent" as "none" (engine only: every store) | −1 statement per local step: drizzle/pg local 30 → 25, claim 24 → 19 SQL/wf; drizzle/sqlite local 212 → 314 wf/s, CPU 4.33 → 3.54 ms/wf (3 rounds) |
| `perf(core): a post-turn re-drive waits for a result settling here` | the re-drive after a suspend took the lease itself when it read a step the result was still settling on this instance, so the result's resume lost the race and wrote a wake request; it now awaits the settle in flight (a pre-existing race the next commit made frequent) | typeorm/mysql dispatched with the next commit: 94 → 58 SQL/wf, wake requests 2.5 → 0 per workflow |
| `perf(core): a turn's settle lets go of its lease in the same write` | completed/failed/suspended `updateRunIf` carries `lockedBy/lockedUntil: undefined`; the separate `releaseRunLock` and the look made while still holding the lease go away (every store: no new method) | drizzle/pg dispatched 60 → 49 SQL/wf, p50 1144 → 885 ms; typeorm/mysql dispatched 69 → 58, 36 → 40 wf/s; prisma/pg dispatched 60 → 49, 85 → 103 wf/s; −7 per sleep workflow, −13 per ten-child fan (3 rounds) |
| `perf(transport-bullmq): a step that settles within a second announces no start` | `stepStartGraceMs` (default 1000): the `step-starts` job is sent only if the handler is still running; a redelivered job announces at once | BullMQ: Redis commands/step 68.4 → 60.4, 125 → 136 wf/s, step p50 350 → 303 ms (3 rounds) |
| `perf(core): a turn's wake reads ride its lease take and its post-suspend look` | new optional `tryLockRunAndGetWithEvents` and `listEventIdsAndSettledSeqs`; drizzle-pg implements them | drizzle/pg dispatched 49 → 39 SQL/wf, CPU 6.18 → 5.50 ms/wf, p50 875 → 682 ms (2 rounds) |
| `perf(store-drizzle): the round-trip methods on SQLite` | lease-and-read, insert-if-absent, settle-and-read, batched claim and the two wake reads, as `RETURNING` statements | drizzle/sqlite dispatched 88 → 39 SQL/wf, 125 → 188 wf/s, CPU 10.1 → 7.41 ms/wf (2 rounds) |
| `perf(store-typeorm): …` | the two wake reads on pg/mysql/sqlite; the round-trip methods on better-sqlite3 | dispatched: pg 49 → 39, mysql 58 → 49, sqlite 73 → 39 SQL/wf (sqlite 182 → 285 wf/s) (2 rounds) |
| `perf(store-mikro-orm): …` | the same on MikroORM | dispatched: pg 49 → 39 (86 → 103 wf/s), mysql 58 → 49, sqlite 73 → 39 SQL/wf (67 → 123 wf/s) (2 rounds) |
| `perf(store-prisma): …` | the two wake reads on pg/mysql; lease-and-read and the two wake reads on SQLite | dispatched: pg 49 → 39, mysql 58 → 49, sqlite 70 → 56 SQL/wf (2 rounds) |
| `perf(transport-db): …` | a worker runs a claim younger than half a lease without re-checking it; one-statement settle on Postgres (CTE) | worker SQL/step: pg 12.4 → 4.06, mysql 17.8 → 11.9; worker CPU −22% (pg), −25% (mysql) (5 rounds vs origin/main) |
| `perf(core): a run runPending leased for its turn is read, not leased again` | no second lease attempt for a run `runPending` already leased | prisma/sqlite claim 21 → 20 SQL/wf |
| `fix(transport-db): a task insert or a settle rolled back as a deadlock is run again` | the task insert and the MySQL settle transaction go through the transport's existing deadlock retry | typeorm/mysql + db transport: 2 of 5 base rounds and 3 of 5 rounds before this commit failed runs with `Deadlock found`; 0 of 8 after |
| `perf(store-drizzle): the constant-SQL hot path on better-sqlite3` | per-step statements as constant SQL on prepared statements kept per connection | drizzle/sqlite dispatched 179 → 610 wf/s, CPU 7.09 → 1.98 ms/wf, p50 1366 → 405 ms; local 366 → 1816 wf/s; claim 458 → 2210 wf/s (3 rounds) |
| `perf(store-mikro-orm): a constant-SQL hot path on better-sqlite3` | the per-step statements and every raw round-trip statement on cached better-sqlite3 prepared statements, under Kysely's connection mutex | mikro/sqlite dispatched 127 → 312 wf/s, CPU 10.1 → 4.06 ms/wf, p50 1742 → 741 ms; local 181 → 709; claim 254 → 813 wf/s (3 rounds; statements unchanged) |
| `perf(store-prisma): constant raw SQL and the round-trip methods on SQLite` | settle-and-read, insert-if-absent and batched claim on SQLite; the per-step reads/writes as constant raw SQL (no query compiler), run reads batched per tick | prisma/sqlite dispatched 87.6 → 189 wf/s, 55.4 → 36.2 SQL/wf, CPU 15.2 → 6.35 ms/wf; local 210 → 613; claim 166 → 617 wf/s (3 rounds) |
| `perf(store-mikro-orm): the constant-SQL hot path on MySQL` | the same statements on MySQL, as the text MikroORM's raw `execute` sends (values inlined by its `formatQuery`), on its own mysql2 pool; the checkpoint upsert drops the read-back MikroORM's upsert makes without `RETURNING` | mikro/mysql vs the previous tip (5 rounds): dispatched CPU 14.3 → 8.59 ms/wf (wf/s unchanged, database bound); local 65.9 → 78.4 wf/s, 33 → 23 SQL/wf; claim 78.5 → 95.7 wf/s, 28 → 18 SQL/wf; sleep 15.4 → 23.7 wf/s; BullMQ transport 33.1 → 35.7 wf/s, engine CPU 18.3 → 12.4 ms/wf |

## Per-dialect status of each win

| Win | Postgres | MySQL | SQLite |
| --- | --- | --- | --- |
| Fresh local step reads nothing | yes (engine) | yes | yes |
| Turn settle releases the lease in its write | yes (engine, `updateRunIf` patch) | yes | yes |
| Re-drive waits for a settle in flight | yes (engine) | yes | yes |
| Lease + run + wake ids in one round trip | 1 statement (all four stores) | 2 statements where the engine made 3: no `RETURNING` (lock, then a read carrying the ids) | 1 statement (all four stores) |
| Post-suspend look (wakes + settled steps) in one read | yes (all four stores) | yes | yes |
| Settle-and-read, insert-if-absent, batched claim | already on pg | already on mysql (no `RETURNING`: the ones that save a statement) | **new**: all four stores (TypeORM on better-sqlite3) |
| Constant SQL / prepared statements | drizzle on node-postgres (already) | **new**: MikroORM (constant SQL on its mysql2 pool, values inlined as the ORM inlines them; no server-side prepare). TypeORM and Prisma keep their builders (TypeORM's MySQL statements are raw already; Prisma's connection is private to its adapter); drizzle has no MySQL store | **new**: drizzle and MikroORM on better-sqlite3 (cached prepared statements); Prisma as constant raw SQL through its adapter (its query compiler skipped; the adapter still prepares each statement, its connection is not reachable). TypeORM's better-sqlite3 driver caches prepared statements itself |
| db-transport worker: fresh claim not re-checked | yes | yes | n/a (no SQLite db transport) |
| db-transport worker: one-statement settle | yes (CTE) | **no**: no DML in CTEs; the settle stays a transaction (4 statements, retried on deadlock) | n/a |
| Lazy step-start announcement | BullMQ transport only, any store | | |

The lazy step start is a transport-side change: only the BullMQ transport announced starts (the db,
SQS and event-emitter transports never did; the durable-worker runner does not either).

## What was looked at and left

- **The post-suspend look itself** (one read per suspend). It must read after the lease is released
  (the wake-request protocol is "write, then look" on both sides); folding it into the suspend's own
  statement would read in that statement's snapshot, before its commit, and a wake written in between
  could be missed by both sides. Kept as a separate read, now shared with the settled-step re-check.
- **`requestWakeAfterTurn`-free turns**: the served-wake read at turn start cannot be skipped without
  a marker on the run row (a format change); it rides the lease statement instead.
- **Run start and finish** (`createRun` = insert + attribute clear, `markStarted`, the terminal
  write, the waiter take for `ctx.child`, the `waitForRun` waiter scan, the wake-request cleanup):
  ~7 statements per run, each serving a feature another instance may rely on (a child id can be
  chosen freely, any instance may register a `waitForRun`). Left as is.
- **`trackStepStart`** (a `running` checkpoint before each local step): two writes per local step
  by default. A documented, observable feature; not changed.
- **Prisma's adapter preparing every statement** (~10% of Prisma/SQLite CPU): its better-sqlite3
  connection is private to the adapter, and bypassing the adapter would also bypass its transaction
  lock. Left; the query compiler, the larger cost, is skipped.
- **A MikroORM store with a read scope** (`withScope`, NestJS `scopeReads`) keeps the ORM for its own
  reads on SQLite and MySQL (its `namespace` filter would have to be replicated in raw SQL); the round-trip
  statements, which carry the scope predicate explicitly, still take the hot path.
- **SQS task queue names**: the transport does not sanitize a step name with `.` into a queue name
  (SQS rejects it; the runs queue is sanitized). Pre-existing, not a performance matter; the bench
  uses `bench_s1`-style names.
- **The db transport's polling** (BEGIN/SELECT … SKIP LOCKED/COMMIT per idle poll and group) is
  the largest share of its worker statements under this bench's 20 ms poll; it is a configuration
  trade-off (`pollMs`), not changed.

## Upgrade notes

- **Rolling deploy**: safe. No persisted format change (rows, columns, tags, checkpoints, queue
  payloads, wake requests), no migration, no new index. 1.2.0 and branch instances can share a
  database, Redis and queues: every statement writes what the old ones wrote; a lease released inside
  the settle write leaves the row exactly as a settle followed by `releaseRunLock` did; wake requests
  are the same buffered events, read in different statements. No wire change for the Python worker
  or the Adonis lib (no new task or result fields).
- **New optional `StateStore` methods** (additive): `tryLockRunAndGetWithEvents` and
  `listEventIdsAndSettledSeqs`. A custom store without them keeps working (the engine makes the
  separate calls). `CodecStateStore` forwards both; the in-memory store has them behind
  `roundTripMethods`; the shared contract (`runStateStoreContract`) tests them when present.
- **Custom stores must clear `lockedBy`/`lockedUntil` when an `updateRunIf` patch carries them**
  (already required of `updateRun` by the contract; now tested for `updateRunIf` too). A store that
  ignores them still works, but each run then waits for its lease to expire (`leaseMs`) before its
  next turn.
- **New option**: `BullMQTransport({ stepStartGraceMs })`, default `1000`. `0` restores the start
  announcement before every handler.
- **Behaviour changes** (none affects durability or replay):
  - BullMQ: a step that settles within `stepStartGraceMs` sends no `step-starts` job, so its
    checkpoint gets no `step.attempt.started` event (it often lost the race to the result before
    anyway) and no pickup-time `startedAt` while it runs (the result carries it). A job taken before
    (stalled back, handed back) still announces at once, so interrupted attempts are still counted;
    an attempt whose worker dies within the grace window is not.
  - A turn's completed/failed/suspended write releases the lease in the same statement. A lifecycle
    publish (which takes its own short lease) no longer backs off behind the settling turn.
  - The kept-wake look while still holding the lease is gone; the look after the release covers it
    (same crash window: one look and one timer write). The two crash-simulation specs that crashed the
    holder at the old separate release now cover the remaining crash point.
  - db transport: a worker runs a task whose claim is younger than half of `leaseMs` without first
    re-checking/re-stamping it (the renewal timer keeps it fresh); the task insert and the MySQL settle
    are retried on a deadlock instead of failing the dispatch.
  - drizzle on better-sqlite3: the per-step statements bypass drizzle's builder unless a drizzle
    logger is configured (then everything goes through the builder, as before, so the logger sees
    every statement). Up to 256 prepared statements are kept per connection.
  - MikroORM on better-sqlite3: the per-step statements bypass the ORM unless MikroORM logs queries
    (`debug: true` or `debug: ['query', …]`), and only for an unscoped store; they take Kysely's
    connection mutex like the ORM's own statements, and decline inside a MikroORM transaction. Up to
    256 prepared statements per connection.
  - MikroORM on MySQL: the same statements bypass the ORM under the same conditions, and also not
    when the connection has an `onCreateConnection`/`onReserveConnection` hook or a password
    callback. They go out on the ORM's mysql2 pool as the text MikroORM's raw `execute` sends, so
    the values are written as the ORM writes them. Their reads go to the primary even when read
    replicas are configured (the ORM's own reads may go to a replica). Errors come back as
    MikroORM's exceptions (`driver.convertException`).
  - Prisma on SQLite: the per-step statements are raw SQL through the client (Prisma's `query` log
    events show them as raw SQL), and run reads asked for in the same tick are read in one `IN (…)`
    statement, as Prisma's own `findUnique` batches them.
- **Minimum versions**: the new SQLite paths use `RETURNING` (SQLite 3.35+, which the drizzle SQLite
  store already used for its signal and schedule writes) and the JSON1 functions (built in since 3.38);
  every better-sqlite3 release in the supported range bundles a newer SQLite. The MySQL paths use
  `JSON_ARRAYAGG` (MySQL 5.7.22+; MySQL 8 was already needed for `SKIP LOCKED`). The TypeORM and MikroORM
  round trips stay off on MariaDB, as before.
