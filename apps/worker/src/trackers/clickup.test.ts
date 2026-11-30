import assert from 'node:assert/strict';
import { noteFixture } from '@fruitback/shared/note.fixture';
import { parseNoteFromDescription } from '@fruitback/shared';
import { describe, it } from 'vitest';
import { WORKER as API, CONSOLE, type World, callOn, signInTo, worlds } from '../console-world.fixture.ts';
import type { ClientPolicy } from '../clients.ts';
import type { WorkerEnv } from '../env.ts';
import { createPostgresNoteStore } from '../notes-postgres.ts';
import { open } from '../secrets.ts';
import { StoreError } from '../store.ts';
import { CLICKUP_CLIENT, PERSONAL, fakeClickup } from './clickup-fake.fixture.ts';
import { ClickupAnswered, clickupStage, pageTag, plugin } from './clickup.ts';
import { pluginOf } from './index.ts';
import {
  type TrackerAccess,
  type TrackerCredential,
  TrackerInputRefused,
  TrackerKeyForbidden,
  TrackerKeyRefused,
  readTrackerCredential,
} from './plugin.ts';

/**
 * The connector ClickUp (FRU-625), against a fake ClickUp whose answers are the ones of its official
 * reference (`clickup-fake.fixture.ts`): the plugin and its store first, then the way a browser
 * connects it and a site writes and reads its notes through it.
 */

const SECRETS_KEY = 'another-secret-that-opens-the-connectors';
const SITE = 'https://staging.acme.dev';
const PAGE = `${SITE}/pricing`;
const POLICY = { showComments: true, identitySecret: undefined, read: 'public', write: 'public' } as ClientPolicy;

function accessTo(clickup: ReturnType<typeof fakeClickup>): TrackerAccess {
  const credential: TrackerCredential = { via: 'token', token: PERSONAL, extra: {} };

  return { credential: async () => credential, http: clickup.http, now: Date.now };
}

function note(client = 'site_1') {
  const base = noteFixture();

  return { ...base, page: { ...base.page, url: PAGE }, client: { id: client } };
}

