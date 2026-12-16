import {
  descriptorHash,
  type RemoteTask,
  type WorkerDescriptor,
  type WorkflowTask,
} from '@dudousxd/nestjs-durable-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type RunnerDeps, runRedisWorker } from './redis-runner';
import { DurableWorkerRuntime } from './runner-core';

// A minimal fake bullmq surface: EVERY `new Worker(...)` call is captured (the runner now starts
// one per registered name), plus a Queue that records `add`s — so a test can drive a job through
// the runner (routed to the fake Worker subscribed on the matching queue name) and assert what
// landed where — no Redis.
function makeFakeDeps(opts: { withRedis?: boolean } = {}) {
  const added: Array<{ queue: string; name: string; data: unknown }> = [];
  const published: Array<{ channel: string; payload: string }> = [];
  // Every TTL'd key the runner stamps: the worker-liveness heartbeat AND the handshake descriptor
  // that carries its workflow announcements — so a test can assert both the value and the TTL.
  const sets: Array<{ key: string; value: string; ttlSeconds: number }> = [];
  const workers: Array<{
    name: string;
    opts: Record<string, unknown>;
    processor: (job: { data: unknown }) => Promise<unknown>;
    /** The Worker itself, whose settable `concurrency` a controller writes. */
    instance: { concurrency?: number };
  }> = [];

  // A fake ioredis client recording `publish` (run/step heartbeats) — `set`/`subscribe`/`duplicate`
  // are stubs so the runner's best-effort control + worker-TTL setup runs without a real broker.
  class FakeRedis {
    duplicate() {
      return { subscribe: async () => {}, on: () => {}, disconnect: () => {} };
    }
    async set(key: string, value: string, _ex: string, ttlSeconds: number) {
      sets.push({ key, value, ttlSeconds });
    }
    async publish(channel: string, payload: string) {
      published.push({ channel, payload });
    }
    async subscribe() {}
    on() {}
    disconnect() {}
  }

  const deps: RunnerDeps = {
    Worker: class {
      concurrency?: number;
      constructor(
        name: string,
        proc: (job: { data: unknown }) => Promise<unknown>,
        wopts: Record<string, unknown>,
      ) {
        this.concurrency = wopts.concurrency as number | undefined;
        workers.push({ name, opts: wopts, processor: proc, instance: this });
      }
      async close() {}
    },
    Queue: class {
      constructor(private readonly name: string) {}
      async add(name: string, data: unknown) {
        added.push({ queue: this.name, name, data });
      }
      async close() {}
    },
    ...(opts.withRedis ? { Redis: FakeRedis as unknown as RunnerDeps['Redis'] } : {}),
  };

  return {
    deps,
    added,
    published,
    sets,
    workers,
    /** The queue names every started fake Worker subscribed on (one per registered name). */
    get workerQueueNames(): string[] {
      return workers.map((w) => w.name);
    },
    /** Options a specific queue's Worker was constructed with. */
    workerOptsFor: (queueName: string) => workers.find((w) => w.name === queueName)?.opts,
    /** Drive `job` through the fake Worker subscribed on `queueName` — mirrors BullMQ's per-queue
     *  delivery (a job only ever reaches the Worker consuming ITS queue). */
    run: (queueName: string, job: { data: unknown }) =>
      workers.find((w) => w.name === queueName)?.processor(job),
  };
}

function workflowTask(over: Partial<WorkflowTask> = {}): WorkflowTask {
  return {
    taskId: 't0',
    runId: 'r1',
    workflow: 'wf',
    workflowVersion: '1',
    input: null,
    history: [],
    pendingSignals: [],
    group: 'wf',
    attempt: 1,
    ...over,
  };
}

function remoteTask(over: Partial<RemoteTask> = {}): RemoteTask {
  return {
    runId: 'r1',
    seq: 0,
    name: 'charge',
    stepId: 'r1:0',
    group: 'steps',
    input: 7,
    attempt: 1,
    ...over,
  };
}

