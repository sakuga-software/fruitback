import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connectorSettingsOf } from './account-rows.ts';
import {
  ACTIONS,
  type Action,
  DEFAULT_CONNECTOR_SETTINGS,
  ROLES,
  type Role,
  can,
  clientOf,
  normalizeEmail,
  siteOrigin,
} from './accounts.ts';
import { readExposureNotice } from './clients.ts';
import { WORKER, type World, callOn, signInTo, worlds } from './console-world.fixture.ts';
import { readConfig } from './env.ts';
import { createPairing, redeemPairing } from './session.ts';
import { handleRequest } from './app.ts';

describe('the rights of each role (FRU-96)', () => {
  const expected: Record<Role, readonly Action[]> = {
    owner: [
      'read-feedback',
      'see-tracker',
      'read-members',
      'manage-sites',
      'manage-members',
      'manage-workspace',
      'delete-workspace',
    ],
    admin: ['read-feedback', 'see-tracker', 'read-members', 'manage-sites', 'manage-members', 'manage-workspace'],
    member: ['read-feedback', 'see-tracker', 'read-members'],
    guest: ['read-feedback'],
  };

  for (const role of ROLES) {
    it(`gives ${role} exactly what the design gives it`, () => {
      assert.deepEqual(
        ACTIONS.filter((action) => can(role, action)),
        expected[role],
      );
    });
  }

  it('never shows the tracker to a guest, and lets only the owner delete', () => {
    assert.equal(can('guest', 'see-tracker'), false);
    assert.deepEqual(
      ROLES.filter((role) => can(role, 'delete-workspace')),
      ['owner'],
    );
  });
});

