import fs from 'node:fs';
import { type BrowserContext, type Page, expect, test } from '@playwright/test';
import { CONSOLE, type Worker, cloudWorker, finished, linkIn, served } from './cloud-worker.ts';
import { PLAYGROUND_ORIGIN } from './extension.ts';
import { WORKER_ORIGIN } from './pin.ts';

/**
 * The team side of a first user (FRU-752, FRU-664): from an owner signed in, with a site whose notes
 * stay in Fruitback, to a note that arrives in Linear. The real console and the real widget, against
 * one worker of the Cloud whose Linear is the fake of the bench (`cloud-worker.fixture.ts`): no
 * request reaches Linear.
 *
 * Each action of the person is written down with the place it happens, as `first-note.spec.ts` does
 * for the way to the first note. The list is the one of « The team side, measured » in
 * `docs/decisions/onboarding.md`: a click added or taken away fails the spec until that list changes.
 *
 * What comes before is the first walk, and is not counted here: the sign-in, the site, and the first
 * note, which the setup needs to show its end. The extension carries the notes of a site of members
 * through its session; here the widget of the script gets the same session from the page, by its
 * `transport`, so the spec needs no build of the extension. The consent of Linear is a page of the
 * test, with the one button that Linear shows to a person of one Linear workspace.
 *
 * The sample data is of nobody: `acme.dev`, invented names.
 */

type Place = 'console' | 'linear' | 'tab' | 'site';
type Action = { place: Place; what: string };

const IIFE = 'packages/widget/dist/fruitback.iife.js';
const SITE_HOST = new URL(PLAYGROUND_ORIGIN).host;

let worker: Worker | undefined;

/**
 * A list of « The team side, measured » in `docs/decisions/onboarding.md`, in its order: the items
 * under the heading `heading`, to the next heading. `first` is its first item, read as a control.
 */
function measuredInThePage(heading: string, first: string): Action[] {
  const lines = fs.readFileSync('docs/decisions/onboarding.md', 'utf8').split('\n');
  const at = lines.findIndex((line) => /^#{3,4} /.test(line) && line.replace(/^#+ /, '') === heading);
  expect(at, `the heading « ${heading} »`).toBeGreaterThan(-1);
  const after = lines.slice(at + 1);
  const end = after.findIndex((line) => line.startsWith('#'));
  const items = (end === -1 ? after : after.slice(0, end)).filter((line) => /^\d+\. /.test(line));
  const rows = items.map((line) => /^\d+\. In `(console|linear|tab|site)`: (.+)$/.exec(line));
  for (const [index, row] of rows.entries()) expect(row, `an item of the list: ${items[index]}`).not.toBeNull();
  // A control: the reading found the list from its first item, so an equal list is a result.
  expect(rows[0]?.[2], 'the first item read from the page').toBe(first);

  return rows.map((row) => ({ place: row?.[1] as Place, what: row?.[2] ?? '' }));
}

test.afterEach(async ({ context }) => finished(context, worker));

/** A call of the console page, with its cookie. */
async function fromConsole<T>(page: Page, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ({ url, body }) => {
      const answer = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'include',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

      return { status: answer.status, body: (await answer.json()) as T };
    },
    { url: `${WORKER_ORIGIN}${path}`, body },
  );
}

/** A session of the extension for the person of the console: a pairing code, then its redemption. */
async function sessionOf(page: Page, workspace: string): Promise<string> {
  const minted = await fromConsole<{ code: string }>(page, `/console/workspaces/${workspace}/connect`, {});
  expect(minted.status).toBe(201);
  const paired = await fetch(`${worker!.origin}/session/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: minted.body.code }),
  });
  expect(paired.status).toBe(200);

  return ((await paired.json()) as { accessToken: string }).accessToken;
}

/** The first note of the site, as the first walk leaves it: kept by Fruitback. */
async function firstNote(site: string, token: string): Promise<void> {
  const written = await fetch(`${worker!.origin}/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PLAYGROUND_ORIGIN, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      kind: 'fruitback.note',
      v: 3,
      id: 'sd_ana_first',
      createdAt: new Date().toISOString(),
      text: 'The price is hard to read.',
      page: { url: `${PLAYGROUND_ORIGIN}/`, path: '/' },
      viewport: { width: 1440, height: 900 },
      anchor: { selector: 'main > h1', tag: 'h1', bounds: { xPct: 10, yPct: 10, wPct: 30, hPct: 5 } },
      client: { id: site },
    }),
  });
  expect(written.status, await written.clone().text()).toBe(201);
}

