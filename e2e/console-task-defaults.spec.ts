import { type Page, type Route, expect, test } from '@playwright/test';
import { ACME, stubWorker } from './console-workspace.ts';

/**
 * The defaults of a task that Fruitback keeps (FRU-751): a site with no destination keeps its notes in
 * Fruitback, and the tab « Destinations » draws a row « Fruitback » with « Settings ». Its panel sets
 * the status, the assignee, the priority and the labels a task arrives with, and says « Action
 * required » when a saved default no longer exists.
 *
 * The worker is answered by stubs. They keep the defaults of the site, and every save the console sent.
 */
const CONSOLE = 'http://localhost:5178';
const SITE = 'staging.acme.dev';

type Defaults = { status?: string; assignee?: string; priority?: string; labels?: string[] };
type Read = { defaults: Defaults; gone: string[]; tasks: boolean };

const status = (key: string, stage: string, name: string | null, origin: 'tracker' | 'team', position: number) => ({
  source: 'own',
  key,
  name,
  stage,
  color: null,
  textColor: null,
  position,
  origin,
  hidden: false,
});
const STATUSES = [
  status('new', 'new', null, 'tracker', 0),
  status('waiting', 'todo', 'Waiting for the client', 'team', 1),
  status('todo', 'todo', null, 'tracker', 2),
  { ...status('parked', 'closed', 'Parked', 'team', 3), hidden: true },
];
const member = (id: string, name: string, role: string) => ({
  id: `m_${id}`,
  userId: id,
  role,
  createdAt: '2026-10-01T10:00:00.000Z',
  user: { id, email: `${name.toLowerCase()}@acme.dev`, name },
});

type Worker = { read: Read; saves: unknown[]; failedReads: number; failedLabels: boolean };

async function workerWith(page: Page, read: Read, failedReads = 0): Promise<Worker> {
  const worker: Worker = { read, saves: [], failedReads, failedLabels: false };
  const site = { id: 's1', origin: `https://${SITE}`, visibility: 'members' };
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown) => route.fulfill({ json: body });
    if (pathname === '/console/workspaces/w1/sites/s1/task-defaults') {
      if (route.request().method() === 'GET' && worker.failedReads > 0) {
        worker.failedReads -= 1;

        return route.fulfill({ status: 502, json: { error: 'store-unavailable' } });
      }
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        worker.saves.push(body);
        const defaults = Object.fromEntries(
          Object.entries(body).filter(([, value]) => value !== null && !(Array.isArray(value) && value.length === 0)),
        ) as Defaults;
        worker.read = { defaults, gone: [], tasks: true };
      }

      return json(worker.read);
    }
    if (pathname === '/console/workspaces/w1/sites/s1/statuses') return json({ statuses: STATUSES });
    if (pathname === '/console/workspaces/w1/labels') {
      if (worker.failedLabels) return route.fulfill({ status: 502, json: { error: 'store-unavailable' } });

      return json({ labels: [{ id: 'lbl_bug', name: 'Bug', color: '#dc2626' }] });
    }
    if (pathname.endsWith('/list-members')) {
      return json({ members: [member('a1', 'Ana', 'owner'), member('a2', 'Bo', 'member')], total: 2 });
    }

    return undefined;
  };
  await stubWorker(page, { workspaces: [ACME], answer, sites: [site] });

  return worker;
}

const places = (page: Page) => page.getByRole('list', { name: `Where the notes of ${SITE} stay` });
const fruitback = (page: Page) => places(page).locator('[data-place="fruitback"]');
const drawer = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Fruitback', exact: true }) });

