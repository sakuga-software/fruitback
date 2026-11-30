import { afterEach, describe, it, vi } from 'vitest';
import { mockMethod } from './mock.fixture.ts';
import assert from 'node:assert/strict';
import { NOTE_STAGES } from '@fruitback/shared';
import { noteFixture } from '@fruitback/shared/note.fixture';
import { type AccountStore, DEFAULT_CONNECTOR_SETTINGS } from './accounts.ts';
import { pendingDeliveryOf } from './account-rows.ts';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import { createConnectorStores, createRoutedStore } from './connectors.ts';
import { GITHUB_STAGES } from './github.ts';
import { type CallOptions, type World, callOn, memberOf, signInTo, worlds } from './console-world.fixture.ts';
import { createMemoryKv } from './kv.ts';
import { seal } from './secrets.ts';
import { createMemoryStore } from './linear-memory.ts';
import { createPairing, redeemPairing } from './session.ts';
import { createMemoryAttachmentStore } from './attachments-memory.fixture.ts';
import { type NoteStore, StoreError, takesEdits, takesReplies, takesWithdrawals } from './store.ts';

const SECRETS_KEY = 'another-secret-that-opens-the-connectors';
const opened = worlds();

afterEach(() => {
  vi.restoreAllMocks();
});

function envWith(): Promise<World> {
  return opened({ env: { FRUITBACK_SECRETS_KEY: SECRETS_KEY } });
}

/** Every `contains` of a filter, whatever its shape: a read names the page, and can name more. */
function wanted(filter: unknown): string[] {
  if (typeof filter !== 'object' || filter === null) return [];

  return Object.entries(filter).flatMap(([key, value]) =>
    key === 'contains' && typeof value === 'string' ? [value] : wanted(value),
  );
}

/**
 * Linear with several organisations: a key reaches the issues of its own organisation and no other.
 *
 * Every organisation has a team with the **same** id. A worker that sent a note with the key of
 * another workspace would then find a team to write to, and the test would see the note there.
 */
