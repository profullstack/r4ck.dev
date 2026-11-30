import { createHash } from 'node:crypto';
import { sql } from './index.js';

/**
 * The prepaid USD balance, device-code login and GPU rentals. Money is integer
 * micro-dollars; Bun hands bigint columns back as strings, so every read goes
 * through `n()`.
 */
export const MICROS = 1_000_000;
const n = (v) => (v === null || v === undefined ? 0 : Number(v));
export const toMicros = (usd) => Math.round(Number(usd) * MICROS);
export const toUsd = (micros) => Math.round(n(micros)) / MICROS;
const sha = (s) => createHash('sha256').update(String(s)).digest();

/* ------------------------------------------------------------- balance -- */

export async function balanceMicros(userId, tx = sql) {
  const [row] = await tx`
    select coalesce(sum(amount_micros), 0)::text as b from balance_ledger where user_id = ${userId}::uuid
  `;
  return n(row?.b);
}

/**
 * One ledger row, idempotent on `ref`: returns true when it was written, false
 * when that ref was already there (a repeated webhook, settle or tick).
 */
export async function post({ userId, amountMicros, kind, ref, memo = null, meta = {} }, tx = sql) {
  if (!Number.isSafeInteger(amountMicros) || amountMicros === 0)
    throw new Error('amount must be a non-zero integer of micros');
  const rows = await tx`
    insert into balance_ledger (user_id, amount_micros, kind, ref, memo, meta)
    values (${userId}::uuid, ${amountMicros}, ${kind}, ${ref}, ${memo}, ${JSON.stringify(meta)}::text::jsonb)
    on conflict (ref) do nothing
    returning id
  `;
  return rows.length > 0;
}

export async function ledger(userId, { limit = 50 } = {}) {
  const rows = await sql`
    select id::text as id, amount_micros::text as amount_micros, kind, ref, memo, created_at
    from balance_ledger where user_id = ${userId}::uuid
    order by created_at desc, id desc limit ${Math.min(Math.max(1, limit), 500)}
  `;
  return rows.map((r) => ({ ...r, amount_usd: toUsd(r.amount_micros) }));
}

/** What the account has added today (checkout + x402), for the daily auto top-up cap. */
export async function toppedUpTodayMicros(userId) {
  const [row] = await sql`
    select coalesce(sum(amount_micros), 0)::text as s from balance_ledger
    where user_id = ${userId}::uuid and kind in ('checkout', 'x402') and created_at >= date_trunc('day', now())
  `;
  return n(row?.s);
}

/* ------------------------------------------------------------ settings -- */

const SETTINGS_DEFAULTS = {
  low_balance_micros: 2_000_000,
  topup_micros: 10_000_000,
  max_topup_per_day_micros: 50_000_000,
  notify_email: true,
};

export async function settings(userId) {
  const [row] = await sql`select * from balance_settings where user_id = ${userId}::uuid`;
  const s = row ?? SETTINGS_DEFAULTS;
  return {
    low_balance_micros: n(s.low_balance_micros),
    topup_micros: n(s.topup_micros),
    max_topup_per_day_micros: n(s.max_topup_per_day_micros),
    notify_email: s.notify_email !== false,
    last_low_notice_at: row?.last_low_notice_at ?? null,
  };
}

export async function saveSettings(userId, s) {
  const cur = await settings(userId);
  const next = {
    ...cur,
    ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)),
  };
  await sql`
    insert into balance_settings (user_id, low_balance_micros, topup_micros, max_topup_per_day_micros, notify_email)
    values (${userId}::uuid, ${next.low_balance_micros}, ${next.topup_micros}, ${next.max_topup_per_day_micros}, ${next.notify_email})
    on conflict (user_id) do update set
      low_balance_micros = excluded.low_balance_micros, topup_micros = excluded.topup_micros,
      max_topup_per_day_micros = excluded.max_topup_per_day_micros, notify_email = excluded.notify_email,
      updated_at = now()
  `;
  return settings(userId);
}

export async function markLowNotice(userId) {
  await sql`
    insert into balance_settings (user_id, last_low_notice_at) values (${userId}::uuid, now())
    on conflict (user_id) do update set last_low_notice_at = now()
  `;
}

/* ----------------------------------------------------------- checkouts -- */

export async function recordCheckout({ sessionId, userId, amountMicros, url }) {
  await sql`
    insert into balance_checkouts (session_id, user_id, amount_micros, url)
    values (${sessionId}, ${userId}::uuid, ${amountMicros}, ${url})
    on conflict (session_id) do nothing
  `;
}

