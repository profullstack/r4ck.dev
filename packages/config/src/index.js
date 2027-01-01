/**
 * Every environment variable the deployment reads, read once, with the
 * defaults the code relies on. Nothing else in the tree touches process.env.
 */
const env = process.env;
const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== '' ? n : d;
};
const bool = (v, d) =>
  v === undefined || v === '' ? d : !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
const list = (v) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const siteUrl = (env.SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const isTest =
  env.NODE_ENV === 'test' ||
  Boolean(env.BUN_TEST) ||
  (typeof Bun !== 'undefined' && Bun.env.NODE_ENV === 'test');

export const config = Object.freeze({
  isProd: env.NODE_ENV === 'production',
  isTest,
  siteUrl,
  siteName: env.SITE_NAME ?? 'r4ck',
  siteHost: new URL(siteUrl).host,
  port: num(env.PORT, 3000),
  roles: list(env.ROLES ?? 'web,worker'),
  // Tests that need a database set DATABASE_URL (CI and docker-compose do) and skip
  // without it; this default only lets modules that open a pool load. No password
  // in the literal: the credential scan rightly reads one as a leaked secret.
  databaseUrl: env.DATABASE_URL ?? (isTest ? 'postgres://r4ck@localhost:5442/r4ck' : ''),
  coinpayOAuth: {
    clientId: env.COINPAY_OAUTH_CLIENT_ID ?? '',
    clientSecret: env.COINPAY_OAUTH_CLIENT_SECRET ?? '',
    redirectUri: `${siteUrl}/auth/coinpay/callback`,
  },
  /**
   * CoinPay as a merchant: hosted checkouts that top up the prepaid balance,
   * and the webhook that credits them. COINPAY_API_URL is the site origin
   * (no /api suffix), the same value the vaults hold.
   */
  coinpay: {
    base: (env.COINPAY_API_URL ?? 'https://coinpayportal.com')
      .replace(/\/api\/?$/, '')
      .replace(/\/$/, ''),
    apiKey: env.COINPAY_API_KEY ?? '',
    webhookSecret: env.COINPAY_WEBHOOK_SECRET ?? '',
  },
  /**
   * GPU rentals: bought on the house provider account, sold by the minute from the balance.
   * Renting moved to c0mpute.com: new rentals and top-ups are off unless
   * RENTALS_ENABLED=1. The billing worker still runs while VAST_API_KEY is set,
   * so a rental that is still live is billed and ended as before.
   */
  rentals: {
    enabled: bool(env.RENTALS_ENABLED, false),
    vastKey: env.VAST_API_KEY ?? '',
    // What the account pays over provider cost, e.g. 0.2 = 20%.
    margin: num(env.RENTAL_MARGIN, 0.2),
    // Never rent on a house account holding less than this, or less than this many hours of all live rentals.
    houseFloorUsd: num(env.RENTAL_HOUSE_FLOOR_USD, 5),
    houseRunwayHours: num(env.RENTAL_HOUSE_RUNWAY_HOURS, 12),
    // A rental needs at least this many hours of its price in the balance to start.
    minPrepaidHours: num(env.RENTAL_MIN_PREPAID_HOURS, 1),
    maxUsdPerHour: num(env.RENTAL_MAX_USD_PER_HOUR, 4),
    maxLivePerAccount: num(env.RENTAL_MAX_LIVE_PER_ACCOUNT, 4),
    tickSeconds: num(env.RENTAL_TICK_SECONDS, 60),
    bootTimeoutMinutes: num(env.RENTAL_BOOT_TIMEOUT_MINUTES, 20),
  },
  adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
  session: { cookie: 'r4k_session', ttlDays: num(env.SESSION_TTL_DAYS, 90) },
  api: {
    anonPerHour: num(env.API_ANON_PER_HOUR, 300),
    keyPerHour: num(env.API_KEY_PER_HOUR, 6000),
    anonMaxLimit: 50,
    keyMaxLimit: 200,
  },
  nichedb: {
    url: (env.NICHEDB_URL ?? 'https://nichedb.dev').replace(/\/$/, ''),
    key: env.NICHEDB_KEY ?? '',
    collection: 'hosting',
    syncMinutes: num(env.SYNC_MINUTES, 15),
    walkHours: num(env.SYNC_WALK_HOURS, 24),
    // The seedbox register (collection `seedboxes`) re-runs every 6 hours upstream.
    seedboxHours: num(env.SEEDBOX_SYNC_HOURS, 6),
    budgetMs: num(env.SYNC_BUDGET_MS, 8 * 60_000),
    syncOnBoot: bool(env.SYNC_ON_BOOT, true),
    timeoutMs: num(env.NICHEDB_TIMEOUT_MS, 300_000),
  },
  // CrawlProof ad slot (r4ck.dev, created with `crawlproof slots create`). The
  // id is public, it rides in every embed; an empty value turns ads off.
  ads: {
    slot: env.CRAWLPROOF_AD_SLOT ?? (isTest ? '' : '5fb73b8c-3c4c-46a8-bc3a-08d4ae118b04'),
    frameUrl: 'https://crawlproof.com/api/ads/frame',
    // ad.network publisher claim: ad.network verifies the site by finding the
    // claim code (the <meta name="ad.network"> tag) in the raw HTML of
    // https://r4ck.dev/. The home page itself carries no ad unit.
    network: {
      claim: env.AD_NETWORK_CLAIM ?? 'bZRCqtmxpkRKjRH0',
      slot: env.AD_NETWORK_SLOT ?? '1f55ba98-c779-4496-bd11-8aebbf304938',
    },
  },
  mail: {
    enabled: Boolean(env.RESEND_API_KEY),
    resendKey: env.RESEND_API_KEY ?? '',
    from: env.MAIL_FROM ?? 'r4ck <hello@profullstack.com>',
  },
  x402: {
    coinpayKey: env.COINPAY_X402_KEY ?? '',
    payTo: env.CRAWL_PAY_TO ?? '',
    priceCents: num(env.CRAWL_PRICE_CENTS, 100),
    passMinutes: num(env.CRAWL_PASS_MINUTES, 1440),
    maxDays: num(env.CRAWL_MAX_DAYS, 30),
    contact: env.CRAWL_CONTACT ?? 'mailto:hello@profullstack.com',
    // Free requests a minute, per address, for declared training crawlers before the
    // 402. 0 (the default) charges them from the first page, as before.
    botQuota: num(env.CRAWL_BOT_QUOTA, 0),
  },
  /** CrawlProof's Machine sales report. Off until the secret is set. */
  conversions: {
    gatewayId: env.CONVERSIONS_GATEWAY_ID ?? 'r4ck.dev',
    secret: env.CONVERSIONS_GATEWAY_SECRET ?? '',
    baseUrl: env.CRAWLPROOF_API_URL ?? 'https://crawlproof.com',
  },
  /**
   * Credit codes (@profullstack/redeem-credits) and invites (@profullstack/affiliates).
   * Both pay out in days of the x402 pass, held by the account. Invites are
   * scarce on purpose: a few per account, single use, and the bonus is paid only
   * for a NEW account whose emailed link proved the mailbox and that passes the
   * spam checks in apps/web/src/lib/credits.js.
   */
  invites: {
    quota: num(env.INVITE_QUOTA, 3),
    bonusDays: num(env.INVITE_BONUS_PASS_DAYS, 7),
    ttlDays: num(env.INVITE_TTL_DAYS, 30),
    inviterMinAgeDays: num(env.INVITER_MIN_AGE_DAYS, 7),
    monthlyCap: num(env.INVITE_MONTHLY_CAP, 10),
  },
  fxRates: (() => {
    try {
      return env.FX_RATES_JSON ? JSON.parse(env.FX_RATES_JSON) : null;
    } catch {
      return null;
    }
  })(),
});
