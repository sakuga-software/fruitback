import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import {
  accountOf,
  agentTriggerOf,
  connectorOf,
  connectorSettingsOf,
  destinationOf,
  domainOf,
  dueDeliveryOf,
  newId,
  pendingDeliveryOf,
  roleOf,
  savedViewOf,
  siteOf,
  workspaceOf,
} from './account-rows.ts';
import {
  type AccountStore,
  AGENT_RECEIVER_KINDS,
  type AgentSession,
  AGENT_KEY_USE_STEP_MS,
  AGENT_WRITES_LISTED,
  AGENT_WRITE_ACTIONS,
  type AgentKey,
  type AgentWrite,
  type Connector,
  MAX_AGENT_KEYS,
  MAX_OAUTH_CLIENTS,
  type OAuthClient,
  type Reach,
  MAX_SAVED_VIEWS,
  type SavedView,
  DEFAULT_CONNECTOR_SETTINGS,
  DEFAULT_VISITOR_RIGHT,
  DEFAULT_DELETED_NOTE_KEEP,
  DEFAULT_VISITOR_NOTES_PER_HOUR,
  defaultWriters,
  offersDoneNotice,
  type SharedSite,
  type SlugChange,
  type Site,
  type Visibility,
  type WorkspaceSuspension,
  clientOf,
  normalizeEmail,
} from './accounts.ts';
import type { ClientMap } from './clients.ts';
import type { Database, Db } from './postgres.ts';
import { migrated } from './postgres-migrate.ts';
import { SEEN_EVERY_MS } from './site-seen.ts';
import { account, invitation, member, organization, user } from './auth-schema.ts';
import {
  account_emails,
  agent_key_sites,
  agent_keys,
  agent_writes,
  agent_run_keys,
  agent_sessions,
  connectors,
  deliveries,
  done_notices,
  site_agent_triggers,
  domains,
  invitation_sites,
  last_seen,
  labels,
  note_index,
  note_labels,
  notes,
  oauth_clients,
  oauth_tokens,
  saved_views,
  site_destinations,
  site_shares,
  sites,
  statuses,
  workspace_former_slugs,
  workspace_logos,
  workspace_suspensions,
} from './postgres-schema.ts';
import { FORMER_SLUG_MS, MAX_FORMER_SLUGS, freeSlugFor, readWorkspaceSlug } from './workspace-slug.ts';
import {
  DEFAULT_NOTE_STAGE,
  MAX_STATUSES,
  type NoteStage,
  type TaskIssue,
  createTask as taskOf,
  parseTask,
} from '@fruitback/shared';
import { OWN_SOURCE, type SiteStatus, isBuiltIn } from './site-statuses.ts';
import { NO_PAGE, NO_SITE, identifierFor, isSameNote, keptRowOf, readJson, stageOf, widgetIdOf } from './note-rows.ts';
import { excerptOf } from './notes-index.ts';
import { repliesOf, resolveTaskDefaults } from './notes-postgres.ts';
import { changedTaskFields, ownStatusName } from './note-events.ts';
import { queueTaskEvents } from './note-events-postgres.ts';
import { StoreError } from './store.ts';
import { keptAppearanceOf } from './appearance.ts';
import { readAnalyticsConsent } from './analytics.ts';
import { applySettingsPatch, noteRefusal } from './destination-settings.ts';
import { MAX_LABELS, type TaskChange, type TaskLabel, taskDefaultsColumn } from './task-fields.ts';

/**
 * The accounts in PostgreSQL (FRU-141), the one place they live since FRU-150. The store on a file
 * that it took the place of went with FRU-226. `account-conformance.test.ts` holds this store to its
 * cases.
 *
 * The statements are written with Drizzle (FRU-180). A site, a connector and what goes with them are
 * in the tables of `postgres-schema.ts`, with the names of the SQLite file: a row has the keys of its
 * columns, so `account-rows.ts` parses it as it parses a row of SQLite.
 *
 * **A person, a way to sign in, a workspace and a membership are rows of better-auth** (FRU-146):
 * `user`, `account`, `organization` and `member` of `auth-schema.ts`. This store reads and writes
 * them itself, with the sign-in code of before: better-auth does not run for it, and its layer
 * (`auth-at-rest.ts`) is not between this file and the table. So the rule of that layer is kept here
 * by hand: **no statement of this file gives a value to a token column of `account`, or to its
 * password.** What each column holds is in « The accounts in the tables of better-auth » of
 * `docs/decisions/worker.md`.
 *
 * **What SQLite did without saying it, written on purpose here.** A SQLite store is one connection
 * that does one thing at a time, so a read followed by a write was safe there. Here two requests
 * run on two connections:
 *
 * - `INSERT OR IGNORE` is `onConflictDoNothing`, and it names the constraint it means.
 * - A new account is an insert that does nothing on a conflict of `email`, followed by a read. Two
 *   sign-ins of one new address at the same moment both find no account: the second insert waits
 *   for the first transaction, does nothing, and the read then answers the row of the first.
 * - `addSite` is one insert with `onConflictDoUpdate`, where SQLite read the site and then wrote it.
 * - `IS NOT ?` with a null is `IS DISTINCT FROM`: `<>` with a null is never true.
 * - A link is spent by one update that returns its row: the row lock decides which of two calls
 *   changed it.
 * - An instant is a `BIGINT` of milliseconds that the worker gives. The database never reads its clock.
 * - `setDestinations` checks and writes in one transaction that holds the row of the site. SQLite
 *   checked, then wrote, with nothing between. Two lists for one site at the same moment would
 *   otherwise both remove the old rows and both write position 0.
 * - A site and its destinations are one statement, where SQLite reads the sites and then every
 *   destination: one exchange with the server for a request, and one moment of the database.
 *
 * **A write that must say whether it changed a row returns that row.** The two drivers of Drizzle do
 * not count the rows of a statement in the same way, and `returning` is the same on both.
 */

/** A site beside one of its destinations. With a `LEFT JOIN`, a site that has none is one row. */
/** A row of `workspace_suspensions`, or of a join that found none. */
/**
 * The JSON object a row of `connectors.settings` holds, as it is (FRU-743): a field this worker does
 * not know stays in it, and a value that is not an object reads as `{}`.
 */
function storedSettingsOf(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function suspensionOf(row: { since: number | null; reason: string | null }): WorkspaceSuspension | undefined {
  if (row.since === null) return undefined;

  return { since: row.since, ...(row.reason === null || row.reason === '' ? {} : { reason: row.reason }) };
}

/**
 * Who writes on a site after a caller that names no `writers` asks for `visibility` (FRU-703): what
 * the site had when the visibility does not change, and `defaultWriters` of the new one when it does.
 * The extension sends the visibility alone, and « Everyone who visits » opened a site to anybody's
 * notes before `writers` decided on such a site: it still does. `excluded.visibility` is not read
 * here: in an `UPDATE` and in `ON CONFLICT DO UPDATE` alike, `sites.visibility` is the value before.
 */
function writersWhenTheVisibilityChanges(visibility: Visibility) {
  return sql`CASE WHEN ${sites.visibility} = ${visibility} THEN ${sites.writers} ELSE ${defaultWriters(visibility)} END`;
}

const SITE_WITH_DESTINATION = {
  id: sites.id,
  workspace_id: sites.workspace_id,
  origin: sites.origin,
  visibility: sites.visibility,
  writers: sites.writers,
  notify_done: sites.notify_done,
  visitor_edit: sites.visitor_edit,
  visitor_delete: sites.visitor_delete,
  visitor_edit_others: sites.visitor_edit_others,
  visitor_delete_others: sites.visitor_delete_others,
  visitor_status_others: sites.visitor_status_others,
  visitor_notes_per_hour: sites.visitor_notes_per_hour,
  hold_visitor_notes: sites.hold_visitor_notes,
  keep_note_versions: sites.keep_note_versions,
  deleted_notes_keep_days: sites.deleted_notes_keep_days,
  visitor_identity: sites.visitor_identity,
  identity_key: sites.identity_key,
  connector_id: site_destinations.connector_id,
  team_id: site_destinations.team_id,
  project_id: site_destinations.project_id,
  label: site_destinations.label,
  private: site_destinations.private,
  url: site_destinations.url,
  attention: site_destinations.attention,
  attention_at: site_destinations.attention_at,
};

/**
 * The site of the row is in a workspace that is not suspended. A site of a suspended workspace is no
 * client (FRU-282): it answers as a site that does not exist.
 */
function notSuspended(db: Db) {
  return notExists(
    db
      .select({ id: workspace_suspensions.workspace_id })
      .from(workspace_suspensions)
      .where(eq(workspace_suspensions.workspace_id, sites.workspace_id)),
  );
}

/** A domain as `domainOf` reads one. */
const DOMAIN = {
  id: domains.id,
  workspace_id: domains.workspace_id,
  domain: domains.domain,
  created_at: domains.created_at,
  verified_at: domains.verified_at,
  lost_at: domains.lost_at,
  checked_at: domains.checked_at,
  previews_site_id: domains.previews_site_id,
};

/** A person as `accountOf` reads one: a row of `user`. */
const ACCOUNT = { id: user.id, email: user.email, name: user.name, locale: user.locale, banned: user.banned };

/** The account of the row is not suspended (FRU-281): `banned` of `user` is not true. */
/** A row of `oauth_clients` as the store answers it (FRU-467). Its host is that of its first address. */
function oauthClientOf(row: typeof oauth_clients.$inferSelect): OAuthClient {
  const parsed: unknown = JSON.parse(row.redirect_uris);
  const redirectUris = Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === 'string') : [];

  return {
    id: row.id,
    name: row.name,
    redirectUris,
    host: redirectUris[0] === undefined ? '' : new URL(redirectUris[0]).host,
    ...(row.secret_hash === null ? {} : { secretHash: row.secret_hash }),
    createdAt: row.created_at,
  };
}

const NOT_SUSPENDED = or(isNull(user.banned), eq(user.banned, false));

/** The sites a guest reads (FRU-250), for a page of sites: none when they read none. Absent: every site. */
function onlySites(only: readonly string[] | undefined): SQL | undefined {
  if (only === undefined) return undefined;

  return only.length === 0 ? sql`false` : inArray(sites.id, [...only]);
}

/**
 * The sites whose host holds `q`, with no case (FRU-497): the host is what the console shows of an
 * address, so `https` finds no site. Empty or absent: every site.
 */
function hostHolds(q: string | undefined): SQL | undefined {
  const wanted = q?.trim() ?? '';
  if (wanted === '') return undefined;

  return ilike(sql`split_part(${sites.origin}, '://', 2)`, `%${wanted.replace(/[\\%_]/gu, (c) => `\\${c}`)}%`);
}

/** The sites of these rows in the order of the rows, each with its destinations in that order. */
function sitesFrom(rows: readonly Record<string, unknown>[]): Site[] {
  const found = new Map<string, Site>();
  for (const row of rows) {
    const site = found.get(String(row.id)) ?? siteOf(row, []);
    if (site === undefined) continue;
    found.set(site.id, site);

    const destination = destinationOf(row);
    if (destination !== undefined) site.destinations.push(destination);
  }

  return [...found.values()];
}

/**
 * `value`, or a `TypeError` that names it (FRU-187).
 *
 * Drizzle writes no `NULL` for `undefined`. In `.set()` it leaves the column out, and the row keeps
 * its old value. In a raw fragment it leaves the value out of the text, and the statement is
 * wrong. The types say every one of these values is given: this holds it for a caller that the types
 * do not see.
 */
function given<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new TypeError(`${what} is required`);

  return value;
}

/** The combining marks of Unicode, as `NFD` writes an accent apart from its letter: « é » is « e » and U+0301. */
const MARKS = '[\u0300-\u036f]';

/** `text` with no accent: its letters in `NFD`, less the combining marks. */
function withoutMarks(text: string): string {
  return text.normalize('NFD').replace(new RegExp(MARKS, 'g'), '');
}

/** `limit`, when it is a whole number of rows of at least one. Drizzle leaves out a `LIMIT` that is not. */
function rowLimit(limit: number, what: string): number {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError(`${what}: limit must be a positive integer`);

  return limit;
}

/**
 * The notes that the worker keeps for these sites, their replies, and the deliveries that wait to
 * send them (FRU-194). A site that goes takes them with it: nothing reads them after, and a site
 * that is added again gets a new id. `note_index` goes by its own foreign key; `notes` has none,
 * because a copy from SQLite writes the ids of clients that are not sites. A delivery names its site
 * in its body only, as `pendingOf` of `notes-index-postgres.ts` reads it.
 */
async function dropKeptNotes(db: Db, workspace: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.delete(notes).where(inArray(notes.client_id, [...ids]));
  const site = sql`(CASE WHEN pg_input_is_valid(${deliveries.body}, 'jsonb') THEN ${deliveries.body}::jsonb -> 'site' ->> 'id' END)`;
  await db
    .delete(deliveries)
    .where(
      and(
        inArray(site, [...ids]),
        inArray(
          deliveries.connector_id,
          db.select({ id: connectors.id }).from(connectors).where(eq(connectors.workspace_id, workspace)),
        ),
      ),
    );
}

/**
 * Holds the rows of the members of a workspace, in the transaction of `db` (FRU-324). A writer that
 * holds the workspace and then writes its members calls this **before** it holds the workspace.
 *
 * WARNING: the trigger of `0020_workspace_keeps_owner` holds the workspace after the row of the member
 * that a route of better-auth writes. A writer that held the workspace first, and then waited for that
 * member, waited for a route that waited for it: PostgreSQL ended one of them on a deadlock. Members,
 * then the workspace, is the one order.
 */
export async function holdMembers(db: Db, workspace: string): Promise<void> {
  // `of: member`, written: the planted case of `accounts-postgres.test.ts` takes out the lock of the
  // site by its text, which must be in this file once.
  await db
    .select({ id: member.id })
    .from(member)
    .where(eq(member.organizationId, workspace))
    .orderBy(asc(member.id))
    .for('update', { of: member });
}

/**
 * Deletes a workspace, in the transaction of `db`: the one path of a deletion, for its owner and for
 * an administrator of the instance (FRU-284). The foreign keys take its members, its invitations, its
 * sites and their destinations, its connectors and their deliveries with it. The notes that the
 * worker keeps go first, while the sites still name them.
 */
export async function dropWorkspace(db: Db, workspace: string): Promise<void> {
  // WARNING: the workspace is held first, before `dropKeptNotes` holds rows of `notes`. Both paths of
  // a deletion then take their locks in one order: an owner and an administrator who delete one
  // workspace at the same moment wait for each other, where the other order ended one of them on a
  // deadlock (seen by the heavy review of #364).
  // `NO KEY UPDATE`, which waits for the `FOR UPDATE` of the deletion by an administrator as well.
  // Its members first, which the foreign keys delete with it: see `holdMembers`.
  await holdMembers(db, workspace);
  await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspace))
    .for('no key update');
  const ids = await db.select({ id: sites.id }).from(sites).where(eq(sites.workspace_id, workspace));
  await dropKeptNotes(
    db,
    workspace,
    ids.map((row) => row.id),
  );
  // FRU-672: the tasks of the workspace itself, which no site names. Their rows of the index go with
  // the workspace, by its foreign key.
  const own = await db
    .select({ place: note_index.place, reference: note_index.reference })
    .from(note_index)
    .where(and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, NO_SITE)));
  const rows = own.flatMap((row) => {
    const id = keptRowOf(row.place, null, row.reference);

    return id === undefined ? [] : [id];
  });
  if (rows.length > 0) await db.delete(notes).where(and(inArray(notes.id, rows), eq(notes.client_id, NO_SITE)));
  await db.delete(organization).where(eq(organization.id, workspace));
}

/**
 * Whether `site` is a site of `workspace`, read in the transaction of `db`, and held until it ends.
 * FRU-672: `NO_SITE` is the site of the tasks of the workspace itself, which has no row to hold and no
 * status of its own: it is there when the workspace is.
 */
async function siteHeld(db: Db, workspace: string, site: string): Promise<boolean> {
  if (site === NO_SITE) {
    const found = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, workspace));

    return found.length === 1;
  }
  const rows = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
    // `of`: the same lock as a bare FOR UPDATE on one table, and a text the mutation of FRU-141 does not take.
    .for('update', { of: sites });

  return rows.length === 1;
}

