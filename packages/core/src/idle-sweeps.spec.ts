import { describe, expect, it } from 'vitest';
import { WorkflowEngine } from './engine';
import type { RunQuery, StateStore, WorkflowRun } from './interfaces';
import { runWaitToken } from './run-wait';
import { InMemoryStateStore } from './testing/in-memory-state-store';

/**
 * The poll's sweeps read what they act on, not everything in flight, and stay correct against a
 * store that does not know the newer filters, a run that settles under them, and a second instance
 * sweeping at the same time.
 */

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 1);

const run = (id: string, patch: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id,
  workflow: 'w',
  workflowVersion: '1',
  status: 'suspended',
  input: {},
  createdAt: new Date(T0),
  updatedAt: new Date(T0),
  ...patch,
});

/** Records every store call by method name. */
function counted<T extends StateStore>(store: T): { store: T; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const proxy = new Proxy(store, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      return (...args: unknown[]) => {
        calls.set(prop, (calls.get(prop) ?? 0) + 1);
        return value.apply(target, args);
      };
    },
  });
  return { store: proxy, calls };
}

/** A store written before `createdBefore` and `wakeBefore`: it ignores them. */
class OlderStore extends InMemoryStateStore {
  override async listRuns(query: RunQuery): Promise<WorkflowRun[]> {
    const { createdBefore: _created, wakeBefore: _wake, ...known } = query;
    return super.listRuns(known);
  }
}

describe('execution-timeout sweep', () => {
  const engineOn = (store: StateStore) => {
    const engine = new WorkflowEngine({ store, clock: () => T0 + 2 * HOUR });
    engine.register('w', '1', async () => undefined, { executionTimeout: '1h' });
    return engine;
  };

  it('lists only the overdue runs', async () => {
    const store = new InMemoryStateStore();
    await store.createRun(run('late'));
    await store.createRun(run('young', { createdAt: new Date(T0 + 1.5 * HOUR) }));
    const listed: string[] = [];
    const listRuns = store.listRuns.bind(store);
    store.listRuns = async (query) => {
      const rows = await listRuns(query);
      listed.push(...rows.map((r) => r.id));
      return rows;
    };
    await engineOn(store).sweepTimeouts();
    expect(listed).toEqual(['late']);
    expect((await store.getRun('late'))?.status).toBe('cancelled');
    expect((await store.getRun('young'))?.status).toBe('suspended');
  });

  it('leaves young runs alone on a store that ignores createdBefore', async () => {
    const store = new OlderStore();
    await store.createRun(run('late'));
    await store.createRun(run('young', { createdAt: new Date(T0 + 1.5 * HOUR) }));
    await engineOn(store).sweepTimeouts();
    expect((await store.getRun('late'))?.status).toBe('cancelled');
    expect((await store.getRun('young'))?.status).toBe('suspended');
  });

  it('keeps the outcome of a run that completes on another instance after the listing', async () => {
    const store = new InMemoryStateStore();
    await store.createRun(run('racing'));
    const listRuns = store.listRuns.bind(store);
    store.listRuns = async (query) => {
      const rows = await listRuns(query);
      if (query.createdBefore !== undefined) {
        await store.updateRun('racing', { status: 'completed', output: 'done' });
      }
      return rows;
    };
    const engine = engineOn(store);
    const events: string[] = [];
    engine.subscribe((e) => events.push(e.type));
    await engine.sweepTimeouts();
    expect(await store.getRun('racing')).toMatchObject({ status: 'completed', output: 'done' });
    expect(events).not.toContain('run.failed');
  });
});

describe('blocked runs due for another look', () => {
  it('are the same ones on a store that ignores wakeBefore', async () => {
    for (const store of [new InMemoryStateStore(), new OlderStore()]) {
      await store.createRun(run('due', { status: 'blocked', wakeAt: T0 + 1_000 }));
      await store.createRun(run('later', { status: 'blocked', wakeAt: T0 + HOUR }));
      await store.createRun(run('never', { status: 'blocked' }));
      const engine = new WorkflowEngine({ store, clock: () => T0 });
      expect(await engine.nextDueAt(T0 + 5_000)).toBe(T0 + 1_000);
      expect(await engine.nextDueAt(T0 + 500)).toBeUndefined();
    }
  });
});

