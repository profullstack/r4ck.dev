import { expect, test } from 'bun:test';
import { config } from '@r4ck/config';
import { Deals } from '../apps/web/src/views/deals.jsx';
import { Pricing } from '../apps/web/src/views/docs.jsx';
import { withAds } from '../apps/web/src/views/parts.jsx';

config.ads.slot ||= 'slot-for-the-test';

const FRAME = 'crawlproof.com/api/ads/frame';
const html = async (node) => (await node.toString()).toString();
const deals = Array.from({ length: 30 }, (_, i) => ({
  kind: 'deal',
  title: `Deal ${i}`,
  url: `https://host.example/${i}`,
  summary: 's',
  source: 'LowEndBox',
  published_at: '2026-12-30T00:00:00Z',
}));

test('a list shows one ad to a visitor or a free account', async () => {
  for (const user of [null, { id: '1', email: 'a@b.co' }])
    expect((await html(Deals({ user, deals }))).split(FRAME).length - 1).toBe(1);
});

test('an account holding a pass sees no ad, and every row is still there', async () => {
  const out = await html(Deals({ user: { id: '1', email: 'a@b.co' }, deals, adFree: true }));
  expect(out).not.toContain(FRAME);
  expect(out).toContain('Deal 29');
  expect(withAds(deals, (d) => d.title, { hidden: true })).toHaveLength(30);
});

test('the pricing page carries no ad', async () => {
  expect(await html(Pricing({ user: null }))).not.toContain(FRAME);
});
