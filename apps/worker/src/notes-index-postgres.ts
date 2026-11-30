import type { NoteIssue, NoteStage } from '@fruitback/shared';
import { NOTE_STAGES, RESOLVED_STAGES } from '@fruitback/shared';
import {
  type SQL,
  and,
  count,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  min,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { member, user } from './auth-schema.ts';
import { NO_PAGE } from './note-rows.ts';
import {
  type AuthorKind,
  type ForgetIndex,
  type ListedNote,
  type NoteCursor,
  type NoteEntry,
  type NoteIndex,
  type NoteList,
  type NoteQuery,
  type Place,
  type SiteNotes,
  STAGE_ORDER,
  elementOf,
  excerptOf,
  noNotes,
} from './notes-index.ts';
import type { Database } from './postgres.ts';
import { visitorAuthor } from './visitor-key.ts';
import { migrated } from './postgres-migrate.ts';
import {
  connectors,
  deliveries,
  done_notices,
  labels,
  note_index,
  note_labels,
  notes,
  sites,
} from './postgres-schema.ts';
import { type TaskFields, type TaskLabel, isPriority } from './task-fields.ts';
import { DONE_CLAIM_MS, DONE_NOTICE_KEEP_MS, type DoneNotice, type DoneNotices } from './done-notices.ts';
import { NO_SITE, isSameNote, keptRowOf, rowOfIdentifier } from './note-rows.ts';
import { checkedOf } from './reply-text.ts';

/**
 * FRU-751: a note kept in Fruitback arrives as a task with the defaults of its site, which the store
 * wrote on its row in the same transaction: a status, so a stage that may not be `new`, an assignee, a
 * priority and labels. Its row of the index takes them from that row, as `createTask` writes them, so
 * the filters and the groups of the list see the task as it is. Nothing for a note of a tracker, or
 * sent on to an address: the index keeps what `entry` says.
 */
function keptTaskColumns(entry: NoteEntry) {
  const id = entry.place.kind === 'fruitback' ? rowOfIdentifier(entry.issue.identifier) : undefined;
  if (id === undefined) return {};
  const own = and(eq(notes.id, id), eq(notes.client_id, entry.site));

  return {
    stage: sql<string>`coalesce((SELECT ${notes.stage} FROM ${notes} WHERE ${own}), ${entry.stage})`,
    task_assignee_id: sql<string | null>`(SELECT ${notes.assignee_account_id} FROM ${notes} WHERE ${own})`,
    task_priority: sql<string | null>`(SELECT ${notes.priority} FROM ${notes} WHERE ${own})`,
    task_label_ids: sql<
      string[] | null
    >`(SELECT array_agg(${note_labels.label_id} ORDER BY ${note_labels.label_id} COLLATE "C") FROM ${note_labels} WHERE ${note_labels.note_id} = ${id})`,
  };
}

/** The index of the notes in the database of the worker (FRU-237). See `notes-index.ts`. */
export function createPostgresNoteIndex(database: Database): NoteIndex {
  const run = async <T>(work: (db: Parameters<Parameters<Database['run']>[0]>[0]) => Promise<T>): Promise<T> => {
    await migrated(database);

    return database.run(work);
  };

  const placeColumns = (place: Place) =>
    place.kind === 'connector'
      ? { place: 'connector', connector_id: place.connector }
      : { place: 'fruitback', connector_id: null };

  /** One page of the list, with its counts or without (FRU-502). */
  async function list(workspace: string, query: NoteQuery, counts: boolean): Promise<NoteList> {
    const keyOf = placeKey();

    return run(async (db) => {
      // The deliveries first: a few rows, read once, then matched to the notes by their key.
      const pending = await pendingOf(db, workspace);
      const narrowed = filtered(workspace, query, pending);
      // FRU-672: a task of the workspace has no site: the join with `sites` (the search of its
      // address) leaves it in, with no address.
      // The list is `narrowed` (role, site, stage, author, search) and `inPlace`. The counts read
      // `narrowed` once: by place for the chips, and by stage under `inPlace` for the groups, so a
      // group counts what the list shows (FRU-551).
      const inPlace = query.place === undefined ? undefined : placeIs(query.place);
      const placed = inPlace === undefined ? narrowed : and(narrowed, inPlace);
      // FRU-551: read by status, a page is ordered by the rank of its stage first. The cursor holds
      // the rank of the last note: the next page starts after it in its stage, then the next stages.
      // A note whose stage changes between two pages is where its stage is now: before the cursor,
      // the walk does not read it; after, it may read it a second time. A note that does not move
      // is read once (console.md, « The table is grouped by status »).
      const byStatus = query.order === 'status';
      const rank = rankOfStage();
      const older = (cursor: NoteCursor) =>
        sql`(${note_index.created_at}, ${note_index.site_id} COLLATE "C", ${note_index.note_id} COLLATE "C") < (${cursor.at}, ${cursor.site} COLLATE "C", ${cursor.note} COLLATE "C")`;
      let after = placed;
      if (query.after !== undefined && byStatus) {
        const from = query.after.rank ?? 0;
        after = and(placed, or(sql`${rank} > ${from}`, and(sql`${rank} = ${from}`, older(query.after))));
      } else if (query.after !== undefined) after = and(placed, older(query.after));
      const keys = [...pending.values()].map((delivery) => delivery.key);

      const [page, counted, undelivered] = await Promise.all([
        db
          .select({
            row: note_index,
            connector: { id: connectors.id, kind: connectors.kind, label: connectors.label },
            memberName: user.name,
            memberRole: member.role,
          })
          .from(note_index)
          .leftJoin(sites, eq(sites.id, note_index.site_ref))
          .leftJoin(connectors, eq(connectors.id, note_index.connector_id))
          .leftJoin(
            member,
            and(eq(member.organizationId, note_index.workspace_id), eq(member.userId, note_index.author_account_id)),
          )
          .leftJoin(user, eq(user.id, member.userId))
          .where(after)
          // The order of `note_index_by_date`, so that a page reads its rows from it and stops. Read
          // by status, the rank comes first: PostgreSQL sorts the rows of the filter (measured in #749).
          .orderBy(
            ...(byStatus ? [sql`${rank} ASC`] : []),
            sql`${note_index.created_at} DESC NULLS LAST`,
            sql`${note_index.site_id} COLLATE "C" DESC`,
            sql`${note_index.note_id} COLLATE "C" DESC`,
          )
          .limit(query.limit + 1),
        // FRU-502: a page without its counts reads none of the filter beyond the page.
        !counts
          ? Promise.resolve([])
          : db
              .select({
                key: keyOf,
                stage: note_index.stage,
                notes: count(),
                // The notes of the row in the place of the filter, by the SQL of the filter itself
                // (`placeIs`): the counts by stage are those of the list (review of #764).
                placed:
                  inPlace === undefined ? count() : sql<number>`count(*) FILTER (WHERE ${inPlace})`.mapWith(Number),
              })
              .from(note_index)
              .leftJoin(sites, eq(sites.id, note_index.site_ref))
              .where(narrowed)
              .groupBy(keyOf, note_index.stage),
        // The notes of the filter that have a delivery: those of its references, matched to their
        // key here. A list of tuples given to PostgreSQL was planned as a loop: 298 ms, measured.
        !counts || keys.length === 0
          ? Promise.resolve([])
          : db
              .select({
                connector: note_index.connector_id,
                site: note_index.site_id,
                reference: note_index.reference,
              })
              .from(note_index)
              .leftJoin(sites, eq(sites.id, note_index.site_ref))
              .where(
                and(narrowed, sql`${note_index.reference} = ANY(${sql.param(keys.map((key) => key[2]))}::text[])`),
              ),
      ]);

      // One count by place and stage: the places of the filter without its place, the stages of the
      // filter with it, counted by the condition that filters the list.
      const byPlace = new Map<string, number>();
      const byStage = new Map<NoteStage, number>();
      for (const row of counted) {
        byPlace.set(row.key, (byPlace.get(row.key) ?? 0) + Number(row.notes));
        if (Number(row.placed) === 0) continue;
        const stage = row.stage as NoteStage;
        byStage.set(stage, (byStage.get(stage) ?? 0) + Number(row.placed));
      }
      const shown = page.slice(0, query.limit);
      const kept = await keptOf(db, shown);
      const last = shown.at(-1);

      return {
        notes: shown.map((row) =>
          listedOf({ ...row, delivery: pending.get(keyOfNote(row.row)), kept: kept.get(keyOfNoteId(row.row)) }),
        ),
        total:
          query.place === undefined
            ? [...byPlace.values()].reduce((sum, notes) => sum + notes, 0)
            : (byPlace.get(query.place) ?? 0),
        byPlace,
        byStage,
        undelivered: undelivered.filter((row) => pending.has(JSON.stringify([row.connector, row.site, row.reference])))
          .length,
        ...(page.length > query.limit && last !== undefined
          ? {
              next: {
                at: Number(last.row.created_at),
                site: last.row.site_id,
                note: last.row.note_id,
                ...(byStatus ? { rank: rankOf(last.row.stage) } : {}),
              },
            }
          : {}),
      };
    });
  }

  const index: NoteIndex = {
    async record(all, now) {
      // One row for one note: a second note of one site under the same id is the same note here.
      const entries = once(all, (entry) => `${entry.site}\n${entry.note.id}`);
      if (entries.length === 0) return;
      await run((db) =>
        db
          .insert(note_index)
          .values(
            entries.map((entry: NoteEntry) => ({
              site_id: entry.site,
              note_id: entry.note.id,
              workspace_id: entry.workspace,
              page_url: entry.note.page.url,
              excerpt: excerptOf(entry.note.text),
              ...elementOf(entry.note),
              stage: entry.stage,
              channel: entry.channel,
              author_kind: entry.author.kind,
              author_account_id: entry.author.account ?? null,
              // FRU-700: a digest for a note of a visitor only; `authorOf` gives none to anybody else.
              author_visitor:
                entry.author.kind === 'visitor' || entry.author.kind === 'site' ? (entry.author.visitor ?? null) : null,
              ...placeColumns(entry.place),
              reference: entry.issue.identifier,
              reference_url: entry.issue.url ?? null,
              // The instant the worker took it, not the one the widget wrote: nobody vouches for that one.
              created_at: now,
              checked_at: now,
              ...keptTaskColumns(entry),
            })),
          )
          // A second attempt of one note, or a note a read wrote first, is the same note.
          .onConflictDoNothing({ target: [note_index.site_id, note_index.note_id] }),
      );
    },

    async refresh(workspace, site, place, issues, now, options = {}) {
      const verdicts = options.verdicts === true;
      // Two issues of one page can carry one note id (two places of one team, or a widget that sent
      // one note twice). One statement cannot write one row twice, and would write nothing of the
      // page: the first is kept.
      const known = once(
        issues.filter((issue) => (NOTE_STAGES as readonly string[]).includes(issue.stage)),
        (issue) => issue.note.id,
      );
      if (known.length === 0) return;
      await run((db) =>
        db
          .insert(note_index)
          .values(
            known.map((issue: NoteIssue) => ({
              site_id: site,
              note_id: issue.note.id,
              workspace_id: workspace,
              page_url: issue.note.page.url,
              excerpt: excerptOf(issue.note.text),
              ...elementOf(issue.note),
              stage: issue.stage,
              // A note from before the index: what the read says, and nothing invented.
              channel: null,
              author_kind: issue.note.reporter?.verified === true ? 'verified' : 'visitor',
              author_account_id: null,
              ...placeColumns(place),
              reference: issue.identifier,
              reference_url: issue.url ?? null,
              created_at: instantOf(issue.note.createdAt, now),
              checked_at: now,
              // FRU-295: what the replies say of a verdict, where one can be given and the read has them.
              confirmed: !verdicts || issue.comments === undefined ? null : checkedOf(issue.comments) !== undefined,
            })),
          )
          // A note it holds: the stage, and when the tracker said it. Nothing else of the row moves,
          // and a read with no replies leaves the verdict as the last read with replies said it. A
          // row from before FRU-613 gets its element once, and keeps it.
          // Never the excerpt (FRU-475): a read that started before an edit would write the text of
          // before over it. `reword` writes it, for the edit only.
          .onConflictDoUpdate({
            target: [note_index.site_id, note_index.note_id],
            set: {
              stage: sql`excluded.stage`,
              checked_at: sql`excluded.checked_at`,
              // Where no verdict can be given, none is kept: the note is no fix to check.
              confirmed: verdicts ? sql`coalesce(excluded.confirmed, ${note_index.confirmed})` : sql`NULL`,
              selector: sql`coalesce(${note_index.selector}, excluded.selector)`,
              component: sql`coalesce(${note_index.component}, excluded.component)`,
            },
            // A note of another workspace under the same ids is not this one.
            setWhere: eq(note_index.workspace_id, workspace),
          }),
      );
    },

    async reword(workspace, site, note, text) {
      await run((db) =>
        db
          .update(note_index)
          .set({ excerpt: excerptOf(text) })
          .where(
            and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, note)),
          ),
      );
    },

    async remove(workspace, site, note, at) {
      await run((db) =>
        db
          .update(note_index)
          .set({ removed_at: at })
          .where(
            and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, note)),
          ),
      );
    },

    async removed(workspace, site, ids) {
      if (ids.length === 0) return new Set();
      const rows = await run((db) =>
        db
          .select({ note: note_index.note_id })
          .from(note_index)
          .where(
            and(
              eq(note_index.workspace_id, workspace),
              eq(note_index.site_id, site),
              isNotNull(note_index.removed_at),
              inArray(note_index.note_id, [...new Set(ids)]),
            ),
          ),
      );

      return new Set(rows.map((row) => row.note));
    },

    async authors(workspace, site, ids) {
      if (ids.length === 0) return new Map();
      const rows = await run((db) =>
        db
          .select({
            note: note_index.note_id,
            kind: note_index.author_kind,
            account: note_index.author_account_id,
            visitor: note_index.author_visitor,
          })
          .from(note_index)
          .where(
            and(
              eq(note_index.workspace_id, workspace),
              eq(note_index.site_id, site),
              // FRU-706: `site`, a person the site signed, by their digest, as a visitor.
              inArray(note_index.author_kind, ['member', 'visitor', 'site']),
              inArray(note_index.note_id, [...new Set(ids)]),
            ),
          ),
      );

      return new Map(
        rows.flatMap((row) => {
          if (row.kind === 'member') return row.account === null ? [] : [[row.note, row.account] as const];
          // FRU-700: a visitor is the digest of the key of their browser, never an account. FRU-706: or of
          // the person the site signed, a digest of another prefix (`signedVisitorDigestOf`).
          return row.visitor === null ? [] : [[row.note, visitorAuthor(row.visitor)] as const];
        }),
      );
    },

    async toCheck(workspace, account) {
      const rows = await run((db) =>
        db
          .select({ site: note_index.site_id, notes: count() })
          .from(note_index)
          .where(
            and(
              eq(note_index.workspace_id, workspace),
              eq(note_index.author_account_id, account),
              waitsForCheck(),
              // FRU-672: counts by site; a task of the workspace has none.
              ne(note_index.site_id, NO_SITE),
            ),
          )
          .groupBy(note_index.site_id),
      );

      return new Map(rows.map((row) => [row.site, Number(row.notes)]));
    },

    async summary(workspace, only) {
      const rows = await run((db) =>
        db
          .select({
            site: note_index.site_id,
            stage: note_index.stage,
            notes: count(),
            last: max(note_index.created_at),
            checked: min(note_index.checked_at),
            script: sql<boolean>`bool_or(${note_index.channel} = 'script')`,
            extension: sql<boolean>`bool_or(${note_index.channel} = 'extension')`,
          })
          .from(note_index)
          // `note_index_by_workspace` (workspace_id, site_id, stage) reads the notes of these sites only.
          // FRU-672: counts by site; a task of the workspace has none.
          .where(and(eq(note_index.workspace_id, workspace), readable(only), ne(note_index.site_id, NO_SITE)))
          .groupBy(note_index.site_id, note_index.stage),
      );

      const sites = new Map<string, SiteNotes & { last: number; checked: number; ways: Set<string> }>();
      for (const row of rows) {
        const site = sites.get(row.site) ?? {
          ...noNotes(),
          last: 0,
          checked: Number.POSITIVE_INFINITY,
          ways: new Set(),
        };
        if ((NOTE_STAGES as readonly string[]).includes(row.stage))
          site.notes[row.stage as NoteStage] += Number(row.notes);
        site.last = Math.max(site.last, Number(row.last ?? 0));
        site.checked = Math.min(site.checked, Number(row.checked ?? Number.POSITIVE_INFINITY));
        if (row.script === true) site.ways.add('script');
        if (row.extension === true) site.ways.add('extension');
        sites.set(row.site, site);
      }

      return new Map(
        [...sites].map(([id, { last, checked, ways, ...notes }]) => [
          id,
          {
            ...notes,
            lastNoteAt: new Date(last).toISOString(),
            asOf: new Date(checked).toISOString(),
            via: (['script', 'extension'] as const).filter((way) => ways.has(way)),
          },
        ]),
      );
    },

    async frameCounts(workspace, { account, sites: only, since, undelivered }) {
      // The filter of `list` itself: the notes of the workspace that are not archived, of the sites the
      // caller reads. Each count is the condition `list` builds for its own filter, not a copy of it.
      const base = only === undefined ? {} : { sites: only };
      const counted = (query: Omit<NoteQuery, 'limit'>) =>
        sql<number>`count(*) FILTER (WHERE ${filtered(workspace, { ...base, ...query })})`.mapWith(Number);

      return run(async (db) => {
        const [row] = await db
          .select({
            open: counted({ unresolved: true }),
            assigned: counted({ assignee: account }),
            fresh: since === undefined ? sql<null>`NULL` : counted({ since }),
          })
          .from(note_index)
          .where(filtered(workspace, base));
        // The notes whose delivery did not arrive, in a statement of their own, after the deliveries:
        // in a `FILTER` the keys were matched again for each note (150 ms for 50 000 notes, measured);
        // in a `WHERE` PostgreSQL hashes them once, as for `list` (FRU-722).
        let late: number | undefined;
        if (undelivered === true) {
          const pending = await pendingOf(db, workspace);
          const [counted] = await db
            .select({ notes: count() })
            .from(note_index)
            .where(filtered(workspace, { ...base, undelivered: true }, pending));
          late = Number(counted?.notes ?? 0);
        }

        return {
          open: row?.open ?? 0,
          assigned: row?.assigned ?? 0,
          ...(since === undefined ? {} : { fresh: Number(row?.fresh ?? 0) }),
          ...(late === undefined ? {} : { undelivered: late }),
        };
      });
    },

    async siteFigures(workspace, site, { now, days, undelivered }) {
      const since = now - days * 86_400_000;
      // The filter of `list` with this site, and each figure the condition of its own filter.
      const of = (query: Omit<NoteQuery, 'limit'>) => filtered(workspace, { site, ...query });

      return run(async (db) => {
        const [row] = await db
          .select({
            oldest: sql<number | null>`min(${note_index.created_at}) FILTER (WHERE ${of({ unresolved: true })})`,
            recent: sql<number>`count(*) FILTER (WHERE ${of({ since })})`.mapWith(Number),
          })
          .from(note_index)
          .where(of({}));
        // As for the counts of the bar: the notes not delivered in a `WHERE`, where their keys are hashed.
        let late: number | undefined;
        if (undelivered) {
          const pending = await pendingOf(db, workspace);
          const [counted] = await db
            .select({ notes: count() })
            .from(note_index)
            .where(filtered(workspace, { site, since, undelivered: true }, pending));
          late = Number(counted?.notes ?? 0);
        }

        return {
          ...(row?.oldest === null || row?.oldest === undefined ? {} : { oldestOpenAt: Number(row.oldest) }),
          recent: row?.recent ?? 0,
          ...(late === undefined ? {} : { recentUndelivered: late }),
        };
      });
    },

    async undelivered(workspace, only) {
      // The body of a delivery is what was sent, as JSON: the site is in it, and nowhere else. A body
      // that is not JSON names no site, and does not stop the count of the others.
      const site = sql<string>`CASE WHEN pg_input_is_valid(${deliveries.body}, 'jsonb') THEN (${deliveries.body}::jsonb -> 'site' ->> 'id') END`;
      const rows = await run((db) =>
        db
          .select({ site, waiting: count() })
          .from(deliveries)
          .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
          // FRU-468: a call of a trigger that starts an agent is no note that waits.
          .where(and(eq(connectors.workspace_id, workspace), eq(deliveries.event, 'note.created'), ofSites(site, only)))
          .groupBy(site),
      );

      return new Map(rows.flatMap((row) => (row.site === null ? [] : [[row.site, Number(row.waiting)] as const])));
    },

    async byConnector(workspace) {
      // One pass over the notes of the workspace by `note_index_by_workspace`: 9 to 15 ms for 60,000
      // notes, measured (FRU-714). An index of the connector made it 3 to 8 ms, and cost every note
      // that is written: not taken.
      const rows = await run((db) =>
        db
          .select({ connector: note_index.connector_id, notes: count() })
          .from(note_index)
          .where(
            and(
              eq(note_index.workspace_id, workspace),
              isNotNull(note_index.connector_id),
              isNull(note_index.archived_at),
            ),
          )
          .groupBy(note_index.connector_id),
      );

      return new Map(
        rows.flatMap((row) => (row.connector === null ? [] : [[row.connector, Number(row.notes)] as const])),
      );
    },

    async forget(which, options = {}) {
      const columns = {
        site: note_index.site_id,
        note: note_index.note_id,
        pageUrl: note_index.page_url,
        excerpt: note_index.excerpt,
        reference: note_index.reference,
        createdAt: note_index.created_at,
      };
      const rows = await run((db) =>
        options.dryRun === true
          ? db.select(columns).from(note_index).where(selected(which)).orderBy(note_index.created_at)
          : db.delete(note_index).where(selected(which)).returning(columns),
      );

      return rows.map(({ reference, createdAt, ...row }) => ({
        ...row,
        ...(reference === null ? {} : { reference }),
        createdAt: Number(createdAt),
      }));
    },

    async page(workspace, query) {
      // FRU-502: the counts read the whole filter. A caller that holds them does not read them again.
      const { notes, next } = await list(workspace, query, false);

      return { notes, ...(next === undefined ? {} : { next }) };
    },

    list: (workspace, query) => list(workspace, query, true),

    async deliveryOf(workspace, site, note) {
      return run(async (db) => {
        const [row] = await db
          .select()
          .from(note_index)
          .where(
            and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, note)),
          )
          .limit(1);
        if (row === undefined) return undefined;
        const delivery = (await pendingOf(db, workspace)).get(keyOfNote(row));

        return delivery === undefined ? undefined : { id: delivery.id, connector: delivery.connector };
      });
    },

    async undeliveredOfSite(workspace, site, limit) {
      return run(async (db) => {
        // The deliveries of this site only. The notes of the site are then read by the key of those,
        // hashed once (`undeliveredOf`): two statements, whatever the number of notes.
        const pending = new Map([...(await pendingOf(db, workspace))].filter(([, each]) => each.key[1] === site));
        if (pending.size === 0) return { deliveries: [], total: 0 };
        const rows = await db
          .select({ connector: note_index.connector_id, site: note_index.site_id, reference: note_index.reference })
          .from(note_index)
          .where(and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), undeliveredOf(pending)))
          .orderBy(note_index.created_at, note_index.note_id);
        // Two notes with one reference share one delivery: it is sent once.
        const found = new Map<string, { connector: string; id: string }>();
        for (const row of rows) {
          const delivery = pending.get(JSON.stringify([row.connector, row.site, row.reference]));
          if (delivery !== undefined) found.set(delivery.id, { connector: delivery.connector, id: delivery.id });
        }
        const deliveries = [...found.values()];

        return { deliveries: deliveries.slice(0, limit), total: deliveries.length };
      });
    },

    async pageOfNote(workspace, site, note) {
      const rows = await run((db) =>
        db
          .select({ page: note_index.page_url })
          .from(note_index)
          .where(
            and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, note)),
          )
          .limit(1),
      );

      return rows[0]?.page;
    },

    async taskOf(workspace, site, note) {
      return run(async (db) => {
        const rows = await db
          .select({ row: note_index, connector: { kind: connectors.kind } })
          .from(note_index)
          .leftJoin(connectors, eq(connectors.id, note_index.connector_id))
          .where(
            and(eq(note_index.workspace_id, workspace), eq(note_index.site_id, site), eq(note_index.note_id, note)),
          )
          .limit(1);
        const [first] = rows;
        if (first === undefined) return undefined;

        return (await keptOf(db, rows)).get(keyOfNoteId(first.row))?.task;
      });
    },
  };

  return index;
}