describe('the words people paste', () => {
  it('keeps the origin of a pasted address, and refuses what is not a site', () => {
    assert.equal(siteOrigin('  https://staging.acme.dev/pricing?tab=1#top '), 'https://staging.acme.dev');
    assert.equal(siteOrigin('http://localhost:5173/'), 'http://localhost:5173');
    assert.equal(siteOrigin('ftp://acme.dev'), undefined);
    assert.equal(siteOrigin('https://user:pass@acme.dev'), undefined);
    assert.equal(siteOrigin('acme.dev'), undefined);
  });

  it('stores an address trimmed and in lower case, and refuses one that is not an address', () => {
    assert.equal(normalizeEmail('  Alice@Acme.DEV '), 'alice@acme.dev');
    assert.equal(normalizeEmail('alice'), undefined);
    assert.equal(normalizeEmail('alice @acme.dev'), undefined);
  });

  it('turns a site into a client of its workspace, read by members or by everyone', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visitorEdit: 'never' as const,
      visitorDelete: 'never' as const,
      visitorNotesPerHour: 0 as const,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    assert.deepEqual(clientOf({ ...site, visibility: 'members', writers: 'anyone' }), {
      workspace: 'ws_1',
      origins: ['https://acme.dev'],
      read: 'authenticated',
      write: 'public',
      visitorEdit: 'never',
      visitorDelete: 'never',
      // FRU-706: a site where anybody writes says how it recognises a visitor.
      visitorIdentity: 'browser',
    });
    assert.equal(clientOf({ ...site, visibility: 'everyone', writers: 'anyone' }).read, 'public');
  });

  it('closes the writes of a site whose notes are « Members only », whoever reads it (FRU-330, FRU-703)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visitorEdit: 'never' as const,
      visitorDelete: 'never' as const,
      visitorNotesPerHour: 0 as const,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    const table = (['members', 'everyone'] as const).flatMap((visibility) =>
      (['members', 'anyone'] as const).map((writers) => [
        visibility,
        writers,
        clientOf({ ...site, visibility, writers }).write,
      ]),
    );

    assert.deepEqual(table, [
      ['members', 'members', 'authenticated'],
      ['members', 'anyone', 'public'],
      // FRU-703: « Read only », everyone reads and only a member writes.
      ['everyone', 'members', 'authenticated'],
      ['everyone', 'anyone', 'public'],
    ]);
  });

  it('gives the routes what a visitor may do to a note of their own, only where a visitor writes (FRU-703)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visibility: 'everyone' as const,
      visitorNotesPerHour: 10 as const,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    const open = clientOf({ ...site, writers: 'anyone', visitorEdit: 'while-open', visitorDelete: 'never' });
    assert.equal(open.visitorEdit, 'while-open');
    assert.equal(open.visitorDelete, 'never');
    const closed = clientOf({ ...site, writers: 'members', visitorEdit: 'while-open', visitorDelete: 'while-open' });
    assert.equal('visitorEdit' in closed, false);
    assert.equal('visitorDelete' in closed, false);
  });

  it('gives the routes the notes a visitor leaves in an hour, only where a visitor writes and a limit is set (FRU-704)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visibility: 'everyone' as const,
      visitorEdit: 'while-open' as const,
      visitorDelete: 'while-open' as const,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    assert.equal(clientOf({ ...site, writers: 'anyone', visitorNotesPerHour: 10 }).visitorNotesPerHour, 10);
    // « No limit » is no field: the route counts nothing.
    assert.equal('visitorNotesPerHour' in clientOf({ ...site, writers: 'anyone', visitorNotesPerHour: 0 }), false);
    // A site of its members only has no visitor to count.
    assert.equal('visitorNotesPerHour' in clientOf({ ...site, writers: 'members', visitorNotesPerHour: 10 }), false);
  });

  it('tells the routes to hold the notes of visitors only where a visitor writes and the site holds them (FRU-704)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visibility: 'everyone' as const,
      visitorEdit: 'while-open' as const,
      visitorDelete: 'while-open' as const,
      visitorNotesPerHour: 10 as const,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    assert.equal(clientOf({ ...site, writers: 'anyone', holdVisitorNotes: true }).holdVisitorNotes, true);
    assert.equal('holdVisitorNotes' in clientOf({ ...site, writers: 'anyone', holdVisitorNotes: false }), false);
    assert.equal('holdVisitorNotes' in clientOf({ ...site, writers: 'members', holdVisitorNotes: true }), false);
  });

  it('gives the routes the sealed key of a site only where it signs its visitors and anybody writes (FRU-706)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visibility: 'everyone' as const,
      visitorEdit: 'while-open' as const,
      visitorDelete: 'while-open' as const,
      visitorNotesPerHour: 10 as const,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      identityKey: 'v1.sealed',
    };
    const signed = clientOf({ ...site, writers: 'anyone', visitorIdentity: 'signed' });
    assert.deepEqual([signed.visitorIdentity, signed.sealedIdentityKey], ['signed', 'v1.sealed']);
    // A site that stopped signing keeps its key in the row, and gives it to no route.
    const browser = clientOf({ ...site, writers: 'anyone', visitorIdentity: 'browser' });
    assert.deepEqual([browser.visitorIdentity, 'sealedIdentityKey' in browser], ['browser', false]);
    // « Signed by your site » with no key is the browser.
    const { identityKey: _key, ...keyless } = site;
    assert.equal(clientOf({ ...keyless, writers: 'anyone', visitorIdentity: 'signed' }).visitorIdentity, 'browser');
    // A site of its members only has no visitor: neither field.
    const closed = clientOf({ ...site, writers: 'members', visitorIdentity: 'signed' });
    assert.deepEqual(['visitorIdentity' in closed, 'sealedIdentityKey' in closed], [false, false]);
  });

  it('tells the routes to keep every version only where a visitor writes and the site keeps them (FRU-704)', () => {
    const site = {
      id: 'site_1',
      workspaceId: 'ws_1',
      origin: 'https://acme.dev',
      destinations: [],
      notifyDone: false,
      visibility: 'everyone' as const,
      visitorEdit: 'while-open' as const,
      visitorDelete: 'while-open' as const,
      visitorNotesPerHour: 10 as const,
      holdVisitorNotes: false,
      deletedNotesKeepDays: 30 as const,
      visitorOthers: { edit: 'never' as const, delete: 'never' as const, status: 'never' as const },
      visitorIdentity: 'browser' as const,
    };
    assert.equal(clientOf({ ...site, writers: 'anyone', keepNoteVersions: true }).keepNoteVersions, true);
    assert.equal('keepNoteVersions' in clientOf({ ...site, writers: 'anyone', keepNoteVersions: false }), false);
    assert.equal('keepNoteVersions' in clientOf({ ...site, writers: 'members', keepNoteVersions: true }), false);
  });
});