describe('the plugin ClickUp (FRU-625)', () => {
  it('is the plugin of the kind clickup, by OAuth or by a personal token', () => {
    assert.equal(pluginOf('clickup'), plugin);
    assert.ok(plugin.connect !== undefined && plugin.oauth !== undefined);
    assert.deepEqual(plugin.envNames, { oauth: 'FRUITBACK_CLICKUP_OAUTH' });
  });

  it('asks ClickUp for its consent, and keeps a token that never ends', async () => {
    const clickup = fakeClickup();
    const url = new URL(
      plugin.oauth?.authorize({
        clientId: 'c',
        redirectUri: `${API}/auth/clickup/callback`,
        state: 's',
        challenge: 'x',
      }) ?? '',
    );
    assert.equal(`${url.origin}${url.pathname}`, 'https://app.clickup.com/api');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      client_id: 'c',
      redirect_uri: `${API}/auth/clickup/callback`,
      state: 's',
    });

    clickup.state.codes.add('code-1');
    const tokens = await plugin.oauth?.exchange(
      { code: 'code-1', verifier: 'v', redirectUri: 'r', client: CLICKUP_CLIENT },
      clickup.http,
      0,
    );
    assert.deepEqual(tokens, {
      accessToken: '1_clickup_oauth_token',
      refreshToken: '',
      expiresAt: 100 * 365 * 24 * 60 * 60 * 1_000,
    });
    assert.ok(Number.isSafeInteger((tokens?.expiresAt ?? 0) + Date.now()), 'a sum with the end stays an integer');
    assert.equal(
      await plugin.oauth?.exchange(
        { code: 'code-1', verifier: 'v', redirectUri: 'r', client: CLICKUP_CLIENT },
        clickup.http,
        0,
      ),
      undefined,
      'a code is spent once',
    );
    assert.deepEqual(await plugin.oauth?.identify(tokens as NonNullable<typeof tokens>, clickup.http), {
      label: 'ClickUp · Acme',
    });
  });

  it('takes a personal token that ClickUp knows, and refuses one it does not, or that is no token', async () => {
    const clickup = fakeClickup();
    const context = { http: clickup.http, now: Date.now };

    assert.deepEqual(await plugin.connect?.({ token: ` ${PERSONAL} ` }, context), {
      label: 'ClickUp · Acme',
      token: PERSONAL,
    });
    await assert.rejects(
      plugin.connect?.({ token: 'pk_999_NOT_A_TOKEN_OF_CLICKUP' }, context) as Promise<unknown>,
      TrackerKeyRefused,
    );
    for (const wrong of ['', 'lin_api_abcdefgh', 'pk_ has spaces', 42]) {
      await assert.rejects(plugin.connect?.({ token: wrong }, context) as Promise<unknown>, TrackerInputRefused);
    }
  });

  it('lists the lists of each space, those of its folders too, and finds one by its name', async () => {
    const clickup = fakeClickup();
    const all = await plugin.places(accessTo(clickup), {});
    assert.deepEqual(all, {
      places: [
        { id: '125', name: 'Product › Inbox' },
        { id: '124', name: 'Product › Web › Bugs' },
        { id: '126', name: 'Marketing › Site' },
      ],
    });
    const found = await plugin.places(accessTo(clickup), { search: 'bug' });
    assert.deepEqual(found.places, [{ id: '124', name: 'Product › Web › Bugs' }]);
  });

  it('pages the spaces, five at a time', async () => {
    const clickup = fakeClickup();
    clickup.state.spaces = Array.from({ length: 7 }, (_, index) => ({
      id: String(800 + index),
      name: `S${index}`,
      team: '9001',
    }));
    clickup.state.lists = clickup.state.spaces.map((space, index) => ({
      id: String(200 + index),
      name: 'Inbox',
      space: space.id,
      folder: undefined,
    }));
    const first = await plugin.places(accessTo(clickup), {});
    assert.equal(first.places.length, 5);
    assert.equal(first.next, '5');
    const second = await plugin.places(accessTo(clickup), { after: '5' });
    assert.deepEqual(
      second.places.map((each) => each.name),
      ['S5 › Inbox', 'S6 › Inbox'],
    );
    assert.equal(second.next, undefined);
  });

  it('reads a place as a list, and names it as ClickUp does now', async () => {
    const clickup = fakeClickup();
    assert.equal(plugin.readPlace('124'), '124');
    for (const wrong of ['', 'abc', '12 3', 124, undefined, '../124']) assert.equal(plugin.readPlace(wrong), undefined);
    assert.deepEqual(await plugin.placeName(accessTo(clickup), '124'), { name: 'Product › Web › Bugs' });
    assert.deepEqual(await plugin.placeName(accessTo(clickup), '125'), { name: 'Product › Inbox' });
    clickup.state.hidden.add('124');
    assert.equal(await plugin.placeName(accessTo(clickup), '124'), undefined, 'a list the token does not reach');
  });
});

