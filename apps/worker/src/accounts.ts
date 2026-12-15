import { isOneOf } from './one-of.ts';
import { createHash } from 'node:crypto';
import type { SiteStatus } from './site-statuses.ts';
import type { AppearanceChoice } from './appearance.ts';
import type { AnalyticsConsent } from './analytics.ts';
import { NOTE_STAGES, type NoteStage, type TaskIssue } from '@fruitback/shared';
import type { ClientMap } from './clients.ts';
import { PLUGIN_KINDS } from './trackers/kinds.ts';
import type { NewTask, TaskChange, TaskDefaultGone, TaskDefaults, TaskLabel, TasksChange } from './task-fields.ts';
import type { DestinationSettings, PlaceSetting, SettingsPatch } from './destination-settings.ts';

/**
 * People, teams and the sites a team reviews (FRU-96).
 *
 * Until here the worker knew clients, from its environment, and sessions, from a pairing code. With
 * `FRUITBACK_DATABASE_URL` it also knows who signed in, which workspaces they belong to, and which
 * sites each workspace reviews. The console writes those sites, and the worker reads them as its
 * client map: a site is a client whose workspace is its own.
 *
 * **The pairing code stays the only thing that opens a session.** Signing in by e-mail or by GitHub
 * ends with the worker minting a code for the account, in its workspace. Nothing here mints a token.
 */

/** An account is a person, known by an address a provider or a link proved they read. */
/** `locale` is the language the person reads: their e-mails are written in it (FRU-119). */
/** `suspended`: an administrator of the instance suspended the account (FRU-281). It acts nowhere. */
export type Account = { id: string; email: string; name?: string; locale?: string; suspended?: true };

/**
 * An address of an account beside its primary one (FRU-450). `providers`: the linked providers that
 * give it, verified. `verified`: Fruitback proved it itself.
 */
export type AccountAddress = { email: string; providers: string[]; verified: boolean; createdAt: number };

/** The longest name a person gives themself (FRU-249): the same bound as a workspace name. */
export const MAX_PERSON_NAME = 80;

/**
 * The name a person chose for their notes (FRU-249), or `undefined` for a value that is not one.
 *
 * One line: every run of white space, a separator of lines included, is one space, and the edges
 * go. No control character, no format character, no character of private use and none that is
 * unassigned: a direction mark or a character of no width would draw one name and hold another, in
 * a tracker that shows it as the author of a note. 1 to `MAX_PERSON_NAME` characters, counted as
 * JavaScript counts them, like a workspace name. NFC, so one name has one form.
 */
export function readPersonName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name === '' || name.length > MAX_PERSON_NAME) return undefined;

  return /[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/u.test(name) ? undefined : name;
}

/**
 * A language tag as `Intl` writes it, or `undefined` for a value that is not one.
 *
 * The value comes from a browser. It is stored and later chooses the words of an e-mail, so it is
 * parsed here and never kept as typed.
 */
export function readLocaleTag(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 35) return undefined;
  try {
    return new Intl.Locale(value.trim()).toString();
  } catch {
    return undefined;
  }
}

/**
 * A workspace: its id, for life, its name, and its short name (FRU-715), the `acme` of `/w/acme` in the
 * console, which `workspace-slug.ts` describes.
 */
export type Workspace = { id: string; name: string; slug: string };

/**
 * A workspace of an account, with its role there. `suspension`: an administrator of the instance
 * suspended it (FRU-282). `logoAt`: the instant its logo was sent (FRU-428), absent when it has none.
 */
export type Membership = {
  workspace: Workspace;
  role: Role;
  suspension?: WorkspaceSuspension;
  logoAt?: number;
};

/**
 * What `setWorkspaceSlug` did: written, already the one it had, held by another workspace, or no
 * such workspace.
 */
export type SlugChange = 'set' | 'unchanged' | 'taken' | 'not-found';

/**
 * A workspace that an administrator of the instance suspended (FRU-282): since when, in milliseconds,
 * and the reason they wrote, if any. `workspace-suspension.ts` says what it does.
 */
export type WorkspaceSuspension = { since: number; reason?: string };

/**
 * The logo of a workspace (FRU-428), as `workspace-logo.ts` checked it: its type, its bytes, and the
 * instant it was sent, which is the version of its address.
 */
export type WorkspaceLogo = { type: string; content: Uint8Array; updatedAt: number };

/**
 * The four roles of the design (board « My account »).
 *
 * - `owner`: everything, and the only one who can delete the workspace.
 * - `admin`: sites, sources and members.
 * - `member`: every site of the workspace, and the links to the tracker.
 * - `guest`: leaves and reads notes on the sites shared with them and no other (FRU-250), never sees
 *   the tracker, and does not read who the members are (FRU-149).
 */
export const ROLES = ['owner', 'admin', 'member', 'guest'] as const;
export type Role = (typeof ROLES)[number];

/** What a person can do in a workspace. Each one is a route of the console. */
export const ACTIONS = [
  'read-feedback',
  'see-tracker',
  'read-members',
  'manage-sites',
  'manage-members',
  'manage-workspace',
  'delete-workspace',
] as const;
export type Action = (typeof ACTIONS)[number];

const RIGHTS: Record<Role, readonly Action[]> = {
  owner: ACTIONS,
  admin: ['read-feedback', 'see-tracker', 'read-members', 'manage-sites', 'manage-members', 'manage-workspace'],
  member: ['read-feedback', 'see-tracker', 'read-members'],
  guest: ['read-feedback'],
};

/** Whether this role may do this. The one table, so a route cannot hold its own copy of the rule. */
export function can(role: Role, action: Action): boolean {
  return RIGHTS[role].includes(action);
}

/**
 * The sites of a workspace a person reads (FRU-250): every one for a role other than `guest`, and for
 * a guest the ones shared with them, by id. A guest with none is a member who reads no site.
 */
export type Reach = { role: Role; sites: 'every' | readonly string[] };

/** FRU-723: the filters of a view, by their name in the address of the Notes screen of the console. */
export type SavedViewFilters = Readonly<Record<string, string>>;

/** FRU-723: a view a person keeps in a workspace: a name, and the filters of the Notes screen. */
export type SavedView = { id: string; name: string; filters: SavedViewFilters; createdAt: number };

/** FRU-723: the views a person keeps in one workspace. The bar of the console shows them all. */
export const MAX_SAVED_VIEWS = 20;

/**
 * How many sites one invitation of a guest names. The console names one; the model takes a few,
 * and the bound is what one request may write.
 */
export const MAX_GUEST_SITES = 10;

/**
 * Whether this reach reads this site. `undefined` reach: not a member, nothing. `undefined` site: a
 * thing of the workspace that names no site (a picture sent before FRU-250), which a guest does not read.
 */
export function readsSite(reach: Reach | undefined, site: string | undefined): boolean {
  if (reach === undefined) return false;
  if (reach.sites === 'every') return true;

  return site !== undefined && reach.sites.includes(site);
}

/** The ones of `sites` this reach reads, in their order. */
export function readableSites<T extends { id: string }>(sites: readonly T[], reach: Reach): T[] {
  return sites.filter((site) => readsSite(reach, site.id));
}

/** A site as the invitations and the members name it (FRU-250): its id and its address. */
export type SharedSite = { id: string; origin: string };

/**
 * A member of a workspace and their person, as `list-members` of the organization plugin of
 * better-auth answers them (FRU-496): the row of `member`, and four fields of `user`.
 */
export type WorkspaceMember = {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: Date;
  user: { id: string; name: string; email: string; image: string | null };
};

/** One page of the members of a workspace (FRU-496), and how many members the search finds in all. */
export type MembersPage = { members: WorkspaceMember[]; total: number };

/** An invitation as the organization plugin keeps it: its row of `invitation`, every column. */
export type InvitationRow = {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  inviterId: string;
  mailed: boolean | null;
};

/** A site as a list to choose one names it (FRU-497): no destination and no count. */
export type SiteChoice = { id: string; origin: string; visibility: Visibility };

/** What a page of the sites of a workspace holds (FRU-497). `only`: the sites a guest reads. */
export type SitePageQuery = { q?: string; offset: number; limit: number; only?: readonly string[] };

/** What a page of `siteChoices` holds (FRU-497). `after`: the address of the last site before it. */
export type SiteChoiceQuery = { q?: string; after?: string; limit: number; only?: readonly string[] };

/** The sites of `reach` for a page of sites: absent for a reach of every site (FRU-497). */
export function onlyOf(reach: Reach): { only?: readonly string[] } {
  return reach.sites === 'every' ? {} : { only: reach.sites };
}

/** How many agent keys one workspace holds (FRU-461). A connection of OAuth counts as one (FRU-467). */
export const MAX_AGENT_KEYS = 20;

/** How many clients of OAuth that nobody approved yet the instance holds (FRU-467); the oldest go first. */
export const MAX_OAUTH_CLIENTS = 1000;

/**
 * An agent key of a workspace (FRU-461), as the store reads it: never the key, which the worker does
 * not keep. `write`: the key may reply, set a status and change a task, beside the reads. `agent-keys.ts` says what
 * a key reaches.
 */
export type AgentKey = {
  id: string;
  workspaceId: string;
  name: string;
  sites: SharedSite[];
  write: boolean;
  /**
   * FRU-780: the key lists, reads, creates and changes the sites of its workspace. It is of no use
   * when its member cannot `manage-sites`: `grantOf` reads the role at each request.
   */
  manageSites: boolean;
  /**
   * On a site that everyone reads, the key reads only the notes of a known person: decision 7 of
   * `agents.md`. The team turns it off at the creation of the key, knowing it.
   */
  verifiedOnly: boolean;
  /** The account of the member who made the key. */
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  /** When the key last opened a request of `/mcp` (FRU-462), to `AGENT_KEY_USE_STEP_MS`. Absent: never. */
  lastUsedAt?: number;
  /** The client of a connection of OAuth (FRU-467). Absent: a key made in the console, with a secret. */
  client?: { id: string; name: string; host: string };
};

