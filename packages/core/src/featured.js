import { readFileSync } from 'node:fs';
import { countryName } from './countries.js';

/**
 * Our own products, recommended where a search asks for what they sell.
 *
 * r4ck indexes servers. Somebody who types "seedbox" gets no rows, and the
 * team behind r4ck runs a seedbox, so that search carries one card for it. The
 * card is ours and says so: "Recommended" plus "Ours: run by the same team as
 * r4ck", everywhere it appears, for people and for machines.
 *
 * ## Where the list lives: featured.json at the repository root
 *
 * Not the database, for the reason affiliates.txt is not: `providers` and
 * `servers` are a mirror of NicheDB and every sync rewrites them. A row put
 * there by hand would be overwritten or orphaned, and nothing in the repository
 * would record what we push. A file is reviewable in a diff and cannot be
 * touched by a sync.
 *
 * ## What it is not
 *
 * Not a result. A featured entry is never a row in `servers` or `providers`,
 * is never ranked against them, and changes no count: it rides beside the
 * results as `featured`, and only when the query matched one of its `match`
 * phrases. A prepaid pack has no monthly price, so it could not be ranked
 * honestly anyway.
 *
 * Every entry must carry `ours: true`. The loader refuses one that does not,
 * so this file cannot be used to pass somebody else's product off as a pick.
 */

/** The label and the disclosure every featured entry is shown with. */
export const FEATURED_LABEL = 'Recommended';
export const FEATURED_DISCLOSURE = 'Ours: run by the same team as r4ck';

/** One card a page, however many entries match. */
export const FEATURED_MAX = 1;

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Lowercase words only, so "Seed-Box" and "seed box" are the same phrase. */
const words = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const isHttps = (u) => {
  try {
    return new URL(String(u)).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Read featured.json's text: the entries, and every reason one was refused. */
export function parseFeatured(text) {
  const errors = [];
  let doc;
  try {
    doc = JSON.parse(String(text));
  } catch (err) {
    return { entries: [], errors: [`featured.json: not JSON (${err.message})`] };
  }
  const list = Array.isArray(doc) ? doc : doc?.entries;
  if (!Array.isArray(list)) return { entries: [], errors: ['featured.json: no "entries" list'] };
  const seen = new Set();
  const entries = [];
  list.forEach((e, i) => {
    const where = `featured.json: entry ${i + 1}${e?.slug ? ` (${e.slug})` : ''}`;
    const bad = (why) => errors.push(`${where}: ${why}`);
    if (!e || typeof e !== 'object') return bad('not an object');
    if (!SLUG.test(String(e.slug ?? ''))) bad('slug must be lowercase letters, digits and dashes');
    if (seen.has(e.slug)) bad('slug is listed twice');
    seen.add(e.slug);
    if (e.ours !== true) bad('ours must be true: this list is for our own products only');
    for (const k of ['name', 'summary', 'category'])
      if (typeof e[k] !== 'string' || !e[k].trim()) bad(`${k} is missing`);
    if (!isHttps(e.url)) bad('url must be https');
    if (!DATE.test(String(e.checked ?? ''))) bad('checked must be the date the facts were read');
    const match = Array.isArray(e.match) ? e.match.map(words).filter(Boolean) : [];
    if (match.length === 0) bad('match needs at least one phrase');
    for (const a of e.also ?? []) {
      if (typeof a?.text !== 'string' || !a.text.trim()) bad('also: text is missing');
      if (a?.url !== undefined && !isHttps(a.url)) bad('also: url must be https');
    }
    for (const l of e.locations ?? [])
      if (!/^[A-Z]{2}$/.test(String(l?.country ?? ''))) bad('locations: country must be a code');
    const p = e.pricing;
    if (p !== undefined) {
      if (p.per_gb_downloaded !== undefined && !(Number(p.per_gb_downloaded) > 0))
        bad('pricing: per_gb_downloaded must be a positive number');
      for (const pack of p.packs ?? [])
        if (!(Number(pack?.gb) > 0) || !(Number(pack?.price) > 0))
          bad('pricing: a pack needs gb and price');
    }
    entries.push({ ...e, match: [...new Set(match)] });
  });
  return { entries, errors };
}

const FILE = new URL('../../../featured.json', import.meta.url);
const loaded = parseFeatured(readFileSync(FILE, 'utf8'));
if (loaded.errors.length) throw new Error(`featured.json:\n${loaded.errors.join('\n')}`);

/** Every entry, in file order. */
export const FEATURED = Object.freeze(loaded.entries);

/**
 * The entries a search is asking for: any of the given texts (a query, a
 * category) containing one of an entry's phrases as whole words. "seedbox in
 * germany" matches "seedbox"; "seed" and "bittorrential" match nothing.
 * At most FEATURED_MAX, in file order.
 */
export function featuredFor(texts, entries = FEATURED) {
  const hay = [texts]
    .flat()
    .map(words)
    .filter(Boolean)
    .map((t) => ` ${t} `);
  if (hay.length === 0) return [];
  return entries
    .filter((e) => e.match.some((m) => hay.some((t) => t.includes(` ${m} `))))
    .slice(0, FEATURED_MAX);
}

/** One entry by its slug or its domain, or null. */
export function featuredBySlug(slug, entries = FEATURED) {
  const k = String(slug ?? '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (!k) return null;
  return entries.find((e) => e.slug === k || (e.domain && e.domain === k)) ?? null;
}

const usd = (n) => `$${Number(n)}`;
const list = (items) =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * The facts of an entry as the sentences every surface prints, so the page,
 * the JSON and llms.txt cannot drift apart. A line whose facts are missing is
 * null, never filled in.
 */
export function featuredText(e) {
  const p = e.pricing ?? {};
  const packs = (p.packs ?? []).map(
    (k) => `${Number(k.gb).toLocaleString('en-US')} GB for ${usd(k.price)}`,
  );
  const hosts = (e.locations ?? []).map((l) =>
    l.city ? `${l.city} (${l.country})` : countryName(l.country),
  );
  return {
    price: p.per_gb_downloaded ? `${usd(p.per_gb_downloaded)} per GB downloaded` : null,
    packs: packs.length ? `Packs: ${packs.join(', ')}.` : null,
    hosts: hosts.length ? `Hosts in ${list(hosts)}.` : null,
  };
}
