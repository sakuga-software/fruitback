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
  template?: { title?: string; description?: string };
  details?: Record<string, boolean>;
  places?: Record<
    string,
    { state?: string; assignee?: string; labels?: string[]; priority?: string; milestone?: string }
  >;
  capture?: { join: boolean; area: 'element' | 'window' };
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
  /** FRU-745: how many reads of the states of Linear fail before one answers. */
  statesFailures: number;
  /** FRU-747: how many reads of the people of a place fail before one answers. */
  peopleFailures: number;
  /** FRU-747: the places whose people the console asked for, by connector. */
  peopleAsked: string[];
  /** FRU-746: the settings of the Asana, and the query of each read of its states. */
  asana: Settings;
  asanaReads: string[];
};

/**
 * What each kind lists in `capabilities`. FRU-744: the template and the details join Linear and Slack;
 * a Slack absent here is a worker of before FRU-743, which lists none.
 */
type Takes = { linear: string[]; slack?: string[]; github?: string[]; asana?: string[] };

/** FRU-746: the project of Asana a site sends to, when the worker has an Asana. */
const ASANA_PROJECT = '1200000000000010';

async function workerWith(
  page: Page,
  linear: Settings = DEFAULTS,
  takes: Takes = { linear: ['replies'] },
  asana: Settings = DEFAULTS,
): Promise<Worker> {
  const worker: Worker = {
    linear,
    saves: [],
    failNext: false,
    statesFailures: 0,
    peopleFailures: 0,
    peopleAsked: [],
    asana,
    asanaReads: [],
  };
  const connectors = () => [
    {
      id: 'c1',
      kind: 'linear',
      label: 'Linear · Ana',
      createdAt: '2026-10-01T10:00:00.000Z',
      settings: worker.linear,
      capabilities: takes.linear,
    },
    {
      id: 'g1',
      kind: 'github',
      label: 'GitHub App · acme',
      createdAt: '2026-10-20T10:00:00.000Z',
      settings: DEFAULTS,
      capabilities: takes.github ?? [],
    },
    // FRU-746: an Asana, only for the specs that give it capabilities.
    ...(takes.asana === undefined
      ? []
      : [
          {
            id: 'a1',
            kind: 'asana',
            label: 'Asana · Acme',
            createdAt: '2026-10-22T10:00:00.000Z',
            settings: worker.asana,
            capabilities: takes.asana,
          },
        ]),
    // A worker of before FRU-743 lists no capabilities: its places have no panel.
    {
      id: 's2',
      kind: 'slack',
      label: 'Slack · Acme',
      createdAt: '2026-10-21T10:00:00.000Z',
      settings: DEFAULTS,
      ...(takes.slack === undefined ? {} : { capabilities: takes.slack }),
    },
  ];
  const site = () => ({
    id: 's1',
    origin: `https://${SITE}`,
    visibility: 'members',
    destinations: [
      { connector: 'c1', teamId: 't1', label: 'Linear · Web' },
      { connector: 'g1', teamId: 'acme/shop', label: 'GitHub · acme/shop', private: true },
      { connector: 's2', teamId: 'C1', label: 'Slack · #qa-shop' },
      ...(takes.asana === undefined ? [] : [{ connector: 'a1', teamId: ASANA_PROJECT, label: 'Asana · Website' }]),
    ],
  });
  /** FRU-746: a save of the Asana keeps its places and ends the refusal of the place, as the worker does. */
  const saveAsana = (route: Route) => {
    const body = route.request().postDataJSON() as { place?: string; places?: Record<string, { state?: string }> };
    worker.saves.push(body);
    const { refused, places, ...kept } = worker.asana;
    const left = Object.fromEntries(Object.entries(refused ?? {}).filter(([key]) => key !== body.place));
    worker.asana = {
      ...kept,
      places: { ...places, ...body.places },
      ...(Object.keys(left).length === 0 ? {} : { refused: left }),
    };

    return route.fulfill({ json: { settings: worker.asana, capabilities: takes.asana } });
  };

  const save = async (route: Route) => {
    worker.saves.push(route.request().postDataJSON());
    if (worker.failNext) {
      worker.failNext = false;

      return route.fulfill({ status: 502, json: { error: 'store-unavailable' } });
    }
    const body = route.request().postDataJSON() as Partial<Settings> & {
      place?: string;
      template?: Settings['template'] | null;
      details?: Settings['details'] | null;
      places?: Record<string, NonNullable<Settings['places']>[string] | null>;
      capture?: Settings['capture'] | null;
    };
    const { refused, template, details, places, capture, ...kept } = worker.linear;
    const nextPlaces = Object.fromEntries(
      Object.entries({ ...places, ...body.places }).filter(
        (entry): entry is [string, NonNullable<Settings['places']>[string]] => entry[1] !== null,
      ),
    );
    const left = Object.fromEntries(Object.entries(refused ?? {}).filter(([key]) => key !== body.place));
    const nextTemplate = body.template === undefined ? template : (body.template ?? undefined);
    const nextDetails = body.details === undefined ? details : (body.details ?? undefined);
    const nextCapture = body.capture === undefined ? capture : (body.capture ?? undefined);
    worker.linear = {
      ...kept,
      ...(body.showComments === undefined ? {} : { showComments: body.showComments }),
      ...(nextTemplate === undefined ? {} : { template: nextTemplate }),
      ...(nextDetails === undefined ? {} : { details: nextDetails }),
      ...(nextCapture === undefined ? {} : { capture: nextCapture }),
      ...(Object.keys(nextPlaces).length === 0 ? {} : { places: nextPlaces }),
      ...(Object.keys(left).length === 0 ? {} : { refused: left }),
    };

    return route.fulfill({ json: { settings: worker.linear, capabilities: takes.linear } });
  };
  // Not `async`: what this does not answer must be `undefined`, so the stub of the workspace answers it.
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown) => route.fulfill({ json: body });
    if (!pathname.startsWith('/console/workspaces/w1/')) return undefined;
    if (pathname.endsWith('/connectors/c1/settings') && route.request().method() === 'POST') return save(route);
    if (pathname.endsWith('/connectors/a1/settings') && route.request().method() === 'POST') return saveAsana(route);
    // FRU-746: the sections of the project of the place, which the panel names with `?place=`.
    if (pathname.endsWith('/connectors/a1/states')) {
      worker.asanaReads.push(new URL(route.request().url()).search);

      return json({
        states: [
          { id: '1300000000000001', name: 'To do', teamId: ASANA_PROJECT, stage: 'new' },
          { id: '1300000000000002', name: 'Doing', teamId: ASANA_PROJECT, stage: 'progress' },
        ],
        settings: worker.asana,
      });
    }
    if (pathname.endsWith('/connectors')) {
      return json({ connectors: connectors(), available: true, linearOAuth: true, githubApp: true });
    }
    const read = fulfillSites(route, [site()]);
    if (read !== false) return read;
    if (pathname.endsWith('/c1/teams')) return json({ teams: [] });
    // FRU-745: the states of the teams the sites send to, the team of the place and another one.
    if (pathname.endsWith('/connectors/c1/states')) {
      if (worker.statesFailures > 0) {
        worker.statesFailures -= 1;

        return route.fulfill({ status: 502, json: { error: 'connector-failed' } });
      }

      return json({
        states: [
          { id: 'st_triage', name: 'Triage', type: 'triage', teamId: 't1', team: 'Web', stage: 'new' },
          { id: 'st_todo', name: 'Todo', type: 'unstarted', teamId: 't1', team: 'Web', stage: 'todo' },
          { id: 'st_other', name: 'Backlog', type: 'backlog', teamId: 't9', team: 'Other', stage: 'new' },
        ],
        settings: worker.linear,
      });
    }
    // FRU-747: the people of one place, a Linear team or a GitHub repository.
    const people = /\/connectors\/(c1|g1)\/people$/.exec(pathname);
    if (people !== null) {
      const place = new URL(route.request().url()).searchParams.get('place') ?? '';
      worker.peopleAsked.push(`${people[1]}:${place}`);
      if (worker.peopleFailures > 0) {
        worker.peopleFailures -= 1;

        return route.fulfill({ status: 502, json: { error: 'connector-failed' } });
      }
      if (people[1] === 'g1') return json({ people: [{ id: 'octo-ana', name: 'octo-ana' }] });

      return json({
        people: [
          { id: 'u_ana', name: 'Ana Lopez', detail: '@ana' },
          { id: 'u_bo', name: 'Bo' },
        ],
      });
    }
    // FRU-749: what the Linear place offers: its labels, the priorities, and no milestone (no project).
    if (pathname.endsWith('/connectors/c1/options')) {
      return json({
        labels: [
          { id: 'label_bug', name: 'Bug' },
          { id: 'label_web', name: 'Web' },
        ],
        priorities: [
          { id: '1', name: 'Urgent' },
          { id: '2', name: 'High' },
        ],
        milestones: [],
      });
    }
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