type Db = Parameters<Parameters<Database['run']>[0]>[0];

type Pending = {
  id: string;
  connector: string;
  attempts: number;
  nextAt: number | null;
  lastStatus: number | null;
  key: [string, string, string];
};

/** A note of a page, by its site and the id the widget gave it. */
function keyOfNoteId(row: typeof note_index.$inferSelect): string {
  return JSON.stringify([row.site_id, row.note_id]);
}

/**
 * The status of each note of a page that the worker keeps (FRU-384), as `notes` holds it now: one
 * statement for the page. A note in Fruitback, or sent on to an address, is `FB-<id>` in the index
 * (`keptRowOf`); its row must be of the same site and hold the same note, since a tracker can name an
 * issue `FB-12` too.
 */
async function keptOf(
  db: Db,
  rows: readonly { row: typeof note_index.$inferSelect; connector: { kind: string } | null }[],
): Promise<Map<string, { statusKey: string | null; stage: string; task: TaskFields }>> {
  const owned = rows.flatMap(({ row, connector }) => {
    const id = keptRowOf(row.place, connector?.kind, row.reference);

    return id === undefined ? [] : [{ id, row }];
  });
  if (owned.length === 0) return new Map();
  const found = await db
    .select({
      id: notes.id,
      site: notes.client_id,
      payload: notes.payload,
      statusKey: notes.status_key,
      stage: notes.stage,
      // FRU-652: the fields of the task.
      assignee: notes.assignee_account_id,
      assigneeName: user.name,
      priority: notes.priority,
      dueOn: notes.due_on,
      position: notes.position,
      archivedAt: notes.archived_at,
    })
    .from(notes)
    .leftJoin(user, eq(user.id, notes.assignee_account_id))
    .where(
      inArray(
        notes.id,
        owned.map(({ id }) => id),
      ),
    );
  const labelled = await db
    .select({ note: note_labels.note_id, id: labels.id, name: labels.name, color: labels.color })
    .from(note_labels)
    .innerJoin(labels, eq(labels.id, note_labels.label_id))
    .where(
      inArray(
        note_labels.note_id,
        owned.map(({ id }) => id),
      ),
    )
    .orderBy(labels.name);
  const labelsOf = new Map<number, TaskLabel[]>();
  for (const { note, ...label } of labelled) labelsOf.set(Number(note), [...(labelsOf.get(Number(note)) ?? []), label]);
  const kept = new Map<string, { statusKey: string | null; stage: string; task: TaskFields }>();
  for (const { id, row } of owned) {
    const note = found.find(
      (one) => Number(one.id) === id && one.site === row.site_id && isSameNote(one.payload, row.note_id),
    );
    if (note === undefined) continue;
    const task: TaskFields = {
      ...(note.assignee === null ? {} : { assignee: { id: note.assignee, name: note.assigneeName ?? '' } }),
      ...(isPriority(note.priority) ? { priority: note.priority } : {}),
      ...(note.dueOn === null ? {} : { dueOn: note.dueOn }),
      labels: labelsOf.get(id) ?? [],
      ...(note.position === null ? {} : { position: note.position }),
      ...(note.archivedAt === null ? {} : { archived: true as const }),
    };
    kept.set(keyOfNoteId(row), { statusKey: note.statusKey, stage: note.stage, task });
  }

  return kept;
}

