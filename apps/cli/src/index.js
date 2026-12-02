import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * r4ck from the terminal, and for agents. Zero dependencies, Node 22+.
 * Every command is a thin call to the site's API; `--json` prints the
 * reply verbatim, otherwise a table a person can read. `r4ck mcp` bridges
 * stdio to the site's MCP endpoint so any client gets every tool.
 */
export const VERSION = '0.5.1';
const DEFAULT_API = process.env.R4CK_API ?? 'https://r4ck.dev';
const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'r4ck');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export const COMMANDS = [
  {
    name: 'search',
    usage:
      'search [sentence] [--kind vps,gpu] [--min-vcpu N] [--min-ram GB] [--max-price USD] [--country DE,NL] [--has api,cli] [--sort price|value|ram] [--per-provider N] [--limit N] [--page N|--offset N] [--facets]',
    help: 'Search every offer. A sentence is parsed; flags win over it.',
  },
  {
    name: 'cheapest',
    usage:
      'cheapest [sentence] [--min-vcpu N] [--min-ram GB] [--kind K] [--country C] [--per-provider N|--all] [--limit N] [--page N|--offset N]',
    help: 'The cheapest rows meeting a spec, across providers (2 per provider unless --per-provider N or --all).',
  },
  {
    name: 'get',
    usage: 'get <id>',
    help: 'One offer with provider, price history and similar rows.',
  },
  { name: 'compare', usage: 'compare <id> <id> [...]', help: 'Up to 20 offers side by side.' },
  { name: 'parse', usage: 'parse <sentence>', help: 'How a sentence is read, without running it.' },
  { name: 'facets', usage: 'facets [filters]', help: 'Every facet value with its count.' },
  {
    name: 'providers',
    usage: 'providers [--has api,cli] [--country DE] [--category vps] [--q name]',
    help: 'Providers and their automation.',
  },
  {
    name: 'provider',
    usage: 'provider <slug|domain>',
    help: 'One provider with every offer indexed for it.',
  },
  { name: 'deals', usage: 'deals', help: 'Hosting deals and stories.' },
  { name: 'stats', usage: 'stats', help: 'What is indexed and when it last synced.' },
  {
    name: 'login',
    usage: 'login [--paste | --key r4k_…]',
    help: 'Sign in from the browser (CoinPay, email or passkey) and store a key for this machine.',
  },
  { name: 'logout', usage: 'logout', help: 'Forget the stored key.' },
  { name: 'whoami', usage: 'whoami', help: 'The account behind the stored key.' },
  {
    name: 'saved',
    usage: 'saved [list|add <name> [filters]|rm <id>]',
    help: 'Saved searches on the account.',
  },
  {
    name: 'redeem',
    usage: 'redeem <CR-code>',
    help: 'Redeem a credit code for days of the pass on your account.',
  },
  { name: 'pass', usage: 'pass', help: 'When the pass on your account runs out, and its token.' },
  {
    name: 'invites',
    usage: 'invites [list|create [note]|revoke <id>]',
    help: 'Your scarce invites (both sides get pass days) and your link.',
  },
  {
    name: 'webhooks',
    usage:
      'webhooks [list|add <url> [--events a,b] [--description d]|update <id> [--url u] [--events a,b] [--on|--off]|rm <id>|test <id>|rotate <id>|secret <id>|deliveries [id]|retry <delivery>]',
    help: 'Signed webhooks for your account: offers matching a saved search, price drops, pass and key changes.',
  },
  {
    name: 'gpus',
    usage: 'gpus [--gpu "RTX 4090"] [--num-gpus N] [--max-usd-per-hour USD] [--min-gpu-ram-gb GB]',
    help: 'Live GPU offers, priced per hour (rent them on c0mpute.com).',
  },
  {
    name: 'rent',
    usage: 'rent [offer_id]',
    help: 'Where to rent a GPU: renting moved to c0mpute.com (prints the link, curl and MCP call).',
  },
  {
    name: 'rentals',
    usage: 'rentals [--live]',
    help: 'Your past r4ck rentals (new ones are on c0mpute.com).',
  },
  { name: 'stop', usage: 'stop <rental_id>', help: 'Stop a rental now (the box is destroyed).' },
  { name: 'balance', usage: 'balance', help: 'Your prepaid balance, burn rate and recent ledger.' },
  {
    name: 'topup',
    usage: 'topup <usd> [--x402 [--key-file f]]',
    help: 'Closed: GPU renting moved to c0mpute.com (top up there).',
  },
  {
    name: 'autopay',
    usage: 'autopay [--once] [--interval 60] [--key-file f]',
    help: 'Closed: GPU renting moved to c0mpute.com, so there is no r4ck balance to keep topped up.',
  },
  {
    name: 'open',
    usage: 'open <id|sentence>',
    help: 'Print the page URL for an offer or a search.',
  },
  {
    name: 'mcp',
    usage: 'mcp',
    help: 'Serve MCP over stdio, bridged to the site (for Claude Code and friends).',
  },
];

