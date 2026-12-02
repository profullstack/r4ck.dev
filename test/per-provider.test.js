import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

/**
 * per_provider against a real Postgres (DATABASE_URL): one provider with many
 * cheap rows must not fill every page of a price sort once the cap is on, and
 * offset/limit must page through the capped list.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  test.skip('needs DATABASE_URL', () => {});
} else {
  const { migrate } = await import('@r4ck/db/migrate');
  const { sql } = await import('@r4ck/db');
  const { syncOnce } = await import('@r4ck/sync');
  const { app } = await import('../apps/web/src/app.js');

  const plan = (id, provider, name, hourly) => ({
    id,
    kind: 'plan',
    source: 'vultr-plans',
    adapter: 'vultr-plans',
    title: `${provider} ${name}`,
    summary: 'g',
    url: `https://${provider}.example/${name}`,
    tags: ['plan'],
    updated_at: '2026-09-02T00:00:00Z',
    data: {
      provider,
      providerName: provider,
      offer: {
        id: name,
        name,
        url: `https://${provider}.example/${name}`,
        kind: 'gpu',
        compute: { vcpu: 8, ram_mb: 32768, gpu: { model: 'PPTEST9000', count: 1, vram_mb: 24576 } },
        storage: [],
        network: {},
        price: { amount: hourly, currency: 'USD', interval: 'hour' },
        location: { countries: ['US'] },
      },
    },
  });
  // floodhost has six rows, every one cheaper than anything slowhost sells.
  const SEED = [
    ...[1, 2, 3, 4, 5, 6].map((i) => plan(96000 + i, 'floodhost', `f${i}`, i / 10)),
    ...[1, 2, 3].map((i) => plan(96100 + i, 'slowhost', `s${i}`, 1 + i / 10)),
  ];
  const req = (path) =>
    app.request(path, { headers: { accept: 'application/json', 'x-real-ip': '203.0.113.9' } });
  const get = async (path) => (await req(path)).json();
  const Q = 'gpu_model=pptest9000';
  const names = (r) => r.servers.map((s) => `${s.provider.slug}:${s.name}`);

  beforeAll(async () => {
    await migrate({ log: () => {} });
    await sql`delete from servers where provider in ('floodhost', 'slowhost')`;
    await syncOnce({
      log: () => {},
      items: (async function* () {
        yield SEED;
      })(),
    });
  });
  afterAll(async () => {
    await sql`delete from servers where provider in ('floodhost', 'slowhost')`;
    await sql`delete from providers where slug in ('floodhost', 'slowhost')`;
  });

  describe('per_provider', () => {
    test('search keeps every row by default', async () => {
      const r = await get(`/api/v1/search?${Q}&sort=price&limit=10`);
      expect(r.total).toBe(9);
      expect(r.per_provider).toBeNull();
      expect(
        names(r)
          .slice(0, 6)
          .every((n) => n.startsWith('floodhost')),
      ).toBe(true);
    });

    test('the cap keeps N per provider, in price order, with an honest total', async () => {
      const r = await get(`/api/v1/search?${Q}&sort=price&limit=10&per_provider=2`);
      expect(r.total).toBe(4);
      expect(r.matched).toBe(9);
      expect(r.per_provider).toBe(2);
      expect(r.note).toContain('At most 2 rows per provider');
      expect(names(r)).toEqual(['floodhost:f1', 'floodhost:f2', 'slowhost:s1', 'slowhost:s2']);
      expect(r.agent.url).toContain('per_provider=2');
    });

    test('limit and offset page through the capped list', async () => {
      const p1 = await get(`/api/v1/search?${Q}&sort=price&limit=3&per_provider=2`);
      expect(names(p1)).toEqual(['floodhost:f1', 'floodhost:f2', 'slowhost:s1']);
      expect(p1.next).toContain('offset=3');
      expect(p1.next).toContain('per_provider=2');
      const p2 = await get(`/api/v1/search?${Q}&sort=price&limit=3&offset=3&per_provider=2`);
      expect(names(p2)).toEqual(['slowhost:s2']);
      expect(p2.total).toBe(4);
      expect(p2.next).toBeNull();
      const past = await get(`/api/v1/search?${Q}&sort=price&limit=3&offset=30&per_provider=2`);
      expect(past.servers).toEqual([]);
      expect(past.total).toBe(4);
      expect(past.matched).toBe(9);
    });

    test('cheapest caps at 2 per provider unless a provider is named or per_provider=0', async () => {
      const r = await get(`/api/v1/cheapest?${Q}`);
      expect(r.per_provider).toBe(2);
      expect(r.total).toBe(4);
      expect(new Set(r.servers.map((s) => s.provider.slug))).toEqual(
        new Set(['floodhost', 'slowhost']),
      );
      expect(r.agent.url).toContain('per_provider=2');

      const named = await get(`/api/v1/cheapest?${Q}&provider=floodhost`);
      expect(named.per_provider).toBeNull();
      expect(named.total).toBe(6);

      const all = await get(`/api/v1/cheapest?${Q}&per_provider=0`);
      expect(all.per_provider).toBeNull();
      expect(all.total).toBe(9);

      const one = await get(`/api/v1/cheapest?${Q}&per_provider=1&limit=1&offset=1`);
      expect(names(one)).toEqual(['slowhost:s1']);
      expect(one.total).toBe(2);
    });

    test('the cap follows the sort, not just price', async () => {
      const r = await get(`/api/v1/search?${Q}&sort=price&order=desc&limit=10&per_provider=1`);
      expect(names(r)).toEqual(['slowhost:s3', 'floodhost:f6']);
    });
  });
}