describe('runRedisWorker wiring (faked bullmq, no Redis)', () => {
  it('turns a redis:// connection string into options BullMQ understands', async () => {
    // BullMQ Object.assign()s a string onto its defaults character by character and connects to
    // 127.0.0.1:6379 — the URL's host/port/db must reach it as options.
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerStep('charge', async () => 1);
    await runRedisWorker({ runtime, connection: 'redis://cache.internal:6380/2', deps: fake.deps });
    expect(fake.workerOptsFor('durable-tasks-charge')?.connection).toEqual({
      host: 'cache.internal',
      port: 6380,
      db: 2,
      maxRetriesPerRequest: null,
    });
  });

  it('subscribes one queue per registered name, NOT a single hand-declared group queue', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    runtime.registerStep<number, number>('extraction:page', (n) => n);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });
    expect(fake.workerQueueNames.sort()).toEqual([
      'durable-tasks-extraction-page', // ':' sanitized to '-' (BullMQ forbids ':')
      'durable-tasks-pipeline',
    ]);
    for (const name of fake.workerQueueNames) {
      expect(fake.workerOptsFor(name)?.lockDuration).toBeGreaterThanOrEqual(60_000);
    }
  });

  it('passes lockDuration, stalledInterval and maxStalledCount to every Worker', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    runtime.registerStep<number, number>('charge', (n) => n);
    await runRedisWorker({
      runtime,
      connection: {},
      lockDuration: 45_000,
      stalledInterval: 15_000,
      maxStalledCount: 3,
      deps: fake.deps,
    });
    expect(fake.workerQueueNames).toHaveLength(2);
    for (const name of fake.workerQueueNames) {
      expect(fake.workerOptsFor(name)).toMatchObject({
        lockDuration: 45_000,
        stalledInterval: 15_000,
        maxStalledCount: 3,
      });
    }
  });

  it('gives every Worker concurrency 1 when no concurrency option is set', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    runtime.registerStep<number, number>('charge', (n) => n);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });
    expect(fake.workers.map((w) => w.opts.concurrency)).toEqual([1, 1]);
  });

  it('gives a name in concurrencyByHandler its own Worker concurrency and leaves the rest on the default', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('ask.run', async () => 1);
    runtime.registerWorkflow('digest', async () => 1);
    runtime.registerStep<number, number>('extraction:page', (n) => n);
    await runRedisWorker({
      runtime,
      connection: {},
      partition: 'acme',
      concurrency: 2,
      // Keyed by the registered name, not the sanitized queue token.
      concurrencyByHandler: { 'ask.run': 4, 'extraction:page': 3 },
      deps: fake.deps,
    });
    const byQueue = Object.fromEntries(fake.workers.map((w) => [w.name, w.opts.concurrency]));
    expect(byQueue).toEqual({
      'durable-tasks-ask.run@acme': 4,
      'durable-tasks-digest@acme': 2,
      'durable-tasks-extraction-page@acme': 3,
    });
  });

  it('starts an adaptive override at its own start limit', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('ask.run', async () => 1);
    runtime.registerWorkflow('digest', async () => 1);
    const runner = await runRedisWorker({
      runtime,
      connection: {},
      concurrencyByHandler: { 'ask.run': { mode: 'adaptive', min: 2, max: 8, start: 5 } },
      deps: fake.deps,
    });
    expect(fake.workerOptsFor('durable-tasks-ask.run')?.concurrency).toBe(5);
    expect(fake.workerOptsFor('durable-tasks-digest')?.concurrency).toBe(1);
    await runner.close();
  });

  it('ignores an unregistered name in concurrencyByHandler with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    await runRedisWorker({
      runtime,
      connection: {},
      concurrencyByHandler: { 'no.such': 9, pipeline: 2 },
      deps: fake.deps,
    });
    expect(fake.workers.map((w) => [w.name, w.opts.concurrency])).toEqual([
      ['durable-tasks-pipeline', 2],
    ]);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/concurrencyByHandler.*no\.such/);
    warn.mockRestore();
  });

  it('warns once per process about a name several runners sharing one config do not register', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const name of ['wf.a', 'wf.b']) {
      const runtime = new DurableWorkerRuntime();
      runtime.registerWorkflow(name, async () => 1);
      await runRedisWorker({
        runtime,
        connection: {},
        concurrencyByHandler: { 'shared.missing': 4 },
        deps: makeFakeDeps().deps,
      });
    }
    const warned = warn.mock.calls.flat().filter((m) => String(m).includes('shared.missing'));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/not registered by this process/);
    warn.mockRestore();
  });

  it("leaves an override Worker's limit alone when the default controller moves its own", async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerStep<number, number>('charge', (n) => n);
    runtime.registerStep<number, number>('ask.run', (n) => n);
    const runner = await runRedisWorker({
      runtime,
      connection: {},
      concurrency: { mode: 'adaptive', min: 1, max: 8, start: 1 },
      concurrencyByHandler: { 'ask.run': 3 },
      deps: fake.deps,
    });
    const worker = (queue: string) => fake.workers.find((w) => w.name === queue)?.instance;
    // A settled step lets the default controller grow its limit (slow start re-decides per step).
    await fake.run('durable-tasks-charge', {
      data: remoteTask({ name: 'charge', group: 'charge' }),
    });
    expect(worker('durable-tasks-charge')?.concurrency).toBeGreaterThan(1);
    expect(worker('durable-tasks-ask.run')?.concurrency).toBe(3);
    await runner.close();
  });

  it('reports each queue on the heartbeat with the controller that governs it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const fake = makeFakeDeps({ withRedis: true });
      const runtime = new DurableWorkerRuntime();
      runtime.registerStep<number, number>('charge', (n) => n);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      runtime.registerStep('ask.run', async () => {
        await held;
        return 1;
      });
      const runner = await runRedisWorker({
        runtime,
        connection: {},
        instanceId: 'w1',
        concurrency: 1,
        concurrencyByHandler: { 'ask.run': 3 },
        deps: fake.deps,
      });
      // One job in flight on the override queue only.
      const job = fake.run('durable-tasks-ask.run', {
        data: remoteTask({ name: 'ask.run', group: 'ask.run' }),
      });
      fake.sets.length = 0;
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
      const status = (token: string) => {
        const beat = [...fake.sets]
          .reverse()
          .find((e) => e.key === `durable-worker-heartbeat:${token}:w1`);
        return (JSON.parse(beat?.value ?? '{}') as { status?: Record<string, unknown> }).status;
      };
      expect(status('ask.run')).toMatchObject({ concurrency: { limit: 3 }, inFlight: 1 });
      expect(status('charge')).toMatchObject({ concurrency: { limit: 1 }, inFlight: 0 });
      release();
      await job;
      await runner.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the 5 min lock and BullMQ stall defaults when unset or invalid', async () => {
    for (const extra of [
      {},
      { lockDuration: 0, stalledInterval: -1, maxStalledCount: 1.5 },
      { lockDuration: Number.NaN, stalledInterval: Number.POSITIVE_INFINITY, maxStalledCount: -1 },
    ]) {
      const fake = makeFakeDeps();
      const runtime = new DurableWorkerRuntime();
      runtime.registerStep<number, number>('charge', (n) => n);
      await runRedisWorker({ runtime, connection: {}, ...extra, deps: fake.deps });
      const opts = fake.workerOptsFor('durable-tasks-charge');
      expect(opts?.lockDuration).toBe(5 * 60_000);
      expect(opts && 'stalledInterval' in opts).toBe(false);
      expect(opts && 'maxStalledCount' in opts).toBe(false);
    }
  });

  it('suffixes every subscribed queue with `partition` when set', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    runtime.registerStep<number, number>('extraction:page', (n) => n);
    await runRedisWorker({ runtime, connection: {}, partition: 'davi-local', deps: fake.deps });
    expect(fake.workerQueueNames.sort()).toEqual([
      'durable-tasks-extraction-page@davi-local',
      'durable-tasks-pipeline@davi-local',
    ]);
  });

  it('starts no Worker at all when nothing is registered', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });
    expect(fake.workerQueueNames).toEqual([]);
  });

  it('routes a workflow job through handleTask and publishes the decision on <prefix>-decisions', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('wf', async () => ({ done: true }));
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    await fake.run('durable-tasks-wf', { data: workflowTask() });

    const decision = fake.added.find((a) => a.queue === 'durable-decisions');
    expect(decision).toBeDefined();
    if (!decision) throw new Error('missing decision');
    expect((decision.data as { status: string }).status).toBe('completed');
  });

  it('routes a step job through handleTask and publishes the result on <prefix>-results', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerStep<number, number>('charge', (n) => n + 1);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    await fake.run('durable-tasks-charge', { data: remoteTask() });

    const result = fake.added.find((a) => a.queue === 'durable-results');
    expect(result).toBeDefined();
    if (!result) throw new Error('missing result');
    expect((result.data as { output: number }).output).toBe(8);
  });

  it('honours a custom prefix for both the consumed and published queues', async () => {
    const fake = makeFakeDeps();
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('wf', async () => 1);
    await runRedisWorker({ runtime, connection: {}, prefix: 'app', deps: fake.deps });
    expect(fake.workerQueueNames).toEqual(['app-tasks-wf']);

    await fake.run('app-tasks-wf', { data: workflowTask() });
    expect(fake.added.some((a) => a.queue === 'app-decisions')).toBe(true);
  });
});

