import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { mutatedModule } from './conformance.fixture.ts';
import { type World, callOn, memberOf, signInTo } from './console-world.fixture.ts';
import { noteIdOf } from './console-notes.ts';
import { createPostgresNoteStore } from './notes-postgres.ts';
import { rowsOf } from './postgres.fixture.ts';
import type { NoteStore } from './store.ts';
import { visitorMay } from './visitor-key.ts';
import { type Handle, KEY_A, KEY_B, ORIGIN, PAGE, aVisitorSite } from './visitor-site.fixture.ts';

/**
 * The level « Collaborate » of the tab « Access » (FRU-707): a visitor known by their browser acts on
 * the open notes of **other visitors**, as « On notes of others » lets them: edit the text, delete the
 * note, change its status. Only on a site that holds the notes of its visitors, never on a note of a
 * member nor on a note done or closed, and each action is kept so that a member undoes it.
 */

/** Every right of « On notes of others » open. */
const EVERY_RIGHT = { edit: 'while-open', delete: 'while-open', status: 'while-open' } as const;

/**
 * A site, a note that the browser of key A left on it (`issue`, `vc_1`), a note of Bob, a member, on the
 * same page (`member`, `vc_m`), then « Hold new visitor notes » and `rights` set as the console sets
 * them. The notes go first: a site that holds the notes of its visitors keeps a new one for a member.
 */
async function aCollaborateSite(
  rights: Record<string, string> = EVERY_RIGHT,
  keepNoteVersions = false,
  handle?: Handle,
  storeOf?: (world: World) => NoteStore,
) {
  const site = await aVisitorSite({
    ...(handle === undefined ? {} : { handle }),
    ...(storeOf === undefined ? {} : { storeOf }),
  });
  const issue = await site.send(site.noteOf('vc_1', 'The button is too small.', 'Camille'), { key: KEY_A });
  const member = await site.send(site.noteOf('vc_m', 'The team wrote this one.'), { token: site.bobToken });
  const set = await settings(site, { holdVisitorNotes: true, keepNoteVersions, visitorOthers: rights });
  assert.equal(set.status, 201, JSON.stringify(set.body));

  return { ...site, issue, member };
}

type Site = Awaited<ReturnType<typeof aVisitorSite>>;

/** `POST …/sites` of the console, by the owner, with the fields of the tab « Access ». */
async function settings(site: Site, fields: Record<string, unknown>) {
  const answer = await callOn(site.world, 'POST', `/console/workspaces/${site.workspace}/sites`, {
    token: site.alice.token,
    body: { url: ORIGIN, visibility: 'everyone', writers: 'anyone', ...fields },
  });

  return { status: answer.status, body: (await answer.json()) as Record<string, any> };
}

/** `POST /feedback/<issue>/status` of the page. */
const statusOf = (site: Site, issue: string, status: string, who: { key?: string; token?: string }) =>
  site.call('POST', `/feedback/${issue}/status?client=${site.site}`, who, { url: PAGE, status });

/** The versions the worker keeps of a note, oldest first. */
const versionsOf = async (site: Site, note: string) =>
  rowsOf(
    site.world.database,
    `SELECT id, kind, text, status, author_kind, author_account_id FROM note_versions WHERE note_id = '${note}' ORDER BY at, id`,
  );

const textOf = async (site: Site, note: string) =>
  (await rowsOf(site.world.database, 'SELECT payload FROM notes'))
    .map((row) => JSON.parse(String(row.payload)) as { id: string; text: string })
    .find((each) => each.id === note)?.text;

/** `POST …/notes/<note>/versions/<version>/restore` of the console, by `token`. */
async function putBack(site: Site, note: string, version: string, token = site.alice.token) {
  const answer = await callOn(
    site.world,
    'POST',
    `/console/workspaces/${site.workspace}/notes/${noteIdOf(site.site, note)}/versions/${version}/restore`,
    { token },
    // The store the page writes to: the console reads the note there.
    { store: site.store },
  );
  const text = await answer.text();

  return { status: answer.status, body: text === '' ? {} : (JSON.parse(text) as Record<string, any>) };
}