const LIST_FLAGS = ['kind', 'provider', 'country', 'has', 'ids', 'category', 'runtime'];

/* -------------------------------------------------------------- config -- */
async function readConfig() {
  try {
    return JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  } catch {
    return { api: DEFAULT_API, keys: {} };
  }
}
async function writeConfig(cfg) {
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
}

/* ------------------------------------------------------------- parsing -- */
export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const rawKey = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const key = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      let value = eq > 0 ? a.slice(eq + 1) : undefined;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          value = next;
          i++;
        } else value = true;
      }
      if (key.startsWith('no') && key.length > 2 && value === true)
        flags[key[2].toLowerCase() + key.slice(3)] = false;
      else flags[key] = value;
    } else positional.push(a);
  }
  return { flags, positional };
}

const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Flags → API query parameters. Lists stay comma separated. */
export function queryFrom(flags, sentence) {
  const p = new URLSearchParams();
  if (sentence) p.set('q', sentence);
  for (const [k, v] of Object.entries(flags)) {
    if (
      ['json', 'api', 'key', 'help', 'version', 'facets', 'urls', 'all', 'page'].includes(k) ||
      v === undefined ||
      v === false
    )
      continue;
    const name = snake(k);
    if (v === true) p.set(name, '1');
    else
      p.set(
        name,
        LIST_FLAGS.includes(name)
          ? String(v)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .join(',')
          : String(v),
      );
  }
  return p;
}

/** Rows per page the API answers with when no --limit is given. */
export const DEFAULT_LIMIT = { search: 25, cheapest: 10 };

/**
 * Paging and capping flags made concrete: --page N becomes an offset of
 * (N - 1) * limit, --all becomes per_provider=0 (no cap). Returns new flags.
 */
export function pagingFlags(cmd, flags) {
  const out = { ...flags };
  if (out.all === true) {
    out.perProvider = '0';
    delete out.all;
  }
  if (out.page !== undefined && out.page !== true) {
    const page = Math.max(1, Math.trunc(Number(out.page)) || 1);
    const limit = Number(out.limit) || DEFAULT_LIMIT[cmd] || 25;
    out.offset = String((page - 1) * limit);
  }
  delete out.page;
  return out;
}

