import { randomUUID } from 'node:crypto';
import { type Locator, type Page, expect } from '@playwright/test';
import { type LoadedExtension, mintPairing, openPopup } from './extension.ts';
import { AUTHENTICATED_WORKER_ORIGIN } from './worker-sessions.ts';

/**
 * What the specs of the side panel share (FRU-296, FRU-480): the pairing, the reads of the panel, its
 * words in each language, and what it lists. The specs are in two files, so the two halves run on two
 * workers of CI: in one file they took 165 s on one worker, the longest file of the suite.
 *
 * The panel is the real one, as a `Page`: `extension.sidePanel({ on })` of the e2e tool of the
 * extensions (FRU-763). It is not in `extension.context.pages()`, and the routes of that context do
 * not apply to its own requests. The helpers take that `Page`.
 */

export const NAME = 'Camille Durand';

/**
 * A session of the workspace of the suite's second worker, through a pairing link: the session of a
 * member of its own, new at each call (FRU-734). « To check » lists the notes of its reader on the
 * whole site, and the specs all write on the site `playground`: with the owner's session, a note
 * another spec marked done, or a try before a retry, would be counted here too.
 */
export async function paired(extension: LoadedExtension): Promise<void> {
  const { link } = await mintPairing(NAME, AUTHENTICATED_WORKER_ORIGIN, `panel-${randomUUID()}@fruitback.test`);
  const worker = await extension.context.newPage();
  await worker.goto(link);
  const popup = await openPopup(extension, worker, AUTHENTICATED_WORKER_ORIGIN);
  await popup.getByRole('button', { name: /^(Connect to this server|Se connecter à ce serveur)$/ }).click();
  await expect(popup.getByText(NAME, { exact: false })).toBeVisible();
  await popup.close();
  await worker.close();
}

/**
 * The words of the panel in each language. The account of the suite may read French, and the panel
 * speaks the language of the account, as the popup does: the spec reads which one it speaks.
 */
export const WORDS = {
  en: {
    title: 'Notes on this page',
    close: 'Close the sidebar',
    notOn: ['Fruitback is not on for this page.', 'Turn it on from the Fruitback button in the toolbar.'],
    openPopup: 'Open Fruitback',
    open: 'Open',
    done: 'Done',
    show: 'Show on the page',
    reply: 'Reply',
    ready: 'To check',
    fixed: 'Looks fixed',
    wrong: 'Still wrong',
    markedDone: 'Marked done',
    doneStage: 'Done',
    newStage: 'New',
    checkedByYou: 'Checked by you',
    reopenedByYou: 'Reopened by you',
    justNow: 'just now',
  },
  fr: {
    title: 'Notes de cette page',
    close: 'Fermer le panneau',
    notOn: [
      'Fruitback n’est pas activé sur cette page.',
      'Activez-le depuis le bouton Fruitback de la barre d’outils.',
    ],
    openPopup: 'Ouvrir Fruitback',
    open: 'Ouvertes',
    done: 'Terminées',
    show: 'Voir sur la page',
    reply: 'Répondre',
    ready: 'À vérifier',
    fixed: 'C’est corrigé',
    wrong: 'Toujours pas',
    markedDone: 'Marquée terminée',
    doneStage: 'Terminé',
    newStage: 'Nouveau',
    checkedByYou: 'Vérifiée par vous',
    reopenedByYou: 'Rouverte par vous',
    justNow: 'à l’instant',
  },
} as const;

/** The words of the language the panel speaks now. */
export async function words(panel: Page): Promise<(typeof WORDS)[keyof typeof WORDS]> {
  return (await panel.evaluate(() => document.documentElement.lang)).startsWith('fr') ? WORDS.fr : WORDS.en;
}

/** What the panel shows: the title, the site it names, and the lines it says. */
export function panelWords(panel: Page) {
  return panel.evaluate(() => ({
    title: document.querySelector('h2')?.textContent ?? '',
    site: document.querySelector('.panel-where')?.textContent?.split(' · ')[0] ?? null,
    lines: [...document.querySelectorAll('.panel-state p')].map((line) => line.textContent),
    openPopup: document.querySelector('button.panel-open-popup')?.textContent ?? null,
    close: document.querySelector('button.panel-close')?.getAttribute('aria-label') ?? null,
  }));
}

