import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route, expect, test } from '@playwright/test';
import { ACME, type Role, fulfillSites, sideScroll, stubWorker } from './console-workspace.ts';

/**
 * The tab « Access » of a site (FRU-703), as the mockup « Onglet Access » draws it: the levels of
 * « Public access », the table « What a visitor can do », how a visitor is recognised, and what a
 * visitor sees. The worker is answered by stubs; the sample data is of nobody. What the worker does
 * with each value is held by its own tests (`site-access.test.ts`, `visitor.test.ts`).
 */
const CONSOLE = 'http://localhost:5178';

const SITES = [
  // Members read it and anybody writes: no level, « Custom » (FRU-330 called it « Anyone on the page »).
  { id: 's1', origin: 'https://staging.acme.dev', visibility: 'members', writers: 'anyone', notifyDone: false },
  // A new site of FRU-703: « Contribute », what the mockup chooses.
  {
    id: 's2',
    origin: 'https://acme.dev',
    visibility: 'everyone',
    writers: 'anyone',
    visitorEdit: 'while-open',
    visitorDelete: 'while-open',
    notifyDone: false,
    visitorNotesPerHour: 10,
    // FRU-704: « Keep every version », on for a new site.
    keepNoteVersions: true,
    // FRU-704: « Deleted notes », 30 days for a new site.
    deletedNotesKeepDays: 30,
    // FRU-706: known by their browser, and no key of the site yet, on a worker that keeps one.
    visitorIdentity: 'browser',
    identityKey: 'none',
    // FRU-705: an instance that sends e-mail.
    confirmedEmail: 'available',
  },
];

/** FRU-706: a key as the worker makes one, of a test: it signs nothing. */
const SITE_KEY = 'test-only-key-of-a-site-0123456789abcdefghi';

type Worker = {
  posted: Record<string, unknown>[];
  refuses?: string;
  answersAnother?: boolean;
  ofBefore?: boolean;
  /** FRU-704: a worker that answers the site without the notes of a visitor in an hour it was sent. */
  dropsLimit?: boolean;
  /** FRU-706: how many keys of a site the worker made. */
  keys: number;
};

async function workerWith(page: Page, role: Role = 'owner', locale: 'en' | 'fr' = 'en'): Promise<Worker> {
  const worker: Worker = { posted: [], keys: 0 };
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    // FRU-706: the key of the site, in this answer only.
    if (pathname === '/console/workspaces/w1/sites/s2/identity-key' && route.request().method() === 'POST') {
      worker.keys += 1;

      return json({ key: SITE_KEY }, 201);
    }
    // The worker answers the site that exists to the add of its address, changed (FRU-504).
    if (pathname === '/console/workspaces/w1/sites' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      worker.posted.push(body);
      if (worker.refuses !== undefined) return json({ error: worker.refuses }, 403);
      // FRU-706: « Signed by your site » takes the key of the site first.
      if (body.visitorIdentity === 'signed' && worker.keys === 0) return json({ error: 'identity-key-required' }, 400);
      const site = SITES.find((each) => each.origin === body.url);
      // Another site than the one of the page: this one was not changed.
      if (worker.answersAnother === true) return json({ ...site, ...body, id: 'another', origin: body.url }, 201);
      // A worker of before FRU-703 keeps no right of a visitor, and answers none.
      if (worker.ofBefore === true) {
        const { visitorEdit: _edit, visitorDelete: _delete, ...kept }: Record<string, unknown> = { ...site, ...body };

        return json({ ...kept, id: site?.id ?? 'new', origin: body.url }, 201);
      }

      if (worker.dropsLimit === true) {
        const { visitorNotesPerHour: _limit, ...kept }: Record<string, unknown> = { ...site, ...body };

        return json({ ...kept, id: site?.id ?? 'new', origin: body.url }, 201);
      }

      return json({ ...site, ...body, id: site?.id ?? 'new', origin: body.url }, 201);
    }
    if (route.request().method() === 'GET' && /^\/console\/workspaces\/w1\/sites\/\w+$/.test(pathname)) {
      return fulfillSites(route, SITES) || undefined;
    }

    return undefined;
  };
  await stubWorker(page, { locale, workspaces: [{ ...ACME, role }], answer });

  return worker;
}