test('an owner writes the template of the title and the description, sees the preview, and ticks the details (FRU-744)', async ({
  page,
}) => {
  const worker = await workerWith(page, DEFAULTS, {
    linear: ['replies', 'template', 'details'],
    slack: ['template', 'details'],
  });
  await openDestinations(page);

  // Slack takes the template and the details: its place has a panel, with no replies to show.
  await row(page, 'Slack · #qa-shop').getByRole('button', { name: 'Settings of Slack · #qa-shop' }).click();
  const slack = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Slack · #qa-shop', exact: true }) });
  await expect(slack.locator('[data-settings-template]')).toBeVisible();
  await expect(slack.locator('[data-settings-details]')).toBeVisible();
  await expect(slack.getByText('Show Linear comments as replies')).toHaveCount(0);
  await slack.getByRole('button', { name: 'Cancel' }).click();

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  const preview = drawer(page).locator('[data-preview]');
  // Empty fields: the issue of today, with its lines.
  await expect(drawer(page).locator('[data-preview-title]')).toHaveText(
    'The price wraps under the button on a narrow window.',
  );
  await expect(preview).toContainText('Component · CartTotal — src/cart/total.tsx:18');

  await drawer(page).getByRole('textbox', { name: 'Title' }).fill('[{{site}}] {{note.first_line}}');
  await expect(drawer(page).locator('[data-preview-title]')).toHaveText(
    '[https://shop.acme.dev] The price wraps under the button on a narrow window.',
  );
  await drawer(page)
    .getByRole('textbox', { name: 'Description' })
    .fill('{{note}}\n\nComponent · {{component}}\nBy {{author}}');

  // A variable the list does not have is refused with its name, and nothing is sent.
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page).locator('[data-template-problem]')).toHaveText('« {{author}} » is not a variable.');
  expect(worker.saves).toEqual([]);

  await drawer(page)
    .getByRole('textbox', { name: 'Description' })
    .fill('{{note}}\n\nComponent · {{component}}\nBy {{reporter}}');
  await expect(preview).toContainText('Component · CartTotal');
  await expect(preview).toContainText('By Ana (verified)');
  // An unticked box empties its variable, and the line goes from the preview.
  await drawer(page).getByText('Component', { exact: true }).click();
  await expect(preview).not.toContainText('Component ·');

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([
    {
      place: 't1',
      template: {
        title: '[{{site}}] {{note.first_line}}',
        description: '{{note}}\n\nComponent · {{component}}\nBy {{reporter}}',
      },
      details: { element: true, component: false, viewport: true, browser: false, reporter: true },
    },
  ]);
  await expect(row(page, 'Linear · Web')).toContainText('2 settings');
});

