import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { accountCases } from './account-conformance.fixture.ts';
import { type AccountStore, MAX_AGENT_KEYS, MAX_SAVED_VIEWS, type Site } from './accounts.ts';
import { createPostgresAccountStore } from './accounts-postgres.ts';
import type { ClientMap } from './clients.ts';
import {
  type Subject,
  type Violation,
  describeConformance,
  describeControls,
  factoriesOf,
  mutatedModule,
  turn,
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
 * Each `AccountStore` against the conformance suite (FRU-140). A new implementation adds a subject
 * here: the last test of this file fails until it does.
 */

const PGLITE = onDatabase(
  'the PostgreSQL account store, on PGlite',
  'createPostgresAccountStore',
  createMigratedPgliteDatabase,
  createPostgresAccountStore,
  PGLITE_ELSEWHERE,
);

const SUBJECTS: Subject<AccountStore>[] = [
  PGLITE,
  // The same store on a server, where the calls of a case run on several connections.
  onDatabase(
    'the PostgreSQL account store, on a real server',
    'createPostgresAccountStore',
    createMigratedRealDatabase,
    createPostgresAccountStore,
    NO_REAL_POSTGRES,
  ),
];

for (const subject of SUBJECTS) describeConformance('AccountStore', accountCases, subject);

/** One change to `accounts-postgres.ts`, or one store around it, for each case: the case must fail. */
const VIOLATIONS: Violation<AccountStore>[] = [
  {
    breaks: 'reads one site by its id with its destinations, only in its own workspace',
    by: 'reads a site of any workspace',
    replace: {
      after: 'async site(workspace, site) {',
      from: '.where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))',
      to: '.where(eq(sites.id, site))',
    },
  },
  {
    breaks: 'answers a page of the sites oldest first, with the total of its search and the sites it is given',
    by: 'answers every site to a guest',
    replace: {
      after: 'async sitePage(workspace,',
      from: 'onlySites(only), hostHolds(q))',
      to: 'hostHolds(q))',
    },
  },
  {
    breaks: 'answers a page of the sites oldest first, with the total of its search and the sites it is given',
    by: 'searches the whole address',
    replace: { from: "split_part(${sites.origin}, '://', 2)", to: '${sites.origin}' },
  },
  {
    breaks: 'answers the sites to choose from by address, after an address, and only the sites it is given',
    by: 'starts every page at the first address',
    replace: { from: 'after === undefined ? undefined : gt(sites.origin, after),', to: 'undefined,' },
  },
  {
    breaks: 'keeps an agent key with the sites it names, and finds it by its digest with the reach of its member',
    by: 'finds a key by any digest',
    replace: {
      from: 'agentKeyOf: (keyHash) => keyAndReach(eq(agent_keys.key_hash, keyHash)),',
      to: 'agentKeyOf: (keyHash) => keyAndReach(sql`${keyHash} = ${keyHash}`),',
    },
  },
  {
    breaks: 'keeps a connection of OAuth as a key with no digest, its client, and tokens that go with it',
    by: 'spends a refresh token twice',
    replace: {
      from: "and(eq(oauth_tokens.token_hash, hash), eq(oauth_tokens.kind, 'refresh'), isNull(oauth_tokens.used_at))",
      to: "and(eq(oauth_tokens.token_hash, hash), eq(oauth_tokens.kind, 'refresh'))",
    },
  },
  {
    breaks: 'deletes the clients of OAuth that nobody approved once they are stale, and keeps the others',
    by: 'deletes the stale clients that a person approved too',
    replace: {
      from: 'where(and(lt(oauth_clients.created_at, staleBefore), unapproved))',
      to: 'where(lt(oauth_clients.created_at, staleBefore))',
    },
  },
  {
    breaks: 'holds 1000 clients of OAuth that nobody approved: the oldest goes, and a new one is always written',
    by: 'lets the clients that nobody approved grow with no end',
    replace: {
      from: 'await tx.delete(oauth_clients).where(inArray(oauth_clients.id, overflow));',
      to: '',
    },
  },
  {
    breaks: 'writes no agent key that names a site of another workspace',
    by: 'writes a key whatever the sites it names',
    replace: { from: "if (found.length !== named.length) return 'unknown-site';", to: '' },
  },
  {
    breaks: 'writes no agent key that names a site of another workspace',
    by: 'reads the sites in every workspace',
    replace: {
      from: '.where(and(eq(sites.workspace_id, workspace), inArray(sites.id, named)))\n                .orderBy',
      to: '.where(inArray(sites.id, named))\n                .orderBy',
    },
  },
  {
    breaks: `holds ${MAX_AGENT_KEYS} agent keys in a workspace, and writes no more`,
    by: 'writes a key past the bound',
    replace: { from: "if ((held?.count ?? 0) >= MAX_AGENT_KEYS) return 'too-many';", to: '' },
  },
  {
    breaks: 'takes a site out of the agent keys that name it when it goes, and the keys with their workspace',
    by: 'says that a site is removed, and keeps it',
    wrap: (real) => ({ ...real, removeSite: async () => true }),
  },
  {
    breaks: 'revokes an agent key of its workspace only',
    by: 'revokes a key of any workspace',
    replace: {
      from: '.where(and(eq(agent_keys.id, key), eq(agent_keys.workspace_id, workspace)))',
      to: '.where(eq(agent_keys.id, key))',
    },
  },
  {
    breaks: 'keeps the right sites of a key, off for a key that does not ask it (FRU-780)',
    by: 'writes no right sites',
    replace: { from: 'can_manage_sites: key.manageSites,', to: 'can_manage_sites: false,' },
  },
  {
    breaks: 'keeps the right sites of a key, off for a key that does not ask it (FRU-780)',
    by: 'reads every key with the right sites',
    replace: { from: 'manageSites: row.can_manage_sites,', to: 'manageSites: true,' },
  },
  {
    breaks: 'adds a site to an agent key up to its limit, and never a site or a key of another workspace (FRU-780)',
    by: 'adds a site past the limit of a key',
    replace: { from: "if (named.length >= max) return 'full';", to: '' },
  },
  {
    breaks: 'adds a site to an agent key up to its limit, and never a site or a key of another workspace (FRU-780)',
    by: 'adds a site of any workspace',
    replace: {
      from: '.where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))\n          .limit(1);',
      to: '.where(eq(sites.id, site))\n          .limit(1);',
    },
  },
  {
    breaks: 'adds a site to an agent key up to its limit, and never a site or a key of another workspace (FRU-780)',
    by: 'adds a site to a key of any workspace',
    replace: {
      from: '.where(and(eq(agent_keys.workspace_id, workspace), eq(agent_keys.id, key)))',
      to: '.where(eq(agent_keys.id, key))',
    },
  },
  {
    breaks: 'notes the last use of an agent key, at most once a step, and of that key only (FRU-462)',
    by: 'writes the last use at each request',
    replace: {
      from: 'or(isNull(agent_keys.last_used_at), lte(agent_keys.last_used_at, at - AGENT_KEY_USE_STEP_MS)),',
      to: '',
    },
  },
  {
    breaks: 'notes the last use of an agent key, at most once a step, and of that key only (FRU-462)',
    by: 'writes the last use of every key',
    replace: { from: '              eq(agent_keys.id, key),\n              or(', to: '              or(' },
  },
  {
    breaks:
      'writes the trigger of a site to an address that receives of its workspace only, and drops it with its address',
    by: 'takes any source of the workspace as an address',
    replace: { from: '              inArray(connectors.kind, [...AGENT_RECEIVER_KINDS]),\n', to: '' },
  },
  {
    breaks:
      'writes the trigger of a site to an address that receives of its workspace only, and drops it with its address',
    by: 'reads a trigger through any workspace',
    replace: {
      from: '.where(and(eq(site_agent_triggers.workspace_id, workspace), eq(site_agent_triggers.site_id, site))),',
      to: '.where(eq(site_agent_triggers.site_id, site)),',
    },
  },
  {
    breaks: 'makes one account of two providers that prove the same address',
    by: 'makes an account for each provider',
    wrap: (real) => ({
      ...real,
      signIn: (login) => real.signIn({ ...login, email: `${login.provider}.${login.email}` }),
    }),
  },
  {
    breaks: 'makes one account of two providers that prove the same address',
    by: 'does not keep a name that the first sign-in did not have',
    replace: { from: "if (given !== '') {", to: 'if (false) {' },
  },
  {
    breaks: 'keeps two addresses apart',
    by: 'gives every sign-in the same address',
    wrap: (real) => ({ ...real, signIn: (login) => real.signIn({ ...login, email: 'one@acme.dev' }) }),
  },
  {
    breaks: 'makes one account of two sign-ins of one address at the same moment',
    by: 'looks for the address, waits, then makes an account that another call made in that time',
    wrap: (real) => {
      const inFlight = new Set<string>();

      return {
        ...real,
        async signIn(login) {
          // What a read followed by a write does on a store that waits: the second call read
          // before the first one wrote, so it makes its own account.
          const raced = inFlight.has(login.email);
          inFlight.add(login.email);
          try {
            await turn();

            return await real.signIn(raced ? { ...login, email: `raced.${login.email}` } : login);
          } finally {
            inFlight.delete(login.email);
          }
        },
      };
    },
  },
  {
    breaks: 'refuses a sign-in whose address is not an address',
    by: 'takes any text as an address',
    replace: {
      after: 'async signIn(',
      from: "const address = normalizeEmail(email);\n      if (address === undefined) throw new StoreError('A sign-in needs a valid address');",
      to: 'const address = normalizeEmail(email) ?? email;',
    },
  },
  {
    breaks: 'answers the account of an id, and nothing for an id nobody has',
    by: 'answers the first account for every id',
    replace: { after: 'async account(id)', from: 'eq(user.id, id)', to: 'sql`true`' },
  },
  {
    breaks: 'keeps the language of the first sign-in until the person chooses another',
    by: 'takes the language of every sign-in',
    replace: {
      from: ".where(and(eq(user.id, id), or(isNull(user.locale), eq(user.locale, ''))));",
      to: '.where(eq(user.id, id));',
    },
  },
  {
    breaks: 'keeps the name a person chose, and a later sign-in does not write over it (FRU-249)',
    by: 'takes the name of every sign-in',
    replace: { from: ".where(and(eq(user.id, id), eq(user.name, '')));", to: '.where(eq(user.id, id));' },
  },
  {
    breaks: 'keeps the day a member was last seen in a workspace, the later one, and for a member only (FRU-249)',
    by: 'writes an earlier day over a later one',
    replace: { from: 'setWhere: lt(last_seen.day, day),', to: '' },
  },
  {
    breaks: 'keeps the day a member was last seen in a workspace, the later one, and for a member only (FRU-249)',
    by: 'answers the days of every workspace',
    replace: { after: 'async lastSeen(', from: '.where(eq(member.organizationId, workspace))', to: '' },
  },
  {
    breaks: 'gives each thing an id whose prefix says what it names',
    by: 'names a site with another prefix',
    replace: { from: "newId('site')", to: "newId('s')" },
  },
  {
    breaks: 'makes the creator the owner, and gives nobody else a role',
    by: 'makes the creator an admin',
    replace: { from: "role: 'owner', createdAt: now", to: "role: 'admin', createdAt: now" },
  },
  {
    breaks:
      'names the owners of the instance by their address, each once, and nobody before the first workspace (FRU-221)',
    by: 'names an owner once for each workspace they own',
    replace: { from: '.selectDistinct({ email: user.email })', to: '.select({ email: user.email })' },
  },
  {
    breaks: 'lists the workspaces of an account oldest first',
    by: 'lists them newest first',
    replace: {
      from: '.orderBy(member.createdAt, organization.id)',
      to: '.orderBy(desc(member.createdAt), organization.id)',
    },
  },
  {
    breaks:
      'removes the members, the sites, the connectors and the deliveries of a workspace it deletes, and only those',
    by: 'removes the row of the workspace alone',
    replace: {
      from: 'await db.delete(organization).where(eq(organization.id, workspace));',
      to: 'await db.execute(sql`SET LOCAL session_replication_role = replica`); await db.delete(organization).where(eq(organization.id, workspace));',
    },
  },
  {
    breaks: 'adds a site once, whatever was pasted twice, and serves it as a client of its workspace',
    by: 'keeps the visibility of the first time',
    replace: { from: 'visibility: sql`excluded.visibility`,', to: 'visibility: sites.visibility,' },
  },
  {
    breaks: 'makes a new site « Members only » when nobody chose, and keeps who writes on a site added again (FRU-330)',
    by: 'opens a new site to anyone',
    replace: { from: 'writers: writers ?? defaultWriters(visibility),', to: "writers: writers ?? 'anyone'," },
  },
  {
    breaks: 'makes a new site « Members only » when nobody chose, and keeps who writes on a site added again (FRU-330)',
    by: 'closes a site again when a caller names no `writers`',
    replace: {
      from: 'writers: writers ?? writersWhenTheVisibilityChanges(visibility),',
      to: "writers: writers ?? 'members',",
    },
  },
  {
    breaks: 'makes a new site « Members only » when nobody chose, and keeps who writes on a site added again (FRU-330)',
    by: 'never changes who writes on a site that exists',
    replace: {
      from: 'writers: writers ?? writersWhenTheVisibilityChanges(visibility),',
      to: '',
    },
  },
  {
    breaks:
      'opens a site to anybody when a caller of before opens it to everyone, and closes it when it closes it (FRU-703)',
    by: 'keeps who writes when the visibility changes',
    replace: { from: 'ELSE ${defaultWriters(visibility)} END', to: 'ELSE ${sites.writers} END' },
  },
  {
    breaks: 'opens a new site that everyone reads to anybody when nobody chose who writes (FRU-703)',
    by: 'closes a new site that everyone reads',
    replace: { from: 'writers: writers ?? defaultWriters(visibility),', to: "writers: writers ?? 'members'," },
  },
  {
    breaks:
      'holds no note of a new site, keeps the switch on a site added again, and serves it where a visitor writes (FRU-704)',
    by: 'never changes the switch of a site that exists',
    replace: {
      from: '...(holdVisitorNotes === undefined ? {} : { hold_visitor_notes: holdVisitorNotes }),',
      to: '',
    },
  },
  {
    breaks: 'keeps a deleted note of a new site 30 days, and keeps the value on a site added again (FRU-704)',
    by: 'keeps a deleted note of a new site 7 days',
    replace: {
      from: 'deleted_notes_keep_days: deletedNotesKeepDays ?? DEFAULT_DELETED_NOTE_KEEP,',
      to: 'deleted_notes_keep_days: deletedNotesKeepDays ?? 7,',
    },
  },
  {
    breaks: 'keeps a deleted note of a new site 30 days, and keeps the value on a site added again (FRU-704)',
    by: 'never changes the days of a site that exists',
    replace: {
      from: '...(deletedNotesKeepDays === undefined ? {} : { deleted_notes_keep_days: deletedNotesKeepDays }),',
      to: '',
    },
  },
  {
    breaks:
      'keeps every version of a new site, keeps the switch on a site added again, and serves it where a visitor writes (FRU-704)',
    by: 'keeps no version of a new site',
    replace: {
      from: 'keep_note_versions: keepNoteVersions ?? true,',
      to: 'keep_note_versions: keepNoteVersions ?? false,',
    },
  },
  {
    breaks:
      'keeps every version of a new site, keeps the switch on a site added again, and serves it where a visitor writes (FRU-704)',
    by: 'never changes the switch of versions of a site that exists',
    replace: {
      from: '...(keepNoteVersions === undefined ? {} : { keep_note_versions: keepNoteVersions }),',
      to: '',
    },
  },
  {
    breaks:
      'gives a new site 10 notes of a visitor an hour, keeps the value on a site added again, and serves it where a visitor writes (FRU-704)',
    by: 'gives a new site no limit',
    replace: {
      from: 'visitor_notes_per_hour: visitorNotesPerHour ?? DEFAULT_VISITOR_NOTES_PER_HOUR,',
      to: 'visitor_notes_per_hour: visitorNotesPerHour ?? 0,',
    },
  },
  {
    breaks:
      'gives a new site 10 notes of a visitor an hour, keeps the value on a site added again, and serves it where a visitor writes (FRU-704)',
    by: 'never changes the limit of a site that exists',
    replace: {
      from: '...(visitorNotesPerHour === undefined ? {} : { visitor_notes_per_hour: visitorNotesPerHour }),',
      to: '',
    },
  },
  {
    breaks:
      'gives a new site what the mockup gives a visitor, keeps it on a site added again, and serves it where a visitor writes (FRU-703)',
    by: 'gives a new site nothing',
    replace: {
      from: 'visitor_edit: visitorEdit ?? DEFAULT_VISITOR_RIGHT,',
      to: "visitor_edit: visitorEdit ?? 'never',",
    },
  },
  {
    breaks:
      'gives a new site what the mockup gives a visitor, keeps it on a site added again, and serves it where a visitor writes (FRU-703)',
    by: 'never changes what a visitor may delete on a site that exists',
    replace: { from: '...(visitorDelete === undefined ? {} : { visitor_delete: visitorDelete }),', to: '' },
  },
  {
    breaks:
      'gives a new site what the mockup gives a visitor, keeps it on a site added again, and serves it where a visitor writes (FRU-703)',
    by: 'takes back what a visitor may edit when a caller names nothing',
    replace: {
      from: '...(visitorEdit === undefined ? {} : { visitor_edit: visitorEdit }),',
      to: 'visitor_edit: visitorEdit ?? DEFAULT_VISITOR_RIGHT,',
    },
  },
  {
    breaks: 'keeps one address apart in two workspaces',
    by: 'finds the site of another workspace by its address',
    wrap: (real) => {
      const byOrigin = new Map<string, Site>();

      return {
        ...real,
        async addSite(workspace, wanted) {
          const known = byOrigin.get(wanted.origin);
          if (known !== undefined) return { ...known, visibility: wanted.visibility };
          const site = await real.addSite(workspace, wanted);
          byOrigin.set(wanted.origin, site);

          return site;
        },
      };
    },
  },
  {
    breaks: 'changes who reads a site that exists, and makes no site that is gone or of another workspace (FRU-453)',
    by: 'changes the visibility of a site of another workspace',
    replace: {
      after: 'async setSiteVisibility(',
      from: '.where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))',
      to: '.where(eq(sites.id, site))',
    },
  },
  {
    breaks: 'changes who reads a site that exists, and makes no site that is gone or of another workspace (FRU-453)',
    by: 'makes the site again, as an add of its address would',
    wrap: (real) => ({
      ...real,
      async setSiteVisibility() {
        await real.addSite('gone', { origin: 'https://acme.dev', visibility: 'members' }).catch(() => undefined);

        return true;
      },
    }),
  },
  {
    breaks: 'lists the sites and the connectors of a workspace oldest first',
    by: 'lists the sites newest first',
    replace: {
      from: '.orderBy(sites.created_at, sites.id, site_destinations.position)',
      to: '.orderBy(desc(sites.created_at), sites.id, site_destinations.position)',
    },
  },
  {
    breaks: 'removes a site only from its own workspace',
    by: 'removes a site for any workspace',
    replace: {
      after: 'async removeSite(',
      from: '.where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))',
      to: '.where(eq(sites.id, site))',
    },
  },
  {
    breaks: 'answers an empty client map before a site exists, never no map',
    by: 'answers no map when it has no site',
    wrap: (real) => ({
      ...real,
      async clientMap() {
        const map = await real.clientMap();

        return Object.keys(map).length === 0 ? (undefined as unknown as ClientMap) : map;
      },
    }),
  },
  {
    breaks: 'keeps what a connector seals for the worker, and never lists it',
    by: 'keeps the first key when a new one is sealed',
    replace: {
      from: '.set({ sealed }).where(eq(connectors.id, connector))',
      to: ".set({ sealed }).where(eq(connectors.id, ''))",
    },
  },
  {
    breaks: 'keeps what a connector seals for the worker, and never lists it',
    by: 'lists what a connector seals',
    wrap: (real) => ({
      ...real,
      async connectors(workspace) {
        const listed = await real.connectors(workspace);

        return Promise.all(
          listed.map(async (connector) => ({ ...connector, sealed: (await real.sealedKey(connector.id))?.sealed })),
        );
      },
    }),
  },
  {
    breaks: 'attaches one installation to one workspace, and again to the same one keeps its connector (FRU-360)',
    by: 'gives the installation of one workspace to another',
    replace: {
      after: 'async attachInstallation(',
      from: 'eq(connectors.workspace_id, workspace),',
      to: 'sql`true`,',
    },
  },
  {
    breaks: 'keeps the settings of a connector, set from its own workspace only',
    by: 'sets the settings of a connector for any workspace',
    replace: {
      after: 'async setConnectorSettings(',
      from: 'eq(connectors.workspace_id, workspace), eq(connectors.id, connector)',
      to: 'sql`true`, eq(connectors.id, connector)',
    },
  },
  {
    breaks: 'keeps the settings of a connector, set from its own workspace only',
    by: 'keeps the switch and loses the exceptions',
    replace: {
      from: 'const next = applySettingsPatch(storedSettingsOf(row.settings), patch);',
      to: 'const next = applySettingsPatch(storedSettingsOf(row.settings), { ...patch, stages: {} });',
    },
  },
  {
    breaks: 'keeps the settings of a connector, set from its own workspace only',
    by: 'writes the save alone, and loses the fields it did not name',
    replace: {
      from: 'const next = applySettingsPatch(storedSettingsOf(row.settings), patch);',
      to: 'const next = applySettingsPatch({}, patch);',
    },
  },
  {
    breaks: 'keeps the settings of a connector, set from its own workspace only',
    by: 'keeps no refusal of the tracker',
    replace: {
      from: 'const next = noteRefusal(storedSettingsOf(row.settings), place, setting, cause, now);',
      to: 'const next = storedSettingsOf(row.settings);',
    },
  },
  {
    breaks: 'keeps the name of a connector, given from its own workspace only (FRU-404)',
    by: 'names the connector of any workspace',
    replace: {
      after: 'async renameConnector(',
      from: 'eq(connectors.workspace_id, workspace), eq(connectors.id, connector)',
      to: 'sql`true`, eq(connectors.id, connector)',
    },
  },
  {
    breaks: 'keeps the name of a connector, given from its own workspace only (FRU-404)',
    by: 'reads no name back',
    replace: { after: 'async connectors(', from: 'name: connectors.name,', to: '' },
  },
  {
    breaks: 'removes a connector only from its own workspace, and its sites keep their notes in the worker again',
    by: 'removes a connector for any workspace',
    replace: {
      after: 'async removeConnector(',
      from: 'eq(connectors.workspace_id, workspace), eq(connectors.id, connector)',
      to: 'sql`true`, eq(connectors.id, connector)',
    },
  },
  {
    breaks: 'never lets a site write through the connector of another workspace',
    by: 'takes a connector of any workspace',
    replace: {
      after: 'async setDestinations(',
      from: '.where(and(eq(connectors.id, connector), eq(connectors.workspace_id, workspace)))',
      to: '.where(eq(connectors.id, connector))',
    },
  },
  {
    breaks: 'never lets a site write through the connector of another workspace',
    by: 'clears the destination of a site for any workspace',
    replace: {
      from: 'if (owned.length !== 1) return false;',
      to: 'if (destinations.length > 0 && owned.length !== 1) return false;',
    },
  },
  {
    breaks: 'keeps a destination with no team, for an address that only receives',
    by: 'gives a team to a destination that has none',
    replace: { from: 'team_id: destination.teamId ?? null,', to: "team_id: destination.teamId ?? 'team_default'," },
  },
  {
    breaks: 'keeps the destinations of a site in the order they were given, and the client map carries them',
    by: 'gives the places of a site last first',
    replace: {
      from: '.orderBy(sites.created_at, sites.id, site_destinations.position)',
      to: '.orderBy(sites.created_at, sites.id, desc(site_destinations.position))',
    },
  },
  {
    breaks: 'keeps the destinations of a site in the order they were given, and the client map carries them',
    by: 'forgets how a place is named',
    replace: { from: 'label: destination.label ?? null,', to: 'label: null,' },
  },
  {
    breaks: 'keeps the destinations of a site in the order they were given, and the client map carries them',
    by: 'answers a site that is added again with no place',
    replace: {
      from: 'const site = sitesFrom(rows)[0];',
      to: 'const site = sitesFrom(rows.map((row) => ({ ...row, connector_id: null })))[0];',
    },
  },
  {
    breaks: 'refuses a list of destinations in which one connector is of another workspace, and writes none of it',
    by: 'reads whose connector the first place has, and no other',
    replace: {
      from: 'new Set(destinations.map((destination) => destination.connector))',
      to: 'new Set(destinations.slice(0, 1).map((destination) => destination.connector))',
    },
  },
  {
    breaks: 'refuses a list of destinations in which one connector is of another workspace, and writes none of it',
    by: 'removes the places a site had when it refuses a list',
    replace: {
      from: 'if (ours.length !== 1) return false;',
      to: 'if (ours.length !== 1) { await tx.delete(site_destinations).where(eq(site_destinations.site_id, site)); return false; }',
    },
  },
  {
    breaks: 'clears the destinations of a site with an empty list, and a connector that is removed takes only its own',
    by: 'keeps the places of a site when the list is empty',
    replace: {
      from: 'await tx.delete(site_destinations).where(eq(site_destinations.site_id, site));',
      to: 'if (destinations.length > 0) await tx.delete(site_destinations).where(eq(site_destinations.site_id, site));',
    },
  },
  {
    breaks: 'clears the destinations of a site with an empty list, and a connector that is removed takes only its own',
    by: 'removes every place of a site with one of its connectors',
    wrap: (real) => ({
      ...real,
      async removeConnector(workspace, connector) {
        for (const site of await real.sites(workspace)) {
          if (site.destinations.some((destination) => destination.connector === connector)) {
            await real.setDestinations(workspace, site.id, []);
          }
        }

        return real.removeConnector(workspace, connector);
      },
    }),
  },
  {
    breaks: 'removes the destinations of a site with the site, and with its workspace, and only those',
    by: 'removes the places of every site of a workspace with one site',
    wrap: (real) => ({
      ...real,
      async removeSite(workspace, site) {
        for (const other of await real.sites(workspace)) await real.setDestinations(workspace, other.id, []);

        return real.removeSite(workspace, site);
      },
    }),
  },
  {
    breaks: 'removes the destinations of a site with the site, and with its workspace, and only those',
    by: 'removes the places of every site with a workspace',
    wrap: (real) => ({
      ...real,
      async deleteWorkspace(workspace) {
        for (const [site, client] of Object.entries(await real.clientMap())) {
          await real.setDestinations(client.workspace as string, site, []);
        }

        return real.deleteWorkspace(workspace);
      },
    }),
  },
  {
    breaks: 'keeps one whole list when two calls set the destinations of one site at the same moment',
    by: 'removes the places of a site, then adds the new ones one at a time, with a wait before each',
    // No transaction around the list: each place is added to what the site holds at that moment.
    wrap: (real) => ({
      ...real,
      async setDestinations(workspace, site, destinations) {
        if (!(await real.setDestinations(workspace, site, []))) return false;
        for (const destination of destinations) {
          await turn();
          const held = (await real.sites(workspace)).find(({ id }) => id === site)?.destinations ?? [];
          if (!(await real.setDestinations(workspace, site, [...held, destination]))) return false;
        }

        return true;
      },
    }),
  },
  {
    breaks: 'keeps the first moment of a refusal, and forgets it at the first call that works',
    by: 'writes the moment of every refusal',
    replace: { from: 'sql`${connectors.attention} IS DISTINCT FROM ${trouble ?? null}`', to: 'sql`true`' },
  },
  {
    breaks: 'gives one pair of Linear to the connectors of one workspace of Linear, in every workspace (FRU-633)',
    by: 'forgets every trouble, a key that lacks access too',
    replace: { from: "${connectors.attention} IN ('key-refused', 'connection-ended')", to: 'true' },
  },
  {
    breaks: 'gives the deliveries that are due, oldest first, up to the limit',
    by: 'gives the newest first',
    replace: {
      from: '.orderBy(deliveries.next_at, deliveries.created_at)',
      to: '.orderBy(desc(deliveries.next_at), deliveries.created_at)',
    },
  },
  {
    breaks: 'gives the deliveries that are due, oldest first, up to the limit',
    by: 'gives a delivery before it is due',
    replace: { from: 'lte(deliveries.next_at, now)', to: 'sql`true`' },
  },
  {
    breaks: 'removes a delivery that arrived, and no other',
    by: 'keeps a delivery that arrived',
    replace: {
      from: 'db.delete(deliveries).where(eq(deliveries.id, id))',
      to: "db.delete(deliveries).where(eq(deliveries.id, ''))",
    },
  },
  {
    breaks: 'writes what a failed attempt answered, and gives up when no other attempt is set',
    by: 'never gives up',
    replace: { from: 'next_at: outcome.nextAt ?? null,', to: 'next_at: outcome.nextAt ?? outcome.at,' },
  },
  {
    breaks: 'never writes a failure over a new attempt that somebody asked for',
    by: 'writes a failure whatever the count is',
    replace: { from: 'eq(deliveries.attempts, outcome.attempts)', to: 'sql`true`' },
  },
  {
    breaks: 'counts one failure when two attempts of one delivery answer at the same moment',
    by: 'writes a failure whatever the count is',
    replace: { from: 'eq(deliveries.attempts, outcome.attempts)', to: 'sql`true`' },
  },
  {
    breaks: 'starts the attempts again only for a delivery of this workspace and of this connector',
    by: 'starts them again for any workspace',
    replace: { after: 'async retryDelivery(', from: 'eq(connectors.workspace_id, workspace)', to: 'sql`true`' },
  },
  {
    breaks: 'starts the attempts again only for a delivery of this workspace and of this connector',
    by: 'keeps the count of the attempts before',
    replace: {
      after: 'async retryDelivery(',
      from: '.set({ next_at: now, attempts: 0 })',
      to: '.set({ next_at: now })',
    },
  },
  {
    breaks: 'starts the attempts of several deliveries again in one write, of this workspace only (FRU-717)',
    by: 'starts them again for any workspace',
    replace: { after: 'async retryDeliveries(', from: 'eq(connectors.workspace_id, workspace)', to: 'sql`true`' },
  },
  {
    breaks: 'starts the attempts of several deliveries again in one write, of this workspace only (FRU-717)',
    by: 'keeps the count of the attempts before',
    replace: {
      after: 'async retryDeliveries(',
      from: '.set({ next_at: now, attempts: 0 })',
      to: '.set({ next_at: now })',
    },
  },
  {
    breaks: 'lists the deliveries of a connector newest first, without their body, to its workspace only',
    by: 'lists them oldest first',
    replace: {
      from: '.orderBy(desc(deliveries.created_at), deliveries.id)',
      to: '.orderBy(deliveries.created_at, deliveries.id)',
    },
  },
  {
    breaks: 'lists the deliveries of a connector newest first, without their body, to its workspace only',
    by: 'lists them to any workspace',
    replace: {
      after: 'async deliveries(workspace, connector)',
      from: 'eq(connectors.workspace_id, workspace), eq(connectors.id, connector)',
      to: 'sql`true`, eq(connectors.id, connector)',
    },
  },
  {
    breaks: 'drops the deliveries that were given up before a moment, and keeps the ones still to send',
    by: 'drops the deliveries still to send too',
    replace: { from: 'and(isNull(deliveries.next_at), sql`COALESCE', to: 'and(sql`true`, sql`COALESCE' },
  },
  {
    breaks: 'keeps a domain once for a workspace, apart from the same domain of another one',
    by: 'keeps the same domain twice',
    wrap: (real) => {
      // What a table with no unique key on the workspace and the domain answers: a new row each time.
      const seen = new Set<string>();

      return {
        ...real,
        async addDomain(workspace, domain, now) {
          const row = await real.addDomain(workspace, domain, now);
          const key = `${workspace}\n${domain}`;
          if (!seen.has(key)) {
            seen.add(key);

            return row;
          }

          return { ...row, id: `${row.id}_again`, createdAt: now };
        },
      };
    },
  },
  {
    breaks: 'removes a domain only from its own workspace',
    by: 'removes a domain whatever its workspace',
    replace: {
      after: 'async removeDomain(',
      from: 'eq(domains.workspace_id, workspace), eq(domains.id, domain)',
      to: 'sql`true`, eq(domains.id, domain)',
    },
  },
  {
    breaks: 'writes what the DNS said of a domain, and keeps the first moment of a loss',
    by: 'writes each loss over the one before',
    replace: { from: 'IS NOT NULL AND ${domains.lost_at} IS NULL THEN', to: 'IS NOT NULL THEN' },
  },
  {
    breaks: 'gives the proven domains to ask again, longest ago first, up to the limit',
    by: 'asks again the domains that were never proven',
    replace: { from: 'isNotNull(domains.verified_at), or(', to: 'sql`true`, or(' },
  },
  {
    breaks: 'names the previews of a domain on a site of its own workspace only, and forgets them with the site',
    by: 'names a site of any workspace',
    replace: {
      after: 'async setPreviews(',
      from: '.where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))',
      to: '.where(eq(sites.id, site))',
    },
  },
  {
    breaks: 'removes the domains of a workspace it deletes, and only those',
    by: 'leaves the domains of a workspace it deletes',
    wrap: (real) => {
      // What a table with no cascade on the workspace would leave.
      const left = new Map<string, Awaited<ReturnType<AccountStore['domains']>>>();

      return {
        ...real,
        async deleteWorkspace(workspace) {
          left.set(workspace, await real.domains(workspace));
          await real.deleteWorkspace(workspace);
        },
        domains: async (workspace) => left.get(workspace) ?? real.domains(workspace),
      };
    },
  },
  {
    breaks:
      'serves one site by its id as the client map has it, the moment it is added, and no more once it goes (FRU-495)',
    by: 'answers the first site, whatever the id',
    replace: {
      from: '.where(and(eq(sites.id, site), notSuspended(db)))',
      to: '.where(notSuspended(db))',
    },
  },
  {
    breaks:
      'serves one site by its id as the client map has it, the moment it is added, and no more once it goes (FRU-495)',
    by: 'answers a site without its places',
    wrap: (real) => ({
      ...real,
      async client(site) {
        const found = await real.client(site);
        if (found === undefined) return undefined;
        const { destinations: _destinations, connector: _connector, teamId: _teamId, ...rest } = found;

        return rest;
      },
    }),
  },
  {
    breaks:
      'says that a site serves an origin the moment it is added, until the last site of that origin goes (FRU-495)',
    by: 'says that any origin is served once a site exists',
    replace: {
      from: '.where(and(eq(sites.origin, origin), notSuspended(db)))',
      to: '.where(notSuspended(db))',
    },
  },
  {
    breaks:
      'says that a site serves an origin the moment it is added, until the last site of that origin goes (FRU-495)',
    by: 'compares the origins without their case',
    replace: {
      from: '.where(and(eq(sites.origin, origin), notSuspended(db)))',
      to: '.where(and(sql`lower(${sites.origin}) = lower(${origin})`, notSuspended(db)))',
    },
  },
  {
    breaks: 'counts the deliveries that wait for each connector of one workspace, and no other (FRU-714)',
    by: 'counts the deliveries of every workspace',
    replace: {
      after: 'async waitingDeliveries(workspace) {',
      from: '.where(eq(connectors.workspace_id, workspace))',
      to: '.where(sql`true`)',
    },
  },
  {
    breaks: 'keeps the last delivery of a connector, and never an earlier one (FRU-714)',
    by: 'writes an earlier moment of a tracker over a later one',
    replace: {
      after: 'async noteDelivered(connector, at) {',
      from: 'or(isNull(connectors.delivered_at), lt(connectors.delivered_at, at))',
      to: 'sql`true`',
    },
  },
  {
    breaks: 'keeps the last delivery of a connector, and never an earlier one (FRU-714)',
    by: 'writes an earlier delivery of the queue over a later one',
    replace: {
      after: 'async settleDelivery(id, outcome) {',
      from: 'or(isNull(connectors.delivered_at), lt(connectors.delivered_at, outcome.at)),',
      to: 'sql`true`,',
    },
  },
  {
    breaks: 'removes a delivery that arrived, and no other',
    by: 'keeps no moment for a delivery that arrived',
    replace: {
      after: 'async settleDelivery(id, outcome) {',
      from: '.set({ delivered_at: outcome.at })',
      to: '.set({ delivered_at: sql`${connectors.delivered_at}` })',
    },
  },
  {
    breaks:
      'keeps the views of a person in a workspace of theirs, and reads, renames and removes theirs only (FRU-723)',
    by: 'reads the views of every person of the workspace',
    replace: {
      after: 'async savedViews(workspace, person) {',
      from: '.where(and(eq(member.organizationId, workspace), eq(member.userId, person)))',
      to: '.where(eq(member.organizationId, workspace))',
    },
  },
  {
    breaks:
      'keeps the views of a person in a workspace of theirs, and reads, renames and removes theirs only (FRU-723)',
    by: 'renames a view of anybody by its id',
    replace: {
      after: 'async renameSavedView(workspace, person, id, name) {',
      from: '.where(and(eq(saved_views.id, id), inArray(saved_views.member_id, membershipOf(db, workspace, person))))',
      to: '.where(eq(saved_views.id, id))',
    },
  },
  {
    breaks:
      'keeps the views of a person in a workspace of theirs, and reads, renames and removes theirs only (FRU-723)',
    by: 'removes a view of anybody by its id',
    replace: {
      after: 'async removeSavedView(workspace, person, id) {',
      from: '.where(and(eq(saved_views.id, id), inArray(saved_views.member_id, membershipOf(db, workspace, person))))',
      to: '.where(eq(saved_views.id, id))',
    },
  },
  {
    breaks: `keeps ${MAX_SAVED_VIEWS} views of a person in a workspace, also when several are saved at once (FRU-723)`,
    by: 'keeps one view more than the limit',
    replace: {
      from: 'if ((kept?.views ?? 0) >= MAX_SAVED_VIEWS)',
      to: 'if ((kept?.views ?? 0) > MAX_SAVED_VIEWS)',
    },
  },
  {
    breaks: 'keeps the appearance a person chose with their account alone, and a sign-in keeps it (FRU-716)',
    by: 'writes the appearance of one person on every account',
    replace: {
      after: 'async setAppearance(person, appearance) {',
      from: '.where(eq(user.id, person))',
      to: '.where(sql`true`)',
    },
  },
  {
    breaks: 'keeps the answer of a person to the funnel with their account alone, and the owner reads it (FRU-755)',
    by: 'writes the answer of one person on every account',
    replace: {
      after: 'async setAnalyticsConsent(person, consent, now, at = now) {',
      from: '.where(eq(user.id, person))',
      to: '.where(sql`true`)',
    },
  },
  {
    breaks: 'answers the first date of a way and the first note of a site once, and nothing for a site gone (FRU-755)',
    by: 'answers every note of a site as its first',
    replace: {
      after: 'async markFirstNote(site, now) {',
      from: '.where(and(eq(sites.id, site), isNull(sites.first_note_at)))',
      to: '.where(eq(sites.id, site))',
    },
  },
];

describeControls('AccountStore', accountCases, VIOLATIONS, PGLITE, async (change) => {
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

describe('the AccountStore conformance suite', () => {
  it('runs for every implementation the worker exports', () => {
    assert.deepEqual([...new Set(SUBJECTS.map((subject) => subject.factory))].sort(), factoriesOf('AccountStore'));
  });
});