describe('« On notes of others » in the console (FRU-707)', () => {
  it('opens nothing on a new site, and on a site that holds the notes of its visitors, each right on its own', async () => {
    const site = await aVisitorSite();
    const made = await settings(site, {});
    assert.deepEqual(made.body.visitorOthers, { edit: 'never', delete: 'never', status: 'never' });

    const opened = await settings(site, { holdVisitorNotes: true, visitorOthers: { edit: 'while-open' } });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    assert.deepEqual(opened.body.visitorOthers, { edit: 'while-open', delete: 'never', status: 'never' });
    // A right not named keeps its value.
    const more = await settings(site, { visitorOthers: { status: 'while-open' } });
    assert.deepEqual(more.body.visitorOthers, { edit: 'while-open', delete: 'never', status: 'while-open' });
  });

  it('refuses a right on the notes of others on a site that does not hold the notes of its visitors', async () => {
    const site = await aVisitorSite();

    const refused = await settings(site, { holdVisitorNotes: false, visitorOthers: { delete: 'while-open' } });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body, { error: 'collaborate-needs-hold' });
    assert.equal((await settings(site, { visitorOthers: { delete: 'while-open' } })).status, 400);

    // Open, then « Hold new visitor notes » off alone: refused too, and nothing changes.
    assert.equal((await settings(site, { holdVisitorNotes: true, visitorOthers: EVERY_RIGHT })).status, 201);
    assert.equal((await settings(site, { holdVisitorNotes: false })).status, 400);
    const [row] = await rowsOf(
      site.world.database,
      `SELECT hold_visitor_notes, visitor_edit_others FROM sites WHERE id = '${site.site}'`,
    );
    assert.deepEqual(row, { hold_visitor_notes: true, visitor_edit_others: 'while-open' });
    // Every right closed with it: taken.
    const closed = await settings(site, {
      holdVisitorNotes: false,
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
    });
    assert.equal(closed.status, 201, JSON.stringify(closed.body));
  });

  it('refuses a value the console does not send', async () => {
    const site = await aVisitorSite();
    for (const visitorOthers of [
      'while-open',
      [],
      null,
      { edit: 'allowed' },
      { edit: true },
      { close: 'while-open' },
    ]) {
      const refused = await settings(site, { holdVisitorNotes: true, visitorOthers });
      assert.equal(refused.status, 400, JSON.stringify(visitorOthers));
      assert.deepEqual(refused.body, { error: 'invalid-visitor-others' });
    }
  });
});

describe('a visitor reads what they may do to the notes of others (FRU-707)', () => {
  it('offers the open note of another visitor, never a note of a member, nor their own beyond their rights', async () => {
    const site = await aCollaborateSite();

    const read = await site.read({ key: KEY_B });
    const theirs = read.get('vc_1');
    assert.equal(theirs?.mine, undefined);
    assert.equal(theirs?.editable, true);
    assert.equal(theirs?.withdrawable, true);
    assert.equal(theirs?.canSetStatus, true);
    // The text of before is kept for the team, whatever « Keep every version » says.
    assert.equal(theirs?.versionsKept, true);
    const member = read.get('vc_m');
    assert.deepEqual([member?.editable, member?.withdrawable, member?.canSetStatus], [undefined, undefined, undefined]);
    // Their own note: their own rights, and no status.
    const own = (await site.read({ key: KEY_A })).get('vc_1');
    assert.deepEqual([own?.mine, own?.editable, own?.canSetStatus], [true, true, undefined]);
    // No key: no visitor the worker knows, nothing offered.
    const nobody = (await site.read({})).get('vc_1');
    assert.deepEqual([nobody?.editable, nobody?.withdrawable, nobody?.canSetStatus], [undefined, undefined, undefined]);
  });

  it('offers each right on its own, and none on a note done or closed', async () => {
    const site = await aCollaborateSite({ edit: 'never', delete: 'never', status: 'while-open' });
    const theirs = (await site.read({ key: KEY_B })).get('vc_1');
    assert.deepEqual([theirs?.editable, theirs?.withdrawable, theirs?.canSetStatus], [undefined, undefined, true]);

    await site.moveTo(site.issue, 'closed');
    const closed = (await site.read({ key: KEY_B })).get('vc_1');
    assert.equal(closed?.canSetStatus, undefined);
  });

  it('offers nothing once the site no longer holds the notes of its visitors, whatever its rights say', async () => {
    const site = await aCollaborateSite();
    // As a row of before the check of the console could hold it.
    await rowsOf(site.world.database, `UPDATE sites SET hold_visitor_notes = false WHERE id = '${site.site}'`);

    const theirs = (await site.read({ key: KEY_B })).get('vc_1');
    assert.deepEqual([theirs?.editable, theirs?.withdrawable, theirs?.canSetStatus], [undefined, undefined, undefined]);
    assert.equal((await site.edit(site.issue, 'Not now', { key: KEY_B })).status, 403);
    assert.equal((await site.withdraw(site.issue, { key: KEY_B })).status, 403);
    // As on any site that lets no visitor change a status: the route names nobody.
    assert.equal((await statusOf(site, site.issue, 'own:closed', { key: KEY_B })).status, 401);
    assert.equal(await textOf(site, 'vc_1'), 'The button is too small.');
  });
});

