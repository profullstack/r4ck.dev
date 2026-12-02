/**
 * GPU renting lives on c0mpute.com. r4ck.dev finds the offer; c0mpute rents it
 * (Vast.ai and Thunder Compute by the hour, paid from a c0mpute balance).
 * Every "rent" surface here hands off with these links.
 */
export const C0MPUTE_RENT = 'https://c0mpute.com/rent/gpu';
export const C0MPUTE_RENT_API = 'https://c0mpute.com/api/v1/gpus/rentals';
export const C0MPUTE_OFFERS_API = 'https://c0mpute.com/api/v1/gpus/offers';
export const C0MPUTE_MCP = 'https://c0mpute.com/api/mcp';

const OFFER_ID = /^[a-z0-9-]+:[\w.-]{1,80}$/;

/** The c0mpute rent page, opened on one offer when we know its c0mpute id ("vast:123", "thunder:h100_x1"). */
export function rentUrl(offer) {
  return offer && OFFER_ID.test(offer)
    ? `${C0MPUTE_RENT}?offer=${encodeURIComponent(offer)}`
    : C0MPUTE_RENT;
}

/**
 * The c0mpute offer id for a row of the search index, or null. Thunder rows
 * carry the spec key c0mpute uses ("thunder-compute:plan:h100_x1" ->
 * "thunder:h100_x1"). Vast rows in the index are aggregated plans, not live
 * Vast bundles, so they have no c0mpute id and open the plain rent page.
 */
export function c0mputeOfferFor(server) {
  const ext = String(server?.external_id ?? '');
  const m = /^thunder-compute:plan:([a-z0-9]+_x\d+)$/.exec(ext);
  return m ? `thunder:${m[1]}` : null;
}

/** Search-index providers c0mpute rents from. */
export const C0MPUTE_PROVIDERS = new Set(['vast-ai', 'thunder-compute']);

/** Where to rent a search-index row on c0mpute, or null when c0mpute does not rent it. */
export function rentUrlForServer(server) {
  if (!C0MPUTE_PROVIDERS.has(server?.provider)) return null;
  return rentUrl(c0mputeOfferFor(server));
}

/** The answer every retired r4ck rent endpoint gives. */
export const MOVED = {
  error: 'GPU renting moved to c0mpute.com: rent there (same Vast.ai offers, plus Thunder Compute)',
  rent_at: C0MPUTE_RENT,
  api: C0MPUTE_RENT_API,
  offers: C0MPUTE_OFFERS_API,
  mcp: { server: C0MPUTE_MCP, tool: 'rent_gpu' },
};
