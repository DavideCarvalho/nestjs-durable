import { STEP_ATTEMPT_INTERRUPTED_EVENT, STEP_ATTEMPT_STARTED_EVENT } from './checkpoints';
import { WorkflowEngine } from './engine';
import type { RemoteTask, StepResult, StepStart, Transport } from './interfaces';
import { runStepHandler, type StepHandler } from './protocol';
import { startRun } from './test-helpers';
import { InMemoryStateStore } from './testing/in-memory-state-store';

/**
 * REGRESSION: an attempt of a dispatched step that dies mid-run left no trace on the step.
 *
 * A step was dispatched and began at once on worker A. A deploy killed A mid-step, the broker handed
 * the job to worker B (a stalled job is redelivered, not failed), and B ran it to completion minutes
 * later. The step's checkpoint then read `startedAt` = B's start and `attempts` = 1: the killed
 * attempt looked like minutes of queue wait. Each attempt's start is now recorded as it begins, and a
 * second start of the same dispatch counts as a new attempt, with the interruption on the trail.
 */

const STEP = 'sandbox.checkpoint';

/** Holds dispatched tasks; the test plays the workers, each running a task when it says so. */
class ManualTransport implements Transport {
  readonly dispatched: RemoteTask[] = [];
  private result?: (r: StepResult) => Promise<void>;
  private start?: (s: StepStart) => Promise<void>;

  async dispatch(task: RemoteTask): Promise<void> {
    this.dispatched.push(task);
  }
  onResult(handler: (r: StepResult) => Promise<void>): void {
    this.result = handler;
  }
  onHeartbeat(): void {}
  async publishStepStart(start: StepStart): Promise<void> {
    await this.start?.(start);
  }
  onStepStart(handler: (start: StepStart) => Promise<void>): void {
    this.start = handler;
  }

  /** A worker picks `task` up and runs `handler`, delivering the result when it finishes. */
  async run(task: RemoteTask, worker: string, handler: StepHandler): Promise<void> {
    const result = await runStepHandler(task, handler, (start) =>
      this.publishStepStart({ ...start, worker }),
    );
    await this.result?.(result);
  }
}

async function until(check: () => boolean | Promise<boolean>, max = 500): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('condition not met');
}

describe('REGRESSION: a dispatched step whose first attempt dies mid-run', () => {
  it('records each attempt as it starts and counts the interrupted one', async () => {
    const store = new InMemoryStateStore();
    const transport = new ManualTransport();
    const engine = new WorkflowEngine({ store, transport, reconcileMs: 0 });
    engine.register('hibernate', '1', async (ctx) => ctx.step<{ ok: boolean }>(STEP, {}));

    await startRun(engine, 'hibernate', {}, 'run1');
    await until(() => transport.dispatched.length === 1);
    const task = transport.dispatched[0] as RemoteTask;
    const enqueuedAt = (await store.getCheckpoint('run1', 0))?.enqueuedAt.getTime() ?? 0;

    // Worker A starts the step and is killed before it returns: its handler never settles.
    let aStarted = 0;
    void transport.run(task, 'worker-a', () => {
      aStarted = Date.now();
      return new Promise(() => {});
    });
    await until(async () => (await store.getCheckpoint('run1', 0))?.events !== undefined);

    // While A runs, the step shows A's start, not its enqueue time.
    const running = await store.getCheckpoint('run1', 0);
    expect(running?.status).toBe('pending');
    expect(running?.attempts).toBe(1);
    expect(running?.startedAt.getTime()).toBeGreaterThanOrEqual(enqueuedAt);
    expect(running?.startedAt.getTime()).toBeLessThanOrEqual(aStarted);
    expect(running?.events?.map((e) => e.name)).toEqual([STEP_ATTEMPT_STARTED_EVENT]);
    const aStart = running?.startedAt.getTime() as number;

    // The broker redelivers the stalled job to worker B, which runs it to completion.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await transport.run(task, 'worker-b', async (_input, log) => {
      log.info('checkpointed');
      return { ok: true };
    });
    await until(async () => (await store.getRun('run1'))?.status === 'completed');

    const settled = await store.getCheckpoint('run1', 0);
    expect(settled?.status).toBe('completed');
    expect(settled?.attempts).toBe(2);
    expect(settled?.startedAt.getTime()).toBeGreaterThan(aStart);
    // The trail keeps both attempts' starts and the interruption, followed by the step's own events.
    expect(settled?.events?.map((e) => e.name ?? e.message)).toEqual([
      STEP_ATTEMPT_STARTED_EVENT,
      STEP_ATTEMPT_INTERRUPTED_EVENT,
      STEP_ATTEMPT_STARTED_EVENT,
      'checkpointed',
    ]);
    expect(settled?.events?.[0]?.data).toEqual({ attempt: 1, worker: 'worker-a' });
    expect(settled?.events?.[1]?.data).toEqual({ attempt: 1, startedAt: aStart });
    expect(settled?.events?.[2]?.data).toEqual({ attempt: 2, worker: 'worker-b' });
  });

  it('records nothing for a start delivered twice, or for a start after the result', async () => {
    const store = new InMemoryStateStore();
    const transport = new ManualTransport();
    const engine = new WorkflowEngine({ store, transport, reconcileMs: 0 });
    engine.register('hibernate', '1', async (ctx) => ctx.step<{ ok: boolean }>(STEP, {}));

    await startRun(engine, 'hibernate', {}, 'run1');
    await until(() => transport.dispatched.length === 1);
    const task = transport.dispatched[0] as RemoteTask;
    const start: StepStart = {
      runId: task.runId,
      seq: task.seq,
      stepId: task.stepId,
      startedAt: Date.now(),
      attempt: task.attempt,
      worker: 'worker-a',
    };
    await transport.publishStepStart(start);
    await transport.publishStepStart(start);
    const once = await store.getCheckpoint('run1', 0);
    expect(once?.attempts).toBe(1);
    expect(once?.events).toHaveLength(1);

    await transport.run(task, 'worker-a', async () => ({ ok: true }));
    await until(async () => (await store.getRun('run1'))?.status === 'completed');
    const done = await store.getCheckpoint('run1', 0);
    await transport.publishStepStart({ ...start, startedAt: Date.now() + 1 });
    expect(await store.getCheckpoint('run1', 0)).toEqual(done);
  });
});
