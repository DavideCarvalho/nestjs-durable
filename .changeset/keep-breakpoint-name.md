---
"@dudousxd/nestjs-durable-core": patch
---

A continued breakpoint keeps its own checkpoint: the `breakpoint:<label>` name it parked under and the time it parked, now completed. It used to be overwritten by a `signal:bp:<run>:<seq>` checkpoint stamped at the moment of Continue, so a timeline lost which breakpoint it was and how long it waited.
