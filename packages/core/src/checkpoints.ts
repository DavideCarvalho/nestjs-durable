import type { StepCheckpoint, StepError, StepEvent, StepKind, StepStart } from './interfaces';
import { stepId } from './protocol';

/**
 * The step-event names the lost-dispatch self-heal stamps on a checkpoint's trail, so an operator (and
 * the dashboard, which renders a step's events under it) can tell a re-drive apart from an ordinary
 * failure retry WITHOUT a schema change: `step.redispatched` = the dispatched job was presumed lost
 * (its lease lapsed with no result and no heartbeat) and the step was re-enqueued; `step.lost` = the
 * re-drive bound (`remoteRedispatchMax`) ran out and the step was failed `remote_step_lost`.
 */
export const REDISPATCHED_STEP_EVENT = 'step.redispatched';
export const LOST_STEP_EVENT = 'step.lost';

/**
 * A `warn` step event recording a lost-dispatch re-drive (or the give-up at its bound). `attempts` is
 * the dispatch count AFTER the transition, so the trail reads as the attempt an operator sees on the
 * checkpoint.
 */
export function lostStepEvent(
  at: number,
  attempts: number,
  outcome: 'redispatched' | 'lost',
): StepEvent {
  return {
    at,
    level: 'warn',
    name: outcome === 'lost' ? LOST_STEP_EVENT : REDISPATCHED_STEP_EVENT,
    message:
      outcome === 'lost'
        ? `dispatch lost and the re-drive bound is spent after ${attempts} dispatch(es) — failing the step`
        : `re-dispatched after a lost dispatch (attempt ${attempts}): the step's lease lapsed with no result and no heartbeat`,
  };
}

/**
 * The step-event names an attempt's start stamps on a dispatched step's trail (see
 * {@link applyStepStart}): `step.attempt.started` = an attempt began executing on a worker
 * (`data: { attempt, worker? }`); `step.attempt.interrupted` = an attempt that had started never
 * returned a result and the step started again (`data: { attempt, startedAt }`, the interrupted one).
 */
export const STEP_ATTEMPT_STARTED_EVENT = 'step.attempt.started';
export const STEP_ATTEMPT_INTERRUPTED_EVENT = 'step.attempt.interrupted';

/** Whether `e` is one of the events {@link applyStepStart} adds to a step's trail. */
export function isStepAttemptEvent(e: StepEvent): boolean {
  return e.name === STEP_ATTEMPT_STARTED_EVENT || e.name === STEP_ATTEMPT_INTERRUPTED_EVENT;
}

/**
 * The events a step settled from a result keeps: the ones already on its `pending` row (what the
 * engine recorded while it ran: its attempts' starts, a lost dispatch's re-drive) followed by the
 * result's own. `stored` alone when the result carries none. When either side is not an array (a
 * codec stored them encoded), the result's replace the stored ones.
 */
export function mergeSettledEvents(stored: unknown, result: unknown): StepEvent[] | undefined {
  if (result == null) return (stored ?? undefined) as StepEvent[] | undefined;
  if (Array.isArray(stored) && Array.isArray(result)) {
    return stored.length === 0 ? (result as StepEvent[]) : [...stored, ...result];
  }
  return result as StepEvent[];
}

/** The attempt number a `step.attempt.started` event records, if `e` is one. */
function startedAttemptOf(e: StepEvent): number | undefined {
  if (e.name !== STEP_ATTEMPT_STARTED_EVENT) return undefined;
  const attempt = (e.data as { attempt?: unknown } | undefined)?.attempt;
  return typeof attempt === 'number' ? attempt : undefined;
}

/**
 * A dispatched step's checkpoint after a worker announced `start` (see {@link StepStart}), or `null`
 * when it changes nothing. The one definition of what a start records, so every store writes the
 * same thing:
 * - only a `pending` remote step with `start.stepId` is touched (a settled step keeps its result);
 * - the first start of the row's current attempt (`attempts`) sets `startedAt` to the worker's start
 *   and adds a `step.attempt.started` event for that attempt;
 * - a later start of the same attempt means the attempt that started was interrupted before it
 *   returned a result (its worker died, or the broker redelivered its job as stalled): `attempts`
 *   goes up by one, `startedAt` becomes the new start, and the trail gets a `step.attempt.interrupted`
 *   event for the old attempt and a `step.attempt.started` event for the new one;
 * - a start already on the trail (the same notice delivered twice), or one of an older dispatch than
 *   the row's (`start.attempt < attempts`), changes nothing.
 * A re-dispatch by the engine (a retry, a lost dispatch's re-drive) bumps `attempts` itself, so the
 * first start after it is that attempt's first.
 */
