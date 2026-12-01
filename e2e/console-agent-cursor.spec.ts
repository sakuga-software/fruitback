import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route, expect, test } from '@playwright/test';
import { ACME, sideScroll, stubWorker, fulfillSites } from './console-workspace.ts';
import { settled, unfolded } from './settled.ts';

/**
 * A Cursor agent as what the trigger of a site calls (FRU-596, FRU-770): connected from the tile of
 * the catalogue, or from the card « Cursor » of « Start an agent », with an API key, a repository and
 * « Reply on the notes »; chosen on the page of a site; and its panel with the agents its calls started
 * (« Agent started », with the link at cursor.com) and the calls that did not start one. The worker is
 * answered by stubs: no Cursor is called. Its side is `apps/worker/src/cursor-agent.test.ts`, against
 * a local API of Cursor.
 */
const CONSOLE = 'http://localhost:5178';

const API_KEY = 'key_0123456789abcdef0123456789abcdef';
const REPOSITORY = 'https://github.com/acme/shop';
const CURSOR = { id: 'c6', kind: 'cursor-agent', label: 'Cursor · acme/shop', createdAt: '2026-11-30T10:00:00.000Z' };
const HOOK = { id: 'c2', kind: 'rest', label: 'REST · https://hooks.acme.dev', createdAt: '2026-10-01T10:00:00.000Z' };
const SITES = [{ id: 's1', origin: 'https://staging.acme.dev', visibility: 'everyone', writers: 'anyone' }];
const GUIDE = 'https://fruitback.com/agents.html#start-a-cursor-agent';
const AGENT = 'https://cursor.com/agents/bc-4f1c2a9e-1b2c-4d3e-8f40-0123456789ab';

type Worker = { connectors: unknown[]; added: Record<string, unknown>[]; triggers: unknown[] };

async function workerWith(
  page: Page,
  options: {
    connectors?: unknown[];
    locale?: 'en' | 'fr';
    refused?: boolean;
    /** The worker can keep a secret (`FRUITBACK_SECRETS_KEY`). */
    available?: boolean;
    /** What the site calls today. */
    trigger?: unknown;
  } = {},
): Promise<Worker> {
  const worker: Worker = { connectors: options.connectors ?? [CURSOR], added: [], triggers: [] };
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const read = fulfillSites(route, SITES);
    if (read !== false) return read;
    if (pathname === '/console/workspaces/w1/connectors') {
      if (route.request().method() === 'GET')
        return json({ connectors: worker.connectors, available: options.available ?? true });
      const body = route.request().postDataJSON() as Record<string, unknown>;
      worker.added.push(body);
      // As the worker: an https address with an owner and a name.
      if (!/^https:\/\/[^/]+\/[^/]+\/[^/]+$/.test(String(body.repository))) {
        return json({ error: 'invalid-repository' }, 400);
      }
      worker.connectors = [...worker.connectors, CURSOR];

      return json(CURSOR, 201);
    }
    if (pathname === '/console/workspaces/w1/connectors/c6/deliveries') {
      return json({
        deliveries: options.refused
          ? [
              {
                id: 'dlv_2',
                event: 'agent.requested',
                createdAt: '2026-11-30T11:00:00.000Z',
                attempts: 1,
                lastStatus: 401,
                lastError: 'Cursor refused its API key: make a new one and connect Cursor again',
              },
            ]
          : [],
        sessions: [
          {
            id: 'dlv_1',
            site: 's1',
            identifiers: ['FB-12', 'FB-13'],
            url: AGENT,
            startedAt: '2026-11-30T10:30:00.000Z',
          },
        ],
      });
    }
    if (pathname === '/console/workspaces/w1/sites/s1/agent-trigger') {
      if (route.request().method() === 'GET') return json({ trigger: options.trigger ?? null });
      const body = route.request().postDataJSON() as Record<string, unknown>;
      worker.triggers.push(body);

      return json({ trigger: { ...body, waiting: 0 } });
    }

    return undefined;
  };
  await stubWorker(page, {
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    workspaces: [{ ...ACME, role: 'owner' }],
    answer,
  });

  return worker;
}

async function expectNoViolation(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).include('main').analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

