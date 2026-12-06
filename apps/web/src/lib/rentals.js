import { config } from '@r4ck/config';
import { sql } from '@r4ck/db';
import { getUserById } from '@r4ck/db/accounts';
import * as billing from '@r4ck/db/billing';
import { rentUrl } from './c0mpute.js';
import { Denied } from './http.js';
import { sendLowBalance } from './mail.js';
import { createVast, DEFAULT_IMAGE, IMAGES, onstartFor, VastError, validSshKey } from './vast.js';
import { emit } from './webhooks.js';

/**
 * GPU rentals: r4ck rents on its own provider account and sells the box by the
 * minute from the account's prepaid balance. A rental keeps running ("renews")
 * while the balance pays for it; at zero it is destroyed. Nothing here can
 * spend more of the house account than the guard allows.
 */
let vast = createVast();
export const setVast = (v) => {
  vast = v;
};

const { MICROS, toMicros, toUsd } = billing;

/**
 * Whether r4ck takes NEW rentals and top-ups. Off by default: renting moved to
 * c0mpute.com. Live rentals are still billed and ended by the worker either
 * way, and balances stay readable. Tests flip it.
 */
export const rentalSwitch = { enabled: config.rentals.enabled };

/** What the account pays for a provider $/h: cost plus margin, rounded up to a micro. */
export const priceMicros = (costUsdPerHour, margin = config.rentals.margin) =>
  Math.ceil(toMicros(costUsdPerHour) * (1 + Math.max(0, margin)));

/* ------------------------------------------------------- the house guard -- */

let houseCache = { at: 0, funds: null, error: null };
export const resetHouseCache = () => {
  houseCache = { at: 0, funds: null, error: null };
};

/** Why nothing may be rented on the house account now, or null. */
export async function houseBlock(extraCostUsdPerHour = 0) {
  if (!rentalSwitch.enabled) return 'GPU rentals are switched off';
  if (Date.now() - houseCache.at > 60_000) {
    try {
      houseCache = { at: Date.now(), funds: await vast.funds(), error: null };
    } catch (e) {
      houseCache = { at: Date.now(), funds: null, error: e?.message ?? String(e) };
    }
  }
  if (houseCache.funds === null) return 'the provider account cannot be read right now';
  const [row] = await sql`
    select coalesce(sum(cost_micros_per_hour), 0)::text as c from rentals where status in ('creating','running')
  `;
  const burn = Number(row?.c ?? 0) / MICROS + extraCostUsdPerHour;
  if (houseCache.funds <= config.rentals.houseFloorUsd)
    return 'no GPU capacity can be bought right now (provider credit is low)';
  if (burn > 0 && houseCache.funds / burn < config.rentals.houseRunwayHours)
    return 'no GPU capacity can be bought right now (provider credit is low)';
  return null;
}

/* ---------------------------------------------------------------- offers -- */

export function parseOfferQuery(q = {}) {
  const max = Number(q.max_usd_per_hour ?? q.max ?? config.rentals.maxUsdPerHour);
  return {
    gpu: q.gpu ? String(q.gpu).slice(0, 40) : null,
    numGpus: Math.min(Math.max(1, Number.parseInt(q.num_gpus ?? q.gpus ?? 1, 10) || 1), 8),
    minGpuRamGb: Math.max(0, Number(q.min_gpu_ram_gb ?? 0) || 0),
    diskGb: Math.min(Math.max(10, Number.parseInt(q.disk_gb ?? 40, 10) || 40), 500),
    // The cap is on what the ACCOUNT pays; the provider query uses the matching cost.
    maxPriceUsdPerHour: Math.min(
      Number.isFinite(max) && max > 0 ? max : config.rentals.maxUsdPerHour,
      config.rentals.maxUsdPerHour,
    ),
    limit: Math.min(Math.max(1, Number.parseInt(q.limit ?? 20, 10) || 20), 64),
  };
}