describe('a note in ClickUp (FRU-625)', () => {
  it('becomes a task of the list, with its tags made in the space first, and the note in its description', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    const created = await store.create(note(), { teamId: '124' }, POLICY);

    assert.deepEqual(created, { id: '86abc1', identifier: '#86abc1', url: 'https://app.clickup.com/t/86abc1' });
    const [task] = clickup.state.tasks;
    assert.deepEqual(task?.tags, ['fruitback', pageTag(PAGE, 'site_1')], 'ClickUp keeps a tag its space has');
    const parsed = parseNoteFromDescription(task?.markdown);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.note, note());

    // A second note: the tags exist, and ClickUp's « already exists » stops nothing.
    await store.create(note(), { teamId: '124' }, POLICY);
    assert.equal(clickup.state.tasks.length, 2);
  });

  it('writes no task whose tags ClickUp would not keep: no read could find it', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    clickup.state.refusedTags.add(pageTag(PAGE, 'site_1'));

    await assert.rejects(store.create(note(), { teamId: '124' }, POLICY), StoreError);
    assert.equal(clickup.state.tasks.length, 0);

    // A list whose answer says no space: its tags could not be made, so no task either.
    clickup.state.refusedTags.clear();
    clickup.state.spaceless.add('124');
    await assert.rejects(store.create(note(), { teamId: '124' }, POLICY), StoreError);
    assert.equal(clickup.state.tasks.length, 0);
  });

  it('tells a tag that exists by the status of the answer, not by its words', async () => {
    const clickup = fakeClickup();
    clickup.state.next = { status: 400 };
    const answered = await plugin
      .store(accessTo(clickup), { connector: 'con_1' })
      .findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, POLICY)
      .catch((error: unknown) => error);
    assert.ok(answered instanceof ClickupAnswered);
    assert.equal(answered.status, 400);
  });

  it('reads a task whose dates are not dates, with no date', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    await store.create(note(), { teamId: '124' }, POLICY);
    const [task] = clickup.state.tasks;
    assert.ok(task !== undefined);
    task.updated = 'not a date';
    task.comments.push({ id: '1', comment_text: 'Seen.', date: 'soon', user: { username: 'Mia' } });

    const read = await store.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, POLICY);
    assert.equal(read.length, 1);
    assert.equal(read[0]?.updatedAt, '');
    assert.equal(read[0]?.comments?.[0]?.createdAt, '');
  });

  it('sends its files, and keeps the note when ClickUp refuses them', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    const png = { id: 'f1', name: 'capture.png', type: 'image/png', content: new Uint8Array([0x89, 0x50]) };

    assert.deepEqual((await store.create(note(), { teamId: '124' }, POLICY, [png])).files, {
      sent: ['f1'],
      lost: [],
      waiting: [],
    });
    assert.deepEqual(clickup.state.tasks[0]?.attachments, [{ title: 'capture.png', mimetype: 'image/png', size: 2 }]);
    clickup.state.attachmentsOff = true;
    assert.deepEqual((await store.create(note(), { teamId: '124' }, POLICY, [png])).files, {
      sent: [],
      lost: ['f1'],
      waiting: [],
    });
  });

  it('reads the tasks of a page by its tag, closed ones too, with the stage of their status and their replies', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    await store.create(note(), { teamId: '124' }, POLICY);
    await store.create(note(), { teamId: '124' }, POLICY);
    await store.create({ ...note(), page: { ...note().page, url: `${SITE}/other` } }, { teamId: '124' }, POLICY);
    const [first, second] = clickup.state.tasks;
    assert.ok(first !== undefined && second !== undefined);
    first.status = { status: 'in progress', type: 'custom' };
    second.status = { status: 'complete', type: 'closed' };
    first.comments.push(
      { id: '1', comment_text: 'Seen.', date: '1762596000000', user: { username: 'Mia' } },
      { id: '2', comment_text: 'Fixed on staging.', date: '1762599600000', user: { username: 'Bo' } },
    );

    const read = await store.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, POLICY);
    assert.deepEqual(
      read.map(({ identifier, stage, stateName, status }) => ({ identifier, stage, stateName, status })),
      [
        { identifier: '#86abc2', stage: 'done', stateName: 'complete', status: 'con_1:complete' },
        { identifier: '#86abc1', stage: 'progress', stateName: 'in progress', status: 'con_1:in progress' },
      ],
    );
    assert.deepEqual(
      read[1]?.comments?.map(({ body, author }) => ({ body, author })),
      [
        { body: 'Seen.', author: 'Mia' },
        { body: 'Fixed on staging.', author: 'Bo' },
      ],
      'oldest first',
    );
    assert.deepEqual(clickup.state.reads.at(-1), [pageTag(PAGE, 'site_1')]);

    // The stage a site gives a status wins (FRU-368).
    const staged = plugin.store(accessTo(clickup), { connector: 'con_1', stages: { 'in progress': 'todo' } });
    const again = await staged.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, POLICY);
    assert.equal(again[1]?.stage, 'todo');
  });

  it('keeps a task of the page that names another client off the read, and reads every page of tasks', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    // Two sites send to one list: the tag of a page names its client, so a read asks for its own only.
    for (let index = 0; index < 150; index += 1) await store.create(note('site_2'), { teamId: '124' }, POLICY);
    assert.deepEqual(await store.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, POLICY), []);
    assert.equal(clickup.state.reads.length, 1, 'no page of the other site is read');
    assert.notEqual(pageTag(PAGE, 'site_1'), pageTag(PAGE, 'site_2'));

    for (let index = 0; index < 120; index += 1) await store.create(note(), { teamId: '124' }, POLICY);
    const quiet = { ...POLICY, showComments: false };
    const read = await store.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, quiet);
    assert.equal(read.length, 120);
    // A ClickUp that leaves `last_page` out: a full page leads to the next one.
    clickup.state.noLastPage = true;
    assert.equal((await store.findForPage({ url: PAGE, clientId: 'site_1' }, { teamId: '124' }, quiet)).length, 120);
    assert.equal(read[0]?.comments, undefined, 'no reply is asked for a site that shows none');
  });

  it('maps the type of a status to a stage, and lists the statuses of the list', async () => {
    assert.equal(clickupStage('open'), 'new');
    assert.equal(clickupStage('custom'), 'progress');
    assert.equal(clickupStage('done'), 'done');
    assert.equal(clickupStage('closed'), 'done');
    const store = plugin.store(accessTo(fakeClickup()), { connector: 'con_1' });

    assert.deepEqual(await store.trackerStates?.({ teamId: '124' }), [
      { id: 'to do', name: 'to do', stage: 'new', color: '#d3d3d3' },
      { id: 'in progress', name: 'in progress', stage: 'progress', color: '#4194f6' },
      { id: 'complete', name: 'complete', stage: 'done', color: '#6bc950' },
    ]);
  });

  it('says a token that ClickUp refuses, a list it hides, and a ClickUp that is down, apart', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    clickup.state.next = { status: 401 };
    await assert.rejects(store.create(note(), { teamId: '124' }, POLICY), TrackerKeyRefused);
    clickup.state.hidden.add('124');
    await assert.rejects(store.create(note(), { teamId: '124' }, POLICY), TrackerKeyForbidden);
    clickup.state.hidden.clear();
    clickup.state.next = { status: 429 };
    await assert.rejects(
      store.create(note(), { teamId: '124' }, POLICY),
      (error: unknown) =>
        error instanceof StoreError && !(error instanceof TrackerKeyRefused) && !(error instanceof TrackerKeyForbidden),
    );
    await assert.rejects(store.create(note(), { teamId: '../124' }, POLICY), StoreError);
  });
});

