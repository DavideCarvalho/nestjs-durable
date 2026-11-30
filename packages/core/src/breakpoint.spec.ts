import { WorkflowEngine } from './engine';
import { startRun } from './test-helpers';
import { InMemoryStateStore } from './testing/in-memory-state-store';

describe('WorkflowEngine — breakpoints', () => {
  it('pauses at a breakpoint and resumes from engine.continue()', async () => {
    const store = new InMemoryStateStore();
    const engine = new WorkflowEngine({ store });

    const order: string[] = [];
    engine.register('wf', '1', async (ctx) => {
      await ctx.localStep('before', async () => void order.push('before'));
      await ctx.breakpoint('after-extraction');
      await ctx.localStep('after', async () => void order.push('after'));
      return 'done';
    });

    const started = await startRun(engine, 'wf', {}, 'run1');
    expect(started.status).toBe('suspended');
    expect(order).toEqual(['before']);

    // The breakpoint shows up as a visible pending checkpoint in the timeline.
    const bp = (await store.listCheckpoints('run1')).find((c) => c.status === 'pending');
    expect(bp).toMatchObject({
      kind: 'signal',
      name: 'breakpoint:after-extraction',
      status: 'pending',
    });

    const resumed = await engine.continue('run1');
    expect(resumed?.status).toBe('completed');
    expect(resumed?.output).toBe('done');
    expect(order).toEqual(['before', 'after']);
    // No pending checkpoint lingers once continued.
    expect((await store.listCheckpoints('run1')).some((c) => c.status === 'pending')).toBe(false);
  });

  it('keeps the breakpoint name and the time it parked once continued', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-25T15:44:00Z'));
      const store = new InMemoryStateStore();
      const engine = new WorkflowEngine({ store });
      engine.register('wf', '1', async (ctx) => {
        await ctx.breakpoint('before:askTheAi');
        return 'done';
      });
      await startRun(engine, 'wf', {}, 'run1');

      vi.setSystemTime(new Date('2026-11-30T13:57:00Z'));
      await engine.continue('run1');

      const bp = (await store.listCheckpoints('run1')).find((c) => c.kind === 'signal');
      expect(bp).toMatchObject({ name: 'breakpoint:before:askTheAi', status: 'completed' });
      expect(bp?.startedAt.toISOString()).toBe('2026-11-25T15:44:00.000Z');
      expect(bp?.finishedAt?.toISOString()).toBe('2026-11-30T13:57:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('continue() is a no-op (null) for a run not paused at a breakpoint', async () => {
    const store = new InMemoryStateStore();
    const engine = new WorkflowEngine({ store });
    engine.register('wf', '1', async () => 'ok');
    await startRun(engine, 'wf', {}, 'run1');
    expect(await engine.continue('run1')).toBeNull();
  });
});