const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const levels = (page: Page) => card(page, 'Public access').getByRole('radiogroup', { name: 'Public access' });
const rights = (page: Page) => card(page, 'What a visitor can do');
/** The words of each row of the table: the action, then its two cells. */
const rows = (page: Page) =>
  rights(page)
    .locator('tbody tr')
    .evaluateAll((trs) =>
      trs.map((tr) =>
        // A list says the value on its button; its label is for a screen reader.
        [...tr.querySelectorAll('th, td')].map((cell) =>
          ((cell.querySelector('button') ?? (cell as HTMLElement)) as HTMLElement).innerText.trim(),
        ),
      ),
    );

async function expectNoViolation(page: Page, name: string): Promise<void> {
  const results = await new AxeBuilder({ page }).include('main').analyze();
  expect
    .soft(
      results.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(' ')}`),
      name,
    )
    .toEqual([]);
}

test('an owner reaches the tab from the page of a site, and reads its access as the worker keeps it', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s1`);
  // FRU-689: « Change » on the row of who sees the notes leads to the tab.
  await page.getByRole('link', { name: 'Change who sees the notes of staging.acme.dev' }).click();
  await expect(page).toHaveURL(`${CONSOLE}/w/w1/sites/s1/access`);

  await expect(page.locator('main h1')).toHaveText('staging.acme.dev');
  const tabs = page.getByRole('navigation', { name: 'Sections of the site' });
  await expect(tabs.getByRole('link')).toHaveText([
    'Overview',
    'Install',
    'Destinations',
    'Statuses',
    'Access',
    'Advanced',
  ]);
  await expect(tabs.getByRole('link', { name: 'Access' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('main h2')).toHaveText([
    'Public access',
    'What a visitor can do',
    'How a visitor is recognised',
    'What a visitor sees',
    'Safeguards',
    'After a note',
  ]);
  await expect(card(page, 'Public access')).toContainText('Anyone on staging.acme.dev');

  // Members read it and anybody writes: no level is that, so no card is checked, and the table says « Custom ».
  for (const name of ['Closed', 'Read only', 'Contribute', 'Collaborate']) {
    await expect(levels(page).getByRole('radio', { name })).not.toBeChecked();
  }
  await expect(levels(page).getByRole('radio', { name: 'Collaborate' })).toBeDisabled();
  await expect(rights(page).getByRole('heading')).toHaveText('What a visitor can do');
  await expect(rights(page)).toContainText('Custom');
  expect(await rows(page)).toEqual([
    ['See notes', 'Hidden', 'Hidden'],
    ['Leave a note', 'Allowed', 'n/a'],
    ['Reply', 'Never', 'Never'],
    // A worker of before FRU-703 sends no right: a visitor could do neither.
    ['Edit the text', 'Never', 'Never'],
    ['Delete', 'Never', 'Never'],
    ['Change the status', 'Never', 'Never'],
    ['See the tracker and assignee', 'Hidden', 'Hidden'],
  ]);
  // The browser is chosen. A worker of before keeps no key of a site: « Signed by your site » cannot
  // be chosen there (FRU-706), and the e-mail comes later (FRU-705).
  const ways = card(page, 'How a visitor is recognised').getByRole('radio');
  await expect(ways).toHaveCount(3);
  await expect(ways.nth(0)).toBeChecked();
  await expect(ways.nth(1)).toBeDisabled();
  await expect(ways.nth(2)).toBeDisabled();
  await expect(card(page, 'What a visitor sees')).toContainText('A visitor leaves a note and cannot read it back.');
  await expectNoViolation(page, 'the tab « Access »');

  // « Overview » leads back to what the page showed.
  await tabs.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(`${CONSOLE}/w/w1/sites/s1`);
  expect(worker.posted).toEqual([]);
});