const shellQuote = (s) =>
  /^[\w@%+=:,./-]+$/.test(s) ? s : `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * The exact command for the page after this one, or null on the last page.
 * --page when the offset sits on a page boundary, --offset otherwise.
 */
export function nextCommand(cmd, sentence, flags, r) {
  const shown = r.servers?.length ?? 0;
  const offset = Number(r.offset) || 0;
  const limit = Number(r.limit) || DEFAULT_LIMIT[cmd] || 25;
  if (!shown || offset + shown >= r.total) return null;
  const parts = ['r4ck', cmd];
  if (sentence) parts.push(shellQuote(sentence));
  for (const [k, v] of Object.entries(flags)) {
    if (['json', 'page', 'offset', 'help', 'version'].includes(k) || v === undefined) continue;
    if (v === false) parts.push(`--no-${kebab(k)}`);
    else if (v === true) parts.push(`--${kebab(k)}`);
    else parts.push(`--${kebab(k)}`, shellQuote(String(v)));
  }
  const nextOffset = offset + limit;
  if (nextOffset % limit === 0) parts.push('--page', String(nextOffset / limit + 1));
  else parts.push('--offset', String(nextOffset));
  return parts.join(' ');
}

/* -------------------------------------------------------------- client -- */
export function makeClient({ api, key, fetchImpl = fetch }) {
  const base = String(api ?? DEFAULT_API).replace(/\/$/, '');
  const headers = () => ({
    accept: 'application/json',
    'user-agent': `r4ck-cli/${VERSION}`,
    ...(key ? { authorization: `Bearer ${key}` } : {}),
  });
  async function send(method, path, body) {
    const r = await fetchImpl(`${base}${path}`, {
      method,
      headers: { ...headers(), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!r.ok) {
      const err = new Error(data?.error ?? `${r.status} from ${path}`);
      err.status = r.status;
      err.body = data;
      throw err;
    }
    return data;
  }
  return {
    base,
    key,
    get: (p) => send('GET', p),
    post: (p, b) => send('POST', p, b),
    del: (p) => send('DELETE', p),
    send,
  };
}

/* --------------------------------------------------------------- output -- */
const money = (n) =>
  n === null || n === undefined
    ? ''
    : `$${Number(n) < 10 ? Number(n).toFixed(2) : Math.round(Number(n)).toLocaleString()}`;
const pad = (s, n, right = false) => {
  const t = String(s ?? '');
  const w = [...t].length;
  return w >= n ? t : right ? ' '.repeat(n - w) + t : t + ' '.repeat(n - w);
};
export function table(rows, cols) {
  const widths = cols.map((c) =>
    Math.max([...c.label].length, ...rows.map((r) => [...String(c.get(r) ?? '')].length)),
  );
  const line = (cells) => cells.map((v, i) => pad(v, widths[i], cols[i].right)).join('  ');
  return [
    line(cols.map((c) => c.label)),
    line(widths.map((w) => '─'.repeat(w))),
    ...rows.map((r) => line(cols.map((c) => c.get(r)))),
  ].join('\n');
}
const SERVER_COLS = [
  { label: 'id', get: (s) => s.id, right: true },
  { label: 'provider', get: (s) => s.provider.name },
  { label: 'name', get: (s) => s.name.slice(0, 34) },
  { label: 'kind', get: (s) => s.kind },
  { label: 'vcpu', get: (s) => s.compute.vcpu ?? '', right: true },
  {
    label: 'ram',
    get: (s) => (s.compute.ram_gb === null ? '' : `${s.compute.ram_gb}G`),
    right: true,
  },
  {
    label: 'disk',
    get: (s) => (s.storage.disk_gb === null ? '' : `${Math.round(s.storage.disk_gb)}G`),
    right: true,
  },
  { label: 'gpu', get: (s) => s.compute.gpu?.model ?? '' },
  {
    label: 'where',
    get: (s) =>
      s.location.countries
        .slice(0, 4)
        .map((c) => c.code)
        .join(' '),
  },
  { label: 'usd/mo', get: (s) => money(s.price.monthly_usd), right: true },
  {
    label: 'billed',
    get: (s) =>
      s.price.amount === null
        ? ''
        : `${s.price.amount} ${s.price.currency}/${s.price.interval ?? '?'}`,
  },
];
const PROVIDER_COLS = [
  { label: 'slug', get: (p) => p.slug },
  { label: 'name', get: (p) => p.name.slice(0, 28) },
  { label: 'hq', get: (p) => p.country?.code ?? '' },
  { label: 'automation', get: (p) => p.automation.join(',') },
  { label: 'offers', get: (p) => p.servers ?? '', right: true },
  { label: 'from', get: (p) => money(p.from_usd), right: true },
  { label: 'site', get: (p) => p.domain ?? '' },
];

const OFFER_COLS = [
  { label: 'offer', get: (o) => o.offer_id, right: true },
  { label: 'gpu', get: (o) => `${o.num_gpus > 1 ? `${o.num_gpus}x ` : ''}${o.gpu_name}` },
  { label: 'vram', get: (o) => (o.gpu_ram_gb ? `${o.gpu_ram_gb}G` : ''), right: true },
  { label: 'ram', get: (o) => (o.cpu_ram_gb ? `${Math.round(o.cpu_ram_gb)}G` : ''), right: true },
  { label: 'where', get: (o) => o.location ?? '' },
  { label: 'usd/h', get: (o) => `$${o.price_usd_per_hour.toFixed(3)}`, right: true },
];
const RENTAL_COLS = [
  { label: 'id', get: (r) => r.id },
  { label: 'gpu', get: (r) => r.gpu_name },
  { label: 'status', get: (r) => r.status },
  { label: 'usd/h', get: (r) => `$${r.price_usd_per_hour.toFixed(3)}`, right: true },
  { label: 'billed', get: (r) => `$${r.billed_usd.toFixed(3)}`, right: true },
  {
    label: 'ssh',
    get: (r) => r.ssh ?? (r.status === 'creating' ? 'booting' : (r.end_reason ?? '')),
  },
];
const burnLine = (r) =>
  `balance $${r.balance_usd.toFixed(2)}${r.burn_usd_per_hour ? ` · burning $${r.burn_usd_per_hour.toFixed(3)}/h · ~${r.hours_left.toFixed(1)} h left` : ''}`;

/* ------------------------------------------------------ c0mpute hand-off -- */
const closedTopups = (client) =>
  [
    'r4ck top-ups are closed: GPU renting moved to c0mpute.com, so add funds there.',
    `  ${C0MPUTE_RENT}`,
    `Your r4ck balance and history stay readable: r4ck balance (${client.base}/gpus).`,
  ].join('\n');

export const C0MPUTE_RENT = 'https://c0mpute.com/rent/gpu';
export const C0MPUTE_RENT_API = 'https://c0mpute.com/api/v1/gpus/rentals';

/** A r4ck offer id is a Vast bundle id; c0mpute ids carry the provider ("vast:123", "thunder:h100_x1"). */
export function c0mputeOffer(id) {
  const s = String(id ?? '').trim();
  if (!s) return null;
  return s.includes(':') ? s : `vast:${s}`;
}

/** What `r4ck rent` prints: renting is on c0mpute.com. */
export function rentHandoff(id) {
  const offer = c0mputeOffer(id);
  const page = offer ? `${C0MPUTE_RENT}?offer=${encodeURIComponent(offer)}` : C0MPUTE_RENT;
  const body = JSON.stringify({
    offer_id: offer ?? 'vast:<offer id>',
    ssh_key: 'ssh-ed25519 AAAA...',
    hours: 4,
  });
  return {
    rent_at: page,
    api: C0MPUTE_RENT_API,
    curl: `curl -s ${C0MPUTE_RENT_API} -H 'authorization: Bearer <c0mpute key>' -H 'content-type: application/json' -d '${body}'`,
    mcp: { server: 'https://c0mpute.com/api/mcp', tool: 'rent_gpu', arguments: JSON.parse(body) },
    text: [
      'GPU renting moved to c0mpute.com (Vast.ai and Thunder Compute, by the hour).',
      '',
      `  open   ${page}`,
      `  curl   curl -s ${C0MPUTE_RENT_API} \\`,
      `           -H 'authorization: Bearer <c0mpute key>' -H 'content-type: application/json' \\`,
      `           -d '${body}'`,
      `  mcp    rent_gpu on https://c0mpute.com/api/mcp  ${body}`,
      '',
      'r4ck still finds the offer: `r4ck gpus` lists live Vast offers with their ids.',
    ].join('\n'),
  };
}

