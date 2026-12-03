import { and, eq, isNull, lte, notExists, sql } from 'drizzle-orm';
import { eraseNotes } from './deleted-notes-postgres.ts';
import { DEMO_NOTE_KEEP_MS, DEMO_SWEEP_BATCH, type DemoNotes } from './demo-site.ts';
import type { Database } from './postgres.ts';
import { migrated } from './postgres-migrate.ts';
import { connectors, held_notes, note_index, notes } from './postgres-schema.ts';

/** The notes of the demo site of the landing (FRU-645), in the database of the worker. */
export function createPostgresDemoNotes(database: Database): DemoNotes {
  return {
    async sweep(site, now) {
      await migrated(database);
      const before = now - DEMO_NOTE_KEEP_MS;

      return database.transaction(async (db) => {
        // The rows of the index of the hour gone, locked as the sweep of « Deleted notes » locks them. A
        // row of a tracker stays, erased: `erased_at` leaves it out of the next pass.
        const due = await db
          .select({
            site: note_index.site_id,
            note: note_index.note_id,
            place: note_index.place,
            kind: connectors.kind,
            reference: note_index.reference,
            page: note_index.page_url,
          })
          .from(note_index)
          .leftJoin(connectors, eq(connectors.id, note_index.connector_id))
          .where(and(eq(note_index.site_id, site), lte(note_index.created_at, before), isNull(note_index.erased_at)))
          .limit(DEMO_SWEEP_BATCH)
          .for('update', { of: note_index, skipLocked: true });
        const pages = due.length === 0 ? [] : await eraseNotes(db, due, now);
        // A note the worker kept that the index never took (its write failed after the note): it goes
        // too, by its site and its age, so that no text of a visitor outlives the hour. A note that the
        // index holds is left to `eraseNotes`, at this pass or the next: its row names it `FB-<id>`.
        const orphans = await db
          .delete(notes)
          .where(
            and(
              eq(notes.client_id, site),
              lte(notes.created_at, before),
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(note_index)
                  .where(and(eq(note_index.site_id, site), eq(note_index.reference, sql`'FB-' || ${notes.id}`))),
              ),
            ),
          )
          .returning({ page: notes.page_url });
        // A note that waits for a member, where the site holds them: it is text of a visitor too.
        const held = await db
          .delete(held_notes)
          .where(and(eq(held_notes.site_id, site), lte(held_notes.held_at, before)))
          .returning({ note: held_notes.note_id });

        return {
          erased: due.length + orphans.length + held.length,
          pages: [...new Set([...pages, ...orphans.map((row) => row.page)])],
        };
      });
    },
  };
}
