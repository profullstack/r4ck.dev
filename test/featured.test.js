import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FEATURED,
  FEATURED_DISCLOSURE,
  FEATURED_LABEL,
  FEATURED_MAX,
  featuredBySlug,
  featuredFor,
  featuredText,
  isOursItem,
  itemToSeedboxProvider,
  parseFeatured,
} from '@r4ck/core';
import { featuredOut, oursProviderOut } from '../apps/web/src/lib/serialize.js';

const FILE = readFileSync(new URL('../featured.json', import.meta.url), 'utf8');
const entry = (over = {}) => ({
  slug: 'x',
  name: 'X',
  url: 'https://x.example/',
  ours: true,
  category: 'seedbox',
  checked: '2026-12-30',
  match: ['seedbox'],
  summary: 's',
  ...over,
});
const errorsFor = (e) => parseFeatured(JSON.stringify({ entries: [e] })).errors.join('\n');

describe('featured.json itself', () => {
  test('BitTorrented seedbox is in it, with the link and the prices we were given', () => {
    const b = featuredBySlug('bittorrented');
    expect(b.name).toBe('BitTorrented seedbox');
    expect(b.url).toBe('https://bittorrented.com/seedboxes');
    expect(b.ours).toBe(true);
    expect(b.pricing.per_gb_downloaded).toBe(0.008);
    expect(b.pricing.packs).toEqual([
      { gb: 125, price: 1 },
      { gb: 500, price: 4 },
      { gb: 2000, price: 16 },
    ]);
    // Every pack is the per-GB price times its size: the two facts agree.
    for (const k of b.pricing.packs)
      expect(k.gb * b.pricing.per_gb_downloaded).toBeCloseTo(k.price);
  });

  test('every entry is ours, https, and has something to match on', () => {
    expect(FEATURED.length).toBeGreaterThan(0);
    for (const e of FEATURED) {
      expect(e.ours).toBe(true);
      expect(new URL(e.url).protocol).toBe('https:');
      expect(e.match.length).toBeGreaterThan(0);
    }
  });

  test('public copy has no em dash and makes no claim we were not given', () => {
    expect(FILE).not.toContain('—');
    expect(FILE).not.toMatch(/unlimited|uptime|gbps|mbps|fastest|\bbest\b|users/i);
  });
});

describe('parseFeatured refuses a bad entry', () => {
  test('one that does not say it is ours', () => {
    expect(errorsFor(entry({ ours: false }))).toMatch(/ours must be true/);
    expect(errorsFor(entry({ ours: undefined }))).toMatch(/ours must be true/);
  });
  test('a plain http link, a missing name, no match phrases, a duplicate', () => {
    expect(errorsFor(entry({ url: 'http://x.example/' }))).toMatch(/https/);
    expect(errorsFor(entry({ name: '' }))).toMatch(/name is missing/);
    expect(errorsFor(entry({ match: [] }))).toMatch(/match needs/);
    expect(
      parseFeatured(JSON.stringify({ entries: [entry(), entry()] })).errors.join('\n'),
    ).toMatch(/listed twice/);
  });
  test('a pack without a price, and text that is not JSON', () => {
    expect(errorsFor(entry({ pricing: { packs: [{ gb: 10 }] } }))).toMatch(
      /pack needs gb and price/,
    );
    expect(parseFeatured('{').errors[0]).toMatch(/not JSON/);
  });
  test('a good one passes', () => {
    expect(errorsFor(entry())).toBe('');
  });
});

describe('featuredFor', () => {
  const slugs = (q) => featuredFor(q).map((e) => e.slug);
  test('a search that names a seedbox or torrents gets it', () => {
    for (const q of [
      'seedbox',
      'Seedboxes',
      'seed box in germany',
      'Seed-Box',
      'cheap torrent vps',
      'bittorrent seeding',
      'bittorrented',
    ])
      expect([q, slugs(q)]).toEqual([q, ['bittorrented']]);
  });
  test('a search that does not, does not', () => {
    for (const q of [
      '',
      null,
      undefined,
      'seed',
      'seeding a database',
      '2 vcpu 4gb under $10 in germany',
      'h100 gpu hourly',
      'storage 1tb',
      'bittorrential',
      'plex',
    ])
      expect([q, slugs(q)]).toEqual([q, []]);
  });
  test('a category counts as much as a query', () => {
    expect(slugs([undefined, 'seedbox'])).toEqual(['bittorrented']);
    expect(slugs(['', 'storage', 'vps'])).toEqual([]);
  });
  test('one card, however many entries match', () => {
    const many = parseFeatured(
      JSON.stringify({ entries: [entry({ slug: 'a' }), entry({ slug: 'b' })] }),
    ).entries;
    expect(featuredFor('seedbox', many).length).toBe(FEATURED_MAX);
    expect(FEATURED_MAX).toBe(1);
  });
});

