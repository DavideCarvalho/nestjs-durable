// Shared bench measurements: latency percentiles, and CPU / event-loop delay / heap of this process.
import { monitorEventLoopDelay } from 'node:perf_hooks';

/** `{ p50, p99 }` of `values` (ms), rounded to 0.1. */
export function percentiles(values) {
  if (values.length === 0) return { p50: 0, p99: 0 };
  const v = [...values].sort((a, b) => a - b);
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
  const r = (x) => Number(x.toFixed(1));
  return { p50: r(at(0.5)), p99: r(at(0.99)) };
}

/** Start measuring this process; `stop()` resolves CPU ms, loop-delay p99 ms and peak heap MB. */
export function processMeter() {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const c0 = process.cpuUsage();
  let heapPeak = process.memoryUsage().heapUsed;
  const sampler = setInterval(() => {
    heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
  }, 50);
  sampler.unref();
  return {
    stop() {
      loop.disable();
      clearInterval(sampler);
      const u = process.cpuUsage(c0);
      return {
        cpuMs: (u.user + u.system) / 1000,
        loopP99Ms: Number((loop.percentile(99) / 1e6).toFixed(1)),
        heapPeakMb: Number(
          (Math.max(heapPeak, process.memoryUsage().heapUsed) / 2 ** 20).toFixed(1),
        ),
      };
    },
  };
}
