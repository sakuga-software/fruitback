import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route, expect, test } from '@playwright/test';
import { noteFixture } from '../packages/shared/src/note.fixture.ts';
import { ACME, stubWorker } from './console-workspace.ts';

/**
 * The history of a note in its panel (FRU-704, « Keep every version »): who edited or deleted it, when,
 * and the text of before, oldest first. The worker is answered by stubs at the shape of
 * `GET …/notes/<note>`; what it keeps, and to whom it answers it, is measured by
 * `apps/worker/src/note-versions.test.ts`. Test data only.
 */
const CONSOLE = 'http://localhost:5178';
const SITES = [{ id: 's1', origin: 'https://staging.acme.dev', visibility: 'everyone', writers: 'anyone' }];
const AT = '2026-11-20T10:00:00.000Z';
const NOTE = noteFixture({
  id: 'sd_1',
  text: 'The price of the yearly plan is cut off on a phone.',
  page: { url: 'https://staging.acme.dev/pricing', path: '/pricing' },
});

/** Two notes the worker keeps: one with two versions, and one with none. */
async function worker(page: Page, locale: 'en' | 'fr' = 'en'): Promise<void> {
  let restores = 0;
  let restored = false;
  // FRU-707: what a member put back on the note n4.
  let textBack = false;
  let statusBack = false;
  const row = (id: string, excerpt: string) => ({
    id,
    excerpt,
    page: { url: NOTE.page.url, host: 'staging.acme.dev', path: '/pricing' },
    site: { id: 's1' },
    stage: 'new',
    author: { kind: 'anonymous' },
    place: { kind: 'fruitback' },
    createdAt: AT,
  });
  const read = (text: string, versions: unknown[]) => ({
    note: {
      id: 'sd_1',
      identifier: 'FB-1',
      title: '',
      stage: 'new',
      stateName: '',
      updatedAt: AT,
      note: { ...NOTE, text },
      comments: [],
    },
    versions,
  });
  await stubWorker(page, {
    locale,
    workspaces: [{ ...ACME, role: 'member' }],
    sites: SITES,
    answer: (pathname: string, route: Route) => {
      if (pathname === '/console/workspaces/w1/notes') {
        return route.fulfill({
          json: {
            notes: [
              row('n1', NOTE.text),
              row('n2', 'The logo is blurry.'),
              row('n3', 'The menu hides the cart.'),
              row('n4', 'The cart is empty.'),
              row('n5', 'The footer overlaps the form.'),
              { ...row('n6', 'The search finds nothing.'), author: { kind: 'member', name: '' } },
            ],
            total: 6,
            counts: { all: 6 },
          },
        });
      }
      if (pathname === '/console/workspaces/w1/notes/n1') {
        return route.fulfill({
          json: read(NOTE.text, [
            {
              id: 'ver_1',
              kind: 'edit',
              text: 'The price is cut.',
              author: { kind: 'anonymous' },
              at: '2026-11-20T10:05:00.000Z',
            },
            {
              id: 'ver_2',
              kind: 'edit',
              text: 'The price of the plan is cut.',
              author: { kind: 'member', name: 'Ben Martin' },
              at: '2026-11-20T10:10:00.000Z',
            },
          ]),
        });
      }
      if (pathname === '/console/workspaces/w1/notes/n2') {
        return route.fulfill({ json: read('The logo is blurry.', []) });
      }
      // FRU-704: a note its visitor deleted, kept until a day, and its restore: refused once, then done.
      if (pathname === '/console/workspaces/w1/notes/n3') {
        return route.fulfill({
          json: {
            ...read('The menu hides the cart.', []),
            ...(restored ? {} : { deleted: { at: '2026-11-25T10:00:00.000Z', until: '2026-12-25T10:00:00.000Z' } }),
          },
        });
      }
      // FRU-707: a note another visitor edited, then closed; a member puts the text and the status back.
      if (pathname === '/console/workspaces/w1/notes/n4') {
        const json = read(textBack ? 'The cart is empty on a phone.' : 'The cart is fine.', [
          {
            id: 'ver_3',
            kind: 'edit',
            text: 'The cart is empty on a phone.',
            author: { kind: 'anonymous' },
            at: '2026-11-30T10:05:00.000Z',
          },
          {
            id: 'ver_4',
            kind: 'status',
            text: 'The cart is fine.',
            status: 'own:progress',
            author: { kind: 'anonymous' },
            at: '2026-11-30T10:06:00.000Z',
          },
        ]);

        return route.fulfill({ json: { ...json, note: { ...json.note, stage: statusBack ? 'progress' : 'closed' } } });
      }
      if (pathname === '/console/workspaces/w1/notes/n4/versions/ver_3/restore') {
        // Closed: the worker refuses the text until the status is back.
        if (!statusBack) return route.fulfill({ status: 409, json: { error: 'not-open' } });
        textBack = true;

        return route.fulfill({ json: { text: 'The cart is empty on a phone.' } });
      }
      if (pathname === '/console/workspaces/w1/notes/n4/versions/ver_4/restore') {
        statusBack = true;

        return route.fulfill({ json: { status: 'own:progress', stage: 'progress' } });
      }
      // FRU-771: a status a visitor set, which the team moved since: the worker keeps the team's.
      if (pathname === '/console/workspaces/w1/notes/n5') {
        return route.fulfill({
          json: read('The footer overlaps the form.', [
            {
              id: 'ver_5',
              kind: 'status',
              text: 'The footer overlaps the form.',
              status: 'own:new',
              author: { kind: 'anonymous' },
              at: '2026-11-30T10:07:00.000Z',
            },
          ]),
        });
      }
      // FRU-774: a member whose account has an empty name, or a name of spaces only.
      if (pathname === '/console/workspaces/w1/notes/n6') {
        const json = read('The search finds nothing.', [
          {
            id: 'ver_6',
            kind: 'edit',
            text: 'The search is empty.',
            author: { kind: 'member', name: '' },
            at: '2026-11-30T10:08:00.000Z',
          },
          {
            id: 'ver_7',
            kind: 'edit',
            text: 'The search finds no result.',
            author: { kind: 'admin', name: '   ' },
            at: '2026-11-30T10:09:00.000Z',
          },
        ]);

        return route.fulfill({
          json: {
            ...json,
            note: { ...json.note, comments: [{ id: 'c1', body: 'We see it too.', createdAt: AT, author: '' }] },
          },
        });
      }
      if (pathname === '/console/workspaces/w1/notes/n5/versions/ver_5/restore') {
        return route.fulfill({ status: 409, json: { error: 'status-moved' } });
      }
      if (pathname === '/console/workspaces/w1/notes/n3/restore') {
        restores += 1;
        if (restores === 1) return route.fulfill({ status: 503, json: { error: 'index-unavailable' } });
        restored = true;

        return route.fulfill({ status: 204, body: '' });
      }

      return undefined;
    },
  });
}