export function applyStepStart(cp: StepCheckpoint | null, start: StepStart): StepCheckpoint | null {
  if (!cp || cp.kind !== 'remote' || cp.status !== 'pending' || cp.stepId !== start.stepId) {
    return null;
  }
  // A start of an older dispatch (a job the engine already presumed lost and re-dispatched) is not
  // the current attempt's: it says nothing about the attempt the row counts.
  if (start.attempt < cp.attempts) return null;
  // Events a codec stored encoded are not an array to append to: the start then records nothing.
  if (cp.events != null && !Array.isArray(cp.events)) return null;
  const events = cp.events ?? [];
  const worker = start.worker;
  if (
    events.some(
      (e) =>
        startedAttemptOf(e) !== undefined &&
        e.at === start.startedAt &&
        (e.data as { worker?: unknown }).worker === worker,
    )
  ) {
    return null;
  }
  const started = (attempt: number): StepEvent => ({
    at: start.startedAt,
    level: 'info',
    name: STEP_ATTEMPT_STARTED_EVENT,
    message: `attempt ${attempt} started${worker !== undefined ? ` on ${worker}` : ''}`,
    data: worker !== undefined ? { attempt, worker } : { attempt },
  });
  const previous = [...events].reverse().find((e) => startedAttemptOf(e) === cp.attempts);
  if (!previous) {
    return {
      ...cp,
      startedAt: new Date(start.startedAt),
      events: [...events, started(cp.attempts)],
    };
  }
  const attempts = cp.attempts + 1;
  const interrupted: StepEvent = {
    at: start.startedAt,
    level: 'warn',
    name: STEP_ATTEMPT_INTERRUPTED_EVENT,
    message: `attempt ${cp.attempts} (started ${new Date(previous.at).toISOString()}) was interrupted before it returned a result; the step started again as attempt ${attempts}`,
    data: { attempt: cp.attempts, startedAt: previous.at },
  };
  return {
    ...cp,
    attempts,
    startedAt: new Date(start.startedAt),
    events: [...events, interrupted, started(attempts)],
  };
}

/** Drop an empty events array to `undefined` (the repeated `events?.length ? events : undefined`). */
function nonEmptyEvents(events: StepEvent[] | undefined): StepEvent[] | undefined {
  return events && events.length > 0 ? events : undefined;
}

/**
 * Build a *phased* step checkpoint — one with distinct enqueue/run/finish timestamps (a local step
 * that is running/completed/failed, or a pending remote/sleep step). Computes the deterministic
 * `stepId` and normalizes empty event arrays, so the engine's running/completed/failed/pending
 * checkpoint literals are constructed in exactly one place instead of ~8.
 *
 * For instantaneous checkpoints (sleep timers, markers, delivered signals) use {@link instantCheckpoint}.
 */
export function stepCheckpoint(p: {
  runId: string;
  seq: number;
  name: string;
  kind: StepKind;
  status: StepCheckpoint['status'];
  attempts: number;
  enqueuedAt: Date;
  startedAt: Date;
  finishedAt: Date;
  input?: unknown;
  output?: unknown;
  error?: StepError | undefined;
  events?: StepEvent[] | undefined;
  workerGroup?: string | undefined;
  wakeAt?: number | undefined;
  parallelGroup?: string | undefined;
}): StepCheckpoint {
  return {
    runId: p.runId,
    seq: p.seq,
    name: p.name,
    kind: p.kind,
    stepId: stepId(p.runId, p.seq),
    status: p.status,
    input: p.input,
    output: p.output,
    error: p.error,
    events: nonEmptyEvents(p.events),
    attempts: p.attempts,
    workerGroup: p.workerGroup,
    wakeAt: p.wakeAt,
    parallelGroup: p.parallelGroup,
    enqueuedAt: p.enqueuedAt,
    startedAt: p.startedAt,
    finishedAt: p.finishedAt,
  };
}

/**
 * Build an *instantaneous* checkpoint — one with no distinct enqueue/run/finish phases (a durable
 * sleep timer, a breakpoint marker, a delivered signal, a published `setEvent` value, a `patched`
 * marker). All three timestamps collapse to now and `attempts` is 1. Collapses what was five
 * near-identical 10-field `saveCheckpoint({...})` literals into one builder.
 */
export function instantCheckpoint(p: {
  runId: string;
  seq: number;
  name: string;
  kind: StepKind;
  status?: StepCheckpoint['status'];
  output?: unknown;
  wakeAt?: number;
  parallelGroup?: string | undefined;
}): StepCheckpoint {
  const at = new Date();
  return {
    runId: p.runId,
    seq: p.seq,
    name: p.name,
    kind: p.kind,
    stepId: stepId(p.runId, p.seq),
    status: p.status ?? 'completed',
    output: p.output,
    wakeAt: p.wakeAt,
    parallelGroup: p.parallelGroup,
    attempts: 1,
    enqueuedAt: at,
    startedAt: at,
    finishedAt: at,
  };
}