async function choose(page: Page, label: RegExp, option: string): Promise<void> {
  await drawer(page).getByRole('button', { name: label }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('an owner sets what a task arrives with on the row « Fruitback » of a site with no destination (FRU-751)', async ({
  page,
}) => {
  const worker = await workerWith(page, { defaults: {}, gone: [], tasks: true });
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);

  await expect(fruitback(page)).toContainText('Fruitback');
  await expect(fruitback(page)).toContainText('Default settings');
  await fruitback(page).getByRole('button', { name: 'Settings of Fruitback', exact: true }).click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).locator('[data-task-defaults-gone]')).toHaveCount(0);

  // The statuses of the site that a task can take: no hidden one, and « New » is the default.
  await drawer(page)
    .getByRole('button', { name: /Status$/ })
    .click();
  await expect(page.getByRole('option')).toHaveText(['New, the default', 'Waiting for the client → To do', 'To do']);
  await page.getByRole('option', { name: 'Waiting for the client → To do', exact: true }).click();
  await choose(page, /Assignee$/, 'Bo');
  await choose(page, /Priority$/, 'High');
  await drawer(page).getByText('Bug', { exact: true }).click();

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ status: 'own:waiting', assignee: 'a2', priority: 'high', labels: ['lbl_bug'] }]);
  await expect(fruitback(page)).toContainText('4 settings');
});

test('says « Action required » when the person or the status of the defaults is gone, until a save (FRU-751)', async ({
  page,
}) => {
  const worker = await workerWith(page, {
    defaults: { status: 'own:removed', assignee: 'a9', priority: 'low' },
    gone: ['status', 'assignee'],
    tasks: true,
  });
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);

  await expect(fruitback(page).locator('[data-place-refused]')).toHaveText('Action required');
  await fruitback(page).getByRole('button', { name: 'Settings of Fruitback', exact: true }).click();
  const gone = drawer(page).locator('[data-task-defaults-gone]');
  await expect(gone).toContainText('The status was removed from the site, or hidden: new notes arrive in New.');
  await expect(gone).toContainText('The person left the workspace: new tasks arrive with nobody.');
  // The defaults kept are said as gone in their lists, to be changed.
  await expect(drawer(page).getByRole('button', { name: /Status$/ })).toContainText('A status removed from the site');
  await expect(drawer(page).getByRole('button', { name: /Assignee$/ })).toContainText(
    'A person who left the workspace',
  );

  await choose(page, /Status$/, 'New, the default');
  await choose(page, /Assignee$/, 'Nobody');
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ status: null, assignee: null, priority: 'low', labels: [] }]);
  await expect(fruitback(page).locator('[data-place-refused]')).toHaveCount(0);
  await expect(fruitback(page)).toContainText('1 setting');
});

test('draws no row « Fruitback » on a worker that keeps no task (FRU-751)', async ({ page }) => {
  await workerWith(page, { defaults: {}, gone: [], tasks: false });
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);

  await expect(page.getByText('Its notes stay in Fruitback, in this workspace.')).toBeVisible();
  await expect(page.locator('[data-place="fruitback"]')).toHaveCount(0);
});

test('a read of the defaults that failed says so on the row, and « Read again » reads them (FRU-751)', async ({
  page,
}) => {
  // Every read fails until the worker answers again.
  const worker = await workerWith(page, { defaults: { priority: 'high' }, gone: [], tasks: true }, Infinity);
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);

  await expect(fruitback(page)).toContainText('The settings did not load.');
  await expect(fruitback(page).getByRole('button', { name: 'Settings of Fruitback', exact: true })).toHaveCount(0);
  worker.failedReads = 0;
  await fruitback(page).getByRole('button', { name: 'Read again the settings of Fruitback' }).click();
  await expect(fruitback(page)).toContainText('1 setting');
  await expect(fruitback(page).getByRole('button', { name: 'Settings of Fruitback', exact: true })).toBeVisible();
});

test('saves nothing from a panel whose lists did not load, and says a removed label is taken off (FRU-751)', async ({
  page,
}) => {
  const worker = await workerWith(page, { defaults: { labels: ['lbl_gone'] }, gone: ['labels'], tasks: true });
  worker.failedLabels = true;
  await page.goto(`${CONSOLE}/w/w1/sites/s1/destinations`);
  await fruitback(page).getByRole('button', { name: 'Settings of Fruitback', exact: true }).click();

  await expect(drawer(page).locator('[data-task-defaults-failed]')).toBeVisible();
  await expect(drawer(page).getByRole('button', { name: 'Save' })).toBeDisabled();

  worker.failedLabels = false;
  await drawer(page).getByRole('button', { name: 'Try again' }).click();
  await expect(drawer(page).locator('[data-task-defaults-labels-gone]')).toHaveText(
    'A label that was removed is taken off the defaults when you save.',
  );
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ status: null, assignee: null, priority: null, labels: [] }]);
});