test('the panel of a note shows its versions, oldest first, and no history for a note with none (FRU-704)', async ({
  page,
}) => {
  await worker(page);
  await page.goto(`${CONSOLE}/w/w1/notes?task=n1`);
  const panel = page.getByRole('dialog', { name: /The price of the yearly plan/ });
  const history = panel.locator('[data-task-history]');

  await expect(history.getByRole('heading', { name: /History/ })).toContainText('2');
  const versions = history.locator('[data-task-version]');
  await expect(versions).toHaveCount(2);
  await expect(versions.nth(0)).toContainText('Visitor edited the note');
  await expect(versions.nth(0)).toContainText('The price is cut.');
  await expect(versions.nth(1)).toContainText('Ben Martin edited the note');
  await expect(versions.nth(1)).toContainText('The price of the plan is cut.');
  // The text of now is the note's, above.
  await expect(panel.locator('h2')).toHaveText(NOTE.text);
  const results = await new AxeBuilder({ page }).include('[data-task-panel]').analyze();
  expect(results.violations.map((each) => each.id)).toEqual([]);

  // A note with no version draws no section.
  await page.goto(`${CONSOLE}/w/w1/notes?task=n2`);
  const other = page.getByRole('dialog', { name: /The logo is blurry/ });
  await expect(other.locator('[data-task-replies]')).toBeVisible();
  await expect(other.locator('[data-task-history]')).toHaveCount(0);
});

test('reads the history in French (FRU-704)', async ({ page }) => {
  await worker(page, 'fr');
  await page.goto(`${CONSOLE}/w/w1/notes?task=n1`);
  const history = page.locator('[data-task-history]');

  await expect(history.getByRole('heading', { name: /Historique/ })).toBeVisible();
  await expect(history.locator('[data-task-version]').nth(1)).toContainText('Ben Martin a modifié la note');
  await expect(history.locator('[data-task-version]').nth(1)).toContainText('Avant');
});