test('a level fills the table, a cell changed says « Custom », and « Save » sends what is shown (FRU-703)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s1/access`);

  await levels(page).getByText('Contribute', { exact: true }).click();
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await expect(rights(page)).toContainText('Contribute');
  expect(await rows(page)).toEqual([
    ['See notes', 'All notes', 'All notes'],
    ['Leave a note', 'Allowed', 'n/a'],
    ['Reply', 'Allowed', 'Allowed'],
    ['Edit the text', 'While open', 'Never'],
    ['Delete', 'While open', 'Never'],
    ['Change the status', 'Never', 'Never'],
    ['See the tracker and assignee', 'All notes', 'All notes'],
  ]);
  const preview = card(page, 'What a visitor sees');
  await expect(preview.locator('[data-preview-action]')).toHaveCount(2);
  await expect(preview).toContainText('Editable while the note is open');

  // One cell changed: no level is that any more. « Allowed », at any time, is not offered (FRU-699).
  await rights(page)
    .getByRole('button', { name: /Delete their own notes/ })
    .click();
  const deletes = page.getByRole('listbox', { name: 'Delete their own notes' });
  await expect(deletes.getByRole('option')).toHaveText(['Never', 'While open']);
  await deletes.getByRole('option', { name: 'Never' }).click();
  await expect(rights(page)).toContainText('Custom');
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).not.toBeChecked();
  await expect(preview.locator('[data-preview-action]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Save the access of staging.acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted).toEqual([
    {
      url: 'https://staging.acme.dev',
      visibility: 'everyone',
      writers: 'anyone',
      visitorEdit: 'while-open',
      visitorDelete: 'never',
      // FRU-707: every right on the notes of others closed, as the table shows them.
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
      notifyDone: false,
      // A worker of before FRU-704 sends no limit: « No limit », what it did, sent back as it is.
      visitorNotesPerHour: 0,
      // Nor « Hold new visitor notes »: off, what it did.
      holdVisitorNotes: false,
      // Nor « Keep every version »: off, what it did (it kept no version).
      keepNoteVersions: false,
      // Nor « Deleted notes »: it kept a deleted note as long as the note, read as the longest choice.
      deletedNotesKeepDays: 90,
      // Nor how a visitor is recognised (FRU-706): by their browser, what it did.
      visitorIdentity: 'browser',
    },
  ]);

  // « Save » with nothing changed asks nothing of the worker.
  await page.getByRole('button', { name: 'Save the access of staging.acme.dev' }).click();
  expect(worker.posted).toHaveLength(1);
});

test('« Read only » and « Closed » store « Never » for what a visitor does, and send no e-mail', async ({ page }) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await expect(card(page, 'After a note')).toBeVisible();

  await levels(page).getByText('Read only', { exact: true }).click();
  expect(await rows(page)).toEqual([
    ['See notes', 'All notes', 'All notes'],
    ['Leave a note', 'Never', 'n/a'],
    ['Reply', 'Never', 'Never'],
    ['Edit the text', 'Never', 'Never'],
    ['Delete', 'Never', 'Never'],
    ['Change the status', 'Never', 'Never'],
    ['See the tracker and assignee', 'All notes', 'All notes'],
  ]);
  // No note of a visitor there: no list of their rights, no e-mail, and no « Reply » in the preview.
  await expect(rights(page).getByRole('button', { name: /their own notes/ })).toHaveCount(0);
  await expect(card(page, 'After a note')).toHaveCount(0);
  await expect(card(page, 'What a visitor sees')).toContainText('A visitor reads the notes and leaves none.');
  await expect(card(page, 'What a visitor sees').getByText('Reply', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toEqual({
    url: 'https://acme.dev',
    visibility: 'everyone',
    writers: 'members',
    visitorEdit: 'never',
    visitorDelete: 'never',
    visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
  });

  await levels(page).getByText('Closed', { exact: true }).click();
  await expect(card(page, 'What a visitor sees')).toContainText('A visitor sees no note and leaves none.');
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toEqual({
    url: 'https://acme.dev',
    visibility: 'members',
    writers: 'members',
    visitorEdit: 'never',
    visitorDelete: 'never',
    visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
  });
});

test('« Offer visitors an e-mail when their note is done » is sent where anybody leaves a note (FRU-604)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const offer = card(page, 'After a note').getByRole('switch', { name: /Offer visitors an e-mail/ });
  await expect(offer).not.toBeChecked();
  await card(page, 'After a note')
    .getByText('Offer visitors an e-mail when their note is done', { exact: true })
    .click();
  await expect(offer).toBeChecked();
  // The switch is no level: the table still says « Contribute ».
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', notifyDone: true });
});

