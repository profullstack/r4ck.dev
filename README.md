# r4ck.dev

**The server search engine built for agents.** Every VPS, cloud instance, bare metal box, GPU node, PaaS and shared plan for sale, mirrored from the [NicheDB hosting collection](https://nichedb.dev/c/hosting), normalised to [OpenServer](https://logicsrc.com/docs/openserver) offers, and searchable by spec, price and place.

One vocabulary everywhere: the page, `/api/v1/search`, the `r4ck` CLI and the MCP tools take the same parameters. A URL copied from the address bar runs as a curl. Every result page carries its own JSON, curl, CLI and MCP form.

```
r4ck search "2 vcpu 4gb under $10 in eu"
curl -s 'https://r4ck.dev/api/v1/search?q=h100+gpu+hourly' -H 'accept: application/json'
claude mcp add r4ck -- r4ck mcp
```

## Renting a GPU: on c0mpute.com

r4ck is the search engine; it does not rent. GPU rows from Vast.ai and Thunder Compute carry a `rent_url` (and a "Rent by the hour on c0mpute.com" button) that opens the offer on [c0mpute.com/rent/gpu](https://c0mpute.com/rent/gpu); `/gpus` lists live Vast offers with a Rent button per row that does the same. Agents rent with `POST https://c0mpute.com/api/v1/gpus/rentals` (`{"offer_id":"vast:<id>"|"thunder:<spec>","ssh_key":"..."}`) or the `rent_gpu` MCP tool on `https://c0mpute.com/api/mcp`. r4ck's old rent endpoints answer `410 Gone` with `{error, rent_at, api}`; `r4ck rent` prints the same hand-off.

r4ck's own prepaid rentals are switched off (`RENTALS_ENABLED`, default off). Balances, ledgers and any rental still running stay readable and stoppable, and the billing worker keeps billing and ending live rentals while `VAST_API_KEY` is set.

## What is in the box

| Surface | Where |
| --- | --- |
| Web + PWA (mobile first, installable, offline shell) | `apps/web` (Bun + Hono JSX, no framework, no build step for CSS) |
| JSON API | `/api/v1/*`, documented at `/docs/api` and `/llms.txt` |
| MCP server (stateless Streamable HTTP, both protocol eras) | `/mcp`, descriptor at `/.well-known/openmcp.json` |
| CLI + stdio MCP bridge | `apps/cli` → `@profullstack/r4ck` on npm |
| Desktop shell (Electron, CLI bundled) | `apps/desktop` |
| Agent skill | `/skill.md` |

Access: read free (300 API requests an hour, 50 rows a page); a free key (magic link or passkey sign-in, 6,000 an hour, 200 rows, CSV export, saved searches); an x402 pass ($1 a day, no allowance) bought at `/crawl` with any x402 client. Going over an allowance answers `402` with the offer, never a bare `429`. Training crawlers pay the same pass on every page.

## Install the CLI

```
curl -fsSL https://r4ck.dev/install.sh | sh
```

Uses bun if you have it, otherwise npm on Node 22 or later, and installs into `~/.local` rather than asking for sudo. Or `npm i -g @profullstack/r4ck`.

## Run it

```
cp .env.example .env            # DATABASE_URL, SITE_URL at least
bun install
bun run migrate
bun run sync --snapshot         # seed from the shipped snapshot (packages/sync/data), instant
bun run sync --full             # or walk nichedb.dev itself (minutes; it is slow upstream)
bun run dev                     # http://localhost:3000
bun test                        # needs DATABASE_URL; the api test seeds and cleans its own rows
```

`bun run sync --file snapshot.json` seeds from a saved `/api/v1/items` dump. The worker then keeps up with nichedb.dev on its own: every `SYNC_MINUTES` (15) it reads the 200 most recently updated rows in the collection, and once every `SYNC_WALK_HOURS` (24) it walks the whole collection by id, `SYNC_BUDGET_MS` (8 minutes) at a time, resuming from a saved cursor until it is done. nichedb's items API takes 30 to 90 seconds a page and its `since=` filter does not return, which is why the sync is shaped this way. ECB rates refresh daily.

## Layout

```
apps/web        routes, views (JSX), lib (gate, mcp, service, llms), public (styles, app.js, sw.js, fonts, icons)
apps/cli        zero-dependency Node CLI, published as @profullstack/r4ck
apps/desktop    Electron shell
packages/config every env var, read once
packages/core   query parser, facet vocabulary, FX, NicheDB item → row
packages/db     Bun SQL, migrations, accounts, catalog, search + facets
packages/auth   magic link, passkeys, r4k_ API keys
packages/sync   NicheDB client and the mirror loop
```

## Data

Plan rows come from each provider's public catalogue or storefront as NicheDB reads them. Provider descriptions come from the FindHost register, [findhost.app](https://www.findhost.app/), CC BY 4.0. USD figures are estimates from daily ECB rates and are marked as such. Nothing here was scraped from a site that forbids it.

### Seedboxes

`seedbox` is a provider category like `storage` or `vps`: [/providers?category=seedbox](https://r4ck.dev/providers?category=seedbox). Its rows are the provider rows of the [ch4nnels.com seedbox register](https://ch4nnels.com/seedboxes), which NicheDB mirrors as collection `seedboxes`; the `seedbox-register` daemon job reads them every 6 hours (`bun run sync --seedboxes` by hand). Only providers are read. A seedbox plan is not a server offer, so none becomes a row in the search, and each provider carries the register's cheapest monthly price as `seedbox.from_eur_monthly`, never a one-off price.

### Our own products: `featured.json`

Products run by the same team as r4ck are listed in [`featured.json`](featured.json) at the repository root, not in the database (the catalogue is a mirror and a sync rewrites it). An entry is shown as one card, labelled "Recommended" and "Ours: run by the same team as r4ck", above the results of a search or a provider list that asks for what it sells, and returned as `featured` (with `ours: true`) by the API and the MCP tools. It is never a row among the results, is not ranked and changes no count. Every entry must say `ours: true`; the loader refuses one that does not.

MIT. Made by [Profullstack](https://profullstack.com).
