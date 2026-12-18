import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  AdaptiveController,
  type ConcurrencyOption,
  normalizeRedisConnection,
} from '@dudousxd/durable-worker';
import {
  type ControlMessage,
  type ControlPlane,
  describeWorker,
  descriptorHash,
  type GroupHealth,
  type Heartbeat,
  type NegotiationResult,
  negotiate,
  type RawWorkerDescriptor,
  type RemoteTask,
  type RoutingResolution,
  type RunConsumerOptions,
  type RunDispatch,
  type RunQueueOptions,
  type RunReply,
  type RunRequest,
  resolveRouting,
  runStepHandler,
  type StartRunMessage,
  type StepHandler,
  type StepResult,
  type StepStart,
  sanitizeQueueToken,
  type TenantEvent,
  type Transport,
  tenantGroup,
  type WorkerDescriptor,
  type WorkerHeartbeat,
  type WorkerStatus,
  type WorkflowDecision,
  type WorkflowRegistration,
  type WorkflowStepEvent,
  type WorkflowTask,
  type WorkflowTaskState,
} from '@dudousxd/nestjs-durable-core';
import { type ConnectionOptions, DelayedError, type Job, Queue, Worker } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import { HandlerLimiter } from './handler-limiter';
import {
  REGISTRY_READ_MAX_AGE_MS,
  type RegistryEntry,
  type RegistryRedis,
  WorkerRegistry,
  type WorkerRegistryOptions,
} from './worker-registry';
import { workflowTaskJobId } from './workflow-task-job-id';

export type { WorkerRegistryOptions } from './worker-registry';

// Worker liveness heartbeat: a worker stamps a TTL'd key while it's consuming; the key expiring is
// the "this worker is gone/stalled" signal a monitor watches. TTL comfortably exceeds the interval
// so one slow refresh doesn't flap. Mirrors the Python SDK's `durable-worker-heartbeat:` key, so a
// mixed-language group (TS engine-side + Python workers) reports all its workers under one scan.
const WORKER_HEARTBEAT_INTERVAL_MS = 10_000;
const WORKER_HEARTBEAT_TTL_SECONDS = 35;

// BullMQ priority is the INVERSE of the durable engine's: BullMQ runs the LOWEST number first
// (1..2_097_151), while the engine's admission `priority` is "higher wins". We translate so one
// convention ("higher = more urgent") holds end-to-end. `BASELINE - p` keeps relative order (a
// higher `p` yields a lower — more urgent — BullMQ number), clamped into BullMQ's valid range.
// Centred on the range midpoint so callers have headroom both above and below the default.
const BROKER_PRIORITY_MAX = 2_097_151;
const BROKER_PRIORITY_BASELINE = 1_048_576;

/**
 * Map the engine's per-call `priority` (higher = more urgent, default/absent = unprioritised) onto a
 * BullMQ job `priority` (lower = more urgent). Returns `undefined` for an absent priority so the
 * default FIFO path is untouched. Note BullMQ treats jobs WITHOUT a priority as highest, so to make
 * priority meaningful on a queue, set it on the jobs you want ordered relative to one another.
 */
export function toBrokerPriority(priority?: number): number | undefined {
  if (priority == null) return undefined;
  const mapped = Math.round(BROKER_PRIORITY_BASELINE - priority);
  return Math.min(BROKER_PRIORITY_MAX, Math.max(1, mapped));
}

// Epoch values below this threshold are seconds (Python's `time.time()`), at/above are milliseconds
// (the TS SDKs). Normalise to ms. ~1e12 ms ≈ year 2001; ~1e12 s is year 33658 — unambiguous.
const EPOCH_MS_THRESHOLD = 1e12;

// How long a FAILED task job's payload is kept in Redis before BullMQ GCs it (see `dispatch()`). Long
// enough that a peer worker's stalled-check (default interval 30s, up to `maxStalledCount` cycles) has
// failed a crashed worker's job and the terminal-failure bridge has read its `RemoteTask` — but bounded
// so failed jobs don't accumulate unbounded.
const TASK_FAILED_RETENTION_SECONDS = 24 * 60 * 60;

// A result job is retried when the engine's handler throws (a store timeout or deadlock at peak
// load), since a result dropped there leaves its step `pending` until the redispatch deadline and
// runs it again. Retrying is safe: the engine settles a step only while it is still `pending`.
const RESULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 500 },
  removeOnComplete: true,
  removeOnFail: { age: TASK_FAILED_RETENTION_SECONDS },
} as const;

/** Most step results one job of the results-batch queue carries. */
const RESULT_BATCH_MAX = 256;
/** How long a worker trusts its last answer to "does an engine consume result batches?". */
const RESULT_BATCH_CONSUMERS_TTL_MS = 5_000;

// Default `pingIntervalMs` (see `BullMQTransportOptions`) for the shared subscriber watchdog.
const DEFAULT_PING_INTERVAL_MS = 30_000;
/**
 * The fewest step results the results consumer works on at once. Handing one over is cheap: the
 * engine writes one run's waiting results together and asks a fan's barrier once they are written,
 * so the more of a wide fan's results are in flight here, the fewer writes settle them. With only a
 * few in flight, a wide fan's results wait in Redis while its steps are already done.
 */
const RESULT_CONSUMER_CONCURRENCY = 512;
/** The largest delay `setTimeout`/`setInterval` honour (a signed 32-bit int); above it Node uses 1ms. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
// How long a single watchdog PING may take before its subscriber connection is presumed dead.
const SUBSCRIBER_PING_TIMEOUT_MS = 5_000;
// Belt-and-suspenders TCP keepalive (ms) applied to connections THIS transport builds itself (see
// `redis()`) — makes a dead peer visible to the OS sooner. Not the primary defence: a `duplicate()`d
// caller-supplied instance inherits whatever the caller configured, so the ping watchdog (which works
// regardless of keepalive) is the layer that must catch a silent loss either way.
const DEFAULT_KEEPALIVE_MS = 10_000;
/** Most run jobs one `addBulk` of {@link BullMQTransport.dispatchRuns} writes. */
export const RUNS_BULK_CHUNK = 500;
/** `addBulk` calls {@link BullMQTransport.dispatchMany} has in flight at once. */
const TASK_BULKS_IN_FLIGHT = 4;

/**
 * The job id of a run's `start` for one pending state: `start-<runId>-<key>`, with `%` and `:`
 * escaped, since BullMQ rejects a custom job id containing `:` (its key separator) and run ids
 * carry them (`evt:<id>:<workflow>`). The same scheme as adonis-agora-durable's.
 */
export function runStartJobId(runId: string, key: string): string {
  const esc = (v: string) => v.replace(/%/g, '%25').replace(/:/g, '%3A');
  return `start-${esc(runId)}-${esc(key)}`;
}

// Default `closeTimeoutMs` (see `BullMQTransportOptions`): how long `close()` waits on the graceful
// BullMQ closes before dropping the connections anyway. Generous enough that a healthy close (single
// -digit ms in practice) is never cut short, small enough that a wedged one cannot hold a pod's
// termination grace period or a test suite's teardown.
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000;

/**
 * Resolve when `work` settles or when `ms` elapses, whichever comes first — the loser is abandoned,
 * never cancelled (there is nothing cancellable about a wedged `Worker.close()`).
 *
 * The timer is `unref`'d so that IT never becomes the reason the process stays alive: this runs on
 * the shutdown path, and a pending 5s ref'd timer would add 5s to every clean exit.
 *
 * `ms <= 0` skips the wait entirely rather than scheduling a 0ms timer, so `closeTimeoutMs: 0` means
 * "don't wait at all" instead of "wait one tick".
 */
/** How long `closeConsumer` lets a worker finish connecting before closing it anyway. */
const CONSUMER_READY_WAIT_MS = 1_000;

/**
 * Close a consumer, first letting one that is still connecting finish (bounded). BullMQ's
 * `Worker.close()` removes the worker's listeners while its connection may still be starting
 * (`CLIENT SETNAME` / `INFO` in flight); that start-up then fails with "Connection is closed." and
 * is re-emitted as `'error'` with no listener left, an unhandled rejection that crashes a process
 * under Node's default `--unhandled-rejections=throw`. A worker opened moments before a shutdown
 * (a reply drain, a consumer started just before SIGTERM) hits exactly that.
 */
async function closeConsumer(
  consumer: ConsumerLike,
  readyWaitMs = CONSUMER_READY_WAIT_MS,
): Promise<void> {
  const ready = (consumer as { waitUntilReady?: () => Promise<unknown> }).waitUntilReady;
  if (typeof ready === 'function' && readyWaitMs > 0) {
    await withTimeout(
      Promise.resolve()
        .then(() => ready.call(consumer))
        .catch(() => undefined),
      readyWaitMs,
    );
  }
  await consumer.close();
}