function linearOf(organisations: Record<string, string>) {
  type Kept = {
    teamId: string;
    description: string;
    title?: string;
    stateId?: string;
    assigneeId?: string;
    labelIds?: string[];
    priority?: number;
    projectMilestoneId?: string;
  };
  const issues = new Map<string, Kept[]>(Object.values(organisations).map((name) => [name, []]));
  mockMethod(globalThis, 'fetch', async (_url: unknown, init: { body: string; headers: Record<string, string> }) => {
    const organisation = organisations[init.headers.Authorization ?? ''];
    if (organisation === undefined) return Response.json({ errors: [{ message: 'no' }] }, { status: 401 });
    const kept = issues.get(organisation) as Kept[];
    const { query, variables } = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    const operation = /Fruitback\w+/.exec(query)?.[0];

    // The list of the teams, who the key is, and the places of a site by their ids (FRU-501): one answer.
    if (operation === 'FruitbackTeams' || operation === 'FruitbackViewer' || operation === 'FruitbackPlaces') {
      return Response.json({
        data: {
          viewer: { name: organisation },
          teams: { nodes: [{ id: 'team_design', name: 'Design', key: 'DES', projects: { nodes: [] } }] },
        },
      });
    }
    if (operation === 'FruitbackStates') {
      const teams = variables.teams as string[];
      // Linear answers the states of every team the filter names, and of no other.
      const nodes = [
        // Linear's own colours (FRU-368): an upper case one, and one that is no `#rrggbb`.
        {
          id: 'state_todo',
          name: 'Todo',
          type: 'unstarted',
          color: '#5E6AD2',
          position: 1,
          team: { id: 'team_design', name: 'Design' },
        },
        {
          id: 'state_triage',
          name: 'Triage',
          type: 'triage',
          color: 'orange',
          position: 0,
          team: { id: 'team_design', name: 'Design' },
        },
        { id: 'state_other', name: 'Todo', type: 'unstarted', position: 0, team: { id: 'team_other', name: 'Other' } },
      ].filter((state) => teams.includes(state.team.id));

      return Response.json({ data: { workflowStates: { nodes } } });
    }
    // FRU-747: the members of a team, an inactive one among them, as Linear lists them.
    if (operation === 'FruitbackMembers') {
      if (variables.team !== 'team_design') {
        return Response.json({
          errors: [{ message: 'Entity not found: Team', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      const nodes = [
        { id: 'user_ana', name: 'Ana Lopez', displayName: 'ana', active: true },
        { id: 'user_bo', name: 'Bo', displayName: 'Bo', active: true },
        { id: 'user_gone', name: 'Cy', displayName: 'cy', active: false },
      ];

      return Response.json({ data: { team: { members: { nodes, pageInfo: { hasNextPage: false } } } } });
    }
    if (operation === 'FruitbackLabels') return Response.json({ data: { team: { labels: { nodes: [] } } } });
    // FRU-749: the labels a place offers (its team's and the workspace's), with a group and a label of
    // the read that are never offered, and the milestones of a project.
    if (operation === 'FruitbackPlaceLabels') {
      return Response.json({
        data: {
          issueLabels: {
            nodes: [
              { id: 'label_bug', name: 'Bug', isGroup: false },
              { id: 'label_area', name: 'Area', isGroup: true },
              { id: 'label_web', name: 'Web', isGroup: false },
              { id: 'label_fruitback', name: 'fruitback', isGroup: false },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }
    if (operation === 'FruitbackPlaceMilestones') {
      const nodes = variables.project === 'project_web' ? [{ id: 'milestone_beta', name: 'Beta' }] : [];

      return Response.json({ data: { project: { projectMilestones: { nodes } } } });
    }
    if (operation === 'FruitbackCreateLabel') {
      const { name } = variables.input as { name: string };

      return Response.json({ data: { issueLabelCreate: { issueLabel: { id: `label_${name}`, name } } } });
    }
    if (operation === 'FruitbackCreateIssue') {
      const input = variables.input as Kept & { projectId?: string };
      // A project Linear no longer has is refused as Linear refuses it, whatever the state (FRU-640).
      if (input.projectId === 'project_gone') {
        return Response.json({
          errors: [{ message: 'Entity not found: Project', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      // FRU-745: a state the team does not have is refused as Linear refuses it, an INPUT_ERROR.
      if (input.stateId !== undefined && !['state_todo', 'state_triage'].includes(input.stateId)) {
        return Response.json({
          errors: [{ message: 'Entity not found: WorkflowState', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      // FRU-747: a user who is not a member of the team any more is refused the same way.
      if (input.assigneeId !== undefined && !['user_ana', 'user_bo'].includes(input.assigneeId)) {
        return Response.json({
          errors: [{ message: 'Entity not found: User', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      // FRU-749: a milestone or a label the team no longer has is refused as Linear refuses it.
      if (input.projectMilestoneId !== undefined && input.projectMilestoneId !== 'milestone_beta') {
        return Response.json({
          errors: [{ message: 'Entity not found: ProjectMilestone', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      if ((input.labelIds ?? []).some((id) => id === 'label_gone')) {
        return Response.json({
          errors: [{ message: 'Entity not found: IssueLabel', extensions: { code: 'INPUT_ERROR' } }],
        });
      }
      kept.push({
        teamId: input.teamId,
        description: input.description,
        title: input.title,
        ...(input.stateId === undefined ? {} : { stateId: input.stateId }),
        ...(input.assigneeId === undefined ? {} : { assigneeId: input.assigneeId }),
        ...(input.labelIds === undefined ? {} : { labelIds: input.labelIds }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.projectMilestoneId === undefined ? {} : { projectMilestoneId: input.projectMilestoneId }),
      });
      const identifier = `${organisation.toUpperCase()}-${kept.length}`;

      return Response.json({
        data: {
          issueCreate: {
            success: true,
            issue: { id: identifier, identifier, url: `https://linear.app/${organisation}/issue/${identifier}` },
          },
        },
      });
    }
    if (operation === 'FruitbackIssues') {
      const filter = variables.filter as { team: { id: { eq: string } } };
      const nodes = kept
        .map((issue, index) => ({ issue, identifier: `${organisation.toUpperCase()}-${index + 1}` }))
        .filter(({ issue }) => issue.teamId === filter.team.id.eq)
        .filter(({ issue }) => wanted(variables.filter).every((text) => issue.description.includes(text)))
        .map(({ issue, identifier }) => ({
          id: identifier,
          identifier,
          url: `https://linear.app/${organisation}/issue/${identifier}`,
          title: 'A note',
          updatedAt: '2026-10-09T10:00:00.000Z',
          description: issue.description,
          state: { id: 'state_todo', name: 'Todo', type: 'unstarted' },
          comments: {
            nodes: [{ id: `${identifier}-reply`, body: 'Seen.', createdAt: '2026-10-09T11:00:00.000Z', user: null }],
          },
        }));

      return Response.json({ data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    }

    return Response.json({ errors: [{ message: `unexpected operation: ${operation}` }] });
  });

  return issues;
}

/** A request with a cache of its own: no read is answered by the cache of the request before. */
function call(env: World, method: string, path: string, options: CallOptions = {}): Promise<Response> {
  return callOn(env, method, path, options, { kv: createMemoryKv() });
}

/** A workspace with its owner and one site, connected to Linear with its own key, through the console. */
async function tenant(env: World, name: string, origin: string, apiKey: string) {
  const accounts = env.accounts;
  const { id, token } = await signInTo(env, `owner@${name.toLowerCase()}.dev`);
  const account = { id };
  const workspace = await accounts.createWorkspace(name, account.id);
  const site = await accounts.addSite(workspace.id, { origin, visibility: 'everyone' });
  const base = `/console/workspaces/${workspace.id}`;

  const added = await call(env, 'POST', `${base}/connectors`, { token, body: { kind: 'linear', apiKey } });
  assert.equal(added.status, 201, await added.clone().text());
  const connector = ((await added.json()) as { id: string }).id;
  const set = await call(env, 'POST', `${base}/sites/${site.id}/destination`, {
    token,
    body: { connector, teamId: 'team_design' },
  });
  assert.equal(set.status, 200, await set.clone().text());

  const page = `${origin}/pricing`;
  const write = (text: string) => {
    const note = noteFixture();

    return call(env, 'POST', '/feedback', {
      origin,
      body: { ...note, text, page: { ...note.page, url: page }, client: { id: site.id } },
    });
  };
  const read = async () => {
    const answer = await call(env, 'GET', `/feedback?url=${encodeURIComponent(page)}&client=${site.id}`, { origin });

    return ((await answer.json()) as { issues: { identifier: string; note: { text: string } }[] }).issues.map(
      (issue) => [issue.identifier, issue.note.text],
    );
  };
  /** What the widget draws of each pin: its stage, and the replies it shows. */
  const pins = async () => {
    const answer = await call(env, 'GET', `/feedback?url=${encodeURIComponent(page)}&client=${site.id}`, { origin });

    return ((await answer.json()) as { issues: { stage: string; comments?: unknown[] }[] }).issues.map((issue) => ({
      stage: issue.stage,
      comments: issue.comments?.length,
    }));
  };

  return { accounts, workspace, account, site, connector, base, token, write, read, pins };
}

describe('two workspaces on one worker, each with its own tracker (FRU-102)', () => {
  it('writes the notes of each one in its own tracker, and reads them back from there only', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme', lin_api_the_key_of_globex: 'globex' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const globex = await tenant(env, 'Globex', 'https://staging.globex.dev', 'lin_api_the_key_of_globex');

    // One after the other, then the first again: the store of a connector is kept between requests,
    // and a request of the other workspace in between must not change which key the first one uses.
    assert.equal((await acme.write('Acme: the price is wrong.')).status, 201);
    assert.equal((await globex.write('Globex: the logo is cut.')).status, 201);
    assert.equal((await acme.write('Acme: and the button too.')).status, 201);

    const notesOf = (organisation: string) =>
      (linear.get(organisation) ?? []).map((issue) => /"text": "([^"]*)"/.exec(issue.description)?.[1]);
    assert.deepEqual(notesOf('acme'), ['Acme: the price is wrong.', 'Acme: and the button too.']);
    assert.deepEqual(notesOf('globex'), ['Globex: the logo is cut.']);

    assert.deepEqual(await acme.read(), [
      ['ACME-1', 'Acme: the price is wrong.'],
      ['ACME-2', 'Acme: and the button too.'],
    ]);
    assert.deepEqual(await globex.read(), [['GLOBEX-1', 'Globex: the logo is cut.']]);
  });

  it('keeps the notes of one workspace when the other one loses its connector', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme', lin_api_the_key_of_globex: 'globex' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const globex = await tenant(env, 'Globex', 'https://staging.globex.dev', 'lin_api_the_key_of_globex');
    assert.equal((await acme.write('Acme: before.')).status, 201);
    assert.equal((await globex.write('Globex: before.')).status, 201);

    const removed = await call(env, 'DELETE', `${acme.base}/connectors/${acme.connector}`, { token: acme.token });
    assert.equal(removed.status, 204);

    // Acme has no destination now: its next note stays in the worker. Globex is not touched.
    assert.equal((await acme.write('Acme: after.')).status, 201);
    assert.equal((await globex.write('Globex: after.')).status, 201);
    assert.equal(linear.get('acme')?.length, 1);
    assert.equal(linear.get('globex')?.length, 2);
    assert.deepEqual(
      (await globex.read()).map(([, text]) => text),
      ['Globex: before.', 'Globex: after.'],
    );
  });
});

describe('the stages a read reports, for a site that sends to the tracker of its workspace (FRU-188)', () => {
  it('are the stages of that tracker, not the ones of the store of the worker', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const plain = await acme.accounts.addSite(acme.workspace.id, {
      origin: 'https://plain.acme.dev',
      visibility: 'everyone',
    });
    // The store of the worker reports three stages, as GitHub does (`GITHUB_STAGES`).
    const own: NoteStore = {
      name: 'three-stages',
      stages: ['todo', 'done', 'closed'],
      scope: () => '',
      create: async () => ({ id: 'x', identifier: 'X-1' }),
      findForPage: async () => [],
    };
    const stagesOf = async (origin: string, site: string) => {
      const answer = await callOn(
        env,
        'GET',
        `/feedback?url=${encodeURIComponent(`${origin}/`)}&client=${site}`,
        { origin },
        { kv: createMemoryKv(), store: own },
      );
      assert.equal(answer.status, 200, await answer.clone().text());

      return ((await answer.json()) as { stages: string[] }).stages;
    };

    // Linear answers for this site: its five stages.
    assert.deepEqual(await stagesOf('https://staging.acme.dev', acme.site.id), [
      'new',
      'todo',
      'progress',
      'done',
      'closed',
    ]);
    // A site with no destination is read in the store of the worker: its three.
    assert.deepEqual(await stagesOf('https://plain.acme.dev', plain.id), ['todo', 'done', 'closed']);
  });

  // No connector of a workspace says three stages yet, so a fake one stands for GitHub (FRU-357).
  it('are the three of a connector like GitHub, on a worker whose own store says five', async () => {
    const own = { name: 'five-stages', stages: NOTE_STAGES } as unknown as NoteStore;
    const github = { name: 'github', stages: GITHUB_STAGES } as unknown as NoteStore;
    const routed = createRoutedStore(own, async () => github);

    assert.deepEqual(await routed.stagesFor?.({ connector: 'conn_github', workspace: 'ws' } as ClientConfig), [
      ...GITHUB_STAGES,
    ]);
    assert.deepEqual(await routed.stagesFor?.({} as ClientConfig), [...NOTE_STAGES]);
    assert.deepEqual(await createRoutedStore({ name: 'any' } as NoteStore, async () => github).stagesFor?.(undefined), [
      ...NOTE_STAGES,
    ]);
  });
});

describe('the store of a connector, built for the request that asks for it (FRU-102)', () => {
  const own = { name: 'own' } as unknown as NoteStore;
  const client = { teamId: 'team_design' } as ClientConfig;
  const policy = { showComments: false, identitySecret: undefined, read: 'public' } as ClientPolicy;

  /** The one method the stores read, over a row a test changes. */
  function row(initial: { key: string; workspaceId: string } | undefined) {
    const held = { now: initial };
    const accounts = {
      sealedKey: async () =>
        held.now === undefined
          ? undefined
          : {
              kind: 'linear' as const,
              sealed: seal(held.now.key, SECRETS_KEY),
              workspaceId: held.now.workspaceId,
              settings: DEFAULT_CONNECTOR_SETTINGS,
            },
    } as unknown as AccountStore;

    return { held, accounts };
  }

  /** The keys Linear was asked with, in order. */
  function askedKeys() {
    const asked: string[] = [];
    mockMethod(globalThis, 'fetch', async (_url: unknown, init: { headers: Record<string, string> }) => {
      asked.push(init.headers.Authorization ?? '');

      return Response.json({ data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } });
    });

    return asked;
  }

  it('gives an address the capture of its connector only where the files reach it (FRU-750)', async () => {
    const capture = { join: true, area: 'window' } as const;
    const accounts = {
      sealedKey: async () => ({
        kind: 'rest' as const,
        sealed: seal('https://hooks.acme.dev/fruitback', SECRETS_KEY),
        workspaceId: 'ws_a',
        settings: { ...DEFAULT_CONNECTOR_SETTINGS, capture },
      }),
    } as unknown as AccountStore;
    const storeOf = (filesReachable: boolean) =>
      createConnectorStores(accounts, SECRETS_KEY, Date.now, undefined, { filesReachable })('con_r', 'ws_a', own);

    assert.deepEqual((await storeOf(true)).capture, capture);
    // A worker that cannot sign the address of a file sends none: its store says no capture either.
    assert.equal((await storeOf(false)).capture, undefined);
  });

  it('reads the row at each request: a key that changed is used at once, and the old one never again', async () => {
    const asked = askedKeys();
    const { held, accounts } = row({ key: 'lin_api_the_first_key', workspaceId: 'ws_a' });
    const stores = createConnectorStores(accounts, SECRETS_KEY);

    await (
      await stores('con_a', 'ws_a', own)
    ).findForPage({ url: 'https://acme.dev/', clientId: undefined }, client, policy);
    held.now = { key: 'lin_api_the_second_key', workspaceId: 'ws_a' };
    await (
      await stores('con_a', 'ws_a', own)
    ).findForPage({ url: 'https://acme.dev/', clientId: undefined }, client, policy);

    assert.deepEqual(asked, ['lin_api_the_first_key', 'lin_api_the_second_key']);
  });

  it('gives no store for a connector that is gone, or that another workspace holds now', async () => {
    const asked = askedKeys();
    const { held, accounts } = row({ key: 'lin_api_the_first_key', workspaceId: 'ws_a' });
    const stores = createConnectorStores(accounts, SECRETS_KEY);
    await stores('con_a', 'ws_a', own);

    held.now = { key: 'lin_api_the_first_key', workspaceId: 'ws_other' };
    await assert.rejects(stores('con_a', 'ws_a', own), StoreError);
    held.now = undefined;
    await assert.rejects(stores('con_a', 'ws_a', own), StoreError);
    assert.deepEqual(asked, [], 'no key left the worker');
  });
});

describe('what a workspace sets on its connector (FRU-102)', () => {
  it('takes the replies away and gives a state another stage, for the connector it is set on only', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme', lin_api_the_key_of_globex: 'globex' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const globex = await tenant(env, 'Globex', 'https://staging.globex.dev', 'lin_api_the_key_of_globex');
    assert.equal((await acme.write('Acme: one.')).status, 201);
    assert.equal((await globex.write('Globex: one.')).status, 201);
    // The stage of the type of « Todo », and its reply.
    assert.deepEqual(await acme.pins(), [{ stage: 'todo', comments: 1 }]);

    const set = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { showComments: false, stages: { state_todo: 'progress' } },
    });
    assert.equal(set.status, 200, await set.clone().text());
    // A new note empties the cache of the page, as a change of the settings does not.
    assert.equal((await acme.write('Acme: two.')).status, 201);

    assert.deepEqual(await acme.pins(), [
      { stage: 'progress', comments: undefined },
      { stage: 'progress', comments: undefined },
    ]);
    assert.deepEqual(await globex.pins(), [{ stage: 'todo', comments: 1 }], 'the other workspace is not touched');

    // The defaults again: the exception is gone, and the replies come back.
    const back = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { showComments: true, stages: {} },
    });
    assert.equal(back.status, 200);
    assert.equal((await acme.write('Acme: three.')).status, 201);
    assert.deepEqual((await acme.pins())[0], { stage: 'todo', comments: 1 });
  });

  it('lists the states of the teams its sites send to, each with the stage of its type, and its settings', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');

    const listed = await call(env, 'GET', `${acme.base}/connectors/${acme.connector}/states`, { token: acme.token });
    assert.equal(listed.status, 200, await listed.clone().text());
    assert.deepEqual(await listed.json(), {
      // In the order of the board, and no state of a team no site sends to.
      states: [
        { id: 'state_triage', name: 'Triage', type: 'triage', teamId: 'team_design', team: 'Design', stage: 'new' },
        {
          id: 'state_todo',
          name: 'Todo',
          type: 'unstarted',
          teamId: 'team_design',
          team: 'Design',
          stage: 'todo',
          // FRU-368: the colour Linear draws it with, as `#rrggbb`. « orange » of Triage is dropped.
          color: '#5e6ad2',
        },
      ],
      settings: DEFAULT_CONNECTOR_SETTINGS,
    });
  });

  it('refuses settings that are not settings, a role that does not manage the workspace, and another workspace', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme', lin_api_the_key_of_globex: 'globex' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const globex = await tenant(env, 'Globex', 'https://staging.globex.dev', 'lin_api_the_key_of_globex');
    const settings = (body: unknown, as = acme, connector = acme.connector) =>
      call(env, 'POST', `${as.base}/connectors/${connector}/settings`, { token: as.token, body });

    for (const body of [
      { showComments: 'no' },
      { stages: { state_todo: 'purple' } },
      { stages: { 'a state': 'todo' } },
      { stages: ['todo'] },
      { stages: Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`state_${index}`, 'todo'])) },
    ]) {
      const refused = await settings(body);
      assert.equal(refused.status, 400, JSON.stringify(body).slice(0, 80));
    }

    // The connector of Acme, asked from Globex, does not exist.
    assert.equal((await settings({ showComments: false }, globex, acme.connector)).status, 404);
    const read = await call(env, 'GET', `${globex.base}/connectors/${acme.connector}/states`, { token: globex.token });
    assert.equal(read.status, 404);

    // A member sees the tracker and does not change what the workspace set; an admin does.
    for (const [role, status] of [
      ['member', 403],
      ['admin', 200],
    ] as const) {
      const { id: person, token } = await signInTo(env, `${role}@acme.dev`);
      await memberOf(env, acme.workspace.id, person, role);

      const asked = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
        token,
        body: { showComments: false },
      });
      assert.equal(asked.status, status, role);
      const states = await call(env, 'GET', `${acme.base}/connectors/${acme.connector}/states`, { token });
      assert.equal(states.status, status, role);
    }
    // The admin's change only.
    assert.deepEqual((await acme.accounts.connectors(acme.workspace.id))[0]?.settings, {
      showComments: false,
      stages: {},
    });
  });
});

describe('the settings of a destination, for every kind (FRU-743)', () => {
  it('answers what each kind takes, and refuses a setting the kind does not take', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const rest = await acme.accounts.addConnector(acme.workspace.id, { kind: 'rest', label: 'Hook', sealed: 's' });
    const slack = await acme.accounts.addConnector(acme.workspace.id, { kind: 'slack', label: 'Slack', sealed: 's' });
    const path = (connector: string) => `${acme.base}/connectors/${connector}/settings`;

    for (const [connector, capabilities] of [
      [
        acme.connector,
        ['replies', 'state', 'assignee', 'template', 'details', 'labels', 'priority', 'milestone', 'capture'],
      ],
      [rest.id, ['capture']],
      [slack.id, ['template', 'details', 'capture']],
    ] as const) {
      const read = await call(env, 'GET', path(connector), { token: acme.token });
      assert.equal(read.status, 200, await read.clone().text());
      assert.deepEqual(await read.json(), { settings: DEFAULT_CONNECTOR_SETTINGS, capabilities });
    }
    const listed = await call(env, 'GET', `${acme.base}/connectors`, { token: acme.token });
    const kinds = ((await listed.json()) as { connectors: { kind: string; capabilities: string[] }[] }).connectors;
    // Two connectors made in the same millisecond come in either order: compared by kind.
    assert.deepEqual(Object.fromEntries(kinds.map((each) => [each.kind, each.capabilities])), {
      linear: ['replies', 'state', 'assignee', 'template', 'details', 'labels', 'priority', 'milestone', 'capture'],
      rest: ['capture'],
      slack: ['template', 'details', 'capture'],
    });

    // Slack posts no reply back: refused on save. FRU-750: GitHub, which takes no file, refuses a
    // capture (`destination-settings.test.ts`); every kind here takes one.
    const replies = await call(env, 'POST', path(slack.id), { token: acme.token, body: { showComments: false } });
    assert.equal(replies.status, 400);
    assert.deepEqual(await replies.json(), { error: 'setting-not-taken', setting: 'replies' });
    const address = await call(env, 'POST', path(rest.id), {
      token: acme.token,
      body: { details: { viewport: false } },
    });
    assert.deepEqual(await address.json(), { error: 'setting-not-taken', setting: 'details' });
    // Slack has no status to arrive in (FRU-745 gives one to Linear only).
    const state = await call(env, 'POST', path(slack.id), {
      token: acme.token,
      body: { places: { channel: { state: 'state_todo' } } },
    });
    assert.deepEqual(await state.json(), { error: 'setting-not-taken', setting: 'state' });
    assert.deepEqual((await acme.accounts.sealedKey(slack.id))?.settings, DEFAULT_CONNECTOR_SETTINGS);
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);
  });

  it('keeps every field a save does not name, and never lets a request write the refusals', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const path = `${acme.base}/connectors/${acme.connector}/settings`;
    const save = (body: unknown) => call(env, 'POST', path, { token: acme.token, body });

    assert.equal((await save({ showComments: true, stages: { state_todo: 'progress' } })).status, 200);
    // The tracker refused the state of the place: the worker keeps it, by place.
    await acme.accounts.noteSettingRefused(acme.connector, 'team_design', 'state', 'The state was removed.', 0);
    await acme.accounts.noteSettingRefused(acme.connector, 'team_design', 'state', 'The state was removed.', 60_000);
    const refused = {
      team_design: { setting: 'state', cause: 'The state was removed.', since: new Date(0).toISOString(), count: 2 },
    };

    // A request that writes the refusals is refused whole, whatever else it holds.
    for (const body of [{ refused: {} }, { showComments: false, refused }, { refused: null }]) {
      const answer = await save(body);
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.deepEqual(await answer.json(), { error: 'invalid-settings' });
    }

    // A save that names only the replies keeps the exceptions and the refusal.
    const quiet = await save({ showComments: false });
    assert.equal(quiet.status, 200);
    const kept = { showComments: false, stages: { state_todo: 'progress' }, refused };
    assert.deepEqual(((await quiet.json()) as { settings: unknown }).settings, kept);
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, kept);

    // A save from the panel of another place keeps it; a save from the panel of this place ends it.
    assert.equal((await save({ place: 'team_other' })).status, 200);
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, kept);
    const seen = await save({ place: 'team_design' });
    assert.equal(seen.status, 200);
    assert.deepEqual(((await seen.json()) as { settings: unknown }).settings, {
      showComments: false,
      stages: { state_todo: 'progress' },
    });
  });

  it('answers the settings to an owner or an admin of the workspace of the connector only', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme', lin_api_the_key_of_globex: 'globex' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const globex = await tenant(env, 'Globex', 'https://staging.globex.dev', 'lin_api_the_key_of_globex');
    const path = `${acme.base}/connectors/${acme.connector}/settings`;

    assert.equal(
      (await call(env, 'GET', `${globex.base}/connectors/${acme.connector}/settings`, { token: globex.token })).status,
      404,
    );
    assert.equal((await call(env, 'PUT', path, { token: acme.token, body: {} })).status, 405);
    for (const [role, status] of [
      ['member', 403],
      ['admin', 200],
    ] as const) {
      const { id: person, token } = await signInTo(env, `${role}@acme.dev`);
      await memberOf(env, acme.workspace.id, person, role);
      assert.equal((await call(env, 'GET', path, { token })).status, status, role);
    }
  });
});

describe('the template and the details of a destination (FRU-744)', () => {
  it('refuses a variable the list does not have, with its name, and a line that opens a block', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const save = (body: unknown) =>
      call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, { token: acme.token, body });

    const unknown = await save({ template: { title: '{{note.first_line}}', description: 'By {{author}}' } });
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), { error: 'unknown-variable', field: 'description', variable: 'author' });
    const logic = await save({ template: { title: '{{#if note}}' } });
    assert.deepEqual(await logic.json(), { error: 'unknown-variable', field: 'title', variable: '#if note' });
    const fence = await save({ template: { description: '{{note}}\n```json\n{}' } });
    assert.equal(fence.status, 400);
    assert.deepEqual(await fence.json(), { error: 'invalid-settings' });
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);
  });

  it('writes the issue with the template and the boxes, and the note is read back from its block', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: {
        place: 'team_design',
        template: { title: '[{{site}}] {{note.first_line}}', description: '{{note}}\n\nComponent · {{component}}' },
        details: { component: false },
      },
    });
    assert.equal(saved.status, 200, await saved.clone().text());

    assert.equal((await acme.write('The price wraps.')).status, 201);
    const issue = linear.get('acme')?.at(-1) as { title?: string; description: string };
    assert.equal(issue.title, '[https://staging.acme.dev] The price wraps.');
    // The box empties the variable, and the line of the component goes.
    assert.ok(issue.description.startsWith('The price wraps.\n\n'), issue.description);
    assert.ok(!issue.description.includes('Component ·'), issue.description);
    assert.deepEqual(
      (await acme.read()).map(([, text]) => text),
      ['The price wraps.'],
      'the block is read back',
    );
  });
});

describe('the capture joined by default, said to the read of a member (FRU-750)', () => {
  it('saves the capture of a Linear, and a member of the workspace reads it beside canAttach', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const { code } = await createPairing(env.sessions, { subject: acme.account.id, workspace: acme.workspace.id });
    const redeemed = await redeemPairing(env.sessions, code, env.env.FRUITBACK_IDENTITY_SECRET as string);
    assert.ok(redeemed.ok);
    const read = async () =>
      (await (
        await callOn(
          env,
          'GET',
          `/feedback?url=${encodeURIComponent('https://staging.acme.dev/pricing')}&client=${acme.site.id}`,
          { origin: 'https://staging.acme.dev', headers: { Authorization: `Bearer ${redeemed.session.accessToken}` } },
          { kv: createMemoryKv(), attachments: createMemoryAttachmentStore() },
        )
      ).json()) as { canAttach?: boolean; capture?: unknown };

    // The control: nothing saved, nothing said; the composer joins the element, as before.
    const before = await read();
    assert.equal(before.canAttach, true);
    assert.equal('capture' in before, false);

    for (const capture of [
      { join: true, area: 'window' },
      { join: false, area: 'element' },
    ]) {
      const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
        token: acme.token,
        body: { capture },
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.deepEqual((await read()).capture, capture);
    }
    // A capture that is not one is refused, and the one kept stays.
    const refused = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { capture: { join: true, area: 'page' } },
    });
    assert.equal(refused.status, 400);
    assert.deepEqual((await read()).capture, { join: false, area: 'element' });
  });
});

