import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { noteFixture } from '@fruitback/shared/note.fixture';
import { noteIdOf } from './console-notes.ts';
import { type World, callOn, memberOf, signInTo, workspaceIn, worlds } from './console-world.fixture.ts';
import { createPostgresNoteStore } from './notes-postgres.ts';
import { rowsOf } from './postgres.fixture.ts';
import { createPairing, redeemPairing } from './session.ts';
import { readTaskDefaults, readTaskDefaultsBody } from './task-fields.ts';

/**
 * The defaults of a task that Fruitback keeps (FRU-751): a setting of the site, since Fruitback is
 * not a connector. A note of a site with no destination arrives with its status, its assignee, its
 * priority and its labels. A default that no longer exists is left out, the note still arrives, and
 * `GET …/task-defaults` says it is gone.
 */

const open = worlds();
const ORIGIN = 'https://acme.dev';

type Answer = { status: number; body: Record<string, any> };

const answerOf = async (response: Response): Promise<Answer> => ({
  status: response.status,
  body: response.status === 204 ? {} : ((await response.json()) as Record<string, any>),
});

async function sessionOf(world: World, account: string, workspace: string): Promise<string> {
  const { code } = await createPairing(world.sessions, { subject: account, workspace });
  const redeemed = await redeemPairing(world.sessions, code, world.env.FRUITBACK_IDENTITY_SECRET as string);
  assert.ok(redeemed.ok);

  return redeemed.session.accessToken;
}

/**
 * Alice owns Acme, whose site keeps its notes in Fruitback. Bob is a member, Gus a guest. The site has
 * a status of its own, « Waiting » in To do, and the workspace a label « Bug ».
 */
