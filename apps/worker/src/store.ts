import type { Note, NoteAnchor, NoteComment, NoteIssue, NoteStage, NoteViewport } from '@fruitback/shared';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import type { OutgoingFile } from './attachments.ts';

/**
 * Where a note is stored, behind one interface (FRU-29).
 *
 * The seam already existed and was not named: `app.ts` selected between `linear.ts` and
 * `linear-memory.ts` through a `Pick<typeof realLinear, 'createNoteIssue' | 'fetchNoteIssues'>`,
 * which is an interface discovered by accident. This is that interface written down, so a second
 * store — SQLite (FRU-31), GitHub Issues (FRU-32) — is an implementation rather than a rewrite.
 *
 * **What is deliberately not here: how to find the notes of a page.** Linear can filter server-side
 * with `description: { contains: <canonical url> }`, GitHub lists issues by label, a SQL store does a
 * `WHERE`, and a store with no search at all would have to walk everything. So `findForPage` states
 * the *intention* and each store picks its method. Exposing a `contains` filter would have made
 * Linear's trick the contract.
 */

/**
 * Upstream failed, and the widget should keep the note and retry.
 *
 * Named for the role, not the vendor: `app.ts` turns this into `502 store-unavailable`, and an error
 * code the widget reads is a promise we make to it — "this was not your fault" — which must not
 * change meaning when the store behind it does.
 */
export class StoreError extends Error {}

/**
 * The tracker refused the place of the client: the team or the project of its destination does not
 * exist there now, or the project is in another team (FRU-640). For example, somebody moved the
 * project to another team after the destination was written.
 *
 * Another try fails the same way. Only a person who changes the destination of the site can fix it.
 * The message is the tracker's: it goes to the log and the console, never to the page.
 */
export class PlaceUnavailable extends StoreError {}

/**
 * The site has no destination, and this worker keeps no task (`FRUITBACK_TASKS=off`, FRU-651).
 *
 * Another try fails the same way until a person gives the site a destination. The widget keeps the
 * note, as for any store that is down.
 */
export class NoDestination extends StoreError {}

/**
 * What a store hands back after planting a note.
 *
 * `url` is optional for the same reason it is on `NoteIssue`: a store may have no interface to open
 * (FRU-31). The widget does not read it — this travels in the `201` body, where an empty string
 * would be a URL the caller could follow to nowhere.
 */
export type CreatedIssue = { id: string; identifier: string; url?: string };

/**
 * FRU-750: the capture by default of a place, as `connectors.settings.capture` keeps it: joined or
 * not, and of the element or of the visible window.
 */
export type CaptureDefault = { join: boolean; area: 'element' | 'window' };

/**
 * What became of the files of a note (FRU-331), by their ids in transit, for a store that takes them.
 *
 * - `sent`: the tracker has the file. The worker removes it from the transit.
 * - `lost`: the note is written, and the tracker refused the file. The worker removes it too: the
 *   note is not sent again for it.
 * - `waiting`: a delivery carries the file later. It stays in transit until that delivery arrives.
 */
export type FilesAnswer = { sent: string[]; lost: string[]; waiting: string[] };

/** A note planted with its files. */
export type CreatedWithFiles = CreatedIssue & { files?: FilesAnswer };

/** What became of one note of a batch: its issue, or a store that did not keep it. */
export type BatchAnswer = { issue: CreatedIssue } | { error: 'store-unavailable' };

/**
 * What a store may remember of a batch from one attempt to the next (FRU-195). The worker holds it,
 * for the notes of the batch and the minutes a note is remembered; a store with no parent ignores it.
 *
 * Nothing here may throw: a memory that does not answer only costs the reuse of a parent.
 */
export type BatchMemory = {
  /** The parent an earlier attempt wrote for one of these notes. */
  parent(): Promise<string | undefined>;
  /** Remembers the parent of these notes. */
  keepParent(id: string): Promise<void>;
  /** Forgets it: the next attempt writes a new one. */
  forgetParent(): Promise<void>;
};

/** The read the worker asks for: every note on one page, for one client. */
export type NoteIssueQuery = { url: string; clientId: string | undefined };

/**
 * One note of one page, for one client (FRU-499): by the `id` of its issue (`by: 'issue'`), or by the
 * id the widget gave it (`by: 'note'`). A write reads the note it changes with this, and not the
 * whole page.
 */
