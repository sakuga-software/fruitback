import { type FrameLocator, type Page, type Request, expect, test } from '@playwright/test';
import { serveLanding, withoutCloud } from './landing.ts';

/**
 * The demo in the hero of the landing (FRU-645): a visitor of fruitback.com leaves a real note on the
 * shop « Acme roasters » in the frame of the hero, sees its pin, finds it again after a reload, and
 * « Clear my notes » empties them. The notes stay in the browser (`Fruitback.localNotes`, FRU-646): no
 * request of the shop leaves the landing, and another browser sees none of them.
 *
 * The landing is rendered from `docs/` and served on a port of its own (`landing.ts`), with the widget
 * of this repository at `/fruitback.iife.js`.
 */

const KEY = 'fruitback:landing-demo';

let landing: { origin: string; close: () => Promise<void> };

test.beforeAll(async () => {
  landing = await serveLanding({ script: '/fruitback.iife.js' });
});

test.afterAll(async () => {
  await landing.close();
});

/** The shop in the frame of the hero, once its widget is mounted. */
async function openLanding(page: Page): Promise<FrameLocator> {
  await withoutCloud(page.context());
  await page.goto(`${landing.origin}/`);
  const shop = page.frameLocator('iframe.browser-frame');
  await expect(shop.getByRole('heading', { name: 'Our blends' })).toBeVisible();
  await expect(shop.locator('[data-fruitback-host-launch]')).toBeVisible();
  // As a visitor scrolls to the shop: the launcher is fixed in the frame, and Playwright scrolls the
  // frame, never the page around it.
  await page.locator('iframe.browser-frame').scrollIntoViewIfNeeded();

  return shop;
}

/** The notes the shop keeps in this browser. */
const kept = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[], KEY);

test('a visitor leaves a note on the shop of the hero, finds its pin after a reload, then clears it, and nothing leaves the browser', async ({
  page,
  browser,
}) => {
  // Every request of the frame of the shop, and every request to a worker from anywhere on the page.
  const left: string[] = [];
  const ofShop: string[] = [];
  const watch = (request: Request) => {
    const url = new URL(request.url());
    const fromShop = request.frame().parentFrame() !== null;
    if (fromShop) ofShop.push(url.pathname);
    if ((fromShop && url.origin !== landing.origin) || url.pathname.startsWith('/feedback')) left.push(request.url());
  };
  page.on('request', watch);

  const shop = await openLanding(page);
  await expect(page.getByText('Your notes stay in this browser')).toBeVisible();
  await shop.getByRole('button', { name: /Leave a note/ }).click();
  await shop.locator('.demo-card').nth(1).getByRole('button', { name: 'Add' }).click();
  await shop.getByPlaceholder('What should change?').fill('The Add button of the Latte is hard to see.');
  await shop.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(shop.locator('[data-fruitback-pin]')).toHaveCount(1);
  expect(await kept(page)).toHaveLength(1);

  // Back on the page: the pin comes from this browser.
  await page.reload();
  await page.locator('iframe.browser-frame').scrollIntoViewIfNeeded();
  await expect(page.frameLocator('iframe.browser-frame').locator('[data-fruitback-pin]')).toHaveCount(1);

  // Another browser is another visitor: the note stayed in the first one.
  const other = await browser.newContext();
  const stranger = await other.newPage();
  const theirs = await openLanding(stranger);
  await expect(theirs.locator('[data-fruitback-host-launch]')).toBeVisible();
  await expect(theirs.locator('[data-fruitback-pin]')).toHaveCount(0);
  await other.close();

  // « Clear my notes » empties the key, and the shop shows no pin.
  await page.getByRole('button', { name: 'Clear my notes' }).click();
  const cleared = page.frameLocator('iframe.browser-frame');
  await expect(cleared.locator('[data-fruitback-host-launch]')).toBeVisible();
  await expect(cleared.locator('[data-fruitback-pin]')).toHaveCount(0);
  expect(await kept(page)).toEqual([]);

  // The control of the watch: it saw the requests of the shop, its page and the script of the widget.
  expect(ofShop).toEqual(expect.arrayContaining(['/demo/', '/fruitback.iife.js']));
  expect(left).toEqual([]);
});