describe('the assignee of a ClickUp list (FRU-748)', () => {
  const placed = (assignee: string, refusals: [string, string, string][]): ClientPolicy => ({
    ...POLICY,
    places: { '124': { assignee } },
    settingRefused: async (place, setting, cause) => {
      refusals.push([place, setting, cause]);
    },
  });

  it('lists the members of the Workspace of the list, and no member of another Workspace', async () => {
    const clickup = fakeClickup();
    // A Workspace the token reaches, listed first, that does not hold the list.
    clickup.state.teams.unshift({
      id: '9002',
      name: 'Other',
      color: '#000000',
      avatar: null,
      members: [{ user: { id: 900, username: 'Outsider', email: 'out@other.test', color: '#000000' } }],
    });

    assert.deepEqual(await plugin.people?.(accessTo(clickup), '124'), [
      { id: '183', name: 'Ana Lopez' },
      { id: '184', name: '184' },
    ]);
  });

  it('creates the task assigned to the person of the place', async () => {
    const clickup = fakeClickup();
    const refusals: [string, string, string][] = [];
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    await store.create(note(), { teamId: '124' }, placed('183', refusals));

    assert.deepEqual(clickup.state.sentAssignees, [[183]]);
    assert.equal(clickup.state.tasks.length, 1);
    assert.deepEqual(refusals, []);
  });

  it('creates the task unassigned when ClickUp refuses the person or leaves them out, and says why', async () => {
    const clickup = fakeClickup();
    clickup.state.dropped.add(185);
    const refusals: [string, string, string][] = [];
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });

    await store.create(note(), { teamId: '124' }, placed('999', refusals));
    await store.create(note(), { teamId: '124' }, placed('185', refusals));
    await store.create(note(), { teamId: '124' }, placed('ana', refusals));
    await store.create(note(), { teamId: '124' }, placed('9007199254740993', refusals));

    assert.equal(clickup.state.tasks.length, 4, 'no note is lost for a setting');
    // 999: refused, then the same task without it. 185: taken and left out. « ana »: never sent.
    assert.deepEqual(clickup.state.sentAssignees, [[999], undefined, [185], undefined, undefined]);
    assert.deepEqual(refusals, [
      ['124', 'assignee', 'ClickUp responded 400: Assignee not found'],
      ['124', 'assignee', 'ClickUp did not assign the user 185'],
      ['124', 'assignee', 'ana is not the id of a ClickUp user'],
      ['124', 'assignee', '9007199254740993 is not the id of a ClickUp user'],
    ]);
  });
});

