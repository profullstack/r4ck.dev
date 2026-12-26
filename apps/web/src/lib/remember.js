/**
 * Keep an async function's answers for a while, by its arguments. Callers that
 * ask at the same moment share one run, a failed run is never kept, and the
 * oldest answers go first when there are too many.
 */
export function remember(
  fn,
  { ttlMs = process.env.NODE_ENV === 'test' ? 0 : 60_000, max = 300 } = {},
) {
  const kept = new Map();
  return (...args) => {
    const key = JSON.stringify(args);
    const hit = kept.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = Promise.resolve(fn(...args));
    kept.delete(key);
    kept.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (kept.get(key)?.value === value) kept.delete(key);
    });
    if (kept.size > max) kept.delete(kept.keys().next().value);
    return value;
  };
}
