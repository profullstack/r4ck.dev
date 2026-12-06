import { config } from '@r4ck/config';
import { C0MPUTE_RENT } from '../lib/c0mpute.js';
import { Layout } from './Layout.jsx';

const usd = (n, d = 2) => (n === null || n === undefined ? '-' : `$${Number(n).toFixed(d)}`);
const when = (iso) => (iso ? `${new Date(iso).toISOString().replace('T', ' ').slice(0, 16)}Z` : '');

/** /gpus: live GPU offers. Renting is handed off to c0mpute.com unless r4ck's own renting is switched on. */
export function GpusPage({
  user,
  offers,
  offerError,
  query,
  data,
  images,
  renting = false,
  checkoutEnabled,
  x402Enabled,
  notice,
  error,
}) {
  const q = query ?? {};
  // Signed-in people with r4ck history (a balance, a rental, a ledger line) keep seeing it.
  const hasHistory =
    Boolean(data) && (data.balance_usd > 0 || data.rentals.length > 0 || data.ledger.length > 0);
  return (
    <Layout
      user={user}
      path="/gpus"
      title="Rent a GPU"
      description={
        renting
          ? 'Rent a GPU by the minute, paid from a prepaid balance you top up with any CoinPay wallet, or automatically over x402.'
          : 'Live GPU offers from Vast.ai. Rent them by the hour on c0mpute.com, by page, API, CLI or MCP.'
      }
      wide
    >
      <header class="page-head">
        <h1>Rent a GPU</h1>
        {renting ? (
          <p class="muted">
            Live offers, billed by the minute from your prepaid balance. A rental keeps running
            while the balance pays for it and is destroyed at zero (disk included). Top up with any
            CoinPay wallet, or let your own x402 payer do it automatically.
          </p>
        ) : (
          <>
            <p>
              <strong>GPU renting is on c0mpute.com.</strong> r4ck finds the offer; c0mpute rents it
              by the hour (Vast.ai and Thunder Compute), with the same live Vast offers you see
              below. Each <em>Rent</em> button opens that offer there.
            </p>
            <p>
              <a class="button primary" href={C0MPUTE_RENT} rel="noopener">
                Rent a GPU on c0mpute.com ↗
              </a>
            </p>
            <p class="muted small">
              Agents: <code>POST https://c0mpute.com/api/v1/gpus/rentals</code> with{' '}
              <code>{'{"offer_id":"vast:<id>","ssh_key":"ssh-ed25519 ..."}'}</code>, or the{' '}
              <code>rent_gpu</code> tool on <code>https://c0mpute.com/api/mcp</code>. Prices below
              are the provider's; c0mpute shows its final price before you rent.
            </p>
          </>
        )}
      </header>
      {notice ? <p class="notice ok">{notice}</p> : null}
      {error ? <p class="notice error">{error}</p> : null}

      {!renting ? null : user && data ? (
        <section class="panel" id="balance">
          <h2>Balance: {usd(data.balance_usd)}</h2>
          <p class="muted small">
            {data.burn_usd_per_hour > 0
              ? `Running GPUs cost ${usd(data.burn_usd_per_hour, 3)}/h: about ${data.hours_left.toFixed(1)} h left.`
              : 'Nothing running.'}
          </p>
          <div id="topup">
            {checkoutEnabled ? (
              <form method="post" action="/gpus/checkout" class="inline-form">
                <input
                  type="number"
                  name="amount_usd"
                  min="1"
                  max="1000"
                  step="1"
                  value="10"
                  aria-label="Amount in USD"
                />
                <button class="button primary small" type="submit">
                  Add funds with CoinPay
                </button>
                <span class="muted small">any coin CoinPay takes, or PayPal</span>
              </form>
            ) : null}
            {x402Enabled ? (
              <p class="muted small">
                Automatic: <code>r4ck autopay</code> pays{' '}
                <code>{config.siteUrl}/api/v1/balance/topup?usd=10</code> over x402 (USDC on Base)
                from your own CoinPay agent wallet whenever the balance drops under your threshold.
                r4ck never holds your key; CoinPay enforces your agent wallet's caps.
              </p>
            ) : null}
          </div>
        </section>
      ) : (
        <section class="panel">
          <p>
            {config.coinpayOAuth.clientId ? (
              <>
                <a class="button primary" href="/auth/coinpay/login?next=/gpus">
                  Sign in with CoinPay
                </a>{' '}
              </>
            ) : null}
            <a class="button ghost" href="/login?next=/gpus">
              {config.coinpayOAuth.clientId ? 'Other ways to sign in' : 'Sign in to rent'}
            </a>
          </p>
        </section>
      )}

      <section class="panel">
        <h2>Offers</h2>
        <form method="get" action="/gpus" class="inline-form">
          <input
            type="text"
            name="gpu"
            placeholder="GPU, e.g. RTX 4090"
            value={q.gpu ?? ''}
            aria-label="GPU model"
          />
          <input
            type="number"
            name="num_gpus"
            min="1"
            max="8"
            value={q.num_gpus ?? '1'}
            aria-label="GPUs"
          />
          <input
            type="number"
            name="max_usd_per_hour"
            step="0.01"
            min="0.01"
            placeholder="max $/h"
            value={q.max_usd_per_hour ?? ''}
            aria-label="Max price per hour"
          />
          <button class="button small" type="submit">
            Search
          </button>
        </form>
        {offerError ? <p class="notice error">{offerError}</p> : null}
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>GPU</th>
                <th>VRAM</th>
                <th>RAM</th>
                <th>Where</th>
                <th>{renting ? '$/h' : 'Provider $/h'}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {offers.map((o) => (
                <tr>
                  <td>
                    {o.num_gpus > 1 ? `${o.num_gpus}x ` : ''}
                    {o.gpu_name}
                  </td>
                  <td>{o.gpu_ram_gb ? `${o.gpu_ram_gb} GB` : '-'}</td>
                  <td>{o.cpu_ram_gb ? `${Math.round(o.cpu_ram_gb)} GB` : '-'}</td>
                  <td>{o.location ?? '-'}</td>
                  <td>{usd(o.price_usd_per_hour, 3)}</td>
                  <td>
                    {!renting ? (
                      <a class="button small" href={o.rent_url} rel="noopener">
                        Rent on c0mpute ↗
                      </a>
                    ) : user ? (
                      <details>
                        <summary class="button small">Rent</summary>
                        <form method="post" action="/gpus/rent" class="stack">
                          <input type="hidden" name="offer_id" value={o.offer_id} />
                          <input type="hidden" name="gpu" value={o.gpu_name} />
                          <input type="hidden" name="num_gpus" value={String(o.num_gpus)} />
                          <input
                            type="hidden"
                            name="max_usd_per_hour"
                            value={String(o.price_usd_per_hour)}
                          />
                          <label>
                            Image
                            <select name="image">
                              {images.map((i) => (
                                <option value={i}>{i}</option>
                              ))}
                            </select>
                          </label>
                          <label>
                            SSH public key
                            <input
                              type="text"
                              name="ssh_key"
                              required
                              placeholder="ssh-ed25519 AAAA... you@host"
                            />
                          </label>
                          <label>
                            Hours (empty = until you stop it or the balance runs out)
                            <input type="number" name="hours" min="1" max="720" />
                          </label>
                          <button class="button primary small" type="submit">
                            Rent at {usd(o.price_usd_per_hour, 3)}/h
                          </button>
                        </form>
                      </details>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!offers.length && !offerError ? <p class="muted">No offer matches right now.</p> : null}
      </section>

      {!renting && hasHistory ? (
        <section class="panel" id="balance">
          <h2>Your r4ck balance: {usd(data.balance_usd)}</h2>
          <p class="muted small">
            New rentals and top-ups are closed here. Rentals still running keep being billed by the
            minute and can be stopped below; your balance and history stay readable, and{' '}
            <code>r4ck balance</code> shows them too.
          </p>
        </section>
      ) : null}

      {user && data && (renting || hasHistory) ? (
        <>
          <section class="panel" id="rentals">
            <h2>Your rentals</h2>
            {data.rentals.length ? (
              <div class="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>GPU</th>
                      <th>Status</th>
                      <th>$/h</th>
                      <th>Billed</th>
                      <th>Connect</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rentals.map((r) => (
                      <tr>
                        <td>
                          {r.gpu_name} <span class="muted small">{when(r.created_at)}</span>
                        </td>
                        <td>
                          {r.status}
                          {r.end_reason ? <span class="muted small"> ({r.end_reason})</span> : null}
                        </td>
                        <td>{usd(r.price_usd_per_hour, 3)}</td>
                        <td>{usd(r.billed_usd, 3)}</td>
                        <td>
                          {r.ssh ? (
                            <code>{r.ssh}</code>
                          ) : r.status === 'creating' ? (
                            'booting...'
                          ) : (
                            '-'
                          )}
                        </td>
                        <td>
                          {['creating', 'running'].includes(r.status) ? (
                            <form method="post" action={`/gpus/rentals/${r.id}/stop`}>
                              <button class="button ghost small" type="submit">
                                Stop
                              </button>
                            </form>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p class="muted">None yet.</p>
            )}
          </section>

          {renting ? (
            <section class="panel" id="autopay">
              <h2>Automatic top-up</h2>
              <p class="muted small">
                Read by <code>r4ck autopay</code>: when the balance is under the threshold it pays
                the top-up amount over x402 from your CoinPay agent wallet, never more than the
                daily cap (the server refuses over it too). Register the payer address as an agent
                wallet at CoinPay to cap it there as well.
              </p>
              <form method="post" action="/gpus/settings" class="inline-form">
                <label>
                  Top up when under $
                  <input
                    type="number"
                    name="low_balance_usd"
                    step="0.01"
                    min="0"
                    value={String(data.autopay.low_balance_usd)}
                  />
                </label>
                <label>
                  by $
                  <input
                    type="number"
                    name="topup_usd"
                    step="1"
                    min="1"
                    max="1000"
                    value={String(data.autopay.topup_usd)}
                  />
                </label>
                <label>
                  at most $ a day
                  <input
                    type="number"
                    name="max_topup_per_day_usd"
                    step="1"
                    min="0"
                    value={String(data.autopay.max_topup_per_day_usd)}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="notify_email"
                    value="1"
                    checked={data.autopay.notify_email}
                  />{' '}
                  email me when low
                </label>
                <button class="button small" type="submit">
                  Save
                </button>
              </form>
              <pre class="keybox">
                <code>{`npm i -g @profullstack/r4ck @profullstack/x402-client
r4ck login                      # approve in the browser (CoinPay sign-in)
X402_PRIVATE_KEY=0x... r4ck autopay   # your agent wallet key, stays on your machine`}</code>
              </pre>
            </section>
          ) : null}

          <section class="panel">
            <h2>Ledger</h2>
            <ul class="plain">
              {data.ledger.map((l) => (
                <li>
                  <span class="muted small">{when(l.created_at)}</span>{' '}
                  {l.amount_usd >= 0 ? '+' : ''}
                  {usd(l.amount_usd, 4)} {l.memo}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </Layout>
  );
}

/** /device: approve a `r4ck login` from the terminal. */
export function DevicePage({ user, code, pending, notice, error }) {
  const open =
    pending &&
    !pending.approved_at &&
    !pending.denied_at &&
    !pending.consumed_at &&
    new Date(pending.expires_at) > new Date();
  return (
    <Layout user={user} path="/device" title="Approve a device">
      <section class="auth">
        <h1>Approve a device</h1>
        {notice ? <p class="notice ok">{notice}</p> : null}
        {error ? <p class="notice error">{error}</p> : null}
        {open ? (
          <>
            <p>
              <strong>{pending.client_name}</strong> wants an API key for{' '}
              <strong>
                {user.email.endsWith('.invalid') ? 'your CoinPay account' : user.email}
              </strong>
              . Approve only if you just ran <code>r4ck login</code> and your terminal shows{' '}
              <code>{code}</code>.
            </p>
            <form method="post" action="/device" class="inline-form">
              <input type="hidden" name="user_code" value={code} />
              <button class="button primary" type="submit" name="action" value="approve">
                Approve
              </button>
              <button class="button ghost" type="submit" name="action" value="deny">
                Deny
              </button>
            </form>
          </>
        ) : notice ? null : (
          <form method="get" action="/device" class="inline-form">
            <input
              type="text"
              name="code"
              placeholder="ABCD-EFGH"
              value={code ?? ''}
              aria-label="Code from your terminal"
              autocomplete="off"
            />
            <button class="button primary" type="submit">
              Continue
            </button>
            {code ? <p class="muted small">That code is unknown, used or expired.</p> : null}
          </form>
        )}
      </section>
    </Layout>
  );
}
