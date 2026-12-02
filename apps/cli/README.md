# @profullstack/r4ck

[r4ck.dev](https://r4ck.dev) from the terminal, and for agents: search every VPS, cloud, bare metal, GPU and PaaS offer for sale, drill down by spec, price and place, and bridge the same tools into any MCP client.

```
curl -fsSL https://r4ck.dev/install.sh | sh   # or: npm i -g @profullstack/r4ck
r4ck search "2 vcpu 4gb under $10 in eu"
r4ck search --kind bare-metal --min-ram 64 --country US --sort price --json
r4ck cheapest --min-vcpu 4 --min-ram 8 --has api,cli
r4ck cheapest "gpus"              # 2 per provider, so the list spans providers
r4ck cheapest "gpus" --page 2     # next page; every list prints its own `next:` command
r4ck cheapest "gpus" --per-provider 5 --limit 20
r4ck cheapest "gpus" --all        # no per-provider cap
r4ck compare 120 344 902
r4ck providers --has cli --country DE
r4ck login                        # paste a key from https://r4ck.dev/settings
claude mcp add r4ck -- r4ck mcp   # every tool in Claude Code
```

Zero dependencies, Node 22 or later. `--json` prints the API reply verbatim. Config lives at `~/.config/r4ck/config.json`; `R4CK_KEY` and `R4CK_API` override it.

Reads need no key. A free key gives 6,000 requests an hour, 200 rows a page and CSV export. An x402 pass (`coinpay x402 pay https://r4ck.dev/crawl`) removes the allowance.

MIT. Source: https://github.com/profullstack/r4ck.dev

## Rent a GPU: on c0mpute.com

r4ck finds GPUs; [c0mpute.com](https://c0mpute.com/rent/gpu) rents them by the hour (Vast.ai and Thunder Compute).

```sh
r4ck gpus --gpu "RTX 4090"         # live Vast offers with their ids, priced per hour
r4ck rent 1234567                  # prints https://c0mpute.com/rent/gpu?offer=vast:1234567 plus the curl and MCP call
```

On c0mpute: `POST https://c0mpute.com/api/v1/gpus/rentals` with `{"offer_id":"vast:<id>","ssh_key":"ssh-ed25519 ..."}`, or the `rent_gpu` tool on `https://c0mpute.com/api/mcp`.

r4ck's own prepaid GPU rentals (0.4.x) are switched off: `r4ck topup` and `r4ck autopay` only point at c0mpute now. `r4ck balance`, `r4ck rentals` and `r4ck stop` still work, so a past balance and any rental still running stay visible and stoppable.

### Server settings (r4ck.dev operators)

New rentals and top-ups are off unless `RENTALS_ENABLED=1`. With `VAST_API_KEY` set the billing worker keeps running either way, so a rental that is still live is billed, ended at zero balance or its end time, and refunded if it never booted. The rest of the old settings (`RENTAL_MARGIN`, `RENTAL_HOUSE_FLOOR_USD`, `RENTAL_HOUSE_RUNWAY_HOURS`, `RENTAL_MAX_USD_PER_HOUR`, `COINPAY_API_KEY`, `COINPAY_WEBHOOK_SECRET`, `COINPAY_OAUTH_CLIENT_ID` / `COINPAY_OAUTH_CLIENT_SECRET`) only matter with renting switched back on; the CoinPay webhook (`POST /api/coinpay/webhook`) still credits a checkout that was opened before the switch.
