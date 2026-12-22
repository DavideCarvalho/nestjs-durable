// Records this copy of the package, so the boot path can refuse to start with two of them loaded.
import './copy-guard';
import { type AdmissionBackend, InMemoryAdmissionBackend } from './admission';
import { currentWorkflowCtx, runInWorkflowCtx } from './ambient-ctx';
import { backoffDelay } from './backoff';
import { BoundedRunner, LOCAL_RUN_CONCURRENCY } from './bounded-runner';
import {
  CHILD_TOKEN_PREFIX,
  childCompletionNeedsBuffer,
  unneededChildSignals,
} from './buffered-child-signals';
import {
  applyStepStart,
  instantCheckpoint,
  isStepAttemptEvent,
  lostStepEvent,
  mergeSettledEvents,
  stepCheckpoint,
} from './checkpoints';
import {
  CHILD_CANCELLED,
  type Completion,
  cancelledCompletion,
  childCompletion,
  completionError,
  failedCompletion,
  isFailedCompletion,
} from './completion';
import {
  assertConcurrency,
  type ConcurrencyConfig,
  type ConcurrencyQuota,
  concurrencyTag,
  resolveConcurrency,
} from './concurrency';
import { parseDuration } from './duration';
import { Entities, type EntityConfig } from './entities';
import {
  ConcurrencyLimitError,
  ContinueAsNew,
  type FanJoin,
  FatalError,
  GatherError,
  type GatherItemFailure,
  NonDeterminismError,
  RemoteStepTimeout,
  RemoteWorkflowTimeout,
  SingletonQueueFullError,
  WorkflowSuspended,
} from './errors';
import { accumulatorRunId, EventAccumulators, type EventBatchConfig } from './event-accumulators';
import {
  acceptingSubscription,
  bufferedEventReaches,
  EVENT_BUFFER_SCAN_LIMIT,
  type EventSubscription,
  eventMatches,
  eventMatchOf,
  eventNameOf,
  eventPrefix,
  eventToken,
  isEventToken,
  type OnEventEntry,
  readBufferedEvent,
  scopeBufferedEvent,
  toEventSubscription,
} from './events';
import { hasDurableExecutionWrappers, runDurableExecution } from './execution-hooks';
import {
  FOLDED_PREFIX,
  fanOfWaiter,
  foldedChildIds,
  parseStepFanGroup,
  stepFanGroup,
} from './fan-join';
import {
  type AnnouncedSchedule,
  type AnnouncedWorkflow,
  aggregateAnnouncements,
  announcementsOf,
  type BlockedDispatch,
  buildWorkflowDirectory,
  controlPlaneDescriptor,
  type DispatchPlan,
  planDispatch,
  type WorkerDescriptor,
  WorkflowBlocked,
  type WorkflowDirectory,
  type WorkflowRegistration,
} from './handshake/index';
import type {
  BufferedSignalRow,
  ControlMessage,
  ControlPlane,
  EngineEvent,
  EngineListener,
  GroupHealth,
  HistoryEvent,
  NamedTransport,
  ParentClosePolicy,
  RemoteCallPolicy,
  RemoteTask,
  RunDispatch,
  RunDispatcher,
  RunQuery,
  RunResult,
  RunScope,
  RunStatus,
  SearchAttributes,
  SearchAttributesSchema,
  Settled,
  SignalOptions,
  SignalWaiter,
  StartRunMessage,
  StartRunSingleton,
  StateStore,
  StepCheckpoint,
  StepDef,
  StepError,
  StepEvent,
  StepInterceptor,
  StepInvocation,
  StepKind,
  StepOptions,
  StepResult,
  StepResultSettlement,
  StepSettlement,
  StepStart,
  StepUndo,
  Transport,
  UpdateResult,
  UpdateValidator,
  WorkerHeartbeat,
  WorkflowCommand,
  WorkflowCtx,
  WorkflowDecision,
  WorkflowExecutor,
  WorkflowRun,
  WorkflowStepEvent,
  WorkflowTaskState,
} from './interfaces';
import {
  isNonEmptyRunScope,
  PARENT_CLOSE_TAG_PREFIX,
  poolNamespace,
  TERMINAL_RUN_STATUSES,
} from './interfaces';
import {
  coalescedSubscribersOf,
  LIFECYCLE_COALESCED_TAG_PREFIX,
  LIFECYCLE_HEAL_WINDOW_MS,
  LIFECYCLE_ORPHAN_MS,
  LIFECYCLE_OWED_TAG_PREFIX,
  LIFECYCLE_PENDING_TAG,
  LIFECYCLE_REGISTRY_HEARTBEAT_MS,
  LIFECYCLE_REGISTRY_STALE_MS,
  LIFECYCLE_REGISTRY_TAG,
  LIFECYCLE_REGISTRY_TTL_MS,
  LIFECYCLE_REGISTRY_WORKFLOW,
  LIFECYCLE_TRACE_TAG_PREFIX,
  LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX,
  LIFECYCLE_TRIGGERED_TAG_PREFIX,
  type LifecycleKind,
  type LifecycleRegistryEntry,
  type LifecycleSubscriptionLink,
  lifecycleEventName,
  lifecycleEventOf,
  lifecycleKindOf,
  lifecycleRegistryNamespace,
  lifecycleRegistryRunId,
  lifecycleRegistrySubscriptions,
  lifecycleRunId,
  lifecycleSourceOf,
  lifecycleTraceparentOf,
  owedSubscribersOf,
  parseLifecycleEvent,
  type RepublishLifecycleResult,
  type RepublishLifecycleTarget,
  triggeredRunsOf,
  triggeredSubscribersOf,
  triggerFailedSubscribersOf,
  type WorkflowLifecycleLinks,
} from './lifecycle-events';
import {
  assertRoutes,
  codeAndDetails,
  HANDOFF_SEQ_BASE,
  handoffHandlerId,
  handoffName,
  liveHandoff,
  type OnErrorRoute,
  onErrorRunId,
  retiredHandoffName,
  routeFor,
} from './on-error';
import { CORE_ORIGIN } from './origin';
import { breakpointToken, isBreakpointToken, stepId } from './protocol';
import type { QueueConfig } from './queue';
import { remoteCallMaxAttempts, remoteCallRetries } from './remote-call-policy';
import { markRemoteEvent } from './remote-event';
import { RemoteWorkflowExecutor } from './remote-workflow-executor';
import { RUN_DISPATCH_BATCH, RunDispatchBatcher } from './run-dispatch-batcher';
import {
  nextContinuationId,
  RUN_WAIT_TOKEN_PREFIX,
  runWaitPrefix,
  runWaitTargetOf,
  settledRunOf,
} from './run-wait';
import {
  getRunsByIds,
  indexWaitersByRun,
  listSignalWaitersOfRuns,
  parseWebhookToken,
  readRunsByIds,
} from './run-waiting';
import { ANNOUNCED_SCHEDULE_TAG, type AnnouncedScheduleSync, ScheduleClient } from './schedules';
import {
  SINGLETON_ADMITTED_TAG,
  SINGLETON_RESERVED_TAGS,
  SINGLETON_TRACKED_TAG,
  singletonKeyTag,
  withoutSingletonMarkers,
  withSingletonTracked,
} from './singleton-admission';
import { SingletonGate, UnparseableStoredInput } from './singleton-gate';
import { DEFAULT_STALLED_AFTER_MS, findStalledRuns, type StalledRunInfo } from './stalled-runs';
import { StickyCache, StickyContinuation } from './sticky-continuation';
import {
  type EngineTenancy,
  inheritTenant,
  type RunTenant,
  rowTenant,
  scopeTenantQuery,
  type TenantFilter,
  tenantIdsFor,
  tenantVisible,
} from './tenancy';
import {
  grantsClientTenant,
  type TenantVerifier,
  type VerifiedTenant,
  verifyWireTenant,
} from './tenant-auth';
import { sanitizeQueueToken, tenantGroup } from './tenant-group';
import { TransportPool } from './transport-pool';
import {
  anyConditionsOf,
  anyConditionToken,
  anyHistoryEvent,
  claimAnyCheckpoint,
  dueTimer,
  enterWaitAny,
  isAnyCheckpoint,
  isAnyMember,
  removeAnyWaiters,
  resolvedAnyCheckpoint,
} from './wait-any';
import {
  type Compensation,
  type CtxHost,
  createWorkflowCtx,
  type StepRecord,
} from './workflow-ctx';
import {
  type WorkflowClass,
  type WorkflowInputOf,
  type WorkflowRef,
  workflowName,
} from './workflow-ref';

// The engine runs every body with the `WorkflowCtx` that `createWorkflowCtx` produces.
type WorkflowFn = (ctx: WorkflowCtx, input: unknown) => Promise<unknown>;

/**
 * Options for {@link WorkflowEngine.start}.
 *
 * Note the absence of `origin`: {@link WorkflowRun.origin} says which PACKAGE declared the workflow,
 * which is a property of the registered code, not of whoever started it. It is taken from the
 * registration and nothing here can override it — otherwise one caller could label its runs as
 * another lib's, and an origin filter would quietly lie.
 */
export interface StartOptions {
  /**
   * Start THIS registered version instead of the newest one. Omit (the default) and the run starts on
   * the newest registered version, exactly as it always has — this option only ever narrows.
   *
   * Resolved against the by-name@version registry, so it pins anything explicitly registered:
   * {@link WorkflowEngine.register}, {@link WorkflowEngine.registerRemote}, {@link WorkflowEngine.remote}.
   * A version that is NOT registered throws before a run row is created and NEVER falls back to
   * `latest` — a silent fallback is the exact failure this option exists to prevent (a caller that
   * asked for `name@3` and got `name@4` has no way to tell, and its run is already going).
   *
   * NOT available on a child inheriting its remote ancestor's routing (see `findInheritedRegistration`),
   * which INVENTS the version it stamps (the ancestor's). Convention routing to a live worker group of
   * the same name (`resolveRemoteByConvention`) honours a pin only when the live workers on that group
   * themselves DECLARE the pinned version (their announced registrations); a fleet that declares
   * another version, or none, is no evidence, and the pinned start throws rather than pretending. To
   * pin a cross-SDK workflow whose workers declare nothing, register it for real —
   * `engine.remote('name', { version: '2', group })` — which puts `name@2` in the registry.
   *
   * A tenant's start ({@link StartRunMessage.version}) does not throw: with no live worker declaring
   * the version yet, the run waits `blocked` (`no_live_worker`) until one does.
   */
  version?: string | undefined;
  /** Run-scoped tags, merged with the workflow's static `@Workflow({ tags })` onto the run. */
  tags?: string[] | undefined;
  /** Typed, queryable run data stamped on the run (e.g. `{ amount: 200, tier: 'pro' }`). */
  searchAttributes?: SearchAttributes | undefined;
  /**
   * Dispatch priority for a remote run — stamped on the run and carried onto every {@link WorkflowTask}
   * the engine dispatches to advance it. Higher wins; absent = unprioritised. See {@link WorkflowRun.priority}.
   */
  priority?: number | undefined;
  /**
   * Override the namespace stamped on the run. Defaults to the engine's own `namespace`. Set by the
   * control plane when it starts a run on behalf of a tenant (a {@link StartRunMessage}'s `tenant`
   * maps here), so one DB-less-tenant-facing engine can create runs across many namespaces.
   */
  namespace?: string | undefined;
  /**
   * A start-time concurrency quota for this start — at most `limit` runs sharing `key` in flight;
   * over it, `start` throws {@link ConcurrencyLimitError} and creates nothing. Overrides the
   * workflow's registered `concurrency`. See {@link ConcurrencyQuota}.
   */
  concurrency?: ConcurrencyQuota | undefined;
  /**
   * Delayed start: don't execute before this time (epoch ms, or a `Date`), compared against the
   * engine's clock. The run is created `suspended` with its `wakeAt` set to it, which is the same
   * durable timer a `ctx.sleep` parks on: nothing is held in memory, it survives restarts, and the
   * timer poller (`resumeDueTimers`) starts it once due, on any instance. A time that is not in the
   * future starts the run at once, as if it were omitted.
   *
   * A delayed run reads `suspended` until it fires (so `start` returns `suspended`, and `waitForRun`
   * settles on that right away), and skips the `run.started` event's `pending → running` hop. It
   * counts as in flight for singleton back-pressure and concurrency quotas while it waits.
   */
  startAt?: number | Date | undefined;
  /**
   * The customer this run belongs to (see {@link WorkflowRun.tenantId}). An explicit value always
   * wins; `null` starts it with no tenant. Omit it and the run takes the context tenant when tenancy
   * is on, else none.
   */
  tenantId?: string | null | undefined;
  /** The kind of {@link tenantId} (`organization`, `user`, …). Only read with an explicit `tenantId`. */
  tenantKind?: string | undefined;
}

/**
 * A dynamic {@link SingletonConfig.limit}: how many runs sharing `key` may hold a slot now. `input`
 * is the run's input as the key reads it (parsed by the workflow's input schema, when it has one).
 */
export type SingletonLimit<TInput = unknown> = (
  key: string,
  input: TInput,
) => number | Promise<number>;

/**
 * Serialize runs of a workflow that share a key — a durable, FIFO mutex (e.g. one pipeline per base).
 * Excess runs are admitted in creation order, `limit` at a time; the rest wait (suspended) and retry
 * admission on a timer until a slot frees. The store atomically reserves durable slots before
 * ordering unadmitted waiters by `(createdAt, id)`, so later starts cannot displace a holder.
 */
export interface SingletonConfig<TInput = unknown> {
  /**
   * Derive the serialization key from the workflow input. When the workflow declares an input schema
   * (`@Workflow({ input })`, or `register(..., { parseInput })`), it receives the PARSED input, the
   * same value `run(ctx, input)` gets, and `@Workflow` types `TInput` from the schema.
   */
  key: (input: TInput) => string;
  /**
   * Max concurrent runs sharing the key. Default 1 (a mutex). A function is a dynamic limit: it is
   * resolved on every admission attempt (each gated run's retry, each start's back-pressure check,
   * each release's wake), from the key and the run's input, so the queue drains faster or slower as
   * whatever it measures changes (the capacity of a pool of machines, a tenant's plan) with no
   * restart. It answers the key's TOTAL capacity: runs already holding a slot count against it. It
   * must be a non-negative integer; `0` admits no new run (holders keep their slots) until it grows.
   * A dynamic limit is honored by the engine that registers the workflow; what an
   * app announces to a control plane, a schedule or a remote start carries the value resolved then.
   */
  limit?: number | SingletonLimit<TInput>;
  /**
   * Max GATED (waiting-for-admission) runs allowed to queue behind the `limit` in-flight ones. When
   * set, `start` rejects with {@link SingletonQueueFullError} once in-flight + gated reaches
   * `limit + maxQueueDepth` — back-pressure against an unbounded same-key backlog. Omit for the
   * default unbounded queue, where every start is accepted and waits its turn. Counts
   * pending/running/suspended/blocked/cancelling runs sharing the key. A function is resolved on each
   * start from the key and the input, like a dynamic `limit`; it must answer a non-negative integer.
   * A schedule or a remote start carries the value resolved then, and an announcement states none.
   */
  maxQueueDepth?: number | SingletonLimit<TInput>;
}

/**
 * The queue of one singleton key at a moment, from {@link WorkflowEngine.singletonQueue}: how many
 * runs hold a slot, how many wait for one, and how long the oldest has waited.
 */
export interface SingletonQueueSnapshot {
  workflow: string;
  key: string;
  /**
   * The limit now. A dynamic limit is resolved with the input of the key's oldest active run, and is
   * absent when the key has none or the function throws.
   */
  limit?: number | undefined;
  /** Runs holding a slot (admitted, not yet terminal). */
  holders: number;
  /** Runs waiting for a slot, `pending` ones included. */
  waiting: number;
  /** The oldest waiter, first in line. */
  oldestWaiting?: { runId: string; since: Date; waitedMs: number } | undefined;
}

/**
 * A step failure `requeue` reset for another try: `requeue` sets a failed checkpoint's `attempts` to
 * 0, which no attempt that actually ran records. Only steps (`local`, `remote`) are matched; a
 * child's failure resets through its `signal:child:` placeholder instead. A failed compensation
 * (negative seq) stays in the history, so the worker does not run that undo again, as inline does not.
 */
function isRequeuedStepFailure(cp: StepCheckpoint): boolean {
  return (
    cp.status === 'failed' &&
    cp.attempts === 0 &&
    cp.seq >= 0 &&
    (cp.kind === 'local' || cp.kind === 'remote')
  );
}

/** Union of a workflow's static tags and a run's start-time tags, de-duplicated, or undefined if none. */
function mergeTags(staticTags?: string[], runTags?: string[]): string[] | undefined {
  if (!staticTags?.length && !runTags?.length) return undefined;
  return [...new Set([...(staticTags ?? []), ...(runTags ?? [])])];
}

/** A breakpoint checkpoint's `name` is `breakpoint` (or `breakpoint:<label>`). This name — not the
 *  reused `signal` kind — is the explicit marker the dashboard and `continue()` detect it by. */
const BREAKPOINT = 'breakpoint';

/** Appended to `awaitingDecisionTaskId` once a lost dispatched turn was counted, so it is counted
 *  once however long its re-drive waits; the next dispatch replaces the whole marker. */
const LOST_TURN_SUFFIX = ':lost';
/** Appended to `awaitingDecisionTaskId` when a turn's lapsed deadline was pushed out once after an
 *  engine boot, so a fleet that keeps restarting cannot postpone the same turn again. */
const GRACED_TURN_SUFFIX = ':grace';

/**
 * Whether `run` still awaits the turn `decision` answers: its marker, with or without the markers
 * {@link noteLapsedTurn} appends. A late decision of a turn counted as lost but not yet re-dispatched is
 * still that turn's answer; once the re-drive dispatches, the marker names the next turn instead.
 */
function awaitsDecision(run: WorkflowRun, decision: { taskId: string }): boolean {
  const marker = run.awaitingDecisionTaskId;
  return marker !== undefined && awaitedTaskId(marker) === decision.taskId;
}

/** The turn's own task id, without the markers {@link noteLapsedTurn} appends to it. */
function awaitedTaskId(marker: string): string {
  let id = marker;
  if (id.endsWith(LOST_TURN_SUFFIX)) id = id.slice(0, -LOST_TURN_SUFFIX.length);
  if (id.endsWith(GRACED_TURN_SUFFIX)) id = id.slice(0, -GRACED_TURN_SUFFIX.length);
  return id;
}
/** Pending runs one {@link WorkflowEngine.runPending} poll takes at most. */
const PENDING_POLL_BATCH = 100;
/** Default size of the sticky continuation cache (see {@link WorkflowEngineDeps.stickyRuns}). */
const DEFAULT_STICKY_RUNS = 1000;
/** Default idle limit of a parked body in the sticky cache. */
const DEFAULT_STICKY_IDLE_MS = 300_000;
const isBreakpoint = (cp: { status: string; name: string }): boolean =>
  cp.status === 'pending' && cp.name.startsWith(BREAKPOINT);

/** How long a read of the onError routes a fleet announces is reused. */
const ANNOUNCED_ROUTES_TTL_MS = 5_000;
/** How long a read of the execution timeouts a fleet announces is reused by the timeout sweep. */
const ANNOUNCED_TIMEOUTS_TTL_MS = 15_000;

/**
 * One `onEvent` subscription the fleet announces, with the namespace its announcer serves: `null` for
 * an engine with no namespace, which publishes the settled runs of every namespace.
 */
interface AnnouncedSubscription {
  event: string;
  workflow: string;
  namespace: string | null;
  /** Announced by a Node engine (every registry run, and a descriptor of runtime `node`). */
  node: boolean;
}

/** A read of the fleet's announced subscriptions; see `WorkflowEngine.announcedSubscriptions`. */
interface AnnouncedSubscriptions {
  at: number;
  ok: boolean;
  /** Subscribers by event name, from every announcer. */
  byEvent: Map<string, Set<string>>;
  entries: AnnouncedSubscription[];
}

/** Which subscribers `WorkflowEngine.publishSettled` publishes a settled run's event to. */
interface LifecyclePublishOptions {
  /** A republish: these subscribers, whether or not the run owes them. */
  only?: ReadonlySet<string> | undefined;
  /** Subscribers only other instances have, owed the event again (written as owed tags). */
  owe?: readonly string[] | undefined;
  /** A heal: subscribers the run missed, published to as if they were owed. */
  heal?: readonly string[] | undefined;
}

/** What `WorkflowEngine.publishSettled` did: the subscribers it reached and the ones that failed. */
interface LifecyclePublishOutcome {
  reached: { workflow: string; runId?: string }[];
  failed: { workflow: string; error: unknown }[];
}

/**
 * The namespace an announcer serves: the descriptor's own, else the tenant suffix of the group it
 * consumes (`<name>@<tenant>`), else `default`.
 */
/**
 * A quota or singleton key a tenant start carries, scoped to the tenant's namespace (`<ns>/<key>`),
 * so two tenants using the same key never share a slot. The `default` namespace keeps the bare key.
 */
function tenantScopedKey(namespace: string | undefined, key: string): string {
  return namespace && namespace !== 'default' ? `${namespace}/${key}` : key;
}

/** A workflow body that fails its turn with `error` before doing anything. */
function failingBody(error: Error): WorkflowFn {
  return async () => {
    throw error;
  };
}

/** The run error an {@link UnparseableStoredInput} settles a run with (code `invalid_input`). */
function storedInputError(invalid: UnparseableStoredInput): StepError {
  return {
    message: invalid.error.message,
    code: 'invalid_input',
    retryable: false,
    details: { issues: invalid.error.issues },
  };
}

/**
 * A caller's start tags without any `singleton:<key>` tag: that prefix is the engine's (see
 * `ENGINE_MINTED_TAG_PREFIXES`), and admission, wake-ups and convention serving read a run's
 * key from it. A caller tag there would let a run queue or be admitted under a key its input does
 * not have. Also drops one carried over from another run (`retryWithInput`), whose key is
 * re-derived from the new input.
 */
function callerTags(tags: string[] | undefined): string[] | undefined {
  return tags?.filter((tag) => !tag.startsWith(SINGLETON_TAG_PREFIX));
}

const SINGLETON_TAG_PREFIX = 'singleton:';

/**
 * The key of the `singleton:` tag the engine stamped on a run (never the `durable:singleton:*`
 * markers): the last one, see {@link singletonKeyTag}. A run started since 0.104.0 carries one
 * ({@link callerTags} drops a caller's); an older run may still carry a caller's ahead of it.
 */
function singletonKeyOf(run: Pick<WorkflowRun, 'tags'>): string | undefined {
  return singletonKeyTag(run.tags)?.slice('singleton:'.length);
}

/**
 * The singleton gate of a workflow served by convention: the key a starter evaluated (`wire`, at
 * start), else the run's own `singleton:<key>` tag (a turn), admitted against the limit the live
 * workers announce. A run with a key tag whose workers state no singleton (or announce nothing) is
 * not gated; one whose workers cannot be read is gated at the limit `1`, the declared default.
 */
function conventionSingleton(
  run: Pick<WorkflowRun, 'tags'>,
  /** `null`: the announcement could not be read. `undefined`: nothing announces the workflow. */
  announced: WorkflowRegistration | null | undefined,
  wire: StartRunSingleton | undefined,
): SingletonConfig | undefined {
  if (wire !== undefined) {
    const key = wire.key;
    return {
      key: () => key,
      ...(typeof wire.limit === 'number' ? { limit: wire.limit } : {}),
      ...(typeof wire.maxQueueDepth === 'number' ? { maxQueueDepth: wire.maxQueueDepth } : {}),
    };
  }
  const key = singletonKeyOf(run);
  if (key === undefined || announced === undefined) return undefined;
  // Unreadable: keep gating (at the default limit) rather than let a run past the mutex on a blip.
  if (announced === null) return { key: () => key, limit: 1 };
  const declared = announced.options?.singleton;
  if (declared === undefined) return undefined;
  return { key: () => key, limit: typeof declared.limit === 'number' ? declared.limit : 1 };
}

function servedNamespace(namespace: string | undefined, group: string | undefined): string {
  if (namespace) return namespace;
  const at = group?.lastIndexOf('@') ?? -1;
  return group && at >= 0 && at < group.length - 1 ? group.slice(at + 1) : 'default';
}

/**
 * The subscribers of `event` announced for the settled runs of `namespace`: by announcers serving
 * that namespace and by engines with no namespace; `null` is every namespace. `nodeOnly` keeps the
 * Node engines' alone.
 */
function announcedIn(
  snapshot: AnnouncedSubscriptions,
  event: string,
  namespace: string | undefined | null,
  nodeOnly = false,
): Set<string> {
  const scope = namespace === null ? null : runNamespace(namespace);
  const subscribers = new Set<string>();
  for (const entry of snapshot.entries) {
    if (entry.event !== event || (nodeOnly && !entry.node)) continue;
    if (scope === null || entry.namespace === null || entry.namespace === scope) {
      subscribers.add(entry.workflow);
    }
  }
  return subscribers;
}

/** The namespace a run belongs to: its own, `default` when it has none. */
function runNamespace(namespace: string | undefined): string {
  return namespace || 'default';
}

/** What a run that handed its failure to an onError handler settles as, or that it keeps waiting. */
type HandoffOutcome =
  | { kind: 'completed'; output: unknown }
  | { kind: 'suspended' }
  | { kind: 'failed'; error: StepError };

interface RegisteredWorkflow {
  name: string;
  version: string;
  fn: WorkflowFn;
  /** Where a failed run of this workflow is routed instead of failing. See {@link OnErrorRoute}. */
  onError?: OnErrorRoute[] | undefined;
  /** Static `@Workflow({ tags })` — merged with per-run tags onto each run at start. */
  tags?: string[] | undefined;
  /** Per-key serialization (a durable mutex). See {@link SingletonConfig}. */
  singleton?: SingletonConfig | undefined;
  /** Start-time concurrency quota (reject over the limit). See {@link ConcurrencyConfig}. */
  concurrency?: ConcurrencyConfig | undefined;
  /** Max wall-clock lifetime (ms) before a run is cancelled by `sweepTimeouts`. */
  executionTimeoutMs?: number | undefined;
  /** Validate the input at start; throw to reject before a run is created. Validator-agnostic. */
  validateInput?: ((input: unknown) => void | Promise<void>) | undefined;
  /** The input as the body sees it (a schema's parsed value): what the `singleton` and `concurrency`
   *  keys receive. Absent: they receive the input as sent. See {@link WorkflowEngine.register}. */
  parseInput?: ((input: unknown) => unknown) | undefined;
  /** Typed/validated `searchAttributes` shape. When set, `ctx.upsertSearchAttributes` validates the
   *  merged result against it (see `createWorkflowCtx`). See `WorkflowMeta.searchAttributes`. */
  searchAttributesSchema?: SearchAttributesSchema | undefined;
  /** Events that start a fresh run of this workflow when published. See `publishEvent`. */
  onEvent?: OnEventEntry[] | undefined;
  /** Coalesce `onEvent` triggers: debounce (fire once it's quiet) or batch (fire on size/window). */
  eventBatch?: EventBatchConfig | undefined;
  /** Set for a workflow advanced by DISPATCH instead of an inline `fn`: a cross-SDK (e.g. Python)
   *  body via {@link WorkflowEngine.registerRemote}, OR a group-served TS body via
   *  `register(..., { group, executor })`. The engine hands the run's history to `executor` (which
   *  dispatches a workflow task to `group`) rather than running `fn` in-process. See
   *  {@link WorkflowExecutor}. */
  remote?: { group: string; executor: WorkflowExecutor };
  /** Capabilities a live worker must advertise to run this workflow's turns (handshake design §7.5).
   *  Enforced before each remote turn's dispatch: if descriptors are published on its group but none is
   *  capable+compatible, the run parks `blocked`. Absent/empty = "runs anywhere". */
  requires?: string[] | undefined;
  /** True when `fn` is a real in-process body (`register`), false/absent for a body-less remote whose
   *  `fn` is the throwing stub (`registerRemote` / a synthesized remote child). Gates
   *  {@link WorkflowEngine.workflowBody} so an in-app worker only ever gets a runnable body. */
  hasBody?: boolean | undefined;
  /** The package that declared this workflow, stamped onto every run it starts. See
   *  {@link WorkflowRun.origin}. Absent = unknown; the engine never substitutes a default. */
  origin?: string | undefined;
  /**
   * Whether {@link version} is a fact somebody stated or the engine's placeholder.
   *
   * Only ever `false` on a registration synthesized by convention resolution against a fleet that
   * announced no version. Every other registration carries the version its author wrote, so the
   * field is absent (= stated) and nothing changes for them.
   *
   * It exists because the alternative — a `'1'` that nobody chose, indistinguishable from a `'1'`
   * somebody did — is what let a version pin pass by construction. See {@link VERSION_UNDECLARED_TAG}.
   */
  versionDeclared?: boolean | undefined;
}

/**
 * Stamped on a run whose workflow version NOBODY declared: a remote resolved by convention, served
 * by a worker that announces no version for it (an SDK too old to publish a descriptor, or a body
 * whose author simply never stated one).
 *
 * ## Why a run has to carry this
 *
 * Such a run's `workflowVersion` is `'1'`, the engine's convention default. That value is a routing
 * placeholder, not an observation — and read back later it is indistinguishable from a worker that
 * genuinely declared version `'1'`. Any check comparing an authored pin against it therefore passes
 * whenever the pin is `'1'` and fails whenever it is not, regardless of what the callee actually is.
 * A check that cannot fail is worse than no check, because it reads as a guarantee.
 *
 * The tag is the difference, carried ON the run so a retrospective check needs no second read: a
 * caller that pinned a version can see that the version it is comparing against was never stated,
 * and say so, instead of reporting a match it did not really make. It is deliberately a tag rather
 * than a new column — every store already persists and queries tags, so this needs no migration and
 * shows up in run listings and dashboards for free. Follows the `singleton:<key>` precedent for an
 * engine-stamped reserved tag.
 *
 * A run whose callee DOES declare a version never carries it; that run's version is the declared one
 * and a pin against it is genuinely checked.
 */
export const VERSION_UNDECLARED_TAG = 'version:undeclared';

/**
 * The `error.code` of a run a tenant started while no live worker served it yet (see
 * `WorkflowEngine.startForTenant`). The run is parked `blocked` and the blocked-recovery poll starts
 * it as soon as a worker on its group (declaring its pinned version, when it has one) is live. It is
 * never dead-lettered for waiting: a start is a request queued for its consumer, however late that
 * consumer boots. Cancel it to drop it.
 */
export const NO_LIVE_WORKER = 'no_live_worker';

/**
 * How long an adopted tenant schedule may go unannounced by every live worker of its app before the
 * control plane pauses it (see `WorkflowEngine.syncAnnouncedSchedules`). Long enough to ride out a
 * rolling deploy; a schedule is never deleted for missing.
 */
export const DEFAULT_ANNOUNCED_SCHEDULE_GRACE_MS = 10 * 60_000;

/** A tenant start whose input the control plane's registration rejected (see `startForTenant`). */
class TenantStartInvalid extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'TenantStartInvalid';
  }
}

/** The longest a run parked {@link NO_LIVE_WORKER} waits between two checks of the live fleet. */
const NO_LIVE_WORKER_MAX_POLL_MS = 60_000;

const versionKey = (name: string, version: string): string => `${name}@${version}`;

/**
 * The routing token a dispatched step lands on: the step's own name, suffixed by the tenant the RUN
 * belongs to. `runNamespace` — not the executing engine's namespace — is the tenant axis, because an
 * operator (namespace unset) drives runs of EVERY tenant: deriving the token from the engine would
 * send a tenant's work to the operator's own bare pool. This mirrors what an out-of-process worker
 * already does for the bodies it replays (it stamps its own partition onto each emitted `call`
 * command, see the worker SDK's `resolveCallGroup`) — the in-process executor had no equivalent,
 * which is exactly the gap this closes.
 *
 * An explicit {@link StepDef.partition} still wins, so a step pinned to a dedicated pool stays pinned.
 * `tenantGroup` maps `undefined`/`''`/`'default'` to the BARE token, so a single-tenant deployment
 * (and every `default`-namespace run) keeps byte-identical wire names.
 */
/** How many checkpoint writes / dispatches a step fan sends at once. */
const STEP_FAN_CHUNK = 200;
/** Most step events one control-plane message carries (see {@link WorkflowEngine.broadcastEvents}). */
const STEP_EVENTS_PER_BROADCAST = 500;

const isStepEvent = (event: EngineEvent): boolean => event.type.startsWith('step.');
/** Most seqs of a step fan one {@link StateStore.getCheckpoints} call re-reads. */
const FAN_REREAD_CHUNK = 1000;
/**
 * Most steps of a fan one write-then-dispatch round of {@link WorkflowEngine.sendStepFan} carries.
 * Workers start on a round's steps while the next round's checkpoints are written, instead of
 * waiting for every checkpoint of a wide fan to commit.
 */
const STEP_FAN_SEND_ROUND = 2000;

/** Tries, and the first backoff, for telling a parent that its child finished (see `deliverToParent`). */
const PARENT_NOTIFY_ATTEMPTS = 4;
const PARENT_NOTIFY_BACKOFF_MS = 250;

/** How often, at most, and how many times a wake dropped on a held lease looks again (see `recheckAfterLease`). */
const LEASE_RECHECK_MAX_MS = 2_000;
const LEASE_RECHECK_SLACK_MS = 100;
const LEASE_RECHECK_ATTEMPTS = 30;
/** How often, at most, an explicit retry of a `failed` run polls a lease it found held (see `takeLeaseForRetry`). */
const RETRY_LEASE_POLL_MS = 100;

/**
 * Why a run is being woken: a step fan's barrier opened (`fans`: the fan's first seq -> the highest
 * seq of the batch that opened it), or anything else (`generic`). A turn that read a fan settled at
 * least that far has seen what a fan wake brings, so a wake kept for it while that turn held the
 * lease is spent (see {@link WorkflowEngine.honorWakeRequests}).
 */
interface WakeReason {
  generic: boolean;
  fans: Map<number, number>;
}

/** The payload of a wake request kept for a fan wake: `[firstSeq, seq]` pairs. */
interface FanWakeRequest {
  fans: [number, number][];
}

/**
 * Whether the turn that served `served` and read the fans in `settledFans` (first seq -> highest
 * seq read with nothing in flight) has seen what `request` asks for.
 */
function wakeSeen(
  request: { id?: string | undefined; payload: unknown },
  settledFans: Map<number, number>,
  served: Set<string>,
): boolean {
  if (request.id !== undefined && served.has(request.id)) return true;
  return (
    isFanWakeRequest(request.payload) &&
    request.payload.fans.every(([first, seq]) => (settledFans.get(first) ?? -1) >= seq)
  );
}

function isFanWakeRequest(payload: unknown): payload is FanWakeRequest {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    Array.isArray((payload as FanWakeRequest).fans)
  );
}

/** An implicit turn executing on this instance, and the one turn after it that later wakes share. */
interface WakeTurn {
  again?: Deferred<RunResult>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A wake nobody awaits must not surface as an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/**
 * The {@link RunDispatch.key} of the `pending` state a run entered at `at`: the same for every
 * dispatch of that state (a start re-sent by the poll), so a transport can drop the repeat.
 */
const pendingStateKey = (at: Date): string => String(new Date(at).getTime());

/**
 * The {@link RunDispatch.key} of a run put back to `pending` (a retry, a recovery): a new pending
 * state, never the key of the run's earlier start, even within the same millisecond.
 */
const freshPendingKey = (): string => `${Date.now()}-${globalThis.crypto.randomUUID().slice(0, 8)}`;

/**
 * The buffered-event name of the wake requests kept for a run (see `requestWakeAfterTurn`). An
 * engine before 0.86 kept them as buffered signals under the same token; those are still taken.
 */
const wakeRequestToken = (runId: string): string => `durable:wake-after-turn:${runId}`;

/** The most wake requests of one run read at once. */
const WAKE_REQUEST_SCAN = 100;

/** A wake request kept for a run: its buffered event's id, or none for one kept as a buffered signal. */
interface KeptWake {
  id: string;
  payload: unknown;
}

/** The checkpoint name prefix of an awaited child: `signal:child:<childId>`. */
const CHILD_SIGNAL_PREFIX = 'signal:child:';

/** A child a run waits on: its id, and the seq and fan group of the run's wait for it. */
interface AwaitedChild {
  childId: string;
  seq: number;
  parallelGroup?: string | undefined;
}

/** Default {@link WorkflowEngineDeps.signalIdTtl}: 7 days. */
const DEFAULT_SIGNAL_ID_TTL_MS = 7 * 86_400_000;

/** {@link WorkflowEngine.sweepExpiredSignalIds}: records deleted per statement. */
const SIGNAL_ID_SWEEP_BATCH = 500;

/** {@link WorkflowEngine.sweepBufferedSignals}: rows read per page. */
const BUFFERED_SWEEP_PAGE = 500;
/** {@link WorkflowEngine.sweepBufferedSignals}: pages per call, so one tick stays short. */
const BUFFERED_SWEEP_PAGES_PER_CALL = 4;
/**
 * {@link WorkflowEngine.sweepBufferedSignals}: wall-clock budget of one call. It runs inside the
 * timer poll, ahead of the schedules, so it must not hold the tick: past the budget it starts no
 * further page or parent read, and the next call resumes where this one stopped.
 */
const BUFFERED_SWEEP_BUDGET_MS = 250;
/** {@link WorkflowEngine.sweepBufferedSignals}: rest between two full passes over the table. */
const BUFFERED_SWEEP_REST_MS = 10 * 60_000;
/** How many finished children `deliverFinishedChildren` settles at once. */
const DELIVER_CHUNK = 50;

/** The most results of one run settled by one batched write (see `completeRemoteResult`). */
const RESULT_BATCH_MAX = 256;

/**
 * Whether a settled result resumes its run: not (`false`), for a step fan whose barrier it opened
 * (the fan's first seq, and the batch's highest seq of it), or for anything else (`true`).
 */
type ResultWake = boolean | { first: number; seq: number };

/** A step result waiting for its run's next batched settle. */
interface QueuedResult {
  result: StepResult;
  resolve: (wake: ResultWake) => void;
  reject: (err: unknown) => void;
}

/** One result's part of a batched settle: whether it resumes the run, or why it could not settle. */
type ResultOutcome = ResultWake | { error: unknown };

function isResultError(outcome: ResultOutcome): outcome is { error: unknown } {
  return typeof outcome === 'object' && 'error' in outcome;
}

/**
 * The one result of a batch that resumes its run, and why: a step fan's barrier opening carries the
 * fan (so a wake kept for it can be recognized as seen, see `honorWakeRequests`); a failure, a step
 * outside a fan, or more than one fan opening at once is a plain wake.
 */
class FanWakeCollector {
  private carrier: number | undefined;
  private generic = false;
  private fan: number | undefined;
  /** The highest seq the batch settled, per fan. */
  private readonly highest = new Map<number, number>();

  /** A checkpoint the batch settled. */
  note(cp: StepCheckpoint): void {
    const fan = parseStepFanGroup(cp.parallelGroup);
    if (fan)
      this.highest.set(fan.firstSeq, Math.max(this.highest.get(fan.firstSeq) ?? cp.seq, cp.seq));
  }

  /** A settled checkpoint that resumes the run. */
  add(index: number, cp: StepCheckpoint, status: StepResult['status']): void {
    this.carrier = index;
    const fan = parseStepFanGroup(cp.parallelGroup);
    if (!fan || status === 'failed' || (this.fan !== undefined && this.fan !== fan.firstSeq)) {
      this.generic = true;
      return;
    }
    this.fan = fan.firstSeq;
  }

  applyTo(outcomes: ResultOutcome[]): ResultOutcome[] {
    if (this.carrier === undefined) return outcomes;
    const seq = this.fan === undefined ? undefined : this.highest.get(this.fan);
    outcomes[this.carrier] =
      this.generic || this.fan === undefined || seq === undefined ? true : { first: this.fan, seq };
    return outcomes;
  }
}

/** Fisher–Yates, in place. */
function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j] as T, items[i] as T];
  }
  return items;
}

function stepGroup(step: { name: string; partition?: string | undefined }, runNamespace?: string) {
  return tenantGroup(sanitizeQueueToken(step.name), step.partition ?? runNamespace);
}

/** True when version `a` is newer than `b` (numeric when both parse as numbers, else natural sort). */
function isNewerVersion(a: string, b: string): boolean {
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na > nb;
  return a.localeCompare(b, undefined, { numeric: true }) > 0;
}

/** What a remote worker hands back: the output plus when it actually began (for queue-wait timing). */
interface RemoteResolution {
  output: unknown;
  startedAt?: number | undefined;
  events?: StepEvent[] | undefined;
}

interface PendingRemote {
  resolve: (result: RemoteResolution) => void;
  reject: (error: Error) => void;
}

/**
 * The statuses a turn's completed/failed outcome may be written over: every status except the
 * genuinely final `cancelled`, `completed` and `dead`. `failed` is included because an explicit
 * retry re-drives a failed run from that status; `cancelling` because a turn that finishes the body
 * while a compensating cancel was requested settles as it always has (completion wins). The settle is
 * a compare-and-set on this set, so a run that reached a final state through another path while the
 * turn executed (an operator's `cancel()`, a timeout sweep, a dead-letter) keeps it.
 */
const SETTLE_ELIGIBLE_STATUSES: RunStatus[] = [
  'pending',
  'running',
  'suspended',
  'blocked',
  'failed',
  'cancelling',
];

/** The statuses {@link WorkflowEngine.sweepTimeouts} cancels once a run outlives its
 *  `executionTimeout` — every unfinished one except `cancelling` (see the method for why). */
const TIMEOUT_SWEPT_STATUSES: RunStatus[] = ['pending', 'running', 'suspended', 'blocked'];

/**
 * The statuses a suspend (or a `blocked` park) may be written over: {@link SETTLE_ELIGIBLE_STATUSES}
 * minus `cancelling`, so a compensating cancel requested while the turn ran is not parked away as an
 * ordinary suspension. The compensation turn queued behind this one (or recovery) finishes it.
 */
const SUSPEND_ELIGIBLE_STATUSES: RunStatus[] = SETTLE_ELIGIBLE_STATUSES.filter(
  (status) => status !== 'cancelling',
);

/** How many orphaned runs one {@link WorkflowEngine.recoverIncomplete} pass asks the store for. */
const RECOVERY_BATCH = 500;

/** {@link WorkflowEngine.sweepRunWaits}: how many waited-on runs one status read covers. */
const RUN_WAIT_BATCH = 500;

/** Default `trackStepStart`: a local step still running after this long is checkpointed `running`. */
const DEFAULT_STEP_START_AFTER_MS = 1_000;

/** `trackStepStart` as the engine uses it: a delay no timer can take (NaN, negative) is refused. */
function stepStartTracking(
  option: boolean | { afterMs: number } | undefined,
): boolean | { afterMs: number } {
  if (option === undefined) return { afterMs: DEFAULT_STEP_START_AFTER_MS };
  if (typeof option === 'boolean') return option;
  if (!(option.afterMs >= 0)) {
    throw new Error(`trackStepStart.afterMs must be a number of milliseconds >= 0`);
  }
  // Node runs a longer timer after 1 ms instead.
  return { afterMs: Math.min(option.afterMs, 2 ** 31 - 1) };
}

/** The placeholder a local step's body shows while it runs, overwritten by its outcome. */
function runningCheckpoint(step: StepRecord): StepCheckpoint {
  return stepCheckpoint({
    runId: step.runId,
    seq: step.seq,
    name: step.name,
    kind: step.kind,
    status: 'running',
    input: step.input,
    events: step.events,
    attempts: step.attempts,
    workerGroup: step.workerGroup,
    enqueuedAt: step.enqueuedAt,
    startedAt: step.startedAt,
    finishedAt: step.startedAt, // until the body settles
  });
}

/** {@link WorkflowEngine.purgeRuns}: how many runs one read of children covers. */
const SUBTREE_READ_BATCH = 500;

/** Rows grouped by their `runId`, each group in the order given. */
function byRunId<T extends { runId: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.runId);
    if (group) group.push(row);
    else groups.set(row.runId, [row]);
  }
  return groups;
}

/** The children a run awaits right now, read off its own live `child:` waiters. */
function awaitedChildrenOf(waiters: readonly SignalWaiter[]): string[] {
  return (
    waiters
      // A `waitForAny` child condition may name any run, not only one this run started.
      .filter((w) => w.token.startsWith('child:') && !isAnyMember(w))
      .map((w) => w.token.slice('child:'.length))
  );
}

/** See `WorkflowEngine.runGates`. */
interface RunGate {
  /** The last execution chained for the run in this process: the one running, or the queued one. */
  tail: Promise<RunResult>;
  /** The resume waiting for `tail`'s predecessor; later resumes coalesce into it until it starts. */
  queued?: { allowFailed: boolean; result: Promise<RunResult> } | undefined;
}

/**
 * A turn's ask that its settle let go of the run's lease in the same write (see
 * `WorkflowEngine.settleRun`); `released` is set once the write did.
 */
interface SettleLeaseRelease {
  released: boolean;
}

/**
 * The patch fields that clear a run's lease. Every store maps `lockedBy`/`lockedUntil` in an
 * `updateRun`/`updateRunIf` patch (the StateStore contract pins it), so a settle that carries them
 * lets go of the lease in its own write, on every store, instead of one more `releaseRunLock`.
 */
const LEASE_RELEASE = { lockedBy: undefined, lockedUntil: undefined } as const;

/** A terminal/suspended transition handed to {@link WorkflowEngine.settleRun}. */
type RunOutcome =
  | { kind: 'completed'; output: unknown }
  | { kind: 'failed'; error: StepError }
  | { kind: 'suspended'; wakeAt?: number | undefined }
  | { kind: 'blocked'; blocked: BlockedDispatch };

/**
 * What {@link WorkflowEngine.unwindCompensations} returns when the run must keep waiting on a
 * dispatched compensation — `wakeAt` set while backing off a durable retry (the due-timer poller
 * re-drives it once elapsed), absent while freshly dispatched/in flight (only the worker's result,
 * via `completeRemoteResult`, re-drives it). `undefined` (no `UnwindPending`) means every
 * compensation resolved. Deliberately NOT a `RunResult`: the two callers persist "still unwinding"
 * differently (a plain `suspended` run for the failure path; `cancelling` held as-is for the cancel
 * path — see `compensateAndCancel`), so the settling is left to them.
 */
interface UnwindPending {
  wakeAt?: number | undefined;
}

export interface WorkflowEngineDeps {
  store: StateStore;
  /** A single task transport. Shorthand for a one-entry `transports` pool (id `default`). */
  transport?: Transport | undefined;
  /**
   * An ordered pool of named transports. The engine dispatches on the first and fails over to the
   * next on a dispatch error; a step pins one via `ctx.step(step, input, { transport: id })`. Use
   * this instead of `transport` for failover / multi-broker setups.
   */
  transports?: NamedTransport[] | undefined;
  /**
   * Cross-instance broadcast pub/sub for lifecycle events + cancellation (see {@link ControlPlane}).
   * Separate from the task `transport`; omit for a single-instance / local-only setup. A transport
   * that can also broadcast may be passed here as well.
   */
  controlPlane?: ControlPlane | undefined;
  /** Epoch-ms clock; injectable for tests. Defaults to `Date.now`. */
  clock?: (() => number) | undefined;
  /**
   * Flow-control admission backend for `ctx.step(step, input, { queue })`. Defaults to an in-process
   * {@link InMemoryAdmissionBackend} (per-instance caps). Inject a store/Redis-backed backend to make
   * concurrency / rate-limit / ordering GLOBAL across engine replicas.
   */
  admission?: AdmissionBackend | undefined;
  /** Unique id for this engine instance, used for recovery leases. Defaults to a random id. */
  instanceId?: string | undefined;
  /**
   * Worker-pool partition for this engine. Stamped on every run it creates; the poll paths
   * (`runPending`/`recoverIncomplete`/`resumeDueTimers`/`sweepTimeouts`) only act on runs in this
   * namespace. Set distinct values to safely share ONE state store across non-interchangeable pools
   * (e.g. local dev vs a cluster). **Omit it to make this engine an OPERATOR** — an unset namespace
   * drives/recovers/resumes runs of EVERY namespace (the poll filters no-op, the resume/decision
   * guards fall through) and leaves the transport on its bare prefix. This is the hosted control
   * plane: "ver tudo = ausência de namespace".
   */
  namespace?: string | undefined;
  /**
   * Verifies the signed tenant token a store-less tenant worker presents in the `tenant` field of a
   * {@link StartRunMessage}, and DERIVES the run's namespace from it (see `hmacTenantVerifier`).
   * A message whose token is rejected (or whose verifier throws) is dropped without creating a run.
   * Absent: the wire `tenant` is trusted verbatim, as before.
   */
  verifyTenant?: TenantVerifier | undefined;
  /** Recovery lease duration in ms — how long this instance owns a run it picked up. Default 30s. */
  leaseMs?: number | undefined;
  /**
   * Cap how many times crash-recovery may pick up the same still-`running` run before giving up and
   * moving it to the `dead` dead-letter state (a poison pill that crashes the process every boot).
   * A workflow turn dispatched to a worker spends the same budget each time it is lost: its
   * re-drive deadline passes with no decision and no heartbeat (its worker died, or the task with
   * it), so a turn that keeps killing its worker also ends `dead` instead of being re-dispatched
   * for ever. Omit for unlimited (the default — recovery always retries).
   */
  maxRecoveryAttempts?: number | undefined;
  /**
   * How long (ms) a run may stay due while NO instance can resume it because its workflow version is
   * not registered anywhere, before it is moved to `dead` (code `workflow_not_registered`). A rolling
   * deploy skips such a run on purpose (skew protection): the pod still on the prior version picks it
   * up within seconds. A run that stays unresumable far past that — its workflow was renamed or
   * deleted — would otherwise be retried and logged on every tick forever. The clock starts when the
   * run became due (its `wakeAt` for a parked run, its last update otherwise), so a long sleep is not
   * counted. Default 24h; `0` disables (skip forever). A non-finite or negative value falls back to
   * the default.
   */
  unregisteredWorkflowGraceMs?: number | undefined;
  /**
   * Opt-in liveness deadline (ms) for a remote workflow `advance`. If the worker neither returns a
   * decision NOR sends a run-scoped {@link Heartbeat} within this window, the engine presumes it dead:
   * it rejects the advance with {@link RemoteWorkflowTimeout}, releases the lease, and lets recovery
   * re-drive (replaying completed steps from history). Each beat REARMS the window, so a worker still
   * legitimately replaying a long turn (it keeps beating) is never re-driven — closing the duplicate-
   * side-effect hazard a fixed {@link RemoteWorkflowExecutor} `timeoutMs` cannot avoid. Omit (default)
   * for the prior unbounded await — byte-identical behavior when unset. If a `RemoteWorkflowExecutor` is
   * ALSO constructed with its own `timeoutMs`, the shorter of the two deadlines wins; prefer setting only
   * one (this rearmed window for heartbeat-aware workers, or the fixed `timeoutMs` otherwise).
   *
   * A turn DISPATCHED over a broker (a tenant's or another SDK's worker) is never left without a
   * deadline: unset, its window is {@link reconcileMs} (5 min by default), so a run whose worker died
   * holding the turn is re-driven instead of waiting forever. `reconcileMs: 0` with this unset keeps
   * the old unbounded wait.
   */
  remoteAdvanceSilenceMs?: number | undefined;
  /**
   * Fallback re-drive window (ms) for a run that SUSPENDS with no natural timer — i.e. it's waiting on
   * an EVENT to wake it (a child's completion, a signal, a remote step with no `timeoutMs`) rather than
   * a `ctx.sleep`. Those events re-drive the run directly; but if the wake is LOST (the delivering pod
   * crashed / rolled mid-handoff), the run would otherwise sit `suspended` forever with `wakeAt: null` —
   * invisible to both the timer poller (no `wakeAt`) and crash-recovery (no lease). This stamps a
   * fallback `wakeAt` so {@link resumeDueTimers} re-drives it after the window; the re-drive is an
   * idempotent replay (a still-pending dependency re-suspends via the checkpoint guard, a settled one
   * advances), so it's a safe self-heal, not a retry that can double-dispatch. The primary event path
   * still wins first for a healthy run (it re-drives long before this fires), so this only ever fires
   * for a genuinely-orphaned run. Default 5min; set `0` to disable (the prior wake-forever behavior).
   *
   * Also the default re-drive window of a workflow turn dispatched to a remote worker when
   * {@link remoteAdvanceSilenceMs} is unset (see there).
   */
  reconcileMs?: number | undefined;
  /**
   * How long an in-flight run must sit untouched, with the stranded signature (a wake-forever
   * suspension, or an old pending remote step with no live lease), before the
   * {@link WorkflowEngine.onStalled} listeners are notified. Default 900 000 (15 min); floored at
   * 60 000. The sweep ({@link WorkflowEngine.sweepStalled}) only does work when a listener is
   * registered.
   */
  stalledAfterMs?: number | undefined;
  /**
   * The most due timers one {@link WorkflowEngine.resumeDueTimers} pass loads and drives, most
   * overdue first. Every driving instance runs that pass each tick, so a wave of thousands of due
   * runs (a recovery after an outage, a fan's children waking together) is worked through in
   * batches instead of every instance loading and walking all of it. Default 500.
   */
  timerBatchSize?: number | undefined;
  /**
   * Retention for a BUFFERED event that no `waitForEvent` ever claims (see
   * {@link WorkflowEngine.publishEvent}'s buffering — a publish matching no live waiter keeps ONE
   * copy around for a later matching wait). Default `undefined`: keep it until consumed, same as
   * {@link StateStore.bufferSignal}'s buffered signals — no silent expiry. Set a duration (ms) to
   * have the {@link resumeDueTimers} reconcile pass prune rows past `publishedAt + eventBufferTtlMs`
   * as it encounters them. Scoped to event NAMES the current reconcile tick's registered waiters
   * reference (the sweep has no reason to otherwise enumerate every buffered name) — a name with a
   * stale buffered event but zero waiters ever registered against it is not visited by this pass; that
   * is an accepted gap given `listBufferedEvents` is name-scoped by design (see interfaces.ts), not a
   * bug to route around here.
   */
  eventBufferTtlMs?: number | undefined;
  /**
   * How long `signal(token, payload, { id })` remembers an `id` (ms, or a duration like `'7d'`): a
   * re-send with the same token and id within it is dropped. Records past it are ignored, and
   * {@link WorkflowEngine.sweepExpiredSignalIds} deletes them. Keep it longer than any sender's
   * redelivery window. Default 7 days; a call can pass its own `idTtl`.
   */
  signalIdTtl?: string | number | undefined;
  /**
   * Opt-in self-heal window (ms) for a remote step with NO `timeoutMs` whose dispatched job was LOST —
   * the worker crashed mid-step leaving no result, or the transport dropped the job (a Redis
   * flush/eviction, or BullMQ moving a stalled job to `failed` and removing it). The `pending`
   * checkpoint then has no result to resume on, and — BY DESIGN (see {@link reconcileMs}) — the
   * reconcile re-drive re-suspends a still-pending step rather than re-dispatching, so a slow-but-live
   * worker is never double-run. That safety means a genuinely-lost dispatch would otherwise hang
   * forever. When set, a reconcile re-drive that finds a remote step still `pending` PAST this window
   * re-dispatches it (bumping `attempts`, bounded by {@link remoteRedispatchMax}). Off by default:
   * re-dispatch can double-run a step whose original job is merely slow, so the window MUST exceed the
   * longest such step and the step MUST be idempotent. Prefer a per-step `timeoutMs` (tighter,
   * heartbeat-aware) where you can; this is the store-driven net for no-timeout steps that must
   * survive a lost dispatch. {@link WorkflowEngine.redispatchPending} is the manual counterpart.
   */
  remoteRedispatchMs?: number | undefined;
  /**
   * Max times {@link remoteRedispatchMs} re-dispatches one lost remote step before giving up and
   * failing it as a {@link RemoteStepError} (`code: 'remote_step_lost'`), so the run fails / dead-letters
   * instead of re-dispatching forever. Default 10. Ignored when `remoteRedispatchMs` is unset.
   */
  remoteRedispatchMax?: number | undefined;
  /**
   * How long (ms) a run parked `blocked` (no capability-capable + protocol-compatible live worker,
   * handshake design §7.5) waits before the blocked-recovery poll re-drives it to re-check the live
   * fleet. Default 5000. The run proceeds the moment a capable+compatible worker appears; until then it
   * re-parks with a fresh `wakeAt` each poll. Only relevant once a step/workflow declares `requires`
   * AND descriptors are published (a legacy fleet never parks blocked).
   */
  blockedPollMs?: number | undefined;
  /**
   * How long (ms) the routing guard reuses the worker descriptors it read for a queue token before
   * reading them again. Every dispatch consults them, and on BullMQ each read is a `SCAN` of the
   * Redis keyspace; workers rewrite their descriptor every 10 s with a 35 s TTL, so a couple of
   * seconds of reuse changes nothing the guard can observe. Concurrent reads of one token share a
   * single request. Default 2000; `0` reads on every dispatch.
   */
  workerDescriptorCacheMs?: number | undefined;
  /**
   * Build the public callback URL for a `ctx.webhook()` token (e.g.
   * ``(t) => `https://api.example.com/durable/webhooks/${t}` ``). Populates
   * {@link DurableWebhook.url}. Omit if you build URLs yourself from the token.
   */
  webhookUrl?: ((token: string) => string) | undefined;
  /**
   * Provide the current W3C `traceparent` to stamp on each dispatched {@link RemoteTask}, so a
   * worker (including the Python SDK) continues the distributed trace. Keep core OTel-free: supply
   * `otelTraceparent` from `@dudousxd/nestjs-durable-otel`, or your own context reader. Omit to send none.
   */
  traceparent?: (() => string | undefined) | undefined;
  /**
   * Provide an opaque context carrier (tenant / user / correlation ids) to attach to each dispatched
   * {@link RemoteTask} as its `context`, so a worker (including the Python SDK) re-exposes it to the
   * step handler — cross-process propagation alongside the {@link traceparent}. Keep core dependency-free:
   * supply this from `@dudousxd/nestjs-context` or your own request-scoped reader. The engine never
   * inspects the returned object's shape. Omit to send none.
   *
   * Re-evaluated at each (re)dispatch — including a retry or a resume that the engine drives AFTER a
   * crash/scale-down, which runs OUTSIDE the originating request scope. On such a path this provider
   * may return empty or stale values (the request-scoped tenant/user is gone). Treat the carrier as
   * best-effort correlation/propagation metadata only — do NOT treat it as an authorization boundary.
   */
  context?: (() => Record<string, unknown> | undefined) | undefined;
  /**
   * Re-hydrate the originating context around a LOCAL step body, so a `@Step` reader sees the
   * tenant / user / correlation ids that were live when the run was started — even on a path the
   * engine drives outside the originating request scope (a resume after crash/scale-down, a timer).
   * Given the carrier produced by {@link context} (may be empty/undefined) and the step body `fn`, it
   * runs `fn` with that context ambiently established (e.g. inside `@dudousxd/nestjs-context`'s ALS)
   * and returns its result. Keep core dependency-free: supply this from the nestjs wiring (which owns
   * nestjs-context) or your own ALS bridge. The handler signature is unchanged — re-hydration is
   * ambient. Default: passthrough (`(_, fn) => fn()`), so behavior is byte-identical when unset.
   */
  rehydrate?: (<T>(carrier: Record<string, unknown> | undefined, fn: () => T) => T) | undefined;
  /**
   * Tenancy (the customer a run belongs to): how to read the context tenant at `start`, the matching
   * filter for app-facing reads and control calls, and how to restore a run's tenant around each of
   * its turns. Supplied by the NestJS module from `@dudousxd/nestjs-context`. Unset = tenancy off:
   * runs carry only an explicit `StartOptions.tenantId` and no read is filtered.
   */
  tenancy?: EngineTenancy | undefined;
  /**
   * Attempts for each saga compensation when the run fails (a transient undo — e.g. a refund API
   * hiccup — gets another try). Default 1 (no retry). Compensations must be idempotent.
   */
  compensationRetries?: number | undefined;
  /**
   * Persist a `running` checkpoint when a local step's body begins, so an in-flight step shows up
   * in the dashboard (and a fresh page load / REST query) the moment it starts — not only once it
   * completes. The `step.started` lifecycle event is emitted either way (the live SSE view always
   * sees the start); this only controls the extra checkpoint write. Default `{ afterMs: 1000 }`: only
   * a step still running after a second is checkpointed `running`, so short steps cost one write and a
   * long one still shows. `true` checkpoints every step as its body begins; `false` none. The late
   * checkpoint needs a store with {@link StateStore.insertCheckpointIfAbsent} (the bundled SQL stores
   * on Postgres, MySQL and SQLite); without it only `step.started` shows the start. A step retried
   * after it failed is checkpointed `running` at once.
   */
  trackStepStart?: boolean | { afterMs: number } | undefined;
  /**
   * Where a freshly-`start`ed run executes (see {@link RunDispatcher}). By default the run executes
   * on this instance asynchronously, so `start` returns without blocking; once the engine consumes a
   * transport's run queue ({@link WorkflowEngine.consumeRuns}) it queues the run there instead, for
   * whichever driving instance takes it.
   * Pass a no-op dispatcher on a caller that must NOT run workflows (e.g. an API/dashboard pod), and
   * run `runPending` on a worker pod to pick those up; or a broker-backed one for a worker pool.
   */
  runDispatcher?: RunDispatcher | undefined;
  /**
   * How many parked workflow bodies this instance keeps in memory between turns (the sticky
   * continuation cache, see `sticky-continuation.ts`). A run whose body parked here on dispatched
   * `ctx.step` calls continues from where it stopped when its next turn runs on this instance,
   * instead of replaying from the top over its whole history: the turn re-reads only the steps it
   * parked on. Least recently used out first; an evicted run just replays. Default 1000 (about 26 KB
   * of heap per parked body, measured with a small body: ~26 MB at most). `0` turns
   * the cache off (every turn replays).
   */
  stickyRuns?: number | undefined;
  /** How long a parked body may sit idle in the sticky cache before it is dropped. Default 5 min. */
  stickyIdleMs?: number | undefined;
  /**
   * Ask the transports that can ({@link Transport.consumeRepliesFor}, e.g. BullMQ) to send the result
   * of a dispatched `ctx.step` back to this instance, which holds the body parked on it, rather
   * than to whichever engine instance takes it off the shared results. With several engine
   * instances, that is what keeps the sticky continuation hitting. A result whose instance is gone
   * goes to the shared results and replays elsewhere. Default `true` while the sticky cache is on.
   */
  routeReplies?: boolean | undefined;
}

/** Options for {@link WorkflowEngine.listStalledRuns}. */
export interface ListStalledRunsOptions {
  /** Idle threshold in ms. Defaults to the engine's `stalledAfterMs` (15 min). */
  thresholdMs?: number | undefined;
  /** Max candidate runs inspected (newest first). Default 1000. */
  scan?: number | undefined;
  /** Evaluate as of this clock time. Defaults to the engine clock. */
  now?: number | undefined;
}

/**
 * The lease state of one execution in flight on THIS instance (see `executionLeases`). `lost` is the
 * zombie fence: a renewal reported the lease gone (another instance took the run over after expiry),
 * or `drain()` released it on timeout. `handedOff` marks a lease this execution released on purpose
 * (a remote turn suspending on its dispatched decision, a blocked park), whose failing renewals are
 * NOT a takeover. `done` marks an execution that already left, so a late renewal can't fence anything.
 */
interface ExecutionLease {
  lost: boolean;
  handedOff: boolean;
  done: boolean;
}

/** Thrown by {@link WorkflowEngine.resume} when the run belongs to a different namespace. */
class NamespaceMismatch extends Error {
  constructor() {
    super('namespace-mismatch');
  }
}

/**
 * Thrown by {@link WorkflowEngine.resume} when nothing registered here (nor an inherited or
 * convention route) can run the run's pinned `workflow@version`.
 */
export class WorkflowNotRegistered extends Error {
  constructor(workflow: string, version: string) {
    super(
      `workflow ${workflow}@${version} is not registered — keep the prior version deployed so in-flight runs can drain (skew protection)`,
    );
    this.name = 'WorkflowNotRegistered';
  }
}

/** The statuses a run can be skipped in for an unregistered workflow — every non-terminal one. */
const UNREGISTERED_DEAD_LETTER_FROM: RunStatus[] = [
  'pending',
  'running',
  'suspended',
  'cancelling',
  'blocked',
];

/** How many dispatched turns' carriers an engine keeps in memory (see `turnCarriers`). */
const TURN_CARRIERS_MAX = 10_000;

/**
 * The orchestrator. Owns workflow state and replays runs deterministically: each step's
 * result is checkpointed, so on resume a completed step returns its saved output instead of
 * re-executing. Remote steps are dispatched over the Transport; their results checkpoint the
 * same way local steps do.
 */
export class WorkflowEngine {
  private readonly store: StateStore;
  /** Ordered transport pool (dispatch + failover). Empty = no remote steps. */
  private readonly pool: TransportPool;
  private readonly controlPlane?: ControlPlane | undefined;
  private readonly clock: () => number;
  private readonly instanceId: string;
  private readonly namespace: string | undefined;
  private readonly leaseMs: number;
  /**
   * Leases held by this `instanceId` that expire strictly before this epoch ms were taken by a
   * PREVIOUS process with the same id (every lease this one takes or renews expires at
   * `clock() + leaseMs`, so at or after it). See {@link orphanedRuns}.
   */
  private readonly ownLeaseCutoffMs: number;
  /** When this engine was built (clock ms): {@link noteLapsedTurn} counts no lost turn within one
   *  turn window of it, while live workers' beats catch up with deadlines that went stale. */
  private readonly bootedAtMs: number;
  private readonly maxRecoveryAttempts?: number | undefined;
  private readonly unregisteredWorkflowGraceMs: number;
  private readonly remoteAdvanceSilenceMs?: number | undefined;
  /**
   * The re-drive window of a DISPATCHED workflow turn (a remote worker's `advance` sent over the
   * broker): {@link WorkflowEngineDeps.remoteAdvanceSilenceMs} when set, else `reconcileMs`. Without
   * it a run suspended on a turn whose worker died (and whose job was lost with it) had no `wakeAt`
   * and nothing re-drove it, ever. Heartbeats rearm it like the explicit window.
   */
  private readonly dispatchedTurnSilenceMs: number | undefined;
  private readonly reconcileMs: number | undefined;
  /** Parked workflow bodies kept between turns (see {@link WorkflowEngineDeps.stickyRuns}). */
  private readonly sticky: StickyCache;
  /** Pending runs claimed by {@link runPending} for the turn about to run them, as read by the claim. */
  private readonly claimedRuns = new Map<string, WorkflowRun>();
  /** The continuation each turn executing here runs in, by run id, while the turn runs. */
  private readonly turnContinuations = new Map<string, StickyContinuation>();
  /** Whether to ask transports to route step results back here (see {@link WorkflowEngineDeps.routeReplies}). */
  private readonly routeReplies: boolean;
  /** Whether a transport routes this instance's step results back to it. */
  private repliesRouted = false;
  /** The run row stamp (`updatedAt`, epoch ms) a turn here wrote when it settled `suspended`. */
  private readonly suspendStamps = new Map<string, number>();
  private readonly timerBatchSize: number;
  private readonly eventBufferTtlMs: number | undefined;
  private readonly signalIdTtlMs: number;
  /** The deduplicated {@link signal} sends in flight here, by `token \u0000 id`. */
  private readonly signalIdSends = new Map<string, Promise<RunResult | null>>();
  private readonly remoteRedispatchMs: number | undefined;
  private readonly remoteRedispatchMax: number;
  /** How long a `blocked` run waits before the recovery poll re-checks the live fleet (design §7.5). */
  private readonly blockedPollMs: number;
  /** Verifies the wire tenant of a start-run, and of a worker's schedule announcement. */
  private readonly verifyTenant: TenantVerifier | undefined;
  /** Wire tenants whose schedule announcement failed verification, warned about once. */
  private readonly rejectedScheduleTenants = new Set<string>();
  private readonly workerDescriptorCacheMs: number;
  private readonly descriptorCache = new Map<
    string,
    { at: number; read: Promise<WorkerDescriptor[]> }
  >();
  /** This engine's control-plane handshake descriptor — negotiated against each worker (design §7.3). */
  private readonly cpDescriptor: WorkerDescriptor;
  private readonly webhookUrl?: ((token: string) => string) | undefined;
  private readonly traceparent?: (() => string | undefined) | undefined;
  private readonly context?: (() => Record<string, unknown> | undefined) | undefined;
  /** Establish the originating context ambiently around a local step body (see {@link WorkflowEngineDeps.rehydrate}). Default passthrough. */
  private readonly rehydrate: <T>(carrier: Record<string, unknown> | undefined, fn: () => T) => T;
  /** Tenancy seam (see {@link WorkflowEngineDeps.tenancy}); undefined = off. */
  private readonly tenancy: EngineTenancy | undefined;
  private readonly compensationRetries: number;
  /** Persist a `running` checkpoint at the start of a local step body (see {@link WorkflowEngineDeps.trackStepStart}). */
  private readonly trackStepStart: boolean | { afterMs: number };
  /** Where a freshly-started run executes — in-process by default (see {@link RunDispatcher}). */
  private readonly runDispatcher: RunDispatcher;

  /** Per-key serialization for singleton workflows (admission, back-pressure, notify-on-release). */
  private readonly singletons: SingletonGate;
  /**
   * Persisted, runtime-managed schedules: create/upsert/pause/resume/delete/list/trigger them, and
   * `tick()` fires the due ones (the NestJS timer poller does it when `persistedSchedules` is on).
   * Needs a store that persists schedules — every bundled adapter does. See {@link ScheduleClient}.
   */
  readonly schedules: ScheduleClient;
  /** Every registered workflow, keyed by `name@version` — so old versions stay runnable. */
  private readonly workflows = new Map<string, RegisteredWorkflow>();
  /** The newest registered version per workflow name — used to `start` new runs. */
  private readonly latest = new Map<string, RegisteredWorkflow>();
  /** Workflows this instance starts but never runs, keyed `name@version` (like {@link workflows}), so every version stays startable. See {@link registerStartOnly}. */
  private readonly startOnly = new Map<string, RegisteredWorkflow>();
  /** The latest start-only registration per name, for unpinned starts (like {@link latest}). */
  private readonly startOnlyLatest = new Map<string, RegisteredWorkflow>();
  /** Event name → subscribing workflow name → that workflow's subscriptions to it. See `onEvent`. */
  private readonly eventTriggers = new Map<string, Map<string, EventSubscription[]>>();
  /** Durable-entity subsystem (registers the `__entity` runner; see `registerEntity`). */
  private readonly entities: Entities;
  /** Event debounce/batch accumulators (register the `__evt_*` runners; see `accumulators.route`). */
  private readonly accumulators: EventAccumulators;
  /** In-flight remote steps awaiting a worker result, keyed by stepId. */
  private readonly pending = new Map<string, PendingRemote>();
  /** "Reset the liveness timer" callbacks keyed by the beat's target — a stepId (in-flight remote step)
   *  or a runId (in-flight remote workflow turn) — invoked when a matching heartbeat arrives. The two id
   *  shapes don't collide in practice: a stepId is `${runId}:${seq}`, a run key is the bare runId. */
  private readonly heartbeatResets = new Map<string, () => void>();
  private readonly listeners = new Set<EngineListener>();
  /** Step interceptors (onion middleware around real local-step execution), first = outermost. */
  private readonly interceptors: StepInterceptor[] = [];
  /** Callbacks notified (on any instance) when a run is cancelled — for cooperative cancellation. */
  private readonly cancelListeners = new Set<(runId: string) => void>();
  /** Callbacks notified when a run is enqueued elsewhere — for low-latency cross-pod dispatch. */
  private readonly enqueuedListeners = new Set<(runId: string) => void>();
  /** Notified when a run is dead-lettered (moved to `dead`) — a hook for a DLQ handler. */
  private readonly deadListeners = new Set<(run: WorkflowRun) => void>();
  /** Validators gating `engine.update`, keyed by `<workflow>:<updateName>`. */
  private readonly updateValidators = new Map<string, UpdateValidator>();
  /** Runs being cancelled WITH saga compensation — see `cancel({ compensate: true })`. */
  private readonly cancelRequested = new Set<string>();
  /** {@link announcedRoutes} reads, by group + workflow + version. */
  private readonly announcedRoutesCache = new Map<string, { at: number; sets: OnErrorRoute[][] }>();
  /**
   * Seqs of the dispatched remote steps a turn suspended on, by run, while that turn executes on
   * THIS instance — so the turn can re-check them once its lease is released (see
   * {@link redriveSettledSteps}).
   */
  private readonly awaitedRemoteSteps = new Map<string, Set<number>>();
  /**
   * When THIS instance settled a remote step from its result, by `runId:seq`. That result's resume
   * runs here, and `execute` lets it into a lease this instance holds, so its wake is never the
   * dropped one {@link redriveSettledSteps} recovers. Pruned by age (see {@link noteSettledHere}).
   */
  private readonly settledHere = new Map<string, number>();
  /**
   * Step results settling on this instance right now, by `runId:seq`: the settle of a result is a
   * statement whose effect another connection can read before this instance has its answer, so a
   * post-turn re-drive ({@link redriveSettledSteps}) that finds the step settled waits for the
   * settle in flight here and then reads {@link settledHere}, instead of racing the result's own
   * resume for the lease.
   */
  private readonly settlingHere = new Map<string, Promise<void>>();
  /**
   * The ids of the wakes kept for a run, read with the lease its next turn took here
   * ({@link StateStore.tryLockRunAndGetWithEvents}): that turn's {@link noteServedWakes} takes them
   * instead of reading the store again.
   */
  private readonly wakesAtLease = new Map<string, string[]>();
  /**
   * The dispatched steps a turn that suspended here waits on, from the turn's end to the look it
   * makes once it let go of the lease ({@link honorWakeRequests}), which re-checks them in the same
   * read when the store can ({@link StateStore.listEventIdsAndSettledSeqs}).
   */
  private readonly awaitedAfterTurn = new Map<string, Set<number>>();
  /**
   * The step fans (`ctx.all` over a `@Step`) a turn suspended on, by run, while that turn executes on
   * THIS instance — re-checked once its lease is released (see {@link redriveSettledStepFans}).
   */
  private readonly awaitedStepFans = new Map<string, { from: number; to: number }[]>();
  /** Step fans whose join barrier this instance opened, by `runId:firstSeq` — see {@link settledHere}. */
  private readonly stepFansFiredHere = new Map<string, number>();
  /**
   * The in-process execution gate, by run id: the execution of the run currently in flight in THIS
   * process (`tail`), and at most one resume queued behind it (`queued`). See {@link resumeRun}.
   *
   * The run lease is keyed by engine instance, so it fences OTHER processes only: to the store, a
   * second execution in this same process holds the very same lease (and {@link execute} skips
   * `tryLockRun` when its snapshot says this instance holds it). Without this gate, a resume landing
   * while this process was still executing the run (a signal, a late step result, a child wake, an
   * explicit `resume()`) went straight past the lease and ran the body concurrently: a
   * not-yet-checkpointed step executed twice.
   */
  private readonly runGates = new Map<string, RunGate>();
  /** The tail of each run's queue of results being handled on this instance — see {@link serializedPerRun}. */
  private readonly resultChains = new Map<string, Promise<void>>();
  /** Each run's results waiting to be settled on this instance — see {@link completeRemoteResult}. */
  private readonly resultQueues = new Map<string, QueuedResult[]>();
  /** Flow-control admission backend for remote steps (see {@link registerQueue}). */
  private readonly admission: AdmissionBackend;
  /** Runs on THIS instance blocked on admission, by queue — woken early on a freed-slot signal. */
  private readonly queueWaiters = new Map<string, Set<string>>();
  /** Which queue a dispatched step took a slot from, by stepId — so the result can release it. */
  private readonly stepQueue = new Map<string, string>();
  /** Executions currently in flight, so a graceful shutdown can wait for them to settle. */
  private readonly inflight = new Set<Promise<RunResult>>();
  /**
   * Work a settled turn leaves running in the background (a parent notification, a post-release
   * re-drive), so a graceful shutdown waits for it too: dropping one on exit strands the run until
   * its reconcile timer.
   */
  private readonly background = new Set<Promise<unknown>>();
  /**
   * Runs with an implicit wake executing on this instance, and whether another wake arrived for the
   * run meanwhile (see {@link resumeImplicit}).
   */
  private readonly wakeTurns = new Map<string, WakeTurn>();
  /** Re-checks scheduled for runs whose wake found another instance's lease (see {@link execute}). */
  private readonly leaseRetries = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Runs whose scheduled re-check resumes them whatever happened meanwhile. Without an entry the
   * re-check only stood for fan wakes kept as requests, and resumes the run only if a request is
   * still there: the turn that held the lease takes them once it ends (see {@link retryDroppedWake}).
   */
  private readonly unconditionalRechecks = new Set<string>();
  /** Runs a generic wake request was written for in the current re-check cycle (see {@link execute}). */
  private readonly genericWakeRequested = new Set<string>();
  /** Why each run is being woken on this instance, until the turn that answers it starts. */
  private readonly wakeReasons = new Map<string, WakeReason>();
  /**
   * The step fans each executing turn on this instance read with nothing in flight: first seq -> the
   * highest seq read. Written by {@link callRemoteAll}, read once the turn ends.
   */
  private readonly turnSettledFans = new Map<string, Map<number, number>>();
  /** The wake requests each executing turn on this instance serves (see {@link noteServedWakes}). */
  private readonly turnServedWakes = new Map<string, Set<string>>();
  /**
   * Every run turn and child start this instance takes on itself, under one budget of
   * {@link LOCAL_RUN_CONCURRENCY}: the runs it dispatches to itself, a fan's deferred child starts,
   * enqueued pickups and the runs it takes off the transport's run queue.
   */
  private readonly localWork: BoundedRunner;
  /** The dispatcher the caller supplied, if any; without one the engine picks (see {@link dispatchRun}). */
  private readonly customDispatcher: RunDispatcher | undefined;
  /** Runs on their way to the transport's run queue (see {@link consumeRuns}). */
  private readonly runBatcher: RunDispatchBatcher;
  /** Set while this engine consumes a transport's run queue, and so dispatches its runs to it. */
  private dispatchesOverTransport = false;
  /** Stops for the run-queue consumers started by {@link consumeRuns}. */
  private runConsumerStops: (() => Promise<void>)[] = [];
  /** The consumers being stopped, so {@link drain} waits for their runs in flight. */
  private runConsumersStopping: Promise<unknown> | undefined;
  /**
   * The run lease of each execution in flight on THIS instance, by run id — renewed while it runs
   * and checked by every settle (the zombie fence, see {@link ExecutionLease}). Also what `drain()`
   * releases when its budget runs out.
   */
  private readonly executionLeases = new Map<string, ExecutionLease>();
  /** Runs a caller just locked to execute now, so their turn has nothing to prove and no await to add. */
  private readonly lockedForTurn = new Set<string>();
  /** Runs this instance holds for a moment and will release, not to execute (see {@link handOffDue}). */
  private readonly claimsInFlight = new Map<string, number>();
  /** How many such claims each run has had, so a proof can tell one came and went (see {@link proveOwnLease}). */
  private readonly claimsMade = new Map<string, number>();
  /** Pager hooks for stranded runs (see {@link onStalled}). */
  private readonly stalledListeners = new Set<(info: StalledRunInfo) => void>();
  /** `parentClose` policies recorded by the turn in flight, per parent run (see {@link settleParentClose}). */
  private readonly parentCloseIntents = new Map<string, Map<string, ParentClosePolicy>>();
  /** Runs already paged about, by id → the `updatedAt` of the paged episode (see {@link sweepStalled}). */
  private readonly notifiedStalled = new Map<string, number>();
  private lastStalledSweepAt = Number.NEGATIVE_INFINITY;
  /** {@link sweepBufferedSignals}: the id the pass in progress resumes after, `undefined` between passes. */
  private bufferedSweepCursor: string | undefined;
  private bufferedSweepActive = false;
  private lastBufferedSweepEndedAt = Number.NEGATIVE_INFINITY;
  private readonly stalledAfterMs: number;
  private draining = false;
  /** Wait already spent on this shutdown before `drain()` (see `beginDrain`). */
  private drainSpentMs = 0;
  /** Re-arms the deadline of every `drain()` currently waiting, when more wait is reported. */
  private readonly drainRearms = new Set<() => void>();

  constructor(deps: WorkflowEngineDeps) {
    this.store = deps.store;
    this.pool = new TransportPool(
      deps.transports ?? (deps.transport ? [{ id: 'default', transport: deps.transport }] : []),
    );
    this.controlPlane = deps.controlPlane;
    this.clock = deps.clock ?? Date.now;
    this.admission = deps.admission ?? new InMemoryAdmissionBackend(this.clock);
    // Wake this instance's admission-blocked runs the moment a slot frees anywhere in the fleet,
    // instead of waiting for their retry tick. Best-effort (the retry tick remains the guarantee).
    this.admission.onFreed?.((queue) => this.wakeQueueWaiters(queue));
    this.instanceId = deps.instanceId ?? globalThis.crypto.randomUUID();
    // `''` is the default pool, like `'default'` (an empty env var, say) — only UNSET means operator.
    this.namespace = poolNamespace(deps.namespace);
    // The engine's namespace deliberately does NOT touch the transport(s). The two tenancy axes are
    // orthogonal and encode differently ON PURPOSE (the cross-SDK canonical wire convention):
    //   - `namespace` scopes the STORE (which runs this engine drives/recovers) and stamps every run
    //     it starts; per-run routing then suffixes GROUP tokens (`<name>@<tenant>`, see tenantGroup)
    //     on the transport's own prefix — the same convention every worker SDK (Python, the TS
    //     tenant role) speaks natively.
    //   - Whole-DEPLOYMENT isolation on a shared broker is the transport's `prefix`/`namespace`
    //     constructor options — explicit, never inferred from the engine.
    // (An earlier design auto-folded a scoped engine's namespace into the transport prefix,
    // producing a keyspace no tenant worker could see — the tenant ended up encoded twice, once in
    // the prefix and once in the group suffix, and cross-runtime discovery silently failed.)
    this.leaseMs = deps.leaseMs ?? 30_000;
    this.ownLeaseCutoffMs = this.clock() + this.leaseMs;
    this.bootedAtMs = this.clock();
    this.maxRecoveryAttempts = deps.maxRecoveryAttempts;
    const grace = deps.unregisteredWorkflowGraceMs;
    this.unregisteredWorkflowGraceMs =
      grace !== undefined && Number.isFinite(grace) && grace >= 0 ? grace : 24 * 60 * 60 * 1000;
    this.remoteAdvanceSilenceMs = deps.remoteAdvanceSilenceMs;
    // Default 5min; an explicit 0 disables the fallback (opt back into wake-forever-on-lost-event).
    this.reconcileMs = deps.reconcileMs === undefined ? 300_000 : deps.reconcileMs || undefined;
    this.dispatchedTurnSilenceMs = this.remoteAdvanceSilenceMs ?? this.reconcileMs;
    this.sticky = new StickyCache(
      Math.max(0, deps.stickyRuns ?? DEFAULT_STICKY_RUNS),
      deps.stickyIdleMs ?? DEFAULT_STICKY_IDLE_MS,
    );
    this.routeReplies = deps.routeReplies ?? true;
    const stalledAfter = deps.stalledAfterMs;
    this.stalledAfterMs =
      stalledAfter !== undefined && Number.isFinite(stalledAfter)
        ? Math.max(60_000, stalledAfter)
        : DEFAULT_STALLED_AFTER_MS;
    // A non-finite or sub-1 value falls back to the default: a NaN limit would stall timer recovery.
    const batch = deps.timerBatchSize;
    this.timerBatchSize =
      batch !== undefined && Number.isFinite(batch) && batch >= 1 ? Math.floor(batch) : 500;
    // Opt-in: unset (or 0) keeps buffered events around forever, same as buffered signals.
    this.eventBufferTtlMs = deps.eventBufferTtlMs || undefined;
    this.signalIdTtlMs =
      deps.signalIdTtl != null ? parseDuration(deps.signalIdTtl) : DEFAULT_SIGNAL_ID_TTL_MS;
    // Opt-in: unset (or 0) leaves the by-design "re-suspend a lost dispatch, never re-dispatch" behavior.
    this.remoteRedispatchMs = deps.remoteRedispatchMs || undefined;
    this.remoteRedispatchMax = Math.max(1, deps.remoteRedispatchMax ?? 10);
    this.blockedPollMs = deps.blockedPollMs ?? 5000;
    this.verifyTenant = deps.verifyTenant;
    this.workerDescriptorCacheMs = deps.workerDescriptorCacheMs ?? 2000;
    // The control-plane descriptor this engine negotiates against each worker's advertised descriptor
    // (design §7.3): it speaks the current protocol band and is scoped to this engine's namespace so a
    // pool-mismatched worker isn't considered. Capabilities empty — the CP routes, it doesn't execute.
    this.cpDescriptor = controlPlaneDescriptor({
      instanceId: `cp-${this.instanceId}`,
      ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
    });
    this.webhookUrl = deps.webhookUrl;
    this.traceparent = deps.traceparent;
    this.context = deps.context;
    // Default passthrough: with no bridge supplied, a local step body runs exactly as before.
    this.rehydrate = deps.rehydrate ?? ((_carrier, fn) => fn());
    this.tenancy = deps.tenancy;
    this.compensationRetries = Math.max(1, deps.compensationRetries ?? 1);
    this.trackStepStart = stepStartTracking(deps.trackStepStart);
    // Default: execute the run on this instance, asynchronously, so `start` never blocks on the body.
    // A failed pickup is swallowed here (the run stays `pending` for a `runPending` poll to retry);
    // run failures themselves are handled inside `execute` and surfaced as the run's `failed` state.
    this.localWork = new BoundedRunner(LOCAL_RUN_CONCURRENCY);
    this.customDispatcher = deps.runDispatcher;
    this.runBatcher = new RunDispatchBatcher(
      (runs) => this.pool.dispatchRuns(runs, { namespace: this.namespace }),
      (runs, err) => {
        // A start stays `pending` for the next poll. A wake is not left to the run's timer (minutes
        // away): it resumes the run here, as it would without a run queue.
        for (const run of runs) {
          if (run.reason === 'wake' && !this.draining) {
            this.inBackground(this.resumeImplicit(run.runId));
          }
        }
        console.error(
          `[nestjs-durable] could not queue ${runs.length} run(s) on the transport; starts stay pending for the next poll, wakes resume here:`,
          err,
        );
      },
    );
    this.runDispatcher = { dispatch: (runId) => this.dispatchRun(runId) };
    this.singletons = new SingletonGate({
      store: this.store,
      clock: this.clock,
      dispatch: (runId) => {
        if (this.queuesRunsOverTransport) void this.wake(runId);
        else this.runDispatcher.dispatch(runId);
      },
      configFor: (run) => {
        const local = (
          this.workflows.get(versionKey(run.workflow, run.workflowVersion)) ??
          this.latest.get(run.workflow)
        )?.singleton;
        if (local) return local;
        // A singleton served by convention (announced by a tenant) has no registration here: wake
        // its next waiter by the run's key tag. The woken run re-checks admission itself.
        const key = this.latest.has(run.workflow) ? undefined : singletonKeyOf(run);
        if (key === undefined) return undefined;
        // The limit its workers last announced (noted by convention resolution), so a limit-N
        // singleton wakes up to N waiters per settlement.
        const limit = this.conventionSingletonLimits.get(
          `${runNamespace(run.namespace)}\u0000${run.workflow}`,
        );
        return { key: () => key, ...(limit !== undefined ? { limit } : {}) };
      },
      onAdmitted: (run, key, waitedMs) =>
        this.emit({
          type: 'singleton.admitted',
          runId: run.id,
          workflow: run.workflow,
          namespace: run.namespace,
          name: key,
          queueMs: waitedMs,
        }),
    });
    this.schedules = new ScheduleClient(
      this.store,
      {
        start: (workflow, input, runId, opts) => this.start(workflow, input, runId, opts),
        // An announced (tenant) schedule fires through the tenant start path: with no live worker
        // of its app, the run waits `blocked` instead of the window being lost.
        startParked: (workflow, input, runId, opts, singleton) =>
          this.startWith(
            workflow,
            input,
            runId,
            opts,
            true,
            singleton
              ? { ...singleton, key: tenantScopedKey(opts?.namespace, singleton.key) }
              : undefined,
          ),
        getRun: (runId) => this.store.getRun(runId),
        isDraining: () => this.draining,
        tenant: () => this.tenancy?.current(),
        tenantFilter: () => this.tenantFilter(),
      },
      { namespace: this.namespace, clock: this.clock },
    );
    this.pool.bind(
      async (result) => {
        // In-memory path (a `timeoutMs` step awaiting on THIS instance): resolve its pending promise.
        const waiter = this.pending.get(result.stepId);
        if (waiter) {
          this.pending.delete(result.stepId);
          if (result.status === 'completed') {
            waiter.resolve({
              output: result.output,
              startedAt: result.startedAt,
              events: result.events,
            });
          } else {
            waiter.reject(new RemoteStepError(result.error));
          }
          return;
        }
        // Durable path: no in-memory waiter (the step suspended the run, possibly on another
        // instance) → complete the checkpoint and resume the run here.
        // One run's results settle in batches and different runs' in parallel; the resume (the
        // run's turn) is serialized per run. A batch resumes its run at most once.
        const wake = await this.completeRemoteResult(result);
        if (!wake) return;
        await this.serializedPerRun(result.runId, () =>
          this.resumeImplicit(result.runId, wake === true ? undefined : wake).then(
            () => undefined,
            (err) => {
              if (err instanceof NamespaceMismatch) return;
              throw err;
            },
          ),
        );
      },
      // A heartbeat resets the liveness window for whatever it targets: an in-flight long STEP (keyed
      // by stepId, see callRemote) or — when stepId is absent — the in-flight workflow TURN (keyed by
      // runId). For an INLINE-advance turn the reset is an in-memory callback; without one (the step
      // or turn suspended durably, possibly on another instance) the beat rearms the DURABLE deadline
      // instead: the suspended turn's `wakeAt` for a run-scoped beat, the step's lease for a
      // step-scoped one — either way keeping a live worker's work from being presumed lost.
      async (beat) => {
        const reset = this.heartbeatResets.get(beat.stepId ?? beat.runId);
        if (reset) {
          reset();
          return;
        }
        if (beat.stepId === undefined) {
          await this.rearmDecisionDeadline(beat.runId);
          return;
        }
        await this.rearmStepLease(beat.runId, beat.seq);
      },
      // A remote workflow worker streams each local step's lifecycle (running → completed/failed) so
      // it's checkpointed live, not all-at-once when the long turn ends.
      async (event) => {
        await this.persistStepEvent(event);
      },
      // A workflow-turn DECISION delivered over the broker — applied durably (by run id) on whatever
      // instance consumes it, NOT correlated to an in-memory promise on the dispatcher. This is the
      // multi-instance fix: a point-to-point broker may hand the decision to a non-dispatching instance.
      async (decision) => {
        await this.completeRemoteDecision(decision);
      },
    );
    // A worker announces each attempt of a step as it begins, so the step's checkpoint shows its
    // current attempt's start while it runs, and an attempt cut short counts as one.
    this.pool.onStepStart((start) => this.recordStepStart(start));
    // Step results come back to the instance holding the body parked on the step, where the
    // transport can route them (see WorkflowEngineDeps.routeReplies).
    if (this.routeReplies && this.sticky.enabled) {
      this.repliesRouted = this.pool.routeReplies(this.instanceId);
    }
    // Control-plane start-run: a DB-less tenant worker publishes a StartRunMessage and this
    // (control-plane) engine turns it into a durable run stamped with the tenant's namespace. Guarded
    // by the transport's `onStartRun` capability (like the other optional transport hooks) — a pool
    // whose transport can't carry the channel simply never registers, so a worker-only engine no-ops.
    const verifyTenant = deps.verifyTenant;
    this.pool.onStartRun(async (message) => {
      // The trust boundary of a tenant start: with a verifier, the wire `tenant` is a signed token and
      // the namespace is DERIVED from it; a rejected (or throwing) verification creates nothing. The
      // start channel has no reply, so a rejection is logged and the message acknowledged, never
      // retried into a hot loop.
      let verified: VerifiedTenant | null;
      try {
        verified = await verifyWireTenant(message.tenant, verifyTenant);
      } catch {
        verified = null;
      }
      const tenant = verified?.tenant ?? null;
      if (verified === null || tenant === null) {
        console.warn(
          `[nestjs-durable] dropped a start-run for "${message.workflow}": invalid or unauthorized tenant token`,
        );
        return;
      }
      await this.startForTenant(
        message,
        tenant,
        // The customer a tenant process claims for the run (A4): kept only when its verified
        // token grants `tenancy:*` or `tenancy:<id>`, else the run gets no customer tenant.
        message.tenantId !== undefined
          ? grantsClientTenant(verified, message.tenantId)
            ? message.tenantKind !== undefined
              ? { tenantId: message.tenantId, tenantKind: message.tenantKind }
              : { tenantId: message.tenantId }
            : { tenantId: null }
          : {},
      );
    });
    // Control plane: re-broadcast lifecycle events from OTHER instances to this instance's
    // subscribers (cross-pod live-tail), and act on cancellations issued elsewhere. A broker may
    // echo our own publish back — ignore those (we already handled them locally) to avoid duplicates.
    this.controlPlane?.onControl((msg) => {
      if (msg.from === this.instanceId) return;
      if (msg.kind === 'event') {
        // `at` may be a string after JSON transit (Redis) — normalize back to a Date.
        this.deliver(markRemoteEvent({ ...msg.event, at: new Date(msg.event.at) }));
      } else if (msg.kind === 'events') {
        for (const event of msg.events) {
          this.deliver(markRemoteEvent({ ...event, at: new Date(event.at) }));
        }
      } else if (msg.kind === 'cancel') {
        this.notifyCancelled(msg.runId);
      } else if (msg.kind === 'enqueued') {
        // A run was enqueued on another instance — let worker subscribers pick it up immediately
        // instead of waiting for the next poll. (Self-broadcasts are already filtered above.)
        for (const fn of this.enqueuedListeners) {
          try {
            fn(msg.runId);
          } catch {
            /* an enqueue listener must not break the engine */
          }
        }
      }
    });
    this.accumulators = new EventAccumulators({
      register: (name, version, fn, opts) => this.register(name, version, fn, opts),
      // The engine picks the accumulator's tenant itself, so its signal is the engine's own
      // delivery: not subject to the publisher's tenancy filter.
      signalWithStart: async (workflow, input, runId, signal, opts) => {
        await this.start(workflow, input, runId, opts);
        await this.signalUnchecked(signal.token, signal.payload);
        return { runId };
      },
    });
    this.entities = new Entities(this, {
      bufferSignal: (token, payload) => this.store.bufferSignal(token, payload),
      wakeWaiter: (token, payload) => this.wakeSignalWaiter(token, payload),
      ensureStarted: (workflow, input, runId) => this.start(workflow, input, runId),
    });
  }

  /**
   * Register a **durable entity** (a virtual object): a keyed actor whose `handlers` run **serialized
   * per key** over **durable state**, exactly once. Drive it with `signalEntity` (fire) /
   * `ctx.callEntity` (call + await result) and read its state with `getEntityState`. See {@link Entities}.
   */
  registerEntity<S>(name: string, config: EntityConfig<S>): void {
    this.entities.register(name, config);
  }

  /** Send an operation to an entity (fire-and-forget). Ordered + exactly-once per key. */
  signalEntity(name: string, key: string, op: string, arg?: unknown): Promise<void> {
    return this.entities.signal(name, key, op, arg);
  }

  /** Read an entity's current durable state (published after each op), or undefined if it has none yet. */
  getEntityState<S = unknown>(name: string, key: string): Promise<S | undefined> {
    return this.entities.getState<S>(name, key);
  }

  /**
   * Be notified when a run is enqueued on ANOTHER instance (via the control plane), so a worker can
   * pick it up at once — e.g. `engine.onEnqueued((runId) => engine.runEnqueued(runId))`. Returns an
   * unsubscribe function. Only wire this on instances that should execute runs (workers).
   */
  onEnqueued(listener: (runId: string) => void): () => void {
    this.enqueuedListeners.add(listener);
    return () => this.enqueuedListeners.delete(listener);
  }

  /**
   * Whether a poller may wait longer than its tick while there is nothing to do: a run another
   * instance starts must reach this one without the pending-run poll, so this engine needs a control
   * plane (the `enqueued` nudge, and the run events of other instances that tell a poller to look
   * again) or a run queue it consumes (see {@link consumeRuns}). See {@link nextDueAt}.
   */
  get idleBackoffSupported(): boolean {
    return this.controlPlane !== undefined || this.queuesRunsOverTransport;
  }

  /**
   * The earliest known time (epoch ms) the poll has work, if it is at or before `byMs`: this
   * namespace's next due timer (`listDueTimers` up to `byMs`, limit one: it returns the most overdue
   * first), the next `blocked` run's recovery poll, and with `persistedSchedules` the next persisted
   * schedule to fire (see {@link ScheduleClient.nextFireAt}; with `announcedSchedules` alone, the next
   * schedule adopted from a tenant). `undefined` when nothing is due by
   * then. A poller reads it before waiting longer than its tick, so the wait never outlasts a timer.
   */
  async nextDueAt(
    byMs: number,
    opts: { persistedSchedules?: boolean; announcedSchedules?: boolean } = {},
  ): Promise<number | undefined> {
    const [timers, blocked, schedule] = await Promise.all([
      this.store.listDueTimers(byMs, this.namespace, 1),
      this.dueBlockedRuns(byMs),
      opts.persistedSchedules
        ? this.schedules.nextFireAt(byMs)
        : opts.announcedSchedules && this.schedules.supported
          ? this.schedules.nextFireAt(byMs, { tag: ANNOUNCED_SCHEDULE_TAG })
          : undefined,
    ]);
    let next: number | undefined;
    for (const at of [
      timers[0]?.wakeAt,
      ...blocked.map((run) => run.wakeAt),
      schedule ?? undefined,
    ]) {
      if (at !== undefined && (next === undefined || at < next)) next = at;
    }
    return next;
  }

  /**
   * Pick up a run another instance announced as enqueued: run it here if it is still `pending`.
   * Bounded by {@link LOCAL_RUN_CONCURRENCY}, and a run another instance already took is skipped
   * after one read, instead of being leased and replayed here once more.
   */
  runEnqueued(runId: string): void {
    this.localWork.submit(`run:${runId}`, () => this.runIfPending(runId));
  }

  /**
   * Consume the run queue of every transport that carries one ({@link Transport.dispatchRuns} and
   * {@link Transport.onDispatchedRun}), and from then on dispatch the runs this engine starts there
   * rather than executing them in-process: a run, a `ctx.all` fan's children included, executes on
   * whichever consuming instance takes it, at most {@link LOCAL_RUN_CONCURRENCY} at once per
   * instance. Call it on every instance that drives runs; the Nest module does on a driving operator.
   *
   * Returns a function that stops consuming and resolves once the runs in flight settled, after
   * which runs are executed in-process again; {@link beginDrain} stops consuming too. Undefined
   * when no transport carries a run queue: runs keep executing in-process.
   */
  consumeRuns(): (() => Promise<void>) | undefined {
    if (!this.pool.dispatchesRuns) return undefined;
    if (this.runConsumerStops.length === 0) {
      this.runConsumerStops = this.pool.onDispatchedRun(
        (run) => this.localWork.run(() => this.runFromQueue(run)),
        {
          concurrency: LOCAL_RUN_CONCURRENCY,
          namespace: this.namespace,
        },
      );
    }
    this.dispatchesOverTransport = true;
    return async () => {
      this.dispatchesOverTransport = false;
      await this.runBatcher.settle();
      await this.stopRunConsumers();
    };
  }

  /** Stop every run-queue consumer; resolves once their runs in flight settled. */
  private stopRunConsumers(): Promise<unknown> {
    if (this.runConsumerStops.length > 0) {
      const stops = this.runConsumerStops;
      this.runConsumerStops = [];
      this.runConsumersStopping = Promise.allSettled(stops.map((stop) => stop()));
    }
    return this.runConsumersStopping ?? Promise.resolve();
  }

  /** Whether {@link dispatchRun} queues runs on the transport (see {@link consumeRuns}). */
  private get queuesRunsOverTransport(): boolean {
    return this.customDispatcher === undefined && this.dispatchesOverTransport;
  }

  /**
   * Hand a `pending` run to whatever executes it: the caller's {@link WorkflowEngineDeps.runDispatcher};
   * else the transport's run queue while this engine consumes it, batched; else this instance,
   * bounded by {@link LOCAL_RUN_CONCURRENCY}. A run whose queueing fails stays `pending` for a
   * `runPending` poll.
   */
  private dispatchRun(runId: string, priority?: number, key?: string): void | Promise<void> {
    if (this.customDispatcher) return this.customDispatcher.dispatch(runId);
    if (this.dispatchesOverTransport) {
      this.runBatcher.add({
        runId,
        reason: 'start',
        ...(priority !== undefined ? { priority } : {}),
        ...(key !== undefined ? { key } : {}),
      });
      return;
    }
    this.localWork.submit(`run:${runId}`, () => this.runOne(runId));
  }

  /**
   * Wake a suspended run that has something new to see (a delivered signal or child completion, a
   * lease that came free, a freed slot): while this engine consumes the transport's run queue, on
   * whichever instance takes the wake (the result then only says it was handed over); otherwise
   * here, now.
   */
  private wake(runId: string): Promise<RunResult> {
    if (this.queuesRunsOverTransport) {
      this.runBatcher.add({ runId, reason: 'wake' });
      return Promise.resolve({ runId, status: 'suspended' });
    }
    return this.resumeImplicit(runId);
  }

  /**
   * Take a turn of a run taken off the transport's run queue. A `start` runs only while the run is
   * still `pending` (or `cancelling`, a recovered cancel): any other state means another instance
   * already took it. A `wake` leases and resumes the run unless it is finished. The run lease admits
   * one executor either way. Never rejects.
   */
  private async runFromQueue(dispatch: RunDispatch): Promise<void> {
    if (this.draining) return;
    const { runId } = dispatch;
    try {
      const run = await this.store.getRun(runId);
      if (!run) return;
      if (run.status === 'pending' || run.status === 'cancelling') {
        await this.runOne(runId);
        return;
      }
      if (dispatch.reason !== 'wake' || TERMINAL_RUN_STATUSES.includes(run.status)) return;
      // A wake handed off for a lapsed dispatched turn is stale once the run awaits another turn (or
      // none): the turn's decision landed, maybe dispatching the next one, while the wake waited.
      // Running it would re-drive the run once more and drop the newer turn's answer.
      if (
        dispatch.awaiting !== undefined &&
        (run.awaitingDecisionTaskId === undefined ||
          awaitedTaskId(run.awaitingDecisionTaskId) !== dispatch.awaiting)
      ) {
        return;
      }
      const nowMs = this.clock();
      if (run.wakeAt !== undefined && run.wakeAt <= nowMs) {
        // A due timer's wake also pairs a stranded waiter, as the due-timer poll does.
        const waiters = indexWaitersByRun(await listSignalWaitersOfRuns(this.store, [runId]));
        const resumed = await this.resumeLeased([run], nowMs, (locked) =>
          this.reconcileSignalWaiter(locked, waiters.get(locked.id)),
        );
        if (resumed.length === 0) {
          this.unconditionalRechecks.add(runId);
          this.recheckAfterLease(runId, run.lockedUntil);
        }
        return;
      }
      // Leased by the turn itself; a lease another instance holds is looked at again once free.
      await this.resumeImplicit(runId).catch((err) => {
        if (!(err instanceof NamespaceMismatch)) throw err;
      });
    } catch (error) {
      console.error(`[nestjs-durable] could not run queued run ${runId}:`, error);
    }
  }

  private markClaim(runId: string): void {
    this.claimsInFlight.set(runId, (this.claimsInFlight.get(runId) ?? 0) + 1);
    // Bounded by forgetting: a proof under way then reads a changed count, and locks the ordinary way.
    if (this.claimsMade.size >= 4096) this.claimsMade.clear();
    this.claimsMade.set(runId, (this.claimsMade.get(runId) ?? 0) + 1);
  }

  /**
   * Whether this instance holds the run's lease for a turn, from the store and by owner. A renewal can land
   * on a claim marked after it was sent, and that claim is about to be released, so any claim begun while
   * the renewal was out, even one already over, leaves it unproved.
   */
  private async proveOwnLease(runId: string, nowMs: number): Promise<boolean> {
    if (this.claimsInFlight.has(runId)) return false;
    const before = this.claimsMade.get(runId);
    const renewed = await this.store.renewRunLock(runId, this.instanceId, nowMs + this.leaseMs);
    return renewed && !this.claimsInFlight.has(runId) && this.claimsMade.get(runId) === before;
  }

  private unmarkClaim(runId: string): void {
    const left = (this.claimsInFlight.get(runId) ?? 1) - 1;
    if (left > 0) this.claimsInFlight.set(runId, left);
    else this.claimsInFlight.delete(runId);
  }

  /**
   * Hand due runs (timers, blocked runs due for a fleet re-check) to whichever instance takes them
   * off the run queue. Each is claimed first, under its lease, by pushing its `wakeAt` one lease
   * period out, so the next poll (here or elsewhere) does not queue it again while it waits; a wake
   * that is lost brings it back due after that period. False when the transport refused the wakes,
   * so the caller resumes them itself.
   */
  private async handOffDue(
    runs: WorkflowRun[],
    nowMs: number,
    settled?: Map<string, RunResult>,
  ): Promise<boolean> {
    const claimed: WorkflowRun[] = [];
    // The dispatched turn each claimed run was awaiting when claimed, so its wake can be skipped once
    // the run awaits another turn, or none (see `RunDispatch.awaiting`).
    const awaiting = new Map<string, string>();
    for (const run of runs) {
      if (this.draining) break;
      // Marked before the lock, so no turn of this instance can take this claim for its own lease.
      this.markClaim(run.id);
      try {
        if (!(await this.store.tryLockRun(run.id, this.instanceId, nowMs + this.leaseMs, nowMs))) {
          continue;
        }
        // Checked before the lease-long `wakeAt` below, which would keep the orphan from aging.
        // A registered run never awaits here, so its hand-off timing is unchanged.
        if (!this.isRegisteredHere(run) && !(await this.canResolveWorkflow(run))) {
          const result = await this.settleUnregistered(run, nowMs);
          if (result) settled?.set(run.id, result);
          else if (result === undefined && !this.isStartOnlyHere(run))
            this.logUnregisteredSkip(run);
          continue;
        }
        try {
          // A lapsed dispatched turn is judged here, before the lease-long `wakeAt` below hides that
          // it lapsed from whichever instance takes the wake: counted once (and dead-lettered past
          // the limit), or left waiting when its worker may still answer.
          const seen: { marker?: string | undefined } = {};
          const handled = await this.noteLapsedTurn(run.id, nowMs, seen);
          if (handled) {
            if (handled.status === 'dead') settled?.set(run.id, handled);
            continue;
          }
          const patch = { wakeAt: nowMs + this.leaseMs };
          let won = true;
          if (this.store.updateRunIf) {
            won = await this.store.updateRunIf(run.id, [run.status], patch);
          } else {
            await this.store.updateRun(run.id, patch);
          }
          if (won) {
            claimed.push(run);
            if (seen.marker !== undefined) awaiting.set(run.id, awaitedTaskId(seen.marker));
          }
        } finally {
          await this.store.releaseRunLock(run.id, this.instanceId);
        }
      } finally {
        this.unmarkClaim(run.id);
      }
    }
    try {
      for (let at = 0; at < claimed.length; at += RUN_DISPATCH_BATCH) {
        await this.pool.dispatchRuns(
          claimed.slice(at, at + RUN_DISPATCH_BATCH).map((run) => {
            const turn = awaiting.get(run.id);
            return {
              runId: run.id,
              reason: 'wake' as const,
              ...(run.priority !== undefined ? { priority: run.priority } : {}),
              ...(turn !== undefined ? { awaiting: turn } : {}),
            };
          }),
          { namespace: this.namespace },
        );
      }
      return true;
    } catch (error) {
      console.error('[nestjs-durable] could not queue due runs on the transport:', error);
      return false;
    }
  }

  /**
   * Queue `runs` on the transport for whichever consuming instance takes them, in batches. False
   * when the transport refused them, so the caller executes them itself instead.
   */
  private async queueOnTransport(runs: WorkflowRun[]): Promise<boolean> {
    try {
      for (let at = 0; at < runs.length; at += RUN_DISPATCH_BATCH) {
        await this.pool.dispatchRuns(
          runs.slice(at, at + RUN_DISPATCH_BATCH).map((run) => ({
            runId: run.id,
            reason: 'start' as const,
            key: pendingStateKey(run.updatedAt),
            ...(run.priority !== undefined ? { priority: run.priority } : {}),
          })),
          { namespace: this.namespace },
        );
      }
      return true;
    } catch (error) {
      console.error(
        '[nestjs-durable] could not queue runs on the transport; running them here:',
        error,
      );
      return false;
    }
  }

  /**
   * Execute a run announced by another instance, if it is still `pending`: a
   * run another instance already took is skipped after one read instead of being leased and
   * replayed here once more. Never rejects.
   */
  private async runIfPending(runId: string): Promise<void> {
    if (this.draining) return;
    try {
      const run = await this.store.getRun(runId);
      if (run?.status !== 'pending') return;
      await this.runOne(runId);
    } catch (error) {
      console.error(`[nestjs-durable] could not run enqueued run ${runId}:`, error);
    }
  }

  /** Fire cooperative-cancellation listeners for `runId` (a worker bridge aborts in-flight work). */
  private notifyCancelled(runId: string): void {
    for (const fn of this.cancelListeners) {
      try {
        fn(runId);
      } catch {
        /* a cancel listener must not break the engine */
      }
    }
  }

  /**
   * The queue of one singleton key now: how many runs hold a slot, how many wait for one, the oldest
   * waiter and how long it has waited, and the limit. Throws when `workflow` is not a singleton
   * registered on this engine (one served by convention has no config here to read).
   */
  async singletonQueue(workflow: WorkflowRef, key: string): Promise<SingletonQueueSnapshot> {
    const name = workflowName(workflow);
    const registered = this.latest.get(name);
    if (!registered?.singleton) throw new Error(`workflow ${name} is not a registered singleton`);
    return this.singletons.snapshot(name, registered.singleton, key, registered.parseInput);
  }

  /**
   * Register a workflow version. Register multiple versions of the same name to keep in-flight
   * runs working across a breaking change: old runs resume on the version they started on, new
   * runs start on the newest registered version.
   *
   * GROUP-SERVED (uniform dispatch, opt-in): pass `{ group, executor }` to have the engine DISPATCH
   * this workflow's turns to a worker `group` (via `executor.advance`) instead of running `fn`
   * inline — exactly as {@link registerRemote} does for a cross-SDK (e.g. Python) body, EXCEPT the
   * body is a TS `fn` the engine retains so an IN-APP worker on `group` can fetch it by name
   * ({@link workflowBody}) and run it. This is "one app, both roles": the same process owns the
   * engine AND consumes its own group. Recovery, timers, singleton, cancel and dead-lettering stay
   * engine concerns, identical to a remote run. OMIT `group`/`executor` (the default) to keep the
   * inline fast path — `fn` runs in-process and the run pays zero dispatch round-trips. The first
   * step toward routing every run through a group with no local/remote flag (Phase 3).
   */
  register(
    name: string,
    version: string,
    fn: WorkflowFn,
    opts?: {
      tags?: string[] | undefined;
      singleton?: SingletonConfig | undefined;
      /** Start-time concurrency quota — see {@link ConcurrencyConfig}. */
      concurrency?: ConcurrencyConfig | undefined;
      executionTimeout?: string | number | undefined;
      validateInput?: ((input: unknown) => void | Promise<void>) | undefined;
      /**
       * The input as the body sees it: a schema's parsed (coerced/transformed) value, sync or async,
       * throwing on input that does not parse. When set, `start` parses the input once: a failure
       * rejects the start like a failed `validateInput`, and `validateInput` and the `singleton` and
       * `concurrency` keys receive the parsed value instead of the input as sent. Each turn's
       * singleton admission parses the stored input again for its key; a stored input that no
       * longer parses fails the run with `invalid_input` (a `SchemaValidationError`) there, before
       * the body runs or a turn is dispatched. The run still stores the input as sent. `@dudousxd/nestjs-durable` supplies it from `@Workflow({ input })`.
       */
      parseInput?: ((input: unknown) => unknown) | undefined;
      /** Typed/validated `searchAttributes` shape — see `RegisteredWorkflow.searchAttributesSchema`. */
      searchAttributesSchema?: SearchAttributesSchema | undefined;
      onEvent?: OnEventEntry[] | undefined;
      eventBatch?: EventBatchConfig | undefined;
      /** Worker group to DISPATCH this workflow's turns to (uniform dispatch). Requires `executor`.
       *  Omit for the default inline fast path. See the method doc. */
      group?: string | undefined;
      /** Advances a turn by dispatching a {@link WorkflowTask} to `group`. Requires `group`. For an
       *  in-app worker, pair a transport-backed {@link RemoteWorkflowExecutor} (group consumed by a
       *  worker that calls {@link workflowBody}) so the retained `fn` runs through the transport hop. */
      executor?: WorkflowExecutor | undefined;
      /** Capabilities a live worker must advertise to run this workflow's turns (handshake §7.5).
       *  Only meaningful with `group`/`executor` (a remote/group-served workflow). Absent = runs anywhere. */
      requires?: string[] | undefined;
      /** The package that DECLARED this workflow, stamped onto every run started from it (see
       *  {@link WorkflowRun.origin}). Supplied by the registering integration — `@dudousxd/nestjs-durable`
       *  derives it from the `@Workflow` class's declaring file — never by whoever calls `start`. Omit
       *  when it cannot be derived with confidence: absent means UNKNOWN, and an absent origin is far
       *  cheaper to live with than a wrong one. */
      origin?: string | undefined;
      /** Handler workflows a matching failure is routed to — see {@link OnErrorRoute}. */
      onError?: OnErrorRoute[] | undefined;
    },
  ): void {
    // Group-served is all-or-nothing: a `group` with no `executor` (or vice-versa) is a wiring bug —
    // fail loudly at registration rather than silently falling back to the inline path at dispatch.
    if ((opts?.group == null) !== (opts?.executor == null)) {
      throw new Error(
        `workflow ${name}@${version}: register({ group, executor }) needs BOTH group and executor (or neither)`,
      );
    }
    const registered: RegisteredWorkflow = {
      name,
      version,
      fn,
      onError: this.checkedRoutes(name, opts?.onError),
      tags: opts?.tags,
      singleton: opts?.singleton,
      concurrency: opts?.concurrency,
      executionTimeoutMs:
        opts?.executionTimeout != null ? parseDuration(opts.executionTimeout) : undefined,
      validateInput: opts?.validateInput,
      parseInput: opts?.parseInput,
      searchAttributesSchema: opts?.searchAttributesSchema,
      onEvent: opts?.onEvent,
      eventBatch: opts?.eventBatch,
      requires: opts?.requires,
      origin: opts?.origin,
      // A real, retained in-process body — so `workflowBody` can hand it to an in-app worker, and so
      // it is NOT confused with the throwing stub `registerRemote` installs for a body-less remote.
      hasBody: true,
    };
    // When group-served, route DISPATCH through the executor (the same `remote` branch a Python
    // workflow takes); `fn` above stays usable for the in-app worker. Omitted = inline fast path.
    if (opts?.group != null && opts?.executor != null) {
      registered.remote = { group: opts.group, executor: opts.executor };
    }
    this.workflows.set(versionKey(name, version), registered);
    const current = this.latest.get(name);
    if (!current || isNewerVersion(version, current.version)) this.latest.set(name, registered);
    for (const entry of opts?.onEvent ?? []) {
      const subscription = toEventSubscription(entry);
      const subscribers = this.eventTriggers.get(subscription.event) ?? new Map();
      subscribers.set(name, [...(subscribers.get(name) ?? []), subscription]);
      this.eventTriggers.set(subscription.event, subscribers);
    }
  }

  /**
   * Let {@link start} create runs of `name@version` on this instance without registering a body here:
   * the run is stored and left for an instance that {@link register}ed the workflow, and this one
   * never executes it. For a process that only emits work (an API pod) while workers run it.
   *
   * Runs this instance picks up anyway (a driving poll, the run queue) are released for another
   * instance without a log line, and dead-lettered after `unregisteredWorkflowGraceMs` like any run
   * whose workflow nobody registered. A {@link register} of the same name on this instance wins.
   */
  registerStartOnly(
    name: string,
    version: string,
    opts?: {
      tags?: string[] | undefined;
      /** The declaring package, stamped onto every run started here. See {@link register}'s `origin`. */
      origin?: string | undefined;
      validateInput?: ((input: unknown) => void | Promise<void>) | undefined;
    },
  ): void {
    const entry: RegisteredWorkflow = {
      name,
      version,
      fn: () => {
        throw new Error(`workflow ${name} is start-only on this instance — it has no body here`);
      },
      tags: opts?.tags,
      validateInput: opts?.validateInput,
      origin: opts?.origin,
    };
    this.startOnly.set(versionKey(name, version), entry);
    const current = this.startOnlyLatest.get(name);
    if (!current || isNewerVersion(version, current.version)) this.startOnlyLatest.set(name, entry);
  }

  /** Whether `run` is of a workflow this instance only starts (see {@link registerStartOnly}). */
  private isStartOnlyHere(run: WorkflowRun): boolean {
    return (
      !this.isRegisteredHere(run) &&
      this.startOnly.has(versionKey(run.workflow, run.workflowVersion))
    );
  }

  /**
   * The retained in-process body for `name@version`, for an IN-APP worker that consumes this engine's
   * own group to SERVE a group-served `register(..., { group, executor })` workflow (uniform dispatch):
   * the worker fetches the body by name when it picks up the dispatched {@link WorkflowTask}, replays
   * it, and returns the {@link WorkflowDecision}. `undefined` for an unregistered name or a body-less
   * remote (a `registerRemote` / synthesized child carries only a throwing stub, never handed out).
   */
  workflowBody(name: string, version: string): WorkflowFn | undefined {
    const reg = this.workflows.get(versionKey(name, version));
    return reg?.hasBody ? reg.fn : undefined;
  }

  /** The registered versions of `name`, for the pinned-start error — "2 is not registered" is a
   *  guess-the-typo error without them, and the answer (which versions this deploy actually carries)
   *  is right here. `none` when the name is unknown entirely. */
  private registeredVersions(name: string): string {
    const versions = [...this.workflows.values()]
      .filter((w) => w.name === name)
      .map((w) => w.version);
    return versions.length ? versions.join(', ') : 'none';
  }

  /**
   * Register a workflow whose body runs in another SDK (e.g. Python). The engine owns the run exactly
   * as for a TS workflow — it persists checkpoints, recovers, runs timers — but advances it by handing
   * the run's history to `executor` (which dispatches a {@link WorkflowTask} to the worker) and applying
   * the {@link WorkflowDecision} the worker's replay returns. The worker never touches the store.
   */
  registerRemote(
    name: string,
    version: string,
    opts: {
      group: string;
      executor: WorkflowExecutor;
      tags?: string[];
      singleton?: SingletonConfig;
      concurrency?: ConcurrencyConfig;
      executionTimeout?: string | number;
      validateInput?: (input: unknown) => void | Promise<void>;
      /** Capabilities a live worker must advertise to run this remote workflow's turns (handshake §7.5). */
      requires?: string[];
      /** Handler workflows a matching failure is routed to — see {@link OnErrorRoute}. */
      onError?: OnErrorRoute[];
    },
  ): void {
    const registered: RegisteredWorkflow = {
      name,
      version,
      // A remote workflow has no in-process body; execute() branches on `remote` before this is read.
      fn: () => {
        throw new Error(`workflow ${name} is remote — it has no in-process body`);
      },
      tags: opts.tags,
      singleton: opts.singleton,
      concurrency: opts.concurrency,
      executionTimeoutMs:
        opts.executionTimeout != null ? parseDuration(opts.executionTimeout) : undefined,
      validateInput: opts.validateInput,
      requires: opts.requires,
      onError: this.checkedRoutes(name, opts.onError),
      remote: { group: opts.group, executor: opts.executor },
    };
    this.workflows.set(versionKey(name, version), registered);
    const current = this.latest.get(name);
    if (!current || isNewerVersion(version, current.version)) this.latest.set(name, registered);
  }

  /**
   * The convenience form of {@link registerRemote}: register a workflow whose body runs on a worker
   * `group` (e.g. the Python `durable-worker`, or a separate TS worker), without hand-building a
   * {@link RemoteWorkflowExecutor}. It wires the standard broker executor — a `RemoteWorkflowExecutor`
   * over the engine's own transport, dispatching to `opts.group` — for you, so you write
   * `engine.remote('processing', { group: 'processing' })` instead of
   * `engine.registerRemote('processing', '1', { group: 'processing', executor: new RemoteWorkflowExecutor(transport, 'processing') })`.
   *
   * Defaults the version to `'1'`. All the other {@link registerRemote} options
   * (`tags` / `singleton` / `executionTimeout` / `validateInput`) pass straight through. Reach for the
   * low-level {@link registerRemote} when you need a custom {@link WorkflowExecutor} (a different
   * transport, a fixed `timeoutMs`, a polyglot stub) — `remote()` is the standard wiring on the rails.
   */
  remote(
    name: string,
    opts: {
      /** Worker group this workflow's turns are dispatched to (also the executor's target group). */
      group: string;
      /** Workflow version. Defaults to `'1'`. */
      version?: string;
      tags?: string[];
      singleton?: SingletonConfig;
      concurrency?: ConcurrencyConfig;
      executionTimeout?: string | number;
      validateInput?: (input: unknown) => void | Promise<void>;
      /** Capabilities a live worker must advertise to run this workflow's turns (handshake §7.5). */
      requires?: string[];
      /** Handler workflows a matching failure is routed to — see {@link OnErrorRoute}. */
      onError?: OnErrorRoute[];
    },
  ): void {
    const { group, version, ...rest } = opts;
    const executor = new RemoteWorkflowExecutor(this.pool.primary, group);
    this.registerRemote(name, version ?? '1', { group, executor, ...rest });
  }

  /**
   * Register a flow-control queue referenced by `ctx.step(step, input, { queue })`. Caps concurrent
   * in-flight steps and/or the admission rate; blocked calls re-suspend and retry, so the limit is
   * durable. Per engine instance (see {@link QueueConfig}). Registering the same name replaces it.
   */
  registerQueue(config: QueueConfig): void {
    this.admission.register(config);
  }

  /** Subscribe to lifecycle events. Returns an unsubscribe function. */
  subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Register a {@link StepInterceptor} — onion middleware run around the real execution of every
   * local `ctx.step` (timing, logging, tracing, error enrichment, context propagation). First
   * registered is outermost; interceptors fire only when a step executes, never on replay. Returns
   * an unsubscribe function.
   */
  use(interceptor: StepInterceptor): () => void {
    this.interceptors.push(interceptor);
    return () => {
      const i = this.interceptors.indexOf(interceptor);
      if (i >= 0) this.interceptors.splice(i, 1);
    };
  }

  /**
   * Fold the registered interceptors around a local step body (identity when there are none), then
   * run the whole thing inside the re-hydrated originating context. The carrier is read at execution
   * time from {@link context} — the SAME reader stamped on dispatched remote tasks — so a local step
   * sees the live tenant / user / trace ids ambiently (via the {@link rehydrate} bridge). Default
   * `rehydrate` is a passthrough, so this is byte-identical to a bare body call when unwired.
   *
   * The run row's tenant is re-applied INSIDE the rehydrated context: an app carrier (a custom
   * `serialize`/`deserialize`) may not carry the tenant, and its deserializer would otherwise replace
   * the tenant the turn was started with. Local steps always see the row's tenant.
   */
  private interceptStep<T>(
    invocation: StepInvocation,
    body: () => Promise<T>,
    tenant?: Pick<WorkflowRun, 'tenantId' | 'tenantKind'>,
  ): Promise<T> {
    const carrier = this.context?.();
    const run = (): Promise<T> => {
      if (this.interceptors.length === 0) return body();
      const chain = this.interceptors.reduceRight<() => Promise<unknown>>(
        (next, interceptor) => () => interceptor(invocation, next),
        body as () => Promise<unknown>,
      );
      return chain() as Promise<T>;
    };
    return this.rehydrate(carrier, () => (tenant ? this.inRunTenant(tenant, run) : run()));
  }

  /**
   * Be notified when a run is cancelled — on ANY instance, via the transport control plane. A
   * worker bridge can use this for cooperative cancellation: abort the in-flight work for `runId`
   * instead of finishing it just to have the result discarded. Returns an unsubscribe function.
   */
  onCancel(listener: (runId: string) => void): () => void {
    this.cancelListeners.add(listener);
    return () => this.cancelListeners.delete(listener);
  }

  /**
   * Be notified when a run is **dead-lettered** — moved to `dead` after exceeding
   * `maxRecoveryAttempts`. The listener receives the dead run (status `dead`, with its error), so a
   * DLQ handler can do something other than just leaving it parked: alert, push to a real queue, or
   * start a dead-letter workflow (e.g. `engine.onDead((run) => engine.start('pipeline-dlq', run, ...))`).
   * Returns an unsubscribe function.
   */
  onDead(listener: (run: WorkflowRun) => void): () => void {
    this.deadListeners.add(listener);
    return () => this.deadListeners.delete(listener);
  }

  /**
   * Delete buffered child completions no parent will ever consume (see
   * `childCompletionNeedsBuffer`): those of root runs, of children whose parent already settled them
   * or is gone, or terminal for good. Such rows were written by earlier versions, which buffered every
   * completion that found no waiter, and nothing else ever removes them.
   *
   * Walks `durable_buffered_signals` by primary key, {@link BUFFERED_SWEEP_PAGE} rows at a time and
   * at most {@link BUFFERED_SWEEP_PAGES_PER_CALL} pages per call, so a large backlog drains over a
   * few timer ticks without a long query or a big delete. Each page is decided set-based (see
   * `unneededChildSignals`): a handful of store calls per page and per open parent, none of them a
   * read by checkpoint name. A call stops once `budgetMs` of wall-clock time is spent (default
   * {@link BUFFERED_SWEEP_BUDGET_MS}), between pages or between two parents' reads, and the next
   * call resumes there. A pass that reaches the end of the table rests {@link BUFFERED_SWEEP_REST_MS}
   * before the next one. Call it every tick (the NestJS timer poller does); a call made while
   * another is running returns 0. Skipped while draining, on a namespaced engine (a buffered signal
   * carries no namespace, and a scoped read would report another tenant's parent as gone), and on a
   * store without `listBufferedSignals`/`deleteBufferedSignals`. Returns how many rows it deleted.
   */
  async sweepBufferedSignals(
    now: number = this.clock(),
    budgetMs: number = BUFFERED_SWEEP_BUDGET_MS,
  ): Promise<number> {
    const { listBufferedSignals, deleteBufferedSignals } = this.store;
    if (!listBufferedSignals || !deleteBufferedSignals) return 0;
    if (this.draining || this.namespace !== undefined || this.bufferedSweepActive) return 0;
    if (
      this.bufferedSweepCursor === undefined &&
      now - this.lastBufferedSweepEndedAt < BUFFERED_SWEEP_REST_MS
    ) {
      return 0;
    }
    this.bufferedSweepActive = true;
    const deadline = Date.now() + budgetMs;
    let deleted = 0;
    try {
      for (let page = 0; page < BUFFERED_SWEEP_PAGES_PER_CALL; page++) {
        if (page > 0 && (Date.now() >= deadline || this.draining)) break;
        const rows = await listBufferedSignals.call(
          this.store,
          CHILD_TOKEN_PREFIX,
          this.bufferedSweepCursor,
          BUFFERED_SWEEP_PAGE,
        );
        const { doomed, decided } = await unneededChildSignals(this.store, rows, deadline);
        if (doomed.length > 0) {
          await deleteBufferedSignals.call(
            this.store,
            doomed.map((row) => row.id),
          );
          deleted += doomed.length;
        }
        if (decided < rows.length) {
          // Out of time mid-page: resume after the last row decided.
          if (decided > 0) this.bufferedSweepCursor = (rows[decided - 1] as BufferedSignalRow).id;
          break;
        }
        const last = rows.at(-1);
        if (rows.length < BUFFERED_SWEEP_PAGE || !last) {
          this.bufferedSweepCursor = undefined;
          this.lastBufferedSweepEndedAt = now;
          break;
        }
        this.bufferedSweepCursor = last.id;
      }
    } finally {
      this.bufferedSweepActive = false;
    }
    return deleted;
  }

  /**
   * Delete the signal-id records (`signal(..., { id })`) that expired by `now`, in batches of
   * {@link SIGNAL_ID_SWEEP_BATCH}, at most `maxBatches` per call. Expired records already stop
   * deduplicating; this reclaims their rows. The NestJS timer poller calls it every tick. Returns how
   * many it deleted; 0 on a store without `deleteExpiredSignalIds`.
   */
  async sweepExpiredSignalIds(now: number = this.clock(), maxBatches = 4): Promise<number> {
    const { deleteExpiredSignalIds } = this.store;
    if (!deleteExpiredSignalIds || this.draining) return 0;
    let deleted = 0;
    for (let batch = 0; batch < maxBatches; batch++) {
      const n = await deleteExpiredSignalIds.call(this.store, now, SIGNAL_ID_SWEEP_BATCH);
      deleted += n;
      if (n < SIGNAL_ID_SWEEP_BATCH) break;
    }
    return deleted;
  }

  /**
   * Register a pager hook for STRANDED runs: an in-flight run untouched past `stalledAfterMs` that is
   * either suspended with NO wake timer (wake-forever: nothing will ever re-drive it) or parked on an
   * old pending remote step with no live lease (dispatched and, most likely, lost). The timer poller
   * sweeps for these ({@link sweepStalled}, throttled to one pass a minute) and notifies each episode
   * ONCE per instance: a run is paged again only after it makes progress and strands again. Wire your
   * alerting here like {@link onDead}. A listener that throws never breaks the sweep. Returns an
   * unsubscribe function.
   */
  onStalled(listener: (info: StalledRunInfo) => void): () => void {
    this.stalledListeners.add(listener);
    return () => this.stalledListeners.delete(listener);
  }

  /**
   * Detect stranded in-flight runs and notify the {@link onStalled} listeners. Self-throttled to one
   * pass a minute, skipped while draining, and a no-op without listeners — call it every tick (the
   * NestJS timer poller does). Scoped to this engine's `namespace` (an operator engine with no
   * namespace sweeps every namespace). Returns the runs notified THIS pass.
   */
  async sweepStalled(now: number = this.clock()): Promise<StalledRunInfo[]> {
    if (this.stalledListeners.size === 0 || this.draining) return [];
    if (now - this.lastStalledSweepAt < 60_000) return [];
    this.lastStalledSweepAt = now;
    const notified: StalledRunInfo[] = [];
    for (const info of await this.listStalledRuns({ now })) {
      const episode = info.run.updatedAt.getTime();
      if (this.notifiedStalled.get(info.run.id) === episode) continue;
      this.notifiedStalled.set(info.run.id, episode);
      // Bounded: at worst a cleared map re-pages a still-stranded run once.
      if (this.notifiedStalled.size > 1_000) this.notifiedStalled.clear();
      for (const listener of this.stalledListeners) {
        try {
          listener(info);
        } catch {
          /* a pager hook must not break the sweep */
        }
      }
      notified.push(info);
    }
    return notified;
  }

  /**
   * The stranded runs right now, without notifying anyone: the query behind {@link sweepStalled} and
   * the CLI's `durable inspect --stale`. A `running`/`suspended` run qualifies when it has been
   * untouched for `thresholdMs` (default `stalledAfterMs`) AND either it is suspended with no wake
   * timer, or its oldest pending remote step is older than the threshold with no lease in the future
   * (a step with a `timeoutMs`, a heartbeat or `remoteRedispatchMs` keeps a lease; a long
   * `ctx.sleep` has a future `wakeAt`; neither is stranded). Scans up to `scan` candidates (default
   * 1000), newest first, in this engine's namespace.
   */
  async listStalledRuns(options: ListStalledRunsOptions = {}): Promise<StalledRunInfo[]> {
    return findStalledRuns(this.store, {
      now: options.now ?? this.clock(),
      thresholdMs: options.thresholdMs ?? this.stalledAfterMs,
      scan: options.scan,
      namespace: this.namespace,
    });
  }

  private notifyDead(run: WorkflowRun): void {
    for (const fn of this.deadListeners) {
      try {
        fn(run);
      } catch {
        /* a dead-letter handler must not break recovery */
      }
    }
    // A workflow served by convention (a tenant's): its workers' announced dead-letter route.
    if (!this.latest.has(run.workflow)) this.inBackground(this.routeAnnouncedDeadLetter(run));
  }

  /**
   * The dead-letter workflow the live workers serving `run`'s workflow announce (a tenant's inline
   * `@DeadLetter()` handler, its `deadLetterWorkflow`, or its module-level default), or `undefined`
   * when the workflow is registered on this engine (its own routing applies), they announce none, or
   * they cannot be read. A dead-letter listener with a catch-all default (`DurableModule`'s
   * `deadLetterWorkflow`) checks it first, so the app's own route wins over the default.
   */
  async announcedDeadLetter(run: WorkflowRun): Promise<string | undefined> {
    if (this.latest.has(run.workflow) || this.isRegisteredHere(run)) return undefined;
    const group = tenantGroup(sanitizeQueueToken(run.workflow), run.namespace);
    const reg = await this.announcedRegistration(group, run.workflow, run.workflowVersion);
    const target = reg?.deadLetter;
    return typeof target === 'string' && target !== '' ? target : undefined;
  }

  /**
   * Start the announced dead-letter workflow of a dead run (see {@link announcedDeadLetter}) in the
   * run's namespace, as `dlq:<runId>` with the `DeadLetter` payload, through the tenant start path:
   * with no live worker of the app it waits `blocked` instead of being lost. Idempotent by run id.
   */
  private async routeAnnouncedDeadLetter(run: WorkflowRun): Promise<void> {
    const target = await this.announcedDeadLetter(run);
    if (!target) return;
    await this.startWith(
      target,
      { deadRunId: run.id, workflow: run.workflow, input: run.input, error: run.error },
      `dlq:${run.id}`,
      { namespace: run.namespace, ...inheritTenant(run) },
      true,
    );
  }

  /**
   * Emit a locally-produced lifecycle event: deliver to subscribers AND broadcast it on the control
   * plane so other instances (e.g. a dashboard pod) can live-tail this run. A `run.completed` or
   * `run.failed` also publishes the run's lifecycle event (see {@link publishLifecycle}) and resumes
   * the runs waiting on it with `ctx.waitForRun` (see {@link deliverRunWaits}); `lifecycle: false`
   * marks a `run.completed` that is not a real completion (a continue-as-new handoff).
   */
  private emit(event: Omit<EngineEvent, 'at'>, opts?: { lifecycle?: boolean }): void {
    const full: EngineEvent = { ...event, at: new Date() };
    // A settled run awaits no turn: drop its dispatched turn's carrier now, not at eviction.
    if (full.type === 'run.completed' || full.type === 'run.failed') {
      this.turnCarriers.delete(full.runId);
    }
    this.settleParentClose(full);
    this.deliver(full);
    if (opts?.lifecycle !== false) {
      this.publishLifecycle(full);
      if (
        (full.type === 'run.completed' || full.type === 'run.failed') &&
        !full.workflow?.startsWith('__')
      ) {
        void this.deliverRunWaits(full.runId).catch(() => undefined);
      }
    }
    if (!this.controlPlane) return;
    this.eventsToBroadcast.push(full);
    if (!this.broadcastingEvents) void this.broadcastEvents();
  }

  /**
   * Start every workflow subscribed to `name` that takes `payload` (see {@link acceptingSubscription}),
   * each under `runIdOf(workflow)` and with its subscription's `input` applied. `only` restricts it
   * to those subscribers. `remote` are subscribers only live workers announce (see
   * {@link announcedRemoteSubscribers}): each is started by name with the payload as its input, since
   * an announcement carries no `where` or `input`. `routeIdOf` names the event for a subscriber's
   * debounce/batch accumulator, which counts an id once. Returns the subscribers reached, with the
   * run each started (none when the payload went into its debounce/batch accumulator), and the ones
   * that could not be started, with why. `batchTenant` is the tenant whose debounce/batch accumulator
   * the payload goes into (see {@link EventAccumulators.route}). `runTenant`, when set, is the tenant
   * every directly started subscriber run gets (a lifecycle event: the settled run's), instead of the
   * context's at publish time (which may be none, e.g. the background retry pass).
   */
  private async startSubscribers(
    name: string,
    payload: unknown,
    runIdOf: (workflow: string) => string,
    only?: ReadonlySet<string>,
    remote: readonly string[] = [],
    routeIdOf?: (workflow: string) => string,
    batchTenant?: RunTenant | null,
    runTenant?: Pick<StartOptions, 'tenantId' | 'tenantKind'>,
  ): Promise<{
    reached: { workflow: string; runId?: string }[];
    failed: { workflow: string; error: unknown }[];
  }> {
    const reached: { workflow: string; runId?: string }[] = [];
    const failed: { workflow: string; error: unknown }[] = [];
    for (const [workflow, subscriptions] of this.eventTriggers.get(name) ?? []) {
      if (only && !only.has(workflow)) continue;
      const { accepted, errors } = acceptingSubscription(subscriptions, payload);
      if (!accepted) {
        if (errors.length > 0) failed.push({ workflow, error: errors[0] });
        continue;
      }
      // A subscriber that rejects the payload (validateInput) must not block the others or the
      // waiters: its run never starts, and the caller decides how to report it.
      try {
        const input = accepted.input ? accepted.input(payload) : payload;
        const batch = this.latest.get(workflow)?.eventBatch;
        if (batch) {
          // Coalesce: route the event into the workflow's accumulator (one long-lived run per
          // workflow, or per key, that debounces/batches and then starts it with the payload(s)).
          // With tenancy, one per tenant too.
          await this.accumulators.route(workflow, batch, input, routeIdOf?.(workflow), batchTenant);
          reached.push({ workflow });
        } else {
          const runId = runIdOf(workflow);
          await this.start(workflow, input, runId, runTenant);
          reached.push({ workflow, runId });
        }
      } catch (error) {
        failed.push({ workflow, error });
      }
    }
    const local = this.eventTriggers.get(name);
    for (const workflow of remote) {
      if (local?.has(workflow) || (only && !only.has(workflow))) continue;
      try {
        const runId = runIdOf(workflow);
        await this.start(workflow, payload, runId, runTenant);
        reached.push({ workflow, runId });
      } catch (error) {
        failed.push({ workflow, error });
      }
    }
    return { reached, failed };
  }

  /**
   * The subscribers of `event` that live workers announce for the settled runs of `namespace` (`null`:
   * any namespace, for an event no run published), are not registered on this engine with an `onEvent` for it, and that this engine can start: registered here (a `registerRemote`), or served
   * by convention on a live worker group of the same name (a Python `@workflow(on_event=...)`). One
   * this engine cannot start is left to the instances that can, so it stays owed rather than failing.
   */
  private async announcedRemoteSubscribers(
    event: string,
    namespace: string | undefined | null,
  ): Promise<string[]> {
    const snapshot = await this.announcedSubscriptions();
    const announced = announcedIn(snapshot, event, namespace);
    if (!announced.size) return [];
    const local = new Set(this.localSubscribersIn(event, namespace));
    // A subscriber a Node engine announces is left to that engine, which applies its own `where`
    // and `input`; only one announced by another runtime alone is started by name.
    const byEngine = announcedIn(snapshot, event, namespace, true);
    const startable: string[] = [];
    for (const workflow of [...announced].sort()) {
      if (local.has(workflow) || byEngine.has(workflow) || workflow.startsWith('__')) continue;
      if (this.latest.has(workflow)) {
        startable.push(workflow);
        continue;
      }
      const group = tenantGroup(sanitizeQueueToken(workflow), this.namespace);
      const live = await this.pool.transportWithLiveGroup(group).catch(() => undefined);
      if (live) startable.push(workflow);
    }
    return startable;
  }

  /** The workflows registered on this engine that subscribe to `event`. */
  private localSubscribers(event: string): string[] {
    return [...(this.eventTriggers.get(event)?.keys() ?? [])];
  }

  /**
   * Whether some workflow may subscribe to `workflow` settling as `kind`: one registered on this
   * engine, or one in the last read of the fleet's announcements. True while there is no usable read
   * (none yet, or the last one failed), since the terminal write then marks the run unresolved (see
   * {@link withLifecycleMarker}).
   */
  private hasLifecycleSubscribers(
    workflow: string,
    kind: LifecycleKind,
    namespace: string | undefined,
  ): boolean {
    if (workflow.startsWith('__')) return false;
    const event = lifecycleEventName(workflow, kind);
    if (this.servesNamespace(namespace) && this.localSubscribers(event).length > 0) return true;
    const snapshot = this.announcedSubscriptionsSnapshot;
    if (!snapshot?.ok) return true;
    return announcedIn(snapshot, event, namespace).size > 0;
  }

  /**
   * Whether this engine's own subscribers apply to the settled runs of `namespace`: an engine with
   * no namespace publishes the runs of every namespace, a namespaced one only its own.
   */
  private servesNamespace(namespace: string | undefined | null): boolean {
    return (
      namespace === null ||
      this.namespace === undefined ||
      this.namespace === runNamespace(namespace)
    );
  }

  /** This engine's subscribers of `event` that apply to the settled runs of `namespace`. */
  private localSubscribersIn(event: string, namespace: string | undefined | null): string[] {
    return this.servesNamespace(namespace) ? this.localSubscribers(event) : [];
  }

  /** Answers the traceparent of a run's span in this process; see {@link setRunTraceparent}. */
  private runTraceparent: ((runId: string) => string | undefined) | undefined;

  /**
   * Install the function that answers the W3C `traceparent` of a run's span in this process, or
   * `undefined` to remove it. `attachDurableOtel` installs one. With it, the first suspend or the
   * terminal write of a run some workflow subscribes to also records the run's traceparent (a
   * {@link LIFECYCLE_TRACE_TAG_PREFIX} tag, see {@link withRunTrace}), and the `run.started` of a run
   * a lifecycle event started carries its source run's as `sourceTraceparent`, so the subscriber's
   * trace links to the source's.
   */
  setRunTraceparent(provider: ((runId: string) => string | undefined) | undefined): void {
    this.runTraceparent = provider;
  }

  /**
   * `{ sourceTraceparent }` for the `run.started` of `run`, when a lifecycle event started it and a
   * run trace provider is installed: the source run's recorded traceparent, else this process's.
   */
  private async sourceTraceOf(run: WorkflowRun): Promise<{ sourceTraceparent?: string }> {
    const provider = this.runTraceparent;
    if (!provider) return {};
    const source = lifecycleSourceOf(run);
    if (!source) return {};
    try {
      const recorded = lifecycleTraceparentOf((await this.store.getRun(source.runId))?.tags);
      const traceparent = recorded ?? provider(source.runId);
      return traceparent ? { sourceTraceparent: traceparent } : {};
    } catch {
      return {};
    }
  }

  /** The last read of the subscriptions live workers announce. See {@link announcedSubscriptions}. */
  private announcedSubscriptionsSnapshot: AnnouncedSubscriptions | undefined;
  private announcedSubscriptionsRead: Promise<AnnouncedSubscriptions> | undefined;

  /**
   * The `onEvent` subscriptions the live fleet announces, by event name: the fresh lifecycle
   * registry runs in the state store (see {@link heartbeatLifecycleRegistry}) and, on a transport
   * that reads them, each worker descriptor's `subscribes`. Each entry records the namespace its
   * announcer serves (`null` for an engine with no namespace) and whether a Node engine announced it
   * (every registry run is one). Read at most once per
   * {@link ANNOUNCED_ROUTES_TTL_MS}, concurrent callers sharing one read. Never throws: `ok: false`
   * means a read failed and only the local registry is known.
   */
  private async announcedSubscriptions(): Promise<AnnouncedSubscriptions> {
    const cached = this.announcedSubscriptionsSnapshot;
    if (cached && this.clock() - cached.at <= ANNOUNCED_ROUTES_TTL_MS) return cached;
    this.announcedSubscriptionsRead ??= this.readAnnouncedSubscriptions().finally(() => {
      this.announcedSubscriptionsRead = undefined;
    });
    return this.announcedSubscriptionsRead;
  }

  /**
   * The last read of the fleet's announcements as it is, without waiting: undefined before the first
   * read completes. Starts a read in the background when it is missing or older than
   * {@link ANNOUNCED_ROUTES_TTL_MS}. What the terminal write uses, so settling a run never waits on
   * the fleet.
   */
  private cachedAnnouncedSubscriptions(): AnnouncedSubscriptions | undefined {
    const cached = this.announcedSubscriptionsSnapshot;
    if (!cached || this.clock() - cached.at > ANNOUNCED_ROUTES_TTL_MS) {
      void this.announcedSubscriptions();
    }
    return cached;
  }

  /**
   * When this engine first saw each subscription (`<event>\u0000<subscriber>`), in its registry or in
   * a good read of the fleet's announcements. The sweep's heal pass looks only at the ones first seen
   * within {@link LIFECYCLE_HEAL_WINDOW_MS}; see {@link healLifecycleEvents}.
   */
  private readonly subscriptionFirstSeen = new Map<string, number>();

  /** Record the subscriptions of `snapshot` (a good read) and of this engine's registry as seen. */
  private noteSubscriptionsSeen(snapshot: AnnouncedSubscriptions): void {
    const now = this.clock();
    const note = (event: string, subscriber: string) => {
      const key = `${event}\u0000${subscriber}`;
      if (!this.subscriptionFirstSeen.has(key)) this.subscriptionFirstSeen.set(key, now);
    };
    for (const [event, subscribers] of snapshot.byEvent) {
      for (const subscriber of subscribers) note(event, subscriber);
    }
    for (const [event, subscribers] of this.eventTriggers) {
      for (const subscriber of subscribers.keys()) note(event, subscriber);
    }
  }

  private async readAnnouncedSubscriptions(): Promise<AnnouncedSubscriptions> {
    const byEvent = new Map<string, Set<string>>();
    const entries: AnnouncedSubscription[] = [];
    let ok = true;
    const add = (event: string, workflow: string, node: boolean, namespace: string | null) => {
      entries.push({ event, workflow, namespace, node });
      const subscribers = byEvent.get(event) ?? new Set<string>();
      subscribers.add(workflow);
      byEvent.set(event, subscribers);
    };
    try {
      const now = this.clock();
      for (const row of await this.listLifecycleRegistry()) {
        if (now - row.updatedAt.getTime() > LIFECYCLE_REGISTRY_TTL_MS) continue;
        const namespace = lifecycleRegistryNamespace(row.input, row.namespace);
        for (const { workflow, events } of lifecycleRegistrySubscriptions(row.input)) {
          for (const event of events) add(event, workflow, true, namespace);
        }
      }
      if (this.pool.introspectsFleet) {
        for (const descriptor of await this.pool.readAllWorkerDescriptors()) {
          for (const announced of announcementsOf(descriptor)) {
            const namespace = servedNamespace(descriptor.namespace, announced.group);
            for (const event of announced.subscribes ?? []) {
              add(event, announced.name, descriptor.runtime === 'node', namespace);
            }
          }
        }
      }
    } catch {
      ok = false;
      byEvent.clear();
      entries.length = 0;
    }
    const snapshot = { at: this.clock(), ok, byEvent, entries };
    this.announcedSubscriptionsSnapshot = snapshot;
    if (ok) this.noteSubscriptionsSeen(snapshot);
    return snapshot;
  }

  /** How many registry runs one page of {@link listLifecycleRegistry} reads. */
  private static readonly LIFECYCLE_REGISTRY_PAGE = 1000;

  /**
   * The lifecycle registry runs this engine's namespace sees: its namespace's, plus `default`'s, where
   * the engines with no namespace keep theirs. Read a page of
   * {@link LIFECYCLE_REGISTRY_PAGE} at a time until a short page, so a large fleet is read whole.
   */
  private async listLifecycleRegistry(): Promise<WorkflowRun[]> {
    const pageSize = WorkflowEngine.LIFECYCLE_REGISTRY_PAGE;
    const rows: WorkflowRun[] = [];
    for (;;) {
      const page = await this.store.listRuns({
        workflow: LIFECYCLE_REGISTRY_WORKFLOW,
        ...(this.namespace !== undefined
          ? { namespaces: [...new Set([this.namespace, 'default'])] }
          : {}),
        limit: pageSize,
        offset: rows.length,
      });
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  }

  /** When this engine last wrote its registry run, or undefined before the first heartbeat. */
  private lifecycleRegistryBeatAt: number | undefined;

  /**
   * Refresh this engine's lifecycle registry run and delete stale ones. At most once per
   * {@link LIFECYCLE_REGISTRY_HEARTBEAT_MS}; {@link sweepLifecycleEvents} calls it on every tick.
   *
   * An engine with `onEvent` subscriptions keeps one completed run of the internal
   * {@link LIFECYCLE_REGISTRY_WORKFLOW} workflow, id `__lifecycle_registry:<instanceId>`, holding
   * them in `input` and its heartbeat in `updatedAt`. Other instances read the fresh ones
   * ({@link LIFECYCLE_REGISTRY_TTL_MS}) as announced subscriptions, so a settled run is owed to a
   * subscriber registered only elsewhere whatever the transport. Any engine deletes the runs not
   * refreshed for {@link LIFECYCLE_REGISTRY_STALE_MS}. Retention never prunes them
   * ({@link LIFECYCLE_REGISTRY_TAG}), and the run gateway leaves them out of run lists.
   */
  async heartbeatLifecycleRegistry(): Promise<void> {
    const now = this.clock();
    const last = this.lifecycleRegistryBeatAt;
    if (last !== undefined && now - last < LIFECYCLE_REGISTRY_HEARTBEAT_MS) return;
    this.lifecycleRegistryBeatAt = now;
    try {
      const subscriptions = this.registrySubscriptions();
      if (subscriptions.length > 0) await this.writeLifecycleRegistry(subscriptions, now);
      const stale = (await this.listLifecycleRegistry()).filter(
        (row) => now - row.updatedAt.getTime() > LIFECYCLE_REGISTRY_STALE_MS,
      );
      for (const row of stale) await this.store.deleteRun(row.id);
    } catch (error) {
      this.lifecycleRegistryBeatAt = last;
      throw error;
    }
  }

  /** This engine's `onEvent` subscriptions, by subscribing workflow, as its registry run holds them. */
  private registrySubscriptions(): { workflow: string; events: string[] }[] {
    const byWorkflow = new Map<string, Set<string>>();
    for (const [event, subscribers] of this.eventTriggers) {
      for (const workflow of subscribers.keys()) {
        if (workflow.startsWith('__')) continue;
        const events = byWorkflow.get(workflow) ?? new Set<string>();
        events.add(event);
        byWorkflow.set(workflow, events);
      }
    }
    return [...byWorkflow]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([workflow, events]) => ({ workflow, events: [...events].sort() }));
  }

  private async writeLifecycleRegistry(
    subscriptions: { workflow: string; events: string[] }[],
    nowMs: number,
  ): Promise<void> {
    const id = lifecycleRegistryRunId(this.instanceId);
    const input: LifecycleRegistryEntry = {
      instanceId: this.instanceId,
      runtime: 'node',
      engineNamespace: this.namespace ?? null,
      subscriptions,
    };
    const at = new Date(nowMs);
    const refreshed = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      id,
      ['completed'],
      { input, updatedAt: at },
    );
    if (refreshed) return;
    await this.store.createRun({
      id,
      workflow: LIFECYCLE_REGISTRY_WORKFLOW,
      workflowVersion: '1',
      status: 'completed',
      input,
      tags: [LIFECYCLE_REGISTRY_TAG],
      ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
      origin: CORE_ORIGIN,
      createdAt: at,
      updatedAt: at,
    });
  }

  /**
   * The subscribers a run of `workflow` in `namespace` settling as `kind` owes its lifecycle event to:
   * the ones registered on this engine, when it publishes that namespace's runs (an engine with no
   * namespace publishes every namespace's), plus the ones live workers announce for that namespace
   * (see {@link announcedSubscriptions}): by announcers serving it, and by engines with no namespace.
   * Without `namespace`, every namespace's: what any run of `workflow` could owe. Empty for an
   * internal `__` workflow.
   */
  async lifecycleSubscribers(
    workflow: string,
    kind: LifecycleKind,
    namespace?: string,
  ): Promise<string[]> {
    return this.lifecycleSubscribersIn(
      await this.announcedSubscriptions(),
      workflow,
      kind,
      namespace,
    );
  }

  /** {@link lifecycleSubscribers} from one given read of the fleet's announcements. */
  private lifecycleSubscribersIn(
    snapshot: AnnouncedSubscriptions,
    workflow: string,
    kind: LifecycleKind,
    namespace?: string,
  ): string[] {
    if (workflow.startsWith('__')) return [];
    const scope = namespace === undefined ? null : runNamespace(namespace);
    const event = lifecycleEventName(workflow, kind);
    const announced = announcedIn(snapshot, event, scope);
    return [...new Set([...this.localSubscribersIn(event, scope), ...announced])].sort();
  }

  /**
   * The subscribers registered here that coalesce `run`'s lifecycle event (debounce/batch) and
   * accept it, each with the accumulator run the event went to: the subscription's `where`, `input`
   * and `key` applied to the event as `startSubscribers` does. Undefined when the key cannot be
   * computed. A subscriber whose `where` declines the event is left out, and so is every one when
   * this engine does not publish the run's namespace. Empty for a run that has not settled.
   */
  coalescedSubscribers(run: WorkflowRun): Map<string, string | undefined> {
    const out = new Map<string, string | undefined>();
    const kind = lifecycleKindOf(run.status);
    if (!kind) return out;
    const triggers = this.eventTriggers.get(lifecycleEventName(run.workflow, kind));
    if (!triggers || !this.servesNamespace(run.namespace)) return out;
    let payload: unknown;
    const tenant = this.lifecycleBatchTenant(run)?.id;
    for (const [workflow, subscriptions] of triggers) {
      const batch = this.latest.get(workflow)?.eventBatch;
      if (!batch) continue;
      if (!batch.key && subscriptions.every((sub) => !sub.where)) {
        out.set(workflow, accumulatorRunId(workflow, undefined, tenant));
        continue;
      }
      try {
        payload ??= lifecycleEventOf(run);
        const { accepted } = acceptingSubscription(subscriptions, payload);
        if (!accepted) continue;
        const input = accepted.input ? accepted.input(payload) : payload;
        out.set(
          workflow,
          accumulatorRunId(workflow, batch.key ? String(batch.key(input)) : undefined, tenant),
        );
      } catch {
        out.set(workflow, undefined);
      }
    }
    return out;
  }

  /**
   * Who starts whom through lifecycle events, for `workflow`: the workflows that start when it
   * settles, and the workflows whose settling starts it. Built from this engine's registry and the
   * subscriptions live workers announce (see {@link announcedSubscriptions}); a failed fleet read
   * leaves the local registry alone. What a dashboard's workflow page shows.
   *
   * With `namespace`, only the subscriptions of that namespace: the ones announced by registry runs
   * and worker descriptors serving it, and this engine's own when it is that namespace's engine (an
   * engine with no namespace is `default`'s). What a tenant is shown.
   */
  async workflowLifecycle(
    workflow: string,
    opts?: { namespace?: string | undefined },
  ): Promise<WorkflowLifecycleLinks> {
    const announced = await this.announcedSubscriptions();
    const scope = opts?.namespace;
    let fleet = announced.byEvent;
    if (scope !== undefined) {
      fleet = new Map();
      for (const entry of announced.entries) {
        if ((entry.namespace ?? 'default') !== scope) continue;
        const subscribers = fleet.get(entry.event) ?? new Set<string>();
        subscribers.add(entry.workflow);
        fleet.set(entry.event, subscribers);
      }
    }
    const triggers =
      scope === undefined || (this.namespace || 'default') === scope
        ? this.eventTriggers
        : new Map<string, Map<string, EventSubscription[]>>();
    const startsOnSettle = new Map<string, LifecycleSubscriptionLink>();
    const startedBy = new Map<string, LifecycleSubscriptionLink>();
    const link = (
      into: Map<string, LifecycleSubscriptionLink>,
      other: string,
      kind: LifecycleKind,
      local: { subscriber: string; subscriptions: readonly EventSubscription[] } | undefined,
    ): void => {
      const key = `${other}\u0000${kind}`;
      const entry = into.get(key) ?? {
        workflow: other,
        kind,
        local: false,
        announced: false,
        where: false,
        input: false,
      };
      if (local) {
        entry.local = true;
        entry.where ||= local.subscriptions.some((sub) => sub.where !== undefined);
        entry.input ||= local.subscriptions.some((sub) => sub.input !== undefined);
        const batch = this.latest.get(local.subscriber)?.eventBatch;
        if (batch) entry.coalesce = { mode: batch.mode, keyed: batch.key !== undefined };
      } else {
        entry.announced = true;
      }
      into.set(key, entry);
    };
    for (const kind of ['completed', 'failed'] as const) {
      const event = lifecycleEventName(workflow, kind);
      for (const [subscriber, subscriptions] of triggers.get(event) ?? []) {
        link(startsOnSettle, subscriber, kind, { subscriber, subscriptions });
      }
      for (const subscriber of fleet.get(event) ?? []) {
        link(startsOnSettle, subscriber, kind, undefined);
      }
    }
    for (const [event, subscribers] of triggers) {
      const source = parseLifecycleEvent(event);
      const subscriptions = subscribers.get(workflow);
      if (source && subscriptions) {
        link(startedBy, source.workflow, source.kind, { subscriber: workflow, subscriptions });
      }
    }
    for (const [event, subscribers] of fleet) {
      const source = parseLifecycleEvent(event);
      if (source && subscribers.has(workflow)) {
        link(startedBy, source.workflow, source.kind, undefined);
      }
    }
    const sorted = (links: Map<string, LifecycleSubscriptionLink>) =>
      [...links.values()].sort(
        (a, b) => a.workflow.localeCompare(b.workflow) || a.kind.localeCompare(b.kind),
      );
    return { workflow, startsOnSettle: sorted(startsOnSettle), startedBy: sorted(startedBy) };
  }

  /**
   * `patch` (a terminal status write of `run`) plus the lifecycle marker, when some workflow
   * subscribes to that ending: {@link LIFECYCLE_PENDING_TAG} and one owed tag per subscriber (see
   * {@link lifecycleSubscribers}). Written in the same update as the status, so a run can never be
   * settled without a record of who its lifecycle event is still owed to.
   *
   * Uses the last read of the fleet's announcements without waiting for a new one (see
   * {@link cachedAnnouncedSubscriptions}). With no usable read (none yet, or the last one failed) the
   * marker is {@link LIFECYCLE_PENDING_TAG} alone, for any workflow but an internal `__` one: the
   * owed set is unresolved, and {@link publishSettled} resolves it once a read succeeds.
   */
  private async withLifecycleMarker<P extends Partial<WorkflowRun>>(
    run: Pick<WorkflowRun, 'id' | 'workflow' | 'tags' | 'namespace'>,
    patch: P,
  ): Promise<P> {
    const kind = lifecycleKindOf(patch.status);
    if (!kind || run.workflow.startsWith('__')) return patch;
    const snapshot = this.cachedAnnouncedSubscriptions();
    const subscribers = snapshot?.ok
      ? this.lifecycleSubscribersIn(snapshot, run.workflow, kind, runNamespace(run.namespace))
      : [];
    if (snapshot?.ok && subscribers.length === 0) return patch;
    const tags = patch.tags ?? run.tags ?? [];
    let traceparent: string | undefined;
    try {
      traceparent = this.runTraceparent?.(run.id);
    } catch {
      traceparent = undefined;
    }
    const recordsTrace =
      traceparent !== undefined && !tags.some((t) => t.startsWith(LIFECYCLE_TRACE_TAG_PREFIX));
    const marker = [
      LIFECYCLE_PENDING_TAG,
      ...subscribers.map((s) => `${LIFECYCLE_OWED_TAG_PREFIX}${s}`),
      ...(recordsTrace ? [`${LIFECYCLE_TRACE_TAG_PREFIX}${traceparent}`] : []),
    ];
    if (marker.every((tag) => tags.includes(tag))) return patch;
    return { ...patch, tags: [...new Set([...tags, ...marker])] };
  }

  /**
   * `patch` (a suspend write of `run`) plus the run's {@link LIFECYCLE_TRACE_TAG_PREFIX} tag, when a
   * run trace provider is installed, some workflow subscribes to the run's ending, the provider
   * answers for the run and the run does not carry the tag yet. The first turn's suspend records the
   * run's root span this way, so a run that settles in a process that never saw its first turn still
   * links its subscribers' traces; a workflow nobody subscribes to gets no tag and no extra write.
   * Uses the last read of the fleet's announcements without waiting; with no usable read, any
   * workflow but an internal one may have subscribers, so it gets the tag.
   */
  private async withRunTrace<P extends Partial<WorkflowRun>>(
    run: Pick<WorkflowRun, 'id' | 'workflow' | 'tags' | 'namespace'>,
    patch: P,
  ): Promise<P> {
    if (!this.runTraceparent || run.workflow.startsWith('__')) return patch;
    const tags = patch.tags ?? run.tags ?? [];
    if (tags.some((t) => t.startsWith(LIFECYCLE_TRACE_TAG_PREFIX))) return patch;
    let traceparent: string | undefined;
    try {
      traceparent = this.runTraceparent(run.id);
    } catch {
      return patch;
    }
    if (!traceparent) return patch;
    const snapshot = this.cachedAnnouncedSubscriptions();
    const namespace = runNamespace(run.namespace);
    const subscribed =
      !snapshot?.ok ||
      this.lifecycleSubscribersIn(snapshot, run.workflow, 'completed', namespace).length > 0 ||
      this.lifecycleSubscribersIn(snapshot, run.workflow, 'failed', namespace).length > 0;
    if (!subscribed) return patch;
    return { ...patch, tags: [...tags, `${LIFECYCLE_TRACE_TAG_PREFIX}${traceparent}`] };
  }

  /**
   * The runs started by `runId` settling (see {@link publishLifecycle}), read from the run's own
   * tags, so it needs no subscriber registry. Empty for a run that has not settled or started
   * nobody. Pass the run itself when it is already loaded, to skip reading it again.
   */
  async triggeredRuns(source: string | WorkflowRun): Promise<string[]> {
    const run = typeof source === 'string' ? await this.store.getRun(source) : source;
    if (!run) return [];
    // Tenancy: the runs a run of another tenant started read as none.
    const filter = this.restrictiveFilter();
    return filter && !tenantVisible(run, filter) ? [] : triggeredRunsOf(run);
  }

  /** The live path of {@link publishSettled}: right after this instance settled the run. */
  private publishLifecycle(event: EngineEvent): void {
    if (event.type !== 'run.completed' && event.type !== 'run.failed') return;
    const kind = event.type === 'run.completed' ? 'completed' : 'failed';
    if (!event.workflow || !this.hasLifecycleSubscribers(event.workflow, kind, event.namespace)) {
      return;
    }
    void (async () => {
      const run = await this.store.getRun(event.runId);
      if (run) await this.publishSettled(run);
    })().catch(() => undefined);
  }

  /** How long to wait before each new try at a run's lifecycle lease another publisher holds. */
  private static readonly LIFECYCLE_LEASE_BACKOFF_MS = [50, 100, 200, 400, 800];

  /**
   * Run `fn` holding the lease on the settled run `runId` (`tryLockRun`, owner
   * `<instanceId>#lifecycle#<uuid>`, unique per call), so the live publish, the sweeps of every
   * instance and a republish update its lifecycle tags one at a time. Retried on the
   * {@link LIFECYCLE_LEASE_BACKOFF_MS} schedule while another holder has it (the settling execution
   * still holding its own, or another publisher); `busy` once those tries are spent.
   */
  private async withLifecycleLease<T>(
    runId: string,
    fn: () => Promise<T>,
  ): Promise<{ busy: true } | { busy: false; value: T }> {
    const owner = `${this.instanceId}#lifecycle#${globalThis.crypto.randomUUID()}`;
    for (let attempt = 0; ; attempt += 1) {
      const now = this.clock();
      if (await this.store.tryLockRun(runId, owner, now + this.leaseMs, now)) break;
      const wait = WorkflowEngine.LIFECYCLE_LEASE_BACKOFF_MS[attempt];
      if (wait === undefined) return { busy: true };
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    try {
      return { busy: false, value: await fn() };
    } finally {
      await this.store.releaseRunLock(runId, owner).catch(() => undefined);
    }
  }

  /**
   * Publish a settled run's lifecycle event (`run.completed:<workflow>` / `run.failed:<workflow>`)
   * to the subscribers this engine has, and settle their part of the marker: drop each one's owed
   * tag, record each subscriber it started as a `durable:triggered:<workflow>` tag and each one it
   * routed into a debounce/batch accumulator as a `durable:coalesced:<workflow>` tag, and drop
   * {@link LIFECYCLE_PENDING_TAG} once no owed tag is left. Subscribers registered only elsewhere
   * keep their owed tags for the instances that have them.
   *
   * Which subscribers: `only` when given (a republish), plus `owe`, owed to the instances that have
   * them; `heal`, the ones a heal pass found missing (see {@link healLifecycleEvents}); else the owed
   * ones. A run marked with the pending tag alone is unresolved: with a good read of the fleet's
   * announcements it is owed to every subscriber (see {@link lifecycleSubscribers}) that has not
   * started, coalesced or failed, and published as such; without one, this engine starts its own subscribers
   * that do not coalesce and the run stays unresolved.
   *
   * Runs under the run's lifecycle lease (see {@link withLifecycleLease}), reading the run again
   * inside it; `busy` when the lease could not be taken. Idempotent, since every subscriber run id is
   * deterministic and a debounce/batch accumulator counts the event once, so the live path, the
   * sweeps and a republish may all reach the same run. `run.triggered` and `run.trigger_failed` are
   * emitted by the publish whose write recorded them: a subscriber it reached whose triggered or
   * coalesced tag the run did not have, and one it failed to start whose failed tag the run did not
   * have.
   *
   * A subscriber whose `where` throws or whose start fails is reported as `run.trigger_failed`,
   * tagged {@link LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX} in the same update, and not retried; a
   * subscriber it starts loses that tag. A failure to write the marker leaves it, and the sweep
   * publishes the run again. Returns the subscribers acted on, or undefined when there was nothing
   * for this engine to do.
   */
  private async publishSettled(
    source: WorkflowRun,
    opts: LifecyclePublishOptions = {},
  ): Promise<LifecyclePublishOutcome | 'busy' | undefined> {
    if (!lifecycleKindOf(source.status)) return undefined;
    const directed =
      opts.only !== undefined || opts.heal !== undefined || (opts.owe?.length ?? 0) > 0;
    const tags = source.tags ?? [];
    const marked =
      tags.includes(LIFECYCLE_PENDING_TAG) ||
      tags.some((t) => t.startsWith(LIFECYCLE_OWED_TAG_PREFIX));
    if (!directed && !marked) return undefined;
    const leased = await this.withLifecycleLease(source.id, () =>
      this.publishSettledLocked(source.id, opts),
    );
    return leased.busy ? 'busy' : leased.value;
  }

  /** {@link publishSettled}, under the run's lifecycle lease. */
  private async publishSettledLocked(
    runId: string,
    opts: LifecyclePublishOptions,
  ): Promise<LifecyclePublishOutcome | undefined> {
    const run = await this.store.getRun(runId);
    const kind = lifecycleKindOf(run?.status);
    if (!run || !kind) return undefined;
    const name = lifecycleEventName(run.workflow, kind);
    const tags = run.tags ?? [];
    const owed = owedSubscribersOf(tags);
    const unresolved = tags.includes(LIFECYCLE_PENDING_TAG) && owed.length === 0;
    const done = new Set([
      ...triggeredSubscribersOf(tags),
      ...coalescedSubscribersOf(tags),
      ...triggerFailedSubscribersOf(tags),
    ]);
    const local = this.localSubscribersIn(name, run.namespace);
    const remote = await this.announcedRemoteSubscribers(name, run.namespace);
    const startable = new Set([...local, ...remote]);
    const owe = new Set(opts.owe ?? []);
    let targets: string[];
    let resolved = false;
    if (opts.only !== undefined) {
      const only = opts.only;
      targets = [...startable].filter((s) => only.has(s));
    } else if (opts.heal !== undefined) {
      targets = opts.heal.filter((s) => startable.has(s));
      for (const s of opts.heal) if (!startable.has(s)) owe.add(s);
    } else if (unresolved) {
      const fleet = await this.announcedSubscriptions();
      if (fleet.ok) {
        resolved = true;
        const full = this.lifecycleSubscribersIn(fleet, run.workflow, kind, run.namespace).filter(
          (s) => !done.has(s),
        );
        targets = full.filter((s) => startable.has(s));
        for (const s of full) if (!startable.has(s)) owe.add(s);
      } else {
        targets = local.filter((s) => !done.has(s) && !this.latest.get(s)?.eventBatch);
      }
    } else {
      targets = owed.filter((s) => startable.has(s));
    }
    if (targets.length === 0 && owe.size === 0 && !resolved) return undefined;
    const runIdOf = (sub: string) => lifecycleRunId(run.id, kind, sub);
    const { reached, failed } =
      targets.length > 0
        ? await this.startSubscribers(
            name,
            lifecycleEventOf(run),
            runIdOf,
            new Set(targets),
            remote,
            runIdOf,
            this.lifecycleBatchTenant(run),
            // The downstream run belongs to the settled run's customer, whoever publishes it (the
            // turn that settled it, or the background retry pass outside any request).
            inheritTenant(run),
          )
        : { reached: [], failed: [] };
    const current = (await this.store.getRun(run.id)) ?? run;
    const before = current.tags ?? [];
    const dropped = new Set([
      ...targets.map((s) => `${LIFECYCLE_OWED_TAG_PREFIX}${s}`),
      ...reached.map((r) => `${LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX}${r.workflow}`),
    ]);
    const deliveredTag = (r: { workflow: string; runId?: string }) =>
      r.runId !== undefined
        ? `${LIFECYCLE_TRIGGERED_TAG_PREFIX}${r.workflow}`
        : `${LIFECYCLE_COALESCED_TAG_PREFIX}${r.workflow}`;
    const added = [
      ...reached.map(deliveredTag),
      ...failed.map((f) => `${LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX}${f.workflow}`),
      ...[...owe].map((s) => `${LIFECYCLE_OWED_TAG_PREFIX}${s}`),
    ];
    const kept = before.filter((t) => !dropped.has(t));
    const keepPending =
      [...kept, ...added].some((t) => t.startsWith(LIFECYCLE_OWED_TAG_PREFIX)) ||
      (unresolved && !resolved);
    const marker = keepPending
      ? kept.includes(LIFECYCLE_PENDING_TAG)
        ? kept
        : [...kept, LIFECYCLE_PENDING_TAG]
      : kept.filter((t) => t !== LIFECYCLE_PENDING_TAG);
    const tagsAfter = [...new Set([...marker, ...added])];
    if (tagsAfter.length !== before.length || tagsAfter.some((t) => !before.includes(t))) {
      await this.store.updateRun(run.id, { tags: tagsAfter });
    }
    const had = new Set(before);
    for (const r of reached) {
      if (had.has(deliveredTag(r))) continue;
      const { workflow, runId: triggeredRunId } = r;
      this.emit({
        type: 'run.triggered',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        name: workflow,
        triggeredRunId,
      });
    }
    for (const { workflow, error } of failed) {
      if (had.has(`${LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX}${workflow}`)) continue;
      this.reportTriggerFailed(
        run,
        workflow,
        error instanceof Error ? error.message : String(error),
      );
    }
    return { reached, failed };
  }

  private reportTriggerFailed(run: WorkflowRun, subscriber: string, message: string): void {
    this.emit({
      type: 'run.trigger_failed',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
      name: subscriber,
      error: { message },
    });
  }

  /**
   * Drop the owed tags of `run`'s subscribers that no live worker announces and this engine does
   * not have, once the run settled more than {@link LIFECYCLE_ORPHAN_MS} ago, reporting each as
   * `run.trigger_failed` and tagging it {@link LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX} in the same
   * update, under the run's lifecycle lease. Skipped when the fleet's announcements could not be
   * read, since a failed read would make every remote subscriber look orphaned.
   */
  private async dropOrphanedSubscribers(run: WorkflowRun, nowMs: number): Promise<boolean> {
    if (nowMs - run.updatedAt.getTime() < LIFECYCLE_ORPHAN_MS) return false;
    const kind = lifecycleKindOf(run.status);
    if (!kind || owedSubscribersOf(run.tags).length === 0) return false;
    const fleet = await this.announcedSubscriptions();
    if (!fleet.ok) return false;
    const leased = await this.withLifecycleLease(run.id, async () => {
      const current = await this.store.getRun(run.id);
      const owed = owedSubscribersOf(current?.tags);
      if (!current || owed.length === 0) return false;
      const event = lifecycleEventName(run.workflow, kind);
      const live = new Set([
        ...this.localSubscribersIn(event, run.namespace),
        ...announcedIn(fleet, event, run.namespace),
      ]);
      const orphans = owed.filter((s) => !live.has(s));
      if (orphans.length === 0) return false;
      const dropped = new Set(orphans.map((s) => `${LIFECYCLE_OWED_TAG_PREFIX}${s}`));
      const kept = (current.tags ?? []).filter((t) => !dropped.has(t));
      const owedLeft = kept.some((t) => t.startsWith(LIFECYCLE_OWED_TAG_PREFIX));
      await this.store.updateRun(run.id, {
        tags: [
          ...new Set([
            ...kept.filter((t) => owedLeft || t !== LIFECYCLE_PENDING_TAG),
            ...orphans.map((s) => `${LIFECYCLE_TRIGGER_FAILED_TAG_PREFIX}${s}`),
          ]),
        ],
      });
      for (const subscriber of orphans) {
        this.reportTriggerFailed(
          current,
          subscriber,
          `subscriber ${subscriber} is not registered on any live worker`,
        );
      }
      return true;
    });
    return !leased.busy && leased.value;
  }

  /** How long a settled run's marker is left to the live publish before the sweep takes it over. */
  private static readonly LIFECYCLE_SWEEP_GRACE_MS = 30_000;

  /**
   * How many marked runs (and `ctx.waitForRun` waiters) one sweep examines at most, looking for
   * `limit` it can act on. Runs owed only to subscribers other instances have are skipped without a
   * store read, so they cannot fill the window and keep this instance from the ones it can publish.
   */
  private static readonly LIFECYCLE_SWEEP_SCAN_MAX = 1000;

  /** How many recently settled runs of one workflow a heal pass reads at most. */
  private static readonly LIFECYCLE_HEAL_SCAN_CAP = 100;

  /**
   * Publish the lifecycle event of every settled run still marked {@link LIFECYCLE_PENDING_TAG}:
   * one whose process died, or whose marker write failed, between settling it and publishing, one
   * owed to a subscriber the settling process does not have, or one whose owed set is unresolved.
   * Each instance publishes to the subscribers it has, and drops owed subscribers nobody has anymore
   * (see {@link dropOrphanedSubscribers}). Then heals the recently settled runs that missed a newly
   * announced subscriber (see {@link healLifecycleEvents}). Also delivers the `ctx.waitForRun` waits
   * whose run already settled (see {@link sweepRunWaits}). Called by the timer poller; a run settled
   * in the last {@link LIFECYCLE_SWEEP_GRACE_MS} is left to the live publish. Returns how many runs
   * it published to a subscriber.
   *
   * Reads the marked runs a page of `limit` at a time, skipping the ones it cannot act on, until it
   * has acted on `limit` runs (published, or dropped orphans) or examined
   * {@link LIFECYCLE_SWEEP_SCAN_MAX}. Pages advance by offset over a set the sweep itself shrinks,
   * so a run that moves into an earlier page is reached on the next tick, which starts over. A run
   * whose lifecycle lease another publisher holds is left for the next tick.
   *
   * `options.owed: false` does only the cheap part: the registry heartbeat (itself throttled) and the
   * run waits. The listing of marked runs filters on a tag (an unindexed `LIKE` on most stores, a
   * partial index on Postgres) and the heal reads recent runs per source workflow, so a poller runs
   * that part less often than its tick (see the NestJS timer poller) and passes `owed: false` in
   * between. It returns 0 then.
   */
  async sweepLifecycleEvents(
    nowMs: number = this.clock(),
    limit = 100,
    options: { owed?: boolean } = {},
  ): Promise<number> {
    await this.heartbeatLifecycleRegistry().catch((error) => {
      console.error(
        '[nestjs-durable] lifecycle registry heartbeat failed; retrying next tick:',
        error,
      );
    });
    await this.sweepRunWaits(limit).catch((error) => {
      console.error('[nestjs-durable] run-wait sweep failed; retrying next tick:', error);
    });
    if (options.owed === false) return 0;
    await this.announcedSubscriptions();
    const pageSize = Math.max(1, limit);
    const scanMax = Math.max(pageSize, WorkflowEngine.LIFECYCLE_SWEEP_SCAN_MAX);
    let published = 0;
    let acted = 0;
    let examined = 0;
    while (acted < limit && examined < scanMax) {
      const requested = Math.min(pageSize, scanMax - examined);
      const page = await this.store.listRuns({
        tag: LIFECYCLE_PENDING_TAG,
        statuses: ['completed', 'failed', 'cancelled', 'dead'],
        ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
        limit: requested,
        offset: examined,
      });
      for (const run of page) {
        if (acted >= limit) break;
        examined += 1;
        if (nowMs - run.updatedAt.getTime() < WorkflowEngine.LIFECYCLE_SWEEP_GRACE_MS) continue;
        try {
          const outcome = await this.publishSettled(run);
          if (outcome === 'busy') continue;
          if (outcome && outcome.reached.length + outcome.failed.length > 0) published += 1;
          const dropped = await this.dropOrphanedSubscribers(run, nowMs);
          if (outcome || dropped) acted += 1;
        } catch (error) {
          console.error(
            `[nestjs-durable] lifecycle sweep: run ${run.id} failed; retrying next tick:`,
            error,
          );
        }
      }
      if (page.length < requested) break;
    }
    try {
      published += await this.healLifecycleEvents(nowMs);
    } catch (error) {
      console.error('[nestjs-durable] lifecycle heal failed; retrying next tick:', error);
    }
    return published;
  }

  /**
   * The (run, subscriber) pairs this engine already healed, until when it remembers them; see
   * {@link healLifecycleEvents}.
   */
  private readonly healedLifecycle = new Map<string, number>();

  /**
   * Heal the runs settled in the last {@link LIFECYCLE_HEAL_WINDOW_MS} that missed a subscriber: one
   * the fleet announced only after the settling process last read the announcements, so it is in
   * none of the run's owed, triggered, coalesced or failed tags. Only subscriptions this engine first saw within
   * that window are checked (see {@link subscriptionFirstSeen}), since one the fleet already
   * announced when the run settled was in its owed set. Needs a good read of the fleet's
   * announcements.
   *
   * One `listRuns` per source workflow (`updatedAfter` the window, at most
   * {@link LIFECYCLE_HEAL_SCAN_CAP} runs), skipping unresolved runs (the sweep resolves those) and
   * the ones in their {@link LIFECYCLE_SWEEP_GRACE_MS}. Each missed subscriber is published like an
   * owed one (see {@link publishSettled}): started here when this engine can, owed to the instances
   * that have it otherwise. A subscriber whose `where` declines the event leaves no tag, so each
   * engine heals a pair once. Returns how many runs it published to a subscriber.
   */
  private async healLifecycleEvents(nowMs: number): Promise<number> {
    const fleet = await this.announcedSubscriptions();
    if (!fleet.ok) return 0;
    for (const [key, until] of this.healedLifecycle) {
      if (until <= nowMs) this.healedLifecycle.delete(key);
    }
    const windowStart = nowMs - LIFECYCLE_HEAL_WINDOW_MS;
    const sources = new Map<string, Set<LifecycleKind>>();
    for (const [key, firstSeen] of this.subscriptionFirstSeen) {
      if (firstSeen < windowStart) continue;
      const source = parseLifecycleEvent(key.slice(0, key.indexOf('\u0000')));
      if (!source || source.workflow.startsWith('__')) continue;
      const kinds = sources.get(source.workflow) ?? new Set<LifecycleKind>();
      kinds.add(source.kind);
      sources.set(source.workflow, kinds);
    }
    let published = 0;
    for (const [workflow, kinds] of sources) {
      const statuses: RunStatus[] = [];
      if (kinds.has('completed')) statuses.push('completed');
      if (kinds.has('failed')) statuses.push('failed', 'cancelled', 'dead');
      const runs = await this.store.listRuns({
        workflow,
        statuses,
        updatedAfter: windowStart,
        ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
        limit: WorkflowEngine.LIFECYCLE_HEAL_SCAN_CAP,
      });
      for (const run of runs) {
        const kind = lifecycleKindOf(run.status);
        if (!kind) continue;
        if (nowMs - run.updatedAt.getTime() < WorkflowEngine.LIFECYCLE_SWEEP_GRACE_MS) continue;
        const tags = run.tags ?? [];
        const owed = owedSubscribersOf(tags);
        if (tags.includes(LIFECYCLE_PENDING_TAG) && owed.length === 0) continue;
        const event = lifecycleEventName(workflow, kind);
        const known = new Set([
          ...owed,
          ...triggeredSubscribersOf(tags),
          ...coalescedSubscribersOf(tags),
          ...triggerFailedSubscribersOf(tags),
        ]);
        const missing = this.lifecycleSubscribersIn(fleet, workflow, kind, run.namespace).filter(
          (s) => {
            if (known.has(s) || this.healedLifecycle.has(`${run.id}\u0000${s}`)) return false;
            const firstSeen = this.subscriptionFirstSeen.get(`${event}\u0000${s}`);
            return firstSeen !== undefined && firstSeen >= windowStart;
          },
        );
        if (missing.length === 0) continue;
        try {
          const outcome = await this.publishSettled(run, { heal: missing });
          if (outcome === 'busy') continue;
          for (const s of missing) {
            this.healedLifecycle.set(
              `${run.id}\u0000${s}`,
              run.updatedAt.getTime() + LIFECYCLE_HEAL_WINDOW_MS,
            );
          }
          if (outcome && outcome.reached.length + outcome.failed.length > 0) published += 1;
        } catch (error) {
          console.error(
            `[nestjs-durable] lifecycle heal: run ${run.id} failed; retrying next tick:`,
            error,
          );
        }
      }
    }
    return published;
  }

  /**
   * Publish the lifecycle events of settled runs again, to subscribers that missed them: one
   * registered after the runs settled, or one whose run was deleted. Unlike the sweep it needs no
   * marker. Each subscriber's run id is deterministic, so one already started is not started again.
   *
   * Subscribers registered on this engine are started here. A subscriber only live workers announce
   * is owed the event again (the run is re-marked), so the sweep on an instance that has it starts
   * it. Only subscribers of the run's lifecycle event in its namespace are published to; a
   * `subscriber` that is not one is reported in `failed`. Reads at most `limit` (a positive integer,
   * default 1000) settled runs of a workflow, a page at a time.
   */
  async republishLifecycle(target: RepublishLifecycleTarget): Promise<RepublishLifecycleResult> {
    const result: RepublishLifecycleResult = { runs: 0, started: 0, failed: [] };
    if ('runId' in target) {
      const run = await this.store.getRun(target.runId);
      if (!run) throw new FatalError(`run ${target.runId} not found`);
      if (!lifecycleKindOf(run.status)) {
        throw new FatalError(`run ${target.runId} has not settled (${run.status})`);
      }
      await this.republishRun(run, target.subscriber, result);
      return result;
    }
    const statuses: RunStatus[] =
      target.kind === 'completed'
        ? ['completed']
        : target.kind === 'failed'
          ? ['failed', 'cancelled', 'dead']
          : ['completed', 'failed', 'cancelled', 'dead'];
    if (
      target.namespace !== undefined &&
      this.namespace !== undefined &&
      target.namespace !== this.namespace
    ) {
      throw new FatalError(
        `namespace ${target.namespace} is not this engine's namespace (${this.namespace})`,
      );
    }
    const limit = target.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new FatalError(`limit must be a positive integer, got ${String(target.limit)}`);
    }
    const namespace = target.namespace ?? this.namespace;
    const pageSize = Math.min(limit, 200);
    let read = 0;
    while (read < limit) {
      const want = Math.min(pageSize, limit - read);
      const page = await this.store.listRuns({
        workflow: target.workflow,
        statuses,
        ...(namespace !== undefined ? { namespace } : {}),
        limit: want,
        offset: read,
      });
      for (const run of page) {
        const settledAt = run.updatedAt.getTime();
        if (target.since && settledAt < target.since.getTime()) continue;
        if (target.until && settledAt > target.until.getTime()) continue;
        await this.republishRun(run, target.subscriber, result);
      }
      read += page.length;
      if (page.length < want) break;
    }
    return result;
  }

  /** {@link republishLifecycle} for one settled run: start what is missing, report what failed. */
  private async republishRun(
    run: WorkflowRun,
    subscriber: string | undefined,
    result: RepublishLifecycleResult,
  ): Promise<void> {
    const kind = lifecycleKindOf(run.status);
    if (!kind) return;
    const subscribers = (
      await this.lifecycleSubscribers(run.workflow, kind, runNamespace(run.namespace))
    ).filter((s) => subscriber === undefined || s === subscriber);
    if (subscriber !== undefined && subscribers.length === 0) {
      result.runs += 1;
      result.failed.push({
        runId: run.id,
        subscriber,
        error: `subscriber ${subscriber} does not subscribe to ${lifecycleEventName(run.workflow, kind)}`,
      });
      return;
    }
    if (subscribers.length === 0) return;
    result.runs += 1;
    const event = lifecycleEventName(run.workflow, kind);
    const local = new Set([
      ...this.localSubscribersIn(event, run.namespace),
      ...(await this.announcedRemoteSubscribers(event, run.namespace)),
    ]);
    const triggerFailed = triggerFailedSubscribersOf(run.tags);
    const coalesced = coalescedSubscribersOf(run.tags);
    const missing: string[] = [];
    for (const s of subscribers) {
      // A debounced/batched subscriber starts no run of its own id, so its coalesced tag is what
      // records the delivery, on whichever instance routed it.
      if (coalesced.includes(s) && !triggerFailed.includes(s)) continue;
      if (local.has(s) && this.latest.get(s)?.eventBatch !== undefined) {
        missing.push(s);
        continue;
      }
      if (!(await this.store.getRun(lifecycleRunId(run.id, kind, s)))) missing.push(s);
    }
    const toStart = new Set(missing.filter((s) => local.has(s)));
    const toOwe = missing.filter((s) => !local.has(s));
    if (toStart.size === 0 && toOwe.length === 0) return;
    const outcome = await this.publishSettled(run, { only: toStart, owe: toOwe });
    if (outcome === 'busy') {
      result.failed.push({
        runId: run.id,
        subscriber: '*',
        error: `run ${run.id} is being published elsewhere; try again`,
      });
      return;
    }
    result.started += outcome?.reached.length ?? 0;
    for (const { workflow, error } of outcome?.failed ?? []) {
      result.failed.push({
        runId: run.id,
        subscriber: workflow,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Resume the runs waiting on `targetRunId` with `ctx.waitForRun`, once it has settled. Each waiter
   * is taken before it is delivered to, so the settle path, the sweep and the waiting run's own
   * check never resume it twice. Returns how many it resumed.
   */
  private async deliverRunWaits(targetRunId: string): Promise<number> {
    const waiters = (await this.store.listSignalWaiters(runWaitPrefix(targetRunId))).filter(
      (w) => runWaitTargetOf(w) === targetRunId,
    );
    if (waiters.length === 0) return 0;
    const target = await settledRunOf(this.store, targetRunId);
    if (target.state !== 'settled') return 0;
    const payload = lifecycleEventOf(target.run);
    let delivered = 0;
    for (const w of waiters) {
      const waiter = await this.store.takeSignalWaiter(w.token);
      if (!waiter) continue;
      await this.deliverSignal(waiter, payload);
      delivered += 1;
    }
    return delivered;
  }

  /**
   * Deliver the `ctx.waitForRun` waits whose run has settled but which were never resumed: a crash
   * between settling and delivering, or a run that settled by handing off to a continue-as-new
   * chain that has since ended. Checks the waited-on runs in waiter order, skipping the ones that
   * have not settled, until it has resumed waiters of `limit` runs or checked
   * {@link LIFECYCLE_SWEEP_SCAN_MAX}, so long waits on runs still in flight cannot keep it from a
   * wait owed a delivery. Which of them finished is one read per batch, so a poll that finds nothing
   * to deliver costs two statements, not two per waited-on run. Returns how many waiters it resumed.
   */
  async sweepRunWaits(limit = 100): Promise<number> {
    const waiters = await this.store.listSignalWaiters(RUN_WAIT_TOKEN_PREFIX);
    const targets = new Set<string>();
    for (const w of waiters) {
      const target = runWaitTargetOf(w);
      if (target !== undefined) targets.add(target);
    }
    const scanMax = Math.max(limit, WorkflowEngine.LIFECYCLE_SWEEP_SCAN_MAX);
    let delivered = 0;
    let acted = 0;
    const examined = [...targets].slice(0, scanMax);
    for (let at = 0; at < examined.length && acted < limit; at += RUN_WAIT_BATCH) {
      for (const target of await this.finishedAmong(examined.slice(at, at + RUN_WAIT_BATCH))) {
        if (acted >= limit) break;
        const resumed = await this.deliverRunWaits(target);
        if (resumed > 0) {
          delivered += resumed;
          acted += 1;
        }
      }
    }
    return delivered;
  }

  /** The runs among `runIds` that are finished, in the order given. */
  private async finishedAmong(runIds: string[]): Promise<string[]> {
    if (this.store.listFinishedRunIds) {
      const finished = new Set(await this.store.listFinishedRunIds(runIds));
      return runIds.filter((id) => finished.has(id));
    }
    const { runs, unread, error } = await readRunsByIds(this.store, runIds);
    if (unread.length === runIds.length && error !== undefined) throw error;
    return runIds.filter((id) => {
      const run = runs.get(id);
      return run !== undefined && TERMINAL_RUN_STATUSES.includes(run.status);
    });
  }

  /** Events waiting for the control-plane publish in flight, in emit order (see {@link broadcastEvents}). */
  private readonly eventsToBroadcast: EngineEvent[] = [];
  private broadcastingEvents = false;

  /**
   * Publish the queued events in the order they were emitted. A run's own events go out one per
   * message, as every instance expects them. Step events (a wide fan emits two per step) that queued
   * up while a publish was in flight go out together in one `events` message, so a fan of 40,000
   * steps costs the control plane a few hundred messages to every instance instead of 80,000.
   */
  private async broadcastEvents(): Promise<void> {
    this.broadcastingEvents = true;
    try {
      while (this.eventsToBroadcast.length > 0 && this.controlPlane) {
        const first = this.eventsToBroadcast[0] as EngineEvent;
        let msg: ControlMessage;
        if (isStepEvent(first)) {
          let n = 1;
          while (
            n < STEP_EVENTS_PER_BROADCAST &&
            n < this.eventsToBroadcast.length &&
            isStepEvent(this.eventsToBroadcast[n] as EngineEvent)
          ) {
            n += 1;
          }
          const events = this.eventsToBroadcast.splice(0, n);
          msg =
            events.length === 1
              ? { kind: 'event', event: first, from: this.instanceId }
              : { kind: 'events', events, from: this.instanceId };
        } else {
          this.eventsToBroadcast.shift();
          msg = { kind: 'event', event: first, from: this.instanceId };
        }
        await this.controlPlane.publishControl(msg).catch(() => {
          // control-plane delivery is best-effort observability; never break execution
        });
      }
    } finally {
      this.broadcastingEvents = false;
    }
  }

  /** Deliver an event to local subscribers only (no re-broadcast) — used for both locally-produced
   *  events and ones received from the control plane, so an event shows up once on every instance. */
  private deliver(event: EngineEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // a misbehaving subscriber must never break workflow execution
      }
    }
  }

  async start<C extends WorkflowClass>(
    workflow: C,
    input: WorkflowInputOf<C>,
    runId: string,
    opts?: StartOptions,
  ): Promise<RunResult>;
  async start<TInput>(
    workflow: string,
    input: TInput,
    runId: string,
    opts?: StartOptions,
  ): Promise<RunResult>;
  start(
    workflow: WorkflowRef,
    input: unknown,
    runId: string,
    opts?: StartOptions,
  ): Promise<RunResult> {
    // Not `async`: an extra await hop here would shift when the dispatched body first runs.
    return this.startWith(workflow, input, runId, opts, false);
  }

  /**
   * {@link start}'s body. `parkUnroutable` is the tenant start path ({@link startForTenant}): a
   * workflow that nothing here can route yet (no registration, no live worker group serving it at
   * the asked version) is created `blocked` with code {@link NO_LIVE_WORKER} instead of throwing, so
   * a start whose caller has already returned is never lost.
   */
  private async startWith(
    workflow: WorkflowRef,
    input: unknown,
    runId: string,
    opts: StartOptions | undefined,
    parkUnroutable: boolean,
    /** The singleton a tenant starter evaluated (see {@link StartRunMessage.singleton}). Applied only
     *  to a workflow this engine serves by convention: a registration of its own wins. */
    wireSingleton?: StartRunSingleton,
  ): Promise<RunResult> {
    const name = workflowName(workflow);
    // PINNED (`opts.version`) resolves the by-name@version registry and stops there: no `latest`, and
    // none of the synthesized fallbacks below, because none of them can prove the version exists (see
    // {@link StartOptions.version}). Unpinned — every caller that has ever existed — takes `latest`
    // and the fallback chain, byte-for-byte as before.
    const pinned = opts?.version;
    const startOnly =
      pinned === undefined
        ? this.startOnlyLatest.get(name)
        : this.startOnly.get(versionKey(name, pinned));
    let registered =
      pinned === undefined
        ? (this.latest.get(name) ?? startOnly)
        : (this.workflows.get(versionKey(name, pinned)) ?? startOnly);
    if (!registered && pinned === undefined) {
      // An unregistered run inherits remote routing from its spawning ancestor (see
      // {@link findInheritedRegistration}): the child of a remote workflow can be started without a
      // redundant `registerRemote` for its name. The child run doesn't exist yet, but its parent
      // already wrote the `child:<runId>` waiter BEFORE calling start (the remote `startChild` command
      // and `ctx.child`/`ctx.all` all put the waiter first), so the ancestor is discoverable now.
      const ancestor = await this.findRemoteAncestor(runId);
      if (ancestor) registered = this.synthesizeRemoteChild(name, ancestor.version, ancestor);
    }
    if (!registered) {
      // Convention routing: if the transport reports a live group of the same name, synthesize a
      // remote registration on the fly.
      //
      // The `'1'` below is a FALLBACK, not the answer. It used to be the answer: this synthetic run
      // was stamped `'1'` and the resolver echoed it straight back as `registered.version`, so the
      // run row recorded a version nothing had observed — and a pin compared against it could only
      // ever pass on `'1'` and fail on everything else, whatever the worker really was. So the
      // resolver is asked to consult the fleet (`askFleetForVersion`) and this value survives only
      // when the fleet declares nothing, in which case the run is tagged {@link VERSION_UNDECLARED_TAG}
      // so a later check can tell an assumed version from a stated one.
      const conventionRun: WorkflowRun = {
        id: runId,
        workflow: name,
        workflowVersion: '1',
        status: 'pending',
        // Stamp the namespace the REAL run will carry (below) so convention routing resolves the same
        // tenant-suffixed group the run will dispatch to — an operator starting a tenant's run via the
        // `onStartRun` wire (opts.namespace = tenant) must find the live `<workflow>@<tenant>` group,
        // not the bare group. Without this the start-run entry path can't reach a suffixed-only worker.
        namespace: poolNamespace(opts?.namespace) ?? this.namespace,
        input,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const convention = await this.resolveRemoteByConvention(conventionRun, {
        askFleetForVersion: true,
        ...(wireSingleton !== undefined ? { singleton: wireSingleton } : {}),
      });
      // A PINNED start takes the convention route only when the live fleet itself declares the
      // pinned version: then the version is not invented, it is what the worker states. Anything
      // else (the fleet declares another version, or nothing) is no evidence, and the pin refuses.
      registered =
        pinned === undefined ||
        (convention?.versionDeclared === true && convention.version === pinned)
          ? convention
          : undefined;
    }
    if (!registered && parkUnroutable) {
      return this.parkStartForWorker(name, input, runId, opts, wireSingleton);
    }
    if (!registered) {
      throw new Error(
        pinned === undefined
          ? `workflow ${name} is not registered`
          : `workflow ${versionKey(name, pinned)} is not registered — a pinned start never falls back to the newest version (registered: ${this.registeredVersions(name)})`,
      );
    }
    // Validate the input up front — a bad payload is rejected before any run is created. With
    // `parseInput` the input is parsed ONCE here: a parse failure rejects the start like a failed
    // `validateInput`, `validateInput` checks the parsed value, and the keys below read it too.
    const check = registered;
    const parseAndValidate = async (): Promise<unknown> => {
      const parsed = check.parseInput ? await check.parseInput(input) : input;
      await check.validateInput?.(parsed);
      return parsed;
    };
    let keyInput: unknown;
    if (parkUnroutable && (registered.validateInput || registered.parseInput)) {
      // A tenant start: a rejected input is an answer to store, not a failure to redeliver.
      try {
        keyInput = await parseAndValidate();
      } catch (err) {
        throw new TenantStartInvalid(err);
      }
    } else {
      keyInput = await parseAndValidate();
    }
    // Idempotent by run id: a redelivered trigger (at-least-once queues) or a scheduler re-tick for
    // the same id is a no-op, returning the existing run's state instead of starting a duplicate.
    const prior = await this.store.getRun(runId);
    if (prior) return this.existingStartResult(prior);
    // Start-time concurrency quota (per-start override, else the workflow's): reject BEFORE creating
    // anything when the key's in-flight runs already reach the limit. See {@link ConcurrencyQuota}.
    // The keys read `keyInput`: the input as the body will see it (a schema's parsed value).
    const quota = await resolveConcurrency(opts?.concurrency, registered.concurrency, keyInput);
    if (quota) await assertConcurrency(this.store, name, quota);
    const now = new Date();
    // A singleton workflow stamps a `singleton:<key>` tag so the admission gate (in execute) can find
    // the other in-flight runs sharing the key via a tag+status query. A convention-resolved remote
    // whose version nobody declared stamps `version:undeclared` on the same principle: the fact has
    // to travel WITH the run, because whoever checks a pin later reads the run row and nothing else.
    const stampedTags = [
      ...(callerTags(opts?.tags) ?? []),
      ...(registered.singleton ? [this.singletons.tag(registered.singleton, keyInput)] : []),
      ...(quota ? [concurrencyTag(quota.key)] : []),
      ...(registered.versionDeclared === false ? [VERSION_UNDECLARED_TAG] : []),
    ];
    // Admission is owned by the store, never supplied or inherited by a fresh run.
    const tags = mergeTags(callerTags(registered.tags), stampedTags)?.filter(
      (tag) => !SINGLETON_RESERVED_TAGS.includes(tag),
    );
    // Singleton back-pressure: reject a start that would grow the same-key backlog past
    // `limit + maxQueueDepth` (no-op when no maxQueueDepth is configured).
    if (registered.singleton) {
      await this.singletons.assertCapacity(name, registered.singleton, keyInput);
    }
    // Delayed start: park the run on its durable wake timer instead of dispatching it now (see
    // StartOptions.startAt). Compared against the ENGINE clock, the one the timer poller uses.
    const startAtMs = opts?.startAt instanceof Date ? opts.startAt.getTime() : opts?.startAt;
    const delayed =
      startAtMs !== undefined && Number.isFinite(startAtMs) && startAtMs > this.clock();
    const run: WorkflowRun = {
      id: runId,
      workflow: name,
      workflowVersion: registered.version,
      status: delayed ? 'suspended' : 'pending',
      ...(delayed ? { wakeAt: startAtMs } : {}),
      namespace: poolNamespace(opts?.namespace) ?? this.namespace,
      // DERIVED from the registration, exactly like `namespace` is derived from this engine — there is
      // deliberately no `opts.origin`, so a caller cannot label its run as another package's work.
      // `undefined` when the registration carried none (remote/convention/synthesized child, or a
      // registrar that could not resolve the declaring package): unknown, not "the app".
      origin: registered.origin,
      input,
      tags,
      searchAttributes: opts?.searchAttributes,
      priority: opts?.priority,
      ...this.startTenant(opts),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.store.createRun(run);
    } catch (err) {
      // A racing start of the same id inserted it between the check above and this insert (two
      // turns of one parent starting the same `ctx.all` child, say). The winner dispatched it;
      // converge on its run instead of reporting a start that did not fail.
      const winner = await this.store.getRun(runId).catch(() => null);
      if (!winner) throw err;
      return this.existingStartResult(winner);
    }
    // A delayed run waits for its timer: the timer poller starts it, so nothing is dispatched now.
    if (delayed) {
      this.emit({ type: 'run.suspended', runId, workflow: name, namespace: run.namespace });
      return { runId, status: 'suspended' };
    }
    // The run is durably enqueued; a dispatcher (in-process by default) executes it — `start` does
    // NOT run the body inline. Await the terminal/suspended state with `waitForRun(runId)` if needed.
    // A start-only run is never handed to this instance's own executor: it has no body here, so the
    // run waits for a registered instance (the nudge below, or its pending poll).
    const runsLocally = this.customDispatcher === undefined && !this.dispatchesOverTransport;
    if (!(runsLocally && registered === startOnly)) {
      await this.dispatchRun(runId, run.priority, pendingStateKey(run.updatedAt));
    }
    // Nudge worker instances to pick it up now instead of on their next poll (no-op without a control
    // plane; self-receipt is filtered, so it only helps OTHER pods — e.g. an API pod's enqueue). A run
    // queued on the transport needs no nudge: the instance that takes it off the queue runs it, and
    // announcing it too would have every instance read every run of a wide fan.
    if (this.controlPlane && !this.queuesRunsOverTransport) {
      void this.controlPlane
        .publishControl({ kind: 'enqueued', runId, from: this.instanceId })
        .catch(() => undefined);
    }
    return { runId, status: 'pending' };
  }

  /**
   * Create the run of a tenant start that nothing can route yet, parked `blocked` with code
   * {@link NO_LIVE_WORKER} (see {@link startWith}). Idempotent by run id like {@link start}, counts
   * against a concurrency quota like it, and keeps the start's options on the row: its version (the
   * pin, else the `'1'` placeholder tagged {@link VERSION_UNDECLARED_TAG} that the first live worker's
   * declared version replaces), priority, tags, search attributes and customer tenant. A delayed
   * start is checked first at its `startAt`.
   */
  private async parkStartForWorker(
    name: string,
    input: unknown,
    runId: string,
    opts: StartOptions | undefined,
    wireSingleton?: StartRunSingleton,
  ): Promise<RunResult> {
    const prior = await this.store.getRun(runId);
    if (prior) return this.existingStartResult(prior);
    const quota = await resolveConcurrency(opts?.concurrency, undefined, input);
    if (quota) await assertConcurrency(this.store, name, quota);
    // The starter's singleton key travels on the waiting run, so the gate admits it once it starts.
    const singleton = conventionSingleton({}, undefined, wireSingleton);
    if (singleton) await this.singletons.assertCapacity(name, singleton, input);
    const namespace = poolNamespace(opts?.namespace) ?? this.namespace;
    const group = tenantGroup(sanitizeQueueToken(name), namespace);
    const pinned = opts?.version;
    const startAtMs = opts?.startAt instanceof Date ? opts.startAt.getTime() : opts?.startAt;
    const firstCheck = this.clock() + this.blockedPollMs;
    const wakeAt =
      startAtMs !== undefined && Number.isFinite(startAtMs) && startAtMs > firstCheck
        ? startAtMs
        : firstCheck;
    const error: StepError = {
      message: `no live worker serves ${group}${pinned !== undefined ? ` at version ${pinned}` : ''} yet; the run starts when one does`,
      code: NO_LIVE_WORKER,
      retryable: true,
    };
    const now = new Date();
    const tags = mergeTags(undefined, [
      ...(callerTags(opts?.tags) ?? []),
      ...(singleton ? [this.singletons.tag(singleton, input)] : []),
      ...(quota ? [concurrencyTag(quota.key)] : []),
      ...(pinned === undefined ? [VERSION_UNDECLARED_TAG] : []),
    ])?.filter((tag) => !SINGLETON_RESERVED_TAGS.includes(tag));
    const run: WorkflowRun = {
      id: runId,
      workflow: name,
      workflowVersion: pinned ?? '1',
      status: 'blocked',
      error,
      wakeAt,
      namespace,
      input,
      tags,
      searchAttributes: opts?.searchAttributes,
      priority: opts?.priority,
      ...this.startTenant(opts),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.store.createRun(run);
    } catch (err) {
      const winner = await this.store.getRun(runId).catch(() => null);
      if (!winner) throw err;
      return this.existingStartResult(winner);
    }
    this.emit({ type: 'run.blocked', runId, workflow: name, namespace, error });
    return { runId, status: 'blocked', error };
  }

  /**
   * The control plane's half of a tenant start ({@link StartRunMessage}): start the run with every
   * option the message carries, under the tenant's namespace. The tenant caller has already returned
   * `pending`, so nothing here may lose the start:
   *  - a workflow no live worker serves yet is parked `blocked` ({@link NO_LIVE_WORKER}) and started
   *    by the blocked-recovery poll once one is live;
   *  - a start the quota or singleton back-pressure rejects, or whose input a registration here
   *    rejects, is recorded as a `failed` run carrying the reason, so the caller's run id resolves
   *    to an answer instead of nothing (and a deterministic failure is never redelivered);
   *  - a message with no `workflow` is logged and dropped: there is nothing to start;
   *  - any other error (a store blip) is rethrown for the transport to redeliver the message, and a
   *    redelivery is a no-op once the run exists (idempotent by run id).
   */
  async startForTenant(
    message: StartRunMessage,
    namespace: string,
    tenant: Pick<StartOptions, 'tenantId' | 'tenantKind'>,
  ): Promise<RunResult> {
    const runId = message.runId ?? globalThis.crypto.randomUUID();
    if (typeof message.workflow !== 'string' || message.workflow === '') {
      console.error(`[nestjs-durable] dropped a malformed start-run ${runId}: no workflow name`);
      return { runId, status: 'failed', error: { message: 'malformed start-run: no workflow' } };
    }
    const opts: StartOptions = {
      namespace,
      tags: message.tags,
      searchAttributes: message.searchAttributes,
      ...tenant,
      // Each start option only when the message carries it: a message from an older tenant has none
      // of them, and starts exactly as it did before.
      ...(typeof message.version === 'string' ? { version: message.version } : {}),
      ...(typeof message.priority === 'number' ? { priority: message.priority } : {}),
      ...(typeof message.startAt === 'number' ? { startAt: message.startAt } : {}),
      ...(message.concurrency !== undefined ? { concurrency: message.concurrency } : {}),
    };
    // The singleton key is scoped to the tenant's namespace (`<ns>/<key>`): two tenants serving a
    // workflow of the same name with the same key never share a slot.
    const singleton =
      message.singleton !== undefined && typeof message.singleton?.key === 'string'
        ? { ...message.singleton, key: tenantScopedKey(namespace, message.singleton.key) }
        : undefined;
    try {
      return await this.startWith(message.workflow, message.input, runId, opts, true, singleton);
    } catch (err) {
      if (
        !(
          err instanceof ConcurrencyLimitError ||
          err instanceof SingletonQueueFullError ||
          err instanceof TenantStartInvalid
        )
      ) {
        throw err;
      }
      return this.recordRejectedStart(message.workflow, message.input, runId, opts, err);
    }
  }

  /**
   * The control plane's half of a tenant's `signalWithStart` (a `signalWithStart` run request):
   * start `start` like {@link startForTenant} unless its run exists, then signal `signal.token`.
   * Authorization is the caller's (the run-request responder): the run must belong to `namespace`,
   * and so must a run already waiting on the token. Delivered at once to a waiting run; with none
   * waiting yet it is buffered only when the token contains the run id (a run-scoped token), so a
   * tenant can never plant a payload for a wait another namespace opens later. `signalled: false`
   * when it was neither delivered nor buffered.
   */
  async signalWithStartForTenant(
    start: StartRunMessage & { runId: string },
    namespace: string,
    tenant: Pick<StartOptions, 'tenantId' | 'tenantKind'>,
    signal: { token: string; payload?: unknown },
  ): Promise<{ runId: string; signalled: boolean }> {
    const started = await this.startForTenant(start, namespace, tenant);
    // A start refused (quota, singleton queue, invalid input) or a run already settled will never
    // wait on the token: buffering for it would only leave an orphan row behind.
    if (TERMINAL_RUN_STATUSES.includes(started.status)) {
      return { runId: start.runId, signalled: false };
    }
    const waiter = (await this.store.listSignalWaiters(signal.token)).find(
      (w) => w.token === signal.token,
    );
    if (waiter) {
      const run = await this.store.getRun(waiter.runId);
      if (!run || runNamespace(run.namespace) !== runNamespace(namespace)) {
        return { runId: start.runId, signalled: false };
      }
    } else if (!signal.token.includes(start.runId)) {
      return { runId: start.runId, signalled: false };
    }
    await this.signalUnchecked(signal.token, signal.payload);
    return { runId: start.runId, signalled: true };
  }

  /**
   * The control plane's half of a tenant's `publishEvent` (a `publishEvent` run request): resume the
   * runs of `namespace` waiting on event `name` whose match the payload satisfies. Starting the
   * tenant's own subscribers is the tenant's (it holds their `where` and `input`); nothing is
   * buffered, since a buffered event could reach another namespace's later wait. Returns how many
   * runs it resumed.
   */
  async publishEventForTenant(name: string, payload: unknown, namespace: string): Promise<number> {
    let touched = 0;
    for (const w of await this.store.listSignalWaiters(eventPrefix(name))) {
      if (!eventMatches(payload, eventMatchOf(w.token))) continue;
      const run = await this.store.getRun(w.runId);
      if (!run || runNamespace(run.namespace) !== runNamespace(namespace)) continue;
      await this.signalUnchecked(w.token, payload);
      touched += 1;
    }
    return touched;
  }

  /** A tenant start {@link startForTenant} could not admit, kept as a `failed` run with the reason. */
  private async recordRejectedStart(
    name: string,
    input: unknown,
    runId: string,
    opts: StartOptions,
    err: ConcurrencyLimitError | SingletonQueueFullError | TenantStartInvalid,
  ): Promise<RunResult> {
    const prior = await this.store.getRun(runId);
    if (prior) return this.existingStartResult(prior);
    const error: StepError = {
      message: err.message,
      code:
        err instanceof ConcurrencyLimitError
          ? 'concurrency_limit'
          : err instanceof SingletonQueueFullError
            ? 'singleton_queue_full'
            : 'invalid_input',
      retryable: false,
    };
    const now = new Date();
    const run: WorkflowRun = {
      id: runId,
      workflow: name,
      workflowVersion: opts.version ?? '1',
      status: 'failed',
      error,
      namespace: poolNamespace(opts.namespace) ?? this.namespace,
      input,
      // The same derived tags an admitted or parked start carries, so quota-key queries find it.
      tags: mergeTags(callerTags(opts.tags), [
        ...(opts.concurrency ? [concurrencyTag(opts.concurrency.key)] : []),
        ...(opts.version === undefined ? [VERSION_UNDECLARED_TAG] : []),
      ])?.filter((tag) => !SINGLETON_RESERVED_TAGS.includes(tag)),
      searchAttributes: opts.searchAttributes,
      priority: opts.priority,
      ...this.startTenant(opts),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.store.createRun(run);
    } catch (createErr) {
      const winner = await this.store.getRun(runId).catch(() => null);
      if (!winner) throw createErr;
      return this.existingStartResult(winner);
    }
    console.warn(`[nestjs-durable] tenant start ${runId} of "${name}" rejected: ${err.message}`);
    // Not a lifecycle event: on a standalone app this start throws and nothing ran, so no
    // `run.failed:<workflow>` subscriber starts for it. Observers and run waiters still hear of it.
    this.emit(
      { type: 'run.failed', runId, workflow: name, namespace: run.namespace, error },
      { lifecycle: false },
    );
    void this.deliverRunWaits(runId).catch(() => undefined);
    return { runId, status: 'failed', error };
  }

  /**
   * The tenant columns a new run gets: an explicit `opts.tenantId` (`null` = none) wins, else the
   * context tenant when tenancy is on, else none (no keys at all, so a run row is unchanged when
   * tenancy is off).
   */
  private startTenant(opts?: StartOptions): Pick<WorkflowRun, 'tenantId' | 'tenantKind'> {
    const tenant: RunTenant | undefined =
      opts?.tenantId !== undefined
        ? opts.tenantId === null
          ? undefined
          : { id: opts.tenantId, kind: opts.tenantKind }
        : this.tenancy?.current();
    if (!tenant) return {};
    return tenant.kind !== undefined
      ? { tenantId: tenant.id, tenantKind: tenant.kind }
      : { tenantId: tenant.id };
  }

  /**
   * The context tenant a run started NOW would be stamped with (tenancy on), else undefined. For code
   * that records a start to replay it later outside the request, e.g. a transactional outbox.
   */
  contextTenant(): RunTenant | undefined {
    return this.tenancy?.current();
  }

  /**
   * The tenant whose debounce/batch accumulator a named event published now goes into: the
   * publisher's tenant, or `null` (the shared accumulator, no tenant) for a tenantless, `system` or
   * `all` publisher. Undefined when tenancy is off (the accumulator starts as it always did).
   */
  private publishBatchTenant(): RunTenant | null | undefined {
    if (!this.tenancy) return undefined;
    const filter = this.tenantFilter();
    if (filter.mode !== 'tenant') return null;
    const current = this.tenancy.current();
    return current?.id === filter.tenantId ? current : { id: filter.tenantId };
  }

  /**
   * The tenant whose debounce/batch accumulator `run`'s lifecycle event goes into: the run's own
   * (its publisher), or `null` for a run with no tenant. Undefined when tenancy is off.
   */
  private lifecycleBatchTenant(
    run: Pick<WorkflowRun, 'tenantId' | 'tenantKind'>,
  ): RunTenant | null | undefined {
    if (!this.tenancy) return undefined;
    return rowTenant(run) ?? null;
  }

  /** The matching filter for an app-facing call made now: `system` (sees all) when tenancy is off. */
  private tenantFilter(): TenantFilter {
    return this.tenancy?.filter() ?? { mode: 'system' };
  }

  /**
   * The run `runId` if the caller may see it under the tenancy matching rule, else null — an
   * invisible run reads exactly like a missing one (not found, never forbidden).
   */
  private visibleRun(runId: string): Promise<WorkflowRun | null> {
    let filter: TenantFilter | undefined;
    try {
      filter = this.restrictiveFilter();
    } catch (err) {
      // A host that requires a tenant throws here: surface it as a rejection, like any read.
      return Promise.reject(err);
    }
    // Unfiltered: the bare store read, with no extra hop (call timing is unchanged with tenancy off).
    if (!filter) return this.store.getRun(runId);
    return this.store.getRun(runId).then((run) => (run && tenantVisible(run, filter) ? run : null));
  }

  /**
   * What `start` returns for an id that already has a run. A run the caller may not see (tenancy)
   * returns its id and status only: never its output or error.
   */
  private existingStartResult(run: WorkflowRun): RunResult {
    const filter = this.restrictiveFilter();
    if (filter && !tenantVisible(run, filter)) return { runId: run.id, status: run.status };
    return { runId: run.id, status: run.status, output: run.output, error: run.error };
  }

  /** The caller's filter when it can hide rows (`tenant` / `tenantless`), else undefined. */
  private restrictiveFilter(): TenantFilter | undefined {
    const filter = this.tenantFilter();
    return filter.mode === 'system' || filter.mode === 'all' ? undefined : filter;
  }

  /**
   * True when the caller may NOT act on `runId` (it is missing or invisible to it). Callers guard
   * with `this.restrictiveFilter() && (await this.hidden(runId))`, so nothing is awaited when the
   * caller sees everything.
   */
  private async hidden(runId: string): Promise<boolean> {
    return (await this.visibleRun(runId)) === null;
  }

  /**
   * Narrow `query` to the runs the caller may see (the tenancy matching rule). Use it before an
   * app-facing `store.listRuns`; a no-op when tenancy is off or the caller is `system`/`all`.
   */
  scopeRunQuery<Q extends RunQuery>(query: Q): Q {
    return scopeTenantQuery(query, this.tenantFilter());
  }

  /**
   * Run `fn` with `run`'s tenant restored as the context tenant (so a step body, a downstream lib and
   * every dispatched task's context carrier see it), whatever path drove the turn: a request, a
   * timer, a signal, recovery or a worker. A run with no tenant, or tenancy off, runs `fn` as is.
   */
  private inRunTenant<T>(run: Pick<WorkflowRun, 'tenantId' | 'tenantKind'>, fn: () => T): T {
    const tenancy = this.tenancy;
    if (!tenancy) return fn();
    const tenant = rowTenant(run);
    const turn = tenant ? () => tenancy.run(tenant, fn) : fn;
    // A turn is durable's own work: a tenant-required host does not reject a run with no tenant.
    return tenancy.system ? tenancy.system(turn) : turn();
  }

  /**
   * Read a run's current persisted state (or null if unknown). With tenancy on, a run of another
   * tenant reads as null (see {@link WorkflowEngineDeps.tenancy}).
   */
  getRun(runId: string): Promise<WorkflowRun | null> {
    return this.visibleRun(runId);
  }

  /**
   * The runs matching `query`, narrowed to the ones the caller may see (with tenancy on, another
   * tenant's runs are left out, like {@link getRun}). Pair it with `workflow` / `statuses` to bound
   * the scan on a large store. `overlap: 'skip'` schedules use it to find their in-flight runs.
   */
  listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    return this.store.listRuns(this.scopeRunQuery(query));
  }

  /** A run's full checkpoint timeline, ordered by seq (what the testing kit's `captureHistory`
   *  reads, next to {@link getRun}). Empty for a run the caller may not see. */
  async listCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return [];
    return this.store.listCheckpoints(runId);
  }

  /**
   * Re-execute a run's body (replaying its checkpoints). This is the EXPLICIT entry point: besides
   * driving a live run, it re-drives a `failed` run — the manual retry (prefer {@link requeue}, which
   * also resets the failure state so replay re-attempts the failed parts). Completed / cancelled /
   * dead runs are never re-executed. The engine's own implicit wake-ups (signals, step results,
   * timers, redelivered dispatches) go through {@link resumeImplicit}, which treats `failed` as
   * terminal too.
   */
  resume(runId: string): Promise<RunResult> {
    // Tenancy: a run the caller may not see reads as missing, exactly as a missing run does.
    if (this.restrictiveFilter()) {
      return this.hidden(runId).then((hidden) => {
        if (hidden) throw new Error(`run ${runId} not found`);
        this.noteWakeReason(runId, undefined);
        return this.resumeRun(runId, true);
      });
    }
    this.noteWakeReason(runId, undefined);
    return this.resumeRun(runId, true);
  }

  /** Record why `runId` is being woken: a step fan's barrier opening, or (`undefined`) anything else. */
  private noteWakeReason(runId: string, fan: { first: number; seq: number } | undefined): void {
    const reason = this.wakeReasons.get(runId) ?? { generic: false, fans: new Map() };
    if (fan) reason.fans.set(fan.first, Math.max(reason.fans.get(fan.first) ?? fan.seq, fan.seq));
    else reason.generic = true;
    this.wakeReasons.set(runId, reason);
  }

  /**
   * {@link resume} for every IMPLICIT wake-up — a delivered signal/child completion, a late step
   * result, a due timer, a redelivered dispatch, a queue-slot wake. A `failed` run is terminal to
   * these: only an explicit retry ({@link requeue} / {@link resume}) may re-drive it. Otherwise a
   * stale waiter or a late result left behind by a failed run silently re-executes its body.
   */
  private resumeImplicit(
    runId: string,
    fan?: { first: number; seq: number } | 'coalesced',
  ): Promise<RunResult> {
    if (fan !== 'coalesced') this.noteWakeReason(runId, fan);
    // One implicit turn per run per instance. `execute` admits this instance into a lease it already
    // holds, so wakes that land together (the last children of a fan settling at once, a result and
    // a timer) would otherwise each run a whole turn of the same run side by side: hundreds of
    // replays of a 40,000-member fan, each holding every checkpoint. Every wake that arrives while a
    // turn is executing here shares ONE more turn after it, which reads the state the wakes wrote.
    // A wake from inside that turn's own body is not made to wait for it, or the turn would wait on
    // itself.
    const turn = this.wakeTurns.get(runId);
    if (turn) {
      turn.again ??= deferred<RunResult>();
      if (currentWorkflowCtx()?.runId === runId) {
        return Promise.resolve({ runId, status: 'running' });
      }
      return turn.again.promise;
    }
    const mine: WakeTurn = {};
    this.wakeTurns.set(runId, mine);
    const finish = () => {
      if (this.wakeTurns.get(runId) === mine) this.wakeTurns.delete(runId);
      const again = mine.again;
      if (!again) return;
      if (this.draining) {
        again.resolve({ runId, status: 'running' });
        return;
      }
      const next = this.resumeImplicit(runId, 'coalesced');
      next.then(again.resolve, again.reject);
      this.inBackground(next);
    };
    const result = this.resumeRun(runId, false);
    void result.then(finish, finish);
    return result;
  }

  /** Keep `work` in {@link background} until it settles; its failure is swallowed. */
  private inBackground(work: Promise<unknown>): void {
    const tracked = work.catch(() => undefined);
    this.background.add(tracked);
    void tracked.then(() => this.background.delete(tracked));
  }

  /**
   * One execution of a run at a time in this process. A resume that lands while the run executes
   * here neither joins that execution (the double-run) nor no-ops against its held lease (a lost
   * wake: its checkpoint may postdate the running turn's snapshot): it is QUEUED, and re-drives the
   * run once the running execution has settled and released its lease, re-reading the run then
   * (terminal: echoed, never re-executed). Resumes landing while one is already queued coalesce
   * into it: it has not started yet, so it will observe every write they made. Their callers get
   * the queued execution's result, i.e. the run's state after their own wake was applied.
   *
   * Across processes, exclusion stays the lease's job: {@link execute} still `tryLockRun`s when it
   * does not hold the lease.
   */
  private resumeRun(runId: string, allowFailed: boolean): Promise<RunResult> {
    const gate = this.runGates.get(runId);
    if (!gate) {
      const tail = this.resumeRunNow(runId, allowFailed);
      const fresh: RunGate = { tail };
      this.runGates.set(runId, fresh);
      this.closeGateAfter(runId, fresh, tail);
      return tail;
    }
    let queued = gate.queued;
    if (queued) {
      queued.allowFailed ||= allowFailed;
    } else {
      const entry: { allowFailed: boolean; result?: Promise<RunResult> } = { allowFailed };
      const result = gate.tail
        .catch(() => undefined)
        .then(() => {
          // Now running: a resume landing from here on queues behind THIS execution.
          if (gate.queued === entry) gate.queued = undefined;
          return this.resumeRunNow(runId, entry.allowFailed);
        });
      entry.result = result;
      queued = entry as { allowFailed: boolean; result: Promise<RunResult> };
      gate.queued = queued;
      gate.tail = result;
      this.closeGateAfter(runId, gate, result);
      // Tracked for `drain()`: between the running execution settling (leaving `inflight`) and this
      // one re-entering it, nothing else would hold the queued re-drive. Its rejection is the
      // caller's to handle; the tracked copy must not surface as an unhandled rejection.
      void this.track(result).catch(() => undefined);
    }
    // A resume issued from INSIDE this run's own execution (its ambient ctx is this run) can only be
    // satisfied once that execution ends: awaiting it there would deadlock. Answer now, but it must
    // still be QUEUED above, not dropped: the execution it came from may already be past the point
    // that would observe its wake. The live case is a signal delivered while the run parks on it
    // (the waiter is written, the turn is about to settle `suspended`): only the queued re-drive
    // consumes that signal. Dropping it parks the run forever (see same-process-exclusion.spec.ts,
    // "a signal delivered while the run is still parking"). When there was nothing to wake on, the
    // cost is one re-read that echoes the settled state.
    if (currentWorkflowCtx()?.runId === runId) return this.echoCurrentStatus(runId);
    return queued.result;
  }

  /** Drop `gate` once `tail` settles, unless another execution queued behind it meanwhile. */
  private closeGateAfter(runId: string, gate: RunGate, tail: Promise<RunResult>): void {
    const close = () => {
      if (this.runGates.get(runId) === gate && gate.tail === tail) this.runGates.delete(runId);
    };
    void tail.then(close, close);
  }

  /**
   * Release a run's lease AFTER its outcome is decided (persisted, or about to be returned). Best
   * effort, and that matters most on the failure path: the thing that failed the run is frequently
   * the very store this release talks to (a step that violated a DB constraint leaves Postgres
   * refusing every further statement on that connection), so the release throws too. A throwing
   * release in a `finally` REPLACES the run's real outcome with a lease write nobody asked about,
   * skips the post-turn re-drives after it, and, for a turn driven as a background resume, surfaces
   * as an unhandled rejection instead of a failed run.
   *
   * Letting it go is safe: the lease expires on its own and `recoverIncomplete` re-drives whatever
   * is still held. A lost release costs one lease window of latency; a masked error costs the
   * diagnosis.
   */
  private async releaseLeaseBestEffort(runId: string): Promise<void> {
    // A fenced execution no longer owns the lease: releasing it would free the NEW owner's lease
    // (the release is not owner-scoped on every store), letting a third instance in.
    if (this.isFenced(runId)) return;
    // Released on purpose: a renewal racing this release must not read it as a takeover.
    this.handOffLease(runId);
    try {
      await this.store.releaseRunLock(runId);
    } catch (err) {
      console.warn(
        `[nestjs-durable] releasing the lease of run ${runId} failed (it expires on its own and recovery re-drives): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * The run's persisted state as a {@link RunResult}, without executing anything: the answer to a
   * resume issued from inside the run's own execution, and to a settle whose compare-and-set lost
   * (the path that won already emitted and notified). A run that is gone reads as `cancelled`, the
   * safest terminal reading, never a fabricated success.
   */
  private async echoCurrentStatus(runId: string): Promise<RunResult> {
    const run = await this.store.getRun(runId);
    return {
      runId,
      status: run?.status ?? 'cancelled',
      output: run?.output,
      error: run?.error,
    };
  }

  /**
   * The engine's stand-in for {@link StateStore.updateRunIf} on a store without it, called with the
   * store as `this`: read-then-write, which narrows the race to the gap between the read and the
   * write (the pre-CAS behavior, now applied to every settle) but cannot close it.
   */
  private async updateRunIfFallback(
    this: StateStore,
    runId: string,
    expected: RunStatus[],
    patch: Partial<WorkflowRun>,
  ): Promise<boolean> {
    const current = await this.getRun(runId);
    if (!current || !expected.includes(current.status)) return false;
    await this.updateRun(runId, patch);
    return true;
  }

  private async resumeRunNow(runId: string, allowFailed: boolean): Promise<RunResult> {
    // Take the lease and read the run in one round trip when the store can: `execute` then finds
    // the lease held for this turn. Not while an execution of the run is in flight here (it holds
    // the lease; `execute` proves re-entry itself), and a failed take reads the run as before.
    // A run just claimed for this turn (runPending) is held and was read by the claim.
    const claimed = this.claimedRuns.get(runId);
    if (claimed) {
      this.claimedRuns.delete(runId);
      return this.resumeLoadedRun(claimed, allowFailed);
    }
    // Held already: by an execution of the run here, or by the caller that took the lease for this
    // very turn (runPending's per-run take); taking it again would fail and cost a statement.
    const held = this.executionLeases.has(runId) || this.lockedForTurn.has(runId);
    const lockAndGet = held ? undefined : this.store.tryLockRunAndGet;
    const withEvents = held ? undefined : this.store.tryLockRunAndGetWithEvents;
    let locked = false;
    let run: WorkflowRun | null = null;
    if (withEvents) {
      // The wakes kept for the run, read with the lease: the turn serves them (see noteServedWakes).
      const nowMs = this.clock();
      const leased = await withEvents.call(
        this.store,
        runId,
        this.instanceId,
        nowMs + this.leaseMs,
        nowMs,
        wakeRequestToken(runId),
        WAKE_REQUEST_SCAN,
      );
      if (leased) {
        run = leased.run;
        this.wakesAtLease.set(runId, leased.eventIds);
      }
      locked = run !== null;
    } else if (lockAndGet) {
      const nowMs = this.clock();
      run = await lockAndGet.call(this.store, runId, this.instanceId, nowMs + this.leaseMs, nowMs);
      locked = run !== null;
    }
    run ??= await this.store.getRun(runId);
    if (!run) throw new Error(`run ${runId} not found`);
    if (!locked) return this.resumeLoadedRun(run, allowFailed);
    this.lockedForTurn.add(runId);
    try {
      return await this.resumeLoadedRun(run, allowFailed);
    } finally {
      // Still marked: the turn never started (a finished run, another namespace, a registration
      // that failed), so the lease taken above goes back.
      if (this.lockedForTurn.delete(runId)) {
        this.wakesAtLease.delete(runId);
        await this.releaseLeaseBestEffort(runId);
      }
    }
  }

  private async resumeLoadedRun(run: WorkflowRun, allowFailed: boolean): Promise<RunResult> {
    const runId = run.id;
    // A definitively-finished run must not be re-executed (e.g. a worker result landing after the
    // run was cancelled, or a duplicate resume) — that would replay the body and clobber the
    // terminal state. `failed` is terminal too unless this is an explicit retry (see `resume`).
    if (
      run.status === 'cancelled' ||
      run.status === 'completed' ||
      run.status === 'dead' ||
      (run.status === 'failed' && !allowFailed)
    ) {
      return { runId, status: run.status, output: run.output, error: run.error };
    }
    // Namespace guard: release the lock and bail when this run belongs to a different worker pool.
    // Piggybacked on the existing store.getRun above — no extra async step on the happy path.
    // An undefined namespace (a store adapter that doesn't persist the field yet) is treated as
    // "belongs to everyone" for back-compat: don't skip it. Likewise, this ENGINE having an
    // undefined namespace means it's an operator control plane — it belongs to every namespace too,
    // so the guard never applies to it.
    if (
      this.namespace !== undefined &&
      run.namespace !== undefined &&
      poolNamespace(run.namespace) !== this.namespace
    ) {
      await this.store.releaseRunLock(runId);
      throw new NamespaceMismatch();
    }
    // Pin to the version the run STARTED on — replay is positional, so running a changed
    // workflow body against old checkpoints would corrupt the run. The direct lookup is synchronous
    // (`??` short-circuits): a registered run never awaits here, so its resume timing is unchanged —
    // only an UNREGISTERED run pays the inheritance walk (see {@link findInheritedRegistration}).
    // A failed run being explicitly retried must compete for a slot again. This also handles
    // terminal records retained from before the store cleared admission markers on settlement.
    if (
      run.status === 'failed' &&
      (run.tags?.includes(SINGLETON_ADMITTED_TAG) || run.tags?.includes(SINGLETON_TRACKED_TAG))
    ) {
      run.tags = withoutSingletonMarkers(run.tags);
      await this.store.updateRun(run.id, { tags: run.tags });
    }
    const registered =
      this.workflows.get(versionKey(run.workflow, run.workflowVersion)) ??
      (await this.findInheritedRegistration(run)) ??
      (await this.resolveRemoteByConvention(run));
    if (!registered) throw new WorkflowNotRegistered(run.workflow, run.workflowVersion);
    return this.track(this.execute(run, registered.fn));
  }

  /**
   * The registration for an UNREGISTERED run, INHERITED from its nearest REMOTE ancestor — or
   * `undefined` if it has none (the skew-protection error case in {@link resume}). Callers check the
   * flat registry FIRST (so an explicit `registerRemote(name, …)` ALWAYS wins, and a registered run
   * never reaches here); this resolves only the new case: a child spawned by a remote workflow (e.g. a
   * Python `gather_children` / `start_child` fan-out) of a name the host never `registerRemote`-ed. It
   * is driven as a remote run on the ancestor's group + the SAME executor instance, so the host needs
   * no redundant registration per child name.
   *
   * RECOMPUTED per resume rather than memoized into `this.workflows`: a synthesized child is not a real
   * registration and must not leak into `latest`, `knownGroups`, or `sweepTimeouts` (which iterate the
   * registry); recomputing also stays correct if the ancestor's remote registration is re-pointed at a
   * new executor across a deploy. Only unregistered runs pay it, so registered workflows pay nothing.
   */
  private async findInheritedRegistration(
    run: WorkflowRun,
  ): Promise<RegisteredWorkflow | undefined> {
    const ancestor = await this.findRemoteAncestor(run.id);
    if (!ancestor) return undefined;
    return this.synthesizeRemoteChild(run.workflow, run.workflowVersion, ancestor);
  }

  /**
   * A throwaway {@link RegisteredWorkflow} that routes `name@version` as a remote run on the ancestor's
   * group via the ancestor's SAME executor instance. The executor is group-scoped (it dispatches a
   * {@link WorkflowTask} carrying `run.workflow`, and the worker picks the body by name), so reusing it
   * is correct AND required — a second executor on the same group would race the worker for results.
   * Only `remote` is inherited; the child gets none of the ancestor's singleton/timeout/validator, so
   * its identity stays its own.
   */
  private synthesizeRemoteChild(
    name: string,
    version: string,
    ancestor: RegisteredWorkflow,
  ): RegisteredWorkflow {
    // `ancestor` always carries `remote` (findRemoteAncestor / start only pass a remote registration);
    // the guard narrows the optional type without an unsafe cast and documents the invariant.
    const remote = ancestor.remote;
    if (!remote) throw new Error(`workflow ${ancestor.name} is not a remote workflow`);
    return {
      name,
      version,
      fn: () => {
        throw new Error(`workflow ${name} is remote — it has no in-process body`);
      },
      remote,
    };
  }

  /**
   * Attempt to route an unregistered workflow to the live worker group of the same name: if the
   * transport reports a live heartbeat for group `run.workflow`, synthesize a throwaway
   * {@link RegisteredWorkflow} that dispatches to that group over the primary transport. Returns
   * `undefined` when the group is not live. Always attempted — there is no opt-in flag; an explicit
   * `register`/`registerRemote` still takes precedence (this only runs when nothing is registered).
   *
   * Recomputed per call (never memoized into `this.workflows`) so it stays correct if group
   * liveness changes between calls, exactly as {@link synthesizeRemoteChild} does.
   */
  private async resolveRemoteByConvention(
    run: WorkflowRun,
    opts: { askFleetForVersion?: boolean; singleton?: StartRunSingleton } = {},
  ): Promise<RegisteredWorkflow | undefined> {
    // Workers register/heartbeat their liveGroups under the SANITIZED token (`sanitizeQueueToken`),
    // so the membership check must sanitize too — else a `:`-named workflow's live worker is under
    // `orders-fulfill` while this computes `orders:fulfill` and never matches.
    const group = tenantGroup(sanitizeQueueToken(run.workflow), run.namespace);
    // Resolve the TRANSPORT the group is live on, not just membership in the merged list: in a
    // mixed pool (a tenant-scoped control plane pairing its namespaced transport with a bare-prefix
    // one for operator-convention tenant workers), each transport scans a different keyspace —
    // dispatching on `primary` while the worker heartbeats on another transport would park the turn
    // on a queue nobody consumes.
    const liveTransport = await this.pool.transportWithLiveGroup(group);
    if (!liveTransport) return undefined;
    // Feed the workflow NAME + namespace-as-partition through, rather than the pre-combined
    // `group` string above — the executor computes the identical token itself (name+partition is
    // the new routing primitive; `group` here still exists only for the liveGroups membership check).
    const executor = new RemoteWorkflowExecutor(liveTransport, run.workflow, run.namespace);
    // The version a START records must come from the fleet, never from the caller. `resume` is the
    // opposite case and passes nothing: replay is positional, so a resumed run is pinned to the
    // version it BEGAN on and asking the fleet again could re-point a live run mid-flight.
    const declared = opts.askFleetForVersion
      ? await this.declaredVersion(liveTransport, group, run.workflow)
      : undefined;
    const version = declared ?? run.workflowVersion;
    // The `@Workflow` options the serving app announces (item 9): applied only here, to a workflow
    // nothing on this engine registers, so a control-plane registration always wins over them.
    const announced = await this.announcedRegistration(group, run.workflow, version);
    const singleton = conventionSingleton(run, announced, opts.singleton);
    if (typeof singleton?.limit === 'number') {
      this.conventionSingletonLimits.set(
        `${runNamespace(run.namespace)}\u0000${run.workflow}`,
        singleton.limit,
      );
    }
    const tags = announced?.options?.tags;
    return {
      name: run.workflow,
      version,
      fn: () => {
        throw new Error(`remote workflow ${run.workflow} has no local body`);
      },
      hasBody: false,
      remote: { group, executor },
      ...(Array.isArray(tags) && tags.length > 0 ? { tags } : {}),
      ...(singleton ? { singleton } : {}),
      ...(opts.askFleetForVersion ? { versionDeclared: declared !== undefined } : {}),
    };
  }

  /**
   * The registration the live workers of `group` announce for `workflow` (at `version`, when one of
   * them states it): where they disagree (a rolling deploy), the one from the worker that started
   * last, as for announced schedules. `undefined` when none announces it, `null` when the read
   * failed (what the workers state is then unknown, not "nothing"). Reads
   * through the descriptor cache ({@link workerDescriptorCacheMs}), so a turn costs no extra round
   * trip in steady state.
   */
  private async announcedRegistration(
    group: string,
    workflow: string,
    version: string | undefined,
  ): Promise<WorkflowRegistration | null | undefined> {
    let descriptors: WorkerDescriptor[];
    try {
      descriptors = await this.liveWorkerDescriptors(group);
    } catch {
      return null;
    }
    let best: { at: number; reg: WorkflowRegistration } | undefined;
    for (const descriptor of descriptors) {
      for (const reg of descriptor.registrations ?? []) {
        if (reg?.name !== workflow) continue;
        if (version !== undefined && reg.version !== undefined && reg.version !== version) continue;
        const at = Number(descriptor.startedAt) || 0;
        if (!best || at > best.at) best = { at, reg };
      }
    }
    return best?.reg;
  }

  /**
   * The version the LIVE fleet declares for `workflow` on `group`, or `undefined` when it declares
   * none — which is a fact about the fleet, not a failure to read it.
   *
   * The read is the descriptor advertisement, scoped to the one group being resolved: the workers on
   * that queue, their `registrations`, the entry whose `name` matches. That is where a version can
   * come from at all — a heartbeat has no room for one, so a worker on an SDK too old to publish a
   * descriptor declares nothing and the caller is told so rather than handed a default.
   *
   * `undefined` when the announcers DISAGREE, and deliberately: two live workers claiming different
   * versions of one name is a deployment in the middle of something, and picking either would stamp
   * a run with a version half the fleet does not serve. Undeclared is the honest reading of a
   * contradiction, and it is the reading that refuses to let a pin pass on a coin flip.
   */
  private async declaredVersion(
    transport: Transport,
    group: string,
    workflow: string,
  ): Promise<string | undefined> {
    if (!transport.readWorkerDescriptors) return undefined;
    let descriptors: WorkerDescriptor[];
    try {
      descriptors = await transport.readWorkerDescriptors(group);
    } catch {
      // A live read can fail every way a network call can. Undeclared, not thrown: this decides how a
      // version is LABELLED, and a Redis blip must not stop a run from starting.
      return undefined;
    }
    const versions = new Set<string>();
    for (const announced of aggregateAnnouncements(descriptors)) {
      if (announced.name === workflow && announced.version !== undefined) {
        versions.add(announced.version);
      }
    }
    const only = [...versions];
    return only.length === 1 ? only[0] : undefined;
  }

  /**
   * Walk the parent chain of `childRunId` to the nearest ancestor registered as REMOTE, returning its
   * registration (or `undefined` if there is none). The parent of an awaited child is found via its
   * live `child:<childId>` signal waiter — present for as long as the parent is suspended awaiting the
   * child, i.e. throughout the child's executable lifetime (start, every resume, crash recovery, cancel
   * cascade), which is exactly when we resolve. A registered-but-LOCAL parent stops the walk (an
   * unregistered child of a TS workflow is a genuine misconfiguration → skew error); only an
   * unregistered parent keeps walking, so a child of an inherited child still reaches the remote root.
   * `visited` guards against a pathological cyclic id graph.
   */
  private async findRemoteAncestor(
    childRunId: string,
    visited = new Set<string>(),
  ): Promise<RegisteredWorkflow | undefined> {
    if (visited.has(childRunId)) return undefined;
    visited.add(childRunId);
    const parentRunId = await this.findParentRunId(childRunId);
    if (!parentRunId) return undefined;
    const parent = await this.store.getRun(parentRunId);
    if (!parent) return undefined;
    const parentReg = this.workflows.get(versionKey(parent.workflow, parent.workflowVersion));
    if (parentReg?.remote) return parentReg;
    if (parentReg) return undefined;
    return this.findRemoteAncestor(parent.id, visited);
  }

  /**
   * The run that spawned `childRunId`, via its live `child:<childRunId>` signal waiter — every awaited
   * child (`ctx.child`, `ctx.all`, a remote `start_child`) suspends its parent on exactly this waiter,
   * and the waiter is written BEFORE the child is started. Only reached for an UNREGISTERED child, so
   * registered runs never pay the scan; returns `undefined` once the parent has settled the child (the
   * waiter is consumed), but by then the child is terminal and no longer resolved.
   */
  private async findParentRunId(childRunId: string): Promise<string | undefined> {
    const token = `child:${childRunId}`;
    // The token is the waiter's key: a prefix read of the token itself, filtered to the exact match.
    const waiters = await this.store.listSignalWaiters(token);
    return waiters.find((waiter) => waiter.token === token)?.runId;
  }

  /** Track an in-flight execution so {@link drain} can wait for it. */
  private track(p: Promise<RunResult>): Promise<RunResult> {
    this.inflight.add(p);
    const done = () => {
      this.inflight.delete(p);
    };
    void p.then(done, done);
    return p;
  }

  /**
   * Stop picking up new work without waiting: recovery, timer, schedule and timeout sweeps (and
   * their per-run lock loops) start nothing once this is called, and {@link runOne} returns null. A
   * poller calls it on its own shutdown so an in-flight sweep stops locking runs before it is awaited.
   *
   * `spentMs` is wait time ALREADY spent on this shutdown (the poller awaiting its in-flight sweep).
   * It is deducted from the budget of a later {@link drain}, so that wait plus the drain stay within
   * one `shutdownTimeoutMs`. Only time actually spent waiting is charged: time that merely passes
   * between this call and `drain()` (other hooks, the HTTP server closing) never is. Calls add up.
   */
  beginDrain(spentMs = 0): void {
    this.draining = true;
    // Parked bodies are only an optimization: the runs replay wherever they resume next.
    this.sticky.clear();
    this.pool.stopReplies();
    // Stop taking runs off the transport's queue, so they wait there for another instance; the
    // ones in flight settle, and drain() waits for them.
    if (this.runConsumerStops.length > 0) {
      this.runBatcher.flush();
      void this.stopRunConsumers();
    }
    // Non-finite values (NaN, Infinity) and negatives are ignored: one bad report must not turn
    // every later drain into a 1 ms wait.
    if (Number.isFinite(spentMs) && spentMs > 0) {
      this.drainSpentMs += spentMs;
      for (const rearm of this.drainRearms) rearm();
    }
  }
  /** True once {@link beginDrain} (or {@link drain}) has been called. */
  isDraining(): boolean {
    return this.draining;
  }

  /**
   * Graceful shutdown: stop picking up new runs (recovery/timer become no-ops) and wait for
   * in-flight executions to settle, up to `timeoutMs`. Call from your app's shutdown hook so a
   * deploy hands off cleanly instead of leaving runs to the lease timeout.
   *
   * `timeoutMs` is the total budget for waiting on in-flight runs; any wait already reported through
   * {@link beginDrain} (`spentMs`) is deducted, so a shutdown that already waited on the timer poll
   * for part of it waits only for the remainder. With nothing reported, the full `timeoutMs` applies.
   */
  async drain(timeoutMs = 10_000): Promise<void> {
    this.beginDrain();
    this.localWork.clear();
    for (const timer of this.leaseRetries.values()) clearTimeout(timer);
    this.leaseRetries.clear();
    const consumers = this.runConsumersStopping;
    if (
      this.inflight.size === 0 &&
      this.background.size === 0 &&
      !consumers &&
      this.runBatcher.idle
    ) {
      return;
    }
    const queued = this.runBatcher.settle();
    // The deadline is `start + timeoutMs - spent`, re-read whenever `beginDrain(spentMs)` reports more
    // wait, so a drain that starts while the poller is still waiting is shortened once it reports.
    const start = Date.now();
    let rearm = (): void => {};
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = new Promise<void>((resolve) => {
      rearm = () => {
        clearTimeout(timeout);
        const remaining = Math.max(0, start + timeoutMs - this.drainSpentMs - Date.now());
        timeout = setTimeout(resolve, remaining);
        (timeout as { unref?: () => void }).unref?.();
      };
      rearm();
    });
    this.drainRearms.add(rearm);
    let settled = false;
    try {
      await Promise.race([
        Promise.allSettled([...this.inflight, ...this.background, queued, consumers]).then(() => {
          settled = true;
        }),
        timer,
      ]);
    } finally {
      this.drainRearms.delete(rearm);
      clearTimeout(timeout);
    }
    if (!settled) await this.releaseInflightLeases();
  }

  /**
   * The drain budget ran out with executions still in flight: release their recovery leases so
   * another instance re-drives those runs on its next recovery pass, instead of waiting out
   * `leaseMs` after this process exits. Each still-running turn is FENCED first, so whatever it
   * computes after this point is never written over the new owner's work (see settleRun). Its
   * completed steps are checkpointed, so the new owner replays them; a step still executing here
   * may run again there, exactly as after a crash. The release is owner-scoped where the store
   * supports it (only a lease this instance still holds is cleared). Best effort: never throws.
   */
  private async releaseInflightLeases(): Promise<void> {
    const released: string[] = [];
    for (const [runId, lease] of [...this.executionLeases]) {
      if (lease.lost || lease.handedOff || lease.done) continue;
      lease.lost = true;
      try {
        await this.store.releaseRunLock(runId, this.instanceId);
        released.push(runId);
      } catch {
        /* best effort: drain() must never throw because of this */
      }
    }
    if (released.length > 0) {
      console.warn(
        `[nestjs-durable] drain timed out with ${released.length} run(s) still executing; released their leases so another instance recovers them now: ${released.join(', ')}`,
      );
    }
  }

  /**
   * Cancel in-flight runs that have outlived their workflow's `executionTimeout`. Call it from the
   * timer poller alongside {@link resumeDueTimers}. A timed-out run is moved to `cancelled` with an
   * `execution_timeout` error (terminal, so a late step result can't resurrect it), AND its children
   * are cascaded exactly as an explicit {@link cancel} cascades them.
   *
   * WHICH RUNS. Every run not yet finished, counted from `createdAt`: `pending` and `blocked` as well
   * as `running` and `suspended`. A run nobody picks up (no worker on its queue) or nobody can run (no
   * worker with its capabilities) is as stuck as one that hangs mid-body, and the cap is the backstop
   * for exactly that — leaving them out meant a run that never started lived forever while one that
   * started and hung was cut off. Cancelling one a worker is picking up at that moment is safe: the
   * worker's settle only writes over a live status ({@link SETTLE_ELIGIBLE_STATUSES}), so it can't
   * bring the run back. `cancelling` is left alone on purpose — a compensating cancel's saga undo is
   * running, it ends `cancelled` by itself, and cutting it short would skip the undo.
   *
   * WHY THE TERMINAL WRITE IS DIRECT, not a call to {@link cancel}. Two reasons, both still standing:
   * the run must land with the `execution_timeout` error `cancel` knows nothing about (`cancel` writes
   * a plain `cancelled`, and the code is what a dashboard/alert distinguishes a timeout by), and this
   * is a SCAN — it walks every in-flight run of every timed workflow on every poller tick, so it must
   * not pay `cancel`'s per-run re-read and singleton/control-plane work on runs it isn't cancelling.
   * The cascade below is charged only to the runs that ACTUALLY timed out, which are rare by
   * construction; the scan itself is unchanged.
   *
   * The subtree, though, has no reason to differ, and before this it did: a timed-out parent's
   * children kept running with the parent gone and nothing pointing at them — a silent orphan you
   * could only find by reading the runs table by hand. {@link cancelChildren} is the SAME recursive
   * walk `cancel` uses, so children of children go too, and it inherits that path's two guards:
   * `cancel` returns early on a run that is already terminal (a child that beat the sweep to the
   * finish is never clobbered, and a re-cancel is a no-op), and it writes the
   * parent's terminal status BEFORE recursing, so a cyclic parent→child graph terminates on the
   * second visit instead of looping. Two pollers sweeping the same run concurrently therefore write
   * the same terminal state twice and cascade into already-cancelled children — idempotent, not
   * corrupting. The one window it does NOT close is the pre-existing check-then-write race an
   * explicit `cancel` has always had (a child that completes between `cancel`'s read and its write);
   * closing that needs a compare-and-set in the store contract, not a change here.
   *
   * Cascade failures are swallowed per subtree for the same reason `cancelChildren` swallows them per
   * child: one unreachable child must not abort the sweep and leave every LATER timed-out run alive.
   */
  async sweepTimeouts(now: number = this.clock()): Promise<void> {
    for (const reg of new Set(this.latest.values())) {
      if (this.draining) return;
      if (reg.executionTimeoutMs == null) continue;
      await this.cancelTimedOut(reg.name, this.namespace, now - reg.executionTimeoutMs);
    }
    // The `executionTimeout` a tenant's workers announce for a workflow nothing registers here.
    for (const { workflow, namespace, timeoutMs } of await this.announcedTimeouts(now)) {
      if (this.draining) return;
      await this.cancelTimedOut(workflow, namespace, now - timeoutMs);
    }
  }

  /**
   * The singleton limit last resolved for a workflow served by convention, by `<namespace>\0<name>`
   * (see {@link resolveRemoteByConvention}): what the singleton gate's release wake-up reads, since
   * it cannot wait on the fleet. One entry per convention singleton the fleet serves.
   */
  private readonly conventionSingletonLimits = new Map<string, number>();

  /** The last read of the announced execution timeouts (see {@link announcedTimeouts}). */
  private announcedTimeoutsRead:
    | { at: number; list: { workflow: string; namespace: string; timeoutMs: number }[] }
    | undefined;

  /**
   * The `executionTimeoutMs` live workers announce (`@Workflow({ executionTimeout })` on a tenant),
   * per workflow and namespace, for workflows this engine does not register (a registration here
   * applies its own). Where workers disagree, the one that started last wins. Read at most once per
   * {@link ANNOUNCED_TIMEOUTS_TTL_MS}; empty without a transport that reads the fleet, or when the
   * read fails.
   */
  private async announcedTimeouts(
    now: number,
  ): Promise<{ workflow: string; namespace: string; timeoutMs: number }[]> {
    if (!this.pool.introspectsFleet) return [];
    const cached = this.announcedTimeoutsRead;
    if (cached && now - cached.at < ANNOUNCED_TIMEOUTS_TTL_MS) return cached.list;
    const newest = new Map<
      string,
      { at: number; workflow: string; namespace: string; ms: number }
    >();
    try {
      for (const descriptor of await this.pool.readAllWorkerDescriptors()) {
        const at = Number(descriptor.startedAt) || 0;
        for (const reg of descriptor.registrations ?? []) {
          if (!reg || typeof reg.name !== 'string' || this.latest.has(reg.name)) continue;
          const namespace = servedNamespace(descriptor.namespace, reg.group);
          if (this.namespace !== undefined && runNamespace(this.namespace) !== namespace) continue;
          const key = `${namespace}\u0000${reg.name}`;
          const prior = newest.get(key);
          if (prior && prior.at >= at) continue;
          newest.set(key, {
            at,
            workflow: reg.name,
            namespace,
            ms: Number(reg.options?.executionTimeoutMs),
          });
        }
      }
    } catch {
      return cached?.list ?? [];
    }
    const list = [...newest.values()]
      .filter((e) => Number.isFinite(e.ms) && e.ms > 0)
      .map((e) => ({ workflow: e.workflow, namespace: e.namespace, timeoutMs: e.ms }));
    this.announcedTimeoutsRead = { at: now, list };
    return list;
  }

  /** Cancel (`execution_timeout`) the in-flight runs of `workflow` in `namespace` created before `deadline`. */
  private async cancelTimedOut(
    workflow: string,
    namespace: string | undefined,
    deadline: number,
  ): Promise<void> {
    const inflight = await this.store.listRuns({
      workflow,
      statuses: TIMEOUT_SWEPT_STATUSES,
      namespace,
      createdBefore: deadline,
    });
    for (const run of inflight) {
      if (this.draining) return;
      // A store that does not know `createdBefore` lists every in-flight run.
      if (run.createdAt.getTime() > deadline) continue;
      const error = { message: 'execution timeout', code: 'execution_timeout' };
      // Conditional: the run may have settled since the listing, and its outcome stands.
      const cancelled = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
        this.store,
        run.id,
        TIMEOUT_SWEPT_STATUSES,
        await this.withLifecycleMarker(run, {
          status: 'cancelled',
          error,
          updatedAt: new Date(),
        }),
      );
      if (!cancelled) continue;
      this.emit({
        type: 'run.failed',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        error,
      });
      // The parent is terminal FIRST (above), so a child that cascades back into it stops there.
      await this.cancelChildren(run.id).catch(() => undefined);
      this.notifyParent(run.id, cancelledCompletion(error));
    }
  }

  /**
   * Resume every run left incomplete by a crash or deploy. Called on boot. Completed steps
   * replay from their checkpoints, so only the work that had not finished runs again.
   */
  async recoverIncomplete(nowMs: number = this.clock()): Promise<RunResult[]> {
    if (this.draining) return [];
    const results: RunResult[] = [];
    for (const listed of await this.orphanedRuns(nowMs)) {
      if (this.draining) break;
      const outcome = this.isOwnLiveLease(listed, nowMs)
        ? await this.reclaimOwnLease(listed, nowMs)
        : await this.recoverOrphan(listed, nowMs);
      if (!outcome) continue;
      // Re-enqueue rather than resume inline: recovery must NOT block (boot, or a poll tick) on a
      // long workflow step. A dispatcher/worker re-runs it, replaying its checkpoints.
      if (outcome.dispatch) {
        await this.dispatchRun(outcome.result.runId, listed.priority, freshPendingKey());
      }
      results.push(outcome.result);
    }
    return results;
  }

  /** A run whose still-live lease is held by this very `instanceId` (see {@link reclaimOwnLease}). */
  private isOwnLiveLease(run: WorkflowRun, nowMs: number): boolean {
    return run.lockedBy === this.instanceId && (run.lockedUntil ?? 0) > nowMs;
  }

  /**
   * Recover a run whose lease is still live but held by THIS `instanceId` and predates this process
   * (listed by {@link orphanedRuns}): the previous process with this stable id died without a
   * graceful shutdown (OOM, SIGKILL), so nothing is renewing that lease and waiting for it to expire
   * only delays the run. The lease is taken back with `renewRunLock` (a compare-and-set on the
   * owner; `tryLockRun` refuses a live lease), so the lease alone cannot fence a live execution in
   * THIS process from its own recovery: the in-process run gate does. A run with a
   * gate is executing (or about to) here and is skipped; otherwise a gate is held while the run is
   * recovered, so a resume landing meanwhile queues behind the recovery instead of running beside it.
   * The gate is released before the re-dispatch, which may resume the run on this instance.
   */
  private async reclaimOwnLease(
    listed: WorkflowRun,
    nowMs: number,
  ): Promise<{ result: RunResult; dispatch: boolean } | undefined> {
    if (this.runGates.has(listed.id)) return undefined;
    let release!: (result: RunResult) => void;
    const tail = new Promise<RunResult>((resolve) => {
      release = resolve;
    });
    const gate: RunGate = { tail };
    this.runGates.set(listed.id, gate);
    this.closeGateAfter(listed.id, gate, tail);
    let outcome: { result: RunResult; dispatch: boolean } | undefined;
    try {
      // Re-check on the row as it is now, under the gate: a lease this process took or renewed since
      // the listing (a `runOne` pickup, a decision being applied) is a live one, never an orphan.
      const fresh = await this.store.getRun(listed.id);
      const liveHere =
        fresh?.lockedBy === this.instanceId &&
        (fresh.lockedUntil ?? 0) > nowMs &&
        (fresh.lockedUntil ?? 0) >= this.ownLeaseCutoffMs;
      if (fresh && !liveHere) outcome = await this.recoverOrphan(listed, nowMs, true);
    } finally {
      release(outcome?.result ?? { runId: listed.id, status: listed.status });
    }
    return outcome;
  }

  /**
   * One run of a {@link recoverIncomplete} pass: take its lease and decide on it. Resolves the
   * pass's result for it and whether it must be re-dispatched, or `undefined` when it was not ours.
   * `ownLease`: the run's live lease is this instance id's own, left by a previous process (see
   * {@link reclaimOwnLease}), so it is taken back by owner rather than acquired as a free one.
   */
  private async recoverOrphan(
    listed: WorkflowRun,
    nowMs: number,
    ownLease = false,
  ): Promise<{ result: RunResult; dispatch: boolean } | undefined> {
    // An IN-PROCESS turn renews its lease, so an acquirable lease means no turn is executing this
    // run right now. Skip the ones still owned. NOTE this is NOT the same as "the worker crashed" —
    // see the dispatched-step guard below for the case it doesn't cover.
    const acquired = ownLease
      ? await this.store.renewRunLock(listed.id, this.instanceId, nowMs + this.leaseMs)
      : await this.store.tryLockRun(listed.id, this.instanceId, nowMs + this.leaseMs, nowMs);
    if (!acquired) return undefined;
    // Decide on the run as it is NOW that the lease is held, never on the listing. The listing is a
    // snapshot taken before this loop reached the row, and a live run moves on in between: the turn
    // that was executing it (`running`) suspends and releases its lease, a fast step result resumes
    // it, it may even complete. Trusting the listed `running` then reads "free lease, no step in
    // flight" as a crashed turn — and the branches below count a recovery attempt, rewrite the run
    // to `pending` and re-enqueue it, i.e. start a SECOND execution beside the legitimate one (or
    // resurrect a finished run). Only a run that still reads incomplete under the lease is ours.
    const run = await this.store.getRun(listed.id);
    if (!run || (run.status !== 'running' && run.status !== 'cancelling')) {
      await this.store.releaseRunLock(listed.id);
      return undefined;
    }
    // NOT AN ORPHAN: a run with an in-flight (`pending`) remote step is not being executed in
    // process at all — its work is sitting on the transport, run by a worker that holds NO run
    // lease. So "the lease is acquirable" proves nothing about it, and by contract such a run is
    // durably SUSPENDED (see `StepCheckpoint.status`), not `running`; finding it `running` means a
    // turn ended without restoring that invariant. Counting it as a crash-recovery attempt burns
    // the poison-pill budget on a perfectly healthy run — repeat it `maxRecoveryAttempts` times and
    // the run is dead-lettered with a generic `max_recovery_attempts` error WHILE its worker is
    // still happily executing the step (observed in the wild: 10 attempts in 57s). Re-assert the
    // contract instead — park it `suspended` on the reconcile timer, which is exactly where a
    // dispatched-and-waiting run belongs: the worker's result resumes it, and `resumeDueTimers`
    // re-drives it as the safety net (replaying straight back to `callRemote`'s pending guard, or
    // re-dispatching when `remoteRedispatchMs` is set). A LOST dispatch is still not this pass's
    // job — `remoteRedispatchMs` / `redispatchPending` own that, unchanged.
    //
    // `cancelling` is deliberately excluded: it must keep its status (see below), so it stays on
    // the counted path rather than being parked `suspended` and losing the cancel intent.
    if (run.status === 'running') {
      const dispatched = await this.inFlightRemoteStep(run.id);
      if (dispatched) {
        await this.store.updateRun(run.id, {
          status: 'suspended',
          wakeAt: this.reconcileWakeAt(dispatched.wakeAt ?? undefined),
          updatedAt: new Date(),
        });
        await this.store.releaseRunLock(run.id);
        return { result: { runId: run.id, status: 'suspended' }, dispatch: false };
      }
    }
    // An orphan of a workflow registered nowhere must not be counted or re-pended: both write
    // `updatedAt`, so it would never age past the grace (see settleUnregistered).
    if (!this.isRegisteredHere(run) && !(await this.canResolveWorkflow(run))) {
      const settled = await this.settleUnregistered(run, nowMs);
      if (settled) return { result: settled, dispatch: false };
      if (settled === undefined && !this.isStartOnlyHere(run)) this.logUnregisteredSkip(run);
      return undefined;
    }
    // Count the attempt / dead-letter a poison pill past maxRecoveryAttempts.
    const settled = await this.countRecovery(run);
    if (settled) return { result: settled, dispatch: false };
    await this.store.releaseRunLock(run.id);
    // A `cancelling` run keeps its status (resetting to `pending` would lose the persisted cancel
    // intent and resurrect the run): the re-driven turn re-derives it from the status and finishes
    // the cancel. Every other run re-enqueues as `pending` for a clean (re)start.
    if (run.status !== 'cancelling') {
      await this.store.updateRun(run.id, { status: 'pending', updatedAt: new Date() });
    }
    return {
      result: { runId: run.id, status: run.status === 'cancelling' ? 'cancelling' : 'pending' },
      dispatch: true,
    };
  }

  /**
   * The runs {@link recoverIncomplete} should try to reclaim: incomplete runs whose lease is free or
   * expired, never the healthy ones a live turn is renewing. Every worker runs recovery on every
   * timer tick, so listing every running run and lock-probing each (one doomed UPDATE per healthy
   * run per worker per tick) was pure database load. The store answers it directly when it can
   * ({@link StateStore.listOrphanedRuns}, bounded by {@link RECOVERY_BATCH}); else the full list is
   * filtered here, which still spares the probes. Shuffled, like the due-timer pass, so instances
   * recovering at once spread over the batch instead of contending for the same leases.
   *
   * Also listed: runs still leased by THIS `instanceId` with a lease taken before this process
   * booted ({@link ownLeaseCutoffMs}). With a stable `instanceId` (pinned to the pod identity), that
   * is the previous process, killed without a graceful shutdown; see {@link reclaimOwnLease}.
   */
  private async orphanedRuns(nowMs: number): Promise<WorkflowRun[]> {
    const ownedBy = { owner: this.instanceId, lockedBefore: this.ownLeaseCutoffMs };
    if (this.store.listOrphanedRuns) {
      return shuffle(
        await this.store.listOrphanedRuns(nowMs, RECOVERY_BATCH, this.namespace, ownedBy),
      );
    }
    // Same bound and order as the store query: the oldest RECOVERY_BATCH orphans, then shuffled.
    return shuffle(
      (await this.store.listIncompleteRuns(this.namespace))
        .filter(
          (run) =>
            run.lockedUntil == null ||
            run.lockedUntil <= nowMs ||
            (run.lockedBy === ownedBy.owner && run.lockedUntil < ownedBy.lockedBefore),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, RECOVERY_BATCH),
    );
  }

  /**
   * The remote step this run dispatched and is still awaiting a result for, if any — the signature
   * that tells {@link recoverIncomplete} "this run's work is ON THE TRANSPORT, not in a crashed
   * process". A `pending` remote checkpoint is written BEFORE the dispatch and settled by the
   * worker's result, so its presence is the durable marker of an in-flight dispatched step.
   */
  private async inFlightRemoteStep(runId: string): Promise<StepCheckpoint | undefined> {
    const checkpoints = await this.store.listCheckpoints(runId);
    return checkpoints.find((cp) => cp.kind === 'remote' && cp.status === 'pending');
  }

  /**
   * Per-recovery bookkeeping (called once the lease is held): count the attempt, or — past
   * `maxRecoveryAttempts` — move a poison pill to the `dead` dead-letter state. Returns a terminal
   * result to skip the resume, or `undefined` to proceed.
   */
  private async countRecovery(
    run: WorkflowRun,
    extra: Partial<WorkflowRun> = {},
  ): Promise<RunResult | undefined> {
    const attempts = (run.recoveryAttempts ?? 0) + 1;
    // Both writes are conditional on the status the run was read in, so a cancel (or any settle)
    // that lands meanwhile is never overwritten by `dead` or a stale count.
    const updateIf = (patch: Partial<WorkflowRun>) =>
      (this.store.updateRunIf ?? this.updateRunIfFallback).call(
        this.store,
        run.id,
        [run.status],
        patch,
      );
    const moved = async (): Promise<RunResult> => {
      await this.store.releaseRunLock(run.id);
      return this.echoCurrentStatus(run.id);
    };
    if (this.maxRecoveryAttempts != null && attempts > this.maxRecoveryAttempts) {
      const error = {
        message: `run exceeded maxRecoveryAttempts (${this.maxRecoveryAttempts}) — moved to dead-letter`,
        code: 'max_recovery_attempts',
      };
      const written = await updateIf(
        await this.withLifecycleMarker(run, { status: 'dead', error, updatedAt: new Date() }),
      );
      if (!written) return moved();
      await this.store.releaseRunLock(run.id);
      return this.announceDead({ ...run, recoveryAttempts: attempts }, error);
    }
    // Count BEFORE resuming, so a crash mid-resume still advances the counter.
    if (!(await updateIf({ ...extra, recoveryAttempts: attempts, updatedAt: new Date() }))) {
      return moved();
    }
    return undefined;
  }

  /** Tell everyone a run was just written `dead`: events, dead-letter routing, a waiting parent. */
  private announceDead(run: WorkflowRun, error: { message: string; code: string }): RunResult {
    this.emit({
      type: 'run.failed',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
      error,
    });
    this.notifyDead({ ...run, status: 'dead', error });
    // `dead` is terminal like `failed`: a parent awaiting this run as a child (ctx.child, a ctx.all /
    // allSettled fan) must learn it now, as a failed child, not on its next reconcile wake.
    this.notifyParent(run.id, failedCompletion(error));
    return { runId: run.id, status: 'dead', error };
  }

  /** The synchronous half of {@link canResolveWorkflow}: callers check it first, so a registered run
   *  pays no await (same rule as {@link resume}). */
  private isRegisteredHere(run: WorkflowRun): boolean {
    return this.workflows.has(versionKey(run.workflow, run.workflowVersion));
  }

  /**
   * Whether this instance can run `run`'s pinned `workflow@version`: registered here, inherited from a
   * remote ancestor, or routed by convention to a live worker group (the lookup {@link resume} does).
   */
  private async canResolveWorkflow(run: WorkflowRun): Promise<boolean> {
    if (this.isRegisteredHere(run)) return true;
    return (
      (await this.findInheritedRegistration(run)) !== undefined ||
      (await this.resolveRemoteByConvention(run)) !== undefined
    );
  }

  /**
   * A run whose lease this instance holds but whose `workflow@version` nothing here can run (see
   * {@link WorkflowNotRegistered}). Within {@link unregisteredWorkflowGraceMs} of becoming due it is a
   * rolling deploy's skew: the lease is released at once so the pod that still has the version takes
   * the run now, not after the lease expires. Past it, the workflow is gone from the whole fleet (a
   * capable pod would have taken the run long ago): dead-letter it.
   *
   * The age is read off `updatedAt` / `wakeAt`, so every path that would touch either (a recovery
   * count, a re-pend, a hand-off's lease-long `wakeAt`) must call this BEFORE writing — otherwise an
   * orphan never ages.
   *
   * Returns the `dead` result, `null` when the run left its status meanwhile (a lease-free
   * `cancel()`: settled, not ours to touch), or `undefined` when it was left for later.
   */
  private async settleUnregistered(
    listed: WorkflowRun,
    nowMs: number,
  ): Promise<RunResult | null | undefined> {
    // Re-read under the lease: the listing is a snapshot.
    const run = await this.store.getRun(listed.id);
    if (!run || !UNREGISTERED_DEAD_LETTER_FROM.includes(run.status)) {
      await this.store.releaseRunLock(listed.id);
      return null;
    }
    const dueSince = Math.max(run.updatedAt.getTime(), run.wakeAt ?? 0);
    if (
      this.unregisteredWorkflowGraceMs === 0 ||
      nowMs - dueSince < this.unregisteredWorkflowGraceMs
    ) {
      await this.store.releaseRunLock(run.id);
      return undefined;
    }
    const error = {
      message: `workflow ${run.workflow}@${run.workflowVersion} is not registered on any live instance (unresumable for over ${this.unregisteredWorkflowGraceMs}ms) — moved to dead-letter`,
      code: 'workflow_not_registered',
    };
    // Conditional on the status just read: the lease does not fence a lease-free `cancel()`.
    const applied = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      run.id,
      [run.status],
      await this.withLifecycleMarker(run, { status: 'dead', error, updatedAt: new Date() }),
    );
    await this.store.releaseRunLock(run.id);
    if (!applied) return null;
    console.warn(`[nestjs-durable] run ${run.id}: ${error.message}`);
    return this.announceDead(run, error);
  }

  /**
   * Due runs whose workflow nothing could resolve on the last try (`runId` → clock ms of the next
   * try): a tenant run whose worker is down, say. The timer poll ticks every second and the run stays
   * due, so without this each tick would lease it, fail to resolve it and log it again. The next try
   * backs off with the time it has been due ({@link noteUnroutable}). In memory on purpose: the run
   * row is not touched, so its age toward `unregisteredWorkflowGraceMs` is unchanged, and another
   * instance (or a restart) simply tries it sooner.
   */
  private readonly unroutableUntil = new Map<string, number>();

  /** Whether `runId` is inside its {@link unroutableUntil} back-off at `nowMs`. */
  private unroutableBackoff(runId: string, nowMs: number): boolean {
    const until = this.unroutableUntil.get(runId);
    if (until === undefined) return false;
    if (nowMs >= until) {
      this.unroutableUntil.delete(runId);
      return false;
    }
    return true;
  }

  /** Back off the next timer-poll try of `run`, left for later as unresolvable (see {@link unroutableUntil}). */
  private noteUnroutable(run: WorkflowRun, nowMs: number): void {
    const dueSince = Math.max(new Date(run.updatedAt).getTime(), run.wakeAt ?? 0);
    const delay = Math.min(
      NO_LIVE_WORKER_MAX_POLL_MS,
      Math.max(this.blockedPollMs, Math.floor((nowMs - dueSince) / 10)),
    );
    if (this.unroutableUntil.size > 4096) this.unroutableUntil.clear();
    this.unroutableUntil.set(run.id, nowMs + delay);
  }

  /** Log a run skipped for an unregistered workflow — still there, still not progressing. */
  private logUnregisteredSkip(run: WorkflowRun): void {
    console.error(
      `[nestjs-durable] could not resume run ${run.id} (${run.workflow}@${run.workflowVersion}); leaving it for another instance:`,
      new WorkflowNotRegistered(run.workflow, run.workflowVersion),
    );
  }

  /**
   * Resume every suspended run whose durable timer is due. Call periodically (a poller) and on
   * boot. A run still not due re-suspends cheaply without running new work.
   *
   * Piggy-backs the signal/event-waiter reconcile safety net (see {@link reconcileSignalWaiter}): a
   * crash between the waiter/buffer pairing ops on EITHER side (this run's own `putSignalWaiter` →
   * `takeBufferedSignal`/`listBufferedEvents`, or the other side's `takeSignalWaiter`/fan-out →
   * `bufferSignal`/`bufferEvent` → re-check — see `signal`'s interleaving proof, which `publishEvent`
   * mirrors for events) can leave both rows stranded with nothing left to pair them: the waiter's turn
   * already suspended, the other side that buffered it already returned. Event-wait suspends already
   * carry a `reconcileMs` fallback `wakeAt` (see {@link reconcileWakeAt}) precisely so they show up
   * HERE — that's what makes this due-timer pass the natural place for the sweep (and, for events, also
   * where an `eventBufferTtlMs` prune piggy-backs — see {@link reconcileBufferedEvent}). One bulk waiter
   * scan, filtered to just this tick's batch, keeps it cheap regardless of store size.
   */
  async resumeDueTimers(nowMs: number = this.clock()): Promise<RunResult[]> {
    // Shuffled: every instance loads the same most-overdue batch, and walking it in the same order
    // would have them all contend for the same leases one row at a time.
    const due = shuffle(
      (await this.store.listDueTimers(nowMs, this.namespace, this.timerBatchSize)).filter(
        (run) => !this.unroutableBackoff(run.id, nowMs),
      ),
    );
    // ALSO re-drive runs parked `blocked` whose recovery poll is due (handshake design §7.5): re-driving
    // re-checks the live fleet, so a run proceeds the moment a capable+compatible worker appears (else it
    // re-parks with a fresh `wakeAt`). `listDueTimers` targets `suspended`+`wakeAt`, so blocked runs are
    // gathered separately here rather than widening every store adapter's timer query.
    const blocked = await this.routableBlocked(await this.dueBlockedRuns(nowMs), nowMs);
    if (due.length === 0 && blocked.length === 0) return [];
    // While this engine consumes the transport's run queue, the due runs go there, for whichever
    // instance takes them, instead of all resuming on the instance that polled.
    if (this.queuesRunsOverTransport && !this.draining) {
      const runs = [...due, ...blocked];
      // A run this pass dead-lettered reports its terminal result, not the listed status.
      const settled = new Map<string, RunResult>();
      if (await this.handOffDue(runs, nowMs, settled)) {
        return runs.map((run) => settled.get(run.id) ?? { runId: run.id, status: run.status });
      }
    }
    const waiterByRun = indexWaitersByRun(
      await listSignalWaitersOfRuns(
        this.store,
        [...due, ...blocked].map((run) => run.id),
      ),
    );
    return this.resumeLeased(
      [...due, ...blocked],
      nowMs,
      async (run) =>
        (await this.noteLapsedTurn(run.id, nowMs)) ??
        this.reconcileSignalWaiter(run, waiterByRun.get(run.id)),
    );
  }

  /**
   * Called under the run's lease by the due-timer pass, for a run that THIS instance would re-drive.
   * A run suspended awaiting a DISPATCHED workflow turn's decision (`awaitingDecisionTaskId`) whose
   * re-drive deadline (`wakeAt`) has passed lost that turn: no decision came back and the worker
   * stopped beating (every beat pushes `wakeAt` forward, see {@link rearmDecisionDeadline}), so the
   * worker running it died, or the task was lost with it. That is the dispatched form of a crashed
   * inline turn, so it spends the same {@link maxRecoveryAttempts} budget through
   * {@link countRecovery}: a turn that keeps killing its worker ends `dead` (with the same
   * `run.failed` announcement) instead of being re-dispatched, and redelivered, for ever.
   *
   * Counted at most once per awaited turn: the count rewrites the marker to its `:lost` form, which
   * no later pass counts again however long the re-drive waits on the run queue, and the re-drive's
   * dispatch replaces it with the next turn's id. Not counted, and the re-drive left for later:
   *  - while the broker still holds the task unstarted (a backed-up queue, not a dead worker), or
   *  - within one turn window of this engine's boot, when beats from live workers have not yet had
   *    the chance to push a deadline that went stale while the engine was down. Once per turn (the
   *    `:grace` marker): a lapse after that takes the normal path, whichever instance judges it.
   * A late decision of a counted turn is still applied while the re-drive has not dispatched yet
   * (see `awaitsDecision`), and gives the attempt back.
   * Never counted by an instance that cannot resolve the workflow (it re-drives nothing), nor for a
   * decision that arrives, a worker that keeps beating, or any write a healthy turn makes on its way.
   *
   * Re-reads under the lease: the listing may predate a decision applied since. Returns a result when
   * the run was dead-lettered or left waiting (the lease released either way), else `undefined` for
   * the caller to re-drive as before. A decision that lands while this holds the lease is dropped (it
   * cannot take the lease), whichever way this pass goes: with a run it dead-letters, or with one it
   * graces or leaves waiting on a `queued` task, whose next lapse then counts the turn and runs it
   * again. A narrow race, accepted.
   *
   * The marker grows by up to 11 characters (`:grace:lost`) beyond the dispatched id, which is
   * `<runId>:wf:<8 hex>`: `runId` plus 23 in all. A store that bounds the column (TypeORM's
   * `varchar(191)`) therefore dispatches a run whose id is 169 to 179 characters long, then refuses
   * the grace or lost write for it.
   */
  private async noteLapsedTurn(
    runId: string,
    nowMs: number,
    /** Filled with the awaited-turn marker the run is left with when this returns `undefined`. */
    seen?: { marker?: string | undefined },
  ): Promise<RunResult | undefined> {
    const run = await this.store.getRun(runId);
    const awaited = run?.awaitingDecisionTaskId;
    if (seen) seen.marker = awaited;
    if (
      run?.status !== 'suspended' ||
      awaited === undefined ||
      awaited.endsWith(LOST_TURN_SUFFIX) ||
      run.wakeAt == null ||
      run.wakeAt > nowMs
    ) {
      return undefined;
    }
    // Only an instance that re-drives the run judges it; one that cannot resolve the workflow leaves
    // it untouched, so its unregistered grace clock keeps running.
    if (!this.isRegisteredHere(run) && !(await this.canResolveWorkflow(run))) return undefined;
    const windowMs = this.dispatchedTurnSilenceMs;
    // Once per turn: an instance that restarts again inside its own window finds the marker and takes
    // the normal path, so restarts cannot postpone a lost turn for ever.
    if (
      windowMs != null &&
      nowMs < this.bootedAtMs + windowMs &&
      !awaited.endsWith(GRACED_TURN_SUFFIX)
    ) {
      return this.leaveTurnWaiting(run, this.bootedAtMs + windowMs, {
        awaitingDecisionTaskId: `${awaited}${GRACED_TURN_SUFFIX}`,
      });
    }
    const state = await this.dispatchedTurnState(run, awaitedTaskId(awaited));
    if (state === 'queued') return this.leaveTurnWaiting(run, nowMs + (windowMs ?? this.leaseMs));
    // The broker could not say: re-drive as before, without counting a turn that may still be queued.
    if (state === 'error') return undefined;
    return this.countRecovery(run, { awaitingDecisionTaskId: `${awaited}${LOST_TURN_SUFFIX}` });
  }

  /** Where the broker has the task of a dispatched turn: see {@link WorkflowExecutor.taskState}. */
  private async dispatchedTurnState(
    run: WorkflowRun,
    taskId: string,
  ): Promise<WorkflowTaskState | 'error'> {
    const executor = (
      this.workflows.get(versionKey(run.workflow, run.workflowVersion)) ??
      this.latest.get(run.workflow)
    )?.remote?.executor;
    if (!executor?.taskState) return 'unknown';
    try {
      return await executor.taskState(run, taskId);
    } catch {
      return 'error';
    }
  }

  /** Push a lapsed turn's deadline to `until` without re-driving it, and give the lease back. */
  private async leaveTurnWaiting(
    run: WorkflowRun,
    until: number,
    extra: Partial<WorkflowRun> = {},
  ): Promise<RunResult> {
    await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      run.id,
      ['suspended'],
      { ...extra, wakeAt: until, updatedAt: new Date() },
    );
    await this.store.releaseRunLock(run.id);
    return { runId: run.id, status: 'suspended' };
  }

  /**
   * The reconcile safety net's per-run check (see {@link resumeDueTimers}): if this suspended run has
   * a registered signal OR event waiter and a matching payload is already buffered, pair and deliver
   * them directly instead of falling through to a full replay. Child/breakpoint waiter tokens are
   * never buffered (a child/breakpoint notifies via `signal` only once its counterpart is already
   * registered) — `takeBufferedSignal` on those is a guaranteed miss, so this only ever does real work
   * for a plain signal or an event waiter (classified via {@link isEventToken}).
   *
   * Also opportunistically prunes expired buffered EVENTS for this waiter's name when
   * {@link eventBufferTtlMs} is set (see its doc — scoped to names a registered waiter references in
   * this tick's batch, piggy-backing the SAME scan rather than a separate pass), even on a miss.
   *
   * Returns `undefined` (not settled — `resumeLeased` proceeds with its normal `resume`) when there's
   * no waiter or no buffered hit. Deliberately never returns `null`: a delivered signal always resumes
   * via {@link deliverSignal}, and even a `NamespaceMismatch` there is reported as a real (non-nullish)
   * result — returning `null` would read as "not settled" to `resumeLeased`'s `??` fallback and
   * trigger a second, redundant `resume` call on the same run.
   */
  private async reconcileSignalWaiter(
    run: WorkflowRun,
    waiter: SignalWaiter | undefined,
  ): Promise<RunResult | undefined> {
    if (!waiter) return undefined;
    if (isEventToken(waiter.token)) return this.reconcileBufferedEvent(run, waiter);
    const buffered = await this.store.takeBufferedSignal(waiter.token);
    if (!buffered) return undefined;
    await this.store.removeSignalWaiter(waiter);
    const settled = await this.deliverSignal(waiter, buffered.payload, true);
    return settled ?? { runId: run.id, status: run.status };
  }

  /**
   * The EVENT half of {@link reconcileSignalWaiter}: scan this waiter's name for a matching buffered
   * event (same list+evaluate+claim shape as `waitForEvent`'s own consumption — the match predicate
   * belongs to the waiter, never the store), pruning any expired candidates it encounters along the
   * way when {@link eventBufferTtlMs} is configured. A pruned-but-non-matching candidate does not stop
   * the scan; only a MATCHING hit (or exhausting the scan window) does.
   */
  private async reconcileBufferedEvent(
    run: WorkflowRun,
    waiter: SignalWaiter,
  ): Promise<RunResult | undefined> {
    const name = eventNameOf(waiter.token);
    const match = eventMatchOf(waiter.token);
    const candidates = await this.store.listBufferedEvents(name, EVENT_BUFFER_SCAN_LIMIT);
    const nowMs = this.clock();
    for (const candidate of candidates) {
      if (this.eventBufferTtlMs != null && nowMs - candidate.publishedAt > this.eventBufferTtlMs) {
        await this.store.removeBufferedEvent(candidate.id); // expired — prune regardless of match
        continue;
      }
      const { payload, tenantIds } = readBufferedEvent(candidate.payload);
      // Tenancy: an event published under a tenant reaches only the runs that tenant may see.
      if (!bufferedEventReaches(tenantIds, run.tenantId)) continue;
      if (!eventMatches(payload, match)) continue;
      if (!(await this.store.removeBufferedEvent(candidate.id))) continue; // raced away — try the next
      await this.store.removeSignalWaiter(waiter);
      const settled = await this.deliverSignal(waiter, payload, true);
      return settled ?? { runId: run.id, status: run.status };
    }
    return undefined;
  }

  /**
   * Lease and execute one run by id — the worker side of dispatch. Acquires the recovery lease (so
   * exactly one instance runs it), then resumes the body. Returns the result, or null if another
   * instance holds the lease or the engine is draining. The default in-process dispatcher calls this;
   * a broker-backed worker calls it per consumed run id.
   */
  async runOne(runId: string): Promise<RunResult | null> {
    if (this.draining) return null;
    const nowMs = this.clock();
    const acquired = await this.store.tryLockRun(
      runId,
      this.instanceId,
      nowMs + this.leaseMs,
      nowMs,
    );
    if (!acquired) return null;
    this.lockedForTurn.add(runId);
    // resume() checks the namespace and throws NamespaceMismatch when it doesn't match — no extra
    // await before the call, so the microtask ordering (critical for cancel-safety) is unchanged.
    return this.resumeImplicit(runId)
      .finally(() => this.lockedForTurn.delete(runId))
      .catch(async (err) => {
        if (err instanceof NamespaceMismatch) return null;
        if (err instanceof WorkflowNotRegistered) {
          const run = await this.store.getRun(runId);
          const settled = run ? await this.settleUnregistered(run, nowMs) : null;
          if (settled !== undefined) return settled;
          if (run) this.noteUnroutable(run, nowMs);
          if (run && this.isStartOnlyHere(run)) return null;
        }
        throw err;
      });
  }

  /**
   * Re-enqueue a run for a worker to (re-)execute — the dispatch-model **retry**. Sets it back to
   * `pending`, clears any stale lease, and dispatches; a worker resumes it (replaying its checkpoints,
   * re-attempting the failed step). Returns the enqueued state immediately — never runs the body
   * inline — or null if the run is unknown. The dashboard "retry" goes through here so it can't block
   * the HTTP request on workflow execution.
   */
  async requeue(runId: string, _seen?: Set<string>): Promise<RunResult | null> {
    // Tenancy is checked on the run the caller named; its children are the engine's own cascade.
    if (_seen === undefined && this.restrictiveFilter() && (await this.hidden(runId))) return null;
    const seen = _seen ?? new Set<string>();
    if (seen.has(runId)) return null;
    seen.add(runId);
    const run = await this.store.getRun(runId);
    if (!run) return null;
    // A FAILED/DEAD run's replay deterministically re-throws its recorded failures — an exhausted
    // failed checkpoint rethrows, and an awaited child's failure completion rethrows through
    // unwrapCompletion — so "retry" without resetting that state is a no-op that re-fails in
    // milliseconds. Reset the failure state first so replay RE-EXECUTES the failed parts:
    // - a `failed` checkpoint becomes retryable-now (attempts 0, wake immediately, `retryable`
    //   forced back on): the durable-retry machinery re-dispatches it as a fresh first attempt;
    // - an awaited-child `signal:child:` checkpoint holding a FAILURE completion returns to its
    //   live `running` placeholder, so replay re-registers the `child:<id>` waiter — a separately
    //   retried child's completion (already buffered, or still to come) then resumes this run.
    //   Retry child and parent in either order; signal buffering makes it converge.
    // - the run-level `recoveryAttempts` budget goes back to zero (see the final `updateRun`).
    const resurrecting = run.status === 'failed' || run.status === 'dead';
    if (resurrecting) {
      const isFailureCompletion = (v: unknown): boolean =>
        typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false;
      for (const cp of await this.store.listCheckpoints(runId)) {
        // A retry runs the body again, so a failure it handed to an onError handler is retired: kept in
        // the timeline under another name, never followed again, and the handler is not retried. Its
        // `onError:<code>` tag goes too: the tag says how the run ended, and that is being redone.
        const handlerId = handoffHandlerId(runId, cp);
        if (handlerId !== undefined) {
          await this.store.takeSignalWaiter(`child:${handlerId}`);
          await this.store.saveCheckpoint({
            ...cp,
            name: retiredHandoffName(handlerId),
            status: 'completed',
          });
          const tags = run.tags?.filter((t) => !t.startsWith('onError:'));
          if (tags && tags.length !== run.tags?.length) {
            await this.store.updateRun(runId, { tags, updatedAt: new Date() });
            run.tags = tags;
          }
          continue;
        }
        if (cp.status === 'failed') {
          // `attempts: 0` is the mark a dispatched turn reads (see isRequeuedStepFailure).
          await this.store.saveCheckpoint({
            ...cp,
            attempts: 0,
            wakeAt: this.clock(),
            ...(cp.error ? { error: { ...cp.error, retryable: true } } : {}),
          });
        } else if (
          cp.kind === 'signal' &&
          cp.name.startsWith('signal:child:') &&
          cp.status === 'completed' &&
          isFailureCompletion(cp.output)
        ) {
          // CASCADE: retrying only the parent is useless in a live engine — replay re-registers
          // the `child:<id>` waiter and the reconciler re-delivers the child's still-FAILED
          // terminal state within seconds, re-failing the parent with the same error. Requeue the
          // failed child too so the pair converges: whichever finishes the handshake last (waiter
          // registered vs completion buffered) resumes the parent.
          //
          // Exception: a SUCCESS already buffered on this token (a completed `~retry~` fix of the
          // child — see notifyParent's origin delivery) is the outcome, so re-running the failed
          // origin would be pure waste: settle the checkpoint with it right here.
          const childId = cp.name.slice('signal:child:'.length);
          // Drain-and-restore keeps relative order (a partial take+re-buffer would rotate it).
          const parked: unknown[] = [];
          for (;;) {
            const buffered = await this.store.takeBufferedSignal(`child:${childId}`);
            if (!buffered) break;
            parked.push(buffered.payload);
          }
          const successAt = parked.findIndex(
            (payload) =>
              typeof payload === 'object' &&
              payload !== null &&
              (payload as { ok?: unknown }).ok === true,
          );
          const success = successAt === -1 ? undefined : parked.splice(successAt, 1)[0];
          for (const payload of parked) await this.store.bufferSignal(`child:${childId}`, payload);
          const bufferedSuccess = success !== undefined;
          if (bufferedSuccess) {
            await this.store.saveCheckpoint({ ...cp, output: success });
          } else {
            // Back to a live `running` placeholder. Its waiter goes first: replay reads a
            // placeholder as proof its waiter exists and never re-puts it.
            await this.store.putSignalWaiter({
              token: `child:${childId}`,
              runId,
              seq: cp.seq,
              parallelGroup: cp.parallelGroup,
            });
            await this.store.saveCheckpoint({ ...cp, status: 'running', output: undefined });
          }
          if (!bufferedSuccess) {
            const child = await this.store.getRun(childId);
            if (child && (child.status === 'failed' || child.status === 'dead')) {
              await this.requeue(childId, seen);
            }
          }
        }
      }
    }
    await this.store.releaseRunLock(runId);
    // Explicit `error: undefined` CLEARS the stale failure (both stores spread the patch over the
    // run) — otherwise the dashboard keeps showing the old error while the run is re-executing.
    //
    // RESURRECTING a `failed`/`dead` run ALSO clears `recoveryAttempts`, or the retry is a lie: a run
    // dead-lettered AT the cap comes back `pending`, the very next `recoverIncomplete` pass computes
    // `maxRecoveryAttempts + 1` and kills it again within seconds — accepted retry, zero progress,
    // same generic `max_recovery_attempts` error (observed in the wild). The budget bounds ONE
    // crash-loop episode; an operator asking to resurrect a run that already came to rest is starting
    // a new one. This is the run-level half of the same "reset the failure state" the checkpoint loop
    // above does — the docstring promised it, the code only did the per-step part.
    //
    // ZERO, not `undefined`: the stores disagree on what an undefined patch value means. `toRunEntity`
    // skips it (`if (run.recoveryAttempts !== undefined)`) and the TypeORM adapter passes it straight
    // into `.set()`, so on both of those `undefined` would silently leave the old count in place. `0`
    // writes a real column value everywhere, and reads back identically — `countRecovery` does
    // `(run.recoveryAttempts ?? 0) + 1`.
    //
    // Gated on `resurrecting` on purpose: requeueing a run that is still `running`/`suspended` is not
    // a resurrection, and zeroing there would let a crash-looping run be kept alive forever by a
    // retry loop — the poison-pill guarantee has to survive this fix.
    await this.store.updateRun(runId, {
      status: 'pending',
      error: undefined,
      ...(resurrecting
        ? {
            recoveryAttempts: 0,
            tags: withoutSingletonMarkers(run.tags),
          }
        : {}),
      updatedAt: new Date(),
    });
    await this.dispatchRun(runId, run.priority, freshPendingKey());
    return { runId, status: 'pending' };
  }

  /**
   * Explicitly re-dispatch every remote step of `runId` stuck `pending` — the OPERATOR escape hatch for
   * a run whose dispatched step job was LOST (worker crashed with no result, or a transport that dropped
   * the job). No automatic recovery re-drives these: a reconcile re-drive re-suspends a still-pending
   * step by design (unless `remoteRedispatchMs` is set), `recoverIncomplete` explicitly SKIPS a run with
   * an in-flight `pending` remote step (it re-asserts the durably-suspended invariant instead of counting
   * a recovery attempt — see there), and `requeue` just replays back to the pending guard. This
   * re-enqueues the same `stepId` so the (idempotent) step re-runs and its result resumes the run.
   * Safe to call on a healthy run — it re-runs
   * only in-flight `pending` remote steps, which are idempotent by the durable contract. Returns the
   * run's current status (with the count re-dispatched), or null if the run is unknown.
   */
  async redispatchPending(runId: string): Promise<(RunResult & { redispatched: number }) | null> {
    const run = await this.visibleRun(runId);
    if (!run) return null;
    const pending = (await this.store.listCheckpoints(runId)).filter(
      (cp) => cp.kind === 'remote' && cp.status === 'pending',
    );
    let redispatched = 0;
    for (const cp of pending) {
      if (!cp.stepId) continue;
      const reAttempt = cp.attempts + 1;
      const reEnqueuedAt = new Date();
      await this.store.saveCheckpoint({
        ...cp,
        attempts: reAttempt,
        enqueuedAt: reEnqueuedAt,
        startedAt: reEnqueuedAt,
        finishedAt: reEnqueuedAt,
      });
      // Re-sent outside any turn (a console action): carry the run's own tenant on the task.
      await this.inRunTenant(run, () =>
        this.dispatchRemoteTask({
          runId,
          seq: cp.seq,
          name: cp.name,
          stepId: cp.stepId,
          group: cp.workerGroup ?? sanitizeQueueToken(cp.name),
          input: cp.input,
          attempt: reAttempt,
        }),
      );
      redispatched += 1;
    }
    return { runId, status: run.status, redispatched };
  }

  /**
   * **Fix-and-replay**: re-run a run (typically a `dead`/`failed` one) with a corrected `input`, as a
   * fresh run with clean history. It's a NEW run — `newRunId` defaults to `<runId>~retry~<uuid>` — so
   * the original stays inspectable. Returns the new run's id, or null if `runId` is unknown.
   */
  async retryWithInput(
    runId: string,
    input: unknown,
    newRunId?: string,
  ): Promise<{ runId: string } | null> {
    const run = await this.visibleRun(runId);
    if (!run) return null;
    const id = newRunId ?? `${runId}~retry~${globalThis.crypto.randomUUID().slice(0, 8)}`;
    // Inherit the original run's namespace so a retry of a tenant's run stays that tenant's — on an
    // operator (this.namespace === undefined) an unstamped retry would fall to 'default' and route to
    // the bare worker group, orphaning it if only the tenant-suffixed worker is live.
    await this.start(run.workflow, input, id, {
      tags: run.tags,
      namespace: run.namespace,
      ...inheritTenant(run),
    });
    return { runId: id };
  }

  /**
   * Pick up and execute every `pending` run — the poll-based side of dispatch for a worker pod with
   * no broker. Runs enqueued by other pods (or by a caller using a no-op dispatcher) sit `pending`
   * in the store until polled; leasing ensures exactly one pod runs each. Call periodically alongside
   * {@link resumeDueTimers}.
   */
  async runPending(nowMs: number = this.clock()): Promise<RunResult[]> {
    // Oldest-first (FIFO), capped per call so a backlog drains over several polls without one sweep
    // fetching unboundedly. A run not picked up this tick is picked up the next.
    // Without a run queue, claim a batch in one statement (rows another instance is claiming are
    // skipped, not raced for) and run it concurrently.
    if (this.store.claimPendingRuns && !this.queuesRunsOverTransport && !this.draining) {
      const room = Math.min(PENDING_POLL_BATCH, LOCAL_RUN_CONCURRENCY - this.inflight.size);
      if (room <= 0) return [];
      const claimed = await this.store.claimPendingRuns(
        room,
        this.instanceId,
        nowMs + this.leaseMs,
        nowMs,
        this.namespace,
      );
      return this.runClaimed(claimed);
    }
    const pending = await this.store.listPendingRuns(PENDING_POLL_BATCH, this.namespace);
    // While this engine consumes the transport's run queue, a pending run whose queue entry was lost
    // goes back on the queue (a run still queued is not queued twice) rather than running here.
    if (this.queuesRunsOverTransport && !this.draining && pending.length > 0) {
      if (await this.queueOnTransport(pending)) {
        return pending.map((run) => ({ runId: run.id, status: run.status }));
      }
    }
    return this.resumeLeased(pending, nowMs);
  }

  /**
   * Resolve once `runId` reaches a settled state — terminal (completed/failed/cancelled/dead) or
   * suspended (handed off to a timer/signal/event). The async counterpart to dispatch: pair it with
   * `start` when a call site needs the outcome — `await start(...); const r = await waitForRun(id)`.
   */
  waitForRun(
    runId: string,
    opts?: { timeoutMs?: number; until?: 'settled' | 'terminal' },
  ): Promise<RunResult> {
    // `cancelling` is NON-terminal (the saga undo is still running), so a `waitForRun` after a
    // compensating cancel keeps waiting until the run reaches the terminal `cancelled`.
    //
    // A run in the DISPATCH-AND-SUSPEND liveness state — `suspended` while still awaiting a dispatched
    // workflow TURN's decision (`awaitingDecisionTaskId` set) — is mid-turn, NOT settled: that
    // `suspended` is the engine's re-drive marker, not a body-emitted sleep/signal suspend. Resolving on
    // it would hand back a half-applied turn (e.g. a sleep whose `wakeAt` the decision hasn't written
    // yet). Wait until the decision lands and clears the marker (a real suspend) or the run goes terminal.
    //
    // `until: 'terminal'` skips settling on a real suspend too — it resolves only on
    // completed/failed/cancelled/dead (the wait behind `MyWorkflow.execute()` outside a workflow).
    const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'dead']);
    const isSettled = (run: WorkflowRun): boolean =>
      opts?.until === 'terminal'
        ? TERMINAL.has(run.status)
        : run.status !== 'pending' &&
          run.status !== 'running' &&
          run.status !== 'cancelling' &&
          !(run.status === 'suspended' && run.awaitingDecisionTaskId !== undefined);
    const toResult = (run: WorkflowRun): RunResult => ({
      runId,
      status: run.status,
      output: run.output,
      error: run.error,
    });
    // Read the caller's filter now: `check` runs later, outside the caller's async context.
    const filter = this.restrictiveFilter();
    return new Promise<RunResult>((resolve, reject) => {
      let done = false;
      let off: () => void = () => {};
      const timer =
        opts?.timeoutMs != null
          ? setTimeout(() => {
              if (done) return;
              done = true;
              if (poller) clearInterval(poller);
              off();
              reject(new Error(`waitForRun(${runId}) timed out after ${opts.timeoutMs}ms`));
            }, opts.timeoutMs)
          : undefined;
      const finish = (run: WorkflowRun): void => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (poller) clearInterval(poller);
        off();
        resolve(toResult(run));
      };
      const fail = (error: unknown): void => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (poller) clearInterval(poller);
        off();
        reject(error);
      };
      const check = (): void => {
        if (done) return;
        void this.store.getRun(runId).then((run) => {
          // Tenancy: a run the caller may not see reads as not found (no status, output or error).
          // A run that does not exist yet keeps the wait going (start-then-wait races).
          if (run && filter && !tenantVisible(run, filter)) {
            fail(new Error(`run ${runId} not found`));
            return;
          }
          if (run && isSettled(run)) finish(run);
        }, fail);
      };
      // Terminal mode also polls: cancelled/dead transitions have no `run.*` lifecycle event to
      // react to (and a resume may happen on ANOTHER instance), so events alone can miss them.
      const poller =
        opts?.until === 'terminal'
          ? (() => {
              const interval = setInterval(check, 250);
              interval.unref?.();
              return interval;
            })()
          : undefined;
      // React only to this run's settling events (not its every step event), and subscribe BEFORE the
      // initial read so a run that settles in between isn't missed.
      off = this.subscribe((ev) => {
        if (
          ev.runId === runId &&
          (ev.type === 'run.completed' || ev.type === 'run.failed' || ev.type === 'run.suspended')
        ) {
          check();
        }
      });
      check();
    });
  }

  /**
   * Resume each run only if this instance can acquire its recovery lease — so when several
   * replicas recover or poll at once, each run is picked up by exactly one of them.
   *
   * A run this instance cannot resume is SKIPPED, not allowed to abort the batch (a run whose workflow
   * stays registered nowhere past `unregisteredWorkflowGraceMs` is dead-lettered instead). The canonical
   * case is skew protection: mid-rolling-deploy a pod leases a run whose workflow it does not have
   * and `resume` throws by design — but the rest of the batch is runs it can drive perfectly well,
   * and every caller here is a recovery sweep. Letting the first such run end the loop means one
   * row stops recovery for the whole deployment, and (since the callers are pollers) sends the
   * rejection into a lifecycle hook. Skipping leaves the run locked only until its lease expires,
   * for a pod that does have the workflow — which is exactly what the skew-protection error asks
   * for. Same posture as `publishEvent`'s per-subscriber isolation.
   */
  /**
   * Run `claimed` (pending runs this instance just leased, read as locked): every turn starts at
   * once, and each re-enters the lease taken for it without reading the run again.
   */
  private async runClaimed(claimed: WorkflowRun[]): Promise<RunResult[]> {
    const turns = claimed.map(async (run): Promise<RunResult | undefined> => {
      if (this.draining) {
        // Drain began after the claim: give the lease back; the run stays for another instance.
        await this.releaseLeaseBestEffort(run.id);
        return undefined;
      }
      this.lockedForTurn.add(run.id);
      this.claimedRuns.set(run.id, run);
      try {
        return await this.resumeImplicit(run.id);
      } catch (error) {
        if (error instanceof WorkflowNotRegistered) {
          const settled = await this.settleUnregistered(run, this.clock()).catch(() => undefined);
          if (settled) return settled;
          if (settled === undefined) this.noteUnroutable(run, this.clock());
          if (this.isStartOnlyHere(run)) return undefined;
        }
        console.error(
          `[nestjs-durable] could not resume run ${run.id} (${run.workflow}@${run.workflowVersion}); leaving it for another instance:`,
          error,
        );
        return undefined;
      } finally {
        this.lockedForTurn.delete(run.id);
        this.claimedRuns.delete(run.id);
      }
    });
    return (await Promise.all(turns)).filter((r): r is RunResult => r !== undefined);
  }

  private async resumeLeased(
    runs: WorkflowRun[],
    nowMs: number = this.clock(),
    onLocked?: (run: WorkflowRun) => Promise<RunResult | undefined>,
  ): Promise<RunResult[]> {
    if (this.draining) return []; // shutting down — don't pick up new runs
    const results: RunResult[] = [];
    for (const run of runs) {
      if (this.draining) break; // drain began mid-batch: lock and start nothing more
      const acquired = await this.store.tryLockRun(
        run.id,
        this.instanceId,
        nowMs + this.leaseMs,
        nowMs,
      );
      if (!acquired) continue;
      if (this.draining) {
        // Drain began while the lock was being taken. Starting the run now would hand `drain()` (which
        // already snapshotted its in-flight set) something it will not wait for, and an exit would
        // strand the lease until it expires. Give the lease back; the run stays for the next instance.
        await this.store.releaseRunLock(run.id);
        break;
      }
      try {
        // A per-run hook (recovery counting / dead-lettering) may settle the run terminally instead.
        const settled = onLocked ? await onLocked(run) : undefined;
        if (!settled) this.lockedForTurn.add(run.id);
        results.push(settled ?? (await this.resumeImplicit(run.id)));
      } catch (error) {
        if (error instanceof WorkflowNotRegistered) {
          const settled = await this.settleUnregistered(run, nowMs).catch(() => undefined);
          if (settled) results.push(settled);
          if (settled === undefined) this.noteUnroutable(run, nowMs);
          if (settled !== undefined || this.isStartOnlyHere(run)) continue;
        }
        // Loud, because a skip is not nothing: the run is still there and still not progressing, and
        // the reason (a version skew, a store that just went away) is the only thing that tells an
        // operator which of those it is.
        console.error(
          `[nestjs-durable] could not resume run ${run.id} (${run.workflow}@${run.workflowVersion}); leaving it for another instance:`,
          error,
        );
      } finally {
        this.lockedForTurn.delete(run.id);
      }
    }
    return results;
  }

  /**
   * Deliver an external signal to the run waiting on `token` and resume it with `payload`.
   * Returns the run result, or null if no run is waiting for that token.
   */
  /**
   * Publish a named event. It does two things, and returns how many runs it touched (the sum):
   *  1. **Resumes** every in-flight run waiting on it via `ctx.waitForEvent(name, { match })` whose
   *     match the payload satisfies (fan-out, vs `signal`'s point-to-point token).
   *  2. **Starts** a fresh run of every workflow registered with `onEvent: [name]`, passing the
   *     payload as input, and of every workflow live workers announce as subscribing to it that this
   *     engine can start by name (see {@link announcedRemoteSubscribers}). Idempotent by `evt:<id>:<workflow>` — pass `opts.id` to dedupe redeliveries
   *     of the same logical event (default: a fresh uuid, so each publish triggers once).
   *
   * Semantics (deliberate — mirrors `signalWithStart`'s reliability contract, so document it exactly):
   * a publish that resumes ≥1 live waiter, OR routes into an `eventBatch` accumulator / starts ≥1
   * subscriber, behaves exactly as above and is NOT buffered — fan-out stays live-only, same as
   * today. A publish that touches NEITHER — no live waiter matched, no subscriber exists/started —
   * buffers ONE copy (via {@link StateStore.bufferEvent}) unless `opts.buffer === false`, so it isn't
   * silently dropped just because nobody happened to be listening yet. That buffered copy is consumed
   * by the FIRST future `ctx.waitForEvent(name, { match })` whose match accepts its payload —
   * point-to-point on redelivery, by design (only one waiter ever gets it, even though the LIVE path
   * above is fan-out) — never by a second, later-registered onEvent subscriber (subscriber starts stay
   * live-only; `opts.id` dedupe applies to those only, unchanged). Right after buffering, this re-checks
   * `listSignalWaiters` ONCE — sandwich parity with `signal`'s own take → buffer → re-check — so a
   * waiter that registers in the sliver between the initial miss and the buffer write is still paired
   * instead of leaving both rows stranded (see `signal`'s interleaving proof; `waitForEvent`'s own
   * post-registration buffer scan is the mirror-image half of this same race).
   */
  async publishEvent(
    name: string,
    payload: unknown,
    opts?: { id?: string; buffer?: boolean },
  ): Promise<number> {
    let touched = 0;
    // Tenancy: a named event is per-tenant. A publisher that can hide rows (`tenant`/`tenantless`)
    // reaches only the waiting runs it may see, and its buffered copy only those runs too.
    const filter = this.restrictiveFilter();
    const reaches = async (runId: string): Promise<boolean> => {
      if (!filter) return true;
      const run = await this.store.getRun(runId);
      return run !== null && tenantVisible(run, filter);
    };
    const waiters = await this.store.listSignalWaiters(eventPrefix(name));
    for (const w of waiters) {
      if (eventMatches(payload, eventMatchOf(w.token)) && (await reaches(w.runId))) {
        await this.signalUnchecked(w.token, payload);
        touched += 1;
      }
    }
    const remote = await this.announcedRemoteSubscribers(name, null);
    if (this.eventTriggers.get(name)?.size || remote.length > 0) {
      const eventId = opts?.id ?? globalThis.crypto.randomUUID();
      const { reached, failed } = await this.startSubscribers(
        name,
        payload,
        (workflow) => `evt:${eventId}:${workflow}`,
        undefined,
        remote,
        undefined,
        this.publishBatchTenant(),
      );
      touched += reached.length;
      for (const { workflow, error } of failed) {
        console.warn(`[nestjs-durable] event ${name}: subscriber ${workflow} not started:`, error);
      }
    }
    // Nobody received it live (no waiter matched, no subscriber exists/started) — buffer ONE copy
    // unless the caller opted out. `touched > 0` covers BOTH the waiter fan-out and the subscriber
    // loop above, matching the "no one received it" condition the semantics doc promises.
    if (touched > 0 || opts?.buffer === false) return touched;
    const bufferedId = globalThis.crypto.randomUUID();
    await this.store.bufferEvent({
      name,
      payload: scopeBufferedEvent(payload, filter ? tenantIdsFor(filter) : undefined),
      id: bufferedId,
      publishedAt: this.clock(),
    });
    // Re-check: a waiter may have registered in the window between the miss above and this buffer
    // write (see the interleaving proof at `signal` — this is the events-side mirror of it). Only the
    // FIRST late-registered matching waiter is considered: only one buffered copy exists, so once a
    // claim attempt below either succeeds or finds the buffer already gone, there is nothing left for
    // any other candidate regardless.
    const lateWaiters = await this.store.listSignalWaiters(eventPrefix(name));
    let lateWaiter: SignalWaiter | undefined;
    for (const w of lateWaiters) {
      if (eventMatches(payload, eventMatchOf(w.token)) && (await reaches(w.runId))) {
        lateWaiter = w;
        break;
      }
    }
    if (!lateWaiter) return touched;
    if (!(await this.store.removeBufferedEvent(bufferedId))) return touched; // claimed elsewhere already
    // `takeSignalWaiter` is safe here even though it deletes ANY row for the token: an event token
    // embeds this ONE `waitForEvent` call's own `runId#seq` (see eventToken in events.ts), so no other
    // registration could ever share it.
    const waiter = await this.store.takeSignalWaiter(lateWaiter.token);
    if (waiter) {
      const settled = await this.deliverSignal(waiter, payload);
      if (settled) touched += 1;
    }
    // If `waiter` is null, that exact registration resolved itself some other way in the interim (most
    // likely its own timeout deadline landing in this same sliver) — the buffered copy is already
    // spent (claimed above), so — mirroring `signal`'s own reclaim precedent — drop it rather than
    // resuming a run a second time or re-buffering for a THIRD, unrelated waiter to pick up later.
    return touched;
  }

  /**
   * The checkpoint a continued breakpoint resolves to: its own, completed, keeping the
   * `breakpoint:<label>` name it parked under and the time it parked, so a timeline still shows it
   * as that breakpoint and how long it waited. `null` for any other waiter, or a breakpoint whose
   * parked checkpoint is gone, which resolves as an ordinary signal.
   */
  private async continuedBreakpoint(
    waiter: SignalWaiter,
    payload: unknown,
  ): Promise<StepCheckpoint | null> {
    if (!isBreakpointToken(waiter.token)) return null;
    const parked = await this.store.getCheckpoint(waiter.runId, waiter.seq);
    if (!parked?.name.startsWith(BREAKPOINT)) return null;
    return {
      ...parked,
      status: 'completed',
      output: payload,
      finishedAt: new Date(),
      parallelGroup: waiter.parallelGroup ?? parked.parallelGroup,
    };
  }

  /**
   * Deliver a signal to an already-known waiter: write its resolving `signal:<token>` checkpoint and
   * resume the run. Shared by {@link signal}'s direct hit, its post-buffer re-check reclaim, and the
   * due-timer reconcile sweep ({@link reconcileSignalWaiter}) — all three resolve a waiter the exact
   * same way.
   */
  private async deliverSignal(
    waiter: SignalWaiter,
    payload: unknown,
    resumeHere = false,
    committed?: () => void,
  ): Promise<RunResult | null> {
    if (isAnyMember(waiter)) return this.deliverToWaitAny(waiter, payload, resumeHere, committed);
    await this.store.saveCheckpoint(
      (await this.continuedBreakpoint(waiter, payload)) ??
        instantCheckpoint({
          runId: waiter.runId,
          seq: waiter.seq,
          name: `signal:${waiter.token}`,
          kind: 'signal',
          output: payload,
          // Carry the awaiting command's fan group (set when a `ctx.gather_children`/`ctx.all` fan-out
          // registered this waiter) onto the resolving `signal:child:<id>` checkpoint, so the dashboard
          // groups the child fan-out vertically instead of rendering it as a sequential chain. Undefined
          // for an ordinary (non-fan) signal/child await.
          parallelGroup: waiter.parallelGroup,
        }),
    );
    committed?.();
    if (await this.fanStillWaiting(waiter, payload)) {
      return { runId: waiter.runId, status: 'suspended' };
    }
    // The caller holds the run's lease (the due-timer reconcile): resume under it, here.
    return (resumeHere ? this.resumeImplicit(waiter.runId) : this.wake(waiter.runId)).catch(
      (err) => {
        if (err instanceof NamespaceMismatch) return null;
        throw err;
      },
    );
  }

  /**
   * Deliver to a waiter that is one condition of a `ctx.waitForAny` (see `wait-any.ts`): settle the
   * wait with this condition through the checkpoint's compare-and-set, then wake the run. A signal
   * that loses — the wait was settled by another condition first, or a timer of the wait came due
   * before it arrived (the timer then wins) — is not consumed: it is sent again on its token, where
   * it is buffered for the next wait (or reaches a waiter registered since).
   */
  private async deliverToWaitAny(
    waiter: SignalWaiter,
    payload: unknown,
    resumeHere: boolean,
    committed?: () => void,
  ): Promise<RunResult | null> {
    const cp = await this.store.getCheckpoint(waiter.runId, waiter.seq);
    const conditions =
      cp && cp.status === 'pending' && isAnyCheckpoint(cp) ? anyConditionsOf(cp) : [];
    const condition = conditions.find((c) => anyConditionToken(c) === waiter.token);
    // A run that ended (cancelled, timed out, deleted) while waiting left its waiters behind: it no
    // longer waits, so the signal is not its to take.
    const run = cp && condition ? await this.store.getRun(waiter.runId) : null;
    if (!cp || !condition || !run || TERMINAL_RUN_STATUSES.includes(run.status)) {
      if (cp && condition) await removeAnyWaiters(this.store, cp);
      await this.redeliverLosingSignal(waiter.token, payload);
      committed?.();
      return null;
    }
    const due = dueTimer(conditions, this.clock());
    const done = due
      ? resolvedAnyCheckpoint(cp, due, null)
      : resolvedAnyCheckpoint(cp, condition, payload);
    const won = await claimAnyCheckpoint(this.store, done);
    if (won) await removeAnyWaiters(this.store, done);
    if (!won || due) await this.redeliverLosingSignal(waiter.token, payload);
    committed?.();
    if (!won) return null;
    return (resumeHere ? this.resumeImplicit(waiter.runId) : this.wake(waiter.runId)).catch(
      (err) => {
        if (err instanceof NamespaceMismatch) return null;
        throw err;
      },
    );
  }

  /**
   * Put back a signal a `waitForAny` condition took but did not win with. A child's completion is
   * kept only where a parent can still consume it, as {@link deliverToParent} decides.
   */
  private async redeliverLosingSignal(token: string, payload: unknown): Promise<void> {
    if (token.startsWith(CHILD_TOKEN_PREFIX)) {
      const childId = token.slice(CHILD_TOKEN_PREFIX.length);
      if (!(await childCompletionNeedsBuffer(this.store, childId, payload))) return;
    }
    await this.deliverOrBuffer(token, payload);
  }

  /**
   * The `ctx.all` join barrier: true when `waiter` was one child of a fan (or of one wave of it)
   * whose siblings are still out, so waking the parent now would only replay the fan and re-suspend.
   * Skipping that wake is what keeps a fan of N children at O(N) work instead of N replays of N items.
   *
   * Safe because the LAST sibling to settle always wakes the parent: each child consumes its own
   * waiter before it asks, so whichever asks last sees none left. A failed child of a failFast fan
   * always wakes it. Anything that is not a `ctx.all` waiter, or a store that cannot answer the
   * question cheaply, wakes the parent as before.
   */
  private async fanStillWaiting(waiter: SignalWaiter, payload: unknown): Promise<boolean> {
    if (!this.store.hasSignalWaiter) return false;
    const fan = fanOfWaiter(waiter);
    if (!fan) return false;
    if (fan.failFast && isFailedCompletion(payload)) return false;
    return this.store.hasSignalWaiter(waiter.runId, fan.waiterPrefix);
  }

  /**
   * Re-drive a run that just suspended on awaited children (a `ctx.all` fan or wave, a `ctx.child`)
   * which, by now, have settled.
   *
   * {@link execute} drops a wake that finds the run's lease held. So if a child settles while the
   * parent is still executing (the turn that dispatched it, or one woken by an earlier child), that
   * wake is spent, and the turn suspends on a snapshot that predates the child. With the `ctx.all`
   * barrier that wake was the only one the fan would get. Nothing would wake the run until the
   * `reconcileMs` sweep, minutes later.
   *
   * Called after the turn released its lease, so any child that settles from here on wakes the run
   * itself. Only re-drives for a group with no waiter left whose checkpoints are all settled, which
   * the next turn is then guaranteed to see — so it cannot loop.
   */
  /**
   * Re-drive a run that just suspended on dispatched remote steps which, by now, have a result.
   *
   * Same race as {@link redriveSettledChildren}, for `ctx.step`: a result landing while the turn
   * that dispatched it still holds the lease has its wake dropped by {@link execute}, and the turn
   * then suspends with nothing left to wake it before the step's redispatch deadline. Called after
   * the lease is released, so any later result wakes the run itself; it only re-drives for a
   * checkpoint that is already settled, which the next turn replays past — so it cannot loop.
   */
  private async redriveSettledSteps(
    runId: string,
    seqs: Set<number>,
    /** Which of `seqs` are settled, when already read (see honorWakeRequests). */
    settled?: Set<number>,
  ): Promise<void> {
    for (const seq of seqs) {
      if (settled ? settled.has(seq) : await this.stepSettled(runId, seq)) {
        // Settled on this instance: its own resume drives the run. Re-driving would replay the
        // body once more, and a workflow body with effects between steps is not free to replay.
        // A settle still in flight here may be the one that wrote it: wait for its answer.
        await this.settlingHere.get(`${runId}:${seq}`);
        if (this.settledHere.has(`${runId}:${seq}`)) return;
        // Take the lease first, like `runOne`. The result's own resume may already hold it, and
        // `execute` lets this instance re-enter its own lease, so resuming without it would run a
        // second, concurrent turn of the run. Whichever turn holds it replays the settled step.
        const nowMs = this.clock();
        if (!(await this.store.tryLockRun(runId, this.instanceId, nowMs + this.leaseMs, nowMs))) {
          return;
        }
        const run = await this.store.getRun(runId);
        if (run?.status !== 'suspended') {
          await this.store.releaseRunLock(runId);
          return;
        }
        await this.resumeImplicit(runId);
        return;
      }
    }
  }

  /** Whether the step at `seq` is settled: a `COUNT` when the store has one, else its checkpoint. */
  private async stepSettled(runId: string, seq: number): Promise<boolean> {
    if (this.store.countCheckpoints) {
      return (await this.store.countCheckpoints(runId, seq, seq, ['completed', 'failed'])) > 0;
    }
    const cp = await this.store.getCheckpoint(runId, seq);
    return cp?.status === 'completed' || cp?.status === 'failed';
  }

  /**
   * {@link redriveSettledSteps} for a step fan: once the turn that suspended on it released its lease,
   * re-drive the run if no step of the fan is still `pending` — the last result landed on another
   * instance while this one held the lease, and its wake was dropped there. A fan whose barrier this
   * instance opened is skipped, for the reason {@link settledHere} gives.
   */
  private async redriveSettledStepFans(
    runId: string,
    fans: { from: number; to: number }[],
  ): Promise<void> {
    for (const fan of fans) {
      if (this.stepFansFiredHere.has(`${runId}:${fan.from}`)) continue;
      if (await this.stepFanHasPending(runId, fan.from, fan.to)) continue;
      const nowMs = this.clock();
      if (!(await this.store.tryLockRun(runId, this.instanceId, nowMs + this.leaseMs, nowMs))) {
        return;
      }
      const run = await this.store.getRun(runId);
      if (run?.status !== 'suspended') {
        await this.store.releaseRunLock(runId);
        return;
      }
      await this.resumeImplicit(runId);
      return;
    }
  }

  /**
   * Deliver the outcome of every awaited child that already finished but whose completion never
   * reached this run, into `checkpoints` (this turn's snapshot) and the store.
   *
   * A child persists its terminal status first and tells its parent after ({@link notifyParent}). A
   * crash, a scale-down or a store error between the two leaves the parent's `running` placeholder
   * and `child:<id>` waiter behind for a child that is done, and nothing else would ever settle
   * them: the parent's reconcile wake replays straight back to the same wait. So each turn looks up
   * the children of its `running` placeholders (one batched read per 500) and settles the finished
   * ones exactly as the child's own notification would have: the `signal:child:<id>` checkpoint
   * with the child's completion, then the waiter removed. A notification arriving late writes the
   * same checkpoint and finds no waiter. Best effort: a store error leaves the rest to the next turn.
   */
  private async deliverFinishedChildren(
    runId: string,
    checkpoints: StepCheckpoint[],
  ): Promise<void> {
    const awaited: AwaitedChild[] = [];
    for (const cp of checkpoints) {
      if (cp.kind !== 'signal' || cp.status !== 'running') continue;
      if (!cp.name.startsWith(CHILD_SIGNAL_PREFIX)) continue;
      awaited.push({
        childId: cp.name.slice(CHILD_SIGNAL_PREFIX.length),
        seq: cp.seq,
        parallelGroup: cp.parallelGroup,
      });
    }
    await this.settleFinishedChildren(runId, awaited, checkpoints);
  }

  /**
   * {@link deliverFinishedChildren} for a remote workflow, whose awaited children (`startChild`
   * commands) leave a `child:<id>` waiter but no placeholder checkpoint: the run's own waiters say
   * which children it is waiting on. One indexed read per turn of a remote run.
   */
  private async deliverFinishedChildWaiters(
    runId: string,
    checkpoints: StepCheckpoint[],
  ): Promise<void> {
    let waiters: SignalWaiter[];
    try {
      waiters = await listSignalWaitersOfRuns(this.store, [runId]);
    } catch {
      return;
    }
    const settled = new Set(
      checkpoints.filter((cp) => cp.status === 'completed').map((cp) => cp.seq),
    );
    const awaited = waiters
      // A `waitForAny` child condition settles through the wait's own checkpoint, never this one.
      .filter((w) => w.token.startsWith('child:') && !settled.has(w.seq) && !isAnyMember(w))
      .map((w) => ({
        childId: w.token.slice('child:'.length),
        seq: w.seq,
        parallelGroup: w.parallelGroup,
      }));
    await this.settleFinishedChildren(runId, awaited, checkpoints);
  }

  /**
   * Settle every child in `awaited` that has finished: its `signal:child:<id>` checkpoint with the
   * child's completion, then its waiter removed, exactly as the child's own notification does, and
   * the checkpoint put into `checkpoints`. Children are read in batches of 500.
   */
  private async settleFinishedChildren(
    runId: string,
    awaited: AwaitedChild[],
    checkpoints: StepCheckpoint[],
  ): Promise<void> {
    if (awaited.length === 0) return;
    try {
      // A child whose read failed is left to the next turn; the others settle now.
      const { runs: children } = await readRunsByIds(
        this.store,
        awaited.map((a) => a.childId),
      );
      const finished = awaited.flatMap((a) => {
        const child = children.get(a.childId);
        const completion = child ? childCompletion(child) : undefined;
        return completion ? [{ ...a, completion }] : [];
      });
      for (let at = 0; at < finished.length; at += DELIVER_CHUNK) {
        await Promise.all(
          finished.slice(at, at + DELIVER_CHUNK).map(async (a) => {
            const settled = instantCheckpoint({
              runId,
              seq: a.seq,
              name: `${CHILD_SIGNAL_PREFIX}${a.childId}`,
              kind: 'signal',
              output: a.completion,
              parallelGroup: a.parallelGroup,
            });
            await this.store.saveCheckpoint(settled);
            await this.store.removeSignalWaiter({
              token: `child:${a.childId}`,
              runId,
              seq: a.seq,
              ...(a.parallelGroup !== undefined ? { parallelGroup: a.parallelGroup } : {}),
            });
            const index = checkpoints.findIndex((cp) => cp.seq === a.seq);
            if (index === -1) checkpoints.push(settled);
            else checkpoints[index] = settled;
          }),
        );
      }
      checkpoints.sort((a, b) => a.seq - b.seq);
    } catch {
      // The next turn looks again.
    }
  }

  private async redriveSettledChildren(runId: string, fan: FanJoin): Promise<void> {
    if (!this.store.hasSignalWaiter) return;
    for (const wait of fan.waits) {
      if (await this.store.hasSignalWaiter(runId, wait.waiterPrefix)) continue;
      const checkpoints = this.store.listCheckpointsByNamePrefix
        ? await this.store.listCheckpointsByNamePrefix(runId, [wait.checkpointPrefix])
        : (await this.store.listCheckpoints(runId)).filter((cp) =>
            cp.name.startsWith(wait.checkpointPrefix),
          );
      if (checkpoints.length > 0 && checkpoints.every((cp) => cp.status === 'completed')) {
        await this.resumeImplicit(runId);
        return;
      }
    }
  }

  /**
   * Deliver an external signal to the run waiting on `token`, resume it with `payload`, and return
   * the run result — or null if no run is (or ends up) waiting for it.
   *
   * Race with the waiter side (`waitForSignal`'s check → `putSignalWaiter` → re-check, same shape in
   * the remote `waitSignal` command): a waiter can register in the sliver between this method's
   * initial `takeSignalWaiter` miss and its `bufferSignal` write, and the naive old flow (buffer and
   * return) would then leave BOTH a buffered payload and a registered waiter sitting in the store with
   * nothing left to pair them — a lost wake, forever suspended.
   *
   * The interleaving proof: the waiter side does check → put → re-check, this side does take → buffer
   * → re-check. Whichever side's SECOND look runs last is guaranteed to observe the other side's
   * write, because it always follows that write in real time:
   *  - If the waiter's `put` lands before this method's first `take`, the take just finds it directly
   *    (the pre-existing, non-racy path).
   *  - If the waiter's `put` lands after this method's `bufferSignal`, our re-check below either sees
   *    it (if `put` also lands before the re-check) or the waiter's OWN post-put re-check sees our
   *    buffer (if `put` lands after our re-check but the waiter hasn't re-checked yet either — its
   *    re-check strictly follows its own put).
   *  - If the waiter's `put` lands between this method's `take` and its re-`take`, the re-check below
   *    catches it.
   * Either way, the destructive `take*` ops (on the waiter row, on the buffer) arbitrate: whichever
   * side actually removes the row is the one that delivers, so a signal is never delivered twice.
   */
  signal(token: string, payload: unknown, opts?: SignalOptions): Promise<RunResult | null> {
    // Tenancy: a signal aimed at a run the caller may not see is dropped as if nothing waited. A
    // `ctx.webhook()` token is exempt: it is a bearer capability handed to an external caller, which
    // never has the run's tenant (the public callback endpoint delivers through here).
    const filter = parseWebhookToken(token) ? undefined : this.restrictiveFilter();
    if (!filter) return this.signalUnchecked(token, payload, opts);
    return this.signalTargetVisible(token, filter).then((visible) =>
      visible ? this.signalUnchecked(token, payload, opts) : null,
    );
  }

  /**
   * False when a run waits on `token` and `filter` may not see it (the tenancy matching rule). A
   * token nobody waits on yet is buffered as before (there is no run to check).
   */
  private async signalTargetVisible(token: string, filter: TenantFilter): Promise<boolean> {
    const waiter = (await this.store.listSignalWaiters(token)).find((w) => w.token === token);
    if (!waiter) return true;
    const run = await this.store.getRun(waiter.runId);
    return !run || tenantVisible(run, filter);
  }

  /** {@link signal} without the tenancy check — the engine's own deliveries. */
  private async signalUnchecked(
    token: string,
    payload: unknown,
    opts?: SignalOptions,
  ): Promise<RunResult | null> {
    const id = opts?.id;
    if (id === undefined) return this.deliverOrBuffer(token, payload);
    if (!this.store.claimSignalId) {
      throw new Error(
        'engine.signal(..., { id }) needs a store that deduplicates signals (claimSignalId); the bundled stores do',
      );
    }
    // A duplicate sent while this instance still delivers the same id waits for that send: if it
    // fails (and releases the id), the duplicate claims the id and delivers instead of being dropped.
    const key = `${token}\u0000${id}`;
    for (let prior = this.signalIdSends.get(key); prior; prior = this.signalIdSends.get(key)) {
      const sent = await prior.then(
        () => true,
        () => false,
      );
      if (sent) return null;
    }
    const send = this.signalOnce(token, payload, id, opts?.idTtl);
    this.signalIdSends.set(key, send);
    try {
      return await send;
    } finally {
      if (this.signalIdSends.get(key) === send) this.signalIdSends.delete(key);
    }
  }

  /** One deduplicated {@link signal}: claim `id`, then deliver or buffer; a failure forgets the id. */
  private async signalOnce(
    token: string,
    payload: unknown,
    id: string,
    idTtl: SignalOptions['idTtl'],
  ): Promise<RunResult | null> {
    const claimSignalId = this.store.claimSignalId;
    if (!claimSignalId) return null;
    const now = this.clock();
    const ttl = idTtl !== undefined ? parseDuration(idTtl) : this.signalIdTtlMs;
    if (!(await claimSignalId.call(this.store, token, id, now + ttl, now))) return null;
    let committed = false;
    try {
      return await this.deliverOrBuffer(token, payload, () => {
        committed = true;
      });
    } catch (err) {
      // Nothing was delivered or buffered: forget the id, so the sender's retry isn't a duplicate.
      if (!committed) await this.store.releaseSignalId?.(token, id).catch(() => undefined);
      throw err;
    }
  }

  /**
   * {@link signal} without deduplication: deliver to the waiter on `token`, or buffer. `committed`
   * is called once the signal is durably delivered or buffered.
   */
  private async deliverOrBuffer(
    token: string,
    payload: unknown,
    committed?: () => void,
  ): Promise<RunResult | null> {
    const waiter = await this.store.takeSignalWaiter(token);
    if (waiter) return this.deliverSignal(waiter, payload, false, committed);
    // No one was waiting yet — buffer it so the next `waitForSignal(token)` consumes it instead of
    // dropping it (reliable signals; the basis of `signalWithStart`).
    await this.store.bufferSignal(token, payload);
    committed?.();
    // Re-check: a waiter may have registered in the window between the miss above and this buffer
    // write (see the interleaving proof above).
    const lateWaiter = await this.store.takeSignalWaiter(token);
    if (!lateWaiter) return null;
    const reclaimed = await this.store.takeBufferedSignal(token);
    if (!reclaimed) {
      // The waiter side won the race to consume the buffer itself (its own checkpoint+resume already
      // delivered the payload) in the sliver between our takeSignalWaiter and takeBufferedSignal just
      // above. We've already (destructively) taken `lateWaiter` off the store, but there is nothing
      // left to deliver — drop it deliberately rather than resuming the run a second time.
      return null;
    }
    return this.deliverSignal(lateWaiter, reclaimed.payload);
  }

  /**
   * Wake the run parked on `token` with `payload`, if there is one; otherwise do nothing — unlike
   * {@link signal}, it never buffers. For a wake-up whose real payload is ALREADY buffered on the
   * token (an entity op, see `Entities.kick`): a run that isn't parked reads that buffer at its next
   * wait, so there is nothing to keep.
   */
  private async wakeSignalWaiter(token: string, payload: unknown): Promise<RunResult | null> {
    const waiter = await this.store.takeSignalWaiter(token);
    return waiter ? this.deliverSignal(waiter, payload) : null;
  }

  /**
   * Ensure a run exists for `runId`, then deliver a signal to it — atomically race-free thanks to
   * signal buffering: if the run is new (or busy / not yet waiting), the signal is buffered and
   * consumed when it reaches `waitForSignal(token)`. The canonical **durable-entity / accumulator**
   * pattern: one long-lived run per key (the `runId`) that loops on `waitForSignal`, fed events by
   * many `signalWithStart` calls. `start` is idempotent by `runId`, so concurrent callers converge on
   * one run. (Use a per-run `token`, e.g. derived from `runId`, so the signal targets this entity.)
   */
  async signalWithStart(
    workflow: WorkflowRef,
    input: unknown,
    runId: string,
    signal: { token: string; payload?: unknown },
    opts?: StartOptions,
  ): Promise<{ runId: string }> {
    // `start` is overloaded per ref kind (class | string); a `WorkflowRef` union fits neither
    // overload, so resolve to the string overload (the engine handles both at runtime).
    await this.start(workflow as string, input, runId, opts); // idempotent: no-op if run exists
    await this.signal(signal.token, signal.payload);
    return { runId };
  }

  /**
   * Report the result of a `ctx.task(name, …)` back to its run (async completion). The external
   * worker that the task dispatched to calls this when done; the run resumes with `result`. Returns
   * null if no run is waiting on the task (e.g. a duplicate/late delivery) — a safe no-op.
   */
  async completeTask(runId: string, name: string, result: unknown): Promise<RunResult | null> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return null;
    return this.signalUnchecked(`task:${runId}:${name}`, {
      ok: true,
      value: result,
    } satisfies Completion<unknown>);
  }

  /** Report that a `ctx.task` failed — the run resumes and throws a FatalError at the task. */
  async failTask(runId: string, name: string, error: string): Promise<RunResult | null> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return null;
    return this.signalUnchecked(`task:${runId}:${name}`, {
      ok: false,
      error,
    } satisfies Completion<never>);
  }

  /**
   * Notify a parent that's waiting on `runId` as a child of its terminal outcome (the `ctx.child`
   * rendezvous). A no-op when no parent is waiting, so `execute()` can call it on every run without
   * knowing about the child feature.
   */
  private notifyParent(runId: string, completion: Completion<unknown>): void {
    this.inBackground(this.deliverToParent(`child:${runId}`, completion));
    // A fix-and-replay run (`<origin>~retry~<hash>`) is standalone, but its SUCCESS is the
    // origin's outcome for all practical purposes: deliver it on the ORIGIN's token too, so a
    // parent that failed on that child and is retried later consumes this success (buffered or
    // live) instead of waiting on a child nobody re-runs. Failures stay retry-only — a failed
    // fix attempt must not poison the origin's token.
    const at = runId.lastIndexOf('~retry~');
    if (at !== -1 && completion.ok) {
      this.inBackground(this.deliverToParent(`child:${runId.slice(0, at)}`, completion));
    }
  }

  /**
   * {@link signal} a child's completion to its parent, retrying a store error a few times. The child
   * is already persisted terminal, so a failure here would leave the parent waiting on a child that
   * finished; the parent's own turns reconcile that ({@link deliverFinishedChildren}), but only on
   * its next wake. A waiter already taken is delivered to directly on a retry, so the completion is
   * not buffered for a waiter that no longer exists.
   */
  private async deliverToParent(token: string, completion: Completion<unknown>): Promise<void> {
    let waiter: SignalWaiter | null | undefined;
    const cancelled = !completion.ok && completion.code === CHILD_CANCELLED;
    for (let attempt = 1; ; attempt += 1) {
      try {
        if (waiter === undefined) waiter = await this.store.takeSignalWaiter(token);
        if (waiter) {
          // A child cancelled because its parent was (the cancel cascades down) has a parent that
          // is already terminal: nothing to tell it.
          const parent = cancelled ? await this.store.getRun(waiter.runId) : undefined;
          if (parent && TERMINAL_RUN_STATUSES.includes(parent.status)) return;
          await this.deliverSignal(waiter, completion);
          return;
        }
        // No waiter: buffer the completion only for a parent that can still consume it (see
        // childCompletionNeedsBuffer). A root run, a child whose parent settled it already or is
        // gone, would leave a row nothing ever takes. A cancelled child nobody waits on tells no one.
        if (cancelled) return;
        const childId = token.slice(CHILD_TOKEN_PREFIX.length);
        if (!(await childCompletionNeedsBuffer(this.store, childId, completion))) return;
        await this.signalUnchecked(token, completion);
        return;
      } catch (err) {
        if (err instanceof NamespaceMismatch) return;
        if (attempt >= PARENT_NOTIFY_ATTEMPTS || this.draining) return;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, PARENT_NOTIFY_BACKOFF_MS * 4 ** (attempt - 1));
          (timer as { unref?: () => void }).unref?.();
        });
      }
    }
  }

  /**
   * Deferred child start shared by the in-process ctx host and the remote `startChild` command.
   * Deferred (microtask) so a fast child can't reentrantly resume a still-suspending parent. A start
   * that THROWS (unregistered/unroutable workflow, input validation, singleton back-pressure, store
   * failure) must NOT be swallowed: the parent is already suspended on `child:<childId>` (the waiter
   * is put BEFORE start on every path), so a silent drop parks it in suspended-forever, invisibly
   * re-attempting on every recovery wake — a misconfigured remote child looks exactly like a healthy
   * long wait. Instead the failure is delivered to that waiter like a failed child (notifyParent):
   * the parent resumes and fails loudly with the cause. For a fire-and-forget `ctx.startChild`
   * (spawn — no waiter) the completion is buffered; a later join by the same id consumes it and
   * correctly observes the failed start.
   */
  private startChildDeferred(
    workflow: string,
    input: unknown,
    childId: string,
    opts?: StartOptions,
  ): void {
    // Bounded (see `LOCAL_RUN_CONCURRENCY`): a fan's starts queue here instead of all hitting the store
    // at once. A start still queued at shutdown is dropped, not failed: the parent's placeholder
    // remains, and its next turn starts every child that has no run yet.
    this.localWork.submit(`start:${childId}`, async () => {
      if (this.draining) return;
      const started = await this.start(workflow, input, childId, opts).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.notifyParent(childId, {
          ok: false,
          error: `child workflow "${workflow}" failed to start: ${message}`,
        });
        return undefined;
      });
      // `start` is idempotent: a child that already ran and finished under this id is not run again,
      // and its completion found no waiter back then. Its parent's waiter exists now (it is put
      // before the start), so deliver the completion again.
      if (started) this.redeliverFinishedChild(childId, started);
    });
  }

  /** {@link startChildDeferred}: re-deliver the completion of a child `start` found finished. */
  private redeliverFinishedChild(
    childId: string,
    run: Pick<WorkflowRun, 'status' | 'output' | 'error'>,
  ): void {
    const completion = childCompletion(run as WorkflowRun);
    if (completion) this.inBackground(this.deliverToParent(`child:${childId}`, completion));
  }

  /**
   * Cancel a run (e.g. from the dashboard). Returns null if the run does not exist. Pass
   * `{ compensate: true }` to undo the saga first: the suspended run is resumed so its completed
   * steps' compensations run in reverse (visible as `compensate:<step>` events), then it's marked
   * cancelled. Without it, cancellation is immediate (no undo).
   */
  cancel(runId: string, opts?: { compensate?: boolean }): Promise<RunResult | null> {
    if (!this.restrictiveFilter()) return this.cancelUnchecked(runId, opts);
    return this.hidden(runId).then((hidden) => (hidden ? null : this.cancelUnchecked(runId, opts)));
  }

  /** {@link cancel} without the tenancy check — the engine's own cascades and bulk paths. */
  private async cancelUnchecked(
    runId: string,
    opts?: { compensate?: boolean },
  ): Promise<RunResult | null> {
    const run = await this.store.getRun(runId);
    if (!run) return null;
    // Terminal runs are IMMUTABLE: cancelling one is a no-op that echoes its current state. That
    // covers EVERY terminal status — `failed` included (a timed-out run is persisted `cancelled`).
    // It must never rewrite the run (a `failed` run silently becoming `cancelled` loses its real
    // outcome) and must never reach the child cascade below: a finished parent's children can be
    // live, unrelated work — e.g. the next queued chat turn an agent queue already started as a
    // child of the turn that just failed. This also stops the cascade from looping.
    if (TERMINAL_RUN_STATUSES.includes(run.status)) {
      return { runId, status: run.status, output: run.output, error: run.error };
    }
    // Already compensating (status persisted as `cancelling`): idempotent — don't re-queue the resume,
    // and crucially don't fall through to the instant-cancel path below (which would mark `cancelled`
    // and SKIP the in-flight saga undo). A repeat cancel just echoes the in-progress status.
    if (run.status === 'cancelling') {
      return { runId, status: 'cancelling' };
    }
    // Compensating cancel: resume the run with a cancellation pending — replay re-registers the saga,
    // and at the suspension point execute() runs the undo and marks it cancelled. Run that resume in
    // the BACKGROUND so the caller (e.g. an HTTP request) never blocks on replaying the workflow +
    // compensations. `execute` holds the run's lease, so this can't double-run one a live worker owns
    // (its lease acquire fails and it no-ops); the broadcast tells that worker to abort cooperatively.
    if (opts?.compensate && (run.status === 'suspended' || run.status === 'running')) {
      this.cancelRequested.add(runId);
      // Persist `cancelling` so the dashboard/API show "compensation in progress" instead of a
      // misleading `running`/`suspended` while the background undo runs. NON-TERMINAL: the admission
      // gate still counts it and recovery re-drives it on crash (runExecution re-derives the cancel
      // intent from this status), so the cancel is durable; it flips to `cancelled` when the resumed
      // replay finishes compensating.
      await this.store.updateRun(runId, { status: 'cancelling', updatedAt: new Date() });
      run.status = 'cancelling';
      if (this.controlPlane) {
        void this.controlPlane
          .publishControl({ kind: 'cancel', runId, from: this.instanceId })
          .catch(() => undefined);
      }
      queueMicrotask(() => {
        void this.resumeImplicit(runId)
          .then(() => this.notifyCancelled(runId))
          .catch(() => undefined);
      });
      await this.cancelChildren(runId, opts);
      return { runId, status: 'cancelling' };
    }
    const error = { message: 'cancelled' };
    await this.store.updateRun(
      runId,
      await this.withLifecycleMarker(run, { status: 'cancelled', error, updatedAt: new Date() }),
    );
    this.emit({
      type: 'run.failed',
      runId,
      workflow: run.workflow,
      namespace: run.namespace,
      error,
    });
    await this.cancelChildren(runId, opts);
    this.notifyParent(runId, cancelledCompletion(error));
    // Notify local cancel listeners now (a worker on this pod), and broadcast so the instance/worker
    // actually running this run learns of it and can abort cooperatively (the store already records
    // `cancelled`, but a busy worker won't re-read it).
    this.notifyCancelled(runId);
    if (this.controlPlane) {
      void this.controlPlane
        .publishControl({ kind: 'cancel', runId, from: this.instanceId })
        .catch(() => undefined);
    }
    // A cancelled singleton run frees its slot — wake the next gated waiter now (notify-on-release).
    void this.singletons.wakeNext(run).catch(() => undefined);
    return { runId, status: 'cancelled', error };
  }

  /**
   * Bulk-cancel every run matching a filter — e.g. cancel all `order` runs tagged `vip`, or every run
   * whose `tier` search attribute is `free`. The filter is a {@link RunQuery} (workflow / status / tag
   * / search-attribute predicates), so it reuses the same matching the dashboard list uses. Each match
   * is run through {@link cancel}, so the same plumbing applies per run: child cascade, the optional
   * saga `compensate`, local cancel listeners, and the control-plane broadcast that tells the owning
   * worker to abort. Returns one {@link RunResult} per matched run (already-finished matches report
   * their terminal status — `cancel` is a no-op on them, never clobbering a completed/dead run).
   */
  async cancelWhere(
    filter: Omit<RunQuery, 'limit' | 'offset'>,
    opts?: { compensate?: boolean },
  ): Promise<RunResult[]> {
    const runs = await this.store.listRuns(this.scopeRunQuery(filter));
    const results: RunResult[] = [];
    for (const run of runs) {
      const r = await this.cancelUnchecked(run.id, opts);
      if (r) results.push(r);
    }
    return results;
  }

  /**
   * Hard-delete a run and its entire subtree. Unlike {@link cancel} (which marks a run `cancelled`
   * but keeps it as history), delete REMOVES the run and all its rows (checkpoints, signal waiters,
   * search-attribute rows) — it vanishes from {@link getRun} and {@link listRuns}. Use it to purge a
   * finished run whose data is being deleted (e.g. a pipeline run whose result rows are cleared).
   *
   * Cascades depth-first via {@link getRunChildren} so children are gone before the parent (no
   * orphaned child runs). Prefer {@link cancel} first for a live run — deleting one mid-flight orphans
   * its worker (its next checkpoint write fails). Returns the number of runs deleted (0 if absent).
   */
  async deleteRun(runId: string): Promise<number> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return 0;
    return await this.deleteRunUnchecked(runId);
  }

  /** {@link deleteRun} without the tenancy check (its own subtree recursion). */
  private async deleteRunUnchecked(runId: string): Promise<number> {
    const run = await this.store.getRun(runId);
    if (!run) return 0;
    // Collect children BEFORE deleting this run's checkpoints (getRunChildren reads them).
    let deleted = 0;
    for (const childId of await this.runChildrenUnchecked(runId)) {
      deleted += await this.deleteRunUnchecked(childId);
    }
    await this.store.deleteRun(runId);
    return deleted + 1;
  }

  /**
   * Hard-delete EVERY run matching `scope` — plus, by default, each one's whole child subtree — in
   * bounded batches. The "forget this tenant" / "drop this feature's history" operation: where
   * {@link deleteRun} removes one tree you already know the id of, this drains everything a scope
   * selects (`{ namespace: 'acme' }`, `{ tag: 'tenant:acme' }`, `{ workflows: [...] }`, attribute
   * predicates …) through the store API, so no caller has to reach into the `durable_*` tables.
   *
   *  - **Live runs** (not yet terminal) are {@link cancel cancelled} first (plain cancel, no saga
   *    undo), which tells any worker holding one to stop, and then deleted with the rest. Pass
   *    `cancelLive: false` to leave live runs (and live descendants of finished ones) alone and
   *    delete terminal history only.
   *  - **Children** are found through the same parent→child edges as {@link getRunChildren} and deleted
   *    with their root even when they don't match `scope` themselves (children inherit `namespace`,
   *    but not `tags`). `children: false` deletes exactly the matching runs.
   *  - **Batched**: `batchSize` runs (default 500) per round, each round one bulk
   *    {@link StateStore.deleteRuns} (falling back to per-run {@link StateStore.deleteRun}).
   *
   * An EMPTY scope is rejected — it would delete every run in the store. Returns how many runs were
   * deleted (children included).
   */
  async purgeRuns(
    scope: RunScope,
    opts?: { batchSize?: number; cancelLive?: boolean; children?: boolean },
  ): Promise<number> {
    if (!isNonEmptyRunScope(scope)) {
      throw new Error(
        'purgeRuns: refusing an empty scope (it would delete every run) — pass at least one predicate, e.g. { namespace }',
      );
    }
    // The tenancy matching rule narrows what may be purged (a no-op with tenancy off).
    const scoped = this.scopeRunQuery(scope);
    const batchSize = Math.max(1, opts?.batchSize ?? 500);
    const cancelLive = opts?.cancelLive ?? true;
    const withChildren = opts?.children ?? true;
    const statuses = cancelLive ? undefined : [...TERMINAL_RUN_STATUSES];
    let deleted = 0;
    let previous = '';
    for (;;) {
      const batch = await this.store.listRuns({ ...scoped, statuses, limit: batchSize });
      if (batch.length === 0) break;
      const fingerprint = batch.map((r) => r.id).join('\u0000');
      // Every listed run is deleted below, so the next page is new rows — the same page twice means
      // the store is not deleting (a broken adapter); stop instead of spinning forever.
      if (fingerprint === previous) {
        throw new Error('purgeRuns: the store returned the same runs after deleting them');
      }
      previous = fingerprint;
      const known = new Map(batch.map((r) => [r.id, r.status] as const));
      const ids = withChildren
        ? await this.collectSubtrees(batch.map((r) => r.id))
        : batch.map((r) => r.id);
      const doomed: string[] = [];
      const descendants = await getRunsByIds(
        this.store,
        ids.filter((id) => !known.has(id)),
      );
      for (const id of ids) {
        const status = known.get(id) ?? descendants.get(id)?.status;
        if (status === undefined) continue; // already gone
        if (!TERMINAL_RUN_STATUSES.includes(status)) {
          // A live descendant of a finished root: cancel it with the tree, or leave it be.
          if (!cancelLive) continue;
          await this.cancelUnchecked(id).catch(() => undefined);
        }
        doomed.push(id);
      }
      await this.deleteRunIds(doomed);
      deleted += doomed.length;
      if (batch.length < batchSize) break;
    }
    return deleted;
  }

  /**
   * {@link purgeRuns} for one namespace — every run (and child) a tenant/partition owns. Children
   * inherit their parent's namespace, so a namespace purge is complete by construction.
   */
  purgeNamespace(
    namespace: string,
    opts?: { batchSize?: number; cancelLive?: boolean },
  ): Promise<number> {
    return this.purgeRuns({ namespace }, opts);
  }

  /**
   * The given runs plus every descendant, children before parents. Reads a level of the trees at a
   * time: the live waiters and the child-edge checkpoints of all its runs, one statement each.
   */
  private async collectSubtrees(rootIds: string[]): Promise<string[]> {
    const children = new Map<string, Set<string>>();
    let level = [...new Set(rootIds)];
    while (level.length > 0) {
      for (const id of level) children.set(id, new Set());
      const next = new Set<string>();
      for (let at = 0; at < level.length; at += SUBTREE_READ_BATCH) {
        for (const [parent, ids] of await this.childrenOfRuns(
          level.slice(at, at + SUBTREE_READ_BATCH),
        )) {
          for (const id of ids) {
            children.get(parent)?.add(id);
            if (!children.has(id)) next.add(id);
          }
        }
      }
      level = [...next];
    }
    const ordered: string[] = [];
    const seen = new Set<string>();
    const visit = (id: string): void => {
      if (seen.has(id)) return;
      seen.add(id);
      for (const child of children.get(id) ?? []) visit(child);
      ordered.push(id); // post-order: children first
    };
    for (const id of rootIds) visit(id);
    return ordered;
  }

  /** The children of each of `parents` (see {@link runChildrenUnchecked}), read together. */
  private async childrenOfRuns(parents: string[]): Promise<Map<string, string[]>> {
    const readMany = this.store.listCheckpointsByNamePrefixOfRuns;
    const out = new Map<string, string[]>();
    if (!readMany) {
      for (const id of parents) out.set(id, await this.runChildrenUnchecked(id));
      return out;
    }
    // A parent awaiting a `ctx.all` has a waiter per child.
    const waiters = byRunId(await listSignalWaitersOfRuns(this.store, parents));
    const checkpoints = byRunId(await readMany.call(this.store, parents, CHILD_EDGE_PREFIXES));
    for (const id of parents) {
      const ids = new Set(awaitedChildrenOf(waiters.get(id) ?? []));
      for (const child of childIdsOf(checkpoints.get(id) ?? [])) ids.add(child);
      out.set(id, [...ids]);
    }
    return out;
  }

  /** Bulk-delete through the store's `deleteRuns`, or one `deleteRun` per id when it has none. */
  private async deleteRunIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    if (this.store.deleteRuns) {
      await this.store.deleteRuns(ids);
      return;
    }
    for (const id of ids) await this.store.deleteRun(id);
  }

  /**
   * Cascade cancellation to a run's children — both awaited (`ctx.child`, found via its live
   * `child:<id>` waiter) and fire-and-forget (`ctx.startChild`, found via its `spawn:<id>`
   * checkpoint). Recursive, so a whole subtree is cancelled; the terminal guard in `cancel` stops it
   * at finished / already-cancelled runs (no loops, no re-cancel).
   *
   * Two callers, deliberately the same walk: an explicit {@link cancel}, and {@link sweepTimeouts}
   * when a parent hits its `executionTimeout` — a timed-out parent's subtree dies the same way an
   * explicitly cancelled one's does, or the children are orphans nobody is holding a reference to.
   */
  private async cancelChildren(
    parentRunId: string,
    opts?: { compensate?: boolean },
  ): Promise<void> {
    for (const id of await this.runChildrenUnchecked(parentRunId)) {
      // A child started with `parentClose: 'abandon'` outlives its parent, a cancelled one included.
      const child = await this.store.getRun(id).catch(() => null);
      if (child?.tags?.includes(`${PARENT_CLOSE_TAG_PREFIX}abandon`)) continue;
      await this.cancelUnchecked(id, opts).catch(() => undefined);
    }
  }

  /**
   * Apply the `parentClose` policies a parent's turn recorded (see {@link ChildCallOptions.parentClose})
   * when that parent completes or fails; forget them when it suspends (its next turn, here or on
   * another instance, records them again). Local events only: this is the instance that ran the turn.
   */
  private settleParentClose(event: EngineEvent): void {
    if (
      event.type !== 'run.completed' &&
      event.type !== 'run.failed' &&
      event.type !== 'run.suspended'
    ) {
      return;
    }
    const intents = this.parentCloseIntents.get(event.runId);
    if (!intents) return;
    this.parentCloseIntents.delete(event.runId);
    if (event.type === 'run.suspended') return;
    for (const [childId, policy] of intents) {
      if (policy === 'abandon') continue;
      // Deferred like every child mutation from a turn; `cancel` is a no-op on a finished child.
      queueMicrotask(
        () =>
          void this.cancelUnchecked(childId, { compensate: policy === 'cancel' }).catch(
            () => undefined,
          ),
      );
    }
  }

  /**
   * The ids of the runs a run spawned — both awaited (`ctx.child`) and fire-and-forget
   * (`ctx.startChild`, found via its `spawn:<id>` checkpoint). The canonical parent→children edge,
   * used for both cancellation cascades and the dashboard run-tree.
   *
   * An awaited child is discovered two ways, because the live `child:<id>` waiter only exists WHILE
   * the parent is suspended on it: the waiter resolves and is consumed the moment the child settles,
   * so a completed parent (or a completed awaited child) would otherwise drop out of the tree. The
   * `signal:child:<id>` checkpoint (the placeholder written when the parent first awaits the child,
   * overwritten as completed/failed when it settles) persists across completion, so we read both and
   * dedupe — the edge stays stable for a finished run, not just a live one. A settled `ctx.all`
   * group folded into one `fan:` checkpoint stands for every child in it.
   */
  /** The children `parentRunId` is awaiting right now, read off its own live `child:` waiters. */
  private async awaitedChildIds(parentRunId: string): Promise<string[]> {
    return awaitedChildrenOf(await listSignalWaitersOfRuns(this.store, [parentRunId]));
  }

  /** The child runs of `parentRunId`; empty for a parent the caller may not see. */
  async getRunChildren(parentRunId: string): Promise<string[]> {
    if (this.restrictiveFilter() && (await this.hidden(parentRunId))) return [];
    return this.runChildrenUnchecked(parentRunId);
  }

  /** {@link getRunChildren} without the tenancy check (the engine's own subtree walks). */
  private async runChildrenUnchecked(parentRunId: string): Promise<string[]> {
    const childIds = new Set(await this.awaitedChildIds(parentRunId));
    // Targeted read: only the child-edge checkpoints, not the whole history. Falls
    // back to a full listCheckpoints + in-JS prefix scan for a custom store that omits the method.
    const prefixes = CHILD_EDGE_PREFIXES;
    const childCheckpoints = this.store.listCheckpointsByNamePrefix
      ? await this.store.listCheckpointsByNamePrefix(parentRunId, prefixes)
      : (await this.store.listCheckpoints(parentRunId)).filter((cp) =>
          prefixes.some((p) => cp.name.startsWith(p)),
        );
    for (const id of childIdsOf(childCheckpoints)) childIds.add(id);
    return [...childIds];
  }

  /** The worker groups this engine dispatches to: every registered remote workflow's group, plus any
   *  `extra` the caller declares. Local-step groups (a group consumed by in-process `@Step`
   *  workers, e.g. `pipeline`) aren't derivable from registrations — pass them via `extra` so a group
   *  with backlog and ZERO workers is still reported (the alert case has no heartbeat to discover). */
  knownGroups(extra: string[] = []): string[] {
    const groups = new Set<string>(extra);
    for (const def of this.workflows.values()) {
      if (def.remote?.group) groups.add(def.remote.group);
    }
    return [...groups];
  }

  /** Per-group worker health (queue backlog + live worker heartbeats). Covers {@link knownGroups}
   *  (so a registered group with backlog and ZERO workers still reports — the alert case) UNION the
   *  groups discovered from live heartbeats (so a local-step group like `pipeline`, not derivable
   *  from registrations, shows once its workers beat) UNION this engine's in-process workflows while
   *  the run queue has a live consumer (see {@link inProcessWorkflowHealth}). Empty when no transport
   *  can introspect health (only the BullMQ transport implements `groupHealth`). */
  async workerHealth(extra: string[] = []): Promise<GroupHealth[]> {
    const inProcess = await this.inProcessWorkflowHealth();
    const groups = new Set([
      ...this.knownGroups(extra),
      ...(await this.pool.listWorkerGroups()),
      ...(await this.inflightStepGroups()),
      ...inProcess.groups,
    ]);
    // Classify each group workflow-vs-step from the registry (authoritative — no name heuristic): a
    // group whose base token is a registered workflow serves a `@Workflow` body; anything else (an
    // in-process `@Step`, a remote `handle_*` step) is a step. A LOCAL workflow's queue token is
    // `sanitizeQueueToken(name)`; a REMOTE one (e.g. Python) routes to its `remote.group`, which can
    // differ from the name — so seed the workflow-token set with BOTH.
    const workflowTokens = new Set<string>();
    for (const def of this.workflows.values()) {
      workflowTokens.add(sanitizeQueueToken(def.name));
      if (def.remote?.group) workflowTokens.add(def.remote.group);
    }
    const out: GroupHealth[] = [];
    for (const group of groups) {
      const health = await this.pool.groupHealth(group);
      if (!health) continue;
      const at = group.lastIndexOf('@');
      const baseToken = at === -1 ? group : group.slice(0, at);
      const consumers = inProcess.groups.has(group)
        ? inProcess.consumers
            .filter((c) => !health.liveWorkers.some((w) => w.instanceId === c.instanceId))
            .map((c) => ({ ...c, group }))
        : [];
      out.push({
        ...health,
        liveWorkers: [...health.liveWorkers, ...consumers],
        kind: workflowTokens.has(baseToken) ? 'workflow' : 'step',
      });
    }
    return out;
  }

  /**
   * The workflows this deployment executes IN-PROCESS — registered here with a body, so a run of one
   * is driven by whichever engine instance takes it off the run queue — and the instances consuming
   * that queue right now. Those instances ARE the workers of these workflows, yet they consume no task
   * queue and so never wrote a worker heartbeat: a control plane running its own workflows showed
   * "0 live workers" while it completed runs. Each workflow is reported under the token a worker
   * serving it would use (`tenantGroup(name, namespace)`), with the run-queue consumers as its live
   * workers. The engine's internal `__` workflows are left out.
   *
   * Nothing when no run-queue consumer is live (a transport that cannot report one, or no driving
   * instance): the workflows are not served by anything the transport can see, and claiming a worker
   * for them would hide a starved queue.
   */
  private async inProcessWorkflowHealth(): Promise<{
    groups: Set<string>;
    consumers: WorkerHeartbeat[];
  }> {
    const groups = new Set<string>();
    for (const def of this.workflows.values()) {
      // `__`-prefixed: the engine's own machinery (event accumulators, entities), not user workflows.
      if (def.remote || def.hasBody === false || def.name.startsWith('__')) continue;
      groups.add(tenantGroup(sanitizeQueueToken(def.name), this.namespace));
    }
    // Nothing to report them under (a pure step worker, a remote-only plane): skip the Redis read.
    if (groups.size === 0) return { groups, consumers: [] };
    const consumers = await this.pool
      .liveRunConsumers({ namespace: this.namespace })
      .catch(() => [] as WorkerHeartbeat[]);
    if (consumers.length === 0) groups.clear();
    return { groups, consumers };
  }

  /**
   * What workflows the LIVE fleet announces it can execute — the deployment-wide registry a picker
   * ("call this existing workflow") needs, and the one question this engine's own registry cannot
   * answer. {@link workflowBody} answers only for this process, and a missing body is ambiguous: it
   * means "not registered here", but equally "registered via {@link registerRemote} against another
   * SDK" or "a group resolved by convention against a worker". An inferred answer would therefore
   * differ per replica. This one does not: every pod folds the same published announcements.
   *
   * Scoped like every other poll surface — an engine WITH a `namespace` sees only workers in it, and
   * an operator (namespace unset) sees the whole deployment ("ver tudo = ausência de namespace"). A
   * descriptor that states no namespace is `default`, matching how a single-tenant fleet publishes.
   *
   * Cost: one advertisement scan per CALL, on demand. Nothing is added to the poll loop and nothing
   * is retained — no pod holds a table of the fleet's registrations. Empty when no transport can
   * introspect the advertisement keyspace (a pure in-process transport advertises nothing).
   *
   * Workflows only, and deliberately: see the "steps are out of scope" note in `handshake/announced`.
   */
  /**
   * Adopt the schedules tenant apps announce (their `schedules` module option, carried on their live
   * workers' descriptors) as persisted schedules, and withdraw the ones an app stopped announcing.
   * The control plane's timer poll calls it; {@link ScheduleClient.tick} fires them.
   *
   * Per app (the namespace its announcement's verified `tenant` maps to, as for a start-run): the
   * schedules announced by its live workers, where two workers disagree on a key the one that
   * started last (its deploy is the newer one) wins. An app with no live worker that states its
   * schedules is left alone, so its schedules keep firing into runs that wait for a worker. See
   * {@link ScheduleClient.syncAnnounced} for the reconciliation rule and `graceMs` (default 10
   * minutes). A namespaced engine adopts only its own namespace's. Nothing without a store that
   * persists schedules or a transport that reads worker descriptors.
   */
  async syncAnnouncedSchedules(
    opts: { graceMs?: number; nowMs?: number } = {},
  ): Promise<Map<string, AnnouncedScheduleSync>> {
    const out = new Map<string, AnnouncedScheduleSync>();
    if (!this.schedules.supported) return out;
    const byNamespace = new Map<string, { startedAt: number; items: AnnouncedSchedule[] }[]>();
    for (const descriptor of await this.pool.readAllWorkerDescriptors()) {
      const announced = descriptor.schedules;
      if (!announced || typeof announced.tenant !== 'string' || !Array.isArray(announced.items)) {
        continue;
      }
      let verified: VerifiedTenant | null;
      try {
        verified = await verifyWireTenant(announced.tenant, this.verifyTenant);
      } catch {
        verified = null;
      }
      const tenant = verified?.tenant ?? null;
      if (tenant === null) {
        if (!this.rejectedScheduleTenants.has(descriptor.instanceId)) {
          this.rejectedScheduleTenants.add(descriptor.instanceId);
          console.warn(
            `[nestjs-durable] ignored the schedules worker ${descriptor.instanceId} announces: invalid or unauthorized tenant token`,
          );
        }
        continue;
      }
      const namespace = poolNamespace(tenant) ?? 'default';
      if (this.namespace !== undefined && namespace !== this.namespace) continue;
      const list = byNamespace.get(namespace) ?? [];
      list.push({ startedAt: Number(descriptor.startedAt) || 0, items: announced.items });
      byNamespace.set(namespace, list);
    }
    for (const [namespace, announcers] of byNamespace) {
      const items = new Map<string, AnnouncedSchedule>();
      // Newest process first: on a key two deploys disagree on, the newer deploy's definition wins.
      for (const { items: list } of announcers.sort((a, b) => b.startedAt - a.startedAt)) {
        for (const item of list) {
          if (item && typeof item.key === 'string' && !items.has(item.key)) {
            items.set(item.key, item);
          }
        }
      }
      const result = await this.schedules.syncAnnounced(namespace, [...items.values()], {
        graceMs: opts.graceMs ?? DEFAULT_ANNOUNCED_SCHEDULE_GRACE_MS,
        ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
      });
      for (const { key, error } of result.invalid) {
        console.warn(
          `[nestjs-durable] app "${namespace}" announces schedule "${key}", which cannot be adopted: ${error}`,
        );
      }
      out.set(namespace, result);
    }
    return out;
  }

  async announcedWorkflows(): Promise<AnnouncedWorkflow[]> {
    return (await this.workflowDirectory()).workflows;
  }

  /**
   * {@link announcedWorkflows}, plus the thing a list of workflows can never say: why it is the
   * length it is. See {@link WorkflowDirectory} for the three states an empty array used to collapse
   * into one — "nobody asked", "nothing is live", and the partition mismatch that reads exactly like
   * the second from the caller's side.
   *
   * Two live reads, both on demand and neither retained: the descriptor advertisement (what workers
   * SAY they serve) and the heartbeat keyspace (what is demonstrably consuming a queue right now).
   * The second is why a worker on an SDK too old to publish a descriptor appears here at all — it
   * beats and never describes itself, and reading only descriptors reported such a fleet as empty
   * while `resolveRemoteByConvention`, a few lines away in this same class, was routing calls to it
   * off those very keys. Two answers out of one Redis, disagreeing. Now they agree, and the entry
   * says which of the two kinds of evidence it rests on rather than flattening them together.
   */
  async workflowDirectory(): Promise<WorkflowDirectory> {
    return buildWorkflowDirectory({
      descriptors: await this.pool.readAllWorkerDescriptors(),
      heartbeats: await this.pool.readAllWorkerHeartbeats(),
      namespace: this.namespace,
      supported: this.pool.introspectsFleet,
      sanitize: sanitizeQueueToken,
    });
  }

  /**
   * The routing groups of every in-flight run's still-`pending` remote step — the queues where work is
   * dispatched and awaiting a worker. Folded into {@link workerHealth} so a step waiting on a group
   * that is NEITHER a registration NOR heartbeating (the exact shape of a run stuck on an offline
   * tenant pool) still reports its backlog: without this the health scan can't "see" that queue, and
   * the dashboard shows the run as running instead of no-worker. Only the BullMQ transport introspects
   * health, so on any other transport this is harmless (the groups just resolve to no `groupHealth`).
   *
   * Cost: one read on a store with {@link StateStore.listPendingStepGroups}, else one `listRuns` over
   * the non-terminal runs plus a checkpoint read each. Scoped to `running`/`suspended`/`blocked` (a `pending` run has dispatched no
   * step yet) and deduped to distinct groups.
   */
  private async inflightStepGroups(): Promise<string[]> {
    const statuses: RunStatus[] = ['running', 'suspended', 'blocked'];
    if (this.store.listPendingStepGroups) return this.store.listPendingStepGroups(statuses);
    const inflight = await this.store.listRuns({ statuses });
    const groups = new Set<string>();
    for (const run of inflight) {
      for (const cp of await this.store.listCheckpoints(run.id)) {
        if (cp.kind === 'remote' && cp.status === 'pending' && cp.workerGroup) {
          groups.add(cp.workerGroup);
        }
      }
    }
    return [...groups];
  }

  /**
   * Whether a streamed step event comes from the turn its run awaits. A dispatched turn that went
   * quiet past the silence window is dispatched again, but its first worker may still be replaying it
   * and streaming its steps; written unchecked, those would put a stale turn's output under the live
   * turn's checkpoint. An event without a `taskId` (a worker from before the field) is kept.
   */
  private async stepEventFromAwaitedTurn(event: WorkflowStepEvent): Promise<boolean> {
    if (event.taskId === undefined) return true;
    const run = await this.store.getRun(event.runId);
    if (!run) return false;
    return awaitsDecision(run, { taskId: event.taskId });
  }

  /**
   * Persist a streamed local-step lifecycle event from a remote workflow worker (see
   * {@link WorkflowStepEvent}). A Python `@workflow` runs its `ctx.step`s inline over one turn that
   * can last minutes; the worker streams each step's start/finish so the engine checkpoints it LIVE —
   * a step shows `running` the moment its body begins, then resolves to `completed`/`failed` with its
   * real wall-clock window and sub-process events — instead of every step appearing at once when the
   * turn ends. The turn's final `recordStep` command re-persists the same (runId, seq) checkpoint
   * idempotently, so this is purely additive observability and never changes the run's outcome.
   */
  private async persistStepEvent(event: WorkflowStepEvent): Promise<void> {
    if (!(await this.stepEventFromAwaitedTurn(event))) return;
    const startedAt = new Date(event.startedAt);
    if (event.phase === 'running') {
      await this.store.saveCheckpoint(
        stepCheckpoint({
          runId: event.runId,
          seq: event.seq,
          name: event.name,
          kind: 'local',
          status: 'running',
          events: event.events,
          attempts: 1,
          enqueuedAt: startedAt,
          startedAt,
          finishedAt: startedAt, // placeholder until the step settles
          parallelGroup: event.parallelGroup,
        }),
      );
      this.emit({
        type: 'step.started',
        runId: event.runId,
        seq: event.seq,
        name: event.name,
        kind: 'local',
      });
      return;
    }
    const failed = event.phase === 'failed';
    await this.store.saveCheckpoint(
      stepCheckpoint({
        runId: event.runId,
        seq: event.seq,
        name: event.name,
        kind: 'local',
        status: failed ? 'failed' : 'completed',
        output: failed ? undefined : event.output,
        error: failed ? event.error : undefined,
        events: event.events,
        attempts: 1,
        enqueuedAt: startedAt,
        startedAt,
        finishedAt: event.finishedAt != null ? new Date(event.finishedAt) : new Date(),
        parallelGroup: event.parallelGroup,
      }),
    );
    this.emit({
      type: failed ? 'step.failed' : 'step.completed',
      runId: event.runId,
      seq: event.seq,
      name: event.name,
      kind: 'local',
      output: failed ? undefined : event.output,
      error: failed ? event.error : undefined,
    });
  }

  /**
   * Record that an attempt of a dispatched step began on a worker (see {@link StepStart} and
   * {@link applyStepStart}): the step's `startedAt` becomes the attempt's start while it runs, and a
   * second start of an attempt (its first worker died, or its job was redelivered as stalled) counts
   * as a new attempt with an `interrupted` event on the trail. Observability only: a start that loses
   * a race with the step's result, or any store error, records nothing and never fails the delivery.
   */
  private async recordStepStart(start: StepStart): Promise<void> {
    try {
      let cp: StepCheckpoint | null;
      if (this.store.recordStepStart) {
        cp = await this.store.recordStepStart(start);
      } else {
        cp = applyStepStart(await this.store.getCheckpoint(start.runId, start.seq), start);
        if (!cp) return;
        if (this.store.saveCheckpointIfPending) {
          if (!(await this.store.saveCheckpointIfPending(cp))) return;
        } else {
          await this.store.saveCheckpoint(cp);
        }
      }
      if (!cp) return;
      // The trail events the start added, live: `step.started` already went out at dispatch.
      const added = cp.events?.filter((e) => e.at === start.startedAt && isStepAttemptEvent(e));
      for (const event of added ?? []) {
        this.emit({
          type: 'step.progress',
          runId: cp.runId,
          seq: cp.seq,
          name: cp.name,
          kind: 'remote',
          event,
        });
      }
    } catch {
      // Best-effort: the result still settles the step, with its own start time.
    }
  }

  /**
   * Announce a local step's body has begun and (as `trackStepStart` says) checkpoint it as `running`,
   * so it's visible in flight rather than appearing only on completion. The checkpoint is a
   * placeholder overwritten by {@link completeStep}/{@link failStep}; it never short-circuits replay
   * (only `completed` does), so a crash mid-body just re-runs the step. The `step.started` event
   * fires regardless — the live SSE view sees the start even with persistence off.
   */
  private async startStep(step: StepRecord, previous?: StepCheckpoint['status']): Promise<void> {
    // A step retried after it failed: its `failed` row is replaced now, as with `true`, since the late
    // marker never writes over a row.
    if (this.trackStepStart === true || (this.trackStepStart !== false && previous === 'failed'))
      await this.store.saveCheckpoint(runningCheckpoint(step));
    else if (this.trackStepStart !== false) this.markStartLater(step, this.trackStepStart.afterMs);
    this.emit({
      type: 'step.started',
      runId: step.runId,
      seq: step.seq,
      name: step.name,
      kind: step.kind,
    });
  }

  /** Local steps whose `running` checkpoint is not written yet, or is being written, by `runId#seq`. */
  private readonly lateStarts = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; writing?: Promise<unknown> }
  >();

  /**
   * Checkpoint a local step `running` once its body has run for `afterMs` (`trackStepStart:
   * { afterMs }`). Never over a row that is there: this instance may have lost the run's lease since
   * the body began (a long pause), and the step may be `completed` by its new owner. Only the store can
   * decide that in one operation, so on a store without {@link StateStore.insertCheckpointIfAbsent}
   * there is no late marker: a read first would leave a window in which the marker replaces a result,
   * and a replay runs the body again. A failed write is only a step not shown in flight.
   */
  private markStartLater(step: StepRecord, afterMs: number): void {
    if (!this.store.insertCheckpointIfAbsent) return;
    const key = `${step.runId}#${step.seq}`;
    const entry: { timer: ReturnType<typeof setTimeout>; writing?: Promise<unknown> } = {
      timer: setTimeout(() => {
        entry.writing = this.insertRunning(step).catch(() => undefined);
      }, afterMs),
    };
    entry.timer.unref?.();
    this.lateStarts.set(key, entry);
  }

  private async insertRunning(step: StepRecord): Promise<void> {
    if (this.isFenced(step.runId)) return;
    await this.store.insertCheckpointIfAbsent?.(runningCheckpoint(step));
  }

  /** The step settled: no `running` checkpoint may be written after its outcome. */
  private async endLateStart(step: StepRecord): Promise<void> {
    const key = `${step.runId}#${step.seq}`;
    const late = this.lateStarts.get(key);
    if (!late) return;
    this.lateStarts.delete(key);
    clearTimeout(late.timer);
    await late.writing;
  }

  /** Checkpoint a finished step and announce it — the two things that must always happen together. */
  private async completeStep(step: StepRecord & { output: unknown }): Promise<void> {
    await this.endLateStart(step);
    await this.store.saveCheckpoint(
      stepCheckpoint({
        runId: step.runId,
        seq: step.seq,
        name: step.name,
        kind: step.kind,
        status: 'completed',
        input: step.input,
        output: step.output,
        events: step.events,
        attempts: step.attempts,
        workerGroup: step.workerGroup,
        enqueuedAt: step.enqueuedAt,
        startedAt: step.startedAt,
        finishedAt: new Date(),
      }),
    );
    this.emit({
      type: 'step.completed',
      runId: step.runId,
      seq: step.seq,
      name: step.name,
      kind: step.kind,
      output: step.output,
      queueMs: step.startedAt.getTime() - step.enqueuedAt.getTime(),
      durationMs: Date.now() - step.startedAt.getTime(),
    });
  }

  /** Checkpoint a step that failed terminally, so the failure point is visible (not just the run). */
  private async failStep(step: StepRecord & { error: StepError }): Promise<void> {
    await this.endLateStart(step);
    await this.store.saveCheckpoint(
      stepCheckpoint({
        runId: step.runId,
        seq: step.seq,
        name: step.name,
        kind: step.kind,
        status: 'failed',
        input: step.input,
        error: step.error,
        events: step.events,
        attempts: step.attempts,
        workerGroup: step.workerGroup,
        enqueuedAt: step.enqueuedAt,
        startedAt: step.startedAt,
        finishedAt: new Date(),
      }),
    );
    this.emit({
      type: 'step.failed',
      runId: step.runId,
      seq: step.seq,
      name: step.name,
      kind: step.kind,
      error: step.error,
      queueMs: step.startedAt.getTime() - step.enqueuedAt.getTime(),
      durationMs: Date.now() - step.startedAt.getTime(),
    });
  }

  /** Admission persists the wait atomically; never overwrite a cancellation after it returns. */
  /**
   * A run's first execution: `pending` -> `running`. A singleton run not yet admitted is stamped
   * {@link SINGLETON_TRACKED_TAG} in the same write, BEFORE it competes for a slot, so a run this
   * replica is about to admit or deny is never mistaken for a holder admitted by a replica older
   * than 0.73 (see `legacySingletonHolders`).
   */
  private async markStarted(run: WorkflowRun, singleton: boolean): Promise<boolean> {
    // Read the fleet's subscriptions while the run executes, so its terminal write (which uses the
    // last read for the lifecycle marker, without waiting) finds a fresh one.
    void this.announcedSubscriptions();
    const tags = singleton ? withSingletonTracked(run.tags) : run.tags;
    const retag = tags !== run.tags;
    // A compare-and-set on `pending`: the run was read before this turn took it, and a cancel (or
    // a delete) landing in between must not be overwritten with `running`, which would resurrect it.
    const started = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      run.id,
      ['pending'],
      { status: 'running', ...(retag ? { tags } : {}), updatedAt: new Date() },
    );
    if (!started) return false;
    run.status = 'running';
    if (retag) run.tags = tags;
    return true;
  }

  private async singletonWaitResult(run: WorkflowRun): Promise<RunResult> {
    const current = await this.store.getRun(run.id);
    // Not when fenced: the lease is another instance's now (see holdExecutionLease).
    if (!this.isFenced(run.id)) {
      this.handOffLease(run.id);
      // By owner: a lease that lapsed unnoticed during the claim is another instance's now.
      await this.store.releaseRunLock(run.id, this.instanceId);
    }
    if (!current) throw new Error(`run ${run.id} was deleted during singleton admission`);
    if (current.status === 'suspended') {
      this.emit({
        type: 'run.suspended',
        runId: current.id,
        workflow: current.workflow,
        namespace: current.namespace,
      });
    }
    return {
      runId: current.id,
      status: current.status,
      output: current.output,
      error: current.error,
    };
  }

  private async execute(run: WorkflowRun, fn: WorkflowFn): Promise<RunResult> {
    // Synchronous fast path (`??` short-circuits) for registered runs — no extra await, so execution
    // timing for the common case is unchanged; only an unregistered (inherited-remote) run awaits.
    const registered =
      this.workflows.get(versionKey(run.workflow, run.workflowVersion)) ??
      (await this.findInheritedRegistration(run)) ??
      (await this.resolveRemoteByConvention(run));
    // Hold the lease for the WHOLE execution — whatever path got us here (leased sweep, a signal, a
    // remote result, a dashboard action). The leased sweeps already own it; the event-driven paths
    // don't, so acquire it here. If another instance owns it, don't double-run. While we run, renew
    // the lease periodically so a long run keeps it (a crashed worker's lease still expires and is
    // reclaimed by periodic recovery).
    const lockNow = this.clock();
    // The wakes this turn answers: it reads the store after they were recorded.
    const reason = this.wakeReasons.get(run.id) ?? { generic: true, fans: new Map() };
    this.wakeReasons.delete(run.id);
    // `run` may have been read while this instance held only a short claim that is now released, or is
    // about to be. So the re-entry is proved against the store, by owner, never read off the snapshot, and
    // a claim in flight is never re-entered: a turn holding nothing runs beside whoever locks next.
    const lockedForTurn = this.lockedForTurn.delete(run.id);
    const reentered =
      run.lockedBy === this.instanceId &&
      (run.lockedUntil ?? 0) > lockNow &&
      (lockedForTurn || (await this.proveOwnLease(run.id, lockNow)));
    if (!reentered) {
      if (
        !(await this.store.tryLockRun(run.id, this.instanceId, lockNow + this.leaseMs, lockNow))
      ) {
        // Only an explicit retry reaches here with a `failed` run (see resumeLoadedRun). A kept wake
        // treats `failed` as final and would drop it, so the retry waits for the lease instead.
        if (run.status === 'failed') {
          const taken = await this.takeLeaseForRetry(run.id);
          if ('result' in taken) return taken.result;
          return this.executeLeased(taken.run, fn, registered);
        }
        return this.keepWakeForHeldLease(run, reason);
      }
    }
    return this.executeLeased(run, fn, registered);
  }

  /**
   * A wake that found `run`'s lease held by another execution: keep it for that execution to honor
   * once it releases the lease, and answer with the run's status as read.
   */
  private keepWakeForHeldLease(run: WorkflowRun, reason: WakeReason): RunResult {
    if (reason.generic) {
      // One generic request per re-check cycle: the wakes that pile up behind one turn share it.
      if (!this.genericWakeRequested.has(run.id)) {
        this.genericWakeRequested.add(run.id);
        this.inBackground(this.requestWakeAfterTurn(run.id, null));
      }
    } else {
      const fans: FanWakeRequest = { fans: [...reason.fans] };
      this.inBackground(this.requestWakeAfterTurn(run.id, fans));
    }
    this.recheckAfterLease(run.id, run.lockedUntil);
    return { runId: run.id, status: run.status };
  }

  /**
   * Take `runId`'s lease for an explicit retry of a `failed` run that found it held: the turn that
   * failed the run has not released it yet, or another instance holds it for a moment. Polls the
   * lease with the usual fenced take ({@link StateStore.tryLockRun}, which also takes over a lease
   * that expired; the old holder's renewal then fences it) until it is free. Returns the run, read
   * under the lease, while it is still `failed`; or the run's state when something else moved it on
   * meanwhile (nothing to retry). Throws when the lease stays held by a live execution for longer
   * than one lease period, or the engine starts draining: the retry is refused, never dropped.
   */
  private async takeLeaseForRetry(
    runId: string,
  ): Promise<{ run: WorkflowRun } | { result: RunResult }> {
    const giveUpAt = Date.now() + this.leaseMs + LEASE_RECHECK_MAX_MS;
    for (;;) {
      const current = await this.store.getRun(runId);
      if (!current) throw new Error(`run ${runId} not found`);
      if (current.status !== 'failed') return { result: this.resultOf(current) };
      const nowMs = this.clock();
      if (await this.store.tryLockRun(runId, this.instanceId, nowMs + this.leaseMs, nowMs)) {
        const fresh = await this.store.getRun(runId);
        if (fresh?.status === 'failed') return { run: fresh };
        await this.releaseLeaseBestEffort(runId);
        return { result: fresh ? this.resultOf(fresh) : await this.echoCurrentStatus(runId) };
      }
      if (this.draining || Date.now() >= giveUpAt) {
        throw new Error(
          `run ${runId} could not be retried: its lease is held by ${current.lockedBy ?? 'another execution'}${
            this.draining ? ' and this engine is draining' : ''
          }; resume it again once that execution settles`,
        );
      }
      const leaseLeft = (current.lockedUntil ?? nowMs) - nowMs;
      const wait = Math.min(RETRY_LEASE_POLL_MS, Math.max(10, leaseLeft + LEASE_RECHECK_SLACK_MS));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  /** `run` as a {@link RunResult}. */
  private resultOf(run: WorkflowRun): RunResult {
    return { runId: run.id, status: run.status, output: run.output, error: run.error };
  }

  /** The body of {@link execute} once this instance holds `run`'s lease. */
  private async executeLeased(
    run: WorkflowRun,
    fn: WorkflowFn,
    registered: RegisteredWorkflow | undefined,
  ): Promise<RunResult> {
    const settledFans = new Map<number, number>();
    this.turnSettledFans.set(run.id, settledFans);
    const held = this.holdExecutionLease(run.id);
    const served = new Set<string>();
    try {
      this.turnServedWakes.set(run.id, served);
      if (registered?.remote) await this.noteServedWakes(run.id);
      // A remote (e.g. Python) workflow is advanced by dispatching workflow tasks, not by running an
      // in-process body — but everything around it (lease, recovery, timers, the resume that lands us
      // here on a step result) is identical, so it branches here under the same lease.
      // Every turn runs in the run's own tenant, read from its row — not from whichever request,
      // timer, signal or recovery sweep happened to drive it.
      const result = await this.inRunTenant(run, () =>
        registered?.remote
          ? this.runRemoteExecution(run, registered)
          : this.runExecution(run, fn, registered),
      );
      // Notify-on-release: a singleton run that just reached a terminal state freed a slot — wake the
      // next gated waiter(s) now instead of waiting for the ~1s retry timer. Fire-and-forget so it
      // never blocks the settling run; the durable timer is still the cross-instance/crash fallback.
      if (
        registered?.singleton &&
        (result.status === 'completed' ||
          result.status === 'failed' ||
          result.status === 'cancelled' ||
          result.status === 'dead')
      ) {
        void this.singletons.wakeNext(run).catch(() => undefined);
      }
      // The lease is released by now: a wake another instance could not deliver during this turn
      // runs the next one.
      if (result.status === 'suspended') {
        const awaited = this.awaitedAfterTurn.get(run.id);
        this.awaitedAfterTurn.delete(run.id);
        this.inBackground(this.honorWakeRequests(run.id, settledFans, served, awaited));
      } else if (TERMINAL_RUN_STATUSES.includes(result.status)) {
        this.inBackground(
          this.listWakeRequests(run.id).then((kept) => this.dropWakeRequests(kept)),
        );
      }
      return result;
    } finally {
      held.stop();
      if (this.turnSettledFans.get(run.id) === settledFans) this.turnSettledFans.delete(run.id);
      if (this.turnServedWakes.get(run.id) === served) this.turnServedWakes.delete(run.id);
      this.wakesAtLease.delete(run.id);
      this.awaitedAfterTurn.delete(run.id);
    }
  }

  /**
   * Keep a wake that found `runId`'s lease held by a turn executing elsewhere, durably, so that turn
   * runs again once it ends instead of suspending on a snapshot that predates what the wake brought
   * (a signal, a child's completion). The request is a buffered event under a name no workflow waits
   * on. It stays until a turn that started after it has settled: the holder looks at it after it
   * releases the lease ({@link honorWakeRequests}), and the turn that serves it drops it.
   *
   * Written first and looked at second, against a holder that releases first and looks second:
   * whichever look runs last sees the other side's write. So when the run is no longer executing by
   * the time this re-reads it, the holder may have looked already, and this side wakes the run
   * itself once the lease is free ({@link retryDroppedWake}). While the holder still runs, the run is
   * made due when the holder's lease runs out, so a holder that goes down before it settles leaves
   * the run to any instance's timer poll; a holder that settles sets the run's timer itself.
   */
  private async requestWakeAfterTurn(runId: string, request: FanWakeRequest | null): Promise<void> {
    const id = globalThis.crypto.randomUUID();
    await this.store.bufferEvent({
      name: wakeRequestToken(runId),
      payload: request,
      id,
      publishedAt: this.clock(),
    });
    const run = await this.store.getRun(runId);
    // Gone (deleted or pruned meanwhile) or finished: no turn will serve the request.
    if (!run || TERMINAL_RUN_STATUSES.includes(run.status)) {
      await this.store.removeBufferedEvent(id);
      return;
    }
    // A first turn runs `running`: the holder looks once it ends, and orphan recovery covers it.
    if (run.status === 'running') return;
    if (run.lockedBy !== undefined && run.lockedBy !== this.instanceId) {
      await this.makeDueBy(runId, (run.lockedUntil ?? this.clock()) + LEASE_RECHECK_SLACK_MS);
      return;
    }
    this.recheckAfterLease(runId, run.lockedUntil);
  }

  /**
   * After a turn that suspended released its lease: drop the wakes it served, and run again if a
   * wake was kept for it meanwhile, unless every such wake was a fan wake this turn already saw: it
   * read that fan with nothing in flight, at least as far as the batch that opened its barrier.
   * The run is made due before it is woken, so if this instance goes down before that turn runs,
   * the timer poll of another instance runs it once this instance's hold on it would have lapsed.
   */
  private async honorWakeRequests(
    runId: string,
    settledFans: Map<number, number>,
    served: Set<string>,
    awaited?: Set<number>,
  ): Promise<void> {
    let kept: KeptWake[];
    const look = this.store.listEventIdsAndSettledSeqs;
    if (look) {
      // One read for both looks: the wakes kept for the run, and the dispatched steps the turn
      // waits on that settled meanwhile (see redriveSettledSteps).
      const seqs = awaited ? [...awaited] : [];
      const { eventIds, settledSeqs } = await look.call(
        this.store,
        wakeRequestToken(runId),
        WAKE_REQUEST_SCAN,
        runId,
        seqs,
      );
      if (awaited && awaited.size > 0) {
        this.inBackground(this.redriveSettledSteps(runId, awaited, new Set(settledSeqs)));
      }
      if (eventIds.length === 0) return;
      if (eventIds.every((id) => served.has(id))) {
        await this.dropWakeRequests(eventIds.map((id) => ({ id, payload: null })));
        return;
      }
      kept = await this.listWakeRequests(runId);
    } else {
      if (awaited && awaited.size > 0) this.inBackground(this.redriveSettledSteps(runId, awaited));
      kept = await this.listWakeRequests(runId);
    }
    const seen = (request: KeptWake) => wakeSeen(request, settledFans, served);
    const needed = kept.filter((request) => !seen(request));
    await this.dropWakeRequests(kept.filter(seen));
    if (needed.length === 0) return;
    await this.makeDueBy(runId, this.clock() + this.leaseMs);
    await this.wake(runId).catch((err) => {
      if (!(err instanceof NamespaceMismatch)) throw err;
    });
  }

  /** The wake requests kept for `runId`. */
  private async listWakeRequests(runId: string): Promise<KeptWake[]> {
    const kept = await this.store.listBufferedEvents(wakeRequestToken(runId), WAKE_REQUEST_SCAN);
    return kept.map((request) => ({ id: request.id, payload: request.payload }));
  }

  /** Delete `requests`. */
  private async dropWakeRequests(requests: KeptWake[]): Promise<void> {
    await Promise.all(requests.map((request) => this.store.removeBufferedEvent(request.id)));
  }

  /**
   * Record, for the turn executing `runId` here, the wakes kept for the run so far. Called before the
   * turn reads the run's state, so the turn serves them: they are dropped once it has settled, and
   * until then stay for whoever runs the run next.
   */
  private async noteServedWakes(runId: string): Promise<void> {
    const served = this.turnServedWakes.get(runId);
    if (!served) return;
    const atLease = this.wakesAtLease.get(runId);
    if (atLease) {
      // Read with the lease this turn holds, before the turn reads the run's state.
      this.wakesAtLease.delete(runId);
      for (const id of atLease) served.add(id);
      return;
    }
    for (const request of await this.store.listBufferedEvents(
      wakeRequestToken(runId),
      WAKE_REQUEST_SCAN,
    )) {
      served.add(request.id);
    }
  }

  /**
   * Right after a turn of `runId` wrote its suspension, while it still holds the lease: if a wake
   * was kept for the run during the turn that the turn did not see, keep the run due when the lease
   * runs out. The suspension overwrote the timer the instance keeping the wake set, and this instance
   * may go down before it looks at the wake once it has released the lease.
   */
  private async keepDueForKeptWakes(runId: string): Promise<void> {
    const served = this.turnServedWakes.get(runId);
    if (!served) return;
    const settledFans = this.turnSettledFans.get(runId) ?? new Map<number, number>();
    const kept = await this.listWakeRequests(runId);
    if (kept.every((request) => wakeSeen(request, settledFans, served))) return;
    await this.makeDueBy(runId, this.clock() + this.leaseMs);
  }

  /** Bring a suspended run's timer forward to `at` (never later than the one it has). */
  private async makeDueBy(runId: string, at: number): Promise<void> {
    const run = await this.store.getRun(runId);
    if (run?.status !== 'suspended') return;
    if (run.wakeAt !== undefined && run.wakeAt <= at) return;
    await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      runId,
      ['suspended'],
      {
        wakeAt: at,
      },
    );
  }

  /**
   * A wake that found the run leased by another instance is dropped, and normally that is fine: the
   * holder's turn either sees what the wake wrote, or re-checks once it releases the lease
   * ({@link redriveSettledSteps}, {@link redriveSettledChildren}). Not if the holder goes down first
   * (a scale-down mid-turn, an OOM): its lease lapses with the run `suspended` on a step that has
   * finished, and nothing wakes it before its timer.
   *
   * So the dropped wake is kept here: once the lease is free (looked at every
   * {@link LEASE_RECHECK_MAX_MS} at most, for a bounded number of times), a run still `suspended` is
   * leased and resumed. A holder that already moved the run on makes this one spare replay that
   * re-parks. Best effort; the run's timer remains the fallback if this instance goes down too.
   */
  private recheckAfterLease(runId: string, lockedUntil: number | undefined, attempt = 1): void {
    if (this.draining || this.leaseRetries.has(runId)) return;
    const remaining = Math.max(0, (lockedUntil ?? this.clock()) - this.clock());
    const timer = setTimeout(() => {
      this.leaseRetries.delete(runId);
      this.genericWakeRequested.delete(runId);
      this.inBackground(this.retryDroppedWake(runId, attempt));
    }, Math.min(remaining, LEASE_RECHECK_MAX_MS) + LEASE_RECHECK_SLACK_MS);
    (timer as { unref?: () => void }).unref?.();
    this.leaseRetries.set(runId, timer);
  }

  private async retryDroppedWake(runId: string, attempt: number): Promise<void> {
    if (this.draining) return;
    const run = await this.store.getRun(runId);
    const nowMs = this.clock();
    if (
      run?.status === 'suspended' &&
      run.lockedUntil !== undefined &&
      run.lockedUntil > nowMs &&
      attempt < LEASE_RECHECK_ATTEMPTS
    ) {
      this.recheckAfterLease(runId, run.lockedUntil, attempt + 1);
      return;
    }
    const unconditional = this.unconditionalRechecks.delete(runId);
    if (run?.status !== 'suspended') return;
    if (run.lockedUntil !== undefined && run.lockedUntil > nowMs) return;
    // A kept wake is dropped by the turn that serves it: none left means the run has had its turn.
    if (!unconditional && (await this.listWakeRequests(runId)).length === 0) return;
    if (this.queuesRunsOverTransport) {
      await this.wake(runId);
      return;
    }
    if (!(await this.store.tryLockRun(runId, this.instanceId, nowMs + this.leaseMs, nowMs))) return;
    const fresh = await this.store.getRun(runId);
    if (fresh?.status !== 'suspended') {
      await this.store.releaseRunLock(runId);
      return;
    }
    await this.resumeImplicit(runId).catch((err) => {
      if (!(err instanceof NamespaceMismatch)) throw err;
    });
  }

  /**
   * Renew `runId`'s lease for as long as this execution holds it, and register it in
   * {@link executionLeases} so settles can check the zombie fence and `drain()` can release it.
   *
   * A renewal that returns `false` means the lease is gone: this turn stalled past `leaseMs` and
   * another instance reclaimed the run, so this executor is now a zombie. It is FENCED (`lost`): its
   * settles degrade to an echo of the store's state instead of clobbering the new owner's writes, and
   * its own lease release is skipped (it would free the new owner's lease). A renewal that THROWS (a
   * transient store error) is not evidence of a takeover, so it stays swallowed and the next
   * interval retries. A lease this execution released on purpose (`handedOff`) is not renewed, and a
   * renewal resolving after the execution ended (`done`) fences nothing.
   */
  private holdExecutionLease(runId: string): { lease: ExecutionLease; stop: () => void } {
    const lease: ExecutionLease = { lost: false, handedOff: false, done: false };
    this.executionLeases.set(runId, lease);
    const renew = setInterval(
      () => {
        if (lease.handedOff || lease.lost || lease.done) return;
        void this.store
          .renewRunLock(runId, this.instanceId, this.clock() + this.leaseMs)
          .then((renewed) => {
            if (renewed || lease.handedOff || lease.lost || lease.done) return;
            lease.lost = true;
            console.warn(
              `[nestjs-durable] lost the lease of run ${runId} while executing it (another instance took it over after it expired); this instance will not write the run's outcome`,
            );
          })
          .catch(() => undefined);
      },
      Math.max(50, Math.floor(this.leaseMs / 2)),
    );
    renew.unref?.();
    return {
      lease,
      stop: () => {
        clearInterval(renew);
        lease.done = true;
        if (this.executionLeases.get(runId) === lease) this.executionLeases.delete(runId);
      },
    };
  }

  /** Whether `runId`'s execution on this instance lost its lease (see {@link holdExecutionLease}). */
  private isFenced(runId: string): boolean {
    return this.executionLeases.get(runId)?.lost === true;
  }

  /**
   * Mark `runId`'s lease as given away on purpose by its own execution (released mid-turn), so a
   * renewal that now fails is not read as a takeover.
   */
  private handOffLease(runId: string): void {
    const lease = this.executionLeases.get(runId);
    if (lease) lease.handedOff = true;
  }

  /**
   * The patch fields that let go of `runId`'s lease in a settle's own write, when the turn asked for
   * it (see {@link settleRun}); `undefined` otherwise. The lease is marked handed off first, so a
   * renewal racing the write is not read as a takeover.
   */
  private leaseReleaseFor(
    runId: string,
    lease: SettleLeaseRelease | undefined,
  ): typeof LEASE_RELEASE | undefined {
    if (!lease) return undefined;
    this.handOffLease(runId);
    return LEASE_RELEASE;
  }

  /**
   * Advance a remote (cross-SDK) workflow one turn: hand its history to the executor (which dispatches
   * a workflow task to the worker and awaits its replay) and apply the decision. Mirrors
   * {@link runExecution}'s settle/suspend; the lease is held by {@link execute}. The result that lands
   * us back here (a remote step finished, a timer fired) goes through `resume` like any TS workflow.
   */
  /**
   * The registered onError routes whose handler workflow nothing can run: not registered on this
   * engine, and no live worker group serves it. Meant for a boot-time warning: a typo in a handler's
   * name would otherwise surface only when the first run fails.
   */
  async unservedOnErrorRoutes(): Promise<{ workflow: string; route: OnErrorRoute }[]> {
    const unserved: { workflow: string; route: OnErrorRoute }[] = [];
    let groups: string[] | undefined;
    for (const registered of this.workflows.values()) {
      for (const route of registered.onError ?? []) {
        if (this.latest.has(route.workflow)) continue;
        groups ??= await this.pool.listWorkerGroups().catch(() => []);
        const token = sanitizeQueueToken(route.workflow);
        if (groups.some((g) => g === token || g.startsWith(`${token}@`))) continue;
        unserved.push({ workflow: registered.name, route });
      }
    }
    return unserved;
  }

  /** Validate a workflow's {@link OnErrorRoute}s at registration. */
  private checkedRoutes(
    name: string,
    routes: OnErrorRoute[] | undefined,
  ): OnErrorRoute[] | undefined {
    if (!routes?.length) return undefined;
    assertRoutes(name, routes);
    return routes;
  }

  /**
   * Route a failed run to its {@link OnErrorRoute} handler, read from the workflow's local registration
   * or, for one served by convention, from what its live workers announce. Starts the handler run and
   * waits for it the way a parent waits for a `ctx.child`: a `child:<handlerId>` waiter plus a
   * `running` placeholder checkpoint carrying the handler's name and input, so the handler's terminal
   * state wakes the run (buffered and reconciled like any child). From then on every execution of the
   * run only follows the handler ({@link followHandoff}); the body never runs again. Undefined when no
   * route matches: the run fails as usual.
   *
   * The placeholder sits past every seq the body used and is left out of {@link remoteHistory}.
   */
  private async routeFailure(
    run: WorkflowRun,
    error: StepError,
  ): Promise<HandoffOutcome | undefined> {
    const registered = this.workflows.get(versionKey(run.workflow, run.workflowVersion));
    const routes = registered ? registered.onError : await this.announcedRoutes(run, error);
    const route = routeFor(routes, error);
    if (!route) return undefined;
    const checkpoints = await this.handoffCheckpoints(run.id);
    const live = liveHandoff(run.id, checkpoints);
    if (live) return this.followHandoff(run, live);
    // One handoff per attempt: a retry retires the previous one, so the next sits past it.
    const attempt = checkpoints.length;
    const seq = HANDOFF_SEQ_BASE + attempt;
    const handlerId = onErrorRunId(run.id, attempt);
    const handler = {
      workflow: route.workflow,
      input: { runId: run.id, workflow: run.workflow, input: run.input, error },
    };
    await this.store.putSignalWaiter({ token: `child:${handlerId}`, runId: run.id, seq });
    await this.store.saveCheckpoint({
      ...instantCheckpoint({
        runId: run.id,
        seq,
        name: handoffName(handlerId),
        kind: 'signal',
        status: 'running',
      }),
      input: handler,
    });
    // Tagged, so the runs whose failures were handed off are a filter away in the console.
    const tag = `onError:${route.code ?? '*'}`;
    if (!run.tags?.includes(tag)) {
      const tags = [...(run.tags ?? []), tag];
      await this.store.updateRun(run.id, { tags, updatedAt: new Date() });
      run.tags = tags;
    }
    this.emit({
      type: 'run.routed',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
      name: route.workflow,
      error,
    });
    this.startChildDeferred(handler.workflow, handler.input, handlerId, {
      namespace: run.namespace,
      ...inheritTenant(run),
    });
    return { kind: 'suspended' };
  }

  /** A run's handoff checkpoints, live and retired: the only ones at {@link HANDOFF_SEQ_BASE} and up. */
  private async handoffCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    const handoffs = await this.store.listCheckpointsByNamePrefix?.(runId, [
      `signal:child:${runId}.onError.`,
      `onError:retried:${runId}.onError.`,
    ]);
    return (handoffs ?? (await this.store.listCheckpoints(runId))).filter(
      (cp) => cp.seq >= HANDOFF_SEQ_BASE,
    );
  }

  /**
   * Where a run that handed its failure off stands: the handler's outcome once it settled (from the
   * wake's checkpoint, or off the handler run when the wake never arrived), else still waiting. Starts
   * the handler if the turn that handed off crashed before its deferred start ran.
   */
  private async followHandoff(run: WorkflowRun, handoff: StepCheckpoint): Promise<HandoffOutcome> {
    if (handoff.status === 'completed') {
      const outcome = handoff.output as Completion<unknown>;
      return outcome.ok
        ? { kind: 'completed', output: outcome.value }
        : { kind: 'failed', error: completionError(outcome) };
    }
    const handlerId = handoffHandlerId(run.id, handoff) as string;
    const handlerRun = await this.store.getRun(handlerId);
    if (handlerRun?.status === 'completed') return { kind: 'completed', output: handlerRun.output };
    if (handlerRun && TERMINAL_RUN_STATUSES.includes(handlerRun.status)) {
      return {
        kind: 'failed',
        error: handlerRun.error ?? { message: `onError handler ${handlerId} ${handlerRun.status}` },
      };
    }
    if (!handlerRun) {
      const handler = handoff.input as { workflow: string; input: unknown };
      this.startChildDeferred(handler.workflow, handler.input, handlerId, {
        namespace: run.namespace,
        ...inheritTenant(run),
      });
    }
    return { kind: 'suspended' };
  }

  /**
   * The onError routes the live workers announce for a workflow the engine serves by convention: the
   * one set they agree on, or none when they state none or cannot be read. Workers that announce
   * different sets (a rollout in progress) route nothing, and the run's failure is reported as a
   * `run.unrouted` event. Announcers of another version of the workflow are ignored. The read is
   * cached for {@link ANNOUNCED_ROUTES_TTL_MS}, so a burst of failures costs one descriptor read.
   */
  private async announcedRoutes(
    run: WorkflowRun,
    error: StepError,
  ): Promise<OnErrorRoute[] | undefined> {
    const group = tenantGroup(sanitizeQueueToken(run.workflow), run.namespace);
    const key = `${group}\n${run.workflow}\n${run.workflowVersion}`;
    const now = this.clock();
    let cached = this.announcedRoutesCache.get(key);
    if (!cached || now - cached.at > ANNOUNCED_ROUTES_TTL_MS) {
      cached = { at: now, sets: await this.readAnnouncedRoutes(run, group) };
      this.announcedRoutesCache.set(key, cached);
    }
    if (cached.sets.length > 1) {
      this.emit({
        type: 'run.unrouted',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        error,
        reason: `live workers announce ${cached.sets.length} different onError route sets`,
      });
      return undefined;
    }
    return cached.sets[0];
  }

  /** Every distinct onError route set the live workers of `group` announce for the run's workflow. */
  private async readAnnouncedRoutes(run: WorkflowRun, group: string): Promise<OnErrorRoute[][]> {
    const transport = await this.pool.transportWithLiveGroup(group);
    if (!transport?.readWorkerDescriptors) return [];
    let descriptors: WorkerDescriptor[];
    try {
      descriptors = await transport.readWorkerDescriptors(group);
    } catch {
      return [];
    }
    const sets = new Map<string, OnErrorRoute[]>();
    for (const announced of aggregateAnnouncements(descriptors)) {
      if (announced.name !== run.workflow) continue;
      if (announced.version !== undefined && announced.version !== run.workflowVersion) continue;
      for (const routes of announced.onError) sets.set(JSON.stringify(routes), routes);
    }
    return [...sets.values()];
  }

  /**
   * Apply a terminal/suspended transition once: persist the new run status, emit the matching
   * lifecycle event, and (on completion/failure) wake a waiting parent. Both the TS and remote
   * executors funnel their completed/failed/suspended outcomes through here so a status update can
   * never drift from its event or `notifyParent` call. Does NOT touch the run lock — each executor
   * keeps its own lease handling (the TS executor's `finally`, the remote path's caller) — unless
   * `lease` asks for it: a turn's own completed, failed or suspended write then clears the lease in
   * the same `updateRunIf` (the lease columns are part of the patch, see {@link LEASE_RELEASE}), and
   * `lease.released` tells the turn it no longer has one to let go of. A write whose status guard
   * does not match changes nothing, the lease included.
   */
  private async settleRun(
    run: WorkflowRun,
    outcome: RunOutcome,
    lease?: SettleLeaseRelease,
  ): Promise<RunResult> {
    // Zombie fence: this turn's lease was lost mid-execution (a renewal returned false, or drain()
    // released it on timeout), so another instance owns the run and is (re)executing it. This
    // outcome was computed by a stale executor: report the store's state instead of writing. The
    // status compare-and-set below would NOT catch it — the new owner's run is legitimately in a
    // settle-eligible status while it executes.
    if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
    const updatedAt = new Date();
    if (outcome.kind === 'completed') {
      // This outcome was computed by a turn that started from a possibly-stale run snapshot. If the
      // run reached `cancelled`/`completed`/`dead` WHILE that turn was executing (an operator's
      // `cancel()`, a timeout sweep, a dead-letter), it must not be overwritten: the write is a
      // compare-and-set on the status (see {@link SETTLE_ELIGIBLE_STATUSES}). Also clears any error
      // from an earlier failed-then-retried attempt: a completed run is a success.
      const releasing = this.leaseReleaseFor(run.id, lease);
      const applied = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
        this.store,
        run.id,
        SETTLE_ELIGIBLE_STATUSES,
        await this.withLifecycleMarker(run, {
          status: 'completed',
          output: outcome.output,
          error: undefined,
          updatedAt,
          ...releasing,
        }),
      );
      if (!applied) return this.echoCurrentStatus(run.id);
      if (lease && releasing) lease.released = true;
      this.emit({
        type: 'run.completed',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        output: outcome.output,
      });
      void this.notifyParent(run.id, { ok: true, value: outcome.output });
      return { runId: run.id, status: 'completed', output: outcome.output };
    }
    if (outcome.kind === 'failed') {
      const handed = await this.routeFailure(run, outcome.error);
      if (handed && handed.kind !== 'failed') return this.settleRun(run, handed);
      const error = handed?.error ?? outcome.error;
      // Same race as the `completed` branch, guarded the same way.
      const releasing = this.leaseReleaseFor(run.id, lease);
      const applied = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
        this.store,
        run.id,
        SETTLE_ELIGIBLE_STATUSES,
        await this.withLifecycleMarker(run, {
          status: 'failed',
          error,
          updatedAt,
          ...releasing,
        }),
      );
      if (!applied) return this.echoCurrentStatus(run.id);
      if (lease && releasing) lease.released = true;
      this.emit({
        type: 'run.failed',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        error,
      });
      void this.notifyParent(run.id, failedCompletion(error));
      return { runId: run.id, status: 'failed', error };
    }
    if (outcome.kind === 'blocked') return this.parkBlocked(run, outcome.blocked);
    // This outcome was computed by a turn that started from a possibly-stale run snapshot. If the run
    // was cancelled WHILE that turn was still executing (e.g. `ctx.all`'s failFast cancelling a
    // sibling mid-turn — plain `cancel()` writes `cancelled` directly, without waiting for the target's
    // in-flight turn to notice), this now-stale "suspended" outcome must not resurrect it. The
    // compare-and-set IS the guard; it also catches `completed`/`dead` reached mid-turn, and a
    // compensating cancel (`cancelling`) requested mid-turn, which the queued compensation turn (or
    // recovery, on another instance) finishes instead of the run parking as `suspended`.
    // Strictly later than the row this turn read: a parked body is recognized by the exact stamp its
    // suspend wrote (see takeContinuation), so no later settle, by any instance with any clock, may
    // write that same stamp again, even within the same millisecond.
    const stamp = new Date(Math.max(updatedAt.getTime(), (run.updatedAt?.getTime() ?? 0) + 1));
    const releasing = this.leaseReleaseFor(run.id, lease);
    const applied = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      run.id,
      SUSPEND_ELIGIBLE_STATUSES,
      await this.withRunTrace(run, {
        status: 'suspended',
        wakeAt: this.reconcileWakeAt(outcome.wakeAt),
        // A turn that ran here suspended the run, so no dispatched turn is awaited any more: a marker
        // left by an earlier dispatch (a re-drive that followed an onError handoff, say) would make
        // this suspend read as a lost turn at its next reconcile wake.
        ...(run.awaitingDecisionTaskId !== undefined ? { awaitingDecisionTaskId: undefined } : {}),
        updatedAt: stamp,
        ...releasing,
      }),
    );
    if (!applied) return this.echoCurrentStatus(run.id);
    run.updatedAt = stamp;
    this.suspendStamps.set(run.id, stamp.getTime());
    if (lease && releasing) {
      // Let go of in the write itself: the look at the wakes kept meanwhile that this instance makes
      // once the lease is free ({@link honorWakeRequests}) is now the first look after the write, so
      // a separate one made while still holding the lease would only repeat it.
      lease.released = true;
    } else {
      await this.keepDueForKeptWakes(run.id);
    }
    this.emit({
      type: 'run.suspended',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
    });
    return { runId: run.id, status: 'suspended' };
  }

  /**
   * A wakeAt to persist on a suspend: the natural timer if the turn produced one (a `ctx.sleep`, a
   * remote-step deadline), else the {@link reconcileMs} fallback so an event-waiting run (child/signal/
   * timeout-less remote step) can't be orphaned forever if its wake is lost. `undefined` only when the
   * fallback is disabled (`reconcileMs: 0`). See {@link WorkflowEngineDeps.reconcileMs}.
   */
  private reconcileWakeAt(wakeAt: number | undefined): number | undefined {
    if (wakeAt != null) return wakeAt;
    return this.reconcileMs != null ? this.clock() + this.reconcileMs : undefined;
  }

  private async runRemoteExecution(
    run: WorkflowRun,
    registered: RegisteredWorkflow,
  ): Promise<RunResult> {
    // Compensating cancel in flight for a remote workflow: its steps execute in the worker, so there
    // are no TS-side compensations to replay here — finalize to cancelled. Re-broadcast so a live worker
    // mid-turn aborts cooperatively; on recovery (the broadcast was lost to a crash) this still settles
    // the run deterministically instead of resurrecting it by re-advancing.
    if (run.status === 'cancelling') {
      // Zombie fence (as in settleRun): the new owner sees the same `cancelling` status and settles
      // it itself; a stale turn writing here would emit, notify and broadcast the cancel twice.
      if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
      const error = { message: 'cancelled' };
      await this.store.updateRun(
        run.id,
        await this.withLifecycleMarker(run, { status: 'cancelled', error, updatedAt: new Date() }),
      );
      // The lease can be lost while that write is in flight. The write converges with the new
      // owner's (both settle `cancelling` → `cancelled`), but the lifecycle event, the cancel
      // notification and the control-plane broadcast are the new owner's to send, once.
      if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
      this.emit({
        type: 'run.failed',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        error,
      });
      this.notifyParent(run.id, cancelledCompletion(error));
      this.notifyCancelled(run.id);
      if (this.controlPlane) {
        void this.controlPlane
          .publishControl({ kind: 'cancel', runId: run.id, from: this.instanceId })
          .catch(() => undefined);
      }
      await this.releaseLeaseBestEffort(run.id);
      return { runId: run.id, status: 'cancelled', error };
    }
    const remote = registered.remote as NonNullable<RegisteredWorkflow['remote']>;
    if (run.status === 'pending') {
      if (!(await this.markStarted(run, registered?.singleton !== undefined))) {
        // No longer `pending` (cancelled or deleted since it was read): nothing to run.
        await this.releaseLeaseBestEffort(run.id);
        return await this.echoCurrentStatus(run.id);
      }
      this.emit({
        type: 'run.started',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        ...(await this.sourceTraceOf(run)),
      });
    }
    if (registered.singleton) {
      const admission = await this.singletons.admit(
        run,
        registered.singleton,
        registered.parseInput,
      );
      if (admission instanceof UnparseableStoredInput) {
        // No slot and no key: fail the run here instead of dispatching a turn that would run the
        // body beside the slot's holder.
        const result = await this.settleRun(run, {
          kind: 'failed',
          error: storedInputError(admission),
        });
        await this.releaseLeaseBestEffort(run.id);
        return result;
      }
      if (!admission) return this.singletonWaitResult(run);
    }

    // Capability/protocol routing guard for the remote workflow turn (handshake design §7.5): if
    // descriptors are published on its group but none is capability-capable + protocol-compatible, park
    // `blocked` (never dispatch into a queue nobody consumes). No descriptors → skip (legacy, §7.7). The
    // routing token mirrors the executor's own `tenantGroup(sanitizeQueueToken(group), …)` dispatch
    // target — see RemoteWorkflowExecutor. Settled inline here (this path releases its own lease), unlike
    // the step guard which parks via the run-execution catch.
    const wfToken = tenantGroup(sanitizeQueueToken(remote.group), undefined);
    let wfPlan = await this.planRoute(wfToken, registered.requires);
    // As in ensureRoutable: re-read before parking, never park on reused descriptors.
    if (wfPlan?.status === 'blocked')
      wfPlan = await this.planRoute(wfToken, registered.requires, true);
    if (wfPlan?.status === 'blocked') return this.parkBlocked(run, wfPlan);

    const checkpoints = await this.expireRemoteDeadlines(
      run.id,
      await this.replayCheckpoints(run.id),
    );
    await this.deliverFinishedChildren(run.id, checkpoints);
    await this.deliverFinishedChildWaiters(run.id, checkpoints);
    const handoff = liveHandoff(run.id, checkpoints);
    if (handoff) {
      // A run that handed its failure to an onError handler only follows the handler from here on.
      const result = await this.settleRun(run, await this.followHandoff(run, handoff));
      await this.releaseLeaseBestEffort(run.id);
      return result;
    }
    const history = await this.remoteHistory(run.id, checkpoints);

    // DISPATCH-AND-SUSPEND (broker-backed executors): SUSPEND-then-ENQUEUE. The engine generates the
    // turn's `taskId`, records it on the run as the awaited marker, and RELEASES the lease — all BEFORE
    // enqueuing the turn — so a fast worker's decision (delivered over `onDecision`, applied durably by
    // `completeRemoteDecision` on WHATEVER instance consumes it) can NEVER arrive ahead of its marker,
    // nor contend with a still-held lease, and be dropped. (The original dispatch-then-mark order lost a
    // sub-millisecond cached-replay decision that round-tripped the in-cluster broker before the marker
    // write to the remote store committed — the multi-instance decision-drop's deeper race.) Liveness is
    // the suspended turn's heartbeat-rearmed window (`remoteAdvanceSilenceMs` → `wakeAt`): if no
    // decision/heartbeat lands before it lapses (including a dispatch that throws below), the timer
    // poller re-drives by re-marking + re-enqueuing a fresh turn.
    if (remote.executor.dispatch) {
      // Zombie fence, as in settleRun: a lost lease means another instance owns the run now, and a
      // stale turn must neither re-mark it nor enqueue a second turn.
      if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
      const taskId = `${run.id}:wf:${globalThis.crypto.randomUUID().slice(0, 8)}`;
      const silenceMs = this.dispatchedTurnSilenceMs;
      const wakeAt = silenceMs != null ? this.clock() + silenceMs : undefined;
      // MARK FIRST: record the awaited turn before it is enqueued. No resurrection risk — unlike the old
      // mark-AFTER-dispatch order, nothing rewrites `status` past this point, so a parent-cancel that
      // writes a terminal status during the enqueue below simply wins (its decision is later dropped by
      // `completeRemoteDecision`'s terminal-status check).
      await this.store.updateRun(
        run.id,
        await this.withRunTrace(run, {
          status: 'suspended',
          awaitingDecisionTaskId: taskId,
          wakeAt,
          updatedAt: new Date(),
        }),
      );
      this.emit({
        type: 'run.suspended',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
      });
      // RELEASE BEFORE ENQUEUE: the decision must be able to BOTH match the marker AND acquire the lease
      // the instant it arrives — even a few ms after the enqueue. Holding the lease through the enqueue
      // would drop a fast decision at lock contention. Idempotent vs. `execute`'s own finally release.
      // Handed off on purpose: the execution's renewals must not read this release as a takeover.
      this.handOffLease(run.id);
      await this.store.releaseRunLock(run.id);
      // THEN enqueue. A failed/lost dispatch leaves the run suspended-awaiting with `wakeAt` set, so the
      // timer poller re-drives it — no lost run.
      // The turn carries the same context carrier a dispatched step does, so a worker can restore it.
      // The engine keeps its own copy to apply the turn's decision under (see completeRemoteDecision).
      const context = this.context?.();
      this.rememberTurnCarrier(run.id, taskId, context);
      await remote.executor.dispatch(
        run,
        history,
        taskId,
        undefined,
        context !== undefined ? { context } : undefined,
      );
      return { runId: run.id, status: 'suspended' };
    }

    // INLINE advance (in-process group-served executors): the decision is produced in-process, so await
    // it under the lease. Single-instance by nature; the dispatch path above is the multi-instance one.
    const advanceExecutor = remote.executor.advance;
    if (!advanceExecutor) {
      throw new Error(
        `workflow ${run.workflow}@${run.workflowVersion}: executor implements neither advance nor dispatch`,
      );
    }
    let decision: WorkflowDecision;
    try {
      // When `remoteAdvanceSilenceMs` is configured, wrap the advance in a heartbeat-rearmed deadline
      // keyed by `run.id`: a worker replaying this turn beats (a run-scoped Heartbeat) to keep it alive,
      // and only a genuinely-silent worker trips RemoteWorkflowTimeout → recovery re-drive. Unset = the
      // prior unbounded await. INVARIANT: `advance()` is created and passed to awaitWithLivenessDeadline
      // SYNCHRONOUSLY (no await between), so the `heartbeatResets` entry is registered before the event
      // loop can deliver any beat — an early beat is never lost. If the executor ALSO carries its own
      // `timeoutMs`, the shorter of the two deadlines wins (both raise the same RemoteWorkflowTimeout,
      // handled identically by the catch below).
      const silenceMs = this.remoteAdvanceSilenceMs;
      const advance = advanceExecutor.call(remote.executor, run, history);
      decision =
        silenceMs != null
          ? await this.awaitWithLivenessDeadline(
              run.id,
              advance,
              silenceMs,
              () => new RemoteWorkflowTimeout(run.id, silenceMs),
            )
          : await advance;
    } catch (err) {
      // A RemoteWorkflowTimeout is NOT a failure: the advance only timed out (the decision was likely
      // dropped, while the work may have actually completed). Failing the run here would be wrong — and
      // would notify the parent of a false failure. Instead RELEASE the lease and leave the run in its
      // current `running` state so `recoverIncomplete` re-acquires the now-free lease and re-drives it;
      // the re-driven turn replays completed steps from history and, if the work was done, returns the same
      // `completed` decision → settles → notifies the parent. Opt-in: only reachable when the executor
      // was constructed with a `timeoutMs` (absent = prior unbounded await, unchanged).
      //
      // FIXED-TIMEOUT HAZARD: a bare RemoteWorkflowExecutor `timeoutMs` that fires while a worker is
      // LEGITIMATELY still executing a not-yet-checkpointed step re-drives → DUPLICATE side effects, so
      // that knob is only safe set GENEROUSLY (> the longest legitimate single turn). The robust fix is
      // the heartbeat-rearmed deadline above (`remoteAdvanceSilenceMs`): the worker beats while it works,
      // so only a genuinely-silent (dead) worker trips the timeout — no re-drive of a live turn.
      //
      // Lease lifecycle: `execute` clears its renew interval in its `finally` once this returns, so the
      // lease (released just below) stays free. `releaseRunLock` is idempotent, and `renewRunLock` is a
      // no-op once `lockedBy` is cleared, so a renew tick racing the release cannot re-acquire it.
      if (err instanceof RemoteWorkflowTimeout) {
        await this.releaseLeaseBestEffort(run.id);
        // The suspended path returned early above; run is always `running` here — left for recovery to re-drive.
        return { runId: run.id, status: 'running' as const };
      }
      const error = {
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      };
      // Zombie fence (as in settleRun): a stale turn must not fail a run another instance owns.
      if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
      // terminal failure: lease expires naturally — no recovery re-drive will race it
      await this.store.updateRun(
        run.id,
        await this.withLifecycleMarker(run, { status: 'failed', error, updatedAt: new Date() }),
      );
      this.emit({
        type: 'run.failed',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        error,
      });
      return { runId: run.id, status: 'failed', error };
    }

    return this.applyDecision(run, decision);
  }

  /**
   * Apply a remote workflow turn's {@link WorkflowDecision}: persist the local steps it ran, then
   * settle (completed/failed/cancelled) or dispatch its blocking ops and suspend (continue). Shared by
   * the INLINE-advance path ({@link runRemoteExecution}, under the held lease) and the durable
   * DISPATCH path ({@link completeRemoteDecision}, which holds the lease itself). Idempotent transitions
   * — the caller has already ensured this is the decision for the currently-awaited turn.
   */
  private async applyDecision(run: WorkflowRun, decision: WorkflowDecision): Promise<RunResult> {
    // Zombie fence (as in settleRun): a decision applied under a lost lease must not write.
    if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
    const handoff = decision.commands.find((cmd) => cmd.kind === 'continueAsNew');
    // Only a completed turn hands off: the worker maps `ctx.continueAsNew` to `completed`, so any other
    // status carrying the command is a body that caught and swallowed the signal — it settles as that
    // status (the command itself is a no-op in applyCommands), as the in-process run would.
    if (handoff !== undefined && decision.status === 'completed') {
      return this.applyRemoteContinueAsNew(run, decision.commands, handoff.input);
    }
    if (decision.status === 'completed') {
      // Persist the local steps THIS turn ran before marking the run done. A workflow that runs
      // straight to completion in a single turn (every step inline, never suspending — e.g. a Python
      // @workflow whose body is a sequence of ctx.step calls) emits ALL its recordStep commands on
      // this terminal turn; without applying them the run shows `completed` with zero recorded steps.
      // Only this turn's NEW steps are present (prior turns' steps replay as `found`, emitting no
      // command), so there's no duplication.
      await this.applyCommands(run, decision.commands);
      return this.settleRun(run, { kind: 'completed', output: decision.output });
    }
    if (decision.status === 'failed') {
      // Same as completed: persist the steps this turn ran — including the failed one (the worker
      // records a failed-step command before raising) — so the dashboard shows WHERE it failed.
      await this.applyCommands(run, decision.commands);
      return this.settleRun(run, {
        kind: 'failed',
        error: decision.error ?? { message: 'workflow failed' },
      });
    }

    if (decision.status === 'cancelled') {
      // The worker bailed at an op boundary because the run was cancelled mid-turn — `cancel` already
      // set status=cancelled, cascaded to children and emitted the lifecycle event. Persist the steps
      // that DID run this turn (partial progress / where it stopped) and reassert `cancelled`
      // (idempotent with `cancel`'s write; preserves the existing error). The point is to NOT resurrect
      // the run to `suspended` or flip it to `failed` — both of which a normal turn result would do.
      await this.applyCommands(run, decision.commands);
      await this.store.updateRun(run.id, { status: 'cancelled', updatedAt: new Date() });
      return { runId: run.id, status: 'cancelled' };
    }

    // continue: persist any local steps the replay ran, dispatch the blocking ops, then suspend. When
    // those resolve (a result lands, a timer fires) `resume` brings us back for the next turn.
    //
    // Guard: re-read the run BEFORE writing `suspended` — a parent-cancel cascade may have written
    // `cancelled` to the store WHILE the executor was replaying this turn (the advance() awaited above
    // runs outside the store transaction). Overwriting `cancelled` → `suspended` would let recovery
    // re-drive the run forever. If the store already shows a terminal/cancelled state, bail without
    // touching it — identical to the guard in `completeRemoteResult` for remote step results.
    const fresh = await this.store.getRun(run.id);
    if (
      fresh &&
      (fresh.status === 'cancelled' || fresh.status === 'completed' || fresh.status === 'dead')
    ) {
      return { runId: run.id, status: fresh.status, output: fresh.output, error: fresh.error };
    }
    const wakeAt = await this.applyCommands(run, decision.commands, true);
    const suspended = await this.settleRun(run, { kind: 'suspended', wakeAt });
    // A remote decision never parks a body here, so the stamp the suspend recorded has no reader.
    this.suspendStamps.delete(run.id);
    // This turn may have been computed from a history older than the store's, in which case it just
    // parked on ops that are already settled — see {@link redriveIfTurnSawStaleHistory}.
    await this.redriveIfTurnSawStaleHistory(run.id, decision.commands);
    return suspended;
  }

  /**
   * A remote turn that ended in `ctx.continueAsNew(input)`: record what the turn ran, complete this
   * run and start its continuation (`<runId>~N`) with `input` on a clean history — the in-process
   * engine's handoff, with the run's partition and tenant carried over. A run cancelled while the
   * turn replayed stays cancelled and starts nothing.
   */
  private async applyRemoteContinueAsNew(
    run: WorkflowRun,
    commands: WorkflowCommand[],
    input: unknown,
  ): Promise<RunResult> {
    await this.applyCommands(
      run,
      commands.filter((cmd) => cmd.kind !== 'continueAsNew'),
    );
    const fresh = await this.store.getRun(run.id);
    if (
      fresh &&
      (fresh.status === 'cancelled' ||
        fresh.status === 'cancelling' ||
        fresh.status === 'completed' ||
        fresh.status === 'dead')
    ) {
      return { runId: run.id, status: fresh.status, output: fresh.output, error: fresh.error };
    }
    // Start the continuation BEFORE completing this run, and wait for it: `start` is idempotent by
    // the continuation id, so a crash between the two re-applies this turn (the run is not terminal
    // yet) and converges on the same next run. A continuation that cannot start fails this run with
    // the reason instead of completing it with nothing after it.
    const nextId = nextContinuationId(run.id);
    try {
      await this.start(run.workflow, input, nextId, {
        namespace: run.namespace,
        ...inheritTenant(run),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return this.settleRun(run, {
        kind: 'failed',
        error: {
          message: `continueAsNew: the continuation ${nextId} failed to start: ${message}`,
          code: 'continue_as_new_failed',
        },
      });
    }
    await this.store.updateRun(run.id, {
      status: 'completed',
      output: undefined,
      error: undefined,
      wakeAt: undefined,
      updatedAt: new Date(),
    });
    this.emit(
      { type: 'run.completed', runId: run.id, workflow: run.workflow, namespace: run.namespace },
      { lifecycle: false },
    );
    void this.notifyParent(run.id, { ok: true, value: undefined });
    return { runId: run.id, status: 'completed' };
  }

  /**
   * Re-drive a run whose turn was computed from a history OLDER than the store's.
   *
   * A turn replays against a SNAPSHOT, and an op can settle while its decision is in flight. The
   * canonical case is a remote `gather_calls` fan-out whose last call lands during the decision's
   * lease window: `completeRemoteResult` -> `resume` -> `execute` finds the lease held and returns
   * silently, so that call's wake is spent with nothing to show for it, and the decision then parks
   * the run on a `call` that is already complete. Nothing would ever wake it again — only the
   * `reconcileMs` orphan sweep, minutes later.
   *
   * The tell is precise: the turn (re)declared a blocking op whose checkpoint is already settled. A
   * turn with an up-to-date history never does that, because a settled op is in its history and the
   * replay skips it. That also makes this convergent — the re-driven turn sees the op resolved and
   * cannot re-declare it, so one lost wake costs exactly one extra turn, never a loop.
   *
   * Scheduled off the current stack so it runs after the caller released the run lease.
   */
  private async redriveIfTurnSawStaleHistory(
    runId: string,
    commands: WorkflowCommand[],
  ): Promise<void> {
    const blocking = commands.filter(
      (cmd) =>
        cmd.kind === 'call' ||
        cmd.kind === 'startChild' ||
        cmd.kind === 'waitSignal' ||
        cmd.kind === 'waitSignalTimeout' ||
        cmd.kind === 'waitEvent',
    );
    if (blocking.length === 0) return;
    for (const cmd of blocking) {
      const checkpoint = await this.store.getCheckpoint(runId, cmd.seq);
      // A failed `call` its policy retries waits out its backoff (`wakeAt`) — re-emitting it is the
      // turn being up to date, not stale.
      const backingOff =
        cmd.kind === 'call' && checkpoint?.status === 'failed' && checkpoint.wakeAt != null;
      if (checkpoint && checkpoint.status !== 'pending' && !backingOff) {
        setTimeout(() => {
          void this.resumeImplicit(runId).catch(() => undefined);
        }, 0).unref?.();
        return;
      }
    }
  }

  /**
   * A polyglot workflow's re-emitted `call` whose checkpoint already exists: decide whether the step
   * is still out for delivery, or whether its dispatch was LOST and has to be re-driven. Returns the
   * lease deadline to park the run on (so the next decision lands exactly when it's due), or
   * `undefined` when there is nothing to wait for.
   *
   * WHY THIS EXISTS. A worker process killed mid-step (OOM, exit 137 — a pod's memory ceiling, not a
   * bug in anyone's code) takes its in-flight job with it: BullMQ's stalled-check eventually fails the
   * job, and for a consumer that can't bridge a terminal job failure back into a `StepResult` (any
   * non-TS SDK) NOTHING settles the checkpoint. It stays `pending` — "out for delivery" — and the
   * `applyCommands` idempotency guard, which exists so a `ctx.gather_calls` fan-out doesn't
   * double-dispatch its still-in-flight siblings on every partial resume, skips it on every later turn.
   * The run then wakes on the reconcile sweep, dispatches a turn, has the call re-emitted, skips it
   * again, and sleeps. Forever. Observed in the wild on a six-run `gather_calls` fan-out: `pending`,
   * `attempts = 1`, `wakeAt` NULL, over an hour, no retry.
   *
   * THE POLICY (mirrors {@link callRemote}'s `ctx.step` self-heal, which this path silently did not
   * share — so `remoteRedispatchMs` simply did not apply to a fan-out):
   *  - a SETTLED checkpoint always wins: a step that completed just before the crash is never re-run;
   *  - `remoteRedispatchMs` unset (the default) keeps the by-design "re-suspend, never re-dispatch";
   *  - otherwise the pending checkpoint carries a LEASE in `wakeAt` — a result or a step heartbeat
   *    ({@link rearmStepLease}) renews it, so a live worker still holding the step is never
   *    double-dispatched — and only a LAPSED lease re-dispatches, bounded by `remoteRedispatchMax`;
   *  - past the bound the step is failed `remote_step_lost` and the failure enters the run's history,
   *    so the workflow's own error path surfaces it instead of the engine looping.
   */
  private async redriveLostCall(run: WorkflowRun, cp: StepCheckpoint): Promise<number | undefined> {
    // Settled (or a non-remote seq): the checkpoint is the truth, nothing to re-drive.
    if (cp.kind !== 'remote' || cp.status !== 'pending') return undefined;
    if (this.remoteRedispatchMs == null) return undefined;
    // First sight of this pending step under the self-heal: stamp its lease (clock-space, persisted,
    // stable across replays and crashes) and park the run on it.
    if (cp.wakeAt == null) {
      const lease = this.clock() + this.remoteRedispatchMs;
      await this.store.saveCheckpoint({ ...cp, wakeAt: lease });
      return this.stepLeaseWakeAt(lease);
    }
    if (this.clock() < cp.wakeAt) return this.stepLeaseWakeAt(cp.wakeAt);
    // The lease lapsed with no result and no heartbeat: the dispatch is presumed lost.
    if (cp.attempts >= this.remoteRedispatchMax) {
      const error = {
        message: `remote step "${cp.name}" lost — no result after ${cp.attempts} dispatch(es)`,
        code: 'remote_step_lost',
        retryable: false,
      };
      const now = new Date();
      // Settling it `failed` puts the failure in the run's history (see {@link remoteHistory}), where
      // the worker's replay raises it. The caller's `redriveIfTurnSawStaleHistory` sees a blocking op
      // that is no longer pending and re-drives the run, so that next turn happens immediately.
      await this.store.saveCheckpoint({
        ...cp,
        status: 'failed',
        error,
        wakeAt: undefined,
        finishedAt: now,
        events: [...(cp.events ?? []), lostStepEvent(this.clock(), cp.attempts, 'lost')],
      });
      this.emit({
        type: 'step.failed',
        runId: run.id,
        seq: cp.seq,
        name: cp.name,
        kind: 'remote',
        error,
      });
      return undefined;
    }
    const attempts = cp.attempts + 1;
    const lease = this.clock() + this.remoteRedispatchMs;
    const at = new Date();
    await this.store.saveCheckpoint({
      ...cp,
      attempts,
      wakeAt: lease,
      // The re-dispatch restarts the step's wall-clock window; the old one measured a worker that died.
      enqueuedAt: at,
      startedAt: at,
      finishedAt: at,
      // Observability: the step's own trail says WHY it ran again — a lost worker, not a failure retry.
      events: [...(cp.events ?? []), lostStepEvent(this.clock(), attempts, 'redispatched')],
    });
    await this.dispatchRemoteTask({
      runId: run.id,
      seq: cp.seq,
      name: cp.name,
      stepId: cp.stepId ?? stepId(run.id, cp.seq),
      group: cp.workerGroup ?? sanitizeQueueToken(cp.name),
      input: cp.input,
      attempt: attempts,
    });
    this.emit({
      type: 'step.started',
      runId: run.id,
      seq: cp.seq,
      name: cp.name,
      kind: 'remote',
      redispatched: true,
    });
    return this.stepLeaseWakeAt(lease);
  }

  /**
   * The run `wakeAt` a step lease should park on: the lease itself, but never LATER than the
   * `reconcileMs` safety net would have woken the run anyway. A long lease (a fan-out step that
   * legitimately runs for half an hour) must not stretch the orphan sweep's cadence for this run —
   * an early wake just re-parks on the un-lapsed lease, which is cheap and convergent.
   */
  private stepLeaseWakeAt(lease: number): number {
    const reconcile = this.reconcileMs;
    return reconcile == null ? lease : Math.min(lease, this.clock() + reconcile);
  }

  /** Earliest clock time a step's lease is worth LOOKING at again (`stepId` → clock ms) — the read
   *  throttle for {@link rearmStepLease}, the step-scoped sibling of {@link decisionDeadlineRearms}. */
  private readonly stepLeaseRearms = new Map<string, number>();

  /**
   * {@link stepLeaseRearms} for the steps of a fan this instance sent, by run: one entry per sent
   * block of consecutive seqs instead of one per step, since they share the lease stamped at send.
   */
  private readonly fanLeaseRearms = new Map<
    string,
    Array<{ from: number; to: number; lookAgainAt: number }>
  >();

  private noteFanLease(runId: string, seqs: number[], lease: number): void {
    if (this.remoteRedispatchMs == null || seqs.length === 0) return;
    let from = seqs[0] as number;
    let to = from;
    for (const seq of seqs) {
      if (seq < from) from = seq;
      if (seq > to) to = seq;
    }
    // A gap would cover steps sent earlier, under an older lease.
    if (to - from + 1 !== seqs.length) return;
    if (this.fanLeaseRearms.size > 1024) this.fanLeaseRearms.clear();
    const blocks = this.fanLeaseRearms.get(runId) ?? [];
    blocks.push({ from, to, lookAgainAt: lease - Math.ceil(this.remoteRedispatchMs / 2) });
    this.fanLeaseRearms.set(runId, blocks);
  }

  private fanLeaseLookAgainAt(runId: string, seq: number, now: number): number | undefined {
    const blocks = this.fanLeaseRearms.get(runId);
    if (!blocks) return undefined;
    const live = blocks.filter((b) => now < b.lookAgainAt);
    if (live.length === 0) this.fanLeaseRearms.delete(runId);
    else if (live.length < blocks.length) this.fanLeaseRearms.set(runId, live);
    return live.find((b) => seq >= b.from && seq <= b.to)?.lookAgainAt;
  }

  /**
   * A step-scoped heartbeat for a durably-suspended remote step: push its LEASE forward so a worker
   * that is still working on it is never presumed dead and double-dispatched. The durable counterpart
   * of {@link callRemoteInMemory}'s in-memory `heartbeatResets` rearm (which only exists on the
   * instance that dispatched a `timeoutMs` step), and the step-scoped sibling of
   * {@link rearmDecisionDeadline}. No-op unless the lost-dispatch self-heal is on — without
   * `remoteRedispatchMs` nothing ever re-dispatches, so there is no lease to defend.
   *
   * THROTTLED BY THE LEASE ITSELF, not a fixed interval: a renewal buys at most ONE window, so it is
   * only WORTH a write once the window is half spent. Beats arrive every couple of seconds from a hot
   * worker loop — and a `gather_calls` fan-out multiplies that by its in-flight steps — so an
   * unthrottled rearm is a per-beat SELECT + UPDATE storm (plus a `getRun` + `updateRun` whenever the
   * run is parked exactly on this step's lease). The `cp.wakeAt >= renewed` guard it replaces never
   * short-circuited anything, because `renewed` advances with the clock. So:
   *  - a beat that finds more than half the window still on the clock writes nothing, and records the
   *    half-spent mark so subsequent beats skip even the `getCheckpoint` READ until then;
   *  - a beat at or past the mark renews, leaving a full half-window of headroom — the lease can never
   *    lapse under a worker whose beats are anywhere near their normal cadence.
   *
   * That bounds the cost at ONE read + ONE write per half `remoteRedispatchMs` per in-flight step,
   * independent of beat frequency (with a 30-minute window: two writes an hour). The in-memory mark is
   * a pure optimisation — cold on a fresh instance, or on the one that didn't dispatch the step — and
   * the durable half-spent check below re-derives the same answer from the checkpoint, so nothing
   * depends on it surviving. Cleared wholesale past 1024 entries: a rare extra read, never a leak.
   */
  private async rearmStepLease(runId: string, seq: number): Promise<void> {
    if (this.remoteRedispatchMs == null) return;
    const id = stepId(runId, seq);
    const now = this.clock();
    const lookAgainAt = this.stepLeaseRearms.get(id) ?? this.fanLeaseLookAgainAt(runId, seq, now);
    if (lookAgainAt !== undefined && now < lookAgainAt) return;
    // EVERY store call below is swallowed, reads AND writes: this runs inside the transport's beat
    // handler, which delivers beats serially and does not catch — a throwing rearm would take the whole
    // beat loop down (and on `bullmq`, where the subscriber does `void handler(...)`, surface as an
    // unhandled rejection that can kill the process). A lost beat is harmless by the same headroom
    // argument that justifies the throttle: the lease still has at least half its window left, and the
    // half-spent mark is only advanced AFTER a successful write, so the very next beat retries.
    try {
      const cp = await this.store.getCheckpoint(runId, seq);
      if (cp?.kind !== 'remote' || cp.status !== 'pending') {
        // Settled (or gone): stop tracking it, so a long-lived worker's stale beats don't keep the entry.
        this.stepLeaseRearms.delete(id);
        return;
      }
      const halfWindow = Math.ceil(this.remoteRedispatchMs / 2);
      // More than half the window left: nothing to buy, and nothing to look at until it is half spent.
      if (cp.wakeAt != null && cp.wakeAt > now + halfWindow) {
        this.stepLeaseRearms.set(id, cp.wakeAt - halfWindow);
        return;
      }
      const renewed = now + this.remoteRedispatchMs;
      const previous = cp.wakeAt;
      await this.store.saveCheckpoint({ ...cp, wakeAt: renewed });
      if (this.stepLeaseRearms.size > 1024) this.stepLeaseRearms.clear();
      this.stepLeaseRearms.set(id, renewed - halfWindow);
      // If the run is parked EXACTLY on this step's old lease, carry its wake forward too — otherwise a
      // beating worker costs one wasted turn per renewal window. Only on an exact match: any other
      // `wakeAt` belongs to some other timer (a sleep, a sibling's shorter lease) and moving it would
      // delay that instead.
      if (previous == null) return;
      const run = await this.store.getRun(runId);
      if (run?.status === 'suspended' && run.wakeAt === previous) {
        await this.store.updateRun(runId, { wakeAt: renewed, updatedAt: new Date() });
      }
    } catch {
      // Best-effort liveness: a store blip costs one skipped renewal, never the beat loop. The mark was
      // not advanced unless the lease write itself already committed, so nothing is silently left stale.
    }
  }

  /** The run's resolved durable ops as replay inputs: completed/failed steps + elapsed timers. */
  private async remoteHistory(runId: string, listed?: StepCheckpoint[]): Promise<HistoryEvent[]> {
    const checkpoints = listed ?? (await this.store.listCheckpoints(runId));
    const kindOf: Record<StepKind, HistoryEvent['kind']> = {
      remote: 'call',
      local: 'step',
      sleep: 'timer',
      signal: 'signal',
    };
    const events: HistoryEvent[] = [];
    for (const cp of checkpoints) {
      // A failed step that `requeue` reset is not an outcome any more: left out, the worker's replay
      // runs the step again (a `call` is dispatched afresh, see applyCommands), as the inline path does.
      if (isRequeuedStepFailure(cp)) continue;
      if (cp.status === 'completed' || cp.status === 'failed') {
        // A child run resolves THROUGH the signal machinery (a `child:<id>` waiter notified on the
        // child's terminal state), so its checkpoint is kind `signal` with a `signal:child:` name and
        // a Completion payload. Surface it as a `child` event with the value/error unwrapped.
        // onError handoffs sit past every op a body can reach; no replay is told about them.
        if (cp.seq >= HANDOFF_SEQ_BASE) continue;
        if (isAnyCheckpoint(cp)) {
          events.push(anyHistoryEvent(cp));
          continue;
        }
        if (cp.kind === 'signal' && cp.name.startsWith('signal:child:')) {
          const completion = cp.output as Completion<unknown> | undefined;
          events.push({
            seq: cp.seq,
            kind: 'child',
            output: completion?.ok ? completion.value : undefined,
            error: completion && completion.ok === false ? completionError(completion) : undefined,
          });
          continue;
        }
        events.push({
          seq: cp.seq,
          kind: kindOf[cp.kind] ?? 'step',
          // A signal checkpoint's name is the internal `signal:<token>`, not the workflow-level signal
          // name the replay used — omit it so the replay matches on seq + kind (its determinism anchor).
          name: cp.kind === 'signal' ? undefined : cp.name,
          output: cp.status === 'completed' ? cp.output : undefined,
          error: cp.status === 'failed' ? cp.error : undefined,
          // How many times a dispatched step ran: a worker applying a `call` policy decides a retry
          // from it (see `remoteCallRetries`), exactly as the in-process path reads the checkpoint.
          ...(cp.kind === 'remote' ? { attempts: cp.attempts } : {}),
        });
      } else if (cp.kind === 'sleep' && cp.wakeAt != null && cp.wakeAt <= this.clock()) {
        // a still-`pending` sleep whose deadline has passed reads as a resolved timer on replay.
        events.push({ seq: cp.seq, kind: 'timer', name: cp.name });
      }
    }
    return events.sort((a, b) => a.seq - b.seq);
  }

  /** Apply a turn's commands: persist recorded local steps, dispatch remote calls, schedule timers.
   *  Returns the earliest timer deadline to suspend on (or undefined — suspended on a result).
   *
   *  `redriveLost` is set only by the `continue` path: a turn that PARKS on its blocking ops is the
   *  one that may find a re-emitted `call` whose dispatch was lost and needs re-driving (see
   *  {@link redriveLostCall}). A terminal turn (completed/failed/cancelled) applies its commands only
   *  to record what already ran, and must never dispatch anything new. */
  private async applyCommands(
    run: WorkflowRun,
    commands: WorkflowCommand[],
    redriveLost = false,
  ): Promise<number | undefined> {
    let wakeAt: number | undefined;
    for (const cmd of commands) {
      const at = new Date();
      const id = stepId(run.id, cmd.seq);
      if (cmd.kind === 'recordStep') {
        // Prefer the step's real wall-clock window + sub-process events (carried by the command, and
        // already streamed live via persistStepEvent) so the checkpoint shows a true duration and its
        // p-process trail — not a 0ms placeholder. Fall back to apply-time for older workers.
        const startedAt = cmd.startedAt != null ? new Date(cmd.startedAt) : at;
        const finishedAt = cmd.finishedAt != null ? new Date(cmd.finishedAt) : at;
        await this.store.saveCheckpoint(
          stepCheckpoint({
            runId: run.id,
            seq: cmd.seq,
            name: cmd.name,
            kind: 'local',
            status: cmd.error ? 'failed' : 'completed',
            output: cmd.output,
            error: cmd.error,
            events: cmd.events,
            attempts: cmd.attempts ?? 1,
            enqueuedAt: startedAt,
            startedAt,
            finishedAt,
            // Carry the worker's `parallelGroup` (a Python `ctx.gather` tags every step in the fan with
            // the same group) onto the checkpoint, so the dashboard can render the steps as one parallel
            // group instead of a sequential list. Additive: undefined for ordinary sequential steps.
            parallelGroup: cmd.parallelGroup,
          }),
        );
        this.emit({
          type: cmd.error ? 'step.failed' : 'step.completed',
          runId: run.id,
          seq: cmd.seq,
          name: cmd.name,
          kind: 'local',
          output: cmd.output,
          error: cmd.error,
        });
      } else if (cmd.kind === 'call') {
        // Idempotency (load-bearing for `ctx.gather_calls`): a fan-out re-emits its still-pending
        // `call` commands on every PARTIAL resume (a sibling settled, but not all). Without this guard
        // each re-emit would re-persist + re-dispatch an already-in-flight (or already-completed) step,
        // double-dispatching the worker and resetting attempts. So if a checkpoint for (run.id, seq)
        // already exists — pending OR terminal — skip the save + dispatch entirely; its result lands
        // independently via completeRemoteResult (keyed by seq, so concurrent calls never clobber).
        // Mirrors the `startChild` `getRun(childId)` guard below.
        //
        // What that guard must NOT do is treat "a checkpoint exists" as "somebody is still going to
        // deliver it". A dispatched job can be LOST — the worker was OOM-killed mid-step, so the job
        // died with the process and no result will ever come — and the checkpoint still reads
        // `pending`. Skipping such a command forever is how a fan-out orphans its run (see
        // {@link redriveLostCall}, which owns that decision; a settled checkpoint always wins).
        const existing = await this.store.getCheckpoint(run.id, cmd.seq);
        // A step failure `requeue` reset is not in the history the worker replayed, so this `call` is
        // the step's first attempt again: dispatch it fresh over the old record.
        if (existing && !isRequeuedStepFailure(existing)) {
          // A `call` that carries its step's policy is retried / timed out under it, exactly as the
          // in-process `ctx.step` would be (see {@link applyCallPolicy}); without one (or for a
          // pending step with no liveness window) the lost-dispatch self-heal decides, as before.
          const policed =
            redriveLost && cmd.policy !== undefined
              ? await this.applyCallPolicy(run, cmd, existing)
              : null;
          const leaseAt =
            policed !== null
              ? policed
              : redriveLost
                ? await this.redriveLostCall(run, existing)
                : undefined;
          if (leaseAt != null) wakeAt = wakeAt == null ? leaseAt : Math.min(wakeAt, leaseAt);
          continue;
        }
        // The dispatched step's LEASE: when the lost-dispatch self-heal is on (`remoteRedispatchMs`),
        // stamp the deadline by which a result (or a step heartbeat renewing it) must have landed, and
        // suspend the run ON it — so the re-drive lands when it's due instead of waiting for the
        // reconcile sweep. Unset (default) leaves `wakeAt` NULL exactly as before.
        const lease = this.callLease(cmd.policy);
        await this.store.saveCheckpoint(
          stepCheckpoint({
            runId: run.id,
            seq: cmd.seq,
            name: cmd.name,
            kind: 'remote',
            status: 'pending',
            input: cmd.input,
            attempts: 1,
            wakeAt: lease,
            // `cmd.group` is the routing declaration the worker's replay emitted (cross-SDK, or a
            // group-served TS body) — treated as an isolation partition on top of the step's own
            // name, mirroring the StepDef formula below (identical expression everywhere).
            workerGroup: tenantGroup(sanitizeQueueToken(cmd.name), cmd.group),
            enqueuedAt: at,
            startedAt: at,
            finishedAt: at,
            // A `ctx.gather_calls([...])` fan-out stamps every dispatched `call` in the fan with the
            // same group, so the dashboard renders the dispatched steps as one parallel fan (parity
            // with the gathered `recordStep`/`startChild` tags). Undefined for a lone sequential `ctx.step`.
            parallelGroup: cmd.parallelGroup,
          }),
        );
        await this.pool.dispatch(
          {
            runId: run.id,
            seq: cmd.seq,
            name: cmd.name,
            stepId: id,
            group: tenantGroup(sanitizeQueueToken(cmd.name), cmd.group),
            input: cmd.input,
            traceparent: this.traceparent?.(),
            context: this.context?.(),
            attempt: 1,
          },
          undefined,
        );
        this.emit({
          type: 'step.started',
          runId: run.id,
          seq: cmd.seq,
          name: cmd.name,
          kind: 'remote',
        });
        if (lease != null) {
          const leaseWake = this.stepLeaseWakeAt(lease);
          wakeAt = wakeAt == null ? leaseWake : Math.min(wakeAt, leaseWake);
        }
      } else if (cmd.kind === 'sleep') {
        const deadline = this.clock() + cmd.ms;
        await this.store.saveCheckpoint(
          stepCheckpoint({
            runId: run.id,
            seq: cmd.seq,
            name: `sleep:${cmd.seq}`,
            kind: 'sleep',
            status: 'pending',
            attempts: 1,
            wakeAt: deadline,
            enqueuedAt: at,
            startedAt: at,
            finishedAt: at,
          }),
        );
        wakeAt = wakeAt == null ? deadline : Math.min(wakeAt, deadline);
      } else if (cmd.kind === 'waitSignal') {
        // Park on a signal: the token is the signal name, so an external engine.signal(name, payload)
        // delivers it (see {@link parkRemoteOnSignal}). A named EVENT wait has its own `waitEvent`
        // command below.
        await this.parkRemoteOnSignal(run, cmd.seq, cmd.signal);
      } else if (cmd.kind === 'waitAny') {
        // `ctx.waitForAny` on a remote worker: resolved exactly as the in-process ctx resolves it (see
        // wait-any.ts). A wait a condition already settles is re-driven on a macrotask once this turn
        // has suspended and freed the run lock, like a buffered `waitSignal`; otherwise the run parks
        // until a condition's signal wakes it or its earliest timer comes due.
        const state = await enterWaitAny(
          { store: this.store, clock: this.clock },
          run.id,
          cmd.seq,
          cmd.name,
          cmd.conditions,
        );
        if (state.state === 'resolved') {
          setTimeout(() => void this.resumeImplicit(run.id).catch(() => undefined), 0);
        } else if (state.wakeAt != null) {
          wakeAt = wakeAt == null ? state.wakeAt : Math.min(wakeAt, state.wakeAt);
        }
      } else if (cmd.kind === 'startChild') {
        // Start a child run and await it (the worker's ctx.start_child suspends until the child's
        // result is in history). Mirror the in-process `ctx.child`: register a `child:<id>` waiter at
        // this seq — the child notifies it on its terminal state (engine.notifyParent) — then start the
        // child once, deferred so a fast child can't reentrantly resume this still-suspending parent,
        // and id-idempotent so replay/recovery never double-starts it.
        const childId = `${run.id}.child.${cmd.seq}`;
        await this.store.putSignalWaiter({
          token: `child:${childId}`,
          runId: run.id,
          seq: cmd.seq,
          // A `ctx.gather_children`/`ctx.all` fan-out stamps every `startChild` in the fan with the same
          // group. Thread it onto the waiter so the child's terminal `signal:child:<id>` checkpoint
          // (written by engine.signal when the child notifies the parent) carries the group and the
          // dashboard renders the fan as one parallel group. Undefined for a lone (non-fan) child.
          parallelGroup: cmd.parallelGroup,
        });
        const existingChild = await this.store.getRun(childId);
        if (!existingChild) {
          // Inherit the parent run's namespace (see ctxHostFor.startChild) so a remote workflow's
          // child stays on the parent's tenant/partition regardless of which engine executes it.
          this.startChildDeferred(cmd.workflow, cmd.input, childId, {
            namespace: run.namespace,
            ...inheritTenant(run),
          });
        } else {
          // Already finished before this waiter existed: its notification found none.
          this.redeliverFinishedChild(childId, existingChild);
        }
      } else if (cmd.kind === 'sleepUntil') {
        // `ctx.sleepUntil(when)`: a durable timer to an absolute deadline. Recorded once — a re-emitted
        // command keeps the deadline already on the checkpoint, as the in-process timer does.
        const existing = await this.store.getCheckpoint(run.id, cmd.seq);
        const deadline = existing?.wakeAt ?? cmd.until;
        if (!existing) {
          await this.store.saveCheckpoint(
            stepCheckpoint({
              runId: run.id,
              seq: cmd.seq,
              name: `sleep:${cmd.seq}`,
              kind: 'sleep',
              status: 'pending',
              attempts: 1,
              wakeAt: deadline,
              enqueuedAt: at,
              startedAt: at,
              finishedAt: at,
            }),
          );
        }
        wakeAt = wakeAt == null ? deadline : Math.min(wakeAt, deadline);
      } else if (cmd.kind === 'waitSignalTimeout') {
        // `ctx.waitForSignal(token, { timeoutMs })`: the deadline at `deadlineSeq` (stamped once), the
        // wait at `seq`. A lapsed deadline is resolved before the next turn's history is read (see
        // {@link expireRemoteDeadlines}), which drops the waiter so a late signal cannot land.
        if (await this.store.getCheckpoint(run.id, cmd.seq)) continue;
        const deadline = await this.stampRemoteDeadline(
          run.id,
          cmd.deadlineSeq,
          cmd.signal,
          cmd.timeoutMs,
          { waitSeq: cmd.seq, token: cmd.signal },
        );
        if (deadline <= this.clock()) {
          this.resumeSoon(run.id);
          continue;
        }
        await this.parkRemoteOnSignal(run, cmd.seq, cmd.signal);
        wakeAt = wakeAt == null ? deadline : Math.min(wakeAt, deadline);
      } else if (cmd.kind === 'waitEvent') {
        // `ctx.waitForEvent(name, { match, timeoutMs })`: the same waiter token as the in-process ctx
        // (so `engine.publishEvent` fans out to it), then a match against what is already buffered.
        if (await this.store.getCheckpoint(run.id, cmd.seq)) continue;
        const token = eventToken(cmd.name, cmd.match, run.id, cmd.seq);
        let deadline: number | undefined;
        if (cmd.timeoutMs != null && cmd.deadlineSeq != null) {
          deadline = await this.stampRemoteDeadline(
            run.id,
            cmd.deadlineSeq,
            `event:${cmd.name}`,
            cmd.timeoutMs,
            { waitSeq: cmd.seq, token },
          );
          if (deadline <= this.clock()) {
            this.resumeSoon(run.id);
            continue;
          }
        }
        await this.store.putSignalWaiter({ token, runId: run.id, seq: cmd.seq });
        const hit = await this.claimBufferedEvent(run, cmd.name, cmd.match ?? {});
        if (hit) {
          await this.store.removeSignalWaiter({ token, runId: run.id, seq: cmd.seq });
          await this.store.saveCheckpoint(
            instantCheckpoint({
              runId: run.id,
              seq: cmd.seq,
              name: `signal:${token}`,
              kind: 'signal',
              output: hit.payload,
            }),
          );
          this.resumeSoon(run.id);
        } else if (deadline != null) {
          wakeAt = wakeAt == null ? deadline : Math.min(wakeAt, deadline);
        }
      } else if (cmd.kind === 'spawnChild') {
        // `ctx.startChild` (fire-and-forget): start the child once, idempotent by its id, and journal
        // `spawn:<childId>` at this position — the in-process checkpoint, so replay returns the id.
        // The child inherits the parent's partition and tenant, like an awaited child.
        // The start is awaited BEFORE the spawn is journaled — not deferred, which would be dropped on
        // drain or a crash after the journal and orphan the child (once journaled, the worker replays
        // the spawn and never sends it again). No waiter exists on the parent, so there is nothing for
        // a fast child to re-enter. `start` is idempotent by id, so a re-applied turn converges.
        if (await this.store.getCheckpoint(run.id, cmd.seq)) continue;
        if (!(await this.store.getRun(cmd.childId))) {
          try {
            await this.start(cmd.workflow, cmd.input, cmd.childId, {
              namespace: run.namespace,
              ...inheritTenant(run),
              ...(cmd.priority !== undefined ? { priority: cmd.priority } : {}),
            });
          } catch (err) {
            // As in-process: the failure is kept for a later join of the id (`ctx.child(…, id)`).
            const message = err instanceof Error ? err.message : String(err);
            this.notifyParent(cmd.childId, {
              ok: false,
              error: `child workflow "${cmd.workflow}" failed to start: ${message}`,
            });
          }
        }
        await this.store.saveCheckpoint(
          instantCheckpoint({
            runId: run.id,
            seq: cmd.seq,
            name: `spawn:${cmd.childId}`,
            kind: 'local',
            output: cmd.childId,
          }),
        );
      } else if (cmd.kind === 'continueAsNew') {
        // Handled by {@link applyDecision} before the commands are applied; nothing to persist here.
      } else {
        throw new Error(
          `remote workflow command '${(cmd as { kind: string }).kind}' is not supported yet`,
        );
      }
    }
    return wakeAt;
  }

  /**
   * Park a remote turn on signal `token` at `seq`: register a waiter so `engine.signal(token)` lands
   * the resolving `signal` checkpoint here and resumes the run. If the signal was already delivered
   * (buffered before the workflow reached this point — e.g. signalWithStart), resolve it now and
   * re-drive on a macrotask, AFTER this turn suspends and frees the run lock (a re-entrant resume
   * bails).
   */
  private async parkRemoteOnSignal(run: WorkflowRun, seq: number, token: string): Promise<void> {
    const deliverBuffered = async (payload: unknown): Promise<void> => {
      await this.store.saveCheckpoint(
        instantCheckpoint({
          runId: run.id,
          seq: seq,
          name: `signal:${token}`,
          kind: 'signal',
          output: payload,
        }),
      );
      this.resumeSoon(run.id);
    };
    const buffered = await this.store.takeBufferedSignal(token);
    if (buffered) {
      await deliverBuffered(buffered.payload);
    } else {
      // Same reorder as the in-process ctx.waitForSignal (see there for why registering
      // UNCONDITIONALLY before even the first check is unsafe — it would expose a "this turn is
      // about to self-resolve" waiter row to a concurrent signal for a token a polyglot entity
      // loop reuses, which could steal it and misdeliver): check first, and only on a miss
      // register, then re-check once more before suspending — closing the lost-wake window where
      // a signal races in between the miss above and the registration below (see the interleaving
      // proof at engine.signal).
      await this.store.putSignalWaiter({ token: token, runId: run.id, seq: seq });
      const lateBuffered = await this.store.takeBufferedSignal(token);
      if (lateBuffered) {
        // Resolved it ourselves — remove OUR OWN row via the exact match (not
        // takeSignalWaiter(token), which deletes ANY row for this token and could steal a
        // different run's waiter that has since claimed the same token).
        await this.store.removeSignalWaiter({ token: token, runId: run.id, seq: seq });
        await deliverBuffered(lateBuffered.payload);
      }
    }
  }

  /** Re-drive `runId` on a macrotask, after the current turn has suspended and freed its lease. */
  private resumeSoon(runId: string): void {
    setTimeout(() => void this.resumeImplicit(runId).catch(() => undefined), 0);
  }

  /**
   * Stamp the deadline of a BOUNDED remote wait at `deadlineSeq`, once: the first apply records
   * `now + timeoutMs` as a `timeout:<label>` timer, and every later one reads the recorded deadline
   * back (the in-process `stampDeadline`). The checkpoint's `input` names the wait it bounds, so the
   * deadline can drop that wait's waiter when it lapses — see {@link expireRemoteDeadlines}.
   */
  private async stampRemoteDeadline(
    runId: string,
    deadlineSeq: number,
    label: string,
    timeoutMs: number,
    wait: { waitSeq: number; token: string },
  ): Promise<number> {
    const recorded = await this.store.getCheckpoint(runId, deadlineSeq);
    if (recorded?.wakeAt != null) return recorded.wakeAt;
    const deadline = this.clock() + timeoutMs;
    const at = new Date();
    await this.store.saveCheckpoint(
      stepCheckpoint({
        runId,
        seq: deadlineSeq,
        name: `timeout:${label}`,
        kind: 'sleep',
        status: 'pending',
        attempts: 1,
        input: wait,
        wakeAt: deadline,
        enqueuedAt: at,
        startedAt: at,
        finishedAt: at,
      }),
    );
    return deadline;
  }

  /**
   * Before a remote turn reads its history: a bounded wait whose deadline has lapsed drops its waiter
   * (exact row only), so a signal or event arriving later cannot resolve a wait the turn already saw
   * time out — the in-process wait removes its waiter the same way when it finds the deadline past.
   * A delivery that took the waiter first wins: its checkpoint is read back into `checkpoints`, and the
   * worker's replay checks the wait before the deadline. Returns the (possibly extended) list.
   */
  private async expireRemoteDeadlines(
    runId: string,
    checkpoints: StepCheckpoint[],
  ): Promise<StepCheckpoint[]> {
    const now = this.clock();
    const settled = new Set(
      checkpoints.filter((cp) => cp.status === 'completed').map((cp) => cp.seq),
    );
    let out = checkpoints;
    for (const cp of checkpoints) {
      if (cp.kind !== 'sleep' || cp.status !== 'pending' || !cp.name.startsWith('timeout:'))
        continue;
      if (cp.wakeAt == null || cp.wakeAt > now) continue;
      const wait = cp.input as { waitSeq?: unknown; token?: unknown } | undefined;
      if (typeof wait?.waitSeq !== 'number' || typeof wait.token !== 'string') continue;
      if (settled.has(wait.waitSeq)) continue;
      await this.store.removeSignalWaiter({ token: wait.token, runId, seq: wait.waitSeq });
      const landed = await this.store.getCheckpoint(runId, wait.waitSeq);
      if (landed && landed.status === 'completed') {
        out = [...out.filter((c) => c.seq !== landed.seq), landed].sort((a, b) => a.seq - b.seq);
      }
    }
    return out;
  }

  /**
   * Claim one buffered event `name` whose payload satisfies `match` and that this run's tenant may
   * see — the remote twin of the in-process `waitForEvent`'s buffered consumption (oldest first; a
   * candidate claimed elsewhere first is skipped, not waited on). Expired candidates are pruned when
   * {@link eventBufferTtlMs} is set, like the reconcile sweep.
   */
  private async claimBufferedEvent(
    run: WorkflowRun,
    name: string,
    match: Record<string, unknown>,
  ): Promise<{ payload: unknown } | undefined> {
    const candidates = await this.store.listBufferedEvents(name, EVENT_BUFFER_SCAN_LIMIT);
    const nowMs = this.clock();
    for (const candidate of candidates) {
      if (this.eventBufferTtlMs != null && nowMs - candidate.publishedAt > this.eventBufferTtlMs) {
        await this.store.removeBufferedEvent(candidate.id);
        continue;
      }
      const { payload, tenantIds } = readBufferedEvent(candidate.payload);
      if (!bufferedEventReaches(tenantIds, run.tenantId)) continue;
      if (!eventMatches(payload, match)) continue;
      if (!(await this.store.removeBufferedEvent(candidate.id))) continue;
      return { payload };
    }
    return undefined;
  }

  /** The lease a freshly dispatched remote `call` parks on: its liveness `timeoutMs` when its policy
   *  sets one, else the lost-dispatch window (`remoteRedispatchMs`), else none. */
  private callLease(policy: RemoteCallPolicy | undefined): number | undefined {
    if (policy?.timeoutMs) return this.clock() + policy.timeoutMs;
    return this.remoteRedispatchMs == null ? undefined : this.clock() + this.remoteRedispatchMs;
  }

  /**
   * A re-emitted remote `call` that carries its step's policy: apply the policy to the step's
   * checkpoint exactly as the in-process `ctx.step` path ({@link callRemote} / {@link
   * callRemoteInMemory}) applies it, so a step declared with retries, backoff or a timeout on a tenant
   * behaves as it does on a standalone engine. Returns the time to park the run on (`undefined`: no
   * timer, the step's result or the next turn moves it), or `null` when the policy has nothing to say
   * and the lost-dispatch self-heal ({@link redriveLostCall}) decides.
   *
   *  - FAILED and retried (see `remoteCallRetries`): the first sight stamps the backoff deadline on
   *    the failed checkpoint (`wakeAt`, durable and stable across replays); once due, the step is
   *    dispatched again under the same `stepId` with `attempts + 1`.
   *  - PENDING with a `timeoutMs`: the step's lease is `timeoutMs` from its dispatch. A lapsed lease
   *    re-dispatches while attempts remain, then fails the step with a `remote_step_timeout` error the
   *    workflow can catch, as `RemoteStepTimeout` would surface in-process.
   */
  private async applyCallPolicy(
    run: WorkflowRun,
    cmd: Extract<WorkflowCommand, { kind: 'call' }>,
    cp: StepCheckpoint,
  ): Promise<number | undefined | null> {
    const policy = cmd.policy as RemoteCallPolicy;
    if (cp.kind !== 'remote') return null;
    if (cp.status === 'failed') {
      if (!remoteCallRetries(policy, cp.attempts, cp.error)) return undefined;
      let due = cp.wakeAt;
      if (due == null) {
        due = this.clock() + backoffDelay(cp.attempts, policy as StepOptions);
        if (due > this.clock()) {
          await this.store.saveCheckpoint({ ...cp, wakeAt: due });
          return due;
        }
      }
      if (this.clock() < due) return due;
      return this.redispatchCall(run, cmd, cp, cp.attempts + 1, policy, 'retry');
    }
    if (cp.status !== 'pending' || !policy.timeoutMs) return null;
    if (cp.wakeAt == null) {
      const lease = this.clock() + policy.timeoutMs;
      await this.store.saveCheckpoint({ ...cp, wakeAt: lease });
      return this.stepLeaseWakeAt(lease);
    }
    if (this.clock() < cp.wakeAt) return this.stepLeaseWakeAt(cp.wakeAt);
    if (cp.attempts < remoteCallMaxAttempts(policy)) {
      return this.redispatchCall(run, cmd, cp, cp.attempts + 1, policy, 'timeout');
    }
    const id = cp.stepId ?? stepId(run.id, cp.seq);
    const error = {
      message: new RemoteStepTimeout(id, policy.timeoutMs).message,
      code: 'remote_step_timeout',
    };
    await this.store.saveCheckpoint({
      ...cp,
      status: 'failed',
      error,
      wakeAt: undefined,
      finishedAt: new Date(),
    });
    this.emit({
      type: 'step.failed',
      runId: run.id,
      seq: cp.seq,
      name: cp.name,
      kind: 'remote',
      error,
    });
    // The failure is in the run's history now; `redriveIfTurnSawStaleHistory` re-drives the run.
    return undefined;
  }

  /** Dispatch a policed remote `call` again as attempt `attempt` (a retry, or a timed-out attempt). */
  private async redispatchCall(
    run: WorkflowRun,
    cmd: Extract<WorkflowCommand, { kind: 'call' }>,
    cp: StepCheckpoint,
    attempt: number,
    policy: RemoteCallPolicy,
    why: 'retry' | 'timeout',
  ): Promise<number | undefined> {
    const lease = this.callLease(policy);
    const at = new Date();
    await this.store.saveCheckpoint({
      ...cp,
      status: 'pending',
      output: undefined,
      error: undefined,
      attempts: attempt,
      wakeAt: lease,
      enqueuedAt: at,
      startedAt: at,
      finishedAt: at,
      events:
        why === 'timeout'
          ? [...(cp.events ?? []), lostStepEvent(this.clock(), attempt, 'redispatched')]
          : cp.events,
    });
    await this.dispatchRemoteTask({
      runId: run.id,
      seq: cp.seq,
      name: cmd.name,
      stepId: cp.stepId ?? stepId(run.id, cp.seq),
      group: cp.workerGroup ?? tenantGroup(sanitizeQueueToken(cmd.name), cmd.group),
      input: cp.input,
      attempt,
    });
    this.emit({
      type: 'step.started',
      runId: run.id,
      seq: cp.seq,
      name: cmd.name,
      kind: 'remote',
      ...(why === 'timeout' ? { redispatched: true } : {}),
    });
    return lease == null ? undefined : this.stepLeaseWakeAt(lease);
  }

  /**
   * Undo the registered saga compensations in reverse and settle the run `cancelled`. Shared by EVERY
   * exit path of a run with a compensating cancel in flight — whether the resumed replay returned,
   * suspended, hit continue-as-new, or threw — so a cancel is never lost just because the body didn't
   * stop at a suspension point.
   *
   * A dispatched compensation still in flight (or backing off a retry) needs the run to keep waiting:
   * unlike the failure path (which is fine going `suspended` — a resumable state no different from an
   * ordinary in-flight `ctx.step`), THIS run must stay `cancelling` — `engine.cancel`'s idempotent
   * re-check, `waitForRun`'s non-terminal treatment, and crash recovery (`recoverIncomplete` only
   * re-drives `running`/`cancelling` runs — a `cancelling` one with a free lease, whatever it's
   * internally waiting on) all key off that status. So on a pending unwind this returns WITHOUT
   * touching `status` (already `cancelling`, untouched since `engine.cancel` set it) — the in-memory
   * cancel flag stays too, re-derived from the status on any later re-drive regardless.
   */
  private async compensateAndCancel(
    run: WorkflowRun,
    compensations: Compensation[],
    replay?: Map<number, StepCheckpoint>,
  ): Promise<RunResult> {
    // Zombie fence (as in settleRun): the new owner re-derives the cancel from the durable
    // `cancelling` status, so this stale turn must neither undo nor write.
    if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
    const pending = await this.unwindCompensations(run, compensations, replay);
    if (pending) return { runId: run.id, status: 'cancelling' };
    this.cancelRequested.delete(run.id);
    const error = { message: 'cancelled' };
    await this.store.updateRun(
      run.id,
      await this.withLifecycleMarker(run, { status: 'cancelled', error, updatedAt: new Date() }),
    );
    this.emit({
      type: 'run.failed',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
      error,
    });
    this.notifyParent(run.id, cancelledCompletion(error));
    return { runId: run.id, status: 'cancelled', error };
  }

  /**
   * The run body, lease held + renewed by {@link execute}, wrapped in the registered
   * {@link runDurableExecution} wrappers so an observability scope covers ONE WHOLE TURN.
   *
   * The wrap goes here — around the entire turn — rather than tightly around the `fn(ctx, input)`
   * call, because the store writes that bracket the body (the `pending` → `running` transition, the
   * step checkpoints, the terminal `settleRun` update) are exactly the queries an operator wants
   * correlated to the turn that issued them. Narrowing the wrap to the body would leave them
   * uncorrelated for the sake of a purity that buys nothing.
   *
   * Only the TS path is wrapped. {@link runRemoteExecution} does not execute a body at all — it
   * dispatches a workflow task and awaits the worker's decision — so a scope opened there would
   * describe a dispatch, not an execution, and would mislead anyone reading the trace.
   */
  private runExecution(
    run: WorkflowRun,
    fn: WorkflowFn,
    registered: RegisteredWorkflow | undefined,
  ): Promise<RunResult> {
    return runDurableExecution(
      {
        unit: 'workflow',
        runId: run.id,
        workflow: run.workflow,
        name: undefined,
        seq: undefined,
        attempt: undefined,
      },
      () => this.runExecutionTurn(run, fn, registered),
    );
  }

  private async runExecutionTurn(
    run: WorkflowRun,
    registeredFn: WorkflowFn,
    registered: RegisteredWorkflow | undefined,
  ): Promise<RunResult> {
    // The body this turn runs: the registered one, unless admission replaces it (see below).
    let fn = registeredFn;
    // A run persisted as `cancelling` is a compensating cancel in flight — possibly re-driven by
    // recovery after a crash that lost the in-memory cancel flag. Re-derive the intent from the status
    // so the replay below reaches the WorkflowSuspended + cancelRequested branch and compensates →
    // cancelled (this is what makes a compensating cancel durable across a crash).
    if (run.status === 'cancelling') this.cancelRequested.add(run.id);
    // First execution of an enqueued run: mark it running and announce the start, BEFORE the singleton
    // gate. A resumed run is already past `pending`, so this fires exactly once.
    if (run.status === 'pending') {
      if (!(await this.markStarted(run, registered?.singleton !== undefined))) {
        // No longer `pending` (cancelled or deleted since it was read): nothing to run.
        await this.releaseLeaseBestEffort(run.id);
        return await this.echoCurrentStatus(run.id);
      }
      this.emit({
        type: 'run.started',
        runId: run.id,
        workflow: run.workflow,
        namespace: run.namespace,
        ...(await this.sourceTraceOf(run)),
      });
    }
    await this.noteServedWakes(run.id);
    // Singleton admission gate: if this run shares its key with `limit` older in-flight runs, wait
    // (suspend on a short timer) until a slot frees instead of running now. Re-checked on each resume.
    // A `cancelling` run skips the gate — it is tearing down, not competing for a slot, and suspending
    // it here would clobber the `cancelling` status.
    if (run.status !== 'cancelling' && registered?.singleton) {
      const admission = await this.singletons.admit(
        run,
        registered.singleton,
        registered.parseInput,
      );
      // A stored input that no longer parses: the turn runs a body that throws the parse error,
      // so it fails through the ordinary failure path (no step ran, so nothing to compensate)
      // and none of the workflow's own code runs without a slot.
      if (admission instanceof UnparseableStoredInput) fn = failingBody(admission.error);
      else if (!admission) return this.singletonWaitResult(run);
    }
    // A body this instance parked on dispatched steps in an earlier turn continues from there (see
    // `sticky-continuation.ts`), when nothing but this instance's own turn has settled the run since.
    const stickyOk = this.stickyEligible(run);
    let cont = stickyOk ? this.takeContinuation(run, fn) : undefined;
    const warm = cont !== undefined;
    // The parked steps' checkpoints, read before the body resumes: a failing read fails the turn
    // like a failing history read does, never the run.
    const parkedFresh = cont ? await this.readParked(run.id, cont) : undefined;
    // Saga compensations registered by completed steps; run in reverse if the run later fails.
    const compensations: Compensation[] = cont ? cont.compensations : [];
    // Load this run's checkpoints ONCE and key them by seq, so replaying the completed prefix reads
    // from memory instead of one `getCheckpoint` SELECT per primitive (the O(N²) replay-reads fix).
    // Read once at execution start: a checkpoint written AFTER this snapshot (the signal/timer/child
    // this resume wakes on, or one written later in this same execution) is absent from the map, and
    // the ctx falls back to the live store for any absent seq — so replay semantics are unchanged.
    // A warm continuation already replayed its prefix: it reads only what lies past its park point.
    const snapshot = cont ? [] : await this.replayCheckpoints(run.id);
    if (!cont) await this.deliverFinishedChildren(run.id, snapshot);
    const replay = cont ? cont.replay : new Map<number, StepCheckpoint>();
    for (const cp of snapshot) replay.set(cp.seq, cp);
    if (!cont && stickyOk) {
      cont = new StickyContinuation(run.id, fn, run.workflowVersion, compensations, replay, (c) =>
        this.sticky.evict(c.runId),
      );
    }
    if (cont) this.turnContinuations.set(run.id, cont);
    let parkedTurn = false;
    let suspendedOnFan: FanJoin | undefined;
    let suspendedOnSteps = false;
    // The turn's own settle lets go of the lease in its write (see `settleRun`); the `finally` below
    // releases it only when that did not happen.
    const turnLease: SettleLeaseRelease = { released: false };
    const awaitedSteps = new Set<number>();
    this.awaitedRemoteSteps.set(run.id, awaitedSteps);
    const awaitedFans: { from: number; to: number }[] = [];
    this.awaitedStepFans.set(run.id, awaitedFans);
    const ctx = warm
      ? undefined
      : createWorkflowCtx(
          this.ctxHostFor(replay, run.namespace, cont, inheritTenant(run), true),
          run.id,
          compensations,
          run.workflow,
          registered?.searchAttributesSchema,
        );
    // Every settle below is `return await`ed, never a bare `return this.settleRun(...)`: inside
    // `try … finally` a bare return runs the `finally` — which RELEASES THE LEASE — as soon as the
    // return expression is evaluated, while the settle's own writes are still in flight. The run then
    // sits unlocked but still reading `running`, which is exactly the shape `recoverIncomplete` takes
    // for a crashed turn: it re-enqueued the run and a second execution replayed it alongside the one
    // a fast step result had legitimately resumed. The lease must outlive the state it protects.
    try {
      // A run that handed its failure to an onError handler only follows the handler from here on.
      const handoff = liveHandoff(run.id, snapshot);
      if (handoff && !this.cancelRequested.has(run.id)) {
        return await this.settleRun(run, await this.followHandoff(run, handoff));
      }
      // The ambient-context wrap is what lets class-first statics (`MyWorkflow.execute()`) find
      // this ctx from anywhere on the body's async path — first run and every replay alike.
      let output: unknown;
      if (cont) {
        if (parkedFresh) {
          cont.attached = true;
          await cont.resumeParked(parkedFresh);
        } else {
          const body = ctx as WorkflowCtx;
          cont.begin(() => runInWorkflowCtx(body, () => fn(body, run.input)));
        }
        const outcome = await cont.next();
        if (outcome.kind === 'parked') {
          // Parked on dispatched steps with nothing else in flight: suspend exactly as a thrown
          // suspension would, and keep the body for the run's next turn here.
          parkedTurn = true;
          throw new WorkflowSuspended(outcome.wakeAt);
        }
        if (outcome.kind === 'threw') throw outcome.error;
        output = outcome.value;
      } else {
        const body = ctx as WorkflowCtx;
        output = await runInWorkflowCtx(body, () => fn(body, run.input));
      }
      // A compensating cancel may have been requested while this turn ran (or re-derived from a
      // `cancelling` status on recovery): undo + settle cancelled rather than completing, so the cancel
      // is never lost when the body returns without first hitting a suspension point.
      if (this.cancelRequested.has(run.id)) {
        return await this.compensateAndCancel(run, compensations, replay);
      }
      return await this.settleRun(run, { kind: 'completed', output }, turnLease);
    } catch (err) {
      if (err instanceof ContinueAsNew) {
        // Zombie fence first: a fenced turn must not complete the run or fork a continuation.
        if (this.isFenced(run.id)) return await this.echoCurrentStatus(run.id);
        // A cancel in flight wins over continue-as-new: undo + cancel instead of spawning the next run.
        if (this.cancelRequested.has(run.id)) {
          return await this.compensateAndCancel(run, compensations, replay);
        }
        // Hand off to a fresh execution with a clean history: complete this run, then start the next
        // (`<id>~N`) with the new input. Deferred + idempotent by the continuation id, so a crash
        // mid-handoff re-derives the same next run instead of forking.
        await this.store.updateRun(run.id, {
          status: 'completed',
          output: undefined,
          error: undefined,
          updatedAt: new Date(),
        });
        this.emit(
          {
            type: 'run.completed',
            runId: run.id,
            workflow: run.workflow,
            namespace: run.namespace,
          },
          { lifecycle: false },
        );
        void this.notifyParent(run.id, { ok: true, value: undefined });
        const nextId = nextContinuationId(run.id);
        queueMicrotask(
          () =>
            void this.start(run.workflow, err.input, nextId, inheritTenant(run)).catch(
              () => undefined,
            ),
        );
        return { runId: run.id, status: 'completed' };
      }
      if (err instanceof WorkflowBlocked) {
        // No live worker can run the next dispatch (capability/protocol gap) — park the run `blocked`
        // (design §7.5/§7.6) with the structured diagnostics, instead of writing a `pending` checkpoint
        // + dispatching into a queue nobody consumes. The blocked-recovery poll re-drives it when a
        // capable+compatible worker appears. A compensating cancel in flight still wins.
        if (this.cancelRequested.has(run.id)) {
          return await this.compensateAndCancel(run, compensations, replay);
        }
        return await this.settleRun(run, { kind: 'blocked', blocked: err.plan });
      }
      if (err instanceof WorkflowSuspended) {
        // A compensating cancel resumed this run to reach here: undo + cancel instead of re-suspending.
        if (this.cancelRequested.has(run.id)) {
          return await this.compensateAndCancel(run, compensations, replay);
        }
        const suspended = await this.settleRun(
          run,
          { kind: 'suspended', wakeAt: err.wakeAt },
          turnLease,
        );
        suspendedOnFan = err.fan;
        suspendedOnSteps = suspended.status === 'suspended';
        const stamp = this.suspendStamps.get(run.id);
        this.suspendStamps.delete(run.id);
        if (parkedTurn && cont && suspendedOnSteps && stamp !== undefined) {
          this.keepContinuation(cont, stamp);
        }
        return suspended;
      }
      // A cancel in flight that surfaced as a thrown error still settles cancelled (not failed) — the
      // saga undo runs either way; this just keeps the terminal status faithful to the cancel request.
      if (this.cancelRequested.has(run.id)) {
        return await this.compensateAndCancel(run, compensations, replay);
      }
      const error = {
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
        ...codeAndDetails(err),
      };
      // Saga: undo completed steps in reverse — local ones in-process, dispatched ones as durable
      // remote-step dispatches (see `unwindCompensations`) — each made VISIBLE as a `compensate:<step>`
      // step event/checkpoint so a stranded undo is never silently swallowed; a failing one is still
      // skipped so it can't mask the original failure or strand the rest (compensations should be
      // idempotent). A dispatched undo still in flight (or backing off a retry) SUSPENDS the run
      // exactly like an ordinary `ctx.step` dispatch — the next re-drive (the worker's result landing,
      // or the retry backoff elapsing) resumes `unwindCompensations` right where it left off.
      const pending = await this.unwindCompensations(run, compensations, replay);
      if (pending) return await this.settleRun(run, { kind: 'suspended', wakeAt: pending.wakeAt });
      return await this.settleRun(run, { kind: 'failed', error }, turnLease);
    } finally {
      // Release the recovery lease once the run reaches a terminal/suspended state, so the
      // next instance (or the timer poller) can pick it up promptly.
      if (this.awaitedRemoteSteps.get(run.id) === awaitedSteps) {
        this.awaitedRemoteSteps.delete(run.id);
      }
      if (this.awaitedStepFans.get(run.id) === awaitedFans) this.awaitedStepFans.delete(run.id);
      if (cont && this.turnContinuations.get(run.id) === cont)
        this.turnContinuations.delete(run.id);
      // Only the WorkflowSuspended branch above reads the stamp a suspend recorded; any other way out
      // of this turn (a compensation suspend, a thrown settle) must not leave it behind.
      this.suspendStamps.delete(run.id);
      if (!turnLease.released) await this.releaseLeaseBestEffort(run.id);
      if (suspendedOnFan) {
        this.inBackground(this.redriveSettledChildren(run.id, suspendedOnFan));
      }
      // Re-checked by the look the turn makes once it let go of the lease (honorWakeRequests).
      if (suspendedOnSteps && awaitedSteps.size > 0)
        this.awaitedAfterTurn.set(run.id, awaitedSteps);
      if (suspendedOnSteps && awaitedFans.length > 0) {
        this.inBackground(this.redriveSettledStepFans(run.id, awaitedFans));
      }
    }
  }

  /**
   * Undo every registered saga compensation in strict reverse order — the shared unwind both the
   * run-failure path (`runExecution`'s catch) and the compensating-cancel path
   * (`compensateAndCancel`) drive. Every entry, LOCAL or DISPATCHED, gets a NEGATIVE checkpoint seq
   * `-(k + 1)` for its position `k` (0, 1, 2… walking the stack in reverse) — reserved space that can
   * never collide with a body position (those start at 0), so a saga's undo trail composes onto the
   * run's ordinary checkpoint history with no store-schema change, and shows up in run detail exactly
   * like any other step. Deterministic because `compensations` is rebuilt identically on every replay
   * (see `workflow-ctx.ts`), so the same comp always lands on the same negative seq across a crash +
   * re-drive — the crash-safety this whole scheme rests on.
   *
   * A LOCAL entry runs in-process (`runCompensation`), which checkpoints its own outcome — completed,
   * or failed once `compensationRetries` are exhausted — so a crash mid-unwind SKIPS an
   * already-resolved one on the next pass instead of re-running it (and re-spending its retry budget)
   * from attempt 1. A DISPATCHED entry is an ordinary remote-step dispatch under the hood
   * (`dispatchCompensation`): when it needs the run to WAIT — freshly dispatched, still in flight, or
   * backing off a durable retry — this function returns that wait signal immediately (skipping every
   * comp after it in this pass); the CALLER decides how to represent "still unwinding" (see
   * `compensateAndCancel`'s doc comment for why that differs between the two callers). Either way, the
   * run resumes later exactly like any other dispatched step: `completeRemoteResult` completes the
   * negative-seq checkpoint and re-drives, the body replays and deterministically re-throws the same
   * exit it took before (the original failure, or the suspension `compensateAndCancel` resumed from),
   * this function runs again, the now-resolved comp is skipped, and the unwind continues from there.
   *
   * Returns `undefined` once every compensation has resolved — the caller then finalizes the run
   * (`failed` with the ORIGINAL body error, never masked by a comp outcome; or `cancelled`).
   */
  private async unwindCompensations(
    run: WorkflowRun,
    compensations: Compensation[],
    replay?: Map<number, StepCheckpoint>,
  ): Promise<UnwindPending | undefined> {
    for (let i = compensations.length - 1; i >= 0; i -= 1) {
      const comp = compensations[i];
      if (!comp) continue;
      const seq = -(compensations.length - i);
      if ('fn' in comp) {
        const existing = replay?.get(seq) ?? (await this.store.getCheckpoint(run.id, seq));
        if (existing) continue; // already resolved (completed or exhausted-failed) in an earlier pass
        await this.runCompensation(run, comp, seq, replay);
        continue;
      }
      const pending = await this.dispatchCompensation(run, comp, seq, replay);
      if (pending) return pending;
    }
    return undefined;
  }

  /**
   * Run one LOCAL saga compensation, retried up to `compensationRetries`, emitting a
   * `compensate:<step>` step event for its outcome so a stranded undo is visible. Never throws — a
   * permanently-failing compensation is skipped so it can't mask the original failure. Checkpoints
   * its outcome at `seq` (a negative unwind position reserved by {@link unwindCompensations}) so a
   * crash mid-unwind skips an already-resolved undo on a later pass instead of re-running it (and
   * re-spending its retry budget) from attempt 1 — the checkpoint is durability/visibility only; the
   * runtime retry-in-process-back-to-back semantics of `comp.fn()` are unchanged.
   */
  private async runCompensation(
    run: WorkflowRun,
    comp: Extract<Compensation, { fn: () => Promise<void> }>,
    seq: number,
    replay?: Map<number, StepCheckpoint>,
  ): Promise<void> {
    const name = `compensate:${comp.name}`;
    const enqueuedAt = new Date();
    for (let attempt = 1; attempt <= this.compensationRetries; attempt += 1) {
      const startedAt = new Date();
      try {
        await comp.fn();
        this.emit({
          type: 'step.completed',
          runId: run.id,
          workflow: run.workflow,
          name,
          kind: 'local',
          durationMs: Date.now() - startedAt.getTime(),
        });
        const cp = stepCheckpoint({
          runId: run.id,
          seq,
          name,
          kind: 'local',
          status: 'completed',
          attempts: attempt,
          enqueuedAt,
          startedAt,
          finishedAt: new Date(),
        });
        await this.store.saveCheckpoint(cp);
        replay?.set(seq, cp);
        return;
      } catch (err) {
        if (attempt >= this.compensationRetries) {
          const error = { message: err instanceof Error ? err.message : String(err) };
          this.emit({
            type: 'step.failed',
            runId: run.id,
            workflow: run.workflow,
            name,
            kind: 'local',
            error,
            durationMs: Date.now() - startedAt.getTime(),
          });
          const cp = stepCheckpoint({
            runId: run.id,
            seq,
            name,
            kind: 'local',
            status: 'failed',
            attempts: attempt,
            error,
            enqueuedAt,
            startedAt,
            finishedAt: new Date(),
          });
          await this.store.saveCheckpoint(cp);
          replay?.set(seq, cp);
        }
      }
    }
  }

  /**
   * Resolve (or advance) ONE dispatched saga compensation at its reserved negative `seq` — the undo
   * handler is an ordinary remote `@Step`, so this mirrors `callRemote`'s pending/failed/absent
   * branches (engine.ts's `callRemote`), minus the queue/admission and in-memory-`timeoutMs` paths
   * (V1: dispatch direct by name, always durable). Returns the wait signal when the run must pause for
   * this compensation (freshly dispatched, still in flight, or backing off before a durable retry);
   * `undefined` once it's resolved — completed (crash-safe skip), or retries exhausted/non-retryable
   * (already visible: `completeRemoteResult` emitted `step.failed` for `compensate:<name>` when that
   * checkpoint landed — never re-emitted here, and never allowed to block the rest of the unwind or
   * mask the run's original failure).
   */
  private async dispatchCompensation(
    run: WorkflowRun,
    comp: Extract<Compensation, { dispatch: unknown }>,
    seq: number,
    replay?: Map<number, StepCheckpoint>,
  ): Promise<UnwindPending | undefined> {
    const { def, args } = comp.dispatch;
    const name = `compensate:${comp.name}`;
    const existing = replay?.get(seq) ?? (await this.store.getCheckpoint(run.id, seq));
    if (existing?.status === 'completed') return undefined;
    if (existing?.status === 'pending') return {}; // dispatched, awaiting the worker's result
    if (existing?.status === 'failed') {
      const maxAttempts = Math.max(1, def.retries ?? 1);
      const retryable = existing.error?.retryable !== false;
      if (!retryable || existing.attempts >= maxAttempts) return undefined;
      if (existing.wakeAt == null) {
        const wakeAt = this.clock() + backoffDelay(existing.attempts, def);
        const withWakeAt = { ...existing, wakeAt };
        await this.store.saveCheckpoint(withWakeAt);
        replay?.set(seq, withWakeAt);
        return { wakeAt };
      }
      if (this.clock() < existing.wakeAt) return { wakeAt: existing.wakeAt };
      await this.dispatchCompensationAttempt(
        run,
        seq,
        name,
        def,
        args,
        existing.attempts + 1,
        replay,
      );
      return {};
    }
    // Absent: first dispatch.
    await this.dispatchCompensationAttempt(run, seq, name, def, args, 1, replay);
    return {};
  }

  /**
   * Dispatch (or re-dispatch, on a durable retry) one compensation's undo handler — mirrors
   * `callRemote`'s dispatch block (persist the `pending` checkpoint BEFORE handing off to the
   * transport, so a fast result always finds it to complete). Two DIFFERENT names are in play: the
   * checkpoint's `name` is `compensate:<originalStepName>` (what makes this undo show up on the run's
   * timeline, and what `completeRemoteResult` emits `step.completed`/`step.failed` under); the WIRE
   * task's `name` is the undo handler's OWN routing name (`def.name`) — a worker dispatches to the
   * `@Step` it registered, not to this saga-visibility label.
   */
  private async dispatchCompensationAttempt(
    run: WorkflowRun,
    seq: number,
    name: string,
    def: StepDef<StepUndo<unknown, unknown>, unknown>,
    args: StepUndo<unknown, unknown>,
    attempt: number,
    replay?: Map<number, StepCheckpoint>,
  ): Promise<void> {
    if (this.pool.size === 0) throw new Error('remote steps require a Transport');
    // The undo belongs to the tenant that ran the step it undoes — route it off the RUN, never off
    // the executing engine (see {@link stepGroup}).
    const group = stepGroup(def, run.namespace);
    const enqueuedAt = new Date();
    const cp = stepCheckpoint({
      runId: run.id,
      seq,
      name,
      kind: 'remote',
      status: 'pending',
      input: args,
      attempts: attempt,
      workerGroup: group,
      enqueuedAt,
      startedAt: enqueuedAt,
      finishedAt: enqueuedAt,
    });
    await this.store.saveCheckpoint(cp);
    replay?.set(seq, cp);
    await this.pool.dispatch({
      runId: run.id,
      seq,
      name: def.name,
      stepId: cp.stepId,
      group,
      input: args,
      traceparent: this.traceparent?.(),
      context: this.context?.(),
      attempt,
    });
    this.emit({ type: 'step.started', runId: run.id, seq, name, kind: 'remote' });
  }

  /** The seam handed to {@link createWorkflowCtx}: the authoring API reaches durability + lifecycle
   *  (checkpointing, dispatch, child start) through this, so the ctx primitives live in their own
   *  module and the engine stays the orchestrator. */
  private ctxHostFor(
    replay?: Map<number, StepCheckpoint>,
    parentNamespace?: string,
    sticky?: StickyContinuation,
    parentTenant?: Pick<StartOptions, 'tenantId' | 'tenantKind'>,
    /** `replay` is the turn's complete snapshot (see {@link CtxHost.replayComplete}). */
    replayComplete = false,
  ): CtxHost {
    return {
      store: this.store,
      replay,
      replayComplete: replay !== undefined && replayComplete,
      sticky,
      clock: this.clock,
      webhookUrl: this.webhookUrl,
      startStep: (s, previous) => this.startStep(s, previous),
      completeStep: (s) => this.completeStep(s),
      failStep: (s) => this.failStep(s),
      // Route the dispatch by the RUN's tenant (same reason as `startChild` below): the executing
      // engine may be an operator driving every namespace, so the token must come from the run, not
      // from this engine. See {@link stepGroup}.
      callRemote: (runId, seq, step, input, queue, transport, admission) => {
        const routing = { namespace: parentNamespace };
        const call = this.callRemote(runId, seq, step, input, queue, transport, replay, admission, {
          namespace: parentNamespace,
        });
        if (!sticky) return call;
        // In a sticky continuation a call that would suspend parks instead: a later turn
        // re-evaluates it (the same logic, against its freshly read checkpoint).
        return call.catch((err) => {
          if (!(err instanceof WorkflowSuspended) || !sticky.attached) throw err;
          return sticky.park(seq, err.wakeAt, (fresh) =>
            this.callRemote(
              runId,
              seq,
              step,
              input,
              queue,
              transport,
              fresh ? new Map([[seq, fresh]]) : undefined,
              admission,
              { ...routing, fresh: true },
            ),
          ) as Promise<never>;
        });
      },
      callRemoteAll: (runId, positions, step, inputs, opts) =>
        this.callRemoteAll(
          runId,
          positions,
          step,
          inputs,
          opts,
          { namespace: parentNamespace },
          replay,
        ),
      // Defer so a fast child can't reentrantly resume a still-running parent. Stamp the child with
      // the PARENT run's namespace (not this engine's) so a child belongs to the tenant/partition of
      // the run it was spawned from — even when an operator (namespace: undefined, drives every
      // namespace) is the one executing the parent. Otherwise an operator recovery-resuming a
      // `davi-local` pipeline would stamp its `processing` child `default` and it would leak off the
      // tenant's worker pool onto the shared/dev workers.
      startChild: (workflow, input, id, priority, version, parentClose) => {
        this.startChildDeferred(workflow, input, id, {
          priority,
          namespace: parentNamespace,
          // The child belongs to the parent's customer, whichever instance or context drives it.
          ...parentTenant,
          // Absent unless the body pinned one (`ctx.child(ref, input, { version })`) — an omitted
          // pin must stay omitted, so the child keeps resolving `latest` exactly as before.
          version,
          // The policy travels with the child, so a cancel cascade run by ANY instance can read it.
          ...(parentClose ? { tags: [`${PARENT_CLOSE_TAG_PREFIX}${parentClose}`] } : {}),
        });
      },
      noteParentClose: (parentRunId, childId, policy) => {
        let intents = this.parentCloseIntents.get(parentRunId);
        if (!intents) {
          intents = new Map();
          this.parentCloseIntents.set(parentRunId, intents);
        }
        intents.set(childId, policy);
      },
      // Deferred for the same reentrancy reason as `startChild` above. `cancel()` is already
      // idempotent on a terminal/cancelled run (returns its existing status without side effects), so
      // no extra guard is needed here for the failFast replay case (re-issuing the same cancel calls).
      cancelChild: (childId) => {
        queueMicrotask(() => void this.cancelUnchecked(childId).catch(() => undefined));
      },
      // Shallow-merge into the run's searchAttributes (the ctx primitive makes this exactly-once).
      upsertSearchAttributes: async (runId, attrs) => {
        const run = await this.store.getRun(runId);
        await this.store.updateRun(runId, {
          searchAttributes: { ...(run?.searchAttributes ?? {}), ...attrs },
          updatedAt: new Date(),
        });
      },
      signalEntity: (name, key, op, arg, reply) => {
        queueMicrotask(
          () => void this.entities.dispatch(name, key, op, arg, reply).catch(() => undefined),
        );
      },
      // The durable half of a workflow-side entity send: awaited inside the turn (a store write
      // only, never an inline entity turn), so the ctx can checkpoint after it. See Entities.enqueue.
      enqueueEntityOp: (name, key, op, arg, id, reply) =>
        this.entities.enqueue(name, key, op, arg, id, reply),
      // Start/wake the entity for what enqueueEntityOp buffered — deferred like signalEntity above,
      // so it never re-enters a still-executing turn. A failed wake loses nothing: the op stays
      // buffered for the entity's next wait (and recovery's buffered-entity wake).
      kickEntity: (name, key) => {
        queueMicrotask(
          () =>
            void this.entities.kick(name, key).catch((err) => {
              console.warn(
                `[nestjs-durable] waking entity "${name}" key "${key}" failed (its op stays buffered for the next wake):`,
                err,
              );
            }),
        );
      },
      interceptStep: (invocation, body) => this.interceptStep(invocation, body, parentTenant),
    };
  }

  /**
   * Resume a run paused at a {@link WorkflowCtx.breakpoint} (e.g. the dashboard "continue" button).
   * Finds the run's pending breakpoint checkpoint and signals it. Returns null if the run isn't
   * paused at a breakpoint.
   */
  async continue(runId: string): Promise<RunResult | null> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return null;
    const checkpoints = await this.store.listCheckpoints(runId);
    const bp = checkpoints.find(isBreakpoint);
    if (!bp) return null;
    return this.signalUnchecked(breakpointToken(runId, bp.seq), undefined);
  }

  /**
   * Read the latest value a run published for `key` via {@link WorkflowCtx.setEvent} — a
   * side-effect-free query of a live (or finished) run's state. Returns `undefined` if the run
   * never published that key. The suspend-model counterpart of a Temporal query.
   */
  async getEvent<TValue = unknown>(runId: string, key: string): Promise<TValue | undefined> {
    if (this.restrictiveFilter() && (await this.hidden(runId))) return undefined;
    const name = `event:${key}`;
    // Targeted read: the highest-seq checkpoint for this name is the most recent value (a re-published
    // key overwrites at a higher seq), matching the old "last in seq order wins" scan. Falls back to a
    // full listCheckpoints scan (last match in seq-ascending order wins) for a store that omits it.
    if (this.store.getLatestCheckpointByName) {
      const latest = await this.store.getLatestCheckpointByName(runId, name);
      return latest?.output as TValue | undefined;
    }
    // listCheckpoints is ordered by seq ascending, so the last match is the most recent value.
    let latest: TValue | undefined;
    for (const cp of await this.store.listCheckpoints(runId))
      if (cp.name === name) latest = cp.output as TValue;
    return latest;
  }

  /**
   * Register a validator gating `engine.update(runId, name, …)` for runs of `workflow`. The
   * validator runs BEFORE the update is delivered, so a rejection leaves the run untouched. One
   * validator per (workflow, update name); registering again replaces it.
   */
  registerUpdateValidator<TArg>(
    workflow: string,
    name: string,
    validate: UpdateValidator<TArg>,
  ): void {
    this.updateValidators.set(`${workflow}:${name}`, validate as UpdateValidator);
  }

  /**
   * Deliver a validated update to the run waiting at `ctx.onUpdate(name)`. Runs the registered
   * validator (if any) first: on rejection returns `{ accepted: false, reason }` without disturbing
   * the run; otherwise delivers `arg` and resumes, returning `{ accepted: true, run }` (`run` is null
   * if nothing was waiting — a too-early or duplicate update).
   */
  async update(runId: string, name: string, arg: unknown): Promise<UpdateResult> {
    const run = await this.visibleRun(runId);
    if (!run) return { accepted: false, reason: `run ${runId} not found` };
    const validate = this.updateValidators.get(`${run.workflow}:${name}`);
    if (validate) {
      try {
        const reason = await validate(arg);
        if (typeof reason === 'string' && reason.length > 0) return { accepted: false, reason };
      } catch (err) {
        return { accepted: false, reason: err instanceof Error ? err.message : String(err) };
      }
    }
    const result = await this.signalUnchecked(`update:${runId}:${name}`, arg);
    return { accepted: true, run: result };
  }

  /**
   * Plan a dispatch to `token` for a handler requiring `requires` (handshake design §7.5). Returns:
   * - `undefined` — NO live descriptors published on this token: the guard does not engage, so a
   *   pre-handshake fleet (or an in-process transport that advertises none) keeps flowing exactly as
   *   before (design §7.7);
   * - a `routable` plan — ≥1 live worker is capability-capable AND protocol-compatible (dispatch);
   * - a `blocked` plan — descriptors exist but none can run it (park the run, never dispatch into it).
   */
  private async planRoute(
    token: string,
    requires: string[] | undefined,
    fresh = false,
  ): Promise<DispatchPlan | undefined> {
    const descriptors = await this.liveWorkerDescriptors(token, fresh);
    if (descriptors.length === 0) return undefined; // legacy / no-descriptor path — skip the guard
    return planDispatch(requires ?? [], descriptors, this.cpDescriptor, token);
  }

  /** The live descriptors for `token`, reused for {@link workerDescriptorCacheMs}; one read in flight. */
  private liveWorkerDescriptors(token: string, fresh = false): Promise<WorkerDescriptor[]> {
    const opts = fresh ? { fresh: true } : undefined;
    if (this.workerDescriptorCacheMs <= 0) return this.pool.readWorkerDescriptors(token, opts);
    const now = Date.now();
    const cached = this.descriptorCache.get(token);
    if (!fresh && cached && now - cached.at < this.workerDescriptorCacheMs) return cached.read;
    const read = this.pool.readWorkerDescriptors(token, opts);
    const entry = { at: now, read };
    this.descriptorCache.set(token, entry);
    // A failed read is not reused: the next dispatch asks again.
    read.catch(() => {
      if (this.descriptorCache.get(token) === entry) this.descriptorCache.delete(token);
    });
    return read;
  }

  /** Throw {@link WorkflowBlocked} when no live worker can run a dispatch to `token` — so the caller's
   *  run-execution catch parks the run `blocked` (with the plan) instead of persisting a `pending`
   *  checkpoint + dispatching into a queue nobody consumes (design §7.5). A no-op when the guard does
   *  not engage (no descriptors) or a capable+compatible worker exists. */
  private async ensureRoutable(token: string, requires: string[] | undefined): Promise<void> {
    let plan = await this.planRoute(token, requires);
    // Never park a run on reused descriptors: a capable worker may have joined since they were read.
    if (plan?.status === 'blocked') plan = await this.planRoute(token, requires, true);
    if (plan?.status === 'blocked') throw new WorkflowBlocked(plan);
  }

  /**
   * Park a run `blocked` (handshake design §7.5/§7.6): no live worker on its next-dispatch group is
   * capability-capable + protocol-compatible. Persists the `blocked` status with a human reason + the
   * machine `code` + a `wakeAt` so the blocked-recovery poll re-drives it, emits the LOUD structured
   * `capability.unavailable`/`protocol.incompatible` diagnostics (both descriptors + the precise delta),
   * and releases the run lease so any instance can re-drive it. Re-checks the persisted status first so
   * a concurrent cancel/complete is never clobbered. `releaseRunLock` is idempotent, so a caller whose
   * own `finally` also releases (the run-execution path) is safe.
   */
  private async parkBlocked(run: WorkflowRun, blocked: BlockedDispatch): Promise<RunResult> {
    if (this.isFenced(run.id)) return this.echoCurrentStatus(run.id);
    const error: StepError = { message: blocked.reason, code: blocked.code, retryable: true };
    const applied = await (this.store.updateRunIf ?? this.updateRunIfFallback).call(
      this.store,
      run.id,
      SUSPEND_ELIGIBLE_STATUSES,
      {
        status: 'blocked',
        error,
        wakeAt: this.clock() + this.blockedPollMs,
        updatedAt: new Date(),
      },
    );
    // The lease is released best effort on both paths: the park (or the state that beat it) is
    // already persisted, and a failing release must not replace it (see releaseLeaseBestEffort).
    if (!applied) {
      await this.releaseLeaseBestEffort(run.id);
      return this.echoCurrentStatus(run.id);
    }
    this.emit({
      type: 'run.blocked',
      runId: run.id,
      workflow: run.workflow,
      namespace: run.namespace,
      error,
      requires: blocked.requires,
      diagnostics: blocked.diagnostics,
    });
    await this.releaseLeaseBestEffort(run.id);
    return { runId: run.id, status: 'blocked', error };
  }

  /**
   * Of the due `blocked` runs, the ones to re-drive now. A run parked {@link NO_LIVE_WORKER} (a tenant
   * start nothing could route) is re-driven only once a live worker serves its group, at its pinned
   * version when it has one; until then it is re-parked with a longer wait each time, up to
   * {@link NO_LIVE_WORKER_MAX_POLL_MS}, and never reaches `resume` (which would treat it as an
   * unregistered workflow and dead-letter it after `unregisteredWorkflowGraceMs`). Every other
   * blocked run is re-driven as before.
   */
  private async routableBlocked(blocked: WorkflowRun[], nowMs: number): Promise<WorkflowRun[]> {
    const ready: WorkflowRun[] = [];
    for (const run of blocked) {
      if (run.error?.code !== NO_LIVE_WORKER) {
        ready.push(run);
        continue;
      }
      try {
        const routed = await this.routeParkedStart(run, nowMs);
        if (routed) ready.push(routed);
      } catch {
        // A liveness read failed: look again after `blockedPollMs`, not on every poll of an outage.
        await (this.store.updateRunIf ?? this.updateRunIfFallback)
          .call(this.store, run.id, ['blocked'], { wakeAt: nowMs + this.blockedPollMs })
          .catch(() => undefined);
      }
    }
    return ready;
  }

  /**
   * One {@link NO_LIVE_WORKER} run: the run to re-drive (its version taken from the live worker when
   * the start did not pin one and the worker declares it), or `undefined` after re-parking it.
   */
  private async routeParkedStart(
    run: WorkflowRun,
    nowMs: number,
  ): Promise<WorkflowRun | undefined> {
    // A body registered here since (or all along, at the pinned version) runs it, as `resume` would.
    if (this.isRegisteredHere(run)) return run;
    const undeclared = run.tags?.includes(VERSION_UNDECLARED_TAG) === true;
    const route = await this.resolveRemoteByConvention(run, { askFleetForVersion: true });
    const routable =
      route !== undefined &&
      (undeclared || (route.versionDeclared === true && route.version === run.workflowVersion));
    const updateIf = this.store.updateRunIf ?? this.updateRunIfFallback;
    if (!routable) {
      const waited = Math.max(0, nowMs - new Date(run.createdAt).getTime());
      const delay = Math.min(
        NO_LIVE_WORKER_MAX_POLL_MS,
        Math.max(this.blockedPollMs, Math.floor(waited / 10)),
      );
      // No `updatedAt`: the run has not moved, and nothing ages it toward a dead-letter.
      await updateIf.call(this.store, run.id, ['blocked'], { wakeAt: nowMs + delay });
      return undefined;
    }
    if (undeclared && route.versionDeclared === true) {
      // The version a start records comes from the fleet (see `start`): the worker now states it.
      const tags = run.tags?.filter((tag) => tag !== VERSION_UNDECLARED_TAG);
      const applied = await updateIf.call(this.store, run.id, ['blocked'], {
        workflowVersion: route.version,
        tags,
      });
      if (!applied) return undefined;
      return { ...run, workflowVersion: route.version, tags };
    }
    return run;
  }

  /** Runs parked `blocked` whose recovery poll is due (`wakeAt <= nowMs`), namespace-scoped like
   *  {@link resumeDueTimers}. Re-driving one re-checks the live fleet: it dispatches if a
   *  capable+compatible worker has appeared, else re-parks with a fresh `wakeAt` (design §7.5). */
  private async dueBlockedRuns(nowMs: number): Promise<WorkflowRun[]> {
    const blocked = await this.store.listRuns({ statuses: ['blocked'], wakeBefore: nowMs });
    // The due check again, for a store that does not know `wakeBefore`.
    return blocked.filter(
      (r) =>
        (this.namespace === undefined ||
          r.namespace === undefined ||
          poolNamespace(r.namespace) === this.namespace) &&
        r.wakeAt !== undefined &&
        r.wakeAt <= nowMs,
    );
  }

  private async callRemote<TInput, TOutput>(
    runId: string,
    seq: number,
    step: StepDef<TInput, TOutput>,
    input: TInput,
    queue?: string,
    transport?: string,
    replay?: Map<number, StepCheckpoint>,
    admission?: { priority?: number | undefined; fairnessKey?: string | undefined },
    routing?: {
      namespace?: string | undefined;
      parallelGroup?: string | undefined;
      /** `replay` holds this step's checkpoint as just read from the store: no re-read needed. */
      fresh?: boolean | undefined;
    },
  ): Promise<TOutput> {
    const group = stepGroup(step, routing?.namespace);
    // A position the turn's history does not hold is normally a first dispatch: write its `pending`
    // row only if none is there, instead of reading the position first. A row that is there (a turn
    // this one did not see wrote it) is then read and handled below like any other.
    if (
      replay !== undefined &&
      !replay.has(seq) &&
      this.store.insertCheckpointIfAbsent &&
      !step.timeoutMs &&
      this.pool.size > 0 &&
      !(queue && this.admission.handles(queue)) &&
      (await this.dispatchIfAbsent(runId, seq, step, input, group, transport, admission, routing))
    ) {
      throw new WorkflowSuspended();
    }
    // Read the prefix from the per-execution snapshot (avoids the O(N²) replay SELECTs); a seq absent
    // from the snapshot — not yet dispatched, or written after the snapshot — falls back to the store.
    let existing = replay?.get(seq) ?? (await this.store.getCheckpoint(runId, seq));
    // A `pending` step in the SNAPSHOT may already have its result: the snapshot is taken when this
    // execution starts, and the result can land any time after. Every branch below that sees
    // `pending` either suspends on it or WRITES the checkpoint back (`{ ...existing, wakeAt }` stamping
    // the lost-dispatch lease, or a re-dispatch) — written from a stale row, that overwrites the landed
    // `completed` result with `pending` and parks the run on a lease an hour out. So a pending step is
    // re-read from the store before anything acts on it (one read, only at a suspension point).
    if (existing?.status === 'pending' && replay?.has(seq) && !routing?.fresh) {
      existing = (await this.store.getCheckpoint(runId, seq)) ?? existing;
    }
    if (existing && existing.name !== step.name) {
      throw new NonDeterminismError(runId, seq, step.name, existing.name);
    }
    if (existing?.status === 'completed') return existing.output as TOutput;
    if (this.pool.size === 0) throw new Error('remote steps require a Transport');
    // A step with a liveness `timeoutMs` keeps the in-memory await + heartbeat path (re-dispatch a
    // presumed-dead worker). Without one, the call SUSPENDS DURABLY: dispatch, persist a `pending`
    // checkpoint, and let the result resume the run on whichever instance receives it — so a worker
    // pod can scale down or crash mid-step without losing the run or re-running completed work.
    if (step.timeoutMs) return this.callRemoteInMemory(runId, seq, step, input, transport, group);
    if (existing?.status === 'pending') {
      this.awaitedRemoteSteps.get(runId)?.add(seq);
      // Dispatched; normally we just keep waiting for the result to resume the run. But a LOST dispatch
      // (worker crashed with no result, or the transport dropped the job) would hang here forever — a
      // reconcile re-drive replays straight back to this guard. Opt-in self-heal: once the step has been
      // pending longer than `remoteRedispatchMs`, re-dispatch the same stepId (the idempotent step
      // re-runs, its result resumes the run), bounded by `remoteRedispatchMax` so a never-settling step
      // fails instead of looping. Unset (default) keeps the by-design "re-suspend, never re-dispatch".
      if (this.remoteRedispatchMs == null) throw new WorkflowSuspended();
      // Stamp a redispatch deadline (clock-space, persisted) the first time we see this pending step,
      // stable across replays and crashes — mirrors the failed-retry backoff below. The run's wakeAt
      // becomes this deadline, so a reconcile re-drive lands exactly when it's due to re-dispatch.
      if (existing.wakeAt == null) {
        const wakeAt = this.clock() + this.remoteRedispatchMs;
        // The result may have settled the row since it was read: then nothing was written, and the
        // step is re-read from the store.
        if (!(await this.savePendingCheckpoint({ ...existing, wakeAt }))) {
          return this.callRemote(
            runId,
            seq,
            step,
            input,
            queue,
            transport,
            undefined,
            admission,
            routing,
          );
        }
        // The run parks on the deadline, but no later than `reconcileMs`: the result's wake is the
        // run's only other way forward, and a wake dropped by a crash or a held lease would otherwise
        // leave a finished step unnoticed until the redispatch deadline (an hour, say). An early wake
        // replays back here and re-parks.
        throw new WorkflowSuspended(this.stepLeaseWakeAt(wakeAt));
      }
      if (this.clock() < existing.wakeAt) {
        throw new WorkflowSuspended(this.stepLeaseWakeAt(existing.wakeAt));
      }
      // Past the deadline with no result — the dispatch is presumed lost. Re-dispatch (bounded by
      // `remoteRedispatchMax` so a step that never settles fails the run instead of looping forever).
      if (existing.attempts >= this.remoteRedispatchMax) {
        throw new RemoteStepError({
          message: `remote step "${step.name}" lost — no result after ${existing.attempts} re-dispatch(es)`,
          code: 'remote_step_lost',
        });
      }
      const reAttempt = existing.attempts + 1;
      const nextDeadline = this.clock() + this.remoteRedispatchMs;
      const reEnqueuedAt = new Date();
      const claimed = await this.savePendingCheckpoint({
        ...existing,
        attempts: reAttempt,
        wakeAt: nextDeadline,
        enqueuedAt: reEnqueuedAt,
        startedAt: reEnqueuedAt,
        finishedAt: reEnqueuedAt,
        // Same observable marker the polyglot `call` path stamps (see redriveLostCall): the step's own
        // trail distinguishes a lost-dispatch re-drive from a failure retry.
        events: [
          ...(existing.events ?? []),
          lostStepEvent(this.clock(), reAttempt, 'redispatched'),
        ],
      });
      if (!claimed) {
        return this.callRemote(
          runId,
          seq,
          step,
          input,
          queue,
          transport,
          undefined,
          admission,
          routing,
        );
      }
      await this.dispatchRemoteTask({
        runId,
        seq,
        name: step.name,
        stepId: existing.stepId ?? stepId(runId, seq),
        group: existing.workerGroup ?? group,
        input: existing.input,
        priority: admission?.priority,
        attempt: reAttempt,
        transport,
        // A fan's steps are joined by its barrier, not a parked body: their results stay shared.
        replyHere: routing?.parallelGroup === undefined,
      });
      this.emit({
        type: 'step.started',
        runId,
        seq,
        name: step.name,
        kind: 'remote',
        redispatched: true,
      });
      throw new WorkflowSuspended(this.stepLeaseWakeAt(nextDeadline));
    }

    // Durable retry: a failed attempt re-dispatches up to `retries`, spacing attempts by `backoff` —
    // unless the worker marked the error non-retryable (a deterministic verdict like a declined card).
    // The retry deadline is stamped on the failed checkpoint as `wakeAt` (clock-space, persisted) the
    // first time we see it, so it's stable across replays and survives a crash.
    let attempt = 1;
    if (existing?.status === 'failed') {
      const maxAttempts = Math.max(1, step.retries ?? 1);
      const retryable = existing.error?.retryable !== false;
      if (!retryable || existing.attempts >= maxAttempts) throw new RemoteStepError(existing.error);
      if (existing.wakeAt == null) {
        const wakeAt = this.clock() + backoffDelay(existing.attempts, step);
        await this.store.saveCheckpoint({ ...existing, wakeAt });
        throw new WorkflowSuspended(wakeAt);
      }
      if (this.clock() < existing.wakeAt) throw new WorkflowSuspended(existing.wakeAt);
      attempt = existing.attempts + 1;
    }

    // Capability/protocol routing guard (handshake design §7.5): BEFORE consuming an admission slot or
    // writing a `pending` checkpoint, ensure a live worker on this step's group is capability-capable
    // AND protocol-compatible. If descriptors are published on the group but none qualifies, throw
    // `WorkflowBlocked` — the run-execution catch parks the run `blocked` (with a `wakeAt` for the
    // recovery poll) so it neither dispatches into a queue nobody consumes nor leaves a `pending` row a
    // later re-drive mistakes for "already dispatched". No descriptors published → guard skipped, the
    // legacy fleet keeps flowing (design §7.7).
    await this.ensureRoutable(group, step.requires);

    const id = stepId(runId, seq);
    // Flow control: a queued call that can't be admitted (concurrency/rate) does NOT dispatch — the
    // run re-suspends with the queue's retry time and the timer poller re-tries admission later, so
    // the limit is durable. The admitted slot is released when the result lands (completeRemoteResult).
    if (queue && this.admission.handles(queue)) {
      // Admission carries the per-call priority + fairness key (default the runId so each run is its
      // own fairness bucket), and the stepId as a STABLE waiter id so the backend tracks one waiter
      // across this call's durable retries. Ordering lives in the backend (in-process by default, or
      // global) — this is the dispatch/admission layer, not the positional replay path.
      const decision = await this.admission.tryAdmit(queue, {
        priority: admission?.priority,
        key: admission?.fairnessKey ?? runId,
        waiterId: id,
      });
      if (!decision.ok) {
        // Remember this run as blocked on `queue` so a freed-slot signal can wake it early.
        const waiters = this.queueWaiters.get(queue) ?? new Set<string>();
        waiters.add(runId);
        this.queueWaiters.set(queue, waiters);
        throw new WorkflowSuspended(decision.retryAt);
      }
      this.queueWaiters.get(queue)?.delete(runId);
      this.stepQueue.set(id, queue);
    }

    const enqueuedAt = new Date();
    // Persist the pending checkpoint BEFORE dispatching, so a fast result always finds it to complete.
    await this.store.saveCheckpoint({
      runId,
      seq,
      name: step.name,
      kind: 'remote',
      stepId: id,
      status: 'pending',
      input,
      attempts: attempt,
      workerGroup: group,
      ...(routing?.parallelGroup !== undefined ? { parallelGroup: routing.parallelGroup } : {}),
      enqueuedAt,
      startedAt: enqueuedAt, // placeholders until the worker result lands
      finishedAt: enqueuedAt,
    });
    await this.dispatchRemoteTask({
      runId,
      seq,
      name: step.name,
      stepId: id,
      group,
      input,
      priority: admission?.priority,
      attempt,
      transport,
      replyHere: routing?.parallelGroup === undefined,
    });
    this.emit({ type: 'step.started', runId, seq, name: step.name, kind: 'remote' });
    this.awaitedRemoteSteps.get(runId)?.add(seq);
    throw new WorkflowSuspended();
  }

  /**
   * {@link callRemote}'s first dispatch of a step, written with
   * {@link StateStore.insertCheckpointIfAbsent}: resolves whether it wrote the `pending` row and
   * dispatched. `false` when the position already has a row, or when no live worker can take the
   * step (the read-first path then decides, so a step that is in fact done is never blocked).
   */
  private async dispatchIfAbsent<TInput>(
    runId: string,
    seq: number,
    step: StepDef<TInput, unknown>,
    input: TInput,
    group: string,
    transport: string | undefined,
    admission: { priority?: number | undefined; fairnessKey?: string | undefined } | undefined,
    routing: { parallelGroup?: string | undefined } | undefined,
  ): Promise<boolean> {
    try {
      await this.ensureRoutable(group, step.requires);
    } catch (err) {
      if (err instanceof WorkflowBlocked) return false;
      throw err;
    }
    const id = stepId(runId, seq);
    const enqueuedAt = new Date();
    const wrote = await (
      this.store.insertCheckpointIfAbsent as NonNullable<StateStore['insertCheckpointIfAbsent']>
    ).call(this.store, {
      runId,
      seq,
      name: step.name,
      kind: 'remote',
      stepId: id,
      status: 'pending',
      input,
      attempts: 1,
      workerGroup: group,
      ...(routing?.parallelGroup !== undefined ? { parallelGroup: routing.parallelGroup } : {}),
      enqueuedAt,
      startedAt: enqueuedAt, // placeholders until the worker result lands
      finishedAt: enqueuedAt,
    });
    if (!wrote) return false;
    await this.dispatchRemoteTask({
      runId,
      seq,
      name: step.name,
      stepId: id,
      group,
      input,
      priority: admission?.priority,
      attempt: 1,
      transport,
      replyHere: routing?.parallelGroup === undefined,
    });
    this.emit({ type: 'step.started', runId, seq, name: step.name, kind: 'remote' });
    this.awaitedRemoteSteps.get(runId)?.add(seq);
    return true;
  }

  /**
   * Whether a `pending` step a turn just read only waits for its result: {@link callRemote} would
   * suspend on it without writing (no redispatch deadline to stamp, the one stamped not yet due).
   */
  private stepIsWaiting(cp: StepCheckpoint): boolean {
    if (this.remoteRedispatchMs == null) return true;
    return cp.wakeAt != null && this.clock() < cp.wakeAt;
  }

  /**
   * `ctx.all` over a `@Step`: one durable step per input, dispatched together, joined once. The ctx
   * reserves the whole position block up front, so replay re-derives the same seqs.
   *
   * Each turn reads the fan's checkpoints fresh, hands every step that already has one to
   * {@link callRemote} (which owns the completed / pending-lease / failed-retry rules), and sends
   * the steps nobody has sent yet: all of them, or with `concurrency`, the next wave once the last
   * one has drained. New steps are written `pending` BEFORE any is dispatched, so a turn that runs
   * concurrently with this one finds them already sent instead of sending them again. The join
   * barrier ({@link stepFanStillRunning}) then wakes the parent once per wave, not once per result.
   */
  private async callRemoteAll<TInput, TOutput>(
    runId: string,
    positions: number[],
    step: StepDef<TInput, TOutput>,
    inputs: TInput[],
    opts: {
      mode: 'waitAll' | 'failFast';
      concurrency?: number | undefined;
      transport?: string | undefined;
      admission?: { priority?: number | undefined; fairnessKey?: string | undefined };
      settle?: boolean | undefined;
    },
    routing?: { namespace?: string | undefined },
    replay?: Map<number, StepCheckpoint>,
  ): Promise<TOutput[] | Settled<TOutput>[]> {
    if (step.timeoutMs) {
      throw new Error(
        `ctx.all: step "${step.name}" has a liveness timeoutMs; a step fan needs durable steps`,
      );
    }
    if (
      opts.concurrency !== undefined &&
      (!Number.isInteger(opts.concurrency) || opts.concurrency < 1)
    ) {
      throw new Error(`ctx.all: concurrency must be a positive integer, got ${opts.concurrency}`);
    }
    if (this.pool.size === 0) throw new Error('remote steps require a Transport');
    const first = positions[0] as number;
    const last = positions[positions.length - 1] as number;
    const group = stepFanGroup(first, positions.length, opts.mode);
    const bySeq = await this.fanCheckpoints(runId, positions, replay);

    const outputs: TOutput[] = new Array(inputs.length);
    const failures: GatherItemFailure[] = [];
    const unsent: number[] = [];
    let inFlight = 0;
    let highest = -1;
    let wakeAt: number | undefined;
    for (let i = 0; i < inputs.length; i += 1) {
      const seq = positions[i] as number;
      const cp = bySeq.get(seq);
      if (!cp) {
        unsent.push(i);
        continue;
      }
      if (cp.name !== step.name) throw new NonDeterminismError(runId, seq, step.name, cp.name);
      if (seq > highest) highest = seq;
      if (cp.status === 'completed') {
        outputs[i] = cp.output as TOutput;
        continue;
      }
      // Still out, and nothing to write for it: this turn read it a moment ago, so it waits on it
      // without reading it again. A result landing since then wakes the run once this turn ends.
      if (cp.status === 'pending' && this.stepIsWaiting(cp)) {
        inFlight += 1;
        if (cp.wakeAt != null) {
          const at = this.stepLeaseWakeAt(cp.wakeAt);
          wakeAt = Math.min(wakeAt ?? at, at);
        }
        continue;
      }
      try {
        outputs[i] = await this.callRemote(
          runId,
          seq,
          step,
          inputs[i] as TInput,
          undefined,
          opts.transport,
          undefined,
          opts.admission,
          { ...routing, parallelGroup: group },
        );
      } catch (err) {
        if (err instanceof WorkflowSuspended) {
          inFlight += 1;
          if (err.wakeAt !== undefined) wakeAt = Math.min(wakeAt ?? err.wakeAt, err.wakeAt);
        } else if (err instanceof RemoteStepError) {
          const failure = {
            index: i,
            id: stepId(runId, seq),
            error: err.message,
            ...codeAndDetails(err),
          };
          if (opts.mode === 'failFast') throw new GatherError([failure], inputs.length);
          failures.push(failure);
        } else {
          throw err;
        }
      } finally {
        // The fan's own barrier and re-drive cover these seqs; the single-step re-drive would
        // wake the parent on the first settled one.
        this.awaitedRemoteSteps.get(runId)?.delete(seq);
      }
    }

    if (inFlight === 0 && highest >= 0) this.turnSettledFans.get(runId)?.set(first, highest);
    const batch =
      inFlight > 0
        ? []
        : opts.concurrency === undefined
          ? unsent
          : unsent.slice(0, opts.concurrency);
    if (batch.length > 0) {
      const lease = await this.sendStepFan(
        runId,
        positions,
        step,
        inputs,
        batch,
        group,
        opts,
        routing,
      );
      if (lease !== undefined) {
        const at = this.stepLeaseWakeAt(lease);
        wakeAt = Math.min(wakeAt ?? at, at);
      }
    }

    if (inFlight + batch.length > 0) {
      this.awaitedStepFans.get(runId)?.push({ from: first, to: last });
      throw new WorkflowSuspended(wakeAt);
    }
    if (opts.settle) {
      const failed = new Map(failures.map((f) => [f.index, f]));
      // `outputs` has a hole at every failed index, which `map` would skip.
      return Array.from(outputs, (value, i): Settled<TOutput> => {
        const f = failed.get(i);
        if (!f) return { status: 'fulfilled', value };
        const { index: _index, ...rejected } = f;
        return { status: 'rejected', ...rejected };
      });
    }
    if (failures.length > 0) throw new GatherError(failures, inputs.length);
    return outputs;
  }

  /**
   * The checkpoints of a step fan's seqs, by seq. A settled one is taken from the turn's snapshot
   * (`replay`), since nothing but a turn of the run changes it once settled; one the snapshot holds
   * `pending`, or does not hold, is read again, as {@link callRemote} does for a single step: its
   * result may have landed since. The fan's last turn so reads nothing it already read.
   */
  private async fanCheckpoints(
    runId: string,
    positions: number[],
    replay: Map<number, StepCheckpoint> | undefined,
  ): Promise<Map<number, StepCheckpoint>> {
    const bySeq = new Map<number, StepCheckpoint>();
    const reread: number[] = [];
    for (const seq of positions) {
      const cp = replay?.get(seq);
      if (cp && (cp.status === 'completed' || cp.status === 'failed')) bySeq.set(seq, cp);
      else reread.push(seq);
    }
    if (reread.length === 0) return bySeq;
    if (reread.length === positions.length || !this.store.getCheckpoints) {
      const wanted = new Set(reread);
      for (const cp of await this.store.listCheckpoints(runId)) {
        if (wanted.has(cp.seq)) bySeq.set(cp.seq, cp);
      }
      return bySeq;
    }
    for (let at = 0; at < reread.length; at += FAN_REREAD_CHUNK) {
      const read = await this.store.getCheckpoints(runId, reread.slice(at, at + FAN_REREAD_CHUNK));
      for (const cp of read) bySeq.set(cp.seq, cp);
    }
    return bySeq;
  }

  /** Write a round of a step fan's checkpoints: one call where the store batches, else chunked. */
  private async saveFanCheckpoints(checkpoints: StepCheckpoint[]): Promise<void> {
    if (this.store.saveCheckpoints) {
      await this.store.saveCheckpoints(checkpoints);
      return;
    }
    for (let at = 0; at < checkpoints.length; at += STEP_FAN_CHUNK) {
      await Promise.all(
        checkpoints.slice(at, at + STEP_FAN_CHUNK).map((cp) => this.store.saveCheckpoint(cp)),
      );
    }
  }

  /**
   * Write the `pending` checkpoints of a step fan's new steps and dispatch them, in rounds of
   * {@link STEP_FAN_SEND_ROUND}: a round's steps are dispatched once its checkpoints commit, while the
   * next round's are written. One {@link StateStore.saveCheckpoints} call and one
   * {@link TransportPool.dispatchMany} per round, where the store and transport have them.
   *
   * No result can wake the run before every round is written: the run is `running` under this
   * turn's lease until the turn suspends. A send cut short leaves the unwritten steps without a
   * checkpoint, and the replay sends them once the written ones settle.
   */
  private async sendStepFan<TInput, TOutput>(
    runId: string,
    positions: number[],
    step: StepDef<TInput, TOutput>,
    inputs: TInput[],
    batch: number[],
    group: string,
    opts: {
      transport?: string | undefined;
      admission?: { priority?: number | undefined; fairnessKey?: string | undefined };
    },
    routing?: { namespace?: string | undefined },
  ): Promise<number | undefined> {
    const workerGroup = stepGroup(step, routing?.namespace);
    await this.ensureRoutable(workerGroup, step.requires);
    const enqueuedAt = new Date();
    const lease =
      this.remoteRedispatchMs == null ? undefined : this.clock() + this.remoteRedispatchMs;
    const checkpoints = batch.map((i): StepCheckpoint => {
      const seq = positions[i] as number;
      return {
        runId,
        seq,
        name: step.name,
        kind: 'remote',
        stepId: stepId(runId, seq),
        status: 'pending',
        input: inputs[i],
        attempts: 1,
        workerGroup,
        parallelGroup: group,
        enqueuedAt,
        startedAt: enqueuedAt,
        finishedAt: enqueuedAt,
        ...(lease !== undefined ? { wakeAt: lease } : {}),
      };
    });
    const traceparent = this.traceparent?.();
    const context = this.context?.();
    const dispatches: Promise<void>[] = [];
    try {
      for (let from = 0; from < checkpoints.length; from += STEP_FAN_SEND_ROUND) {
        const round = checkpoints.slice(from, from + STEP_FAN_SEND_ROUND);
        await this.saveFanCheckpoints(round);
        const dispatch = this.pool.dispatchMany(
          round.map((cp, k) => ({
            runId,
            seq: cp.seq,
            name: step.name,
            stepId: cp.stepId as string,
            group: workerGroup,
            input: inputs[batch[from + k] as number],
            traceparent,
            context,
            priority: opts.admission?.priority,
            attempt: 1,
          })),
          opts.transport,
        );
        // Awaited below; a rejection is not left unhandled while the next round is written.
        dispatch.catch(() => {});
        dispatches.push(dispatch);
      }
    } finally {
      await Promise.allSettled(dispatches);
    }
    await Promise.all(dispatches);
    for (const cp of checkpoints) {
      this.emit({ type: 'step.started', runId, seq: cp.seq, name: step.name, kind: 'remote' });
    }
    if (lease !== undefined) {
      this.noteFanLease(
        runId,
        checkpoints.map((cp) => cp.seq),
        lease,
      );
    }
    return lease;
  }

  /** Remember a step settled here, forgetting entries older than a lease so the map stays small. */
  private noteSettledHere(key: string): void {
    this.noteRecent(this.settledHere, key);
  }

  /**
   * Record `key` in a "happened here recently" map and drop the entries older than a lease. A key is
   * re-inserted at the end, so the map stays in the order its keys were noted and the stale ones are
   * all at its front: pruning stops at the first fresh entry instead of walking the whole map.
   */
  private noteRecent(map: Map<string, number>, key: string): void {
    const now = this.clock();
    map.delete(key);
    map.set(key, now);
    for (const [k, at] of map) {
      if (now - at <= this.leaseMs) break;
      map.delete(k);
    }
  }

  /**
   * Whether this turn of `run` may run in a sticky continuation (see `sticky-continuation.ts`). Not
   * while the engine drains, for a cancel being compensated, nor when execution wrappers are
   * registered: a resumed body runs in the async scope of the turn that started it, and a wrapper
   * (a span, a log batch) expects one scope per turn.
   */
  private stickyEligible(run: WorkflowRun): boolean {
    return (
      this.sticky.enabled &&
      !this.draining &&
      run.status !== 'cancelling' &&
      !this.cancelRequested.has(run.id) &&
      !hasDurableExecutionWrappers()
    );
  }

  /**
   * The continuation this instance parked for `run`, if it is still the run's latest turn: the run
   * is `suspended` with the very stamp this instance's suspend wrote, on the same body and version.
   * Any other settle in between (another instance's turn, a retry, a cancel) changed the stamp, and
   * the run replays instead. Taking it removes it from the cache.
   */
  private takeContinuation(run: WorkflowRun, fn: WorkflowFn): StickyContinuation | undefined {
    const cont = this.sticky.take(run.id);
    if (!cont) return undefined;
    const valid =
      cont.fn === fn &&
      cont.workflowVersion === run.workflowVersion &&
      run.status === 'suspended' &&
      cont.stamp !== undefined &&
      run.updatedAt?.getTime() === cont.stamp;
    if (!valid) {
      this.sticky.misses += 1;
      return undefined;
    }
    this.sticky.hits += 1;
    return cont;
  }

  /** Keep `cont` (parked, detached) for the run's next turn here, stamped with its suspend write. */
  private keepContinuation(cont: StickyContinuation, stamp: number): void {
    if (cont.unusable) return;
    cont.stamp = stamp;
    // Everything up to the park point is consumed; later positions read the store.
    cont.replay.clear();
    this.sticky.put(cont);
  }

  /**
   * The checkpoints of the steps `cont` is parked on, as a replay would see them: in one read when
   * the store batches, and without the input of a step that completed (what
   * {@link StateStore.getCheckpointsForSettle} leaves out). A step still open or failed is read
   * whole, since a re-dispatch or a retry sends its input again.
   */
  private async readParked(
    runId: string,
    cont: StickyContinuation,
  ): Promise<Map<number, StepCheckpoint | null>> {
    const fresh = new Map<number, StepCheckpoint | null>();
    for (const seq of cont.parked.keys()) fresh.set(seq, cont.hints.get(seq) ?? null);
    cont.hints.clear();
    const seqs = [...fresh].flatMap(([seq, cp]) => (cp ? [] : [seq]));
    if (seqs.length === 0) return fresh;
    const lean = this.store.getCheckpointsForSettle ?? this.store.getCheckpoints;
    if (lean) {
      for (const cp of await lean.call(this.store, runId, seqs)) fresh.set(cp.seq, cp);
    } else {
      for (const seq of seqs) fresh.set(seq, await this.store.getCheckpoint(runId, seq));
    }
    if (lean === this.store.getCheckpointsForSettle) {
      for (const seq of seqs) {
        const cp = fresh.get(seq);
        if (cp && cp.status !== 'completed')
          fresh.set(seq, await this.store.getCheckpoint(runId, seq));
      }
    }
    return fresh;
  }

  /**
   * The run's checkpoints as a turn replays them: {@link StateStore.listCheckpointsForReplay} when
   * the store has it (no input on a completed row), else {@link StateStore.listCheckpoints}.
   */
  private replayCheckpoints(runId: string): Promise<StepCheckpoint[]> {
    return this.store.listCheckpointsForReplay
      ? this.store.listCheckpointsForReplay(runId)
      : this.store.listCheckpoints(runId);
  }

  /** {@link StateStore.saveCheckpointIfPending}, or a plain save on a store without it. */
  private async savePendingCheckpoint(checkpoint: StepCheckpoint): Promise<boolean> {
    if (this.store.saveCheckpointIfPending) return this.store.saveCheckpointIfPending(checkpoint);
    await this.store.saveCheckpoint(checkpoint);
    return true;
  }

  /**
   * {@link savePendingCheckpoint} for checkpoints at distinct seqs of one run: one
   * {@link StateStore.saveCheckpointsIfPending} call when the store has it, else one write each.
   * Never rejects as a whole: a write that failed is reported as that entry's error, and the batch
   * call rejecting means it wrote nothing, so the entries are then written one by one.
   */
  private async savePendingCheckpoints(
    checkpoints: StepCheckpoint[],
  ): Promise<(boolean | { error: unknown })[]> {
    if (checkpoints.length > 1 && this.store.saveCheckpointsIfPending) {
      try {
        const wrote = await this.store.saveCheckpointsIfPending(checkpoints);
        return checkpoints.map((_, i) => wrote[i] === true);
      } catch {
        // Fall through: one bad row must not fail the whole batch.
      }
    }
    const settled = await Promise.allSettled(
      checkpoints.map((cp) => this.savePendingCheckpoint(cp)),
    );
    return settled.map((s) => (s.status === 'fulfilled' ? s.value : { error: s.reason }));
  }

  /**
   * Settle steps of one run at distinct seqs from their results ({@link StepSettlement}s, `settled[i]`
   * being the `pending` row `settlements[i]` settles): one
   * {@link StateStore.settleCheckpointsIfPending} call when the store has it, which writes only what
   * a result changes, else the whole rows through {@link savePendingCheckpoints}. Never rejects as a
   * whole, the same way.
   */
  private async settlePendingCheckpoints(
    settlements: StepSettlement[],
    settled: StepCheckpoint[],
  ): Promise<(boolean | { error: unknown })[]> {
    const settle = this.store.settleCheckpointsIfPending?.bind(this.store);
    if (!settle) {
      // A settled step has no dispatch lease left (see StateStore.settleCheckpointsIfPending).
      return this.savePendingCheckpoints(
        settlements.map((s, i) => ({ ...(settled[i] as StepCheckpoint), ...s, wakeAt: undefined })),
      );
    }
    if (settlements.length > 1) {
      try {
        const wrote = await settle(settlements);
        return settlements.map((_, i) => wrote[i] === true);
      } catch {
        // Fall through: one bad row must not fail the whole batch.
      }
    }
    const one = await Promise.allSettled(settlements.map((s) => settle([s])));
    return one.map((s) => (s.status === 'fulfilled' ? s.value[0] === true : { error: s.reason }));
  }

  /**
   * The checkpoints of one run at distinct `seqs`, each as its own outcome: one
   * {@link StateStore.getCheckpoints} call when the store has it, else one read each. The batch
   * call rejecting falls back to one read each, so a failing read fails only its own entry.
   */
  private async readCheckpoints(
    runId: string,
    seqs: number[],
  ): Promise<PromiseSettledResult<StepCheckpoint | null>[]> {
    // Without the column-wise settle, the settle writes the rows it read back whole.
    const forSettle = this.store.settleCheckpointsIfPending
      ? this.store.getCheckpointsForSettle?.bind(this.store)
      : undefined;
    if (forSettle) {
      if (seqs.length > 1) {
        try {
          const bySeq = new Map((await forSettle(runId, seqs)).map((cp) => [cp.seq, cp]));
          return seqs.map((seq) => ({ status: 'fulfilled', value: bySeq.get(seq) ?? null }));
        } catch {
          // Fall through: read them one by one.
        }
      }
      return Promise.allSettled(
        seqs.map(async (seq) => (await forSettle(runId, [seq]))[0] ?? null),
      );
    }
    if (seqs.length > 1 && this.store.getCheckpoints) {
      try {
        const bySeq = new Map(
          (await this.store.getCheckpoints(runId, seqs)).map((cp) => [cp.seq, cp]),
        );
        return seqs.map((seq) => ({ status: 'fulfilled', value: bySeq.get(seq) ?? null }));
      } catch {
        // Fall through: read them one by one.
      }
    }
    return Promise.allSettled(seqs.map((seq) => this.store.getCheckpoint(runId, seq)));
  }

  /** Enqueue a remote step task to its worker group via the transport pool. Shared by the initial
   *  dispatch, the opt-in self-heal re-dispatch (see `remoteRedispatchMs`), and the explicit
   *  {@link redispatchPending}. Carries the current trace/context so a re-dispatch is traceable. */
  private dispatchRemoteTask(task: {
    /** Ask for the result back here (a single `ctx.step` the body may be parked on). */
    replyHere?: boolean | undefined;
    runId: string;
    seq: number;
    name: string;
    stepId: string;
    group: string;
    input: unknown;
    attempt: number;
    priority?: number | undefined;
    transport?: string | undefined;
  }): Promise<void> {
    return this.pool.dispatch(
      {
        runId: task.runId,
        seq: task.seq,
        name: task.name,
        stepId: task.stepId,
        group: task.group,
        input: task.input,
        traceparent: this.traceparent?.(),
        context: this.context?.(),
        priority: task.priority,
        attempt: task.attempt,
        ...(task.replyHere && this.repliesRouted && !this.draining
          ? { replyTo: this.instanceId }
          : {}),
      },
      task.transport,
    );
  }

  /**
   * Run `work` after every earlier `work` for the same run on this instance has settled. A result
   * resumes its run inline, and `execute` lets this instance into a lease it already holds — so two
   * results of one run handled at once here would run two turns of it concurrently. Results of
   * different runs still go in parallel, which is what a results consumer with concurrency > 1 is for.
   */
  private serializedPerRun(runId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.resultChains.get(runId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.catch(() => undefined);
    this.resultChains.set(runId, tail);
    void tail.then(() => {
      if (this.resultChains.get(runId) === tail) this.resultChains.delete(runId);
    });
    return next;
  }

  /**
   * Complete a durable remote step from its worker result — runs on whichever instance receives the
   * result (the dispatching one may be gone), so the run is crash/scale-safe. Resolves whether the
   * run should now be resumed: not for a duplicate or late delivery (the checkpoint isn't `pending`),
   * a run already finished, or a step fan whose barrier is still closed.
   *
   * Results of one run are settled in batches: the first starts a batch, and the ones that arrive
   * while it is being written form the next. Under load a wide fan's results are written by one
   * {@link StateStore.saveCheckpointsIfPending} call per batch, and the fan's barrier is asked only
   * by a batch with no more of the fan's results queued behind it. A result resolves only once its
   * own write has committed, so the transport acknowledges nothing that is not durable yet. How
   * large a batch gets is bounded by how many results the transport hands over at once.
   */
  private completeRemoteResult(result: StepResult): Promise<ResultWake> {
    return new Promise((resolve, reject) => {
      const entry = { result, resolve, reject };
      const queued = this.resultQueues.get(result.runId);
      if (queued) {
        queued.push(entry);
        return;
      }
      const queue = [entry];
      this.resultQueues.set(result.runId, queue);
      void this.drainResultQueue(result.runId, queue);
    });
  }

  /** Settle `queue` (a run's queued results) batch by batch until it is empty, then retire it. */
  private async drainResultQueue(runId: string, queue: QueuedResult[]): Promise<void> {
    // Results delivered in the same tick as the first join its batch.
    await Promise.resolve();
    while (queue.length > 0) {
      const batch = queue.splice(0, RESULT_BATCH_MAX);
      let outcomes: ResultOutcome[];
      try {
        outcomes = await this.completeRemoteResults(
          runId,
          batch.map((q) => q.result),
          (from, to) => queue.some(({ result }) => result.seq >= from && result.seq <= to),
        );
      } catch (err) {
        outcomes = batch.map(() => ({ error: err }));
      }
      batch.forEach((q, i) => {
        const outcome = outcomes[i] ?? false;
        if (isResultError(outcome)) q.reject(outcome.error);
        else q.resolve(outcome);
      });
    }
    // Same tick as the empty check: a result arriving later starts a new queue.
    this.resultQueues.delete(runId);
  }

  /**
   * Settle a batch of one run's step results. At most one of them resolves `true` (resume the run):
   * that resume replays every write of the batch, so a second would only replay it again. A result
   * whose read or write failed resolves its error, and the transport redelivers just that one.
   *
   * `queuedIn(from, to)` says whether a result for a seq in that range is already waiting for this
   * run's next batch on this instance. A fan with one waiting is not asked its barrier: that result
   * asks it once its own batch is written (as a settle, or as a redelivery of a settled step), so
   * under a backlog the barrier is read once per drained queue rather than once per batch.
   */
  private async completeRemoteResults(
    runId: string,
    results: StepResult[],
    queuedIn: (from: number, to: number) => boolean = () => false,
  ): Promise<ResultOutcome[]> {
    // While these results settle here, a post-turn re-drive of the same steps waits for this to
    // decide instead of racing its resume (see `settlingHere`).
    const done = this.noteSettling(runId, results);
    try {
      return await this.completeRemoteResultsNow(runId, results, queuedIn);
    } finally {
      done();
    }
  }

  /**
   * Mark `results` of `runId` as settling on this instance until the returned function is called:
   * {@link redriveSettledSteps} awaits them before it decides whether this instance's own resume
   * drives the run.
   */
  private noteSettling(runId: string, results: StepResult[]): () => void {
    let finish!: () => void;
    const settling = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const keys = results.map((r) => `${runId}:${r.seq}`);
    for (const key of keys) this.settlingHere.set(key, settling);
    return () => {
      for (const key of keys) {
        if (this.settlingHere.get(key) === settling) this.settlingHere.delete(key);
      }
      finish();
    };
  }

  private async completeRemoteResultsNow(
    runId: string,
    results: StepResult[],
    queuedIn: (from: number, to: number) => boolean,
  ): Promise<ResultOutcome[]> {
    const outcomes: ResultOutcome[] = results.map(() => false);
    // A second copy of a result in the same batch is a duplicate delivery: dropped, like a late one.
    const seen = new Set<number>();
    const live = results.flatMap((r, i) => {
      if (seen.has(r.seq)) return [];
      seen.add(r.seq);
      return [i];
    });
    if (this.store.settleResultsIfPending) {
      return this.settleResultsReturning(runId, results, live, outcomes, queuedIn);
    }
    const reads = await this.readCheckpoints(
      runId,
      live.map((i) => (results[i] as StepResult).seq),
    );
    const pending: { index: number; cp: StepCheckpoint }[] = [];
    // Results whose step is already settled: a redelivery. Usually of a result whose resume already
    // ran, but also of one whose resume never did (the instance that settled it went down before
    // resuming, or the resume failed and the transport redelivered). The run is then suspended on
    // a step that finished, so such a result still resumes a suspended run (see below).
    const resettled: { index: number; cp: StepCheckpoint }[] = [];
    reads.forEach((read, k) => {
      const index = live[k] as number;
      if (read.status === 'rejected') outcomes[index] = { error: read.reason };
      else if (read.value?.status === 'pending') pending.push({ index, cp: read.value });
      else if (read.value?.status === 'completed' || read.value?.status === 'failed') {
        resettled.push({ index, cp: read.value });
      }
    });
    if (pending.length === 0) {
      if (resettled.length === 0) return outcomes;
      return this.resumeForRedelivered(runId, resettled, outcomes, queuedIn);
    }
    // A result settling a step frees its flow-control slot (no-op if it wasn't queued). Done before
    // the finished-run check below, so a cancellation can't leak the slot. Fire-and-forget: the slot
    // is best-effort (a global backend self-heals via lease) and stays off the critical path.
    for (const { cp } of pending) void this.releaseQueueSlot(cp.stepId).catch(() => undefined);
    // Drop a late result for a run that was cancelled/finished meanwhile — don't complete the step
    // or resume (the run is already terminal). This is the engine side of cooperative cancellation.
    const run = await this.store.getRun(runId);
    if (run && (run.status === 'cancelled' || run.status === 'completed')) return outcomes;
    const finishedAt = new Date();
    const settlements = pending.map(({ index, cp }): StepSettlement => {
      const result = results[index] as StepResult;
      return {
        runId,
        seq: cp.seq,
        status: result.status,
        output: result.status === 'completed' ? result.output : cp.output,
        error: result.error,
        events: mergeSettledEvents(cp.events, result.events),
        startedAt: result.startedAt ? new Date(result.startedAt) : cp.startedAt,
        finishedAt,
      };
    });
    // Claimed, not blindly written: a duplicate delivery of a result settled its step first.
    const claims = await this.settlePendingCheckpoints(
      settlements,
      pending.map(({ cp }) => cp),
    );
    const settled: { index: number; cp: StepCheckpoint; result: StepResult }[] = [];
    claims.forEach((claim, k) => {
      const { index, cp } = pending[k] as { index: number; cp: StepCheckpoint };
      if (claim === true) settled.push({ index, cp, result: results[index] as StepResult });
      else if (claim !== false) outcomes[index] = { error: claim.error };
    });
    for (const { cp, result } of settled) {
      // A fan's steps are re-driven by the fan's barrier, which `stepFansFiredHere` covers.
      if (!parseStepFanGroup(cp.parallelGroup)) this.noteSettledHere(`${runId}:${result.seq}`);
      const startedAt = result.startedAt ? new Date(result.startedAt) : cp.startedAt;
      this.emit({
        type: result.status === 'completed' ? 'step.completed' : 'step.failed',
        runId,
        seq: result.seq,
        name: cp.name,
        kind: cp.kind,
        output: result.output,
        error: result.error,
        queueMs: startedAt.getTime() - cp.enqueuedAt.getTime(),
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      });
    }
    // Asked after every write of the batch committed, so the batch holding a fan's last step sees
    // the barrier open.
    const barriers = new Map<number, Promise<boolean>>();
    const wake = new FanWakeCollector();
    for (const { cp } of settled) wake.note(cp);
    for (const { index, cp, result } of settled) {
      if (!(await this.stepFanStillRunning(cp, result, barriers, queuedIn))) {
        wake.add(index, cp, result.status);
      }
    }
    return wake.applyTo(outcomes);
  }

  /**
   * {@link completeRemoteResults} on a store with {@link StateStore.settleResultsIfPending}: the
   * results settle their `pending` rows and read them back in one call, instead of a read of the rows
   * followed by the write. Only an entry that wrote nothing (a redelivery, or a step gone) is read
   * afterwards. A settled `completed` row is also handed to the run's parked body, if this instance
   * holds one, so its next turn does not read it again.
   */
  private async settleResultsReturning(
    runId: string,
    results: StepResult[],
    live: number[],
    outcomes: ResultOutcome[],
    queuedIn: (from: number, to: number) => boolean,
  ): Promise<ResultOutcome[]> {
    const settle = (
      this.store.settleResultsIfPending as NonNullable<StateStore['settleResultsIfPending']>
    ).bind(this.store);
    // A late result for a run that was cancelled/finished meanwhile settles nothing: the store
    // checks the run in the same statement (see settleResultsIfPending).
    const finishedAt = new Date();
    const entries = live.map((i): StepResultSettlement => {
      const result = results[i] as StepResult;
      return {
        runId,
        seq: result.seq,
        status: result.status,
        output: result.status === 'completed' ? result.output : undefined,
        error: result.error,
        events: result.events,
        startedAt: result.startedAt ? new Date(result.startedAt) : undefined,
        finishedAt,
      };
    });
    // Never rejects as a whole: the batch call rejecting wrote nothing, so the entries are then
    // settled one by one and a failing one fails only its own result.
    let rows: (StepCheckpoint | null | { error: unknown })[];
    try {
      rows = await settle(entries);
    } catch (err) {
      if (entries.length === 1) {
        rows = [{ error: err }];
      } else {
        const one = await Promise.allSettled(entries.map((e) => settle([e])));
        rows = one.map((o) =>
          o.status === 'fulfilled' ? (o.value[0] ?? null) : { error: o.reason },
        );
      }
    }
    const settled: { index: number; cp: StepCheckpoint; result: StepResult }[] = [];
    const unsettled: number[] = [];
    rows.forEach((row, k) => {
      const index = live[k] as number;
      if (row === null) unsettled.push(index);
      else if ('error' in row && !('seq' in row)) outcomes[index] = { error: row.error };
      else settled.push({ index, cp: row as StepCheckpoint, result: results[index] as StepResult });
    });
    // The run's parked body: in the cache, or in a turn that is parking it right now.
    const parked = this.sticky.peek(runId) ?? this.turnContinuations.get(runId);
    for (const { cp, result } of settled) {
      void this.releaseQueueSlot(cp.stepId).catch(() => undefined);
      if (cp.status === 'completed') parked?.hint(cp);
      if (!parseStepFanGroup(cp.parallelGroup)) this.noteSettledHere(`${runId}:${result.seq}`);
      this.emit({
        type: result.status === 'completed' ? 'step.completed' : 'step.failed',
        runId,
        seq: result.seq,
        name: cp.name,
        kind: cp.kind,
        output: result.output,
        error: result.error,
        queueMs: cp.startedAt.getTime() - cp.enqueuedAt.getTime(),
        durationMs: finishedAt.getTime() - cp.startedAt.getTime(),
      });
    }
    if (settled.length === 0) {
      // Nothing settled: redeliveries of settled steps (which may still owe the run its resume),
      // or steps that are gone.
      if (unsettled.length === 0) return outcomes;
      const reads = await this.readCheckpoints(
        runId,
        unsettled.map((i) => (results[i] as StepResult).seq),
      );
      const resettled: { index: number; cp: StepCheckpoint }[] = [];
      reads.forEach((read, k) => {
        const index = unsettled[k] as number;
        if (read.status === 'rejected') outcomes[index] = { error: read.reason };
        else if (read.value?.status === 'completed' || read.value?.status === 'failed') {
          resettled.push({ index, cp: read.value });
        } else if (read.value?.status === 'pending') {
          // Still pending yet not settled: its run finished. The step frees its flow-control slot
          // (a no-op if it wasn't queued) and resumes nothing.
          void this.releaseQueueSlot(read.value.stepId).catch(() => undefined);
        }
      });
      if (resettled.length === 0) return outcomes;
      return this.resumeForRedelivered(runId, resettled, outcomes, queuedIn);
    }
    // Asked after every write of the batch committed, so the batch holding a fan's last step sees
    // the barrier open.
    const barriers = new Map<number, Promise<boolean>>();
    const wake = new FanWakeCollector();
    for (const { cp } of settled) wake.note(cp);
    for (const { index, cp, result } of settled) {
      if (!(await this.stepFanStillRunning(cp, result, barriers, queuedIn))) {
        wake.add(index, cp, result.status);
      }
    }
    return wake.applyTo(outcomes);
  }

  /**
   * The outcomes for a batch of redelivered results (their steps already settled): one of them
   * resumes the run if it is `suspended` and, for a step of a fan, the fan's barrier is open. A
   * resume of a run that had in fact moved on replays to its current wait and re-parks.
   */
  private async resumeForRedelivered(
    runId: string,
    resettled: { index: number; cp: StepCheckpoint }[],
    outcomes: ResultOutcome[],
    queuedIn: (from: number, to: number) => boolean,
  ): Promise<ResultOutcome[]> {
    const run = await this.store.getRun(runId);
    if (run?.status !== 'suspended') return outcomes;
    const barriers = new Map<number, Promise<boolean>>();
    for (const { index, cp } of resettled) {
      const asResult: StepResult = {
        runId,
        seq: cp.seq,
        stepId: cp.stepId ?? stepId(runId, cp.seq),
        status: cp.status === 'failed' ? 'failed' : 'completed',
      };
      if (!(await this.stepFanStillRunning(cp, asResult, barriers, queuedIn))) {
        const wake = new FanWakeCollector();
        for (const settled of resettled) wake.note(settled.cp);
        wake.add(index, cp, asResult.status);
        return wake.applyTo(outcomes);
      }
    }
    return outcomes;
  }

  /**
   * The join barrier of a step fan: a result for one of its steps resumes the parent only once no
   * step of the fan is still `pending` (a settled wave), or on a failure (failFast surfaces it, and a
   * retry needs the parent to schedule it). Without it every result would replay the whole parent,
   * which makes a fan of N steps cost O(N²) checkpoint reads. `barriers` holds the answer per fan
   * for the rest of a batch. A barrier that cannot be read counts as open: a spare resume replays and
   * re-suspends, a lost one strands the run. A fan with a result waiting in `queuedIn` is left to
   * that result (see {@link completeRemoteResults}).
   */
  private async stepFanStillRunning(
    cp: StepCheckpoint,
    result: StepResult,
    barriers: Map<number, Promise<boolean>>,
    queuedIn: (from: number, to: number) => boolean,
  ): Promise<boolean> {
    const fan = parseStepFanGroup(cp.parallelGroup);
    if (!fan) return false;
    if (result.status === 'failed') return false;
    let closed = barriers.get(fan.firstSeq);
    if (!closed) {
      const lastSeq = fan.firstSeq + fan.size - 1;
      closed = queuedIn(fan.firstSeq, lastSeq)
        ? Promise.resolve(true)
        : this.stepFanHasPending(result.runId, fan.firstSeq, lastSeq).catch(() => false);
      barriers.set(fan.firstSeq, closed);
    }
    if (await closed) return true;
    this.noteRecent(this.stepFansFiredHere, `${result.runId}:${fan.firstSeq}`);
    return false;
  }

  /** Whether any step of a step fan's seq range is still `pending`. */
  private async stepFanHasPending(runId: string, from: number, to: number): Promise<boolean> {
    if (this.store.hasCheckpoints) {
      return this.store.hasCheckpoints(runId, from, to, ['pending']);
    }
    if (this.store.countCheckpoints) {
      return (await this.store.countCheckpoints(runId, from, to, ['pending'])) > 0;
    }
    return (await this.store.listCheckpoints(runId)).some(
      (c) => c.seq >= from && c.seq <= to && c.status === 'pending',
    );
  }

  /**
   * Apply a remote workflow-turn {@link WorkflowDecision} durably — runs on WHATEVER instance receives
   * it over the broker (the dispatching one may be gone, or a point-to-point broker handed it to a
   * non-dispatcher). The durable, multi-instance-safe twin of {@link completeRemoteResult} for the
   * workflow TURN: look the run up by `decision.runId`, verify the decision matches the run's
   * CURRENTLY-awaited turn (`awaitingDecisionTaskId`) — so a stale / duplicate / foreign / re-driven
   * decision is dropped (applied AT MOST ONCE) — lease it, clear the marker, and apply the decision.
   */
  private async completeRemoteDecision(decision: WorkflowDecision): Promise<void> {
    // Cheap pre-checks before contending for the lease: only the run currently awaiting THIS taskId
    // (and not already terminal) is a candidate. A re-driven turn has a different taskId, so a late
    // decision for the prior turn is dropped here.
    const run = await this.store.getRun(decision.runId);
    if (!run || !awaitsDecision(run, decision)) return;
    if (run.status === 'cancelled' || run.status === 'completed' || run.status === 'dead') return;
    if (
      this.namespace !== undefined &&
      run.namespace !== undefined &&
      poolNamespace(run.namespace) !== this.namespace
    ) {
      return;
    }
    const nowMs = this.clock();
    // Lease so exactly one instance applies it — serialized with a concurrent timer re-drive of the
    // same run. If the lease is held (a re-drive in flight), drop: the re-driven turn produces a fresh
    // decision. The common single-decision path is uncontended, so this acquires immediately.
    if (
      !(await this.store.tryLockRun(decision.runId, this.instanceId, nowMs + this.leaseMs, nowMs))
    ) {
      return;
    }
    const held = this.holdExecutionLease(decision.runId);
    try {
      // Re-read under the lease and re-check the marker — it may have changed (a re-drive applied
      // first, or another decision raced in) between the unlocked pre-check and acquiring the lease.
      const fresh = await this.store.getRun(decision.runId);
      if (!fresh || !awaitsDecision(fresh, decision)) return;
      if (fresh.status === 'cancelled' || fresh.status === 'completed' || fresh.status === 'dead') {
        return;
      }
      // Clear the awaited-turn marker and the re-drive deadline: this turn is now being applied exactly
      // once. `applyDecision` resets `wakeAt` itself when it suspends on the turn's blocking ops.
      // An applied decision is progress, so the recovery budget starts again: only turns lost in a
      // row (with no decision between them) add up to `maxRecoveryAttempts`.
      await this.store.updateRun(decision.runId, {
        awaitingDecisionTaskId: undefined,
        wakeAt: undefined,
        ...(fresh.recoveryAttempts ? { recoveryAttempts: 0 } : {}),
        updatedAt: new Date(),
      });
      fresh.awaitingDecisionTaskId = undefined;
      if (fresh.recoveryAttempts) fresh.recoveryAttempts = 0;
      await this.applyDecisionInCarrier(fresh, decision);
    } finally {
      const fenced = held.lease.lost;
      held.stop();
      // A fenced apply no longer owns the lease; releasing would free the new owner's.
      if (!fenced) await this.store.releaseRunLock(decision.runId);
    }
  }

  /**
   * The carrier this engine stamped on each run's dispatched turn, keyed by run id and matched on
   * the turn's `taskId`. In memory only: a decision applied by another instance, or after this
   * process restarted, finds none and is applied under the engine's own context. Bounded by
   * {@link TURN_CARRIERS_MAX} (oldest first out), so a turn whose decision never comes cannot grow it.
   */
  private readonly turnCarriers = new Map<
    string,
    { taskId: string; carrier: Record<string, unknown> }
  >();

  private rememberTurnCarrier(
    runId: string,
    taskId: string,
    carrier: Record<string, unknown> | undefined,
  ): void {
    this.turnCarriers.delete(runId);
    if (carrier === undefined) return;
    this.turnCarriers.set(runId, { taskId, carrier });
    if (this.turnCarriers.size > TURN_CARRIERS_MAX) {
      const oldest = this.turnCarriers.keys().next().value;
      if (oldest !== undefined) this.turnCarriers.delete(oldest);
    }
  }

  /** The carrier stamped on `runId`'s turn `taskId`, once; undefined for any other turn. */
  private takeTurnCarrier(runId: string, taskId: string): Record<string, unknown> | undefined {
    const entry = this.turnCarriers.get(runId);
    if (entry?.taskId !== taskId) return undefined;
    this.turnCarriers.delete(runId);
    return entry.carrier;
  }

  /**
   * Apply a dispatched turn's decision inside the carrier THIS engine stamped on that turn, and in
   * the run's tenant, as a local step runs: the steps and children the decision dispatches then carry
   * the turn's carrier. A carrier a worker sends back is never read, so a worker cannot choose the
   * context its decision is applied under. A `rehydrate` that throws before the decision is applied
   * (an app deserializer rejecting the carrier) is logged and the decision applied without it.
   */
  private async applyDecisionInCarrier(
    run: WorkflowRun,
    decision: WorkflowDecision,
  ): Promise<void> {
    const carrier = this.takeTurnCarrier(run.id, decision.taskId);
    const apply = () => this.inRunTenant(run, () => this.applyDecision(run, decision));
    if (carrier === undefined) {
      await apply();
      return;
    }
    let applied = false;
    try {
      await this.rehydrate(carrier, () => {
        applied = true;
        return apply();
      });
    } catch (err) {
      if (applied) throw err;
      console.warn(
        `[nestjs-durable] run ${run.id}: could not restore the turn's context carrier, applying its decision without it: ${err instanceof Error ? err.message : String(err)}`,
      );
      await apply();
    }
  }

  /** Earliest clock time a suspended turn's deadline is worth LOOKING at again (`runId` → clock ms) —
   *  the read throttle for {@link rearmDecisionDeadline}, the run-scoped sibling of
   *  {@link stepLeaseRearms}. */
  private readonly decisionDeadlineRearms = new Map<string, number>();

  /**
   * A run-scoped heartbeat for a run suspended awaiting a workflow-turn decision (the dispatch path):
   * push its durable re-drive deadline (`wakeAt`) forward so a still-working worker's turn is not
   * re-dispatched. The durable counterpart of an inline turn's in-memory `heartbeatResets` rearm.
   *
   * THROTTLED exactly as {@link rearmStepLease} is, and for the same reason: a long workflow turn's
   * worker beats every couple of seconds, and each beat otherwise cost a `getRun` + `updateRun`.
   * The window here is `remoteAdvanceSilenceMs`, and a renewal buys at most one of them — so it is
   * only worth a write once the window is half spent, which leaves a full half-window of headroom
   * before the timer poller would re-drive the turn. The in-memory mark is a pure optimisation: a
   * cold (or different) instance re-derives the same answer from the run's own `wakeAt`.
   */
  private async rearmDecisionDeadline(runId: string): Promise<void> {
    const silenceMs = this.dispatchedTurnSilenceMs;
    if (silenceMs == null) return;
    const now = this.clock();
    const lookAgainAt = this.decisionDeadlineRearms.get(runId);
    if (lookAgainAt !== undefined && now < lookAgainAt) return;
    // Read AND write swallowed, for the same reason {@link rearmStepLease} swallows its own: the
    // transport's beat loop is serial and uncaught, so a throwing rearm takes it (or the process) down,
    // while a skipped beat costs nothing while half the window remains — and the mark is only advanced
    // after the write commits, so the next beat retries.
    try {
      const run = await this.store.getRun(runId);
      if (run?.status !== 'suspended' || run.awaitingDecisionTaskId === undefined) {
        // Not awaiting a turn any more (settled, or re-driven under a fresh taskId): stop tracking it.
        this.decisionDeadlineRearms.delete(runId);
        return;
      }
      // A beat proves the turn's worker is alive, so a boot grace given to it is spent on nothing: give
      // it back, or a later boot would find the turn graced already and count a live turn as lost.
      // Until that write lands, the throttle mark stays where it was, so the next beat retries.
      if (
        run.awaitingDecisionTaskId.endsWith(GRACED_TURN_SUFFIX) &&
        !(await this.clearTurnGrace(runId, run.awaitingDecisionTaskId, now))
      ) {
        return;
      }
      const halfWindow = Math.ceil(silenceMs / 2);
      // More than half the window left: nothing to buy, and nothing to look at until it is half spent.
      if (run.wakeAt != null && run.wakeAt > now + halfWindow) {
        this.decisionDeadlineRearms.set(runId, run.wakeAt - halfWindow);
        return;
      }
      const renewed = now + silenceMs;
      await this.store.updateRun(runId, { wakeAt: renewed, updatedAt: new Date() });
      if (this.decisionDeadlineRearms.size > 1024) this.decisionDeadlineRearms.clear();
      this.decisionDeadlineRearms.set(runId, renewed - halfWindow);
    } catch {
      // Best-effort liveness: a store blip costs one skipped renewal, never the beat loop.
    }
  }

  /**
   * Write a graced turn's marker back to its bare task id (see {@link GRACED_TURN_SUFFIX}), under the
   * run's lease and only while the marker is still `marker`: a decision and a re-dispatch both write
   * the marker under that lease, so this never puts back the id of a turn they already replaced.
   * False when the lease was busy or the write failed; the caller's next beat tries again.
   */
  private async clearTurnGrace(runId: string, marker: string, nowMs: number): Promise<boolean> {
    if (!(await this.store.tryLockRun(runId, this.instanceId, nowMs + this.leaseMs, nowMs))) {
      return false;
    }
    try {
      const fresh = await this.store.getRun(runId);
      if (fresh?.awaitingDecisionTaskId === marker) {
        await this.store.updateRun(runId, {
          awaitingDecisionTaskId: marker.slice(0, -GRACED_TURN_SUFFIX.length),
          updatedAt: new Date(),
        });
      }
      return true;
    } finally {
      await this.store.releaseRunLock(runId);
    }
  }

  /**
   * A slot freed on `queue` (a fleet-wide signal): resume this instance's runs blocked on it so they
   * re-contend now instead of at their retry tick. Snapshot-and-clear — a run still blocked after the
   * retry re-registers itself, and one that's gone (cancelled/admitted) is dropped. Best-effort.
   */
  private wakeQueueWaiters(queue: string): void {
    const waiters = this.queueWaiters.get(queue);
    if (!waiters || waiters.size === 0) return;
    const runIds = [...waiters];
    waiters.clear();
    for (const runId of runIds) void this.wake(runId).catch(() => undefined);
  }

  /** Release the flow-control slot a dispatched step held (if any), by its stepId. */
  private async releaseQueueSlot(id: string): Promise<void> {
    const queue = this.stepQueue.get(id);
    if (queue === undefined) return;
    this.stepQueue.delete(id);
    await this.admission.release(queue, id);
  }

  /** In-memory await path for a remote step with a liveness `timeoutMs` (re-dispatch on timeout). */
  private async callRemoteInMemory<TInput, TOutput>(
    runId: string,
    seq: number,
    step: StepDef<TInput, TOutput>,
    input: TInput,
    transport?: string,
    /** The run-tenant-aware routing token, computed by {@link callRemote} (see {@link stepGroup}). */
    group = stepGroup(step, undefined),
  ): Promise<TOutput> {
    if (this.pool.size === 0) throw new Error('remote steps require a Transport');
    // Capability/protocol routing guard (handshake design §7.5), same as the durable `callRemote` path:
    // BEFORE the first dispatch, ensure a live worker on this step's group is capability-capable AND
    // protocol-compatible. If descriptors are published on the group but none qualifies, throw
    // `WorkflowBlocked` — the run-execution catch parks the run `blocked` instead of dispatching into a
    // queue nobody consumes (this `timeoutMs` path would otherwise burn its liveness window + retries
    // waiting on a worker that can't run it). No descriptors published → guard skipped (legacy, §7.7).
    await this.ensureRoutable(group, step.requires);
    // A bare `@Step()` (no `input`/`output` schemas attached) skips validation.
    const validInput = step.input ? step.input.parse(input) : input;
    const id = stepId(runId, seq);
    const enqueuedAt = new Date();
    this.emit({ type: 'step.started', runId, seq, name: step.name, kind: 'remote' });
    // Retry policy differs from an in-process step on purpose: the internal in-process primitives
    // (`ctx.task`'s dispatch, `ctx.now`/`ctx.sideEffect`) retry any non-fatal throw (the work is in-process),
    // but a dispatched `ctx.step` only re-dispatches on a liveness TIMEOUT (presumed-dead worker). A
    // worker that *reported* an error returned a deterministic verdict, so we surface it to the
    // workflow instead of hammering the worker. Timeout retries need a window to detect death, so
    // they're gated on `timeoutMs` being set.
    const maxAttempts = step.timeoutMs ? Math.max(1, step.retries ?? 1) : 1;

    for (let attempt = 1; ; attempt += 1) {
      const resultPromise = new Promise<RemoteResolution>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
      });
      await this.pool.dispatch(
        {
          runId,
          seq,
          name: step.name,
          stepId: id,
          group,
          input: validInput,
          traceparent: this.traceparent?.(),
          context: this.context?.(),
          attempt,
        },
        transport,
      );
      try {
        const resolution = step.timeoutMs
          ? await this.awaitWithHeartbeat(id, resultPromise, step.timeoutMs)
          : await resultPromise;
        const output = step.output
          ? (step.output.parse(resolution.output) as TOutput)
          : (resolution.output as TOutput);
        // The worker reports when it actually picked the task up; fall back to dispatch time if a
        // transport doesn't carry it (queue-wait then reads as zero rather than going negative).
        const startedAt = resolution.startedAt ? new Date(resolution.startedAt) : enqueuedAt;
        await this.completeStep({
          runId,
          seq,
          name: step.name,
          kind: 'remote',
          input: validInput,
          output,
          events: resolution.events,
          attempts: attempt,
          workerGroup: group,
          enqueuedAt,
          startedAt,
        });
        return output;
      } catch (err) {
        this.pending.delete(id);
        if (err instanceof RemoteStepTimeout && attempt < maxAttempts) continue;
        throw err;
      }
    }
  }

  /**
   * Await `resultPromise`, but reject with `onTimeout()` if neither it settles nor a heartbeat for `id`
   * arrives within `timeoutMs`. Each heartbeat (delivered via `transport.onHeartbeat`, looked up in
   * `heartbeatResets` by `id`) REARMS the window, so a worker that keeps beating stays alive past
   * `timeoutMs`. Shared by the remote-STEP liveness (keyed by stepId) and the remote-WORKFLOW advance
   * liveness (keyed by runId); the caller supplies the timeout error and any extra cleanup via `onTimeout`.
   */
  private awaitWithLivenessDeadline<T>(
    id: string,
    resultPromise: Promise<T>,
    timeoutMs: number,
    onTimeout: () => Error,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = () => {
        clearTimeout(timer);
        this.heartbeatResets.delete(id);
      };
      const arm = () => {
        timer = setTimeout(() => {
          cleanup();
          reject(onTimeout());
        }, timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      };
      this.heartbeatResets.set(id, () => {
        clearTimeout(timer);
        arm();
      });
      arm();
      resultPromise.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (err) => {
          cleanup();
          reject(err);
        },
      );
    });
  }

  /** Remote-STEP liveness: await a worker result, timing out (with the step's pending-map cleanup) to
   *  `RemoteStepTimeout` if it neither lands nor beats within `timeoutMs`. See {@link awaitWithLivenessDeadline}. */
  private awaitWithHeartbeat(
    id: string,
    resultPromise: Promise<RemoteResolution>,
    timeoutMs: number,
  ): Promise<RemoteResolution> {
    return this.awaitWithLivenessDeadline(id, resultPromise, timeoutMs, () => {
      this.pending.delete(id);
      return new RemoteStepTimeout(id, timeoutMs);
    });
  }
}

/** Raised inside the workflow when a remote worker reports a step failure. */
export class RemoteStepError extends Error {
  readonly stepError?: StepError | undefined;
  constructor(stepError?: StepError) {
    super(stepError?.message ?? 'remote step failed');
    this.name = 'RemoteStepError';
    this.stepError = stepError;
  }
}

/** Checkpoint names that record a parent→child edge: an awaited child, a folded group of them, a spawn. */
export const CHILD_EDGE_PREFIXES = ['signal:child:', FOLDED_PREFIX, 'spawn:'];

/** The child run ids a parent's {@link CHILD_EDGE_PREFIXES} checkpoints point at (others are skipped). */
export function childIdsOf(checkpoints: StepCheckpoint[]): string[] {
  const ids: string[] = [];
  for (const cp of checkpoints) {
    if (cp.name.startsWith('signal:child:')) ids.push(cp.name.slice('signal:child:'.length));
    if (cp.name.startsWith(FOLDED_PREFIX)) ids.push(...foldedChildIds(cp));
    if (cp.name.startsWith('spawn:') && typeof cp.output === 'string') ids.push(cp.output);
  }
  return ids;
}
