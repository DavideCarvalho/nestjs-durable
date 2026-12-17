import {
  type AttributedEngineEvent,
  controlPlaneAttribution,
  DURABLE_OPTIONS_CANONICAL,
  type EngineEvent,
  lifecycleSourceOf,
  parentRunIdOf,
  RunAppStamper,
  type RunAppTopologyOptions,
  traceIdOfTraceparent,
  useDurableExecution,
  WorkflowEngine,
} from '@dudousxd/nestjs-durable-core';
import type { Watcher, WatcherContext } from '@dudousxd/nestjs-telescope';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { durableExecutionScope } from './durable-execution-scope';
import { runEventFamily, stepEventFamily } from './durable-run-family';
import { runSpanContext, runTraceContext, runTraceId } from './durable-run-trace';

/** An event another instance produced and the control plane re-delivered here (see the core's
 *  `isRemoteEvent`); read by symbol so an older core, which marks none, still works. */
const REMOTE_EVENT = Symbol.for('@dudousxd/nestjs-durable:remote-event');
const isRemote = (event: object): boolean =>
  (event as { [REMOTE_EVENT]?: unknown })[REMOTE_EVENT] === true;

/**
 * A Telescope watcher that turns durable-workflow lifecycle events into Telescope entries, so
 * runs and steps (including remote/Python steps) show up alongside the app's requests, queries
 * and jobs in the Telescope UI — under the **Workflows** tab.
 *
 * It does two things, and the second is the one that makes a failing workflow debuggable:
 *
 * 1. **Records an entry per engine event**, stamped with the run's trace (see
 *    {@link runTraceContext}), so a whole run — across all its turns, all its steps and every
 *    process that executed them — reads as a single trace at `/telescope#/traces/<id>`.
 *
 * 2. **Opens a Telescope batch around the execution itself** (see {@link durableExecutionScope}),
 *    through the engine's `useDurableExecution` seam. Without this, everything a workflow turn or a
 *    step handler *did* — its queries, its logs, the exception it threw — was recorded outside any
 *    batch and outside any span: traceless, and so impossible to correlate back to the step that
 *    caused it. Recording an event after the fact cannot fix that; the scope has to be open while
 *    the body runs.
 *
 * Add it to `TelescopeModule.forRoot({ watchers: [new DurableTelescopeWatcher()] })`. It resolves
 * the engine from the (global) durable providers and subscribes to its events.
 *
 * ## What is NOT covered
 *
 * A **remote step** — one whose handler lives in another runtime, e.g. the Python worker — executes
 * out of process, so nothing here can wrap it. Its lifecycle still shows up (the engine emits
 * `step.started`/`step.completed`/`step.failed` when it dispatches and when the result lands, and
 * those entries carry the run's trace id), but the queries and exceptions *inside* that handler are
 * that runtime's to record. Because the trace id is derived from the run id rather than held in this
 * process, a remote runtime that derives it the same way joins the same trace — but that is a change
 * on its side, not something this watcher can do on its behalf.
 *
 * A **remote workflow** (a run whose body itself lives in another runtime) is likewise unwrapped:
 * the engine dispatches a workflow task and awaits a decision rather than executing a body, and a
 * scope around a dispatch would describe the wrong thing.
 *
 * ## With a control plane
 *
 * On `topology: 'control-plane'` every entry of a tenant's run is also tagged `app:<partition>` (and
 * carries `app` in its content), step entries included: the app is read off the run events and, for
 * a run this process has seen no event of yet, from the store once. The control plane's own runs are
 * tagged as before. A tenant pod has no local event stream, so it records no lifecycle entries (the
 * control plane does), but its step handlers and workflow turns still run in the run's trace, so the
 * queries and exceptions inside them join the control plane's entries on `trace:<id>`.
 */
export class DurableTelescopeWatcher implements Watcher {
  readonly type = 'durable';
  /** Removes the execution wrapper from the engine's process-level registry. */
  private disposeScope: (() => void) | undefined;
  /** Takes `durable` off Telescope's tenant watchers again (a control plane only). */
  private releaseTenantWatcher: (() => void) | undefined;