describe('runRedisWorker — run-scoped liveness heartbeat during a workflow turn', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A workflow whose body blocks until the test releases it, so a turn is observably "in flight". */
  function gate() {
    let release!: () => void;
    const gated = new Promise<void>((r) => {
      release = r;
    });
    return { gated, release };
  }

  it('publishes a run-scoped beat ({runId, seq:0, group}, no stepId) while the turn is in flight', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    const g = gate();
    runtime.registerWorkflow('wf', async () => {
      await g.gated;
      return { done: true };
    });
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    const turn = fake.run('durable-tasks-wf', {
      data: workflowTask({ runId: 'run-42', group: 'wf' }),
    });

    // Immediate beat while the turn is still blocked.
    const beats = () => fake.published.filter((p) => p.channel === 'durable-heartbeat');
    expect(beats().length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(beats()[0]?.payload ?? '{}')).toEqual({
      runId: 'run-42',
      seq: 0,
      group: 'wf',
    });
    expect(JSON.parse(beats()[0]?.payload ?? '{}')).not.toHaveProperty('stepId');

    // Interval beats keep coming while the turn runs.
    const before = beats().length;
    vi.advanceTimersByTime(5_000);
    expect(beats().length).toBe(before + 1);

    g.release();
    await turn;

    // After settle, no further beats (interval cleared in the finally).
    const settled = beats().length;
    vi.advanceTimersByTime(60_000);
    expect(beats().length).toBe(settled);
  });

  it('keeps beating while a localStep waits its retry backoff, so the engine never reads the turn as lost', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    let calls = 0;
    runtime.registerWorkflow('wf', async (ctx) =>
      ctx.localStep(
        'flaky',
        async () => {
          calls += 1;
          if (calls === 1) throw new Error('transient');
          return 'ok';
        },
        // One backoff of 30 s: six run-beat intervals with no other activity in the turn.
        { retries: 2, backoffMs: 30_000 },
      ),
    );
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });
    const beats = () => fake.published.filter((p) => p.channel === 'durable-heartbeat').length;

    const turn = fake.run('durable-tasks-wf', {
      data: workflowTask({ runId: 'run-7', group: 'wf' }),
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(1);
    const atFailure = beats();

    // Midway through the backoff the step has not run again, yet the turn kept beating.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(calls).toBe(1);
    expect(beats() - atFailure).toBeGreaterThanOrEqual(5);

    await vi.advanceTimersByTimeAsync(10_000);
    await turn;
    expect(calls).toBe(2);
    const decision = fake.added.find((a) => a.queue === 'durable-decisions');
    expect(decision).toBeDefined();
    if (!decision) throw new Error('missing decision');
    expect((decision.data as { status: string }).status).toBe('completed');
  });

  it('does not run-beat for a remote step task (only workflow turns beat)', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerStep<number, number>('charge', (n) => n + 1);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    await fake.run('durable-tasks-charge', { data: remoteTask() });

    expect(fake.published.filter((p) => p.channel === 'durable-heartbeat')).toHaveLength(0);
  });
});

