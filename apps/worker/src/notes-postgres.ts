import { type SQL, and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  DEFAULT_NOTE_STAGE,
  type Note,
  type NoteComment,
  type NoteIssue,
  type NoteStage,
  noteSchema,
} from '@fruitback/shared';
import type { Database, Db } from './postgres.ts';
import { migrated } from './postgres-migrate.ts';
import { labels, note_comments, note_labels, notes, sites, statuses } from './postgres-schema.ts';
import { member } from './auth-schema.ts';
import { OWN_SOURCE, isBuiltIn } from './site-statuses.ts';
import { type TaskDefaultGone, type TaskDefaults, type TaskPriority, readTaskDefaults } from './task-fields.ts';
import type { ClientConfig } from './clients.ts';
import {
  COMMENTS_PER_ISSUE,
  forgetNarrowingOf,
  forgetSelectorFor,
  identifierFor,
  readJson,
  stageOf,
  textOf,
  threadsOf,
  toNoteIssue,
  widgetIdOf,
} from './note-rows.ts';
import { ownStatusName } from './note-events.ts';
import { queueTaskEvents } from './note-events-postgres.ts';
import { checkText, editText, moveText, replyText, withdrawText } from './reply-text.ts';
import {
  type BatchAnswer,
  type CreatedIssue,
  EDITABLE_STAGES,
  type ForgetSelector,
  type NoteIssueQuery,
  type NoteStore,
  StoreError,
  isLookedUp,
} from './store.ts';

/**
 * The notes in the database of the worker (FRU-218): `FRUITBACK_STORE=postgres`.
 *
 * The store of the SQLite file of before (FRU-31, gone with FRU-226), on the tables `notes` and
 * `note_comments`: the same columns, the same `FB-<n>`, no page to open, and stages that are its own.
 * `note-rows.ts` reads a row.
 *
 * **One database holds the notes of every workspace, so every read names its site.** A worker on a
 * database takes its sites from it, and a call always names one. A read that names none gets the
 * notes that name none, and never the notes of a site: the store of the file answered the whole page,
 * and here that would answer one workspace with the notes of another.
 *
 * Every failure is a `StoreError`: the worker answers `502 store-unavailable`, and the widget keeps
 * the note and tries again.
 */
