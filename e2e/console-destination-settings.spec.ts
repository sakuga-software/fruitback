import { type Page, type Route, expect, test } from '@playwright/test';
import { ACME, stubWorker, fulfillSites } from './console-workspace.ts';

/**
 * The panel « Settings » of a place where the notes of a site go (FRU-743): opened from its row in the
 * tab « Destinations », and from the panel of its connector. It says that the settings are shared by
 * every site that sends to the place, shows only what the connector lists in `capabilities`, and says
 * « Action required » for a setting the tracker refused, until the next save. The board is
 * `design/destination-settings/` (frames A, B and F).
 *
 * The worker is answered by stubs. They keep the settings of each connector, and every save the
 * console sent, so a spec reads the body the worker would get.
 */
const CONSOLE = 'http://localhost:5178';
const SITE = 'staging.acme.dev';

type Settings = {
  showComments: boolean;
  stages: Record<string, string>;
  refused?: Record<string, { setting: string; cause: string; since: string; count: number }>;
};
const DEFAULTS: Settings = { showComments: true, stages: {} };
const REFUSED: Settings = {
  ...DEFAULTS,
  refused: {
    t1: {
      setting: 'state',
      cause: 'The state was removed from the team.',
      since: '2026-11-27T09:00:00.000Z',
      count: 3,
    },
  },
};

type Worker = {
  /** The settings of the Linear, as the worker keeps them. */
  linear: Settings;
  /** Every save the console sent, as it sent it. */
  saves: unknown[];
  /** The next save fails, as a worker that did not answer. */
  failNext: boolean;
};

async function workerWith(page: Page, linear: Settings = DEFAULTS): Promise<Worker> {
  const worker: Worker = { linear, saves: [], failNext: false };
  const connectors = () => [
    {
      id: 'c1',
      kind: 'linear',
      label: 'Linear · Ana',
      createdAt: '2026-10-01T10:00:00.000Z',
      settings: worker.linear,
      capabilities: ['replies'],
    },
    {
      id: 'g1',
      kind: 'github',
      label: 'GitHub App · acme',
      createdAt: '2026-10-20T10:00:00.000Z',
      settings: DEFAULTS,
      capabilities: [],
    },
    // A worker of before FRU-743 lists no capabilities: its places have no panel.
    { id: 's2', kind: 'slack', label: 'Slack · Acme', createdAt: '2026-10-21T10:00:00.000Z', settings: DEFAULTS },
  ];
  const site = () => ({
    id: 's1',
    origin: `https://${SITE}`,
    visibility: 'members',
    destinations: [
      { connector: 'c1', teamId: 't1', label: 'Linear · Web' },
      { connector: 'g1', teamId: 'acme/shop', label: 'GitHub · acme/shop', private: true },
      { connector: 's2', teamId: 'C1', label: 'Slack · #qa-shop' },
    ],
  });
  const save = async (route: Route) => {
    worker.saves.push(route.request().postDataJSON());
    if (worker.failNext) {
      worker.failNext = false;

      return route.fulfill({ status: 502, json: { error: 'store-unavailable' } });
    }
    const body = route.request().postDataJSON() as { place?: string; showComments?: boolean };
    const { refused, ...kept } = worker.linear;
    const left = Object.fromEntries(Object.entries(refused ?? {}).filter(([key]) => key !== body.place));
    worker.linear = {
      ...kept,
      ...(body.showComments === undefined ? {} : { showComments: body.showComments }),
      ...(Object.keys(left).length === 0 ? {} : { refused: left }),
    };

    return route.fulfill({ json: { settings: worker.linear, capabilities: ['replies'] } });
  };
  // Not `async`: what this does not answer must be `undefined`, so the stub of the workspace answers it.
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown) => route.fulfill({ json: body });
    if (!pathname.startsWith('/console/workspaces/w1/')) return undefined;
    if (pathname.endsWith('/connectors/c1/settings') && route.request().method() === 'POST') return save(route);
    if (pathname.endsWith('/connectors')) {
      return json({ connectors: connectors(), available: true, linearOAuth: true, githubApp: true });
    }
    const read = fulfillSites(route, [site()]);
    if (read !== false) return read;
    if (pathname.endsWith('/c1/teams')) return json({ teams: [] });
    if (pathname.endsWith('/g1/repositories')) return json({ repositories: [] });
    if (pathname.endsWith('/s2/places')) return json({ places: [] });

    return undefined;
  };
  await stubWorker(page, { workspaces: [ACME], answer, sites: [site()] });

  return worker;
}