describe('runRedisWorker — announcing what this worker can execute (handshake §7.9)', () => {
  /** Parse the descriptor this runner published for `token`, or undefined if it published none. */
  const announced = (
    sets: Array<{ key: string; value: string; ttlSeconds: number }>,
    token: string,
  ) => {
    const hit = sets.find((s) => s.key.startsWith(`durable-worker-descriptor:${token}:`));
    return hit ? { ...hit, descriptor: JSON.parse(hit.value) as WorkerDescriptor } : undefined;
  };

  it('publishes the descriptor under EVERY subscribed token, with the heartbeat TTL', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    runtime.registerStep<number, number>('extraction:page', (n) => n);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    // Both tokens carry the advertisement, and each shares the liveness key's TTL — so when the beat
    // stops, the announcement expires with it instead of outliving the worker that made it.
    for (const token of ['pipeline', 'extraction-page']) {
      const published = announced(fake.sets, token);
      expect(published?.ttlSeconds).toBe(35);
      expect(published?.descriptor.instanceId).toBe(
        fake.sets.find((s) => s.key.startsWith('durable-worker-heartbeat:'))?.key.split(':')[2],
      );
    }
  });

  it('announces each workflow with the queue token it actually subscribed', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1, {
      version: '2',
      requires: ['saga'],
      origin: 'flip-python-db',
    });
    await runRedisWorker({ runtime, connection: {}, partition: 'acme', deps: fake.deps });

    const descriptor = announced(fake.sets, 'pipeline@acme')?.descriptor;
    expect(descriptor?.registrations).toEqual([
      {
        name: 'pipeline',
        version: '2',
        requires: ['saga'],
        origin: 'flip-python-db',
        // The SAME token the runner subscribed above — an announced group is a queue this worker
        // really reads, never a claim about one.
        group: 'pipeline@acme',
      },
    ]);
    expect(fake.workerQueueNames).toContain('durable-tasks-pipeline@acme');
  });

  it('announces the onError routes the engine applies to a workflow it serves by convention', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('line', async () => 1, {
      onError: [{ code: 'invalid_line', workflow: 'line.onError.invalid' }],
    });
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    expect(announced(fake.sets, 'line')?.descriptor.registrations).toEqual([
      {
        name: 'line',
        onError: [{ code: 'invalid_line', workflow: 'line.onError.invalid' }],
        group: 'line',
      },
    ]);
  });

  it('states nothing it was not told: an un-annotated workflow announces name + group only', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    expect(announced(fake.sets, 'pipeline')?.descriptor.registrations).toEqual([
      { name: 'pipeline', group: 'pipeline' },
    ]);
  });

  it('announces NO workflow for a pure step worker (a step is not callable from outside a run)', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerStep<number, number>('charge', (n) => n + 1);
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    const descriptor = announced(fake.sets, 'charge')?.descriptor;
    // The handler name is still advertised for capability routing — it is just not an invocable
    // catalog entry, so the announcement is omitted entirely (bytes unchanged for a step-only fleet).
    expect(descriptor?.steps).toEqual(['charge']);
    expect(descriptor?.registrations).toBeUndefined();
  });

  it('stamps the descriptor ETag on the compact beat (the two-tier read, design §7.2)', async () => {
    const fake = makeFakeDeps({ withRedis: true });
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('pipeline', async () => 1, { version: '2' });
    await runRedisWorker({ runtime, connection: {}, deps: fake.deps });

    const beat = fake.sets.find((s) => s.key.startsWith('durable-worker-heartbeat:'));
    const descriptor = announced(fake.sets, 'pipeline')?.descriptor;
    expect(descriptor).toBeDefined();
    expect(JSON.parse(beat?.value ?? '{}').descriptorHash).toBe(
      descriptorHash(descriptor as WorkerDescriptor),
    );
  });
});