/** The key that ties a note to its delivery: its connector, its site, its reference. */
function keyOfNote(row: typeof note_index.$inferSelect): string {
  return JSON.stringify([row.connector_id, row.site_id, row.reference]);
}

/**
 * The deliveries of the connectors of a workspace that did not arrive, by the key of their note.
 *
 * A delivery holds no column for its note: its body, the JSON that was sent, names the site and the
 * reference the worker's store gave the note (`rest-connector.ts`). They are read here, from the
 * deliveries of one workspace only, which are few: one that arrived is removed. A body that is not
 * JSON names no note. One note has one delivery; should it have two, the newest is its own.
 *
 * Read in a statement of its own and matched in the worker: joined to the notes in SQL, the planner
 * read the bodies again for each note (528 ms for a page of 50 000 notes of one connector, measured).
 */
async function pendingOf(db: Db, workspace: string): Promise<Map<string, Pending>> {
  const body = sql`CASE WHEN pg_input_is_valid(${deliveries.body}, 'jsonb') THEN ${deliveries.body}::jsonb END`;
  const rows = await db
    .select({
      id: deliveries.id,
      connector: deliveries.connector_id,
      attempts: deliveries.attempts,
      nextAt: deliveries.next_at,
      lastStatus: deliveries.last_status,
      reference: sql<string | null>`(${body} ->> 'identifier')`,
      site: sql<string | null>`(${body} -> 'site' ->> 'id')`,
    })
    .from(deliveries)
    .innerJoin(connectors, eq(connectors.id, deliveries.connector_id))
    // FRU-468: a call of a trigger that starts an agent names a note, but is not its place.
    .where(and(eq(connectors.workspace_id, workspace), eq(deliveries.event, 'note.created')))
    // Oldest first, so that the newest of one note is the one the map keeps.
    .orderBy(deliveries.created_at, deliveries.id);

  const pending = new Map<string, Pending>();
  for (const row of rows) {
    if (row.reference === null || row.site === null) continue;
    const key: [string, string, string] = [row.connector, row.site, row.reference];
    pending.set(JSON.stringify(key), {
      id: row.id,
      connector: row.connector,
      attempts: Number(row.attempts),
      nextAt: row.nextAt === null ? null : Number(row.nextAt),
      lastStatus: row.lastStatus === null ? null : Number(row.lastStatus),
      key,
    });
  }

  return pending;
}