async function acme(tasks?: string) {
  const world = await open(tasks === undefined ? {} : { env: { FRUITBACK_TASKS: tasks } });
  world.context.store = createPostgresNoteStore(world.database);
  const alice = await signInTo(world, 'alice@acme.dev');
  const workspace = await workspaceIn(world, alice.token, 'Acme');
  const site = (await world.accounts.addSite(workspace, { origin: ORIGIN, visibility: 'members' })).id;
  const bob = await signInTo(world, 'bob@acme.dev');
  await memberOf(world, workspace, bob.id, 'member');
  const gus = await signInTo(world, 'gus@acme.dev');
  await memberOf(world, workspace, gus.id, 'guest');
  const extension = await sessionOf(world, alice.id, workspace);
  const base = `/console/workspaces/${workspace}`;
  const call = (method: string, path: string, token: string, body?: unknown) =>
    callOn(world, method, `${base}${path}`, { token, ...(body === undefined ? {} : { body }) }).then(answerOf);
  const added = await call('POST', `/sites/${site}/statuses`, alice.token, {
    source: 'own',
    key: 'waiting',
    name: 'Waiting',
    stage: 'todo',
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const bug = (await call('POST', '/labels', alice.token, { name: 'Bug', color: '#dc2626' })).body.label as {
    id: string;
  };
  let planted = 0;
  /** A note of the page, sent by the extension of Alice; its id in the list of the console. */
  const plant = async (): Promise<string> => {
    planted += 1;
    const id = `sd_${planted}`;
    const answer = await callOn(world, 'POST', '/feedback', {
      origin: ORIGIN,
      body: noteFixture({
        id,
        page: { url: `${ORIGIN}/pricing`, path: '/pricing' },
        client: { id: site, name: 'Acme' },
      }),
      headers: { Authorization: `Bearer ${extension}` },
    });
    assert.equal(answer.status, 201, await answer.clone().text());

    return noteIdOf(site, id);
  };
  /** Two notes in one request, as a batch (FRU-124); their ids in the list of the console. */
  const plantBatch = async (): Promise<string[]> => {
    const ids = [1, 2].map(() => `sd_${(planted += 1)}`);
    const answer = await callOn(world, 'POST', '/feedback', {
      origin: ORIGIN,
      body: ids.map((id) =>
        noteFixture({ id, page: { url: `${ORIGIN}/pricing`, path: '/pricing' }, client: { id: site, name: 'Acme' } }),
      ),
      headers: { Authorization: `Bearer ${extension}` },
    });
    assert.ok(answer.status < 300, await answer.clone().text());

    return ids.map((id) => noteIdOf(site, id));
  };
  const rowOf = async (id: string) =>
    ((await call('GET', '/notes', alice.token)).body.notes as any[]).find((one) => one.id === id);
  const ids = async (query: string) =>
    ((await call('GET', `/notes?${query}`, alice.token)).body.notes as { id: string }[]).map((one) => one.id).sort();
  const defaults = `/sites/${site}/task-defaults`;

  return { world, alice, bob, gus, workspace, site, bug, call, plant, plantBatch, rowOf, ids, defaults };
}

describe('the defaults of a task that Fruitback keeps (FRU-751)', () => {
  it('gives a note of a site with no destination its status, its assignee, its priority and its labels', async () => {
    const { alice, bob, bug, call, plant, rowOf, ids, defaults } = await acme();
    // The control: with no default, a note arrives as before.
    const before = await plant();
    const plain = await rowOf(before);
    assert.equal(plain.status, 'own:new');
    assert.deepEqual(plain.task, { labels: [] });
    assert.deepEqual((await call('GET', defaults, alice.token)).body, { defaults: {}, gone: [], tasks: true });

    const saved = await call('POST', defaults, alice.token, {
      status: 'own:waiting',
      assignee: bob.id,
      priority: 'high',
      labels: [bug.id],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body, {
      defaults: { status: 'own:waiting', assignee: bob.id, priority: 'high', labels: [bug.id] },
      gone: [],
      tasks: true,
    });

    const after = await plant();
    const row = await rowOf(after);
    assert.equal(row.status, 'own:waiting');
    assert.equal(row.stage, 'todo');
    assert.equal(row.task.assignee.id, bob.id);
    assert.equal(row.task.priority, 'high');
    assert.deepEqual(
      row.task.labels.map((label: { id: string }) => label.id),
      [bug.id],
    );
    // The index has them too: the filters and the stage of the list find the task.
    assert.deepEqual(await ids(`assignee=${bob.id}`), [after]);
    assert.deepEqual(await ids('priority=high'), [after]);
    assert.deepEqual(await ids(`label=${bug.id}`), [after]);
    assert.deepEqual(await ids('stage=todo'), [after]);
    assert.deepEqual(await ids('stage=new'), [before]);
    // A setting changes the notes that come after it: the first note did not move.
    assert.equal((await rowOf(before)).status, 'own:new');

    // Saved empty: none, as a site of before.
    assert.deepEqual((await call('POST', defaults, alice.token, {})).body, { defaults: {}, gone: [], tasks: true });
    assert.deepEqual((await rowOf(await plant())).task, { labels: [] });
  });

  it('gives each note of a batch the defaults of its site', async () => {
    const { alice, bob, bug, call, plantBatch, rowOf, defaults } = await acme();
    await call('POST', defaults, alice.token, { status: 'own:waiting', assignee: bob.id, labels: [bug.id] });

    for (const id of await plantBatch()) {
      const row = await rowOf(id);
      assert.equal(row.status, 'own:waiting');
      assert.equal(row.task.assignee.id, bob.id);
      assert.deepEqual(
        row.task.labels.map((label: { id: string }) => label.id),
        [bug.id],
      );
    }
  });

  it('leaves a task with no assignee when the person left the workspace, and says the default is gone', async () => {
    const { world, alice, bob, workspace, call, plant, rowOf, defaults } = await acme();
    await call('POST', defaults, alice.token, { assignee: bob.id, priority: 'low' });

    const removed = await callOn(world, 'POST', '/console/auth/organization/remove-member', {
      token: alice.token,
      body: { organizationId: workspace, memberIdOrEmail: 'bob@acme.dev' },
    });
    assert.equal(removed.status, 200, await removed.clone().text());

    const read = await call('GET', defaults, alice.token);
    assert.deepEqual(read.body, { defaults: { assignee: bob.id, priority: 'low' }, gone: ['assignee'], tasks: true });
    const row = await rowOf(await plant());
    assert.equal(row.task.assignee, undefined);
    assert.equal(row.task.priority, 'low', 'the other defaults still apply');
    // A save without the person ends it.
    assert.deepEqual((await call('POST', defaults, alice.token, { priority: 'low' })).body.gone, []);
  });

  it('arrives in New when its status is gone, and without a label that was removed', async () => {
    const { alice, site, bug, call, plant, rowOf, defaults } = await acme();
    await call('POST', defaults, alice.token, { status: 'own:waiting', labels: [bug.id] });
    const moved = await call('DELETE', `/sites/${site}/statuses/own/waiting?moveTo=new`, alice.token);
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await call('DELETE', `/labels/${bug.id}`, alice.token)).status, 204);

    assert.deepEqual((await call('GET', defaults, alice.token)).body.gone, ['status', 'labels']);
    const row = await rowOf(await plant());
    assert.equal(row.status, 'own:new');
    assert.equal(row.stage, 'new');
    assert.deepEqual(row.task.labels, []);
  });

  it('refuses on save a status, a person or a label the site does not have, and writes nothing', async () => {
    const { world, alice, site, call, defaults } = await acme();
    const stranger = await signInTo(world, 'stranger@else.dev');
    const refused = async (body: unknown) => {
      const answer = await call('POST', defaults, alice.token, body);

      return [answer.status, answer.body.error, answer.body.field];
    };

    assert.deepEqual(await refused({ status: 'own:nowhere' }), [409, 'status-changed', undefined]);
    assert.deepEqual(await refused({ assignee: stranger.id }), [409, 'not-member', undefined]);
    assert.deepEqual(await refused({ labels: ['lbl_nowhere'] }), [409, 'unknown-label', undefined]);
    assert.deepEqual(await refused({ status: 'waiting' }), [400, 'invalid-task-defaults', 'status']);
    assert.deepEqual(await refused({ priority: 'soon' }), [400, 'invalid-task-defaults', 'priority']);
    assert.deepEqual(await refused({ dueOn: '2026-12-01' }), [400, 'invalid-task-defaults', 'dueOn']);
    // A hidden status takes no task.
    await call('POST', `/sites/${site}/statuses`, alice.token, {
      source: 'own',
      key: 'waiting',
      name: 'Waiting',
      stage: 'todo',
      hidden: true,
    });
    assert.deepEqual(await refused({ status: 'own:waiting' }), [409, 'status-hidden', undefined]);
    assert.deepEqual(await rowsOf(world.database, 'SELECT task_defaults FROM sites'), [{ task_defaults: null }]);
  });

  it('is for an owner or an admin, of a site of the workspace, on a worker that keeps tasks', async () => {
    const { alice, bob, gus, call, defaults } = await acme();
    assert.equal((await call('GET', defaults, bob.token)).status, 403);
    assert.equal((await call('POST', defaults, bob.token, { priority: 'high' })).status, 403);
    assert.equal((await call('POST', defaults, gus.token, { priority: 'high' })).status, 403);
    assert.equal((await call('GET', '/sites/site_nowhere/task-defaults', alice.token)).status, 404);
    assert.equal((await call('POST', '/sites/site_nowhere/task-defaults', alice.token, {})).status, 404);

    // A worker that keeps no task has none to give defaults to, and says so to the console.
    const off = await acme('off');
    assert.equal((await off.call('POST', off.defaults, off.alice.token, { priority: 'high' })).status, 403);
    assert.equal((await off.call('GET', off.defaults, off.alice.token)).body.tasks, false);
  });

  it('gives nothing to a note sent on to an address, which has a destination', async () => {
    const { world, alice, workspace, site, call, plant, rowOf, defaults } = await acme();
    await call('POST', defaults, alice.token, { priority: 'urgent' });
    const rest = (await world.accounts.addConnector(workspace, { kind: 'rest', label: 'hooks.acme.dev', sealed: 'x' }))
      .id;
    await world.accounts.setDestination(workspace, site, { connector: rest });

    const row = await rowOf(await plant());
    assert.ok(row, 'the note is listed');
    assert.equal(row.task?.priority, undefined);
  });
});

describe('the column and the body of the defaults (FRU-751)', () => {
  it('reads the column leniently: a field that is not right is left out, and a broken column is none', () => {
    assert.deepEqual(readTaskDefaults(null), {});
    assert.deepEqual(readTaskDefaults('not json'), {});
    assert.deepEqual(readTaskDefaults('[]'), {});
    assert.deepEqual(
      readTaskDefaults('{"status":"waiting","assignee":"acc_1","priority":"high","labels":["l1","l1"]}'),
      {
        status: 'waiting',
        assignee: 'acc_1',
        priority: 'high',
        labels: ['l1'],
      },
    );
    assert.deepEqual(readTaskDefaults('{"status":"","assignee":3,"priority":"soon","labels":"l1","later":true}'), {});
  });

  it('reads the body whole: `null` is none, and a field it does not know is refused by its name', () => {
    assert.deepEqual(readTaskDefaultsBody({ status: null, assignee: null, priority: null, labels: [] }), {});
    assert.deepEqual(readTaskDefaultsBody({ status: 'own:todo' }), { status: 'todo' });
    assert.deepEqual(readTaskDefaultsBody({ labels: ['a', 'a', 'b'] }), { labels: ['a', 'b'] });
    assert.deepEqual(readTaskDefaultsBody({ labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }), {
      invalid: 'labels',
    });
    assert.deepEqual(readTaskDefaultsBody({ assignee: '' }), { invalid: 'assignee' });
    assert.deepEqual(readTaskDefaultsBody(undefined), { invalid: 'body' });
  });
});
