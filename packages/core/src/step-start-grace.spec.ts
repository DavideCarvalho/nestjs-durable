import { describe, expect, it } from 'vitest';
import type { RemoteTask, StepStart } from './interfaces';
import { runStepHandler } from './protocol';

const task: RemoteTask = {
  runId: 'r1',
  seq: 0,
  name: 'work',
  stepId: 'r1:0',
  group: 'work',
  input: 1,
  attempt: 1,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `announceAfterMs`: a step that settles within the grace sends no start (its result carries the
 * same `startedAt`); a longer one announces once, with the attempt's real start; `0` announces
 * before the handler, as always.
 */
describe('runStepHandler start announcement', () => {
  it('announces before the handler by default', async () => {
    const order: string[] = [];
    await runStepHandler(
      task,
      async () => {
        order.push('handler');
        return 2;
      },
      async () => {
        order.push('announce');
      },
    );
    expect(order).toEqual(['announce', 'handler']);
  });

  it('sends nothing for a step that settles within the grace', async () => {
    const starts: StepStart[] = [];
    const result = await runStepHandler(
      task,
      async (n) => (n as number) + 1,
      async (s) => {
        starts.push(s);
      },
      { announceAfterMs: 200 },
    );
    expect(result).toMatchObject({ status: 'completed', output: 2 });
    await sleep(250);
    expect(starts).toEqual([]);
  });

  it('announces a longer step once, with the time it began', async () => {
    const starts: StepStart[] = [];
    const result = await runStepHandler(
      task,
      async (n) => {
        await sleep(120);
        return (n as number) + 1;
      },
      async (s) => {
        starts.push(s);
      },
      { announceAfterMs: 30 },
    );
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ runId: 'r1', seq: 0, stepId: 'r1:0', attempt: 1 });
    expect(starts[0]?.startedAt).toBe(result.startedAt);
    await sleep(60);
    expect(starts).toHaveLength(1);
  });

  it('announces a step that blocked the event loop past the grace, before its result', async () => {
    const order: string[] = [];
    const starts: StepStart[] = [];
    const result = await runStepHandler(
      task,
      async (n) => {
        const until = Date.now() + 80;
        while (Date.now() < until) {
          // synchronous work: the grace timer cannot fire meanwhile
        }
        order.push('handler');
        return (n as number) + 1;
      },
      async (s) => {
        order.push('announce');
        starts.push(s);
      },
      { announceAfterMs: 30 },
    );
    expect(result).toMatchObject({ status: 'completed', output: 2 });
    expect(order).toEqual(['handler', 'announce']);
    expect(starts[0]?.startedAt).toBe(result.startedAt);
    await sleep(60);
    expect(starts).toHaveLength(1);
  });

  it('never fails the step over a failed late announcement', async () => {
    const result = await runStepHandler(
      task,
      async () => {
        await sleep(60);
        return 'ok';
      },
      async () => {
        throw new Error('broker down');
      },
      { announceAfterMs: 10 },
    );
    expect(result).toMatchObject({ status: 'completed', output: 'ok' });
  });
});