/** The margin r4ck adds: none while renting is handed off (c0mpute sets its own price). */
export const activeMargin = () => (rentalSwitch.enabled ? config.rentals.margin : 0);

/** Provider offers priced for the account (at provider cost while renting is on c0mpute). */
export async function offers(q) {
  const p = parseOfferQuery(q);
  const margin = activeMargin();
  const costCap = p.maxPriceUsdPerHour / (1 + Math.max(0, margin));
  const rows = await vast.offers({
    gpu: p.gpu,
    numGpus: p.numGpus,
    minGpuRamGb: p.minGpuRamGb,
    maxUsdPerHour: costCap,
    diskGb: p.diskGb,
    limit: p.limit,
  });
  return rows.map(({ cost_usd_per_hour, ...o }) => ({
    ...o,
    provider: 'vast',
    disk_gb: p.diskGb,
    price_usd_per_hour: toUsd(priceMicros(cost_usd_per_hour, margin)),
    rent_url: rentUrl(`vast:${o.offer_id}`),
    _cost: cost_usd_per_hour,
  }));
}
export const publicOffer = ({ _cost, ...o }) => o;

/* ----------------------------------------------------------------- rent -- */

export async function rent(user, body = {}) {
  const sshKey = String(body.ssh_key ?? '').trim();
  if (!validSshKey(sshKey))
    throw new Denied('ssh_key: paste one OpenSSH public key line (ssh-ed25519 AAAA...)', 400);
  const imageKey = String(body.image ?? DEFAULT_IMAGE);
  const image = IMAGES[imageKey];
  if (!image) throw new Denied(`image must be one of: ${Object.keys(IMAGES).join(', ')}`, 400);
  const hours =
    body.hours === undefined || body.hours === null || body.hours === ''
      ? null
      : Number(body.hours);
  if (hours !== null && !(hours > 0 && hours <= 24 * 30))
    throw new Denied('hours must be between 0 and 720 (or left out to run until stopped)', 400);

  const live = await billing.listRentals(user.id, { live: true });
  if (live.length >= config.rentals.maxLivePerAccount)
    throw new Denied(`at most ${config.rentals.maxLivePerAccount} live rentals per account`, 409);

  const found = await offers(body);
  const pick = body.offer_id ? found.find((o) => o.offer_id === String(body.offer_id)) : found[0];
  if (!pick)
    throw new Denied(
      body.offer_id
        ? 'that offer is gone or over your price cap; list offers again'
        : 'no GPU matches that right now',
      409,
    );
  const price = priceMicros(pick._cost);

  const balance = await billing.balanceMicros(user.id);
  const burn = await billing.liveBurnMicros(user.id);
  const needed = Math.ceil((price + burn) * config.rentals.minPrepaidHours);
  if (balance < needed)
    throw new Denied(
      `add funds: a rental needs ${config.rentals.minPrepaidHours} h of all your live GPUs prepaid ($${toUsd(needed).toFixed(2)}); balance $${toUsd(balance).toFixed(2)}`,
      402,
      {
        balance_usd: toUsd(balance),
        needed_usd: toUsd(needed),
        topup: `${config.siteUrl}/gpus#topup`,
      },
    );

  const blocked = await houseBlock(pick._cost);
  if (blocked) throw new Denied(blocked, 409);

  const rental = await billing.createRental({
    userId: user.id,
    offerId: pick.offer_id,
    gpuName: pick.gpu_name,
    numGpus: pick.num_gpus,
    gpuRamGb: pick.gpu_ram_gb,
    location: pick.location,
    image: imageKey,
    diskGb: pick.disk_gb,
    costMicrosPerHour: toMicros(pick._cost),
    priceMicrosPerHour: price,
    endsAt: hours ? new Date(Date.now() + hours * 3_600_000) : null,
    autoRenew: body.auto_renew !== false && body.auto_renew !== 'false',
  });
  try {
    const instance = await vast.create(pick.offer_id, {
      image,
      diskGb: pick.disk_gb,
      label: `r4ck rental ${rental.id}`,
      onstart: onstartFor(sshKey),
    });
    const updated = await billing.updateRental(rental.id, {
      instance_id: instance,
      status_detail: 'booting',
    });
    await emit(user.id, 'rental.created', rentalOut(updated), {
      subject: `rental:${rental.id}`,
    }).catch(() => {});
    return updated;
  } catch (e) {
    await billing.updateRental(rental.id, {
      status: 'failed',
      status_detail: String(e?.message ?? e).slice(0, 300),
      ended_at: new Date(),
      end_reason: 'provider refused',
    });
    throw new Denied(
      e instanceof VastError && e.status < 500
        ? e.message
        : 'the provider refused that offer (taken by someone else?); try another',
      409,
    );
  }
}

