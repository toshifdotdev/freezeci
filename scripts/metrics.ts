export function distribution(values: number[], threshold: number, strict = false) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  if (sorted.some((v) => !Number.isFinite(v))) throw new Error('Expected finite observations');
  const n = sorted.length;
  const median = (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2;
  return {
    n,
    median,
    p95: sorted[Math.ceil(n * 0.95) - 1]!,
    worst: sorted.at(-1)!,
    misses: sorted.filter((v) => (strict ? v >= threshold : v > threshold)).length,
  };
}
