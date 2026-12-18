import { describe, expect, it } from 'vitest';
import { WorkflowEngine } from './engine';
import type { RemoteTask, StepResult, Transport } from './interfaces';
import { InMemoryStateStore } from './testing/in-memory-state-store';

/**
 * A step result settles with one statement whose effect another connection can read before the
 * settling instance has the answer. The post-turn re-drive (which re-checks the steps the turn
 * suspended on, once it let go of the lease) must not take that window for "settled elsewhere" and
 * race the result's own resume for the lease (on a real database the loser of that race records a
 * wake request and the run takes a turn more; in one process the run's gate merges the two turns,
 * but the re-drive still takes the lease). It waits for the settle in flight here instead.
 */
class InstantTransport implements Transport {
  handler?: (r: StepResult) => Promise<void>;
  async dispatch(task: RemoteTask): Promise<void> {
    // The result lands while the turn that dispatched the step is still parking on it.
    void this.handler?.({
      runId: task.runId,
      seq: task.seq,
      stepId: task.stepId,
      status: 'completed',
      output: (task.input as number) + 1,
    });
  }
  onResult(handler: (r: StepResult) => Promise<void>): void {
    this.handler = handler;
  }
  onHeartbeat(): void {}
}

describe('a re-drive and a result settling on the same instance', () => {
  for (const roundTripMethods of [false, true]) {
    it(`do not race for the run (round-trip methods ${roundTripMethods ? 'on' : 'off'})`, async () => {
      const store = new InMemoryStateStore({ roundTripMethods });
      // The settle writes at once, but its answer comes back late: the window a slower database
      // leaves between a statement's commit and its reply.
      const late = <T>(p: Promise<T>) =>
        p.then((v) => new Promise<T>((r) => setTimeout(() => r(v), 30)));
      if (store.settleResultsIfPending) {
        const settle = store.settleResultsIfPending;
        Object.assign(store, { settleResultsIfPending: (rs: never) => late(settle(rs)) });
      }
      const settleIf = store.settleCheckpointsIfPending.bind(store);
      store.settleCheckpointsIfPending = (s) => late(settleIf(s));
      // Leases the re-drive takes for itself (the result's own resume takes the run's next turn).
      let redriveTakes = 0;
      const lock = store.tryLockRun.bind(store);
      store.tryLockRun = (...args) => {
        if (new Error().stack?.includes('redriveSettledSteps')) redriveTakes += 1;
        return lock(...args);
      };
      let wakeRequests = 0;
      const buffer = store.bufferEvent.bind(store);
      store.bufferEvent = (e) => {
        if (e.name.startsWith('durable:wake-after-turn:')) wakeRequests += 1;
        return buffer(e);
      };
      const engine = new WorkflowEngine({ store, transport: new InstantTransport() });
      engine.register('three', '1', async (ctx) => {
        let n = 0;
        for (let k = 0; k < 3; k += 1) n = await ctx.step(`s${k}`, n);
        return n;
      });
      await engine.start('three', {}, 'r1');
      const result = await engine.waitForRun('r1', { until: 'terminal', timeoutMs: 10_000 });
      expect(result).toMatchObject({ status: 'completed', output: 3 });
      expect(wakeRequests).toBe(0);
      expect(redriveTakes).toBe(0);
    });
  }
});
