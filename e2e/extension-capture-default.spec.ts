import { type BrowserContext, type Page, expect } from '@playwright/test';
import {
  type LoadedExtension,
  addRule,
  mintPairing,
  mountTheSiteWidget,
  openBareSite,
  pairFromPopup,
  test,
} from './extension.ts';
import { WORKER_ORIGIN } from './pin.ts';

/**
 * The capture the composer of the extension joins by default (FRU-750), as the connector of the place
 * sets it: « Join a capture by default » on or off, « The element » or « The visible window ». The
 * worker says it in the read, beside `canAttach`. Off, the composer opens with no capture; « The
 * visible window » joins the whole visible tab, not the box around the element.
 *
 * The worker of the suite keeps the notes of its site in its own Linear in memory, which sets no
 * capture: the read it answers is taken on its way back through the relay, and `capture` added to it,
 * as a connector that sets one would answer. Everything else of the read is the worker's.
 *
 * `captureVisibleTab` needs `<all_urls>` here, as in `extension-capture.spec.ts`.
 */
test.use({ extraPermissions: ['<all_urls>'] });

const REVIEWER = 'E2E Capture default';

/** Every read of the page answers this capture, as a connector that sets it does. */
async function readsCapture(context: BrowserContext, capture: { join: boolean; area: 'element' | 'window' }) {
  await context.route(`${WORKER_ORIGIN}/feedback?**`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    // Only a reader the worker lets send files is told a capture: the worker does the same.
    if (body.canAttach === true) body.capture = capture;
    await route.fulfill({ response, json: body });
  });
}

/** A page of the site, its widget mounted, the reviewer paired: the composer is one click away. */
async function pairedPage(extension: LoadedExtension, site: string) {
  await addRule(extension, { mode: 'team', endpoint: WORKER_ORIGIN });
  const page = await extension.context.newPage();
  await openBareSite(page, site);
  await mountTheSiteWidget(page, WORKER_ORIGIN);
  await pairFromPopup(extension, page, (await mintPairing(REVIEWER, WORKER_ORIGIN)).code, REVIEWER);
  await page.bringToFront();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Nos formules' })).toBeVisible();
  await mountTheSiteWidget(page, WORKER_ORIGIN);

  return page;
}

/** Opens the composer on the latte card. */
async function compose(page: Page) {
  await page.getByRole('button', { name: 'Team feedback' }).click();
  await page.locator('[data-testid="card-latte"] .add').click();

  return page.getByRole('dialog', { name: 'New note', exact: true });
}

test('a place whose capture is off opens the composer with no capture, and a file can still be added', async ({
  extension,
}) => {
  await readsCapture(extension.context, { join: false, area: 'element' });
  const page = await pairedPage(extension, 'ext-capture-off');
  const files = await compose(page);

  // The capture of the page is asked after the composer opened. The captures are taken one at a time,
  // in order (`captures` of embed.ts): an element joined at the open would be in the list before it.
  await files.getByRole('button', { name: 'Take a screenshot' }).click();
  await files.getByRole('menuitem', { name: 'Capture the whole page' }).click();
  await expect(page.locator('.fruitback-composer-file').first()).toHaveAttribute('data-fruitback-file', 'ready');
  await expect(page.locator('.fruitback-composer-file-name')).toHaveText(['page.png']);
});

test('a place whose capture is the visible window joins the whole window, framed on the element', async ({
  extension,
}) => {
  await readsCapture(extension.context, { join: true, area: 'window' });
  const page = await pairedPage(extension, 'ext-capture-window');
  await compose(page);

  const shot = page.locator('.fruitback-composer-file').first();
  await expect(shot).toHaveAttribute('data-fruitback-file', 'local');
  await expect(page.locator('.fruitback-composer-file-name')).toHaveText(['window.png']);
  const thumb = shot.locator('[data-fruitback-file-thumb] img');
  await expect(thumb).toHaveJSProperty('complete', true);
  // The whole visible tab: as wide as the window, at the scale of its pixels, not the box of the card.
  const width = await thumb.evaluate((image) => (image as HTMLImageElement).naturalWidth);
  const expected = await page.evaluate(() => Math.round(window.innerWidth * window.devicePixelRatio));
  expect(Math.abs(width - expected)).toBeLessThanOrEqual(2);
});
