import { config } from '@r4ck/config';
import {
  countryName,
  FEATURED_DISCLOSURE,
  FEATURED_LABEL,
  featuredText,
  paramsFrom,
  ramGb,
} from '@r4ck/core';
import { rentUrlForServer } from './c0mpute.js';

/** The JSON shapes the API, the CLI and the MCP tools all return. */
export function serverOut(s) {
  if (!s) return null;
  return {
    id: Number(s.id),
    name: s.name,
    provider: {
      slug: s.provider,
      name: s.provider_display ?? s.provider_name,
      domain: s.provider_domain ?? null,
      automation: s.provider_automation ?? [],
      page: `${config.siteUrl}/providers/${s.provider}`,
    },
    kind: s.kind,
    tenancy: s.tenancy,
    management: s.management,
    compute: {
      vcpu: s.vcpu,
      cores: s.cores,
      ram_mb: s.ram_mb,
      ram_gb: ramGb(s.ram_mb),
      arch: s.arch,
      gpu: s.gpu_model ? { model: s.gpu_model, count: s.gpu_count, vram_mb: s.gpu_vram_mb } : null,
    },
    storage: { disk_gb: num(s.disk_gb), type: s.disk_type },
    network: {
      bandwidth_mbps: s.bandwidth_mbps,
      transfer_gb: num(s.transfer_gb),
      ipv4: s.ipv4,
      ipv6: s.ipv6,
    },
    price: {
      amount: num(s.price),
      currency: s.currency,
      interval: s.interval,
      setup: num(s.setup),
      commitment: s.commitment,
      monthly_usd: num(s.monthly_usd),
      hourly_usd: num(s.hourly_usd),
      estimate: s.currency !== 'USD' || s.interval !== 'month',
    },
    location: {
      regions: s.regions ?? [],
      countries: (s.countries ?? []).map((c) => ({ code: c, name: countryName(c) })),
    },
    stock: s.stock,
    platform: s.platform,
    group: s.group ?? null,
    source: s.source,
    summary: s.summary,
    tags: s.tags ?? [],
    url: s.url,
    updated_at: s.updated_at,
    first_seen_at: s.first_seen_at,
    synced_at: s.synced_at,
    nichedb: `${config.nichedb.url}/i/${s.nichedb_id}`,
    page: `${config.siteUrl}/servers/${s.id}`,
    // GPU offers c0mpute.com rents by the hour (Vast.ai, Thunder Compute); null otherwise.
    rent_url: rentUrlForServer(s),
  };
}

export function providerOut(p) {
  if (!p) return null;
  return {
    slug: p.slug,
    name: p.name,
    domain: p.domain,
    url: p.url,
    summary: p.summary,
    image_url: p.image_url,
    country: p.country ? { code: p.country, name: countryName(p.country) } : null,
    regions: p.regions ?? [],
    categories: p.categories ?? [],
    features: p.features ?? [],
    runtimes: p.runtimes ?? [],
    automation: p.automation ?? [],
    ownership: p.ownership,
    price_from: p.price_from,
    green: Boolean(p.green),
    links: {
      api_docs: p.api_docs,
      cli: p.cli,
      status: p.status_url,
      github: p.github,
      terraform: p.terraform,
    },
    servers: p.server_count === undefined ? undefined : Number(p.server_count),
    from_usd: num(p.from_usd),
    kinds: p.kinds ?? undefined,
    attribution: p.attribution,
    source: p.source ?? p.data?.source ?? null,
    updated_at: p.updated_at,
    page: `${config.siteUrl}/providers/${p.slug}`,
    ...seedboxOut(p.seedbox),
  };
}

/**
 * What the seedbox register says about a provider in the `seedbox` category.
 * `from_eur_monthly` is the cheapest monthly plan as the register read it, in
 * euros; null when it has no monthly price for the provider.
 */
function seedboxOut(sb) {
  if (!sb || typeof sb !== 'object') return {};
  return {
    seedbox: {
      plans: Number(sb.plans) || 0,
      from_eur_monthly: num(sb.from_eur_monthly),
      apps: sb.apps ?? [],
      payments: sb.payments ?? [],
      status: sb.status ?? null,
      checked_at: sb.checked_at ?? null,
      pricing_url: sb.pricing_url ?? null,
      register_url: sb.register_url ?? null,
    },
  };
}

