import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  type Account,
  type AccountStore,
  DEFAULT_CONNECTOR_SETTINGS,
  AGENT_KEY_USE_STEP_MS,
  MAX_AGENT_KEYS,
  MAX_OAUTH_CLIENTS,
  MAX_SAVED_VIEWS,
  type NewAgentKey,
  type Workspace,
  destinationId,
} from './accounts.ts';
import { type Declare, pause } from './conformance.fixture.ts';
import { StoreError } from './store.ts';

/**
 * What every `AccountStore` promises, whatever holds the accounts (FRU-140).
 *
 * `account-conformance.test.ts` runs these cases on each implementation, and on stores that break one
 * rule each. A case reads the store through its interface only: what is true of one file format
 * stays in `accounts.test.ts`.
 */

const ALICE = { provider: 'email', subject: 'alice@acme.dev', email: 'alice@acme.dev' } as const;
const BOB = { provider: 'email', subject: 'bob@acme.dev', email: 'bob@acme.dev' } as const;

export async function world(store: AccountStore): Promise<{ alice: Account; workspace: Workspace }> {
  const alice = await store.signIn(ALICE);

  return { alice, workspace: await store.createWorkspace('Acme', alice.id) };
}

/** A second workspace, of another person. */
async function otherWorld(store: AccountStore): Promise<{ bob: Account; workspace: Workspace }> {
  const bob = await store.signIn(BOB);

  return { bob, workspace: await store.createWorkspace('Globex', bob.id) };
}

const iso = (time: number) => new Date(time).toISOString();

