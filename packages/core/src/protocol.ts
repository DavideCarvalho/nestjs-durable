import { runOutsideWorkflowCtx } from './ambient-ctx';
import { runInStepLogger } from './ambient-step';
import { runDurableExecution } from './execution-hooks';
import type { RemoteTask, StepEvent, StepLogger, StepResult, StepStart } from './interfaces';
import { createStepLogger } from './step-logger';

/** Canonical step id — the stable identity of a step within a run, used for dedupe and
 *  correlation. The format is part of the cross-language wire contract (Python builds the same). */
export function stepId(runId: string, seq: number): string {
  return `${runId}:${seq}`;
}

/** Deterministic signal token a breakpoint suspends on — derived from its logical position. Shared
 *  so `ctx.breakpoint` (which records it) and `engine.continue` (which signals it) agree. */
export const breakpointToken = (runId: string, seq: number): string => `bp:${runId}:${seq}`;

/** Whether a signal waiter's token is a {@link breakpointToken}. */
export const isBreakpointToken = (token: string): boolean => token.startsWith('bp:');

/** A remote-worker step body. The optional `log` records sub-process outcomes and debug/error
 *  lines that ride back on the result — the TypeScript twin of the Python SDK's `StepContext`. */
export type StepHandler = (input: unknown, log: StepLogger) => Promise<unknown> | unknown;

/**
 * Run `handler` for `task` and produce the wire-format {@link StepResult}. Pure (no transport,
 * no I/O beyond the handler and `announce`), so every transport — and any language port — can share
 * the exact same completed / failed / no-handler contract instead of re-deriving it. `announce`, when
 * given, is called with the attempt's {@link StepStart} before the handler runs (not for a task with
 * no handler) — or, with `opts.announceAfterMs`, only once the handler has run that long (see
 * {@link RunStepHandlerOptions}).
 */
export async function runStepHandler(
  task: RemoteTask,
  handler: StepHandler | undefined,
  announce?: (start: StepStart) => Promise<void>,
  opts: RunStepHandlerOptions = {},
): Promise<StepResult> {
  // Stamp the worker's pickup time so the engine can report queue-wait (startedAt − enqueuedAt).
  // This is the one place every transport funnels through, so timing comes for free everywhere.
  const base = { runId: task.runId, seq: task.seq, stepId: task.stepId, startedAt: Date.now() };
  if (!handler) {
    return {
      ...base,
      status: 'failed',
      error: { message: `no handler for ${task.name}`, retryable: false },
    };
  }
  // `announce` (a transport's `publishStepStart`) tells the engine this attempt began, before the
  // handler runs, so a step whose worker dies mid-run still leaves its start on the checkpoint.
  // Best-effort: a failed announcement costs that visibility, never the step.
  const start: StepStart = {
    runId: task.runId,
    seq: task.seq,
    stepId: task.stepId,
    startedAt: base.startedAt,
    attempt: task.attempt,
  };
  const after = opts.announceAfterMs ?? 0;
  let lateAnnounce: ReturnType<typeof setTimeout> | undefined;
  let announced = false;
  if (announce && after > 0) {
    // Lazily: a step that settles within `after` sends no start at all (its result carries the
    // same `startedAt`); a longer one announces then, with the attempt's real start.
    lateAnnounce = setTimeout(() => {
      announced = true;
      void announce(start).catch(() => undefined);
    }, after);
    (lateAnnounce as { unref?: () => void }).unref?.();
  } else if (announce) {
    await announce(start).catch(() => undefined);
  }
  try {
    return await runHandler(task, handler, base);
  } finally {
    if (lateAnnounce !== undefined) {
      clearTimeout(lateAnnounce);
      // A handler that blocked the event loop past `after` (synchronous work) kept the timer from
      // firing: it ran longer than the grace all the same, so it announces now, before its result.
      if (!announced && announce && Date.now() - base.startedAt >= after) {
        await announce(start).catch(() => undefined);
      }
    }
  }
}

/** How {@link runStepHandler} announces the attempt's start. */
export interface RunStepHandlerOptions {
  /**
   * Announce the start only if the handler is still running this many ms after it began, instead
   * of before it runs. A sub-second step then costs no start message (and no engine write) at all;
   * what is lost is the start of an attempt whose worker dies within this window, so a transport
   * announces a redelivered attempt (one whose job was taken before) eagerly. `0` or absent: before
   * the handler, as always.
   */
  announceAfterMs?: number | undefined;
}

async function runHandler(
  task: RemoteTask,
  handler: StepHandler,
  base: { runId: string; seq: number; stepId: string; startedAt: number },
): Promise<StepResult> {
  const events: StepEvent[] = [];
  const withEvents = (result: StepResult): StepResult =>
    events.length > 0 ? { ...result, events } : result;
  try {
    // The SAME logger goes to the handler's second argument and into the ambient storage, so a
    // helper buried under the handler emits into this step's `events` without being handed one.
    const logger = createStepLogger(events, Date.now);
    // The registered execution wrappers go OUTSIDE the handler and INSIDE this try/catch, so an
    // observability scope opened here (a Telescope batch, an OTel span) is ambient while the handler
    // body runs — a query it issues or an exception it throws is recorded inside the scope, which is
    // the whole point. Wrapping the `runStepHandler` call from a transport instead would put the
    // scope around the result-building too, and wrapping after the fact would put it around nothing.
    const output = await runDurableExecution(
      {
        unit: 'step',
        runId: task.runId,
        workflow: undefined, // a dispatched step task does not carry its workflow name on the wire
        name: task.name,
        seq: task.seq,
        attempt: task.attempt,
        context: task.context,
      },
      // Outside any ambient workflow ctx: an in-process transport runs the handler on the parent
      // body's async path, but a handler is not the body (see `runOutsideWorkflowCtx`).
      async () =>
        runOutsideWorkflowCtx(() => runInStepLogger(logger, () => handler(task.input, logger))),
    );
    return withEvents({ ...base, status: 'completed', output });
  } catch (err) {
    // Carry `code`/`retryable` off the thrown error if present, so the engine's durable retry can
    // honour a worker's "don't retry this" verdict (e.g. a declined card).
    const e = err as { message?: string; code?: string; retryable?: boolean; details?: unknown };
    return withEvents({
      ...base,
      status: 'failed',
      error: {
        message: err instanceof Error ? err.message : String(err),
        ...(typeof e?.code === 'string' ? { code: e.code } : {}),
        ...(e?.details !== undefined ? { details: e.details } : {}),
        ...(typeof e?.retryable === 'boolean' ? { retryable: e.retryable } : {}),
      },
    });
  }
}