describe('a worker that reads its clients from the accounts (FRU-96)', () => {
  const envWith = worlds();

  function read(env: World, client: string, origin: string, token?: string): Promise<Response> {
    const url = encodeURIComponent(`${origin}/pricing`);

    return callOn(env, 'GET', `/feedback?url=${url}&client=${client}`, {
      origin,
      ...(token === undefined ? {} : { token }),
    });
  }

  async function sessionIn(env: World, account: string, workspace: string): Promise<string> {
    const { code } = await createPairing(env.sessions, { subject: account, workspace });
    const redeemed = await redeemPairing(env.sessions, code, env.env.FRUITBACK_IDENTITY_SECRET as string);
    assert.ok(redeemed.ok);

    return redeemed.session.accessToken;
  }

  it('serves a site the moment it is added, to the members of its workspace and to nobody else', async () => {
    const env = await envWith();
    const { accounts } = env;
    const alice = await signInTo(env, 'alice@acme.dev');
    const mallory = await signInTo(env, 'mallory@evil.dev');
    const acme = await accounts.createWorkspace('Acme', alice.id);
    const evil = await accounts.createWorkspace('Evil', mallory.id);

    assert.equal((await read(env, 'site_x', 'https://acme.dev')).status, 403, 'before: an origin nobody added');

    const site = await accounts.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'members' });

    assert.equal((await read(env, site.id, 'https://acme.dev', await sessionIn(env, alice.id, acme.id))).status, 200);
    assert.equal((await read(env, site.id, 'https://acme.dev', await sessionIn(env, mallory.id, evil.id))).status, 401);
    assert.equal((await read(env, site.id, 'https://acme.dev')).status, 401, 'members only: no token, no read');
  });

  it('answers everyone on a site its workspace opened to everyone', async () => {
    const env = await envWith();
    const { accounts } = env;
    const alice = await signInTo(env, 'alice@acme.dev');
    const acme = await accounts.createWorkspace('Acme', alice.id);
    const site = await accounts.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'everyone' });

    assert.equal((await read(env, site.id, 'https://acme.dev')).status, 200);
  });

  it('serves no client before a site exists, rather than every page to anybody', async () => {
    const env = await envWith({ env: { ALLOWED_ORIGINS: 'https://acme.dev' } });

    const response = await read(env, 'anything', 'https://acme.dev');
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'unknown-client' });
  });

  it('refuses a client map beside the accounts', async () => {
    const { env } = await envWith();
    assert.equal(readConfig(env).ok, true, 'the control: the same environment with no map');

    const both = readConfig({ ...env, FRUITBACK_CLIENTS: '{"acme":{"workspace":"ws"}}' });
    assert.ok(both.ok === false && both.missing.some((name) => name.startsWith('FRUITBACK_CLIENTS')));
  });

  it('says nothing of the sites on /health, which never opens a database', async () => {
    // Only the environment of the world is given: its address of a database has nothing behind it.
    const { env } = await envWith();
    const response = await handleRequest(new Request(`${WORKER}/health`), env, { clientIp: '192.0.2.250' });

    assert.deepEqual(await response.json(), { ok: true, store: 'memory' });
  });
});

describe('what the boot log says about who reads the pins (FRU-116)', () => {
  it('does not call a worker with accounts one public client', () => {
    const notice = readExposureNotice({ read: 'public', clients: undefined, accounts: true });

    assert.ok(notice !== undefined);
    assert.equal(notice.includes('read is public'), false);
    assert.equal(notice.includes('Set FRUITBACK_READ'), false, 'the advice does not apply to a site');
    assert.match(notice, /site by site/);
  });

  it('still names the open clients of a worker with no accounts, and says nothing when none is open', () => {
    assert.match(
      readExposureNotice({ read: 'public', clients: undefined, accounts: false }) ?? '',
      /read is public for <single client>/,
    );
    assert.match(
      readExposureNotice({ read: 'authenticated', clients: { acme: { read: 'public' }, zen: {} }, accounts: false }) ??
        '',
      /read is public for acme:/,
    );
    assert.equal(readExposureNotice({ read: 'authenticated', clients: undefined, accounts: false }), undefined);
  });

  it('is what the server prints, with the accounts of its configuration', () => {
    // `server.ts` has no test of its own: the cases above stay green with the call deleted.
    const server = readFileSync(new URL('./server.ts', import.meta.url), 'utf8');

    assert.match(server, /readExposureNotice\(\{[^}]*accounts: hasAccounts\(config\.config\)/s);
    assert.match(server, /console\.warn\(exposure\)/);
    assert.equal(server.includes('openReadClients('), false, 'the server holds no second copy of the rule');
  });
});

describe('the settings a row of a connector holds (FRU-102)', () => {
  it('keeps each exception that is one, and loses only the entry that is not', () => {
    const row = JSON.stringify({
      showComments: false,
      stages: { s_kept: 'done', s_broken: 'purple', 'not an id': 'todo' },
    });

    assert.deepEqual(connectorSettingsOf(row), { showComments: false, stages: { s_kept: 'done' } });
  });

  it('reads the defaults from a value that is not settings, field by field', () => {
    assert.deepEqual(connectorSettingsOf('not json'), DEFAULT_CONNECTOR_SETTINGS);
    assert.deepEqual(connectorSettingsOf(undefined), DEFAULT_CONNECTOR_SETTINGS);
    assert.deepEqual(connectorSettingsOf('{"showComments":"no","stages":{"s1":"todo"}}'), {
      showComments: true,
      stages: { s1: 'todo' },
    });
  });
});