describe('the status a note arrives in, at a Linear place (FRU-745)', () => {
  it('keeps a state of the team of the place, and refuses one Linear does not list for it', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const save = (body: unknown) =>
      call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, { token: acme.token, body });

    // A state of another team, and one that does not exist: refused, and nothing is kept.
    for (const state of ['state_other', 'state_gone']) {
      const refused = await save({ place: 'team_design', places: { team_design: { state } } });
      assert.equal(refused.status, 400, state);
      assert.deepEqual(await refused.json(), { error: 'unknown-state', state });
    }
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);

    const kept = await save({ place: 'team_design', places: { team_design: { state: 'state_triage' } } });
    assert.equal(kept.status, 200, await kept.clone().text());
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings.places, {
      team_design: { state: 'state_triage' },
    });
  });

  it('creates the issue in the state chosen for its place', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { place: 'team_design', places: { team_design: { state: 'state_triage' } } },
    });
    assert.equal(saved.status, 200);

    assert.equal((await acme.write('Arrives in triage.')).status, 201);
    assert.equal(linear.get('acme')?.at(-1)?.stateId, 'state_triage');
  });

  it('answers a place Linear refuses as before, and blames no state for it (review of #1023)', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    // The project of the place is gone from Linear, and the state set for it is a state of the team.
    assert.equal(
      await acme.accounts.setDestinations(acme.workspace.id, acme.site.id, [
        { connector: acme.connector, teamId: 'team_design', projectId: 'project_gone' },
      ]),
      true,
    );
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { 'team_design/project_gone': { state: 'state_todo' } },
    });

    const answer = await acme.write('Lost place.');
    assert.equal(answer.status, 502, 'the widget keeps the note, as for any place Linear refuses');
    assert.deepEqual(linear.get('acme'), [], 'no issue: the second creation differs by the state alone');
    assert.equal(
      (await acme.accounts.sealedKey(acme.connector))?.settings.refused,
      undefined,
      'the state is not blamed for the project',
    );
  });

  it('creates the issue in the default state when the state was removed, and says « Action required »', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    // The state was chosen while it existed, then removed from the team in Linear.
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { state: 'state_removed' } },
    });

    assert.equal((await acme.write('One.')).status, 201, 'the note is not lost for a setting');
    assert.equal((await acme.write('Two.')).status, 201);
    const issues = linear.get('acme') ?? [];
    assert.deepEqual(
      issues.map((issue) => issue.stateId),
      [undefined, undefined],
      'both arrived in the default state of the team',
    );
    const refused = (await acme.accounts.sealedKey(acme.connector))?.settings.refused;
    assert.deepEqual(
      { ...refused?.team_design, since: undefined },
      { setting: 'state', cause: 'Entity not found: WorkflowState', since: undefined, count: 2 },
    );
    assert.deepEqual((await acme.read()).map(([, text]) => text).sort(), ['One.', 'Two.']);

    // A save from the panel of the place ends it.
    const seen = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { place: 'team_design', places: { team_design: { state: 'state_todo' } } },
    });
    assert.equal(seen.status, 200);
    assert.equal((await acme.accounts.sealedKey(acme.connector))?.settings.refused, undefined);
  });
});