describe('a visitor edits the open note of another visitor (FRU-707)', () => {
  it('replaces the text, says « a visitor » in the reply, and keeps the text of before for a member', async () => {
    const site = await aCollaborateSite();

    const edited = await site.edit(site.issue, 'The button of the Latte is too small', { key: KEY_B });

    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(await textOf(site, 'vc_1'), 'The button of the Latte is too small');
    // Never the name the note was sent with: that is the other visitor's.
    assert.doesNotMatch(edited.body.comment.body, /Camille/u);
    // Kept on a site that keeps no version, by « a visitor » and nothing more.
    assert.deepEqual(await versionsOf(site, 'vc_1'), [
      {
        id: (await versionsOf(site, 'vc_1'))[0]?.id,
        kind: 'edit',
        text: 'The button is too small.',
        status: null,
        author_kind: 'visitor',
        author_account_id: null,
      },
    ]);
  });

  it('refuses a note of a member, a note done or closed, and a site that does not let a visitor edit it', async () => {
    const member = await aCollaborateSite();
    const onMember = await member.edit(member.member, 'Not theirs', { key: KEY_B });
    assert.deepEqual([onMember.status, onMember.body], [403, { error: 'not-allowed' }]);
    assert.equal(await textOf(member, 'vc_m'), 'The team wrote this one.');

    const closed = await aCollaborateSite();
    await closed.moveTo(closed.issue, 'closed');
    assert.equal((await closed.edit(closed.issue, 'Too late', { key: KEY_B })).status, 409);

    const statusOnly = await aCollaborateSite({ status: 'while-open' });
    assert.equal((await statusOnly.edit(statusOnly.issue, 'No right', { key: KEY_B })).status, 403);
    assert.equal(await textOf(statusOnly, 'vc_1'), 'The button is too small.');
    assert.deepEqual(await versionsOf(statusOnly, 'vc_1'), []);
  });

  it('lets a member put the text of before back from the history', async () => {
    const site = await aCollaborateSite();
    await site.edit(site.issue, 'Rewritten by somebody else', { key: KEY_B });
    const [version] = await versionsOf(site, 'vc_1');

    const put = await putBack(site, 'vc_1', String(version?.id));

    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body, { text: 'The button is too small.' });
    assert.equal(await textOf(site, 'vc_1'), 'The button is too small.');
    assert.equal((await site.read({ key: KEY_A })).get('vc_1')?.note.text, 'The button is too small.');
    // A version of another note is none of this one.
    assert.equal((await putBack(site, 'vc_m', String(version?.id))).status, 404);
  });
});

describe('a visitor deletes the open note of another visitor (FRU-707)', () => {
  it('takes it off the page, closed and kept, and a member restores it', async () => {
    const site = await aCollaborateSite();

    const deleted = await site.withdraw(site.issue, { key: KEY_B });

    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.stage, 'closed');
    assert.doesNotMatch(deleted.body.comment.body, /Camille/u);
    for (const who of [{ key: KEY_A }, { key: KEY_B }, {}]) assert.equal((await site.read(who)).has('vc_1'), false);
    assert.deepEqual(
      (await versionsOf(site, 'vc_1')).map((row) => [row.kind, row.author_kind]),
      [['delete', 'visitor']],
    );

    const restored = await callOn(
      site.world,
      'POST',
      `/console/workspaces/${site.workspace}/notes/${noteIdOf(site.site, 'vc_1')}/restore`,
      { token: site.alice.token },
    );
    assert.equal(restored.status, 204);
    assert.equal((await site.read({ key: KEY_B })).has('vc_1'), true);
  });

  it('refuses a note of a member', async () => {
    const site = await aCollaborateSite();
    assert.equal((await site.withdraw(site.member, { key: KEY_B })).status, 403);
    assert.equal((await site.read({})).has('vc_m'), true);
  });
});