/** A row of `statuses` as the store hands it over. */
function siteStatusOf(row: typeof statuses.$inferSelect): SiteStatus {
  return {
    source: row.source,
    key: row.key,
    name: row.name,
    stage: row.stage as SiteStatus['stage'],
    color: row.color,
    textColor: row.text_color,
    position: row.position,
    origin: row.origin as SiteStatus['origin'],
    hidden: row.hidden,
  };
}

/**
 * The stage of notes the worker keeps, in the index of the notes too, in the transaction of `db`
 * (FRU-366, found in the heavy review of #487). The index learns a stage from a read of a page
 * (FRU-237): a note that a status moved, on a page nobody opens again, would keep its old stage in
 * the list and the counts of the console for good. A note of the worker is `FB-<id>` there, with no
 * connector; `checked_at` is now, since the worker is the store that just set the stage.
 */
async function restageIndex(
  db: Db,
  site: string,
  rows: readonly { id: number; note: string }[],
  stage: string,
  now: number,
): Promise<void> {
  if (rows.length === 0) return;
  // FRU-671: the rule of `keptRowOf`. A note in Fruitback names no connector; a note sent on to an
  // address names a `rest` connector, and its row is this very note only with the id the widget gave
  // it: a row of a tracker that names an issue `FB-<n>` keeps the stage of its tracker.
  const addresses = db.select({ id: connectors.id }).from(connectors).where(eq(connectors.kind, 'rest'));
  await db
    .update(note_index)
    .set({ stage, checked_at: now })
    .where(
      and(
        eq(note_index.site_id, site),
        or(
          and(
            isNull(note_index.connector_id),
            inArray(
              note_index.reference,
              rows.map((row) => identifierFor(row.id)),
            ),
          ),
          and(
            inArray(note_index.connector_id, addresses),
            or(
              ...rows.map((row) =>
                and(eq(note_index.reference, identifierFor(row.id)), eq(note_index.note_id, row.note)),
              ),
            ),
          ),
        ),
      ),
    );
}

/** Whether PostgreSQL refused a write for a unique key, or for the trigger that holds one address to one account. */
function isUniqueViolation(error: unknown): boolean {
  for (let cause = error; typeof cause === 'object' && cause !== null; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === '23505') return true;
  }

  return false;
}

/** Thrown inside a transaction to roll it back, and caught by the method that threw it. */
class RolledBack extends Error {}

type TasksRefusal =
  | 'not-found'
  | 'not-kept'
  | 'not-allowed'
  | 'not-member'
  | 'unknown-label'
  | 'too-many-labels'
  | 'unknown-status'
  | 'status-hidden';

/** A refusal of one of several tasks (FRU-656): thrown, so the transaction changes none of them. */
class TasksRefused extends Error {
  readonly reason: TasksRefusal;
  readonly task: { site: string; note: string } | undefined;

  constructor(reason: TasksRefusal, task?: { site: string; note: string }) {
    super(reason);
    this.reason = reason;
    this.task = task;
  }
}

/**
 * Holds the sites of several tasks (FRU-656), each once and in one order, so that two calls never
 * wait on each other. A site of no workspace of the caller refuses the call.
 */
async function holdSites(db: Db, workspace: string, tasks: readonly { site: string; note: string }[]): Promise<void> {
  for (const site of [...new Set(tasks.map((task) => task.site))].sort()) {
    if (!(await siteHeld(db, workspace, site))) {
      throw new TasksRefused(
        'not-found',
        tasks.find((task) => task.site === site),
      );
    }
  }
}

/**
 * A task the worker keeps, once its rights are checked (FRU-652): the note of the index in this site
 * of this workspace, its author or a caller who manages the sites, and the row of `notes` that is this
 * very note. The checks of a change of one task and of several (FRU-656). The caller holds the site.
 */
async function keptTaskOf(
  db: Db,
  workspace: string,
  site: string,
  noteId: string,
  who: { account: string; manages: boolean },
): Promise<
  | { id: number; identifier: string; page: string; stage: string }
  | { refused: 'not-found' | 'not-allowed' | 'not-kept' }
> {
  const [note] = await db
    .select({
      place: note_index.place,
      connectorKind: connectors.kind,
      reference: note_index.reference,
      author: note_index.author_account_id,
    })
    .from(note_index)
    .leftJoin(connectors, eq(connectors.id, note_index.connector_id))
    .where(and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, noteId)));
  if (note === undefined) return { refused: 'not-found' };
  // The author as the index keeps it, the one the route of the extension reads too (FRU-367).
  if (!who.manages && (note.author === null || note.author !== who.account)) return { refused: 'not-allowed' };
  // In Fruitback, or sent on to an address: the worker keeps it, as `FB-<id>` (FRU-237).
  const id = keptRowOf(note.place, note.connectorKind, note.reference);
  if (id === undefined) return { refused: 'not-kept' };
  // That row, of this site, and this very note: a tracker can name an issue `FB-12` too.
  const [kept] = await db
    .select({ payload: notes.payload, page: notes.page_url, stage: notes.stage })
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.client_id, site)));
  if (kept === undefined || !isSameNote(kept.payload, noteId)) return { refused: 'not-kept' };

  return { id, identifier: note.reference ?? `FB-${id}`, page: kept.page, stage: kept.stage };
}

/**
 * A status of the worker's store for a site (FRU-384): a built-in status writes no key, as a note with
 * none is in the built-in status of its stage. Or why it cannot be chosen.
 */
async function ownStatusOf(
  db: Db,
  site: string,
  key: string,
): Promise<{ key: string | null; stage: NoteStage } | 'unknown-status' | 'status-hidden'> {
  const [row] = await db
    .select({ stage: statuses.stage, hidden: statuses.hidden })
    .from(statuses)
    .where(and(eq(statuses.site_id, site), eq(statuses.source, OWN_SOURCE), eq(statuses.key, key)));
  if (row?.hidden === true) return 'status-hidden';
  if (isBuiltIn(OWN_SOURCE, key)) return { key: null, stage: key as NoteStage };

  return row === undefined ? 'unknown-status' : { key, stage: row.stage as NoteStage };
}

/**
 * The status a kept note is in, as `own:<key>`, with its row held until the transaction ends (FRU-771):
 * a visitor's status written on the same row waits, so the status read is the one the write replaces.
 */
async function heldStatusOf(db: Db, site: string, id: number): Promise<string | undefined> {
  const [row] = await db
    .select({ status: notes.status_key, stage: notes.stage })
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.client_id, site)))
    .for('update');

  return row === undefined ? undefined : ownStatusName(row.status, row.stage);
}

/**
 * Puts a kept note in a status, and its row of the index in its stage. FRU-660: the address of the
 * note is told, in this transaction, and not for the status the note is in already.
 */
async function writeStatus(
  db: Db,
  site: string,
  id: number,
  chosen: { key: string | null; stage: NoteStage },
  now: number,
): Promise<void> {
  const [before] = await db
    .select({ status: notes.status_key, stage: notes.stage, payload: notes.payload })
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.client_id, site)))
    .for('update');
  await db
    .update(notes)
    .set({ status_key: chosen.key, stage: chosen.stage, updated_at: now })
    .where(and(eq(notes.id, id), eq(notes.client_id, site)));
  if (before === undefined) return;
  await restageIndex(db, site, [{ id, note: widgetIdOf(before.payload) }], chosen.stage, now);
  const [from, to] = [ownStatusName(before.status, before.stage), ownStatusName(chosen.key, chosen.stage)];
  if (from === to) return;
  await queueTaskEvents(
    db,
    site,
    [
      {
        row: id,
        note: widgetIdOf(before.payload),
        change: {
          event: 'note.status_changed',
          status: { from, to },
          stage: { from: before.stage as NoteStage, to: chosen.stage },
        },
      },
    ],
    now,
  );
}

/**
 * Why an assignee or labels cannot be written in a workspace (FRU-652): an assignee who is not a
 * member, a label that is not one of its labels. `undefined`: they can.
 */
async function namedOf(
  db: Db,
  workspace: string,
  assignee: string | null | undefined,
  named: readonly string[],
): Promise<'not-member' | 'unknown-label' | undefined> {
  if (typeof assignee === 'string') {
    const [one] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, workspace), eq(member.userId, assignee)));
    if (one === undefined) return 'not-member';
  }
  const asked = [...new Set(named)];
  if (asked.length > 0) {
    const found = await db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspace_id, workspace), inArray(labels.id, asked)));
    if (found.length !== asked.length) return 'unknown-label';
  }

  return undefined;
}

/**
 * Writes the fields of a kept task, and the copies the lists read in the index (FRU-665, FRU-655).
 * FRU-660: the address of the note is told which fields changed, in this transaction, and not when
 * none did.
 */
async function writeTaskFields(
  db: Db,
  workspace: string,
  site: string,
  noteId: string,
  id: number,
  change: TaskChange,
  now: number,
): Promise<void> {
  const [before] = await db
    .select({ assignee: notes.assignee_account_id, priority: notes.priority, dueOn: notes.due_on })
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.client_id, site)))
    .for('update');
  const labelsBefore =
    change.labels === undefined
      ? []
      : (await db.select({ id: note_labels.label_id }).from(note_labels).where(eq(note_labels.note_id, id))).map(
          (one) => one.id,
        );
  await db
    .update(notes)
    .set({
      ...(change.assignee === undefined ? {} : { assignee_account_id: change.assignee }),
      ...(change.priority === undefined ? {} : { priority: change.priority }),
      ...(change.dueOn === undefined ? {} : { due_on: change.dueOn }),
      ...(change.position === undefined ? {} : { position: change.position }),
      ...(change.archived === undefined ? {} : { archived_at: change.archived ? now : null }),
      updated_at: now,
    })
    .where(and(eq(notes.id, id), eq(notes.client_id, site)));
  if (change.labels !== undefined) {
    await db.delete(note_labels).where(eq(note_labels.note_id, id));
    if (change.labels.length > 0) {
      await db.insert(note_labels).values(change.labels.map((label) => ({ note_id: id, label_id: label })));
    }
  }
  const mirrored = {
    ...(change.archived === undefined ? {} : { archived_at: change.archived ? now : null }),
    ...(change.assignee === undefined ? {} : { task_assignee_id: change.assignee }),
    ...(change.priority === undefined ? {} : { task_priority: change.priority }),
    ...(change.dueOn === undefined ? {} : { task_due_on: change.dueOn }),
    ...(change.labels === undefined ? {} : { task_label_ids: [...change.labels].sort() }),
  };
  if (Object.keys(mirrored).length > 0) {
    await db
      .update(note_index)
      .set(mirrored)
      .where(and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, noteId)));
  }
  const fields = before === undefined ? [] : changedTaskFields({ ...before, labels: labelsBefore }, change);
  if (fields.length > 0) {
    await queueTaskEvents(db, site, [{ row: id, note: noteId, change: { event: 'note.updated', fields } }], now);
  }
}

/** Deletes a kept task: its replies and its labels go with it (`cascade`), and its row of the index. */
async function dropTask(db: Db, workspace: string, site: string, noteId: string, id: number): Promise<void> {
  await db.delete(notes).where(and(eq(notes.id, id), eq(notes.client_id, site)));
  await db
    .delete(note_index)
    .where(and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, noteId)));
}

/** FRU-723: the columns of a view, as `savedViewOf` reads them. */
const SAVED_VIEW = {
  id: saved_views.id,
  name: saved_views.name,
  filters: saved_views.filters,
  created_at: saved_views.created_at,
};

/** FRU-723: the id of the membership of a person in a workspace, as a subquery: none, no row. */
function membershipOf(db: Db, workspace: string, person: string) {
  return db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, workspace), eq(member.userId, person)));
}