  register(ctx: WatcherContext): void {
    // Registered FIRST, and unconditionally: this is the half that works without a local engine. A
    // thin worker binds `WorkflowEngine` to a start-only facade with no event stream, but it is
    // exactly where step handlers run — so the execution scope belongs there even though there is
    // nothing local to subscribe to.
    this.disposeScope?.();
    this.disposeScope = useDurableExecution(durableExecutionScope(ctx));

    const engine = ctx.moduleRef.get(WorkflowEngine, { strict: false });
    // A store-less thin-worker / tenant deployment (e.g. a local `DURABLE_TENANT=…` dev stack) binds
    // the `WorkflowEngine` token to a start-only `DurableStartClient` facade — it proxies run starts
    // over the transport and has NO local lifecycle event stream (those events live on the operator
    // that holds the store). There's nothing local to observe, so skip the subscription gracefully
    // instead of throwing "engine.subscribe is not a function".
    if (typeof (engine as Partial<WorkflowEngine>)?.subscribe !== 'function') return;
    const tracer = trace.getTracer('@dudousxd/nestjs-durable-telescope');
    const attribution = controlPlaneAttribution(durableOptions(ctx), (runId) =>
      engine.getRun(runId),
    );
    const stamper = attribution ? new RunAppStamper(attribution) : undefined;
    // A control plane records every tenant's runs here, though no tenant instance reports this
    // watcher: name it as one Telescope runs for its tenants, so the console counts it on.
    this.releaseTenantWatcher?.();
    this.releaseTenantWatcher = attribution ? registerTenantWatcher('durable') : undefined;

    engine.subscribe((event) => {
      // Every pod hears every event; the one that produced it records it.
      if (isRemote(event)) return;
      if (stamper) stamper.stamp(event, (attributed) => this.recordEvent(ctx, tracer, attributed));
      else this.recordEvent(ctx, tracer, event);
    });
  }