/** The rows of one place: `fruitback`, a connector id, or `removed`. */
export function placeIs(place: string) {
  if (place === 'fruitback') return eq(note_index.place, 'fruitback');
  if (place === 'removed') return and(eq(note_index.place, 'connector'), isNull(note_index.connector_id));

  return eq(note_index.connector_id, place);
}

/** The place of a row, as `list` filters and counts it: `fruitback`, a connector id, or `removed`. */
function placeKey() {
  return sql<string>`CASE WHEN ${note_index.place} = 'fruitback' THEN 'fruitback' WHEN ${note_index.connector_id} IS NULL THEN 'removed' ELSE ${note_index.connector_id} END`;
}

/** The sites a caller may read: absent, every one; an empty list, none. */
/** The rows whose site is one of `only` (FRU-497): none for no site. Absent: every site. */
function ofSites(site: SQL<string>, only: readonly string[] | undefined) {
  if (only === undefined) return undefined;

  return only.length === 0 ? sql`false` : inArray(site, [...only]);
}

/**
 * A note that waits for the verdict of its author (FRU-295): a member left it, it is done, and a read
 * saw the replies of a place that takes a verdict, with none « fixed » (`confirmed` is `false`).
 * `toCheck` counts these, and a list with `toCheck` shows them (FRU-734).
 */
