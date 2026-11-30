import type { AccountStore } from './accounts.ts';
import type { Funnel } from './analytics.ts';
import type { NoteIndex } from './notes-index.ts';

/**
 * The first note of a site (FRU-755): the step `first_note` of the funnel.
 *
 * The index takes every note planted (`record`). This wraps it: once a note is written, the site gets
 * the date of its first note (`sites.first_note_at`) if it has none, and the funnel gets its step.
 *
 * **The date is written on every worker**, the self-hosted ones too, and the funnel alone decides
 * whether anything is sent (`funnelOn`). A site of the Cloud that had its first note before the key
 * was set then counts nothing at its next note.
 *
 * **At most one write per site and per process.** This process remembers the sites it asked, so a
 * note after the first asks nothing of the database. A write that fails is said in the log, and the
 * note goes on: a step of the funnel is never worth a note that is not answered.
 */

/** At most so many sites remembered: past it, the set is emptied, as in `site-seen.ts`. */
const MAX_REMEMBERED = 10_000;

/** The sites that this process knows to have a first note. */
const asked = new Set<string>();

/** Forgets what this process asked: for a test that plays two processes. */
export function forgetFirstNotes(): void {
  asked.clear();
}

/** The index, with the date of the first note of each site written after `record`. */
export function countingFirstNotes(
  index: NoteIndex | undefined,
  accounts: Pick<AccountStore, 'markFirstNote'>,
  funnel: Funnel,
): NoteIndex | undefined {
  if (index === undefined) return undefined;

  return {
    ...index,
    async record(entries, now) {
      await index.record(entries, now);
      const sites = new Map(entries.map((entry) => [entry.site, entry] as const));
      for (const [site, entry] of sites) {
        if (asked.has(site)) continue;
        try {
          const first = await accounts.markFirstNote(site, now);
          if (asked.size >= MAX_REMEMBERED) asked.clear();
          asked.add(site);
          if (first) funnel.step({ event: 'first_note', workspace: entry.workspace, channel: entry.channel });
        } catch (error) {
          console.error(
            `[fruitback] the first note of a site was not written: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    },
  };
}
