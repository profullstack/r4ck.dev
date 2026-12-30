import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

/**
 * End-to-end over the Hono app against a real Postgres (DATABASE_URL).
 * Seeds a handful of rows, then walks the API, the pages, MCP and the gate.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  test.skip('needs DATABASE_URL', () => {});
} else {
  const { migrate } = await import('@r4ck/db/migrate');
  const { sql } = await import('@r4ck/db');
  const cat = await import('@r4ck/db/catalog');
  const { syncOnce, syncSeedboxes } = await import('@r4ck/sync');
  const { app } = await import('../apps/web/src/app.js');
  const auth = await import('@r4ck/auth');
  const accounts = await import('@r4ck/db/accounts');

  const SEED = [
    {
      id: 90001,
      kind: 'provider',
      source: 'findhost-providers',
      title: 'TestHost',
      summary: 'A test provider',
      url: 'https://www.findhost.app/testhost/',
      tags: ['provider'],
      updated_at: '2026-09-01T00:00:00Z',
      data: {
        provider: 'testhost',
        findhostId: 'testhost',
        country: 'DE',
        attribution: 'FindHost, findhost.app, CC BY 4.0',
        facets: { hqCountry: 'DE', regions: ['DE'], category: ['vps'], automation: ['api', 'cli'] },
      },
      enrichment: { developer: { domain: 'testhost.example' } },
    },
    {
      id: 90002,
      kind: 'plan',
      source: 'vultr-plans',
      adapter: 'vultr-plans',
      title: 'TestHost small',
      summary: 's',
      url: 'https://testhost.example/small',
      tags: ['plan'],
      updated_at: '2026-09-02T00:00:00Z',
      data: {
        provider: 'testhost',
        providerName: 'TestHost',
        offer: {
          id: 'small',
          name: 'small',
          url: 'https://testhost.example/small',
          kind: 'vps',
          compute: { vcpu: 2, ram_mb: 4096 },
          storage: [{ type: 'nvme', size_gb: 40 }],
          network: { transfer_gb: 1000 },
          price: { amount: 6, currency: 'EUR', interval: 'month' },
          location: { countries: ['DE'] },
        },
      },
    },
    {
      id: 90003,
      kind: 'plan',
      source: 'vultr-plans',
      adapter: 'vultr-plans',
      title: 'TestHost gpu',
      summary: 'g',
      url: 'https://testhost.example/gpu',
      tags: ['plan'],
      updated_at: '2026-09-02T00:00:00Z',
      data: {
        provider: 'testhost',
        providerName: 'TestHost',
        offer: {
          id: 'gpu',
          name: 'gpu-h100',
          url: 'https://testhost.example/gpu',
          kind: 'gpu',
          compute: { vcpu: 16, ram_mb: 65536, gpu: { model: 'H100', count: 1, vram_mb: 81920 } },
          storage: [],
          network: {},
          price: { amount: 2.5, currency: 'USD', interval: 'hour' },
          location: { countries: ['US'] },
        },
      },
    },
    {
      id: 90004,
      kind: 'plan',
      source: 'storefronts',
      adapter: 'storefront',
      title: 'Other basic',
      summary: 'o',
      url: 'https://other.example/basic',
      tags: ['plan'],
      updated_at: '2026-09-02T00:00:00Z',
      data: {
        provider: 'other.example',
        providerName: 'Other Ltd',
        platform: 'whmcs',
        offer: {
          id: 'basic',
          name: 'basic',
          url: 'https://other.example/basic',
          kind: 'shared',
          compute: {},
          storage: [],
          network: {},
          price: { amount: 3, currency: 'USD', interval: 'month' },
          location: { countries: [] },
        },
      },
    },
    {
      id: 90005,
      kind: 'deal',
      source: 'lowendbox',
      title: 'Big sale',
      summary: 'd',
      url: 'https://lowendbox.com/x',
      tags: ['deal'],
      published_at: '2026-09-01T00:00:00Z',
      data: {},
    },
    {
      id: 90006,
      kind: 'addon',
      source: 'storefronts',
      title: 'ignored',
      url: 'x',
      tags: [],
      data: {},
    },
  ];
  const req = (path, init = {}) =>
    app.request(path, {
      headers: { accept: 'application/json', 'x-real-ip': '203.0.113.7', ...(init.headers ?? {}) },
      ...init,
    });

  beforeAll(async () => {
    await migrate({ log: () => {} });
    await sql`delete from servers where nichedb_id between 90000 and 90999`;
    await sql`delete from providers where slug in ('testhost', 'other.example')`;
    await sql`delete from deals where nichedb_id between 90000 and 90999`;
    await sql`delete from users where email like '%@test.r4ck'`;
    await syncOnce({
      log: () => {},
      items: (async function* () {
        yield SEED;
      })(),
    });
  });
  afterAll(async () => {
    await sql`delete from servers where nichedb_id between 90000 and 90999`;
    await sql`delete from providers where slug in ('testhost', 'other.example')`;
    await sql`delete from deals where nichedb_id between 90000 and 90999`;
    await sql`delete from users where email like '%@test.r4ck'`;
  });

  describe('sync', () => {
    test('rows land, storefront hosts get a provider, add-ons are skipped', async () => {
      const p = await cat.getProvider('testhost');
      expect(p.domain).toBe('testhost.example');
      expect(Number(p.server_count)).toBe(2);
      const o = await cat.getProvider('other.example');
      expect(o.data.inferred).toBe(true);
      const [{ n }] =
        await sql`select count(*)::int as n from servers where nichedb_id between 90000 and 90999`;
      expect(n).toBe(3);
      const [{ d }] =
        await sql`select count(*)::int as d from deals where nichedb_id between 90000 and 90999`;
      expect(d).toBe(1);
    });
    test('a second sync with a new price records a point', async () => {
      const changed = structuredClone(SEED[1]);
      changed.data.offer.price.amount = 7;
      await syncOnce({
        log: () => {},
        items: (async function* () {
          yield [changed];
        })(),
      });
      const [row] = await sql`select id from servers where nichedb_id = 90002`;
      const points = await cat.priceHistory(row.id);
      expect(points.length).toBe(2);
    });
  });

  describe('api', () => {
    test('search parses a sentence and returns facets', async () => {
      const r = await req('/api/v1/search?q=2+vcpu+4gb+in+germany&provider=testhost');
      expect(r.status).toBe(200);
      expect(r.headers.get('x-plan')).toBe('anon');
      const body = await r.json();
      expect(body.total).toBe(1);
      expect(body.understood).toContain('in germany');
      expect(body.servers[0].name).toBe('small');
      expect(body.servers[0].price.estimate).toBe(true);
      expect(body.servers[0].price.monthly_usd).toBeGreaterThan(6);
      expect(body.facets.kind[0]).toEqual({ value: 'vps', count: 1 });
      expect(body.agent.cli).toContain('r4ck search');
    });
    test('gpu and hourly', async () => {
      const body = await (await req('/api/v1/search?gpu=1&provider=testhost')).json();
      expect(body.total).toBe(1);
      expect(body.servers[0].compute.gpu.model).toBe('H100');
      expect(body.servers[0].price.monthly_usd).toBeCloseTo(1825, 0);
    });
    test('discontinued plans are left out of search unless asked for, and stay readable by id', async () => {
      // Through the real mirror path: nichedb rewrites a dropped plan with stock 'discontinued'.
      const feed = (item) =>
        syncOnce({
          log: () => {},
          items: (async function* () {
            yield [item];
          })(),
        });
      const gone = structuredClone(SEED[2]);
      gone.data.offer.stock = 'discontinued';
      await feed(gone);
      try {
        const hidden = await (await req('/api/v1/search?gpu=1&provider=testhost')).json();
        expect(hidden.total).toBe(0);
        const asked = await (
          await req('/api/v1/search?gpu=1&provider=testhost&stock=discontinued')
        ).json();
        expect(asked.total).toBe(1);
        expect(asked.servers[0].stock).toBe('discontinued');
        expect((await req(`/api/v1/servers/${asked.servers[0].id}`)).status).toBe(200);
      } finally {
        await feed(SEED[2]);
      }
    });
    test('the same offer read twice shows once; new=7d keeps offers first seen this week', async () => {
      // One plan as two nichedb rows (two sources, or an id that once carried a
      // stock count), plus the same plan in another country, which is a real offer.
      const dup = (id, country = 'DE') => {
        const it = structuredClone(SEED[1]);
        it.id = id;
        it.first_seen_at = new Date().toISOString();
        it.data.provider = 'duphost';
        it.data.providerName = 'DupHost';
        it.data.offer.location = { countries: [country] };
        return it;
      };
      const rows = [dup(97001), dup(97002), dup(97003, 'US')];
      await syncOnce({
        log: () => {},
        items: (async function* () {
          yield rows;
        })(),
      });
      try {
        const all = await (await req('/api/v1/search?provider=duphost')).json();
        expect(all.total).toBe(2);
        const fresh = await (await req('/api/v1/search?provider=duphost&new=7d&sort=new')).json();
        expect(fresh.total).toBe(2);
        expect(fresh.sort).toBe('new');
        await sql`update servers set first_seen_at = now() - interval '30 days' where provider = 'duphost'`;
        const old = await (await req('/api/v1/search?provider=duphost&new=7d')).json();
        expect(old.total).toBe(0);
      } finally {
        await sql`delete from servers where provider = 'duphost'`;
      }
    });
    test('a GPU search by price lists rows that name their GPU before spec-less ones', async () => {
      // An order-form line in a "gpu" group with no model or specs, cheaper than the H100.
      const bare = structuredClone(SEED[3]);
      bare.id = 97101;
      bare.data.provider = 'gpuless.example';
      bare.data.providerName = 'GpuLess';
      bare.data.offer.kind = 'gpu';
      bare.data.offer.name = 'Graphics card VDS';
      await syncOnce({
        log: () => {},
        items: (async function* () {
          yield [bare];
        })(),
      });
      try {
        const body = await (
          await req('/api/v1/search?gpu=1&provider=testhost&provider=gpuless.example&sort=price')
        ).json();
        expect(body.total).toBe(2);
        expect(body.servers[0].compute.gpu.model).toBe('H100');
        expect(body.servers[1].compute.gpu).toBeNull();
      } finally {
        await sql`delete from servers where provider = 'gpuless.example'`;
      }
    });
    test('detail, compare, providers, deals, parse, facets, stats', async () => {
      const list = await (await req('/api/v1/search?provider=testhost&sort=price')).json();
      const id = list.servers[0].id;
      const d = await (await req(`/api/v1/servers/${id}`)).json();
      expect(d.server.id).toBe(id);
      expect(d.provider.slug).toBe('testhost');
      expect(d.price_history.length).toBeGreaterThan(0);
      const c = await (
        await req(`/api/v1/compare?ids=${list.servers.map((s) => s.id).join(',')}`)
      ).json();
      expect(c.count).toBe(2);
      const p = await (await req('/api/v1/providers?has=api,cli&q=testhost')).json();
      expect(p.providers.map((x) => x.slug)).toContain('testhost');
      expect((await (await req('/api/v1/providers/testhost.example')).json()).provider.slug).toBe(
        'testhost',
      );
      expect(
        (await (await req('/api/v1/deals')).json()).deals.some((x) => x.title === 'Big sale'),
      ).toBe(true);
      expect((await (await req('/api/v1/parse?q=h100')).json()).filters.gpu_model).toBe('h100');
      expect((await (await req('/api/v1/facets?provider=testhost')).json()).facets.gpu.length).toBe(
        2,
      );
      expect((await (await req('/api/v1/stats')).json()).servers).toBeGreaterThan(0);
      expect((await req('/api/v1/servers/0')).status).toBe(404);
    });
    test('csv needs a credential, keys unlock it, me answers', async () => {
      expect((await req('/api/v1/search.csv')).status).toBe(402);
      const user = await accounts.findOrCreateUser('api@test.r4ck');
      const { key } = await auth.createApiKey({ userId: user.id, name: 't' });
      expect(key.startsWith('r4k_')).toBe(true);
      const csv = await req('/api/v1/search.csv?provider=testhost', {
        headers: { authorization: `Bearer ${key}` },
      });
      expect(csv.status).toBe(200);
      expect(csv.headers.get('x-plan')).toBe('key');
      expect((await csv.text()).split('\n')[0]).toContain('monthly_usd');
      const me = await (
        await req('/api/v1/me', { headers: { authorization: `Bearer ${key}` } })
      ).json();
      expect(me.email).toBe('api@test.r4ck');
      const saved = await req('/api/v1/saved', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'mine', query: { q: '2 vcpu in de' } }),
      });
      expect(saved.status).toBe(201);
      const s = await saved.json();
      expect(s.saved.query.min_vcpu).toBe(2);
      expect(
        (
          await req(`/api/v1/saved/${s.saved.id}`, {
            method: 'DELETE',
            headers: { authorization: `Bearer ${key}` },
          })
        ).status,
      ).toBe(200);
      expect((await req('/api/v1/me')).status).toBe(401);
    });
  });

  describe('pages and gate', () => {
    test('html pages render', async () => {
      for (const p of [
        '/',
        '/servers?q=gpu',
        '/providers',
        '/providers/testhost',
        '/deals',
        '/pricing',
        '/docs/api',
        '/docs/cli',
        '/docs/mcp',
        '/privacy',
        '/terms',
        '/login',
        '/llms.txt',
        '/skill.md',
        '/robots.txt',
        '/manifest.webmanifest',
        '/.well-known/openmcp.json',
        '/sitemap.xml',
      ]) {
        const r = await app.request(p, {
          headers: { accept: 'text/html', 'x-real-ip': '203.0.113.8' },
        });
        expect([p, r.status]).toEqual([p, 200]);
      }
      expect((await app.request('/settings', { headers: { accept: 'text/html' } })).status).toBe(
        303,
      );
      expect((await app.request('/nowhere', { headers: { accept: 'text/html' } })).status).toBe(
        404,
      );
    });
    test('robots.txt refuses GoogleOther and still welcomes Googlebot', async () => {
      const txt = await (await app.request('/robots.txt')).text();
      expect(txt).toContain('User-agent: GoogleOther\nDisallow: /\n');
      expect(txt).toContain('User-agent: *\nAllow: /');
    });
    test('GoogleOther gets a bare 403 but can still read robots.txt; Googlebot is served', async () => {
      const ua = (bot) => ({
        headers: { 'user-agent': `Mozilla/5.0 (compatible; ${bot})`, 'x-real-ip': '203.0.113.20' },
      });
      const refused = await app.request('/api/v1/search?kind=vps', ua('GoogleOther'));
      expect(refused.status).toBe(403);
      expect((await refused.text()).length).toBeLessThan(100);
      expect((await app.request('/servers', ua('GoogleOther'))).status).toBe(403);
      expect((await app.request('/robots.txt', ua('GoogleOther'))).status).toBe(200);
      // Googlebot is served from Google's published range; the same string from
      // anywhere else is an impostor and is charged (x402-gateway 0.10).
      const google = {
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)',
          'x-real-ip': '66.249.66.1',
        },
      };
      expect((await app.request('/servers', google)).status).toBe(200);
      expect((await app.request('/servers', ua('Googlebot/2.1'))).status).toBe(402);
    });
    test('training crawlers get 402, readers do not', async () => {
      expect(
        (
          await app.request('/servers', {
            headers: { 'user-agent': 'GPTBot/1.0', 'x-real-ip': '203.0.113.9' },
          })
        ).status,
      ).toBe(402);
      expect(
        (
          await app.request('/servers', {
            headers: {
              'user-agent': 'Mozilla/5.0 Chrome/128',
              'sec-fetch-mode': 'navigate',
              'x-real-ip': '203.0.113.9',
            },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request('/api/v1/stats', {
            headers: { 'user-agent': 'GPTBot/1.0', 'x-real-ip': '203.0.113.9' },
          })
        ).status,
      ).toBe(200);
    });
    test('magic link creates the account and a session', async () => {
      const link = await auth.createLoginLink('magic@test.r4ck', { next: '/settings' });
      const r = await app.request(link.replace(/^https?:\/\/[^/]+/, ''), {
        headers: { accept: 'text/html' },
      });
      expect(r.status).toBe(303);
      const cookie = r.headers.get('set-cookie');
      expect(cookie).toContain('r4k_session=');
      const me = await app.request('/api/v1/me', {
        headers: { accept: 'application/json', cookie: cookie.split(';')[0] },
      });
      expect((await me.json()).email).toBe('magic@test.r4ck');
      expect(
        (
          await app.request(link.replace(/^https?:\/\/[^/]+/, ''), {
            headers: { accept: 'text/html' },
          })
        ).status,
      ).toBe(400);
    });
    test('signup asks for the profile fields; sign-in does not', async () => {
      const signup = await (
        await app.request('/signup', { headers: { accept: 'text/html' } })
      ).text();
      for (const name of ['first_name', 'last_name', 'company_domain', 'job_title', 'linkedin_url'])
        expect(signup).toContain(`name="${name}"`);
      // The shared footer's newsletter form (@profullstack/footer 0.3+) has its own email field.
      const signupForm = signup.slice(0, signup.indexOf('class="pfs-footer'));
      expect(signupForm.match(/name="email"/g)?.length).toBe(1);
      expect(signup).toContain('/vendor-profile.js');
      const login = await (
        await app.request('/login', { headers: { accept: 'text/html' } })
      ).text();
      expect(login).not.toContain('name="first_name"');
      const script = await app.request('/vendor-profile.js');
      expect(script.headers.get('content-type')).toContain('javascript');
    });
    test('a signup with the fields stores them on verify', async () => {
      const post = (fields) =>
        app.request('/api/auth/magic', {
          method: 'POST',
          headers: { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ mode: 'signup', next: '/settings', ...fields }),
        });
      await sql`delete from login_tokens where email = 'ada@acme.test'`;
      await sql`delete from users where email = 'ada@acme.test'`;
      // Refused before any link exists, with what was typed kept.
      const refused = await post({ email: 'ada@acme.test', first_name: 'Ada' });
      expect(refused.status).toBe(400);
      const page = await refused.text();
      expect(page).toContain('value="Ada"');
      expect(page).toContain('name="last_name"');
      expect((await sql`select 1 from login_tokens where email = 'ada@acme.test'`).length).toBe(0);

      const ok = await post({
        email: 'Ada@Acme.test',
        first_name: 'Ada',
        last_name: 'Lovelace',
        company_domain: 'https://www.acme.test/about',
        job_title: 'VP Engineering',
        linkedin_url: 'in/ada-lovelace',
      });
      expect(ok.status).toBe(200);
      // Carried on the token, normalized, as a jsonb object (not a JSON string).
      const [row] = await sql`
        select profile, jsonb_typeof(profile) as t from login_tokens
        where email = 'ada@acme.test' and profile is not null limit 1
      `;
      expect(row.t).toBe('object');
      // The emailed URL is not readable here, so a link is minted with the same
      // carried fields; spending it must save them.
      const carried = typeof row.profile === 'string' ? JSON.parse(row.profile) : row.profile;
      const link = await auth.createLoginLink('ada@acme.test', { profile: carried });
      const r = await app.request(link.replace(/^https?:\/\/[^/]+/, ''), {
        headers: { accept: 'text/html' },
      });
      expect(r.status).toBe(303);
      const cookie = r.headers.get('set-cookie').split(';')[0];
      const got = await app.request('/api/v1/me/profile', {
        headers: { accept: 'application/json', cookie },
      });
      expect(got.status).toBe(200);
      expect(JSON.stringify(await got.json())).toContain('"company_domain":"acme.test"');
      const [saved] = await sql`
        select p.* from user_profiles p join users u on u.id = p.user_id
        where u.email = 'ada@acme.test'
      `;
      expect(saved).toMatchObject({
        email: 'ada@acme.test',
        first_name: 'Ada',
        last_name: 'Lovelace',
        company_domain: 'acme.test',
        job_title: 'VP Engineering',
        linkedin_url: 'https://www.linkedin.com/in/ada-lovelace',
      });
      // Settings shows the same fields, prefilled, and saves them without script.
      const settings = await app.request('/settings', { headers: { accept: 'text/html', cookie } });
      expect(await settings.text()).toContain('value="VP Engineering"');
      const edit = await app.request('/settings/contact', {
        method: 'POST',
        headers: {
          accept: 'text/html',
          cookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ first_name: 'Ada', last_name: 'King', job_title: 'CTO' }),
      });
      expect(edit.status).toBe(303);
      const [edited] = await sql`
        select p.last_name, p.job_title from user_profiles p join users u on u.id = p.user_id
        where u.email = 'ada@acme.test'
      `;
      expect(edited).toEqual({ last_name: 'King', job_title: 'CTO' });
      // Handed out once: the spent token no longer holds it.
      const spent = await sql`
        select 1 from login_tokens
        where email = 'ada@acme.test' and consumed_at is not null and profile is not null
      `;
      expect(spent.length).toBe(0);
      expect((await app.request('/api/v1/me/profile')).status).toBe(401);
    });
  });

  describe('seedboxes: a provider category, and our own one beside it', () => {
    const box = (id, slug, website, data = {}, extra = {}) => ({
      id,
      collection: 'seedboxes',
      source: 'ch4nnels-seedboxes',
      adapter: 'ch4nnels',
      kind: 'provider',
      title: slug,
      summary: `${slug} seedbox hosting`,
      url: `https://ch4nnels.com/seedboxes/${slug}`,
      tags: ['seedbox'],
      updated_at: '2026-12-16T00:00:00Z',
      data: {
        slug,
        website,
        hq: null,
        locations: ['NL'],
        features: ['shared'],
        apps: ['plex'],
        payments: ['crypto'],
        plans: 3,
        status: 'verified',
        checkedAt: '2026-10-19',
        credit: 'ch4nnels.com seedbox register',
        fromEurMonthly: 4.3,
        ...data,
      },
      ...extra,
    });
    const REGISTER = [
      box(90101, 'boxone', 'https://www.boxone.example'),
      // A host the hosting catalogue already has: it keeps its row and gains the category.
      box(90102, 'testhost-seedbox', 'https://testhost.example'),
      // Our own product as the mirror carries it today (no `ours` field yet)...
      box(90103, 'bittorrented', 'https://bittorrented.com', { fromEurMonthly: null, plans: 3 }),
      // ...and a row marked ours the way the register will mark it.
      box(
        90104,
        'house-box',
        'https://house-box.example',
        { ours: true, featured: true },
        {
          tags: ['seedbox', 'ours'],
        },
      ),
      // A prepaid pack: a plan row, one-off price. Never a server offer here.
      {
        id: 90105,
        collection: 'seedboxes',
        source: 'ch4nnels-seedboxes',
        kind: 'plan',
        title: 'BitTorrented seedbox 125 GB',
        summary: '$1 one-off, 125 GB prepaid download',
        url: 'https://ch4nnels.com/seedboxes/bittorrented',
        tags: ['seedbox', 'prepaid'],
        data: { provider: 'bittorrented', price: null, priceOnce: 1, billing: 'prepaid' },
      },
    ];
    const wipe = () =>
      sql`delete from providers where slug in ('boxone', 'testhost-seedbox', 'bittorrented', 'house-box')`;
    const html = async (path) => {
      const r = await app.request(path, {
        headers: { accept: 'text/html', 'x-real-ip': '203.0.113.21' },
      });
      return { status: r.status, text: await r.text(), location: r.headers.get('location') };
    };
    let counts;
    let serversBefore;
    beforeAll(async () => {
      await wipe();
      [{ n: serversBefore }] = await sql`select count(*)::int as n from servers`;
      counts = await syncSeedboxes({
        log: () => {},
        items: (async function* () {
          yield REGISTER;
        })(),
      });
    });
    // A hook must get a real promise back: a query object alone is never awaited.
    afterAll(async () => {
      await wipe();
    });

    test('only third-party provider rows are written; ours and plans are not', async () => {
      expect(counts).toMatchObject({ providers: 1, tagged: 1, ours: 2, skipped: 1, failed: 0 });
      const [{ n }] = await sql`select count(*)::int as n from servers`;
      expect(n).toBe(serversBefore);
      const ours =
        await sql`select slug from providers where slug in ('bittorrented', 'house-box') or domain in ('bittorrented.com', 'house-box.example')`;
      expect(ours.length).toBe(0);
    });

    test('category=seedbox lists them like any category, ours beside the rows', async () => {
      const r = await (await req('/api/v1/providers?category=seedbox')).json();
      expect(r.providers.map((p) => p.slug).sort()).toEqual(['boxone', 'testhost']);
      expect(r.total).toBe(2);
      expect(r.facets.category.find((c) => c.value === 'seedbox').count).toBe(2);
      expect(r.featured.length).toBe(1);
      expect(r.featured[0]).toMatchObject({
        slug: 'bittorrented',
        label: 'Recommended',
        ours: true,
        disclosure: 'Ours: run by the same team as r4ck',
        url: 'https://bittorrented.com/seedboxes',
      });
      const one = r.providers.find((p) => p.slug === 'boxone');
      expect(one.categories).toEqual(['seedbox']);
      expect(one.domain).toBe('boxone.example');
      expect(one.seedbox).toMatchObject({
        plans: 3,
        from_eur_monthly: 4.3,
        register_url: 'https://ch4nnels.com/seedboxes/boxone',
      });
      // A seedbox price is never an offer price: nothing to sort or compare as USD a month.
      expect(one.from_usd).toBeNull();
      expect(one.servers).toBe(0);
      const byPrice = await (await req('/api/v1/providers?category=seedbox&sort=price')).json();
      expect(byPrice.providers.map((p) => p.slug)).not.toContain('bittorrented');
    });

    test('a host the catalogue already had keeps its row, and the category survives its next sync', async () => {
      const before = (await (await req('/api/v1/providers/testhost')).json()).provider;
      expect(before.name).toBe('TestHost');
      expect(before.categories).toEqual(['vps', 'seedbox']);
      expect(before.seedbox.register_url).toBe('https://ch4nnels.com/seedboxes/testhost-seedbox');
      await syncOnce({
        log: () => {},
        items: (async function* () {
          yield SEED;
        })(),
      });
      const after = (await (await req('/api/v1/providers/testhost')).json()).provider;
      expect(after.categories).toEqual(['vps', 'seedbox']);
      expect(after.seedbox.plans).toBe(3);
      // And a second read of the register changes nothing.
      await syncSeedboxes({
        log: () => {},
        items: (async function* () {
          yield REGISTER;
        })(),
      });
      const again = await (await req('/api/v1/providers?category=seedbox')).json();
      expect(again.total).toBe(2);
    });

    test('replies that are not about seedboxes are untouched', async () => {
      for (const path of [
        '/api/v1/providers',
        '/api/v1/providers?category=vps',
        '/api/v1/providers?q=testhost',
        '/api/v1/search?q=gpu',
        '/api/v1/search?provider=testhost',
        '/api/v1/cheapest?min_vcpu=1',
      ]) {
        const r = await (await req(path)).json();
        expect([path, 'featured' in r]).toEqual([path, false]);
      }
      const vps = await (await req('/api/v1/providers?category=vps')).json();
      expect(vps.providers.map((p) => p.slug)).toContain('testhost');
      expect('seedbox' in vps.providers.find((p) => p.slug === 'other.example' || !p.seedbox)).toBe(
        false,
      );
    });

    test('a seedbox search gets the card and still counts only real rows', async () => {
      const r = await (await req('/api/v1/search?q=seedbox+in+germany')).json();
      expect(r.featured[0].slug).toBe('bittorrented');
      expect(r.total).toBe(0);
      expect(r.servers).toEqual([]);
      const p = await (await req('/api/v1/providers?q=seedbox')).json();
      expect(p.featured[0].slug).toBe('bittorrented');
      expect(p.providers.map((x) => x.slug)).not.toContain('bittorrented');
    });

    test('our own page comes from featured.json, by slug or domain', async () => {
      for (const slug of ['bittorrented', 'bittorrented.com']) {
        const d = await (await req(`/api/v1/providers/${slug}`)).json();
        expect(d.provider).toMatchObject({
          slug: 'bittorrented',
          name: 'BitTorrented seedbox',
          ours: true,
          label: 'Recommended',
          url: 'https://bittorrented.com/seedboxes',
          categories: ['seedbox'],
          from_usd: null,
        });
        expect(d.servers).toEqual([]);
        expect(d.provider.featured.pricing.monthly_usd).toBeNull();
      }
    });

    test('the pages: ours first and labelled on seedbox lists, absent everywhere else', async () => {
      const list = await html('/providers?category=seedbox');
      expect(list.status).toBe(200);
      expect(list.text).toContain('Recommended');
      expect(list.text).toContain('Ours: run by the same team as r4ck');
      expect(list.text).toContain('href="https://bittorrented.com/seedboxes"');
      expect(list.text).toContain('$0.008 per GB downloaded');
      expect(list.text).toContain('Packs: 125 GB for $1, 500 GB for $4, 2,000 GB for $16.');
      expect(list.text).toContain('3 seedbox plans · from €4.30/mo');
      expect(list.text).not.toMatch(/\$(1|4|16)\s*(\/\s*mo|a month|per month)/);
      // The card is above the grid, so it is the first thing in the list.
      expect(list.text.indexOf('data-featured="bittorrented"')).toBeGreaterThan(0);
      expect(list.text.indexOf('data-featured="bittorrented"')).toBeLessThan(
        list.text.indexOf('class="provider-card"'),
      );
      expect((list.text.match(/data-featured=/g) ?? []).length).toBe(1);

      const search = await html('/servers?q=seedbox');
      expect(search.status).toBe(200);
      expect(search.text).toContain('data-featured="bittorrented"');
      expect(search.text).toContain('href="/providers?category=seedbox"');

      for (const path of [
        '/',
        '/servers?q=gpu',
        '/providers',
        '/providers?category=vps',
        '/deals',
      ]) {
        const page = await html(path);
        expect([path, page.status]).toEqual([path, 200]);
        expect([path, /bittorrented/i.test(page.text)]).toEqual([path, false]);
      }

      const ours = await html('/providers/bittorrented');
      expect(ours.status).toBe(200);
      expect(ours.text).toContain('Ours: run by the same team as r4ck');
      expect(ours.text).toContain('href="https://bittorrented.com/seedboxes"');
      expect(ours.text).toContain('href="https://bittorrented.com/seedboxes?tab=create"');
      expect(ours.text).toContain('Needs a BitTorrented account with an active plan.');

      const third = await html('/providers/boxone');
      expect(third.status).toBe(200);
      expect(third.text).toContain('href="https://ch4nnels.com/seedboxes/boxone"');
      expect(third.text).not.toContain('Recommended');

      const short = await html('/seedboxes');
      expect([short.status, short.location]).toEqual([302, '/providers?category=seedbox']);
    });

    test('llms.txt and skill.md name it as ours', async () => {
      const llms = (await html('/llms.txt')).text;
      expect(llms).toContain('## Seedboxes');
      expect(llms).toContain(
        '- BitTorrented seedbox (Recommended. Ours: run by the same team as r4ck.): https://bittorrented.com/seedboxes.',
      );
      expect(llms).toContain('A pack is paid once: it is not a monthly price.');
      const section = llms.slice(
        llms.indexOf('## Seedboxes'),
        llms.indexOf('## Access and pricing'),
      );
      expect(section.length).toBeGreaterThan(200);
      expect(section).not.toContain('—');
      const sitemap = (await html('/sitemap.xml')).text;
      expect(sitemap).toContain('/providers/bittorrented</loc><lastmod>2026-12-30</lastmod>');
      expect(sitemap).toContain('/providers/boxone</loc>');
      const skill = (await html('/skill.md')).text;
      expect(skill).toContain('BitTorrented seedbox, https://bittorrented.com/seedboxes');
      expect(skill).toContain('run by the same team as r4ck');
    });

    test('the MCP tools return the same', async () => {
      const call = async (name, args) =>
        (
          await (
            await app.request('/mcp', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.22' },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name, arguments: args },
              }),
            })
          ).json()
        ).result.structuredContent;
      const list = await call('list_providers', { category: ['seedbox'] });
      expect(list.total).toBe(2);
      expect(list.featured[0]).toMatchObject({ slug: 'bittorrented', ours: true });
      expect((await call('search_servers', { q: 'seedbox' })).featured[0].ours).toBe(true);
      expect('featured' in (await call('search_servers', { q: '2 vcpu 4gb' }))).toBe(false);
      expect((await call('get_provider', { slug: 'bittorrented' })).provider.ours).toBe(true);
    });
  });

  describe('mcp', () => {
    const rpc = (body, headers = {}) =>
      app.request('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.10', ...headers },
        body: JSON.stringify(body),
      });
    test('initialize, list, call', async () => {
      const init = await (
        await rpc({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18' },
        })
      ).json();
      expect(init.result.serverInfo.name).toBe('r4ck');
      const list = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
      expect(list.result.tools.map((t) => t.name)).toContain('search_servers');
      const call = await (
        await rpc({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'search_servers', arguments: { provider: ['testhost'], gpu: true } },
        })
      ).json();
      expect(call.result.structuredContent.total).toBe(1);
      const denied = await (
        await rpc({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'saved_searches', arguments: {} },
        })
      ).json();
      expect(denied.result.isError).toBe(true);
      expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
      const res = await (
        await rpc({
          jsonrpc: '2.0',
          id: 5,
          method: 'resources/read',
          params: { uri: 'http://localhost:3000/skill.md' },
        })
      ).json();
      expect(res.result.contents[0].text).toContain('# r4ck');
    });
  });
}
