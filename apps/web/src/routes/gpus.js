import { randomBytes } from 'node:crypto';
import { CoinPay, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard';
import {
  buildOffer,
  decodePayment,
  expectedFor,
  verifyAndSettle,
} from '@profullstack/x402-gateway';
import * as auth from '@r4ck/auth';
import { config } from '@r4ck/config';
import { coinpayIdentityForUser, getUserById } from '@r4ck/db/accounts';
import * as billing from '@r4ck/db/billing';
import { C0MPUTE_RENT, MOVED, rentUrl } from '../lib/c0mpute.js';
import { coinpayFetch } from '../lib/coinpay-ua.js';
import { Denied, notice, render, requireUser, respond } from '../lib/http.js';
import { sendTopupReceipt } from '../lib/mail.js';
import * as rentals from '../lib/rentals.js';
import { IMAGES } from '../lib/vast.js';
import { emit } from '../lib/webhooks.js';
import { DevicePage, GpusPage } from '../views/gpus.jsx';

const { toMicros, toUsd } = billing;
const DEVICE_TTL_SECONDS = 600;
const DEVICE_INTERVAL = 5;
const MIN_TOPUP = 1;
const MAX_TOPUP = 1000;

const usdFrom = (v) => {
  const n = Math.round(Number(v) * 100) / 100;
  if (!(n >= MIN_TOPUP && n <= MAX_TOPUP))
    throw new Denied(`amount must be $${MIN_TOPUP} to $${MAX_TOPUP}`, 400);
  return n;
};

/** An unticked checkbox is simply absent from a form (= off); absent from JSON = unchanged. */
const notifyFrom = (b, c) => {
  if (b.notify_email !== undefined) return ['1', 'true', 'on', true].includes(b.notify_email);
  return (c.req.header('content-type') ?? '').includes('form') ? false : undefined;
};

const bodyOf = async (c) => {
  const ct = c.req.header('content-type') ?? '';
  if (ct.includes('application/json')) return c.req.json().catch(() => ({}));
  if (ct.includes('form')) return c.req.parseBody();
  return {};
};

/** A r4ck /gpus offer id is a Vast bundle id; c0mpute ids carry the provider ("vast:123"). */
const c0mputeOffer = (id) => {
  const s = String(id ?? '').trim();
  if (!s) return null;
  return s.includes(':') ? s : `vast:${s}`;
};

const isForm = (c) => (c.req.header('content-type') ?? '').includes('form');

/** New top-ups stop with new rentals: a balance here can no longer buy anything new. */
const TOPUPS_CLOSED = {
  ...MOVED,
  error:
    'Top-ups are closed: GPU renting moved to c0mpute.com. Your r4ck balance and history stay readable here.',
};

/** The secrets the routes read, overridable by tests (config itself is frozen at boot). */
export const gpuOptions = {
  checkout: Boolean(config.coinpay.apiKey),
  webhookSecret: config.coinpay.webhookSecret,
  x402Key: config.x402.coinpayKey,
  payTo: config.x402.payTo,
};

let coinpay = () =>
  new CoinPay({ token: config.coinpay.apiKey, base: config.coinpay.base, fetch: coinpayFetch });
/** Tests swap the CoinPay client and the x402 settle. */
export const setCoinpay = (f) => {
  coinpay = f;
};
let settle = (payment, expected) =>
  verifyAndSettle(payment, expected, {
    apiKey: config.x402.coinpayKey,
    baseUrl: config.coinpay.base,
    fetch: coinpayFetch,
    metadata: { property: config.siteHost, purpose: 'balance_topup' },
  });
export const setSettle = (f) => {
  settle = f;
};

/** Receipts go to a real address: the account's, or the CoinPay one for a CoinPay sign-in. */
async function receiptEmail(user) {
  if (user.email && !String(user.email).endsWith('.invalid')) return user.email;
  const id = await coinpayIdentityForUser(user.id).catch(() => null);
  return id?.email ?? null;
}

async function credited(userId, amountUsd, method) {
  const balance = await billing.balanceMicros(userId);
  await emit(
    userId,
    'balance.credited',
    { amount_usd: amountUsd, balance_usd: toUsd(balance), method },
    { subject: `account:${userId}` },
  ).catch(() => {});
  return balance;
}

async function summary(user) {
  const [balance, burn, s, live] = await Promise.all([
    billing.balanceMicros(user.id),
    billing.liveBurnMicros(user.id),
    billing.settings(user.id),
    billing.listRentals(user.id, { live: true }),
  ]);
  return {
    balance_usd: toUsd(balance),
    burn_usd_per_hour: toUsd(burn),
    hours_left: burn > 0 ? Math.max(0, balance / burn) : null,
    live_rentals: live.length,
    autopay: {
      low_balance_usd: toUsd(s.low_balance_micros),
      topup_usd: toUsd(s.topup_micros),
      max_topup_per_day_usd: toUsd(s.max_topup_per_day_micros),
      notify_email: s.notify_email,
      x402_topup: `${config.siteUrl}/api/v1/balance/topup?usd=`,
    },
  };
}

export function registerGpus(app) {
  /* ------------------------------------------------- device login (CLI) -- */

  // RFC 8628 shape. The CLI asks for a code, the person approves it in a
  // signed-in browser (CoinPay sign-in, email link or passkey), and the CLI
  // collects an r4k_ key for that account.
  app.post('/api/v1/device/code', async (c) => {
    const body = await bodyOf(c);
    const deviceCode = randomBytes(32).toString('base64url');
    const userCode = billing.newUserCode();
    const clientName =
      String(body.client_name ?? 'r4ck CLI')
        .replace(/[^\w .@-]/g, '')
        .slice(0, 60) || 'r4ck CLI';
    await billing.createDeviceCode({
      deviceCode,
      userCode,
      clientName,
      ttlSeconds: DEVICE_TTL_SECONDS,
    });
    return c.json({
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${config.siteUrl}/device`,
      verification_uri_complete: `${config.siteUrl}/device?code=${userCode}`,
      expires_in: DEVICE_TTL_SECONDS,
      interval: DEVICE_INTERVAL,
    });
  });

  app.post('/api/v1/device/token', async (c) => {
    const body = await bodyOf(c);
    const deviceCode = String(body.device_code ?? '');
    if (!deviceCode) return c.json({ error: 'invalid_request' }, 400);
    const r = await billing.pollDevice(deviceCode, { intervalSeconds: DEVICE_INTERVAL });
    if (r.error) return c.json({ error: r.error }, 400);
    const created = await auth.createApiKey({
      userId: r.userId,
      name: `${r.clientName} (device login)`.slice(0, 60),
    });
    await emit(
      r.userId,
      'api_key.created',
      { id: created.id, name: created.name, via: 'device' },
      { subject: `account:${r.userId}` },
    ).catch(() => {});
    return c.json({ access_token: created.key, token_type: 'Bearer', key_id: created.id });
  });

  app.get('/device', async (c) => {
    const code = billing.normalizeUserCode(c.req.query('code') ?? '');
    const user = c.get('user');
    if (!user)
      return c.redirect(
        `/login?next=${encodeURIComponent(`/device${code ? `?code=${code}` : ''}`)}`,
        303,
      );
    const pending = code ? await billing.deviceByUserCode(code) : null;
    c.header('cache-control', 'private, no-store');
    return c.html(
      await render(<DevicePage user={user} code={code} pending={pending} {...notice(c)} />),
    );
  });

  app.post('/device', async (c) => {
    const user = requireUser(c);
    const body = await c.req.parseBody();
    const code = billing.normalizeUserCode(body.user_code);
    const approve = body.action === 'approve';
    const ok = await billing.decideDevice(code, user.id, approve);
    if (!ok)
      return c.redirect(
        `/device?code=${code}&error=${encodeURIComponent('That code is unknown, used or expired. Run `r4ck login` again.')}`,
        303,
      );
    return c.redirect(
      `/device?notice=${encodeURIComponent(approve ? 'Approved. Go back to your terminal.' : 'Denied.')}`,
      303,
    );
  });

  /* ------------------------------------------------------------ balance -- */

  app.get('/api/v1/balance', async (c) => {
    const user = requireUser(c);
    return c.json({
      ...(await summary(user)),
      ledger: await billing.ledger(user.id, { limit: Number(c.req.query('limit') ?? 20) }),
    });
  });

  const saveSettings = async (c) => {
    const user = requireUser(c);
    const b = await bodyOf(c);
    const usd = (k, lo, hi) => {
      if (b[k] === undefined || b[k] === '') return undefined;
      const v = Number(b[k]);
      if (!(v >= lo && v <= hi)) throw new Denied(`${k} must be between ${lo} and ${hi}`, 400);
      return toMicros(v);
    };
    const s = await billing.saveSettings(user.id, {
      low_balance_micros: usd('low_balance_usd', 0, 1000),
      topup_micros: usd('topup_usd', MIN_TOPUP, MAX_TOPUP),
      max_topup_per_day_micros: usd('max_topup_per_day_usd', 0, 5000),
      notify_email: notifyFrom(b, c),
    });
    return respond(c, {
      json: { ok: true, settings: s },
      redirectTo: '/gpus#autopay',
      notice: 'Saved',
    });
  };
  app.put('/api/v1/balance/settings', saveSettings);
  app.post('/gpus/settings', saveSettings);

  /** Top up through a CoinPay hosted checkout: any coin or PayPal, paid by a person. */
  const checkout = async (c) => {
    const user = requireUser(c);
    if (!rentals.rentalSwitch.enabled) {
      if (isForm(c)) return c.redirect(C0MPUTE_RENT, 303);
      return c.json(TOPUPS_CLOSED, 410);
    }
    if (!gpuOptions.checkout)
      throw new Denied('Card and wallet checkout is not configured here; use x402 top-up', 409);
    const b = await bodyOf(c);
    const amount = usdFrom(b.amount_usd ?? b.usd);
    const email = (await receiptEmail(user)) ?? `${user.id}@users.${config.siteHost}`;
    const session = await coinpay().createCheckoutSession({
      amount,
      currency: 'USD',
      description: `${config.siteName} balance top-up`,
      customerEmail: email,
      accountId: String(user.id),
      property: config.siteHost,
      metadata: { purpose: 'balance_topup', user_id: String(user.id) },
      successUrl: `${config.siteUrl}/gpus?checkout={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${config.siteUrl}/gpus`,
      expiresInMinutes: 60,
      idempotencyKey: `r4ck-topup-${user.id}-${Date.now()}`,
    });
    await billing.recordCheckout({
      sessionId: session.id,
      userId: user.id,
      amountMicros: toMicros(amount),
      url: session.url,
    });
    const url = new URL(session.url, config.coinpay.base).toString();
    if ((c.req.header('content-type') ?? '').includes('form')) return c.redirect(url, 303);
    return c.json({ id: session.id, url, amount_usd: amount, expires_at: session.expiresAt });
  };
  app.post('/api/v1/balance/checkout', checkout);
  app.post('/gpus/checkout', checkout);

  /** Ask CoinPay about a checkout and credit it when paid (the webhook does the same). */
  async function settleCheckout(sessionId) {
    const known = await billing.getCheckout(sessionId);
    if (!known) return { credited: false };
    if (known.status === 'paid') return { credited: false, already: true };
    const s = await coinpay().checkoutSession(sessionId);
    const paid =
      Boolean(s?.paidAt) || /^(paid|complete|completed|confirmed)$/i.test(String(s?.status ?? ''));
    if (!paid) return { credited: false, status: s?.status ?? 'unknown' };
    const r = await billing.creditCheckout(sessionId, {
      method: s.paidMethod ?? null,
      payment_id: s.paymentId ?? null,
    });
    if (r.credited) {
      const balance = await credited(r.userId, toUsd(r.amountMicros), 'checkout');
      const user = await getUserById(r.userId);
      const email = user ? await receiptEmail(user) : null;
      if (email)
        await sendTopupReceipt({
          email,
          amountUsd: toUsd(r.amountMicros),
          balanceUsd: toUsd(balance),
          method: s.paidMethod ?? 'CoinPay checkout',
        }).catch(() => {});
    }
    return r;
  }

  app.get('/api/v1/balance/checkout/:id', async (c) => {
    const user = requireUser(c);
    const known = await billing.getCheckout(c.req.param('id'));
    if (!known || String(known.user_id) !== String(user.id))
      throw new Denied('no such checkout', 404);
    const r = await settleCheckout(known.session_id);
    return c.json({
      id: known.session_id,
      credited: Boolean(r.credited || r.already),
      ...(await summary(user)),
    });
  });

  /** CoinPay's webhook. Signed; the amount credited is always the one we stored. */
  app.post('/api/coinpay/webhook', async (c) => {
    const raw = await c.req.text();
    if (
      !gpuOptions.webhookSecret ||
      !verifyWebhook(raw, c.req.header('x-coinpay-signature'), gpuOptions.webhookSecret)
    )
      return c.json({ error: 'bad signature' }, 401);
    let event;
    try {
      event = readWebhook(JSON.parse(raw));
    } catch {
      return c.json({ error: 'bad payload' }, 400);
    }
    if (!event.paid || !event.checkoutSessionId) return c.json({ ok: true, ignored: true });
    try {
      const r = await settleCheckout(event.checkoutSessionId);
      return c.json({ ok: true, credited: Boolean(r.credited) });
    } catch (e) {
      // 5xx: CoinPay retries.
      console.error('[coinpay webhook]', e?.message ?? e);
      return c.json({ error: 'try again' }, 503);
    }
  });

  /**
   * Top up by x402: an automatic payer (the account's own CoinPay agent wallet,
   * through `r4ck autopay` or any x402 client) pays USDC and the balance is
   * credited at once. r4ck never holds the payer's key; the payer's caps are
   * enforced by CoinPay at settle.
   */
  app.on(['GET', 'POST'], '/api/v1/balance/topup', async (c) => {
    const user = requireUser(c);
    if (!rentals.rentalSwitch.enabled) return c.json(TOPUPS_CLOSED, 410);
    if (!gpuOptions.x402Key || !gpuOptions.payTo)
      throw new Denied('x402 top-up is not configured here', 409);
    const usd = usdFrom(c.req.query('usd'));
    const s = await billing.settings(user.id);
    const today = await billing.toppedUpTodayMicros(user.id);
    if (s.max_topup_per_day_micros > 0 && today + toMicros(usd) > s.max_topup_per_day_micros)
      throw new Denied(
        `daily top-up cap: $${toUsd(today).toFixed(2)} of $${toUsd(s.max_topup_per_day_micros).toFixed(2)} used today (change it at ${config.siteUrl}/gpus#autopay)`,
        409,
      );
    const resource = `${config.siteUrl}/api/v1/balance/topup?usd=${usd}`;
    const offer = buildOffer({
      payTo: gpuOptions.payTo,
      priceCents: Math.round(usd * 100),
      resource,
      description: `${config.siteName} balance top-up $${usd.toFixed(2)}`,
    });
    const proof = c.req.header('payment-signature') ?? c.req.header('x-payment');
    if (!proof) return c.json(offer, 402);
    const payment = decodePayment(proof);
    const expected = payment ? expectedFor(payment, offer) : null;
    if (!expected)
      return c.json({ ...offer, error: 'that payment does not match this offer' }, 402);
    const r = await settle(payment, expected);
    if (!r.ok) return c.json({ ...offer, error: r.reason }, 402);
    const nonce = payment?.payload?.authorization?.nonce ?? r.ref;
    const wrote = await billing.post({
      userId: user.id,
      amountMicros: toMicros(usd),
      kind: 'x402',
      ref: `x402:${nonce}`,
      memo: 'x402 top-up',
      meta: { tx: r.txHash ?? null, network: r.network ?? null, payer: r.payer ?? null },
    });
    const balance = wrote
      ? await credited(user.id, usd, 'x402')
      : await billing.balanceMicros(user.id);
    return c.json({
      ok: true,
      credited: wrote,
      amount_usd: usd,
      balance_usd: toUsd(balance),
      tx: r.txHash ?? null,
    });
  });

  /* ------------------------------------------------------------ rentals -- */

  app.get('/api/v1/gpus/offers', async (c) => {
    const rows = await rentals.offers(c.req.query());
    return c.json({
      offers: rows.map(rentals.publicOffer),
      images: Object.keys(IMAGES),
      margin: rentals.activeMargin(),
      ...(rentals.rentalSwitch.enabled
        ? {}
        : {
            note: 'Prices are the provider price. Rent on c0mpute.com: each offer has a rent_url; c0mpute sets the final price.',
            rent_at: MOVED.rent_at,
            api: MOVED.api,
          }),
    });
  });

  app.get('/api/v1/rentals', async (c) => {
    const user = requireUser(c);
    const rows = await billing.listRentals(user.id, { live: c.req.query('live') === '1' });
    return c.json({ rentals: rows.map(rentals.rentalOut), ...(await summary(user)) });
  });

  const create = async (c) => {
    if (!rentals.rentalSwitch.enabled) {
      // Renting moved to c0mpute.com: no account needed here to be told where.
      const b = await bodyOf(c);
      const at = rentUrl(c0mputeOffer(b.offer_id));
      if (isForm(c)) return c.redirect(at, 303);
      return c.json({ ...MOVED, rent_url: at }, 410);
    }
    const user = requireUser(c);
    const r = await rentals.rent(user, await bodyOf(c));
    return respond(c, {
      json: { rental: rentals.rentalOut(r) },
      status: 201,
      redirectTo: '/gpus#rentals',
      notice: 'Renting: it boots in a few minutes',
    });
  };
  app.post('/api/v1/rentals', create);
  app.post('/gpus/rent', create);
  // Old bookmarks and agents that GET the rent form land on c0mpute.
  app.get('/gpus/rent', (c) => c.redirect(rentUrl(c0mputeOffer(c.req.query('offer'))), 301));

  app.get('/api/v1/rentals/:id', async (c) => {
    const user = requireUser(c);
    const r = await billing.getRental(c.req.param('id'), user.id);
    if (!r) throw new Denied('no such rental', 404);
    return c.json({ rental: rentals.rentalOut(r) });
  });

  const stop = async (c) => {
    const user = requireUser(c);
    const r = await rentals.stop(user, c.req.param('id'));
    return respond(c, {
      json: { rental: rentals.rentalOut(r) },
      redirectTo: '/gpus#rentals',
      notice: 'Stopped',
    });
  };
  app.delete('/api/v1/rentals/:id', stop);
  app.post('/gpus/rentals/:id/stop', stop);

  /* --------------------------------------------------------------- page -- */

  app.get('/gpus', async (c) => {
    const user = c.get('user');
    let checkoutNotice = null;
    if (user && c.req.query('checkout')) {
      const known = await billing.getCheckout(c.req.query('checkout'));
      if (known && String(known.user_id) === String(user.id)) {
        const r = await settleCheckout(known.session_id).catch(() => ({}));
        checkoutNotice =
          r.credited || r.already
            ? 'Payment received: your balance is topped up.'
            : 'Payment not confirmed yet: this page credits it as soon as CoinPay does.';
      }
    }
    let found = [];
    let offerError = null;
    try {
      found = (await rentals.offers(c.req.query())).map(rentals.publicOffer);
    } catch (e) {
      offerError = e?.message ?? String(e);
    }
    const data = user
      ? {
          ...(await summary(user)),
          rentals: (await billing.listRentals(user.id, { limit: 20 })).map(rentals.rentalOut),
          ledger: await billing.ledger(user.id, { limit: 10 }),
        }
      : null;
    c.header('cache-control', 'private, no-store');
    const n = notice(c);
    return c.html(
      await render(
        <GpusPage
          user={user}
          offers={found}
          offerError={offerError}
          query={c.req.query()}
          data={data}
          images={Object.keys(IMAGES)}
          renting={rentals.rentalSwitch.enabled}
          checkoutEnabled={rentals.rentalSwitch.enabled && gpuOptions.checkout}
          x402Enabled={
            rentals.rentalSwitch.enabled && Boolean(gpuOptions.x402Key && gpuOptions.payTo)
          }
          notice={checkoutNotice ?? n.notice}
          error={n.error}
        />,
      ),
    );
  });
}