function waitsForCheck(): SQL | undefined {
  return and(eq(note_index.author_kind, 'member'), eq(note_index.stage, 'done'), eq(note_index.confirmed, false));
}

function readable(sites: readonly string[] | undefined) {
  if (sites === undefined) return undefined;

  return sites.length === 0 ? sql`false` : inArray(note_index.site_id, [...sites]);
}

/**
 * Every filter of a query but its place and its cursor. `pending`: the deliveries that did not arrive,
 * which `undelivered` needs (FRU-722); a query that asks it without them finds no note.
 */
function filtered(workspace: string, query: Omit<NoteQuery, 'limit'>, pending?: Map<string, Pending>) {
  return and(
    eq(note_index.workspace_id, workspace),
    readable(query.sites),
    query.site === undefined ? undefined : eq(note_index.site_id, query.site),
    query.stage === undefined ? undefined : eq(note_index.stage, query.stage),
    query.unresolved === true ? notInArray(note_index.stage, [...RESOLVED_STAGES]) : undefined,
    query.toCheck === true ? waitsForCheck() : undefined,
    query.author === undefined ? undefined : eq(note_index.author_account_id, query.author),
    query.since === undefined ? undefined : gte(note_index.created_at, query.since),
    query.onPages === true ? ne(note_index.page_url, NO_PAGE) : undefined,
    query.undelivered === true ? undeliveredOf(pending) : undefined,
    // FRU-665: an archived task is out of the list, unless the list asks for the archived ones.
    query.archived === true ? isNotNull(note_index.archived_at) : isNull(note_index.archived_at),
    // FRU-704: a note of a tracker whose days of « Deleted notes » ran out is erased: in no list, no count.
    isNull(note_index.erased_at),
    ...taskFilters(query),
    ...wordsOf(query.q).map((word) => {
      const like = `%${word.replace(/[\\%_]/gu, (c) => `\\${c}`)}%`;

      return or(
        ilike(note_index.excerpt, like),
        ilike(note_index.page_url, like),
        ilike(sites.origin, like),
        ilike(note_index.stage, like),
        query.searchesReference === false ? undefined : ilike(note_index.reference, like),
      );
    }),
  );
}