test('an owner chooses the status a note arrives in, and a status removed says « Action required » until then (FRU-745)', async ({
  page,
}) => {
  const worker = await workerWith(
    page,
    {
      ...DEFAULTS,
      // The words of Linear, with no stop at the end.
      refused: {
        t1: { setting: 'state', cause: 'Entity not found: WorkflowState', since: '2026-11-27T09:00:00.000Z', count: 3 },
      },
      places: { t1: { state: 'st_removed' } },
    },
    { linear: ['replies', 'state', 'template', 'details'] },
  );
  // The first read of the states fails: the panel says so, and « Try again » reads them again.
  worker.statesFailures = 1;
  await openDestinations(page);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveText('Action required');
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page).locator('[data-states-failed]')).toContainText('The statuses of Linear did not load.');
  await drawer(page).locator('[data-states-failed]').getByRole('button', { name: 'Try again' }).click();
  await expect(drawer(page).locator('[data-states-failed]')).toHaveCount(0);
  await expect(drawer(page).locator('[data-setting-refused="state"]')).toContainText(
    'Linear refused the status of arrival',
  );
  // The panel puts a stop after the words of Linear, before its own sentence.
  await expect(drawer(page).locator('[data-setting-refused="state"]')).toContainText(
    'Entity not found: WorkflowState. Since',
  );

  // The states of the team of the place only, each with its stage; the one kept and removed is said.
  const status = drawer(page).getByRole('button', { name: /Status of arrival/ });
  await expect(status).toContainText('A status removed from the team');
  await expect(drawer(page).locator('[data-settings-state]')).toContainText(
    'A status of another stage moves the note at once: a note that arrives in « Todo » is « To do », and leaves the new notes.',
  );
  await status.click();
  await expect(page.getByRole('option')).toHaveText([
    'The default of Linear',
    'Triage → New',
    'Todo → To do',
    'A status removed from the team',
  ]);
  await page.getByRole('option', { name: 'Triage → New', exact: true }).click();

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ place: 't1', places: { t1: { state: 'st_triage' } } }]);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveCount(0);
  await expect(row(page, 'Linear · Web')).toContainText('1 setting');
});

