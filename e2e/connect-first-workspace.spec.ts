import { type Page, expect } from '@playwright/test';
import { CONSOLE, type Worker, cloudWorker, finished, linkIn, served } from './cloud-worker.ts';
import { PLAYGROUND_ORIGIN, SITE_ON, openPopup, test } from './extension.ts';
import { AUTHENTICATED_WORKER_ORIGIN } from './worker-sessions.ts';
import { WORKER_ORIGIN } from './pin.ts';

test.use({ keepWelcome: true });

/**
 * A new account that starts from the extension (FRU-754, decision 4 of FRU-664 in
 * `docs/decisions/onboarding.md`): the welcome page signs in, the page « Connect » of the console
 * makes the first workspace before it connects the browser, and the popup adds the site and turns
 * it on. The person never opens the setup. The real extension, the real console and one worker of
 * the Cloud.
 *
 * The sample data is of nobody: `acme.dev`, invented names.
 */

let worker: Worker | undefined;

test.afterEach(async ({ extension }) => finished(extension.context, worker));

test('a new account signs in from the welcome page, and turns a site on from the popup, with no setup (FRU-754)', async ({
  extension,
}) => {
  test.setTimeout(90_000);
  worker = await cloudWorker();
  const { context } = extension;
  await served(context, worker);
  // The extension of the build speaks to the second worker of the suite: here, to this one.
  const cloud = worker.origin;
  await context.route(`${AUTHENTICATED_WORKER_ORIGIN}/**`, async (route) => {
    const asked = new URL(route.request().url());
    const response = await route.fetch({ url: `${cloud}${asked.pathname}${asked.search}`, maxRedirects: 0 });
    await route.fulfill({ response });
  });
  // Every address of the console that a tab shows, the navigations inside the console included: the
  // setup must be none of them.
  const opened: string[] = [];
  const follow = (page: Page): void => {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && frame.url().startsWith(CONSOLE)) opened.push(new URL(frame.url()).pathname);
    });
  };
  for (const page of context.pages()) follow(page);
  context.on('page', follow);

  const welcomeUrl = `chrome-extension://${extension.id}/welcome.html`;
  const welcome = context.pages().find((page) => page.url() === welcomeUrl);
  expect(welcome, 'the welcome page').toBeDefined();
  const connectOpens = context.waitForEvent('page', { predicate: (page) => page.url().includes('/connect') });
  await welcome!.getByRole('button', { name: 'Sign in with email' }).click();
  const connect = await connectOpens;

  // Nobody is signed in: the page « Connect » asks for the address, then goes back to the word.
  await expect(connect.getByRole('heading', { name: 'Sign in to connect this browser' })).toBeVisible({
    timeout: 15_000,
  });
  await connect.getByRole('textbox', { name: 'Work email' }).fill('ana@acme.dev');
  await connect.getByRole('button', { name: 'Email me a link' }).click();
  await expect.poll(async () => (await worker!.sent()).length).toBe(1);
  const link = await context.newPage();
  await link.goto(await linkIn(worker));
  const word = (await welcome!.locator('.word').innerText()).trim();
  await expect(connect.getByText(word, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(connect.locator('main dl > div').nth(2)).toHaveText('WorkspacesNo workspace yet');
  await connect.getByRole('button', { name: 'Connect Chrome', exact: true }).click();

  // The first workspace is made, named after the address, and the browser is connected to it.
  await expect(connect.getByRole('status')).toHaveText('Open the popup on any site of Acme. You can close this tab.', {
    timeout: 15_000,
  });
  await expect(welcome!.getByRole('status')).toHaveText('Signed in as ana@acme.dev.', { timeout: 20_000 });
  const me = await link.evaluate(async (origin) => {
    const answer = await fetch(`${origin}/console/me`, { credentials: 'include' });

    return (await answer.json()) as { workspaces: { name: string; role: string; slug?: string }[] };
  }, WORKER_ORIGIN);
  expect(me.workspaces).toEqual([expect.objectContaining({ name: 'Acme', role: 'owner', slug: 'acme' })]);

  // The site, not in a workspace yet: the popup offers it to the new workspace, and turns it on.
  const site = await context.newPage();
  await site.goto(`${PLAYGROUND_ORIGIN}/?widget=off`);
  await expect(site.getByRole('heading', { name: 'Nos formules' })).toBeVisible();
  const popup = await openPopup(extension, site);
  await expect(popup.getByRole('heading', { level: 1, name: 'Leave notes on this site?' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(popup.getByText('Not in your sites yet')).toBeVisible();
  await popup.getByRole('button', { name: 'Turn on' }).click();
  await expect(popup.getByRole('img', { name: SITE_ON })).toBeVisible({ timeout: 15_000 });

  // The worker holds the site in the new workspace, and no page of the setup was opened.
  const sites = await link.evaluate(async (origin) => {
    const me = (await (await fetch(`${origin}/console/me`, { credentials: 'include' })).json()) as {
      workspaces: { id: string }[];
    };
    const answer = await fetch(`${origin}/console/workspaces/${me.workspaces[0]?.id}/sites`, {
      credentials: 'include',
    });

    return ((await answer.json()) as { sites: { origin: string }[] }).sites.map((each) => each.origin);
  }, WORKER_ORIGIN);
  expect(sites).toEqual([PLAYGROUND_ORIGIN]);
  expect(opened.filter((path) => path.startsWith('/setup'))).toEqual([]);
  // The control: the pages of the console were read, so an empty list is a result.
  expect(opened.filter((path) => path.startsWith('/connect/')).length).toBeGreaterThan(0);
});
