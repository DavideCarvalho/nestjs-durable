---
"@dudousxd/nestjs-durable-core": minor
"@dudousxd/nestjs-durable": minor
---

`singleton.limit` accepts a function, `(key, input) => number | Promise<number>`, resolved on every admission attempt (each gated run's retry, each start's back-pressure check, each release's wake). A queue can then follow something that changes, like the free slots of a pool of machines or a tenant's plan, with no restart. The function must answer a positive integer. A schedule or a remote start carries the value resolved then, and an announcement states no limit.