describe('a visitor changes the status of the open note of another visitor (FRU-707)', () => {
  it('moves it, keeps the status of before, and a member puts it back from the history', async () => {
    const site = await aCollaborateSite();

    const set = await statusOf(site, site.issue, 'own:progress', { key: KEY_B });

    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(set.body, { status: 'own:progress', stage: 'progress' });
    assert.equal((await site.read({ key: KEY_B })).get('vc_1')?.stage, 'progress');
    const [version] = await versionsOf(site, 'vc_1');
    assert.deepEqual(
      [version?.kind, version?.status, version?.author_kind, version?.author_account_id],
      ['status', 'own:new', 'visitor', null],
    );

    const put = await putBack(site, 'vc_1', String(version?.id));
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal((await site.read({ key: KEY_B })).get('vc_1')?.stage, 'new');
  });

  it('keeps no version when a member closes the note between the read and the write', async () => {
    // The store closes the note first, as a member in the console would a moment before the write.
    const site = await aCollaborateSite(EVERY_RIGHT, false, undefined, (world) => {
      const store = createPostgresNoteStore(world.database);
      const setStatus = store.setStatus as NonNullable<NoteStore['setStatus']>;

      return {
        ...store,
        setStatus: async (target, status, client, whileOpen) => {
          await rowsOf(world.database, `UPDATE notes SET stage = 'closed' WHERE stage = 'new'`);

          return setStatus(target, status, client, whileOpen);
        },
      };
    });

    const set = await statusOf(site, site.issue, 'own:progress', { key: KEY_B });

    assert.deepEqual([set.status, set.body.error], [409, 'status-changed']);
    assert.deepEqual(await versionsOf(site, 'vc_1'), []);
  });

  it('puts the status back with the rights of the status route: a plain member who may not move it is refused', async () => {
    const site = await aCollaborateSite();
    assert.equal((await statusOf(site, site.issue, 'own:progress', { key: KEY_B })).status, 200);
    const [version] = await versionsOf(site, 'vc_1');

    // Dana is a plain member of the workspace: she sees the tracker, she does not manage the sites.
    const dana = await signInTo(site.world, 'dana@acme.dev');
    await memberOf(site.world, site.workspace, dana.id, 'member');

    const byDana = await putBack(site, 'vc_1', String(version?.id), dana.token);

    assert.deepEqual([byDana.status, byDana.body.error], [403, 'not-allowed']);
    assert.equal((await site.read({ key: KEY_B })).get('vc_1')?.stage, 'progress');
    // The owner manages the sites: the status of before comes back.
    assert.equal((await putBack(site, 'vc_1', String(version?.id))).status, 200);
  });

  it('closes it, and then it is the team’s: no visitor moves it again', async () => {
    const site = await aCollaborateSite();
    assert.equal((await statusOf(site, site.issue, 'own:closed', { key: KEY_B })).status, 200);

    const again = await statusOf(site, site.issue, 'own:new', { key: KEY_B });
    assert.deepEqual([again.status, again.body.error], [409, 'not-open']);
  });

  it('refuses their own note, a note of a member, no key, and names nobody on a site that does not let a visitor do it', async () => {
    const site = await aCollaborateSite();
    assert.deepEqual((await statusOf(site, site.issue, 'own:closed', { key: KEY_A })).body, { error: 'not-allowed' });
    assert.equal((await statusOf(site, site.member, 'own:closed', { key: KEY_B })).status, 403);
    assert.equal((await statusOf(site, site.issue, 'own:closed', {})).status, 401);

    const editOnly = await aCollaborateSite({ edit: 'while-open' });
    assert.equal((await statusOf(editOnly, editOnly.issue, 'own:closed', { key: KEY_B })).status, 401);
    for (const each of [site, editOnly]) {
      assert.deepEqual(
        (await rowsOf(each.world.database, 'SELECT stage FROM notes ORDER BY id')).map((row) => row.stage),
        ['new', 'new'],
      );
    }
  });
});