export type NoteLookup = NoteIssueQuery & { id: string; by: 'issue' | 'note' };

export type NoteStore = {
  /** For `/health` and the boot log. Never for an error code — see `StoreError`. */
  readonly name: string;
  /**
   * The stages this store can report. Absent means every stage in `NOTE_STAGES`.
   *
   * `GET /feedback` sends this list, and the settings panel offers a filter only for these stages
   * (FRU-32). A filter for a stage that no pin can have does nothing.
   */
  readonly stages?: readonly NoteStage[];
  /**
   * The stages for one client, when they depend on it (FRU-188): a worker whose sites send to the
   * trackers of their workspaces reports the stages of the tracker of each site, not its own.
   * Absent: `stages`, for every client.
   */
  stagesFor?(client: ClientConfig | undefined): Promise<readonly NoteStage[] | undefined>;
  /**
   * What tells one tenant's answers from another's, for the read cache.
   *
   * The worker used to build its cache key from `routing.teamId`, which meant the read path knew
   * Linear routes by team. Only the store knows what identifies a tenant — a team for Linear, an
   * `owner/repo` for GitHub, nothing at all for a single-file SQLite — so it says so here and the
   * worker just uses the string.
   */
  scope(client: ClientConfig | undefined): string;
  /**
   * Plant one note. `files` are its attachments in transit (FRU-331), for a store that takes them
   * (`attachments`): the store sends them to its tracker, and says what became of each.
   *
   * A store throws `StoreError` when the note is not written: the files then stay in transit, and the
   * widget sends the note again. Once the note is written, a file that fails is `lost`, never a throw.
   */
  create(
    note: Note,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
    files?: readonly OutgoingFile[],
  ): Promise<CreatedWithFiles>;
  /**
   * `true` on a store that sends the files of a note to its tracker (FRU-331). Absent: it takes
   * none, as a store with no tracker (« Kept in Fruitback ») and GitHub, whose API takes no file.
   */
  readonly attachments?: true;
  /** Whether the store of this client takes files, for a store that routes by client. */
  attachmentsFor?(client: ClientConfig | undefined): Promise<boolean>;
  /**
   * FRU-750: the capture the composer of the extension joins by default to a note for this store,
   * as its connector sets it (« Join a capture by default »). Absent: the composer of before, which
   * joins the element. Only a store that takes files says it.
   */
  readonly capture?: CaptureDefault;
  /** The capture by default of the store of this client, for a store that routes by client. */
  captureFor?(client: ClientConfig | undefined): Promise<CaptureDefault | undefined>;
  /**
   * Plant several notes as one batch (FRU-124): a tracker groups them under one parent, and each
   * note is still its own issue, with its own state. One answer for each note, in order.
   *
   * It throws `StoreError` only when nothing was written. A store without it gets one `create` for
   * each note: `createAll` in `batch.ts`. `memory` is absent when the caller keeps none.
   */
  createBatch?(
    notes: readonly Note[],
    client: ClientConfig | undefined,
    policy: ClientPolicy,
    memory?: BatchMemory,
  ): Promise<BatchAnswer[]>;
  findForPage(query: NoteIssueQuery, client: ClientConfig | undefined, policy: ClientPolicy): Promise<NoteIssue[]>;
  /**
   * One note of a page (FRU-499): the issue that `findForPage` answers for this lookup, with the same
   * replies, or `undefined`. Absent: `findNote` below reads the whole page and picks the note. A store
   * that can read one row has it, and a write then reads one note and its newest replies only.
   */
  findNote?(lookup: NoteLookup, client: ClientConfig | undefined, policy: ClientPolicy): Promise<NoteIssue | undefined>;
  /**
   * Delete the notes that `which` selects, and the replies to them (FRU-85, FRU-111).
   *
   * Only a store that holds the rows itself has this. A tracker keeps the issues in the team's own
   * workspace, and the team deletes them there. `node server.mjs forget` refuses a store without it.
   */
  forget?(which: ForgetSelector, options: { dryRun: boolean }): Promise<ForgottenNote[]>;
  /**
   * Write a reply under one note (FRU-257), as the text of `replyText`, and answer it as a read will
   * show it. `undefined`: this store holds no such note for this client. Absent: this store takes no
   * reply. A tracker writes it under the identity of its key.
   */
  reply?(
    target: ReplyTarget,
    reply: NewReply,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
  ): Promise<NoteComment | undefined>;
  /**
   * Whether the store of this client takes a reply, for a store that routes by client. Absent: the
   * answer is whether `reply` is there.
   */
  repliesFor?(client: ClientConfig | undefined): Promise<boolean>;
  /**
   * The verdict of a person on a note that the team marked done (FRU-294), as a marked reply under
   * the note (`checkText`). `wrong` then reopens the note in this store. The answer is the reply
   * and the stage the note has now. `undefined`: this store holds no such note for this client.
   * Absent: this store takes no verdict. A store with `check` has `reply` too.
   */
  check?(
    target: ReplyTarget,
    check: NewCheck,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
  ): Promise<CheckAnswer | undefined>;
  /** Whether the store of this client takes a verdict, for a store that routes by client. */
  checksFor?(client: ClientConfig | undefined): Promise<boolean>;
  /**
   * Puts a note in a status of its site (FRU-367): `key` is the key of the status in the worker's
   * store, `null` for the built-in status of `stage`, and the note takes the stage of that status.
   * The answer is the stage of the note now, its stage before (`was`, read under the lock of the
   * write, FRU-468), and its page. `status-changed`: the status is gone or
   * hidden since the caller read it, and nothing is written. `undefined`: this store holds no such
   * note for this client. Absent: the status of a note is its tracker's, and changes there.
   *
   * `whileOpen` (FRU-707, a visitor on the note of another visitor): `status-changed` too when the note
   * is done or closed under the lock of the write, and nothing is written: a member closed it since the
   * caller read it.
   */
  setStatus?(
    target: ReplyTarget,
    status: { key: string | null; stage: NoteStage },
    client: ClientConfig | undefined,
    whileOpen?: true,
  ): Promise<{ stage: NoteStage; was: NoteStage; page: string } | 'status-changed' | undefined>;
  /** Whether the store of this client takes a status, for a store that routes by client. */
  statusesFor?(client: ClientConfig | undefined): Promise<boolean>;
  /**
   * The new text of a note, by its author (FRU-475, FRU-605). Only while the note is open (`new`,
   * `todo`, `progress`, `EDITABLE_STAGES`).
   *
   * - The worker's own store replaces the text, and writes a marked reply under it (`editText`), in
   *   one transaction, under the lock of the row: `not-open` when the note moved to done or closed
   *   since the caller read it, and nothing is written.
   * - A tracker writes the reply only, with the new text in it (`editText` with the text): the
   *   description of its issue is the team's, and is never written again. A read takes the text
   *   from the reply (`withEditedText`). The stage is the one the route read: a tracker has no lock.
   *
   * The answer is the note as a read will show it. `undefined`: this store holds no such note for
   * this client. Absent: this store takes no edit.
   */
  edit?(
    target: ReplyTarget,
    edit: NewEdit,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
  ): Promise<{ note: Note; comment: NoteComment } | 'not-open' | undefined>;
  /**
   * The author withdraws an open note (FRU-605): it goes to `closed`, with a marked reply under it
   * (`withdrawText`), and nothing is deleted. The worker's own store does both in one transaction,
   * under the lock of the row: `not-open` when the note was done or closed since the caller read it.
   * Linear writes the reply, then moves the issue to the first state of type `canceled` of its team.
   * GitHub writes the reply, then closes the issue as `not_planned` (FRU-628).
   * The answer is the reply and the stage of the note now. `undefined`: this store holds no such
   * note for this client. Absent: this store takes no withdrawal.
   */
  withdraw?(
    target: ReplyTarget,
    withdrawal: NewWithdrawal,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
  ): Promise<{ comment: NoteComment; stage: NoteStage } | 'not-open' | undefined>;
  /**
   * The author moves an open note to another element of its page (FRU-605): a new anchor and the
   * viewport it was chosen in. Taken where an edit is (`takesEdits`): the worker's own store replaces
   * them, under the lock of the row (`not-open` after a move to done); Linear writes a reply « Moved
   * the note » that holds them (`moveText(…, true)`), reads the stage again after it as for an edit,
   * and a read takes them from there (`withMovedAnchor`). The answer is the note as a read shows it.
   */
  move?(
    target: ReplyTarget,
    move: NewMove,
    client: ClientConfig | undefined,
    policy: ClientPolicy,
  ): Promise<{ note: Note; comment: NoteComment } | 'not-open' | undefined>;
  /** Whether the store of this client takes a withdrawal, for a store that routes by client. */
  withdrawalsFor?(client: ClientConfig | undefined): Promise<boolean>;
  /** Whether the store of this client takes an edit, for a store that routes by client. */
  editsFor?(client: ClientConfig | undefined, policy: Pick<ClientPolicy, 'showComments'>): Promise<boolean>;
  /**
   * The new text of an edit lives in its reply (FRU-605): a tracker. A read that does not show the
   * replies would show the text of before, so such a store takes no edit where the replies are hidden.
   */
  editsInReplies?: true;
  /**
   * The states of the tracker where this client's notes are (FRU-368), each with the stage the store
   * gives it: what the statuses of a site list for that source. Absent: the store has no states of
   * its own to say (the worker's store, GitHub, an address). It throws `StoreError` when the tracker
   * did not answer.
   */
  trackerStates?(client: ClientConfig | undefined): Promise<TrackerState[]>;
  /** The states of the store of this client, for a store that routes by client. `undefined`: none. */
  trackerStatesFor?(client: ClientConfig | undefined): Promise<TrackerState[] | undefined>;
};