export function accountCases(it: Declare<AccountStore>): void {
  // --- People

  it('makes one account of two providers that prove the same address', async (store) => {
    const byLink = await store.signIn(ALICE);
    const byGitHub = await store.signIn({
      provider: 'github',
      subject: '4242',
      email: 'Alice@Acme.dev',
      name: 'Alice',
    });
    const again = await store.signIn({ provider: 'github', subject: '4242', email: 'alice@acme.dev' });

    assert.equal(byGitHub.id, byLink.id);
    assert.equal(again.id, byLink.id);
    assert.equal(byGitHub.name, 'Alice', 'a name the first sign-in did not have is kept');
    assert.deepEqual(again, { id: byLink.id, email: 'alice@acme.dev', name: 'Alice' });
  });

  it('keeps two addresses apart', async (store) => {
    const alice = await store.signIn(ALICE);
    const bob = await store.signIn(BOB);

    assert.notEqual(alice.id, bob.id);
    assert.equal(bob.email, 'bob@acme.dev');
  });

  it('makes one account of two sign-ins of one address at the same moment', async (store) => {
    const [byLink, byGitHub] = await Promise.all([
      store.signIn(ALICE),
      store.signIn({ provider: 'github', subject: '4242', email: 'alice@acme.dev' }),
    ]);
    const [once, twice] = await Promise.all([store.signIn(BOB), store.signIn(BOB)]);

    assert.equal(byGitHub.id, byLink.id);
    assert.equal(twice.id, once.id);
    assert.equal((await store.signIn(ALICE)).id, byLink.id);
  });

  it('refuses a sign-in whose address is not an address', async (store) => {
    await assert.rejects(store.signIn({ provider: 'github', subject: '4242', email: 'alice' }), StoreError);
  });

  it('answers the account of an id, and nothing for an id nobody has', async (store) => {
    const alice = await store.signIn({ ...ALICE, name: 'Alice' });

    assert.deepEqual(await store.account(alice.id), { id: alice.id, email: 'alice@acme.dev', name: 'Alice' });
    assert.equal(await store.account('acc_nobody'), undefined);
  });

  it('keeps the language of the first sign-in until the person chooses another', async (store) => {
    const first = await store.signIn({ ...ALICE, locale: 'fr-FR' });
    const borrowed = await store.signIn({ ...ALICE, locale: 'en-US' });

    assert.equal(first.locale, 'fr-FR');
    assert.equal(borrowed.locale, 'fr-FR', 'a sign-in from another browser changed the language');
    assert.equal(await store.localeOf(' Alice@Acme.dev '), 'fr-FR');
    assert.equal(await store.localeOf('nobody@acme.dev'), undefined);

    await store.setLocale(first.id, 'de');
    assert.equal((await store.account(first.id))?.locale, 'de');
    assert.equal((await store.signIn({ ...ALICE, locale: 'en-US' })).locale, 'de');

    // Nobody chose any more: the next sign-in gives its language, as the first one did.
    await store.setLocale(first.id, undefined);
    assert.equal(await store.localeOf('alice@acme.dev'), undefined);
    assert.equal((await store.signIn({ ...ALICE, locale: 'en-US' })).locale, 'en-US');
  });

  it('keeps the appearance a person chose with their account alone, and a sign-in keeps it (FRU-716)', async (store) => {
    const alice = await store.signIn(ALICE);
    const bob = await store.signIn(BOB);
    const dark = {
      mode: 'dark',
      light: 'slate',
      dark: 'graphite',
      sidebar: 'ink',
      accent: 'blue',
      density: 'comfortable',
      radius: 0,
      fontSize: 12,
    } as const;
    assert.equal(await store.appearanceOf(alice.id), undefined);

    await store.setAppearance(alice.id, dark);
    assert.deepEqual(await store.appearanceOf(alice.id), dark);
    assert.equal(await store.appearanceOf(bob.id), undefined);
    // No other read of the account carries it: `/console/me` asks for it alone.
    assert.equal('appearance' in ((await store.account(alice.id)) ?? {}), false);
    await store.signIn(ALICE);
    assert.deepEqual(await store.appearanceOf(alice.id), dark, 'a sign-in from another browser changed it');

    await store.setAppearance(alice.id, undefined);
    assert.equal(await store.appearanceOf(alice.id), undefined);
    assert.equal(await store.appearanceOf('acc_nobody'), undefined);
  });

  it('keeps the answer of a person to the funnel with their account alone, and the owner reads it (FRU-755)', async (store) => {
    const { alice, workspace } = await world(store);
    const { bob, workspace: globex } = await otherWorld(store);
    assert.equal(await store.analyticsAnswerOf(alice.id), undefined);
    assert.deepEqual(await store.ownerConsentOf(workspace.id), { account: alice.id });

    await store.setAnalyticsConsent(alice.id, 'granted', Date.parse('2026-11-28T10:00:00Z'));
    // FRU-769: and when, for the console and for the funnel (FRU-772).
    assert.deepEqual(await store.analyticsAnswerOf(alice.id), {
      consent: 'granted',
      at: Date.parse('2026-11-28T10:00:00Z'),
    });
    assert.equal(await store.analyticsAnswerOf(bob.id), undefined);
    assert.deepEqual(await store.ownerConsentOf(workspace.id), {
      account: alice.id,
      consent: 'granted',
      at: Date.parse('2026-11-28T10:00:00Z'),
    });
    assert.deepEqual(await store.ownerConsentOf(globex.id), { account: bob.id });
    await store.signIn(ALICE);
    assert.equal((await store.analyticsAnswerOf(alice.id))?.consent, 'granted', 'a sign-in changed it');

    await store.setAnalyticsConsent(alice.id, 'denied', Date.parse('2026-11-28T11:00:00Z'));
    assert.equal((await store.analyticsAnswerOf(alice.id))?.consent, 'denied');
    // An answer given before it reached the worker keeps its own date.
    await store.setAnalyticsConsent(
      alice.id,
      'granted',
      Date.parse('2026-11-28T11:30:00Z'),
      Date.parse('2026-11-20T00:00:00Z'),
    );
    assert.deepEqual(await store.analyticsAnswerOf(alice.id), {
      consent: 'granted',
      at: Date.parse('2026-11-20T00:00:00Z'),
    });
    assert.deepEqual(await store.ownerConsentOf(workspace.id), {
      account: alice.id,
      consent: 'granted',
      at: Date.parse('2026-11-20T00:00:00Z'),
    });
    await store.setAnalyticsConsent(alice.id, undefined, Date.parse('2026-11-28T12:00:00Z'));
    assert.equal(await store.analyticsAnswerOf(alice.id), undefined);
    assert.deepEqual(await store.ownerConsentOf(workspace.id), { account: alice.id });
    assert.equal(await store.analyticsAnswerOf('acc_nobody'), undefined);
    assert.equal(await store.ownerConsentOf('ws_nobody'), undefined);
  });

  it('answers the first date of a way and the first note of a site once, and nothing for a site gone (FRU-755)', async (store) => {
    const { workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const other = await store.addSite(workspace.id, { origin: 'https://two.dev', visibility: 'members' });
    const now = Date.parse('2026-11-28T10:00:00Z');

    assert.equal(await store.markSiteSeen(site.id, 'script', now), true);
    assert.equal(await store.markSiteSeen(site.id, 'script', now + 1), false);
    // An hour later, the date is written again, and it is not the first.
    assert.equal(await store.markSiteSeen(site.id, 'script', now + 3_600_001), false);
    assert.deepEqual(await store.siteSeen(workspace.id, site.id), { script: now + 3_600_001 });
    assert.equal(await store.markSiteSeen(site.id, 'extension', now), true, 'each way has its first date');
    assert.equal(await store.markSiteSeen(other.id, 'script', now), true, 'each site has its first date');

    const firsts = await Promise.all([store.markFirstNote(site.id, now), store.markFirstNote(site.id, now)]);
    assert.deepEqual(firsts.toSorted(), [false, true], 'two notes in the same moment are one first note');
    assert.equal(await store.markFirstNote(site.id, now + 1), false);
    assert.equal(await store.markFirstNote(other.id, now + 1), true);
    assert.equal(await store.markFirstNote('site_gone', now), false);
    assert.equal(await store.markSiteSeen('site_gone', 'script', now), false);
  });

  it('keeps the name a person chose, and a later sign-in does not write over it (FRU-249)', async (store) => {
    const { alice } = await world(store);

    await store.setName(alice.id, 'Alice Martin');
    assert.equal((await store.account(alice.id))?.name, 'Alice Martin');
    // GitHub gives its name again at the next sign-in: the one she chose stays.
    assert.equal((await store.signIn({ ...ALICE, name: 'alice-gh' })).name, 'Alice Martin');
    assert.equal((await store.account(alice.id))?.name, 'Alice Martin');
  });

  it('keeps the day a member was last seen in a workspace, the later one, and for a member only (FRU-249)', async (store) => {
    const { alice, workspace } = await world(store);
    const { bob, workspace: theirs } = await otherWorld(store);
    assert.deepEqual(await store.lastSeen(workspace.id), {});

    await store.markSeen(workspace.id, alice.id, '2026-10-12');
    assert.deepEqual(await store.lastSeen(workspace.id), { [alice.id]: '2026-10-12' });
    // A day before the one kept changes nothing; a later one replaces it.
    await store.markSeen(workspace.id, alice.id, '2026-10-01');
    assert.deepEqual(await store.lastSeen(workspace.id), { [alice.id]: '2026-10-12' });
    await store.markSeen(workspace.id, alice.id, '2026-10-13');
    assert.deepEqual(await store.lastSeen(workspace.id), { [alice.id]: '2026-10-13' });

    // Bob is no member of Acme: nothing is written for him there, and Acme is not in his workspace.
    await store.markSeen(workspace.id, bob.id, '2026-10-13');
    await store.markSeen(theirs.id, bob.id, '2026-10-11');
    assert.deepEqual(await store.lastSeen(workspace.id), { [alice.id]: '2026-10-13' });
    assert.deepEqual(await store.lastSeen(theirs.id), { [bob.id]: '2026-10-11' });
  });

  it('gives each thing an id whose prefix says what it names', async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const connector = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const delivery = await store.enqueueDelivery(connector.id, '{}', 0);

    // These ids are in the tokens and in the notes already written: another shape orphans them.
    const shapes = { acc: alice.id, ws: workspace.id, site: site.id, con: connector.id, dlv: delivery };
    for (const [prefix, id] of Object.entries(shapes)) assert.match(id, new RegExp(`^${prefix}_[0-9a-f]{20}$`));
  });

  // --- Workspaces

  it('makes the creator the owner, and gives nobody else a role', async (store) => {
    const alice = await store.signIn(ALICE);
    const bob = await store.signIn(BOB);

    const workspace = await store.createWorkspace('  Sakuga ', alice.id);

    assert.equal(workspace.name, 'Sakuga');
    assert.equal(await store.role(workspace.id, alice.id), 'owner');
    assert.equal(await store.role(workspace.id, bob.id), undefined);
    assert.deepEqual(await store.memberships(alice.id), [{ workspace, role: 'owner' }]);
    assert.deepEqual(await store.memberships(bob.id), []);
  });

  it('names the owners of the instance by their address, each once, and nobody before the first workspace (FRU-221)', async (store) => {
    const alice = await store.signIn(ALICE);
    await store.signIn(BOB);
    // Two accounts, and no workspace: the instance has no owner yet.
    assert.deepEqual(await store.owners(), []);

    await store.createWorkspace('Sakuga', alice.id);
    await store.createWorkspace('Another one', alice.id);

    assert.deepEqual(await store.owners(), [alice.email]);
  });

  it('lists the workspaces of an account oldest first', async (store) => {
    const alice = await store.signIn(ALICE);
    const names = ['First', 'Second', 'Third'];
    for (const name of names) {
      await store.createWorkspace(name, alice.id);
      await pause();
    }

    assert.deepEqual(
      (await store.memberships(alice.id)).map((membership) => membership.workspace.name),
      names,
    );
  });

  it('removes the members, the sites, the connectors and the deliveries of a workspace it deletes, and only those', async (store) => {
    const alice = await store.signIn(ALICE);
    const gone = await store.createWorkspace('Gone', alice.id);
    const kept = await store.createWorkspace('Kept', alice.id);
    await store.addSite(gone.id, { origin: 'https://gone.dev', visibility: 'members' });
    const site = await store.addSite(kept.id, { origin: 'https://kept.dev', visibility: 'members' });
    const lost = await store.addConnector(gone.id, { kind: 'rest', label: 'Gone hook', sealed: 'sealed-gone' });
    const held = await store.addConnector(kept.id, { kind: 'rest', label: 'Kept hook', sealed: 'sealed-kept' });
    await store.enqueueDelivery(lost.id, '{"n":1}', 0);
    const due = await store.enqueueDelivery(held.id, '{"n":2}', 0);

    await store.deleteWorkspace(gone.id);

    assert.deepEqual(await store.memberships(alice.id), [{ workspace: kept, role: 'owner' }]);
    assert.equal(await store.role(gone.id, alice.id), undefined);
    assert.deepEqual(await store.sites(gone.id), []);
    assert.deepEqual(Object.keys(await store.clientMap()), [site.id]);
    assert.deepEqual(await store.connectors(gone.id), []);
    assert.equal(await store.sealedKey(lost.id), undefined);
    assert.deepEqual(
      (await store.dueDeliveries(10, 10)).map((delivery) => delivery.id),
      [due],
    );
  });

  // --- Sites

  it('adds a site once, whatever was pasted twice, and serves it as a client of its workspace', async (store) => {
    const { workspace } = await world(store);

    const first = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const second = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'everyone' });

    assert.equal(second.id, first.id);
    assert.deepEqual(first, {
      id: first.id,
      workspaceId: workspace.id,
      origin: 'https://acme.dev',
      visibility: 'members',
      writers: 'members',
      // FRU-604: off for a new site.
      notifyDone: false,
      // FRU-703: the level « Contribute » of the mockup, for a new site.
      visitorEdit: 'while-open',
      visitorDelete: 'while-open',
      // FRU-707: no right on the notes of other visitors, for a new site.
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
      // FRU-704: the notes of a visitor in an hour of the mockup, for a new site.
      visitorNotesPerHour: 10,
      // FRU-704: « Hold new visitor notes » is off for a new site, as the mockup draws it.
      holdVisitorNotes: false,
      // FRU-704: « Keep every version » is on for a new site, as the mockup draws it.
      keepNoteVersions: true,
      // FRU-704: a note its visitor deleted is kept 30 days, the value of the mockup.
      deletedNotesKeepDays: 30,
      // FRU-706: a visitor is known by their browser on a new site.
      visitorIdentity: 'browser',
      destinations: [],
    });
    // FRU-703: a caller that names no `writers` and opens a site to everyone opens it to anybody's notes.
    assert.deepEqual(await store.sites(workspace.id), [{ ...first, visibility: 'everyone', writers: 'anyone' }]);
    assert.deepEqual(await store.clientMap(), {
      [first.id]: {
        workspace: workspace.id,
        origins: ['https://acme.dev'],
        read: 'public',
        write: 'public',
        visitorEdit: 'while-open',
        visitorDelete: 'while-open',
        visitorNotesPerHour: 10,
        keepNoteVersions: true,
        visitorIdentity: 'browser',
      },
    });
  });

  it('changes who reads a site that exists, and makes no site that is gone or of another workspace (FRU-453)', async (store) => {
    const { workspace } = await world(store);
    const other = (await otherWorld(store)).workspace;
    const made = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });

    assert.equal(await store.setSiteVisibility(workspace.id, made.id, 'everyone'), true);
    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => [site.id, site.visibility]),
      [[made.id, 'everyone']],
    );
    assert.equal(await store.setSiteVisibility(other.id, made.id, 'members'), false);
    assert.equal(await store.removeSite(workspace.id, made.id), true);
    assert.equal(await store.setSiteVisibility(workspace.id, made.id, 'members'), false);
    assert.deepEqual(await store.sites(workspace.id), []);
  });

  it('makes a new site « Members only » when nobody chose, and keeps who writes on a site added again (FRU-330)', async (store) => {
    const { workspace } = await world(store);

    const made = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    assert.equal(made.writers, 'members');
    assert.equal((await store.clientMap())[made.id]?.write, 'authenticated');

    const opened = await store.addSite(workspace.id, {
      origin: 'https://acme.dev',
      visibility: 'members',
      writers: 'anyone',
    });
    assert.equal(opened.writers, 'anyone');
    // A caller that names no `writers` (a console of before) changes the visibility and nothing else.
    const again = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    assert.equal(again.writers, 'anyone');
    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => site.writers),
      ['anyone'],
    );
    assert.equal((await store.clientMap())[made.id]?.write, 'public');

    const closed = await store.addSite(workspace.id, {
      origin: 'https://acme.dev',
      visibility: 'members',
      writers: 'members',
    });
    assert.equal(closed.writers, 'members');
    assert.equal((await store.clientMap())[made.id]?.write, 'authenticated');
  });

  it('opens a site to anybody when a caller of before opens it to everyone, and closes it when it closes it (FRU-703)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';
    const made = await store.addSite(workspace.id, { origin, visibility: 'members' });
    const writes = async () => (await store.clientMap())[made.id]?.write;
    assert.equal(await writes(), 'authenticated');

    // The extension sends the visibility alone: « Everyone who visits » meant anybody writes.
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).writers, 'anyone');
    assert.equal(await writes(), 'public');
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'members' })).writers, 'members');
    assert.equal(await writes(), 'authenticated');
    assert.equal(await store.setSiteVisibility(workspace.id, made.id, 'everyone'), true);
    assert.equal(await writes(), 'public');
    assert.equal(await store.setSiteVisibility(workspace.id, made.id, 'members'), true);
    assert.equal(await writes(), 'authenticated');

    // « Read only », set by the console, stays when the same visibility is asked again with no `writers`.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'members' });
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).writers, 'members');
    assert.equal(await store.setSiteVisibility(workspace.id, made.id, 'everyone'), true);
    assert.equal(await writes(), 'authenticated');
  });

  it('opens a new site that everyone reads to anybody when nobody chose who writes (FRU-703)', async (store) => {
    const { workspace } = await world(store);

    const made = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'everyone' });
    assert.equal(made.writers, 'anyone');
    assert.equal((await store.clientMap())[made.id]?.write, 'public');
    // « Read only », when the caller says it.
    const closed = await store.addSite(workspace.id, {
      origin: 'https://docs.acme.dev',
      visibility: 'everyone',
      writers: 'members',
    });
    assert.equal(closed.writers, 'members');
    assert.equal((await store.clientMap())[closed.id]?.write, 'authenticated');
  });

  it('gives a new site what the mockup gives a visitor, keeps it on a site added again, and serves it where a visitor writes (FRU-703)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.deepEqual([made.visitorEdit, made.visitorDelete], ['while-open', 'while-open']);

    const set = await store.addSite(workspace.id, {
      origin,
      visibility: 'everyone',
      visitorEdit: 'never',
      visitorDelete: 'never',
    });
    assert.deepEqual([set.visitorEdit, set.visitorDelete], ['never', 'never']);
    // A caller that names neither (a console of before, the extension) changes neither.
    const again = await store.addSite(workspace.id, { origin, visibility: 'everyone' });
    assert.deepEqual([again.visitorEdit, again.visitorDelete], ['never', 'never']);
    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => [site.visitorEdit, site.visitorDelete]),
      [['never', 'never']],
    );
    const client = (await store.clientMap())[made.id];
    assert.deepEqual([client?.visitorEdit, client?.visitorDelete], ['never', 'never']);
    assert.deepEqual(await store.client(made.id), client);

    // Where only a member writes, the routes are told nothing: absent is `never`.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'members' });
    const closed = (await store.clientMap())[made.id];
    assert.equal(closed?.visitorEdit, undefined);
    assert.equal(closed?.visitorDelete, undefined);
  });

  it('gives a new site 10 notes of a visitor an hour, keeps the value on a site added again, and serves it where a visitor writes (FRU-704)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.equal(made.visitorNotesPerHour, 10);
    const set = await store.addSite(workspace.id, { origin, visibility: 'everyone', visitorNotesPerHour: 50 });
    assert.equal(set.visitorNotesPerHour, 50);
    // A caller that does not name it (the extension) keeps it.
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).visitorNotesPerHour, 50);
    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => site.visitorNotesPerHour),
      [50],
    );
    assert.equal((await store.client(made.id))?.visitorNotesPerHour, 50);

    // « No limit » is told to no route, and neither is a site of its members only.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', visitorNotesPerHour: 0 });
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).visitorNotesPerHour, 0);
    assert.equal((await store.clientMap())[made.id]?.visitorNotesPerHour, undefined);
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'members', visitorNotesPerHour: 20 });
    assert.equal((await store.clientMap())[made.id]?.visitorNotesPerHour, undefined);
  });

  it('holds no note of a new site, keeps the switch on a site added again, and serves it where a visitor writes (FRU-704)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.equal(made.holdVisitorNotes, false);
    assert.equal((await store.client(made.id))?.holdVisitorNotes, undefined);
    assert.equal(
      (await store.addSite(workspace.id, { origin, visibility: 'everyone', holdVisitorNotes: true })).holdVisitorNotes,
      true,
    );
    // A caller that does not name it (the extension) keeps it.
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).holdVisitorNotes, true);
    assert.equal((await store.client(made.id))?.holdVisitorNotes, true);
    // A site of its members only has no note of a visitor to hold.
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'members' });
    assert.equal((await store.clientMap())[made.id]?.holdVisitorNotes, undefined);
  });

  it('keeps every version of a new site, keeps the switch on a site added again, and serves it where a visitor writes (FRU-704)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.equal(made.keepNoteVersions, true);
    assert.equal((await store.client(made.id))?.keepNoteVersions, true);
    assert.equal(
      (await store.addSite(workspace.id, { origin, visibility: 'everyone', keepNoteVersions: false })).keepNoteVersions,
      false,
    );
    // A caller that does not name it (the extension) keeps it.
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).keepNoteVersions, false);
    assert.equal((await store.client(made.id))?.keepNoteVersions, undefined);
    await store.addSite(workspace.id, { origin, visibility: 'everyone', keepNoteVersions: true });
    assert.equal((await store.client(made.id))?.keepNoteVersions, true);
    // A site of its members only keeps none: the card says « n/a ».
    await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'members' });
    assert.equal((await store.clientMap())[made.id]?.keepNoteVersions, undefined);
  });

  it('keeps a deleted note of a new site 30 days, and keeps the value on a site added again (FRU-704)', async (store) => {
    const { workspace } = await world(store);
    const origin = 'https://acme.dev';

    const made = await store.addSite(workspace.id, { origin, visibility: 'everyone', writers: 'anyone' });
    assert.equal(made.deletedNotesKeepDays, 30);
    assert.equal(
      (await store.addSite(workspace.id, { origin, visibility: 'everyone', deletedNotesKeepDays: 7 }))
        .deletedNotesKeepDays,
      7,
    );
    // A caller that does not name it (the extension) keeps it.
    assert.equal((await store.addSite(workspace.id, { origin, visibility: 'everyone' })).deletedNotesKeepDays, 7);
    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => site.deletedNotesKeepDays),
      [7],
    );
  });

  it('keeps one address apart in two workspaces', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);

    const ours = await store.addSite(acme.id, { origin: 'https://shared.dev', visibility: 'members' });
    const theirs = await store.addSite(globex.id, { origin: 'https://shared.dev', visibility: 'everyone' });

    assert.notEqual(theirs.id, ours.id);
    assert.deepEqual(await store.sites(acme.id), [ours]);
    assert.deepEqual(await store.sites(globex.id), [theirs]);
    assert.deepEqual(await store.clientMap(), {
      [ours.id]: { workspace: acme.id, origins: ['https://shared.dev'], read: 'authenticated', write: 'authenticated' },
      [theirs.id]: {
        workspace: globex.id,
        origins: ['https://shared.dev'],
        read: 'public',
        write: 'public',
        visitorEdit: 'while-open',
        visitorDelete: 'while-open',
        visitorNotesPerHour: 10,
        keepNoteVersions: true,
        visitorIdentity: 'browser',
      },
    });
  });

  it('lists the sites and the connectors of a workspace oldest first', async (store) => {
    const { workspace } = await world(store);
    const origins = ['https://one.dev', 'https://two.dev', 'https://three.dev'];
    for (const origin of origins) {
      await store.addSite(workspace.id, { origin, visibility: 'members' });
      await store.addConnector(workspace.id, { kind: 'rest', label: origin, sealed: 'sealed' });
      await pause();
    }

    assert.deepEqual(
      (await store.sites(workspace.id)).map((site) => site.origin),
      origins,
    );
    assert.deepEqual(
      (await store.connectors(workspace.id)).map((connector) => connector.label),
      origins,
    );
  });

  it('reads one site by its id with its destinations, only in its own workspace', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const connector = await store.addConnector(acme.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const site = await store.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'members' });
    await store.addSite(acme.id, { origin: 'https://other.acme.dev', visibility: 'everyone' });
    const destination = { connector: connector.id, teamId: 'team_1' };
    assert.equal(await store.setDestination(acme.id, site.id, destination), true);

    assert.deepEqual(await store.site(acme.id, site.id), { ...site, destinations: [destination] });
    assert.equal(await store.site(globex.id, site.id), undefined);
    assert.equal(await store.site(acme.id, 'site_nobody'), undefined);
  });

  it('answers a page of the sites oldest first, with the total of its search and the sites it is given', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const added = [];
    for (const origin of ['https://one.dev', 'https://two.dev', 'https://three.dev', 'https://www.thirty.dev']) {
      added.push(await store.addSite(workspace.id, { origin, visibility: 'members' }));
      await pause();
    }
    await store.addSite(other.id, { origin: 'https://three.other.dev', visibility: 'members' });
    const origins = async (query: Parameters<AccountStore['sitePage']>[1]) => {
      const page = await store.sitePage(workspace.id, query);

      return [page.sites.map((site) => site.origin), page.total];
    };

    assert.deepEqual(await origins({ offset: 0, limit: 2 }), [['https://one.dev', 'https://two.dev'], 4]);
    assert.deepEqual(await origins({ offset: 2, limit: 2 }), [['https://three.dev', 'https://www.thirty.dev'], 4]);
    assert.deepEqual(await origins({ offset: 9, limit: 2 }), [[], 4]);
    assert.deepEqual(await origins({ offset: 0, limit: 9, q: ' TH ' }), [
      ['https://three.dev', 'https://www.thirty.dev'],
      2,
    ]);
    assert.deepEqual(await origins({ offset: 0, limit: 9, q: 'https' }), [[], 0]);
    assert.deepEqual(await origins({ offset: 0, limit: 9, q: '_' }), [[], 0]);
    assert.deepEqual(await origins({ offset: 0, limit: 9, only: [added[3]?.id ?? '', added[0]?.id ?? ''] }), [
      ['https://one.dev', 'https://www.thirty.dev'],
      2,
    ]);
    assert.deepEqual(await origins({ offset: 0, limit: 9, only: [] }), [[], 0]);
    assert.deepEqual((await store.sitePage(workspace.id, { offset: 1, limit: 1 })).sites, [added[1]]);
  });

  it('answers the sites to choose from by address, after an address, and only the sites it is given', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const charlie = await store.addSite(workspace.id, { origin: 'https://charlie.dev', visibility: 'everyone' });
    const alpha = await store.addSite(workspace.id, { origin: 'https://alpha.dev', visibility: 'members' });
    await store.addSite(workspace.id, { origin: 'https://bravo.dev', visibility: 'members' });
    await store.addSite(other.id, { origin: 'https://alpha.other.dev', visibility: 'members' });
    const origins = async (query: Parameters<AccountStore['siteChoices']>[1]) =>
      (await store.siteChoices(workspace.id, query)).map((site) => site.origin);

    assert.deepEqual(await store.siteChoices(workspace.id, { limit: 1 }), [
      { id: alpha.id, origin: 'https://alpha.dev', visibility: 'members' },
    ]);
    assert.deepEqual(await origins({ limit: 9 }), ['https://alpha.dev', 'https://bravo.dev', 'https://charlie.dev']);
    assert.deepEqual(await origins({ limit: 9, after: 'https://alpha.dev' }), [
      'https://bravo.dev',
      'https://charlie.dev',
    ]);
    assert.deepEqual(await origins({ limit: 9, q: 'ALPH' }), ['https://alpha.dev']);
    assert.deepEqual(await origins({ limit: 9, only: [charlie.id] }), ['https://charlie.dev']);
    assert.deepEqual(await origins({ limit: 9, only: [] }), []);
  });

  it('removes a site only from its own workspace', async (store) => {
    const { workspace: a } = await world(store);
    const { workspace: b } = await otherWorld(store);
    const site = await store.addSite(a.id, { origin: 'https://a.dev', visibility: 'members' });

    assert.equal(await store.removeSite(b.id, site.id), false);
    assert.deepEqual(await store.sites(a.id), [site]);
    assert.equal(await store.removeSite(a.id, site.id), true);
    assert.deepEqual(await store.sites(a.id), []);
    assert.equal(await store.removeSite(a.id, site.id), false);
  });

  it('answers an empty client map before a site exists, never no map', async (store) => {
    await world(store);

    // `undefined` would make it a single-client worker, which answers every page to anybody.
    assert.deepEqual(await store.clientMap(), {});
  });

  // --- Connectors

  it('keeps what a connector seals for the worker, and never lists it', async (store) => {
    const { workspace } = await world(store);

    const connector = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed-1' });

    assert.deepEqual(Object.keys(connector).sort(), ['createdAt', 'id', 'kind', 'label', 'settings', 'workspaceId']);
    assert.deepEqual(await store.connectors(workspace.id), [connector]);
    assert.deepEqual(await store.sealedKey(connector.id), {
      kind: 'linear',
      sealed: 'sealed-1',
      workspaceId: workspace.id,
      settings: DEFAULT_CONNECTOR_SETTINGS,
    });
    assert.equal(await store.sealedKey('con_nobody'), undefined);

    await store.resealConnector(connector.id, 'sealed-2');
    assert.equal((await store.sealedKey(connector.id))?.sealed, 'sealed-2');
  });

  it('attaches one installation to one workspace, and again to the same one keeps its connector (FRU-360)', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);

    const first = await store.attachInstallation(acme.id, {
      label: 'GitHub App · acme',
      sealed: 's1',
      installation: 'f7',
    });
    assert.equal(first?.created, true);
    assert.equal(first?.connector.kind, 'github');
    assert.deepEqual(await store.connectors(acme.id), [first?.connector]);

    assert.equal(
      await store.attachInstallation(globex.id, { label: 'GitHub App · acme', sealed: 's2', installation: 'f7' }),
      undefined,
    );
    assert.deepEqual(await store.connectors(globex.id), []);
    assert.equal((await store.sealedKey(first?.connector.id as string))?.sealed, 's1');

    const again = await store.attachInstallation(acme.id, {
      label: 'GitHub App · Acme',
      sealed: 's3',
      installation: 'f7',
    });
    assert.equal(again?.created, false);
    assert.equal(again?.connector.id, first?.connector.id);
    assert.equal(again?.connector.label, 'GitHub App · Acme');
    assert.equal((await store.sealedKey(first?.connector.id as string))?.sealed, 's3');

    const other = await store.attachInstallation(acme.id, {
      label: 'GitHub App · labs',
      sealed: 's4',
      installation: 'f8',
    });
    assert.equal(other?.created, true);
    assert.equal((await store.connectors(acme.id)).length, 2);

    // A connector that goes frees its installation.
    assert.equal(await store.removeConnector(acme.id, first?.connector.id as string), true);
    const moved = await store.attachInstallation(globex.id, {
      label: 'GitHub App · acme',
      sealed: 's5',
      installation: 'f7',
    });
    assert.equal(moved?.created, true);
  });

  it('keeps the settings of a connector, set from its own workspace only', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const linear = await store.addConnector(acme.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const other = await store.addConnector(acme.id, { kind: 'linear', label: 'Other', sealed: 'sealed' });
    const settingsOf = async (id: string) => (await store.connectors(acme.id)).find((each) => each.id === id)?.settings;
    const quiet = { showComments: false, stages: { state_triage: 'todo', state_review: 'done' } } as const;

    assert.deepEqual(linear.settings, DEFAULT_CONNECTOR_SETTINGS);
    assert.equal(await store.setConnectorSettings(globex.id, linear.id, quiet), 'not-found');
    assert.equal(await store.setConnectorSettings(acme.id, 'con_nobody', quiet), 'not-found');
    assert.deepEqual(await settingsOf(linear.id), DEFAULT_CONNECTOR_SETTINGS);

    assert.deepEqual(await store.setConnectorSettings(acme.id, linear.id, quiet), quiet);
    assert.deepEqual(await settingsOf(linear.id), quiet);
    assert.deepEqual((await store.sealedKey(linear.id))?.settings, quiet);
    assert.deepEqual(await settingsOf(other.id), DEFAULT_CONNECTOR_SETTINGS, 'one connector, not its neighbour');

    // A field the save names takes the place of the one before: an exception taken away is gone.
    assert.deepEqual(
      await store.setConnectorSettings(acme.id, linear.id, DEFAULT_CONNECTOR_SETTINGS),
      DEFAULT_CONNECTOR_SETTINGS,
    );
    assert.deepEqual(await settingsOf(linear.id), DEFAULT_CONNECTOR_SETTINGS);

    // FRU-743: a field the save does not name stays, and the refusal of a place stays until its panel saves.
    await store.setConnectorSettings(acme.id, linear.id, { places: { team_web: { state: 'state_triage' } } });
    await store.noteSettingRefused(linear.id, 'team_web', 'state', 'The state was removed.', 0);
    await store.noteSettingRefused('con_nobody', 'team_web', 'state', 'Nobody.', 0);
    assert.deepEqual(await store.setConnectorSettings(acme.id, linear.id, { showComments: false }), {
      ...DEFAULT_CONNECTOR_SETTINGS,
      showComments: false,
      places: { team_web: { state: 'state_triage' } },
      refused: {
        team_web: { setting: 'state', cause: 'The state was removed.', since: new Date(0).toISOString(), count: 1 },
      },
    });
    assert.deepEqual(
      await store.setConnectorSettings(acme.id, linear.id, { place: 'team_web', places: { team_web: null } }),
      {
        ...DEFAULT_CONNECTOR_SETTINGS,
        showComments: false,
      },
    );
    assert.deepEqual(await settingsOf(other.id), DEFAULT_CONNECTOR_SETTINGS, 'one connector, not its neighbour');
  });

  it('keeps the name of a connector, given from its own workspace only (FRU-404)', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const linear = await store.addConnector(acme.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const other = await store.addConnector(acme.id, { kind: 'linear', label: 'Other', sealed: 'sealed' });
    const nameOf = async (id: string) => (await store.connectors(acme.id)).find((each) => each.id === id)?.name;

    assert.equal(linear.name, undefined);
    assert.equal(await store.renameConnector(globex.id, linear.id, 'Clients'), false);
    assert.equal(await store.renameConnector(acme.id, 'con_nobody', 'Clients'), false);
    assert.equal(await nameOf(linear.id), undefined);

    assert.equal(await store.renameConnector(acme.id, linear.id, 'Clients'), true);
    assert.equal(await nameOf(linear.id), 'Clients');
    assert.equal((await store.connectors(acme.id)).find((each) => each.id === linear.id)?.label, 'Linear');
    assert.equal(await nameOf(other.id), undefined, 'one connector, not its neighbour');

    assert.equal(await store.renameConnector(acme.id, linear.id, undefined), true);
    assert.equal(await nameOf(linear.id), undefined);

    // A GitHub App installed again keeps its connector, and so its name.
    const installed = await store.attachInstallation(acme.id, {
      label: 'GitHub App · acme',
      sealed: 's1',
      installation: 'f1',
    });
    const github = installed?.connector.id as string;
    assert.equal(await store.renameConnector(acme.id, github, 'Clients'), true);
    const again = await store.attachInstallation(acme.id, {
      label: 'GitHub App · acme',
      sealed: 's2',
      installation: 'f1',
    });
    assert.equal(again?.created, false);
    assert.equal(again?.connector.name, 'Clients');
    assert.equal(await nameOf(github), 'Clients');
  });

  it('removes a connector only from its own workspace, and its sites keep their notes in the worker again', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const connector = await store.addConnector(acme.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const site = await store.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'members' });
    assert.equal(await store.setDestination(acme.id, site.id, { connector: connector.id, teamId: 'team_1' }), true);
    await store.enqueueDelivery(connector.id, '{}', 0);

    assert.equal(await store.removeConnector(globex.id, connector.id), false);
    assert.equal((await store.sites(acme.id))[0]?.destinations[0]?.connector, connector.id);

    assert.equal(await store.removeConnector(acme.id, connector.id), true);
    assert.deepEqual(await store.connectors(acme.id), []);
    assert.deepEqual(await store.sites(acme.id), [site]);
    assert.deepEqual(await store.clientMap(), {
      [site.id]: { workspace: acme.id, origins: ['https://acme.dev'], read: 'authenticated', write: 'authenticated' },
    });
    assert.deepEqual(await store.dueDeliveries(10, 10), []);
  });

  it('never lets a site write through the connector of another workspace', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const site = await store.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'members' });
    const ours = await store.addConnector(acme.id, { kind: 'linear', label: 'Ours', sealed: 'sealed-ours' });
    const theirs = await store.addConnector(globex.id, { kind: 'linear', label: 'Theirs', sealed: 'sealed-theirs' });

    assert.equal(await store.setDestination(acme.id, site.id, { connector: theirs.id, teamId: 'team_1' }), false);
    assert.equal(await store.setDestination(globex.id, site.id, { connector: theirs.id, teamId: 'team_1' }), false);
    assert.equal(await store.setDestination(acme.id, site.id, { connector: 'con_nobody', teamId: 'team_1' }), false);
    assert.deepEqual(await store.sites(acme.id), [site]);

    const destination = { connector: ours.id, teamId: 'team_1', projectId: 'project_1' };
    assert.equal(await store.setDestination(acme.id, site.id, destination), true);
    assert.deepEqual(await store.sites(acme.id), [{ ...site, destinations: [destination] }]);
    assert.deepEqual(await store.clientMap(), {
      [site.id]: {
        workspace: acme.id,
        origins: ['https://acme.dev'],
        read: 'authenticated',
        write: 'authenticated',
        connector: ours.id,
        teamId: 'team_1',
        projectId: 'project_1',
        // The list a member chooses in: the one place, under the name the widget holds for it.
        destinations: [{ id: destinationId(site.id, destination), ...destination }],
      },
    });

    assert.equal(await store.setDestination(globex.id, site.id, undefined), false);
    assert.deepEqual(await store.sites(acme.id), [{ ...site, destinations: [destination] }]);
    assert.equal(await store.setDestination(acme.id, site.id, undefined), true);
    assert.deepEqual(await store.sites(acme.id), [site]);
  });

  it('keeps a destination with no team, for an address that only receives', async (store) => {
    const { workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });

    assert.equal(await store.setDestination(workspace.id, site.id, { connector: hook.id }), true);

    assert.deepEqual(await store.sites(workspace.id), [{ ...site, destinations: [{ connector: hook.id }] }]);
  });

  it('keeps the destinations of a site in the order they were given, and the client map carries them', async (store) => {
    const { workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    // One connector twice, and not in the order of the connectors: only the order given says which
    // place is the first.
    const places = [
      { connector: hook.id, label: 'Hook' },
      { connector: linear.id, teamId: 'team_2', projectId: 'project_2', label: 'Linear · Design' },
      { connector: linear.id, teamId: 'team_1' },
    ];

    assert.equal(await store.setDestinations(workspace.id, site.id, places), true);

    assert.deepEqual(await store.sites(workspace.id), [{ ...site, destinations: places }]);
    assert.deepEqual(await store.clientMap(), {
      [site.id]: {
        workspace: workspace.id,
        origins: ['https://acme.dev'],
        read: 'authenticated',
        write: 'authenticated',
        // The first place is where a note goes when nobody chose. It has no team.
        connector: hook.id,
        destinations: places.map((place) => ({ id: destinationId(site.id, place), ...place })),
      },
    });

    // The same places in the other order are another list: a store that sorts them fails one of the two.
    const reversed = places.toReversed();
    assert.equal(await store.setDestinations(workspace.id, site.id, reversed), true);
    assert.deepEqual(await store.sites(workspace.id), [{ ...site, destinations: reversed }]);

    // A site that is added again is the same site, and it answers the places it has.
    assert.deepEqual(await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'everyone' }), {
      ...site,
      visibility: 'everyone',
      // FRU-703: opened to everyone by a caller that names no `writers`: open to anybody's notes.
      writers: 'anyone',
      destinations: reversed,
    });

    // A second site, with the same places in the first order. A store that reads the places of
    // every site in one answer gets the rows of the two sites one between the other: each site
    // keeps its own order, in the list of the workspace and in the client map.
    await pause();
    const other = await store.addSite(workspace.id, { origin: 'https://other.dev', visibility: 'members' });
    assert.equal(await store.setDestinations(workspace.id, other.id, places), true);

    assert.deepEqual(
      (await store.sites(workspace.id)).map((listed) => [listed.id, listed.destinations]),
      [
        [site.id, reversed],
        [other.id, places],
      ],
    );
    const map = await store.clientMap();
    assert.deepEqual(
      map[site.id]?.destinations,
      reversed.map((place) => ({ id: destinationId(site.id, place), ...place })),
    );
    assert.deepEqual(
      map[other.id]?.destinations,
      places.map((place) => ({ id: destinationId(other.id, place), ...place })),
    );
  });

  it('refuses a list of destinations in which one connector is of another workspace, and writes none of it', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const site = await store.addSite(acme.id, { origin: 'https://acme.dev', visibility: 'members' });
    const ours = await store.addConnector(acme.id, { kind: 'linear', label: 'Ours', sealed: 'sealed-ours' });
    const hook = await store.addConnector(acme.id, { kind: 'rest', label: 'Hook', sealed: 'sealed-hook' });
    const theirs = await store.addConnector(globex.id, { kind: 'linear', label: 'Theirs', sealed: 'sealed-theirs' });
    const kept = [{ connector: ours.id, teamId: 'team_1' }];
    assert.equal(await store.setDestinations(acme.id, site.id, kept), true);

    // The connector that is refused is the last one: a store that writes as it reads wrote two rows.
    const mixed = [{ connector: hook.id }, { connector: ours.id, teamId: 'team_2' }, { connector: theirs.id }];
    assert.equal(await store.setDestinations(acme.id, site.id, mixed), false);
    assert.equal(
      await store.setDestinations(acme.id, site.id, [{ connector: hook.id }, { connector: 'con_nobody' }]),
      false,
    );
    // Nor by the other workspace, with its own connector, for a site that is not its own.
    assert.equal(await store.setDestinations(globex.id, site.id, [{ connector: theirs.id }]), false);

    assert.deepEqual(await store.sites(acme.id), [{ ...site, destinations: kept }]);
  });

  it('clears the destinations of a site with an empty list, and a connector that is removed takes only its own', async (store) => {
    const { workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const place = { connector: hook.id, label: 'Hook' };
    assert.equal(
      await store.setDestinations(workspace.id, site.id, [
        { connector: linear.id, teamId: 'team_1' },
        place,
        { connector: linear.id, teamId: 'team_2' },
      ]),
      true,
    );

    // The first place goes with its connector, and the next one of the site becomes the first.
    assert.equal(await store.removeConnector(workspace.id, linear.id), true);
    assert.deepEqual(await store.sites(workspace.id), [{ ...site, destinations: [place] }]);
    assert.deepEqual(await store.clientMap(), {
      [site.id]: {
        workspace: workspace.id,
        origins: ['https://acme.dev'],
        read: 'authenticated',
        write: 'authenticated',
        connector: hook.id,
        destinations: [{ id: destinationId(site.id, place), ...place }],
      },
    });

    assert.equal(await store.setDestinations(workspace.id, site.id, []), true);
    assert.deepEqual(await store.sites(workspace.id), [site]);
    assert.deepEqual(await store.clientMap(), {
      [site.id]: {
        workspace: workspace.id,
        origins: ['https://acme.dev'],
        read: 'authenticated',
        write: 'authenticated',
      },
    });
  });

  it('removes the destinations of a site with the site, and with its workspace, and only those', async (store) => {
    const { workspace: gone } = await world(store);
    const { workspace: kept } = await otherWorld(store);
    const theirs = await store.addConnector(gone.id, { kind: 'linear', label: 'Theirs', sealed: 'sealed' });
    const lost = await store.addSite(gone.id, { origin: 'https://gone.dev', visibility: 'members' });
    assert.equal(
      await store.setDestinations(gone.id, lost.id, [
        { connector: theirs.id, teamId: 'team_1' },
        { connector: theirs.id, teamId: 'team_2' },
      ]),
      true,
    );
    const ours = await store.addConnector(kept.id, { kind: 'linear', label: 'Ours', sealed: 'sealed' });
    const first = await store.addSite(kept.id, { origin: 'https://one.dev', visibility: 'members' });
    await pause();
    const second = await store.addSite(kept.id, { origin: 'https://two.dev', visibility: 'members' });
    const place = { connector: ours.id, teamId: 'team_1' };
    assert.equal(await store.setDestinations(kept.id, first.id, [place]), true);
    assert.equal(
      await store.setDestinations(kept.id, second.id, [place, { connector: ours.id, teamId: 'team_2' }]),
      true,
    );

    // A site that has destinations is removed like another, and its connector keeps the other site.
    assert.equal(await store.removeSite(kept.id, second.id), true);
    assert.deepEqual(await store.sites(kept.id), [{ ...first, destinations: [place] }]);

    await store.deleteWorkspace(gone.id);

    assert.deepEqual(await store.sites(gone.id), []);
    assert.deepEqual(await store.sites(kept.id), [{ ...first, destinations: [place] }]);
    assert.deepEqual(await store.clientMap(), {
      [first.id]: {
        workspace: kept.id,
        origins: ['https://one.dev'],
        read: 'authenticated',
        write: 'authenticated',
        connector: ours.id,
        teamId: 'team_1',
        destinations: [{ id: destinationId(first.id, place), ...place }],
      },
    });
  });

  it('keeps one whole list when two calls set the destinations of one site at the same moment', async (store) => {
    const { workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    // Two lists of two lengths with no place in common: a mix of them is neither.
    const one = [
      { connector: linear.id, teamId: 'team_1' },
      { connector: linear.id, teamId: 'team_2' },
      { connector: linear.id, teamId: 'team_3' },
    ];
    const two = [{ connector: hook.id }, { connector: linear.id, teamId: 'team_4' }];

    // Two rounds, which are two races: the first one starts from no list, and the second one from
    // a list that is there.
    for (let round = 0; round < 2; round += 1) {
      assert.deepEqual(
        await Promise.all([
          store.setDestinations(workspace.id, site.id, one),
          store.setDestinations(workspace.id, site.id, two),
        ]),
        [true, true],
      );

      const held = (await store.sites(workspace.id))[0]?.destinations;
      assert.ok(
        isDeepStrictEqual(held, one) || isDeepStrictEqual(held, two),
        `the site holds neither list: ${JSON.stringify(held)}`,
      );
    }
  });

  it('keeps the first moment of a refusal, and forgets it at the first call that works', async (store) => {
    const { workspace } = await world(store);
    const { id } = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const attention = async () => (await store.connectors(workspace.id))[0]?.attention;
    const at = (hour: number) => Date.UTC(2026, 9, 10, hour);

    assert.equal(await attention(), undefined);

    await store.noteConnector(id, 'key-refused', at(8));
    await store.noteConnector(id, 'key-refused', at(9));
    assert.deepEqual(await attention(), { reason: 'key-refused', since: iso(at(8)) });

    await store.noteConnector(id, 'key-lacks-access', at(10));
    assert.deepEqual(await attention(), { reason: 'key-lacks-access', since: iso(at(10)) });

    await store.noteConnector(id, undefined, at(11));
    assert.equal(await attention(), undefined);

    // A connector that is gone is ignored: the note of a call must never fail the call.
    await store.noteConnector('con_nobody', 'key-refused', at(12));
  });

  it('gives one pair of Linear to the connectors of one workspace of Linear, in every workspace (FRU-633)', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const add = (where: string, organization?: string) =>
      store.addConnector(where, {
        kind: 'linear',
        label: 'Linear',
        sealed: 'old',
        ...(organization === undefined ? {} : { linearOrganization: organization }),
      });
    const [ended, lacking, elsewhere, foreign, unplaced] = [
      await add(workspace.id, 'org_acme'),
      await add(workspace.id, 'org_acme'),
      await add(other.id, 'org_acme'),
      await add(other.id, 'org_globex'),
      await add(other.id),
    ];
    await store.noteConnector(ended.id, 'connection-ended', Date.UTC(2026, 10, 12));
    await store.noteConnector(lacking.id, 'key-lacks-access', Date.UTC(2026, 10, 12));
    const sealed = async (id: string) => (await store.sealedKey(id))?.sealed;

    const changed = await store.shareLinearPair('org_acme', 'new', unplaced.id);

    assert.deepEqual(changed.sort(), [ended.id, lacking.id, elsewhere.id, unplaced.id].sort());
    assert.deepEqual(
      [await sealed(ended.id), await sealed(elsewhere.id), await sealed(foreign.id), await sealed(unplaced.id)],
      ['new', 'new', 'old', 'new'],
    );
    const attention = Object.fromEntries(
      (await store.connectors(workspace.id)).map((each) => [each.id, each.attention]),
    );
    // A new pair answers a refusal of the pair. It does not change what a team of Linear gives the application.
    assert.equal(attention[ended.id], undefined);
    assert.equal(attention[lacking.id]?.reason, 'key-lacks-access');
    assert.equal(await store.holdsLinearOrganization('org_acme'), true);
    assert.deepEqual(
      (await store.linearConnectorsWithoutOrganization()).map((each) => each.id),
      [],
    );
    assert.equal(await store.holdsLinearOrganization('org_nobody'), false);
  });

  // --- Deliveries

  it('gives the deliveries that are due, oldest first, up to the limit', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const second = await store.enqueueDelivery(hook.id, '{"n":2}', 200);
    const first = await store.enqueueDelivery(hook.id, '{"n":1}', 100);
    await store.enqueueDelivery(hook.id, '{"n":3}', 300);

    assert.deepEqual(await store.dueDeliveries(99, 10), []);
    assert.deepEqual(await store.dueDeliveries(200, 10), [
      { id: first, connectorId: hook.id, body: '{"n":1}', attempts: 0 },
      { id: second, connectorId: hook.id, body: '{"n":2}', attempts: 0 },
    ]);
    assert.deepEqual(
      (await store.dueDeliveries(300, 1)).map((delivery) => delivery.id),
      [first],
    );
  });

  it('removes a delivery that arrived, and no other', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const arrived = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    const late = await store.enqueueDelivery(hook.id, '{"n":2}', 1);

    await store.settleDelivery(arrived, { delivered: true, at: 5_000 });

    assert.deepEqual(
      (await store.dueDeliveries(10, 10)).map((delivery) => delivery.id),
      [late],
    );
    assert.deepEqual(
      (await store.deliveries(workspace.id, hook.id)).map((delivery) => delivery.id),
      [late],
    );
    // FRU-714: the connector keeps the moment as its last delivery.
    assert.equal((await store.connectors(workspace.id))[0]?.deliveredAt, iso(5_000));
  });

  it('keeps the last delivery of a connector, and never an earlier one (FRU-714)', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });
    const deliveredAt = async (id: string) =>
      (await store.connectors(workspace.id)).find((each) => each.id === id)?.deliveredAt;
    const first = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    const second = await store.enqueueDelivery(hook.id, '{"n":2}', 0);

    assert.equal(await deliveredAt(hook.id), undefined, 'nothing arrived yet');
    await store.settleDelivery(second, { delivered: true, at: 9_000 });
    // Two attempts that end out of order: the later moment stays.
    await store.settleDelivery(first, { delivered: true, at: 8_000 });
    assert.equal(await deliveredAt(hook.id), iso(9_000));
    // A delivery that is gone already moves nothing.
    await store.settleDelivery(first, { delivered: true, at: 12_000 });
    assert.equal(await deliveredAt(hook.id), iso(9_000));

    // A note that a tracker took, in the request.
    await store.noteDelivered(linear.id, 7_000);
    await store.noteDelivered(linear.id, 6_000);
    assert.equal(await deliveredAt(linear.id), iso(7_000));
    assert.equal(await deliveredAt(hook.id), iso(9_000), 'the other connector keeps its own');

    // A connector that is gone is ignored: the note of a delivery must never fail the note.
    await store.noteDelivered('con_nobody', 1_000);
  });

  it('counts the deliveries that wait for each connector of one workspace, and no other (FRU-714)', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const routine = await store.addConnector(workspace.id, { kind: 'claude-routine', label: 'Routine', sealed: 's' });
    const quiet = await store.addConnector(workspace.id, { kind: 'rest', label: 'Quiet', sealed: 'sealed' });
    const foreign = await store.addConnector(other.id, { kind: 'rest', label: 'Theirs', sealed: 'sealed' });
    const givenUp = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    await store.enqueueDelivery(hook.id, '{"n":2}', 0);
    await store.enqueueDelivery(routine.id, '{}', 0, 'agent.requested');
    await store.enqueueDelivery(foreign.id, '{}', 0);
    const arrived = await store.enqueueDelivery(quiet.id, '{}', 0);
    // Given up: it still waits for somebody to ask again.
    await store.settleDelivery(givenUp, { delivered: false, attempts: 0, at: 1_000 });
    await store.settleDelivery(arrived, { delivered: true, at: 1_000 });

    assert.deepEqual(Object.fromEntries(await store.waitingDeliveries(workspace.id)), {
      [hook.id]: 2,
      [routine.id]: 1,
    });
    assert.deepEqual(Object.fromEntries(await store.waitingDeliveries('ws_nobody')), {});
  });

  it('writes what a failed attempt answered, and gives up when no other attempt is set', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const id = await store.enqueueDelivery(hook.id, '{"n":1}', 1_000);
    const [pending] = await store.deliveries(workspace.id, hook.id);
    assert.deepEqual(pending, { id, createdAt: iso(1_000), attempts: 0, nextAt: iso(1_000) });

    await store.settleDelivery(id, { delivered: false, attempts: 0, at: 2_000, status: 503, nextAt: 60_000 });

    assert.deepEqual(await store.dueDeliveries(59_999, 10), []);
    assert.deepEqual(await store.dueDeliveries(60_000, 10), [
      { id, connectorId: hook.id, body: '{"n":1}', attempts: 1 },
    ]);
    assert.deepEqual(await store.deliveries(workspace.id, hook.id), [
      { id, createdAt: iso(1_000), attempts: 1, nextAt: iso(60_000), lastStatus: 503 },
    ]);

    await store.settleDelivery(id, { delivered: false, attempts: 1, at: 61_000, error: 'timeout' });

    assert.deepEqual(await store.dueDeliveries(Number.MAX_SAFE_INTEGER, 10), []);
    // The status of the attempt before is gone: the last attempt had no answer to give one.
    assert.deepEqual(await store.deliveries(workspace.id, hook.id), [
      { id, createdAt: iso(1_000), attempts: 2, lastError: 'timeout' },
    ]);
  });

  it('never writes a failure over a new attempt that somebody asked for', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const id = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    await store.settleDelivery(id, { delivered: false, attempts: 0, at: 1_000, status: 500, nextAt: 2_000 });

    // An attempt starts from a count of one. Before it answers, somebody asks for a new attempt.
    assert.equal(await store.retryDelivery(workspace.id, hook.id, id, 3_000), true);
    await store.settleDelivery(id, { delivered: false, attempts: 1, at: 4_000, status: 500 });

    assert.deepEqual(await store.dueDeliveries(3_000, 10), [
      { id, connectorId: hook.id, body: '{"n":1}', attempts: 0 },
    ]);
  });

  it('counts one failure when two attempts of one delivery answer at the same moment', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const id = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    const failure = { delivered: false, attempts: 0, at: 1_000, status: 500, nextAt: 2_000 } as const;

    await Promise.all([store.settleDelivery(id, failure), store.settleDelivery(id, failure)]);

    assert.equal((await store.dueDeliveries(2_000, 10))[0]?.attempts, 1);
  });

  it('starts the attempts again only for a delivery of this workspace and of this connector', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const hook = await store.addConnector(acme.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const other = await store.addConnector(acme.id, { kind: 'rest', label: 'Other', sealed: 'sealed' });
    const theirs = await store.addConnector(globex.id, { kind: 'rest', label: 'Theirs', sealed: 'sealed' });
    const id = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    await store.settleDelivery(id, { delivered: false, attempts: 0, at: 1_000, status: 500 });

    assert.equal(await store.retryDelivery(globex.id, hook.id, id, 2_000), false);
    assert.equal(await store.retryDelivery(globex.id, theirs.id, id, 2_000), false);
    assert.equal(await store.retryDelivery(acme.id, other.id, id, 2_000), false);
    assert.deepEqual(await store.dueDeliveries(Number.MAX_SAFE_INTEGER, 10), []);

    assert.equal(await store.retryDelivery(acme.id, hook.id, id, 2_000), true);
    assert.deepEqual(await store.dueDeliveries(1_999, 10), []);
    // The whole series again, and not one attempt that gives up at its first failure.
    assert.deepEqual(await store.dueDeliveries(2_000, 10), [
      { id, connectorId: hook.id, body: '{"n":1}', attempts: 0 },
    ]);
  });

  it('starts the attempts of several deliveries again in one write, of this workspace only (FRU-717)', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const hook = await store.addConnector(acme.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const theirs = await store.addConnector(globex.id, { kind: 'rest', label: 'Theirs', sealed: 'sealed' });
    const first = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    const second = await store.enqueueDelivery(hook.id, '{"n":2}', 0);
    const other = await store.enqueueDelivery(theirs.id, '{"n":3}', 0);
    // Each one given up after an attempt: no next one, and a count of one.
    for (const id of [first, second, other]) {
      await store.settleDelivery(id, { delivered: false, attempts: 0, at: 1_000, status: 500 });
    }
    assert.deepEqual(await store.dueDeliveries(Number.MAX_SAFE_INTEGER, 10), []);

    assert.equal(await store.retryDeliveries(acme.id, [], 2_000), 0);
    // A delivery of another workspace, and one that is gone, are left and not counted.
    assert.equal(await store.retryDeliveries(acme.id, [first, second, other, 'dl_gone'], 2_000), 2);
    assert.equal(await store.retryDeliveries(globex.id, [first], 2_000), 0);

    assert.deepEqual(
      (await store.dueDeliveries(2_000, 10)).map((due) => [due.id, due.attempts]).sort(),
      [
        [first, 0],
        [second, 0],
      ].sort(),
    );
  });

  it('lists the deliveries of a connector newest first, without their body, to its workspace only', async (store) => {
    const { workspace: acme } = await world(store);
    const { workspace: globex } = await otherWorld(store);
    const hook = await store.addConnector(acme.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const other = await store.addConnector(acme.id, { kind: 'rest', label: 'Other', sealed: 'sealed' });
    const older = await store.enqueueDelivery(hook.id, '{"note":"a secret"}', 1_000);
    const newer = await store.enqueueDelivery(hook.id, '{"note":"another"}', 2_000);
    await store.enqueueDelivery(other.id, '{}', 3_000);

    const listed = await store.deliveries(acme.id, hook.id);

    assert.deepEqual(
      listed.map((delivery) => delivery.id),
      [newer, older],
    );
    assert.equal(JSON.stringify(listed).includes('secret'), false, 'the body holds a note');
    assert.deepEqual(await store.deliveries(globex.id, hook.id), []);
  });

  it('drops the deliveries that were given up before a moment, and keeps the ones still to send', async (store) => {
    const { workspace } = await world(store);
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const old = await store.enqueueDelivery(hook.id, '{"n":1}', 0);
    const recent = await store.enqueueDelivery(hook.id, '{"n":2}', 0);
    const pending = await store.enqueueDelivery(hook.id, '{"n":3}', 0);
    await store.settleDelivery(old, { delivered: false, attempts: 0, at: 1_000, status: 500 });
    await store.settleDelivery(recent, { delivered: false, attempts: 0, at: 5_000, status: 500 });

    assert.equal(await store.dropAbandonedDeliveries(5_000), 1);

    assert.deepEqual(
      (await store.deliveries(workspace.id, hook.id)).map((delivery) => delivery.id).sort(),
      [recent, pending].sort(),
    );
    assert.equal(await store.dropAbandonedDeliveries(5_000), 0);
  });

  // --- Domains (FRU-103)

  it('keeps a domain once for a workspace, apart from the same domain of another one', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);

    const first = await store.addDomain(workspace.id, 'acme.dev', 1_000);
    const again = await store.addDomain(workspace.id, 'acme.dev', 2_000);
    const second = await store.addDomain(workspace.id, 'preview.acme.dev', 3_000);
    const theirs = await store.addDomain(other.id, 'acme.dev', 4_000);

    assert.match(first.id, /^dom_/);
    assert.deepEqual(again, first, 'the same domain twice is the same row, as it stands');
    assert.deepEqual(first, { id: first.id, workspaceId: workspace.id, domain: 'acme.dev', createdAt: 1_000 });
    assert.notEqual(theirs.id, first.id);
    assert.deepEqual(
      (await store.domains(workspace.id)).map((domain) => domain.id),
      [first.id, second.id],
    );
    assert.deepEqual(
      (await store.domains(other.id)).map((domain) => domain.id),
      [theirs.id],
    );
  });

  it('removes a domain only from its own workspace', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const domain = await store.addDomain(workspace.id, 'acme.dev', 1_000);

    assert.equal(await store.removeDomain(other.id, domain.id), false);
    assert.equal((await store.domains(workspace.id)).length, 1);
    assert.equal(await store.removeDomain(workspace.id, domain.id), true);
    assert.deepEqual(await store.domains(workspace.id), []);
  });

  it('writes what the DNS said of a domain, and keeps the first moment of a loss', async (store) => {
    const { workspace } = await world(store);
    const { id } = await store.addDomain(workspace.id, 'acme.dev', 1_000);
    const read = async () => (await store.domains(workspace.id))[0];

    // Never proven: an answer without the record loses nothing.
    await store.noteDomainCheck(id, 'missing', 2_000);
    assert.deepEqual(await read(), {
      id,
      workspaceId: workspace.id,
      domain: 'acme.dev',
      createdAt: 1_000,
      checkedAt: 2_000,
    });

    await store.noteDomainCheck(id, 'found', 3_000);
    assert.equal((await read())?.verifiedAt, 3_000);
    assert.equal((await read())?.lostAt, undefined);

    // A DNS that did not answer says nothing of the record.
    await store.noteDomainCheck(id, 'unknown', 4_000);
    assert.deepEqual(
      { verified: (await read())?.verifiedAt, lost: (await read())?.lostAt, checked: (await read())?.checkedAt },
      { verified: 3_000, lost: undefined, checked: 4_000 },
    );

    await store.noteDomainCheck(id, 'missing', 5_000);
    await store.noteDomainCheck(id, 'missing', 6_000);
    assert.equal((await read())?.lostAt, 5_000, 'the first moment of a loss stays');
    assert.equal((await read())?.verifiedAt, 3_000);

    await store.noteDomainCheck(id, 'found', 7_000);
    assert.equal((await read())?.lostAt, undefined, 'a record that is back ends the loss');
    assert.equal((await read())?.verifiedAt, 7_000);
  });

  it('gives the proven domains to ask again, longest ago first, up to the limit', async (store) => {
    const { workspace } = await world(store);
    const never = await store.addDomain(workspace.id, 'never.dev', 1_000);
    const old = await store.addDomain(workspace.id, 'old.dev', 1_000);
    const recent = await store.addDomain(workspace.id, 'recent.dev', 1_000);
    const older = await store.addDomain(workspace.id, 'older.dev', 1_000);
    await store.noteDomainCheck(never.id, 'missing', 1_500);
    await store.noteDomainCheck(old.id, 'found', 2_000);
    await store.noteDomainCheck(older.id, 'found', 1_800);
    await store.noteDomainCheck(recent.id, 'found', 9_000);

    assert.deepEqual(
      (await store.domainsToCheck(5_000, 10)).map((domain) => domain.domain),
      ['older.dev', 'old.dev'],
    );
    assert.deepEqual(
      (await store.domainsToCheck(5_000, 1)).map((domain) => domain.domain),
      ['older.dev'],
    );
    assert.deepEqual(await store.domainsToCheck(1_800, 10), []);
  });

  it('names the previews of a domain on a site of its own workspace only, and forgets them with the site', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const theirs = await store.addSite(other.id, { origin: 'https://globex.dev', visibility: 'members' });
    const domain = await store.addDomain(workspace.id, 'preview.acme.dev', 1_000);
    const read = async () => (await store.domains(workspace.id))[0]?.previewsSite;

    assert.equal(await store.setPreviews(workspace.id, domain.id, theirs.id), false);
    assert.equal(await read(), undefined);
    assert.equal(await store.setPreviews(other.id, domain.id, theirs.id), false);
    assert.equal(await read(), undefined);

    assert.equal(await store.setPreviews(workspace.id, domain.id, site.id), true);
    assert.equal(await read(), site.id);
    assert.equal(await store.setPreviews(workspace.id, domain.id, undefined), true);
    assert.equal(await read(), undefined);

    await store.setPreviews(workspace.id, domain.id, site.id);
    await store.removeSite(workspace.id, site.id);
    assert.equal(await read(), undefined, 'a site that goes takes its previews with it');
    assert.equal((await store.domains(workspace.id)).length, 1, 'and the domain stays');
  });

  it('removes the domains of a workspace it deletes, and only those', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    await store.addDomain(workspace.id, 'acme.dev', 1_000);
    await store.addDomain(other.id, 'globex.dev', 1_000);

    await store.deleteWorkspace(workspace.id);

    assert.deepEqual(await store.domains(workspace.id), []);
    assert.equal((await store.domains(other.id)).length, 1);
  });

  // --- The trigger of a site that starts an agent (FRU-468)

  it('writes the trigger of a site to an address that receives of its workspace only, and drops it with its address', async (store) => {
    const { workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'everyone' });
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed-l' });
    const theirs = await store.addConnector(other.id, { kind: 'rest', label: 'Their hook', sealed: 'sealed-t' });
    const on = { connector: hook.id, moment: 'verified-note' as const, enabled: true };
    assert.equal(await store.agentTrigger(workspace.id, site.id), undefined);

    assert.equal(
      await store.setAgentTrigger(workspace.id, site.id, { ...on, connector: linear.id }, 1),
      'unknown-connector',
    );
    assert.equal(
      await store.setAgentTrigger(workspace.id, site.id, { ...on, connector: theirs.id }, 1),
      'unknown-connector',
    );
    assert.equal(await store.setAgentTrigger(other.id, site.id, { ...on, connector: theirs.id }, 1), 'unknown-site');
    assert.equal(await store.agentTrigger(workspace.id, site.id), undefined);

    assert.deepEqual(await store.setAgentTrigger(workspace.id, site.id, on, 1), { ...on, waiting: 0 });
    await store.setAgentTrigger(workspace.id, site.id, { ...on, moment: 'moved-to-todo', enabled: false }, 2);
    assert.deepEqual(await store.agentTrigger(workspace.id, site.id), {
      connector: hook.id,
      moment: 'moved-to-todo',
      enabled: false,
      waiting: 0,
    });
    assert.equal(await store.agentTrigger(other.id, site.id), undefined, 'read through another workspace');

    await store.removeConnector(workspace.id, hook.id);
    assert.equal(await store.agentTrigger(workspace.id, site.id), undefined);
  });

  // --- Agent keys (FRU-461)

  it('keeps an agent key with the sites it names, and finds it by its digest with the reach of its member', async (store) => {
    const { alice, workspace } = await world(store);
    // A site is answered oldest first: the pauses give each one its own instant.
    const one = await store.addSite(workspace.id, { origin: 'https://one.acme.dev', visibility: 'members' });
    await pause();
    const two = await store.addSite(workspace.id, { origin: 'https://two.acme.dev', visibility: 'members' });
    await store.addSite(workspace.id, { origin: 'https://three.acme.dev', visibility: 'members' });

    const made = await store.createAgentKey(workspace.id, agentKey(alice.id, [two.id, one.id, one.id]));
    assert.ok(typeof made === 'object');
    assert.deepEqual(made.sites, [
      { id: one.id, origin: 'https://one.acme.dev' },
      { id: two.id, origin: 'https://two.acme.dev' },
    ]);
    assert.deepEqual(await store.agentKeys(workspace.id), [made]);

    assert.deepEqual(await store.agentKeyOf('digest-of-the-key'), {
      key: made,
      reach: { role: 'owner', sites: 'every' },
    });
    assert.equal(await store.agentKeyOf('digest-of-another-key'), undefined);
  });

  // --- Connections of OAuth (FRU-467)

  it('keeps a connection of OAuth as a key with no digest, its client, and tokens that go with it', async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const client = {
      id: 'fbo_client',
      name: 'Claude',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      host: 'claude.ai',
      createdAt: 1,
    };
    assert.deepEqual(await store.registerOAuthClient(client, 0), client);
    assert.deepEqual(await store.oauthClient('fbo_client'), client);
    const { keyHash: _none, ...withoutDigest } = agentKey(alice.id, [site.id]);
    const made = await store.createAgentKey(workspace.id, { ...withoutDigest, clientId: client.id });
    assert.ok(typeof made === 'object');
    const [listed] = await store.agentKeys(workspace.id);
    assert.deepEqual(listed?.client, { id: 'fbo_client', name: 'Claude', host: 'claude.ai' });
    assert.equal((await store.agentKeyById(made.id))?.key.id, made.id);

    assert.equal(
      await store.addOAuthTokens(made.id, [
        { hash: 'digest-of-an-access', kind: 'access', expiresAt: 10 },
        { hash: 'digest-of-a-refresh', kind: 'refresh', expiresAt: 20 },
      ]),
      true,
    );
    assert.deepEqual(await store.oauthToken('digest-of-a-refresh'), {
      keyId: made.id,
      workspace: workspace.id,
      clientId: 'fbo_client',
      kind: 'refresh',
      expiresAt: 20,
    });
    // Spent once: two refreshes at once spend it once.
    assert.equal(await store.spendRefreshToken('digest-of-a-refresh', 5), true);
    assert.equal(await store.spendRefreshToken('digest-of-a-refresh', 6), false);
    assert.equal((await store.oauthToken('digest-of-a-refresh'))?.usedAt, 5);
    assert.equal(await store.spendRefreshToken('digest-of-an-access', 6), false, 'an access token is never spent');

    assert.equal(await store.dropAgentKey(made.id), true);
    assert.equal(await store.oauthToken('digest-of-an-access'), undefined);
    assert.equal(await store.addOAuthTokens(made.id, [{ hash: 'late', kind: 'access', expiresAt: 10 }]), false);
    assert.equal(await store.dropAgentKey(made.id), false);
  });

  it('deletes the clients of OAuth that nobody approved once they are stale, and keeps the others', async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const client = (id: string, createdAt: number) => ({
      id,
      name: id,
      redirectUris: ['https://claude.ai/cb'],
      host: 'claude.ai',
      createdAt,
    });
    await store.registerOAuthClient(client('fbo_approved', 1), 0);
    await store.registerOAuthClient(client('fbo_forgotten', 1), 0);
    const { keyHash: _none, ...withoutDigest } = agentKey(alice.id, [site.id]);
    assert.ok(
      typeof (await store.createAgentKey(workspace.id, { ...withoutDigest, clientId: 'fbo_approved' })) === 'object',
    );

    await store.registerOAuthClient(client('fbo_new', 100), 50);
    assert.equal(await store.oauthClient('fbo_forgotten'), undefined);
    assert.notEqual(await store.oauthClient('fbo_approved'), undefined);
    assert.notEqual(await store.oauthClient('fbo_new'), undefined);
  });

  it('holds 1000 clients of OAuth that nobody approved: the oldest goes, and a new one is always written', async (store) => {
    assert.equal(MAX_OAUTH_CLIENTS, 1000, 'the name of this case, and SECURITY.md, say 1000');
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const client = (id: string, createdAt: number) => ({
      id,
      name: id,
      redirectUris: ['https://claude.ai/cb'],
      host: 'claude.ai',
      createdAt,
    });
    // The approved one is the oldest: it stays whatever the count.
    await store.registerOAuthClient(client('fbo_approved', 1), 0);
    const { keyHash: _none, ...withoutDigest } = agentKey(alice.id, [site.id]);
    assert.ok(
      typeof (await store.createAgentKey(workspace.id, { ...withoutDigest, clientId: 'fbo_approved' })) === 'object',
    );
    for (let index = 0; index < MAX_OAUTH_CLIENTS; index += 1) {
      await store.registerOAuthClient(client(`fbo_flood_${index}`, 10 + index), 0);
    }
    assert.notEqual(await store.oauthClient('fbo_flood_0'), undefined);

    assert.deepEqual(await store.registerOAuthClient(client('fbo_claude', 10_000), 0), client('fbo_claude', 10_000));
    assert.notEqual(await store.oauthClient('fbo_claude'), undefined);
    assert.equal(await store.oauthClient('fbo_flood_0'), undefined, 'the oldest that nobody approved went');
    assert.notEqual(await store.oauthClient('fbo_flood_1'), undefined);
    assert.notEqual(await store.oauthClient('fbo_approved'), undefined);
  });

  it('writes no agent key that names a site of another workspace', async (store) => {
    const { alice, workspace } = await world(store);
    const { workspace: other } = await otherWorld(store);
    const ours = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const theirs = await store.addSite(other.id, { origin: 'https://globex.dev', visibility: 'members' });

    assert.equal(await store.createAgentKey(workspace.id, agentKey(alice.id, [ours.id, theirs.id])), 'unknown-site');
    assert.equal(await store.createAgentKey(workspace.id, agentKey(alice.id, ['site_none'])), 'unknown-site');
    assert.deepEqual(await store.agentKeys(workspace.id), []);
    assert.equal(await store.agentKeyOf('digest-of-the-key'), undefined);
  });

  it(`holds ${MAX_AGENT_KEYS} agent keys in a workspace, and writes no more`, async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    for (let index = 0; index < MAX_AGENT_KEYS; index += 1) {
      const made = await store.createAgentKey(workspace.id, {
        ...agentKey(alice.id, [site.id]),
        keyHash: `digest-${index}`,
      });
      assert.ok(typeof made === 'object', `key ${index}`);
    }

    assert.equal(
      await store.createAgentKey(workspace.id, { ...agentKey(alice.id, [site.id]), keyHash: 'one-too-many' }),
      'too-many',
    );
    assert.equal((await store.agentKeys(workspace.id)).length, MAX_AGENT_KEYS);
    assert.equal(await store.agentKeyOf('one-too-many'), undefined);
  });

  it('keeps the right sites of a key, off for a key that does not ask it (FRU-780)', async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const plain = await store.createAgentKey(workspace.id, agentKey(alice.id, [site.id]));
    const manager = await store.createAgentKey(workspace.id, {
      ...agentKey(alice.id, [site.id]),
      manageSites: true,
      keyHash: 'manager',
    });
    assert.ok(typeof plain === 'object' && typeof manager === 'object');

    assert.equal(plain.manageSites, false);
    assert.equal(manager.manageSites, true);
    assert.equal((await store.agentKeyOf('digest-of-the-key'))?.key.manageSites, false);
    assert.equal((await store.agentKeyOf('manager'))?.key.manageSites, true);
  });

  it('adds a site to an agent key up to its limit, and never a site or a key of another workspace (FRU-780)', async (store) => {
    const { alice, workspace } = await world(store);
    const { bob, workspace: other } = await otherWorld(store);
    const first = await store.addSite(workspace.id, { origin: 'https://one.acme.dev', visibility: 'members' });
    const second = await store.addSite(workspace.id, { origin: 'https://two.acme.dev', visibility: 'members' });
    const third = await store.addSite(workspace.id, { origin: 'https://three.acme.dev', visibility: 'members' });
    const theirSite = await store.addSite(other.id, { origin: 'https://globex.dev', visibility: 'members' });
    const key = await store.createAgentKey(workspace.id, agentKey(alice.id, [first.id]));
    const theirs = await store.createAgentKey(other.id, { ...agentKey(bob.id, [theirSite.id]), keyHash: 'theirs' });
    assert.ok(typeof key === 'object' && typeof theirs === 'object');

    assert.equal(await store.addAgentKeySite(workspace.id, key.id, first.id, 2), 'present');
    assert.equal(await store.addAgentKeySite(workspace.id, key.id, second.id, 2), 'added');
    assert.equal(await store.addAgentKeySite(workspace.id, key.id, third.id, 2), 'full');
    assert.equal(await store.addAgentKeySite(workspace.id, key.id, theirSite.id, 5), 'not-found');
    assert.equal(await store.addAgentKeySite(workspace.id, theirs.id, first.id, 5), 'not-found');
    assert.equal(await store.addAgentKeySite(workspace.id, 'agk_none', first.id, 5), 'not-found');

    assert.deepEqual(
      (await store.agentKeyOf('digest-of-the-key'))?.key.sites.map((site) => site.id),
      [first.id, second.id],
    );
    assert.deepEqual(
      (await store.agentKeyOf('theirs'))?.key.sites.map((site) => site.id),
      [theirSite.id],
    );
  });

  it('revokes an agent key of its workspace only', async (store) => {
    const { alice, workspace } = await world(store);
    const { bob, workspace: other } = await otherWorld(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const theirSite = await store.addSite(other.id, { origin: 'https://globex.dev', visibility: 'members' });
    const ours = await store.createAgentKey(workspace.id, agentKey(alice.id, [site.id]));
    const theirs = await store.createAgentKey(other.id, { ...agentKey(bob.id, [theirSite.id]), keyHash: 'theirs' });
    assert.ok(typeof ours === 'object' && typeof theirs === 'object');

    assert.equal(await store.revokeAgentKey(workspace.id, theirs.id), false);
    assert.notEqual(await store.agentKeyOf('theirs'), undefined);

    assert.equal(await store.revokeAgentKey(workspace.id, ours.id), true);
    assert.equal(await store.agentKeyOf('digest-of-the-key'), undefined);
    assert.deepEqual(await store.agentKeys(workspace.id), []);
    assert.equal(await store.revokeAgentKey(workspace.id, ours.id), false);
  });

  it('takes a site out of the agent keys that name it when it goes, and the keys with their workspace', async (store) => {
    const { alice, workspace } = await world(store);
    const kept = await store.addSite(workspace.id, { origin: 'https://kept.acme.dev', visibility: 'members' });
    const gone = await store.addSite(workspace.id, { origin: 'https://gone.acme.dev', visibility: 'members' });
    await store.createAgentKey(workspace.id, agentKey(alice.id, [kept.id, gone.id]));

    await store.removeSite(workspace.id, gone.id);
    assert.deepEqual((await store.agentKeyOf('digest-of-the-key'))?.key.sites, [
      { id: kept.id, origin: 'https://kept.acme.dev' },
    ]);

    await store.deleteWorkspace(workspace.id);
    assert.equal(await store.agentKeyOf('digest-of-the-key'), undefined);
  });

  it('notes the last use of an agent key, at most once a step, and of that key only (FRU-462)', async (store) => {
    const { alice, workspace } = await world(store);
    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const used = await store.createAgentKey(workspace.id, agentKey(alice.id, [site.id]));
    const other = await store.createAgentKey(workspace.id, { ...agentKey(alice.id, [site.id]), keyHash: 'other' });
    assert.ok(typeof used === 'object' && typeof other === 'object');
    assert.equal(used.lastUsedAt, undefined);
    // Both keys have one instant of creation: each is read by its id, not by its place in the list.
    const lastUses = async () => {
      const keys = await store.agentKeys(workspace.id);

      return [used.id, other.id].map((id) => keys.find((key) => key.id === id)?.lastUsedAt);
    };

    await store.markAgentKeyUsed(used.id, 1_000_000);
    assert.deepEqual(await lastUses(), [1_000_000, undefined]);
    await store.markAgentKeyUsed(used.id, 1_000_000 + AGENT_KEY_USE_STEP_MS - 1);
    assert.deepEqual(await lastUses(), [1_000_000, undefined], 'a use within the step writes nothing');
    await store.markAgentKeyUsed(used.id, 1_000_000 + AGENT_KEY_USE_STEP_MS);
    assert.deepEqual(await lastUses(), [1_000_000 + AGENT_KEY_USE_STEP_MS, undefined]);
    assert.equal((await store.agentKeyOf('digest-of-the-key'))?.key.lastUsedAt, 1_000_000 + AGENT_KEY_USE_STEP_MS);
  });

  // --- One site, as a request of the widget reads it (FRU-495)

  it('serves one site by its id as the client map has it, the moment it is added, and no more once it goes (FRU-495)', async (store) => {
    const { workspace } = await world(store);
    const globex = (await otherWorld(store)).workspace;
    const hook = await store.addConnector(workspace.id, { kind: 'rest', label: 'Hook', sealed: 'sealed' });
    const linear = await store.addConnector(workspace.id, { kind: 'linear', label: 'Linear', sealed: 'sealed' });

    assert.equal(await store.client('site_nobody'), undefined);

    const site = await store.addSite(workspace.id, { origin: 'https://acme.dev', visibility: 'members' });
    const theirs = await store.addSite(globex.id, { origin: 'https://globex.dev', visibility: 'everyone' });
    const places = [{ connector: hook.id }, { connector: linear.id, teamId: 'team_1', label: 'Linear' }];
    assert.equal(await store.setDestinations(workspace.id, site.id, places), true);

    const map = await store.clientMap();
    assert.deepEqual(await store.client(site.id), map[site.id]);
    assert.deepEqual(await store.client(theirs.id), map[theirs.id]);
    assert.deepEqual(
      (await store.client(site.id))?.destinations,
      places.map((place) => ({ id: destinationId(site.id, place), ...place })),
    );
    assert.equal((await store.client(theirs.id))?.workspace, globex.id);

    assert.equal(await store.removeSite(workspace.id, site.id), true);
    assert.equal(await store.client(site.id), undefined);
    assert.deepEqual(await store.client(theirs.id), map[theirs.id]);
  });

  it('says that a site serves an origin the moment it is added, until the last site of that origin goes (FRU-495)', async (store) => {
    const { workspace } = await world(store);
    const globex = (await otherWorld(store)).workspace;

    assert.equal(await store.servesOrigin('https://shared.dev'), false);

    const ours = await store.addSite(workspace.id, { origin: 'https://shared.dev', visibility: 'members' });
    const theirs = await store.addSite(globex.id, { origin: 'https://shared.dev', visibility: 'everyone' });
    await store.addSite(globex.id, { origin: 'https://globex.dev', visibility: 'everyone' });
    assert.equal(await store.servesOrigin('https://shared.dev'), true);
    assert.equal(await store.servesOrigin('https://globex.dev'), true);
    // The origin as the browser sends it, and nothing that only looks like it.
    assert.equal(await store.servesOrigin('https://shared.dev/'), false);
    assert.equal(await store.servesOrigin('https://SHARED.dev'), false);
    assert.equal(await store.servesOrigin('https://nobody.dev'), false);

    assert.equal(await store.removeSite(workspace.id, ours.id), true);
    assert.equal(await store.servesOrigin('https://shared.dev'), true, 'a site of another workspace has it still');
    assert.equal(await store.removeSite(globex.id, theirs.id), true);
    assert.equal(await store.servesOrigin('https://shared.dev'), false);
  });

  // --- The views of a person (FRU-723)

  it('keeps the views of a person in a workspace of theirs, and reads, renames and removes theirs only (FRU-723)', async (store) => {
    const { alice, workspace } = await world(store);
    const other = await otherWorld(store);
    const first = await store.addSavedView(workspace.id, alice.id, { name: 'Mine', filters: { mine: '1' } }, 2);
    const second = await store.addSavedView(workspace.id, alice.id, { name: 'New', filters: { stage: 'new' } }, 1);
    assert.ok(first.added && second.added);
    assert.deepEqual(first.view, { id: first.view.id, name: 'Mine', filters: { mine: '1' }, createdAt: 2 });
    // Oldest first.
    assert.deepEqual(await store.savedViews(workspace.id, alice.id), [second.view, first.view]);

    // Not a member: nothing kept, nothing read. Bob reads none of the views of Alice, in either workspace.
    assert.deepEqual(await store.addSavedView(other.workspace.id, alice.id, { name: 'X', filters: { mine: '1' } }, 3), {
      added: false,
      reason: 'not-member',
    });
    assert.deepEqual(await store.savedViews(workspace.id, other.bob.id), []);
    assert.deepEqual(await store.savedViews(other.workspace.id, alice.id), []);
    // Nor renames nor removes them, by his workspace or by hers.
    for (const [where, who] of [
      [other.workspace.id, other.bob.id],
      [workspace.id, other.bob.id],
      [other.workspace.id, alice.id],
    ] as const) {
      assert.equal(await store.renameSavedView(where, who, first.view.id, 'Taken'), undefined);
      assert.equal(await store.removeSavedView(where, who, first.view.id), false);
    }
    assert.deepEqual(await store.savedViews(workspace.id, alice.id), [second.view, first.view]);

    // Hers: renamed, then removed.
    assert.deepEqual(await store.renameSavedView(workspace.id, alice.id, first.view.id, 'Ours'), {
      ...first.view,
      name: 'Ours',
    });
    assert.equal(await store.removeSavedView(workspace.id, alice.id, second.view.id), true);
    assert.deepEqual(await store.savedViews(workspace.id, alice.id), [{ ...first.view, name: 'Ours' }]);
    // The views go with the workspace.
    await store.deleteWorkspace(workspace.id);
    assert.deepEqual(await store.savedViews(workspace.id, alice.id), []);
  });

  it(`keeps ${MAX_SAVED_VIEWS} views of a person in a workspace, also when several are saved at once (FRU-723)`, async (store) => {
    const { alice, workspace } = await world(store);
    const other = await otherWorld(store);
    const saved = await Promise.all(
      Array.from({ length: MAX_SAVED_VIEWS + 4 }, (_, i) =>
        store.addSavedView(workspace.id, alice.id, { name: `View ${i}`, filters: { q: `w${i}` } }, i),
      ),
    );

    assert.equal(saved.filter((each) => each.added).length, MAX_SAVED_VIEWS);
    assert.ok(saved.every((each) => each.added || each.reason === 'too-many'));
    assert.equal((await store.savedViews(workspace.id, alice.id)).length, MAX_SAVED_VIEWS);
    // The limit is of each person: Bob keeps his.
    assert.ok(
      (await store.addSavedView(other.workspace.id, other.bob.id, { name: 'His', filters: { mine: '1' } }, 1)).added,
    );
  });
}

/** A key of `account` on these sites, under the digest `digest-of-the-key`. */
function agentKey(account: string, sites: readonly string[]): NewAgentKey {
  return {
    name: 'Claude on CI',
    sites,
    write: true,
    manageSites: false,
    verifiedOnly: true,
    createdBy: account,
    keyHash: 'digest-of-the-key',
    createdAt: 1_000,
    expiresAt: 2_000,
  };
}