/**
 * The site with the widget of its script, which carries its calls with the session of the person, as
 * the extension does on a site of members. The widget of the playground itself stays off.
 */
async function openSite(site: Page, id: string, token: string): Promise<void> {
  await site.goto(`${PLAYGROUND_ORIGIN}/?widget=off`);
  await expect(site.getByRole('heading', { name: 'Nos formules' })).toBeVisible();
  await site.addScriptTag({ path: IIFE });
  await site.evaluate(
    ({ endpoint, clientId, token }) => {
      type Request = { url: string; method: string; headers: Record<string, string>; body?: string };
      const scope = globalThis as unknown as { Fruitback: { init(options: Record<string, unknown>): unknown } };
      scope.Fruitback.init({
        endpoint,
        clientId,
        transport: async ({ url, method, headers, body }: Request) => {
          const answer = await fetch(url, {
            method,
            headers: { ...headers, Authorization: `Bearer ${token}` },
            ...(body === undefined ? {} : { body }),
          });

          return { ok: answer.ok, status: answer.status, body: await answer.text() };
        },
      });
    },
    { endpoint: WORKER_ORIGIN, clientId: id, token },
  );
  await expect(site.getByRole('button', { name: 'Leave a note' })).toBeVisible();
}

/**
 * The consent of Linear, as a person of one Linear workspace sees it: one button, which sends the
 * browser back to the callback of the worker with a code and the state it was given. Every other
 * address of Linear is refused: the browser of a test reaches no page of Linear.
 *
 * WARNING: Chromium does not route the target of a redirect that a route fulfilled, and `served`
 * fulfills the `302` of `/auth/linear/start`: the real page of Linear loaded in its place (measured).
 * So the start is answered here with the cookie of its state and a page that goes to the same
 * address of Linear by itself, a navigation that the route below takes.
 */