describe('run-wait sweep', () => {
  async function seed(store: InMemoryStateStore, waits: number) {
    for (let i = 0; i < waits; i += 1) {
      await store.createRun(run(`target-${i}`));
      await store.createRun(run(`waiter-${i}`, { workflow: 'waiting' }));
      await store.putSignalWaiter({
        token: runWaitToken(`target-${i}`, `waiter-${i}`, 0),
        runId: `waiter-${i}`,
        seq: 0,
      });
    }
  }
  const waiting = (engine: WorkflowEngine, seen: string[]) =>
    engine.register('waiting', '1', async (ctx) => {
      const event = await ctx.waitForRun(`target-${ctx.runId.split('-')[1]}`);
      seen.push(event.runId);
      return event.runId;
    });

  it('costs two reads while nobody it waits on has finished, however many waits', async () => {
    const inner = new InMemoryStateStore();
    await seed(inner, 40);
    const { store, calls } = counted(inner);
    expect(await new WorkflowEngine({ store }).sweepRunWaits()).toBe(0);
    expect(Object.fromEntries(calls)).toEqual({ listSignalWaiters: 1, listFinishedRunIds: 1 });
  });

  it('delivers the finished ones without the ids-only read too', async () => {
    const store = new InMemoryStateStore();
    Object.assign(store, { listFinishedRunIds: undefined });
    await seed(store, 3);
    await store.updateRun('target-1', { status: 'failed' });
    const engine = new WorkflowEngine({ store });
    waiting(engine, []);
    expect(await engine.sweepRunWaits()).toBe(1);
    await expect.poll(async () => (await store.getRun('waiter-1'))?.status).toBe('completed');
    expect((await store.getRun('waiter-0'))?.status).toBe('suspended');
  });

  it('resumes a waiter once when two instances sweep at the same time', async () => {
    const store = new InMemoryStateStore();
    await seed(store, 20);
    for (let i = 0; i < 20; i += 1) await store.updateRun(`target-${i}`, { status: 'completed' });
    const seen: string[] = [];
    const engines = ['a', 'b'].map((instanceId) => {
      const engine = new WorkflowEngine({ store, instanceId });
      waiting(engine, seen);
      return engine;
    });
    const delivered = await Promise.all(engines.map((engine) => engine.sweepRunWaits()));
    expect(delivered.reduce((a, b) => a + b, 0)).toBe(20);
    await expect
      .poll(async () => (await store.listRuns({ workflow: 'waiting', status: 'completed' })).length)
      .toBe(20);
    expect(await store.listSignalWaiters('runwait:')).toEqual([]);
    expect([...seen].sort()).toEqual(Array.from({ length: 20 }, (_, i) => `target-${i}`).sort());
  });
});

describe('purging a batch', () => {
  async function seed(store: InMemoryStateStore) {
    const add = (id: string, tags: string[] = []) =>
      store.createRun(run(id, { status: 'completed', tags }));
    const edge = (runId: string, seq: number, name: string, output?: unknown) =>
      store.saveCheckpoint({
        runId,
        seq,
        name,
        kind: 'signal',
        stepId: `${runId}:${seq}`,
        status: 'completed',
        output,
        attempts: 1,
        enqueuedAt: new Date(T0),
        startedAt: new Date(T0),
        finishedAt: new Date(T0),
      });
    for (let i = 0; i < 10; i += 1) {
      await add(`p${i}`, ['old']);
      await add(`p${i}.child.0`);
      await add(`p${i}.child.0.child.0`);
      await edge(`p${i}`, 0, `signal:child:p${i}.child.0`);
      await edge(`p${i}.child.0`, 0, `signal:child:p${i}.child.0.child.0`);
    }
    // A parent still waiting on two children: one live waiter each.
    await add('fan', ['old']);
    for (const k of [0, 1]) {
      await add(`fan.${k}`);
      await store.putSignalWaiter({ token: `child:fan.${k}`, runId: 'fan', seq: k });
    }
    await add('kept');
  }

  it('deletes every subtree, children before parents, reading a level at a time', async () => {
    const inner = new InMemoryStateStore();
    await seed(inner);
    const deletedOrder: string[] = [];
    const deleteRuns = inner.deleteRuns.bind(inner);
    inner.deleteRuns = async (ids) => {
      deletedOrder.push(...ids);
      return deleteRuns(ids);
    };
    const { store, calls } = counted(inner);
    expect(await new WorkflowEngine({ store }).purgeRuns({ tag: 'old' })).toBe(33);
    expect((await inner.listRuns({})).map((r) => r.id)).toEqual(['kept']);
    for (let i = 0; i < 10; i += 1) {
      const at = (id: string) => deletedOrder.indexOf(id);
      expect(at(`p${i}.child.0.child.0`)).toBeLessThan(at(`p${i}.child.0`));
      expect(at(`p${i}.child.0`)).toBeLessThan(at(`p${i}`));
    }
    // Three levels of runs, not one read per run.
    expect(calls.get('listCheckpointsByNamePrefixOfRuns')).toBe(3);
    expect(calls.get('listSignalWaitersByRun')).toBe(3);
    expect(calls.get('getRun') ?? 0).toBe(0);
  });

  it('deletes the same runs on a store that reads one run at a time', async () => {
    const store = new InMemoryStateStore();
    Object.assign(store, { listCheckpointsByNamePrefixOfRuns: undefined });
    await seed(store);
    expect(await new WorkflowEngine({ store }).purgeRuns({ tag: 'old' })).toBe(33);
    expect((await store.listRuns({})).map((r) => r.id)).toEqual(['kept']);
  });
});