export async function getCheckout(sessionId) {
  const [row] =
    await sql`select *, amount_micros::text as amount_micros from balance_checkouts where session_id = ${sessionId}`;
  return row ? { ...row, amount_micros: n(row.amount_micros) } : null;
}

/** Credit a paid checkout exactly once; the amount is the one we stored. */
export async function creditCheckout(sessionId, meta = {}) {
  return sql.begin(async (tx) => {
    const [row] = await tx`
      select session_id, user_id, amount_micros::text as amount_micros, status from balance_checkouts
      where session_id = ${sessionId} for update
    `;
    if (!row) return { credited: false, reason: 'unknown session' };
    const wrote = await post(
      {
        userId: row.user_id,
        amountMicros: n(row.amount_micros),
        kind: 'checkout',
        ref: `checkout:${sessionId}`,
        memo: 'CoinPay checkout',
        meta,
      },
      tx,
    );
    await tx`update balance_checkouts set status = 'paid', paid_at = coalesce(paid_at, now()) where session_id = ${sessionId}`;
    return { credited: wrote, userId: row.user_id, amountMicros: n(row.amount_micros) };
  });
}

/* --------------------------------------------------------- device flow -- */

const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels: no words, no 0/O 1/I
export function newUserCode() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  const s = [...b].map((x) => USER_CODE_ALPHABET[x % USER_CODE_ALPHABET.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const normalizeUserCode = (s) =>
  String(s ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .replace(/^(.{4})(.{4})$/, '$1-$2');

export async function createDeviceCode({ deviceCode, userCode, clientName, ttlSeconds }) {
  await sql`
    insert into device_codes (device_hash, user_code, client_name, expires_at)
    values (${sha(deviceCode)}, ${userCode}, ${clientName}, ${new Date(Date.now() + ttlSeconds * 1000)})
  `;
}

export async function deviceByUserCode(userCode) {
  const [row] = await sql`
    select user_code, client_name, user_id, approved_at, denied_at, consumed_at, expires_at
    from device_codes where user_code = ${normalizeUserCode(userCode)}
  `;
  return row ?? null;
}

export async function decideDevice(userCode, userId, approve) {
  const rows = await sql`
    update device_codes set
      user_id = ${userId}::uuid,
      approved_at = case when ${approve} then now() else null end,
      denied_at = case when ${approve} then null else now() end
    where user_code = ${normalizeUserCode(userCode)} and expires_at > now()
      and approved_at is null and denied_at is null and consumed_at is null
    returning user_code
  `;
  return rows.length > 0;
}

/**
 * One poll. Answers the RFC 8628 error codes: authorization_pending, slow_down,
 * access_denied, expired_token; or { userId } exactly once when approved.
 */
export async function pollDevice(deviceCode, { intervalSeconds = 5 } = {}) {
  return sql.begin(async (tx) => {
    const [row] =
      await tx`select * from device_codes where device_hash = ${sha(deviceCode)} for update`;
    if (!row) return { error: 'invalid_grant' };
    if (row.consumed_at) return { error: 'invalid_grant' };
    if (new Date(row.expires_at) < new Date()) return { error: 'expired_token' };
    if (row.denied_at) return { error: 'access_denied' };
    const tooSoon =
      row.last_poll_at &&
      Date.now() - new Date(row.last_poll_at).getTime() < (intervalSeconds - 1) * 1000;
    await tx`update device_codes set last_poll_at = now() where device_hash = ${row.device_hash}`;
    if (!row.approved_at) return { error: tooSoon ? 'slow_down' : 'authorization_pending' };
    await tx`update device_codes set consumed_at = now() where device_hash = ${row.device_hash}`;
    return { userId: row.user_id, clientName: row.client_name };
  });
}

/* ------------------------------------------------------------- rentals -- */

const RENTAL_COLS = sql`
  id::text as id, user_id::text as user_id, provider, offer_id, instance_id, gpu_name, num_gpus,
  gpu_ram_gb::float8 as gpu_ram_gb, location, image, disk_gb,
  cost_micros_per_hour::text as cost_micros_per_hour, price_micros_per_hour::text as price_micros_per_hour,
  status, status_detail, ssh_host, ssh_port, public_ip, ends_at, auto_renew, billed_until,
  billed_micros::text as billed_micros, ended_at, end_reason, created_at, updated_at
`;
const rentalOut = (r) =>
  r && {
    ...r,
    cost_micros_per_hour: n(r.cost_micros_per_hour),
    price_micros_per_hour: n(r.price_micros_per_hour),
    billed_micros: n(r.billed_micros),
  };

export async function createRental(r) {
  const [row] = await sql`
    insert into rentals (user_id, provider, offer_id, gpu_name, num_gpus, gpu_ram_gb, location, image, disk_gb,
      cost_micros_per_hour, price_micros_per_hour, ends_at, auto_renew)
    values (${r.userId}::uuid, ${r.provider ?? 'vast'}, ${r.offerId}, ${r.gpuName}, ${r.numGpus ?? 1}, ${r.gpuRamGb ?? null},
      ${r.location ?? null}, ${r.image}, ${r.diskGb}, ${r.costMicrosPerHour}, ${r.priceMicrosPerHour},
      ${r.endsAt ?? null}, ${r.autoRenew !== false})
    returning ${RENTAL_COLS}
  `;
  return rentalOut(row);
}

export async function updateRental(id, patch) {
  const allowed = [
    'instance_id',
    'status',
    'status_detail',
    'ssh_host',
    'ssh_port',
    'public_ip',
    'ended_at',
    'end_reason',
    'auto_renew',
    'ends_at',
  ];
  const set = Object.fromEntries(
    Object.entries(patch).filter(([k, v]) => allowed.includes(k) && v !== undefined),
  );
  if (!Object.keys(set).length) return getRental(id);
  const [row] = await sql`
    update rentals set ${sql(set)}, updated_at = now() where id = ${id}::uuid returning ${RENTAL_COLS}
  `;
  return rentalOut(row);
}

export async function getRental(id, userId = null) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const [row] = userId
    ? await sql`select ${RENTAL_COLS} from rentals where id = ${id}::uuid and user_id = ${userId}::uuid`
    : await sql`select ${RENTAL_COLS} from rentals where id = ${id}::uuid`;
  return rentalOut(row) ?? null;
}

export async function listRentals(userId, { live = false, limit = 50 } = {}) {
  const rows = live
    ? await sql`select ${RENTAL_COLS} from rentals where user_id = ${userId}::uuid and status in ('creating','running','stopping') order by created_at desc`
    : await sql`select ${RENTAL_COLS} from rentals where user_id = ${userId}::uuid order by created_at desc limit ${limit}`;
  return rows.map(rentalOut);
}

export async function liveRentals() {
  const rows =
    await sql`select ${RENTAL_COLS} from rentals where status in ('creating','running','stopping') order by created_at`;
  return rows.map(rentalOut);
}

/** Per-account $/h of everything live: what an account must be able to keep paying. */
export async function liveBurnMicros(userId) {
  const [row] = await sql`
    select coalesce(sum(price_micros_per_hour), 0)::text as b from rentals
    where user_id = ${userId}::uuid and status in ('creating','running')
  `;
  return n(row?.b);
}

/**
 * Bill a rental up to `until`, atomically: the debit and the billed_until move
 * together under a row lock, and the ref (rental id + the period start) means
 * two workers can never bill the same minutes twice.
 */
export async function billRental(id, until = new Date()) {
  return sql.begin(async (tx) => {
    const [r] = await tx`
      select id::text as id, user_id::text as user_id, price_micros_per_hour::text as p, billed_until, status
      from rentals where id = ${id}::uuid for update
    `;
    if (!r || !['creating', 'running', 'stopping'].includes(r.status)) return { billed: 0 };
    const from = new Date(r.billed_until);
    const ms = until.getTime() - from.getTime();
    if (ms < 1000) return { billed: 0 };
    const amount = Math.ceil((n(r.p) * ms) / 3_600_000);
    if (amount <= 0) return { billed: 0 };
    await post(
      {
        userId: r.user_id,
        amountMicros: -amount,
        kind: 'rental',
        ref: `rental:${r.id}:${from.getTime()}`,
        memo: 'GPU rental',
        meta: { rental: r.id, from: from.toISOString(), until: until.toISOString() },
      },
      tx,
    );
    await tx`update rentals set billed_until = ${until}, billed_micros = billed_micros + ${amount}, updated_at = now() where id = ${id}::uuid`;
    return { billed: amount, userId: r.user_id, balance: await balanceMicros(r.user_id, tx) };
  });
}
