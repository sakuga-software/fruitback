import { type FrameLocator, type Page, type Response, expect, test } from '@playwright/test';
import { type DemoConfig, serveLanding, withoutCloud } from './landing.ts';
import { AUTHENTICATED_WORKER_ORIGIN } from './worker-sessions.ts';

/**
 * The demo in the hero of the landing (FRU-645): a visitor of fruitback.com leaves a real note on the
 * shop « Acme roasters » in the frame of the hero, and sees its pin. Another visitor does not see it, and
 * the pass of the worker erases it once its hour is over.
 *
 * The landing is rendered from `docs/` and served on a port of its own (`landing.ts`), and the widget
 * writes to the worker of the suite whose notes are in its database, as on the Cloud: `POST /__dev/demo`
 * makes its site `demo`, which the worker of development names in `FRUITBACK_DEMO_SITE`.
 */

const HOUR = 60 * 60 * 1000;
const DEMO: DemoConfig = { api: AUTHENTICATED_WORKER_ORIGIN, script: '/fruitback.iife.js', site: 'demo' };

/** The landing with its demo site, and the same landing with none. */
let live: { origin: string; close: () => Promise<void> };
let still: { origin: string; close: () => Promise<void> };

/** The read of the pins of the shop that the widget makes, answered. */
function pinsRead(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/feedback' && response.request().method() === 'GET',
  );
}

/** The issues of a read of the widget. */
async function issuesOf(read: Promise<Response>): Promise<unknown[]> {
  const answer = await read;
  expect(answer.status()).toBe(200);

  return ((await answer.json()) as { issues: unknown[] }).issues;
}

/**
 * The shop in the frame of the hero, once its widget read its pins. Answers the frame and the pins read.
 * The browser answered « Want to know when it's fixed? » already, as every browser of the suite.
 */
async function openLanding(page: Page): Promise<{ shop: FrameLocator; issues: unknown[] }> {
  await withoutCloud(page.context());
  await page.context().addInitScript(() => localStorage.setItem('fruitback:notify-ask', '{"answer":"yes"}'));
  const read = pinsRead(page);
  await page.goto(`${live.origin}/`);
  const shop = page.frameLocator('iframe.browser-frame');
  await expect(shop.getByRole('heading', { name: 'Our blends' })).toBeVisible();
  await expect(shop.locator('[data-fruitback-host-launch]')).toBeVisible();
  // As a visitor scrolls to the shop: the launcher is fixed in the frame, and Playwright scrolls the
  // frame, never the page around it.
  await page.locator('iframe.browser-frame').scrollIntoViewIfNeeded();

  return { shop, issues: await issuesOf(read) };
}

test.beforeAll(async () => {
  live = await serveLanding(DEMO);
  still = await serveLanding({ ...DEMO, site: '' });
  // The demo site of the worker, at the origin of this landing.
  const made = await fetch(`${AUTHENTICATED_WORKER_ORIGIN}/__dev/demo`, {
    method: 'POST',
    body: JSON.stringify({ origin: live.origin }),
  });
  expect(made.status, await made.clone().text()).toBe(200);
});

test.afterAll(async () => {
  await live.close();
  await still.close();
});

test('a visitor leaves a note on the shop of the hero and sees its pin, which another visitor does not see', async ({
  page,
  browser,
}) => {
  const { shop } = await openLanding(page);
  await expect(page.getByText('This shop is live.')).toBeVisible();

  await shop.getByRole('button', { name: /Leave a note/ }).click();
  await shop.locator('.demo-card').nth(1).getByRole('button', { name: 'Add' }).click();
  await shop.getByPlaceholder('What should change?').fill('The Add button of the Latte is hard to see.');
  await shop.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(shop.locator('[data-fruitback-pin]')).toHaveCount(1);

  // Another browser is another visitor: the worker shows it none of the notes of the first one.
  const other = await browser.newContext();
  const stranger = await other.newPage();
  const theirs = await openLanding(stranger);
  expect(theirs.issues).toEqual([]);
  await expect(theirs.shop.locator('[data-fruitback-pin]')).toHaveCount(0);
  await other.close();

  // The same visitor, back on the page: the pin is still theirs.
  const back = pinsRead(page);
  await page.reload();
  expect(await issuesOf(back)).toHaveLength(1);
  await expect(page.frameLocator('iframe.browser-frame').locator('[data-fruitback-pin]')).toHaveCount(1);

  // An hour on, the pass of the worker erases it, and the page shows it no more.
  const swept = await fetch(`${AUTHENTICATED_WORKER_ORIGIN}/__dev/demo/sweep`, {
    method: 'POST',
    body: JSON.stringify({ at: Date.now() + HOUR + 60_000 }),
  });
  expect(swept.status).toBe(200);
  expect(((await swept.json()) as { erased: number }).erased).toBeGreaterThanOrEqual(1);
  const later = pinsRead(page);
  await page.reload();
  expect(await issuesOf(later)).toEqual([]);
  await expect(page.frameLocator('iframe.browser-frame').locator('[data-fruitback-pin]')).toHaveCount(0);
});

test('shows the picture of the shop, and loads no widget, when no demo site is named', async ({ page }) => {
  await withoutCloud(page.context());
  await page.goto(`${still.origin}/`);

  await expect(page.locator('iframe.browser-frame')).toHaveCount(0);
  await expect(page.getByRole('figure', { name: /A staging site with three pins/ })).toBeVisible();

  await page.goto(`${still.origin}/demo/`);
  await expect(page.getByRole('heading', { name: 'Our blends' })).toBeVisible();
  await expect(page.locator('script[data-fruitback-client]')).toHaveCount(0);
});