export function createPostgresNoteStore(database: Database): NoteStore {
  /** `work` on the database with its schema, and its failure as the failure of a store. */
  const through = async <T>(what: string, work: (database: Database) => Promise<T>): Promise<T> => {
    try {
      await migrated(database);

      return await work(database);
    } catch (error) {
      if (error instanceof StoreError) throw error;
      // The message of `postgres.ts`, which holds no address, no statement and no value.
      throw new StoreError(`PostgreSQL could not ${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * One note written. `page.url` is already canonical: it is what the read asks for.
   *
   * FRU-751: a note of a site with no destination (`client.connector` absent) becomes a task with the
   * defaults of its site, in the same transaction: its status, its assignee, its priority and its
   * labels. A default that no longer exists is left out, and the note still arrives. A note sent on to
   * an address (a `rest` connector, kept here too) takes none: it has a destination.
   */
  const insert = async (
    db: Db,
    note: Note,
    client: ClientConfig | undefined,
    now: number,
    resolved = new Map<string, Promise<ResolvedTaskDefaults | undefined>>(),
  ): Promise<CreatedIssue> => {
    const site = note.client?.id;
    let defaults: ResolvedTaskDefaults | undefined;
    if (client?.connector === undefined && site !== undefined) {
      // The notes of a batch share their site: its defaults are read once for all of them.
      const read = resolved.get(site) ?? resolveTaskDefaults(db, site);
      resolved.set(site, read);
      defaults = await read;
    }
    const arrival = arrivalOf(defaults);
    const [row] = await db
      .insert(notes)
      .values({
        client_id: site ?? null,
        page_url: note.page.url,
        stage: arrival.stage,
        status_key: arrival.key,
        payload: JSON.stringify(note),
        created_at: now,
        updated_at: now,
        assignee_account_id: defaults?.assignee ?? null,
        priority: defaults?.priority ?? null,
      })
      .returning({ id: notes.id });
    if (row === undefined) throw new StoreError('PostgreSQL kept a note and answered no number for it');
    if (defaults !== undefined && defaults.labels.length > 0) {
      await db.insert(note_labels).values(defaults.labels.map((label) => ({ note_id: row.id, label_id: label })));
    }

    // No `url`: see `CreatedIssue`. An empty string would be a link to the current page.
    return { id: String(row.id), identifier: identifierFor(row.id) };
  };

  return {
    name: 'postgres',
    // One database for every site. The worker keeps the client in the key of its read cache, which
    // is what stops two sites from sharing an entry.
    scope: () => 'postgres',
    // One transaction: the note and the labels of its defaults (FRU-751), or nothing.
    create: (note, client) =>
      through('keep the note', ({ transaction }) => transaction((tx) => insert(tx, note, client, Date.now()))),
    // One transaction: every note of the batch, or none, and then the `StoreError` that says so.
    // No parent: these notes are rows, not issues of a tracker.
    createBatch: (batch, client) =>
      through('keep the notes', ({ transaction }) =>
        transaction(async (tx) => {
          const now = Date.now();
          const answers: BatchAnswer[] = [];
          const resolved = new Map<string, Promise<ResolvedTaskDefaults | undefined>>();
          for (const note of batch) answers.push({ issue: await insert(tx, note, client, now, resolved) });

          return answers;
        }),
      ),
    findForPage: (query, _client, policy) =>
      through('read the notes', async ({ run }) => {
        const rows = await run((db) => db.select(NOTE_COLUMNS).from(notes).where(onPage(query)).orderBy(asc(notes.id)));
        // One statement for the replies of every note of the page, and none when the client hides them.
        const threads = policy.showComments ? await repliesOf(run, rows) : undefined;

        return (
          rows
            // `undefined` when the worker was not asked for replies: the field is left out, and the
            // widget says nothing rather than that the team never answered.
            .map((row) => issueOf(row, threads === undefined ? undefined : (threads.get(row.id) ?? [])))
            .filter((issue): issue is NoteIssue => issue !== null)
        );
      }),
    // FRU-499: one note of the page, for a write. The issue `findForPage` answers for it, with the
    // same replies, from its row and its newest replies only.
    findNote: (lookup, _client, policy) =>
      through('read the note', async ({ run }) => {
        // The rows of the page that `which` keeps, and the first of them that is the note asked for,
        // as `findForPage` finds it.
        const first = async (which: SQL | undefined) =>
          (
            await run((db) =>
              db
                .select(NOTE_COLUMNS)
                .from(notes)
                .where(and(onPage(lookup), which))
                .orderBy(asc(notes.id)),
            )
          ).find((each) => {
            const issue = issueOf(each, undefined);

            return issue !== null && isLookedUp(lookup, issue);
          });
        let row: NoteRow | undefined;
        if (lookup.by === 'issue') {
          const id = Number(lookup.id);
          // `findForPage` answers `String(row.id)`: `01` or `1.0` is no id of a row.
          if (!Number.isSafeInteger(id) || String(id) !== lookup.id) return undefined;
          row = await first(eq(notes.id, id));
        } else {
          // The id the widget gave is in `payload`, which is text: the rows whose text holds it, and the
          // parse says which one is the note. A query on the JSON would throw for every row on one row
          // that is not JSON. A row can write the id escaped (`\u00e9` for `é`, by a restore or an
          // operator): when no row holds it as it is, every note of the page is parsed, and still
          // none of their replies is read (review of #733).
          row = (await first(sql`strpos(${notes.payload}, ${lookup.id}) > 0`)) ?? (await first(undefined));
        }
        if (row === undefined) return undefined;
        if (!policy.showComments) return issueOf(row, undefined) ?? undefined;
        const threads = await repliesOf(run, [row]);

        return issueOf(row, threads.get(row.id) ?? []) ?? undefined;
      }),
    // A reply in the table of the replies, under a note of this client only (FRU-257). The table has
    // no author for it: the name is in the text, as in a tracker.
    reply: (target, reply, _client, policy) =>
      through('keep the reply', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id)) return undefined;
          const [note] = await tx
            .select({ id: notes.id, payload: notes.payload })
            .from(notes)
            .where(
              and(
                eq(notes.id, id),
                target.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, target.clientId),
              ),
            )
            .for('update');
          if (note === undefined) return undefined;
          const now = Date.now();
          const [row] = await tx
            .insert(note_comments)
            .values({ note_id: id, author: null, body: replyText(reply, policy.locale), created_at: now })
            .returning({ id: note_comments.id, body: note_comments.body });
          if (row === undefined) throw new StoreError('PostgreSQL kept a reply and answered no number for it');
          // FRU-660: the address of the note is told, in this transaction, by the id of the reply.
          if (target.clientId !== undefined) {
            await queueTaskEvents(
              tx,
              target.clientId,
              [
                {
                  row: id,
                  note: widgetIdOf(note.payload),
                  change: { event: 'note.replied', reply: { id: String(row.id) } },
                },
              ],
              now,
            );
          }

          return { id: String(row.id), body: row.body, createdAt: new Date(now).toISOString() };
        }),
      ),
    // A verdict (FRU-294): « wrong » puts the note back to `new`, and the reply is written in the
    // same transaction. Both, or neither.
    check: (target, check, _client, policy) =>
      through('keep the verdict', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id)) return undefined;
          const [note] = await tx
            .select({ id: notes.id, stage: notes.stage })
            .from(notes)
            .where(
              and(
                eq(notes.id, id),
                target.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, target.clientId),
              ),
            )
            .for('update');
          if (note === undefined) return undefined;
          const now = Date.now();
          if (check.verdict === 'wrong') {
            // FRU-367: back to the built-in status of the first stage, so its status and its stage agree.
            await tx
              .update(notes)
              .set({ stage: DEFAULT_NOTE_STAGE, status_key: null, updated_at: now })
              .where(eq(notes.id, id));
          }
          const [row] = await tx
            .insert(note_comments)
            .values({ note_id: id, author: null, body: checkText(check, policy.locale), created_at: now })
            .returning({ id: note_comments.id, body: note_comments.body });
          if (row === undefined) throw new StoreError('PostgreSQL kept a verdict and answered no number for it');

          return {
            comment: { id: String(row.id), body: row.body, createdAt: new Date(now).toISOString() },
            stage: check.verdict === 'wrong' ? DEFAULT_NOTE_STAGE : stageOf(note.stage),
          };
        }),
      ),
    // FRU-367: the status of a note, and its stage with it, in one statement. The route says which
    // status, of this site, and who may; the store writes it and answers what it wrote.
    setStatus: (target, status, _client, whileOpen) =>
      through('keep the status', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id) || target.clientId === undefined) return undefined;
          // The site, shared: the console takes it for update to remove a status or move its stage
          // (FRU-366), so the status read below cannot change before this note is written (heavy
          // review of #492).
          const [site] = await tx
            .select({ id: sites.id })
            .from(sites)
            .where(eq(sites.id, target.clientId))
            .for('share');
          if (site === undefined) return undefined;
          // The status again, under that lock: a built-in one has the stage of its key, and a row of
          // its own only to rename, colour or hide it; one the team added has the stage of its row.
          const [row] = await tx
            .select({ stage: statuses.stage, hidden: statuses.hidden })
            .from(statuses)
            .where(
              and(
                eq(statuses.site_id, target.clientId),
                eq(statuses.source, OWN_SOURCE),
                eq(statuses.key, status.key ?? status.stage),
              ),
            );
          if (row?.hidden === true || (status.key !== null && row === undefined)) return 'status-changed' as const;
          const stage = status.key === null ? status.stage : stageOf(row?.stage ?? status.stage);
          // The stage before, under a lock of the row: two moves at once read it one after the other,
          // so only one of them moves the note into To do (FRU-468: one call of its trigger).
          const [before] = await tx
            .select({ stage: notes.stage, status: notes.status_key, payload: notes.payload })
            .from(notes)
            .where(and(eq(notes.id, id), eq(notes.client_id, target.clientId)))
            .for('update');
          if (before === undefined) return undefined;
          // FRU-707: a visitor changes the status of an open note only, read under this lock.
          if (whileOpen === true && !EDITABLE_STAGES.has(stageOf(before.stage))) return 'status-changed' as const;
          const now = Date.now();
          const [note] = await tx
            .update(notes)
            .set({ status_key: status.key, stage, updated_at: now })
            .where(and(eq(notes.id, id), eq(notes.client_id, target.clientId)))
            .returning({ stage: notes.stage, page: notes.page_url });
          // FRU-660: the address of the note is told, in this transaction. A status chosen again tells nothing.
          const [from, to] = [ownStatusName(before.status, before.stage), ownStatusName(status.key, stage)];
          if (note !== undefined && from !== to) {
            await queueTaskEvents(
              tx,
              target.clientId,
              [
                {
                  row: id,
                  note: widgetIdOf(before.payload),
                  change: {
                    event: 'note.status_changed',
                    status: { from, to },
                    stage: { from: stageOf(before.stage), to: stageOf(note.stage) },
                  },
                },
              ],
              now,
            );
          }

          return note === undefined
            ? undefined
            : { stage: stageOf(note.stage), was: stageOf(before.stage), page: note.page };
        }),
      ),
    // FRU-475: the text of a note that is still open, and the reply that says it was edited, in one
    // transaction. The row is taken for update: a status or a verdict written meanwhile waits, and
    // the stage read here is the one the edit is decided on. Open since FRU-605: new, todo, progress.
    edit: (target, edit, _client, policy) =>
      through('keep the edit', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id)) return undefined;
          const [row] = await tx
            .select({ stage: notes.stage, payload: notes.payload })
            .from(notes)
            .where(
              and(
                eq(notes.id, id),
                target.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, target.clientId),
              ),
            )
            .for('update');
          if (row === undefined) return undefined;
          if (!EDITABLE_STAGES.has(stageOf(row.stage))) return 'not-open' as const;
          // The note as it is kept, with its text changed and nothing else: a row that does not parse
          // is no note this store can answer for.
          const parsed = noteSchema.safeParse(readJson(row.payload));
          if (!parsed.success) return undefined;
          const note: Note = { ...parsed.data, text: edit.text };
          const now = Date.now();
          await tx
            .update(notes)
            .set({ payload: JSON.stringify(note), updated_at: now })
            .where(eq(notes.id, id));
          const [comment] = await tx
            .insert(note_comments)
            .values({ note_id: id, author: null, body: editText(edit, policy.locale), created_at: now })
            .returning({ id: note_comments.id, body: note_comments.body });
          if (comment === undefined) throw new StoreError('PostgreSQL kept an edit and answered no number for it');

          return {
            note,
            comment: { id: String(comment.id), body: comment.body, createdAt: new Date(now).toISOString() },
          };
        }),
      ),
    // FRU-605: the author moves an open note to another element of its page. Its anchor and viewport
    // change, and nothing else, with the reply that says so, under the lock of the row.
    move: (target, move, _client, policy) =>
      through('keep the move', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id)) return undefined;
          const [row] = await tx
            .select({ stage: notes.stage, payload: notes.payload })
            .from(notes)
            .where(
              and(
                eq(notes.id, id),
                target.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, target.clientId),
              ),
            )
            .for('update');
          if (row === undefined) return undefined;
          if (!EDITABLE_STAGES.has(stageOf(row.stage))) return 'not-open' as const;
          const parsed = noteSchema.safeParse(readJson(row.payload));
          if (!parsed.success) return undefined;
          const note: Note = { ...parsed.data, anchor: move.anchor, viewport: move.viewport };
          const now = Date.now();
          await tx
            .update(notes)
            .set({ payload: JSON.stringify(note), updated_at: now })
            .where(eq(notes.id, id));
          const [comment] = await tx
            .insert(note_comments)
            .values({ note_id: id, author: null, body: moveText(move, policy.locale), created_at: now })
            .returning({ id: note_comments.id, body: note_comments.body });
          if (comment === undefined) throw new StoreError('PostgreSQL kept a move and answered no number for it');

          return {
            note,
            comment: { id: String(comment.id), body: comment.body, createdAt: new Date(now).toISOString() },
          };
        }),
      ),
    // FRU-605: the author withdraws an open note. It goes to the built-in status of `closed`, with the
    // reply that says so, in one transaction, under the lock of the row. Nothing is deleted.
    withdraw: (target, withdrawal, _client, policy) =>
      through('keep the withdrawal', ({ transaction }) =>
        transaction(async (tx) => {
          const id = Number(target.issue);
          if (!Number.isSafeInteger(id)) return undefined;
          const [row] = await tx
            .select({ stage: notes.stage })
            .from(notes)
            .where(
              and(
                eq(notes.id, id),
                target.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, target.clientId),
              ),
            )
            .for('update');
          if (row === undefined) return undefined;
          if (!EDITABLE_STAGES.has(stageOf(row.stage))) return 'not-open' as const;
          const now = Date.now();
          await tx.update(notes).set({ stage: 'closed', status_key: null, updated_at: now }).where(eq(notes.id, id));
          const [comment] = await tx
            .insert(note_comments)
            .values({ note_id: id, author: null, body: withdrawText(withdrawal, policy.locale), created_at: now })
            .returning({ id: note_comments.id, body: note_comments.body });
          if (comment === undefined) throw new StoreError('PostgreSQL kept a withdrawal and answered no number for it');

          return {
            comment: { id: String(comment.id), body: comment.body, createdAt: new Date(now).toISOString() },
            stage: 'closed' as const,
          };
        }),
      ),
    // The notes of the whole instance, whatever their site: the command of whoever runs the worker.
    // The rows are read and deleted in one transaction, and the replies go with their note: the
    // foreign key deletes them. FRU-539: the database leaves out the rows that cannot be the notes
    // asked for, and the rows come `FORGET_ROWS_AT_ONCE` at a time, not the whole instance at once.
    forget: (which, options) =>
      through('forget the notes', ({ transaction }) =>
        transaction(async (tx) => {
          const selects = forgetSelectorFor(which);
          const narrows = forgetWhere(which);
          if (narrows === 'none') return [];
          const found: { id: number; page_url: string; payload: string; created_at: number }[] = [];
          for (let after = 0; ;) {
            const rows = await tx
              .select({ id: notes.id, page_url: notes.page_url, payload: notes.payload, created_at: notes.created_at })
              .from(notes)
              .where(and(gt(notes.id, after), narrows))
              .orderBy(asc(notes.id))
              .limit(FORGET_ROWS_AT_ONCE);
            found.push(...rows.filter(selects));
            const last = rows.at(-1);
            if (last === undefined || rows.length < FORGET_ROWS_AT_ONCE) break;
            after = last.id;
          }

          if (!options.dryRun) {
            for (let start = 0; start < found.length; start += FORGET_ROWS_AT_ONCE) {
              const ids = found.slice(start, start + FORGET_ROWS_AT_ONCE).map((row) => row.id);
              await tx.delete(notes).where(inArray(notes.id, ids));
            }
          }

          return found.map((row) => ({
            identifier: identifierFor(row.id),
            id: widgetIdOf(row.payload),
            createdAt: new Date(row.created_at).toISOString(),
            pageUrl: row.page_url,
            text: textOf(row.payload),
          }));
        }),
      ),
  };
}

/**
 * The rows that `forget` reads (FRU-539): what the database compares before the parse, `undefined` for
 * every row, or `'none'` when no row can be the notes asked for.
 */
function forgetWhere(which: ForgetSelector): SQL | undefined | 'none' {
  const narrowing = forgetNarrowingOf(which);
  if (narrowing === undefined) return undefined;
  if ('rows' in narrowing) return narrowing.rows.length === 0 ? 'none' : inArray(notes.id, narrowing.rows);

  return sql`(strpos(lower(${notes.payload} COLLATE "C"), ${narrowing.text}) > 0 OR strpos(${notes.payload}, ${'\\u'}) > 0)`;
}

/** The rows that `forget` reads, and deletes, in one statement. */
const FORGET_ROWS_AT_ONCE = 500;

/** The columns of a note that a read hands to `toNoteIssue`. */
const NOTE_COLUMNS = {
  id: notes.id,
  page_url: notes.page_url,
  stage: notes.stage,
  status_key: notes.status_key,
  payload: notes.payload,
  at: notes.updated_at,
};

type NoteRow = { id: number; page_url: string; stage: string; status_key: string | null; payload: string; at: number };

/** The notes of one page, for one client. */
function onPage(query: NoteIssueQuery): SQL | undefined {
  return and(
    eq(notes.page_url, query.url),
    // WARNING: without this clause a site reads the notes of every workspace of the worker.
    query.clientId === undefined ? isNull(notes.client_id) : eq(notes.client_id, query.clientId),
  );
}

function issueOf(row: NoteRow, comments: NoteComment[] | undefined): NoteIssue | null {
  return toNoteIssue(
    {
      id: row.id,
      page_url: row.page_url,
      stage: row.stage,
      status_key: row.status_key,
      payload: row.payload,
      updatedAt: new Date(row.at).toISOString(),
    },
    comments,
  );
}

/**
 * The newest `COMMENTS_PER_ISSUE` replies of each of these notes, in one statement (FRU-499). The
 * database stops at the cap of each note on `note_comments_by_note`: a note with a thousand replies
 * sends twenty, and not a thousand for `threadsOf` to drop.
 */
export async function repliesOf(
  run: Database['run'],
  rows: readonly { id: number }[],
): Promise<Map<number, NoteComment[]>> {
  if (rows.length === 0) return new Map();
  const newest = (db: Db) =>
    db
      .select()
      .from(note_comments)
      .where(eq(note_comments.note_id, notes.id))
      // The newest first for one note: the cap keeps the newest.
      .orderBy(desc(note_comments.created_at), desc(note_comments.id))
      .limit(COMMENTS_PER_ISSUE)
      .as('newest');
  const found = await run((db) => {
    const reply = newest(db);

    return db
      .select({
        id: reply.id,
        note_id: reply.note_id,
        author: reply.author,
        body: reply.body,
        created_at: reply.created_at,
      })
      .from(notes)
      .crossJoinLateral(reply)
      .where(
        inArray(
          notes.id,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(reply.note_id), desc(reply.created_at), desc(reply.id));
  });

  return threadsOf(
    found.map((row) => ({
      id: row.id,
      note_id: row.note_id,
      author: row.author,
      body: row.body,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  );
}

/**
 * The defaults of a task of one site (FRU-751), checked against what the workspace holds now: what a
 * note that stays in Fruitback arrives with, and what was saved but no longer exists.
 *
 * - `status`: the status of the worker's store of the site, `key` `null` for a built-in one, as
 *   `notes.status_key` writes it. Absent: the built-in status of the first stage.
 * - `gone`: the saved defaults that the note cannot take: a status removed or hidden since, a person
 *   who is no longer a member of the workspace, a label removed. The note arrives without them.
 */
export type ResolvedTaskDefaults = {
  workspace: string;
  saved: TaskDefaults;
  status?: { key: string | null; stage: NoteStage };
  assignee?: string;
  priority?: TaskPriority;
  labels: string[];
  gone: TaskDefaultGone[];
};

/**
 * The defaults of `site`, or `undefined` when the site is not one of this database. One read of the
 * site, and one read for each kind of default it names: a site with none costs the read of its row.
 * `workspace`: the site must be of it, for the console; absent, for a note, whose site is its own.
 */
export async function resolveTaskDefaults(
  db: Db,
  site: string,
  workspace?: string,
): Promise<ResolvedTaskDefaults | undefined> {
  const [row] = await db
    .select({ workspace: sites.workspace_id, defaults: sites.task_defaults })
    .from(sites)
    .where(workspace === undefined ? eq(sites.id, site) : and(eq(sites.id, site), eq(sites.workspace_id, workspace)));
  if (row === undefined) return undefined;
  const saved = readTaskDefaults(row.defaults);
  const resolved: ResolvedTaskDefaults = { workspace: row.workspace, saved, labels: [], gone: [] };
  if (saved.priority !== undefined) resolved.priority = saved.priority;
  if (saved.status !== undefined) {
    const status = await ownStatus(db, site, saved.status);
    if (status === undefined) resolved.gone.push('status');
    else resolved.status = status;
  }
  if (saved.assignee !== undefined) {
    const [one] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, row.workspace), eq(member.userId, saved.assignee)));
    if (one === undefined) resolved.gone.push('assignee');
    else resolved.assignee = saved.assignee;
  }
  if (saved.labels !== undefined) {
    const found = await db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspace_id, row.workspace), inArray(labels.id, saved.labels)));
    const held = new Set(found.map((label) => label.id));
    // The labels that are still there, in the order they were saved; one removed is « gone ».
    resolved.labels = saved.labels.filter((label) => held.has(label));
    if (resolved.labels.length !== saved.labels.length) resolved.gone.push('labels');
  }

  return resolved;
}

/**
 * The status `key` of the worker's store of `site`, as a task can be put in it: `undefined` when it is
 * removed or hidden. A built-in status needs no row, as `createTask` takes it, unless a row hides it.
 */
async function ownStatus(
  db: Db,
  site: string,
  key: string,
): Promise<{ key: string | null; stage: NoteStage } | undefined> {
  const [row] = await db
    .select({ stage: statuses.stage, hidden: statuses.hidden })
    .from(statuses)
    .where(and(eq(statuses.site_id, site), eq(statuses.source, OWN_SOURCE), eq(statuses.key, key)));
  if (row?.hidden === true) return undefined;
  if (isBuiltIn(OWN_SOURCE, key)) return { key: null, stage: key as NoteStage };

  return row === undefined ? undefined : { key, stage: row.stage as NoteStage };
}

/** The stage and the status of a note that arrives with these defaults, or with none. */
export function arrivalOf(resolved: ResolvedTaskDefaults | undefined): { key: string | null; stage: NoteStage } {
  return resolved?.status ?? { key: null, stage: DEFAULT_NOTE_STAGE };
}
