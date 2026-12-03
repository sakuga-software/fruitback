import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { sweepAndForget } from './deleted-notes.ts';
import { DEMO_NOTE_KEEP_MS } from './demo-site.ts';
import { createPostgresDemoNotes } from './demo-site-postgres.ts';
import { envWith } from './auth-worker.fixture.ts';
import { readConfig } from './env.ts';
import { rowsOf } from './postgres.fixture.ts';
import { type Handle, KEY_A, KEY_B, ORIGIN, aVisitorSite } from './visitor-site.fixture.ts';
import { mutatedModule } from './conformance.fixture.ts';
import { type World, callOn } from './console-world.fixture.ts';

/**
 * The demo site of the landing (FRU-645): the site `FRUITBACK_DEMO_SITE` names. A reader sees only the
 * notes of their own browser there, and its notes go one hour after they are written. Each read goes
 * through `handleRequest`, on PostgreSQL (PGlite); the sweep is called as the timer of the worker calls it.
 */

const MINUTE = 60_000;

const count = async (world: World, sql: string) => Number((await rowsOf(world.database, sql))[0]?.count);

/** A note of each of two browsers, on a site that anybody reads and writes on. */
async function twoVisitors(demo: boolean) {
  const site = await aVisitorSite({ demo });
  const issueA = await site.send(site.noteOf('dn_a', 'The price is hard to read.'), { key: KEY_A });
  await site.send(site.noteOf('dn_b', 'Some text of a stranger.'), { key: KEY_B });

  return { ...site, issueA, demo: createPostgresDemoNotes(site.world.database) };
}