/**
 * A client of OAuth that registered itself (FRU-467, `oauth.ts`). `host` is the one host of all its
 * `redirectUris`: the name a person reads on the consent page. `secretHash`: the digest of its secret,
 * for a client that asked for one.
 */
export type OAuthClient = {
  id: string;
  name: string;
  redirectUris: string[];
  host: string;
  secretHash?: string;
  createdAt: number;
};

/** A token of a connection of OAuth, as the store reads it: its key, its kind, its end, its spending. */
export type OAuthToken = {
  keyId: string;
  workspace: string;
  clientId: string;
  kind: 'access' | 'refresh';
  expiresAt: number;
  usedAt?: number;
};

/**
 * How stale the last use of a key may be. A request writes the use only when the one kept is older:
 * an agent that calls `/mcp` ten times a second writes it once a minute.
 */
export const AGENT_KEY_USE_STEP_MS = 60_000;

/** One write of an agent key (FRU-464). `status`: the status it set, for `action: 'status'`. */
/** What an agent key writes, as its log names it: `AgentWrite`. */
export const AGENT_WRITE_ACTIONS = ['reply', 'status', 'task', 'create', 'site-create', 'site-update'] as const;

export type AgentWrite = {
  key: string;
  keyName: string;
  site: string;
  note: string;
  /**
   * FRU-659: `task`, the fields of a task (`update_task`); `create`, a task written (`create_task`), with its status.
   * FRU-780: `site-create` and `site-update`, a site made or changed. `note` is then empty.
   */
  action: (typeof AGENT_WRITE_ACTIONS)[number];
  status?: string;
  at: number;
};

/** How many writes of one key the log answers, the newest first. */
export const AGENT_WRITES_LISTED = 100;

/** A key to write: its digest, never the key. */
export type NewAgentKey = Omit<AgentKey, 'id' | 'workspaceId' | 'sites' | 'lastUsedAt' | 'client'> & {
  /** The digest of the secret of a key; absent for a connection of OAuth, which has none. */
  keyHash?: string;
  sites: readonly string[];
  /** The client of OAuth of a connection (FRU-467). */
  clientId?: string;
};

/**
 * Who reads the notes of a site: the two words of the design (P2) in place of the three modes.
 *
 * `members` is `read: 'authenticated'`, with a session of the workspace. `everyone` is `public`.
 */