describe('the assignee of a Linear place (FRU-747)', () => {
  it('lists the active members of the team of a place the workspace sends to, and no other place', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const people = (place: string) =>
      call(env, 'GET', `${acme.base}/connectors/${acme.connector}/people?place=${encodeURIComponent(place)}`, {
        token: acme.token,
      });

    const listed = await people('team_design');
    assert.equal(listed.status, 200, await listed.clone().text());
    assert.deepEqual(await listed.json(), {
      people: [
        { id: 'user_ana', name: 'Ana Lopez', detail: '@ana' },
        { id: 'user_bo', name: 'Bo' },
      ],
    });
    // A team no site of the workspace sends to is not asked: its people are not the workspace's to read.
    assert.equal((await people('team_other')).status, 404);
    assert.equal((await people('')).status, 404);
  });

  it('answers 502 when Linear no longer finds the team of a place, on the list and on save (review of #1030)', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    // A site sends to a team that Linear removed since: its members answer INPUT_ERROR.
    assert.equal(
      await acme.accounts.setDestinations(acme.workspace.id, acme.site.id, [
        { connector: acme.connector, teamId: 'team_gone' },
      ]),
      true,
    );

    const listed = await call(env, 'GET', `${acme.base}/connectors/${acme.connector}/people?place=team_gone`, {
      token: acme.token,
    });
    assert.equal(listed.status, 502, await listed.clone().text());
    const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { place: 'team_gone', places: { team_gone: { assignee: 'user_ana' } } },
    });
    assert.equal(saved.status, 502, await saved.clone().text());
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);
  });

  it('keeps a member of the team, and refuses a person Linear does not list for it', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const save = (body: unknown) =>
      call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, { token: acme.token, body });

    // An inactive member, a person of nowhere, and a member of a place no site sends to: refused.
    for (const [place, assignee] of [
      ['team_design', 'user_gone'],
      ['team_design', 'user_nobody'],
      ['team_other', 'user_ana'],
    ] as const) {
      const refused = await save({ place, places: { [place]: { assignee } } });
      assert.equal(refused.status, 400, `${place} ${assignee}`);
      assert.deepEqual(await refused.json(), { error: 'unknown-assignee', assignee });
    }
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);

    const kept = await save({ place: 'team_design', places: { team_design: { assignee: 'user_ana' } } });
    assert.equal(kept.status, 200, await kept.clone().text());
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings.places, {
      team_design: { assignee: 'user_ana' },
    });
  });

  it('creates the issue assigned to the person chosen for its place, in the state chosen too', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { place: 'team_design', places: { team_design: { state: 'state_triage', assignee: 'user_bo' } } },
    });
    assert.equal(saved.status, 200, await saved.clone().text());

    assert.equal((await acme.write('For Bo.')).status, 201);
    const issue = linear.get('acme')?.at(-1);
    assert.deepEqual([issue?.stateId, issue?.assigneeId], ['state_triage', 'user_bo']);
  });

  it('creates the issue unassigned when the person left the team, keeps the state, and says « Action required »', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    // The person was chosen while a member, then left the team in Linear.
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { state: 'state_triage', assignee: 'user_left' } },
    });

    assert.equal((await acme.write('One.')).status, 201, 'the note is not lost for a setting');
    assert.equal((await acme.write('Two.')).status, 201);
    assert.deepEqual(
      (linear.get('acme') ?? []).map((issue) => [issue.stateId, issue.assigneeId]),
      [
        ['state_triage', undefined],
        ['state_triage', undefined],
      ],
      'unassigned, and still in the state of the place',
    );
    const refused = (await acme.accounts.sealedKey(acme.connector))?.settings.refused;
    assert.deepEqual(
      { ...refused?.team_design, since: undefined },
      { setting: 'assignee', cause: 'Entity not found: User', since: undefined, count: 2 },
    );

    // A save from the panel of the place ends it.
    const seen = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { place: 'team_design', places: { team_design: { state: 'state_triage', assignee: 'user_ana' } } },
    });
    assert.equal(seen.status, 200, await seen.clone().text());
    assert.equal((await acme.accounts.sealedKey(acme.connector))?.settings.refused, undefined);
    assert.equal((await acme.write('Three.')).status, 201);
    assert.equal(linear.get('acme')?.at(-1)?.assigneeId, 'user_ana');
  });

  it('blames the state when both are refused, and lets the assignee go unblamed until the state is changed', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { state: 'state_removed', assignee: 'user_left' } },
    });

    assert.equal((await acme.write('Lost settings.')).status, 201);
    assert.deepEqual(
      (linear.get('acme') ?? []).map((issue) => [issue.stateId, issue.assigneeId]),
      [[undefined, undefined]],
    );
    assert.equal((await acme.accounts.sealedKey(acme.connector))?.settings.refused?.team_design?.setting, 'state');
  });
});