describe('the demo site of the landing (FRU-645)', () => {
  it('shows a reader the notes of their own browser only, and none to a reader with no key', async () => {
    const { read } = await twoVisitors(true);

    assert.deepEqual([...(await read({ key: KEY_A })).keys()], ['dn_a']);
    assert.deepEqual([...(await read({ key: KEY_B })).keys()], ['dn_b']);
    assert.deepEqual([...(await read()).keys()], []);
  });

  it('opens no right on the notes of others there, whatever the row of the site says (Kentō #d16cfa)', async () => {
    const asStranger = async (demo: boolean) => {
      const site = await aVisitorSite({ demo });
      const issue = await site.send(site.noteOf('dn_a', 'The price is hard to read.'), { key: KEY_A });
      // « Collaborate », as the console sets it: the notes of visitors held, and every right open.
      const set = await callOn(site.world, 'POST', `/console/workspaces/${site.workspace}/sites`, {
        token: site.alice.token,
        body: {
          url: ORIGIN,
          visibility: 'everyone',
          writers: 'anyone',
          holdVisitorNotes: true,
          visitorOthers: { edit: 'while-open', delete: 'while-open', status: 'while-open' },
        },
      });
      assert.equal(set.status, 201, await set.clone().text());

      return {
        edit: (await site.edit(issue, 'A stranger wrote this.', { key: KEY_B })).status,
        withdraw: (await site.withdraw(issue, { key: KEY_B })).status,
      };
    };

    // The control: on another site, the stranger edits and deletes the note of the first visitor.
    assert.deepEqual(await asStranger(false), { edit: 200, withdraw: 200 });
    const demo = await asStranger(true);
    assert.notEqual(demo.edit, 200, JSON.stringify(demo));
    assert.notEqual(demo.withdraw, 200, JSON.stringify(demo));
  });

  it('fails without the rule of the read (planted violation)', async () => {
    const mutant = await mutatedModule('feedback-routes.ts', {
      from: 'const shown = onlyTheirs(isDemoSite(config, clientId), all, own);',
      to: 'const shown = onlyTheirs(false, all, own);',
    });
    const site = await aVisitorSite({ demo: true, handle: mutant.module.handleRequest as Handle });
    await site.send(site.noteOf('dn_a', 'The price is hard to read.'), { key: KEY_A });
    await site.send(site.noteOf('dn_b', 'Some text of a stranger.'), { key: KEY_B });
    const read = [...(await site.read({ key: KEY_A })).keys()].sort();
    mutant.remove();

    // The rule taken out, a visitor reads the note of a stranger: the case above sees the rule.
    assert.deepEqual(read, ['dn_a', 'dn_b']);
  });

  it('shows every note on a site that is not the demo site', async () => {
    const { read } = await twoVisitors(false);

    assert.deepEqual([...(await read({ key: KEY_A })).keys()].sort(), ['dn_a', 'dn_b']);
    assert.deepEqual([...(await read()).keys()].sort(), ['dn_a', 'dn_b']);
  });

  it('erases its notes one hour after they are written: the note, its row of the index, its versions', async () => {
    const { world, site, issueA, edit, read, demo } = await twoVisitors(true);
    // An edit first, so that the note has a version that goes with it.
    assert.equal((await edit(issueA, 'The price of the Latte is hard to read.', { key: KEY_A })).status, 200);
    assert.equal(await count(world, 'SELECT count(*) AS count FROM note_versions'), 1);
    const now = Date.now();

    // Fifty-nine minutes on, they stay.
    assert.equal((await demo.sweep(site, now + 59 * MINUTE)).erased, 0);
    assert.equal(await count(world, `SELECT count(*) AS count FROM note_index WHERE site_id = '${site}'`), 2);

    const swept = await demo.sweep(site, now + DEMO_NOTE_KEEP_MS + MINUTE);

    assert.equal(swept.erased, 2);
    assert.equal(await count(world, `SELECT count(*) AS count FROM note_index WHERE site_id = '${site}'`), 0);
    assert.equal(await count(world, `SELECT count(*) AS count FROM notes WHERE client_id = '${site}'`), 0);
    assert.equal(await count(world, 'SELECT count(*) AS count FROM note_versions'), 0);
    assert.deepEqual([...(await read({ key: KEY_A })).keys()], []);
    assert.equal((await demo.sweep(site, now + DEMO_NOTE_KEEP_MS + MINUTE)).erased, 0);
  });

  it('erases no note of another site, however old', async () => {
    const other = await twoVisitors(false);
    const { world, site } = other;

    assert.equal((await other.demo.sweep('site_of_the_demo', Date.now() + 2 * DEMO_NOTE_KEEP_MS)).erased, 0);
    assert.equal(await count(world, `SELECT count(*) AS count FROM note_index WHERE site_id = '${site}'`), 2);
    assert.equal(await count(world, `SELECT count(*) AS count FROM notes WHERE client_id = '${site}'`), 2);
  });

  it('drops the cached read of the page of a note it erased, so its pin never shows again', async () => {
    const { world, site, read, demo } = await twoVisitors(true);
    // A read before the sweep: the page is cached with the note.
    assert.deepEqual([...(await read({ key: KEY_A })).keys()], ['dn_a']);

    const erased = await sweepAndForget(
      { sweep: (at) => demo.sweep(site, at) },
      world.context.kv,
      Date.now() + DEMO_NOTE_KEEP_MS + MINUTE,
    );

    assert.equal(erased, 2);
    assert.deepEqual([...(await read({ key: KEY_A })).keys()], []);
  });

  it('erases the words of a note of a tracker and hides its issue, and the notes that wait for a member', async () => {
    const { world, workspace, site, demo } = await twoVisitors(true);
    // A note sent to a connector removed since: a tracker holds it, and the worker keeps no row of it.
    await rowsOf(
      world.database,
      `INSERT INTO note_index (site_id, note_id, workspace_id, page_url, excerpt, stage, author_kind, author_visitor, selector, place, created_at, checked_at)
         VALUES ('${site}', 'dn_t', '${workspace}', 'https://acme.dev/pricing', 'Sent to a tracker.', 'new', 'visitor', 'digest-of-a-test-key', '.buy', 'connector', 1, 1)`,
    );
    await rowsOf(
      world.database,
      `INSERT INTO held_notes (site_id, note_id, workspace_id, payload, held_at) VALUES ('${site}', 'dn_h', '${workspace}', '{}', 1)`,
    );

    assert.equal((await demo.sweep(site, Date.now() + DEMO_NOTE_KEEP_MS + MINUTE)).erased, 4);

    const [row] = await rowsOf(
      world.database,
      `SELECT excerpt, author_visitor, selector, removed_at, erased_at FROM note_index WHERE note_id = 'dn_t'`,
    );
    assert.equal(row?.excerpt, '');
    assert.equal(row?.author_visitor, null);
    assert.equal(row?.selector, null);
    assert.notEqual(row?.removed_at, null);
    assert.notEqual(row?.erased_at, null);
    assert.equal(await count(world, `SELECT count(*) AS count FROM held_notes WHERE site_id = '${site}'`), 0);
    // Erased once: the next pass leaves it.
    assert.equal((await demo.sweep(site, Date.now() + DEMO_NOTE_KEEP_MS + MINUTE)).erased, 0);
  });
});

describe('FRUITBACK_DEMO_SITE (FRU-645)', () => {
  it('names one site, and none when it is empty', () => {
    const named = readConfig(envWith({ FRUITBACK_DEMO_SITE: ' site_0123456789abcdef0123 ' }));
    const empty = readConfig(envWith({ FRUITBACK_DEMO_SITE: '' }));

    assert.equal(named.ok && named.config.demoSite, 'site_0123456789abcdef0123');
    assert.equal(empty.ok && empty.config.demoSite, undefined);
  });

  it('refuses at boot a value that is not the id of one site', () => {
    for (const value of ['site_a,site_b', 'site a', 'site_a;DROP']) {
      const refused = readConfig(envWith({ FRUITBACK_DEMO_SITE: value }));

      assert.deepEqual(
        refused,
        { ok: false, missing: ['FRUITBACK_DEMO_SITE (the id of one site, as the console gives it: site_…)'] },
        value,
      );
    }
  });
});
