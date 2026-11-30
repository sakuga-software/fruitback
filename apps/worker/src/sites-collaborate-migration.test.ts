import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { createPostgresAccountStore } from './accounts-postgres.ts';
import { DATABASES, databasesOfACase } from './auth.fixture.ts';
import { migrationsThrough, rowsOf } from './postgres.fixture.ts';
import { migrate } from './postgres-migrate.ts';

/**
 * `0068_sites_collaborate` (FRU-707) on a database that holds a site already. The site of before lets no
 * visitor act on the note of another visitor: every right of « On notes of others » is `never`, so no
 * site changes. A version of before names no status.
 */

const { opening } = databasesOfACase();

for (const { label, open, skip } of DATABASES) {
  describe(`the rights of a visitor on the notes of others, on ${label} (FRU-707)`, { skip: skip !== false }, () => {
    it('closes every right of the site of before, and of a new site', async () => {
      const database = await opening(open);
      await migrate(database, migrationsThrough('0067_sites_task_defaults'));
      for (const statement of [
        `INSERT INTO organization (id, name, slug, "createdAt") VALUES ('ws_acme', 'Acme', 'ws_acme', now())`,
        `INSERT INTO sites (id, workspace_id, origin, visibility, writers, hold_visitor_notes, created_at) VALUES
           ('site_acme', 'ws_acme', 'https://acme.dev', 'everyone', 'anyone', true, 1)`,
      ]) {
        await rowsOf(database, statement);
      }

      await migrate(database);

      assert.deepEqual(
        await rowsOf(
          database,
          'SELECT id, visitor_edit_others, visitor_delete_others, visitor_status_others FROM sites',
        ),
        [
          {
            id: 'site_acme',
            visitor_edit_others: 'never',
            visitor_delete_others: 'never',
            visitor_status_others: 'never',
          },
        ],
      );
      const accounts = createPostgresAccountStore(database);
      assert.deepEqual((await accounts.site('ws_acme', 'site_acme'))?.visitorOthers, {
        edit: 'never',
        delete: 'never',
        status: 'never',
      });
      const made = await accounts.addSite('ws_acme', { origin: 'https://beta.acme.dev', visibility: 'everyone' });
      assert.deepEqual(made.visitorOthers, { edit: 'never', delete: 'never', status: 'never' });
    });
  });
}
