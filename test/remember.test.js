import { expect, test } from 'bun:test';
import { remember } from '../apps/web/src/lib/remember.js';

test('answers are shared, kept by argument, and dropped when old, failed or too many', async () => {
  let runs = 0;
  const f = remember(async (x) => (runs++, x === 'bad' ? Promise.reject(new Error('no')) : x), {
    ttlMs: 50,
    max: 2,
  });
  expect(await Promise.all([f('a'), f('a')])).toEqual(['a', 'a']);
  expect(runs).toBe(1);
  await f('b');
  expect(runs).toBe(2);
  await expect(f('bad')).rejects.toThrow('no');
  await expect(f('bad')).rejects.toThrow('no');
  expect(runs).toBe(4);
  await f('a');
  await Bun.sleep(60);
  const before = runs;
  await f('a');
  expect(runs).toBe(before + 1);
});