describe('the guards of « On notes of others », each planted out (FRU-707)', () => {
  type Check = (site: Awaited<ReturnType<typeof aCollaborateSite>>) => Promise<boolean>;
  const PLANTS: readonly {
    guard: string;
    file: string;
    from: string;
    to: string;
    /** The rights of the site of the case: every one when absent. */
    rights?: Record<string, string>;
    holds: Check;
  }[] = [
    {
      guard: 'a closed right to edit the notes of others lets no visitor edit them',
      file: 'visitor-key.ts',
      from: "if (action === 'edit') return rights?.edit === 'while-open';",
      to: "if (action === 'edit') return true;",
      rights: { status: 'while-open' },
      holds: async ({ edit, issue }) => (await edit(issue, 'No right', { key: KEY_B })).status === 403,
    },
    {
      guard: 'a closed right to delete the notes of others lets no visitor delete them',
      file: 'visitor-key.ts',
      from: "return (action === 'withdraw' ? rights?.delete : rights?.status) === 'while-open';",
      to: 'return true;',
      rights: { edit: 'while-open' },
      holds: async ({ withdraw, issue }) => (await withdraw(issue, { key: KEY_B })).status === 403,
    },
    {
      guard: 'a visitor never edits the note of a member',
      file: 'edit-routes.ts',
      from: "caller.kind === 'visitor' && isVisitorAuthor(author) && may(",
      to: "caller.kind === 'visitor' && may(",
      holds: async ({ edit, member }) => (await edit(member, 'Not theirs', { key: KEY_B })).status === 403,
    },
    {
      guard: 'a visitor is never offered the note of a member',
      file: 'app.ts',
      from: 'isVisitorAuthor(author) && open.has(note)',
      to: 'open.has(note)',
      holds: async ({ read }) => (await read({ key: KEY_B })).get('vc_m')?.editable === undefined,
    },
    {
      guard: 'the edit of the note of another visitor keeps the text of before on every site',
      file: 'edit-routes.ts',
      from: "(target?.keepNoteVersions === true || whose === 'others') && text !== found.note.text",
      to: 'target?.keepNoteVersions === true && text !== found.note.text',
      holds: async (site) => {
        await site.edit(site.issue, 'Another text', { key: KEY_B });

        return (await versionsOf(site, 'vc_1')).length === 1;
      },
    },
  ];

  for (const plant of PLANTS) {
    it(`sees « ${plant.guard} » go when it is taken out`, async () => {
      const rights = plant.rights ?? EVERY_RIGHT;
      assert.equal(
        await plant.holds(await aCollaborateSite(rights)),
        true,
        'the control: the real module holds the guard',
      );

      const mutant = await mutatedModule(plant.file, { from: plant.from, to: plant.to });
      try {
        const handle = mutant.module.handleRequest as Handle;
        assert.equal(await plant.holds(await aCollaborateSite(rights, false, handle)), false, plant.guard);
      } finally {
        mutant.remove();
      }
    });
  }
});

describe('visitorMay on the notes of others (FRU-707)', () => {
  const EVERY = { edit: 'while-open', delete: 'while-open', status: 'while-open' } as const;

  it('reads « Hold new visitor notes » again, beside clientOf: a right without it opens nothing', () => {
    // The hold is checked twice: `clientOf` gives no right without it, and `visitorMay` reads it again.
    // Only this one reaches a client that would come with rights and no hold, so it is held here.
    for (const action of ['edit', 'withdraw', 'status'] as const) {
      assert.equal(visitorMay({ holdVisitorNotes: true, visitorOthers: EVERY }, action, 'others'), true, action);
      assert.equal(visitorMay({ visitorOthers: EVERY }, action, 'others'), false, action);
      assert.equal(visitorMay({ holdVisitorNotes: true }, action, 'others'), false, action);
    }
  });

  it('reads each right on its own, and gives no visitor the status of a note of their own', () => {
    const only = (right: 'edit' | 'delete' | 'status') => ({
      holdVisitorNotes: true as const,
      visitorOthers: { edit: 'never', delete: 'never', status: 'never', [right]: 'while-open' } as const,
    });
    assert.deepEqual(
      (['edit', 'delete', 'status'] as const).map((right) =>
        (['edit', 'withdraw', 'status'] as const).map((action) => visitorMay(only(right), action, 'others')),
      ),
      [
        [true, false, false],
        [false, true, false],
        [false, false, true],
      ],
    );
    assert.equal(visitorMay({ visitorEdit: 'while-open', visitorDelete: 'while-open' }, 'status'), false);
  });
});