/**
 * FRU-722: the notes whose key (connector, site, reference) is one of a delivery that did not arrive.
 * The keys go as three arrays that `unnest` makes into rows: PostgreSQL then hashes them once, where a
 * list of tuples written in the statement was planned as a loop (298 ms, measured for `list`).
 */
function undeliveredOf(pending: Map<string, Pending> | undefined): SQL {
  const keys = [...(pending?.values() ?? [])].map((delivery) => delivery.key);
  if (keys.length === 0) return sql`false`;
  const column = (at: 0 | 1 | 2) => sql.param(keys.map((key) => key[at]));

  return sql`(${note_index.connector_id}, ${note_index.site_id}, ${note_index.reference}) IN (SELECT * FROM unnest(${column(0)}::text[], ${column(1)}::text[], ${column(2)}::text[]))`;
}

/** FRU-655: the filters on the fields of a task, read in the index. */
function taskFilters(query: Omit<NoteQuery, 'limit'>): (SQL | undefined)[] {
  const due = query.due;
  let byDay: SQL | undefined;
  if (due?.by === 'none') byDay = isNull(note_index.task_due_on);
  else if (due?.by === 'overdue') byDay = lt(note_index.task_due_on, due.today);
  else if (due?.by === 'week')
    byDay = and(gte(note_index.task_due_on, due.today), lte(note_index.task_due_on, due.weekEnd));

  return [
    nullable(note_index.task_assignee_id, query.assignee),
    nullable(note_index.task_priority, query.priority),
    query.label === undefined ? undefined : sql`${query.label} = ANY(${note_index.task_label_ids})`,
    byDay,
  ];
}

