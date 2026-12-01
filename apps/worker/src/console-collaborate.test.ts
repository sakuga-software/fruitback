import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { callOn } from './console-world.fixture.ts';
import { rowsOf } from './postgres.fixture.ts';
import { ORIGIN, aVisitorSite } from './visitor-site.fixture.ts';

/**
 * « On notes of others » of the tab « Access » in the console API (FRU-707): `visitorOthers` of
 * `POST …/sites`, each right on its own, only on a site that holds the notes of its visitors. The
 * routes that read these rights are in `visitor-collaborate.test.ts`.
 */

/** Every right of « On notes of others » open. */
const EVERY_RIGHT = { edit: 'while-open', delete: 'while-open', status: 'while-open' } as const;

type Site = Awaited<ReturnType<typeof aVisitorSite>>;

/** `POST …/sites` of the console, by the owner, with the fields of the tab « Access ». */
async function settings(site: Site, fields: Record<string, unknown>) {
  const answer = await callOn(site.world, 'POST', `/console/workspaces/${site.workspace}/sites`, {
    token: site.alice.token,
    body: { url: ORIGIN, visibility: 'everyone', writers: 'anyone', ...fields },
  });

  return { status: answer.status, body: (await answer.json()) as Record<string, any> };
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
