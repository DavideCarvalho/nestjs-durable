import type { DurableWorkerRuntime } from '@dudousxd/durable-worker';
import { type AnnouncedWorkflowOptions, parseDuration } from '@dudousxd/nestjs-durable-core';
import type { MetadataScanner } from '@nestjs/core';
import { getOnEvents, type WorkflowMeta } from './decorators';
import type { WorkflowInstance } from './discovery-helpers';
import { onErrorHandlersOf } from './on-error-handlers';
import { workflowIo } from './workflow-io';

/**
 * Register a `@Workflow` body on a worker runtime with what it ANNOUNCES about it (design §7.9):
 * version, capability demand, declaring package, its onError routes, which the engine applies to a
 * workflow it serves by convention, and the events it subscribes to, which an engine settling a run
 * reads to owe its lifecycle event to a subscriber only this worker has. The `@OnError` handler workflows are registered beside it, so
 * the queue the engine dispatches a handler to by name is one this worker consumes.
 */
export function registerOnRuntime(
  runtime: DurableWorkerRuntime,
  scanner: MetadataScanner,
  meta: WorkflowMeta,
  instance: WorkflowInstance,
  origin: string | undefined,
  /** The workflow its dead-lettered runs route to, announced so a control plane starts it. */
  deadLetter?: string,
): void {
  const { handlers, routes } = onErrorHandlersOf(meta, instance, scanner);
  const announced = {
    version: meta.version,
    ...(origin !== undefined ? { origin } : {}),
  };
  // The same parse-around-the-body the engine-side registrar applies, so a turn this worker replays
  // sees the parsed input too.
  const body = workflowIo(meta).wrap((ctx, input) => instance.run(ctx, input));
  const subscribes = [
    ...new Set(
      getOnEvents(meta, instance.constructor).map((entry) =>
        typeof entry === 'string' ? entry : entry.event,
      ),
    ),
  ];
  runtime.registerWorkflow(meta.name, body, {
    ...announced,
    ...(meta.requires !== undefined ? { requires: meta.requires } : {}),
    // A catch-all goes on the wire without a `code` key, not with an undefined one.
    ...(routes.length > 0
      ? {
          onError: routes.map(({ code, workflow }) =>
            code === undefined ? { workflow } : { code, workflow },
          ),
        }
      : {}),
    ...(subscribes.length > 0 ? { subscribes } : {}),
    ...announcedOptions(meta),
    ...(deadLetter !== undefined ? { deadLetter } : {}),
  });
  for (const [name, fn] of handlers) runtime.registerWorkflow(name, fn, announced);
}

/**
 * The `@Workflow` options a worker announces (see `WorkflowRegistration.options`): the data ones a
 * control plane serving the workflow by convention applies. `{}` when the decorator states none, so
 * such a registration keeps its pre-options bytes and hash.
 */
export function announcedOptions(meta: WorkflowMeta): { options?: AnnouncedWorkflowOptions } {
  const options: AnnouncedWorkflowOptions = {};
  if (meta.tags !== undefined && meta.tags.length > 0) options.tags = [...meta.tags];
  if (meta.executionTimeout !== undefined) {
    options.executionTimeoutMs = parseDuration(meta.executionTimeout);
  }
  if (meta.singleton !== undefined) {
    options.singleton = {
      // A dynamic limit needs a key and an input, which an announcement has neither of: it states no
      // limit, and the control plane admits at its default (1) until the app's own engine serves it.
      ...(typeof meta.singleton.limit === 'number' ? { limit: meta.singleton.limit } : {}),
      // A dynamic depth, like a dynamic limit, is not stated: an announcement has no key or input.
      ...(typeof meta.singleton.maxQueueDepth === 'number'
        ? { maxQueueDepth: meta.singleton.maxQueueDepth }
        : {}),
    };
  }
  return Object.keys(options).length > 0 ? { options } : {};
}