test('« Notes per visitor » sends the notes of an hour where anybody writes, and says « n/a » where only members do (FRU-704)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const safeguards = card(page, 'Safeguards');
  await expect(safeguards).toContainText('Notes per visitor');
  await expect(safeguards).toContainText('Per hour, then the widget asks to wait');
  const limit = safeguards.getByRole('button', { name: /Notes per visitor/ });
  await expect(limit).toContainText('10 / hour');

  await limit.click();
  const options = page.getByRole('listbox', { name: 'Notes per visitor' });
  await expect(options.getByRole('option')).toHaveText(['No limit', '5 / hour', '10 / hour', '20 / hour', '50 / hour']);
  await options.getByRole('option', { name: '20 / hour' }).click();
  await expect(limit).toContainText('20 / hour');
  // A safeguard is no level: the table still says « Contribute ».
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', visitorNotesPerHour: 20 });

  // A worker that did not keep it: the page says the access did not change, and keeps the choice.
  worker.dropsLimit = true;
  await limit.click();
  await options.getByRole('option', { name: 'No limit' }).click();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.locator('main')).toContainText('Who sees the notes did not change. Try again.');
  await expect(limit).toContainText('No limit');
  worker.dropsLimit = false;

  // Only members write: no visitor to count. The value is said, not changed, and not sent.
  await levels(page).getByText('Read only', { exact: true }).click();
  await expect(safeguards.getByRole('button', { name: /Notes per visitor/ })).toHaveCount(0);
  await expect(safeguards).toContainText('n/a');
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).not.toHaveProperty('visitorNotesPerHour');
  await expectNoViolation(page, 'the card « Safeguards »');
});

test('« Hold new visitor notes » is sent where anybody writes, and said « n/a » where only members do (FRU-704)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const safeguards = card(page, 'Safeguards');
  const hold = safeguards.getByRole('switch', { name: /Hold new visitor notes/ });
  await expect(hold).not.toBeChecked();
  await expect(safeguards).toContainText('A member approves before they are sent');

  await safeguards.getByText('Hold new visitor notes', { exact: true }).click();
  await expect(hold).toBeChecked();
  // A safeguard is no level: the table still says « Contribute ».
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', holdVisitorNotes: true });

  await levels(page).getByText('Read only', { exact: true }).click();
  await expect(safeguards.getByRole('switch')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).not.toHaveProperty('holdVisitorNotes');
});

test('« Collaborate » waits for « Hold new visitor notes », opens « On notes of others », and « Save » sends it (FRU-707)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const collaborate = levels(page).getByRole('radio', { name: 'Collaborate' });
  // The notes of visitors are not held: the level waits, and says why.
  await expect(collaborate).toBeDisabled();
  await expect(card(page, 'Public access')).toContainText('Turn on « Hold new visitor notes » first, in Safeguards.');
  await expect(rights(page)).toContainText(
    'Visitors act on the notes of others only when « Hold new visitor notes » is on: a member approves each note first.',
  );
  await expect(
    rights(page).getByRole('button', { name: /(text of|Delete|status of) the notes of others/ }),
  ).toHaveCount(0);

  const safeguards = card(page, 'Safeguards');
  await safeguards.getByText('Hold new visitor notes', { exact: true }).click();
  await expect(collaborate).toBeEnabled();
  await levels(page).getByText('Collaborate', { exact: true }).click();
  await expect(collaborate).toBeChecked();
  await expect(rights(page)).toContainText('Collaborate');
  expect(await rows(page)).toEqual([
    ['See notes', 'All notes', 'All notes'],
    ['Leave a note', 'Allowed', 'n/a'],
    ['Reply', 'Allowed', 'Allowed'],
    ['Edit the text', 'While open', 'While open'],
    ['Delete', 'While open', 'While open'],
    ['Change the status', 'Never', 'While open'],
    ['See the tracker and assignee', 'All notes', 'All notes'],
  ]);
  await expect(rights(page)).toContainText(
    'Never on a note of a member. The history of the note keeps what a visitor changed, and a member puts it back.',
  );
  const preview = card(page, 'What a visitor sees');
  await expect(preview.locator('[data-preview-action$="-others"]')).toHaveCount(3);

  // One right of others closed: « Custom ».
  await rights(page)
    .getByRole('button', { name: /Change the status of the notes of others/ })
    .click();
  await page
    .getByRole('listbox', { name: 'Change the status of the notes of others' })
    .getByRole('option', { name: 'Never' })
    .click();
  await expect(rights(page)).toContainText('Custom');
  await expect(preview.locator('[data-preview-action$="-others"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({
    holdVisitorNotes: true,
    visitorOthers: { edit: 'while-open', delete: 'while-open', status: 'never' },
  });

  // « Hold new visitor notes » off: every right on the notes of others closes with it.
  await safeguards.getByText('Hold new visitor notes', { exact: true }).click();
  await expect(collaborate).toBeDisabled();
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  expect((await rows(page)).slice(3, 6)).toEqual([
    ['Edit the text', 'While open', 'Never'],
    ['Delete', 'While open', 'Never'],
    ['Change the status', 'Never', 'Never'],
  ]);
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({
    holdVisitorNotes: false,
    visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
  });
  await expectNoViolation(page, 'the tab « Access » at « Collaborate »');
});

