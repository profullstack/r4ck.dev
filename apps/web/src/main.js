import { config } from '@r4ck/config';
import { close as closeDb, healthcheck } from '@r4ck/db';
import { migrate } from '@r4ck/db/migrate';
import { buildDaemon } from '@r4ck/sync/daemon';
import { app } from './app.js';
import { startRentalWorker, stopRentalWorker } from './lib/rentals.js';
import { hooks, notifyWatchers } from './lib/webhooks.js';

/** One process, one container. ROLES decides what runs: web, worker, or both. */
try {
  await migrate();
} catch (err) {
  console.error(`[boot] cannot migrate: ${err?.message ?? err}. Check DATABASE_URL.`);
  throw err;
}
if (!(await healthcheck())) throw new Error('database healthcheck failed at boot');

// The worker role is the updater daemon (@profullstack/scraper-daemon), see packages/sync/src/daemon.js.
let daemon = null;
if (config.roles.includes('worker') && config.nichedb.syncOnBoot)
  daemon = buildDaemon({ onChanges: (changes) => notifyWatchers(changes) }).start();

// GPU rentals: bill by the minute, destroy what the balance cannot pay for (one worker across processes).
if (config.roles.includes('worker')) startRentalWorker();

// Customer webhooks: drain the outbox (SKIP LOCKED, so any number of processes may).
hooks().start();

let server = null;
if (config.roles.includes('web')) {
  server = Bun.serve({ port: config.port, hostname: '::', fetch: app.fetch, idleTimeout: 120 });
  console.log(
    `[web] ${config.siteName} listening on :${config.port} (${config.roles.join(',')}) at ${config.siteUrl}`,
  );
}

async function shutdown(signal) {
  console.log(`[boot] ${signal}, draining`);
  server?.stop(true);
  hooks().stop();
  stopRentalWorker();
  await daemon?.stop({ graceMs: 5_000 });
  await closeDb().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
