import { config } from '@r4ck/config';
import { filtersFrom } from '@r4ck/core/facets';
import { ErrorPage } from '../views/docs.jsx';
import { gateway } from './gate.js';
import { render, wantsJson } from './http.js';

/**
 * The anonymous facet cap.
 *
 * A residential swarm of real Chrome (2026-11-30, ~5M requests a day, a new
 * address every request or two, no cookies) spends 89% of its refusals on
 * /servers with machine-made filter sets: eight countries at once
 * (`country=PL,IN,AT,MX,ZA,JP,GB,SG&has=terraform,iac&page=2`), or
 * country + has + min_ram + max_ram + tenancy + platform, paged through. People
 * pick a country or two and look at the first page. So, for a caller with no
 * pass, session or API key:
 *
 * - more than MAX_VALUES values in any multi-value filter, or
 * - MAX_FILTERS_PAGED or more filters on a page past the first
 *
 * is bulk filtering, and is answered 402 with the x402 offer. A free account
 * or key lifts it, as does a pass.
 */
export const MAX_VALUES = 2;
export const MAX_FILTERS_PAGED = 3;
const MULTI = ['kind', 'provider', 'country', 'has'];
// Paging, sorting and the page size shape the answer; they do not narrow it.
const NOT_FILTERS = new Set(['limit', 'offset', 'sort', 'order', 'ids']);

/** Why a query is bulk filtering, or null when a person would plausibly ask it. */
export function bulkFilterReason(params) {
  const f = filtersFrom(params ?? {});
  for (const k of MULTI) {
    if (Array.isArray(f[k]) && f[k].length > MAX_VALUES)
      return `${f[k].length} values for ${k} (anonymous searches take up to ${MAX_VALUES})`;
  }
  const page = Number(params?.page) || 1;
  const offset = Number(params?.offset) || 0;
  const filters = Object.keys(f).filter((k) => !NOT_FILTERS.has(k)).length;
  if ((page > 1 || offset > 0) && filters >= MAX_FILTERS_PAGED)
    return `${filters} filters paged past the first page (anonymous searches page with up to ${MAX_FILTERS_PAGED - 1})`;
  return null;
}

/** The same for /providers, whose filters are lists of country, automation, category and runtime. */
export function bulkProviderReason(params) {
  for (const k of ['country', 'has', 'category', 'runtime']) {
    const n = String(params?.[k] ?? '')
      .split(',')
      .filter((v) => v.trim()).length;
    if (n > MAX_VALUES) return `${n} values for ${k} (anonymous searches take up to ${MAX_VALUES})`;
  }
  return null;
}

/** The 402 for bulk filtering: the gateway's x402 offer, with a message that says why. */
export async function bulkFilterRefusal(c, reason) {
  const message = `Bulk filtering needs a pass or a free account: ${reason}. Sign in or make a free API key at ${config.siteUrl}/settings, or buy a pass at ${config.siteUrl}/crawl.`;
  // The offer as JSON, whatever the caller asked for, so it can ride along either way.
  const headers = new Headers(c.req.raw.headers);
  headers.set('accept', 'application/json');
  headers.delete('payment-signature');
  headers.delete('x-payment');
  const offered = await gateway.sell(new Request(c.req.raw.url, { headers }));
  const offer = await offered.json().catch(() => ({}));
  const out = new Headers({ 'cache-control': 'no-store' });
  for (const h of ['payment-required']) {
    const v = offered.headers.get(h);
    if (v) out.set(h, v);
  }
  if (wantsJson(c)) {
    out.set('content-type', 'application/json; charset=utf-8');
    const { error: _ignored, ...rest } = offer;
    return new Response(
      JSON.stringify({
        ...rest,
        error: message,
        key: `${config.siteUrl}/settings`,
        pass: `${config.siteUrl}/crawl`,
      }),
      { status: 402, headers: out },
    );
  }
  out.set('content-type', 'text/html; charset=utf-8');
  return new Response(await render(<ErrorPage user={null} status={402} message={message} />), {
    status: 402,
    headers: out,
  });
}
