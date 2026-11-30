// One-time CoinPay setup for r4ck.dev: the "Sign in with CoinPay" OAuth client
// (static, confidential, redirect https://r4ck.dev/auth/coinpay/callback) and the
// merchant business + webhook that hosted top-up checkouts are paid to.
//
//   node scripts/coinpay-setup.mjs <merchant.env> <out.env> [inspect|apply]
//
// merchant.env holds COINPAY_EMAIL / COINPAY_PASSWORD (logicsrc
// profullstack-private-secrets prod). Prints ids and secret NAMES only;
// the secrets go to out.env (0600) for `logicsrc teams push` into r4ck-dev prod.
import { readFileSync, writeFileSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync(process.argv[2], 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]),
);
const out = process.argv[3];
const BASE = 'https://coinpayportal.com';
const mode = process.argv[4] ?? 'inspect';

const j = async (r) => {
  const t = await r.text();
  try {
    return { status: r.status, body: JSON.parse(t) };
  } catch {
    return { status: r.status, body: t.slice(0, 300) };
  }
};

const login = await j(
  await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: env.COINPAY_EMAIL, password: env.COINPAY_PASSWORD }),
  }),
);
const token = login.body?.token ?? login.body?.session?.token ?? login.body?.access_token;
if (!token) {
  console.log(
    'login failed',
    login.status,
    typeof login.body === 'object' ? Object.keys(login.body) : login.body,
  );
  process.exit(1);
}
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

const clients = await j(await fetch(`${BASE}/api/oauth/clients`, { headers: H }));
const list =
  clients.body?.clients ?? clients.body?.data ?? (Array.isArray(clients.body) ? clients.body : []);
const mine = list.filter((c) =>
  JSON.stringify(c.redirect_uris ?? c.redirectUris ?? '').includes('r4ck.dev'),
);
console.log(
  'oauth clients for r4ck.dev:',
  mine.map((c) => ({ id: c.client_id ?? c.id, name: c.name, scopes: c.scopes })),
);

const biz = await j(await fetch(`${BASE}/api/businesses`, { headers: H }));
const businesses =
  biz.body?.businesses ?? biz.body?.data ?? (Array.isArray(biz.body) ? biz.body : []);
console.log(
  'businesses:',
  businesses.map((b) => ({ id: b.id, name: b.name, webhook_url: b.webhook_url })),
);

if (mode !== 'apply') process.exit(0);

const secrets = {};
if (!mine.length) {
  const made = await j(
    await fetch(`${BASE}/api/oauth/clients`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name: 'r4ck.dev',
        redirect_uris: ['https://r4ck.dev/auth/coinpay/callback'],
        scopes: ['openid', 'profile', 'email', 'did'],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        id_token_signed_response_alg: 'RS256',
      }),
    }),
  );
  const c = made.body?.client ?? made.body;
  console.log(
    'oauth client create:',
    made.status,
    c?.client_id ?? c?.id ?? Object.keys(made.body ?? {}),
  );
  if (c?.client_secret) {
    secrets.COINPAY_OAUTH_CLIENT_ID = c.client_id ?? c.id;
    secrets.COINPAY_OAUTH_CLIENT_SECRET = c.client_secret;
  }
}

let b = businesses.find((x) => /r4ck/i.test(x.name ?? ''));
if (!b) {
  const made = await j(
    await fetch(`${BASE}/api/businesses`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name: 'r4ck.dev',
        category: 'technology',
        description: 'r4ck.dev GPU rentals: prepaid balance top-ups',
        webhook_url: 'https://r4ck.dev/api/coinpay/webhook',
      }),
    }),
  );
  b = made.body?.business ?? made.body;
  console.log('business create:', made.status, b?.id ?? Object.keys(made.body ?? {}));
}
if (b?.id) {
  secrets.COINPAY_BUSINESS_ID = b.id;
  if (b.api_key) secrets.COINPAY_API_KEY = b.api_key;
  if (b.webhook_url !== 'https://r4ck.dev/api/coinpay/webhook') {
    const u = await j(
      await fetch(`${BASE}/api/businesses/${b.id}`, {
        method: 'PATCH',
        headers: H,
        body: JSON.stringify({ webhook_url: 'https://r4ck.dev/api/coinpay/webhook' }),
      }),
    );
    console.log('webhook set:', u.status);
    b = u.body?.business ?? b;
  }
  const full = await j(await fetch(`${BASE}/api/businesses/${b.id}`, { headers: H }));
  const fb = full.body?.business ?? full.body;
  if (fb?.api_key) secrets.COINPAY_API_KEY = fb.api_key;
  if (fb?.webhook_secret) secrets.COINPAY_WEBHOOK_SECRET = fb.webhook_secret;
  if (!secrets.COINPAY_WEBHOOK_SECRET) {
    const ws = await j(
      await fetch(`${BASE}/api/businesses/${b.id}/webhook-secret`, { headers: H }),
    );
    const s = ws.body?.webhook_secret ?? ws.body?.secret;
    if (s) secrets.COINPAY_WEBHOOK_SECRET = s;
    else
      console.log(
        'webhook-secret:',
        ws.status,
        typeof ws.body === 'object' ? Object.keys(ws.body) : ws.body,
      );
  }
  // Payout wallets: checkouts need coins the business can be paid in.
  const imp = await j(
    await fetch(`${BASE}/api/businesses/${b.id}/wallets/import`, {
      method: 'POST',
      headers: H,
      body: '{}',
    }),
  );
  console.log(
    'wallet import:',
    imp.status,
    typeof imp.body === 'object' ? JSON.stringify(imp.body).slice(0, 160) : imp.body,
  );
}
writeFileSync(
  out,
  Object.entries(secrets)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n') + '\n',
  { mode: 0o600 },
);
console.log('secrets written:', Object.keys(secrets));