  /** Record one engine event as an entry in its run's trace. */
  private recordEvent(
    ctx: WatcherContext,
    tracer: ReturnType<typeof trace.getTracer>,
    event: AttributedEngineEvent,
  ): void {
    const family =
      runEventFamily(event.type) ?? stepEventFamily(event.type, event.name, event.kind);
    // A step's outcome is timed as the entry's own duration, the column Telescope ranks by.
    const durationMs =
      family !== undefined && event.type.startsWith('step.') ? stepDurationOf(event) : undefined;
    const source = lifecycleSourceOfEvent(event);
    const record = () =>
      ctx.record({
        type: this.type,
        ...(family !== undefined ? { familyHash: family } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        // Stated explicitly rather than left to the ambient span, and the Recorder honours an
        // explicit `traceId` above everything else. A lifecycle event is very often emitted
        // OUTSIDE any execution scope — a remote step's result lands in a transport callback, a
        // recovery sweep emits for a run this process never executed — and those entries are
        // exactly the ones an operator follows into the trace. We know the run, so we know the
        // trace; there is no reason to let it depend on where the emit happened to land.
        traceId: runTraceId(event.runId),
        content: {
          event: event.type,
          workflow: event.workflow,
          runId: event.runId,
          parentRunId: parentRunIdOf(event.runId),
          seq: event.seq,
          name: event.name,
          kind: event.kind,
          output: event.output,
          error: event.error,
          durationMs: event.durationMs,
          reason: event.reason,
          triggeredRunId: event.triggeredRunId,
          ...(event.app !== undefined ? { app: event.app } : {}),
          ...(source
            ? {
                lifecycleSourceRunId: source.runId,
                lifecycleKind: source.kind,
                lifecycleSourceTraceId: runTraceId(source.runId),
              }
            : {}),
        },
        tags: this.tags(event),
      });

    // Anchor on the run's trace. Derived from the run id, so this event groups with the entries
    // recorded *inside* the turn/step scopes without either side having to hand the other a span —
    // which is the only thing that works once a step executes on a later turn, or in another pod.
    const base = runTraceContext(event.runId);

    // A step/signal/sleep event → give it its own child span so it's a distinct node in the
    // trace; run-level events record against the run's own span context. Either way the active
    // span at record time carries the run's trace id, so all entries group into one trace.
    if (event.name != null && event.seq != null) {
      const step = tracer.startSpan(
        `step ${event.name}`,
        {
          attributes: {
            'durable.run_id': event.runId,
            'durable.step.seq': event.seq,
            'durable.step.kind': event.kind,
          },
        },
        base,
      );
      if (event.type === 'step.failed') {
        const message = event.error?.message;
        step.setStatus(
          message !== undefined
            ? { code: SpanStatusCode.ERROR, message }
            : { code: SpanStatusCode.ERROR },
        );
      }
      context.with(trace.setSpan(base, step), record);
      step.end();
    } else if (source) {
      // The started run's first entry sits in a span linked to its source run's trace, so the
      // two traces reference each other in Telescope and in any OTel backend.
      const started = tracer.startSpan(
        `run ${event.workflow ?? event.runId}`,
        {
          attributes: {
            'durable.run_id': event.runId,
            'durable.lifecycle.source_run_id': source.runId,
            'durable.lifecycle.kind': source.kind,
          },
          links: [{ context: runSpanContext(source.runId) }],
        },
        base,
      );
      context.with(trace.setSpan(base, started), record);
      started.end();
    } else {
      context.with(base, record);
    }
  }

  /**
   * Detach the execution wrapper. The `Watcher` SPI has no teardown hook, so nothing calls this in a
   * running app — where the wrapper should live exactly as long as the process does. It exists so a
   * test that registers a watcher does not leave a wrapper behind in the process-level registry for
   * the next test to trip over.
   */
  unregister(): void {
    this.disposeScope?.();
    this.disposeScope = undefined;
    this.releaseTenantWatcher?.();
    this.releaseTenantWatcher = undefined;
  }

  private tags(event: AttributedEngineEvent): string[] {
    const tags = ['durable', event.type, `run:${event.runId}`];
    // The tenant app of the run, on a control plane: how one app's workflow entries are found.
    if (event.app !== undefined && event.app !== '') tags.push(`app:${event.app}`);
    // A child run's own trace is separate from its parent's; this tag is how the entries of every
    // child of one run (a whole `ctx.all` fan) are found from the parent.
    const parent = parentRunIdOf(event.runId);
    if (parent) tags.push(`parent:${parent}`);
    if (event.workflow) tags.push(`workflow:${event.workflow}`);
    if (event.kind) tags.push(`kind:${event.kind}`);
    // A failed run, and a failed step: Telescope counts a step's failures by this tag.
    if (event.type === 'run.failed' || event.type === 'step.failed') tags.push('failed');
    if (event.type === 'run.routed' || event.type === 'run.unrouted') {
      tags.push(event.type === 'run.routed' ? 'routed' : 'unrouted');
      tags.push(`onError:${event.error?.code ?? '*'}`);
    }
    // Tagged with both runs, so the link shows in the settled run's trail and the started run's.
    if (event.type === 'run.triggered') {
      tags.push('triggered');
      if (event.triggeredRunId) tags.push(`run:${event.triggeredRunId}`);
    }
    if (event.type === 'run.trigger_failed')
      tags.push('trigger_failed', `subscriber:${event.name}`);
    if (event.type === 'singleton.admitted') tags.push(`singleton:${event.name}`);
    const source = lifecycleSourceOfEvent(event);
    if (source) {
      tags.push('lifecycle', `source:${source.runId}`);
      const traceId = traceIdOfTraceparent(event.sourceTraceparent);
      if (traceId) tags.push(`sourceTrace:${traceId}`);
    }
    return tags;
  }
}

/** A step outcome's measured duration, whole and non-negative, or `undefined` when unmeasured. */
function stepDurationOf(event: EngineEvent): number | undefined {
  const measured = event.durationMs;
  return typeof measured === 'number' && Number.isFinite(measured)
    ? Math.max(0, Math.round(measured))
    : undefined;
}

/** Telescope's runtime slot (`@dudousxd/nestjs-telescope`), shared by every copy in the process. */
const TELESCOPE_RUNTIME = Symbol.for('@dudousxd/nestjs-telescope:runtime');

/**
 * Name `name` among the watchers Telescope runs for its tenants (`tenantWatchers` in its runtime
 * slot, counted per holder; `@dudousxd/nestjs-telescope` 5.15.0+ reads it). A no-op without a
 * Telescope runtime in the process; an older Telescope never reads the list.
 * Returns the idempotent release.
 */
function registerTenantWatcher(name: string): () => void {
  const runtime = (globalThis as Record<symbol, unknown>)[TELESCOPE_RUNTIME] as
    | { tenantWatchers?: unknown }
    | undefined;
  if (runtime === undefined) return () => {};
  // A runtime another copy created before the list existed: an older Telescope never reads it.
  runtime.tenantWatchers ??= new Map<string, number>();
  if (!(runtime.tenantWatchers instanceof Map)) return () => {};
  const counts = runtime.tenantWatchers as Map<string, number>;
  counts.set(name, (counts.get(name) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (counts.get(name) ?? 1) - 1;
    if (count <= 0) counts.delete(name);
    else counts.set(name, count);
  };
}

/** The run whose settling started `event`'s run, for its `run.started`; undefined otherwise. */
function lifecycleSourceOfEvent(
  event: EngineEvent,
): { runId: string; kind: 'completed' | 'failed' } | undefined {
  if (event.type !== 'run.started' || !event.workflow) return undefined;
  return lifecycleSourceOf({ id: event.runId, workflow: event.workflow });
}

/** `DurableModule`'s resolved options, when it is in the app. */
function durableOptions(ctx: WatcherContext): RunAppTopologyOptions | undefined {
  try {
    return ctx.moduleRef.get<RunAppTopologyOptions>(DURABLE_OPTIONS_CANONICAL, { strict: false });
  } catch {
    return undefined;
  }
}