test('a Cursor agent is connected from its card with a key, a repository and « Reply on the notes », and the key is never shown again', async ({
  page,
}) => {
  const worker = await workerWith(page, { connectors: [HOOK] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  const card = page.locator('[data-source="Cursor agent"]');
  await expect(card).toContainText('A Cloud Agent of Cursor starts');
  await card.getByRole('button', { name: 'Connect Cursor agent' }).click();

  // An address that is not one of a repository is refused, and what was typed stays.
  await card.getByLabel('API key').fill(API_KEY);
  await card.getByLabel('Repository').fill('https://github.com/acme');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(card.getByText(/This is not the address of a repository/)).toBeVisible();
  await expect(card.getByLabel('API key')).toHaveValue(API_KEY);

  await card.getByLabel('Repository').fill(REPOSITORY);
  await card.getByLabel('Branch to start from (optional)').fill('main');
  // The switch is drawn over its words: a press of the words turns it on, as a person does.
  await card.getByText('Reply on the notes', { exact: true }).click();
  await expect(card.getByRole('switch', { name: /Reply on the notes/ })).toBeChecked();
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  // Its panel opens, and no part of the page writes the key.
  await expect(page.getByRole('region', { name: /Cursor agent/ })).toBeVisible();
  expect(worker.added.at(-1)).toEqual({
    kind: 'cursor-agent',
    apiKey: API_KEY,
    repository: REPOSITORY,
    startingRef: 'main',
    reply: true,
  });
  expect(await page.content()).not.toContain(API_KEY);
});

test('the panel of a Cursor agent says « Agent started » with its link at cursor.com, and the calls that did not start one', async ({
  page,
}) => {
  const refused = { ...CURSOR, attention: { reason: 'key-refused', since: '2026-11-30T11:00:00.000Z' } };
  await workerWith(page, { connectors: [refused], refused: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  const row = page.locator('tbody tr[data-connector]').filter({ hasText: 'Cursor agent' });
  await expect(row).toContainText('Repository acme/shop');
  await expect(row.locator('[data-pill]')).toHaveText('Needs attention');
  await row.getByRole('button', { name: 'Settings of Cursor agent', exact: true }).click();
  await unfolded(page);
  const panel = page.getByRole('region', { name: /Cursor agent/ });
  await expect(panel).toContainText('Cursor refused its API key. Make a new key in Cursor, then connect Cursor again.');
  const session = page.locator('[data-session]');
  await expect(session).toHaveCount(1);
  await expect(session).toContainText('Agent started');
  await expect(session).toContainText('FB-12, FB-13');
  await expect(session.getByRole('link', { name: 'Open the agent' })).toHaveAttribute('href', AGENT);
  await expect(page.locator('[data-deliveries]')).toContainText('Cursor answered 401');
  await expectNoViolation(page);
});

test('the trigger of a site can call a Cursor agent, and says what its call carries: identifiers only, never a key', async ({
  page,
}) => {
  const worker = await workerWith(page, { connectors: [HOOK, CURSOR] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${CONSOLE}/w/w1/sites/s1#agent`);
  const agent = page.getByRole('region', { name: 'Start an agent', exact: true });
  await agent.getByText('Start an agent when a note arrives', { exact: true }).click();
  await agent.getByRole('button', { name: /Call/ }).click();
  await expect(page.getByRole('option')).toHaveText(['hooks.acme.dev', 'Cursor agent · acme/shop']);
  await page.getByRole('option', { name: 'Cursor agent · acme/shop' }).click();
  await expect(agent).toContainText('Notes (read each with get_note of the MCP server "fruitback"):');
  await expect(agent).not.toContainText('"event": "agent.requested"');
  await expect(agent).not.toContainText('fbr_');
  await agent.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => worker.triggers.at(-1)).toEqual({ connector: 'c6', moment: 'verified-note', enabled: true });
});

test('at 390 px in French, the card and the panel say « Agent Cursor » and « Agent lancé », and nothing scrolls sideways', async ({
  page,
}) => {
  await workerWith(page, { locale: 'fr' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  await expect(page.locator('[data-source="Agent Cursor"]')).toContainText('Un Cloud Agent de Cursor démarre');
  await page.getByRole('button', { name: 'Réglages de Agent Cursor', exact: true }).click();
  await unfolded(page);
  await expect(page.locator('[data-session]')).toContainText('Agent lancé');
  await expect(page.locator('[data-session]').getByRole('link', { name: 'Ouvrir l’agent' })).toBeVisible();
  expect(await sideScroll(page)).toBe(0);
  await expectNoViolation(page);
});

/** The card « Cursor » of « Start an agent » (FRU-770), and its dialog once open. */
const recipe = (page: Page) => page.locator('[data-recipe="cursor-agent"]');
const step = (page: Page, n: number) => page.getByRole('dialog').locator(`[data-step="${n}"]`);

async function openRecipe(page: Page, label: string): Promise<void> {
  await recipe(page).getByRole('button', { name: label }).click();
  await expect(page.getByRole('dialog', { name: 'Cursor' })).toBeVisible();
  await settled(page);
}

async function expectNoViolationIn(page: Page, scope: string): Promise<void> {
  await settled(page);
  const results = await new AxeBuilder({ page }).include(scope).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

test('the card « Cursor » of « Start an agent » leads from the API key to the trigger of a site, and the key is never shown again', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const worker = await workerWith(page, {
    connectors: [HOOK],
    trigger: { connector: 'c2', moment: 'verified-note', enabled: true, waiting: 0 },
  });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  // The second card, after Claude Code: the other recipe with a connector.
  await expect(recipe(page)).toContainText('Cursor');
  await expect(recipe(page)).toContainText('Beta at the provider');
  await expect(recipe(page)).toContainText('A note of a known person starts a Cursor Cloud Agent');
  await expect(recipe(page).locator('img[data-logo="cursor-agent"]')).toHaveCount(1);
  await openRecipe(page, 'Open the recipe: Cursor');
  const dialog = page.getByRole('dialog', { name: 'Cursor' });
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText([
    'Make an API key in Cursor',
    'Choose the repository and its branch',
    'Choose if the agent replies, and connect',
    'Choose the site and the moment',
  ]);
  await expect(dialog.getByRole('link', { name: 'The whole recipe, in the guide' })).toHaveAttribute('href', GUIDE);
  // 4 waits for a Cursor agent: the address of the workspace is not one.
  await expect(step(page, 4)).toHaveAttribute('data-state', 'later');
  await expect(step(page, 4)).toContainText('Connect Cursor first, at step 3.');
  await expect(step(page, 4).getByRole('button')).toHaveCount(0);

  // 1, 2 and 3: a repository the worker refuses says why, in step 3, and what was typed stays.
  await step(page, 1).getByLabel('API key').fill(API_KEY);
  await step(page, 2).getByLabel('Repository').fill('https://github.com/acme');
  await step(page, 3).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(step(page, 3).getByRole('alert')).toContainText('This is not the address of a repository.');
  await expect(step(page, 1).getByLabel('API key')).toHaveValue(API_KEY);
  await expectNoViolationIn(page, '[role="dialog"]');
  await step(page, 2).getByLabel('Branch to start from (optional)').fill('main');
  // The switch is drawn over its words: a press of the words turns it on, as a person does.
  await step(page, 3).getByText('Reply on the notes', { exact: true }).click();
  await expect(step(page, 3).getByRole('switch', { name: /Reply on the notes/ })).toBeChecked();
  // The fields of steps 1 and 2 belong to the form of step 3: Enter in one of them connects.
  await step(page, 2).getByLabel('Repository').fill(REPOSITORY);
  await step(page, 2).getByLabel('Repository').press('Enter');
  await expect(step(page, 3)).toHaveAttribute('data-state', 'done');
  await expect(step(page, 3).getByRole('status')).toHaveText('Cursor is connected to acme/shop.');
  for (const n of [1, 2]) await expect(step(page, n)).toHaveAttribute('data-state', 'done');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  expect(worker.added).toEqual([
    { kind: 'cursor-agent', apiKey: API_KEY, repository: 'https://github.com/acme', startingRef: '', reply: false },
    { kind: 'cursor-agent', apiKey: API_KEY, repository: REPOSITORY, startingRef: 'main', reply: true },
  ]);
  expect(await page.content()).not.toContain(API_KEY);

  // 4. The site calls an address today: the step says that turning it on replaces it.
  await expect(step(page, 4)).toHaveAttribute('data-state', 'now');
  await expect(step(page, 4).locator('[data-replaces]')).toHaveText(
    'This site calls REST API · hooks.acme.dev today. Turning it on here calls the Cursor agent instead.',
  );
  await step(page, 4).getByRole('button', { name: 'Turn on for this site' }).click();
  await expect(step(page, 4).getByRole('status')).toHaveText('On. staging.acme.dev calls Cursor agent · acme/shop.');
  expect(worker.triggers).toEqual([{ connector: 'c6', moment: 'verified-note', enabled: true }]);
  await expectNoViolationIn(page, '[role="dialog"]');

  // The screen read its list again: the Cursor agent is a row of the table.
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('tbody tr[data-connector]').filter({ hasText: 'Cursor agent' })).toHaveCount(1);
});

test('the card « Cursor » with a Fruitback that cannot keep a key, and with a Cursor agent already connected', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await workerWith(page, { connectors: [HOOK], available: false });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  await openRecipe(page, 'Open the recipe: Cursor');
  // No FRUITBACK_SECRETS_KEY: step 1 says so, and no step has a field.
  await expect(step(page, 1)).toContainText(
    'This Fruitback cannot keep a key yet. Its operator must set FRUITBACK_SECRETS_KEY.',
  );
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close' }).click();

  // A Cursor agent of the workspace is what step 4 calls, with no new key.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const worker = await workerWith(page, { connectors: [HOOK, CURSOR] });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  await openRecipe(page, 'Open the recipe: Cursor');
  await expect(step(page, 3)).toContainText('Or call a Cursor agent already connected, at step 4.');
  await expect(step(page, 4)).toHaveAttribute('data-state', 'now');
  await step(page, 4).getByText('A person of the team moves a note to To do', { exact: true }).click();
  await step(page, 4).getByRole('button', { name: 'Turn on for this site' }).click();
  await expect(step(page, 4).getByRole('status')).toHaveText('On. staging.acme.dev calls Cursor agent · acme/shop.');
  expect(worker.triggers).toEqual([{ connector: 'c6', moment: 'moved-to-todo', enabled: true }]);
  expect(worker.added).toEqual([]);
});

test('at 390 px in French, the card « Cursor » says « Bêta chez le fournisseur », its recipe fits the screen, and nothing scrolls sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await workerWith(page, { locale: 'fr', connectors: [HOOK] });
  await page.goto(`${CONSOLE}/w/w1/connectors`);
  await recipe(page).scrollIntoViewIfNeeded();
  await expect(recipe(page)).toContainText('Bêta chez le fournisseur');
  await expect(recipe(page)).toContainText('Une note d’une personne connue lance un Cloud Agent de Cursor');
  expect(await recipe(page).evaluate((each) => each.clientWidth)).toBeGreaterThan(300);
  expect(await sideScroll(page)).toBe(0);
  await expectNoViolation(page);

  await openRecipe(page, 'Ouvrir la recette : Cursor');
  const dialog = page.getByRole('dialog', { name: 'Cursor' });
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText([
    'Créez une clé d’API dans Cursor',
    'Choisissez le dépôt et sa branche',
    'Choisissez si l’agent répond, puis connectez',
    'Choisissez le site et le moment',
  ]);
  await step(page, 1).getByLabel('Clé d’API').fill(API_KEY);
  await step(page, 2).getByLabel('Dépôt').fill(REPOSITORY);
  await step(page, 3).getByRole('button', { name: 'Connecter', exact: true }).click();
  await expect(step(page, 3).getByRole('status')).toHaveText('Cursor est connecté à acme/shop.');
  await expect(step(page, 4).getByRole('button', { name: 'Activer pour ce site' })).toBeVisible();
  // The dialog keeps within the screen.
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await sideScroll(page)).toBe(0);
  await expectNoViolationIn(page, '[role="dialog"]');
});
