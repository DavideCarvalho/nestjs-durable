import { WorkflowEngine } from './engine';
import type { StepCheckpoint } from './interfaces';
import { InMemoryStateStore } from './testing/in-memory-state-store';

/**
 * In-flight visibility for local steps: the body's start is announced (`step.started`) and — unless
 * `trackStepStart` is off — checkpointed as `running`, so a long step shows up in the dashboard the
 * moment it begins rather than only on completion.
 */
describe('WorkflowEngine — local step start visibility', () => {
  it('persists a `running` checkpoint and emits `step.started` while the body is in flight', async () => {
    const store = new InMemoryStateStore();
    const engine = new WorkflowEngine({ store, trackStepStart: true });

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    engine.subscribe((event) => {
      if (event.type === 'step.started') started.push(event.name ?? '');
    });

    engine.register('wf', '1', async (ctx) => {
      await ctx.localStep('slow', async () => {
        await gate;
        return 1;
      });
      return 'ok';
    });

    await engine.start('wf', {}, 'run1');

    // Body is parked on the gate — the step is mid-flight, not finished.
    await vi.waitFor(async () => {
      expect((await store.getCheckpoint('run1', 0))?.status).toBe('running');
    });
    expect(started).toEqual(['slow']);

    release();
    await engine.waitForRun('run1');

    // The terminal write overwrites the `running` placeholder.
    expect((await store.getCheckpoint('run1', 0))?.status).toBe('completed');
  });

  it('still emits `step.started` but writes no checkpoint when `trackStepStart` is off', async () => {
    const store = new InMemoryStateStore();
    const engine = new WorkflowEngine({ store, trackStepStart: false });

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    engine.subscribe((event) => {
      if (event.type === 'step.started') started.push(event.name ?? '');
    });

    engine.register('wf', '1', async (ctx) => {
      await ctx.localStep('slow', async () => {
        await gate;
        return 1;
      });
      return 'ok';
    });

    await engine.start('wf', {}, 'run1');

    // The live event fires (the SSE view still sees the start)...
    await vi.waitFor(() => {
      expect(started).toEqual(['slow']);
    });
    // ...but with persistence off there's no in-flight checkpoint to find.
    expect(await store.getCheckpoint('run1', 0)).toBeNull();

    release();
    await engine.waitForRun('run1');

    expect((await store.getCheckpoint('run1', 0))?.status).toBe('completed');
  });

  it('by default writes `running` only for a step still running after a second', async () => {
    const store = new InMemoryStateStore({ roundTripMethods: true });
    const statuses: string[] = [];
    const save = store.saveCheckpoint.bind(store);
    store.saveCheckpoint = async (cp) => {
      statuses.push(cp.status);
      return save(cp);
    };
    const engine = new WorkflowEngine({ store });
    engine.register('wf', '1', async (ctx) => {
      await ctx.localStep('fast', async () => 1);
      await ctx.localStep('slow', () => new Promise((resolve) => setTimeout(resolve, 1_200)));
    });
    await engine.start('wf', {}, 'run1');
    await engine.waitForRun('run1');
    expect(statuses).toEqual(['completed', 'running', 'completed']);
  });

  describe('trackStepStart: { afterMs }', () => {
    /** A run with one local step whose body waits for `release()`. */
    function slowStep(store: InMemoryStateStore, afterMs: number, instanceId = 'a') {
      const engine = new WorkflowEngine({ store, instanceId, trackStepStart: { afterMs } });
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      engine.register('wf', '1', async (ctx) => {
        await ctx.localStep('slow', async () => {
          await gate;
          return 1;
        });
        return 'ok';
      });
      return { engine, release: () => release() };
    }

    it('a step that finishes sooner writes its result only', async () => {
      const store = new InMemoryStateStore();
      const written: string[] = [];
      const save = store.saveCheckpoint.bind(store);
      store.saveCheckpoint = async (cp) => {
        written.push(cp.status);
        return save(cp);
      };
      const engine = new WorkflowEngine({ store, trackStepStart: { afterMs: 30 } });
      engine.register('wf', '1', async (ctx) => {
        for (let i = 0; i < 3; i += 1) await ctx.localStep(`fast-${i}`, async () => i);
      });
      await engine.start('wf', {}, 'run1');
      await engine.waitForRun('run1');
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(written).toEqual(['completed', 'completed', 'completed']);
      expect((await store.listCheckpoints('run1')).map((cp) => cp.status)).toEqual(written);
    });

    it('a longer one shows `running`, then its result', async () => {
      const store = new InMemoryStateStore({ roundTripMethods: true });
      const { engine, release } = slowStep(store, 10);
      await engine.start('wf', {}, 'run1');
      await vi.waitFor(async () => {
        expect((await store.getCheckpoint('run1', 0))?.status).toBe('running');
      });
      release();
      await engine.waitForRun('run1');
      expect((await store.getCheckpoint('run1', 0))?.status).toBe('completed');
    });

    it('a slow `running` write never lands after the result', async () => {
      const store = new InMemoryStateStore({ roundTripMethods: true });
      let land = () => {};
      const slow = new Promise<void>((resolve) => {
        land = resolve;
      });
      const order: string[] = [];
      const save = store.saveCheckpoint.bind(store);
      store.saveCheckpoint = async (cp) => {
        if (cp.status === 'running') await slow;
        order.push(cp.status);
        return save(cp);
      };
      const { engine, release } = slowStep(store, 5);
      await engine.start('wf', {}, 'run1');
      await new Promise((resolve) => setTimeout(resolve, 30)); // the write is on its way
      release(); // the body returns while it is
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(order).toEqual([]); // the result waits for it
      land();
      await engine.waitForRun('run1');
      expect(order).toEqual(['running', 'completed']);
      expect((await store.getCheckpoint('run1', 0))?.status).toBe('completed');
    });

    it('an instance waking up late does not write over the result another one recorded', async () => {
      for (const roundTripMethods of [false, true]) {
        const store = new InMemoryStateStore({ roundTripMethods });
        const { engine } = slowStep(store, 40);
        await engine.start('wf', {}, 'run1');
        await vi.waitFor(async () => {
          expect((await store.getRun('run1'))?.lockedBy).toBe('a');
        });
        // Another instance took the run over and finished the step while this one was paused.
        const at = new Date();
        await store.saveCheckpoint({
          runId: 'run1',
          seq: 0,
          name: 'slow',
          kind: 'local',
          stepId: 'run1:0',
          status: 'completed',
          output: 'theirs',
          attempts: 1,
          enqueuedAt: at,
          startedAt: at,
          finishedAt: at,
        });
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(await store.getCheckpoint('run1', 0)).toMatchObject({
          status: 'completed',
          output: 'theirs',
        });
      }
    });

    it('a store that cannot insert only where no row is gets no late marker', async () => {
      const store = new InMemoryStateStore();
      const written: string[] = [];
      const save = store.saveCheckpoint.bind(store);
      const get = store.getCheckpoint.bind(store);
      const at = new Date();
      const theirs: StepCheckpoint = {
        runId: 'run1',
        seq: 0,
        name: 'slow',
        kind: 'local',
        stepId: 'run1:0',
        status: 'completed',
        output: 'theirs',
        attempts: 1,
        enqueuedAt: at,
        startedAt: at,
        finishedAt: at,
      };
      // The run's new owner completes the step between a read of its position and a write to it.
      store.getCheckpoint = async (runId, seq) => {
        const read = await get(runId, seq);
        if (!read) await save(theirs);
        return read;
      };
      store.saveCheckpoint = async (cp) => {
        written.push(cp.status);
        return save(cp);
      };
      const { engine } = slowStep(store, 10);
      await engine.start('wf', {}, 'run1');
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(written).toEqual([]);
      const row = await get('run1', 0);
      expect(row === null || row.output === 'theirs').toBe(true);
    });

    it('a step retried after it failed shows `running`, on every store', async () => {
      for (const roundTripMethods of [false, true]) {
        const store = new InMemoryStateStore({ roundTripMethods });
        const engine = new WorkflowEngine({ store, trackStepStart: { afterMs: 10 } });
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let calls = 0;
        engine.register('wf', '1', async (ctx) =>
          ctx.localStep('flaky', async () => {
            calls += 1;
            if (calls === 1) throw new Error('first time');
            await gate;
            return 'second time';
          }),
        );
        await engine.start('wf', {}, 'run1');
        expect((await engine.waitForRun('run1')).status).toBe('failed');
        expect((await store.getCheckpoint('run1', 0))?.status).toBe('failed');

        await engine.requeue('run1');
        await vi.waitFor(async () => {
          expect((await store.getCheckpoint('run1', 0))?.status).toBe('running');
        });
        release();
        await vi.waitFor(async () => {
          expect((await store.getRun('run1'))?.status).toBe('completed');
        });
        expect((await store.getCheckpoint('run1', 0))?.output).toBe('second time');
      }
    });

    it('refuses a delay that is not one', () => {
      const store = new InMemoryStateStore();
      for (const afterMs of [Number.NaN, -1]) {
        expect(() => new WorkflowEngine({ store, trackStepStart: { afterMs } })).toThrow(/afterMs/);
      }
    });
  });
});