test('an owner chooses who an issue is assigned to, and a person who left says « Action required » until then (FRU-747)', async ({
  page,
}) => {
  const worker = await workerWith(
    page,
    {
      ...DEFAULTS,
      refused: {
        t1: { setting: 'assignee', cause: 'Entity not found: User', since: '2026-11-27T09:00:00.000Z', count: 2 },
      },
      places: { t1: { state: 'st_triage', assignee: 'u_left' } },
    },
    { linear: ['replies', 'state', 'assignee', 'template', 'details'], github: ['assignee', 'template', 'details'] },
  );
  // The first read of the people fails: the panel says so, and « Try again » reads them again.
  worker.peopleFailures = 1;
  await openDestinations(page);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveText('Action required');
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page).locator('[data-people-failed]')).toContainText('The people of Linear did not load.');
  await drawer(page).locator('[data-people-failed]').getByRole('button', { name: 'Try again' }).click();
  await expect(drawer(page).locator('[data-people-failed]')).toHaveCount(0);
  expect(worker.peopleAsked).toEqual(['c1:t1', 'c1:t1']);
  await expect(drawer(page).locator('[data-setting-refused="assignee"]')).toContainText('Linear refused the assignee');

  // The people of the place, « Nobody » first; the one kept who left the team is said.
  const assignee = drawer(page).getByRole('button', { name: /Assignee/ });
  await expect(assignee).toContainText('A person no longer in Linear');
  await assignee.click();
  await expect(page.getByRole('option')).toHaveText([
    'Nobody',
    'Ana Lopez · @ana',
    'Bo',
    'A person no longer in Linear',
  ]);
  await page.getByRole('option', { name: 'Ana Lopez · @ana', exact: true }).click();

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  // The place goes whole: the status of arrival the panel did not change goes back as it is.
  expect(worker.saves).toEqual([{ place: 't1', places: { t1: { state: 'st_triage', assignee: 'u_ana' } } }]);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveCount(0);

  // « Nobody » takes the assignee away, and keeps the status.
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page).getByRole('button', { name: /Assignee/ })).toContainText('Ana Lopez · @ana');
  await drawer(page)
    .getByRole('button', { name: /Assignee/ })
    .click();
  await page.getByRole('option', { name: 'Nobody', exact: true }).click();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves.at(-1)).toEqual({ place: 't1', places: { t1: { state: 'st_triage' } } });

  // A GitHub place has an assignee and no status of arrival: GitHub has none.
  await row(page, 'GitHub · acme/shop').getByRole('button', { name: 'Settings of GitHub · acme/shop' }).click();
  const github = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'GitHub · acme/shop', exact: true }) });
  await expect(github.getByRole('button', { name: /Assignee/ })).toContainText('Nobody');
  await expect(github.getByRole('button', { name: /Status of arrival/ })).toHaveCount(0);
  await github.getByRole('button', { name: /Assignee/ }).click();
  await expect(page.getByRole('option')).toHaveText(['Nobody', 'octo-ana']);
  expect(worker.peopleAsked.at(-1)).toBe('g1:acme/shop');
});

