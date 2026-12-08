import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { OPEN_SIDEBAR, openBareSite, openPopup, test } from './extension.ts';
import { AUTHENTICATED_WORKER_ORIGIN } from './worker-sessions.ts';
import { paired, plantOn, panelRows, searchRows, search, clickShowOnPage } from './side-panel.ts';

/**
 * The side panel, its search and its rows of the whole site (FRU-307, FRU-434). The first half of the
 * specs of the panel is in `side-panel.spec.ts`; `side-panel.ts` holds what both use. The panel is the
 * real one, as a `Page` of the e2e tool of the extensions (FRU-763).
 */

test('« Search and options »: the search, « Whole site » over three pages, the chips, a note of another page, the pins (FRU-307)', async ({
  extension,
}) => {
  test.slow();
  await paired(extension);
  // A word no other spec writes: the whole site holds the notes of every spec of the suite.
  const tag = `zq${Date.now().toString(36)}`;
  const page = await extension.context.newPage();
  await openBareSite(page, 'side-panel-search-a');
  const popup = await openPopup(extension, page);
  await popup.getByRole('button', { name: /^(Turn on|Activer)$/ }).click();
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();
  await plantOn(page, '[data-testid="card-espresso"] .add', `Search ${tag} espresso`);
  await plantOn(page, '[data-testid="card-latte"] .add', 'A plain note of the first page');
  // Two more pages of the same site, one note each.
  for (const [name, card] of [
    ['side-panel-search-b', 'latte'],
    ['side-panel-search-c', 'mocha'],
  ] as const) {
    const other = await extension.context.newPage();
    await openBareSite(other, name);
    await expect(other.locator('[data-fruitback-host-launch]')).toBeVisible();
    await plantOn(other, `[data-testid="card-${card}"] .add`, `Search ${tag} ${card}`);
    await other.close();
  }
  await page.bringToFront();
  await expect(page.locator('[data-fruitback-pin]')).toHaveCount(2);

  const again = await openPopup(extension, page);
  await again.getByRole('button', { name: OPEN_SIDEBAR }).click();
  const panel = await extension.sidePanel({ on: page });
  await expect.poll(async () => (await panelRows(panel)).rows.length).toBe(2);

  // The magnifier opens the options; the search filters the notes of the page.
  const magnifier = panel.locator('button.panel-search').first();
  await magnifier.click();
  await expect(magnifier).toHaveAttribute('aria-expanded', 'true');
  await search(panel, tag);
  await expect.poll(async () => (await searchRows(panel)).map((row) => row.note)).toEqual([`Search ${tag} espresso`]);

  // « Whole site »: the notes of the three pages, from the worker, the other pages hollow.
  await panel.locator('.search-scope [role="tab"][data-tab="site"]').first().click();
  await expect.poll(async () => (await searchRows(panel)).length, { timeout: 15_000 }).toBe(3);
  const site = await searchRows(panel);
  expect(site.map((row) => row.note).sort()).toEqual(
    [`Search ${tag} espresso`, `Search ${tag} latte`, `Search ${tag} mocha`].sort(),
  );
  expect(
    site
      .filter((row) => row.hollow)
      .map((row) => row.note)
      .sort(),
  ).toEqual([`Search ${tag} latte`, `Search ${tag} mocha`].sort());
  expect(await panel.locator('.search-scope [data-tab="site"]').first().textContent()).toMatch(/ · 3$/);

  // A chip filters, and its count follows the search.
  const chips = () =>
    panel
      .locator('.search-chip')
      .evaluateAll((all) =>
        all.map(
          (chip) =>
            `${(chip as HTMLElement).dataset.stage} ${chip.querySelector('.search-chip-count')?.textContent ?? ''}`,
        ),
      );
  // The five stages, Closed too (FRU-606).
  expect(await chips()).toEqual(['all 3', 'new 3', 'todo 0', 'progress 0', 'done 0', 'closed 0']);
  await panel.locator('.search-chip[data-stage="progress"]').first().click();
  await expect.poll(async () => (await searchRows(panel)).length).toBe(0);
  await panel.locator('.search-chip[data-stage="new"]').first().click();
  await expect.poll(async () => (await searchRows(panel)).length).toBe(3);
  await search(panel, `${tag} mocha`);
  await expect
    .poll(chips, { timeout: 15_000 })
    .toEqual(['all 1', 'new 1', 'todo 0', 'progress 0', 'done 0', 'closed 0']);

  // axe, in the panel, with the options open. The legacy mode runs axe in the page alone: the other
  // mode opens a blank tab, which the panel would follow.
  const axe = await new AxeBuilder({ page: panel })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .setLegacyMode()
    .analyze();
  expect(axe.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.length }))).toEqual([]);

  // « Show pins on the page »: off hides the pins of the tab, on shows them again.
  const pinsSwitch = panel.locator('.search-pins [role="switch"]').first();
  await pinsSwitch.click();
  await expect(page.locator('[data-fruitback-pin]').first()).toBeHidden();
  await pinsSwitch.click();
  await expect(page.locator('[data-fruitback-pin]').first()).toBeVisible();

  // A note of another page: its page opens in a new tab, and the widget there opens its thread.
  const opened = extension.context.waitForEvent('page');
  await panel.locator('.site-row .panel-row-head', { hasText: /mocha/ }).first().click();
  const tab = await opened;
  await expect(tab).toHaveURL(/side-panel-search-c/);
  await expect(tab.getByRole('dialog', { name: /^(Note|Feedback) / })).toContainText(`Search ${tag} mocha`, {
    timeout: 20_000,
  });
  // The panel follows the new tab, with the row of the note open.
  await expect
    .poll(async () => (await panelRows(panel)).rows.filter((row) => row.open).map((row) => row.note), {
      timeout: 15_000,
    })
    .toEqual([`Search ${tag} mocha`]);
  // The pins hidden from the panel come back when the panel closes (review of #419): the background
  // shows them again once the port of the panel goes, whatever closed it.
  // The thread of the note is closed first: the pin of an open thread stays, as in the list of the
  // page (FRU-308).
  await tab.keyboard.press('Escape');
  await expect(tab.getByRole('dialog', { name: /^(Note|Feedback) / })).toBeHidden();
  await magnifier.click();
  await pinsSwitch.click();
  await expect(tab.locator('[data-fruitback-pin]').first()).toBeHidden();
  const closed = panel.waitForEvent('close');
  await panel.locator('button.panel-close').first().click();
  await expect(tab.locator('[data-fruitback-pin]').first()).toBeVisible({ timeout: 10_000 });
  await closed;
});

