import {
  InMemoryStateStore,
  type RemoteTask,
  runStepHandler,
  STEP_ATTEMPT_INTERRUPTED_EVENT,
  STEP_ATTEMPT_STARTED_EVENT,
  WorkflowEngine,
} from '@dudousxd/nestjs-durable-core';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Queue, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BullMQTransport } from './bullmq-transport';

/**
 * A dispatched step whose worker dies mid-run, over a real BullMQ: worker A takes the job, announces
 * its start and dies holding it; BullMQ's stall check hands the job to worker B, which runs it to
 * completion. The step's checkpoint shows A's start while A runs, and in the end two attempts, B's
 * start, and A's interruption on its trail (it used to read one attempt that started when B did, as
 * if the step had waited in the queue all along). Uses `DURABLE_TEST_REDIS_URL` when set, else a
 * testcontainer. Run with `pnpm test:db`.
 */
const externalUrl = process.env.DURABLE_TEST_REDIS_URL;
let container: StartedRedisContainer | undefined;
let connection: { host: string; port: number } | undefined;

beforeAll(async () => {
  if (externalUrl) {
    const u = new URL(externalUrl);
    connection = { host: u.hostname, port: Number(u.port || 6379) };
    return;
  }
  container = await new RedisContainer('redis:7-alpine').start();
  connection = { host: container.getHost(), port: container.getFirstMappedPort() };
}, 180_000);

afterAll(async () => {
  await container?.stop();
});

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

async function until(check: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition not met');
}

const STEP = 'sandbox.checkpoint';

describe('a dispatched step whose worker dies mid-run (real BullMQ)', () => {
  it('records both attempts: the interrupted one and the one that finished', async () => {
    const prefix = `sas-${Math.random().toString(36).slice(2)}`;
    const store = new InMemoryStateStore();
    const onEngine = new BullMQTransport({ connection: connection as never, prefix });
    closers.push(() => onEngine.close());
    const engine = new WorkflowEngine({ store, transport: onEngine, reconcileMs: 0 });
    engine.register('hibernate', '1', async (ctx) => ctx.step<{ ok: boolean }>(STEP, {}));

    // Worker A runs the step as a transport's task worker does, announcing its start, and dies
    // holding the job: its handler never returns and its lock is never renewed.
    const onA = new BullMQTransport({ connection: connection as never, prefix });
    closers.push(() => onA.close());
    let aStarted = false;
    const dying = new Worker(
      `${prefix}-tasks-${STEP}`,
      async (job) =>
        runStepHandler(
          job.data as RemoteTask,
          async () => {
            aStarted = true;
            await new Promise(() => {});
          },
          (start) => onA.publishStepStart({ ...start, worker: 'worker-a' }),
        ),
      // No stall check of its own: its 30 s default would hold off every other worker's.
      {
        connection: connection as never,
        lockDuration: 1_000,
        autorun: false,
        skipStalledCheck: true,
      },
    );
    // Its lock is never renewed, as a process that died would leave it.
    (dying as unknown as { extendJobLocks: () => Promise<string[]> }).extendJobLocks =
      async () => [];
    closers.push(() => dying.close(true));
    void dying.run();

    // The engine's step-starts consumer is up before A announces, as on a fleet already running.
    const starts = new Queue(`${prefix}-step-starts`, { connection: connection as never });
    closers.push(() => starts.close());
    await until(async () => (await starts.getWorkersCount()) > 0);

    await engine.start('hibernate', {}, 'run1');
    await until(() => aStarted);
    await until(async () => (await store.getCheckpoint('run1', 0))?.events !== undefined);
    const running = await store.getCheckpoint('run1', 0);
    expect(running?.status).toBe('pending');
    expect(running?.attempts).toBe(1);
    expect(running?.events?.map((e) => e.data)).toEqual([{ attempt: 1, worker: 'worker-a' }]);
    const aStart = running?.startedAt.getTime() as number;

    // Worker B: a transport serving the step, whose stall check takes over A's job.
    const onB = new BullMQTransport({
      connection: connection as never,
      prefix,
      stalledInterval: 300,
      instanceId: 'worker-b',
    });
    closers.push(() => onB.close());
    onB.handle(STEP, async () => ({ ok: true }));

    await until(async () => (await store.getRun('run1'))?.status === 'completed');
    const settled = await store.getCheckpoint('run1', 0);
    expect(settled?.status).toBe('completed');
    expect(settled?.attempts).toBe(2);
    expect(settled?.startedAt.getTime()).toBeGreaterThan(aStart);
    expect(settled?.events?.map((e) => [e.name, e.data])).toEqual([
      [STEP_ATTEMPT_STARTED_EVENT, { attempt: 1, worker: 'worker-a' }],
      [STEP_ATTEMPT_INTERRUPTED_EVENT, { attempt: 1, startedAt: aStart }],
      [STEP_ATTEMPT_STARTED_EVENT, { attempt: 2, worker: 'worker-b' }],
    ]);
  }, 60_000);
});