test('« Keep every version » is on for a new site, sent where anybody writes, and said « n/a » where only members do (FRU-704)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const safeguards = card(page, 'Safeguards');
  const keep = safeguards.getByRole('switch', { name: /Keep every version/ });
  await expect(keep).toBeChecked();
  await expect(safeguards).toContainText('Edits and deletions stay in the history');

  await safeguards.getByText('Keep every version', { exact: true }).click();
  await expect(keep).not.toBeChecked();
  // A safeguard is no level: the table still says « Contribute ».
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', keepNoteVersions: false });

  await levels(page).getByText('Read only', { exact: true }).click();
  await expect(safeguards.getByRole('switch')).toHaveCount(0);
  await expect(safeguards.getByText('Keep every version', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).not.toHaveProperty('keepNoteVersions');
  await expectNoViolation(page, 'the card « Safeguards » with « Keep every version »');
});

test('« Signed by your site » makes the key of the site, shows it once, and is sent where anybody writes (FRU-706)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const recognition = card(page, 'How a visitor is recognised');
  await expect(recognition.getByRole('radio', { name: 'This browser' })).toBeChecked();
  await expect(recognition.getByRole('link', { name: 'Docs' })).toHaveAttribute(
    'href',
    'https://fruitback.com/install/identified-reporters.html',
  );

  await recognition.getByText('Signed by your site', { exact: true }).click();
  await expect(recognition.getByRole('radio', { name: 'Signed by your site' })).toBeChecked();
  // No key yet: the worker refuses the save, and says why; what was chosen stays.
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByText('Make the key of the site before you save « Signed by your site ».')).toBeVisible();
  await expect(recognition.getByRole('radio', { name: 'Signed by your site' })).toBeChecked();

  await recognition.getByRole('button', { name: 'Make the key' }).click();
  await expect(recognition.locator('[data-secret]')).toHaveText(SITE_KEY);
  await expect(recognition).toContainText('Copy the key now: Fruitback shows it only once, and keeps it sealed.');
  await expect(recognition.getByRole('button', { name: 'Make a new key' })).toBeVisible();
  await expectNoViolation(page, 'the card « How a visitor is recognised » with the key shown once');
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.keys).toBe(1);
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', visitorIdentity: 'signed' });

  // Where only members write, no visitor is recognised: nothing is sent, and the card is disabled.
  await levels(page).getByText('Read only', { exact: true }).click();
  await expect(recognition.getByRole('radio', { name: 'Signed by your site' })).toBeDisabled();
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).not.toHaveProperty('visitorIdentity');
});

test('« A confirmed e-mail » is chosen where the instance sends e-mail, and sent where anybody writes (FRU-705)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const recognition = card(page, 'How a visitor is recognised');

  await recognition.getByText('A confirmed e-mail', { exact: true }).click();
  await expect(recognition.getByRole('radio', { name: 'A confirmed e-mail' })).toBeChecked();
  await expect(recognition).toContainText('Fruitback keeps a digest of it, never the address.');
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', visitorIdentity: 'email' });
  await expectNoViolation(page, 'the card « How a visitor is recognised » with « A confirmed e-mail »');

  // A site of a worker of before, or of an instance that sends no e-mail: it cannot be chosen.
  await page.goto(`${CONSOLE}/w/w1/sites/s1/access`);
  await expect(recognition.getByRole('radio', { name: /A confirmed e-mail/ })).toBeDisabled();
});

