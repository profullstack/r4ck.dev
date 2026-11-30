# @profullstack/r4ck

[r4ck.dev](https://r4ck.dev) from the terminal, and for agents: search every VPS, cloud, bare metal, GPU and PaaS offer for sale, drill down by spec, price and place, and bridge the same tools into any MCP client.

```
curl -fsSL https://r4ck.dev/install.sh | sh   # or: npm i -g @profullstack/r4ck
r4ck search "2 vcpu 4gb under $10 in eu"
r4ck search --kind bare-metal --min-ram 64 --country US --sort price --json
r4ck cheapest --min-vcpu 4 --min-ram 8 --has api,cli
r4ck compare 120 344 902
r4ck providers --has cli --country DE
r4ck login                        # paste a key from https://r4ck.dev/settings
claude mcp add r4ck -- r4ck mcp   # every tool in Claude Code
```

Zero dependencies, Node 22 or later. `--json` prints the API reply verbatim. Config lives at `~/.config/r4ck/config.json`; `R4CK_KEY` and `R4CK_API` override it.

Reads need no key. A free key gives 6,000 requests an hour, 200 rows a page and CSV export. An x402 pass (`coinpay x402 pay https://r4ck.dev/crawl`) removes the allowance.

MIT. Source: https://github.com/profullstack/r4ck.dev

## Rent a GPU (paid from a prepaid balance)

```sh
r4ck login                         # approve in the browser: Sign in with CoinPay, email link or passkey
r4ck gpus --gpu "RTX 4090"         # live offers, priced per hour
r4ck topup 20                      # a CoinPay checkout link: any coin, or PayPal
r4ck rent <offer> --ssh-key-file ~/.ssh/id_ed25519.pub
r4ck rentals                       # status, ssh command, what it has cost
r4ck stop <rental>
```

Rentals are billed by the minute and keep running while the balance pays for them; at zero the box is destroyed.

**Automatic top-up.** `r4ck autopay` tops the balance up over x402 (USDC on Base) whenever it drops under the threshold you set at r4ck.dev/gpus, never past your daily cap. It signs with *your* key (`X402_PRIVATE_KEY`, a CoinPay agent wallet: register its address at CoinPay to cap what it may spend); the key never leaves your machine and r4ck never holds it. Needs `npm i -g @profullstack/x402-client`.

### Server settings (r4ck.dev operators)

GPU rentals read `VAST_API_KEY` (house Vast account), `RENTAL_MARGIN` (default 0.2), `RENTAL_HOUSE_FLOOR_USD` (5), `RENTAL_HOUSE_RUNWAY_HOURS` (12) and `RENTAL_MAX_USD_PER_HOUR` (4). x402 top-ups use the existing `COINPAY_X402_KEY` + `CRAWL_PAY_TO`. CoinPay checkout needs `COINPAY_API_KEY` + `COINPAY_WEBHOOK_SECRET` (webhook `POST /api/coinpay/webhook`), and Sign in with CoinPay needs `COINPAY_OAUTH_CLIENT_ID` / `COINPAY_OAUTH_CLIENT_SECRET`; `node scripts/coinpay-setup.mjs` registers both with the merchant login.