/** Stop now: destroy, bill to this minute, end. */
export async function stop(user, id) {
  const r = await billing.getRental(id, user.id);
  if (!r) throw new Denied('no such rental', 404);
  if (!['creating', 'running', 'stopping'].includes(r.status)) return r;
  await billing.updateRental(id, { status: 'stopping' });
  return finish(r, 'stopped by you');
}

async function finish(r, reason) {
  if (r.instance_id) {
    try {
      await vast.destroy(r.instance_id);
    } catch (e) {
      // Stay 'stopping': the next tick retries the destroy, and bills until it goes.
      await billing.updateRental(r.id, {
        status: 'stopping',
        status_detail: `destroy failed: ${String(e?.message ?? e).slice(0, 200)}`,
      });
      return billing.getRental(r.id);
    }
  }
  await billing.billRental(r.id);
  const ended = await billing.updateRental(r.id, {
    status: 'ended',
    ended_at: new Date(),
    end_reason: reason,
  });
  await emit(r.user_id, 'rental.ended', rentalOut(ended), { subject: `rental:${r.id}` }).catch(
    () => {},
  );
  return ended;
}

/* ------------------------------------------------------------ the worker -- */

/**
 * One pass over every live rental: follow the provider, bill the minutes since
 * the last pass, end what the balance can no longer pay for, what reached its
 * end time, and what never booted (refunded: it never served).
 */
export async function tick(now = new Date()) {
  const out = { billed: 0, ended: 0, errors: 0 };
  const lowUsers = new Map();
  for (const r of await billing.liveRentals()) {
    try {
      if (r.status === 'stopping') {
        await finish(r, r.end_reason ?? 'stopped');
        out.ended++;
        continue;
      }
      if (r.instance_id) {
        const s = await vast.status(r.instance_id);
        if (s.state === 'gone') {
          await billing.billRental(r.id, now);
          await billing.updateRental(r.id, {
            status: 'ended',
            ended_at: now,
            end_reason: 'the provider ended it',
            status_detail: s.detail ?? null,
          });
          out.ended++;
          continue;
        }
        if (s.state === 'running' && r.status !== 'running')
          await billing.updateRental(r.id, {
            status: 'running',
            status_detail: s.detail,
            ssh_host: s.ssh_host,
            ssh_port: s.ssh_port,
            public_ip: s.public_ip,
          });
        const booting = r.status === 'creating' && s.state !== 'running';
        if (
          booting &&
          (s.state === 'failed' ||
            now - new Date(r.created_at) > config.rentals.bootTimeoutMinutes * 60_000)
        ) {
          await vast.destroy(r.instance_id).catch(() => {});
          await billing.billRental(r.id, now);
          // It never served: give back everything billed for it.
          const fresh = await billing.getRental(r.id);
          if (fresh.billed_micros > 0)
            await billing.post({
              userId: r.user_id,
              amountMicros: fresh.billed_micros,
              kind: 'refund',
              ref: `refund:${r.id}`,
              memo: 'GPU never came up',
            });
          await billing.updateRental(r.id, {
            status: 'failed',
            ended_at: now,
            end_reason: 'did not boot; refunded',
            status_detail: s.detail ?? null,
          });
          out.ended++;
          continue;
        }
      }
      const b = await billing.billRental(r.id, now);
      out.billed += b.billed ?? 0;
      const balance = b.balance ?? (await billing.balanceMicros(r.user_id));
      const ended = Boolean(r.ends_at) && now >= new Date(r.ends_at);
      if (balance <= 0) {
        await finish({ ...r }, 'balance ran out');
        out.ended++;
      } else if (ended) {
        await finish({ ...r }, 'reached its end time');
        out.ended++;
      } else {
        lowUsers.set(r.user_id, balance);
      }
    } catch (e) {
      out.errors++;
      console.error(`[rentals] ${r.id}: ${e?.message ?? e}`);
    }
  }
  for (const [userId, balance] of lowUsers) await maybeNotifyLow(userId, balance).catch(() => {});
  return out;
}

