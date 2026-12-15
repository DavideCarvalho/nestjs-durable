import type {
  ControlMessage,
  ControlPlane,
  Heartbeat,
  RemoteTask,
  StepResult,
  StepStart,
  Transport,
  WorkflowStepEvent,
} from '../interfaces';
import { type StepHandler, runStepHandler } from '../protocol';

/**
 * An in-process `Transport` (and `ControlPlane`) for tests and local development: registered
 * handlers stand in for remote workers, so a whole cross-app workflow runs in a single process,
 * and control messages broadcast locally. Pass the same instance as both `transport` and
 * `controlPlane`.
 */
export class InMemoryTransport implements Transport, ControlPlane {
  private readonly handlers = new Map<string, StepHandler>();
  private resultHandler?: (result: StepResult) => Promise<void>;
  private heartbeatHandler?: (beat: Heartbeat) => Promise<void>;
  private stepEventHandler?: (event: WorkflowStepEvent) => Promise<void>;
  private stepStartHandler?: (start: StepStart) => Promise<void>;
  private readonly controlHandlers = new Set<(msg: ControlMessage) => void>();

  /** Register a fake worker handler for a step name. */
  handle(name: string, fn: StepHandler): void {
    this.handlers.set(name, fn);
  }

  async dispatch(task: RemoteTask): Promise<void> {
    if (!this.resultHandler) throw new Error('no result handler registered');
    const result = await runStepHandler(task, this.handlers.get(task.name), (start) =>
      this.publishStepStart(start),
    );
    // Deliver the result ASYNCHRONOUSLY, not inline: a durable `ctx.call` suspends the run right
    // after dispatch, so the result must land AFTER that unwinds (else the resume re-enters
    // mid-suspend). Real brokers are async; this mirrors them.
    setImmediate(() => void this.resultHandler?.(result));
  }

  onResult(handler: (result: StepResult) => Promise<void>): void {
    this.resultHandler = handler;
  }

  onHeartbeat(handler: (beat: Heartbeat) => Promise<void>): void {
    // In-process step handlers run synchronously (no step liveness to track), but a test can drive a
    // RUN-scoped beat via `emitHeartbeat` to exercise the engine's heartbeat-rearmed advance deadline.
    this.heartbeatHandler = handler;
  }

  /** Test hook: deliver a liveness heartbeat to the engine, as a real broker would on its channel. */
  async emitHeartbeat(beat: Heartbeat): Promise<void> {
    await this.heartbeatHandler?.(beat);
  }

  /** A step attempt's start: delivered to the engine's handler before the step's handler runs. */
  async publishStepStart(start: StepStart): Promise<void> {
    await this.stepStartHandler?.(start);
  }

  onStepStart(handler: (start: StepStart) => Promise<void>): void {
    this.stepStartHandler = handler;
  }

  /** Workflow step lifecycle: deliver to the engine's handler (async, mirroring a real broker). */
  async dispatchStepEvent(event: WorkflowStepEvent): Promise<void> {
    await this.stepEventHandler?.(event);
  }

  onStepEvent(handler: (event: WorkflowStepEvent) => Promise<void>): void {
    this.stepEventHandler = handler;
  }

  // Control plane: broadcast to every registered handler (including the publisher's own — the
  // engine dedupes by `from`), mirroring how a real broker echoes a publish to all subscribers.
  async publishControl(msg: ControlMessage): Promise<void> {
    for (const handler of this.controlHandlers) handler(msg);
  }

  onControl(handler: (msg: ControlMessage) => void): void {
    this.controlHandlers.add(handler);
  }
}
