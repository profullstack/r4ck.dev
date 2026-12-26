import { beforeAll, describe, expect, test } from 'bun:test';

/**
 * The anonymous facet cap on /servers: machine-made filter sets from a caller
 * with no pass, session or key are answered 402 with the x402 offer. The
 * swarm's own queries (2026-11-30) are the fixtures. No database: the cap
 * answers before the search runs.
 */
let bulkFilterReason;
let app;
let gateway;
beforeAll(async () => {
  ({ gateway } = await import('../apps/web/src/lib/gate.js'));
  ({ bulkFilterReason } = await import('../apps/web/src/lib/facet-cap.jsx'));
  ({ app } = await import('../apps/web/src/app.js'));
});

const q = (s) => Object.fromEntries(new URLSearchParams(s));

describe('bulkFilterReason', () => {
  test('the swarm', () => {
    expect(bulkFilterReason(q('country=PL,IN,AT,MX,ZA,JP,GB,SG&has=terraform,iac&page=2'))).toMatch(
      /8 values for country/,
    );
    expect(
      bulkFilterReason(
        q('country=DE&has=api&max_ram=64&min_ram=8&tenancy=dedicated&platform=whmcs&page=3'),
      ),
    ).toMatch(/filters paged/);
    expect(bulkFilterReason(q('country=PL,IN,AT,MX&page=2'))).toMatch(/4 values for country/);
    expect(bulkFilterReason(q('provider=a,b,c'))).toMatch(/3 values for provider/);
    expect(bulkFilterReason(q('kind=vps&country=DE&has=api&offset=25'))).toMatch(/filters paged/);
  });

  test('people', () => {
    expect(bulkFilterReason(q(''))).toBeNull();
    expect(bulkFilterReason(q('country=PL'))).toBeNull();
    expect(bulkFilterReason(q('country=DE,FR&has=api,cli'))).toBeNull();
    expect(bulkFilterReason(q('country=DE&page=5'))).toBeNull();
    expect(bulkFilterReason(q('country=DE&kind=vps&page=2'))).toBeNull();
    // Many filters on the first page is a person narrowing down.
    expect(bulkFilterReason(q('country=DE&kind=vps&min_ram=8&max_price=20'))).toBeNull();
    // Sorting and page size are not filters.
    expect(bulkFilterReason(q('country=DE&sort=price&limit=50&page=2'))).toBeNull();
  });
});

test('/providers: a pile of values is refused, a person narrowing down is not', async () => {
  const { bulkProviderReason } = await import('../apps/web/src/lib/facet-cap.jsx');
  expect(bulkProviderReason(q('has=api,cli,terraform'))).toMatch(/3 values for has/);
  expect(bulkProviderReason(q('category=vps,gpu,paas&runtime=node'))).toMatch(/category/);
  expect(bulkProviderReason(q('has=api,cli&country=DE&category=vps&runtime=node'))).toBeNull();
  expect(bulkProviderReason(q(''))).toBeNull();
  const res = await get('/providers?has=api,cli,terraform,iac&country=DE');
  expect(res.status).toBe(402);
});

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
let n = 0;
const get = (path, headers = {}) =>
  app.request(path, {
    headers: {
      'user-agent': CHROME,
      accept: 'text/html',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'x-real-ip': `198.51.100.${++n}`,
      ...headers,
    },
  });

describe('/servers for an anonymous caller', () => {
  test('bulk filtering is answered 402 with the offer and a reason', async () => {
    const res = await get('/servers?country=PL,IN,AT,MX&page=2');
    expect(res.status).toBe(402);
    // The offer header rides along whenever payments are switched on (a CoinPay key in env).
    if (gateway.enabled) expect(res.headers.get('payment-required')).toBeTruthy();
    expect(await res.text()).toContain('Bulk filtering needs a pass');
  });

  test('JSON callers get the offer with the reason', async () => {
    const res = await get('/servers?country=PL,IN,AT', { accept: 'application/json' });
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error).toMatch(/Bulk filtering/);
    expect(body.pass).toMatch(/\/crawl$/);
  });
});