async function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  if (ms <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  try {
    await Promise.race([work.then(() => undefined), expiry]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Normalise the `stepStartGraceMs` option: `undefined` or `NaN` → the default (1s), a negative value
 * → `0` (announce before the handler), and at most the largest delay a timer takes (Node fires a
 * longer one after 1ms).
 */
function normalizeStepStartGrace(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) return 1_000;
  return Math.min(Math.max(0, value), MAX_TIMER_DELAY_MS);
}

/**
 * Normalise the `pingIntervalMs` option: `undefined` → the default interval, `0`/`false` → disabled
 * (the watchdog never starts), a positive finite number up to the timer limit → itself (verbatim,
 * including a caller's smaller interval for short-lived tests). Anything else (negative, NaN,
 * Infinity, above 2^31-1) → the default: Node clamps such a `setInterval` delay to 1ms, which would
 * PING every subscriber about every millisecond.
 */
function normalizePingInterval(value: number | false | undefined): number | false {
  if (value === undefined) return DEFAULT_PING_INTERVAL_MS;
  if (value === false || value === 0) return false;
  if (!Number.isFinite(value) || value < 0 || value > MAX_TIMER_DELAY_MS) {
    return DEFAULT_PING_INTERVAL_MS;
  }
  return value;
}

/**
 * Narrow a FAILED task job's `data` to the {@link RemoteTask} fields the terminal-failure bridge needs
 * (runId/seq/stepId), WITHOUT an unsafe cast. Returns `undefined` for a job whose payload BullMQ has
 * already GC'd (`removeOnFail`) or a malformed job — so the bridge safely no-ops instead of publishing
 * a bogus result. `job.data` arrives as the broker's loosely-typed value; this is the one guarded gate.
 */
function failedTaskIdentity(
  data: unknown,
): { runId: string; seq: number; stepId: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  if (!('runId' in data) || !('seq' in data) || !('stepId' in data)) return undefined;
  const { runId, seq, stepId } = data;
  if (typeof runId !== 'string' || typeof seq !== 'number' || typeof stepId !== 'string') {
    return undefined;
  }
  return { runId, seq, stepId };
}

/**
 * Parse a worker-heartbeat key value into `{ lastBeatAt, status? }`, accepting BOTH forms:
 *   - the new `{"ts":<epoch>,"status":<WorkerStatus>}` JSON (newer SDKs),
 *   - an older bare timestamp string (this SDK's ms / the Python SDK's seconds).
 * A bare number or a `ts` below {@link EPOCH_MS_THRESHOLD} is treated as seconds and scaled to ms.
 * Robust to a missing/garbled value (→ `lastBeatAt: 0`, no `status`).
 */
export function parseHeartbeatValue(raw: string | null): {
  lastBeatAt: number;
  status?: WorkerStatus;
  /** The two-tier handshake ETag (design §7.2), when the beat carries one. The control-plane re-reads
   *  the full `<prefix>-worker-descriptor:` key only when this changes. */
  descriptorHash?: string;
} {
  if (raw == null) return { lastBeatAt: 0 };
  const trimmed = raw.trim();
  if (trimmed === '') return { lastBeatAt: 0 };

  const toMs = (n: number): number =>
    Number.isFinite(n) ? (n < EPOCH_MS_THRESHOLD ? n * 1000 : n) : 0;

  // Old bare-number form (no JSON braces): a plain ms/seconds timestamp.
  if (!trimmed.startsWith('{')) return { lastBeatAt: toMs(Number(trimmed)) };

  try {
    const parsed = JSON.parse(trimmed) as {
      ts?: unknown;
      status?: unknown;
      descriptorHash?: unknown;
    };
    const ts = typeof parsed.ts === 'number' ? toMs(parsed.ts) : 0;
    const status =
      parsed.status && typeof parsed.status === 'object'
        ? (parsed.status as WorkerStatus)
        : undefined;
    const hash = typeof parsed.descriptorHash === 'string' ? parsed.descriptorHash : undefined;
    return {
      lastBeatAt: ts,
      ...(status !== undefined ? { status } : {}),
      ...(hash !== undefined ? { descriptorHash: hash } : {}),
    };
  } catch {
    // Malformed JSON — fall back to a numeric read so a partially-written value still yields a beat.
    return { lastBeatAt: toMs(Number(trimmed)) };
  }
}

/** How long `close()` waits for this instance's registry entries to be removed. */
const REGISTRY_REMOVE_WAIT_MS = 1_000;
/** Default `taskQueueDrain.intervalMs`: how often the other layout's queues are checked for jobs. */
const DEFAULT_DRAIN_CHECK_INTERVAL_MS = 60_000;
/** Most keys one drain-check `EXISTS` names. */
const DRAIN_EXISTS_CHUNK = 1_000;
/** How long a grouped-queue job for a handler this process lacks waits before it is offered again. */
const FOREIGN_HANDBACK_MS = 10_000;
/** How often a token nothing here serves is logged again (with how many of its jobs bounced). */
const FOREIGN_LOG_MS = 5 * 60_000;
/** Bounds of the delay a job of a handler at its limit is handed back with (see `overflowDelay`). */
const OVERFLOW_MIN_DELAY_MS = 250;
const OVERFLOW_DEFAULT_DELAY_MS = 1_000;
const OVERFLOW_MAX_DELAY_MS = 30_000;
/** Most job ids whose hand-back count is remembered. */
const OVERFLOW_BOUNCES_MAX = 10_000;
/** How long one per-token depth read of a grouped queue serves every token's groupHealth. */
const GROUPED_SNAPSHOT_TTL_MS = 2_000;
/** Most jobs of a grouped queue read to split its depth per token. */
const GROUPED_DEPTH_SAMPLE = 500;

/**
 * The concurrency of a worker serving `tokens` handlers off one queue at `limit` each: two limits per
 * handler. A handler holds at most `limit` running and `limit` waiting jobs (the rest are handed
 * back), so the waiting ones never take a slot another handler needs to reach its limit.
 */
function groupedSlots(limit: number, tokens: number): number {
  return 2 * limit * Math.max(1, tokens);
}

/**
 * The BullMQ keys that exist only while a queue holds unfinished work (Redis drops an empty list or
 * sorted set): `EXISTS` over them tells, in one command for many queues, whether any still has jobs.
 * BullMQ's default key prefix (`bull`), which every queue of this transport uses.
 */
function queueWorkKeys(queueName: string): string[] {
  return ['wait', 'active', 'paused', 'delayed', 'prioritized', 'waiting-children'].map(
    (suffix) => `bull:${queueName}:${suffix}`,
  );
}

/** One read of a grouped task queue: its depth, and how much of it each routing token holds. */
interface GroupedSnapshot {
  total: number;
  byToken: Map<string, number>;
  /** The jobs read did not cover the whole queue, so `byToken` undercounts. */
  sampled: boolean;
}

/** The most distinct descriptor values kept parsed before the cache starts over. */
const PARSED_DESCRIPTORS_MAX = 256;

/** Whether a task job was taken by a worker before this pickup (stalled back, or handed back). */
function wasTakenBefore(job: Pick<Job, 'attemptsStarted' | 'stalledCounter'> | undefined): boolean {
  if (!job) return false;
  return (job.stalledCounter ?? 0) > 0 || (job.attemptsStarted ?? 1) > 1;
}

/** A registry heartbeat entry as a {@link WorkerHeartbeat} of `group`. */
function toWorkerHeartbeat(entry: RegistryEntry, group: string): WorkerHeartbeat {
  const parsed = parseHeartbeatValue(entry.raw);
  return {
    group,
    instanceId: entry.instance,
    lastBeatAt: parsed.lastBeatAt,
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
  };
}

/** SDK identity stamped into every descriptor this transport advertises (observability only). */
const SDK_NAME = '@dudousxd/nestjs-durable-transport-bullmq';

/**
 * Build this instance's handshake {@link WorkerDescriptor} (design §7.1) — the cross-ecosystem
 * advertisement a `node` aviary worker publishes so a polyglot control-plane can negotiate + route to
 * it. Byte-identical in shape to the adonis + python descriptors. `steps` are the handler names this
 * instance has `handle()`d; `capabilities` is the canonical v1 baseline this SDK guarantees.
 */
export function buildWorkerDescriptor(opts: {
  instanceId: string;
  steps: string[];
  workflows?: string[];
  /** What this instance announces it can EXECUTE (design §7.9). Omit for a pure step transport —
   *  this one consumes step queues, so it announces no workflows of its own. */
  registrations?: readonly WorkflowRegistration[] | undefined;
  startedAt: number;
  partition?: string | undefined;
  namespace?: string | undefined;
  sdkVersion?: string | undefined;
}): WorkerDescriptor {
  return describeWorker({
    instanceId: opts.instanceId,
    runtime: 'node',
    sdk: { name: SDK_NAME, version: opts.sdkVersion ?? '0' },
    steps: opts.steps,
    workflows: opts.workflows,
    registrations: opts.registrations,
    startedAt: opts.startedAt,
    partition: opts.partition,
    namespace: opts.namespace,
  });
}

/** The part of a BullMQ `Worker` this transport touches — also satisfied by the stand-in a deferred
 *  consumer gets until {@link BullMQTransport.startConsumers}. */
interface ConsumerLike {
  concurrency: number;
  on(event: 'failed', listener: (job: Job | undefined, error: Error) => void): unknown;
  close(): Promise<void>;
}

export interface BullMQTransportOptions {
  /**
   * ioredis connection options, an IORedis instance, or a `redis://` / `rediss://` URL (host, port,
   * credentials, db and TLS are read from it; query parameters are refused).
   */
  connection: ConnectionOptions | string;
  /**
   * Start with every point-to-point consumer parked — see {@link BullMQTransport.deferConsumers}.
   * Default `false`.
   */
  deferConsumers?: boolean;
  /**
   * Logical isolation partition suffixing every per-handler tasks queue this instance subscribes to
   * (via {@link tenantGroup}) — e.g. so several isolated worker pools can share one Redis without a
   * `handle()`d name colliding across pools. Optional: unset routes each handler to the bare
   * (sanitized) handler name, with no suffix.
   */
  partition?: string;
  /**
   * Route a dispatched `ctx.step`'s result back to the engine instance that dispatched it (the task's
   * `replyTo`), on a queue of its own, while that instance is alive: it holds the workflow body parked
   * on the step, so with several engines the result continues the body instead of replaying it on
   * whichever engine takes it off the shared results. An instance announces it is alive with a Redis
   * key it refreshes; once the key lapses (a crash, a scale-down, a shutdown), workers send its
   * results to the shared queue again and every transport moves what is left on its queue there, so
   * no result is lost. Default `true`. `false` neither consumes nor sends routed replies.
   */
  replyRouting?: boolean;
  /** How long an engine's alive key outlives its last refresh (refreshed every third of it). Default 15 s. */
  replyAliveTtlMs?: number;
  /** How often a transport looks for dead engines' reply queues to move to the shared results. Default 5 s. */
  replySweepMs?: number;
  /** How long a dead engine's emptied reply queue is still watched before it is forgotten. Default 90 s. */
  replyDrainIdleMs?: number;
  /** Key prefix namespacing the durable queues. Defaults to `durable`. */
  prefix?: string;
  /**
   * Logical deployment namespace, segmenting every queue/stream/key so the same Redis can host
   * multiple isolated deployments (e.g. per-developer `dev-alice`) without crosstalk. Unset or
   * `"default"` keeps names BYTE-IDENTICAL to the un-namespaced scheme (production is unchanged); any
   * other value inserts a `-<namespace>` segment after the prefix — see the cross-SDK naming rule on
   * {@link BullMQTransport}. Construction-time ONLY, an explicit whole-deployment isolation knob:
   * the engine never infers it, and per-run TENANT routing is a different axis entirely (group
   * suffixes — `<name>@<tenant>` — on this transport's own prefix; see `tenantGroup`).
   */
  namespace?: string;
  /** Stable id for this worker process in heartbeats. Defaults to `ts-<hostname>-<pid>`. */
  instanceId?: string;
  /**
   * How long (ms) a step's handler runs before this worker announces the attempt's start to the
   * engine (a `step-starts` job the engine records on the step: its `startedAt` while it runs and a
   * `step.attempt.started` event). A step that settles sooner sends no start at all — its result
   * carries the same start time — which saves a queue job and an engine write per step. A job
   * taken before (stalled back by a worker that died, or handed back) announces at once, so an
   * interrupted attempt is still counted; an attempt whose worker dies within this window is not.
   * `0` announces every attempt before its handler runs (the behavior before 1.3). Default `1000`.
   */
  stepStartGraceMs?: number;
  /**
   * How many tasks this instance runs concurrently from its group's queue (the BullMQ Worker
   * concurrency). Defaults to 1 (one task at a time). Raise it so a fanned-out batch (e.g. the N
   * remote steps of a `gather`) executes in parallel instead of serially. Per worker process; total
   * parallelism is `concurrency × replicas`.
   *
   * Pass `'adaptive'` (or `{ mode:'adaptive', ... }`) to let an {@link AdaptiveController} self-tune
   * the limit (latency gradient + RAM brake + backpressure). The worker's live status rides its
   * heartbeat in both modes — see {@link BullMQTransport.groupHealth} → {@link WorkerHeartbeat.status}.
   */
  concurrency?: ConcurrencyOption;
  /**
   * How often (ms) the shared subscriber watchdog PINGs every pub/sub subscriber connection this
   * transport owns (`onControl`, `onHeartbeat`, `onRunReply`, `onTenantEvent`) to detect — and
   * recover from — a silent connection loss. A subscriber connection never WRITEs on its own (it
   * only ever receives PUBLISHed messages), so when a VPN/NAT/idle-timeout drops the underlying TCP
   * connection, ioredis has nothing that would surface the loss: no write ever fails, no timeout
   * ever fires, and the connection sits "subscribed" forever while the server's `PUBSUB NUMSUB`
   * already shows 0 — every control-plane call blocks until the process restarts. `PING` is legal in
   * subscriber mode; a rejection or timeout means the connection is dead, so we `disconnect(true)`
   * it — ioredis's `retryStrategy` reconnects and `autoResubscribe` (default `true`) resubscribes
   * every channel automatically. Pass `0` or `false` to disable the watchdog entirely (e.g. a
   * short-lived test where the interval would otherwise outlive the test). Default `30_000`; a
   * negative, NaN, infinite or above-2^31-1 value also falls back to the default.
   */
  pingIntervalMs?: number | false;
  /**
   * Wall-clock ceiling (ms) {@link BullMQTransport.close} gives the graceful BullMQ worker/queue
   * closes before it stops waiting on them and tears the Redis connections down anyway. Default
   * `5_000`. Pass `0` to skip the graceful wait entirely.
   *
   * This exists because a graceful `Worker.close()` does not always come back. It waits for the
   * current job AND for the blocking connection to be released, and if the worker is still coming
   * up — which is what a CPU-starved box (a 2-vCPU CI runner, a throttled container) produces — that
   * wait has no upper bound. Observed directly: across one run, 20 transports closed in 4-46ms
   * (median 5ms) and 3 sat in `close()` for 120s, which was simply where the probe gave up. The
   * distribution is bimodal, never in between — this is a wedge, not slowness, so no fixed budget
   * "usually" covers it.
   *
   * Escalating is not an option: BullMQ's `Worker.close()` memoizes its own promise
   * (`if (this.closing) return this.closing`), so a later `close(true)` returns the SAME pending
   * promise rather than forcing anything. Once a graceful close wedges, the only way out is to stop
   * awaiting it and drop the sockets — which is what the timeout does.
   *
   * ONE budget covers the whole close: the workers close first (a job finishing during shutdown
   * publishes through a queue, so the queues must still be open), then the queues, which get only
   * what is left. Total wait is therefore about `closeTimeoutMs`, not twice it.
   */
  closeTimeoutMs?: number;
  /**
   * Wall-clock ceiling (ms) for a single step handler on THIS worker. A wedged handler — an await
   * that will never settle (dead connection swallowed by a wrapper stream, an external call with no
   * timeout) — otherwise holds its BullMQ job forever: the lock renews on a timer regardless of
   * progress, so the job is never reclaimed and the run waits until someone kills the process. When
   * set, a step still pending after `stepTimeoutMs` publishes a RETRYABLE failed StepResult (the
   * engine's durable retry re-dispatches it) and the orphaned handler promise is abandoned. Opt-in:
   * pick a value comfortably above your slowest legitimate step. Unset = no ceiling (previous
   * behavior).
   */
  stepTimeoutMs?: number;
  /**
   * The most step results this instance handles at once from the results queue, when above the
   * built-in 512. Results of one run are settled together and of different runs in parallel; the
   * engine still handles one run's results in order on this instance, so a run never gets two
   * concurrent turns from it. Rarely worth setting: the built-in value already keeps a wide fan's
   * results flowing.
   */
  resultConcurrency?: number;
  /**
   * Seconds each BullMQ worker of this transport blocks on an EMPTY queue before polling it again
   * (BullMQ `drainDelay`). A job added to the queue wakes the worker at once (BullMQ's marker), and a
   * delayed job's due time shortens the wait, so this only sets how often idle queues are re-polled:
   * each poll is a `BZPOPMIN` plus a `moveToActive` script, per queue, and an instance consumes one
   * queue per handler plus its own results, decisions and run queues. Closing a worker does not wait
   * for it. Default 30 (BullMQ's own default is 5); a non-finite or non-positive value falls back to
   * the default.
   */
  drainDelay?: number;
  /**
   * How often (ms) each BullMQ worker checks its queue for stalled jobs (BullMQ `stalledInterval`):
   * one script per queue per interval. Raising it lowers idle Redis load and delays the recovery of a
   * job whose worker died. Unset = BullMQ's default (30 s); a non-finite or non-positive value is
   * ignored.
   */
  stalledInterval?: number;
  /**
   * Where and how the worker registry (worker liveness, handshake descriptors, run-queue consumers)
   * is kept. It lives in ONE hash per prefix, `<prefix>-workers:instances`, one field per instance,
   * read with one `HGETALL` reused for 30 s by every reader of the process — the same layout as the
   * AdonisJS durable lib, so both fleets on one Redis see each other. The per-instance keys older
   * readers and writers use (`<prefix>-worker-heartbeat:*`, `<prefix>-worker-descriptor:*`) are
   * still written (`legacyWrites`) and read with a throttled SCAN (`legacyScan`) until turned off.
   * `connection` keeps the hashes on another connection (e.g. another db); every process of the
   * fleet must use the same one. The per-instance keys stay on `connection` of the transport.
   */
  workerRegistry?: WorkerRegistryOptions & { connection?: ConnectionOptions | string };
  /**
   * How step tasks are laid out on BullMQ queues.
   *
   * - `'per-handler'` (default): one queue, one BullMQ `Worker` and one blocking connection per
   *   handler (`<prefix>-tasks-<token>`). Understood by every SDK (AdonisJS, Python,
   *   `@dudousxd/durable-worker`).
   * - `'grouped'`: every handler of a partition shares ONE queue (`<prefix>-taskgroup`, or
   *   `<prefix>-taskgroup@<partition>`), consumed by one `Worker`; a job is routed to its handler by
   *   the routing token it carries (`group`). Idle polling, stalled checks and blocking connections
   *   no longer grow with the number of handlers. Each handler keeps its own concurrency limit
   *   through an in-process limiter. Same queue and job shape as the AdonisJS durable lib's grouped
   *   mode, so the two fleets can share it. Every process consuming a partition's grouped queue must
   *   register the handlers dispatched to it: a job for a handler the process lacks is handed back
   *   (delayed 10 s) for another process.
   *
   * Workflow tasks (`dispatchWorkflowTask`) stay on `<prefix>-tasks-<token>` in both modes: their
   * consumers on this side (`@dudousxd/durable-worker`, the Python worker) read per-handler queues.
   * Dispatchers and step consumers of a fleet must agree; see {@link taskQueueDrain} for switching.
   */
  taskQueues?: 'per-handler' | 'grouped';
  /**
   * While switching layouts, also consume the OTHER layout's queues of the handlers this process
   * serves, as long as they hold jobs: in `'grouped'` mode the per-handler `<prefix>-tasks-<token>`
   * queues (jobs dispatched by processes not yet switched, and delayed or stalled ones); in
   * `'per-handler'` mode the grouped queue (a rollback). A drain worker starts only for a queue that
   * has waiting, active, delayed, prioritized or paused jobs, and stops once it is empty. Each
   * interval costs one batched `EXISTS` over every such queue while they are all empty, plus one
   * `EXISTS` per queue once any holds jobs (to find which, and to watch each drained one). Default `true` with `'grouped'`, `false` with
   * `'per-handler'`. `{ intervalMs }` sets the check interval (default `60_000`).
   */
  taskQueueDrain?: boolean | { intervalMs?: number };
}

/** Default {@link BullMQTransportOptions.drainDelay}, in seconds. */
export const DEFAULT_DRAIN_DELAY_SECONDS = 30;

/** The control plane's redelivery count on a start-run job it re-enqueued (see `onStartRun`). */
const START_RUN_REDELIVERY = '__redelivery';
/** Redeliveries of one failing start-run before it is dropped and logged (~1h with the cap below). */
const START_RUN_MAX_REDELIVERIES = 60;
/** The longest wait between two redeliveries of a failing start-run. */
const START_RUN_MAX_DELAY_MS = 60_000;

/**
 * A queue-backed `Transport` over BullMQ/Redis — the path for true cross-process and
 * cross-language steps (e.g. a Python worker on the same queues). Steps are dispatched to a
 * queue named after their routing token (handler name, optionally partition-suffixed — see
 * {@link tenantGroup}); results come back on a shared results queue.
 *
 * Run one instance engine-side (consumes results) and one per worker process, registering a
 * `handle()` per handler name — each gets its OWN dedicated tasks queue/`Worker`, so a routing
 * token only one handler answers to never collides with another handler's queue. The wire payload
 * is the documented `RemoteTask`/`StepResult` JSON, so non-Node workers interoperate.
 */
export class BullMQTransport implements Transport, ControlPlane {
  private readonly connection: ConnectionOptions;
  private readonly partition: string | undefined;
  private readonly prefix: string;
  // Logical deployment namespace folded into every name via `#effectivePrefix()`. Construction-time
  // ONLY — an explicit deployment-isolation knob, never inferred: the engine does NOT push its
  // tenancy namespace onto transports (per-run tenant routing rides GROUP suffixes instead, the
  // cross-SDK canonical convention every worker runtime speaks).
  readonly #namespace: string | undefined;
  private readonly handlers = new Map<string, StepHandler>();
  private readonly queues = new Map<string, Queue>();
  // One BullMQ `Worker` per registered handler name (see `handle()`) with `taskQueues: 'per-handler'`;
  // the grouped layout's shared workers are in `groupedWorkers`.
  private readonly taskWorkers = new Map<string, ConsumerLike>();
  // --- Task queue layout (see `taskQueues` / `taskQueueDrain`) ---
  private readonly taskQueues: 'per-handler' | 'grouped';
  private readonly drainEnabled: boolean;
  private readonly drainIntervalMs: number;
  /** Per-token concurrency of grouped and drained jobs. Created on first use. */
  private limiter?: HandlerLimiter;
  /** `<handler>\n<token>` of every grouped registration (a re-registration only swaps the fn). */
  private readonly groupedHandlers = new Set<string>();
  /** Every routing token this process consumes (in either layout). */
  private readonly servedTokens = new Set<string>();
  /** The grouped task workers, by queue name, with the tokens each serves. */
  private readonly groupedWorkers = new Map<
    string,
    { worker: ConsumerLike; tokens: Set<string> }
  >();
  /** Workers draining the other layout's queues, by queue name (see `taskQueueDrain`). */
  private readonly drainWorkers = new Map<string, { worker: ConsumerLike; tokens: Set<string> }>();
  private drainTimer?: ReturnType<typeof setInterval> | undefined;
  private drainChecking = false;
  /** How many times each job id was handed back for its handler being at its limit. */
  private readonly overflowBounces = new Map<string, number>();
  /** Per token dispatched to a process that does not serve it: when it was last logged, and how many
   *  of its jobs were handed back since. */
  private readonly foreignReported = new Map<string, { at: number; since: number }>();
  /** Jobs waiting in-process for a handler slot, handed back at once by `close()`. */
  private readonly parkedJobs = new Map<Job, { lock: string | undefined; release: () => void }>();
  /** The last per-token depth read of each grouped queue (see `groupedSnapshot`). */
  private readonly groupedSnapshots = new Map<
    string,
    { at: number; read: Promise<GroupedSnapshot> }
  >();
  private resultsWorker?: ConsumerLike;
  private resultBatchesWorker?: ConsumerLike;
  // Step results waiting for the results-batch publish in flight to finish (see `publishResult`).
  private readonly resultsToBatch: Array<{
    result: StepResult;
    resolve: () => void;
    reject: (err: unknown) => void;
  }> = [];
  private publishingResultBatch = false;
  private resultBatchConsumers?: { consumed: boolean; at: number };
  private resultBatchConsumersRead: Promise<boolean> | undefined;
  // Every `onResult` handler — each gets every result (see `onResult`).
  private readonly resultHandlers = new Set<(result: StepResult) => Promise<void>>();
  private decisionsWorker?: ConsumerLike;
  // Every `onDecision` handler — each gets every decision (see `onDecision`).
  private readonly decisionHandlers = new Set<(decision: WorkflowDecision) => Promise<void>>();
  private stepEventsWorker?: ConsumerLike;
  private stepStartsWorker?: ConsumerLike;
  // Whether an engine consumes the step-starts queue, re-read at most every
  // RESULT_BATCH_CONSUMERS_TTL_MS (see `stepStartsConsumed`).
  private stepStartConsumers?: { consumed: boolean; at: number };
  private stepStartConsumersRead: Promise<boolean> | undefined;
  private startRunWorker?: ConsumerLike;
  private runRequestWorker?: ConsumerLike;
  // Deferred consumption (see `deferConsumers`): consumer starts parked until `startConsumers()`.
  private consumersDeferred = false;
  private readonly deferredStarts: Array<() => void> = [];
  // Consumers of the run queue (`onDispatchedRun`), one per call, each closed by its stop function.
  private readonly runWorkers = new Set<ConsumerLike>();
  // Liveness beats of those consumers (`onDispatchedRun`), cleared by their stop or by `close()`.
  private readonly runConsumerTimers = new Set<ReturnType<typeof setInterval>>();
  // Control plane runs over Redis pub/sub (not a queue): every instance gets every message, which
  // is what live-tail + cancellation need. Subscribe needs its own connection (it blocks the client).
  private controlPub?: Redis;
  private controlSub?: Redis;
  // Heartbeats also ride Redis pub/sub: a worker on the long-step path beats so the engine on
  // another pod keeps the liveness window open (the in-memory `timeoutMs` path).
  private heartbeatPub?: Redis;
  private heartbeatSub?: Redis;
  // RunReply is shared pub/sub (every tenant worker subscribes and filters by `requestId`), same
  // shape as control/heartbeat above.
  private runReplyPub?: Redis;
  private runReplySub?: Redis;
  // TenantEvent is PER-TENANT pub/sub: unlike control/heartbeat/runReply (one subscription for the
  // whole transport), `onTenantEvent` can be called for several tenants — or several times for the
  // same tenant — each getting its own dedicated subscriber connection so it can unsubscribe/close
  // independently via the returned unsubscribe fn. `close()` tears down whatever's left.
  private tenantEventPub?: Redis;
  private readonly tenantEventSubs = new Set<Redis>();
  // Worker liveness (distinct from the long-step `heartbeat()` pub/sub above): a TTL'd key refreshed
  // on a timer while this instance is acting as a worker, + a client for reading peers' keys.
  private readonly instanceId: string;
  private readonly stepStartGraceMs: number;
  private readonly concurrency: ConcurrencyOption | undefined;
  // The shared concurrency controller, created when this instance becomes a worker (`handle()`), or
  // lazily in fixed mode for the heartbeat status if a beat fires without one. Tracks inFlight + a
  // completion window across ALL per-handler task workers, snapshots the heartbeat status, and
  // (adaptive) re-tunes every entry in `taskWorkers`' concurrency.
  private workerController?: AdaptiveController;
  private workerHeartbeatTimer?: ReturnType<typeof setInterval>;
  private workerHeartbeatRedis?: Redis;
  /** The client of `workerRegistry.connection`, when set. */
  private registryRedis?: Redis;
  private readonly registryConnection: ConnectionOptions | undefined;
  /** See {@link BullMQTransportOptions.workerRegistry}. */
  private readonly registry: WorkerRegistry;
  // Per-handler heartbeat tokens beaten on the single shared `workerHeartbeatTimer` — one entry per
  // `handle()`d name (its `tenantGroup(sanitizeQueueToken(name), partition)` queue token).
  private readonly heartbeatTokens = new Set<string>();
  // Process start time (epoch ms), captured once. Part of the handshake descriptor's content hash —
  // a restart changes it, so the control-plane sees a new descriptorHash ETag and re-reads (§7.2).
  private readonly startedAt = Date.now();
  // Every pub/sub SUBSCRIBER connection this transport owns (control/heartbeat/runReply's single
  // subscription plus every per-tenant one in `tenantEventSubs`) — the shared ping watchdog below
  // iterates this set. PUBLISH-only connections (`controlPub`, `heartbeatPub`, …) are never added:
  // they actively write, so a dead connection surfaces on their next `publish()` instead of silently.
  private readonly subscribers = new Set<Redis>();
  /** Set when `close()` begins; a subscribe rejected after that is the expected disconnect. */
  private closed = false;
  private pingWatchdogTimer?: ReturnType<typeof setInterval>;
  private readonly pingIntervalMs: number | false;
  private readonly closeTimeoutMs: number;
  private readonly stepTimeoutMs: number | undefined;
  private readonly resultConcurrency: number;
  /** BullMQ `drainDelay` (s) and `stalledInterval` (ms) for every worker; see the options. */
  private readonly workerTiming: { drainDelay: number; stalledInterval?: number };
  // --- Reply routing (see `replyRouting`) ---
  private readonly replyRouting: boolean;
  private readonly replyAliveTtlMs: number;
  private readonly replySweepMs: number;
  private readonly replyDrainIdleMs: number;
  /** The engine instance this transport consumes routed replies for. */
  private replyId?: string;
  private replyWorker?: ConsumerLike;
  private replyRedisClient?: Redis;
  private replyBeatTimer?: ReturnType<typeof setInterval>;
  private replySweepTimer?: ReturnType<typeof setInterval>;
  private replySweeping = false;
  /** The sweep in flight, so `close()` waits for it before closing the drains it may open. */
  private replySweep?: Promise<void> | undefined;
  private readonly replyAliveCache = new Map<string, { alive: boolean; at: number }>();
  /** Routed results waiting for the batch in flight to their instance's queue, by queue. */
  private readonly replyOutboxes = new Map<
    string,
    {
      entries: { result: StepResult; resolve: (sent: boolean) => void }[];
      publishing: boolean;
    }
  >();
  /** Dead engines' reply queues this transport is moving to the shared results. */
  private readonly replyDrains = new Map<
    string,
    { worker: ConsumerLike; idleSince?: number | undefined }
  >();

  constructor(options: BullMQTransportOptions) {
    // A `redis://` string becomes options: BullMQ and the `{ ...connection }` spreads below would
    // read a bare string character by character and silently connect to 127.0.0.1:6379.
    this.connection = normalizeRedisConnection(options.connection) as ConnectionOptions;
    this.consumersDeferred = options.deferConsumers === true;
    this.partition = options.partition;
    this.prefix = options.prefix ?? 'durable';
    this.#namespace = options.namespace;
    this.instanceId = options.instanceId ?? `ts-${hostname()}-${process.pid}`;
    this.stepStartGraceMs = normalizeStepStartGrace(options.stepStartGraceMs);
    this.concurrency = options.concurrency;
    this.pingIntervalMs = normalizePingInterval(options.pingIntervalMs);
    this.closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
    this.stepTimeoutMs = options.stepTimeoutMs;
    this.replyRouting = options.replyRouting !== false;
    this.replyAliveTtlMs = options.replyAliveTtlMs ?? 15_000;
    this.replySweepMs = options.replySweepMs ?? 5_000;
    this.replyDrainIdleMs = options.replyDrainIdleMs ?? 90_000;
    const positive = (value: number | undefined): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0;
    this.workerTiming = {
      drainDelay: positive(options.drainDelay) ? options.drainDelay : DEFAULT_DRAIN_DELAY_SECONDS,
      ...(positive(options.stalledInterval) ? { stalledInterval: options.stalledInterval } : {}),
    };
    this.taskQueues = options.taskQueues === 'grouped' ? 'grouped' : 'per-handler';
    const drain = options.taskQueueDrain;
    this.drainEnabled = drain === undefined ? this.taskQueues === 'grouped' : drain !== false;
    const drainMs = typeof drain === 'object' ? drain.intervalMs : undefined;
    this.drainIntervalMs = positive(drainMs) ? drainMs : DEFAULT_DRAIN_CHECK_INTERVAL_MS;
    const registryConnection = options.workerRegistry?.connection;
    this.registryConnection =
      registryConnection === undefined
        ? undefined
        : (normalizeRedisConnection(registryConnection) as ConnectionOptions);
    this.registry = new WorkerRegistry({
      effPrefix: this.#effectivePrefix(),
      keys: () => this.workerRedis() as unknown as RegistryRedis,
      hashes: () => this.registryClient() as unknown as RegistryRedis,
      nonce: randomUUID().slice(0, 8),
      beatAt: (raw) => parseHeartbeatValue(raw).lastBeatAt,
      beatTtlMs: WORKER_HEARTBEAT_TTL_SECONDS * 1000,
      // Best-effort like every registry write: a failed walk keeps the previous one.
      onError: () => undefined,
      options: options.workerRegistry,
    });
    const results = options.resultConcurrency;
    this.resultConcurrency = Math.max(
      RESULT_CONSUMER_CONCURRENCY,
      results !== undefined && Number.isFinite(results) && results >= 1 ? Math.floor(results) : 1,
    );
  }

  /**
   * The prefix every name is built from, folding in the namespace per the cross-SDK rule: a set,
   * non-`"default"` namespace appends `-<namespace>`; otherwise the bare prefix (so the un-namespaced
   * and `"default"` schemes are byte-identical — production names never change). Keep ALL name
   * builders routed through this; a single direct `this.prefix` would split an engine from its workers.
   */
  #effectivePrefix(): string {
    return this.#namespace && this.#namespace !== 'default'
      ? `${this.prefix}-${this.#namespace}`
      : this.prefix;
  }

  /** `<effectivePrefix>-start-run` — the queue for tenant worker → control plane start-run requests. */
  #startRunName(): string {
    return `${this.#effectivePrefix()}-start-run`;
  }

  /**
   * `<effectivePrefix>-runs`, or `<effectivePrefix>-runs-<namespace>` for an engine scoped to one
   * namespace — the run queue every driving engine instance consumes ({@link dispatchRuns}).
   */
  #runsName(namespace: string | undefined): string {
    const base = `${this.#effectivePrefix()}-runs`;
    return namespace ? `${base}-${sanitizeQueueToken(namespace)}` : base;
  }

  /** `<effectivePrefix>-run-request` — the queue for tenant worker → control plane read/control
   *  requests ({@link RunRequest}). */
  #runRequestName(): string {
    return `${this.#effectivePrefix()}-run-request`;
  }

  /** The shared controller, lazily created. In `handle()` it's created with the configured
   *  `concurrency`; if a heartbeat beats before any handler registered, this seeds a minimal
   *  fixed-mode controller so the status payload is never empty. Idempotent. */
  private controller(): AdaptiveController {
    if (!this.workerController) {
      this.workerController = new AdaptiveController({
        ...(this.concurrency !== undefined ? { concurrency: this.concurrency } : {}),
        apply: (limit) => {
          for (const worker of this.taskWorkers.values()) worker.concurrency = limit;
          this.limiter?.setLimit(limit);
          for (const entry of [...this.groupedWorkers.values(), ...this.drainWorkers.values()]) {
            entry.worker.concurrency = groupedSlots(limit, entry.tokens.size);
          }
        },
      });
    }
    return this.workerController;
  }

  /**
   * Park every point-to-point consumer registered from now on — the task (`handle`), results,
   * decisions, step-events, start-run and run-request workers — until {@link startConsumers}, and
   * don't advertise this instance as a live worker meanwhile.
   *
   * WHY: a BullMQ `Worker` starts fetching the moment it is constructed, and these queues hand each
   * job to ONE consumer. A process that boots the module without being a worker — a CLI command, a
   * REPL, a migration or seed script — would otherwise compete with the real fleet: it claims jobs
   * it then dies holding (re-run after the stalled check) and takes results addressed to the
   * long-lived engines. Deferring makes such a process a pure producer: it still dispatches and
   * publishes; the jobs stay on the queues. Pub/sub subscriptions (heartbeats, control, run replies,
   * tenant events) are broadcast, take nothing from anyone, and are left alone.
   *
   * Call it before any consumer is registered (or pass `deferConsumers: true`); consumers already
   * started are not stopped.
   */
  deferConsumers(): void {
    this.consumersDeferred = true;
  }

  /** Start every consumer parked by {@link deferConsumers} and stop deferring. Idempotent; a no-op
   *  when consumption was never deferred. */
  startConsumers(): void {
    if (!this.consumersDeferred) return;
    this.consumersDeferred = false;
    for (const start of this.deferredStarts.splice(0)) start();
  }

  /** Run `start` now, or on {@link startConsumers} while consumption is deferred. */
  private whenConsuming(start: () => void): void {
    if (this.consumersDeferred) this.deferredStarts.push(start);
    else start();
  }

  /**
   * A BullMQ `Worker`, unless consumption is deferred: then a stand-in that records `failed`
   * listeners and `concurrency` assignments and builds the real worker — replaying both — on
   * {@link startConsumers}. `close()` on a never-started stand-in is a no-op.
   */
  private makeWorker(
    name: string,
    processor: (job: Job, lock?: string) => Promise<unknown>,
    opts: { concurrency?: number } = {},
  ): ConsumerLike {
    const build = (concurrency: number | undefined): Worker =>
      new Worker(name, processor, {
        connection: this.workerConnection(),
        ...this.workerTiming,
        ...(concurrency !== undefined ? { concurrency } : {}),
      });
    if (!this.consumersDeferred) return build(opts.concurrency);
    const listeners: Array<(job: Job | undefined, error: Error) => void> = [];
    let real: Worker | undefined;
    let closed = false;
    let concurrency = opts.concurrency;
    const standIn: ConsumerLike = {
      get concurrency() {
        return real ? real.concurrency : (concurrency ?? 1);
      },
      set concurrency(limit: number) {
        if (real) real.concurrency = limit;
        else concurrency = limit;
      },
      on: (_event, listener) => {
        if (real) real.on('failed', listener);
        else listeners.push(listener);
        return standIn;
      },
      close: async () => {
        closed = true;
        await real?.close();
      },
    };
    this.deferredStarts.push(() => {
      if (closed) return;
      real = build(concurrency);
      for (const listener of listeners) real.on('failed', listener);
    });
    return standIn;
  }

  // BullMQ queue names must not contain ':' (its Redis key separator), so use '-'. `routingToken` is
  // already the FINAL token (a `sanitizeQueueToken`d handler name, optionally `tenantGroup`-suffixed
  // with a partition) — callers compute it, this just folds in the effective prefix.
  private tasksName(routingToken: string): string {
    return `${this.#effectivePrefix()}-tasks-${routingToken}`;
  }

  /**
   * `<prefix>-taskgroup` (or `<prefix>-taskgroup@<partition>`, the partition being the part of the
   * token after its last `@`): the ONE task queue every handler of a partition shares with
   * `taskQueues: 'grouped'`. CROSS-SDK: the AdonisJS durable lib's grouped queue name. It never
   * matches a per-handler `-tasks-<token>` name, so both layouts can live side by side while one
   * drains into the other.
   */
  private groupedTasksName(routingToken: string): string {
    const at = routingToken.lastIndexOf('@');
    const base = `${this.#effectivePrefix()}-taskgroup`;
    return at === -1 ? base : `${base}@${routingToken.slice(at + 1)}`;
  }

  /**
   * The step task queue layout this transport dispatches to and consumes (`taskQueues`), and whether
   * it also drains the other layout's queues (`taskQueueDrain`). A co-located worker reads it to tell
   * whether its own per-handler consumer already covers the queues a step is dispatched to.
   */
  get taskQueueLayout(): { queues: 'per-handler' | 'grouped'; drain: boolean } {
    return { queues: this.taskQueues, drain: this.drainEnabled };
  }

  /** The queue a routing token's step tasks go to in this transport's layout. */
  private taskQueueName(routingToken: string): string {
    return this.taskQueues === 'grouped'
      ? this.groupedTasksName(routingToken)
      : this.tasksName(routingToken);
  }

  /**
   * A `@tenant`-suffixed routing token follows the OPERATOR convention: tenant workers (the Python
   * SDK, the TS `role: 'tenant'` worker) subscribe `<name>@<tenant>` queues under the BARE prefix.
   * Enqueueing such a token under a NAMESPACED prefix (`durable-<ns>-tasks-<name>@<tenant>`) is a
   * double encoding of the tenant axis — no worker anywhere subscribes that queue, so the task would
   * park invisibly forever (the exact black hole that hid a misrouted remote `processing` workflow).
   * Refuse loudly instead: the engine's dispatch failover (TransportPool) moves on to the next
   * transport in the pool, so a control plane that pairs a namespaced transport with a bare-prefix
   * one (`new BullMQTransport({ connection, namespace: 'default' })`) routes these tokens correctly.
   */
  #assertRoutableToken(routingToken: string): void {
    const ns = this.#namespace;
    if (ns && ns !== 'default' && routingToken.includes('@')) {
      throw new Error(
        `routing token "${routingToken}" carries a tenant suffix, but this transport is namespaced "${ns}" (keys live under "${this.prefix}-${ns}-*") — tenant-suffixed groups follow the operator convention and live on the BARE prefix. Add a bare-prefix transport to the pool (e.g. new BullMQTransport({ connection, namespace: 'default' })) so dispatch fails over to it, or unset the tenant on this deployment.`,
      );
    }
  }
  private resultsName(): string {
    return `${this.#effectivePrefix()}-results`;
  }

  /**
   * The queue of step-result batches: one job carries many results. A separate queue from
   * {@link resultsName}, which only engines that read batches consume, so an engine that reads one
   * result per job never receives a batch.
   */
  private resultBatchesName(): string {
    return `${this.#effectivePrefix()}-results-batch`;
  }

  /** Workers require `maxRetriesPerRequest: null`; preserve a passed-in IORedis instance as-is. */
  private workerConnection(): ConnectionOptions {
    if (this.connection && typeof this.connection === 'object' && !('options' in this.connection)) {
      return { ...this.connection, maxRetriesPerRequest: null };
    }
    return this.connection;
  }

  private queue(name: string): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, { connection: this.connection });
      this.queues.set(name, queue);
    }
    return queue;
  }

  /** Job options shared by step/workflow dispatch — adds a translated `priority` only when set. */
  private jobOptions(priority?: number): {
    removeOnComplete: true;
    removeOnFail: true;
    priority?: number;
  } {
    const brokerPriority = toBrokerPriority(priority);
    return {
      removeOnComplete: true,
      removeOnFail: true,
      ...(brokerPriority != null ? { priority: brokerPriority } : {}),
    };
  }

  /** `task.group` already carries the FINAL routing token (`tenantGroup(sanitizeQueueToken(name),
   *  partition)`), computed upstream by the engine — this targets that handler's dedicated queue. */
  async dispatch(task: RemoteTask): Promise<void> {
    this.#assertRoutableToken(task.group);
    await this.queue(this.taskQueueName(task.group)).add('task', task, this.taskJobOptions(task));
  }

  /**
   * {@link dispatch} for many tasks: `addBulk` calls of {@link RUNS_BULK_CHUNK} jobs per queue, a
   * few of them in flight at once.
   */
  async dispatchMany(tasks: RemoteTask[]): Promise<void> {
    const byGroup = new Map<string, RemoteTask[]>();
    for (const task of tasks) {
      this.#assertRoutableToken(task.group);
      const grouped = byGroup.get(task.group);
      if (grouped) grouped.push(task);
      else byGroup.set(task.group, [task]);
    }
    for (const [group, grouped] of byGroup) {
      const queue = this.queue(this.taskQueueName(group));
      const chunks: RemoteTask[][] = [];
      for (let at = 0; at < grouped.length; at += RUNS_BULK_CHUNK) {
        chunks.push(grouped.slice(at, at + RUNS_BULK_CHUNK));
      }
      for (let at = 0; at < chunks.length; at += TASK_BULKS_IN_FLIGHT) {
        await Promise.all(
          chunks.slice(at, at + TASK_BULKS_IN_FLIGHT).map((chunk) =>
            queue.addBulk(
              chunk.map((task) => ({
                name: 'task',
                data: task,
                opts: this.taskJobOptions(task),
              })),
            ),
          ),
        );
      }
    }
  }

  private taskJobOptions(task: RemoteTask) {
    return {
      ...this.jobOptions(task.priority),
      // Retain a FAILED task job's payload (age-bounded) instead of deleting it. A worker that
      // crashes/stalls has its job failed by a PEER worker's stalled-check, and BullMQ's
      // `removeOnFail: true` Lua path deletes the job hash in the SAME transaction it emits `failed`
      // — leaving the terminal-failure bridge (see `handle()`) no `RemoteTask` to rebuild a
      // StepResult from. Keeping it briefly lets the bridge settle the run's `pending` checkpoint
      // (and doubles as failure forensics); BullMQ GCs it after the window.
      removeOnFail: { age: TASK_FAILED_RETENTION_SECONDS },
    };
  }

  private decisionsName(): string {
    return `${this.#effectivePrefix()}-decisions`;
  }

  /** engine → workflow worker: a WorkflowTask on the workflow's dedicated task queue (same queue a
   *  Python workflow worker consumes via `<prefix>-tasks-<routing-token>`). The decision comes back
   *  on `<prefix>-decisions`. */
  async dispatchWorkflowTask(task: WorkflowTask): Promise<void> {
    this.#assertRoutableToken(task.group);
    await this.queue(this.tasksName(task.group)).add('workflow', task, {
      ...this.jobOptions(task.priority),
      // Keyed by the turn, so `workflowTaskState` can find the job again.
      jobId: workflowTaskJobId(task.taskId),
    });
  }

  /**
   * Where BullMQ has the workflow task `taskId` dispatched on `group`: `'queued'` while it waits and
   * no worker ever started it, `'taken'` once one did (active, or stalled back to the queue for
   * redelivery), `'unknown'` once the job is gone (finished, failed, or never added here).
   */
  async workflowTaskState(group: string, taskId: string): Promise<WorkflowTaskState> {
    this.#assertRoutableToken(group);
    const job = await this.queue(this.tasksName(group)).getJob(workflowTaskJobId(taskId));
    if (!job) return 'unknown';
    const started =
      job.processedOn != null || (job.attemptsStarted ?? 0) > 0 || (job.stalledCounter ?? 0) > 0;
    if (started) return 'taken';
    const state = await job.getState();
    return state === 'waiting' || state === 'prioritized' || state === 'delayed'
      ? 'queued'
      : 'unknown';
  }

  /**
   * workflow worker → engine: consume replayed decisions. Starts the consumer on first call; EVERY
   * handler registered gets every decision (each engine sharing this transport applies it durably by
   * run id and ignores a turn it isn't awaiting). Keeping only the first handler silently dropped the
   * decisions of every later subscriber.
   */
  onDecision(handler: (decision: WorkflowDecision) => Promise<void>): void {
    this.decisionHandlers.add(handler);
    if (this.decisionsWorker) return;
    this.decisionsWorker = this.makeWorker(this.decisionsName(), async (job) => {
      const decision = job.data as WorkflowDecision;
      // Every handler, concurrently, and ALL settle before a failure fails (and redelivers) the job:
      // with `Promise.all` the redelivery started while the other handlers were still running, so
      // they ran again concurrently with themselves, and only the first failure was reported. The
      // extra failures are logged; the first is rethrown so BullMQ retries (safe: the engine applies
      // a decision at most once, fenced by its task id).
      const settled = await Promise.allSettled([...this.decisionHandlers].map((h) => h(decision)));
      const failures = settled.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      if (failures.length === 0) return;
      for (const err of failures.slice(1)) {
        console.warn(
          `[nestjs-durable] bullmq decision handler failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      throw failures[0];
    });
  }

  private stepEventsName(): string {
    return `${this.#effectivePrefix()}-step-events`;
  }

  /** workflow worker → engine: stream a local step's lifecycle. Point-to-point on its own queue, so a
   *  single engine instance consumes each event and checkpoints it once (no cross-pod duplicate writes). */
  async dispatchStepEvent(event: WorkflowStepEvent): Promise<void> {
    await this.queue(this.stepEventsName()).add('stepEvent', event, {
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /** engine ← workflow worker: consume streamed step lifecycle events. Starts the consumer on first call. */
  onStepEvent(handler: (event: WorkflowStepEvent) => Promise<void>): void {
    if (this.stepEventsWorker) return;
    this.stepEventsWorker = this.makeWorker(this.stepEventsName(), (job) =>
      handler(job.data as WorkflowStepEvent),
    );
  }

  private stepStartsName(): string {
    return `${this.#effectivePrefix()}-step-starts`;
  }

  /**
   * worker → engine: an attempt of a step began (see {@link StepStart}). Point-to-point on its own
   * queue, so one engine instance records each start. Sent only while an engine consumes the queue
   * (an engine from before step starts, or none at all, would leave the jobs to pile up).
   */
  async publishStepStart(start: StepStart): Promise<void> {
    if (!(await this.stepStartsConsumed())) return;
    await this.queue(this.stepStartsName()).add('stepStart', start, {
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /** engine ← worker: consume step starts. Starts the consumer on first call. */
  onStepStart(handler: (start: StepStart) => Promise<void>): void {
    if (this.stepStartsWorker) return;
    this.stepStartsWorker = this.makeWorker(this.stepStartsName(), (job) =>
      handler(job.data as StepStart),
    );
  }

  /**
   * Whether an engine consumes the step-starts queue: this instance's own consumer, else a live
   * BullMQ worker on it, re-read at most every {@link RESULT_BATCH_CONSUMERS_TTL_MS}. A failed read
   * answers no, so the start is not announced.
   */
  private async stepStartsConsumed(): Promise<boolean> {
    if (this.stepStartsWorker) return true;
    const known = this.stepStartConsumers;
    if (known && Date.now() - known.at < RESULT_BATCH_CONSUMERS_TTL_MS) return known.consumed;
    this.stepStartConsumersRead ??= Promise.resolve()
      .then(() => this.queue(this.stepStartsName()).getWorkersCount())
      .then(
        (count) => count > 0,
        () => false,
      )
      .then((consumed) => {
        this.stepStartConsumers = { consumed, at: Date.now() };
        this.stepStartConsumersRead = undefined;
        return consumed;
      });
    return this.stepStartConsumersRead;
  }

  /**
   * Register a step handler (worker side). With `taskQueues: 'per-handler'` (the default) it starts a
   * DEDICATED task consumer for `name` on first registration — one BullMQ `Worker` per handler name,
   * each on its own `tasksName` queue (via {@link tenantGroup}/{@link sanitizeQueueToken}). With
   * `'grouped'` the handler joins its partition's shared queue and worker instead (see
   * `ensureGroupedWorker`). Re-registering an already-`handle()`d name just swaps the handler fn; its
   * worker is untouched.
   */
  handle(name: string, fn: StepHandler, partition?: string | undefined): void {
    this.handlers.set(name, fn);
    if (this.taskWorkers.has(name)) return;
    const controller = this.controller();
    // A per-registration `partition` overrides this instance's own: a tenant-scoped control plane
    // shares ONE transport for dispatch AND for serving its handlers, and its handlers must subscribe
    // the `<name>@<tenant>` token its engine dispatches to. Omitted → the constructor partition.
    const routingToken = tenantGroup(sanitizeQueueToken(name), partition ?? this.partition);
    if (this.taskQueues === 'grouped') {
      this.ensureGroupedWorker(name, routingToken);
      return;
    }
    this.servedTokens.add(routingToken);
    const worker = this.makeWorker(
      this.tasksName(routingToken),
      (job) => this.runTask(job.data, job),
      {
        concurrency: controller.initialLimit,
      },
    );
    // Terminal-failure bridge. A task job reaching a TERMINAL `failed` state is ALWAYS an
    // INFRASTRUCTURE failure, never a handler business error: `runStepHandler` catches every handler
    // throw and `runTask` publishes a failed StepResult for it (so the job SUCCEEDS). `failed` fires
    // only for a worker crash / stalled-count exhaustion / an unexpected throw in `runTask` (e.g. a
    // Redis publish failure) — none of which produce a StepResult, so without this the run hangs on
    // its `pending` checkpoint forever. We bridge that back into a synthetic failed StepResult so the
    // engine settles the checkpoint and its durable retry re-dispatches the step.
    //
    // We use the Worker `'failed'` listener over a separate `QueueEvents('failed')`. BullMQ's
    // stalled-check runs ON a live Worker and emits `failed` WITH the (re-fetched) job, whereas
    // `QueueEvents('failed')` carries only a jobId — and by then the failed job's hash has been GC'd
    // (see `dispatch()`'s `removeOnFail`), so QueueEvents could not recover the `RemoteTask` to
    // rebuild the result. A PEER replica's Worker fails a CRASHED worker's stalled job, so this
    // listener still fires cross-process. Cleanup is inherent: the listener rides the per-handler
    // Worker, which `close()` already tears down (no new connection/QueueEvents to leak).
    //
    // Residual gap: if the SOLE worker crashes and never restarts, no stalled-check ever runs, so
    // nothing — Worker OR QueueEvents — can settle it; that needs an external liveness monitor.
    this.bridgeFailures(worker);
    this.taskWorkers.set(name, worker);
    // Once consuming (now, or on `startConsumers()` when deferred — a parked process must not be
    // advertised as a live worker): start the shared control loop (idempotent across handlers; only
    // adaptive mode runs one, re-tuning every `taskWorkers` entry's concurrency) and stamp this
    // instance's liveness heartbeat for `routingToken`.
    this.whenConsuming(() => {
      controller.start();
      this.startWorkerHeartbeat(routingToken);
      this.startDrainChecks();
    });
  }

  /** The terminal-failure bridge of a task worker (see {@link handle}). */
  private bridgeFailures(worker: ConsumerLike): void {
    worker.on('failed', (job, error) => {
      const identity = failedTaskIdentity(job?.data);
      if (!identity) return; // payload already GC'd or malformed — nothing safe to publish
      void this.bridgeTaskFailure(identity, job?.failedReason ?? error.message ?? 'unknown');
    });
  }

  private handlerLimiter(): HandlerLimiter {
    this.limiter ??= new HandlerLimiter(this.controller().limit);
    return this.limiter;
  }

  /**
   * `taskQueues: 'grouped'`: serve `routingToken` from its partition's shared queue. The queue's one
   * worker is created with the first token and sized by {@link groupedSlots}, so every handler can
   * run its full limit even while each other handler has a limit's worth of jobs waiting in-process;
   * the {@link HandlerLimiter} keeps each handler at its own limit.
   */
  private ensureGroupedWorker(name: string, routingToken: string): void {
    const marker = `${name}\n${routingToken}`;
    if (this.groupedHandlers.has(marker)) return;
    this.groupedHandlers.add(marker);
    const controller = this.controller();
    const limiter = this.handlerLimiter();
    this.servedTokens.add(routingToken);
    const queueName = this.groupedTasksName(routingToken);
    let entry = this.groupedWorkers.get(queueName);
    if (!entry) {
      const worker = this.makeWorker(queueName, (job, lock) => this.runGroupedJob(job, lock), {
        concurrency: groupedSlots(limiter.limit, 1),
      });
      this.bridgeFailures(worker);
      entry = { worker, tokens: new Set() };
      this.groupedWorkers.set(queueName, entry);
    }
    entry.tokens.add(routingToken);
    entry.worker.concurrency = groupedSlots(limiter.limit, entry.tokens.size);
    this.whenConsuming(() => {
      controller.start();
      this.startWorkerHeartbeat(routingToken);
      this.startDrainChecks();
    });
  }

  /** Whether this process serves the step a task job is for (handler name + routing token). */
  private servesTask(data: unknown): boolean {
    if (typeof data !== 'object' || data === null) return false;
    const { name, group } = data as { name?: unknown; group?: unknown };
    return (
      typeof name === 'string' &&
      typeof group === 'string' &&
      this.handlers.has(name) &&
      this.servedTokens.has(group)
    );
  }

  /**
   * The processor of a grouped (or drained) task queue. A job is routed by the routing token in
   * `data.group`:
   * - a step this process does not serve: handed back, delayed {@link FOREIGN_HANDBACK_MS}, for a
   *   process that does (no attempt is counted);
   * - a handler under its limit: runs now;
   * - a handler at its limit: waits in-process for a slot, up to one limit's worth of waiters per
   *   handler; beyond that the job is handed back with a delay that grows each time, so one
   *   handler's backlog cannot fill every slot of the shared worker and starve the others.
   */
  private async runGroupedJob(job: Job, lock: string | undefined): Promise<void> {
    const group = (job.data as { group?: unknown } | null | undefined)?.group;
    if (typeof group !== 'string') return this.runTask(job.data, job);
    if (!this.servesTask(job.data)) {
      this.reportForeign(group);
      return this.handBack(job, lock, FOREIGN_HANDBACK_MS);
    }
    const limiter = this.handlerLimiter();
    if (!limiter.tryAcquire(group)) {
      if (limiter.waiting(group) >= limiter.limit) {
        return this.handBack(job, lock, this.overflowDelay(job, group));
      }
      // Wait for one of the handler's slots. `close()` hands a waiting job back at once.
      const slot = limiter.acquire(group);
      let handedBack!: () => void;
      const released = new Promise<'released'>((resolve) => {
        handedBack = () => resolve('released');
      });
      this.parkedJobs.set(job, { lock, release: handedBack });
      try {
        if ((await Promise.race([slot.ready, released])) === 'released') {
          slot.cancel();
          throw new DelayedError();
        }
      } finally {
        this.parkedJobs.delete(job);
      }
    }
    if (job.id !== undefined) this.overflowBounces.delete(job.id);
    const startedAt = performance.now();
    try {
      await this.runTask(job.data, job);
    } finally {
      limiter.release(group, performance.now() - startedAt);
    }
  }

  /**
   * Log a job for a token this process does not serve, at most once per {@link FOREIGN_LOG_MS} per
   * token with the count handed back since: a token nothing serves (a typo'd handler name) bounces
   * forever, and must keep showing up rather than go quiet after one line.
   */
  private reportForeign(group: string): void {
    const now = Date.now();
    const last = this.foreignReported.get(group);
    if (last && now - last.at < FOREIGN_LOG_MS) {
      last.since += 1;
      return;
    }
    const again = last ? ` (${last.since + 1} handed back since the last report)` : '';
    this.foreignReported.set(group, { at: now, since: 0 });
    console.warn(
      `[nestjs-durable] a '${group}' task reached a process that does not serve it on the grouped task queue; handing it back for another process${again}. Every process consuming a partition's grouped queue must register the same handlers.`,
    );
  }

  /** Put an active job back on its queue, delayed `delayMs`, without counting an attempt. */
  private async handBack(job: Job, lock: string | undefined, delayMs: number): Promise<never> {
    await job.moveToDelayed(Date.now() + delayMs, lock);
    // BullMQ: the job was moved by the processor itself, so the worker neither completes nor fails it.
    throw new DelayedError();
  }

  /**
   * How long a job of a handler at its limit waits before it is offered again: the handler's mean
   * job duration (at least {@link OVERFLOW_MIN_DELAY_MS}, {@link OVERFLOW_DEFAULT_DELAY_MS} before one
   * finished), doubled for each earlier hand-back of the same job, at most {@link OVERFLOW_MAX_DELAY_MS}.
   */
  private overflowDelay(job: Job, token: string): number {
    const id = job.id;
    const bounces = id === undefined ? 0 : (this.overflowBounces.get(id) ?? 0);
    if (id !== undefined) {
      this.overflowBounces.delete(id);
      this.overflowBounces.set(id, bounces + 1);
      if (this.overflowBounces.size > OVERFLOW_BOUNCES_MAX) {
        const oldest = this.overflowBounces.keys().next().value;
        if (oldest !== undefined) this.overflowBounces.delete(oldest);
      }
    }
    const base = Math.max(
      OVERFLOW_MIN_DELAY_MS,
      this.limiter?.averageMs(token) ?? OVERFLOW_DEFAULT_DELAY_MS,
    );
    return Math.min(OVERFLOW_MAX_DELAY_MS, base * 2 ** Math.min(bounces, 16));
  }

  // --- Draining the other layout's task queues (see `taskQueueDrain`) ---

  /** Start the periodic drain check (once); the first runs on the next macrotask so a burst of
   *  `handle()` calls is checked together. */
  private startDrainChecks(): void {
    if (!this.drainEnabled || this.drainTimer || this.closed) return;
    const tick = (): void => {
      if (this.drainChecking || this.closed) return;
      this.drainChecking = true;
      void this.checkDrains()
        .catch((err: unknown) => {
          console.warn(
            `[nestjs-durable] task queue drain check failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        })
        .finally(() => {
          this.drainChecking = false;
        });
    };
    this.drainTimer = setInterval(tick, this.drainIntervalMs);
    this.drainTimer.unref?.();
    setTimeout(tick, 0).unref?.();
  }

  /** The other layout's queue of each served token, with the tokens it carries. */
  private otherLayoutQueues(): Map<string, Set<string>> {
    const queues = new Map<string, Set<string>>();
    for (const token of this.servedTokens) {
      const name =
        this.taskQueues === 'grouped' ? this.tasksName(token) : this.groupedTasksName(token);
      const tokens = queues.get(name);
      if (tokens) tokens.add(token);
      else queues.set(name, new Set([token]));
    }
    return queues;
  }

  /**
   * One drain check: stop the drain workers whose queue is empty, then look at every other queue
   * with ONE `EXISTS` over their work keys (chunked) and, only when something exists, find which
   * queues hold jobs and start a drain worker on each.
   */
  private async checkDrains(): Promise<void> {
    const client = this.workerRedis();
    const queues = this.otherLayoutQueues();
    for (const [name, entry] of [...this.drainWorkers]) {
      if (this.closed) return;
      const tokens = queues.get(name);
      if (tokens) {
        entry.tokens = tokens;
        entry.worker.concurrency = groupedSlots(this.handlerLimiter().limit, tokens.size);
      }
      if ((await client.exists(...queueWorkKeys(name))) > 0) continue;
      this.drainWorkers.delete(name);
      await closeConsumer(entry.worker);
    }
    const idle = [...queues.keys()].filter((name) => !this.drainWorkers.has(name));
    if (idle.length === 0) return;
    const keys = idle.flatMap((name) => queueWorkKeys(name));
    let found = 0;
    for (let at = 0; at < keys.length && found === 0; at += DRAIN_EXISTS_CHUNK) {
      found += await client.exists(...keys.slice(at, at + DRAIN_EXISTS_CHUNK));
    }
    if (found === 0) return;
    for (const name of idle) {
      if (this.closed) return;
      if ((await client.exists(...queueWorkKeys(name))) === 0) continue;
      // close() collects the workers it stops when it starts: never add one after that.
      if (this.closed) return;
      const tokens = queues.get(name) as Set<string>;
      const worker = this.makeWorker(name, (job, lock) => this.runGroupedJob(job, lock), {
        concurrency: groupedSlots(this.handlerLimiter().limit, tokens.size),
      });
      this.bridgeFailures(worker);
      this.drainWorkers.set(name, { worker, tokens });
    }
  }

  /** Hand every job waiting for a handler slot back to its queue, due now (no attempt counted). */
  private async handBackParkedJobs(): Promise<void> {
    const parked = [...this.parkedJobs];
    this.parkedJobs.clear();
    await Promise.allSettled(
      parked.map(async ([job, { lock, release }]) => {
        try {
          await job.moveToDelayed(Date.now(), lock);
        } catch {
          // Lock lost or Redis gone: BullMQ's stalled check redelivers it.
        }
        release();
      }),
    );
  }

  /** The queues this transport is draining right now (for tests and diagnostics). */
  get drainingQueues(): string[] {
    return [...this.drainWorkers.keys()];
  }

  /** This instance's live handshake descriptor: its `handle()`d step names + the v1 capability
   *  baseline. Rebuilt each beat so a handler registered after the timer started is advertised. */
  private buildDescriptor(): WorkerDescriptor {
    return buildWorkerDescriptor({
      instanceId: this.instanceId,
      steps: [...this.handlers.keys()],
      startedAt: this.startedAt,
      partition: this.partition,
      namespace: this.#namespace,
    });
  }

  /** Lazily-created standalone client for the per-instance worker keys (writes + the compatibility
   *  walk), reused so a worker doesn't open a fresh connection per beat/read. */
  private workerRedis(): Redis {
    if (!this.workerHeartbeatRedis) this.workerHeartbeatRedis = this.redis();
    return this.workerHeartbeatRedis;
  }

  /** The client the registry hashes live on: `workerRegistry.connection`, else {@link workerRedis}. */
  private registryClient(): Redis {
    if (!this.registryConnection) return this.workerRedis();
    if (!this.registryRedis) {
      const c = this.registryConnection;
      this.registryRedis =
        c instanceof Redis
          ? c.duplicate()
          : new Redis({
              keepAlive: DEFAULT_KEEPALIVE_MS,
              ...(c as Omit<RedisOptions, 'replyMapping'>),
            });
    }
    return this.registryRedis;
  }

  /**
   * Advertise EVERY `handle()`d name's liveness and descriptor on ONE shared interval until
   * `close()`: one write of this instance's field in the registry hash per beat, whatever the number
   * of handlers, plus the per-instance keys older readers read when those are due (see
   * {@link BullMQTransportOptions.workerRegistry}). Each handler name keeps its own token, so
   * `groupHealth`/`listWorkerGroups` still resolve liveness per per-handler queue. Best-effort: a
   * failed refresh is swallowed (the entry then expires, and that gap is itself the signal). A newly
   * added token beats immediately so a freshly-registered handler is visible without waiting a full
   * interval, and this process's own reads see it at once.
   */
  private startWorkerHeartbeat(routingToken: string): void {
    const controller = this.controller();
    const beat = (forced: readonly string[]) => {
      // Two-tier handshake advertisement (design §7.2): the cheap compact beat carries the descriptor
      // ETag, and the full descriptor is published next to it. Both share the heartbeat TTL, so a
      // dead worker's descriptor expires alongside its liveness.
      const descriptor = this.buildDescriptor();
      const tokens = [...this.heartbeatTokens];
      // Value is `{ts,status,descriptorHash}` JSON (was a bare ms timestamp); readers accept all forms.
      const value = JSON.stringify({
        ts: Date.now(),
        status: controller.snapshot(),
        descriptorHash: descriptorHash(descriptor),
      });
      const write = (kind: 'heartbeats' | 'descriptors', v: string, force: readonly string[]) =>
        Promise.all([
          this.registry.advertise({
            instance: this.instanceId,
            kind,
            tokens: tokens.filter((t) => !force.includes(t)),
            value: v,
            ttlSeconds: WORKER_HEARTBEAT_TTL_SECONDS,
          }),
          force.length > 0
            ? this.registry.advertise({
                instance: this.instanceId,
                kind,
                tokens: force,
                value: v,
                ttlSeconds: WORKER_HEARTBEAT_TTL_SECONDS,
                force: true,
              })
            : undefined,
        ]);
      // A changed descriptor (a new step) is rewritten for every token at once, not on the next
      // interval: a reader keeps whichever copy it meets first.
      void Promise.all([
        write('heartbeats', value, forced),
        write('descriptors', JSON.stringify(descriptor), []),
      ]).catch(() => {});
    };
    if (!this.heartbeatTokens.has(routingToken)) {
      this.heartbeatTokens.add(routingToken);
      beat([routingToken]);
    }
    if (this.workerHeartbeatTimer) return;
    this.workerHeartbeatTimer = setInterval(() => beat([]), WORKER_HEARTBEAT_INTERVAL_MS);
    // Don't keep the event loop alive just for the heartbeat (a worker should exit when idle-closing).
    this.workerHeartbeatTimer.unref?.();
  }

  /** Distinct routing tokens with a live worker heartbeat, from the shared registry read. */
  async listWorkerGroups(): Promise<string[]> {
    const { heartbeats } = await this.registry.entries(REGISTRY_READ_MAX_AGE_MS);
    const groups = new Set<string>();
    for (const { token } of heartbeats) if (token) groups.add(token);
    return [...groups];
  }

  async groupHealth(group: string): Promise<GroupHealth> {
    if (this.taskQueues === 'grouped') return this.groupedHealth(group);
    const [depth, liveWorkers] = await Promise.all([
      this.queueDepth(this.tasksName(group)),
      this.listLiveWorkers(group),
    ]);
    return { group, depth, liveWorkers };
  }

  private async queueDepth(name: string): Promise<number> {
    const counts = await this.queue(name).getJobCounts(
      'waiting',
      'active',
      'delayed',
      'prioritized',
    );
    return Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0);
  }

  /**
   * {@link groupHealth} with `taskQueues: 'grouped'`: the token's share of its partition's shared
   * queue, read from one sample of that queue's jobs that every token asking within
   * {@link GROUPED_SNAPSHOT_TTL_MS} reuses, plus what still waits on the token's own
   * `-tasks-<token>` queue (jobs of processes not yet switched while it drains, and workflow tasks,
   * which stay there), reported as `drainingDepth`. `queue` / `queueDepth` name the shared queue and
   * its total; `depthSampled` says the sample did not cover every job.
   */
  private async groupedHealth(group: string): Promise<GroupHealth> {
    const name = this.groupedTasksName(group);
    const [snapshot, ownDepth, liveWorkers] = await Promise.all([
      this.groupedSnapshot(name),
      this.queueDepth(this.tasksName(group)),
      this.listLiveWorkers(group),
    ]);
    return {
      group,
      depth: (snapshot.byToken.get(group) ?? 0) + ownDepth,
      liveWorkers,
      queue: name,
      queueDepth: snapshot.total,
      ...(snapshot.sampled ? { depthSampled: true } : {}),
      ...(ownDepth > 0 ? { drainingDepth: ownDepth } : {}),
    };
  }

  private groupedSnapshot(name: string): Promise<GroupedSnapshot> {
    const cached = this.groupedSnapshots.get(name);
    if (cached && Date.now() - cached.at < GROUPED_SNAPSHOT_TTL_MS) return cached.read;
    const read = (async (): Promise<GroupedSnapshot> => {
      const total = await this.queueDepth(name);
      const byToken = new Map<string, number>();
      if (total === 0) return { total, byToken, sampled: false };
      const jobs = await this.queue(name).getJobs(
        ['waiting', 'active', 'delayed', 'prioritized'],
        0,
        GROUPED_DEPTH_SAMPLE - 1,
      );
      let counted = 0;
      for (const job of jobs) {
        const token = (job?.data as { group?: unknown } | undefined)?.group;
        if (typeof token !== 'string') continue;
        byToken.set(token, (byToken.get(token) ?? 0) + 1);
        counted += 1;
      }
      return { total, byToken, sampled: counted < total };
    })();
    this.groupedSnapshots.set(name, { at: Date.now(), read });
    read.catch(() => this.groupedSnapshots.delete(name));
    return read;
  }

  /** Live workers for `group`, from the shared registry read. Tolerates BOTH heartbeat value forms:
   *  the `{ts,status}` JSON (newer SDKs — `status` + `lastBeatAt`) and an older bare timestamp (this
   *  SDK's ms / the Python SDK's seconds — `lastBeatAt` only). */
  private async listLiveWorkers(group: string): Promise<WorkerHeartbeat[]> {
    const { heartbeats } = await this.registry.entries(REGISTRY_READ_MAX_AGE_MS);
    return heartbeats.filter((e) => e.token === group).map((e) => toWorkerHeartbeat(e, group));
  }

  /** Parsed descriptors by raw value: the same few values are read before every dispatch. */
  private readonly parsedDescriptors = new Map<string, WorkerDescriptor | null>();

  private parseDescriptors(entries: RegistryEntry[]): WorkerDescriptor[] {
    if (this.parsedDescriptors.size > PARSED_DESCRIPTORS_MAX) this.parsedDescriptors.clear();
    const out: WorkerDescriptor[] = [];
    for (const { raw } of entries) {
      let parsed = this.parsedDescriptors.get(raw);
      if (parsed === undefined) {
        try {
          parsed = JSON.parse(raw) as WorkerDescriptor;
        } catch {
          parsed = null; // a garbled descriptor is skipped — the next beat rewrites it
        }
        this.parsedDescriptors.set(raw, parsed);
      }
      if (parsed) out.push(parsed);
    }
    return out;
  }

  /**
   * Control-plane READ side of the handshake (design §7.2/§7.3): the live descriptors advertised for
   * `group`, from the shared registry read (at most 30 s old). `fresh` re-reads the registry hash:
   * the engine does so before it parks a run `blocked`, so a capable worker that joined inside the
   * reuse window is never missed. Cross-SDK: reads descriptors published by node, python or adonis
   * workers alike.
   */
  async readWorkerDescriptors(
    group: string,
    opts?: { fresh?: boolean | undefined },
  ): Promise<WorkerDescriptor[]> {
    const { descriptors } = await this.registry.entries(opts?.fresh ? 0 : REGISTRY_READ_MAX_AGE_MS);
    return this.parseDescriptors(descriptors.filter((e) => e.token === group));
  }

  /**
   * Every live descriptor in this deployment, across all groups — the read behind the announced
   * workflow registry (design §7.9), de-duplicated by `instanceId` because a worker publishes the
   * same descriptor under every routing token it consumes. Scoped by `#effectivePrefix()` like every
   * other key this transport touches, so a namespaced deployment never sees another one's workers.
   */
  async readAllWorkerDescriptors(): Promise<WorkerDescriptor[]> {
    const { descriptors } = await this.registry.entries(REGISTRY_READ_MAX_AGE_MS);
    const byInstance = new Map<string, WorkerDescriptor>();
    for (const descriptor of this.parseDescriptors(descriptors)) {
      if (typeof descriptor?.instanceId !== 'string') continue;
      if (!byInstance.has(descriptor.instanceId)) byInstance.set(descriptor.instanceId, descriptor);
    }
    return [...byInstance.values()];
  }

  /**
   * Every live worker heartbeat in this deployment, across all groups — the liveness floor under the
   * workflow directory: the same read {@link listWorkerGroups} uses, keeping the instance behind each
   * token. This is what makes a worker from a pre-handshake SDK visible: it beats and publishes no
   * descriptor at all, while `resolveRemoteByConvention` routes calls to it off these very beats.
   */
  async readAllWorkerHeartbeats(): Promise<WorkerHeartbeat[]> {
    const { heartbeats } = await this.registry.entries(REGISTRY_READ_MAX_AGE_MS);
    return heartbeats
      .filter((e) => e.token !== '' && e.instance !== '')
      .map((e) => toWorkerHeartbeat(e, e.token));
  }

  /**
   * Negotiate this control-plane's descriptor against a remote worker's (design §7.3/§7.4) — the
   * bilateral compatibility check. `required` are capabilities the caller needs the session to
   * provide. Returns the full structured {@link NegotiationResult} (never a bare boolean).
   */
  negotiateWith(
    remote: WorkerDescriptor | RawWorkerDescriptor,
    required?: string[],
  ): NegotiationResult {
    return negotiate(this.buildDescriptor(), remote, required ? { required } : {});
  }

  /**
   * Control-plane dispatch guard (design §7.5): can a handler requiring `requires` be dispatched to
   * `group`'s live fleet? Reads the advertised descriptors, drops any whose protocol is incompatible
   * with this control-plane, then resolves capability routing over the compatible remainder. Returns
   * `routable` with the capable subset, or `blocked` with a precise reason — so a run PARKS visibly
   * (`blocked: no compatible worker (requires X)`) instead of hanging silently.
   */
  async resolveDispatch(group: string, requires: string[] = []): Promise<RoutingResolution> {
    const advertised = await this.readWorkerDescriptors(group);
    // A worker whose protocol range can't overlap ours is unusable regardless of capabilities (§7.4).
    const compatible = advertised.filter((w) => this.negotiateWith(w).outcome !== 'incompatible');
    return resolveRouting(requires, compatible);
  }

  /**
   * Publish a step's result, resolving once it is on a queue. While an engine consumes result
   * batches, results that finish while one batch is being published go out together in the next, so
   * a busy worker publishes one job per batch instead of one per step, and an idle one publishes each
   * result as soon as it finishes. A batch that fails to publish goes out one result per job. Otherwise
   * each result is its own job on {@link resultsName}.
   */
  private async publishResult(result: StepResult, replyTo?: string): Promise<void> {
    if (replyTo !== undefined && (await this.publishReply(result, replyTo))) return;
    if (!(await this.resultBatchesConsumed())) {
      await this.queue(this.resultsName()).add('result', result, RESULT_JOB_OPTIONS);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.resultsToBatch.push({ result, resolve, reject });
      if (!this.publishingResultBatch) void this.publishResultBatches();
    });
  }

  private async publishResultBatches(): Promise<void> {
    this.publishingResultBatch = true;
    try {
      while (this.resultsToBatch.length > 0) {
        const batch = this.resultsToBatch.splice(0, RESULT_BATCH_MAX);
        try {
          await this.queue(this.resultBatchesName()).add(
            'results',
            { results: batch.map((entry) => entry.result) },
            RESULT_JOB_OPTIONS,
          );
          for (const entry of batch) entry.resolve();
        } catch {
          // The results queue takes them one by one, so a batch's failure costs no result of it.
          await Promise.all(
            batch.map((entry) =>
              this.queue(this.resultsName())
                .add('result', entry.result, RESULT_JOB_OPTIONS)
                .then(entry.resolve, entry.reject),
            ),
          );
        }
      }
    } finally {
      this.publishingResultBatch = false;
    }
  }

  /**
   * Whether an engine consumes the results-batch queue: this instance's own consumer, else a live
   * BullMQ worker on it, re-read at most every {@link RESULT_BATCH_CONSUMERS_TTL_MS}. A failed read
   * answers no, so results fall back to one job each.
   */
  private async resultBatchesConsumed(): Promise<boolean> {
    if (this.resultBatchesWorker) return true;
    const known = this.resultBatchConsumers;
    if (known && Date.now() - known.at < RESULT_BATCH_CONSUMERS_TTL_MS) return known.consumed;
    this.resultBatchConsumersRead ??= Promise.resolve()
      .then(() => this.queue(this.resultBatchesName()).getWorkersCount())
      .then(
        (count) => count > 0,
        () => false,
      )
      .then((consumed) => {
        this.resultBatchConsumers = { consumed, at: Date.now() };
        this.resultBatchConsumersRead = undefined;
        return consumed;
      });
    return this.resultBatchConsumersRead;
  }

  private async runTask(
    task: RemoteTask,
    job?: Pick<Job, 'attemptsStarted' | 'stalledCounter'>,
  ): Promise<void> {
    // Track the task in the controller (inFlight + duration/ok window) so the heartbeat status and the
    // adaptive loop see it. A handler that throws (failed result) still counts as a settled completion.
    const controller = this.controller();
    const startedAt = performance.now();
    controller.onStart();
    let ok = false;
    try {
      // The attempt's start is announced with this process's id, so a step re-run after its worker
      // died (BullMQ redelivers a stalled job) shows both attempts and where each ran.
      const result = await this.withStepTimeout(
        task,
        runStepHandler(
          task,
          this.handlers.get(task.name),
          (start) => this.publishStepStart({ ...start, worker: this.instanceId }),
          // A job taken before (its worker died, or it was handed back) announces at once, so the
          // engine counts the attempt that was interrupted; a first pickup only if it runs long.
          { announceAfterMs: wasTakenBefore(job) ? 0 : this.stepStartGraceMs },
        ),
      );
      ok = result.status === 'completed';
      await this.publishResult(result, task.replyTo);
    } catch {
      // In-process safety net for a crash we DIDN'T die from. `runStepHandler` is pure — it never
      // throws (it returns a failed StepResult), so reaching here means the results-queue publish
      // itself threw (e.g. Redis blipped). We still hold `task`, so synthesize a failed StepResult
      // rather than let the engine's checkpoint hang on `pending`. We can't tell whether the
      // un-published result was completed or failed, so we fail it RETRYABLE and let the engine
      // re-dispatch (remote steps are already at-least-once; `completeRemoteResult` no-ops a
      // checkpoint that's no longer `pending`, so any duplicate from the terminal-failure bridge is
      // harmless). If THIS publish ALSO throws it propagates → the BullMQ job is marked `failed` →
      // the terminal-failure bridge + durable retry become the last line of defence.
      const fallback: StepResult = {
        runId: task.runId,
        seq: task.seq,
        stepId: task.stepId,
        status: 'failed',
        error: { message: 'remote step worker failed: result publish error', retryable: true },
      };
      await this.queue(this.resultsName()).add('result', fallback, RESULT_JOB_OPTIONS);
    } finally {
      // The engine-side task worker runs STEP handlers only (`runStepHandler`), so every settlement
      // is a step — it feeds the adaptive measurement window. Workflow turns are replayed by the SDK
      // worker (`redis-runner`), never here.
      controller.onSettle(performance.now() - startedAt, ok, 'step');
    }
  }

  /**
   * Race a step handler against the configured `stepTimeoutMs` ceiling. On timeout, resolve with a
   * RETRYABLE failed StepResult — the engine's durable retry re-dispatches the step — and ABANDON
   * the still-pending handler promise (a wedged await cannot be cancelled from outside; what matters
   * is that the run stops waiting on a worker that will never answer). No ceiling configured →
   * pass-through.
   */
  private withStepTimeout(task: RemoteTask, run: Promise<StepResult>): Promise<StepResult> {
    const ms = this.stepTimeoutMs;
    if (!ms) return run;
    return new Promise<StepResult>((resolve) => {
      const timedOut: StepResult = {
        runId: task.runId,
        seq: task.seq,
        stepId: task.stepId,
        status: 'failed',
        error: {
          message: `remote step worker failed: step exceeded stepTimeoutMs (${ms}ms) — presumed wedged`,
          retryable: true,
        },
      };
      const timer = setTimeout(() => resolve(timedOut), ms);
      timer.unref?.();
      // runStepHandler is pure (a handler throw becomes a failed StepResult), but guard anyway so a
      // future refactor can't turn a rejection into an unhandled one that skips the settle path.
      run.then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (err: unknown) => {
          clearTimeout(timer);
          resolve({
            ...timedOut,
            error: {
              message: `remote step worker failed: ${err instanceof Error ? err.message : String(err)}`,
              retryable: true,
            },
          });
        },
      );
    });
  }

  /**
   * Publish a synthetic FAILED {@link StepResult} for a task job that failed at the INFRASTRUCTURE
   * level (worker crash / stalled-count exhaustion) — which produces no normal result. Routing it
   * through the SAME results queue means the engine's ordinary `onResult` → `completeRemoteResult`
   * path settles the checkpoint `failed` and its durable retry re-dispatches the step, instead of the
   * run hanging on a `pending` checkpoint forever. `retryable: true` so a transient crash is retried,
   * not dead-lettered. NOTE: `StepResult` carries NO `name` field (see core `interfaces.ts`) — the
   * engine correlates purely by runId/seq/stepId, so we don't invent one. Best-effort: a publish
   * failure here is swallowed (the engine's own reconcile is the last resort); a duplicate is a no-op
   * on a non-`pending` checkpoint.
   */
  private async bridgeTaskFailure(
    identity: { runId: string; seq: number; stepId: string },
    reason: string,
  ): Promise<void> {
    const result: StepResult = {
      runId: identity.runId,
      seq: identity.seq,
      stepId: identity.stepId,
      status: 'failed',
      error: { message: `remote step worker failed: ${reason}`, retryable: true },
    };
    try {
      await this.queue(this.resultsName()).add('result', result, RESULT_JOB_OPTIONS);
    } catch {
      /* best-effort — the durable engine's reconcile path is the last line of defence */
    }
  }

  /**
   * Engine side: consume step results. Starts ONE results consumer on the first call; EVERY handler
   * registered gets every result, like {@link onDecision}. Safe for two engines sharing this
   * transport: an engine settles a result by claiming the step's still-`pending` checkpoint, so an
   * engine that doesn't know the run does nothing and, over one store, only one engine wins the claim
   * (no double settle). A throwing handler fails the job and BullMQ retries it for all handlers,
   * which the same claim makes idempotent. A second call used to start another results worker that
   * replaced the first — `close()` never closed that one, so it kept consuming after shutdown.
   */
  onResult(handler: (result: StepResult) => Promise<void>): void {
    this.resultHandlers.add(handler);
    if (this.resultsWorker) return;
    this.resultBatchesWorker = this.makeWorker(
      this.resultBatchesName(),
      async (job) => {
        const { results } = job.data as { results: StepResult[] };
        await Promise.all(
          results.flatMap((result) => [...this.resultHandlers].map((h) => h(result))),
        );
      },
      { concurrency: this.resultConcurrency },
    );
    this.resultBatchesWorker.on('failed', (job, error) => {
      if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
      const { results } = job.data as { results: StepResult[] };
      console.error(
        `[nestjs-durable] gave up on a batch of ${results.length} step results after ${job.attemptsMade} attempts:`,
        error,
      );
    });
    this.resultsWorker = this.makeWorker(this.resultsName(), (job) => this.handleResultJob(job), {
      concurrency: this.resultConcurrency,
    });
    this.resultsWorker.on('failed', (job, error) => {
      if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
      const result = job.data as StepResult;
      console.error(
        `[nestjs-durable] gave up on the result of step ${result.stepId} (run ${result.runId}) after ${job.attemptsMade} attempts:`,
        error,
      );
    });
  }

  /** Hand a results-queue job (one `result`, or a `results` batch) to every result handler. */
  private async handleResultJob(job: Job): Promise<void> {
    const results =
      job.name === 'results'
        ? (job.data as { results: StepResult[] }).results
        : [job.data as StepResult];
    await Promise.all(results.flatMap((result) => [...this.resultHandlers].map((h) => h(result))));
  }

  // --- Reply routing ------------------------------------------------------------------------------
  // A task carrying `replyTo` asks for its result back on `<prefix>-results-to-<replyTo>`, a queue
  // only that engine instance consumes, while its alive key (`<prefix>:reply-alive:<id>`, refreshed
  // every third of `replyAliveTtlMs`) exists. Every instance that ever consumed or sent a routed reply
  // is remembered in `<prefix>:reply-instances`; any transport that routes replies sweeps that set,
  // and moves the queue of an instance whose key lapsed onto the shared results, stalled jobs
  // included (BullMQ's stalled check hands a dead consumer's job back to the next worker).

  private replyQueueName(id: string): string {
    return `${this.#effectivePrefix()}-results-to-${id.replace(/[^A-Za-z0-9_.@-]/g, '-')}`;
  }

  private replyAliveKey(id: string): string {
    return `${this.#effectivePrefix()}:reply-alive:${id}`;
  }

  private replyInstancesKey(): string {
    return `${this.#effectivePrefix()}:reply-instances`;
  }

  private replyRedis(): Redis {
    this.replyRedisClient ??= this.redis();
    return this.replyRedisClient;
  }

  /**
   * Engine side: consume the results routed to engine instance `replyTo`, keep its alive key fresh,
   * and sweep dead instances' reply queues. Once per transport; a no-op with `replyRouting: false`.
   */
  consumeRepliesFor(replyTo: string): void {
    if (!this.replyRouting || this.replyId !== undefined) return;
    this.replyId = replyTo;
    this.whenConsuming(() => {
      if (this.closed) return;
      const redis = this.replyRedis();
      const beat = () =>
        redis
          .multi()
          .set(this.replyAliveKey(replyTo), '1', 'PX', this.replyAliveTtlMs)
          .sadd(this.replyInstancesKey(), replyTo)
          .exec()
          .catch(() => undefined);
      void beat();
      this.replyBeatTimer = setInterval(beat, Math.max(50, Math.floor(this.replyAliveTtlMs / 3)));
      this.replyBeatTimer.unref?.();
      this.replyWorker = this.makeWorker(
        this.replyQueueName(replyTo),
        (job) => this.handleResultJob(job),
        { concurrency: this.resultConcurrency },
      );
      this.replyWorker.on('failed', (job, error) => {
        if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
        console.error(
          `[nestjs-durable] gave up on a routed step result after ${job.attemptsMade} attempts:`,
          error,
        );
      });
      this.startReplySweeper();
    });
  }

  /** Whether engine instance `id` is alive to take its routed replies (read at most every second). */
  private async replyAlive(id: string): Promise<boolean> {
    if (id === this.replyId && this.replyWorker) return true;
    const known = this.replyAliveCache.get(id);
    if (known && Date.now() - known.at < 1_000) return known.alive;
    const alive = (await this.replyRedis().exists(this.replyAliveKey(id))) === 1;
    this.replyAliveCache.set(id, { alive, at: Date.now() });
    return alive;
  }

  /**
   * Worker side: send `result` to engine instance `replyTo` when it is alive. Resolves `false` to
   * send it to the shared results instead (routing off, the instance gone, or Redis refusing).
   */
  private async publishReply(result: StepResult, replyTo: string): Promise<boolean> {
    if (!this.replyRouting) return false;
    try {
      if (!(await this.replyAlive(replyTo))) return false;
    } catch {
      return false;
    }
    // Batched like the shared results: the results that finish while one batch to this instance is
    // being published go out together in the next. A batch that fails goes out one result per job,
    // and a result that cannot be published to the instance at all goes to the shared results.
    const queue = this.replyQueueName(replyTo);
    let outbox = this.replyOutboxes.get(queue);
    if (!outbox) {
      outbox = { entries: [], publishing: false };
      this.replyOutboxes.set(queue, outbox);
    }
    const sent = await new Promise<boolean>((resolve) => {
      outbox.entries.push({ result, resolve });
      if (!outbox.publishing) void this.publishReplyBatches(queue, outbox);
    });
    if (!sent) return false;
    // A sender also watches for dead engines, so routed results never wait on an engine coming back.
    this.startReplySweeper();
    return true;
  }

  private async publishReplyBatches(
    queue: string,
    outbox: {
      entries: { result: StepResult; resolve: (sent: boolean) => void }[];
      publishing: boolean;
    },
  ): Promise<void> {
    outbox.publishing = true;
    try {
      while (outbox.entries.length > 0) {
        const batch = outbox.entries.splice(0, RESULT_BATCH_MAX);
        try {
          await (batch.length === 1
            ? this.queue(queue).add('result', batch[0]?.result, RESULT_JOB_OPTIONS)
            : this.queue(queue).add(
                'results',
                { results: batch.map((entry) => entry.result) },
                RESULT_JOB_OPTIONS,
              ));
          for (const entry of batch) entry.resolve(true);
        } catch {
          for (const entry of batch) entry.resolve(false);
        }
      }
    } finally {
      outbox.publishing = false;
    }
  }

  private startReplySweeper(): void {
    if (this.replySweepTimer || this.closed || this.consumersDeferred) return;
    this.replySweepTimer = setInterval(() => {
      if (this.replySweeping) return;
      this.replySweeping = true;
      void this.sweepReplyQueues()
        .catch(() => undefined)
        .finally(() => {
          this.replySweeping = false;
        });
    }, this.replySweepMs);
    this.replySweepTimer.unref?.();
  }

  /**
   * Move the reply queue of every engine instance whose alive key lapsed onto the shared results:
   * a drain worker forwards each job (waiting, delayed, or stalled under the dead consumer) there.
   * Once a dead instance's queue has stayed empty for `replyDrainIdleMs` (past BullMQ's stalled
   * check, and past any sender's cached view of the instance), it is forgotten.
   */
  async sweepReplyQueues(): Promise<void> {
    const sweep = this.sweepReplyQueuesOnce();
    this.replySweep = sweep;
    try {
      await sweep;
    } finally {
      if (this.replySweep === sweep) this.replySweep = undefined;
    }
  }

  private async sweepReplyQueuesOnce(): Promise<void> {
    if (this.closed) return;
    const redis = this.replyRedis();
    const ids = await redis.smembers(this.replyInstancesKey());
    for (const id of ids) {
      if (id === this.replyId) continue;
      if (this.closed) return;
      const alive = (await redis.exists(this.replyAliveKey(id))) === 1;
      // Re-checked after every await: a sweep that a close() overtook must not open drains.
      if (this.closed) return;
      const drain = this.replyDrains.get(id);
      if (alive) {
        if (drain) {
          this.replyDrains.delete(id);
          await closeConsumer(drain.worker).catch(() => undefined);
        }
        continue;
      }
      if (!drain) {
        const worker = this.makeWorker(this.replyQueueName(id), async (job) => {
          const results =
            job.name === 'results'
              ? (job.data as { results: StepResult[] }).results
              : [job.data as StepResult];
          await Promise.all(
            results.map((result) =>
              this.queue(this.resultsName()).add('result', result, RESULT_JOB_OPTIONS),
            ),
          );
        });
        this.replyDrains.set(id, { worker });
        continue;
      }
      const counts = await this.queue(this.replyQueueName(id)).getJobCounts(
        'waiting',
        'wait',
        'active',
        'delayed',
        'prioritized',
      );
      const left = Object.values(counts).reduce((sum, n) => sum + n, 0);
      if (left > 0) {
        drain.idleSince = undefined;
        continue;
      }
      drain.idleSince ??= Date.now();
      if (Date.now() - drain.idleSince < this.replyDrainIdleMs) continue;
      this.replyDrains.delete(id);
      await closeConsumer(drain.worker).catch(() => undefined);
      // Forgotten only while still dead: an instance that came back re-adds itself on its next beat.
      if ((await redis.exists(this.replyAliveKey(id))) === 0) {
        await redis.srem(this.replyInstancesKey(), id);
      }
    }
  }

  onHeartbeat(handler: (beat: Heartbeat) => Promise<void>): void {
    if (this.heartbeatSub) return; // one subscription per transport
    this.heartbeatSub = this.subscriberRedis();
    this.subscribeQuietly(this.heartbeatSub, this.heartbeatChannel());
    this.heartbeatSub.on('message', (_channel, payload) => {
      try {
        // The engine's handler writes to the store: report a rejection, never leave it unhandled
        // (fatal under Node's default `--unhandled-rejections=throw`).
        void handler(JSON.parse(payload) as Heartbeat).catch((err: unknown) => {
          console.warn(
            `[nestjs-durable] heartbeat handler failed (the next beat retries): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
      } catch {
        /* ignore malformed heartbeats */
      }
    });
  }

  /** Worker side: publish a liveness heartbeat for an in-flight long step (resets the engine's
   *  `timeoutMs` window on whichever pod is awaiting it). */
  async heartbeat(beat: Heartbeat): Promise<void> {
    if (!this.heartbeatPub) this.heartbeatPub = this.redis();
    await this.heartbeatPub.publish(this.heartbeatChannel(), JSON.stringify(beat));
  }

  private controlChannel(): string {
    return `${this.#effectivePrefix()}-control`;
  }

  private heartbeatChannel(): string {
    return `${this.#effectivePrefix()}-heartbeat`;
  }

  /** `<effectivePrefix>-run-reply` — shared channel for {@link RunReply}s; every tenant worker
   *  subscribes and filters by `requestId` client-side. */
  private runReplyChannel(): string {
    return `${this.#effectivePrefix()}-run-reply`;
  }

  /** `<effectivePrefix>-tenant-events-<tenant>` — per-tenant channel for re-published
   *  {@link TenantEvent}s, so a store-less tenant worker live-tails only ITS OWN runs. */
  private tenantEventChannel(tenant: string): string {
    return `${this.#effectivePrefix()}-tenant-events-${tenant}`;
  }

  /** A standalone Redis client from the same connection — duplicating a passed-in instance, or
   *  building one from options (pub/sub can't share BullMQ's worker connections). A caller-supplied
   *  instance's own options win as-is (`duplicate()` inherits them); a freshly-built one gets a
   *  keepalive floor (`DEFAULT_KEEPALIVE_MS`) unless the passed options already set one. */
  private redis(): Redis {
    const c = this.connection;
    if (c instanceof Redis) return c.duplicate();
    // `Omit<…, 'replyMapping'>`: ioredis 6 types that option `T | undefined` on `RedisOptions` but
    // `T` on its constructor, which no overload accepts under `exactOptionalPropertyTypes`. Static
    // only — a caller's value still reaches ioredis; a no-op on ioredis 5, which lacks the option.
    return new Redis({
      keepAlive: DEFAULT_KEEPALIVE_MS,
      ...(c as Omit<RedisOptions, 'replyMapping'>),
    });
  }

  /**
   * A subscriber-mode connection: the same underlying connection as `redis()`, but registered with
   * the shared ping watchdog and a de-duplicated `error` listener (see `trackSubscriber`) — every
   * `onControl`/`onHeartbeat`/`onRunReply`/`onTenantEvent` subscriber goes through here instead of
   * `redis()` directly, since (unlike a publish-only connection) it never writes on its own and so
   * can't surface a silent connection loss by itself.
   */
  private subscriberRedis(): Redis {
    const sub = this.redis();
    this.trackSubscriber(sub);
    return sub;
  }

  /**
   * Subscribe without leaving the returned promise unhandled. ioredis queues a `subscribe` issued
   * before the connection is ready and rejects it with "Connection is closed." when `close()`
   * disconnects first, which would otherwise surface as an `unhandledRejection` (fatal under Node's
   * default policy). A rejection after closing began is expected and dropped; any other is logged,
   * and the reconnect path resubscribes on its own.
   */
  private subscribeQuietly(sub: Redis, channel: string): void {
    sub.subscribe(channel).catch((err: unknown) => {
      if (this.closed || sub.status === 'end') return;
      console.warn(
        `[nestjs-durable] subscribe to ${channel} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /**
   * Register `sub` with the shared ping watchdog (starting it if this is the first subscriber) and
   * attach a de-duplicated `error` listener — an unhandled `error` event on an ioredis instance
   * crashes the process in some setups, and a dead/reconnecting subscriber can emit a burst of them.
   */
  private trackSubscriber(sub: Redis): void {
    this.subscribers.add(sub);
    let loggedSinceReady = false;
    sub.on('error', (err: Error) => {
      if (loggedSinceReady) return; // one line per reconnect burst, not one per retry
      loggedSinceReady = true;
      console.warn(`[nestjs-durable] subscriber connection error: ${err.message}`);
    });
    sub.on('ready', () => {
      loggedSinceReady = false;
    });
    this.startPingWatchdog();
  }

  /**
   * Start the ONE shared interval that PINGs every subscriber connection this transport owns, if
   * `pingIntervalMs` is enabled and it isn't already running (idempotent — one interval total, never
   * one per connection). Unref'd so it never keeps the process alive on its own; torn down in
   * `close()`.
   */
  private startPingWatchdog(): void {
    if (this.pingWatchdogTimer || this.pingIntervalMs === false) return;
    this.pingWatchdogTimer = setInterval(() => {
      for (const sub of this.subscribers) void this.pingSubscriber(sub);
    }, this.pingIntervalMs);
    this.pingWatchdogTimer.unref?.();
  }

  /**
   * PING one subscriber connection (legal in subscriber mode — see ioredis's
   * `VALID_IN_SUBSCRIBER_MODE`); on rejection or timeout, `disconnect(true)` it so ioredis's
   * `retryStrategy` reconnects and `autoResubscribe` restores its channel. Skips a connection that
   * isn't `'ready'` — it's already mid-(re)connect, so a fresh ping would just race that cycle.
   *
   * The timeout is capped at `pingIntervalMs` itself (never above `SUBSCRIBER_PING_TIMEOUT_MS`):
   * waiting longer than the gap between checks to declare one dead would just mean two checks race
   * each other, and it lets a short `pingIntervalMs` (e.g. in a test) shrink the whole detect →
   * reconnect cycle instead of always eating the full multi-second default.
   */
  private async pingSubscriber(sub: Redis): Promise<void> {
    if (sub.status !== 'ready') return;
    const timeoutMs =
      this.pingIntervalMs === false
        ? SUBSCRIBER_PING_TIMEOUT_MS
        : Math.min(SUBSCRIBER_PING_TIMEOUT_MS, this.pingIntervalMs);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ping timed out')), timeoutMs);
        sub
          .ping()
          .then(() => {
            clearTimeout(timer);
            resolve();
          })
          .catch((err: unknown) => {
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[nestjs-durable] subscriber connection unresponsive (${message}) — reconnecting to restore its subscription`,
      );
      sub.once('subscribe', () => {
        console.warn('[nestjs-durable] subscriber connection reconnected and resubscribed');
      });
      sub.disconnect(true);
    }
  }

  async publishControl(msg: ControlMessage): Promise<void> {
    if (!this.controlPub) this.controlPub = this.redis();
    await this.controlPub.publish(this.controlChannel(), JSON.stringify(msg));
  }

  onControl(handler: (msg: ControlMessage) => void): void {
    if (this.controlSub) return; // one subscription per transport
    this.controlSub = this.subscriberRedis();
    this.subscribeQuietly(this.controlSub, this.controlChannel());
    this.controlSub.on('message', (_channel, payload) => {
      try {
        handler(JSON.parse(payload) as ControlMessage);
      } catch {
        /* ignore malformed control messages */
      }
    });
  }

  /** Tenant worker → control plane: enqueue a start-run request on `<effectivePrefix>-start-run`. */
  async dispatchStartRun(msg: StartRunMessage): Promise<void> {
    await this.queue(this.#startRunName()).add('startRun', msg, {
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /** Control plane: consume start-run requests and turn them into durable runs. Starts the consumer
   *  on first call (idempotent — a second call is a no-op). */
  onStartRun(handler: (msg: StartRunMessage) => Promise<void>): void {
    if (this.startRunWorker) return;
    this.startRunWorker = this.makeWorker(this.#startRunName(), async (job) => {
      const data = job.data as StartRunMessage & { [START_RUN_REDELIVERY]?: number };
      const { [START_RUN_REDELIVERY]: redelivered = 0, ...msg } = data;
      // A start without a run id gets one here, carried on every redelivery, so a retried start
      // converges on one run instead of the engine minting a new id per attempt.
      if (msg.runId === undefined) msg.runId = globalThis.crypto.randomUUID();
      try {
        await handler(msg);
      } catch (err) {
        // The tenant producer enqueues with one attempt and `removeOnFail`, and it already answered
        // its caller `pending`: a failed job would drop the start for good. So the control plane
        // re-enqueues it itself, with a capped exponential delay. Safe to repeat: the engine starts a
        // run id once, and a redelivery of a start that did create its run is a no-op. Only
        // transient failures reach here: the engine stores deterministic refusals (quota, invalid
        // input) as failed runs and drops a malformed message instead of throwing.
        if (redelivered >= START_RUN_MAX_REDELIVERIES) {
          console.error(
            `[nestjs-durable] dropped a start-run for "${msg.workflow}" after ${redelivered} redeliveries:`,
            err,
          );
          return;
        }
        await this.queue(this.#startRunName()).add(
          'startRun',
          { ...msg, [START_RUN_REDELIVERY]: redelivered + 1 },
          {
            delay: Math.min(START_RUN_MAX_DELAY_MS, 1_000 * 2 ** redelivered),
            removeOnComplete: true,
            removeOnFail: true,
          },
        );
      }
    });
  }

  /** Tenant worker → control plane: enqueue a read/control request on `<effectivePrefix>-run-request`. */
  async dispatchRunRequest(msg: RunRequest): Promise<void> {
    await this.queue(this.#runRequestName()).add('runRequest', msg, {
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /**
   * Engine → engine: queue runs on `<prefix>-runs` (`<prefix>-runs-<namespace>` for a namespaced
   * engine), {@link RUNS_BULK_CHUNK} per `addBulk`. A `start` with a key gets a job id from its run
   * id and key ({@link runStartJobId}), so a start re-sent for the same pending state is not queued
   * twice, while a run that went `pending` again (a new key) is a new job even while the earlier one
   * is being handled. A `wake` gets none: one landing while an earlier one is handled must not be
   * dropped. A run's priority maps onto the job's, as for a step.
   */
  async dispatchRuns(runs: readonly RunDispatch[], opts?: RunQueueOptions): Promise<void> {
    if (runs.length === 0) return;
    const queue = this.queue(this.#runsName(opts?.namespace));
    for (let at = 0; at < runs.length; at += RUNS_BULK_CHUNK) {
      await queue.addBulk(
        runs.slice(at, at + RUNS_BULK_CHUNK).map((run) => ({
          name: 'run',
          data: run,
          opts: {
            ...this.jobOptions(run.priority),
            ...(run.reason !== 'wake' && run.key !== undefined
              ? { jobId: runStartJobId(run.runId, run.key) }
              : {}),
          },
        })),
      );
    }
  }

  /**
   * Engine ← engine: consume the run queue with a BullMQ `Worker` of `opts.concurrency`, parked
   * like every point-to-point consumer while consumption is deferred (see `deferConsumers`). The
   * returned stop closes that worker: it takes no more jobs and resolves once the ones it holds
   * settled. A job left by a crashed instance is redelivered by BullMQ's stalled check.
   *
   * While consuming, the instance also stamps a TTL'd liveness key for the queue (see
   * {@link liveRunConsumers}): it runs workflow bodies, so it is a worker, but it takes no task queue
   * and would otherwise never appear in the worker-heartbeat keyspace.
   */
  onDispatchedRun(
    handler: (run: RunDispatch) => Promise<void>,
    opts: RunConsumerOptions,
  ): () => Promise<void> {
    const limit = Math.max(1, Math.floor(opts.concurrency));
    let inFlight = 0;
    const worker = this.makeWorker(
      this.#runsName(opts.namespace),
      async (job) => {
        inFlight++;
        try {
          await handler(job.data as RunDispatch);
        } finally {
          inFlight--;
        }
      },
      { concurrency: limit },
    );
    this.runWorkers.add(worker);
    const queue = this.#runsName(opts.namespace);
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const beat = () => {
      const value = JSON.stringify({
        ts: Date.now(),
        status: { runtime: 'node', concurrency: { mode: 'fixed', limit }, inFlight },
      } satisfies { ts: number; status: WorkerStatus });
      void this.registry
        .advertise({
          instance: this.instanceId,
          kind: 'runConsumers',
          tokens: [queue],
          value,
          ttlSeconds: WORKER_HEARTBEAT_TTL_SECONDS,
        })
        .catch(() => {});
    };
    // Not while parked (`deferConsumers`): a process that takes no run is not a worker.
    this.whenConsuming(() => {
      if (stopped || this.closed) return;
      beat();
      timer = setInterval(beat, WORKER_HEARTBEAT_INTERVAL_MS);
      timer.unref?.();
      this.runConsumerTimers.add(timer);
    });
    return async () => {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        this.runConsumerTimers.delete(timer);
        // Gone at once rather than after the TTL: a drained instance stops counting as a worker.
        await this.registry
          .withdraw(this.instanceId, 'runConsumers', [queue])
          .catch(() => undefined);
      }
      await worker.close();
      this.runWorkers.delete(worker);
    };
  }

  /**
   * The instances consuming the run queue `opts` names, from the shared registry read: their entries
   * under the queue in the registry hash, plus the per-instance `<runs queue>-consumer:<instance>`
   * keys of older writers (the throttled compatibility walk). That key is its own keyspace, NOT
   * `-worker-heartbeat:`: a worker heartbeat marks a task queue someone consumes, and convention
   * routing would then dispatch workflow tasks to a queue nothing reads. `group` is left empty: the
   * engine reports each consumer under the workflows it executes in-process.
   */
  async liveRunConsumers(opts?: RunQueueOptions): Promise<WorkerHeartbeat[]> {
    const queue = this.#runsName(opts?.namespace);
    const { runConsumers } = await this.registry.entries(REGISTRY_READ_MAX_AGE_MS, [queue]);
    return runConsumers
      .filter((e) => e.token === queue && e.instance !== '')
      .map((e) => toWorkerHeartbeat(e, ''));
  }

  /** Control plane: consume run requests. Starts the consumer on first call (idempotent — a second
   *  call is a no-op). */
  onRunRequest(handler: (msg: RunRequest) => Promise<void>): void {
    if (this.runRequestWorker) return;
    this.runRequestWorker = this.makeWorker(this.#runRequestName(), (job) =>
      handler(job.data as RunRequest),
    );
  }

  /** Control plane → tenant worker: publish a correlated {@link RunReply} on the shared reply channel. */
  async publishRunReply(reply: RunReply): Promise<void> {
    if (!this.runReplyPub) this.runReplyPub = this.redis();
    await this.runReplyPub.publish(this.runReplyChannel(), JSON.stringify(reply));
  }

  /** Tenant worker ← control plane: consume {@link RunReply}s (filter by `requestId` client-side). */
  onRunReply(handler: (reply: RunReply) => void): void {
    if (this.runReplySub) return; // one subscription per transport
    this.runReplySub = this.subscriberRedis();
    this.subscribeQuietly(this.runReplySub, this.runReplyChannel());
    this.runReplySub.on('message', (_channel, payload) => {
      try {
        handler(JSON.parse(payload) as RunReply);
      } catch {
        /* ignore malformed run replies */
      }
    });
  }

  /** Control plane → tenant worker: re-publish a lifecycle {@link TenantEvent} on the run's
   *  per-tenant channel. */
  async publishTenantEvent(evt: TenantEvent): Promise<void> {
    if (!this.tenantEventPub) this.tenantEventPub = this.redis();
    await this.tenantEventPub.publish(this.tenantEventChannel(evt.tenant), JSON.stringify(evt));
  }

  /** Tenant worker ← control plane: subscribe to THIS tenant's event channel, on its own connection
   *  (unlike control/heartbeat/runReply, several tenants — or several callers for the same tenant —
   *  may subscribe independently). Returns an unsubscribe fn that unsubscribes and disconnects. */
  onTenantEvent(tenant: string, handler: (evt: TenantEvent) => void): () => void {
    const channel = this.tenantEventChannel(tenant);
    const sub = this.subscriberRedis();
    this.tenantEventSubs.add(sub);
    this.subscribeQuietly(sub, channel);
    sub.on('message', (_channel, payload) => {
      try {
        handler(JSON.parse(payload) as TenantEvent);
      } catch {
        /* ignore malformed tenant events */
      }
    });
    return () => {
      this.tenantEventSubs.delete(sub);
      this.subscribers.delete(sub);
      // The disconnect right after rejects an unsubscribe still queued on a connecting socket.
      sub.unsubscribe(channel).catch((err: unknown) => {
        // Our own disconnect, right below, rejects an unsubscribe still queued: expected.
        if (this.closed || (err instanceof Error && /Connection is closed/.test(err.message)))
          return;
        console.warn(
          `[nestjs-durable] unsubscribe from ${channel} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
      sub.disconnect();
    };
  }

  /**
   * Close all workers and queues so the process can exit.
   *
   * Structured so that ONE wedged worker cannot strand the shutdown. Three properties, all
   * load-bearing:
   *
   * 1. **Bounded.** Every graceful close races {@link BullMQTransportOptions.closeTimeoutMs}. A
   *    `Worker.close()` that never settles (see that option's doc for why it happens and why
   *    `close(true)` cannot rescue it) stops being awaited instead of hanging the caller forever.
   * 2. **Workers concurrently, then queues.** These used to be six sequential `await`s, so the FIRST
   *    wedged worker also prevented the other five — and the queues — from ever being asked to close.
   *    The workers now close together and the queues after them, because a worker finishing its
   *    in-flight job publishes through a queue; the one `closeTimeoutMs` budget covers both phases.
   * 3. **The disconnects always run.** They were previously unreachable whenever any close hung,
   *    which is the part that actually stranded the process: the sockets stayed up, so the blocking
   *    connection that caused the wedge was never dropped either. They are synchronous and
   *    unconditional now, and they are what lets the event loop drain.
   *
   * Abandoning a close is safe here in the sense that matters: the engine drains in-flight runs
   * BEFORE the transport is closed (the operator's shutdown hook calls `engine.drain()` first), so
   * what is dropped is a worker that is not going to come back on its own regardless.
   */
  async close(): Promise<void> {
    this.closed = true;
    // A consumer parked by `deferConsumers()` must not start during (or after) shutdown.
    this.deferredStarts.splice(0);
    if (this.workerHeartbeatTimer) clearInterval(this.workerHeartbeatTimer);
    for (const timer of this.runConsumerTimers) clearInterval(timer);
    this.runConsumerTimers.clear();
    if (this.pingWatchdogTimer) clearInterval(this.pingWatchdogTimer);
    if (this.replyBeatTimer) clearInterval(this.replyBeatTimer);
    if (this.replySweepTimer) clearInterval(this.replySweepTimer);
    if (this.drainTimer) clearInterval(this.drainTimer);
    this.drainTimer = undefined;
    const deadline = Date.now() + this.closeTimeoutMs;
    // Jobs waiting in-process for a handler slot (grouped queue) have not started: hand them back
    // now so another process takes them instead of this one running them during shutdown.
    await withTimeout(this.handBackParkedJobs(), this.closeTimeoutMs);
    // Leave the worker registry now rather than at expiry: readers stop routing to this instance.
    // Only over a live connection and briefly: an unreachable Redis must not hold the shutdown, and
    // the entries expire on their own anyway.
    if (this.workerHeartbeatRedis?.status === 'ready' || this.registryRedis?.status === 'ready') {
      await withTimeout(
        this.registry.removeAll(),
        Math.min(REGISTRY_REMOVE_WAIT_MS, this.closeTimeoutMs),
      );
    }
    // A sweep in flight may be about to open a drain worker: let it see `closed` and stop, so every
    // drain it opened is in `replyDrains` when the workers are collected below.
    if (this.replySweep) {
      await withTimeout(
        this.replySweep.catch(() => undefined),
        this.closeTimeoutMs,
      );
    }
    // Stop taking routed replies first: with the alive key gone, workers send to the shared results
    // and other instances move what is left on this instance's queue there.
    if (this.replyId !== undefined && this.replyRedisClient) {
      await withTimeout(
        this.replyRedisClient.del(this.replyAliveKey(this.replyId)).catch(() => undefined),
        Math.max(0, deadline - Date.now()),
      );
    }
    this.subscribers.clear();
    this.workerController?.stop();
    // ORDER MATTERS. `Worker.close()` waits for the job in flight, and that job publishes its result
    // (or decision, or reply) through one of the queues below. Closing both sets concurrently let a
    // queue that owns its connection `quit()` under the publish, which then failed with "Connection is
    // closed." and lost a step result on an ordinary SIGTERM. So: workers first, then queues, under
    // ONE deadline (`closeTimeoutMs` bounds the whole close, not each phase).
    const workers: (ConsumerLike | undefined)[] = [
      ...this.taskWorkers.values(),
      ...[...this.groupedWorkers.values()].map((g) => g.worker),
      ...[...this.drainWorkers.values()].map((d) => d.worker),
      this.resultsWorker,
      this.resultBatchesWorker,
      this.replyWorker,
      ...[...this.replyDrains.values()].map((d) => d.worker),
      this.decisionsWorker,
      this.stepEventsWorker,
      this.stepStartsWorker,
      this.startRunWorker,
      this.runRequestWorker,
      ...this.runWorkers,
    ];
    // The connect wait counts against the same deadline: with no budget left, close at once.
    const readyWaitMs = Math.min(CONSUMER_READY_WAIT_MS, Math.max(0, deadline - Date.now()));
    const workerCloses = workers.map((w) => (w ? closeConsumer(w, readyWaitMs) : undefined));
    // `allSettled`, so one rejecting close does not mask the rest; the race bounds the phase.
    // A rejection here is not actionable during shutdown — the connections come down either way.
    await withTimeout(
      Promise.allSettled(workerCloses.filter((p) => p !== undefined)),
      Math.max(0, deadline - Date.now()),
    );
    // Queues are asked to close even when a worker wedged (the budget may be spent); only the wait
    // shrinks to what is left.
    const queueCloses = [...this.queues.values()].map((q) => q.close());
    await withTimeout(Promise.allSettled(queueCloses), Math.max(0, deadline - Date.now()));
    this.replyRedisClient?.disconnect();
    this.controlPub?.disconnect();
    this.controlSub?.disconnect();
    this.heartbeatPub?.disconnect();
    this.heartbeatSub?.disconnect();
    this.runReplyPub?.disconnect();
    this.runReplySub?.disconnect();
    this.tenantEventPub?.disconnect();
    for (const sub of this.tenantEventSubs) sub.disconnect();
    this.tenantEventSubs.clear();
    this.workerHeartbeatRedis?.disconnect();
    this.registryRedis?.disconnect();
  }
}