export const VISIBILITIES = ['members', 'everyone'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/**
 * Who may leave a note on a site (FRU-330, the decision of Mathieu of 2026-10-20 on FRU-286).
 *
 * - `members`, « Members only »: a note, a reply and a picture need a session of somebody who reads
 *   the site. The default of a new site that its members read.
 * - `anyone`, « Anyone on the page »: a note with no session is kept, as a claim. Every site made
 *   before FRU-330 has this value: the migration `0021` gives it.
 *
 * FRU-703: it decides on every site. A site that everyone reads and `members` write is « Read only ».
 * `0052` gives `anyone` to every site that everyone read, as they took a note from anybody.
 */
export const WRITERS = ['members', 'anyone'] as const;
export type Writers = (typeof WRITERS)[number];

/** What a new site takes when nobody chose (FRU-330): closed. */
export const DEFAULT_WRITERS: Writers = 'members';

/**
 * Who writes on a new site when the caller does not say (FRU-703). A site that everyone reads is open
 * to anybody, as such a site always was: a caller of before (the extension) asks for a public site.
 */
export function defaultWriters(visibility: Visibility): Writers {
  return visibility === 'everyone' ? 'anyone' : DEFAULT_WRITERS;
}

/**
 * What a visitor with no account may do to a note of their own (FRU-703): change its text
 * (`visitorEdit`) or take it back (`visitorDelete`). FRU-707: the same values say what a visitor may do
 * to a note of another visitor (`VisitorOthersRights`), on a site that holds the notes of its visitors.
 *
 * - `never`: not at all.
 * - `while-open`: while the note is not done nor closed. The default of a new site (the mockup).
 *
 * No value lets a visitor act on a note that is done or closed: a visitor acts on their own notes
 * that are still open, and on nothing else (the decision for FRU-699). The mockup's « Allowed » is
 * not offered for that reason.
 *
 * Only a note the visitor left counts (FRU-700): the worker checks it, the widget only shows it. Every
 * site of before FRU-703 is `never`: the migration `0052` gives it, so no site changes.
 */
export const VISITOR_RIGHTS = ['never', 'while-open'] as const;
export type VisitorRight = (typeof VISITOR_RIGHTS)[number];

/** What a new site takes when nobody chose (FRU-703): the level « Contribute » of the mockup. */
export const DEFAULT_VISITOR_RIGHT: VisitorRight = 'while-open';

/**
 * What a visitor with no account may do to an open note of **another visitor** (FRU-707), the column
 * « On notes of others » of the tab « Access »: change its text (`edit`), take it back (`delete`), or
 * put it in another status of the site (`status`). The level « Collaborate » opens the three.
 *
 * - Each is `never` or `while-open`, and `never` on every site until an admin opens it: the migration
 *   `0068` gives `never` to every site, and so does a new site.
 * - Only on a site that holds the notes of its visitors (`holdVisitorNotes`): a member approved each
 *   note before it showed on the page. The console refuses the setting without it (`400
 *   collaborate-needs-hold`), and `clientOf` gives none of them to a site without it.
 * - **Never on a note of a member**, nor on a note done or closed: the routes read the author in the
 *   index (`visitor:` only) and the stage in the store.
 * - Every action keeps what was before, whatever « Keep every version » says, so a member undoes it:
 *   the text of before for an edit and a deletion, the status of before for a status (`note-versions.ts`).
 */
export type VisitorOthersRights = { edit: VisitorRight; delete: VisitorRight; status: VisitorRight };

/** Every right closed: a new site, and every site of before FRU-707. */
export const NO_RIGHTS_ON_OTHERS: VisitorOthersRights = { edit: 'never', delete: 'never', status: 'never' };

/** Whether a visitor may do anything to the notes of others: one right at least is open. */
export function opensOthers(rights: VisitorOthersRights): boolean {
  return rights.edit !== 'never' || rights.delete !== 'never' || rights.status !== 'never';
}

/**
 * The notes a visitor with no account may leave on a site in an hour (FRU-704), as the card
 * « Safeguards » of the tab « Access » offers them: `checkVisitorNotes` of `rate-limit.ts` counts
 * them. `0` is « No limit ». A member, and a page that signs its reporter, are not counted.
 */
export const VISITOR_NOTE_LIMITS = [0, 5, 10, 20, 50] as const;
export type VisitorNoteLimit = (typeof VISITOR_NOTE_LIMITS)[number];

/**
 * What a site takes when nobody chose (FRU-704): 10, the value of the mockup. `0056` gives it to every
 * site of before too: Fruitback has no users yet, and a site open to anybody is the one to protect.
 */
export const DEFAULT_VISITOR_NOTES_PER_HOUR: VisitorNoteLimit = 10;

/**
 * How the worker knows a visitor with no account as the author of their notes (FRU-706), the card
 * « How a visitor is recognised » of the tab « Access ».
 *
 * - `browser`: the key of their browser (FRU-700). The default, and the value of every site of before.
 * - `signed`: the backend of the site signs who the visitor is, with the key of the site
 *   (`identityKey`), in a token the widget sends (`init({ identityToken })`). Their notes are theirs on
 *   every device. A token that does not verify falls back on the key of the browser.
 *
 * - `email` (FRU-705): the key of the browser, and an address the visitor confirms by a link before
 *   their first edit or deletion. Once confirmed, their notes are theirs on every browser that
 *   confirmed the same address. An address not confirmed gives no right.
 */
export const VISITOR_IDENTITIES = ['browser', 'signed', 'email'] as const;
export type VisitorIdentity = (typeof VISITOR_IDENTITIES)[number];

/**
 * How many days a note its visitor deleted is kept before it is erased for good (FRU-704), as the line
 * « Deleted notes » of the card « Safeguards » offers them: `deleted-notes.ts`. A member restores it
 * meanwhile. 30 by default, the value of the mockup, for the sites of before too.
 */
export const DELETED_NOTE_KEEPS = [7, 30, 90] as const;
export type DeletedNoteKeep = (typeof DELETED_NOTE_KEEPS)[number];
export const DEFAULT_DELETED_NOTE_KEEP: DeletedNoteKeep = 30;

/**
 * Where the notes of a site go: a connector of its workspace, and the place inside it. A tracker has
 * places, so `teamId` is required for one. An address that only receives has none (FRU-122).
 *
 * `teamId` is a team of Linear, or the repository `owner/name` of a `github` connector (FRU-359).
 */
export type Destination = {
  connector: string;
  teamId?: string;
  projectId?: string;
  /** How a member reads this place when they choose it (FRU-123): « Linear · Design ». */
  label?: string;
  /**
   * FRU-382: whether the repository of a `github` destination is private, as GitHub last said it.
   * The worker learns it when the destination is written and when a note goes there, never from a
   * request. Absent: not known (another kind of connector, or GitHub did not answer).
   */
  private?: boolean;
  /**
   * FRU-574: the page of the team of a `linear` destination at Linear, built by the worker from the
   * keys Linear answers when the destination is written (`linearTeamUrl`). Never from a request.
   * Absent: another kind of connector, a destination written before, or Linear gave no key.
   */
  url?: string;
  /**
   * FRU-640: the tracker refused this place when a note went there. The worker writes it, never a
   * request, and a new list of destinations clears it. Absent: no refusal since the list was written.
   */
  attention?: DestinationAttention;
};

/**
 * Why a destination cannot take notes until somebody changes it (FRU-640).
 *
 * - `place-gone`: the team or the project is not in the tracker now, or the project is in another team.
 */
export const DESTINATION_TROUBLES = ['place-gone'] as const;
export type DestinationTrouble = (typeof DESTINATION_TROUBLES)[number];

/** `since` is the first refusal, so that the console says how long the notes did not leave. */
export type DestinationAttention = { reason: DestinationTrouble; since: string };

/**
 * How many places a site can send to (FRU-123). A read asks each one, so the number is the cost of
 * a page that opens: it stays small.
 */
export const MAX_DESTINATIONS = 5;

export type Site = {
  id: string;
  workspaceId: string;
  origin: string;
  visibility: Visibility;
  /** Who may leave a note (FRU-330). It decides on every site since FRU-703. */
  writers: Writers;
  /** Whether a visitor changes the text of their own note (FRU-703). */
  visitorEdit: VisitorRight;
  /** Whether a visitor takes back their own note (FRU-703). */
  visitorDelete: VisitorRight;
  /** What a visitor does to an open note of another visitor (FRU-707): `VisitorOthersRights`. */
  visitorOthers: VisitorOthersRights;
  /** The notes a visitor with no account leaves in an hour, `0` for no limit (FRU-704). */
  visitorNotesPerHour: VisitorNoteLimit;
  /** Whether a note of a visitor waits for a member before it goes to its place (FRU-704). */
  holdVisitorNotes: boolean;
  /** Whether an edit or a deletion of a note keeps the version of before (FRU-704): `note-versions.ts`. */
  keepNoteVersions: boolean;
  /** The days a note its visitor deleted is kept, then erased for good (FRU-704): `deleted-notes.ts`. */
  deletedNotesKeepDays: DeletedNoteKeep;
  /** How a visitor is recognised (FRU-706). `signed` gives nothing to the routes without `identityKey`. */
  visitorIdentity: VisitorIdentity;
  /**
   * FRU-706: the key the backend of the site signs its visitors with, sealed with `FRUITBACK_SECRETS_KEY`
   * (`secrets.ts`). Absent: none was made. WARNING: never in an answer of the console. The console
   * shows the key once, when it is made (`POST …/sites/<id>/identity-key`), and says only whether
   * there is one after that.
   */
  identityKey?: string;
  /**
   * Whether a visitor is offered one e-mail when their note is done (FRU-604). Off by default, and of
   * no effect on a site whose notes come from its members only: `offersDoneNotice`.
   */
  notifyDone: boolean;
  /**
   * Where the notes of this site can go, in the order an admin gave (FRU-123). The first one is
   * where a note goes when nobody chose. Empty: the notes stay in the worker's own store.
   */
  destinations: Destination[];
};

/**
 * A domain a workspace says it owns (FRU-103), and what the DNS said of it. `domain-proof.ts` says
 * what the proof is, and `proofState` reads the two instants.
 *
 * - `verifiedAt`: the last time the DNS showed the record. Absent: never.
 * - `lostAt`: the first time the DNS answered without it, after it had shown it. Absent: not lost.
 * - `checkedAt`: the last time the DNS was asked, whatever it said.
 * - `previewsSite`: the site whose previews are the subdomains of this domain. One site at most: a
 *   page under the domain must belong to one site. It says what an admin asked, and holds only
 *   while the proof does.
 */
export type Domain = {
  id: string;
  workspaceId: string;
  domain: string;
  createdAt: number;
  verifiedAt?: number;
  lostAt?: number;
  checkedAt?: number;
  previewsSite?: string;
};

/** How many domains a workspace can hold. Each one is a question to the DNS, again and again. */
export const MAX_DOMAINS = 20;

/**
 * The name of a destination outside the worker (FRU-123): the widget of a member holds it, and sends
 * it back to choose. It says nothing of the connector or of the team, whose ids stay in the worker.
 * It is the same for as long as the site sends to that place.
 */
export function destinationId(site: string, destination: Destination): string {
  const named = [site, destination.connector, destination.teamId ?? '', destination.projectId ?? ''].join('\n');

  return `dst_${createHash('sha256').update(named).digest('hex').slice(0, 20)}`;
}

/**
 * What a workspace can connect. `linear` and `github` are trackers: the notes live there. `rest` is
 * an address that receives each note, while the notes stay in the worker (FRU-122).
 *
 * A `github` connector keeps the id of an installation of the GitHub App of the worker (FRU-359),
 * and nothing more. The key of the App is in the environment of the worker.
 *
 * A `claude-routine` connector (FRU-594) is no place of a note: it is what the trigger of a site
 * calls to start a Claude Code routine (`claude-routine.ts`). It keeps the Fire URL and the token,
 * sealed. A `cursor-agent` connector (FRU-596) is one too: it starts a Cursor Cloud Agent
 * (`cursor-agent.ts`), and keeps an API key of Cursor, the repository and its member, sealed.
 *
 * The kinds of `PLUGIN_KINDS` (FRU-621) are the trackers that come as a plugin of `trackers/`: Jira,
 * GitLab, Slack, ClickUp, Asana. Each keeps its credential sealed, as `trackers/plugin.ts` says.
 */
export const CONNECTOR_KINDS = ['linear', 'rest', 'github', 'claude-routine', 'cursor-agent', ...PLUGIN_KINDS] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export type DueDelivery = { id: string; connectorId: string; body: string; attempts: number };

export type DeliveryOutcome =
  /** `at`: the moment the address took it, the last delivery of its connector (FRU-714). */
  | { delivered: true; at: number }
  /** `attempts` is the count the attempt started from: see `settleDelivery`. */
  | { delivered: false; attempts: number; at: number; status?: number; error?: string; nextAt?: number };

/**
 * What a delivery sends (FRU-468): a note to its place, or the call of a trigger that starts an
 * agent, which carries ids only. Only the first is the place of a note. `note.edited` (FRU-605): the
 * author changed the text of a note already sent, ids only too; `note.withdrawn`: they withdrew it; `note.moved`: they moved it.
 * `note.status_changed`, `note.replied` and `note.updated` (FRU-660): a status, a reply or a field of
 * the task changed, ids and names only (`note-events.ts`).
 */
export const DELIVERY_EVENTS = [
  'note.created',
  'agent.requested',
  'note.edited',
  'note.moved',
  'note.withdrawn',
  'note.status_changed',
  'note.replied',
  'note.updated',
] as const;
export type DeliveryEvent = (typeof DELIVERY_EVENTS)[number];

/** The kinds of connector the trigger of a site can call (FRU-468, FRU-594, FRU-596). */
export const AGENT_RECEIVER_KINDS = [
  'rest',
  'claude-routine',
  'cursor-agent',
] as const satisfies readonly ConnectorKind[];

/** The kinds of connector that start an agent on a platform, and are no place of a note (FRU-594, FRU-596). */
export const AGENT_PLATFORM_KINDS = ['claude-routine', 'cursor-agent'] as const satisfies readonly ConnectorKind[];

export function isAgentPlatform(kind: string): kind is (typeof AGENT_PLATFORM_KINDS)[number] {
  return (AGENT_PLATFORM_KINDS as readonly string[]).includes(kind);
}

/**
 * The key of one run of a Cursor Cloud Agent (FRU-596), as the store answers it: never the key, and
 * never its digest. `notes` are the ids `get_note` takes; `createdBy` is the member whose rights it
 * reads at each request.
 */
export type RunKey = {
  id: string;
  workspaceId: string;
  connectorId: string;
  /** The call of the queue that made it: its other attempts' keys go with it (`dropRunKeysOf`). */
  delivery: string;
  site: string;
  notes: string[];
  reply: boolean;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
};

/**
 * The session a routine started for a call (FRU-594): the site and what Fruitback calls its notes,
 * never their text, and the address the routine answered.
 */
export type AgentSession = { id: string; site?: string; identifiers: string[]; url: string; startedAt: string };

/** A session is kept this long, then dropped with the deliveries given up. */
export const AGENT_SESSION_KEPT_DAYS = 30;

/** The moments a trigger of a site starts an agent at (FRU-468). */
export const AGENT_MOMENTS = ['verified-note', 'moved-to-todo'] as const;
export type AgentMoment = (typeof AGENT_MOMENTS)[number];

/**
 * The trigger of a site (FRU-468): the address that receives it calls (a `rest` connector of the
 * workspace), the moment, and whether it is on. `waiting`: the calls of this site that did not arrive
 * yet, in the queue of that address.
 */
export type AgentTrigger = { connector: string; moment: AgentMoment; enabled: boolean; waiting: number };

/** A delivery as the console reads it. The body is not here: it holds a note. */
export type PendingDelivery = {
  id: string;
  /** Absent from a worker of before FRU-468: `note.created`. */
  event?: DeliveryEvent;
  createdAt: string;
  attempts: number;
  /** Absent: the worker gave up, and somebody must ask for a new attempt. */
  nextAt?: string;
  lastStatus?: number;
  lastError?: string;
};

/**
 * Why a connector cannot be used until somebody acts (FRU-102). Each one is a refusal of the tracker,
 * never a tracker that is down: an outage is nobody's fault, and it ends with nothing to do.
 *
 * - `key-refused`: the tracker does not accept the key or the token.
 * - `key-lacks-access`: the tracker knows the key, and the key may not do what the worker asks.
 * - `connection-ended`: the tracker refused to refresh the token of an OAuth connection.
 * - `routine-gone` (FRU-627): the `/fire` of a Claude Code routine answered `404`. The routine or its
 *   API trigger was deleted, and no call starts it until somebody connects one again.
 */
export const CONNECTOR_TROUBLES = ['key-refused', 'key-lacks-access', 'connection-ended', 'routine-gone'] as const;
export type ConnectorTrouble = (typeof CONNECTOR_TROUBLES)[number];

/** `since` is the first refusal of this kind, so the console says how long the notes did not leave. */
export type ConnectorAttention = { reason: ConnectorTrouble; since: string };

/**
 * What a workspace sets on a connector (FRU-102), in the panel of the connector.
 *
 * - `showComments`: the replies of the tracker come back to the widget as replies. It can only take
 *   them away: a worker that hides them everywhere (`FRUITBACK_HIDE_COMMENTS=1`) still hides them.
 * - `stages`: the exceptions to the projection by type, by **id** of the state of the tracker, never
 *   by its name. A state that is renamed keeps its colour. A state with no entry takes the stage of
 *   its type, as before.
 * - The settings of its destinations (FRU-743, `destination-settings.ts`): each one optional, and absent
 *   is the behaviour of before.
 */
export type ConnectorSettings = {
  showComments: boolean;
  stages: Readonly<Record<string, NoteStage>>;
} & DestinationSettings;

export const DEFAULT_CONNECTOR_SETTINGS: ConnectorSettings = { showComments: true, stages: {} };

/** A Linear team has some ten states. This bounds what one connector keeps, whatever a request sends. */
export const MAX_STAGE_EXCEPTIONS = 200;

/** An id of a state of a tracker, as a key of `stages`. */
const STATE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The settings of a connector from what a row or a request holds, or `undefined` for a value that is
 * not settings. Nothing is folded: a stage this build does not know, or one entry too many, refuses
 * the whole value.
 */
export function readConnectorSettings(value: unknown): ConnectorSettings | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { showComments = true, stages = {} } = value as Record<string, unknown>;
  if (typeof showComments !== 'boolean') return undefined;
  if (typeof stages !== 'object' || stages === null || Array.isArray(stages)) return undefined;
  const entries = Object.entries(stages);
  if (entries.length > MAX_STAGE_EXCEPTIONS) return undefined;
  const kept: Record<string, NoteStage> = {};
  for (const [state, stage] of entries) {
    if (!STATE_ID.test(state) || !isOneOf(stage, NOTE_STAGES)) return undefined;
    kept[state] = stage as NoteStage;
  }

  return { showComments, stages: kept };
}

