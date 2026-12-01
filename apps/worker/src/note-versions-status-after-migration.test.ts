import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { DATABASES, databasesOfACase } from './auth.fixture.ts';
import { createPostgresNoteVersions } from './note-versions-postgres.ts';
import { migrationsThrough, rowsOf } from './postgres.fixture.ts';
import { migrate } from './postgres-migrate.ts';

/**
 * `0070_note_versions_status_after` (FRU-771) on a database that holds a version of a status already.
 * The version of before does not say the status the visitor set: it reads with none, so « Put this
 * status back » refuses it rather than undo a status the team set since.
 */

const { opening } = databasesOfACase();

for (const { label, open, skip } of DATABASES) {
  describe(`the status a visitor set, on ${label} (FRU-771)`, { skip: skip !== false }, () => {
    it('reads a version of before with no status set, and keeps the one a new version names', async () => {
      const database = await opening(open);
      await migrate(database, migrationsThrough('0069_agent_run_keys'));
      for (const statement of [
        `INSERT INTO organization (id, name, slug, "createdAt") VALUES ('ws_acme', 'Acme', 'ws_acme', now())`,
        `INSERT INTO sites (id, workspace_id, origin, visibility, writers, created_at) VALUES
           ('site_acme', 'ws_acme', 'https://www.acme.dev', 'everyone', 'anyone', 1)`,
        `INSERT INTO note_index (site_id, note_id, workspace_id, page_url, excerpt, stage, author_kind, place, created_at, checked_at)
           VALUES ('site_acme', 'sd_1', 'ws_acme', 'https://www.acme.dev/', 'A note.', 'progress', 'visitor', 'fruitback', 1, 1)`,
        `INSERT INTO note_versions (id, site_id, note_id, workspace_id, kind, text, status, author_kind, author_account_id, at)
           VALUES ('ver_1', 'site_acme', 'sd_1', 'ws_acme', 'status', 'A note.', 'own:new', 'visitor', NULL, 2)`,
      ]) {
        await rowsOf(database, statement);
      }

      await migrate(database);

      assert.deepEqual(await rowsOf(database, 'SELECT id, status, status_after FROM note_versions'), [
        { id: 'ver_1', status: 'own:new', status_after: null },
      ]);
      const versions = createPostgresNoteVersions(database);
      await versions.keep({
        workspace: 'ws_acme',
        site: 'site_acme',
        note: 'sd_1',
        kind: 'status',
        text: 'A note.',
        status: 'own:progress',
        statusAfter: 'own:done',
        author: { kind: 'visitor' },
        at: 3,
      });
      assert.deepEqual(
        (await versions.list('ws_acme', 'site_acme', 'sd_1')).map((each) => [each.status, each.statusAfter]),
        [
          ['own:new', undefined],
          ['own:progress', 'own:done'],
        ],
      );
    });
  });
}