test('« Show on the page » of a row of the whole site: another page opens in a new tab on the note, the page of the tab scrolls to it (FRU-434)', async ({
  extension,
}) => {
  test.slow();
  await paired(extension);
  const tag = `zl${Date.now().toString(36)}`;
  const page = await extension.context.newPage();
  await openBareSite(page, 'side-panel-link-a');
  const popup = await openPopup(extension, page);
  await popup.getByRole('button', { name: /^(Turn on|Activer)$/ }).click();
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();
  await plantOn(page, '[data-testid="card-espresso"] .add', `Link ${tag} here`);
  const other = await extension.context.newPage();
  await openBareSite(other, 'side-panel-link-b');
  await expect(other.locator('[data-fruitback-host-launch]')).toBeVisible();
  await plantOn(other, '[data-testid="card-mocha"] .add', `Link ${tag} elsewhere`);
  await other.close();
  await page.bringToFront();

  const again = await openPopup(extension, page);
  await again.getByRole('button', { name: OPEN_SIDEBAR }).click();
  const panel = await extension.sidePanel({ on: page });
  await expect.poll(async () => (await panelRows(panel)).rows.length).toBeGreaterThan(0);
  const magnifier = panel.locator('button.panel-search').first();
  const wholeSite = panel.locator('.search-scope [role="tab"][data-tab="site"]').first();
  await magnifier.click();
  await wholeSite.click();
  await search(panel, tag);
  await expect.poll(async () => (await searchRows(panel)).length, { timeout: 15_000 }).toBe(2);

  // The page of the tab: a button, and the thread of the note opens there, with no new tab.
  const pages = extension.context.pages().length;
  const here = await clickShowOnPage(panel, / here$/);
  expect(here).toEqual({ tag: 'BUTTON', href: null });
  await expect(page.getByRole('dialog', { name: /^(Note|Feedback) / })).toContainText(`Link ${tag} here`, {
    timeout: 10_000,
  });
  expect(extension.context.pages().length).toBe(pages);
  await page.keyboard.press('Escape');
  // The row of the page of the tab closes the options and opens its own row, as before (FRU-307).
  await expect(magnifier).toHaveAttribute('aria-expanded', 'false');
  await magnifier.click();
  await wholeSite.click();
  await search(panel, tag);
  await expect.poll(async () => (await searchRows(panel)).length, { timeout: 15_000 }).toBe(2);

  // Another page: a link to it, on the note, in a new tab; the tab of the reader stays where it is.
  const opened = extension.context.waitForEvent('page');
  const elsewhere = await clickShowOnPage(panel, /elsewhere/);
  expect(elsewhere?.tag).toBe('A');
  expect(elsewhere?.href).toMatch(/side-panel-link-b.*#fruitback-note=/);
  const tab = await opened;
  await expect(tab).toHaveURL(/side-panel-link-b/);
  await expect(tab.getByRole('dialog', { name: /^(Note|Feedback) / })).toContainText(`Link ${tag} elsewhere`, {
    timeout: 20_000,
  });
  expect(page.url()).toMatch(/side-panel-link-a/);
});

test('a new search during « Show more » draws no page of the words of before (FRU-307, review of #419)', async ({
  extension,
}) => {
  test.slow();
  await paired(extension);
  const page = await extension.context.newPage();
  await openBareSite(page, 'side-panel-search-stale');
  const popup = await openPopup(extension, page);
  await popup.getByRole('button', { name: /^(Turn on|Activer)$/ }).click();
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();
  const again = await openPopup(extension, page);
  await again.getByRole('button', { name: OPEN_SIDEBAR }).click();
  const panel = await extension.sidePanel({ on: page });
  await expect(panel.locator('button.panel-search')).not.toHaveCount(0);

  // The answers of the worker, held by the panel's `fetch`: a first page with a next one, the next
  // page at once, and the read of the new words late, so that the moment between the two is seen.
  await panel.evaluate(() => {
    type Asked = { q: string; cursor: string | null };
    const scope = window as unknown as { __asked: Asked[] };
    const real = window.fetch.bind(window);
    scope.__asked = [];
    const note = (id: string, excerpt: string) => ({
      note: id,
      excerpt,
      page: { url: 'http://localhost:5177/?case=elsewhere', path: '/?case=elsewhere' },
      stage: 'new',
      author: { kind: 'anonymous' },
      createdAt: new Date().toISOString(),
    });
    const answer = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!url.pathname.endsWith('/session/notes')) return real(input, init);
      const q = url.searchParams.get('q') ?? '';
      const cursor = url.searchParams.get('cursor');
      scope.__asked.push({ q, cursor });
      if (cursor !== null) return answer({ notes: [note('more-1', 'A next page of the words of before')], total: 4 });
      if (q === '') {
        return answer({
          notes: [note('old-1', 'Old one'), note('old-2', 'Old two'), note('old-3', 'Old three')],
          total: 4,
          next: 'c1',
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 2500));

      return answer({ notes: [note('new-1', 'The note of the new words')], total: 1 });
    };
  });
  await panel.locator('button.panel-search').first().click();
  await panel.locator('.search-scope [role="tab"][data-tab="site"]').first().click();
  await expect.poll(async () => (await searchRows(panel)).length).toBe(3);
  await expect(panel.locator('.site-more button.panel-link')).not.toHaveCount(0);

  // New words, and « Show more » in the same moment, before the read of the new words leaves: in one
  // task of the page, as two events in a row.
  const pressed = await panel.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>('.search-input') as HTMLInputElement;
    field.value = 'mocha';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const more = document.querySelector<HTMLButtonElement>('.site-more button.panel-link');
    more?.click();

    return more !== null;
  });
  await panel.waitForTimeout(1200);
  const asked = await panel.evaluate(
    () => (window as unknown as { __asked: { q: string; cursor: string | null }[] }).__asked,
  );
  expect(
    asked.filter((each) => each.cursor !== null),
    'no next page asked with other words',
  ).toEqual([]);
  expect(pressed, '« Show more » is not offered for the list of the words of before').toBe(false);
  expect((await searchRows(panel)).map((row) => row.note)).not.toContain('A next page of the words of before');

  // Then the list of the new words, alone.
  await expect
    .poll(async () => (await searchRows(panel)).map((row) => row.note), { timeout: 10_000 })
    .toEqual(['The note of the new words']);
});