/**
 * A connector as the console reads it. The key is not here, and no route answers it.
 *
 * `attention` absent: the last call the tracker answered was not a refusal.
 */
export type Connector = {
  id: string;
  workspaceId: string;
  kind: ConnectorKind;
  label: string;
  /**
   * The name a workspace gave the connector (FRU-404), so that two connectors of one kind read apart.
   * Absent: none was given. `label` stays the worker's own words, which the console reads.
   */
  name?: string;
  createdAt: string;
  attention?: ConnectorAttention;
  settings: ConnectorSettings;
  /**
   * When the last send to it arrived (FRU-714): a note that its tracker took, or a delivery of the
   * queue that its address took. Absent: none arrived since the worker keeps it.
   */
  deliveredAt?: string;
};

/** How a sign-in method names the person. `email` is the link, and its subject is the address. */
export const PROVIDERS = ['email', 'github', 'google', 'linear'] as const;
export type Provider = (typeof PROVIDERS)[number];

export type AccountStore = {
  /**
   * The account behind this sign-in, created on the first one.
   *
   * **Two providers that prove the same address are one account.** A provider that did not verify
   * the address must not call this: an unverified address would join the account of its owner.
   */
  signIn(login: {
    provider: Provider;
    subject: string;
    email: string;
    name?: string;
    /** Kept only for an account that has no language yet: a sign-in from another browser changes nothing. */
    locale?: string;
  }): Promise<Account>;
  account(id: string): Promise<Account | undefined>;
  /**
   * The addresses of an account that something proved, beside `user.email` (FRU-450): see
   * `account-emails.ts`. The primary address is there only when a provider brought it.
   */
  addresses(account: string): Promise<AccountAddress[]>;
  /** The account that has this address, as its primary address or as another one. */
  ownerOfAddress(email: string): Promise<string | undefined>;
  /**
   * The address a provider gives the account now, at a link or a sign-in (FRU-450). `undefined`: it
   * gave none, or none that it verified. The provider leaves the address it gave before; an address
   * of another account is not taken, and nothing says so.
   */
  noteProviderAddress(account: string, provider: string, email: string | undefined, now: number): Promise<void>;
  /** Fruitback proved this address for the account (its link was opened). `taken`: another account has it. */
  verifyAddress(account: string, email: string, now: number): Promise<'added' | 'taken'>;
  /** Takes an address away by hand. Never the primary one, nor one that a linked provider gives. */
  removeAddress(account: string, email: string): Promise<'removed' | 'not-found' | 'primary' | 'provider'>;
  /** Whether this provider alone proves the primary address: unlinking it would leave it unproved. */
  providerHoldsPrimary(account: string, provider: string): Promise<boolean>;
  /**
   * Makes an address of the account its primary one. The one of before stays, as proved by Fruitback.
   * `undefined`: the address is not one of the account.
   */
  makePrimary(account: string, email: string, now: number): Promise<{ before: string } | undefined>;
  /**
   * Whether this account is the administrator of the instance (FRU-261), read in the database at each
   * call: `role` of `user` is `admin`, and the account is not banned. `instance-admin.ts` says why.
   */
  isInstanceAdmin(account: string): Promise<boolean>;
  /** The language the person chose. `undefined` removes the choice. */
  setLocale(account: string, locale: string | undefined): Promise<void>;
  /**
   * The look of the console the person chose (FRU-716), as it was kept: an object, or `undefined`
   * for none. Read for `GET /console/me` alone, so no other answer carries it.
   */
  appearanceOf(account: string): Promise<Record<string, unknown> | undefined>;
  /** Keeps the look of the console the person chose, checked by `readAppearanceChoice`. `undefined` removes it. */
  setAppearance(account: string, appearance: AppearanceChoice | undefined): Promise<void>;
  /**
   * The consent of the person to the funnel of the Cloud (FRU-755) and when they gave it (FRU-769), or
   * `undefined` when they did not answer. `at` is absent when the account holds no date. `analytics.ts`
   * reads it before a step names the account, and names it only within 180 days of `at` (FRU-772);
   * `GET /console/me` gives it, and the console keeps the more recent of it and the answer of its browser.
   */
  analyticsAnswerOf(account: string): Promise<{ consent: AnalyticsConsent; at?: number } | undefined>;
  /**
   * Keeps the consent of the person, and when they gave it: `at`, or `now` without it. `undefined`
   * removes both.
   */
  setAnalyticsConsent(account: string, consent: AnalyticsConsent | undefined, now: number, at?: number): Promise<void>;
  /**
   * The owner of a workspace, their consent (FRU-755) and when they gave it (FRU-772), for a step a
   * visitor of one of its sites caused. The first owner when there are several. `undefined`: no such
   * workspace, or no owner.
   */
  ownerConsentOf(workspace: string): Promise<{ account: string; consent?: AnalyticsConsent; at?: number } | undefined>;
  /**
   * The name the person chose for their notes (FRU-249), read by `readPersonName`. A later sign-in
   * does not write over it: a provider gives a name only to an account that has none.
   */
  setName(account: string, name: string): Promise<void>;
  /** The language of the account behind this address, if there is one and it has one. */
  localeOf(email: string): Promise<string | undefined>;
  createWorkspace(name: string, owner: string): Promise<Workspace>;
  /** Every workspace this account belongs to, with its role there, oldest first: `Membership`. */
  memberships(account: string): Promise<Membership[]>;
  /**
   * Whether a short name (FRU-715) is the one of a workspace, or one that a workspace left less than
   * `FORMER_SLUG_DAYS` days before `now`. A new workspace gets a name that this says is free.
   */
  slugTaken(slug: string, now: number): Promise<boolean>;
  /**
   * Gives a workspace the short name `slug`, which `readWorkspaceSlug` read. Its short name of before
   * waits `FORMER_SLUG_DAYS` days, its own: `taken` for any other workspace in that time, and back to
   * it at once if it takes it again. A workspace keeps `MAX_FORMER_SLUGS` of them at most. One change
   * on the instance at a time: two workspaces that ask for one name at once get it once.
   */
  setWorkspaceSlug(workspace: string, slug: string, now: number): Promise<SlugChange>;
  /**
   * The short names that these workspaces left and that still open them at `now` (FRU-715), newest
   * first, by workspace. A workspace that has none is absent. `GET /console/me` alone reads them.
   */
  formerSlugs(workspaces: readonly string[], now: number): Promise<ReadonlyMap<string, readonly string[]>>;
  /** The logo of a workspace (FRU-428), or `undefined` when it has none. */
  logo(workspace: string): Promise<WorkspaceLogo | undefined>;
  /** Writes the logo of a workspace over the one it had. The caller checked it: `checkLogo`. */
  setLogo(workspace: string, logo: WorkspaceLogo): Promise<void>;
  /** Removes the logo of a workspace. `false` when it had none. */
  removeLogo(workspace: string): Promise<boolean>;
  /** The suspension of a workspace (FRU-282), or `undefined` for one that is not suspended or does not exist. */
  suspension(workspace: string): Promise<WorkspaceSuspension | undefined>;
  /**
   * The role of `account` in `workspace`, or `undefined` for somebody who is not a member. A suspended
   * account (FRU-281) has no role: every caller asks it of the account that acts.
   */
  role(workspace: string, account: string): Promise<Role | undefined>;
  /**
   * The role of `account` in `workspace` and the sites it reads there (FRU-250), in one read, or
   * `undefined` for somebody who is not a member, and for a suspended account (FRU-281). Every route
   * that answers a thing of one site asks this, and `readsSite` reads it.
   */
  reach(workspace: string, account: string): Promise<Reach | undefined>;
  /**
   * The sites an invitation of `workspace` names (FRU-250). `false` when one of them is not a site of
   * this workspace, and then nothing is written.
   */
  shareByInvitation(workspace: string, invitation: string, sites: readonly string[]): Promise<boolean>;
  /** The sites each of these invitations names, by invitation id. An invitation that names none is absent. */
  sitesOfInvitations(invitations: readonly string[]): Promise<Map<string, SharedSite[]>>;
  /**
   * The invitations of `workspace` that wait (FRU-496): `pending`, and not past their end at `now`,
   * oldest first. The accepted, declined, cancelled and ended ones stay in the table, and are not read.
   */
  waitingInvitations(workspace: string, now: Date): Promise<InvitationRow[]>;
  /**
   * One page of the members of `workspace` (FRU-496), oldest first, and their count. `search`: the
   * members whose name or address holds it, whatever the case. `%`, `_` and `\` match themselves.
   */
  membersOf(workspace: string, page: { search?: string; limit: number; offset: number }): Promise<MembersPage>;
  /**
   * What `account` reads in the workspace of `invitation` once it accepts it (FRU-250), written before
   * the acceptance: the sites of the invitation, in place of any share the person had there. An
   * invitation that names none leaves none. Nothing for an invitation that does not exist.
   */
  shareOnAcceptance(account: string, invitation: string): Promise<void>;
  /** The sites shared with each guest of a workspace, by account id. */
  sharedIn(workspace: string): Promise<Map<string, SharedSite[]>>;
  /** Removes what was shared with `account` in `workspace`: they left, or were removed. */
  unshare(workspace: string, account: string): Promise<void>;
  /**
   * A new agent key of `workspace` (FRU-461), with the sites it names. Nothing is written when:
   *
   * - `unknown-site`: one of the sites is not a site of this workspace;
   * - `too-many`: the workspace holds `MAX_AGENT_KEYS` keys.
   */
  createAgentKey(workspace: string, key: NewAgentKey): Promise<AgentKey | 'unknown-site' | 'too-many'>;
  /** The agent keys of a workspace, oldest first. A key that expired is still there. */
  agentKeys(workspace: string): Promise<AgentKey[]>;
  /** Deletes an agent key. `false` when it is not a key of this workspace. */
  revokeAgentKey(workspace: string, key: string): Promise<boolean>;
  /**
   * FRU-780: adds a site of `workspace` to the sites of one of its agent keys.
   *
   * - `added`: the key names the site now;
   * - `present`: the key named it already;
   * - `full`: the key names `max` sites, and nothing is written;
   * - `not-found`: the key or the site is not of this workspace.
   */
  addAgentKeySite(
    workspace: string,
    key: string,
    site: string,
    max: number,
  ): Promise<'added' | 'present' | 'full' | 'not-found'>;
  /**
   * The agent key of this digest and the reach of the member who made it, read now in one
   * statement. `undefined`: no key has this digest, or its member left, was removed or is suspended.
   * An expired key is answered: `agent-keys.ts` refuses it.
   */
  agentKeyOf(keyHash: string): Promise<{ key: AgentKey; reach: Reach } | undefined>;
  /** As `agentKeyOf`, for the key of this id: the connection of an OAuth token (FRU-467). */
  agentKeyById(key: string): Promise<{ key: AgentKey; reach: Reach } | undefined>;
  /**
   * Writes a client of OAuth (FRU-467), after deleting the clients that nobody approved and that
   * registered before `staleBefore`. The instance holds `MAX_OAUTH_CLIENTS` such clients at most: past
   * that, the oldest goes, and the new one is written.
   */
  registerOAuthClient(client: OAuthClient, staleBefore: number): Promise<OAuthClient>;
  /** The client of OAuth of this id, or `undefined`. */
  oauthClient(id: string): Promise<OAuthClient | undefined>;
  /** Writes tokens of a connection of OAuth. Nothing for a key that is gone. */
  addOAuthTokens(
    key: string,
    tokens: { hash: string; kind: 'access' | 'refresh'; expiresAt: number }[],
  ): Promise<boolean>;
  /** The token of this digest, or `undefined`. */
  oauthToken(hash: string): Promise<OAuthToken | undefined>;
  /**
   * Spends a refresh token at `now`, once: `true` the first time, `false` when it was spent already
   * or does not exist. One statement, so two refreshes at once spend it once.
   */
  spendRefreshToken(hash: string, now: number): Promise<boolean>;
  /** Deletes a connection, or a key, by its id alone, with its tokens: `false` when there was none. */
  dropAgentKey(key: string): Promise<boolean>;
  /** Notes that a key opened a request at `at`, unless its last use is less than `AGENT_KEY_USE_STEP_MS` older. */
  markAgentKeyUsed(key: string, at: number): Promise<void>;
  /** Writes one write of an agent key in the log of its workspace (FRU-464). */
  recordAgentWrite(workspace: string, write: AgentWrite): Promise<void>;
  /** The writes of one key of a workspace, the newest first, `AGENT_WRITES_LISTED` at most. */
  agentWrites(workspace: string, key: string): Promise<AgentWrite[]>;
  /**
   * The address of every person who owns a workspace, each once (FRU-221). Empty: the instance has
   * no owner yet. A role that is not one of the four is no role, as for `role`.
   */
  owners(): Promise<string[]>;
  /**
   * That `account` was seen in `workspace` on `day`, a day of UTC as `YYYY-MM-DD` (FRU-249). Nothing
   * for somebody who is not a member, and nothing for a day before the one kept.
   */
  markSeen(workspace: string, account: string, day: string): Promise<void>;
  /** The day each member of a workspace was last seen there, by account id. A member never seen is not in it. */
  lastSeen(workspace: string): Promise<Record<string, string>>;
  /**
   * A new site, or the site of that address again with the visibility asked for last. `writers`
   * absent: `defaultWriters` for a new site, and what it was for a site that exists (FRU-330), so a
   * caller that does not know the field opens nothing and closes nothing. The same for
   * `visitorEdit` and `visitorDelete` (FRU-703), with `DEFAULT_VISITOR_RIGHT` for a new site, and for
   * `visitorNotesPerHour` (FRU-704), with `DEFAULT_VISITOR_NOTES_PER_HOUR`, and `holdVisitorNotes`, off, and
   * `keepNoteVersions`, on, and `deletedNotesKeepDays`, with `DEFAULT_DELETED_NOTE_KEEP`, and
   * `visitorIdentity` (FRU-706), `browser`, and `visitorOthers` (FRU-707), every right closed, each
   * right on its own. `addSite` never writes the key of the site.
   */
  addSite(
    workspace: string,
    site: {
      origin: string;
      visibility: Visibility;
      writers?: Writers;
      notifyDone?: boolean;
      visitorEdit?: VisitorRight;
      visitorDelete?: VisitorRight;
      visitorOthers?: Partial<VisitorOthersRights>;
      visitorNotesPerHour?: VisitorNoteLimit;
      holdVisitorNotes?: boolean;
      keepNoteVersions?: boolean;
      deletedNotesKeepDays?: DeletedNoteKeep;
      visitorIdentity?: VisitorIdentity;
    },
  ): Promise<Site>;
  sites(workspace: string): Promise<Site[]>;
  /**
   * One site of a workspace by its id (FRU-497), with its destinations. `undefined` when the site is
   * not of this workspace. The read of one row, where `sites(...).find(...)` read them all.
   */
  site(workspace: string, site: string): Promise<Site | undefined>;
  /**
   * One page of the sites of a workspace, in the order of `sites` (FRU-497), and how many sites hold
   * the search. `q`: words that the host of the site holds, with no case. `only`: the sites a guest
   * reads; absent, every site.
   */
  sitePage(workspace: string, page: SitePageQuery): Promise<{ sites: Site[]; total: number }>;
  /**
   * The id, address and visibility of the sites of a workspace (FRU-497), what a list to choose a
   * site from needs, by address. `after`: the address of the last site of the page before.
   */
  siteChoices(workspace: string, page: SiteChoiceQuery): Promise<SiteChoice[]>;
  removeSite(workspace: string, site: string): Promise<boolean>;
  /**
   * Who reads the notes of a site that exists (FRU-453). `false` when the site is not of this
   * workspace, or is gone: nothing is made, where `addSite` would make the site again.
   */
  setSiteVisibility(workspace: string, site: string, visibility: Visibility): Promise<boolean>;
  /**
   * The statuses of a site (FRU-366), ordered by `position`, then source and key. `undefined` when the
   * site is not of this workspace.
   */
  siteStatuses(workspace: string, site: string): Promise<SiteStatus[] | undefined>;
  /**
   * How many notes the worker keeps in each status of its store for a site (FRU-386), by key: a note
   * with no status of its own counts in the built-in status of its stage. A key with no note is absent.
   * One aggregate over the notes of the site. `undefined` when the site is not of this workspace.
   */
  siteStatusNotes(workspace: string, site: string): Promise<Record<string, number> | undefined>;
  /**
   * Whether a site draws the states of its tracker in the tracker's colours (FRU-368), a switch of the
   * site that is off by default. `undefined` when the site is not of this workspace.
   */
  siteTrackerColours(workspace: string, site: string): Promise<boolean | undefined>;
  /** Turns that switch. `false` when the site is not of this workspace. */
  setSiteTrackerColours(workspace: string, site: string, on: boolean): Promise<boolean>;
  /**
   * FRU-706: the key the backend of a site signs its visitors with, sealed, in place of the one before.
   * `false` when the site is not of this workspace. The caller seals it; the store keeps what it gets.
   */
  setSiteIdentityKey(workspace: string, site: string, sealed: string): Promise<boolean>;
  /**
   * Adds a status to a site, or changes the one of that source and key: its name, stage, colours,
   * position and whether it is hidden. Its `origin` is written once, when it is added. A status the
   * team added to the worker's store that changes stage takes its notes to that stage, in the same
   * transaction. `pages`: the pages of the notes it moved, whose cached reads are now wrong.
   * `too-many`: the site holds `MAX_STATUSES` already, and nothing changes.
   */
  putSiteStatus(
    workspace: string,
    site: string,
    status: SiteStatus,
  ): Promise<{ saved: true; pages: string[] } | { saved: false; reason: 'not-found' | 'too-many' }>;
  /**
   * The order of the statuses of a site: each one named takes its place in the list as its
   * `position`. `unknown-status`: one of them is no status of the site, and nothing changes.
   */
  orderSiteStatuses(
    workspace: string,
    site: string,
    order: readonly { source: string; key: string }[],
  ): Promise<'saved' | 'not-found' | 'unknown-status'>;
  /**
   * Removes a status of a site. The notes that the worker keeps in it move first to `moveTo`, a key of
   * the worker's store (a built-in status, or another the team added), and take its stage. `pages`:
   * the pages of the notes it moved, whose cached reads are now wrong.
   *
   * - `in-use`: notes are in it and no `moveTo` says where they go. Nothing changes.
   * - `invalid-target`: `moveTo` is no status of the worker's store for this site, or the one removed,
   *   or it is given for a status that holds no note of its own.
   *
   * A state of a tracker, or a built-in status, holds no note of its own: removing its row brings back
   * what the tracker or the worker says of it.
   */
  removeSiteStatus(
    workspace: string,
    site: string,
    status: { source: string; key: string },
    moveTo: string | undefined,
  ): Promise<
    | { removed: true; moved: number; pages: string[] }
    | { removed: false; reason: 'not-found' | 'invalid-target' }
    | { removed: false; reason: 'in-use'; notes: number }
  >;
  /**
   * Puts a note the worker keeps in a status of its site, from the console (FRU-384): `key` is a key
   * of the worker's store, a built-in status or one the team added, and the note takes its stage. In
   * one transaction, with the site held: the note of the index, its author, the status and the note.
   * `who.manages`: the caller holds `manage-sites` here; otherwise only the note's author may.
   *
   * - `not-found`: no such note in this site of this workspace.
   * - `not-kept`: the note is in a tracker, whose status changes there.
   * - `not-allowed`: the caller neither wrote it nor manages the sites.
   * - `unknown-status`: no such status for this site. `status-hidden`: it is hidden.
   * - `status-moved` (FRU-771): `who.from` is given, and the note is no longer in that status, read
   *   under the lock of the write. « Put this status back » gives the status a visitor set there, so a
   *   status the team set since is never undone.
   *
   * `page`: the page of the note, whose cached reads are now wrong. `was`: its stage before, and
   * `identifier` what Fruitback calls it (FRU-468: a move to To do starts the agent of its site).
   */
  setNoteStatus(
    workspace: string,
    site: string,
    note: string,
    key: string,
    who: { account: string; manages: boolean; from?: string },
  ): Promise<
    | { set: true; stage: NoteStage; was: NoteStage; identifier: string; page: string }
    | {
        set: false;
        reason: 'not-found' | 'not-kept' | 'not-allowed' | 'unknown-status' | 'status-hidden' | 'status-moved';
      }
  >;
  /**
   * Changes the fields of a task the worker keeps (FRU-652), with the rights of `setNoteStatus`: the
   * author of the note, or a caller who manages the sites. A field left out does not change.
   *
   * - `not-member`: the assignee is not a member of the workspace.
   * - `unknown-label`: a label is not one of the workspace.
   */
  setTaskFields(
    workspace: string,
    site: string,
    note: string,
    change: TaskChange,
    who: { account: string; manages: boolean },
  ): Promise<
    | { set: true; identifier: string; page: string }
    | { set: false; reason: 'not-found' | 'not-kept' | 'not-allowed' | 'not-member' | 'unknown-label' }
  >;
  /**
   * The defaults of a task of a site (FRU-751): what a note that stays in Fruitback arrives with, as
   * saved, and `gone`, the saved ones that no longer exist (a status removed or hidden, a person who
   * left the workspace, a label removed). `undefined`: no such site in this workspace.
   */
  siteTaskDefaults(
    workspace: string,
    site: string,
  ): Promise<{ defaults: TaskDefaults; gone: TaskDefaultGone[] } | undefined>;
  /**
   * Writes the defaults of a task of a site whole (FRU-751), checked in one transaction with the site
   * held, as `createTask` checks the same fields. Empty: none, as a site of before.
   *
   * - `not-found`: no such site in this workspace.
   * - `unknown-status`: no such status for this site; `status-hidden`: it is hidden.
   * - `not-member`: the assignee is not a member of the workspace.
   * - `unknown-label`: a label is not one of the workspace.
   */
  setSiteTaskDefaults(
    workspace: string,
    site: string,
    defaults: TaskDefaults,
  ): Promise<
    | { set: true }
    | { set: false; reason: 'not-found' | 'unknown-status' | 'status-hidden' | 'not-member' | 'unknown-label' }
  >;
  /**
   * Deletes a task the worker keeps (FRU-665), its replies and its labels, with the rights of
   * `setNoteStatus`. `page`: the page whose cached reads are now wrong.
   */
  deleteTask(
    workspace: string,
    site: string,
    note: string,
    who: { account: string; manages: boolean },
  ): Promise<{ deleted: true; page: string } | { deleted: false; reason: 'not-found' | 'not-kept' | 'not-allowed' }>;
  /**
   * Writes a task by hand (FRU-657): a `fruitback.task` with no page and no pin, kept by the worker
   * in the site `site`, whatever the destination of the site. In one transaction, with the site held:
   * the row of `notes`, its status, its fields, its labels and its row of the index, which names
   * `who.account` as its author. The rights are the route's: whoever reads the notes of the site.
   *
   * - `not-found`: no such site in this workspace.
   * - `unknown-status`: no such status for this site; `status-hidden`: it is hidden.
   * - `not-member`: the assignee is not a member of the workspace.
   * - `unknown-label`: a label is not one of the workspace.
   *
   * `note`: the id of the task in its site, which `noteIdOf(site, note)` makes the id of the console
   * and of `/mcp`. `identifier`: `FB-<n>`. `stage`: the stage of its status.
   */
  createTask(
    workspace: string,
    site: string,
    task: NewTask,
    who: { account: string },
  ): Promise<
    | { created: true; note: string; identifier: string; stage: NoteStage }
    | {
        created: false;
        reason: 'not-found' | 'unknown-status' | 'status-hidden' | 'not-member' | 'unknown-label';
      }
  >;
  /**
   * One task written by hand (FRU-657), as a read gives it, with its newest replies. `undefined`: no
   * such task in this site of this workspace, or the note there is a note of a page, which its page
   * reads. `who`: the reader, whose own task says `mine`.
   */
  readTask(workspace: string, site: string, note: string, who?: { account: string }): Promise<TaskIssue | undefined>;
  /**
   * The tasks written by hand of these notes (FRU-708), in their order, as `readTask` reads each, in
   * three statements whatever their number. A note that is no such task is left out.
   */
  readTasks(workspace: string, site: string, notes: readonly string[], who?: { account: string }): Promise<TaskIssue[]>;
  /**
   * Changes several tasks the worker keeps at once (FRU-656), in one transaction: every task is
   * checked as `setNoteStatus` and `setTaskFields` check one, with the same rights, and one refusal
   * changes none of them. `change.status` is a key of the worker's store that the site of every task
   * must have. `addLabels` and `removeLabels` keep the other labels of each task.
   *
   * A refusal names the first task it is about, by its site and its note, and says why: the reasons of
   * `setNoteStatus` and `setTaskFields`, and `too-many-labels` for a task that would hold more than
   * `MAX_LABELS`. `notes`: each task changed, as `setNoteStatus` answers one; `stage` and `was` are
   * there when the status changed.
   */
  changeTasks(
    workspace: string,
    tasks: readonly { site: string; note: string }[],
    change: TasksChange,
    who: { account: string; manages: boolean },
  ): Promise<
    | {
        set: true;
        notes: { site: string; note: string; identifier: string; page: string; stage?: NoteStage; was?: NoteStage }[];
      }
    | {
        set: false;
        reason:
          | 'not-found'
          | 'not-kept'
          | 'not-allowed'
          | 'not-member'
          | 'unknown-label'
          | 'too-many-labels'
          | 'unknown-status'
          | 'status-hidden';
        task?: { site: string; note: string };
      }
  >;
  /**
   * Deletes several tasks the worker keeps at once (FRU-656), in one transaction, each with the
   * rights of `deleteTask`: one refusal deletes none of them. `pages`: the pages whose cached reads
   * are now wrong.
   */
  deleteTasks(
    workspace: string,
    tasks: readonly { site: string; note: string }[],
    who: { account: string; manages: boolean },
  ): Promise<
    | { deleted: true; pages: string[] }
    | { deleted: false; reason: 'not-found' | 'not-kept' | 'not-allowed'; task: { site: string; note: string } }
  >;
  /** The labels of a workspace (FRU-652), by name. */
  labels(workspace: string): Promise<TaskLabel[]>;
  /** `taken`: the workspace has a label of this name. */
  addLabel(
    workspace: string,
    label: { name: string; color: string },
  ): Promise<{ added: true; label: TaskLabel } | { added: false; reason: 'taken' }>;
  changeLabel(
    workspace: string,
    id: string,
    change: { name?: string; color?: string },
  ): Promise<{ changed: true; label: TaskLabel } | { changed: false; reason: 'not-found' | 'taken' }>;
  /** Removes a label and takes it off every task. `false`: no such label in the workspace. */
  removeLabel(workspace: string, id: string): Promise<boolean>;
  /**
   * The views of a person in a workspace (FRU-723), oldest first: theirs only. None for a person who
   * is not a member.
   */
  savedViews(workspace: string, person: string): Promise<SavedView[]>;
  /**
   * Keeps a view of the person. `not-member`: the person is not a member of the workspace.
   * `too-many`: they keep `MAX_SAVED_VIEWS` already. The filters are checked by the caller.
   */
  addSavedView(
    workspace: string,
    person: string,
    view: { name: string; filters: SavedViewFilters },
    now: number,
  ): Promise<{ added: true; view: SavedView } | { added: false; reason: 'not-member' | 'too-many' }>;
  /** Renames a view of the person. `undefined`: no such view of theirs in the workspace. */
  renameSavedView(workspace: string, person: string, id: string, name: string): Promise<SavedView | undefined>;
  /** Deletes a view of the person. `false`: no such view of theirs in the workspace. */
  removeSavedView(workspace: string, person: string, id: string): Promise<boolean>;
  /**
   * What GitHub said of a repository when a note went there (FRU-382): every destination of
   * `connector` to `repository` takes it, so that a repository that turned public is said at once.
   */
  noteRepositoryPrivacy(connector: string, repository: string, isPrivate: boolean): Promise<void>;
  /**
   * `sealed` is the key as `secrets.ts` encrypts it: the store never sees the plain value.
   * `linearOrganization`: the workspace of Linear of a connector made with OAuth (FRU-633).
   */
  addConnector(
    workspace: string,
    connector: { kind: ConnectorKind; label: string; sealed: string; linearOrganization?: string },
  ): Promise<Connector>;
  connectors(workspace: string): Promise<Connector[]>;
  /**
   * The `github` connector of an installation for this workspace (FRU-360). `installation` is its
   * fingerprint. A new installation makes a connector. An installation that this workspace holds
   * already keeps its connector and its id, and takes `label` and `sealed`.
   *
   * `undefined`: a connector of another workspace holds the installation, and nothing changes.
   */
  attachInstallation(
    workspace: string,
    connector: { label: string; sealed: string; installation: string },
  ): Promise<{ connector: Connector; created: boolean } | undefined>;
  /** Removes the connector. Its sites lose their destination, and their notes stay in the worker again. */
  removeConnector(workspace: string, connector: string): Promise<boolean>;
  /** Replaces what a connector keeps sealed: a refreshed token takes the place of the one it spent. */
  resealConnector(connector: string, sealed: string): Promise<void>;
  /**
   * Gives one pair of Linear tokens to every `linear` connector of the instance in the workspace of
   * Linear `organization` (FRU-633), and to `adopt` if it is given. Linear keeps one pair for each
   * workspace of Linear: a new pair ends the pair of before, so every connector that held it takes the
   * new one. A `key-refused` or a `connection-ended` goes; a `key-lacks-access` stays, because a new pair
   * does not change what a team gives the application. Returns the ids of the connectors it changed.
   */
  shareLinearPair(organization: string, sealed: string, adopt?: string): Promise<string[]>;
  /** The `linear` connectors of the instance whose workspace of Linear is not known yet (FRU-633). */
  linearConnectorsWithoutOrganization(): Promise<{ id: string; sealed: string }[]>;
  /**
   * Keeps the workspace of Linear of a connector made before FRU-633, and `sealed`: its same pair, now
   * with that workspace in it.
   */
  setLinearOrganization(connector: string, organization: string, sealed: string): Promise<void>;
  /** Whether a connector of the instance still uses the pair of this workspace of Linear (FRU-633). */
  holdsLinearOrganization(organization: string): Promise<boolean>;
  /**
   * What the tracker last said of a connector (FRU-102): a refusal, or `undefined` for a call it
   * answered. A refusal of the same kind keeps its first moment. A connector that is gone is ignored.
   */
  noteConnector(connector: string, trouble: ConnectorTrouble | undefined, now: number): Promise<void>;
  /**
   * A note that the tracker of a connector took, at `at` (FRU-714): its last delivery. A moment
   * before the one it keeps changes nothing, and a connector that is gone is ignored.
   */
  noteDelivered(connector: string, at: number): Promise<void>;
  /**
   * Keeps what the tracker said of a place of a site when a note went there (FRU-640). `trouble`
   * absent: the note arrived, and the place loses its trouble. The place is the destination of the
   * site with this connector, this team and this project. It never rejects for a place that is gone.
   */
  noteDestination(
    site: string,
    place: { connector: string; teamId?: string | undefined; projectId?: string | undefined },
    trouble: DestinationTrouble | undefined,
    now: number,
  ): Promise<void>;
  /**
   * What a workspace sets on its connector (FRU-102, FRU-743): `patch` merged into what the row keeps,
   * in one transaction. A field the patch does not name stays, also one this worker does not know.
   * `not-found` when the connector is not of this workspace, and then nothing changes.
   */
  setConnectorSettings(
    workspace: string,
    connector: string,
    patch: SettingsPatch,
  ): Promise<ConnectorSettings | 'not-found' | 'too-many-places'>;
  /**
   * The tracker refused `setting` for the place `place` of `connector` (FRU-743): the destination says
   * « Action required » until the next save from its panel. It never rejects.
   */
  noteSettingRefused(
    connector: string,
    place: string,
    setting: PlaceSetting,
    cause: string,
    now: number,
  ): Promise<void>;
  /**
   * The name a workspace gives its connector (FRU-404), or `undefined` to take it away. `false` when
   * the connector is not of this workspace, and then nothing changes.
   */
  renameConnector(workspace: string, connector: string, name: string | undefined): Promise<boolean>;
  /** The encrypted key of a connector and its settings, for the worker's own calls. */
  sealedKey(
    connector: string,
  ): Promise<{ kind: ConnectorKind; sealed: string; workspaceId: string; settings: ConnectorSettings } | undefined>;
  /**
   * Where the notes of a site go. `false` when the site or the connector is not of this workspace:
   * a site must not write through the key of another team.
   */
  setDestination(workspace: string, site: string, destination: Destination | undefined): Promise<boolean>;
  /**
   * Every place a site can send to, in order (FRU-123). `false` when the site or one connector is
   * not of this workspace, and then nothing changes. The caller bounds the list.
   */
  setDestinations(workspace: string, site: string, destinations: readonly Destination[]): Promise<boolean>;
  /**
   * Keeps a note to send to the address of a connector (FRU-122). `body` is the request body, kept
   * as it is sent, so each attempt sends the same bytes.
   */
  enqueueDelivery(connector: string, body: string, now: number, event?: DeliveryEvent): Promise<string>;
  /** The trigger of a site that starts an agent (FRU-468), or `undefined` for a site that has none. */
  agentTrigger(workspace: string, site: string): Promise<AgentTrigger | undefined>;
  /**
   * Writes the trigger of a site. `unknown-site`: the site is not of this workspace. `unknown-connector`:
   * the connector is not one a trigger calls (`rest` or `claude-routine`, FRU-594) of this workspace.
   */
  setAgentTrigger(
    workspace: string,
    site: string,
    trigger: Omit<AgentTrigger, 'waiting'>,
    now: number,
  ): Promise<AgentTrigger | 'unknown-site' | 'unknown-connector'>;
  /**
   * The deliveries to attempt now, oldest first. A delivery of a suspended workspace (FRU-282) is not
   * one: it waits, with its count, until the workspace is restored.
   */
  dueDeliveries(now: number, limit: number): Promise<DueDelivery[]>;
  /**
   * What an attempt answered. A delivery that arrived is removed: its body holds a note, and nothing
   * reads it again. `nextAt` absent on a failure: no more attempt, and the console shows it. A failure
   * is written only while the count is the one the attempt started from: somebody who asked for a
   * new attempt in that time set it to zero, and their request must not be written over.
   */
  settleDelivery(id: string, outcome: DeliveryOutcome): Promise<void>;
  /** The deliveries of a connector that did not arrive yet, newest first. */
  deliveries(workspace: string, connector: string): Promise<PendingDelivery[]>;
  /**
   * What the bar of the console counts beside the notes (FRU-711), in one statement: the sites of a
   * workspace (`only`: those sites, for a guest), and the deliveries of its connectors that did not
   * arrive yet, notes and calls of a trigger, as the Connectors screen adds them up.
   */
  frameCounts(workspace: string, only?: readonly string[]): Promise<{ sites: number; waiting: number }>;
  /**
   * FRU-721: the widget read a page of this site, by this way, at `now`. Written only when the date it
   * holds is an hour old or more, so a site seen at every page view costs one write an hour at most.
   * A site that is gone writes nothing. Answers `true` when this is the first date of the way on the
   * site (FRU-755): the step `widget_first_seen` of the funnel. Two readers in the same moment get
   * `true` once.
   */
  markSiteSeen(site: string, channel: 'script' | 'extension', now: number): Promise<boolean>;
  /**
   * FRU-755: the index took a note of this site at `now`. Written once: answers `true` for the first
   * note of the site, the step `first_note` of the funnel, and `false` after, or for a site that is gone.
   */
  markFirstNote(site: string, now: number): Promise<boolean>;
  /** FRU-721: the last time the widget read a page of a site of this workspace, by each way. */
  siteSeen(workspace: string, site: string): Promise<{ script?: number; extension?: number }>;
  /**
   * How many deliveries did not arrive yet, for each connector of this workspace that has one
   * (FRU-714): notes, events and calls, tried again or given up. A connector with none is absent.
   */
  waitingDeliveries(workspace: string): Promise<Map<string, number>>;
  /**
   * Makes a delivery due now, with its whole series of attempts again. `false` when it is not of this
   * workspace and connector.
   */
  retryDelivery(workspace: string, connector: string, delivery: string, now: number): Promise<boolean>;
  /**
   * FRU-717: makes these deliveries due now, each with its whole series of attempts again, as
   * `retryDelivery` does one, in one write. A delivery of a connector of another workspace, or one
   * that is gone, is left. Answers how many are due.
   */
  retryDeliveries(workspace: string, deliveries: readonly string[], now: number): Promise<number>;
  /** Removes the deliveries that were given up before `before`. Answers how many. */
  dropAbandonedDeliveries(before: number): Promise<number>;
  /**
   * Keeps the session a routine started for a delivery (FRU-594), before the delivery is settled as
   * arrived. The same delivery twice keeps the first.
   */
  keepAgentSession(
    connector: string,
    session: { id: string; site?: string; identifiers: readonly string[]; url: string; at: number },
  ): Promise<void>;
  /** The sessions a routine connector of this workspace started, newest first, 50 at most. */
  agentSessions(workspace: string, connector: string): Promise<AgentSession[]>;
  /**
   * The sessions started for these notes of one site of this workspace (FRU-618), by what Fruitback
   * calls them, newest first: the thread of a note says an agent works on it. Only the sessions that
   * name one of `identifiers`, the notes of the page read, so an old note of a busy site is not
   * pushed out by newer sessions of other notes. Kept `AGENT_SESSION_KEPT_DAYS`.
   */
  agentSessionsOfSite(workspace: string, site: string, identifiers: readonly string[]): Promise<AgentSession[]>;
  /** Removes the sessions started before `before`. Answers how many. */
  dropAgentSessions(before: number): Promise<number>;
  /**
   * Keeps the digest of the key of one run (FRU-596), never the key. A site, a connector, a workspace
   * or a member that does not exist refuses it (the database throws).
   */
  createRunKey(key: RunKey & { keyHash: string }): Promise<void>;
  /**
   * The key of a run of this digest and its member as `reach` reads them, in one statement; `undefined`
   * for none, a member who is gone or suspended. The caller checks its end.
   */
  runKeyOf(keyHash: string): Promise<{ key: RunKey; reach: Reach } | undefined>;
  /** Removes the key of a run that started nothing. Answers whether one went. */
  dropRunKey(id: string): Promise<boolean>;
  /** Removes the keys of the attempts of a call, but `keep`. Answers how many went. */
  dropRunKeysOf(delivery: string, keep?: string): Promise<number>;
  /**
   * Removes the keys of the runs that ended before `before`, and the keys of the calls given up (a
   * delivery with no next attempt), whose drop failed at the attempt. Answers how many.
   */
  dropRunKeys(before: number): Promise<number>;
  /**
   * Keeps a domain for a workspace (FRU-103), not proven yet. The same domain twice is the same row,
   * as it stands. The caller gives the domain as `readDomain` wrote it, and bounds the count.
   */
  addDomain(workspace: string, domain: string, now: number): Promise<Domain>;
  /** The domains of a workspace, oldest first. */
  domains(workspace: string): Promise<Domain[]>;
  /** Removes a domain, and with it the previews it covered. `false` when it is not of this workspace. */
  removeDomain(workspace: string, domain: string): Promise<boolean>;
  /**
   * What the DNS answered for a domain. `found` sets `verifiedAt` and clears `lostAt`. `missing`
   * sets `lostAt` when the domain was proven and is not lost yet: the first moment stays. `unknown`
   * changes neither. Each one sets `checkedAt`. A domain that is gone is ignored.
   */
  noteDomainCheck(domain: string, answer: 'found' | 'missing' | 'unknown', now: number): Promise<void>;
  /**
   * The domains to ask the DNS again: the ones it showed once, and that were not asked since
   * `before`, longest ago first. A domain that was never proven is asked when somebody asks.
   */
  domainsToCheck(before: number, limit: number): Promise<Domain[]>;
  /**
   * Names the site whose previews a domain covers, or none. `false` when the domain or the site is
   * not of this workspace, and then nothing changes. A site that goes takes its previews with it.
   */
  setPreviews(workspace: string, domain: string, site: string | undefined): Promise<boolean>;
  /** Removes the workspace, its members and its sites. Notes already in a tracker stay there. */
  deleteWorkspace(workspace: string): Promise<void>;
  /**
   * Every site, as a client map. A site of a suspended workspace (FRU-282) is not in it. The routing
   * does not read it: it reads `client` and `servesOrigin` (FRU-495).
   */
  clientMap(): Promise<ClientMap>;
  /**
   * One site as the routing reads it, the same entry as in `clientMap`. `undefined` for a site that
   * does not exist or whose workspace is suspended (FRU-282): the widget and the extension find it as
   * a site that does not exist.
   */
  client(site: string): Promise<ClientMap[string] | undefined>;
  /**
   * Whether a site of a workspace that is not suspended has this origin: the CORS of the routes of
   * the widget (FRU-495).
   */
  servesOrigin(origin: string): Promise<boolean>;
};

