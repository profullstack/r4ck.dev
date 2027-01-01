-- Gateway reports waiting to reach CrawlProof (Stats, Conversions, Machine sales).
-- A sale is written here before the buyer gets its pass, and the row goes once
-- CrawlProof has it. Holds no proof, pass token, wallet, address or user agent.
-- Undo: drop table conversions_outbox;
create table if not exists conversions_outbox (
  id bigserial primary key,
  event jsonb not null,
  batch_id text,
  created_at timestamptz not null default now()
);
create index if not exists conversions_outbox_batch on conversions_outbox (batch_id, id);