test('an owner chooses the section an Asana task arrives in, and a GitHub place says it has no status (FRU-746)', async ({
  page,
}) => {
  const worker = await workerWith(
    page,
    DEFAULTS,
    { linear: ['replies'], github: ['template', 'details'], asana: ['state', 'template', 'details'] },
    {
      ...DEFAULTS,
      // A section chosen once, then removed from the project in Asana.
      places: { [ASANA_PROJECT]: { state: '1300000000000099' } },
      refused: {
        [ASANA_PROJECT]: {
          setting: 'state',
          cause: 'Asana responded 400: memberships[0].section: Not a recognized ID: 1300000000000099',
          since: '2026-11-30T09:00:00.000Z',
          count: 2,
        },
      },
    },
  );
  await openDestinations(page);

  // Frame C: GitHub has no status of arrival, and its panel says so in one line, with no list.
  await row(page, 'GitHub · acme/shop').getByRole('button', { name: 'Settings of GitHub · acme/shop' }).click();
  const github = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'GitHub · acme/shop', exact: true }) });
  await expect(github.locator('[data-settings-state] h3')).toHaveText('When an issue arrives');
  await expect(github.locator('[data-settings-no-state]')).toHaveText(
    'GitHub Issues has no status to arrive in: an issue opens. The stage follows its state.',
  );
  await expect(github.getByRole('button', { name: /Status of arrival/ })).toHaveCount(0);
  await github.getByRole('button', { name: 'Cancel' }).click();

  await expect(row(page, 'Asana · Website').locator('[data-place-refused]')).toHaveText('Action required');
  await row(page, 'Asana · Website').getByRole('button', { name: 'Settings of Asana · Website' }).click();
  const asana = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Asana · Website', exact: true }) });
  await expect(asana.locator('[data-setting-refused="state"]')).toContainText('Asana refused the section of arrival');
  await expect(asana.locator('[data-settings-no-state]')).toHaveCount(0);
  // The sections of the project of this place, read with its key.
  const section = asana.getByRole('button', { name: /Section of arrival/ });
  await expect(section).toContainText('A section removed from the project');
  expect(worker.asanaReads).toEqual([`?place=${ASANA_PROJECT}`]);
  await section.click();
  await expect(page.getByRole('option')).toHaveText([
    'The default of Asana',
    'To do → New',
    'Doing → In progress',
    'A section removed from the project',
  ]);
  await page.getByRole('option', { name: 'Doing → In progress', exact: true }).click();

  await asana.getByRole('button', { name: 'Save' }).click();
  await expect(asana).toBeHidden();
  expect(worker.saves).toEqual([{ place: ASANA_PROJECT, places: { [ASANA_PROJECT]: { state: '1300000000000002' } } }]);
  await expect(row(page, 'Asana · Website').locator('[data-place-refused]')).toHaveCount(0);
});