export function createPostgresAccountStore(database: Database): AccountStore {
  /** `work` on the database, with its schema. The first call of a process applies the migrations. */
  const run = async <T>(work: (db: Db) => Promise<T>): Promise<T> => {
    await migrated(database);

    return database.run(work);
  };

  /** `work` in one transaction, on the database with its schema. */
  const transaction = async <T>(work: (db: Db) => Promise<T>): Promise<T> => {
    await migrated(database);

    return database.transaction(work);
  };

  /** The writes of `setWorkspaceSlug`, in one transaction. */
  const changeSlug = (workspace: string, slug: string, now: number): Promise<SlugChange> =>
    transaction(async (db): Promise<SlugChange> => {
      // The names whose time is over are free: deleted here, on any workspace.
      await db.delete(workspace_former_slugs).where(lte(workspace_former_slugs.until, now));
      const [current] = await db
        .select({ slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, workspace));
      if (current === undefined) return 'not-found';
      if (current.slug === slug) return 'unchanged';
      const held = await db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.slug, slug))
        .limit(1);
      if (held.length > 0) return 'taken';
      const [left] = await db
        .select({ workspace: workspace_former_slugs.workspace_id })
        .from(workspace_former_slugs)
        .where(eq(workspace_former_slugs.slug, slug));
      if (left !== undefined && left.workspace !== workspace) return 'taken';
      // A name it left and takes again is its short name, and no former one any more.
      if (left !== undefined) await db.delete(workspace_former_slugs).where(eq(workspace_former_slugs.slug, slug));
      await db.update(organization).set({ slug }).where(eq(organization.id, workspace));
      // The name of before waits, if it is one a person could type: not an id that a test wrote.
      if ('slug' in readWorkspaceSlug(current.slug)) {
        await db
          .insert(workspace_former_slugs)
          .values({ slug: current.slug, workspace_id: workspace, until: now + FORMER_SLUG_MS })
          .onConflictDoNothing();
      }
      const kept = await db
        .select({ slug: workspace_former_slugs.slug })
        .from(workspace_former_slugs)
        .where(eq(workspace_former_slugs.workspace_id, workspace))
        .orderBy(desc(workspace_former_slugs.until), asc(workspace_former_slugs.slug));
      const over = kept.slice(MAX_FORMER_SLUGS).map((row) => row.slug);
      if (over.length > 0) await db.delete(workspace_former_slugs).where(inArray(workspace_former_slugs.slug, over));

      return 'set';
    });

  /** FRU-708: the tasks written by hand of `noteIds`, in their order, as `readTask` reads one. */
  const readTasks: AccountStore['readTasks'] = async (workspace, site, noteIds, who) => {
    const asked = [...new Set(noteIds)];
    if (asked.length === 0) return [];
    // Three statements for the whole list (FRU-708): the rows of the index, the rows of the notes,
    // and the newest replies of each.
    const entries = await run((db) =>
      db
        .select({
          note: note_index.note_id,
          place: note_index.place,
          connectorKind: connectors.kind,
          reference: note_index.reference,
          author: note_index.author_account_id,
        })
        .from(note_index)
        .leftJoin(connectors, eq(connectors.id, note_index.connector_id))
        .where(
          and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), inArray(note_index.note_id, asked)),
        ),
    );
    const rowOf = new Map<string, { id: number; author: string | null }>();
    for (const entry of entries) {
      const id = keptRowOf(entry.place, entry.connectorKind, entry.reference);
      if (id !== undefined) rowOf.set(entry.note, { id, author: entry.author });
    }
    if (rowOf.size === 0) return [];
    const ids = [...rowOf.values()].map((row) => row.id);
    const kept = new Map(
      (
        await run((db) =>
          db
            .select({
              id: notes.id,
              stage: notes.stage,
              status: notes.status_key,
              payload: notes.payload,
              at: notes.updated_at,
            })
            .from(notes)
            .where(and(inArray(notes.id, ids), eq(notes.client_id, site))),
        )
      ).map((row) => [row.id, row]),
    );
    // The newest replies, handed over oldest first, as a read of a page gives them.
    const threads = await repliesOf(
      run,
      ids.filter((id) => kept.has(id)).map((id) => ({ id })),
    );

    return noteIds.flatMap((noteId): TaskIssue[] => {
      const row = rowOf.get(noteId);
      const one = row === undefined ? undefined : kept.get(row.id);
      if (row === undefined || one === undefined) return [];
      // A row is parsed, never trusted; a note of a page is not a task, and its page reads it.
      const parsed = parseTask(readJson(one.payload));
      if (!parsed.ok || parsed.task.id !== noteId) return [];
      const stage = stageOf(one.stage);

      return [
        {
          id: String(row.id),
          identifier: identifierFor(row.id),
          title: parsed.task.title,
          stage,
          // Nobody named the states of this store: they are the stages, as `toNoteIssue` says.
          stateName: '',
          status: `${OWN_SOURCE}:${one.status ?? stage}`,
          updatedAt: new Date(one.at).toISOString(),
          comments: threads.get(row.id) ?? [],
          ...(who !== undefined && row.author !== null && row.author === who.account ? { mine: true as const } : {}),
          task: parsed.task,
        },
      ];
    });
  };

  /** Agent keys as the store answers them, each with the sites it names. */
  const withKeySites = async (rows: (typeof agent_keys.$inferSelect)[]): Promise<AgentKey[]> => {
    if (rows.length === 0) return [];
    const named = await run((db) =>
      db
        .select({ key: agent_key_sites.key_id, id: sites.id, origin: sites.origin })
        .from(agent_key_sites)
        .innerJoin(sites, eq(sites.id, agent_key_sites.site_id))
        .where(
          inArray(
            agent_key_sites.key_id,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(sites.created_at, sites.id),
    );

    const clientIds = [...new Set(rows.flatMap((row) => (row.client_id === null ? [] : [row.client_id])))];
    const clients =
      clientIds.length === 0
        ? []
        : await run((db) => db.select().from(oauth_clients).where(inArray(oauth_clients.id, clientIds)));

    return rows.map((row) => {
      const client = clients.find((each) => each.id === row.client_id);

      return {
        id: row.id,
        workspaceId: row.workspace_id,
        name: row.name,
        sites: named.filter((each) => each.key === row.id).map(({ id, origin }) => ({ id, origin })),
        write: row.can_write,
        manageSites: row.can_manage_sites,
        verifiedOnly: row.verified_only,
        createdBy: row.created_by,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...(row.last_used_at === null ? {} : { lastUsedAt: row.last_used_at }),
        ...(client === undefined
          ? {}
          : { client: { id: client.id, name: client.name, host: oauthClientOf(client).host } }),
      };
    });
  };

  /**
   * The agent key that `which` selects, and its member as `reach` reads them, in one statement. A key
   * with no member is no key.
   */
  const keyAndReach = async (which: SQL): Promise<{ key: AgentKey; reach: Reach } | undefined> => {
    const rows = await run((db) =>
      db
        .select({ key: agent_keys, role: member.role, shared: site_shares.site_id })
        .from(agent_keys)
        .innerJoin(
          member,
          and(eq(member.organizationId, agent_keys.workspace_id), eq(member.userId, agent_keys.created_by)),
        )
        .innerJoin(user, eq(user.id, member.userId))
        .leftJoin(
          site_shares,
          and(eq(site_shares.workspace_id, member.organizationId), eq(site_shares.account_id, member.userId)),
        )
        .where(and(which, NOT_SUSPENDED)),
    );
    const first = rows[0];
    const role = roleOf(first?.role);
    if (first === undefined || role === undefined) return undefined;
    const [key] = await withKeySites([first.key]);
    if (key === undefined) return undefined;
    const shared = rows.flatMap((row) => (row.shared === null ? [] : [row.shared]));

    return { key, reach: role === 'guest' ? { role, sites: shared } : { role, sites: 'every' } };
  };

  /** The calls of the trigger of a site that wait in the queue of its address (FRU-468). */
  const agentCallsWaiting = async (workspace: string, site: string): Promise<number> => {
    const named = sql`(CASE WHEN pg_input_is_valid(${deliveries.body}, 'jsonb') THEN ${deliveries.body}::jsonb -> 'site' ->> 'id' END)`;
    const [row] = await run((db) =>
      db
        .select({ waiting: count() })
        .from(deliveries)
        .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
        .where(
          and(eq(connectors.workspace_id, workspace), eq(deliveries.event, 'agent.requested'), sql`${named} = ${site}`),
        ),
    );

    return Number(row?.waiting ?? 0);
  };

  /** The sessions of the routines that `where` names, newest first (FRU-594, FRU-618). */
  const sessionsWhere = async (where: SQL | undefined, limit: number): Promise<AgentSession[]> => {
    const rows = await run((db) =>
      db
        .select({
          id: agent_sessions.id,
          site_id: agent_sessions.site_id,
          identifiers: agent_sessions.identifiers,
          session_url: agent_sessions.session_url,
          started_at: agent_sessions.started_at,
        })
        .from(agent_sessions)
        .innerJoin(connectors, eq(connectors.id, agent_sessions.connector_id))
        .where(where)
        .orderBy(desc(agent_sessions.started_at), agent_sessions.id)
        .limit(limit),
    );

    return rows.map((row): AgentSession => {
      let identifiers: string[] = [];
      try {
        const parsed = JSON.parse(row.identifiers) as unknown;
        if (Array.isArray(parsed)) identifiers = parsed.filter((each): each is string => typeof each === 'string');
      } catch {
        identifiers = [];
      }

      return {
        id: row.id,
        ...(row.site_id === null ? {} : { site: row.site_id }),
        identifiers,
        url: row.session_url,
        startedAt: new Date(Number(row.started_at)).toISOString(),
      };
    });
  };

  const store: AccountStore = {
    async signIn({ provider, subject, email, name, locale }) {
      const address = normalizeEmail(email);
      if (address === undefined) throw new StoreError('A sign-in needs a valid address');

      const now = new Date();
      // `user.name` takes no null: a person with no name has the empty one, which `accountOf` reads as none.
      const given = name ?? '';

      return transaction(async (tx) => {
        const known = await tx
          .select({ id: account.userId })
          .from(account)
          .where(and(eq(account.providerId, provider), eq(account.accountId, subject)));
        let id = known[0]?.id;

        if (id === undefined) {
          // The same proven address from another provider is the same person: join, do not duplicate.
          // Every way to sign in that reaches this store proves the address, so it is verified.
          await tx
            .insert(user)
            .values({
              id: newId('acc'),
              email: address,
              name: given,
              emailVerified: true,
              locale: locale ?? null,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing({ target: user.email });
          id = (await tx.select({ id: user.id }).from(user).where(eq(user.email, address)))[0]?.id;
        }
        if (id === undefined) throw new StoreError('The account of a sign-in could not be read back');

        // Each one in its statement, with its condition: a value that somebody has is never written over.
        if (given !== '') {
          await tx
            .update(user)
            .set({ name: given, updatedAt: now })
            .where(and(eq(user.id, id), eq(user.name, '')));
        }
        // Only when nobody chose: a sign-in from a borrowed browser must not change the language.
        if (locale !== undefined) {
          await tx
            .update(user)
            .set({ locale, updatedAt: now })
            .where(and(eq(user.id, id), or(isNull(user.locale), eq(user.locale, ''))));
        }
        // No token of the provider, no scope and no password: the columns stay empty (SECURITY.md).
        await tx
          .insert(account)
          .values({
            id: newId('lgn'),
            providerId: provider,
            accountId: subject,
            userId: id,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: [account.providerId, account.accountId] });

        const found = accountOf((await tx.select(ACCOUNT).from(user).where(eq(user.id, id)))[0]);
        if (found === undefined) throw new StoreError('The account of a sign-in could not be read back');

        return found;
      });
    },

    async setLocale(person, locale) {
      await run((db) =>
        db
          .update(user)
          .set({ locale: locale ?? null, updatedAt: new Date() })
          .where(eq(user.id, person)),
      );
    },

    async appearanceOf(person) {
      const rows = await run((db) => db.select({ appearance: user.appearance }).from(user).where(eq(user.id, person)));

      return keptAppearanceOf(rows[0]?.appearance);
    },

    async setAppearance(person, appearance) {
      await run((db) =>
        db
          .update(user)
          .set({ appearance: appearance ?? null, updatedAt: new Date() })
          .where(eq(user.id, person)),
      );
    },

    async analyticsAnswerOf(person) {
      const rows = await run((db) =>
        db
          .select({ consent: user.analyticsConsent, at: user.analyticsConsentAt })
          .from(user)
          .where(eq(user.id, person)),
      );
      const consent = readAnalyticsConsent(rows[0]?.consent);
      if (consent === undefined) return undefined;
      const at = rows[0]?.at;

      return at instanceof Date ? { consent, at: at.getTime() } : { consent };
    },

    async setAnalyticsConsent(person, consent, now, at = now) {
      await run((db) =>
        db
          .update(user)
          .set({
            analyticsConsent: consent ?? null,
            analyticsConsentAt: consent === undefined ? null : new Date(at),
            updatedAt: new Date(now),
          })
          .where(eq(user.id, person)),
      );
    },

    async ownerConsentOf(workspace) {
      const [row] = await run((db) =>
        db
          .select({ account: member.userId, consent: user.analyticsConsent, at: user.analyticsConsentAt })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.organizationId, workspace), eq(member.role, 'owner')))
          .orderBy(asc(member.createdAt), asc(member.id))
          .limit(1),
      );
      if (row === undefined) return undefined;
      const consent = readAnalyticsConsent(row.consent);
      if (consent === undefined) return { account: row.account };

      return row.at instanceof Date
        ? { account: row.account, consent, at: row.at.getTime() }
        : { account: row.account, consent };
    },

    async setName(person, name) {
      await run((db) => db.update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, person)));
    },

    async localeOf(email) {
      const address = normalizeEmail(email);
      if (address === undefined) return undefined;
      const rows = await run((db) => db.select({ locale: user.locale }).from(user).where(eq(user.email, address)));
      const locale = rows[0]?.locale;

      return typeof locale === 'string' && locale !== '' ? locale : undefined;
    },

    async account(id) {
      return accountOf((await run((db) => db.select(ACCOUNT).from(user).where(eq(user.id, id))))[0]);
    },

    async addresses(person) {
      const rows = await run((db) =>
        db
          .select()
          .from(account_emails)
          .where(eq(account_emails.account_id, given(person, 'addresses: account')))
          .orderBy(asc(account_emails.created_at), asc(account_emails.email)),
      );

      return rows.map((row) => ({
        email: row.email,
        providers: [...row.providers].toSorted(),
        verified: row.verified_at !== null,
        createdAt: row.created_at,
      }));
    },

    async ownerOfAddress(email) {
      const address = normalizeEmail(email);
      if (address === undefined) return undefined;

      return run(async (db) => {
        const primary = await db.select({ id: user.id }).from(user).where(eq(user.email, address));
        if (primary[0] !== undefined) return primary[0].id;
        const other = await db
          .select({ id: account_emails.account_id })
          .from(account_emails)
          .where(eq(account_emails.email, address));

        return other[0]?.id;
      });
    },

    async noteProviderAddress(person, provider, email, now) {
      given(person, 'noteProviderAddress: account');
      given(provider, 'noteProviderAddress: provider');
      given(now, 'noteProviderAddress: now');
      const address = email === undefined ? undefined : normalizeEmail(email);
      await transaction(async (tx) => {
        const primary = (await tx.select({ email: user.email }).from(user).where(eq(user.id, person)).for('update'))[0]
          ?.email;
        if (primary === undefined) return;
        if (address !== undefined) {
          const held = (
            await tx
              .select({ account: account_emails.account_id })
              .from(account_emails)
              .where(eq(account_emails.email, address))
          )[0]?.account;
          if (held === person) {
            await tx
              .update(account_emails)
              .set({
                providers: sql`array_append(array_remove(${account_emails.providers}, ${provider}::text), ${provider}::text)`,
              })
              .where(eq(account_emails.email, address));
          } else if (held === undefined && address !== primary) {
            // An address of another account, taken in between, is not taken: the trigger refuses it.
            await tx
              .transaction(async (point) => {
                await point
                  .insert(account_emails)
                  .values({ email: address, account_id: person, providers: [provider], created_at: now })
                  .onConflictDoNothing({ target: account_emails.email });
              })
              .catch((error: unknown) => {
                if (!isUniqueViolation(error)) throw error;
              });
          }
        }
        // The provider leaves the address it gave before, and an address that nothing proves goes.
        await tx
          .update(account_emails)
          .set({ providers: sql`array_remove(${account_emails.providers}, ${provider}::text)` })
          .where(
            and(
              eq(account_emails.account_id, person),
              sql`${provider}::text = ANY(${account_emails.providers})`,
              address === undefined ? undefined : ne(account_emails.email, address),
            ),
          );
        await tx
          .delete(account_emails)
          .where(
            and(
              eq(account_emails.account_id, person),
              sql`cardinality(${account_emails.providers}) = 0`,
              isNull(account_emails.verified_at),
            ),
          );
      });
    },

    async verifyAddress(person, email, now) {
      given(person, 'verifyAddress: account');
      given(now, 'verifyAddress: now');
      const address = normalizeEmail(email);
      if (address === undefined) throw new StoreError('verifyAddress needs a valid address');

      return transaction(async (tx) => {
        const owner = (await tx.select({ id: user.id }).from(user).where(eq(user.email, address)))[0]?.id;
        if (owner !== undefined) return owner === person ? 'added' : 'taken';
        const held = (
          await tx
            .select({ account: account_emails.account_id })
            .from(account_emails)
            .where(eq(account_emails.email, address))
        )[0]?.account;
        if (held !== undefined && held !== person) return 'taken';
        if (held === person) {
          await tx
            .update(account_emails)
            .set({ verified_at: sql`COALESCE(${account_emails.verified_at}, ${now}::bigint)` })
            .where(eq(account_emails.email, address));

          return 'added';
        }
        try {
          const written = await tx.transaction((point) =>
            point
              .insert(account_emails)
              .values({ email: address, account_id: person, verified_at: now, created_at: now })
              .onConflictDoNothing({ target: account_emails.email })
              .returning({ email: account_emails.email }),
          );

          return written.length === 1 ? 'added' : 'taken';
        } catch (error) {
          if (isUniqueViolation(error)) return 'taken';
          throw error;
        }
      });
    },

    async removeAddress(person, email) {
      const address = normalizeEmail(email);
      if (address === undefined) return 'not-found';

      return transaction(async (tx) => {
        const primary = (await tx.select({ email: user.email }).from(user).where(eq(user.id, person)).for('update'))[0]
          ?.email;
        if (primary === address) return 'primary';
        const row = (
          await tx
            .select()
            .from(account_emails)
            .where(and(eq(account_emails.email, address), eq(account_emails.account_id, person)))
            .for('update')
        )[0];
        if (row === undefined) return 'not-found';
        if (row.providers.length > 0) return 'provider';
        await tx.delete(account_emails).where(eq(account_emails.email, address));

        return 'removed';
      });
    },

    async providerHoldsPrimary(person, provider) {
      const rows = await run((db) =>
        db
          .select({ email: account_emails.email })
          .from(account_emails)
          .innerJoin(user, and(eq(user.id, account_emails.account_id), eq(user.email, account_emails.email)))
          .where(
            and(
              eq(account_emails.account_id, person),
              isNull(account_emails.verified_at),
              sql`${account_emails.providers} = ARRAY[${provider}]::text[]`,
            ),
          ),
      );

      return rows.length > 0;
    },

    async makePrimary(person, email, now) {
      given(now, 'makePrimary: now');
      const address = normalizeEmail(email);
      if (address === undefined) return undefined;

      return transaction(async (tx) => {
        const before = (await tx.select({ email: user.email }).from(user).where(eq(user.id, person)).for('update'))[0]
          ?.email;
        if (before === undefined) return undefined;
        if (before === address) return { before };
        const row = await tx
          .select({ email: account_emails.email })
          .from(account_emails)
          .where(and(eq(account_emails.email, address), eq(account_emails.account_id, person)))
          .for('update');
        if (row.length === 0) return undefined;
        // The address of before was proved when it became the primary one: it stays, as proved.
        await tx
          .insert(account_emails)
          .values({ email: before, account_id: person, verified_at: now, created_at: now })
          .onConflictDoUpdate({
            target: account_emails.email,
            set: { verified_at: sql`COALESCE(${account_emails.verified_at}, ${now}::bigint)` },
            setWhere: eq(account_emails.account_id, person),
          });
        await tx
          .update(user)
          .set({ email: address, updatedAt: new Date(now) })
          .where(eq(user.id, person));

        return { before };
      });
    },

    async isInstanceAdmin(id) {
      const rows = await run((db) =>
        db
          .select({ id: user.id })
          .from(user)
          // Strict, as `roleOf`: « admin,user », which the admin plugin reads as two roles, is no administrator.
          .where(and(eq(user.id, given(id, 'isInstanceAdmin: account')), eq(user.role, 'admin'), NOT_SUSPENDED)),
      );

      return rows.length === 1;
    },

    async createWorkspace(name, owner) {
      const now = new Date();
      const trimmed = name.trim();
      const workspace = {
        id: newId('ws'),
        name: trimmed,
        slug: await freeSlugFor(trimmed, (slug) => store.slugTaken(slug, now.getTime())),
      };

      await transaction((tx) => insertWorkspaceWithOwner(tx, workspace, owner, now));

      return workspace;
    },

    async slugTaken(slug, now) {
      return run((db) => slugTakenIn(db, slug, now));
    },

    async setWorkspaceSlug(workspace, slug, now) {
      // Two workspaces that ask for one free name at once both pass the checks below: the unique
      // constraint of `organization.slug` refuses the second write, and its transaction leaves
      // nothing. A name that a workspace leaves and its former row are written in one transaction,
      // so a check reads either the one or the other.
      try {
        return await changeSlug(workspace, slug, now);
      } catch (error) {
        if (isUniqueViolation(error)) return 'taken';
        throw error;
      }
    },

    async formerSlugs(workspaces, now) {
      if (workspaces.length === 0) return new Map();
      const rows = await run((db) =>
        db
          .select({ slug: workspace_former_slugs.slug, workspace: workspace_former_slugs.workspace_id })
          .from(workspace_former_slugs)
          .where(
            and(inArray(workspace_former_slugs.workspace_id, [...workspaces]), gt(workspace_former_slugs.until, now)),
          )
          .orderBy(desc(workspace_former_slugs.until), asc(workspace_former_slugs.slug)),
      );
      const found = new Map<string, string[]>();
      for (const row of rows) found.set(row.workspace, [...(found.get(row.workspace) ?? []), row.slug]);

      return found;
    },

    async memberships(person) {
      const rows = await run((db) =>
        db
          .select({
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            role: member.role,
            since: workspace_suspensions.since,
            reason: workspace_suspensions.reason,
            logoAt: workspace_logos.updated_at,
          })
          .from(member)
          .innerJoin(organization, eq(organization.id, member.organizationId))
          .leftJoin(workspace_suspensions, eq(workspace_suspensions.workspace_id, organization.id))
          .leftJoin(workspace_logos, eq(workspace_logos.workspace_id, organization.id))
          .where(eq(member.userId, person))
          .orderBy(member.createdAt, organization.id),
      );

      return rows.flatMap((row) => {
        const workspace = workspaceOf(row);
        const role = roleOf(row.role);
        const suspension = suspensionOf(row);
        if (workspace === undefined || role === undefined) return [];

        return [
          {
            workspace,
            role,
            ...(suspension === undefined ? {} : { suspension }),
            ...(row.logoAt === null ? {} : { logoAt: row.logoAt }),
          },
        ];
      });
    },

    async logo(workspace) {
      const [row] = await run((db) =>
        db
          .select({
            type: workspace_logos.content_type,
            content: workspace_logos.content,
            updatedAt: workspace_logos.updated_at,
          })
          .from(workspace_logos)
          .where(eq(workspace_logos.workspace_id, workspace)),
      );

      return row;
    },

    async setLogo(workspace, { type, content, updatedAt }) {
      await run((db) =>
        db
          .insert(workspace_logos)
          .values({ workspace_id: workspace, content_type: type, content, updated_at: updatedAt })
          .onConflictDoUpdate({
            target: workspace_logos.workspace_id,
            set: { content_type: type, content, updated_at: updatedAt },
          }),
      );
    },

    async removeLogo(workspace) {
      const gone = await run((db) =>
        db
          .delete(workspace_logos)
          .where(eq(workspace_logos.workspace_id, workspace))
          .returning({ id: workspace_logos.workspace_id }),
      );

      return gone.length > 0;
    },

    async suspension(workspace) {
      const [row] = await run((db) =>
        db
          .select({ since: workspace_suspensions.since, reason: workspace_suspensions.reason })
          .from(workspace_suspensions)
          .where(eq(workspace_suspensions.workspace_id, workspace)),
      );

      return row === undefined ? undefined : suspensionOf(row);
    },

    async owners() {
      const rows = await run((db) =>
        db
          .selectDistinct({ email: user.email })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          // Strict, as `roleOf`: « owner,admin », which better-auth reads as two roles, is no owner.
          .where(eq(member.role, 'owner'))
          .orderBy(user.email),
      );

      return rows.map((row) => row.email.toLowerCase());
    },

    async markSeen(workspace, person, day) {
      await run(async (db) => {
        const [membership] = await db
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.organizationId, workspace), eq(member.userId, person)));
        if (membership === undefined) return;
        await db
          .insert(last_seen)
          .values({ member_id: membership.id, day })
          .onConflictDoUpdate({
            target: last_seen.member_id,
            set: { day },
            // A day never goes back: two calls that cross keep the later one.
            setWhere: lt(last_seen.day, day),
          });
      });
    },

    async lastSeen(workspace) {
      const rows = await run((db) =>
        db
          .select({ account: member.userId, day: last_seen.day })
          .from(last_seen)
          .innerJoin(member, eq(member.id, last_seen.member_id))
          .where(eq(member.organizationId, workspace)),
      );

      return Object.fromEntries(rows.map((row) => [row.account, row.day]));
    },

    async role(workspace, person) {
      const rows = await run((db) =>
        db
          .select({ role: member.role })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.organizationId, workspace), eq(member.userId, person), NOT_SUSPENDED)),
      );

      // Strict: « guest,admin », which better-auth reads as two roles, is no role of the worker.
      return roleOf(rows[0]?.role);
    },

    async reach(workspace, person) {
      // One statement: the member, and the sites shared with them. A share with no member is not read.
      const rows = await run((db) =>
        db
          .select({ role: member.role, site: site_shares.site_id })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .leftJoin(
            site_shares,
            and(eq(site_shares.workspace_id, member.organizationId), eq(site_shares.account_id, member.userId)),
          )
          .where(and(eq(member.organizationId, workspace), eq(member.userId, person), NOT_SUSPENDED)),
      );
      const role = roleOf(rows[0]?.role);
      if (role === undefined) return undefined;
      if (role !== 'guest') return { role, sites: 'every' };

      return { role, sites: rows.flatMap((row) => (row.site === null ? [] : [row.site])) };
    },

    async shareByInvitation(workspace, invited, named) {
      const wanted = [...new Set(named)];
      if (wanted.length === 0) return true;

      return transaction(async (tx) => {
        // The sites are read in the workspace of the invitation: a site of another workspace is none.
        const found = await tx
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), inArray(sites.id, wanted)));
        if (found.length !== wanted.length) return false;
        await tx
          .insert(invitation_sites)
          .values(wanted.map((site) => ({ invitation_id: invited, site_id: site })))
          .onConflictDoNothing({ target: [invitation_sites.invitation_id, invitation_sites.site_id] });

        return true;
      });
    },

    async sitesOfInvitations(invitations) {
      const found = new Map<string, SharedSite[]>();
      if (invitations.length === 0) return found;
      const rows = await run((db) =>
        db
          .select({ invitation: invitation_sites.invitation_id, id: sites.id, origin: sites.origin })
          .from(invitation_sites)
          .innerJoin(sites, eq(sites.id, invitation_sites.site_id))
          .where(inArray(invitation_sites.invitation_id, [...invitations]))
          .orderBy(sites.created_at, sites.id),
      );
      for (const row of rows)
        found.set(row.invitation, [...(found.get(row.invitation) ?? []), { id: row.id, origin: row.origin }]);

      return found;
    },

    async waitingInvitations(workspace, now) {
      return run((db) =>
        db
          .select()
          .from(invitation)
          .where(
            and(
              eq(invitation.organizationId, workspace),
              eq(invitation.status, 'pending'),
              gt(invitation.expiresAt, now),
            ),
          )
          .orderBy(asc(invitation.createdAt), asc(invitation.id)),
      );
    },

    async membersOf(workspace, page) {
      // No case and no accent, as the console searches the invitations (`folded`): « zoe » finds
      // « Zoé ». The marks are taken off both sides, with no extension and no index (FRU-496).
      const search = withoutMarks(page.search?.trim() ?? '');
      const like = `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
      const folded = (column: typeof user.name | typeof user.email) =>
        sql`regexp_replace(normalize(${column}, NFD), ${MARKS}, '', 'g')`;
      const which = and(
        eq(member.organizationId, workspace),
        search === ''
          ? undefined
          : or(sql`${folded(user.name)} ILIKE ${like}`, sql`${folded(user.email)} ILIKE ${like}`),
      );
      const [rows, counted] = await Promise.all([
        run((db) =>
          db
            .select({
              member,
              user: { id: user.id, name: user.name, email: user.email, image: user.image },
            })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(which)
            .orderBy(asc(member.createdAt), asc(member.id))
            .limit(rowLimit(page.limit, 'membersOf'))
            .offset(page.offset),
        ),
        run((db) =>
          db.select({ total: count() }).from(member).innerJoin(user, eq(user.id, member.userId)).where(which),
        ),
      ]);

      return { members: rows.map((row) => ({ ...row.member, user: row.user })), total: counted[0]?.total ?? 0 };
    },

    async shareOnAcceptance(person, invited) {
      const now = Date.now();
      await transaction(async (tx) => {
        const rows = await tx
          .select({ workspace: invitation.organizationId })
          .from(invitation)
          .where(eq(invitation.id, invited));
        const workspace = rows[0]?.workspace;
        if (workspace === undefined) return;
        await tx
          .delete(site_shares)
          .where(and(eq(site_shares.workspace_id, workspace), eq(site_shares.account_id, person)));
        // The sites of the invitation that are still sites of its workspace.
        const named = await tx
          .select({ id: sites.id })
          .from(invitation_sites)
          .innerJoin(sites, eq(sites.id, invitation_sites.site_id))
          .where(and(eq(invitation_sites.invitation_id, invited), eq(sites.workspace_id, workspace)));
        if (named.length === 0) return;
        await tx
          .insert(site_shares)
          .values(
            named.map(({ id }) => ({ workspace_id: workspace, account_id: person, site_id: id, created_at: now })),
          );
      });
    },

    async sharedIn(workspace) {
      const rows = await run((db) =>
        db
          .select({ account: site_shares.account_id, id: sites.id, origin: sites.origin })
          .from(site_shares)
          .innerJoin(sites, eq(sites.id, site_shares.site_id))
          .where(eq(site_shares.workspace_id, workspace))
          .orderBy(sites.created_at, sites.id),
      );
      const found = new Map<string, SharedSite[]>();
      for (const row of rows)
        found.set(row.account, [...(found.get(row.account) ?? []), { id: row.id, origin: row.origin }]);

      return found;
    },

    async unshare(workspace, person) {
      await run((db) =>
        db.delete(site_shares).where(and(eq(site_shares.workspace_id, workspace), eq(site_shares.account_id, person))),
      );
    },

    async createAgentKey(workspace, key) {
      const named = [...new Set(key.sites)];

      return transaction(async (tx) => {
        // The workspace row is held, so two keys made at once count each other.
        await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, workspace)).for('update');
        const [held] = await tx
          .select({ count: count() })
          .from(agent_keys)
          .where(eq(agent_keys.workspace_id, workspace));
        if ((held?.count ?? 0) >= MAX_AGENT_KEYS) return 'too-many';
        const found =
          named.length === 0
            ? []
            : await tx
                .select({ id: sites.id, origin: sites.origin })
                .from(sites)
                .where(and(eq(sites.workspace_id, workspace), inArray(sites.id, named)))
                .orderBy(sites.created_at, sites.id);
        if (found.length !== named.length) return 'unknown-site';
        const id = newId('agk');
        await tx.insert(agent_keys).values({
          id,
          workspace_id: workspace,
          name: key.name,
          key_hash: key.keyHash ?? null,
          client_id: key.clientId ?? null,
          can_write: key.write,
          can_manage_sites: key.manageSites,
          verified_only: key.verifiedOnly,
          created_by: key.createdBy,
          created_at: key.createdAt,
          expires_at: key.expiresAt,
        });
        if (found.length > 0) {
          await tx.insert(agent_key_sites).values(found.map((site) => ({ key_id: id, site_id: site.id })));
        }

        return {
          id,
          workspaceId: workspace,
          name: key.name,
          sites: found,
          write: key.write,
          manageSites: key.manageSites,
          verifiedOnly: key.verifiedOnly,
          createdBy: key.createdBy,
          createdAt: key.createdAt,
          expiresAt: key.expiresAt,
        } satisfies AgentKey;
      });
    },

    async agentKeys(workspace) {
      const rows = await run((db) =>
        db
          .select()
          .from(agent_keys)
          .where(eq(agent_keys.workspace_id, workspace))
          .orderBy(agent_keys.created_at, agent_keys.id),
      );

      return withKeySites(rows);
    },

    async revokeAgentKey(workspace, key) {
      const gone = await run((db) =>
        db
          .delete(agent_keys)
          .where(and(eq(agent_keys.id, key), eq(agent_keys.workspace_id, workspace)))
          .returning({ id: agent_keys.id }),
      );

      return gone.length > 0;
    },

    async addAgentKeySite(workspace, key, site, max) {
      return transaction(async (tx) => {
        // The key row is held, so two sites added at once count each other.
        const [held] = await tx
          .select({ id: agent_keys.id })
          .from(agent_keys)
          .where(and(eq(agent_keys.workspace_id, workspace), eq(agent_keys.id, key)))
          .for('update');
        if (held === undefined) return 'not-found';
        const [found] = await tx
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .limit(1);
        if (found === undefined) return 'not-found';
        const named = await tx
          .select({ site: agent_key_sites.site_id })
          .from(agent_key_sites)
          .where(eq(agent_key_sites.key_id, key));
        if (named.some((each) => each.site === site)) return 'present';
        if (named.length >= max) return 'full';
        await tx.insert(agent_key_sites).values({ key_id: key, site_id: site });

        return 'added';
      });
    },

    async recordAgentWrite(workspace, write) {
      await run((db) =>
        db.insert(agent_writes).values({
          id: newId('agw'),
          workspace_id: workspace,
          key_id: write.key,
          key_name: write.keyName,
          site_id: write.site,
          note_id: write.note,
          action: write.action,
          status: write.status ?? null,
          at: write.at,
        }),
      );
    },

    async agentWrites(workspace, key) {
      const rows = await run((db) =>
        db
          .select()
          .from(agent_writes)
          .where(and(eq(agent_writes.workspace_id, workspace), eq(agent_writes.key_id, key)))
          .orderBy(desc(agent_writes.at), desc(agent_writes.id))
          .limit(AGENT_WRITES_LISTED),
      );

      return rows.map((row): AgentWrite => ({
        key: row.key_id,
        keyName: row.key_name,
        site: row.site_id,
        note: row.note_id,
        action: AGENT_WRITE_ACTIONS.find((action) => action === row.action) ?? 'reply',
        ...(row.status === null ? {} : { status: row.status }),
        at: row.at,
      }));
    },

    agentKeyOf: (keyHash) => keyAndReach(eq(agent_keys.key_hash, keyHash)),

    agentKeyById: (key) => keyAndReach(eq(agent_keys.id, key)),

    async registerOAuthClient(client, staleBefore) {
      return transaction(async (tx) => {
        // A client with no connection: nobody approved it, or its connections were all revoked.
        const unapproved = notExists(
          tx.select({ id: agent_keys.id }).from(agent_keys).where(eq(agent_keys.client_id, oauth_clients.id)),
        );
        // A client that nobody approved, and that is old, goes: a registration costs a row for a day.
        await tx.delete(oauth_clients).where(and(lt(oauth_clients.created_at, staleBefore), unapproved));
        // Full, the oldest that nobody approved goes, and never a refusal: a flood from many addresses
        // pushes out other clients that wait, and never blocks the next one (raised in review of #662).
        const overflow = tx
          .select({ id: oauth_clients.id })
          .from(oauth_clients)
          .where(unapproved)
          .orderBy(desc(oauth_clients.created_at), desc(oauth_clients.id))
          .offset(MAX_OAUTH_CLIENTS - 1);
        await tx.delete(oauth_clients).where(inArray(oauth_clients.id, overflow));
        await tx.insert(oauth_clients).values({
          id: client.id,
          name: client.name,
          redirect_uris: JSON.stringify(client.redirectUris),
          secret_hash: client.secretHash ?? null,
          created_at: client.createdAt,
        });

        return client;
      });
    },

    async oauthClient(id) {
      const [row] = await run((db) => db.select().from(oauth_clients).where(eq(oauth_clients.id, id)));

      return row === undefined ? undefined : oauthClientOf(row);
    },

    async addOAuthTokens(key, tokens) {
      return transaction(async (tx) => {
        const [held] = await tx
          .select({ id: agent_keys.id })
          .from(agent_keys)
          .where(eq(agent_keys.id, key))
          .for('update');
        if (held === undefined) return false;
        await tx.insert(oauth_tokens).values(
          tokens.map((token) => ({
            token_hash: token.hash,
            kind: token.kind,
            key_id: key,
            expires_at: token.expiresAt,
          })),
        );

        return true;
      });
    },

    async oauthToken(hash) {
      const [row] = await run((db) =>
        db
          .select({ token: oauth_tokens, workspace: agent_keys.workspace_id, client: agent_keys.client_id })
          .from(oauth_tokens)
          .innerJoin(agent_keys, eq(agent_keys.id, oauth_tokens.key_id))
          .where(eq(oauth_tokens.token_hash, hash)),
      );
      if (row === undefined || row.client === null) return undefined;
      const kind = row.token.kind === 'refresh' ? 'refresh' : 'access';

      return {
        keyId: row.token.key_id,
        workspace: row.workspace,
        clientId: row.client,
        kind,
        expiresAt: row.token.expires_at,
        ...(row.token.used_at === null ? {} : { usedAt: row.token.used_at }),
      };
    },

    async spendRefreshToken(hash, now) {
      const spent = await run((db) =>
        db
          .update(oauth_tokens)
          .set({ used_at: now })
          .where(and(eq(oauth_tokens.token_hash, hash), eq(oauth_tokens.kind, 'refresh'), isNull(oauth_tokens.used_at)))
          .returning({ hash: oauth_tokens.token_hash }),
      );

      return spent.length > 0;
    },

    async dropAgentKey(key) {
      const gone = await run((db) =>
        db.delete(agent_keys).where(eq(agent_keys.id, key)).returning({ id: agent_keys.id }),
      );

      return gone.length > 0;
    },

    async markAgentKeyUsed(key, at) {
      // One statement, which writes nothing while the use kept is recent: most requests change no row.
      await run((db) =>
        db
          .update(agent_keys)
          .set({ last_used_at: at })
          .where(
            and(
              eq(agent_keys.id, key),
              or(isNull(agent_keys.last_used_at), lte(agent_keys.last_used_at, at - AGENT_KEY_USE_STEP_MS)),
            ),
          ),
      );
    },

    async addSite(
      workspace,
      {
        origin,
        visibility,
        writers,
        notifyDone,
        visitorEdit,
        visitorDelete,
        visitorOthers,
        visitorNotesPerHour,
        holdVisitorNotes,
        keepNoteVersions,
        deletedNotesKeepDays,
        visitorIdentity,
      },
    ) {
      // Adding the same address twice is the same site, with the visibility asked for last. It keeps
      // the destinations it had, so the statement that writes it reads them too. It keeps who writes
      // there too, unless the caller says (FRU-330): a console of before closes nothing. The same for
      // what a visitor may do to their own note (FRU-703).
      const rows = await run((db) => {
        const site = db.$with('site').as(
          db
            .insert(sites)
            .values({
              id: newId('site'),
              workspace_id: workspace,
              origin,
              visibility,
              writers: writers ?? defaultWriters(visibility),
              // FRU-604: off unless the caller says, for a new site and for one that exists alike.
              notify_done: notifyDone ?? false,
              visitor_edit: visitorEdit ?? DEFAULT_VISITOR_RIGHT,
              visitor_delete: visitorDelete ?? DEFAULT_VISITOR_RIGHT,
              // FRU-707: every right on the notes of others closed, unless the caller opens one.
              visitor_edit_others: visitorOthers?.edit ?? 'never',
              visitor_delete_others: visitorOthers?.delete ?? 'never',
              visitor_status_others: visitorOthers?.status ?? 'never',
              visitor_notes_per_hour: visitorNotesPerHour ?? DEFAULT_VISITOR_NOTES_PER_HOUR,
              hold_visitor_notes: holdVisitorNotes ?? false,
              // FRU-704: on unless the caller says, as the mockup draws it.
              keep_note_versions: keepNoteVersions ?? true,
              deleted_notes_keep_days: deletedNotesKeepDays ?? DEFAULT_DELETED_NOTE_KEEP,
              // FRU-706: the key of the browser unless the caller says. The key of the site is never written here.
              visitor_identity: visitorIdentity ?? 'browser',
              created_at: Date.now(),
            })
            .onConflictDoUpdate({
              target: [sites.workspace_id, sites.origin],
              set: {
                visibility: sql`excluded.visibility`,
                // FRU-703: a caller that names no `writers` (the extension) and changes who reads gets
                // who writes on a new site of that visibility, as `everyone` meant « anybody writes ».
                writers: writers ?? writersWhenTheVisibilityChanges(visibility),
                ...(notifyDone === undefined ? {} : { notify_done: notifyDone }),
                ...(visitorEdit === undefined ? {} : { visitor_edit: visitorEdit }),
                ...(visitorDelete === undefined ? {} : { visitor_delete: visitorDelete }),
                ...(visitorOthers?.edit === undefined ? {} : { visitor_edit_others: visitorOthers.edit }),
                ...(visitorOthers?.delete === undefined ? {} : { visitor_delete_others: visitorOthers.delete }),
                ...(visitorOthers?.status === undefined ? {} : { visitor_status_others: visitorOthers.status }),
                ...(visitorNotesPerHour === undefined ? {} : { visitor_notes_per_hour: visitorNotesPerHour }),
                ...(holdVisitorNotes === undefined ? {} : { hold_visitor_notes: holdVisitorNotes }),
                ...(keepNoteVersions === undefined ? {} : { keep_note_versions: keepNoteVersions }),
                ...(deletedNotesKeepDays === undefined ? {} : { deleted_notes_keep_days: deletedNotesKeepDays }),
                ...(visitorIdentity === undefined ? {} : { visitor_identity: visitorIdentity }),
              },
            })
            .returning({
              id: sites.id,
              workspace_id: sites.workspace_id,
              origin: sites.origin,
              visibility: sites.visibility,
              writers: sites.writers,
              notify_done: sites.notify_done,
              visitor_edit: sites.visitor_edit,
              visitor_delete: sites.visitor_delete,
              visitor_edit_others: sites.visitor_edit_others,
              visitor_delete_others: sites.visitor_delete_others,
              visitor_status_others: sites.visitor_status_others,
              visitor_notes_per_hour: sites.visitor_notes_per_hour,
              hold_visitor_notes: sites.hold_visitor_notes,
              keep_note_versions: sites.keep_note_versions,
              deleted_notes_keep_days: sites.deleted_notes_keep_days,
              visitor_identity: sites.visitor_identity,
              identity_key: sites.identity_key,
            }),
        );

        return db
          .with(site)
          .select({
            id: site.id,
            workspace_id: site.workspace_id,
            origin: site.origin,
            visibility: site.visibility,
            writers: site.writers,
            notify_done: site.notify_done,
            visitor_edit: site.visitor_edit,
            visitor_delete: site.visitor_delete,
            visitor_edit_others: site.visitor_edit_others,
            visitor_delete_others: site.visitor_delete_others,
            visitor_status_others: site.visitor_status_others,
            visitor_notes_per_hour: site.visitor_notes_per_hour,
            hold_visitor_notes: site.hold_visitor_notes,
            keep_note_versions: site.keep_note_versions,
            deleted_notes_keep_days: site.deleted_notes_keep_days,
            visitor_identity: site.visitor_identity,
            identity_key: site.identity_key,
            connector_id: site_destinations.connector_id,
            team_id: site_destinations.team_id,
            project_id: site_destinations.project_id,
            label: site_destinations.label,
            private: site_destinations.private,
            url: site_destinations.url,
            attention: site_destinations.attention,
            attention_at: site_destinations.attention_at,
          })
          .from(site)
          .leftJoin(site_destinations, eq(site_destinations.site_id, site.id))
          .orderBy(site_destinations.position);
      });
      const site = sitesFrom(rows)[0];
      if (site === undefined) throw new StoreError('The site could not be read back');
      // FRU-604: a site that no longer offers the e-mail keeps no address, nor account, waiting for one.
      if (!offersDoneNotice(site)) {
        await run((db) => db.delete(done_notices).where(eq(done_notices.site_id, site.id)));
      }

      return site;
    },

    async sites(workspace) {
      const rows = await run((db) =>
        db
          .select(SITE_WITH_DESTINATION)
          .from(sites)
          .leftJoin(site_destinations, eq(site_destinations.site_id, sites.id))
          .where(eq(sites.workspace_id, workspace))
          .orderBy(sites.created_at, sites.id, site_destinations.position),
      );

      return sitesFrom(rows);
    },

    async site(workspace, site) {
      const rows = await run((db) =>
        db
          .select(SITE_WITH_DESTINATION)
          .from(sites)
          .leftJoin(site_destinations, eq(site_destinations.site_id, sites.id))
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .orderBy(site_destinations.position),
      );

      return sitesFrom(rows)[0];
    },

    async sitePage(workspace, { q, offset, limit, only }) {
      const where = and(eq(sites.workspace_id, workspace), onlySites(only), hostHolds(q));
      // The page and its destinations in one statement, and the total beside it: two round trips at
      // the same time, not three one after the other.
      const [rows, counted] = await Promise.all([
        run((db) => {
          const page = db
            .$with('page')
            .as(
              db
                .select({ id: sites.id })
                .from(sites)
                .where(where)
                .orderBy(sites.created_at, sites.id)
                .offset(offset)
                .limit(limit),
            );

          return db
            .with(page)
            .select(SITE_WITH_DESTINATION)
            .from(sites)
            .innerJoin(page, eq(page.id, sites.id))
            .leftJoin(site_destinations, eq(site_destinations.site_id, sites.id))
            .orderBy(sites.created_at, sites.id, asc(site_destinations.position));
        }),
        run((db) => db.select({ total: count() }).from(sites).where(where)),
      ]);

      return { sites: sitesFrom(rows), total: counted[0]?.total ?? 0 };
    },

    async siteChoices(workspace, { q, after, limit, only }) {
      const rows = await run((db) =>
        db
          .select({
            id: sites.id,
            workspace_id: sites.workspace_id,
            origin: sites.origin,
            visibility: sites.visibility,
            writers: sites.writers,
            notify_done: sites.notify_done,
          })
          .from(sites)
          .where(
            and(
              eq(sites.workspace_id, workspace),
              onlySites(only),
              hostHolds(q),
              after === undefined ? undefined : gt(sites.origin, after),
            ),
          )
          // The key `sites_workspace_id_origin_key` (workspace_id, origin) reads them in this order.
          .orderBy(sites.origin)
          .limit(limit),
      );

      // A row is parsed as the other reads of a site parse it: a row that is no site is left out.
      return rows.flatMap((row) => {
        const site = siteOf(row, []);

        return site === undefined ? [] : [{ id: site.id, origin: site.origin, visibility: site.visibility }];
      });
    },

    async setSiteVisibility(workspace, site, visibility) {
      const rows = await run((db) =>
        db
          .update(sites)
          .set({ visibility, writers: writersWhenTheVisibilityChanges(visibility) })
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .returning({ id: sites.id }),
      );

      return rows.length === 1;
    },

    async removeSite(workspace, site) {
      const removed = await transaction(async (db) => {
        const rows = await db
          .delete(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .returning({ id: sites.id });
        await dropKeptNotes(
          db,
          workspace,
          rows.map((row) => row.id),
        );

        return rows;
      });

      return removed.length === 1;
    },

    async siteTrackerColours(workspace, site) {
      return run(async (db) => {
        const rows = await db
          .select({ on: sites.tracker_colours })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)));

        return rows[0]?.on;
      });
    },

    async setSiteTrackerColours(workspace, site, on) {
      return run(async (db) => {
        const set = await db
          .update(sites)
          .set({ tracker_colours: on })
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .returning({ id: sites.id });

        return set.length === 1;
      });
    },

    async setSiteIdentityKey(workspace, site, sealed) {
      return run(async (db) => {
        const set = await db
          .update(sites)
          .set({ identity_key: sealed })
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)))
          .returning({ id: sites.id });

        return set.length === 1;
      });
    },

    async siteStatuses(workspace, site) {
      return run(async (db) => {
        const owned = await db
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)));
        if (owned.length === 0) return undefined;
        const rows = await db
          .select()
          .from(statuses)
          .where(eq(statuses.site_id, site))
          .orderBy(asc(statuses.position), asc(statuses.source), asc(statuses.key));

        return rows.map(siteStatusOf);
      });
    },

    async siteStatusNotes(workspace, site) {
      return run(async (db) => {
        const owned = await db
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site)));
        if (owned.length === 0) return undefined;
        // NULL is the built-in status of the note's stage, whose key is the stage.
        const key = sql<string>`COALESCE(${notes.status_key}, ${notes.stage})`;
        const rows = await db.select({ key, notes: count() }).from(notes).where(eq(notes.client_id, site)).groupBy(key);

        return Object.fromEntries(rows.map((row) => [row.key, Number(row.notes)]));
      });
    },

    async putSiteStatus(workspace, site, status) {
      return transaction(async (db) => {
        if (!(await siteHeld(db, workspace, site))) return { saved: false as const, reason: 'not-found' as const };
        const there = await db
          .select({ key: statuses.key, source: statuses.source })
          .from(statuses)
          .where(eq(statuses.site_id, site));
        const known = there.some((row) => row.source === status.source && row.key === status.key);
        if (!known && there.length >= MAX_STATUSES) return { saved: false as const, reason: 'too-many' as const };

        const values = {
          name: status.name,
          stage: status.stage,
          color: status.color,
          text_color: status.textColor,
          position: status.position,
          hidden: status.hidden,
        };
        await db
          .insert(statuses)
          .values({ site_id: site, source: status.source, key: status.key, origin: status.origin, ...values })
          .onConflictDoUpdate({ target: [statuses.site_id, statuses.source, statuses.key], set: values });
        // The notes of a status the team added follow its stage: `statusOf` draws a note by its status
        // only when the two agree, and a note's stage is what every reader without the list draws.
        let pages: string[] = [];
        if (status.source === OWN_SOURCE && !isBuiltIn(status.source, status.key)) {
          const now = Date.now();
          const moved = await db
            .update(notes)
            .set({ stage: status.stage, updated_at: now })
            .where(and(eq(notes.client_id, site), eq(notes.status_key, status.key), ne(notes.stage, status.stage)))
            .returning({ id: notes.id, page: notes.page_url, payload: notes.payload });
          pages = moved.map((row) => row.page);
          await restageIndex(
            db,
            site,
            moved.map((row) => ({ id: row.id, note: widgetIdOf(row.payload) })),
            status.stage,
            now,
          );
        }

        return { saved: true as const, pages };
      });
    },

    async orderSiteStatuses(workspace, site, order) {
      try {
        return await transaction(async (db) => {
          if (!(await siteHeld(db, workspace, site))) return 'not-found' as const;
          for (const [position, { source, key }] of order.entries()) {
            const moved = await db
              .update(statuses)
              .set({ position })
              .where(and(eq(statuses.site_id, site), eq(statuses.source, source), eq(statuses.key, key)))
              .returning({ key: statuses.key });
            if (moved.length !== 1) throw new RolledBack();
          }

          return 'saved' as const;
        });
      } catch (error) {
        if (error instanceof RolledBack) return 'unknown-status';
        throw error;
      }
    },

    async removeSiteStatus(workspace, site, { source, key }, moveTo) {
      return transaction(async (db) => {
        const missing = { removed: false as const, reason: 'not-found' as const };
        if (!(await siteHeld(db, workspace, site))) return missing;
        const which = and(eq(statuses.site_id, site), eq(statuses.source, source), eq(statuses.key, key));
        const row = (await db.select({ key: statuses.key }).from(statuses).where(which))[0];
        if (row === undefined) return missing;

        let moved = 0;
        let pages: string[] = [];
        // Only a status the team added to the worker's store holds notes of its own.
        if (source === OWN_SOURCE && !isBuiltIn(source, key)) {
          let target: { key: string | null; stage: string } | undefined;
          if (moveTo !== undefined && moveTo !== key) {
            if (isBuiltIn(OWN_SOURCE, moveTo)) {
              // NULL is the built-in status of the note's stage.
              target = { key: null, stage: moveTo };
            } else {
              const other = (
                await db
                  .select({ stage: statuses.stage })
                  .from(statuses)
                  .where(and(eq(statuses.site_id, site), eq(statuses.source, OWN_SOURCE), eq(statuses.key, moveTo)))
              )[0];
              if (other !== undefined) target = { key: moveTo, stage: other.stage };
            }
          }
          if (moveTo !== undefined && target === undefined) {
            return { removed: false as const, reason: 'invalid-target' as const };
          }
          const held = and(eq(notes.client_id, site), eq(notes.status_key, key));
          if (target === undefined) {
            const [counted] = await db.select({ notes: count() }).from(notes).where(held);
            const inUse = Number(counted?.notes ?? 0);
            if (inUse > 0) return { removed: false as const, reason: 'in-use' as const, notes: inUse };
          } else {
            const now = Date.now();
            // FRU-660: the stage of each note before, for its event. The site is held for update, so
            // no status of its notes changes between this read and the write.
            const before = new Map(
              (await db.select({ id: notes.id, stage: notes.stage }).from(notes).where(held)).map((row) => [
                row.id,
                row.stage,
              ]),
            );
            const changed = await db
              .update(notes)
              .set({ status_key: target.key, stage: target.stage, updated_at: now })
              .where(held)
              .returning({ id: notes.id, page: notes.page_url, payload: notes.payload });
            moved = changed.length;
            pages = changed.map((row) => row.page);
            await restageIndex(
              db,
              site,
              changed.map((row) => ({ id: row.id, note: widgetIdOf(row.payload) })),
              target.stage,
              now,
            );
            // Each note moved out of the status removed is a status changed: one event for each.
            const to = ownStatusName(target.key, target.stage);
            await queueTaskEvents(
              db,
              site,
              changed.map((row) => ({
                row: row.id,
                note: widgetIdOf(row.payload),
                change: {
                  event: 'note.status_changed' as const,
                  status: { from: ownStatusName(key, before.get(row.id) ?? target.stage), to },
                  stage: { from: (before.get(row.id) ?? target.stage) as NoteStage, to: target.stage as NoteStage },
                },
              })),
              now,
            );
          }
        } else if (moveTo !== undefined) {
          return { removed: false as const, reason: 'invalid-target' as const };
        }
        await db.delete(statuses).where(which);

        return { removed: true as const, moved, pages };
      });
    },

    async setNoteStatus(workspace, site, noteId, key, who) {
      return transaction(async (db) => {
        const refused = <R extends string>(reason: R) => ({ set: false as const, reason });
        // The site, for update: the same lock as a status added, moved or removed (FRU-366), so the
        // status read below is the one written.
        if (!(await siteHeld(db, workspace, site))) return refused('not-found');
        const kept = await keptTaskOf(db, workspace, site, noteId, who);
        if ('refused' in kept) return refused(kept.refused);
        // FRU-771: the status the note must still be in, read with the row held until the write.
        if (who.from !== undefined && (await heldStatusOf(db, site, kept.id)) !== who.from) {
          return refused('status-moved');
        }
        const chosen = await ownStatusOf(db, site, key);
        if (typeof chosen === 'string') return refused(chosen);
        await writeStatus(db, site, kept.id, chosen, Date.now());

        return {
          set: true as const,
          stage: chosen.stage,
          was: kept.stage as NoteStage,
          identifier: kept.identifier,
          page: kept.page,
        };
      });
    },

    async setTaskFields(workspace, site, noteId, change, who) {
      return transaction(async (db) => {
        const refused = <R extends string>(reason: R) => ({ set: false as const, reason });
        if (!(await siteHeld(db, workspace, site))) return refused('not-found');
        const kept = await keptTaskOf(db, workspace, site, noteId, who);
        if ('refused' in kept) return refused(kept.refused);
        const named = await namedOf(db, workspace, change.assignee, change.labels ?? []);
        if (named !== undefined) return refused(named);
        await writeTaskFields(db, workspace, site, noteId, kept.id, change, Date.now());

        return { set: true as const, identifier: kept.identifier, page: kept.page };
      });
    },

    async siteTaskDefaults(workspace, site) {
      return transaction(async (db) => {
        const resolved = await resolveTaskDefaults(db, site, workspace);

        return resolved === undefined ? undefined : { defaults: resolved.saved, gone: resolved.gone };
      });
    },

    async setSiteTaskDefaults(workspace, site, defaults) {
      return transaction(async (db) => {
        const refused = <R extends string>(reason: R) => ({ set: false as const, reason });
        // The site, for update: the same lock as a status added, moved or removed (FRU-366), so the
        // status checked below is still there when the row is written.
        if (!(await siteHeld(db, workspace, site))) return refused('not-found');
        if (defaults.status !== undefined) {
          const chosen = await ownStatusOf(db, site, defaults.status);
          if (typeof chosen === 'string') return refused(chosen);
        }
        const named = await namedOf(db, workspace, defaults.assignee, defaults.labels ?? []);
        if (named !== undefined) return refused(named);
        await db
          .update(sites)
          .set({ task_defaults: taskDefaultsColumn(defaults) })
          .where(and(eq(sites.id, site), eq(sites.workspace_id, workspace)));

        return { set: true as const };
      });
    },

    async deleteTask(workspace, site, noteId, who) {
      return transaction(async (db) => {
        const refused = <R extends string>(reason: R) => ({ deleted: false as const, reason });
        if (!(await siteHeld(db, workspace, site))) return refused('not-found');
        const kept = await keptTaskOf(db, workspace, site, noteId, who);
        if ('refused' in kept) return refused(kept.refused);
        await dropTask(db, workspace, site, noteId, kept.id);

        return { deleted: true as const, page: kept.page };
      });
    },

    async createTask(workspace, site, input, who) {
      return transaction(async (db) => {
        const refused = <R extends string>(reason: R) => ({ created: false as const, reason });
        // The site, for update: the same lock as a status added, moved or removed (FRU-366).
        if (!(await siteHeld(db, workspace, site))) return refused('not-found');
        // A built-in status writes no key, as `setNoteStatus` writes it.
        let chosen: { key: string | null; stage: NoteStage } = { key: null, stage: DEFAULT_NOTE_STAGE };
        if (input.status !== undefined) {
          const [row] = await db
            .select({ stage: statuses.stage, hidden: statuses.hidden })
            .from(statuses)
            .where(and(eq(statuses.site_id, site), eq(statuses.source, OWN_SOURCE), eq(statuses.key, input.status)));
          if (row?.hidden === true) return refused('status-hidden');
          if (isBuiltIn(OWN_SOURCE, input.status)) chosen = { key: null, stage: input.status as NoteStage };
          else if (row !== undefined) chosen = { key: input.status, stage: row.stage as NoteStage };
          else return refused('unknown-status');
        }
        if (input.assignee !== undefined) {
          const [one] = await db
            .select({ id: member.id })
            .from(member)
            .where(and(eq(member.organizationId, workspace), eq(member.userId, input.assignee)));
          if (one === undefined) return refused('not-member');
        }
        const chosenLabels = [...new Set(input.labels ?? [])].sort();
        if (chosenLabels.length > 0) {
          const found = await db
            .select({ id: labels.id })
            .from(labels)
            .where(and(eq(labels.workspace_id, workspace), inArray(labels.id, chosenLabels)));
          if (found.length !== chosenLabels.length) return refused('unknown-label');
        }
        // The name the account has now, as the worker's word: the console session says who writes.
        const [person] = await db.select({ name: user.name }).from(user).where(eq(user.id, who.account));

        const now = Date.now();
        const task = taskOf({
          id: newId('task'),
          createdAt: new Date(now).toISOString(),
          title: input.title,
          ...(input.text === undefined ? {} : { text: input.text }),
          // FRU-672: a task of the workspace names no site.
          ...(site === NO_SITE ? {} : { client: { id: site } }),
          reporter: {
            id: who.account,
            ...(person === undefined || person.name === '' ? {} : { name: person.name }),
            verified: true,
          },
        });
        const fields = {
          assignee_account_id: input.assignee ?? null,
          priority: input.priority ?? null,
          due_on: input.dueOn ?? null,
        };
        const [row] = await db
          .insert(notes)
          .values({
            client_id: site,
            // No page: no read of a page finds it, so no pin shows it.
            page_url: NO_PAGE,
            stage: chosen.stage,
            status_key: chosen.key,
            payload: JSON.stringify(task),
            created_at: now,
            updated_at: now,
            ...fields,
          })
          .returning({ id: notes.id });
        if (row === undefined) throw new StoreError('PostgreSQL kept a task and answered no number for it');
        if (chosenLabels.length > 0) {
          await db.insert(note_labels).values(chosenLabels.map((label) => ({ note_id: row.id, label_id: label })));
        }
        const identifier = identifierFor(row.id);
        // Its row of the index, as `record` writes the row of a note a member left in Fruitback, with
        // the fields of the task that the filters read (FRU-655).
        await db.insert(note_index).values({
          site_id: site,
          note_id: task.id,
          workspace_id: workspace,
          page_url: NO_PAGE,
          excerpt: excerptOf(task.title),
          stage: chosen.stage,
          channel: null,
          author_kind: 'member',
          author_account_id: who.account,
          place: 'fruitback',
          connector_id: null,
          reference: identifier,
          reference_url: null,
          created_at: now,
          checked_at: now,
          task_assignee_id: fields.assignee_account_id,
          task_priority: fields.priority,
          task_due_on: fields.due_on,
          task_label_ids: chosenLabels.length === 0 ? null : chosenLabels,
        });

        return { created: true as const, note: task.id, identifier, stage: chosen.stage };
      });
    },

    async readTask(workspace, site, noteId, who) {
      const [task] = await readTasks(workspace, site, [noteId], who);

      return task;
    },

    readTasks,

    async changeTasks(workspace, tasks, change, who) {
      try {
        return await transaction(async (db) => {
          await holdSites(db, workspace, tasks);
          const { status, addLabels = [], removeLabels = [], ...fields } = change;
          const named = await namedOf(db, workspace, fields.assignee, [...addLabels, ...removeLabels]);
          if (named !== undefined) throw new TasksRefused(named);
          // The status of each site, read once: every site of the tasks must have it.
          const chosen = new Map<string, { key: string | null; stage: NoteStage }>();
          const now = Date.now();
          const changed = [];
          for (const task of tasks) {
            const kept = await keptTaskOf(db, workspace, task.site, task.note, who);
            if ('refused' in kept) throw new TasksRefused(kept.refused, task);
            let labels: string[] | undefined;
            if (addLabels.length > 0 || removeLabels.length > 0) {
              const held = await db
                .select({ id: note_labels.label_id })
                .from(note_labels)
                .where(eq(note_labels.note_id, kept.id));
              const next = new Set(held.map((row) => row.id));
              for (const label of removeLabels) next.delete(label);
              for (const label of addLabels) next.add(label);
              if (next.size > MAX_LABELS) throw new TasksRefused('too-many-labels', task);
              labels = [...next];
            }
            const written = { ...fields, ...(labels === undefined ? {} : { labels }) };
            if (Object.keys(written).length > 0) {
              await writeTaskFields(db, workspace, task.site, task.note, kept.id, written, now);
            }
            if (status === undefined) {
              changed.push({ ...task, identifier: kept.identifier, page: kept.page });
              continue;
            }
            let target = chosen.get(task.site);
            if (target === undefined) {
              const read = await ownStatusOf(db, task.site, status);
              if (typeof read === 'string') throw new TasksRefused(read, task);
              target = read;
              chosen.set(task.site, target);
            }
            await writeStatus(db, task.site, kept.id, target, now);
            changed.push({
              ...task,
              identifier: kept.identifier,
              page: kept.page,
              stage: target.stage,
              was: kept.stage as NoteStage,
            });
          }

          return { set: true as const, notes: changed };
        });
      } catch (error) {
        if (error instanceof TasksRefused) {
          return {
            set: false as const,
            reason: error.reason,
            ...(error.task === undefined ? {} : { task: error.task }),
          };
        }
        throw error;
      }
    },

    async deleteTasks(workspace, tasks, who) {
      try {
        return await transaction(async (db) => {
          await holdSites(db, workspace, tasks);
          const pages: string[] = [];
          for (const task of tasks) {
            const kept = await keptTaskOf(db, workspace, task.site, task.note, who);
            if ('refused' in kept) throw new TasksRefused(kept.refused, task);
            await dropTask(db, workspace, task.site, task.note, kept.id);
            pages.push(kept.page);
          }

          return { deleted: true as const, pages };
        });
      } catch (error) {
        if (error instanceof TasksRefused && error.task !== undefined) {
          return {
            deleted: false as const,
            reason: error.reason as 'not-found' | 'not-kept' | 'not-allowed',
            task: error.task,
          };
        }
        throw error;
      }
    },

    async labels(workspace) {
      return run((db) =>
        db
          .select({ id: labels.id, name: labels.name, color: labels.color })
          .from(labels)
          .where(eq(labels.workspace_id, workspace))
          .orderBy(asc(labels.name)),
      );
    },

    async addLabel(workspace, { name, color }) {
      const label: TaskLabel = { id: newId('lbl'), name, color };
      try {
        await run((db) => db.insert(labels).values({ ...label, workspace_id: workspace, created_at: Date.now() }));
      } catch (error) {
        if (isUniqueViolation(error)) return { added: false as const, reason: 'taken' as const };
        throw error;
      }

      return { added: true as const, label };
    },

    async changeLabel(workspace, id, change) {
      try {
        const [label] = await run((db) =>
          db
            .update(labels)
            .set(change)
            .where(and(eq(labels.workspace_id, workspace), eq(labels.id, id)))
            .returning({ id: labels.id, name: labels.name, color: labels.color }),
        );

        return label === undefined
          ? { changed: false as const, reason: 'not-found' as const }
          : { changed: true as const, label };
      } catch (error) {
        if (isUniqueViolation(error)) return { changed: false as const, reason: 'taken' as const };
        throw error;
      }
    },

    async removeLabel(workspace, id) {
      return transaction(async (db) => {
        const removed = await db
          .delete(labels)
          .where(and(eq(labels.workspace_id, workspace), eq(labels.id, id)))
          .returning({ id: labels.id });
        // FRU-655: the index forgets it too, or a filter on it would still find the tasks it left.
        if (removed.length > 0) {
          await db
            .update(note_index)
            .set({ task_label_ids: sql`array_remove(${note_index.task_label_ids}, ${id})` })
            .where(and(eq(note_index.workspace_id, workspace), sql`${id} = ANY(${note_index.task_label_ids})`));
        }

        return removed.length > 0;
      });
    },

    async savedViews(workspace, person) {
      const rows = await run((db) =>
        db
          .select(SAVED_VIEW)
          .from(saved_views)
          .innerJoin(member, eq(member.id, saved_views.member_id))
          .where(and(eq(member.organizationId, workspace), eq(member.userId, person)))
          .orderBy(asc(saved_views.created_at), asc(saved_views.id)),
      );

      return rows.flatMap((row) => savedViewOf(row) ?? []);
    },

    async addSavedView(workspace, person, { name, filters }, now) {
      return transaction(async (db) => {
        // The row of the membership is locked: two views saved at once count each other.
        const [membership] = await db
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.organizationId, workspace), eq(member.userId, person)))
          .for('update');
        if (membership === undefined) return { added: false as const, reason: 'not-member' as const };
        const [kept] = await db
          .select({ views: count() })
          .from(saved_views)
          .where(eq(saved_views.member_id, membership.id));
        if ((kept?.views ?? 0) >= MAX_SAVED_VIEWS) return { added: false as const, reason: 'too-many' as const };
        const view: SavedView = { id: newId('view'), name, filters, createdAt: now };
        await db.insert(saved_views).values({
          id: view.id,
          member_id: membership.id,
          name,
          filters: JSON.stringify(filters),
          created_at: now,
        });

        return { added: true as const, view };
      });
    },

    async renameSavedView(workspace, person, id, name) {
      const [row] = await run((db) =>
        db
          .update(saved_views)
          .set({ name })
          .where(and(eq(saved_views.id, id), inArray(saved_views.member_id, membershipOf(db, workspace, person))))
          .returning(SAVED_VIEW),
      );

      return savedViewOf(row);
    },

    async removeSavedView(workspace, person, id) {
      const removed = await run((db) =>
        db
          .delete(saved_views)
          .where(and(eq(saved_views.id, id), inArray(saved_views.member_id, membershipOf(db, workspace, person))))
          .returning({ id: saved_views.id }),
      );

      return removed.length > 0;
    },

    async noteRepositoryPrivacy(connector, repository, isPrivate) {
      await run((db) =>
        db
          .update(site_destinations)
          .set({ private: isPrivate })
          .where(
            and(
              eq(site_destinations.connector_id, connector),
              eq(site_destinations.team_id, repository),
              or(isNull(site_destinations.private), ne(site_destinations.private, isPrivate)),
            ),
          ),
      );
    },

    async addConnector(workspace, { kind, label, sealed, linearOrganization }) {
      const id = newId('con');
      const now = Date.now();
      await run((db) =>
        db.insert(connectors).values({
          id,
          workspace_id: workspace,
          kind,
          label,
          sealed,
          created_at: now,
          linear_organization: kind === 'linear' ? (linearOrganization ?? null) : null,
        }),
      );

      return {
        id,
        workspaceId: workspace,
        kind,
        label,
        createdAt: new Date(now).toISOString(),
        settings: DEFAULT_CONNECTOR_SETTINGS,
      };
    },

    async connectors(workspace) {
      const rows = await run((db) =>
        db
          .select({
            id: connectors.id,
            workspace_id: connectors.workspace_id,
            kind: connectors.kind,
            label: connectors.label,
            name: connectors.name,
            created_at: connectors.created_at,
            attention: connectors.attention,
            attention_at: connectors.attention_at,
            settings: connectors.settings,
            delivered_at: connectors.delivered_at,
          })
          .from(connectors)
          .where(eq(connectors.workspace_id, workspace))
          .orderBy(connectors.created_at, connectors.id),
      );

      return rows.flatMap((row) => connectorOf(row) ?? []);
    },

    async attachInstallation(workspace, { label, sealed, installation }) {
      given(installation, 'attachInstallation: installation');
      const id = newId('con');
      const now = Date.now();

      return transaction(async (db) => {
        // WARNING: the unique constraint decides, not a read before the write. Two callbacks at the same
        // moment for two workspaces make one connector.
        const insert = () =>
          db
            .insert(connectors)
            .values({ id, workspace_id: workspace, kind: 'github', label, sealed, created_at: now, installation })
            .onConflictDoNothing({ target: connectors.installation })
            .returning({ id: connectors.id });
        let made = await insert();
        if (made.length === 0) {
          // The connector that held the installation can be removed between the insert and this read.
          // Then the installation is free, and it is not « elsewhere »: insert again, once.
          const holders = await db
            .select({ id: connectors.id })
            .from(connectors)
            .where(eq(connectors.installation, installation));
          if (holders.length === 0) made = await insert();
        }
        if (made.length === 1) {
          const connector: Connector = {
            id,
            workspaceId: workspace,
            kind: 'github',
            label,
            createdAt: new Date(now).toISOString(),
            settings: DEFAULT_CONNECTOR_SETTINGS,
          };

          return { connector, created: true };
        }
        const [held] = await db
          .update(connectors)
          .set({ label, sealed })
          .where(
            and(
              eq(connectors.installation, installation),
              eq(connectors.workspace_id, workspace),
              eq(connectors.kind, 'github'),
            ),
          )
          .returning({
            id: connectors.id,
            workspace_id: connectors.workspace_id,
            kind: connectors.kind,
            label: connectors.label,
            name: connectors.name,
            created_at: connectors.created_at,
            attention: connectors.attention,
            attention_at: connectors.attention_at,
            settings: connectors.settings,
          });
        const connector = connectorOf(held);

        return connector === undefined ? undefined : { connector, created: false };
      });
    },

    async removeConnector(workspace, connector) {
      const removed = await run((db) =>
        db
          .delete(connectors)
          .where(and(eq(connectors.workspace_id, workspace), eq(connectors.id, connector)))
          .returning({ id: connectors.id }),
      );

      return removed.length === 1;
    },

    async resealConnector(connector, sealed) {
      given(connector, 'resealConnector: connector');
      given(sealed, 'resealConnector: sealed');
      await run((db) => db.update(connectors).set({ sealed }).where(eq(connectors.id, connector)));
    },

    async shareLinearPair(organization, sealed, adopt) {
      given(organization, 'shareLinearPair: organization');
      given(sealed, 'shareLinearPair: sealed');
      const ended = sql`${connectors.attention} IN ('key-refused', 'connection-ended')`;
      const changed = await run((db) =>
        db
          .update(connectors)
          .set({
            sealed,
            linear_organization: organization,
            attention: sql`CASE WHEN ${ended} THEN NULL ELSE ${connectors.attention} END`,
            attention_at: sql`CASE WHEN ${ended} THEN NULL ELSE ${connectors.attention_at} END`,
          })
          .where(
            and(
              eq(connectors.kind, 'linear'),
              adopt === undefined
                ? eq(connectors.linear_organization, organization)
                : or(eq(connectors.linear_organization, organization), eq(connectors.id, adopt)),
            ),
          )
          .returning({ id: connectors.id }),
      );

      return changed.map((row) => row.id);
    },

    async linearConnectorsWithoutOrganization() {
      return run((db) =>
        db
          .select({ id: connectors.id, sealed: connectors.sealed })
          .from(connectors)
          .where(and(eq(connectors.kind, 'linear'), isNull(connectors.linear_organization))),
      );
    },

    async setLinearOrganization(connector, organization, sealed) {
      given(connector, 'setLinearOrganization: connector');
      given(organization, 'setLinearOrganization: organization');
      given(sealed, 'setLinearOrganization: sealed');
      await run((db) =>
        db
          .update(connectors)
          .set({ linear_organization: organization, sealed })
          .where(and(eq(connectors.id, connector), eq(connectors.kind, 'linear'))),
      );
    },

    async holdsLinearOrganization(organization) {
      given(organization, 'holdsLinearOrganization: organization');
      const held = await run((db) =>
        db
          .select({ id: connectors.id })
          .from(connectors)
          .where(eq(connectors.linear_organization, organization))
          .limit(1),
      );

      return held.length > 0;
    },

    async noteConnector(connector, trouble, now) {
      given(connector, 'noteConnector: connector');
      given(now, 'noteConnector: now');
      // `IS DISTINCT FROM` and not `<>`: NULL compares with nothing. A row that already says this is
      // not written again, so the first moment of a refusal stays, and a call that worked writes nothing.
      await run((db) =>
        db
          .update(connectors)
          .set({ attention: trouble ?? null, attention_at: trouble === undefined ? null : now })
          .where(and(eq(connectors.id, connector), sql`${connectors.attention} IS DISTINCT FROM ${trouble ?? null}`)),
      );
    },

    async noteDelivered(connector, at) {
      given(connector, 'noteDelivered: connector');
      given(at, 'noteDelivered: at');
      // A moment before the one kept writes nothing: two notes that end out of order keep the later.
      await run((db) =>
        db
          .update(connectors)
          .set({ delivered_at: at })
          .where(
            and(eq(connectors.id, connector), or(isNull(connectors.delivered_at), lt(connectors.delivered_at, at))),
          ),
      );
    },

    async noteDestination(site, place, trouble, now) {
      given(site, 'noteDestination: site');
      given(place.connector, 'noteDestination: connector');
      given(now, 'noteDestination: now');
      // As `noteConnector`: a row that already says this is not written again. A note that arrives
      // writes nothing on a place with no trouble, so the cost is one statement with no row.
      await run((db) =>
        db
          .update(site_destinations)
          .set({ attention: trouble ?? null, attention_at: trouble === undefined ? null : now })
          .where(
            and(
              eq(site_destinations.site_id, site),
              eq(site_destinations.connector_id, place.connector),
              place.teamId === undefined
                ? isNull(site_destinations.team_id)
                : eq(site_destinations.team_id, place.teamId),
              place.projectId === undefined
                ? isNull(site_destinations.project_id)
                : eq(site_destinations.project_id, place.projectId),
              sql`${site_destinations.attention} IS DISTINCT FROM ${trouble ?? null}`,
            ),
          ),
      );
    },

    async setConnectorSettings(workspace, connector, patch) {
      // FRU-743: read, merge and write under the lock of the row. Two saves of two places wait for each
      // other, and neither takes away what the other one wrote.
      return transaction(async (tx) => {
        const row = (
          await tx
            .select({ settings: connectors.settings })
            .from(connectors)
            .where(and(eq(connectors.workspace_id, workspace), eq(connectors.id, connector)))
            .for('update')
        )[0];
        if (row === undefined) return 'not-found' as const;
        const next = applySettingsPatch(storedSettingsOf(row.settings), patch);
        if (next === 'too-many-places') return next;
        const written = JSON.stringify(next);
        await tx.update(connectors).set({ settings: written }).where(eq(connectors.id, connector));

        return connectorSettingsOf(written);
      });
    },

    async noteSettingRefused(connector, place, setting, cause, now) {
      try {
        await transaction(async (tx) => {
          const row = (
            await tx
              .select({ settings: connectors.settings })
              .from(connectors)
              .where(eq(connectors.id, connector))
              .for('update')
          )[0];
          if (row === undefined) return;
          const next = noteRefusal(storedSettingsOf(row.settings), place, setting, cause, now);
          await tx
            .update(connectors)
            .set({ settings: JSON.stringify(next) })
            .where(eq(connectors.id, connector));
        });
      } catch (error) {
        console.error('[fruitback] the refusal of a setting was not kept', error);
      }
    },

    async renameConnector(workspace, connector, name) {
      const changed = await run((db) =>
        db
          .update(connectors)
          .set({ name: name ?? null })
          .where(and(eq(connectors.workspace_id, workspace), eq(connectors.id, connector)))
          .returning({ id: connectors.id }),
      );

      return changed.length === 1;
    },

    async sealedKey(connector) {
      const row = (
        await run((db) =>
          db
            .select({
              id: connectors.id,
              workspace_id: connectors.workspace_id,
              kind: connectors.kind,
              label: connectors.label,
              sealed: connectors.sealed,
              created_at: connectors.created_at,
              settings: connectors.settings,
            })
            .from(connectors)
            .where(eq(connectors.id, connector)),
        )
      )[0];
      const known = connectorOf(row);
      if (known === undefined || row === undefined) return undefined;

      return { kind: known.kind, sealed: row.sealed, workspaceId: known.workspaceId, settings: known.settings };
    },

    async setDestination(workspace, site, destination) {
      return store.setDestinations(workspace, site, destination === undefined ? [] : [destination]);
    },

    async setDestinations(workspace, site, destinations) {
      return transaction(async (tx) => {
        // The lock puts two lists for one site one after the other. Without it the second removal
        // does not see the rows the first transaction wrote, and both write position 0.
        const owned = await tx
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.id, site), eq(sites.workspace_id, workspace)))
          .for('update');
        if (owned.length !== 1) return false;

        // A site must not write through the key of another team: each connector is of this workspace.
        // `key share` keeps the connector until the end: a removal waits, then takes these rows.
        for (const connector of new Set(destinations.map((destination) => destination.connector))) {
          const ours = await tx
            .select({ id: connectors.id })
            .from(connectors)
            .where(and(eq(connectors.id, connector), eq(connectors.workspace_id, workspace)))
            .for('key share');
          if (ours.length !== 1) return false;
        }

        // One transaction: a reader never sees half of a list.
        await tx.delete(site_destinations).where(eq(site_destinations.site_id, site));
        for (const [position, destination] of destinations.entries()) {
          await tx.insert(site_destinations).values({
            site_id: site,
            position,
            connector_id: destination.connector,
            team_id: destination.teamId ?? null,
            project_id: destination.projectId ?? null,
            label: destination.label ?? null,
            private: destination.private ?? null,
            url: destination.url ?? null,
          });
        }

        return true;
      });
    },

    async enqueueDelivery(connector, body, now, event = 'note.created') {
      const id = newId('dlv');
      await run((db) =>
        db.insert(deliveries).values({ id, connector_id: connector, body, created_at: now, next_at: now, event }),
      );

      return id;
    },

    async agentTrigger(workspace, site) {
      const [row] = await run((db) =>
        db
          .select()
          .from(site_agent_triggers)
          .where(and(eq(site_agent_triggers.workspace_id, workspace), eq(site_agent_triggers.site_id, site))),
      );
      if (row === undefined) return undefined;

      return { ...agentTriggerOf(row), waiting: await agentCallsWaiting(workspace, site) };
    },

    async setAgentTrigger(workspace, site, trigger, now) {
      const outcome = await transaction(async (tx) => {
        const [ownSite] = await tx
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.id, site), eq(sites.workspace_id, workspace)));
        if (ownSite === undefined) return 'unknown-site' as const;
        const [receiver] = await tx
          .select({ id: connectors.id })
          .from(connectors)
          .where(
            and(
              eq(connectors.id, trigger.connector),
              eq(connectors.workspace_id, workspace),
              inArray(connectors.kind, [...AGENT_RECEIVER_KINDS]),
            ),
          );
        if (receiver === undefined) return 'unknown-connector' as const;
        const values = {
          connector_id: trigger.connector,
          moment: trigger.moment,
          enabled: trigger.enabled,
          updated_at: now,
        };
        await tx
          .insert(site_agent_triggers)
          .values({ site_id: site, workspace_id: workspace, ...values })
          .onConflictDoUpdate({ target: site_agent_triggers.site_id, set: values });

        return 'written' as const;
      });
      if (outcome !== 'written') return outcome;

      return { ...trigger, waiting: await agentCallsWaiting(workspace, site) };
    },

    async dueDeliveries(now, limit) {
      given(now, 'dueDeliveries: now');
      rowLimit(limit, 'dueDeliveries');
      const rows = await run((db) =>
        db
          .select({
            id: deliveries.id,
            connector_id: deliveries.connector_id,
            body: deliveries.body,
            attempts: deliveries.attempts,
          })
          .from(deliveries)
          .where(
            and(
              isNotNull(deliveries.next_at),
              lte(deliveries.next_at, now),
              // A delivery of a suspended workspace waits, and its count stays (FRU-282).
              notExists(
                db
                  .select({ id: connectors.id })
                  .from(connectors)
                  .innerJoin(workspace_suspensions, eq(workspace_suspensions.workspace_id, connectors.workspace_id))
                  .where(eq(connectors.id, deliveries.connector_id)),
              ),
            ),
          )
          .orderBy(deliveries.next_at, deliveries.created_at)
          .limit(limit),
      );

      return rows.flatMap((row) => dueDeliveryOf(row) ?? []);
    },

    async settleDelivery(id, outcome) {
      given(id, 'settleDelivery: id');
      if (outcome.delivered) {
        given(outcome.at, 'settleDelivery: outcome.at');
        // One statement: the delivery goes, and its connector keeps the moment as its last delivery
        // (FRU-714). A delivery already gone moves nothing, and an earlier moment does not replace a later one.
        await run((db) => {
          const gone = db
            .$with('gone')
            .as(db.delete(deliveries).where(eq(deliveries.id, id)).returning({ connector: deliveries.connector_id }));

          return db
            .with(gone)
            .update(connectors)
            .set({ delivered_at: outcome.at })
            .where(
              and(
                inArray(connectors.id, db.select({ connector: gone.connector }).from(gone)),
                or(isNull(connectors.delivered_at), lt(connectors.delivered_at, outcome.at)),
              ),
            );
        });

        return;
      }
      given(outcome.attempts, 'settleDelivery: outcome.attempts');
      given(outcome.at, 'settleDelivery: outcome.at');
      // The count in the condition: of two attempts that started from the same count, one writes.
      await run((db) =>
        db
          .update(deliveries)
          .set({
            attempts: sql`${deliveries.attempts} + 1`,
            next_at: outcome.nextAt ?? null,
            last_at: outcome.at,
            last_status: outcome.status ?? null,
            last_error: outcome.error ?? null,
          })
          .where(and(eq(deliveries.id, id), eq(deliveries.attempts, outcome.attempts))),
      );
    },

    async deliveries(workspace, connector) {
      const rows = await run((db) =>
        db
          .select({
            id: deliveries.id,
            event: deliveries.event,
            created_at: deliveries.created_at,
            attempts: deliveries.attempts,
            next_at: deliveries.next_at,
            last_status: deliveries.last_status,
            last_error: deliveries.last_error,
          })
          .from(deliveries)
          .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
          .where(and(eq(connectors.workspace_id, workspace), eq(connectors.id, connector)))
          .orderBy(desc(deliveries.created_at), deliveries.id)
          .limit(100),
      );

      return rows.flatMap((row) => pendingDeliveryOf(row) ?? []);
    },

    async frameCounts(workspace, only) {
      // The deliveries in a subquery of the count of the sites: one round trip. A delivery that
      // arrived is removed, so each row counts.
      const [row] = await run((db) => {
        const waiting = db
          .select({ waiting: count() })
          .from(deliveries)
          .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
          .where(eq(connectors.workspace_id, workspace));

        return db
          .select({ sites: count(), waiting: sql<number>`(${waiting})`.mapWith(Number) })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), onlySites(only)));
      });

      return { sites: row?.sites ?? 0, waiting: row?.waiting ?? 0 };
    },

    async markSiteSeen(site, channel, now) {
      const column = channel === 'extension' ? sites.extension_seen_at : sites.script_seen_at;
      // The hour in the condition: two readers in the same moment write once, and a date an hour old
      // or less is not written again.
      const set = channel === 'extension' ? { extension_seen_at: now } : { script_seen_at: now };
      // FRU-755: the first date of the way, by a statement of its own. A row is answered to one of two
      // readers in the same moment: the second reads the date of the first once the row is free.
      const first = await run((db) =>
        db
          .update(sites)
          .set(set)
          .where(and(eq(sites.id, site), isNull(column)))
          .returning({ id: sites.id }),
      );
      if (first.length > 0) return true;
      await run((db) =>
        db
          .update(sites)
          .set(set)
          .where(and(eq(sites.id, site), lt(column, now - SEEN_EVERY_MS))),
      );

      return false;
    },

    async markFirstNote(site, now) {
      // As the first date of `markSiteSeen`: one reader of two in the same moment gets the row.
      const first = await run((db) =>
        db
          .update(sites)
          .set({ first_note_at: now })
          .where(and(eq(sites.id, site), isNull(sites.first_note_at)))
          .returning({ id: sites.id }),
      );

      return first.length > 0;
    },

    async siteSeen(workspace, site) {
      const [row] = await run((db) =>
        db
          .select({ script: sites.script_seen_at, extension: sites.extension_seen_at })
          .from(sites)
          .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site))),
      );

      return {
        ...(row?.script === null || row?.script === undefined ? {} : { script: Number(row.script) }),
        ...(row?.extension === null || row?.extension === undefined ? {} : { extension: Number(row.extension) }),
      };
    },

    async waitingDeliveries(workspace) {
      // By `connectors_by_workspace`, then `deliveries_by_connector`: the rows of this workspace only.
      const rows = await run((db) =>
        db
          .select({ connector: deliveries.connector_id, waiting: count() })
          .from(deliveries)
          .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
          .where(eq(connectors.workspace_id, workspace))
          .groupBy(deliveries.connector_id),
      );

      return new Map(rows.map((row) => [row.connector, Number(row.waiting)] as const));
    },

    async retryDelivery(workspace, connector, delivery, now) {
      given(workspace, 'retryDelivery: workspace');
      given(connector, 'retryDelivery: connector');
      given(delivery, 'retryDelivery: delivery');
      given(now, 'retryDelivery: now');
      // One statement: the delivery must be of a connector of this workspace. The count starts again:
      // somebody asked, so the delivery gets the whole series of attempts.
      const set = await run((db) =>
        db
          .update(deliveries)
          .set({ next_at: now, attempts: 0 })
          .where(
            and(
              eq(deliveries.id, delivery),
              eq(deliveries.connector_id, connector),
              exists(
                db
                  .select({ id: connectors.id })
                  .from(connectors)
                  .where(and(eq(connectors.id, connector), eq(connectors.workspace_id, workspace))),
              ),
            ),
          )
          .returning({ id: deliveries.id }),
      );

      return set.length === 1;
    },

    async retryDeliveries(workspace, ids, now) {
      given(workspace, 'retryDeliveries: workspace');
      given(now, 'retryDeliveries: now');
      if (ids.length === 0) return 0;
      // One statement, as `retryDelivery`: only the deliveries of a connector of this workspace.
      const set = await run((db) =>
        db
          .update(deliveries)
          .set({ next_at: now, attempts: 0 })
          .where(
            and(
              inArray(deliveries.id, [...ids]),
              inArray(
                deliveries.connector_id,
                db.select({ id: connectors.id }).from(connectors).where(eq(connectors.workspace_id, workspace)),
              ),
            ),
          )
          .returning({ id: deliveries.id }),
      );

      return set.length;
    },

    async dropAbandonedDeliveries(before) {
      given(before, 'dropAbandonedDeliveries: before');
      const dropped = await run((db) =>
        db
          .delete(deliveries)
          .where(
            and(isNull(deliveries.next_at), sql`COALESCE(${deliveries.last_at}, ${deliveries.created_at}) < ${before}`),
          )
          .returning({ id: deliveries.id }),
      );

      return dropped.length;
    },

    async keepAgentSession(connector, session) {
      given(session.at, 'keepAgentSession: at');
      await run((db) =>
        db
          .insert(agent_sessions)
          .values({
            id: session.id,
            connector_id: connector,
            site_id: session.site ?? null,
            identifiers: JSON.stringify(session.identifiers),
            session_url: session.url,
            started_at: session.at,
          })
          .onConflictDoNothing({ target: agent_sessions.id }),
      );
    },

    async agentSessions(workspace, connector) {
      return sessionsWhere(and(eq(connectors.workspace_id, workspace), eq(connectors.id, connector)), 50);
    },

    async agentSessionsOfSite(workspace, site, identifiers) {
      if (identifiers.length === 0) return [];
      // `identifiers` is a JSON array in a text column: the sessions that name one of these notes. A
      // text that is no JSON names none, and the cast of the others still runs (review of #887).
      const names = sql`(CASE WHEN pg_input_is_valid(${agent_sessions.identifiers}, 'jsonb') THEN ${agent_sessions.identifiers}::jsonb ?| ${sql.param([...new Set(identifiers)])}::text[] ELSE false END)`;

      return sessionsWhere(and(eq(connectors.workspace_id, workspace), eq(agent_sessions.site_id, site), names), 500);
    },

    async dropAgentSessions(before) {
      given(before, 'dropAgentSessions: before');
      const dropped = await run((db) =>
        db.delete(agent_sessions).where(lt(agent_sessions.started_at, before)).returning({ id: agent_sessions.id }),
      );

      return dropped.length;
    },

    async createRunKey(key) {
      given(key.createdAt, 'createRunKey: createdAt');
      given(key.expiresAt, 'createRunKey: expiresAt');
      await run((db) =>
        db.insert(agent_run_keys).values({
          id: key.id,
          key_hash: key.keyHash,
          workspace_id: key.workspaceId,
          connector_id: key.connectorId,
          delivery_id: key.delivery,
          site_id: key.site,
          notes: JSON.stringify(key.notes),
          can_reply: key.reply,
          created_by: key.createdBy,
          created_at: key.createdAt,
          expires_at: key.expiresAt,
        }),
      );
    },

    async runKeyOf(keyHash) {
      // As `keyAndReach`: the key and its member in one statement, and a key with no member is no key.
      const rows = await run((db) =>
        db
          .select({ key: agent_run_keys, role: member.role, shared: site_shares.site_id })
          .from(agent_run_keys)
          .innerJoin(
            member,
            and(eq(member.organizationId, agent_run_keys.workspace_id), eq(member.userId, agent_run_keys.created_by)),
          )
          .innerJoin(user, eq(user.id, member.userId))
          .leftJoin(
            site_shares,
            and(eq(site_shares.workspace_id, member.organizationId), eq(site_shares.account_id, member.userId)),
          )
          .where(and(eq(agent_run_keys.key_hash, keyHash), NOT_SUSPENDED)),
      );
      const first = rows[0];
      const role = roleOf(first?.role);
      if (first === undefined || role === undefined) return undefined;
      const notes = readJson(first.key.notes);
      if (!Array.isArray(notes) || !notes.every((note) => typeof note === 'string')) return undefined;
      const shared = rows.flatMap((row) => (row.shared === null ? [] : [row.shared]));

      return {
        key: {
          id: first.key.id,
          workspaceId: first.key.workspace_id,
          connectorId: first.key.connector_id,
          delivery: first.key.delivery_id,
          site: first.key.site_id,
          notes: notes as string[],
          reply: first.key.can_reply,
          createdBy: first.key.created_by,
          createdAt: first.key.created_at,
          expiresAt: first.key.expires_at,
        },
        reach: role === 'guest' ? { role, sites: shared } : { role, sites: 'every' },
      };
    },

    async dropRunKey(id) {
      const dropped = await run((db) =>
        db.delete(agent_run_keys).where(eq(agent_run_keys.id, id)).returning({ id: agent_run_keys.id }),
      );

      return dropped.length > 0;
    },

    async dropRunKeysOf(delivery, keep) {
      const dropped = await run((db) =>
        db
          .delete(agent_run_keys)
          .where(
            and(eq(agent_run_keys.delivery_id, delivery), keep === undefined ? undefined : ne(agent_run_keys.id, keep)),
          )
          .returning({ id: agent_run_keys.id }),
      );

      return dropped.length;
    },

    async dropRunKeys(before) {
      given(before, 'dropRunKeys: before');
      const dropped = await run((db) =>
        db
          .delete(agent_run_keys)
          .where(
            or(
              lt(agent_run_keys.expires_at, before),
              // A call given up started no agent: a drop that failed at its attempt is done here.
              inArray(
                agent_run_keys.delivery_id,
                db.select({ id: deliveries.id }).from(deliveries).where(isNull(deliveries.next_at)),
              ),
            ),
          )
          .returning({ id: agent_run_keys.id }),
      );

      return dropped.length;
    },

    async deleteWorkspace(workspace) {
      await transaction((db) => dropWorkspace(db, workspace));
    },

    async addDomain(workspace, domain, now) {
      given(now, 'addDomain: now');
      const rows = await run(async (db) => {
        await db
          .insert(domains)
          .values({ id: newId('dom'), workspace_id: workspace, domain, created_at: now })
          .onConflictDoNothing({ target: [domains.workspace_id, domains.domain] });

        return db
          .select(DOMAIN)
          .from(domains)
          .where(and(eq(domains.workspace_id, workspace), eq(domains.domain, domain)));
      });
      const added = domainOf(rows[0]);
      if (added === undefined) throw new StoreError('The domain could not be read back');

      return added;
    },

    async domains(workspace) {
      const rows = await run((db) =>
        db
          .select(DOMAIN)
          .from(domains)
          .where(eq(domains.workspace_id, workspace))
          .orderBy(domains.created_at, domains.id),
      );

      return rows.flatMap((row) => domainOf(row) ?? []);
    },

    async removeDomain(workspace, domain) {
      const removed = await run((db) =>
        db
          .delete(domains)
          .where(and(eq(domains.workspace_id, workspace), eq(domains.id, domain)))
          .returning({ id: domains.id }),
      );

      return removed.length === 1;
    },

    async noteDomainCheck(domain, answer, now) {
      given(domain, 'noteDomainCheck: domain');
      given(now, 'noteDomainCheck: now');
      const changes = {
        found: { verified_at: now, lost_at: null, checked_at: now },
        missing: {
          // The first moment of a loss stays. A domain never proven has nothing to lose.
          lost_at: sql`CASE WHEN ${domains.verified_at} IS NOT NULL AND ${domains.lost_at} IS NULL THEN ${now}::bigint ELSE ${domains.lost_at} END`,
          checked_at: now,
        },
        unknown: { checked_at: now },
      };
      await run((db) => db.update(domains).set(changes[answer]).where(eq(domains.id, domain)));
    },

    async domainsToCheck(before, limit) {
      given(before, 'domainsToCheck: before');
      rowLimit(limit, 'domainsToCheck');
      const rows = await run((db) =>
        db
          .select(DOMAIN)
          .from(domains)
          .where(and(isNotNull(domains.verified_at), or(isNull(domains.checked_at), lt(domains.checked_at, before))))
          // A proven domain was asked, so `checked_at` holds a number: no NULL to place.
          .orderBy(domains.checked_at, domains.id)
          .limit(limit),
      );

      return rows.flatMap((row) => domainOf(row) ?? []);
    },

    async setPreviews(workspace, domain, site) {
      // One statement: the site is checked in the statement that writes it, so no site of another
      // workspace is ever named, even by two calls at the same moment.
      const changed = await run((db) =>
        db
          .update(domains)
          .set({ previews_site_id: site ?? null })
          .where(
            and(
              eq(domains.workspace_id, workspace),
              eq(domains.id, domain),
              site === undefined
                ? undefined
                : exists(
                    db
                      .select({ id: sites.id })
                      .from(sites)
                      .where(and(eq(sites.workspace_id, workspace), eq(sites.id, site))),
                  ),
            ),
          )
          .returning({ id: domains.id }),
      );

      return changed.length === 1;
    },

    async clientMap() {
      // The order of the sites is nothing to a map, and a sort of their ids is what costs: only the
      // places of one site have an order.
      const rows = await run((db) =>
        db
          .select(SITE_WITH_DESTINATION)
          .from(sites)
          .leftJoin(site_destinations, eq(site_destinations.site_id, sites.id))
          .where(notSuspended(db))
          .orderBy(site_destinations.position),
      );
      const map: ClientMap = {};
      for (const site of sitesFrom(rows)) map[site.id] = clientOf(site);

      return map;
    },

    async client(site) {
      // Each request of the widget reads this (FRU-495): one site and its places, by its key.
      const rows = await run((db) =>
        db
          .select(SITE_WITH_DESTINATION)
          .from(sites)
          .leftJoin(site_destinations, eq(site_destinations.site_id, sites.id))
          .where(and(eq(sites.id, site), notSuspended(db)))
          .orderBy(site_destinations.position),
      );
      const [found] = sitesFrom(rows);

      return found === undefined ? undefined : clientOf(found);
    },

    async servesOrigin(origin) {
      // Each request of a site that is not on `ALLOWED_ORIGINS` reads this (FRU-495), through the
      // index `sites_by_origin`.
      const rows = await run((db) =>
        db
          .select({ id: sites.id })
          .from(sites)
          .where(and(eq(sites.origin, origin), notSuspended(db)))
          .limit(1),
      );

      return rows.length === 1;
    },
  };

  return store;
}

/**
 * Whether a short name is held (FRU-715): the one of a workspace, or one that a workspace left before
 * `now` and whose time is not over. `slugTaken` of the store, and the administrator who makes a
 * workspace in a transaction of theirs, ask it.
 */
export async function slugTakenIn(db: Db, slug: string, now: number): Promise<boolean> {
  const held = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug)).limit(1);
  if (held.length > 0) return true;
  const left = await db
    .select({ id: workspace_former_slugs.workspace_id })
    .from(workspace_former_slugs)
    .where(and(eq(workspace_former_slugs.slug, slug), gt(workspace_former_slugs.until, now)))
    .limit(1);

  return left.length > 0;
}

/**
 * The rows of a new workspace and of its owner (FRU-507): written by a person who makes one, and by
 * an administrator who makes one for somebody. `organization.slug` is its short name (FRU-715), which
 * `freeSlugFor` chose. Run it in the transaction of the caller.
 */
export async function insertWorkspaceWithOwner(
  db: Db,
  workspace: { id: string; name: string; slug: string },
  owner: string,
  now: Date,
): Promise<void> {
  await db
    .insert(organization)
    .values({ id: workspace.id, name: workspace.name, slug: workspace.slug, createdAt: now });
  await db
    .insert(member)
    .values({ id: newId('mem'), organizationId: workspace.id, userId: owner, role: 'owner', createdAt: now });
}