describe('runRedisWorker — close() while the control subscriber is still connecting', () => {
  it('[close-during-subscribe] raises no unhandled rejection from the queued control subscribe', async () => {
    const fake = makeFakeDeps();
    // Reproduce ioredis: a subscribe queued before the connection is ready rejects on disconnect.
    class QueuedSubscribeRedis {
      duplicate() {
        let reject: (e: Error) => void = () => {};
        const queued = new Promise<void>((_, r) => {
          reject = r;
        });
        return {
          subscribe: () => queued,
          on: () => {},
          disconnect: () => reject(new Error('Connection is closed.')),
        };
      }
      async set() {}
      async publish() {}
      on() {}
      disconnect() {}
    }
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      const runtime = new DurableWorkerRuntime();
      runtime.registerWorkflow('wf', async () => 1);
      const runner = await runRedisWorker({
        runtime,
        connection: {},
        deps: { ...fake.deps, Redis: QueuedSubscribeRedis as unknown as RunnerDeps['Redis'] },
      });
      await runner.close();
      await new Promise((r) => setTimeout(r, 50));
      expect(rejections.map(String)).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});

describe('runRedisWorker — a failed control-channel subscribe', () => {
  it('[control-subscribe-logged] warns, because cancellations would silently never arrive', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = makeFakeDeps();
    class FailingSubscribeRedis {
      duplicate() {
        return {
          subscribe: async () => {
            throw new Error('NOPERM this user has no permissions');
          },
          on: () => {},
          disconnect: () => {},
        };
      }
      async set() {}
      async publish() {}
      on() {}
      disconnect() {}
    }
    const runtime = new DurableWorkerRuntime();
    runtime.registerWorkflow('wf', async () => 1);
    const runner = await runRedisWorker({
      runtime,
      connection: {},
      deps: { ...fake.deps, Redis: FailingSubscribeRedis as unknown as RunnerDeps['Redis'] },
    });
    await new Promise((r) => setTimeout(r, 20));
    await runner.close();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/control-channel subscribe failed.*NOPERM/);
    warn.mockRestore();
  });
});