/**
 * One of our own products (featured.json), as every surface returns it: under
 * `featured`, beside the results and never among them. `label` and
 * `disclosure` are the words the page prints; `ours` is the same thing for a
 * machine. `pricing.monthly_usd` is null on purpose: a prepaid pack is paid
 * once, so there is no monthly price to compare or sort by.
 */
export function featuredOut(e) {
  if (!e) return null;
  const text = featuredText(e);
  const p = e.pricing ?? null;
  return {
    slug: e.slug,
    name: e.name,
    label: FEATURED_LABEL,
    ours: true,
    disclosure: FEATURED_DISCLOSURE,
    category: e.category,
    url: e.url,
    domain: e.domain ?? null,
    summary: e.summary,
    pricing: p
      ? {
          model: p.model ?? null,
          currency: p.currency ?? null,
          per_gb_downloaded: num(p.per_gb_downloaded),
          packs: (p.packs ?? []).map((k) => ({ gb: Number(k.gb), price: Number(k.price) })),
          monthly_usd: null,
          note: 'Prepaid: a pack is paid once. Not a monthly price.',
        }
      : null,
    payment: e.payment ?? null,
    locations: (e.locations ?? []).map((l) => ({
      city: l.city ?? null,
      country: { code: l.country, name: countryName(l.country) },
    })),
    also: (e.also ?? []).map((a) => ({ text: a.text, url: a.url ?? null })),
    requires: e.requires ?? null,
    text,
    checked: e.checked,
    page: `${config.siteUrl}/providers/${e.slug}`,
  };
}

/**
 * The same product in the shape of a provider, for /providers/:slug and
 * get_provider. Every field we have no fact for is empty, not guessed.
 */
export function oursProviderOut(e) {
  const f = featuredOut(e);
  return {
    slug: e.slug,
    name: e.name,
    domain: e.domain ?? null,
    url: e.url,
    summary: e.summary,
    image_url: null,
    country: null,
    regions: [...new Set((e.locations ?? []).map((l) => l.country))],
    categories: [e.category],
    features: [],
    runtimes: [],
    automation: [],
    ownership: null,
    price_from: null,
    green: false,
    links: { api_docs: null, cli: null, status: null, github: null, terraform: null },
    servers: 0,
    from_usd: null,
    kinds: undefined,
    attribution: null,
    source: 'featured.json',
    updated_at: `${e.checked}T00:00:00.000Z`,
    page: f.page,
    ours: true,
    label: f.label,
    disclosure: f.disclosure,
    featured: f,
  };
}

export function dealOut(d) {
  return {
    id: Number(d.nichedb_id),
    title: d.title,
    url: d.url,
    summary: d.summary,
    image_url: d.image_url,
    source: d.source,
    kind: d.data?.kind ?? 'deal',
    published_at: d.published_at,
    tags: d.tags ?? [],
  };
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * The same query, in every language a caller speaks. Shown under every
 * result page so a person can hand what they are looking at to an agent.
 */
export function agentViews(filters, { limit, offset } = {}) {
  const p = paramsFrom({ ...filters, ...(limit ? { limit } : {}), ...(offset ? { offset } : {}) });
  const qs = p.toString();
  const url = `${config.siteUrl}/api/v1/search${qs ? `?${qs}` : ''}`;
  const flags = [];
  for (const [k, v] of p) {
    if (k === 'q') continue;
    flags.push(`--${k.replace(/_/g, '-')} ${/[\s,]/.test(v) ? `"${v}"` : v}`);
  }
  const q = filters.q ? ` "${filters.q.replace(/"/g, '\\"')}"` : '';
  const args = {};
  for (const [k, v] of p)
    args[k] = [
      'limit',
      'offset',
      'min_vcpu',
      'max_vcpu',
      'min_ram',
      'max_ram',
      'min_disk',
      'max_disk',
      'min_price',
      'max_price',
    ].includes(k)
      ? Number(v)
      : k === 'gpu'
        ? v === '1'
        : ['kind', 'provider', 'country', 'has', 'ids'].includes(k)
          ? v.split(',')
          : v;
  return {
    url,
    html: `${config.siteUrl}/servers${qs ? `?${qs}` : ''}`,
    csv: `${config.siteUrl}/api/v1/search.csv${qs ? `?${qs}` : ''}`,
    curl: `curl -s '${url}' -H 'accept: application/json'`,
    cli: `r4ck search${q}${flags.length ? ` ${flags.join(' ')}` : ''}`,
    mcp: { tool: 'search_servers', arguments: args },
    mcpJson: JSON.stringify(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'search_servers', arguments: args },
      },
      null,
      2,
    ),
  };
}
