import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route, expect, test } from '@playwright/test';
import { ACME, sideScroll, stubWorker, fulfillSites } from './console-workspace.ts';
import { unfolded } from './settled.ts';

/**
 * A Cursor agent as what the trigger of a site calls (FRU-596): connected from the card of the
 * catalogue with an API key, a repository and « Reply on the notes », chosen on the page of a site,
 * and its panel with the agents its calls started (« Agent started », with the link at cursor.com)
 * and the calls that did not start one. The worker is answered by stubs; its side is
 * `apps/worker/src/cursor-agent.test.ts`, against a local API of Cursor.
 */
const CONSOLE = 'http://localhost:5178';

const API_KEY = 'key_0123456789abcdef0123456789abcdef';
const REPOSITORY = 'https://github.com/acme/shop';
const CURSOR = { id: 'c6', kind: 'cursor-agent', label: 'Cursor · acme/shop', createdAt: '2026-11-30T10:00:00.000Z' };
const HOOK = { id: 'c2', kind: 'rest', label: 'REST · https://hooks.acme.dev', createdAt: '2026-10-01T10:00:00.000Z' };
const SITES = [{ id: 's1', origin: 'https://staging.acme.dev', visibility: 'everyone', writers: 'anyone' }];
const AGENT = 'https://cursor.com/agents/bc-4f1c2a9e-1b2c-4d3e-8f40-0123456789ab';

type Worker = { connectors: unknown[]; added: Record<string, unknown>[]; triggers: unknown[] };

async function workerWith(
  page: Page,
  options: { connectors?: unknown[]; locale?: 'en' | 'fr'; refused?: boolean } = {},
): Promise<Worker> {
  const worker: Worker = { connectors: options.connectors ?? [CURSOR], added: [], triggers: [] };
  const answer = (pathname: string, route: Route) => {
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const read = fulfillSites(route, SITES);
    if (read !== false) return read;
    if (pathname === '/console/workspaces/w1/connectors') {
      if (route.request().method() === 'GET') return json({ connectors: worker.connectors, available: true });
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
      if (route.request().method() === 'GET') return json({ trigger: null });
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