const places = (page: Page) => page.getByRole('list', { name: `Destinations of ${SITE}` });
const row = (page: Page, name: string) => places(page).locator('[data-place]').filter({ hasText: name });
/** The drawer of the panel: HeroUI gives it no name, so it is found by its title. */
/** The switch of the replies: its input is hidden, and a person presses its words. */
const toggleReplies = (page: Page) =>
  drawer(page).getByText('Show Linear comments as replies', { exact: true }).click();
const drawer = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Linear · Web', exact: true }) });

async function openDestinations(page: Page): Promise<void> {
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);
  await expect(places(page)).toBeVisible();
}

test('an owner opens the settings of a Linear place, sees only what it takes, and saves them (FRU-743)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await openDestinations(page);

  // Only the place whose connector takes a setting has a panel: not GitHub, not a worker of before.
  await expect(row(page, 'Linear · Web')).toContainText('Default settings');
  await expect(row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' })).toBeVisible();
  for (const other of ['GitHub · acme/shop', 'Slack · #qa-shop']) {
    await expect(row(page, other)).toBeVisible();
    await expect(row(page, other).getByRole('button', { name: /Settings/ })).toHaveCount(0);
  }

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText(
    'Shared by every site that sends to Linear · Web. A site that wants other settings sends to another team or project.',
  );
  await expect(drawer(page)).toContainText(
    'A change applies to the notes that come after it. The issues already sent do not change.',
  );
  await expect(drawer(page).locator('[data-setting-refused]')).toHaveCount(0);
  const replies = drawer(page).getByRole('switch', { name: 'Show Linear comments as replies' });
  await expect(replies).toBeChecked();

  // « Cancel » sends nothing.
  await toggleReplies(page);
  await drawer(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([]);

  // A save that changes nothing sends the place alone: the shared switch is not written back.
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ place: 't1' }]);
  worker.saves.length = 0;

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(replies).toBeChecked();
  await toggleReplies(page);
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  // Only what the panel shows, with the place: the worker keeps every other field.
  expect(worker.saves).toEqual([{ place: 't1', showComments: false }]);
  await expect(row(page, 'Linear · Web')).toContainText('1 setting');
});

test('a setting the tracker refused says « Action required » until the panel of the place saves (FRU-743)', async ({
  page,
}) => {
  const worker = await workerWith(page, REFUSED);
  await openDestinations(page);

  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveText('Action required');
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  const refusal = drawer(page).locator('[data-setting-refused="state"]');
  await expect(refusal).toContainText('Linear refused the status of arrival');
  await expect(refusal).toContainText('The state was removed from the team.');
  await expect(refusal).toContainText('3 issues arrived without it. Change it, then save.');

  // A save that fails keeps the panel open, with what the person chose.
  worker.failNext = true;
  const replies = drawer(page).getByRole('switch', { name: 'Show Linear comments as replies' });
  await toggleReplies(page);
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(
    drawer(page).getByRole('alert').filter({ hasText: 'These settings did not change. Try again.' }),
  ).toBeVisible();
  await expect(replies).not.toBeChecked();
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toBeVisible();

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([
    { place: 't1', showComments: false },
    { place: 't1', showComments: false },
  ]);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveCount(0);
  await expect(row(page, 'Linear · Web')).toContainText('1 setting');
});

test('the panel of a connector links each of its places to its settings (FRU-743)', async ({ page }) => {
  await workerWith(page, REFUSED);
  await page.goto(`${CONSOLE}/w/w1/connectors?connector=c1`);
  const sender = page.locator(`[data-site="${SITE}"]`);
  await expect(sender.locator('[data-place-refused]')).toHaveText('Action required');
  await sender.getByRole('link', { name: 'Settings of Linear · Web' }).click();

  await expect(page).toHaveURL(/\/w\/w1\/sites\/s1\/destinations\?settings=c1&place=t1$/);
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).locator('[data-setting-refused="state"]')).toBeVisible();
});
