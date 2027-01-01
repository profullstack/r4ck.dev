/**
 * A training crawler on r4ck's own gate: it uses up a free quota, buys a day through a
 * sandbox CoinPay (real EIP-712 signatures, no chain, no money) and reads 100 more
 * pages. Needs Postgres (DATABASE_URL). With CONVERSIONS_LIVE_BASE set, the reports go
 * to that CrawlProof instead of the fake one.
 *
 * Run by test/conversions.test.js in a process of its own, because the gate reads its
 * settings once, when it is first imported.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';

const url = process.env.DATABASE_URL;
const BOT = 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const SECRET = process.env.CONVERSIONS_LIVE_SECRET ?? 'g'.repeat(64);
const LIVE = process.env.CONVERSIONS_LIVE_BASE;

if (!url) {
  test.skip('needs DATABASE_URL', () => {});
} else {
  let gateway, reporter, sql, client, sdk, realFetch;
  const coinpay = { seen: new Map(), transfers: [], lose: 0 };
  const crawlproof = { batches: [], up: true };

  beforeAll(async () => {
    Object.assign(process.env, {
      COINPAY_X402_KEY: 'cp_test_sandbox',
      CRAWL_PAY_TO: PAY_TO,
      CRAWL_BOT_QUOTA: '5',
      CONVERSIONS_GATEWAY_SECRET: SECRET,
      CRAWLPROOF_API_URL: LIVE ?? 'https://crawlproof.test',
      SITE_URL: 'https://r4ck.dev',
    });
    sdk = await import('@profullstack/x402-client');
    realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const u = new URL(String(input));
      if (u.pathname === '/api/conversions/machine' && !LIVE) {
        if (!crawlproof.up) throw new TypeError('down');
        const [t, v1] = init.headers['x-conversions-signature']
          .split(',')
          .map((x) => x.split('=')[1]);
        expect(
          createHmac('sha256', SECRET).update(`${t}.r4ck.dev.${init.body}`).digest('hex'),
        ).toBe(v1);
        crawlproof.batches.push(JSON.parse(init.body));
        return Response.json({ ok: true });
      }
      if (u.pathname.startsWith('/api/x402/')) return sandbox(u.pathname, JSON.parse(init.body));
      return realFetch(input, init);
    };
    ({ sql } = await import('@r4ck/db'));
    const { migrate } = await import('../../packages/db/src/migrate.js');
    await migrate();
    await sql`delete from conversions_outbox`;
    await sql`delete from crawl_sales where ref like '0x%'`;
    ({ gateway } = await import('../../apps/web/src/lib/gate.js'));
    ({ reporter } = await import('../../apps/web/src/lib/conversions.js'));
    client = sdk.createClient({ wallet: sdk.randomWallet().wallet, fetch: site });
  });
  afterAll(() => {
    if (realFetch) globalThis.fetch = realFetch;
    reporter?.stop();
  });

  function sandbox(path, { payment, expected }) {
    const a = payment.payload.authorization;
    const reply = (status, b) => Response.json(b, { status });
    if (path.endsWith('/verify')) {
      const signer = sdk.recoverTypedDataSigner(
        { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: expected.asset },
        sdk.TRANSFER_WITH_AUTHORIZATION_TYPES,
        'TransferWithAuthorization',
        a,
        payment.payload.signature,
      );
      if (
        signer.toLowerCase() !== a.from.toLowerCase() ||
        a.value !== expected.amount ||
        a.to !== PAY_TO
      )
        return reply(400, { valid: false, error: 'Invalid payment signature' });
      if (coinpay.seen.has(a.nonce))
        return reply(400, { valid: false, error: 'Payment proof already used (replay)' });
      coinpay.seen.set(a.nonce, 'verified');
      return reply(200, { valid: true, payment: { from: a.from } });
    }
    if (coinpay.seen.get(a.nonce) === 'settled')
      return reply(409, { error: 'Payment already settled' });
    coinpay.seen.set(a.nonce, 'settled');
    coinpay.transfers.push(a.nonce);
    if (coinpay.lose-- > 0) throw new TypeError('reply lost');
    return reply(200, { settled: true, txHash: '0xsandbox', network: payment.network });
  }
  /** r4ck as a crawler sees it: no browser, no cookies, no JavaScript. */
  async function site(input, init) {
    const r = new Request(input, init);
    r.headers.set('x-forwarded-for', '203.0.113.77');
    return (await gateway.handle(r)) ?? new Response('servers');
  }
  const read = (path, headers = {}) =>
    site(`https://r4ck.dev${path}`, { headers: { 'user-agent': BOT, ...headers } });
  const sent = (type) => crawlproof.batches.flatMap((b) => b.events).filter((e) => e.type === type);

  test('quota, one day pass, 100 more pages: one sale, one pass, 100 uses, no second charge', async () => {
    for (let i = 0; i < 5; i++) expect((await read(`/servers/${i}`)).status).toBe(200);
    expect((await read('/servers/5')).status).toBe(402);
    const r = await client.fetch('https://r4ck.dev/servers/5', { headers: { 'user-agent': BOT } });
    expect(await r.text()).toBe('servers');
    const pass = client.passFor('https://r4ck.dev').token;
    crawlproof.up = false; // Stats being down changes nothing for the buyer
    for (let i = 1; i < 100; i++)
      expect((await read(`/servers/${i}`, { 'x-crawl-pass': pass })).status).toBe(200);
    if (!LIVE) expect(await reporter.flush()).toBe(0);
    crawlproof.up = true;
    expect(await reporter.flush()).toBeGreaterThan(0);
    expect(coinpay.transfers).toHaveLength(1);
    expect((await sql`select 1 from crawl_sales where ref = ${coinpay.transfers[0]}`).length).toBe(
      1,
    );
    expect((await sql`select 1 from conversions_outbox`).length).toBe(0);
    if (LIVE) return;
    expect(sent('sale')).toHaveLength(1);
    expect(sent('sale')[0]).toMatchObject({
      actor: 'training',
      usdCents: 100,
      unit: 'day',
      units: 1,
    });
    const n = (m) =>
      sent('count')
        .filter((e) => e.metric === m)
        .reduce((s, e) => s + e.n, 0);
    expect([n('pass_use'), n('free_use')]).toEqual([100, 5]);
    const text = JSON.stringify(crawlproof.batches);
    for (const x of [pass, client.address, 'GPTBot', '203.0.113.77']) expect(text).not.toContain(x);
  });

  test('a sale whose settlement answer was lost is recovered, recorded and reported once', async () => {
    if (LIVE) return;
    crawlproof.batches.length = 0;
    coinpay.lose = 1;
    const offer = await (await read('/servers/a')).json();
    const { header } = sdk.signPayment(offer.accepts[0], sdk.randomWallet().wallet);
    const first = await read('/servers/a', { 'x-payment': header });
    expect([first.status, first.headers.get('payment-required')]).toEqual([503, null]);
    expect((await read('/servers/a', { 'x-payment': header })).status).toBe(200);
    await Bun.sleep(50);
    await reporter.flush();
    expect(coinpay.transfers).toHaveLength(2);
    expect(sent('sale')).toHaveLength(1);
    expect((await sql`select 1 from crawl_sales where ref = ${coinpay.transfers[1]}`).length).toBe(
      1,
    );
  });

  test('people, search and answer engines still read free', async () => {
    for (const ua of [
      'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
      'DuckAssistBot/1.2',
    ])
      for (let i = 0; i < 8; i++)
        expect(
          (
            await site('https://r4ck.dev/servers', {
              headers: { 'user-agent': ua, accept: 'text/html' },
            })
          ).status,
        ).toBe(200);
  });

  test('a batch left half sent keeps its id', async () => {
    const { tableOutbox } = await import('../../apps/web/src/lib/conversions.js');
    await sql`delete from conversions_outbox`;
    await tableOutbox.add({ type: 'count', n: 1 });
    const a = await tableOutbox.next(10);
    await tableOutbox.add({ type: 'count', n: 2 });
    const b = await tableOutbox.next(10);
    expect([b.id, b.events.length]).toEqual([a.id, 1]);
    await tableOutbox.done(a.id);
    expect((await tableOutbox.next(10)).events).toEqual([{ type: 'count', n: 2 }]);
    await sql`delete from conversions_outbox`;
  });
}