/**
 * A state of a tracker (FRU-368): its id there, its name, the stage the store gives it (its type, or
 * an exception of its connector), and the colour the tracker draws it with, as `#rrggbb`.
 */
export type TrackerState = { id: string; name: string; stage: NoteStage; color?: string };

/** What a person says of a note that the team marked done (FRU-294). */
export type CheckVerdict = 'fixed' | 'wrong';

/** A verdict to write. Only a member gives one: the route refuses everybody else. */
export type NewCheck = {
  verdict: CheckVerdict;
  author: Extract<ReplyAuthor, { kind: 'member' }>;
  /** What the person typed with « Still wrong », if anything. */
  body?: string;
};

/** The marked reply that a verdict wrote, and the stage of the note after it. */
export type CheckAnswer = { comment: NoteComment; stage: NoteStage };

/**
 * Who writes a reply, as the worker knows it (FRU-257). A member is a session of the workspace of the
 * site, named by its account. A visitor is anybody else, and the name they typed is their word.
 */
export type ReplyAuthor =
  | { kind: 'member'; name: string; workspace: string }
  | { kind: 'visitor'; name?: string }
  /** An AI agent, by the name of its key (FRU-464). The member who made the key is not named. */
  | { kind: 'agent'; name: string };

/**
 * The note a reply goes under: the `id` of its issue, and the client whose note it must be.
 *
 * `identifier`: the identifier that the read gave the issue (FRU-628). GitHub writes under the number
 * of an issue (`#12`), and its REST API finds no issue by its `id`. The GitHub store checks that the
 * issue of that number has this `id` before it writes.
 */