/**
 * RFC 8628 device login: show a code, the person approves it at r4ck.dev/device
 * (signed in with CoinPay, an email link or a passkey), and an r4k_ key comes back.
 */
export async function deviceLogin({ client, stderr, sleep }) {
  const d = await client.post('/api/v1/device/code', { client_name: `r4ck CLI ${VERSION}` });
  stderr.write(
    `Open ${d.verification_uri_complete}\nand approve the code ${d.user_code} (sign in with CoinPay if asked).\n`,
  );
  const wait = (ms) => new Promise((r) => setTimeout(r, sleep === undefined ? ms : Number(sleep)));
  let every = (d.interval ?? 5) * 1000;
  const until = Date.now() + (d.expires_in ?? 600) * 1000;
  while (Date.now() < until) {
    await wait(every);
    try {
      const t = await client.post('/api/v1/device/token', { device_code: d.device_code });
      return t.access_token;
    } catch (err) {
      const code = err.body?.error;
      if (code === 'authorization_pending') continue;
      if (code === 'slow_down') {
        every += 5000;
        continue;
      }
      if (code === 'access_denied') throw new Error('login denied in the browser');
      if (code === 'expired_token') break;
      throw err;
    }
  }
  throw new Error('the code expired before it was approved; run `r4ck login` again');
}

/**
 * Pay a balance top-up over x402 with the account's OWN key (a CoinPay agent
 * wallet): @profullstack/x402-client signs an EIP-3009 USDC transfer here; the
 * key never leaves this machine, and CoinPay enforces the agent's caps.
 */
