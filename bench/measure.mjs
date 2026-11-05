import { performance } from "node:perf_hooks";

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = p => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return {
    iterations: samples.length,
    meanMs: mean,
    p50Ms: at(50),
    p95Ms: at(95),
    minMs: sorted[0],
    opsPerSec: 1000 / mean,
  };
}

export function format(name, s) {
  return `${name}: mean ${s.meanMs.toFixed(3)} ms, p50 ${s.p50Ms.toFixed(3)} ms, p95 ${s.p95Ms.toFixed(3)} ms, ${s.opsPerSec.toFixed(1)} ops/s (${s.iterations} runs)`;
}

export async function measure(fn, { iterations = 30, warmup = 3 } = {}) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  return summarize(samples);
}

export function stubFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => new Response(handler(String(input)), { status: 200 });
  return () => {
    globalThis.fetch = original;
  };
}