/**
 * Whether a site offers a visitor one e-mail when their note is done (FRU-604): its switch is on, and
 * anybody may leave a note there. With notes of its members only, the switch is hidden and does nothing.
 */
export function offersDoneNotice(site: Pick<Site, 'notifyDone' | 'writers'>): boolean {
  return site.notifyDone && site.writers === 'anyone';
}

/**
 * A site as a client of the routing (FRU-95): its workspace, its one origin, and who reads it.
 *
 * Exported because this projection is the whole contract between the accounts and the read path.
 */
export function clientOf(site: Site): ClientMap[string] {
  const places = site.destinations.map((destination) => ({
    id: destinationId(site.id, destination),
    connector: destination.connector,
    ...(destination.teamId === undefined ? {} : { teamId: destination.teamId }),
    ...(destination.projectId === undefined ? {} : { projectId: destination.projectId }),
    ...(destination.label === undefined ? {} : { label: destination.label }),
  }));
  const first = places[0];

  return {
    workspace: site.workspaceId,
    origins: [site.origin],
    read: site.visibility === 'members' ? 'authenticated' : 'public',
    // FRU-330: « Members only » closes the writes. FRU-703: on every site, so « Read only » is a site
    // that everyone reads and its members write.
    write: site.writers === 'members' ? 'authenticated' : 'public',
    // FRU-604: the e-mail of a note done, when the site offers it and takes notes from anyone.
    ...(offersDoneNotice(site) ? { notifyDone: true } : {}),
    // FRU-703: what a visitor may do to a note of their own. Said only where a visitor may write: a
    // site of members only has no note of a visitor, and absent is `never`.
    // FRU-704: and how many notes a visitor leaves in an hour. Absent, or `0`, is no limit.
    ...(site.writers === 'anyone'
      ? {
          visitorEdit: site.visitorEdit,
          visitorDelete: site.visitorDelete,
          ...(site.visitorNotesPerHour > 0 ? { visitorNotesPerHour: site.visitorNotesPerHour } : {}),
          // FRU-704: a note of a visitor waits for a member. Absent: it goes at once.
          ...(site.holdVisitorNotes ? { holdVisitorNotes: true as const } : {}),
          // FRU-707: what a visitor does to a note of another visitor, only where a member approved
          // each note first, and only when one right is open. Absent: nothing.
          ...(site.holdVisitorNotes && opensOthers(site.visitorOthers) ? { visitorOthers: site.visitorOthers } : {}),
          // FRU-704: an edit or a deletion keeps the version of before. Absent: none is kept.
          ...(site.keepNoteVersions ? { keepNoteVersions: true as const } : {}),
          // FRU-706: how a visitor is recognised, and the key of the site, still sealed: `app.ts`
          // opens it for the request that names this site. `signed` with no key is the browser.
          ...visitorIdentityOf(site),
        }
      : {}),
    // The first place is where the client routes, as when a site had one destination.
    ...(first === undefined
      ? {}
      : {
          connector: first.connector,
          ...(first.teamId === undefined ? {} : { teamId: first.teamId }),
          ...(first.projectId === undefined ? {} : { projectId: first.projectId }),
          destinations: places,
        }),
  };
}

