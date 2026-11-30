-- GPU rentals paid from a prepaid USD balance (2026-11-30).
--
-- Money is integer micro-dollars (1e-6 USD) everywhere: hourly GPU prices are
-- fractions of a cent per minute, and floats drift.

-- Device authorization (RFC 8628 shape) for `r4ck login`: the CLI asks for a
-- code, the person approves it in a signed-in browser, the CLI collects an r4k_ key.
create table if not exists device_codes (
  device_hash bytea primary key,
  user_code text not null unique,
  client_name text not null default 'r4ck-cli',
  user_id uuid references users (id) on delete cascade,
  approved_at timestamptz,
  denied_at timestamptz,
  consumed_at timestamptz,
  last_poll_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists device_codes_expires on device_codes (expires_at);

-- The balance is the sum of the ledger. `ref` makes every credit and debit
-- idempotent: a webhook delivered twice, a settle retried, a billing tick run
-- by two workers all collapse to one row.
create table if not exists balance_ledger (
  id bigserial primary key,
  user_id uuid not null references users (id) on delete cascade,
  amount_micros bigint not null,
  kind text not null check (kind in ('checkout', 'x402', 'rental', 'refund', 'grant', 'adjust')),
  ref text not null unique,
  memo text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists balance_ledger_user on balance_ledger (user_id, created_at desc);

-- CoinPay hosted checkouts we created, so a webhook credits the amount WE
-- asked for, never the amount a payload claims.
create table if not exists balance_checkouts (
  session_id text primary key,
  user_id uuid not null references users (id) on delete cascade,
  amount_micros bigint not null check (amount_micros > 0),
  status text not null default 'open',
  url text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists balance_checkouts_user on balance_checkouts (user_id, created_at desc);

-- Per-account settings for paying automatically. r4ck never holds a wallet key:
-- auto top-up is done by the account's own x402 payer (`r4ck autopay`), these
-- are the thresholds it reads, and low-balance mail is sent from here.
create table if not exists balance_settings (
  user_id uuid primary key references users (id) on delete cascade,
  low_balance_micros bigint not null default 2000000,
  topup_micros bigint not null default 10000000,
  max_topup_per_day_micros bigint not null default 50000000,
  notify_email boolean not null default true,
  last_low_notice_at timestamptz,
  updated_at timestamptz not null default now()
);

-- A GPU rented on the house provider account and sold to the account by the
-- minute. cost = what the provider charges us, price = what the account pays.
create table if not exists rentals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  provider text not null default 'vast',
  offer_id text,
  instance_id text,
  gpu_name text not null,
  num_gpus int not null default 1,
  gpu_ram_gb numeric,
  location text,
  image text not null,
  disk_gb int not null,
  cost_micros_per_hour bigint not null check (cost_micros_per_hour > 0),
  price_micros_per_hour bigint not null check (price_micros_per_hour >= cost_micros_per_hour),
  -- creating -> running -> stopping -> ended; failed when the provider refused.
  status text not null default 'creating'
    check (status in ('creating', 'running', 'stopping', 'ended', 'failed')),
  status_detail text,
  ssh_host text,
  ssh_port int,
  public_ip text,
  -- When billing reaches this, the rental ends even with money left (null = run until stopped or broke).
  ends_at timestamptz,
  auto_renew boolean not null default true,
  billed_until timestamptz not null default now(),
  billed_micros bigint not null default 0,
  ended_at timestamptz,
  end_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists rentals_user on rentals (user_id, created_at desc);
create index if not exists rentals_live on rentals (status) where status in ('creating', 'running', 'stopping');
