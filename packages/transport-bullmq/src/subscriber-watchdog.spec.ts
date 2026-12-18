import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * OFFLINE unit coverage for the shared pub/sub subscriber ping watchdog (`bullmq-transport.ts`'s
 * `startPingWatchdog`/`pingSubscriber`) — specifically the parts that don't need a live Redis:
 * the watchdog is a SINGLE shared `setInterval`, `pingIntervalMs: 0 | false` disables it entirely,
 * and `close()` always clears it (a leaked interval would hang vitest / keep a process alive).
 * The actual kill → detect → reconnect → resubscribe cycle against a real broken connection is
 * covered by the real-Redis case in `bullmq-transport.db.spec.ts` (`heals a silently-dropped
 * RunReply subscriber connection …`), which is the only way to exercise real ioredis reconnect
 * behaviour; bullmq/ioredis are mocked here, following the same pattern as the other offline specs
 * in this package (e.g. `start-run.spec.ts`, `bullmq-namespace.spec.ts`).
 */

vi.mock('bullmq', () => ({
  Queue: vi.fn(function (this: unknown, ...args) {
    void this;
    return (() => ({
      add: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      getJobCounts: vi.fn().mockResolvedValue({}),
    }))(...args);
  }),
  Worker: vi.fn(function (this: unknown, ...args) {
    void this;
    return (() => ({
      concurrency: 1,
      close: vi.fn().mockResolvedValue(undefined),
      on: vi.fn(),
    }))(...args);
  }),
}));

vi.mock('ioredis', () => ({
  Redis: vi.fn(function (this: unknown, ...args) {
    void this;
    return (() => ({
      status: 'ready',
      publish: vi.fn().mockResolvedValue(1),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn().mockResolvedValue(null),
      scan: vi.fn().mockResolvedValue(['0', []]),
      ping: vi.fn().mockResolvedValue('PONG'),
      on: vi.fn(),
      once: vi.fn(),
      disconnect: vi.fn(),
      duplicate: vi.fn(),
    }))(...args);
  }),
}));

// Import AFTER the mocks are registered so the transport binds to the mocked bullmq/ioredis.
const { BullMQTransport } = await import('./bullmq-transport');
const connection = { host: '127.0.0.1', port: 6379 };

describe('BullMQTransport — subscriber ping watchdog lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts exactly one shared interval across several subscribers, and close() clears it', async () => {
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

    const transport = new BullMQTransport({ connection, pingIntervalMs: 50 });
    transport.onControl(() => {});
    transport.onHeartbeat(async () => {});
    transport.onRunReply(() => {});
    transport.onTenantEvent('acme', () => {});

    // Four subscriber connections (control/heartbeat/runReply/tenant), but ONE shared watchdog.
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const [, intervalMs] = setIntervalSpy.mock.calls[0] ?? [];
    expect(intervalMs).toBe(50);
    const timer = setIntervalSpy.mock.results[0]?.value;

    await transport.close();

    expect(clearIntervalSpy).toHaveBeenCalledWith(timer);
  });

  it('never starts the watchdog when pingIntervalMs is disabled (false or 0)', async () => {
    const setIntervalSpy = vi.spyOn(global, 'setInterval');

    const disabledByFalse = new BullMQTransport({ connection, pingIntervalMs: false });
    disabledByFalse.onControl(() => {});
    const disabledByZero = new BullMQTransport({ connection, pingIntervalMs: 0 });
    disabledByZero.onHeartbeat(async () => {});

    expect(setIntervalSpy).not.toHaveBeenCalled();

    await disabledByFalse.close();
    await disabledByZero.close();
  });

  it('close() is safe to call when no subscriber was ever registered (no watchdog to leak)', async () => {
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');
    const transport = new BullMQTransport({ connection });

    await expect(transport.close()).resolves.toBeUndefined();
    expect(clearIntervalSpy).not.toHaveBeenCalled();
  });
});

describe('BullMQTransport — an invalid pingIntervalMs falls back to the default', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([-1, -5000, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'pingIntervalMs %s never arms a ~1ms PING hot loop',
    async (pingIntervalMs) => {
      const setIntervalSpy = vi.spyOn(global, 'setInterval');
      const transport = new BullMQTransport({ connection, pingIntervalMs });
      transport.onControl(() => {});
      const [, intervalMs] = setIntervalSpy.mock.calls[0] ?? [];
      expect(intervalMs).toBe(30_000);
      await transport.close();
    },
  );
});

describe('BullMQTransport — heartbeat handler rejections', () => {
  it('a rejecting heartbeat handler is reported, never an unhandled rejection', async () => {
    const { Redis } = await import('ioredis');
    const transport = new BullMQTransport({ connection, pingIntervalMs: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      transport.onHeartbeat(async () => {
        throw new Error('store down');
      });
      const results = vi.mocked(Redis).mock.results;
      const sub = results[results.length - 1]?.value as { on: ReturnType<typeof vi.fn> };
      const onMessage = sub.on.mock.calls.find(([event]) => event === 'message')?.[1] as (
        channel: string,
        payload: string,
      ) => void;
      onMessage('hb', JSON.stringify({ runId: 'r', seq: 0 }));
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      warn.mockRestore();
      await transport.close();
    }
  });
});

describe('BullMQTransport — stepStartGraceMs', () => {
  const grace = (stepStartGraceMs: number | undefined) =>
    (
      new BullMQTransport({ connection, stepStartGraceMs }) as unknown as {
        stepStartGraceMs: number;
      }
    ).stepStartGraceMs;

  it('keeps a value a timer can wait for, and falls back to the default for NaN', () => {
    expect(grace(undefined)).toBe(1_000);
    expect(grace(250)).toBe(250);
    expect(grace(0)).toBe(0);
    expect(grace(-5)).toBe(0);
    expect(grace(Number.NaN)).toBe(1_000);
    // Past the largest timer delay Node fires the timer after 1ms: clamped instead.
    expect(grace(Number.POSITIVE_INFINITY)).toBe(2 ** 31 - 1);
    expect(grace(2 ** 40)).toBe(2 ** 31 - 1);
  });
});