export type ReplyTarget = { issue: string; clientId: string | undefined; identifier?: string };

/**
 * A new text for a note (FRU-475). Only its author gives one: the route refuses everybody else.
 * `note` and `identifier`: the note as the route read it, which a tracker answers with the new text,
 * and an address names in `note.edited` (FRU-605).
 */
export type NewEdit = {
  text: string;
  /** A member, or a visitor known by the key of their browser (FRU-701). */
  author: Extract<ReplyAuthor, { kind: 'member' | 'visitor' }>;
  note: Note;
  identifier: string;
};

/** A new place for a note, by its author (FRU-605): an element of the same page. */
export type NewMove = {
  author: Extract<ReplyAuthor, { kind: 'member' }>;
  anchor: NoteAnchor;
  viewport: NoteViewport;
  note: Note;
  identifier: string;
};

/**
 * A withdrawal of a note by its author (FRU-605). `note` and `identifier`: the note as the route read
 * it, which an address names in `note.withdrawn`.
 */
export type NewWithdrawal = {
  /** A member, or a visitor known by the key of their browser (FRU-702). */
  author: Extract<ReplyAuthor, { kind: 'member' | 'visitor' }>;
  note: Note;
  identifier: string;
};

/**
 * The stages where the author edits a note (FRU-605): open, before the team marks it done. A note
 * done waits for the verdict of its author (FRU-294), and a closed note says nothing more.
 */