describe('the labels, the priority and the milestone of a Linear place (FRU-749)', () => {
  it('offers the labels of the team, the priorities, and the milestones of a project, and refuses what it does not list', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const options = (place: string) =>
      call(env, 'GET', `${acme.base}/connectors/${acme.connector}/options?place=${encodeURIComponent(place)}`, {
        token: acme.token,
      });

    // A team with no project: no milestone to offer. No group, and no label of the read.
    const team = await options('team_design');
    assert.equal(team.status, 200, await team.clone().text());
    assert.deepEqual(await team.json(), {
      labels: [
        { id: 'label_bug', name: 'Bug' },
        { id: 'label_web', name: 'Web' },
      ],
      priorities: [
        { id: '1', name: 'Urgent' },
        { id: '2', name: 'High' },
        { id: '3', name: 'Medium' },
        { id: '4', name: 'Low' },
      ],
      milestones: [],
    });
    // A place no site sends to offers nothing.
    assert.equal((await options('team_other')).status, 404);

    const save = (settings: Record<string, unknown>) =>
      call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
        token: acme.token,
        body: { place: 'team_design', places: { team_design: settings } },
      });
    for (const [settings, refusal] of [
      [{ labels: ['label_bug', 'label_area'] }, { error: 'unknown-label', label: 'label_area' }],
      [{ labels: ['label_fruitback'] }, { error: 'unknown-label', label: 'label_fruitback' }],
      [{ priority: '0' }, { error: 'unknown-priority', priority: '0' }],
      [{ milestone: 'milestone_beta' }, { error: 'unknown-milestone', milestone: 'milestone_beta' }],
    ] as const) {
      const refused = await save(settings);
      assert.equal(refused.status, 400, JSON.stringify(settings));
      assert.deepEqual(await refused.json(), refusal);
    }
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings, DEFAULT_CONNECTOR_SETTINGS);

    const kept = await save({ labels: ['label_web', 'label_bug'], priority: '2' });
    assert.equal(kept.status, 200, await kept.clone().text());
    assert.deepEqual((await acme.accounts.sealedKey(acme.connector))?.settings.places, {
      team_design: { labels: ['label_web', 'label_bug'], priority: '2' },
    });
  });

  it('creates the issue with the labels, the priority and the milestone of its place, beside the labels of the read', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    assert.equal(
      await acme.accounts.setDestinations(acme.workspace.id, acme.site.id, [
        { connector: acme.connector, teamId: 'team_design', projectId: 'project_web' },
      ]),
      true,
    );
    const milestones = await call(
      env,
      'GET',
      `${acme.base}/connectors/${acme.connector}/options?place=${encodeURIComponent('team_design/project_web')}`,
      { token: acme.token },
    );
    assert.deepEqual(((await milestones.json()) as { milestones: unknown }).milestones, [
      { id: 'milestone_beta', name: 'Beta' },
    ]);
    const saved = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: {
        place: 'team_design/project_web',
        places: { 'team_design/project_web': { labels: ['label_bug'], priority: '2', milestone: 'milestone_beta' } },
      },
    });
    assert.equal(saved.status, 200, await saved.clone().text());

    assert.equal((await acme.write('With its settings.')).status, 201);
    const [issue] = linear.get('acme') ?? [];
    assert.deepEqual(
      { labelIds: issue?.labelIds, priority: issue?.priority, projectMilestoneId: issue?.projectMilestoneId },
      {
        labelIds: ['label_fruitback', `label_fruitback:${acme.site.id}`, 'label_bug'],
        priority: 2,
        projectMilestoneId: 'milestone_beta',
      },
    );
  });

  it('creates the issue without a milestone Linear no longer has, keeps the rest, and says « Action required »', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { labels: ['label_bug'], priority: '1', milestone: 'milestone_done' } },
    });

    assert.equal((await acme.write('Milestone gone.')).status, 201, 'the note is not lost for a setting');
    const [issue] = linear.get('acme') ?? [];
    assert.deepEqual(
      { labelIds: issue?.labelIds, priority: issue?.priority, projectMilestoneId: issue?.projectMilestoneId },
      {
        labelIds: ['label_fruitback', `label_fruitback:${acme.site.id}`, 'label_bug'],
        priority: 1,
        projectMilestoneId: undefined,
      },
    );
    const refused = (await acme.accounts.sealedKey(acme.connector))?.settings.refused?.team_design;
    assert.deepEqual(
      { ...refused, since: undefined },
      { setting: 'milestone', cause: 'Entity not found: ProjectMilestone', since: undefined, count: 1 },
    );
  });

  it('keeps the labels of the read when Linear refuses a label of the place', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { labels: ['label_gone'] } },
    });

    assert.equal((await acme.write('Label gone.')).status, 201);
    assert.deepEqual(linear.get('acme')?.[0]?.labelIds, ['label_fruitback', `label_fruitback:${acme.site.id}`]);
    assert.equal((await acme.accounts.sealedKey(acme.connector))?.settings.refused?.team_design?.setting, 'labels');
    assert.deepEqual(
      (await acme.read()).map(([, text]) => text),
      ['Label gone.'],
      'a read still finds the note',
    );
  });

  it('does not ask a label of the place that the labels of the read hold already (review #244a8e)', async () => {
    const env = await envWith();
    const linear = linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    // `label_fruitback` is a label of the read. A save refuses it; settings written elsewhere can hold it.
    await acme.accounts.setConnectorSettings(acme.workspace.id, acme.connector, {
      places: { team_design: { state: 'state_removed', labels: ['label_fruitback'] } },
    });
    const creates = () =>
      vi.mocked(globalThis.fetch).mock.calls.filter(([, init]) => String(init?.body).includes('FruitbackCreateIssue'))
        .length;

    assert.equal((await acme.write('A label of the read.')).status, 201);
    // One create refused for the state, then one without it. No create that leaves out a label that
    // changes nothing.
    assert.equal(creates(), 2);
    assert.deepEqual(linear.get('acme')?.[0]?.labelIds, ['label_fruitback', `label_fruitback:${acme.site.id}`]);
    assert.equal((await acme.accounts.sealedKey(acme.connector))?.settings.refused?.team_design?.setting, 'state');
  });
});