/** A filter on a column a value or `null` can be in: absent, no filter. */
function nullable(
  column: typeof note_index.task_priority | typeof note_index.task_assignee_id,
  value: string | null | undefined,
): SQL | undefined {
  if (value === undefined) return undefined;

  return value === null ? isNull(column) : eq(column, value);
}

/** The words of a search: each must be found, in any of the fields. At most eight. */
export function wordsOf(q: string | undefined): string[] {
  return (q ?? '').trim().split(/\s+/u).filter(Boolean).slice(0, 8);
}

type PageRow = {
  row: typeof note_index.$inferSelect;
  connector: { id: string; kind: string; label: string } | null;
  memberName: string | null;
  memberRole: string | null;
  delivery: Pending | undefined;
  kept: { statusKey: string | null; stage: string; task: TaskFields } | undefined;
};

function listedOf({ row, connector, memberName, memberRole, delivery, kept }: PageRow): ListedNote {
  return {
    site: row.site_id,
    note: row.note_id,
    pageUrl: row.page_url,
    excerpt: row.excerpt,
    ...(row.selector === null ? {} : { selector: row.selector }),
    ...(row.component === null ? {} : { component: row.component }),
    stage: row.stage,
    channel: row.channel === 'script' || row.channel === 'extension' ? row.channel : null,
    author: {
      kind: row.author_kind as AuthorKind,
      ...(row.author_account_id === null ? {} : { account: row.author_account_id }),
      ...(memberName === null || memberRole === null ? {} : { member: { name: memberName, role: memberRole } }),
    },
    place:
      row.place === 'fruitback'
        ? { kind: 'fruitback' }
        : { kind: 'connector', ...(connector === null ? {} : { connector }) },
    ...(row.reference === null ? {} : { reference: row.reference }),
    ...(row.reference_url === null ? {} : { referenceUrl: row.reference_url }),
    createdAt: Number(row.created_at),
    checkedAt: Number(row.checked_at),
    ...(delivery === undefined
      ? {}
      : {
          delivery: {
            id: delivery.id,
            attempts: Number(delivery.attempts),
            ...(delivery.nextAt === null ? {} : { nextAt: Number(delivery.nextAt) }),
            ...(delivery.lastStatus === null ? {} : { lastStatus: Number(delivery.lastStatus) }),
          },
        }),
    ...(kept === undefined ? {} : { kept }),
  };
}

/** The first of each key, in order. */
function once<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();

  return items.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);

    return true;
  });
}

/**
 * The instant a note from before the index was left: the one the widget wrote, which is all there
 * is, and never later than now.
 */
function instantOf(iso: string, now: number): number {
  const at = Date.parse(iso);

  return Number.isFinite(at) ? Math.min(at, now) : now;
}