/** A note on `selector`, with the widget the extension mounted on a site of the workspace. */
export async function plantOn(page: Page, selector: string, note: string): Promise<void> {
  await page.locator('[data-fruitback-host-launch]').click();
  await page.locator(selector).click();
  await page.locator('[data-fruitback-note]:visible').fill(note);
  await page.locator('[data-fruitback-send]').click();
  await expect(page.locator('[data-fruitback-composer]')).toBeHidden({ timeout: 10_000 });
}

/** What the panel lists: each row with the number of its drop, its note, and whether it is open. */
export function panelRows(panel: Page) {
  return panel.evaluate(() => ({
    tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
    rows: [...document.querySelectorAll('li[data-note]')].map((row) => ({
      number: row.querySelector('.kit-drop-number')?.textContent ?? '',
      note: row.querySelector('.panel-row-note')?.textContent ?? '',
      open: row.querySelector('.panel-row-head')?.getAttribute('aria-expanded') === 'true',
    })),
  }));
}

/** `text`, and nothing else: a pattern for `hasText`, which reads the text content of an element. */
function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

/** The first row of the panel whose note has these words. */
function rowOf(panel: Page, note: string): Locator {
  return panel
    .locator('li[data-note]')
    .filter({ has: panel.locator('.panel-row-note', { hasText: exactly(note) }) })
    .first();
}

/**
 * A click in the panel, on the button of the row with these words; `row` opens the row. Opened, never
 * closed: a row may be open already, from a click on its pin.
 */
export async function clickInRow(panel: Page, note: string, label: string): Promise<void> {
  const row = rowOf(panel, note);
  if (label === 'row') {
    const head = row.locator('.panel-row-head');
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();

    return;
  }
  await row
    .locator('button', { hasText: exactly(label) })
    .first()
    .click();
}

/** What « To check » shows: the words of its tab, and each note with the line of who fixed it. */
export function readyBlock(panel: Page) {
  return panel.evaluate(() => ({
    title: document.querySelector('[role="tab"][data-tab="check"]')?.textContent ?? null,
    items: [...document.querySelectorAll('.ready-item')].map((item) => ({
      note: item.querySelector('.ready-note')?.textContent ?? '',
      meta: item.querySelector('.ready-meta')?.textContent ?? '',
    })),
    problem: document.querySelector('.ready-problem')?.textContent ?? null,
  }));
}

/** A click on a tab of the list: `check`, `open` or `done` (FRU-606). */
export function chooseTab(panel: Page, tab: 'check' | 'open' | 'done'): Promise<void> {
  return panel.locator(`[role="tab"][data-tab="${tab}"]`).click();
}

/** A click on « Looks fixed » or « Still wrong » of the note with these words. */
export function verdict(panel: Page, note: string, label: string): Promise<void> {
  return panel
    .locator('.ready-item')
    .filter({ has: panel.locator('.ready-note', { hasText: exactly(note) }) })
    .first()
    .locator('button', { hasText: exactly(label) })
    .first()
    .click();
}

/** The meta line of the row of a note, in the list of the panel. */
export async function rowMeta(panel: Page, note: string): Promise<string | null> {
  const meta = rowOf(panel, note).locator('.panel-row-meta');

  return (await meta.count()) === 0 ? null : meta.first().textContent();
}

/** The rows the panel lists now: the words of each, and the path of a row of the whole site. */
export function searchRows(panel: Page) {
  return panel.evaluate(() =>
    [...document.querySelectorAll('.panel-notes li[data-note]')].map((row) => ({
      note: row.querySelector('.panel-row-note')?.textContent ?? '',
      meta: row.querySelector('.panel-row-meta')?.textContent ?? '',
      hollow: row.querySelector('.kit-drop')?.getAttribute('data-hollow') === 'true',
    })),
  );
}

/** Types in the search of the panel: `fill` sets the value and sends the `input` event. */
export function search(panel: Page, words: string): Promise<void> {
  return panel.locator('.search-input').fill(words);
}

/** A click on « Show on the page » of the row of the whole site whose note matches `text` (FRU-434). */
export async function clickShowOnPage(panel: Page, text: RegExp): Promise<{ tag: string; href: string | null }> {
  const link = panel
    .locator('.site-row')
    .filter({ has: panel.locator('.panel-row-note', { hasText: text }) })
    .first()
    .locator('.site-row-ref', { hasText: /^(Show on the page|Voir sur la page)$/ })
    .first();
  const said = await link.evaluate((each) => ({ tag: each.tagName, href: each.getAttribute('href') }));
  await link.click();

  return said;
}
