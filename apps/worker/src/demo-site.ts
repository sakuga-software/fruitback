import type { NoteIssue } from '@fruitback/shared';
import type { ClientConfig } from './clients.ts';

/**
 * The demo site of the landing (FRU-645): the shop « Acme roasters » of fruitback.com, where a visitor
 * leaves a real note and sees its pin. It is a site of a workspace of the instance, made in the console,
 * that anybody reads and writes on. `FRUITBACK_DEMO_SITE` names it, and two rules then hold for it
 * alone:
 *
 * - **Its notes go one hour after they are written** (`DEMO_NOTE_KEEP_MS`). The worker looks every
 *   `DEMO_SWEEP_MS` (`server.ts`), so a note lives between one hour and one hour and five minutes. Its
 *   notes are kept by Fruitback, with no tracker: they go whole, as the notes that the sweep of
 *   « Deleted notes » erases (`eraseNotes` of `deleted-notes-postgres.ts`).
 * - **A reader sees only the notes of their own browser there** (`onlyTheirs`): a visitor of the landing
 *   never reads what a stranger wrote. Nothing is shown to a reader the worker cannot name.
 *
 * A variable of the operator and not a setting of the site: no workspace can make one of its sites lose
 * its notes after an hour, and the demo needs no migration and no screen. The safeguards of the site
 * (« Notes per visitor », FRU-704) apply as on any other site. « On notes of others » is closed on it
 * whatever its row says (`closedToOthers`): a visitor must not act by its id on a note that the read
 * hides from them. « Hold new visitor notes » stays off by the hand of the operator: a held note shows
 * no pin, which is the demo.
 */

/** How long a note of the demo site lives: one hour, as the landing says. */
export const DEMO_NOTE_KEEP_MS = 60 * 60 * 1000;

/** How often the worker erases the notes of the demo site that are older than `DEMO_NOTE_KEEP_MS`. */
export const DEMO_SWEEP_MS = 5 * 60 * 1000;

/** The most notes one pass erases: the next pass takes the rest. */
export const DEMO_SWEEP_BATCH = 500;

/** The id of one site, as `newId` makes it (`site_…`) or as the worker of development names one. */
export const DEMO_SITE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type DemoNotes = {
  /**
   * Erases the notes of `site` written `DEMO_NOTE_KEEP_MS` before `now` or earlier, and its notes that
   * wait for a member that long. Answers how many, and the pages of the notes that went whole, whose
   * cached reads `sweepDemo` drops.
   */
  sweep(site: string, now: number): Promise<{ erased: number; pages: string[] }>;
};

/** Whether `site` is the demo site of this worker. */
export function isDemoSite(config: { demoSite?: string | undefined }, site: string | undefined): boolean {
  return site !== undefined && config.demoSite !== undefined && site === config.demoSite;
}

/**
 * The notes of a page of the demo site that this reader may see: those of their browser, or of their
 * account (`mine` of `notesOfReader`). Every note on any other site.
 */
export function onlyTheirs(demo: boolean, issues: NoteIssue[], mine: ReadonlySet<string>): NoteIssue[] {
  return demo ? issues.filter((issue) => mine.has(issue.note.id)) : issues;
}

/** What the read offers a visitor on the notes of others on the demo site: nothing (FRU-707). */
export const CLOSED_TO_OTHERS: { readonly edit: false; readonly withdraw: false; readonly status: false } = {
  edit: false,
  withdraw: false,
  status: false,
};

/**
 * The demo site as the routes read it: no right on the notes of others (FRU-707), whatever its row
 * says. `visitorMay(…, 'others')` then answers no on every route and in the read.
 */
export function closedToOthers(client: ClientConfig): ClientConfig {
  const { visitorOthers: _closed, ...rest } = client;

  return rest;
}