test('with seven statuses, the filter keeps its five stages, and the search finds a state of the tracker (FRU-606)', async ({
  extension,
}) => {
  test.slow();
  await paired(extension);
  const page = await extension.context.newPage();
  await openBareSite(page, 'side-panel-status-list');
  const popup = await openPopup(extension, page);
  await popup.getByRole('button', { name: /^(Turn on|Activer)$/ }).click();
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();
  await popup.close();
  await plantOn(page, '[data-testid="card-espresso"] .add', 'Seven statuses');

  // The worker of the suite sends no status of a team (FRU-368): its read is given what a site with
  // seven statuses of Linear sends, the note planted copied once for each status.
  const SEVEN = [
    ['new', 'Triage', '#e0f2fe'],
    ['todo', 'Backlog', '#e4e4e7'],
    ['todo', 'Ready', '#fde68a'],
    ['progress', 'In Progress', '#f97316'],
    ['progress', 'In Review', '#7c3aed'],
    ['done', 'Shipped', '#16a34a'],
    ['closed', 'Canceled', '#a1a1aa'],
  ] as const;
  await extension.context.route(
    (url) => url.origin === AUTHENTICATED_WORKER_ORIGIN && url.pathname === '/feedback',
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const body = (await response.json()) as { issues: { id: string; note: { text: string } }[] };
      const planted = body.issues.find((issue) => issue.note.text === 'Seven statuses');
      if (planted === undefined) return route.fulfill({ response, json: body });
      const issues = SEVEN.map(([stage, name], index) => ({
        ...planted,
        id: `${planted.id}-s${index}`,
        stage,
        status: `e2e:${index}`,
        url: `https://linear.app/acme/issue/ACME-${index}`,
        note: { ...planted.note, text: `Status ${name}` },
      }));
      const statuses = SEVEN.map(([stage, name, color], index) => ({ key: `e2e:${index}`, name, stage, color }));
      await route.fulfill({ response, json: { ...body, issues, statuses } });
    },
  );
  await page.reload();
  await expect(page.locator('[data-fruitback-pin]')).toHaveCount(7);

  const again = await openPopup(extension, page);
  await again.getByRole('button', { name: OPEN_SIDEBAR }).click();
  const panel = await extension.sidePanel({ on: page });
  await expect.poll(async () => (await panelRows(panel)).rows.length).toBeGreaterThan(0);
  await panel.locator('button.panel-search').first().click();

  const read = () =>
    panel.evaluate(() => ({
      chips: [...document.querySelectorAll<HTMLElement>('button.search-chip')].map((chip) => chip.dataset.stage),
      listbox: document.querySelector('[role="listbox"]') !== null,
      rows: [...document.querySelectorAll('.panel-notes li[data-note] .panel-row-note')].map((row) => row.textContent),
      stages: [...document.querySelectorAll('.panel-notes li[data-note] .panel-row-stage')].map(
        (row) => row.textContent,
      ),
      rings: [...document.querySelectorAll<HTMLElement>('.panel-notes li[data-note] .kit-stage-ring')].map(
        (ring) => ring.dataset.stage,
      ),
    }));

  // Seven statuses, and the same chips as with none: All and the five stages. No list of statuses.
  await expect.poll(async () => (await read()).rows.length).toBe(7);
  const seven = await read();
  expect(seven.chips).toEqual(['all', 'new', 'todo', 'progress', 'done', 'closed']);
  expect(seven.listbox).toBe(false);
  // The stage of Fruitback first, then the tracker and its word; the round of the stage before it.
  // The panel speaks the language of the account: the stage in its words, the tracker in its own.
  expect(seven.stages.some((stage) => /^(In progress|En cours) · Linear: In Review$/.test(stage))).toBe(true);
  expect(seven.stages.some((stage) => /^(New|Nouveau) · Linear: Triage$/.test(stage))).toBe(true);
  expect(seven.rings).toEqual(['new', 'todo', 'todo', 'progress', 'progress', 'done', 'closed']);

  // The state of the tracker is found by the search.
  await panel.locator('input.search-input').first().fill('in review');
  await expect.poll(async () => (await read()).rows).toEqual(['Status In Review']);
  expect((await read()).chips).toHaveLength(6);
});