describe('the sites that take a reply, by where their notes go (FRU-257)', () => {
  const policy = {
    showComments: true,
    identitySecret: undefined,
    read: 'public',
    write: 'public',
    locale: 'en',
  } as ClientPolicy;

  /** One connector of each shape, as `sealedKey` answers them. */
  const accounts = {
    sealedKey: async (connector: string) => {
      const shapes: Record<string, { kind: 'linear' | 'rest'; showComments: boolean }> = {
        con_linear: { kind: 'linear', showComments: true },
        con_quiet: { kind: 'linear', showComments: false },
        con_rest: { kind: 'rest', showComments: true },
        con_rest_quiet: { kind: 'rest', showComments: false },
      };
      const shape = shapes[connector];

      return shape === undefined
        ? undefined
        : {
            kind: shape.kind,
            sealed: seal('lin_api_a_key_of_the_test', SECRETS_KEY),
            workspaceId: 'ws_a',
            settings: { ...DEFAULT_CONNECTOR_SETTINGS, showComments: shape.showComments },
          };
    },
    enqueueDelivery: async () => 'dlv_1',
  } as unknown as AccountStore;
  const routed = createRoutedStore(createMemoryStore(), createConnectorStores(accounts, SECRETS_KEY));
  const site = (connector?: string) =>
    ({ workspace: 'ws_a', ...(connector === undefined ? {} : { connector }) }) as ClientConfig;

  it('a site with no destination, a tracker that shows its replies, and an address (FRU-660)', async () => {
    assert.equal(await takesReplies(routed, site()), true);
    assert.equal(await takesReplies(routed, site('con_linear')), true);
    // FRU-660: the worker keeps the reply, and the address is told by `note.replied`.
    assert.equal(await takesReplies(routed, site('con_rest')), true);
  });

  it('never a tracker whose replies are hidden, nor an address whose workspace hides them', async () => {
    assert.equal(await takesReplies(routed, site('con_quiet')), false);
    assert.equal(await takesReplies(routed, site('con_rest_quiet')), false);

    const reply = { body: 'Seen.', author: { kind: 'visitor' as const } };
    for (const connector of ['con_quiet', 'con_rest_quiet']) {
      await assert.rejects(
        routed.reply?.({ issue: 'dev_issue_1', clientId: 'site_a' }, reply, site(connector), policy) ??
          Promise.reject(),
        StoreError,
        connector,
      );
    }
  });
});

