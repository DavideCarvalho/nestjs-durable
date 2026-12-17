---
"@dudousxd/nestjs-durable": minor
---

`@SingletonLimit()` marks a method of a `@Workflow` class as its singleton's dynamic limit. It is called with `(key, input)` on every admission attempt and has the class's injected dependencies, which a limit declared inside `@Workflow({ singleton })` cannot reach. A workflow with `@SingletonLimit` and no `singleton` fails at boot.