test('an owner chooses the labels and the priority of a Linear place, and a label refused says « Action required » (FRU-749)', async ({
  page,
}) => {
  const worker = await workerWith(
    page,
    {
      ...DEFAULTS,
      places: { t1: { labels: ['label_gone'] } },
      refused: {
        t1: { setting: 'labels', cause: 'Entity not found: IssueLabel', since: '2026-11-30T09:00:00.000Z', count: 1 },
      },
    },
    { linear: ['replies', 'template', 'details', 'labels', 'priority', 'milestone'] },
  );
  await openDestinations(page);
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page).locator('[data-setting-refused="labels"]')).toContainText('Linear refused the labels');

  // The labels of the team, the one kept and removed since, and the words beside them.
  const labels = drawer(page).locator('[data-settings-labels]');
  await expect(labels.getByRole('checkbox')).toHaveCount(3);
  await expect(labels).toContainText('A label removed from the tool');
  await expect(labels).toContainText('Fruitback’s own labels stay beside them. 10 at most.');
  // A team with no project has no milestone to offer: no list is drawn.
  await expect(drawer(page).getByRole('button', { name: /Milestone/ })).toHaveCount(0);

  await labels.getByText('A label removed from the tool', { exact: true }).click();
  await labels.getByText('Bug', { exact: true }).click();
  await drawer(page)
    .getByRole('button', { name: /Priority/ })
    .click();
  await expect(page.getByRole('option')).toHaveText(['No priority', 'Urgent', 'High']);
  await page.getByRole('option', { name: 'High', exact: true }).click();

  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ place: 't1', places: { t1: { labels: ['label_bug'], priority: '2' } } }]);
  await expect(row(page, 'Linear · Web').locator('[data-place-refused]')).toHaveCount(0);
});

test('an owner sets the capture joined by default, and GitHub, which takes no file, says so (FRU-750)', async ({
  page,
}) => {
  const worker = await workerWith(page, DEFAULTS, {
    linear: ['replies', 'capture'],
    github: ['template', 'details'],
  });
  await openDestinations(page);

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  const capture = drawer(page).locator('[data-settings-capture]');
  // Nothing set is the composer of before: the element, joined.
  const join = capture.getByRole('switch', { name: 'Join a capture by default' });
  await expect(join).toBeChecked();
  await expect(capture.getByRole('radio', { name: 'The element' })).toBeChecked();
  await expect(capture).toContainText('The person can still remove it, or add a file.');
  // A save that changes nothing sends no capture.
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ place: 't1' }]);

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await capture.getByText('The visible window', { exact: true }).click();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(row(page, 'Linear · Web')).toContainText('1 setting');

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(capture.getByRole('radio', { name: 'The visible window' })).toBeChecked();
  await capture.getByText('Join a capture by default', { exact: true }).click();
  await expect(join).not.toBeChecked();
  // Off, there is nothing to choose between.
  await expect(capture.getByRole('radio', { name: 'The element' })).toBeDisabled();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  // Back to the element, joined: the setting goes, as the composer of before needs none.
  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await capture.getByText('Join a capture by default', { exact: true }).click();
  await capture.getByText('The element', { exact: true }).click();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([
    { place: 't1' },
    { place: 't1', capture: { join: true, area: 'window' } },
    { place: 't1', capture: { join: false, area: 'window' } },
    { place: 't1', capture: null },
  ]);

  // GitHub takes no file: no control, one line that says why.
  await row(page, 'GitHub · acme/shop').getByRole('button', { name: 'Settings of GitHub · acme/shop' }).click();
  const github = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'GitHub · acme/shop' }) });
  await expect(github.locator('[data-settings-capture-none]')).toContainText(
    'GitHub takes no file: no capture is sent there.',
  );
  await expect(github.getByRole('switch', { name: 'Join a capture by default' })).toHaveCount(0);
});

test('a capture kept as the element joined is the default: a save that changes nothing sends none (FRU-750)', async ({
  page,
}) => {
  const worker = await workerWith(
    page,
    { ...DEFAULTS, capture: { join: true, area: 'element' } },
    { linear: ['replies', 'capture'] },
  );
  await openDestinations(page);

  await row(page, 'Linear · Web').getByRole('button', { name: 'Settings of Linear · Web' }).click();
  await expect(drawer(page).getByRole('switch', { name: 'Join a capture by default' })).toBeChecked();
  await drawer(page).getByRole('button', { name: 'Save' }).click();
  await expect(drawer(page)).toBeHidden();
  expect(worker.saves).toEqual([{ place: 't1' }]);
});
