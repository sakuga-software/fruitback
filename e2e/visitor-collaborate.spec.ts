import { type Page, expect, test } from '@playwright/test';
import { WORKER_ORIGIN, caseOf, hydrated } from './pin.ts';

/**
 * The level « Collaborate » of the tab « Access » (FRU-707), as a visitor with no account meets it: on a
 * site that holds the notes of its visitors and opens « On notes of others », a visitor edits and
 * deletes the open note of another visitor, from its thread. The notes of the dev worker go to its
 * Linear in memory, whose statuses are the tracker's: a status from the thread is measured by
 * `visitor-collaborate.test.ts`, on the store of the worker.
 *
 * The widget as `init` assembles it, on the site `collaborate` of the dev worker (`POST
 * /__dev/collaborate`): a site of its own, so no other spec is held. Two contexts are two browsers, each
 * with its own key. What the worker refuses (a note of a member, a note closed, a site that does not
 * hold its notes) is measured by `visitor-collaborate.test.ts`; what a member undoes, by the history
 * of the note in `console-note-history.spec.ts`.
 */

const IIFE = 'packages/widget/dist/fruitback.iife.js';
const SITE = 'collaborate';
const NOTE = 'Le prix du latte est faux';
const EDITED = 'Le prix du latte est faux sur mobile';

async function collaborate(open: boolean): Promise<void> {
  const answer = await fetch(`${WORKER_ORIGIN}/__dev/collaborate`, { method: 'POST', body: JSON.stringify({ open }) });
  expect(answer.status, await answer.clone().text()).toBe(200);
}

async function mount(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.getByRole('heading', { name: 'Nos formules' }).waitFor();
  await hydrated(page);
  await page.addScriptTag({ path: IIFE });
  await page.evaluate(
    ({ endpoint, clientId }) =>
      (globalThis as unknown as { Fruitback: { init(options: Record<string, string>): unknown } }).Fruitback.init({
        endpoint,
        clientId,
      }),
    { endpoint: WORKER_ORIGIN, clientId: SITE },
  );
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();
}

/** A note on the card of the latte, written and sent as a visitor does. */
async function write(page: Page, text: string): Promise<void> {
  await page.getByRole('button', { name: /Leave a note/ }).click();
  await page.locator('[data-testid="card-latte"] .add').click();
  await page.getByPlaceholder('What should change?').fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** The thread of the one pin of the page. */
async function openThread(page: Page) {
  await expect(page.locator('[data-fruitback-pin]')).toHaveCount(1);
  await page.locator('[data-fruitback-pin]').getByRole('button').first().click();

  return page.getByRole('dialog', { name: /Note 1/ });
}

test.afterAll(async () => {
  // The site holds nothing and opens nothing again, so a spec run after this one starts clean.
  await collaborate(false);
});

test('a visitor edits and deletes the open note of another visitor, on a site at « Collaborate » (FRU-707)', async ({
  browser,
  baseURL,
}) => {
  const first = await browser.newContext({ baseURL });
  const second = await browser.newContext({ baseURL });
  const path = `/?widget=off&case=${caseOf('visitor-collaborate')}`;

  // The first visitor leaves a note while the site holds nothing: it goes on at once.
  await collaborate(false);
  const author = await first.newPage();
  await mount(author, path);
  await write(author, NOTE);
  await expect(author.locator('[data-fruitback-pin]')).toHaveCount(1);

  // The control: before « Collaborate », another visitor is offered nothing on it.
  const other = await second.newPage();
  await mount(other, path);
  let thread = await openThread(other);
  await expect(thread.getByText(NOTE)).toBeVisible();
  await expect(thread.getByRole('button', { name: 'More actions on this note' })).toHaveCount(0);

  // The site holds the notes of its visitors and opens « On notes of others ». The second visitor sends
  // a note, which waits for a member: their browser has its key now.
  await collaborate(true);
  await thread.getByRole('button', { name: 'Close the note' }).click();
  await write(other, 'Une note qui attend un membre');
  await expect(other.getByText('Sent for review')).toBeVisible();

  await mount(other, path);
  thread = await openThread(other);
  await expect(thread.getByText('You · this browser', { exact: true })).toHaveCount(0);
  await expect(
    thread.getByText('This site lets visitors change each other’s notes. The team keeps what was there before.'),
  ).toBeVisible();

  // Edit the text.
  await thread.getByRole('button', { name: 'More actions on this note' }).click();
  await expect(thread.getByRole('menuitem')).toHaveText(['Edit the text', 'Copy link to the note', 'Delete the note']);
  await thread.getByRole('menuitem', { name: 'Edit the text' }).click();
  await expect(
    thread.getByText('The team of this site keeps the text of before in the history of the note.'),
  ).toBeVisible();
  await thread.getByRole('textbox', { name: 'Your note' }).fill(EDITED);
  const saved = other.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/text'));
  await thread.getByRole('button', { name: 'Save' }).click();
  expect((await saved).status()).toBe(200);
  await expect(thread.locator('.fruitback-thread-note')).toHaveText(EDITED);

  // The first visitor reads the new text.
  await mount(author, path);
  const theirs = await openThread(author);
  await expect(theirs.locator('.fruitback-thread-note')).toHaveText(EDITED);
  await theirs.getByRole('button', { name: 'Close the note' }).click();

  // Delete the note: its pin leaves the page, for the first visitor too.
  await thread.getByRole('button', { name: 'More actions on this note' }).click();
  await thread.getByRole('menuitem', { name: 'Delete the note' }).click();
  await expect(thread.getByText('Delete this note?')).toBeVisible();
  const deleted = other.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/withdraw'));
  await thread.getByRole('button', { name: 'Delete', exact: true }).click();
  expect((await deleted).status()).toBe(200);
  await thread.getByRole('button', { name: 'Close the note' }).click();
  await expect(other.locator('[data-fruitback-pin]')).toHaveCount(0);

  const answered = author.waitForResponse(
    (response) => response.url().startsWith(`${WORKER_ORIGIN}/feedback?`) && response.request().method() === 'GET',
  );
  await mount(author, path);
  expect(((await (await answered).json()) as { issues: unknown[] }).issues).toEqual([]);

  await first.close();
  await second.close();
});