test('« Deleted notes » keeps 30 days by default, is sent where anybody writes, and said « n/a » where only members do (FRU-704)', async ({
  page,
}) => {
  const worker = await workerWith(page);
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  const safeguards = card(page, 'Safeguards');
  const days = safeguards.getByRole('button', { name: /Deleted notes/ });
  await expect(days).toContainText('30 days');
  await expect(safeguards).toContainText('Kept, then gone for good');

  await days.click();
  const choices = page.getByRole('listbox', { name: 'Deleted notes' });
  await expect(choices.getByRole('option')).toHaveText(['7 days', '30 days', '90 days']);
  await choices.getByRole('option', { name: '7 days' }).click();
  await expect(days).toContainText('7 days');
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).toMatchObject({ writers: 'anyone', deletedNotesKeepDays: 7 });

  await levels(page).getByText('Read only', { exact: true }).click();
  await expect(safeguards.getByRole('button', { name: /Deleted notes/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save the access of acme.dev' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. The script on the site stays the same.');
  expect(worker.posted.at(-1)).not.toHaveProperty('deletedNotesKeepDays');
});

test('a refusal says why and keeps what was chosen, and a member reads the tab with nothing to change', async ({
  page,
}) => {
  const worker = await workerWith(page, 'admin');
  worker.refuses = 'forbidden';
  await page.goto(`${CONSOLE}/w/w1/sites/s1/access`);
  await levels(page).getByText('Closed', { exact: true }).click();
  await page.getByRole('button', { name: 'Save the access of staging.acme.dev' }).click();
  await expect(page.locator('main')).toContainText(
    'Only an owner or an admin of the workspace changes who sees the notes.',
  );
  await expect(levels(page).getByRole('radio', { name: 'Closed' })).toBeChecked();

  // An answer that is another site: the page says it did not change, and keeps what was chosen.
  worker.refuses = undefined;
  worker.answersAnother = true;
  await levels(page).getByText('Read only', { exact: true }).click();
  await page.getByRole('button', { name: 'Save the access of staging.acme.dev' }).click();
  await expect(page.locator('main')).toContainText('Who sees the notes did not change. Try again.');
  await expect(levels(page).getByRole('radio', { name: 'Read only' })).toBeChecked();
  await expect(page.getByRole('status')).toHaveCount(0);
  // A worker that answers the site without the rights it was sent did not keep them: said the same way.
  worker.answersAnother = false;
  worker.ofBefore = true;
  await levels(page).getByText('Contribute', { exact: true }).click();
  await page.getByRole('button', { name: 'Save the access of staging.acme.dev' }).click();
  await expect(page.locator('main')).toContainText('Who sees the notes did not change. Try again.');
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await expect(page.getByRole('status')).toHaveCount(0);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await workerWith(page, 'member');
  await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
  await expect(page.locator('main')).toContainText(
    'Only an owner or an admin of the workspace changes the access of a site.',
  );
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0);
  for (const name of ['Closed', 'Read only', 'Contribute', 'Collaborate']) {
    await expect(levels(page).getByRole('radio', { name })).toBeDisabled();
  }
  await expect(levels(page).getByRole('radio', { name: 'Contribute' })).toBeChecked();
  await expect(card(page, 'After a note').getByRole('switch')).toBeDisabled();
  await expect(card(page, 'Safeguards').getByRole('button', { name: /Notes per visitor/ })).toBeDisabled();
  // FRU-704: both switches, « Hold new visitor notes » and « Keep every version ».
  await expect(card(page, 'Safeguards').getByRole('switch')).toHaveCount(2);
  for (const each of await card(page, 'Safeguards').getByRole('switch').all()) await expect(each).toBeDisabled();
  // The overview shows no way to change it either: its one « Change » leads to « Install » (FRU-689).
  await page.goto(`${CONSOLE}/w/w1/sites/s2`);
  await expect(page.locator('a[href$="/access"]').filter({ hasText: 'Change' })).toHaveCount(0);
});

for (const locale of ['en', 'fr'] as const) {
  test(`at 390 px nothing of the tab « Access » scrolls sideways but the table in its frame, in ${locale}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await workerWith(page, 'owner', locale);
    await page.goto(`${CONSOLE}/w/w1/sites/s2/access`);
    await expect(page.locator('main h1')).toHaveText('acme.dev');
    await expect(page.locator('[data-access-card="visitor-preview"]')).toBeVisible();
    expect.soft(await sideScroll(page)).toBe(0);
    await expectNoViolation(page, `the tab « Access » at 390 px, ${locale}`);
  });
}

test('the row of a « Read only » site on the Sites screen says that only members leave notes (FRU-703)', async ({
  page,
}) => {
  await stubWorker(page, {
    workspaces: [ACME],
    sites: [
      { id: 's1', origin: 'https://docs.acme.dev', visibility: 'everyone', writers: 'members' },
      { id: 's2', origin: 'https://acme.dev', visibility: 'everyone', writers: 'anyone' },
    ],
  });
  await page.goto(`${CONSOLE}/w/w1/sites`);
  const rowOf = (name: string) =>
    page
      .locator('tbody[data-site]')
      .filter({ has: page.locator('th[scope="row"]').getByRole('link', { name, exact: true }) })
      .locator('[data-column="who"]');
  await expect(rowOf('docs.acme.dev').locator('.sr-only').last()).toHaveText('Notes from members only');
  await expect(rowOf('docs.acme.dev').locator('svg[data-access="members"]')).toBeVisible();
  await expect(rowOf('acme.dev').getByText('Notes from members only', { exact: true })).toHaveCount(0);
});
