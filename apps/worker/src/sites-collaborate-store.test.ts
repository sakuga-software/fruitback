import assert from 'node:assert/strict';
import { world } from './account-conformance.fixture.ts';
import type { AccountStore } from './accounts.ts';
import { createPostgresAccountStore } from './accounts-postgres.ts';
import {
  type Cases,
  type Subject,
  type Violation,
  describeConformance,
  describeControls,
  mutatedModule,
} from './conformance.fixture.ts';
import type { Database } from './postgres.ts';
import {
  NO_REAL_POSTGRES,
  PGLITE_ELSEWHERE,
  createMigratedPgliteDatabase,
  createMigratedRealDatabase,
  onDatabase,
} from './postgres.fixture.ts';

/**
 * « On notes of others » in the account store (FRU-707): `sites.visitor_{edit,delete,status}_others`.
 * A case of the account store, kept out of `account-conformance.fixture.ts` so that it reads alone.
 * It runs on PGlite and on a real server, as the conformance suite does, and on stores that break one
 * rule each, which it must catch.
 */
const collaborateCases: Cases<AccountStore> = (it) => {
  it('keeps each right of a visitor on the notes of others on its own, and serves them only where the notes of visitors are held (FRU-707)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';
    const none = { edit: 'never', delete: 'never', status: 'never' } as const;

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.deepEqual(made.visitorOthers, none);
    const set = await store.addSite(workspace.id, {
      origin,
      visibility: 'everyone',
      holdVisitorNotes: true,
      visitorOthers: { edit: 'while-open', status: 'while-open' },
    });
    const opened = { edit: 'while-open', delete: 'never', status: 'while-open' };
    assert.deepEqual(set.visitorOthers, opened);
    // A caller that names none (a console of before, the extension) changes none; a right named alone changes alone.
    assert.deepEqual((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).visitorOthers, opened);
    const one = await store.addSite(workspace.id, {
      origin,
      visibility: 'everyone',
      visitorOthers: { edit: 'never', delete: 'while-open' },
    });
    const changed = { edit: 'never', delete: 'while-open', status: 'while-open' };
    assert.deepEqual(one.visitorOthers, changed);
    assert.deepEqual((await store.site(workspace.id, made.id))?.visitorOthers, changed);
    assert.deepEqual((await store.clientMap())[made.id]?.visitorOthers, changed);

    // Without « Hold new visitor notes », or where only members write, the routes are told nothing.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', holdVisitorNotes: false });
    assert.equal((await store.clientMap())[made.id]?.visitorOthers, undefined);
    await store.addSite(workspace.id, { origin, visibility: 'everyone', holdVisitorNotes: true, writers: 'members' });
    assert.equal((await store.clientMap())[made.id]?.visitorOthers, undefined);
    // Every right closed: nothing to tell either.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone', visitorOthers: none });
    assert.equal((await store.client(made.id))?.visitorOthers, undefined);
  });
};

const PGLITE = onDatabase(
  'the PostgreSQL account store, on PGlite',
  'createPostgresAccountStore',
  createMigratedPgliteDatabase,
  createPostgresAccountStore,
  PGLITE_ELSEWHERE,
);

const SUBJECTS: Subject<AccountStore>[] = [
  PGLITE,
  onDatabase(
    'the PostgreSQL account store, on a real server',
    'createPostgresAccountStore',
    createMigratedRealDatabase,
    createPostgresAccountStore,
    NO_REAL_POSTGRES,
  ),
];

for (const subject of SUBJECTS) describeConformance('AccountStore « On notes of others »', collaborateCases, subject);

const CASE =
  'keeps each right of a visitor on the notes of others on its own, and serves them only where the notes of visitors are held (FRU-707)';

/** One change to `accounts-postgres.ts` for each rule: the case must fail. */
const VIOLATIONS: Violation<AccountStore>[] = [
  {
    breaks: CASE,
    by: 'opens every right on the notes of others of a new site',
    replace: {
      from: "visitor_status_others: visitorOthers?.status ?? 'never',",
      to: "visitor_status_others: visitorOthers?.status ?? 'while-open',",
    },
  },
  {
    breaks: CASE,
    by: 'never changes what a visitor may delete of the notes of others on a site that exists',
    replace: {
      from: '...(visitorOthers?.delete === undefined ? {} : { visitor_delete_others: visitorOthers.delete }),',
      to: '',
    },
  },
];

describeControls('AccountStore « On notes of others »', collaborateCases, VIOLATIONS, PGLITE, async (change) => {
  const mutant = await mutatedModule('accounts-postgres.ts', change);
  let database: Database | undefined;

  return {
    factory: 'createPostgresAccountStore',
    label: 'a changed PostgreSQL account store',
    async open() {
      database = await createMigratedPgliteDatabase();
      const create = mutant.module.createPostgresAccountStore as (database: Database) => AccountStore;

      return create(database);
    },
    async close() {
      await database?.close();
      database = undefined;
      mutant.remove();
    },
  };
});
