import { createMachineReporter } from '@profullstack/conversions/x402';
import { config } from '@r4ck/config';
import { jsonb, sql } from '@r4ck/db';

/**
 * What the crawl gateway sold and refused, for CrawlProof Stats. Reporting only: the
 * gateway has already decided and charged, and never waits for CrawlProof.
 *
 * The outbox is a table because a deploy replaces the container's disk. A batch keeps
 * its id until CrawlProof has taken it, so a retry, a restart or a second container
 * sending the same one is counted once.
 */
export const tableOutbox = {
  async add(event) {
    await sql`insert into conversions_outbox (event) values (${event}::jsonb)`;
  },
  async next(max) {
    const open =
      await sql`select batch_id from conversions_outbox where batch_id is not null order by id limit 1`;
    let id = open[0]?.batch_id;
    if (!id) {
      id = crypto.randomUUID();
      const mine = await sql`update conversions_outbox set batch_id = ${id}
        where id in (select id from conversions_outbox where batch_id is null order by id limit ${max} for update skip locked) returning id`;
      if (!mine.length) return null;
    }
    const rows = await sql`select event from conversions_outbox where batch_id = ${id} order by id`;
    return rows.length ? { id, events: rows.map((r) => jsonb(r.event)) } : null;
  },
  async done(id) {
    await sql`delete from conversions_outbox where batch_id = ${id}`;
  },
};

const { gatewayId, secret, baseUrl } = config.conversions;
/** Null until the secret is set: then nothing is stored and nothing is sent. */
export const reporter =
  secret.length >= 32
    ? createMachineReporter({
        gatewayId,
        secret,
        baseUrl,
        outbox: tableOutbox,
        gatewayVersion: 'node-0.24',
        onError: (err) => console.error('[conversions]', err?.message ?? err),
      })
    : null;
