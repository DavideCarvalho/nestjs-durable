import {
  DurableWorkflow,
  InMemoryStateStore,
  InMemoryTransport,
  type WorkflowCtx,
  WorkflowEngine,
} from '@dudousxd/nestjs-durable-core';
import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { DurableModule } from './durable.module';
import { SingletonLimit, Workflow } from './index';

/** What the limit reads: a provider the workflow gets injected, as it would read a pool's free machines. */
@Injectable()
class Slots {
  free = 1;
}

@Workflow({ name: 'pool-job', singleton: { key: (input) => (input as { pool: string }).pool } })
@Injectable()
class PoolJob extends DurableWorkflow {
  readonly asked: string[] = [];
  constructor(private readonly slots: Slots) {
    super();
  }

  async run(ctx: WorkflowCtx, input: { id: string }): Promise<string> {
    await ctx.waitForSignal(`go:${input.id}`);
    return input.id;
  }

  @SingletonLimit()
  limit(key: string): number {
    this.asked.push(key);
    return this.slots.free;
  }
}

@Workflow({ name: 'no-singleton' })
@Injectable()
class NoSingleton extends DurableWorkflow {
  async run(): Promise<void> {}

  @SingletonLimit()
  limit(): number {
    return 1;
  }
}

describe('@SingletonLimit', () => {
  it('admits by the method, with the workflow injected dependencies, as they change', async () => {
    const store = new InMemoryStateStore();
    const moduleRef = await Test.createTestingModule({
      imports: [
        DurableModule.forRoot({ store, transport: new InMemoryTransport(), timerPollMs: 20 }),
      ],
      providers: [Slots, PoolJob],
    }).compile();
    await moduleRef.init();
    const engine = moduleRef.get(WorkflowEngine);
    for (const id of ['a', 'b', 'c']) await engine.start('pool-job', { id, pool: 'p1' }, id);
    await vi.waitFor(async () => expect((await store.getRun('a'))?.status).toBe('suspended'));
    const holders = async () =>
      (await store.listRuns({ workflow: 'pool-job' })).filter((run) =>
        run.tags?.includes('durable:singleton:admitted'),
      ).length;
    expect(await holders()).toBe(1);
    expect(moduleRef.get(PoolJob).asked).toContain('p1');

    // Two more free: the waiting runs get in on their next try, with no slot released.
    moduleRef.get(Slots).free = 3;
    await vi.waitFor(async () => expect(await holders()).toBe(3), { timeout: 5_000 });
    await moduleRef.close();
  });

  it('refuses a @SingletonLimit on a workflow with no singleton', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        DurableModule.forRoot({
          store: new InMemoryStateStore(),
          transport: new InMemoryTransport(),
        }),
      ],
      providers: [NoSingleton],
    }).compile();
    await expect(moduleRef.init()).rejects.toThrow(/needs @Workflow\(\{ singleton/);
    await moduleRef.close().catch(() => undefined);
  });
});
