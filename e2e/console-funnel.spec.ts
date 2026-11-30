import { type BrowserContext, type Page, expect, test } from '@playwright/test';
import { CONSOLE, type Worker, cloudWorker, finished, served } from './cloud-worker.ts';

/**
 * The steps the browser sends to PostHog (FRU-756), after « Accept » only, against the worker of the
 * test Cloud: `GET /analytics` gives `https://posthog.test`, and the browser of the test answers that
 * host itself and keeps every request. Nothing leaves the machine, and no code of PostHog is loaded.
 */

const POSTHOG = 'https://posthog.test';
/** The address of a site that came from the landing: a host of the test, answered by the test. */
const SITE = 'https://acme.test';

let worker: Worker;
const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of contexts.splice(0)) {
    await finished(context, undefined);
    await context.close();
  }
  await worker?.close();
});

/** A browser on the console of the test Cloud, with every request to PostHog it sent. */
async function aBrowser(browser: import('@playwright/test').Browser) {
  worker = await cloudWorker({ posthog: true });
  const context = await browser.newContext();
  contexts.push(context);
  await served(context, worker);
  const steps: { event: string; distinct_id: string; properties: Record<string, unknown> }[] = [];
  const asked: string[] = [];
  context.on('request', (request) => {
    if (new URL(request.url()).origin === POSTHOG) asked.push(request.url());
  });
  await context.route(`${POSTHOG}/**`, async (route) => {
    steps.push(route.request().postDataJSON() as (typeof steps)[number]);
    await route.fulfill({ contentType: 'application/json', body: '{"status":"Ok"}' });
  });
  // The site the setup frames is a page of the test: no request reaches a real site.
  await context.route(`${SITE}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Acme</title><h1>Acme</h1>' }),
  );
  const page = await context.newPage();

  return { context, page, steps, asked };
}

const banner = (page: Page) => page.getByRole('region', { name: 'Cookies on Fruitback Cloud' });

/** The cookies of the console that PostHog or the funnel would write. */
async function funnelCookies(context: BrowserContext): Promise<string[]> {
  return (await context.cookies(CONSOLE)).map((each) => each.name).filter((name) => name !== 'fruitback_consent');
}

test.describe('the steps of the browser, after the consent (FRU-756)', () => {
  test('sends nothing and writes no cookie before an answer, and sends setup_opened after « Accept »', async ({
    browser,
  }) => {
    const { context, page, steps, asked } = await aBrowser(browser);
    await page.goto(`${CONSOLE}/setup?site=${encodeURIComponent(SITE)}`);
    await expect(banner(page)).toBeVisible();
    // The page read /analytics, drew the banner, and waits for an answer: nothing to PostHog yet.
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible();
    expect(asked).toEqual([]);
    expect(await funnelCookies(context)).toEqual([]);

    await banner(page).getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => steps.length).toBe(1);
    const [opened] = steps;
    expect(opened?.event).toBe('setup_opened');
    expect(opened?.properties).toEqual({ from: 'landing', $lib: 'fruitback-console', $geoip_disable: true });
    expect(asked).toEqual([`${POSTHOG}/i/v0/e/`]);
    // The id of the funnel, and no cookie of PostHog: no code of PostHog ran.
    expect(await funnelCookies(context)).toEqual(['fruitback_funnel_id']);
    const id = (await context.cookies(CONSOLE)).find((each) => each.name === 'fruitback_funnel_id')?.value;
    expect(opened?.distinct_id).toBe(id);
  });

  test('sends nothing after « Refuse », even when the setup opens again', async ({ browser }) => {
    const { context, page, asked } = await aBrowser(browser);
    await page.goto(`${CONSOLE}/setup`);
    await banner(page).getByRole('button', { name: 'Refuse' }).click();
    await expect(banner(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible();
    expect(asked).toEqual([]);
    expect(await funnelCookies(context)).toEqual([]);
  });

  test('erases the id and stops at « Refuse » given after « Accept »', async ({ browser }) => {
    const { context, page, steps } = await aBrowser(browser);
    await page.goto(`${CONSOLE}/setup`);
    await banner(page).getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => steps.length).toBe(1);
    expect(steps[0]?.properties.from).toBe('direct');
    expect(await funnelCookies(context)).toEqual(['fruitback_funnel_id']);

    // « Cookie settings » is in My account; the banner of the landing writes the same cookie. Here the
    // answer is changed as the page itself changes it: through the banner, opened again.
    await page.evaluate(() => {
      document.cookie = 'fruitback_consent=; Max-Age=0; Path=/';
    });
    await page.reload();
    await banner(page).getByRole('button', { name: 'Refuse' }).click();
    await expect.poll(() => funnelCookies(context)).toEqual([]);
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible();
    expect(steps.length).toBe(1);
  });
});