/**
 * The rows that `forget` removes. An empty list removes nothing.
 *
 * A note is named by its reference **and** the id the widget gave it: a reference alone is not one
 * note. `FB-12` of this worker's store is one, but a tracker of another workspace can call one of
 * its issues `FB-12` too, and its row is not a note this command deleted.
 *
 * `notes` names the notes of a tracker by the id the widget gave them, on every site: that id is
 * all an operator reads in an issue, and a widget makes it at random for each note.
 */
function selected(which: ForgetIndex) {
  if ('ids' in which) return which.ids.length === 0 ? sql`false` : inArray(note_index.note_id, [...which.ids]);

  return (
    or(
      ...which.notes.map((note) => and(eq(note_index.reference, note.identifier), eq(note_index.note_id, note.note))),
    ) ?? sql`false`
  );
}

/** The place of a stage in `STAGE_ORDER` (FRU-551): an unknown stage goes last, with the done ones. */
function rankOf(stage: string): number {
  const at = (STAGE_ORDER as readonly string[]).indexOf(stage);

  return at < 0 ? STAGE_ORDER.length - 1 : at;
}

/** `rankOf` in SQL, for the order of a list read by status and its cursor. */
function rankOfStage() {
  const cases = STAGE_ORDER.map((stage, at) => sql`WHEN ${stage} THEN ${sql.raw(String(at))}`);

  return sql`(CASE ${note_index.stage} ${sql.join(cases, sql` `)} ELSE ${sql.raw(String(STAGE_ORDER.length - 1))} END)`;
}

/**
 * Who to tell when a note is done (FRU-604), in the database of the worker. See `done-notices.ts`.
 * Here because a row is of a note of the index (`done_notices_site_id_note_id_fkey`).
 */
export function createPostgresDoneNotices(database: Database): DoneNotices {
  const run = async <T>(work: (db: Parameters<Parameters<Database['run']>[0]>[0]) => Promise<T>): Promise<T> => {
    await migrated(database);

    return database.run(work);
  };
  const rowOf = (notice: DoneNotice, now: number) => {
    // Exactly one of the two: a row with both, or with neither, tells nobody or tells twice.
    if ((notice.account === undefined) === (notice.email === undefined)) {
      throw new TypeError('a notice names an account or an address, and not both');
    }

    return {
      site_id: notice.site,
      note_id: notice.note,
      account_id: notice.account ?? null,
      email: notice.email ?? null,
      locale: notice.locale ?? null,
      created_at: now,
      expires_at: notice.expiresAt ?? now + DONE_NOTICE_KEEP_MS,
    };
  };

  return {
    async watch(notice, now) {
      const row = rowOf(notice, now);

      return run(async (db) => {
        // A note the index does not hold takes no row: nobody can be told about a note of nowhere.
        const [held] = await db
          .select({ note: note_index.note_id })
          .from(note_index)
          .where(and(eq(note_index.site_id, notice.site), eq(note_index.note_id, notice.note)))
          .limit(1);
        if (held === undefined) return false;
        try {
          const written = await db
            .insert(done_notices)
            .values(row)
            .onConflictDoNothing({ target: [done_notices.site_id, done_notices.note_id] })
            .returning({ note: done_notices.note_id });

          return written.length > 0;
        } catch (error) {
          // The note left the index between the read above and this write (`forget`, a site removed):
          // a note of nowhere, as if the read had not found it.
          if (isForeignKeyViolation(error)) return false;
          throw error;
        }
      });
    },

    async open(site, note) {
      const [held] = await run((db) =>
        db
          .select({ note: note_index.note_id, waits: done_notices.note_id })
          .from(note_index)
          .leftJoin(
            done_notices,
            and(eq(done_notices.site_id, note_index.site_id), eq(done_notices.note_id, note_index.note_id)),
          )
          .where(and(eq(note_index.site_id, site), eq(note_index.note_id, note)))
          .limit(1),
      );

      return held !== undefined && held.waits === null;
    },

    async take(site, notes, now) {
      if (notes.length === 0) return [];
      // One statement: of two reads of one page at once, one claims each row, so one message leaves.
      const rows = await run((db) =>
        db
          .update(done_notices)
          .set({ claimed_until: now + DONE_CLAIM_MS })
          .where(
            and(
              eq(done_notices.site_id, site),
              inArray(done_notices.note_id, [...new Set(notes)]),
              gte(done_notices.expires_at, now),
              or(isNull(done_notices.claimed_until), lt(done_notices.claimed_until, now)),
            ),
          )
          .returning(),
      );

      return rows.map((row) => ({
        site: row.site_id,
        note: row.note_id,
        ...(row.account_id === null ? {} : { account: row.account_id }),
        ...(row.email === null ? {} : { email: row.email }),
        ...(row.locale === null ? {} : { locale: row.locale }),
        expiresAt: row.expires_at,
      }));
    },

    async sent({ site, note }) {
      await run((db) =>
        db.delete(done_notices).where(and(eq(done_notices.site_id, site), eq(done_notices.note_id, note))),
      );
    },

    async release({ site, note }, retryAt) {
      await run((db) =>
        db
          .update(done_notices)
          .set({ claimed_until: retryAt ?? null })
          .where(and(eq(done_notices.site_id, site), eq(done_notices.note_id, note))),
      );
    },

    async sweep(now) {
      const gone = await run((db) =>
        db.delete(done_notices).where(lt(done_notices.expires_at, now)).returning({ note: done_notices.note_id }),
      );

      return gone.length;
    },
  };
}

/** Whether PostgreSQL refused a write for a foreign key: the row it names is gone. */
function isForeignKeyViolation(error: unknown): boolean {
  for (let cause = error; typeof cause === 'object' && cause !== null; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === '23503') return true;
  }

  return false;
}
