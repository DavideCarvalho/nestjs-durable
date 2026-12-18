import { describe, expect, it } from 'vitest';
import { WorkflowEngine } from './engine';
import { NonDeterminismError } from './errors';
import { InMemoryStateStore } from './testing/in-memory-state-store';

/**
 * A turn's checkpoint snapshot is complete for local-step positions (only the run's own execution
 * writes them), so a FRESH `localStep` takes "absent from the snapshot" as "no checkpoint" and
 * reads nothing from the store. Replay, the non-determinism check and a crashed attempt's
 * `running` row still come from the snapshot.
 */
function countingStore() {
  const store = new InMemoryStateStore();
  let reads = 0;
  const getCheckpoint = store.getCheckpoint.bind(store);
  store.getCheckpoint = (runId, seq) => {
    reads += 1;
    return getCheckpoint(runId, seq);
  };
  return { store, reads: () => reads };
}

describe('fresh local steps read no checkpoint', () => {
  it('runs five fresh local steps without one getCheckpoint', async () => {
    const { store, reads } = countingStore();
    const engine = new WorkflowEngine({ store });
    engine.register('five', '1', async (ctx) => {
      let n = 0;
      for (let k = 0; k < 5; k += 1) {
        const prev = n;
        n = await ctx.localStep(`l${k}`, async () => prev + 1);
      }
      return n;
    });
    await engine.start('five', {}, 'r1');
    const result = await engine.waitForRun('r1');
    expect(result).toMatchObject({ status: 'completed', output: 5 });
    expect(reads()).toBe(0);
    expect((await store.listCheckpoints('r1')).map((c) => c.status)).toEqual(
      Array(5).fill('completed'),
    );
  });

  it('replays completed local steps from the snapshot without re-running them', async () => {
    const { store, reads } = countingStore();
    const engine = new WorkflowEngine({ store, reconcileMs: 0 });
    let ran = 0;
    engine.register('wait', '1', async (ctx) => {
      const a = await ctx.localStep('a', async () => {
        ran += 1;
        return 'A';
      });
      const s = await ctx.waitForSignal<string>('go');
      const b = await ctx.localStep('b', async () => {
        ran += 1;
        return 'B';
      });
      return `${a}${s}${b}`;
    });
    await engine.start('wait', {}, 'r2');
    for (let i = 0; i < 500 && (await store.getRun('r2'))?.status !== 'suspended'; i += 1) {
      await new Promise((r) => setTimeout(r, 2));
    }
    await engine.signal('go', '-');
    const result = await engine.waitForRun('r2');
    expect(result).toMatchObject({ status: 'completed', output: 'A-B' });
    expect(ran).toBe(2);
    // The signal's own position is still read from the store (written after the snapshot).
    expect(reads()).toBeGreaterThan(0);
  });

  it('still sees a crashed attempt and a different step at the position', async () => {
    const { store } = countingStore();
    const at = new Date();
    await store.createRun({
      id: 'r3',
      workflow: 'nd',
      workflowVersion: '1',
      status: 'running',
      input: {},
      createdAt: at,
      updatedAt: at,
    });
    await store.saveCheckpoint({
      runId: 'r3',
      seq: 0,
      name: 'other',
      kind: 'local',
      stepId: 'r3:0',
      status: 'running',
      attempts: 1,
      startedAt: at,
      finishedAt: at,
    });
    const engine = new WorkflowEngine({ store });
    engine.register('nd', '1', async (ctx) => ctx.localStep('mine', async () => 1));
    const result = await engine.resume('r3');
    expect(result.status).toBe('failed');
    expect(result.error?.message).toContain(
      new NonDeterminismError('r3', 0, 'mine', 'other').message,
    );
  });
});