export async function payTopup({ client, usd, flags = {}, fetchImpl = fetch, lib = null }) {
  let x402 = lib;
  if (!x402) {
    try {
      x402 = await import('@profullstack/x402-client');
    } catch {
      throw new Error(
        'x402 payments need @profullstack/x402-client: npm i -g @profullstack/x402-client',
      );
    }
  }
  let key = process.env.X402_PRIVATE_KEY;
  if (flags.keyFile) key = (await readFile(String(flags.keyFile), 'utf8')).trim();
  if (!key)
    throw new Error('set X402_PRIVATE_KEY (your CoinPay agent wallet key) or pass --key-file');
  const payer = x402.createClient({
    key,
    maxUsd: usd + 0.01,
    budgetUsd: usd + 0.01,
    fetch: fetchImpl,
    userAgent: `r4ck-cli/${VERSION}`,
  });
  const r = await payer.pay(`${client.base}/api/v1/balance/topup?usd=${usd}`, {
    init: { method: 'POST', headers: { authorization: `Bearer ${client.key}` } },
  });
  if (r.status !== 200)
    throw new Error(`top-up answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  return r;
}

export function printSearch(r, { facets = false, next = null } = {}) {
  const out = [];
  if (r.understood?.length) out.push(`understood: ${r.understood.join(', ')}`);
  if (r.chips?.length) out.push(`filters: ${r.chips.map((c) => c.label).join(' · ')}`);
  if (r.per_provider)
    out.push(
      `at most ${r.per_provider} per provider: ${r.total.toLocaleString()} of ${Number(r.matched ?? r.total).toLocaleString()} matching offers (--all for every row)`,
    );
  out.push(
    `${r.total.toLocaleString()} offers${r.total > r.servers.length ? `, showing ${r.servers.length ? `${r.offset + 1}-${r.offset + r.servers.length}` : `none past ${r.offset}`}` : ''}\n`,
  );
  out.push(r.servers.length ? table(r.servers, SERVER_COLS) : '(nothing matched)');
  if (facets && r.facets) {
    out.push('');
    for (const [name, values] of Object.entries(r.facets))
      out.push(
        `${name}: ${values
          .slice(0, 8)
          .map((v) => `${v.label ?? v.value} (${v.count})`)
          .join(', ')}`,
      );
  }
  if (r.agent?.url) out.push(`\napi: ${r.agent.url}`);
  if (next) out.push(`next: ${next}`);
  return out.join('\n');
}

const help = () =>
  [
    `r4ck ${VERSION}: the server search engine built for agents`,
    '',
    'Usage: r4ck <command> [options]',
    '',
    ...COMMANDS.map((c) => `  ${pad(c.usage, 60)}  ${c.help}`),
    '',
    'Global: --json  --api <url>  --key <r4k_…>  --help  --version',
    `Config: ${CONFIG_FILE}  (R4CK_KEY / R4CK_API override)`,
  ].join('\n');

/* ----------------------------------------------------------------- run -- */
export async function run(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    stdin = process.stdin,
    fetchImpl = fetch,
  } = {},
) {
  const { flags, positional } = parseArgs(argv);
  const [cmd, ...rest] = positional;
  const cfg = await readConfig();
  const api = flags.api ?? process.env.R4CK_API ?? cfg.api ?? DEFAULT_API;
  const key = flags.key ?? cfg.keys?.[api] ?? process.env.R4CK_KEY ?? null;
  const client = makeClient({ api, key, fetchImpl });
  const json = (v) => {
    stdout.write(`${JSON.stringify(v, null, 2)}\n`);
  };
  const say = (s) => {
    stdout.write(`${s}\n`);
  };
  if (flags.version) return say(VERSION);
  if (!cmd || flags.help || cmd === 'help') return say(help());

  switch (cmd) {
    case 'search':
    case 'cheapest': {
      const sentence = rest.join(' ').trim() || undefined;
      const q = queryFrom(pagingFlags(cmd, flags), sentence);
      const r = await client.get(`/api/v1/${cmd}?${q}`);
      return flags.json
        ? json(r)
        : say(
            printSearch(r, {
              facets: Boolean(flags.facets),
              next: nextCommand(cmd, sentence, flags, r),
            }),
          );
    }
    case 'parse': {
      const r = await client.get(`/api/v1/parse?q=${encodeURIComponent(rest.join(' '))}`);
      return flags.json
        ? json(r)
        : say(
            `${r.chips.map((c) => c.label).join(' · ') || '(nothing understood)'}${r.rest ? `\ntext search: ${r.rest}` : ''}\n${r.agent.url}`,
          );
    }
    case 'get': {
      if (!rest[0]) throw new Error('usage: r4ck get <id>');
      const r = await client.get(`/api/v1/servers/${encodeURIComponent(rest[0])}`);
      if (flags.json) return json(r);
      const s = r.server;
      say(`${s.provider.name} ${s.name}  [${s.kind}]`);
      say(table([s], SERVER_COLS.slice(4)));
      say(
        `price: ${s.price.amount ?? '?'} ${s.price.currency ?? ''}/${s.price.interval ?? '?'}${s.price.monthly_usd !== null ? `  ≈ ${money(s.price.monthly_usd)}/mo` : ''}`,
      );
      if (s.url) say(`order: ${s.url}`);
      say(`page:  ${s.page}`);
      if (r.similar?.length) say(`\nsimilar:\n${table(r.similar, SERVER_COLS)}`);
      return;
    }
    case 'compare': {
      const ids = rest.flatMap((x) => x.split(',')).filter(Boolean);
      if (!ids.length) throw new Error('usage: r4ck compare <id> <id> ...');
      const r = await client.get(`/api/v1/compare?ids=${ids.join(',')}`);
      return flags.json ? json(r) : say(`${table(r.servers, SERVER_COLS)}\n\n${r.agent.html}`);
    }
    case 'facets': {
      const r = await client.get(`/api/v1/facets?${queryFrom(flags, rest.join(' ') || undefined)}`);
      if (flags.json) return json(r);
      for (const [name, values] of Object.entries(r.facets))
        say(
          `${name}: ${values
            .slice(0, 12)
            .map((v) => `${v.label ?? v.value} (${v.count})`)
            .join(', ')}`,
        );
      return;
    }
    case 'providers': {
      const r = await client.get(
        `/api/v1/providers?${queryFrom(flags, undefined)}${rest.length ? `&q=${encodeURIComponent(rest.join(' '))}` : ''}`,
      );
      return flags.json
        ? json(r)
        : say(`${r.total} providers\n\n${table(r.providers, PROVIDER_COLS)}`);
    }
    case 'provider': {
      if (!rest[0]) throw new Error('usage: r4ck provider <slug>');
      const r = await client.get(`/api/v1/providers/${encodeURIComponent(rest[0])}`);
      if (flags.json) return json(r);
      const p = r.provider;
      say(
        `${p.name}  ${p.domain ?? ''}  ${p.country?.code ?? ''}  automation: ${p.automation.join(',') || 'none'}`,
      );
      if (p.summary) say(p.summary);
      say(`\n${r.servers.length} offers\n${table(r.servers, SERVER_COLS)}`);
      return;
    }
    case 'deals': {
      const r = await client.get('/api/v1/deals');
      return flags.json
        ? json(r)
        : say(r.deals.map((d) => `[${d.kind}] ${d.title}\n  ${d.url}`).join('\n'));
    }
    case 'stats': {
      const r = await client.get('/api/v1/stats');
      return flags.json
        ? json(r)
        : say(
            Object.entries(r)
              .map(([k, v]) => `${pad(k, 18)} ${v}`)
              .join('\n'),
          );
    }
    case 'login': {
      let k = flags.key;
      if (!k && !flags.paste)
        k = await deviceLogin({
          client: makeClient({ api, fetchImpl }),
          stderr,
          sleep: flags.sleep,
        });
      if (!k) {
        const rl = createInterface({ input: stdin, output: stderr });
        k = await new Promise((res) =>
          rl.question(`Paste an API key from ${api}/settings: `, (a) => {
            rl.close();
            res(a.trim());
          }),
        );
      }
      if (!/^r4k_[0-9a-f]{16,}$/i.test(k)) throw new Error('that does not look like an r4k_ key');
      const me = await makeClient({ api, key: k, fetchImpl }).get('/api/v1/me');
      cfg.api = api;
      cfg.keys = { ...(cfg.keys ?? {}), [api]: k };
      await writeConfig(cfg);
      return say(
        `Signed in as ${String(me.email).endsWith('.invalid') ? 'your CoinPay account' : me.email}. Key stored in ${CONFIG_FILE}.`,
      );
    }
    case 'logout': {
      delete cfg.keys?.[api];
      await writeConfig(cfg);
      return say('Key forgotten.');
    }
    case 'whoami': {
      const r = await client.get('/api/v1/me');
      return flags.json
        ? json(r)
        : say(`${r.email} (${r.plan}) · ${r.keys.length} keys · ${r.saved.length} saved searches`);
    }
    case 'saved': {
      const [sub = 'list', ...more] = rest;
      if (sub === 'list') {
        const r = await client.get('/api/v1/saved');
        return flags.json
          ? json(r)
          : say(
              r.saved.length
                ? r.saved.map((s) => `${s.id}  ${s.name}\n  ${s.cli}`).join('\n')
                : 'nothing saved',
            );
      }
      if (sub === 'add') {
        const name = more[0];
        const q = Object.fromEntries(queryFrom(flags, more.slice(1).join(' ') || undefined));
        const r = await client.post('/api/v1/saved', { name, query: q });
        return flags.json ? json(r) : say(`saved ${r.saved.id}: ${r.saved.name}`);
      }
      if (sub === 'rm') {
        await client.del(`/api/v1/saved/${encodeURIComponent(more[0] ?? '')}`);
        return say('removed');
      }
      throw new Error('usage: r4ck saved [list|add <name> [filters]|rm <id>]');
    }
    case 'redeem': {
      if (!rest[0]) throw new Error('usage: r4ck redeem <code>');
      const r = await client.post('/api/v1/credits/redeem', { code: rest.join(' ') });
      return flags.json
        ? json(r)
        : say(`Redeemed: ${r.days} days of pass. Unmetered until ${r.pass_until}.`);
    }
    case 'pass': {
      const r = await client.get('/api/v1/pass');
      if (flags.json) return json(r);
      return say(
        r.until
          ? `pass until ${r.until}${r.token ? `\n${r.header}: ${r.token}` : ''}`
          : `no pass on this account (buy one at ${client.base}/crawl or redeem a code)`,
      );
    }
    case 'invites': {
      const [sub = 'list', ...more] = rest;
      if (sub === 'list') {
        const r = await client.get('/api/v1/invites');
        if (flags.json) return json(r);
        say(`${r.quota.left} of ${r.quota.total} invites left; ${r.bonus_days} pass days each`);
        if (!r.can_send) say(r.why_not);
        for (const i of r.invites) say(`${i.id}  ${i.status}  ${i.note}`);
        return say(`your link: ${r.affiliate.url}`);
      }
      if (sub === 'create') {
        const r = await client.post('/api/v1/invites', { note: more.join(' ') });
        return flags.json ? json(r) : say(r.invite.url);
      }
      if (sub === 'revoke') {
        await client.post(`/api/v1/invites/${encodeURIComponent(more[0] ?? '')}/revoke`);
        return say('withdrawn');
      }
      throw new Error('usage: r4ck invites [list|create [note]|revoke <id>]');
    }
    case 'webhook':
    case 'webhooks': {
      const [sub = 'list', id, ...more] = rest;
      const root = '/api/v1/webhooks';
      const at = (suffix = '') => {
        if (!id) throw new Error(`usage: r4ck webhooks ${sub} <id>  (r4ck webhooks lists them)`);
        return `${root}/${encodeURIComponent(id)}${suffix}`;
      };
      const events = () =>
        typeof flags.events === 'string'
          ? flags.events
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
          : undefined;
      const out = (r, line) => (flags.json ? json(r) : say(line(r)));
      switch (sub) {
        case 'list':
        case 'ls':
          return out(await client.get(root), (r) =>
            [
              ...(r.endpoints.length
                ? r.endpoints.map(
                    (e) =>
                      `${e.id}  ${e.enabled ? 'on ' : 'off'}  ${e.url}  [${e.events.join(',')}]${e.failures ? `  ${e.failures} failures` : ''}`,
                  )
                : ['no webhooks yet']),
              `events: ${(r.event_types ?? []).join(', ')}`,
            ].join('\n'),
          );
        case 'add': {
          if (!id) throw new Error('usage: r4ck webhooks add <https url> [--events a,b]');
          const r = await client.post(root, {
            url: id,
            events: events(),
            description: typeof flags.description === 'string' ? flags.description : more.join(' '),
          });
          return out(
            r,
            (x) => `${x.endpoint.id}  ${x.endpoint.url}\nsigning secret (shown once): ${x.secret}`,
          );
        }
        case 'update': {
          const patch = {};
          if (typeof flags.url === 'string') patch.url = flags.url;
          if (events()) patch.events = events();
          if (typeof flags.description === 'string') patch.description = flags.description;
          if (flags.on === true) patch.enabled = true;
          if (flags.off === true) patch.enabled = false;
          const r = await client.send('PATCH', at(), patch);
          return out(r, (x) => `${x.id ?? id} updated`);
        }
        case 'rm':
        case 'remove':
          await client.del(at());
          return say('removed');
        case 'test':
          return out(await client.post(at('/test')), (r) =>
            r.ok ? `delivered (HTTP ${r.status})` : `failed: ${r.status ?? r.error}`,
          );
        case 'rotate':
          return out(await client.post(at('/rotate')), (r) => `new signing secret: ${r.secret}`);
        case 'secret':
          return out(await client.get(at('/secret')), (r) => r.secret);
        case 'deliveries': {
          const r = await client.get(id ? at('/deliveries') : `${root}/deliveries`);
          return out(r, (x) =>
            (x.deliveries ?? []).length
              ? x.deliveries
                  .map(
                    (d) =>
                      `${d.id}  ${d.event_type}  ${d.status}  ${d.attempts}x${d.last_status ? `  HTTP ${d.last_status}` : ''}${d.last_error ? `  ${d.last_error}` : ''}`,
                  )
                  .join('\n')
              : 'no deliveries yet',
          );
        }
        case 'retry':
          if (!id) throw new Error('usage: r4ck webhooks retry <delivery id>');
          return out(
            await client.post(`${root}/deliveries/${encodeURIComponent(id)}/retry`),
            (d) => `${d.id ?? id} queued again`,
          );
        default:
          throw new Error(`webhooks: unknown subcommand ${sub}`);
      }
    }
    case 'gpus': {
      const r = await client.get(`/api/v1/gpus/offers?${queryFrom(flags)}`);
      if (flags.json) return json(r);
      return say(
        r.offers.length
          ? `${table(r.offers, OFFER_COLS)}\n\nRent one on c0mpute.com: r4ck rent <offer>, or ${C0MPUTE_RENT}?offer=vast:<offer>`
          : '(no offer matches right now)',
      );
    }
    case 'rent': {
      // Renting moved to c0mpute.com: say where and how, and succeed.
      const h = rentHandoff(rest[0] ?? flags.offer);
      if (flags.json) {
        const { text, ...out } = h;
        return json(out);
      }
      return say(h.text);
    }
    case 'rentals': {
      const r = await client.get(`/api/v1/rentals${flags.live ? '?live=1' : ''}`);
      if (flags.json) return json(r);
      return say(
        `${r.rentals.length ? table(r.rentals, RENTAL_COLS) : '(no rentals)'}\n\n${burnLine(r)}`,
      );
    }
    case 'stop': {
      if (!rest[0]) throw new Error('stop <rental_id>');
      const r = await client.del(`/api/v1/rentals/${encodeURIComponent(rest[0])}`);
      return flags.json
        ? json(r)
        : say(
            `${r.rental.id}: ${r.rental.status}${r.rental.end_reason ? ` (${r.rental.end_reason})` : ''}`,
          );
    }
    case 'balance': {
      const r = await client.get('/api/v1/balance');
      if (flags.json) return json(r);
      return say(
        [
          burnLine(r),
          `autopay: top up $${r.autopay.topup_usd} when under $${r.autopay.low_balance_usd}, at most $${r.autopay.max_topup_per_day_usd}/day (${client.base}/gpus#autopay)`,
          '',
          ...r.ledger.map(
            (l) =>
              `${String(l.created_at).slice(0, 16)}  ${pad((l.amount_usd >= 0 ? '+' : '') + l.amount_usd.toFixed(4), 10, true)}  ${l.memo ?? l.kind}`,
          ),
        ].join('\n'),
      );
    }
    case 'topup':
    case 'autopay':
      // Renting moved to c0mpute.com; r4ck takes no new money. payTopup stays for old servers.
      return say(closedTopups(client));
    case 'open': {
      if (/^\d+$/.test(rest[0] ?? '')) return say(`${client.base}/servers/${rest[0]}`);
      return say(`${client.base}/servers?${queryFrom(flags, rest.join(' ') || undefined)}`);
    }
    case 'mcp':
      return serveMcp({ client, stdin, stdout, fetchImpl });
    default:
      stderr.write(`Unknown command: ${cmd}\n\n${help()}\n`);
      return 2;
  }
}

/**
 * stdio ↔ HTTP bridge: each newline-delimited JSON-RPC message is POSTed to
 * the site's /mcp with the stored key; the answer is written back. Nothing
 * about the tools is duplicated here, so the CLI never lags the server.
 */
export async function serveMcp({ client, stdin, stdout, fetchImpl = fetch }) {
  const rl = createInterface({ input: stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of rl) {
    const text = line.trim();
    if (!text) continue;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      continue;
    }
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': `r4ck-cli/${VERSION}`,
    };
    if (client.key) headers.authorization = `Bearer ${client.key}`;
    const version = msg?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
    if (version) {
      headers['mcp-protocol-version'] = version;
      headers['mcp-method'] = msg.method;
      const name = msg.params?.name ?? msg.params?.uri;
      if (name) headers['mcp-name'] = name;
    }
    try {
      const r = await fetchImpl(`${client.base}/mcp`, { method: 'POST', headers, body: text });
      if (r.status === 202) continue;
      const body = await r.text();
      if (body.trim()) stdout.write(`${body.trim()}\n`);
    } catch (err) {
      if ('id' in msg)
        stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `bridge: ${err.message}` } })}\n`,
        );
    }
  }
}