async function consentOfLinear(context: BrowserContext, worker: Worker): Promise<void> {
  await context.route(`${WORKER_ORIGIN}/auth/linear/start?*`, async (route) => {
    const asked = new URL(route.request().url());
    const response = await route.fetch({ url: `${worker.origin}${asked.pathname}${asked.search}`, maxRedirects: 0 });
    const { location, ...headers } = response.headers();
    expect(response.status(), 'the start of the OAuth of Linear').toBe(302);
    expect(new URL(location ?? '').origin).toBe('https://linear.app');
    await route.fulfill({
      status: 200,
      headers: { ...headers, 'content-type': 'text/html' },
      body: `<!doctype html><script>location.replace(${JSON.stringify(location)})</script>`,
    });
  });
  await context.route(
    (url) => url.hostname === 'linear.app' || url.hostname.endsWith('.linear.app'),
    async (route) => {
      const asked = new URL(route.request().url());
      if (asked.origin !== 'https://linear.app' || asked.pathname !== '/oauth/authorize') return route.abort();
      // The code that Linear gives after « Authorize », bound to the PKCE challenge of this address: the
      // fake Linear takes it once, with the verifier of the worker only.
      const challenge = asked.searchParams.get('code_challenge') ?? '';
      const consented = await fetch(
        `${worker.origin}/__test/linear-consent?challenge=${encodeURIComponent(challenge)}`,
      );
      const { code } = (await consented.json()) as { code: string };
      const back = new URL(asked.searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', asked.searchParams.get('state') ?? '');
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Linear</title><main><h1>Fruitback wants to access the Linear workspace Bench</h1><a role="button" href="${back.href}">Authorize</a></main>`,
      });
    },
  );
}

/**
 * The first walk, not counted: the sign-in, the site, and, with `firstNote`, its first note, which the
 * end of the setup waits for. The setup is at its step 3, and the site is open in a tab of its own.
 */
async function firstWalk(context: BrowserContext, withFirstNote: boolean) {
  const setup = await context.newPage();
  await setup.goto(`${CONSOLE}/setup`);
  await setup.getByRole('textbox', { name: 'Work email' }).fill('ana@acme.dev');
  await setup.getByRole('button', { name: 'Email me a link' }).click();
  await expect.poll(async () => (await worker!.sent()).length).toBe(1);
  await setup.goto(await linkIn(worker!));
  await setup.getByRole('textbox', { name: 'Site address' }).fill(PLAYGROUND_ORIGIN);
  await setup.getByRole('button', { name: 'Add site' }).click();
  await expect(setup.getByRole('heading', { name: /Put it on the site/ })).toBeVisible();
  const me = await fromConsole<{ workspaces: { id: string }[] }>(setup, '/console/me');
  const workspace = me.body.workspaces[0]?.id as string;
  const sites = await fromConsole<{ sites: { id: string; origin: string }[] }>(
    setup,
    `/console/workspaces/${workspace}/sites`,
  );
  const siteId = sites.body.sites.find((each) => each.origin === PLAYGROUND_ORIGIN)?.id as string;
  expect(siteId).toMatch(/^site_/);
  const token = await sessionOf(setup, workspace);
  if (withFirstNote) await firstNote(siteId, token);
  const site = await context.newPage();
  await openSite(site, siteId, token);
  expect(await worker!.issues()).toEqual([]);
  await setup.bringToFront();

  return { setup, workspace, site };
}

/** The note on the site, in the tab of the site: it goes where the site sends its notes. */
async function sendNote(site: Page, did: (place: Place, what: string) => void, note: string): Promise<void> {
  await site.bringToFront();
  did('tab', 'go back to the tab of the site');
  await site.getByRole('button', { name: 'Leave a note' }).click();
  did('site', 'click « Leave a note »');
  await site.locator('[data-testid="card-espresso"] .add').click();
  did('site', 'click the element of the page');
  const composer = site.getByRole('dialog', { name: 'New note' });
  await expect(composer).toBeVisible();
  await site.getByPlaceholder('What should change?').fill(note);
  did('site', 'type the note');
  await site.getByRole('button', { name: 'Send', exact: true }).click();
  did('site', 'click « Send »');
  await expect(composer).toBeHidden({ timeout: 15_000 });
}

test('an owner sends the notes of a site to Linear, from the end of the setup (FRU-752)', async ({ context }) => {
  // In the test: a retry starts from an empty list.
  const actions: Action[] = [];
  const did = (place: Place, what: string): void => void actions.push({ place, what });
  test.setTimeout(90_000);
  worker = await cloudWorker({ index: true, linear: true });
  await served(context, worker);
  await consentOfLinear(context, worker);
  const { setup, workspace, site } = await firstWalk(context, true);

  // The setup ends at the first note, and offers the tracker.
  await setup.reload();
  const toTracker = setup.getByRole('link', { name: 'Connect Linear or GitHub' });
  await expect(toTracker).toBeVisible({ timeout: 15_000 });
  await setup.screenshot({ path: test.info().outputPath('01-setup-end.png'), fullPage: true });

  await toTracker.click();
  did('console', '« Connect Linear or GitHub » at the end of the setup');
  const connect = setup.getByRole('button', { name: 'Connect Linear', exact: true });
  await expect(connect).toBeVisible({ timeout: 15_000 });
  await setup.screenshot({ path: test.info().outputPath('02-connectors.png'), fullPage: true });
  await connect.click();
  did('console', '« Connect » on the tile of Linear, in « Connectors »');
  const authorize = setup.getByRole('button', { name: 'Authorize' });
  await expect(authorize).toBeVisible({ timeout: 15_000 });
  await authorize.click();
  did('linear', '« Authorize » in the consent of Linear');
  await expect(setup).toHaveURL(new RegExp(`^${CONSOLE}/w/${workspace}/connectors`), { timeout: 15_000 });
  // Back from Linear, the panel of the new connector opens over « Connectors », and sends to the sites.
  const connected = setup.getByRole('dialog', { name: 'Linear' });
  await expect(connected.getByText('Connected to the workspace Bench')).toBeVisible({ timeout: 15_000 });
  await setup.screenshot({ path: test.info().outputPath('03-connected.png'), fullPage: true });

  // The site, then its tab « Destinations ». A connection of « Connectors » changed no site (FRU-753).
  await connected.getByRole('link', { name: 'Open the sites' }).click();
  did('console', '« Open the sites » in the panel of Linear');
  await setup.screenshot({ path: test.info().outputPath('04-sites.png'), fullPage: true });
  await setup.getByRole('link', { name: SITE_HOST, exact: true }).first().click();
  did('console', `the site, in « Sites »`);
  await setup
    .getByRole('navigation', { name: 'Sections of the site' })
    .getByRole('link', { name: 'Destinations' })
    .click();
  did('console', '« Destinations » in the tabs of the site');
  const panel = setup.getByRole('region', { name: `Where the notes of ${SITE_HOST} go` });
  await expect(panel).toContainText('Its notes stay in Fruitback, in this workspace.');
  await panel.getByRole('button', { name: new RegExp(`Add a destination for ${SITE_HOST}`) }).click();
  did('console', '« Add a destination… »');
  await setup.getByRole('option', { name: 'Bench (BENCH) · no project', exact: true }).click();
  did('console', 'the team');
  await panel.getByRole('button', { name: /Add a project of Bench/ }).click();
  did('console', '« Add a project of Bench… »');
  await setup.getByRole('option', { name: 'Bench, no project', exact: true }).click();
  did('console', '« Bench, no project », the whole team');
  await expect(panel.getByText('Linear · Bench', { exact: true })).toBeVisible();
  await setup.screenshot({ path: test.info().outputPath('05-destination.png'), fullPage: true });

  // The next note on the site goes to Linear.
  const note = 'The button is too small on a phone.';
  await sendNote(site, did, note);
  const [issue, ...others] = await worker.issues();
  expect(others).toEqual([]);
  expect(issue?.teamId).toBe('team_bench');
  expect(issue?.description).toContain(note);

  fs.writeFileSync(test.info().outputPath('actions.json'), JSON.stringify(actions, null, 2));
  // The list of the page is this list: a change to the path changes both in one pull request.
  expect(actions).toEqual(
    measuredInThePage('From the end of the setup', '« Connect Linear or GitHub » at the end of the setup'),
  );
  console.log(actions.map((action, index) => `${index + 1}. [${action.place}] ${action.what}`).join('\n'));
});

for (const teams of [1, 2]) {
  test(`an owner sends the notes of a site to Linear from step 3 of the setup, with ${teams} team${teams === 1 ? '' : 's'} (FRU-753)`, async ({
    context,
  }) => {
    const actions: Action[] = [];
    const did = (place: Place, what: string): void => void actions.push({ place, what });
    test.setTimeout(90_000);
    worker = await cloudWorker({ index: true, linear: true, linearTeams: teams });
    await served(context, worker);
    await consentOfLinear(context, worker);
    // No first note: the destination is chosen at step 3, before it.
    const { setup, site } = await firstWalk(context, false);

    const where = setup.getByRole('radiogroup', { name: 'Where the notes go' });
    await expect(where.getByRole('radio', { name: /^Keep them in Fruitback/ })).toBeChecked({ timeout: 15_000 });
    await setup.screenshot({ path: test.info().outputPath('01-step-3.png'), fullPage: true });
    // The person presses the card: its radio is drawn by the card, under its words.
    await where.getByText('Send to Linear', { exact: true }).click();
    did('console', '« Send to Linear » at step 3 of the setup');
    const authorize = setup.getByRole('button', { name: 'Authorize' });
    await expect(authorize).toBeVisible({ timeout: 15_000 });
    await authorize.click();
    did('linear', '« Authorize » in the consent of Linear');

    // Back on the setup, not on « Connectors ».
    await expect(setup).toHaveURL(new RegExp(`^${CONSOLE}/setup`), { timeout: 15_000 });
    const team = teams === 1 ? 'Bench' : 'Bench 2';
    if (teams > 1) {
      const list = setup.getByRole('radiogroup', { name: 'Choose the team of Linear' });
      await expect(list.getByRole('radio')).toHaveCount(teams, { timeout: 15_000 });
      await setup.screenshot({ path: test.info().outputPath('02-teams.png'), fullPage: true });
      await list.getByText(team, { exact: true }).click();
      did('console', 'the team, in « Choose the team of Linear »');
    }
    await expect(where.getByRole('radio', { name: /^Send to Linear/ })).toBeChecked({ timeout: 15_000 });
    await expect(where).toContainText(`Notes go to Linear · ${team}.`);
    await expect(setup).toHaveURL(`${CONSOLE}/setup`);
    await setup.screenshot({ path: test.info().outputPath('03-chosen.png'), fullPage: true });

    // The first note of the site goes to Linear, in the team.
    const note = 'The price is hard to read.';
    await sendNote(site, did, note);
    const [issue, ...others] = await worker.issues();
    expect(others).toEqual([]);
    expect(issue?.teamId).toBe(teams === 1 ? 'team_bench' : 'team_bench_2');
    expect(issue?.description).toContain(note);

    fs.writeFileSync(test.info().outputPath('actions.json'), JSON.stringify(actions, null, 2));
    expect(actions).toEqual(
      measuredInThePage(
        teams === 1 ? 'From step 3 of the setup, one team' : 'From step 3 of the setup, two teams',
        '« Send to Linear » at step 3 of the setup',
      ),
    );
    console.log(actions.map((action, index) => `${index + 1}. [${action.place}] ${action.what}`).join('\n'));
  });
}

test('a person who keeps the notes in Fruitback after a team was written sees no list again (FRU-753)', async ({
  context,
}) => {
  test.setTimeout(90_000);
  worker = await cloudWorker({ index: true, linear: true, linearTeams: 2 });
  await served(context, worker);
  await consentOfLinear(context, worker);
  const { setup, workspace } = await firstWalk(context, false);

  const where = setup.getByRole('radiogroup', { name: 'Where the notes go' });
  await where.getByText('Send to Linear', { exact: true }).click({ timeout: 15_000 });
  await setup.getByRole('button', { name: 'Authorize' }).click({ timeout: 15_000 });
  const list = setup.getByRole('radiogroup', { name: 'Choose the team of Linear' });
  await list.getByText('Bench 2', { exact: true }).click({ timeout: 15_000 });
  await expect(where).toContainText('Notes go to Linear · Bench 2.');
  const placesNow = async () =>
    (
      await fromConsole<{ sites: { destinations?: { teamId?: string }[] }[] }>(
        setup,
        `/console/workspaces/${workspace}/sites`,
      )
    ).body.sites.map((each) => (each.destinations ?? []).map((place) => place.teamId));
  // The control: the list of the sites says the place, so an empty list after is a result.
  expect(await placesNow()).toEqual([['team_bench_2']]);

  // Kentō #9f91c1: the way back asked for the list once, and the choice answered it.
  await where.getByText('Keep them in Fruitback', { exact: true }).click();
  await expect(where.getByRole('radio', { name: /^Keep them in Fruitback/ })).toBeChecked();
  await expect(list).toHaveCount(0);
  await expect.poll(placesNow).toEqual([[]]);
});