/**
 * FRU-706, FRU-705: how the routes recognise a visitor of a site where anybody writes. `signed` with no
 * key is the browser: nobody can sign. `email` stays `email`: `app.ts` reads it as the browser on a
 * worker that sends no e-mail.
 */
function visitorIdentityOf(
  site: Pick<Site, 'visitorIdentity' | 'identityKey'>,
): { visitorIdentity: 'browser' | 'email' } | { visitorIdentity: 'signed'; sealedIdentityKey: string } {
  if (site.visitorIdentity === 'signed' && site.identityKey !== undefined) {
    return { visitorIdentity: 'signed', sealedIdentityKey: site.identityKey };
  }

  return { visitorIdentity: site.visitorIdentity === 'email' ? 'email' : 'browser' };
}

/**
 * The origin of an address a person pasted, or `undefined` when it is not a site.
 *
 * The design says « adding a site is pasting its URL » (P3). A path or a query is what people paste,
 * and the origin is what the browser sends, so that is what is kept.
 */
export function siteOrigin(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username !== '' || url.password !== '') return undefined;

    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * The mailbox a window of messages counts (FRU-209): the address without its `+suffix`.
 * `carol+0@…` to `carol+5@…` are six addresses and one mailbox for most providers, so a window by
 * address let six messages into it. Only the count reads this: an account, an invitation and a
 * message keep the address as it was written.
 */
export function mailboxOf(email: string): string {
  const at = email.lastIndexOf('@');
  const plus = email.indexOf('+');

  return plus > 0 && plus < at ? `${email.slice(0, plus)}${email.slice(at)}` : email;
}

/** An address as an account stores it: trimmed, lower case. A provider can answer either case. */
export function normalizeEmail(value: string): string | undefined {
  const email = value.trim().toLowerCase();

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : undefined;
}

/** The longest name of a workspace, in characters. */
const MAX_NAME = 80;

/**
 * The name of a workspace as a person typed it: one line, its spaces made one, 80 characters at
 * most. `undefined` for a value that is not one. The console API and the administrator of the
 * instance (FRU-283) read a name with this.
 */
export function workspaceName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(/\s+/g, ' ').trim();

  return name === '' || name.length > MAX_NAME ? undefined : name;
}