describe('what is printed', () => {
  const b = featuredBySlug('bittorrented');
  test('the sentences, word for word', () => {
    expect(featuredText(b)).toEqual({
      price: '$0.008 per GB downloaded',
      packs: 'Packs: 125 GB for $1, 500 GB for $4, 2,000 GB for $16.',
      hosts: 'Hosts in Vienna (AT), Los Gatos (US) and Japan.',
    });
  });
  test('facts that are missing are null, not invented', () => {
    expect(featuredText(entry())).toEqual({ price: null, packs: null, hosts: null });
  });
  test('the API shape says it is ours and never gives a monthly price', () => {
    const out = featuredOut(b);
    expect(out.label).toBe(FEATURED_LABEL);
    expect(out.label).toBe('Recommended');
    expect(out.ours).toBe(true);
    expect(out.disclosure).toBe(FEATURED_DISCLOSURE);
    expect(out.disclosure).toBe('Ours: run by the same team as r4ck');
    expect(out.url).toBe('https://bittorrented.com/seedboxes');
    expect(out.pricing.monthly_usd).toBeNull();
    expect(out.pricing.model).toBe('prepaid');
    // No dollar figure is followed by a month: $1 is a pack, not a plan.
    expect(JSON.stringify(out)).not.toMatch(/\$\d[\d.,]*\s*(\/\s*mo\b|a month|per month|monthly)/i);
    expect(out.locations.map((l) => l.country.code)).toEqual(['AT', 'US', 'JP']);
  });
  test('as a provider: labelled, with nothing made up in the fields we cannot fill', () => {
    const p = oursProviderOut(b);
    expect(p.ours).toBe(true);
    expect(p.categories).toEqual(['seedbox']);
    expect(p.regions).toEqual(['AT', 'US', 'JP']);
    expect(p.servers).toBe(0);
    for (const k of ['country', 'ownership', 'price_from', 'from_usd', 'image_url', 'attribution'])
      expect([k, p[k]]).toEqual([k, null]);
    for (const k of ['features', 'runtimes', 'automation']) expect([k, p[k]]).toEqual([k, []]);
  });
});

describe('a row of the seedbox register', () => {
  const item = {
    id: 545270001,
    collection: 'seedboxes',
    source: 'ch4nnels-seedboxes',
    kind: 'provider',
    title: 'Ultra.cc',
    summary: 'Shared seedbox hosting.',
    url: 'https://ch4nnels.com/seedboxes/ultra-cc',
    tags: ['seedbox', 'country:nl'],
    updated_at: '2026-12-16T23:28:56.525Z',
    data: {
      slug: 'ultra-cc',
      hq: 'SG',
      website: 'https://ultra.cc',
      locations: ['NL', 'CA', 'SG'],
      features: ['shared', 'nvme'],
      apps: ['plex'],
      payments: [],
      plans: 13,
      status: 'verified',
      checkedAt: '2026-10-19',
      pricingUrl: 'https://ultra.cc/#plan-pricing',
      credit: 'ch4nnels.com seedbox register',
      fromEurMonthly: 6.5,
    },
  };
  test('becomes a provider in the seedbox category', () => {
    const p = itemToSeedboxProvider(item);
    expect(p.slug).toBe('ultra-cc');
    expect(p.domain).toBe('ultra.cc');
    expect(p.url).toBe('https://ultra.cc');
    expect(p.categories).toEqual(['seedbox']);
    expect(p.country).toBe('SG');
    expect(p.regions).toEqual(['NL', 'CA', 'SG']);
    expect(p.attribution).toBe('ch4nnels.com seedbox register');
    expect(p.price_from).toBeNull();
    expect(p.data.seedbox).toEqual({
      register_url: 'https://ch4nnels.com/seedboxes/ultra-cc',
      pricing_url: 'https://ultra.cc/#plan-pricing',
      plans: 13,
      from_eur_monthly: 6.5,
      apps: ['plex'],
      payments: [],
      status: 'verified',
      checked_at: '2026-10-19',
    });
  });
  test('no monthly price in the register means none here', () => {
    for (const v of [null, undefined, 0, '', 'n/a'])
      expect(
        itemToSeedboxProvider({ ...item, data: { ...item.data, fromEurMonthly: v } }).data.seedbox
          .from_eur_monthly,
      ).toBeNull();
  });
  test('a link that is not http(s) is dropped, not printed', () => {
    const p = itemToSeedboxProvider({
      ...item,
      url: 'javascript:alert(1)',
      data: { ...item.data, website: 'javascript:alert(1)', pricingUrl: 'data:text/html,x' },
    });
    expect(p.url).toBeNull();
    expect(p.domain).toBeNull();
    expect(p.data.seedbox.register_url).toBeNull();
    expect(p.data.seedbox.pricing_url).toBeNull();
  });
  test('a row marked ours is recognised, with or without the field', () => {
    expect(isOursItem(item)).toBe(false);
    expect(isOursItem({ ...item, data: { ...item.data, ours: true } })).toBe(true);
    expect(isOursItem({ ...item, tags: [...item.tags, 'ours'] })).toBe(true);
    expect(isOursItem({})).toBe(false);
  });
});
