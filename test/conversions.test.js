import { expect, test } from 'bun:test';

// The gate reads its settings when it is first imported, so this needs a fresh process.
test.skipIf(!process.env.DATABASE_URL)(
  'the crawl gateway sells a day once and reports it (test/scenarios/conversions.js)',
  async () => {
    const run = Bun.spawn(['bun', 'test', './test/scenarios/conversions.js'], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env },
    });
    const text = (await new Response(run.stdout).text()) + (await new Response(run.stderr).text());
    expect(await run.exited, text).toBe(0);
    expect(text).toContain('4 pass');
  },
  120_000,
);