async function maybeNotifyLow(userId, balance) {
  const s = await billing.settings(userId);
  if (balance > s.low_balance_micros) return;
  await emit(
    userId,
    'balance.low',
    { balance_usd: toUsd(balance), low_balance_usd: toUsd(s.low_balance_micros) },
    { subject: `account:${userId}` },
  ).catch(() => {});
  if (!s.notify_email) return;
  if (s.last_low_notice_at && Date.now() - new Date(s.last_low_notice_at).getTime() < 6 * 3_600_000)
    return;
  const user = await getUserById(userId);
  if (!user?.email || String(user.email).endsWith('.invalid')) return;
  const burn = await billing.liveBurnMicros(userId);
  await billing.markLowNotice(userId);
  await sendLowBalance({
    email: user.email,
    balanceUsd: toUsd(balance),
    hoursLeft: burn > 0 ? balance / burn : null,
    topupUrl: `${config.siteUrl}/gpus#topup`,
  }).catch((e) => console.warn(`[rentals] low-balance mail: ${e?.message ?? e}`));
}

let timer = null;
/**
 * Runs whenever the provider key is set, even with new rentals switched off:
 * it only touches rentals that are still live (bills them, ends them at zero
 * balance or end time, refunds what never booted), so nobody is left running
 * unbilled or billed for nothing after the move to c0mpute.com.
 */
export function startRentalWorker() {
  if (timer || !config.rentals.vastKey) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      // One worker at a time across processes.
      const [{ ok }] = await sql`select pg_try_advisory_lock(7420066) as ok`;
      if (!ok) return;
      try {
        const r = await tick();
        if (r.ended || r.errors)
          console.log(`[rentals] tick: ended ${r.ended}, errors ${r.errors}`);
      } finally {
        await sql`select pg_advisory_unlock(7420066)`;
      }
    } catch (e) {
      console.error(`[rentals] tick failed: ${e?.message ?? e}`);
    } finally {
      running = false;
    }
  }, config.rentals.tickSeconds * 1000);
}
export const stopRentalWorker = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

/** The public shape of a rental. */
export function rentalOut(r) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    status_detail: r.status_detail,
    provider: r.provider,
    gpu_name: r.gpu_name,
    num_gpus: r.num_gpus,
    gpu_ram_gb: r.gpu_ram_gb,
    location: r.location,
    image: r.image,
    disk_gb: r.disk_gb,
    price_usd_per_hour: toUsd(r.price_micros_per_hour),
    billed_usd: toUsd(r.billed_micros),
    ssh: r.ssh_host && r.ssh_port ? `ssh -p ${r.ssh_port} root@${r.ssh_host}` : null,
    public_ip: r.public_ip,
    ends_at: r.ends_at,
    auto_renew: r.auto_renew,
    created_at: r.created_at,
    ended_at: r.ended_at,
    end_reason: r.end_reason,
  };
}
