import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { type BrowserContext, type Page, expect, test } from '@playwright/test';
import { CONSOLE, SESSION_COOKIE, type Worker, cloudWorker, finished, served } from './cloud-worker.ts';
import { openMyAccount } from './console-workspace.ts';

/**
 * The banner of the cookies of Fruitback Cloud (FRU-758), in a browser, against a worker of the test
 * Cloud on PGlite whose funnel sends to a PostHog inside its process: nothing leaves the machine.
 *
 * The banner shows when the worker answers `GET /analytics`. A worker without the funnel answers
 * `404`, as a self-hosted one does, and the console draws nothing: that is the control of each case.
 */

const TODAY = new Date().toISOString().slice(0, 10);
/** The host the funnel of the test worker sends to: a page of the console must never ask it. */
const POSTHOG_HOST = 'posthog.test';

let worker: Worker;
const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of contexts.splice(0)) {
    await finished(context, undefined);
    await context.close();
  }
  await worker?.close();
});

/** A browser of its own on the console of `worker`, with every request it sends to another host. */
async function browserOn(browser: import('@playwright/test').Browser, locale = 'en-US') {
  const context = await browser.newContext({ locale });
  contexts.push(context);
  await served(context, worker);
  const asked: string[] = [];
  context.on('request', (request) => asked.push(new URL(request.url()).host));
  const page = await context.newPage();

  return { context, page, asked };
}

/** The cookies a page of the console reads, by name, with no session cookie of the worker. */
async function consoleCookies(context: BrowserContext): Promise<string[]> {
  return (await context.cookies(CONSOLE)).map((each) => `${each.name}=${each.value}`);
}

/**
 * The cookies after « Accept »: the answer, and the id of the funnel that FRU-756 writes with it, a
 * random id of ours. Its value is not compared: it changes at each run.
 */
const ACCEPTED = [`fruitback_consent=granted.${TODAY}`, expect.stringMatching(/^fruitback_funnel_id=[0-9a-f-]{36}$/)];

const banner = (page: Page) => page.getByRole('region', { name: 'Cookies on Fruitback Cloud' });

/** Signs `email` in by the link of the mail, from the setup, as a person does. */
async function signIn(page: Page, email: string): Promise<void> {
  const before = (await worker.sent()).length;
  await page.getByRole('textbox', { name: 'Work email' }).fill(email);
  await page.getByRole('button', { name: 'Email me a link', exact: true }).click();
  await expect.poll(async () => (await worker.sent()).length).toBe(before + 1);
  const link = /http:\/\/\S+\/sign-in#\S+/.exec((await worker.sent()).at(-1) ?? '')?.[0];
  expect(link, 'no sign-in link in the message').toBeDefined();
  await page.goto(link as string);
  await expect(page.getByRole('heading', { name: 'Current step: Your site' })).toBeVisible();
}

/**
 * The screen « Sites » of the workspace the setup made: `/` would lead back to the setup, which has a
 * step left. As `console-account.spec.ts` reaches it.
 */
async function toTheWorkspace(page: Page): Promise<void> {
  const read = (await worker.received())
    .map((each) => /^\/console\/workspaces\/(ws_[0-9a-f]{20})\/sites$/.exec(each.path)?.[1])
    .filter((id) => id !== undefined);
  await page.goto(`${CONSOLE}/w/${read.at(-1) as string}/sites`);
  await expect(page.getByRole('heading', { name: 'No site yet' })).toBeVisible();
}

/** The answer the account of the cookie holds, as `GET /console/me` gives it to the worker. */
async function consentOfAccount(context: BrowserContext): Promise<unknown> {
  const cookie = (await context.cookies(`${worker.origin}/console/me`)).find((each) => each.name === SESSION_COOKIE);
  const answer = await fetch(`${worker.origin}/console/me`, {
    headers: { Origin: CONSOLE, Cookie: `${SESSION_COOKIE}=${cookie?.value}` },
  });

  return ((await answer.json()) as { account: { analyticsConsent?: unknown } }).account.analyticsConsent;
}

