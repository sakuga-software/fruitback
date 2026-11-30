import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { createPostgresAccountStore } from './accounts-postgres.ts';
import { DATABASES, databasesOfACase } from './auth.fixture.ts';
import { migrationsThrough, rowsOf } from './postgres.fixture.ts';
import { migrate } from './postgres-migrate.ts';

/**
 * `0067_sites_task_defaults` (FRU-751) on a database that holds a site already. The site of before has
 * no default: its notes arrive as they did, in `new`, with nobody, no priority and no label.
 */

const { opening } = databasesOfACase();

for (const { label, open, skip } of DATABASES) {
  describe(`the defaults of a task of a site, on ${label} (FRU-751)`, { skip: skip !== false }, () => {
    it('gives the site of before no default', async () => {
      const database = await opening(open);
      await migrate(database, migrationsThrough('0066_funnel_consent'));
      for (const statement of [
        `INSERT INTO organization (id, name, slug, "createdAt") VALUES ('ws_acme', 'Acme', 'ws_acme', now())`,
        `INSERT INTO sites (id, workspace_id, origin, visibility, writers, created_at) VALUES
           ('site_acme', 'ws_acme', 'https://acme.dev', 'members', 'members', 1)`,
      ]) {
        await rowsOf(database, statement);
      }

      await migrate(database);

      assert.deepEqual(await rowsOf(database, 'SELECT id, task_defaults FROM sites'), [
        { id: 'site_acme', task_defaults: null },
      ]);
      assert.deepEqual(await createPostgresAccountStore(database).siteTaskDefaults('ws_acme', 'site_acme'), {
        defaults: {},
        gone: [],
      });
    });
  });
}