test('the panel of a note its visitor deleted says until when it is kept, and restores it (FRU-704)', async ({
  page,
}) => {
  await worker(page);
  await page.goto(`${CONSOLE}/w/w1/notes?task=n3`);
  const panel = page.getByRole('dialog', { name: /The menu hides the cart/ });
  const deleted = panel.locator('[data-task-deleted]');

  await expect(deleted).toContainText('A visitor deleted this note');
  await expect(deleted).toContainText('Fruitback erases it for good on 25 Dec');
  // A refusal says why, and the note stays as it is.
  await deleted.getByRole('button', { name: 'Restore' }).click();
  await expect(deleted).toContainText('The note was not restored. Try again in a moment.');
  await deleted.getByRole('button', { name: 'Restore' }).click();
  await expect(panel.locator('[data-task-deleted]')).toHaveCount(0);
  const results = await new AxeBuilder({ page }).include('[data-task-panel]').analyze();
  expect(results.violations.map((each) => each.id)).toEqual([]);
});

test('a member puts back the status and the text a visitor changed, from the history (FRU-707)', async ({ page }) => {
  await worker(page);
  await page.goto(`${CONSOLE}/w/w1/notes?task=n4`);
  const panel = page.getByRole('dialog', { name: /The cart is fine/ });
  const versions = panel.locator('[data-task-history] [data-task-version]');

  await expect(versions).toHaveCount(2);
  await expect(versions.nth(0)).toContainText('Visitor edited the note');
  await expect(versions.nth(1)).toContainText('Visitor changed the status');
  // The status of before, by its name.
  await expect(versions.nth(1)).toContainText('In progress');
  // The note is closed: the text is refused, and the history says why.
  await versions.nth(0).getByRole('button', { name: 'Put this text back' }).click();
  await expect(versions.nth(0)).toContainText('This note is done or closed: open it again with its status first.');

  await versions.nth(1).getByRole('button', { name: 'Put this status back' }).click();
  await versions.nth(0).getByRole('button', { name: 'Put this text back' }).click();
  await expect(page.getByRole('dialog', { name: /The cart is empty on a phone/ })).toBeVisible();
  const results = await new AxeBuilder({ page }).include('[data-task-panel]').analyze();
  expect(results.violations.map((each) => each.id)).toEqual([]);
});

/** FRU-771: the refusal of a status someone moved since the visitor, said in each language. */
const MOVED = [
  {
    locale: 'en',
    button: 'Put this status back',
    said: 'Someone changed the status since the visitor did. Nothing was put back: set this status by hand if you still want it.',
  },
  {
    locale: 'fr',
    button: 'Remettre ce statut',
    said: 'Quelqu’un a changé le statut depuis le changement du visiteur. Rien n’a été remis : posez ce statut à la main si vous le voulez toujours.',
  },
] as const;

for (const { locale, button, said } of MOVED) {
  test(`says why a status is not put back once someone moved the note since the visitor, in ${locale} (FRU-771)`, async ({
    page,
  }) => {
    await worker(page, locale);
    await page.goto(`${CONSOLE}/w/w1/notes?task=n5`);
    const version = page.locator('[data-task-history] [data-task-version]');

    await version.getByRole('button', { name: button }).click();
    await expect(version).toContainText(said);
    // The button stays: the member may try again once the status is the visitor's again.
    await expect(version.getByRole('button', { name: button })).toBeEnabled();
  });
}

/** FRU-774: a blank name is no name. The history, « Left by » and the replies say who, in each language. */
const BLANK = [
  { locale: 'en', somebody: 'Somebody of the workspace', edited: 'edited the note', left: 'Left by' },
  { locale: 'fr', somebody: 'Quelqu’un de l’espace de travail', edited: 'a modifié la note', left: 'Laissée par' },
] as const;

for (const { locale, somebody, edited, left } of BLANK) {
  test(`names a member with a blank name as somebody of the workspace, in ${locale} (FRU-774)`, async ({ page }) => {
    await worker(page, locale);
    await page.goto(`${CONSOLE}/w/w1/notes?task=n6`);
    const panel = page.getByRole('dialog', { name: /The search finds nothing/ });
    const versions = panel.locator('[data-task-history] [data-task-version]');

    await expect(versions).toHaveCount(2);
    // An empty name, then a name of spaces: never a sentence that starts with its verb.
    await expect(versions.nth(0)).toContainText(`${somebody} ${edited}`);
    await expect(versions.nth(1)).toContainText(`${somebody} ${edited}`);
    await expect(panel.getByText(left, { exact: true }).locator('..')).toContainText(somebody);
    await expect(panel.locator('[data-task-replies] li')).toContainText(somebody);
  });
}