/** Writes an answer on the account of the cookie, as another browser of the person would. */
async function answerOnAccount(context: BrowserContext, body: Record<string, unknown>): Promise<void> {
  const cookie = (await context.cookies(`${worker.origin}/console/me`)).find((each) => each.name === SESSION_COOKIE);
  const answer = await fetch(`${worker.origin}/console/me/analytics-consent`, {
    method: 'POST',
    headers: { Origin: CONSOLE, Cookie: `${SESSION_COOKIE}=${cookie?.value}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(answer.status).toBe(200);
}

/** The answer and its date, as `GET /console/me` gives them to the console. */
async function answerOfAccount(context: BrowserContext): Promise<unknown> {
  const cookie = (await context.cookies(`${worker.origin}/console/me`)).find((each) => each.name === SESSION_COOKIE);
  const answer = await fetch(`${worker.origin}/console/me`, {
    headers: { Origin: CONSOLE, Cookie: `${SESSION_COOKIE}=${cookie?.value}` },
  });
  const { account } = (await answer.json()) as {
    account: { analyticsConsent?: unknown; analyticsConsentAt?: unknown };
  };

  return { consent: account.analyticsConsent, at: account.analyticsConsentAt };
}

test.describe('the banner of the cookies of the Cloud (FRU-758)', () => {
  test('refusing writes fruitback_consent=denied and nothing else, and no request goes to PostHog', async ({
    browser,
  }) => {
    worker = await cloudWorker({ posthog: true });
    const { context, page, asked } = await browserOn(browser);
    await page.goto(`${CONSOLE}/setup`);
    await expect(banner(page)).toBeVisible();
    expect(await consoleCookies(context)).toEqual([]);

    // « Refuse » is as easy as « Accept »: the same size, the same weight, side by side.
    const refuse = banner(page).getByRole('button', { name: 'Refuse' });
    const accept = banner(page).getByRole('button', { name: 'Accept' });
    const [left, right] = [await refuse.boundingBox(), await accept.boundingBox()];
    expect(left?.width).toBe(right?.width);
    expect(left?.height).toBe(right?.height);
    expect(left?.y).toBe(right?.y);
    const look = (button: typeof refuse) =>
      button.evaluate((each) => {
        const style = getComputedStyle(each);

        return [style.fontWeight, style.fontSize, style.color, style.backgroundColor, style.borderColor];
      });
    expect(await look(refuse)).toEqual(await look(accept));
    expect(
      (await new AxeBuilder({ page }).include('section[aria-labelledby="consent-title"]').analyze()).violations,
    ).toEqual([]);

    await refuse.click();
    await expect(banner(page)).toHaveCount(0);
    expect(await consoleCookies(context)).toEqual([`fruitback_consent=denied.${TODAY}`]);
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(asked.filter((host) => host.endsWith(POSTHOG_HOST))).toEqual([]);
  });

  test('accepting writes granted, and the account of a person signed in keeps it', async ({ browser }) => {
    worker = await cloudWorker({ posthog: true });
    const { context, page } = await browserOn(browser);
    await page.goto(`${CONSOLE}/setup`);
    await signIn(page, 'alice@acme.dev');
    expect(await consentOfAccount(context)).toBeUndefined();

    await banner(page).getByRole('button', { name: 'Accept' }).click();
    await expect(banner(page)).toHaveCount(0);
    expect((await consoleCookies(context)).toSorted()).toEqual(ACCEPTED);
    await expect.poll(() => consentOfAccount(context)).toBe('granted');
  });

  test('« Cookie settings » of My account changes the answer, in the browser and on the account', async ({
    browser,
  }) => {
    worker = await cloudWorker({ posthog: true });
    const { context, page } = await browserOn(browser);
    await page.goto(`${CONSOLE}/setup`);
    await signIn(page, 'alice@acme.dev');
    await banner(page).getByRole('button', { name: 'Refuse' }).click();
    await expect.poll(() => consentOfAccount(context)).toBe('denied');
    await toTheWorkspace(page);
    await openMyAccount(page);

    const card = page.getByRole('region', { name: 'Cookie settings' });
    await expect(card.getByRole('status')).toContainText(`You refused the measure on ${TODAY}.`);
    await card.getByRole('button', { name: 'Change' }).click();
    await banner(page).getByRole('button', { name: 'Accept' }).click();
    await expect(card.getByRole('status')).toContainText(`You accepted the measure on ${TODAY}.`);
    expect((await consoleCookies(context)).toSorted()).toEqual(ACCEPTED);
    await expect.poll(() => consentOfAccount(context)).toBe('granted');
  });

  test('keeps the more recent answer, of the account or of the browser, and « Cookie settings » shows its day (FRU-769)', async ({
    browser,
  }) => {
    worker = await cloudWorker({ posthog: true });
    const { context, page } = await browserOn(browser);
    // « Accept » given on the landing some days ago, before any account.
    const landingDay = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    await context.addCookies([{ name: 'fruitback_consent', value: `granted.${landingDay}`, url: CONSOLE }]);
    await page.goto(`${CONSOLE}/setup`);
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await signIn(page, 'alice@acme.dev');
    // The account held nothing: it takes the answer of the browser, with the day it was given.
    await expect
      .poll(() => answerOfAccount(context))
      .toEqual({ consent: 'granted', at: `${landingDay}T00:00:00.000Z` });

    // Today, the person refuses in another browser: that answer is newer than the cookie of this one.
    await answerOnAccount(context, { consent: 'denied' });
    await toTheWorkspace(page);
    await openMyAccount(page);
    const card = page.getByRole('region', { name: 'Cookie settings' });
    await expect(card.getByRole('status')).toContainText(`You refused the measure on ${TODAY}.`);
    expect(await consoleCookies(context)).toContain(`fruitback_consent=denied.${TODAY}`);
    expect((await answerOfAccount(context)) as { consent: unknown }).toMatchObject({ consent: 'denied' });
    await expect(banner(page)).toHaveCount(0);
  });

  test('a worker that answers no /analytics, as a self-hosted one, draws no banner and no « Cookie settings »', async ({
    browser,
  }) => {
    worker = await cloudWorker();
    const { context, page } = await browserOn(browser);
    const analytics = page.waitForResponse((response) => new URL(response.url()).pathname === '/analytics');
    await page.goto(`${CONSOLE}/setup`);
    expect((await analytics).status()).toBe(404);
    await signIn(page, 'alice@acme.dev');
    await expect(banner(page)).toHaveCount(0);
    await toTheWorkspace(page);
    await openMyAccount(page);
    await expect(page.locator('main h1')).toHaveText('Profile');
    await expect(page.getByRole('region', { name: 'Cookie settings' })).toHaveCount(0);
    expect(await consoleCookies(context)).toEqual([]);
  });

  test('speaks French to a French browser', async ({ browser }) => {
    worker = await cloudWorker({ posthog: true });
    const { page } = await browserOn(browser, 'fr-FR');
    await page.goto(`${CONSOLE}/setup`);
    const french = page.getByRole('region', { name: 'Les cookies de Fruitback Cloud' });
    await expect(french).toBeVisible();
    await expect(french.getByRole('button', { name: 'Refuser' })).toBeVisible();
    await expect(french.getByRole('button', { name: 'Accepter' })).toBeVisible();
  });
});

test.describe('the banner of the cookies on the landing (FRU-758)', () => {
  const LANDING = 'https://landing.test';
  const API = 'https://api.landing.test';
  // From the root of the repository, where Playwright runs: a spec is compiled with no `import.meta`.
  const SCRIPT = readFileSync('docs/assets/consent.js', 'utf8');

  /** A page with the foot of the landing and its script, against a worker that answers `analytics`. */
  async function landing(page: Page, analytics: number): Promise<void> {
    await page.route(`${LANDING}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/assets/consent.js') return route.fulfill({ contentType: 'text/javascript', body: SCRIPT });

      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><script src="/assets/consent.js" data-api="${API}" defer></script></head>
<body><main><h1>Fruitback</h1></main><footer><nav><ul><li><a href="/privacy.html">Privacy</a></li>
<li><button type="button" class="foot-link" data-consent-settings hidden>Cookie settings</button></li></ul></nav></footer></body></html>`,
      });
    });
    await page.route(`${API}/analytics`, (route) =>
      route.fulfill({
        status: analytics,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': LANDING },
        body: analytics === 200 ? '{"key":"phc_test","host":"https://posthog.test"}' : '{"error":"not-found"}',
      }),
    );
    await page.goto(`${LANDING}/`);
  }

  test('refusing writes denied, and « Cookie settings » in the foot changes it to granted', async ({ page }) => {
    await landing(page, 200);
    await expect(banner(page)).toBeVisible();
    await banner(page).getByRole('button', { name: 'Refuse' }).click();
    await expect(banner(page)).toHaveCount(0);
    const cookies = async () => (await page.context().cookies(LANDING)).map((each) => `${each.name}=${each.value}`);
    expect(await cookies()).toEqual([`fruitback_consent=denied.${TODAY}`]);

    await page.getByRole('button', { name: 'Cookie settings' }).click();
    await banner(page).getByRole('button', { name: 'Accept' }).click();
    expect((await cookies()).toSorted()).toEqual(ACCEPTED);
  });

  test('shows no banner and no « Cookie settings » when the worker answers no /analytics', async ({ page }) => {
    const analytics = page.waitForResponse((response) => response.url() === `${API}/analytics`);
    await landing(page, 404);
    expect((await analytics).status()).toBe(404);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cookie settings' })).toBeHidden();
  });
});