export const EDITABLE_STAGES: ReadonlySet<NoteStage> = new Set(['new', 'todo', 'progress']);

/** A reply to write: what somebody typed, and who they are. */
export type NewReply = { body: string; author: ReplyAuthor };

/** Whether `issue` is the note that `lookup` names. */
export function isLookedUp(lookup: NoteLookup, issue: NoteIssue): boolean {
  return lookup.by === 'issue' ? issue.id === lookup.id : issue.note.id === lookup.id;
}

/**
 * The note that `lookup` names, read in the store (FRU-499): by `findNote` when the store has it,
 * else in the whole page. The first that matches, as `findForPage` orders them.
 */
export async function findNote(
  store: NoteStore,
  lookup: NoteLookup,
  client: ClientConfig | undefined,
  policy: ClientPolicy,
): Promise<NoteIssue | undefined> {
  if (store.findNote !== undefined) return store.findNote(lookup, client, policy);
  const { url, clientId } = lookup;

  return (await store.findForPage({ url, clientId }, client, policy)).find((issue) => isLookedUp(lookup, issue));
}

/** Whether a store takes the files of a note for this client (FRU-331). */
export async function takesAttachments(store: NoteStore, client: ClientConfig | undefined): Promise<boolean> {
  return store.attachmentsFor === undefined ? store.attachments === true : store.attachmentsFor(client);
}

/**
 * FRU-750: what the composer joins by default to a note of this client: `undefined` when the store
 * sets nothing, or takes no file (a capture would not be sent).
 */
export async function captureDefault(
  store: NoteStore,
  client: ClientConfig | undefined,
): Promise<CaptureDefault | undefined> {
  if (!(await takesAttachments(store, client))) return undefined;

  return store.captureFor === undefined ? store.capture : store.captureFor(client);
}

/** Whether a store takes a reply for this client. */
export async function takesReplies(store: NoteStore, client: ClientConfig | undefined): Promise<boolean> {
  return store.repliesFor === undefined ? store.reply !== undefined : store.repliesFor(client);
}

/** Whether a store sets the status of a note for this client (FRU-367): only the worker's own store does. */
export async function takesStatuses(store: NoteStore, client: ClientConfig | undefined): Promise<boolean> {
  return store.statusesFor === undefined ? store.setStatus !== undefined : store.statusesFor(client);
}

/** Whether a store edits the text of a note for this client (FRU-475, FRU-605). */
export async function takesEdits(
  store: NoteStore,
  client: ClientConfig | undefined,
  policy: Pick<ClientPolicy, 'showComments'>,
): Promise<boolean> {
  if (store.editsFor !== undefined) return store.editsFor(client, policy);

  return store.edit !== undefined && (store.editsInReplies !== true || policy.showComments);
}

/** Whether a store takes a withdrawal of a note for this client (FRU-605). */
export async function takesWithdrawals(store: NoteStore, client: ClientConfig | undefined): Promise<boolean> {
  return store.withdrawalsFor === undefined ? store.withdraw !== undefined : store.withdrawalsFor(client);
}

/**
 * Whether a store takes a verdict for this client (FRU-294): it has `check`, and it takes a reply
 * there. A store that hides its replies would write a verdict that no read shows.
 */
export async function takesChecks(store: NoteStore, client: ClientConfig | undefined): Promise<boolean> {
  if (store.checksFor !== undefined) return store.checksFor(client);

  return store.check !== undefined && (await takesReplies(store, client));
}

/**
 * Which notes to forget.
 *
 * An address and a name are what the reporter typed, so each one is a claim. An identifier names
 * one note, and it is what an operator uses after reading the list.
 */
export type ForgetSelector = { email: string } | { name: string } | { identifiers: readonly string[] };

/**
 * A note that `forget` found, as the operator reads it before it goes. `id` is the id the widget gave
 * it, which the index of the notes is keyed on.
 */
export type ForgottenNote = { identifier: string; id: string; createdAt: string; pageUrl: string; text: string };