describe('which store edits a note (FRU-475, FRU-605)', () => {
  const queued: { connector: string; body: string; event: string | undefined }[] = [];
  const accounts = {
    sealedKey: async (connector: string) =>
      connector === 'con_rest' || connector === 'con_linear' || connector === 'con_quiet'
        ? {
            kind: connector === 'con_rest' ? 'rest' : 'linear',
            sealed: seal('lin_api_a_key_of_the_test', SECRETS_KEY),
            workspaceId: 'ws_a',
            settings: { ...DEFAULT_CONNECTOR_SETTINGS, showComments: connector !== 'con_quiet' },
          }
        : undefined,
    enqueueDelivery: async (connector: string, body: string, _now: number, event?: string) => {
      queued.push({ connector, body, event });

      return 'dlv_1';
    },
  } as unknown as AccountStore;
  const note = noteFixture({ id: 'n_1', client: { id: 'site_a', name: 'Acme' } });
  const answer = { note: { ...note, text: 'New words' }, comment: { id: 'c1', body: 'x', createdAt: '' } };
  // The worker's own store, which edits.
  const { editsInReplies: _inReplies, ...memory } = createMemoryStore();
  const own: NoteStore = { ...memory, edit: async () => answer };
  const routed = createRoutedStore(
    own,
    createConnectorStores(accounts, SECRETS_KEY, () => 1_000),
  );
  const site = (connector?: string) =>
    ({
      workspace: 'ws_a',
      origins: ['https://acme.dev'],
      ...(connector === undefined ? {} : { connector }),
    }) as ClientConfig;
  const shown = { showComments: true };

  it('the worker’s own store, for a site with no destination', async () => {
    assert.equal(await takesEdits(routed, site(), shown), true);
  });

  it('Linear, where its replies are read: the new text lives in a reply (FRU-605)', async () => {
    assert.equal(await takesEdits(routed, site('con_linear'), shown), true);
    assert.equal(await takesEdits(routed, site('con_linear'), { showComments: false }), false);
    // The workspace hides the replies of this connector: a read would show the text of before.
    assert.equal(await takesEdits(routed, site('con_quiet'), shown), false);
  });

  it('an address keeps the edit, and is told by `note.edited`, with ids only (FRU-605)', async () => {
    assert.equal(await takesEdits(routed, site('con_rest'), shown), true);
    queued.length = 0;
    const author = { kind: 'member' as const, name: 'Bob', workspace: 'Acme' };
    const edited = await routed.edit?.(
      { issue: '7', clientId: 'site_a' },
      { text: 'New words', author, note, identifier: 'FB-7' },
      site('con_rest'),
      shown as never,
    );
    assert.deepEqual(edited, answer);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.connector, 'con_rest');
    assert.equal(queued[0]?.event, 'note.edited');
    const body = JSON.parse(queued[0]?.body ?? '{}');
    assert.deepEqual(body, {
      version: 2,
      event: 'note.edited',
      workspace: 'ws_a',
      site: { id: 'site_a', origin: 'https://acme.dev' },
      identifier: 'FB-7',
      note: { id: Buffer.from(JSON.stringify(['site_a', 'n_1'])).toString('base64url') },
      at: new Date(1_000).toISOString(),
    });
    assert.ok(!queued[0]?.body.includes('New words'), 'the text never travels in the event');
  });

  it('names the site the route found the note in, and queues nothing with no site (review of #866)', async () => {
    const author = { kind: 'member' as const, name: 'Bob', workspace: 'Acme' };
    const policy = shown as never;
    queued.length = 0;
    // A note whose own `client` says another site: the site of the route wins.
    const elsewhere = { ...note, client: { id: 'site_other', name: 'Other' } };
    await routed.edit?.(
      { issue: '7', clientId: 'site_a' },
      { text: 'x', author, note: elsewhere, identifier: 'FB-7' },
      site('con_rest'),
      policy,
    );
    assert.equal(JSON.parse(queued[0]?.body ?? '{}').site.id, 'site_a');
    // No site anywhere: the edit is kept and answered, and no event with an id nobody can read.
    queued.length = 0;
    const { client: _client, ...siteless } = note;
    const kept = await routed.edit?.(
      { issue: '7', clientId: undefined },
      { text: 'x', author, note: siteless, identifier: 'FB-7' },
      site('con_rest'),
      policy,
    );
    assert.deepEqual(kept, answer);
    assert.deepEqual(queued, []);
  });

  it('an address keeps a withdrawal, and is told by `note.withdrawn`, with ids only (FRU-605)', async () => {
    const author = { kind: 'member' as const, name: 'Bob', workspace: 'Acme' };
    const closed = { stage: 'closed' as const, comment: { id: 'c2', body: 'x', createdAt: '' } };
    const withdrawing = createRoutedStore(
      { ...own, withdraw: async () => closed },
      createConnectorStores(accounts, SECRETS_KEY, () => 2_000),
    );
    queued.length = 0;

    assert.equal(await takesWithdrawals(withdrawing, site('con_rest')), true);
    assert.equal(await takesWithdrawals(withdrawing, site('con_linear')), true);
    const answer = await withdrawing.withdraw?.(
      { issue: '7', clientId: 'site_a' },
      { author, note, identifier: 'FB-7' },
      site('con_rest'),
      shown as never,
    );

    assert.deepEqual(answer, closed);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.event, 'note.withdrawn');
    assert.deepEqual(JSON.parse(queued[0]?.body ?? '{}'), {
      version: 2,
      event: 'note.withdrawn',
      workspace: 'ws_a',
      site: { id: 'site_a', origin: 'https://acme.dev' },
      identifier: 'FB-7',
      note: { id: Buffer.from(JSON.stringify(['site_a', 'n_1'])).toString('base64url') },
      at: new Date(2_000).toISOString(),
    });
    assert.equal(pendingDeliveryOf({ id: 'd', event: 'note.withdrawn', created_at: 0 })?.event, 'note.withdrawn');
  });

  it('queues nothing for an edit the store refused (review of #866)', async () => {
    const author = { kind: 'member' as const, name: 'Bob', workspace: 'Acme' };
    for (const refusal of ['not-open', undefined] as const) {
      const refusing = createRoutedStore(
        { ...own, edit: async () => refusal },
        createConnectorStores(accounts, SECRETS_KEY, () => 1_000),
      );
      queued.length = 0;

      const answer = await refusing.edit?.(
        { issue: '7', clientId: 'site_a' },
        { text: 'x', author, note, identifier: 'FB-7' },
        site('con_rest'),
        shown as never,
      );

      assert.equal(answer, refusal);
      assert.deepEqual(queued, [], String(refusal));
    }
  });

  it('an address keeps a move, and is told by `note.moved`, with ids only (FRU-605)', async () => {
    const author = { kind: 'member' as const, name: 'Bob', workspace: 'Acme' };
    const moving = createRoutedStore(
      { ...own, move: async () => answer },
      createConnectorStores(accounts, SECRETS_KEY, () => 3_000),
    );
    queued.length = 0;

    const moved = await moving.move?.(
      { issue: '7', clientId: 'site_a' },
      { author, anchor: note.anchor, viewport: note.viewport, note, identifier: 'FB-7' },
      site('con_rest'),
      shown as never,
    );

    assert.deepEqual(moved, answer);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.event, 'note.moved');
    const body = JSON.parse(queued[0]?.body ?? '{}');
    assert.equal(body.event, 'note.moved');
    assert.equal(body.identifier, 'FB-7');
    assert.equal(body.at, new Date(3_000).toISOString());
    assert.ok(!queued[0]?.body.includes(note.anchor.selector), 'the place never travels in the event');
    assert.equal(pendingDeliveryOf({ id: 'd', event: 'note.moved', created_at: 0 })?.event, 'note.moved');
  });

  it('is read by the console as an edit, and a note as before (FRU-605)', () => {
    assert.equal(pendingDeliveryOf({ id: 'd', event: 'note.edited', created_at: 0 })?.event, 'note.edited');
    assert.equal(pendingDeliveryOf({ id: 'd', event: 'note.created', created_at: 0 })?.event, undefined);
  });
});