describe('a workspace connects ClickUp (FRU-625)', () => {
  const worldWith = worlds();

  async function envWith(overrides: Partial<WorkerEnv> = {}) {
    const clickup = fakeClickup();
    const world = await worldWith({
      env: {
        FRUITBACK_STORE: 'postgres',
        FRUITBACK_SECRETS_KEY: SECRETS_KEY,
        FRUITBACK_CLICKUP_OAUTH: `${CLICKUP_CLIENT.clientId}:${CLICKUP_CLIENT.clientSecret}`,
        ...overrides,
      } as Partial<WorkerEnv>,
    });
    const env: World = {
      ...world,
      context: { ...world.context, store: createPostgresNoteStore(world.database), trackerHttp: clickup.http },
    };

    return { env, clickup };
  }

  async function acme(env: World) {
    const { id, token } = await signInTo(env, 'owner@acme.dev');
    const workspace = await env.accounts.createWorkspace('Acme', id);
    const site = await env.accounts.addSite(workspace.id, { origin: SITE, visibility: 'everyone' });

    return { token, workspace, site, base: `/console/workspaces/${workspace.id}` };
  }

  it('by consent at ClickUp, then a site writes its notes there and reads their pins', async () => {
    const { env, clickup } = await envWith();
    const { token, workspace, site, base } = await acme(env);

    const listed = await callOn(env, 'GET', `${base}/connectors`, { token });
    const offers = ((await listed.json()) as { trackers: { kind: string }[] }).trackers;
    assert.deepEqual(
      offers.find((each) => each.kind === 'clickup'),
      { kind: 'clickup', oauth: true, token: true },
    );
    const asked = await callOn(env, 'POST', `${base}/connectors/clickup/oauth`, { token });
    const { url } = (await asked.json()) as { url: string };
    const started = await callOn(env, 'GET', new URL(url).pathname + new URL(url).search);
    const at = new URL(started.headers.get('Location') as string);
    assert.equal(`${at.origin}${at.pathname}`, 'https://app.clickup.com/api');
    const cookie = (started.headers.get('Set-Cookie') ?? '').split(';')[0] as string;
    clickup.state.codes.add('code-1');
    const back = await callOn(env, 'GET', `/auth/clickup/callback?code=code-1&state=${at.searchParams.get('state')}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(back.headers.get('Location'), `${CONSOLE}/w/${workspace.id}/connectors?clickup=connected`);
    const [connector] = await env.accounts.connectors(workspace.id);
    assert.equal(connector?.label, 'ClickUp · Acme');

    const set = await callOn(env, 'POST', `${base}/sites/${site.id}/destination`, {
      token,
      body: { connector: connector?.id, teamId: '124' },
    });
    assert.equal(set.status, 200, await set.clone().text());
    assert.equal((await env.accounts.sites(workspace.id))[0]?.destinations[0]?.label, 'ClickUp · Product › Web › Bugs');

    const written = await callOn(env, 'POST', '/feedback', { origin: SITE, body: note(site.id) });
    assert.equal(written.status, 201, await written.clone().text());
    const read = await callOn(env, 'GET', `/feedback?url=${encodeURIComponent(PAGE)}&client=${site.id}`, {
      origin: SITE,
    });
    const pins = (await read.json()) as { issues: { identifier: string; stage: string }[] };
    assert.deepEqual(
      pins.issues.map(({ identifier, stage }) => ({ identifier, stage })),
      [{ identifier: '#86abc1', stage: 'new' }],
    );

    // Somebody removes the app in ClickUp: the next note says it on the connector.
    clickup.state.valid.clear();
    const refused = await callOn(env, 'POST', '/feedback', { origin: SITE, body: note(site.id) });
    assert.equal(refused.status, 502);
    assert.equal((await env.accounts.connectors(workspace.id))[0]?.attention?.reason, 'key-refused');
  });

  it('by a personal token, on a server with no ClickUp app, kept sealed and never answered', async () => {
    const { env } = await envWith({ FRUITBACK_CLICKUP_OAUTH: undefined } as Partial<WorkerEnv>);
    const { token, workspace, base } = await acme(env);

    const listed = await callOn(env, 'GET', `${base}/connectors`, { token });
    const offers = ((await listed.json()) as { trackers: { kind: string }[] }).trackers;
    assert.deepEqual(
      offers.find((each) => each.kind === 'clickup'),
      { kind: 'clickup', oauth: false, token: true },
    );
    const refused = await callOn(env, 'POST', `${base}/connectors`, {
      token,
      body: { kind: 'clickup', token: 'pk_1_wrong_token' },
    });
    assert.deepEqual(await refused.json(), { error: 'key-refused' });
    const made = await callOn(env, 'POST', `${base}/connectors`, { token, body: { kind: 'clickup', token: PERSONAL } });
    assert.equal(made.status, 201, await made.clone().text());
    assert.equal((await made.text()).includes(PERSONAL), false);
    const [connector] = await env.accounts.connectors(workspace.id);
    const kept = await env.accounts.sealedKey(connector?.id as string);
    assert.deepEqual(readTrackerCredential(open(kept?.sealed as string, SECRETS_KEY) as string), {
      via: 'token',
      token: PERSONAL,
      extra: {},
    });
  });

  it('keeps a status of arrival of a list it reads now, creates the task in it, and says one that left (FRU-746)', async () => {
    const { env, clickup } = await envWith({ FRUITBACK_CLICKUP_OAUTH: undefined } as Partial<WorkerEnv>);
    const { token, workspace, site, base } = await acme(env);
    assert.equal(
      (await callOn(env, 'POST', `${base}/connectors`, { token, body: { kind: 'clickup', token: PERSONAL } })).status,
      201,
    );
    const [connector] = await env.accounts.connectors(workspace.id);
    const id = connector?.id as string;
    const set = await callOn(env, 'POST', `${base}/sites/${site.id}/destination`, {
      token,
      body: { connector: id, teamId: '124' },
    });
    assert.equal(set.status, 200, await set.clone().text());
    const settings = await callOn(env, 'GET', `${base}/connectors/${id}/settings`, { token });
    assert.deepEqual(((await settings.json()) as { capabilities: string[] }).capabilities, [
      'state',
      'assignee',
      'template',
      'details',
      'labels',
      'priority',
      // FRU-750: ClickUp takes the files of a note, so the capture by default.
      'capture',
    ]);

    // The statuses of the list the site sends to, each with its stage, and none of a list nobody sends to.
    const states = await callOn(env, 'GET', `${base}/connectors/${id}/states?place=124`, { token });
    assert.equal(states.status, 200, await states.clone().text());
    assert.deepEqual(
      ((await states.json()) as { states: { id: string; teamId: string; stage: string }[] }).states.map(
        ({ id: state, teamId, stage }) => ({ state, teamId, stage }),
      ),
      [
        { state: 'to do', teamId: '124', stage: 'new' },
        { state: 'in progress', teamId: '124', stage: 'progress' },
        { state: 'complete', teamId: '124', stage: 'done' },
      ],
    );
    const elsewhere = await callOn(env, 'GET', `${base}/connectors/${id}/states?place=125`, { token });
    assert.deepEqual(((await elsewhere.json()) as { states: unknown[] }).states, []);

    // A status the list does not have is refused, and nothing is kept.
    const save = (state: string) =>
      callOn(env, 'POST', `${base}/connectors/${id}/settings`, {
        token,
        body: { place: '124', places: { '124': { state } } },
      });
    const unknown = await save('in review');
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), { error: 'unknown-state', state: 'in review' });
    assert.equal((await env.accounts.sealedKey(id))?.settings.places, undefined);
    assert.equal((await save('in progress')).status, 200);

    const written = await callOn(env, 'POST', '/feedback', { origin: SITE, body: note(site.id) });
    assert.equal(written.status, 201, await written.clone().text());
    assert.deepEqual(clickup.state.tasks[0]?.status, { status: 'in progress', type: 'custom' });

    // The status leaves the list in ClickUp: the next note arrives in the first one, and the place says so.
    clickup.state.statuses = clickup.state.statuses.filter((each) => each.status !== 'in progress');
    const again = await callOn(env, 'POST', '/feedback', { origin: SITE, body: note(site.id) });
    assert.equal(again.status, 201, 'the note is not lost for a setting');
    assert.deepEqual(clickup.state.tasks[1]?.status, { status: 'to do', type: 'open' });
    const refused = (await env.accounts.sealedKey(id))?.settings.refused?.['124'];
    assert.deepEqual(
      { ...refused, since: undefined },
      { setting: 'state', cause: 'This status is no longer in the list', since: undefined, count: 1 },
    );
  });

  it('reads the place of a key that names a project too, by the destination that holds it (review of #1031)', async () => {
    const { env } = await envWith({ FRUITBACK_CLICKUP_OAUTH: undefined } as Partial<WorkerEnv>);
    const { token, workspace, site, base } = await acme(env);
    assert.equal(
      (await callOn(env, 'POST', `${base}/connectors`, { token, body: { kind: 'clickup', token: PERSONAL } })).status,
      201,
    );
    const [connector] = await env.accounts.connectors(workspace.id);
    const id = connector?.id as string;
    // A destination with a project beside its list: its key in `places` is `<list>/<project>`.
    assert.equal(
      await env.accounts.setDestinations(workspace.id, site.id, [{ connector: id, teamId: '124', projectId: 'p9' }]),
      true,
    );

    const states = await callOn(env, 'GET', `${base}/connectors/${id}/states?place=124%2Fp9`, { token });
    assert.equal(states.status, 200, await states.clone().text());
    assert.deepEqual(
      ((await states.json()) as { states: { id: string; teamId: string }[] }).states.map((each) => each.teamId),
      ['124', '124', '124'],
    );
    const saved = await callOn(env, 'POST', `${base}/connectors/${id}/settings`, {
      token,
      body: { place: '124/p9', places: { '124/p9': { state: 'in progress' } } },
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    // Two keys of one list: the list is read once for the save (review of #1031, #9140cc).
    assert.equal(
      await env.accounts.setDestinations(workspace.id, site.id, [
        { connector: id, teamId: '124', projectId: 'p9' },
        { connector: id, teamId: '124', projectId: 'p8' },
      ]),
      true,
    );
    const reads: string[] = [];
    const counted = env.context.trackerHttp as NonNullable<typeof env.context.trackerHttp>;
    env.context.trackerHttp = async (input, init) => {
      if ((init?.method ?? 'GET') === 'GET' && new URL(String(input)).pathname === '/api/v2/list/124') {
        reads.push(String(input));
      }

      return counted(input, init);
    };
    const both = await callOn(env, 'POST', `${base}/connectors/${id}/settings`, {
      token,
      body: { places: { '124/p9': { state: 'complete' }, '124/p8': { state: 'to do' } } },
    });
    assert.equal(both.status, 200, await both.clone().text());
    assert.equal(reads.length, 1);
    env.context.trackerHttp = counted;
    // A key no site sends to has no state to check.
    const nowhere = await callOn(env, 'POST', `${base}/connectors/${id}/settings`, {
      token,
      body: { places: { '125': { state: 'in progress' } } },
    });
    assert.equal(nowhere.status, 400);
    assert.deepEqual(await nowhere.json(), { error: 'unknown-state', state: 'in progress' });
  });
});

describe('the status a task arrives in, set on its list (FRU-746)', () => {
  /** The policy of a list whose status of arrival is `state`, and the refusals the store said. */
  function policyWith(state: string) {
    const refused: { place: string; setting: string; cause: string }[] = [];
    const policy: ClientPolicy = {
      ...POLICY,
      places: { '124': { state } },
      settingRefused: async (place, setting, cause) => {
        refused.push({ place, setting, cause });
      },
    };

    return { policy, refused };
  }

  it('creates the task in the status chosen for its list, by the name the list gives it', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    const { policy, refused } = policyWith('in progress');
    await store.create(note(), { teamId: '124' }, policy);

    assert.deepEqual(clickup.state.tasks[0]?.status, { status: 'in progress', type: 'custom' });
    assert.deepEqual(refused, []);
  });

  it('creates the task in the first status when the status left the list, and says so', async () => {
    const clickup = fakeClickup();
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    const { policy, refused } = policyWith('in review');
    const created = await store.create(note(), { teamId: '124' }, policy);

    assert.equal(created.identifier, '#86abc1', 'the note is not lost for a setting');
    assert.deepEqual(clickup.state.tasks[0]?.status, { status: 'to do', type: 'open' });
    assert.deepEqual(refused, [{ place: '124', setting: 'state', cause: 'This status is no longer in the list' }]);
  });

  it('creates the task again without the status when ClickUp refuses it, with the words of ClickUp', async () => {
    const clickup = fakeClickup();
    clickup.state.refusedStatuses.add('in progress');
    const store = plugin.store(accessTo(clickup), { connector: 'con_1' });
    const { policy, refused } = policyWith('in progress');
    await store.create(note(), { teamId: '124' }, policy);

    assert.equal(clickup.state.tasks.length, 1, 'one task: the refused create made none');
    assert.deepEqual(clickup.state.tasks[0]?.status, { status: 'to do', type: 'open' });
    assert.deepEqual(refused, [{ place: '124', setting: 'state', cause: 'ClickUp responded 400: Status not found' }]);
  });

  it('blames no status for a ClickUp that is down: the note fails as before', async () => {
    const clickup = fakeClickup();
    const { policy, refused } = policyWith('in progress');
    // Every create answers 500: the list, not the status.
    const down: typeof clickup.http = async (input, init) =>
      init?.method === 'POST' && String(input).endsWith('/task')
        ? Response.json({ err: 'Internal error' }, { status: 500 })
        : clickup.http(input, init);
    const reached = { ...accessTo(clickup), http: down };

    await assert.rejects(
      plugin.store(reached, { connector: 'con_1' }).create(note(), { teamId: '124' }, policy),
      ClickupAnswered,
    );
    assert.deepEqual(refused, []);
    assert.equal(clickup.state.tasks.length, 0);
  });
});

describe('the tags and the priority of a ClickUp list (FRU-749)', () => {
  function policyWith(settings: { labels?: string[]; priority?: string }) {
    const refused: { place: string; setting: string; cause: string }[] = [];
    const policy: ClientPolicy = {
      ...POLICY,
      places: { '124': settings },
      settingRefused: async (place, setting, cause) => {
        refused.push({ place, setting, cause });
      },
    };

    return { policy, refused };
  }

  it('offers the tags of the space of the list, less the tags of the read, and the four priorities', async () => {
    const clickup = fakeClickup();
    clickup.state.tags.set('790', new Set(['bug', 'fruitback', 'web']));
    assert.deepEqual(await plugin.options?.(accessTo(clickup), '124'), {
      labels: [
        { id: 'bug', name: 'bug' },
        { id: 'web', name: 'web' },
      ],
      priorities: [
        { id: '1', name: 'Urgent' },
        { id: '2', name: 'High' },
        { id: '3', name: 'Normal' },
        { id: '4', name: 'Low' },
      ],
    });
  });

  it('creates the task with the tags of the place beside the tags of the read, and its priority', async () => {
    const clickup = fakeClickup();
    clickup.state.tags.set('790', new Set(['bug']));
    const { policy, refused } = policyWith({ labels: ['bug'], priority: '2' });
    await plugin.store(accessTo(clickup), { connector: 'con_1' }).create(note(), { teamId: '124' }, policy);

    const [task] = clickup.state.tasks;
    assert.deepEqual(task?.tags, ['fruitback', pageTag(PAGE, 'site_1'), 'bug']);
    assert.equal(task?.priority, 2);
    assert.deepEqual(refused, []);
  });

  it('leaves out a tag that left the space, keeps the rest, and says which', async () => {
    const clickup = fakeClickup();
    clickup.state.tags.set('790', new Set(['bug']));
    const { policy, refused } = policyWith({ labels: ['bug', 'old'], priority: '1' });
    await plugin.store(accessTo(clickup), { connector: 'con_1' }).create(note(), { teamId: '124' }, policy);

    assert.deepEqual(clickup.state.tasks[0]?.tags, ['fruitback', pageTag(PAGE, 'site_1'), 'bug']);
    assert.equal(clickup.state.tasks[0]?.priority, 1);
    assert.deepEqual(refused, [{ place: '124', setting: 'labels', cause: 'No longer in the space: old' }]);
  });
});