describe('the states of Linear as the statuses of a site (FRU-368)', () => {
  type Read = {
    issues: { stage: string; status?: string }[];
    statuses: { key: string; name: string; stage: string; color?: string; textColor?: string }[];
  };
  async function readOf(env: World, acme: Awaited<ReturnType<typeof tenant>>): Promise<Read> {
    const page = 'https://staging.acme.dev/pricing';
    const answer = await call(env, 'GET', `/feedback?url=${encodeURIComponent(page)}&client=${acme.site.id}`, {
      origin: 'https://staging.acme.dev',
    });
    assert.equal(answer.status, 200, await answer.clone().text());

    return (await answer.json()) as Read;
  }
  const ofLinear = (read: Read, connector: string) =>
    read.statuses.filter((one) => one.key.startsWith(`${connector}:`));

  it('names the state of each issue, lists the states of the team, and takes their colours when the site asks', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    assert.equal((await acme.write('Acme: one.')).status, 201);

    const first = await readOf(env, acme);
    assert.deepEqual(
      first.issues.map((issue) => [issue.stage, issue.status]),
      [['todo', `${acme.connector}:state_todo`]],
    );
    // The colours of the stages by default (decision 3).
    assert.deepEqual(ofLinear(first, acme.connector), [
      { key: `${acme.connector}:state_triage`, name: 'Triage', stage: 'new' },
      { key: `${acme.connector}:state_todo`, name: 'Todo', stage: 'todo' },
    ]);

    const on = await call(env, 'POST', `${acme.base}/sites/${acme.site.id}/statuses/settings`, {
      token: acme.token,
      body: { trackerColours: true },
    });
    assert.equal(on.status, 200, await on.clone().text());
    assert.deepEqual(ofLinear(await readOf(env, acme), acme.connector), [
      { key: `${acme.connector}:state_triage`, name: 'Triage', stage: 'new' },
      { key: `${acme.connector}:state_todo`, name: 'Todo', stage: 'todo', color: '#5e6ad2', textColor: '#ffffff' },
    ]);
  });

  it('gives a state the stage the site chose, over the exception of the connector, for that site only', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const other = await env.accounts.addSite(acme.workspace.id, {
      origin: 'https://docs.acme.dev',
      visibility: 'everyone',
    });
    const routed = await call(env, 'POST', `${acme.base}/sites/${other.id}/destination`, {
      token: acme.token,
      body: { connector: acme.connector, teamId: 'team_design' },
    });
    assert.equal(routed.status, 200, await routed.clone().text());
    // The exception of FRU-102, for every site of the connector.
    const set = await call(env, 'POST', `${acme.base}/connectors/${acme.connector}/settings`, {
      token: acme.token,
      body: { showComments: true, stages: { state_todo: 'done' } },
    });
    assert.equal(set.status, 200);
    assert.equal((await acme.write('Acme: one.')).status, 201);
    assert.deepEqual(await acme.pins(), [{ stage: 'done', comments: 1 }]);

    const row = await call(env, 'POST', `${acme.base}/sites/${acme.site.id}/statuses`, {
      token: acme.token,
      body: { source: acme.connector, key: 'state_todo', name: 'Ready', stage: 'progress' },
    });
    assert.equal(row.status, 200, await row.clone().text());

    const read = await readOf(env, acme);
    assert.deepEqual(
      read.issues.map((issue) => issue.stage),
      ['progress'],
    );
    assert.deepEqual(
      ofLinear(read, acme.connector).find((one) => one.key === `${acme.connector}:state_todo`),
      { key: `${acme.connector}:state_todo`, name: 'Ready', stage: 'progress' },
    );
    // The other site of the connector keeps the exception, and Linear's name.
    const page = 'https://docs.acme.dev/pricing';
    const there = await call(env, 'GET', `/feedback?url=${encodeURIComponent(page)}&client=${other.id}`, {
      origin: 'https://docs.acme.dev',
    });
    const statuses = ((await there.json()) as Read).statuses;
    assert.deepEqual(
      statuses.find((one) => one.key === `${acme.connector}:state_todo`),
      { key: `${acme.connector}:state_todo`, name: 'Todo', stage: 'done' },
    );
  });

  it('lists the states for the statuses page, with the switch, and refuses who does not manage the sites', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    const path = `${acme.base}/sites/${acme.site.id}/statuses`;

    const listed = await call(env, 'GET', `${path}/tracker`, { token: acme.token });
    assert.equal(listed.status, 200, await listed.clone().text());
    assert.deepEqual(await listed.json(), {
      trackerColours: false,
      trackers: [
        {
          connector: acme.connector,
          teamId: 'team_design',
          label: 'Linear · Design',
          states: [
            { id: 'state_triage', name: 'Triage', type: 'triage', stage: 'new' },
            { id: 'state_todo', name: 'Todo', type: 'unstarted', stage: 'todo', color: '#5e6ad2' },
          ],
        },
      ],
    });

    assert.equal(
      (await call(env, 'POST', `${path}/settings`, { token: acme.token, body: { trackerColours: 'yes' } })).status,
      400,
    );
    assert.equal(
      (await call(env, 'PUT', `${path}/settings`, { token: acme.token, body: { trackerColours: true } })).status,
      405,
    );
    const elsewhere = `${acme.base}/sites/unknown_site/statuses`;
    assert.equal((await call(env, 'GET', `${elsewhere}/tracker`, { token: acme.token })).status, 404);
    assert.equal(
      (await call(env, 'POST', `${elsewhere}/settings`, { token: acme.token, body: { trackerColours: true } })).status,
      404,
    );

    const { id: memberId, token: member } = await signInTo(env, 'member@acme.dev');
    await memberOf(env, acme.workspace.id, memberId, 'member');
    assert.equal((await call(env, 'GET', `${path}/tracker`, { token: member })).status, 403);
    assert.equal(
      (await call(env, 'POST', `${path}/settings`, { token: member, body: { trackerColours: true } })).status,
      403,
    );
  });

  it('reads the states again once the exceptions of the connector change, so a pin and its status agree', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    assert.equal((await acme.write('Acme: one.')).status, 201);
    // One Kv for every request of this case, as one worker has: the states are kept between reads.
    const kv = createMemoryKv();
    const page = 'https://staging.acme.dev/pricing';
    const readWith = async () =>
      (await (
        await callOn(
          env,
          'GET',
          `/feedback?url=${encodeURIComponent(page)}&client=${acme.site.id}`,
          {
            origin: 'https://staging.acme.dev',
          },
          { kv },
        )
      ).json()) as Read;
    const todo = (read: Read) => read.statuses.find((one) => one.key === `${acme.connector}:state_todo`)?.stage;
    assert.equal(todo(await readWith()), 'todo');

    const set = await callOn(
      env,
      'POST',
      `${acme.base}/connectors/${acme.connector}/settings`,
      {
        token: acme.token,
        body: { showComments: true, stages: { state_todo: 'done' } },
      },
      { kv },
    );
    assert.equal(set.status, 200);
    // A new note empties the cache of the page, in the Kv of this worker; the states kept for the team
    // went with the change of the settings.
    const note = noteFixture();
    const written = await callOn(
      env,
      'POST',
      '/feedback',
      {
        origin: 'https://staging.acme.dev',
        body: { ...note, text: 'Acme: two.', page: { ...note.page, url: page }, client: { id: acme.site.id } },
      },
      { kv },
    );
    assert.equal(written.status, 201, await written.clone().text());
    const after = await readWith();
    assert.equal(todo(after), 'done');
    assert.deepEqual([...new Set(after.issues.map((issue) => issue.stage))], ['done']);
  });

  it('says a team that Linear did not answer for, and keeps the read of the pins', async () => {
    const env = await envWith();
    linearOf({ lin_api_the_key_of_acme: 'acme' });
    const acme = await tenant(env, 'Acme', 'https://staging.acme.dev', 'lin_api_the_key_of_acme');
    assert.equal((await acme.write('Acme: one.')).status, 201);
    // Linear refuses everything from now on.
    linearOf({});

    const listed = await call(env, 'GET', `${acme.base}/sites/${acme.site.id}/statuses/tracker`, { token: acme.token });
    assert.equal(listed.status, 200, await listed.clone().text());
    assert.deepEqual(((await listed.json()) as { trackers: unknown[] }).trackers, [
      { connector: acme.connector, teamId: 'team_design', label: 'Linear · Design', error: 'tracker-unreachable' },
    ]);
  });
});
