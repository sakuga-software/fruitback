import { json } from './http.ts';
import { MAX_ATTACHMENTS_PER_NOTE, NOTE_STAGES, type Note, type NoteIssue, parseNote } from '@fruitback/shared';
import { legacyAttachment, settleFiles, takeFiles } from './attachment-routes.ts';
import { attachmentIdsOf } from './attachments.ts';
import { SENT_TTL_MS, batchMemory, createAll, hold, release, sentKey } from './batch.ts';
import { MAX_BODY_BYTES, readBoundedText } from './bounded-body.ts';
import { cached } from './cache.ts';
import { type ClientConfig, type ClientPolicy, type ClientResolution, normalizeClientId } from './clients.ts';
import { type PlaceGoneReader, notePlaceGone, notePlaceWorks, placeGoneHelp, placeGoneResponse } from './place-gone.ts';
import { type Kv, KvError } from './kv.ts';
import {
  batchOffer,
  canonicalNote,
  canonicalizeRequestedPage,
  indexed,
  invalidatePages,
  noteEntry,
  optionalReporter,
  placeOf,
  placedAt,
  routingFailure,
  targetsOf,
  withoutTracker,
} from './note-helpers.ts';
import { type Channel, type NoteEntry, type NoteIndex, authorOf } from './notes-index.ts';
import { type DoneNoticeSeams, notifyToken, sendDoneNotices } from './done-notices.ts';
import { chargeRateLimit, checkVisitorNotes, maxBatch } from './rate-limit.ts';
import { checkedOf, markedAgent } from './reply-text.ts';
import type { CallerChecks, RequestContext, Served } from './request-context.ts';
import {
  type BatchAnswer,
  type CreatedIssue,
  type NoteStore,
  NoDestination,
  PlaceUnavailable,
  StoreError,
  captureDefault,
  takesAttachments,
  takesChecks,
  EDITABLE_STAGES,
  takesEdits,
  takesWithdrawals,
  takesReplies,
  takesStatuses,
} from './store.ts';
import { attachmentStoreFor, heldNotesFor } from './worker-stores.ts';
import { CLOSED_TO_OTHERS, isDemoSite, onlyTheirs } from './demo-site.ts';
import { OWN_SOURCE, type SiteStatus, envelopeStatuses, withoutTrackerStatus } from './site-statuses.ts';
import { trackerSourcesOf } from './tracker-states.ts';
import type { StageExceptions } from './linear.ts';
import { type AccountStore, can } from './accounts.ts';

/**
 * The routes of the notes of a page (FRU-374), out of `app.ts` so that a review reads them in one
 * file: `GET /feedback`, the read of the pins of a page, and `POST /feedback`, one note or a batch.
 * Every check of the caller stays in `app.ts`, which hands it over in `CallerChecks`, under the
 * names the routes call it by.
 */

/**
 * The read path: every note planted on one page, with the Linear state that gives the pin its
 * colour. This is what lets a client come back to the page and see their own notes again.
 */
export async function getFeedback(
  request: Request,
  config: Served,
  store: NoteStore,
  kv: Kv,
  corsHeaders: Record<string, string>,
  noteIndex: NoteIndex | undefined,
  context: RequestContext | undefined,
  checks: CallerChecks,
): Promise<Response> {
  const { routeFor, authorizeRead, writesHere, hidesTracker, notesOfReader, memberOf, seesTracker, signsNotes } =
    checks;
  const params = new URL(request.url).searchParams;
  const requested = params.get('url');
  if (requested === null || requested.trim() === '') {
    return json(400, { error: 'missing-url' }, corsHeaders);
  }

  const url = canonicalizeRequestedPage(requested);
  if (url === null) {
    return json(400, { error: 'invalid-url' }, corsHeaders);
  }

  // Normalised once, here, because this value does three jobs: it picks the route, it builds the
  // Linear label the filter matches on, and it keys the cache. Normalising for only one of them is
  // how a note becomes unreadable by the client that wrote it.
  const clientId = normalizeClientId(params.get('client'));
  const route = await routeFor(request, config, clientId);
  if (!route.ok) return routingFailure(route, corsHeaders);
  // FRU-721: the widget is on a page of this site, whether it may read its pins or not: the script is
  // installed. At most one write an hour; a write that fails costs the date, never the read.
  if (route.client?.workspace !== undefined && clientId !== undefined) {
    await checks.pageRead?.(request, route.policy, clientId, route.client.workspace, route.client.origins ?? []);
  }

  // **Before the cache, and that ordering is the guarantee.** The cached entry is per
  // (team, client, page) and holds the same answer for every entitled reader, so it is safe to
  // share — but only because an unauthorised caller is turned away here and never reaches the
  // lookup. Moving this below `cached` would serve a warm authenticated answer to an anonymous
  // request, which is the exact leak this ticket exists to close.
  const allowed = await authorizeRead(request, route.policy);
  if (!allowed.ok) {
    // FRU-330: the refusal of a read says whether a note would be refused too, so the widget of a
    // visitor offers none. Absent: the worker takes a note here.
    const closed = (await writesHere(request, route.policy)) ? {} : { canWrite: false };

    return json(401, { error: 'identity-required', reason: allowed.reason, ...closed }, corsHeaders);
  }

  try {
    // The store says what separates one tenant from another — a team for Linear, nothing extra for
    // the in-memory one. The client id is in the key regardless, so two clients reading the same URL
    // never share an entry even when they share a team.
    //
    // FRU-123: a site that can send to several places is read in each one, because a tracker finds
    // a note by where it is. Each place has its own entry: the scope of the store names it.
    const places = route.client?.destinations ?? [];
    const targets = targetsOf(route.client);
    const read = await readPage({
      store,
      kv,
      noteIndex,
      client: route.client,
      clientId,
      url,
      policy: route.policy,
      done: checks.done,
    });
    // FRU-702: a note its visitor deleted leaves the page, for every reader. The team keeps it, closed,
    // in its tracker and in the console.
    const all = await withoutRemoved(noteIndex, route.client?.workspace, clientId, read);
    // Asked at each request, after the cache, whose answer every reader of the page shares.
    const hidden = await hidesTracker(request, config, route.policy);
    // FRU-294: the notes of this reader, and the confirmation of each note done. Never in the cached
    // answer: `mine` is the reader's.
    // FRU-700: a visitor's browser is known by its key, and its notes are `mine` too.
    const reader = await notesOfReader(
      request,
      config,
      route.policy,
      route.client?.workspace,
      clientId,
      all,
      noteIndex,
    );
    const own = reader.notes;
    // FRU-645: on the demo site of the landing, a reader sees the notes of their own browser only, never
    // what a stranger wrote. A reader the worker cannot name sees none.
    const demo = isDemoSite(config, clientId);
    const shown = onlyTheirs(demo, all, own);
    // FRU-475: the reader may edit a note of theirs that is still open (FRU-605), on a site with one
    // place whose store takes an edit. The route decides again; this only says where to offer it.
    // FRU-701: a visitor known by their browser too, where the site lets its visitors edit.
    const byAccount = own.size > 0 && reader.by === 'account';
    // FRU-705: a browser that confirmed no address, on a site that asks for one, may do nothing yet.
    const visitorActs = own.size > 0 && reader.unconfirmed !== true;
    const mayEdit = byAccount || (visitorActs && checks.visitorMay(route.client, 'edit'));
    const editsHere = mayEdit && places.length < 2 && (await takesEdits(store, route.client, route.policy));
    // FRU-605: and withdraw it, where the store takes a withdrawal. The route decides again. FRU-702: a
    // visitor known by their browser too, where the site lets its visitors delete.
    const mayWithdraw = byAccount || (visitorActs && checks.visitorMay(route.client, 'withdraw'));
    const withdrawalsHere = mayWithdraw && places.length < 2 && (await takesWithdrawals(store, route.client));
    // FRU-718: and change the status of a note from its thread, with the rights of the route of a status.
    const setsStatus = await statusSetterOf(request, config, store, route.client, clientId, checks);
    // FRU-707: what a visitor may do to the open notes of other visitors, where the site opens it. The
    // routes decide again, note by note. FRU-645: never on the demo site, whatever its row says: the
    // read offers nothing there, and `clientNamed` gives the routes its client with no `visitorOthers`
    // (`closedToOthers`), so a visitor acts on no note of another by its id (Kentō #d16cfa).
    const onOthers = demo ? CLOSED_TO_OTHERS : await othersOffered(store, route.client, route.policy, reader, checks);
    // FRU-618: the notes an agent works on, and for a member of the team the address of its session.
    const agents = await agentsOf(
      request,
      config,
      context?.accounts,
      route.client?.workspace,
      clientId,
      checks,
      route.policy,
      shown.map((issue) => issue.identifier),
    );
    const issues: NoteIssue[] = shown.map((issue) => {
      const checked = issue.stage === 'done' ? checkedOf(issue.comments) : undefined;
      const mine = own.has(issue.note.id);
      // FRU-707: the open note of another visitor, for a visitor of a site that opens it.
      const theirs = reader.others?.has(issue.note.id) === true;
      const edits = (mine && editsHere) || (theirs && onOthers.edit);
      const agent = agents.sessions.get(issue.identifier);
      const marked = {
        ...issue,
        // An address the contract does not take (https only) is not given: the note would not parse.
        ...(agent === undefined ? {} : { agent: agents.team && HTTPS.test(agent) ? { url: agent } : {} }),
        ...(checked === undefined ? {} : { checked }),
        ...(mine ? { mine: true as const } : {}),
        ...(edits && EDITABLE_STAGES.has(issue.stage) ? { editable: true as const } : {}),
        // FRU-704: and an edit keeps the text of before, for the members of the site. FRU-707: always on
        // the note of another visitor.
        ...(edits && EDITABLE_STAGES.has(issue.stage) && (route.client?.keepNoteVersions === true || theirs)
          ? { versionsKept: true as const }
          : {}),
        ...(((mine && withdrawalsHere) || (theirs && onOthers.withdraw)) && EDITABLE_STAGES.has(issue.stage)
          ? { withdrawable: true as const }
          : {}),
        ...(setsStatus === 'every' || (setsStatus === 'own' && mine) || (theirs && onOthers.status)
          ? { canSetStatus: true as const }
          : {}),
      };

      return hidden ? withoutTrackerStatus(withoutTracker(marked, issue.note.id)) : marked;
    });

    // The stages of the trackers that answered, in the order of `NOTE_STAGES` (FRU-188). A site read in
    // several places can show a pin of each of them.
    const reported = await Promise.all(
      targets.map(async (target) => (await store.stagesFor?.(target)) ?? store.stages ?? NOTE_STAGES),
    );
    const stages = NOTE_STAGES.filter((stage) => reported.some((each) => each.includes(stage)));

    // FRU-366: the statuses of the site, which `status` on each note names. Asked at each request, and
    // never in the cached answer: a change in the console shows at the next read. A read that cannot
    // reach them keeps its pins, with the built-in statuses only, which draw each pin by its stage.
    // FRU-368: the states of the trackers of the site are statuses too, in the trackers' colours when
    // the site turned its switch on.
    // A reader the tracker is hidden from gets no id of the tracker (FRU-250): the statuses of the
    // worker's store only, and none of a tracker (heavy review of pull request 494).
    const [rows, trackers, trackerColours] = await Promise.all([
      statusesOfSite(context?.accounts, route.client?.workspace, clientId),
      hidden
        ? []
        : trackerSourcesOf(kv, store, route.client, (connector) => exceptionsOf(context?.accounts, connector)),
      trackerColoursOf(context?.accounts, route.client?.workspace, clientId),
    ]);
    const statuses = hidden
      ? envelopeStatuses(rows.filter((row) => row.source === OWN_SOURCE))
      : envelopeStatuses(rows, trackers, trackerColours);

    // WARNING: asked at each request, and never in the cached answer. The entry of the cache is
    // shared by everybody who may read the page, and the places are for a member only.
    // FRU-331: whether a note of this reader may carry files, for a reader who may send one (a
    // session of the workspace that reads this site). Asked at each request, like the places.
    const attaches =
      route.client?.workspace !== undefined &&
      clientId !== undefined &&
      (context?.attachments ?? attachmentStoreFor(config)) !== undefined &&
      (await memberOf(request, config, route.client.workspace, clientId)) !== undefined;
    const offered =
      places.length > 0 && (await seesTracker(request, config, route.policy))
        ? {
            destinations: await Promise.all(
              places.map(async (place) => ({
                id: place.id,
                ...(place.label === undefined ? {} : { label: place.label }),
                ...(attaches ? await filesOf(store, placedAt(route.client as ClientConfig, place)) : {}),
              })),
            ),
          }
        : {};

    return json(
      200,
      // `stages` does not depend on the page, so it is not in the cached answer.
      {
        url,
        issues,
        stages,
        statuses,
        ...offered,
        // Asked at each request like the places, and absent for a reader the worker cannot name.
        ...((await signsNotes(request, route.policy)) ? { identified: true } : {}),
        // FRU-706: a visitor the site signed, whose notes are theirs on every device. The widget shows
        // them as it shows a visitor known by their browser. Absent for anybody else.
        ...(await visitorWord(request, route.policy, clientId, checks)),
        // FRU-257: whether this reader may write a reply here. A reader of a site that not everybody
        // reads is one the worker let in above. Never in the cached answer: it is the reader's.
        ...(route.policy.showComments && (await takesReplies(store, route.client)) ? { canReply: true } : {}),
        // FRU-330: absent where this reader may leave a note, as on every worker of before.
        ...((await writesHere(request, route.policy)) ? {} : { canWrite: false }),
        // FRU-331: `false` says that the notes of this site stay in Fruitback, or go to a tracker that
        // takes no file: the widget offers no file and says why. Absent: this reader sends none.
        // FRU-750: and `capture`, the capture the composer joins by default for the first place.
        ...(attaches ? await filesOf(store, route.client) : {}),
        ...batchOffer(config),
      },
      // No browser cache, deliberately. The read cache above is what protects the Linear
      // quota; letting the browser hold a copy too only buys one saved request per page load, and
      // costs the widget the pin it planted a second ago — it re-reads and gets served its own
      // stale copy. The E2E suite found exactly that.
      { ...corsHeaders, 'Cache-Control': 'no-store' },
    );
  } catch (error) {
    if (error instanceof StoreError) {
      return json(502, { error: 'store-unavailable', message: error.message }, corsHeaders);
    }
    throw error;
  }
}

/**
 * What the read says of a visitor known another way than by their browser (FRU-706, FRU-705), for the
 * widget: `visitor: 'signed'`, a person the site signed; `visitor: 'email'`, a browser that confirmed an
 * address; `confirm: 'email'`, a browser that must confirm one before an edit or a deletion. Nothing
 * for anybody else.
 */
async function visitorWord(
  request: Request,
  policy: ClientPolicy,
  site: string | undefined,
  checks: CallerChecks,
): Promise<{ visitor?: 'signed' | 'email'; confirm?: 'email' }> {
  if (policy.visitorIdentity !== 'signed' && policy.visitorIdentity !== 'email') return {};
  const visitor = await checks.visitorOf(request, policy, site);
  if (visitor?.unconfirmed === true) return { confirm: 'email' };
  if (visitor?.by === 'signed' || visitor?.by === 'email') return { visitor: visitor.by };
  // No key yet, on a site that asks for an address: the widget asks before the first edit or deletion.
  return visitor === undefined && policy.visitorIdentity === 'email' && checks.asksEmail === true
    ? { confirm: 'email' }
    : {};
}

/**
 * The notes of a page without the ones a visitor deleted (FRU-702), as the index of the notes says.
 * An index that does not answer keeps every note: a pin shown closed is better than a read that fails.
 */
async function withoutRemoved(
  noteIndex: NoteIndex | undefined,
  workspace: string | undefined,
  site: string | undefined,
  issues: NoteIssue[],
): Promise<NoteIssue[]> {
  if (noteIndex === undefined || workspace === undefined || site === undefined || issues.length === 0) return issues;
  try {
    const removed = await noteIndex.removed(
      workspace,
      site,
      issues.map((issue) => issue.note.id),
    );

    return removed.size === 0 ? issues : issues.filter((issue) => !removed.has(issue.note.id));
  } catch (error) {
    console.error(
      `[fruitback] the index of the notes did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return issues;
  }
}

/**
 * The notes of one page as the store answers them, through the read cache (FRU-237): what `GET
 * /feedback` reads before it decides what this reader sees, and what `/mcp` reads (FRU-463). A read
 * that asked the store writes what it found in the index of the notes.
 *
 * A site that can send to several places is read in each one (FRU-123), and a note that comes back
 * twice is kept once.
 */
export async function readPage({
  store,
  kv,
  noteIndex,
  client,
  clientId,
  url,
  policy,
  done,
}: {
  store: NoteStore;
  kv: Kv;
  noteIndex: NoteIndex | undefined;
  client: ClientConfig | undefined;
  clientId: string | undefined;
  url: string;
  policy: ClientPolicy;
  /** Who to tell when a note is done (FRU-604). Absent: nobody is told by this read. */
  done?: DoneNoticeSeams;
}): Promise<NoteIssue[]> {
  // The store says what separates one tenant from another — a team for Linear, nothing extra for
  // the in-memory one. The client id is in the key regardless, so two clients reading the same URL
  // never share an entry even when they share a team.
  //
  // FRU-123: a site that can send to several places is read in each one, because a tracker finds
  // a note by where it is. Each place has its own entry: the scope of the store names it.
  const places = client?.destinations ?? [];
  const targets = client === undefined || places.length < 2 ? [client] : places.map((place) => placedAt(client, place));
  const found = await Promise.all(
    targets.map((target) => {
      const key = JSON.stringify([store.name, store.scope(target), clientId ?? null, url]);

      return cached(kv, url, key, async () => {
        const issues = await store.findForPage({ url, clientId }, target, policy);
        // FRU-237: what the store says now is the stage the index keeps. Only a read that asked the
        // store writes, so a page that many read costs one write for each answer of the cache.
        const workspace = client?.workspace;
        if (workspace !== undefined && clientId !== undefined) {
          // FRU-295: the verdicts are kept only where a person can give one, so that a fix to check
          // is always one that the person can confirm.
          const verdicts = policy.showComments && (await takesChecks(store, target));
          await indexed(noteIndex, (index) =>
            index.refresh(workspace, clientId, placeOf(target), issues, Date.now(), { verdicts }),
          );
          // FRU-604: the person who left a note now done is told, once. Not awaited: the provider of
          // the mail does not hold the read of the page, and `sendDoneNotices` never throws.
          if (done !== undefined) void sendDoneNotices(done, clientId, issues);
        }

        return issues;
      });
    }),
  );
  // Two places of one team are one read of the tracker, so a note can come back twice. A site
  // that is read in one place gets what its store answers, as it is: nothing there comes back
  // twice, and two notes can hold one note id.
  const seen = new Set<string>();
  const issues =
    found.length < 2
      ? found.flat()
      : found.flat().filter((issue) => !seen.has(issue.note.id) && seen.add(issue.note.id));

  // FRU-464: a reply of an agent says so, after the cache, from the line that the worker wrote.
  return issues.map((issue) =>
    issue.comments === undefined ? issue : { ...issue, comments: issue.comments.map(markedAgent) },
  );
}

/**
 * A note a member left waits for its stage done (FRU-604): its row names the account, never an
 * address. Only on a site that offers the e-mail (the caller asks `notifyDone`), and nothing is
 * written by a worker that cannot send. A failure costs the note nothing.
 */
async function watchForDone(done: DoneNoticeSeams, entries: readonly NoteEntry[], now: number): Promise<void> {
  const { notices } = done;
  if (notices === undefined || done.mailer === undefined) return;
  for (const entry of entries) {
    const account = entry.author.kind === 'member' ? entry.author.account : undefined;
    if (account === undefined) continue;
    await notices.watch({ site: entry.site, note: entry.note.id, account }, now).catch((error: unknown) => {
      console.error('[fruitback] could not keep who to tell when a note is done', error);
    });
  }
}

/**
 * The token a visitor gives an address with, for the note they just sent (FRU-604). Only for a note
 * of a visitor (a member is told at the address of their account; a reporter that the site signed is
 * nobody the worker can write to), by a worker that sends, and on a page of an origin of the site:
 * the link of the message opens that page.
 */
function notifyOffer(
  done: DoneNoticeSeams,
  config: Served,
  entry: NoteEntry,
  origins: readonly string[] | undefined,
  now: number,
): { token: string } | undefined {
  if (entry.author.kind !== 'visitor' || done.notices === undefined || done.mailer === undefined) return undefined;
  if (config.authSecret === undefined) return undefined;
  let origin: string;
  try {
    origin = new URL(entry.note.page.url).origin;
  } catch {
    return undefined;
  }
  if (origins === undefined || !origins.includes(origin)) return undefined;

  return { token: notifyToken(config.authSecret, entry.site, entry.note.id, now) };
}

/**
 * A note of a known person arrived (FRU-468): the trigger of its site calls its agent, when it is on
 * and waits for this moment. A note of a visitor calls nothing. `authorOf` is the reading of the index:
 * a member, or a reviewer the identity of the site verified.
 */
async function verifiedNoteArrived(
  config: Served,
  workspace: string,
  origin: string | undefined,
  site: string,
  note: Note,
  channel: Channel,
  issue: CreatedIssue,
): Promise<void> {
  await verifiedNotesArrived(config, workspace, origin, site, [{ note, issue }], channel);
}

/**
 * The notes of one send that arrived: one call of the trigger for all of them (FRU-608), and the one
 * guard of a single note, a note of a visitor starts nothing (FRU-468). The trigger itself, on or off
 * and its moment, is read by `requestAgent`, for one note and for a batch alike. The first note of a
 * known person names the call; a batch of two or more adds every one of them in `batch`.
 */
async function verifiedNotesArrived(
  config: Served,
  workspace: string,
  origin: string | undefined,
  site: string,
  arrived: readonly { note: Note; issue: CreatedIssue }[],
  channel: Channel,
): Promise<void> {
  const known = arrived.filter(({ note }) => authorOf(note, channel === 'extension').kind !== 'visitor');
  const [first] = known;
  if (config.requestAgent === undefined || first === undefined) return;
  await config.requestAgent({
    workspace,
    site,
    ...(origin === undefined ? {} : { origin }),
    identifier: first.issue.identifier,
    note: first.note.id,
    reason: 'verified-note',
    ...(known.length > 1
      ? { batch: known.map(({ note, issue }) => ({ identifier: issue.identifier, note: note.id })) }
      : {}),
  });
}

export async function postFeedback(
  request: Request,
  config: Served,
  store: NoteStore,
  kv: Kv,
  corsHeaders: Record<string, string>,
  clientIp: string,
  noteIndex: NoteIndex | undefined,
  /** Whether the session of the token still writes, read in the store (FRU-238). */
  stillWrites: () => Promise<boolean>,
  context: RequestContext | undefined,
  checks: CallerChecks,
): Promise<Response> {
  const { routeFor, attributionFor, endedSession, chosenPlace, writerIn, hidesTracker } = checks;
  // FRU-331: the files of the note, by their ids in transit. Read before the body: a bad list is
  // refused whatever the note says.
  const attachmentIds = attachmentIdsOf(new URL(request.url).searchParams.get('attachments'), MAX_ATTACHMENTS_PER_NOTE);
  if (attachmentIds === null) {
    return json(400, { error: 'invalid-attachments', max: MAX_ATTACHMENTS_PER_NOTE }, corsHeaders);
  }

  const body = await readBoundedText(request);
  if (body === null) {
    return json(413, { error: 'payload-too-large', maxBytes: MAX_BODY_BYTES }, corsHeaders);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return json(400, { error: 'invalid-json' }, corsHeaders);
  }

  // FRU-124: an array is a batch, an object is one note, as before.
  if (Array.isArray(payload)) {
    // A note with files goes alone: the files of a batch would have to say which note is theirs.
    if (attachmentIds.length > 0) return json(400, { error: 'attachments-in-batch' }, corsHeaders);
    return postBatch(
      request,
      config,
      store,
      kv,
      corsHeaders,
      clientIp,
      payload,
      noteIndex,
      stillWrites,
      checks,
      context,
    );
  }

  const parsed = parseNote(payload);
  if (!parsed.ok) {
    return json(400, { error: 'invalid-note', reason: parsed.reason }, corsHeaders);
  }

  const note = canonicalNote(parsed.note);
  const clientId = note.client?.id;

  const route = await routeFor(request, config, clientId);
  if (!route.ok) return routingFailure(route, corsHeaders);

  // Whose word the attribution is (FRU-9). The claimed reporter loses `verified` whatever it said,
  // and only a token this worker checked can put it back.
  const identity = await attributionFor(request, route.policy, note.reporter);
  if (!identity.ok) {
    return json(401, { error: identity.error, reason: identity.reason }, corsHeaders);
  }
  // A note signed by a session of an account is a write: the session is read again (FRU-238).
  const ended = identity.account ? await endedSession(stillWrites, corsHeaders) : undefined;
  if (ended !== undefined) return ended;

  const attributed = { ...note, ...optionalReporter(identity.reporter) };

  const target = await chosenPlace(request, config, route);
  if (target === null) return json(403, { error: 'destination-not-allowed' }, corsHeaders);
  // FRU-704: counted once the note is one the worker would take, before anything is written.
  const limited = identity.visitor
    ? await visitorLimit(request, kv, clientIp, route, clientId, checks, 1, corsHeaders)
    : undefined;
  if (limited !== undefined) return limited;
  // FRU-704: « Hold new visitor notes ». The note of a visitor waits for a member, and goes nowhere yet.
  // A visitor sends no file (`takeFiles` needs a session): a note that names one goes the way below,
  // which refuses it.
  if (identity.visitor && route.client?.holdVisitorNotes === true && attachmentIds.length === 0) {
    return heldAnswer(
      config,
      context,
      (await checks.visitorOf(request, route.policy, clientId))?.digest,
      route.client,
      clientId,
      [attributed],
      corsHeaders,
    );
  }

  try {
    // A note of before FRU-331, sent again, names its picture in its note: it goes with it while the
    // migration keeps it, and the note is never refused for it.
    const noteFiles = {
      files: context?.attachments ?? attachmentStoreFor(config),
      store,
      writer:
        context === undefined
          ? undefined
          : (workspace: string, site: string | undefined) => writerIn(request, config, context, workspace, site),
    };
    const workspaceOfNote = route.client?.workspace;
    const legacy = await legacyAttachment(noteFiles, target, workspaceOfNote, attributed, attachmentIds);
    const named = legacy?.id === undefined ? attachmentIds : [...attachmentIds, legacy.id];
    const taken =
      named.length === 0
        ? undefined
        : await takeFiles(noteFiles, target, workspaceOfNote, attributed.id, clientId, named);
    if (taken !== undefined && !taken.ok) return json(taken.status, taken.body, corsHeaders);
    const { files: answered, ...issue } = await store.create(
      attributed,
      target,
      route.policy,
      taken?.ok === true ? taken.files : undefined,
    );
    await notePlaceWorks(context?.accounts, clientId, target);
    // The tracker has the files, or refused them once the note was written: none stays in transit.
    // A file that a delivery carries later stays until that delivery arrives, or its transit ends.
    const filesOutcome = taken?.ok === true ? await settleFiles(taken.store, taken.files, answered) : undefined;
    await invalidatePages(kv, [attributed.page.url]);
    // FRU-604: the token a visitor gives an address with, for this note.
    let notify: { token: string } | undefined;
    const workspace = route.client?.workspace;
    if (workspace !== undefined && clientId !== undefined) {
      // FRU-700: the digest of the key of this browser, so that it knows this note as its own. FRU-706:
      // or of the person the site signed, so that every device of theirs knows it.
      const visitor = (await checks.visitorOf(request, route.policy, clientId))?.digest;
      const entry = noteEntry(workspace, clientId, attributed, identity.channel, target, issue, visitor);
      await indexed(noteIndex, (index) => index.record([entry], Date.now()));
      // FRU-604: only on a site that offers it (Mathieu, 2026-11-06), for a visitor and a member alike.
      if (route.client?.notifyDone === true) {
        await watchForDone(checks.done, [entry], Date.now());
        notify = notifyOffer(checks.done, config, entry, route.client.origins, Date.now());
      }
      await verifiedNoteArrived(
        config,
        workspace,
        route.client?.origins?.[0],
        clientId,
        attributed,
        identity.channel,
        issue,
      );
    }

    const hidden = await hidesTracker(request, config, route.policy);

    return json(
      201,
      {
        issue: hidden ? withoutTracker(issue, attributed.id) : issue,
        ...(filesOutcome === undefined ? {} : { attachments: filesOutcome }),
        ...(notify === undefined ? {} : { notify }),
        // The note named a picture that its place takes no file for: it goes without it, and says why.
        ...(legacy?.notTaken === undefined
          ? {}
          : { attachments: { sent: 0, lost: 0, waiting: 0, notTaken: legacy.notTaken } }),
      },
      corsHeaders,
    );
  } catch (error) {
    if (error instanceof PlaceUnavailable) {
      await notePlaceGone(context?.accounts, clientId, target, error);
      const help = await placeGoneHelpFor(request, config, checks, route, clientId, attributed.env?.locale);

      return placeGoneResponse(help, corsHeaders);
    }
    // FRU-651: no destination on a worker that keeps no task. A 502, so the widget keeps the note.
    if (error instanceof NoDestination) {
      return json(502, { error: 'no-destination', message: error.message }, corsHeaders);
    }
    if (error instanceof StoreError) {
      console.error(`[fruitback] a note of site ${clientId ?? '-'} was not kept: ${error.message}`);
      // Upstream failed, not the caller: 502 tells the widget to keep the note and retry.
      return json(502, { error: 'store-unavailable', message: error.message }, corsHeaders);
    }
    throw error;
  }
}

/**
 * What a note of this client takes of files, for a reader who may send some (FRU-331): `canAttach`,
 * and FRU-750 `capture`, the capture the composer of the extension joins by default, when the
 * connector of the place sets one. Absent: the composer of before, which joins the element. A widget
 * of before ignores the field.
 */
async function filesOf(
  store: NoteStore,
  client: ClientConfig | undefined,
): Promise<{ canAttach: boolean; capture?: { join: boolean; area: 'element' | 'window' } }> {
  const capture = await captureDefault(store, client);

  return { canAttach: await takesAttachments(store, client), ...(capture === undefined ? {} : { capture }) };
}

/**
 * The refusal of a visitor over the notes of the hour of their site (FRU-704), or `undefined` when
 * the notes may go. The route calls it for a visitor only, as `attributionFor` names one: a caller
 * with no token. A session of a member and a token that the site signed were verified and are not
 * counted; a token that does not verify was refused with `401` before. A site that says no `visitorNotesPerHour` (« No limit », a site of
 * members, a client of `FRUITBACK_CLIENTS`) counts nothing. `429 visitor-limit` names the limit, so
 * the widget says how long to wait; a `Kv` that does not answer is the `503` of every limiter.
 */
async function visitorLimit(
  request: Request,
  kv: Kv,
  clientIp: string,
  route: Extract<ClientResolution, { ok: true }>,
  clientId: string | undefined,
  checks: CallerChecks,
  amount: number,
  corsHeaders: Record<string, string>,
): Promise<Response | undefined> {
  const perHour = route.client?.visitorNotesPerHour;
  if (perHour === undefined || clientId === undefined) return undefined;
  // FRU-706: a visitor the site signed is counted by their digest, on every device.
  const visitor = (await checks.visitorOf(request, route.policy, clientId))?.digest;
  try {
    if (await checkVisitorNotes(kv, { site: clientId, visitor, clientIp, perHour, amount })) return undefined;
  } catch (error) {
    if (!(error instanceof KvError)) throw error;
    console.error(`[fruitback] rate limit unavailable: ${error.message}`);

    return json(503, { error: 'limiter-unavailable' }, corsHeaders);
  }

  return json(429, { error: 'visitor-limit', perHour }, corsHeaders);
}

/**
 * Keeps the notes of a visitor for a member (FRU-704), and answers `202` with `held: true`: the note is
 * kept, and is not in the tracker yet. One note answers `{ held, id }`, a batch `{ results }` with each
 * id held. A database that does not answer is `502 store-unavailable`, so the widget keeps the text and
 * tries again; a note held already answers `202` again.
 */
async function heldAnswer(
  config: Served,
  context: RequestContext | undefined,
  visitor: string | undefined,
  client: ClientConfig,
  clientId: string | undefined,
  notes: readonly Note[],
  corsHeaders: Record<string, string>,
  batch = false,
): Promise<Response> {
  const held = context?.heldNotes ?? heldNotesFor(config);
  const workspace = client.workspace;
  if (held === undefined || workspace === undefined || clientId === undefined) {
    return json(502, { error: 'store-unavailable' }, corsHeaders);
  }
  const now = Date.now();
  try {
    for (const note of notes) {
      await held.hold({ site: clientId, workspace, note, ...(visitor === undefined ? {} : { visitor }), heldAt: now });
    }
  } catch (error) {
    console.error(`[fruitback] a note of site ${clientId} was not held: ${String(error)}`);

    return json(502, { error: 'store-unavailable' }, corsHeaders);
  }

  return batch
    ? json(202, { results: notes.map((note) => ({ id: note.id, held: true })) }, corsHeaders)
    : json(202, { held: true, id: notes[0]?.id }, corsHeaders);
}

/** The help of a `502 destination-unavailable` for the author of this request (FRU-640). */
async function placeGoneHelpFor(
  request: Request,
  config: Served,
  checks: CallerChecks,
  route: Extract<ClientResolution, { ok: true }>,
  site: string | undefined,
  locale: string | undefined,
): Promise<{ help: string; for: PlaceGoneReader }> {
  const member = await checks.seesTracker(request, config, route.policy).catch(() => false);

  return placeGoneHelp({
    reader: member ? 'member' : 'visitor',
    consoleUrl: config.consoleUrl,
    workspace: route.client?.workspace,
    site,
    locale: locale ?? route.policy.locale,
  });
}

/**
 * Several notes in one request (FRU-124): `POST /feedback` with an array of notes.
 *
 * - Every note is read before anything is written: one that is not a note refuses the batch.
 * - The request passed the limiter for one. The N − 1 others are counted here, before any write:
 *   over the limit, `429`, and nothing is written.
 * - One client for the whole batch, one identity, one place (`?destination=`).
 * - A note kept in the last minutes answers its issue again and is not planted twice: its id is the
 *   key (`note.id` « dedupes retries »). That is what a widget sends again after a partial failure.
 *   A note that another request is planting now is answered as not kept, and is not planted here.
 * - One answer for each note, in order: `201` when every one was kept, `207` when some were, `502`
 *   when none was. The widget keeps the ones that were not as drafts.
 */
async function postBatch(
  request: Request,
  config: Served,
  store: NoteStore,
  kv: Kv,
  corsHeaders: Record<string, string>,
  clientIp: string,
  payload: unknown[],
  noteIndex: NoteIndex | undefined,
  stillWrites: () => Promise<boolean>,
  checks: CallerChecks,
  context: RequestContext | undefined,
): Promise<Response> {
  const { routeFor, attributionFor, endedSession, chosenPlace, hidesTracker } = checks;
  const max = maxBatch(config.rateLimitPerMinute);
  if (payload.length === 0 || payload.length > max) {
    return json(400, { error: 'invalid-batch', max }, corsHeaders);
  }

  const notes: Note[] = [];
  for (const [index, each] of payload.entries()) {
    const parsed = parseNote(each);
    if (!parsed.ok) return json(400, { error: 'invalid-note', index, reason: parsed.reason }, corsHeaders);
    notes.push(canonicalNote(parsed.note));
  }
  if (new Set(notes.map((note) => note.id)).size !== notes.length) {
    return json(400, { error: 'invalid-batch', reason: 'the same note twice', max }, corsHeaders);
  }
  const clientId = notes[0]?.client?.id;
  if (!notes.every((note) => note.client?.id === clientId)) {
    return json(400, { error: 'invalid-batch', reason: 'one client for the whole batch', max }, corsHeaders);
  }

  let allowed: boolean;
  try {
    allowed = await chargeRateLimit(kv, clientIp, notes.length - 1, { limit: config.rateLimitPerMinute });
  } catch (error) {
    if (!(error instanceof KvError)) throw error;
    console.error(`[fruitback] rate limit unavailable: ${error.message}`);

    return json(503, { error: 'limiter-unavailable' }, corsHeaders);
  }
  if (!allowed) return json(429, { error: 'rate-limited' }, corsHeaders);

  const route = await routeFor(request, config, clientId);
  if (!route.ok) return routingFailure(route, corsHeaders);

  // One request is one caller: the identity is checked once, and written on every note it signs.
  const attributed: Note[] = [];
  let channel: Channel = 'script';
  let account = false;
  let visitor = false;
  for (const note of notes) {
    const identity = await attributionFor(request, route.policy, note.reporter);
    if (!identity.ok) return json(401, { error: identity.error, reason: identity.reason }, corsHeaders);
    attributed.push({ ...note, ...optionalReporter(identity.reporter) });
    channel = identity.channel;
    account = identity.account;
    visitor = identity.visitor;
  }
  // Once for the request, as the token is one (FRU-238).
  const ended = account ? await endedSession(stillWrites, corsHeaders) : undefined;
  if (ended !== undefined) return ended;

  const target = await chosenPlace(request, config, route);
  if (target === null) return json(403, { error: 'destination-not-allowed' }, corsHeaders);
  // The notes kept by an earlier attempt are answered from the `Kv`, and only the others are sent.
  const known = await Promise.all(
    attributed.map(async (note) => {
      try {
        const kept = await kv.get(sentKey(clientId, note.id));

        return kept === undefined ? undefined : (JSON.parse(kept) as CreatedIssue);
      } catch {
        // A `Kv` that does not answer only loses the protection against a second copy.
        return undefined;
      }
    }),
  );
  // A note that is not kept yet is taken for this request. One that another request holds is not
  // sent from here: it is answered as not kept, and the next attempt reads what became of it.
  const held = await Promise.all(
    attributed.map((note, index) => (known[index] === undefined ? hold(kv, clientId, note.id) : false)),
  );
  const fresh = attributed.filter((_, index) => held[index]);
  // FRU-704: the notes this request holds, and so may plant, count, before anything is written. A batch
  // sent again counts only what no earlier attempt kept, and a note another request holds counts there
  // (reviews of #984). Refused, the holds are given back at once.
  const limited =
    visitor && fresh.length > 0
      ? await visitorLimit(request, kv, clientIp, route, clientId, checks, fresh.length, corsHeaders)
      : undefined;
  if (limited !== undefined) {
    await Promise.all(fresh.map((note) => release(kv, clientId, note.id)));

    return limited;
  }
  // FRU-704: a batch of a visitor on a site that holds their notes waits for a member, whole. A note
  // held already is not held twice: its site and its id are the key. The locks of the Kv go at once.
  if (visitor && route.client?.holdVisitorNotes === true) {
    const answer = await heldAnswer(
      config,
      context,
      (await checks.visitorOf(request, route.policy, clientId))?.digest,
      route.client,
      clientId,
      fresh,
      corsHeaders,
      true,
    );
    await Promise.all(fresh.map((note) => release(kv, clientId, note.id)));

    return answer;
  }

  let planted: BatchAnswer[] = [];
  let gone: PlaceUnavailable | undefined;
  try {
    if (fresh.length > 0) {
      planted = await createAll(store, fresh, target, route.policy, batchMemory(kv, store, clientId, target, fresh));
      await notePlaceWorks(context?.accounts, clientId, target);
    }
  } catch (error) {
    if (error instanceof PlaceUnavailable) {
      gone = error;
      await notePlaceGone(context?.accounts, clientId, target, error);
    } else if (error instanceof StoreError) {
      console.error(`[fruitback] a batch of site ${clientId ?? '-'} was not kept: ${error.message}`);
    }
    if (!(error instanceof StoreError)) {
      // An error nobody expected answers `500`. The notes are given back first: the next attempt
      // must not wait for the hold to end.
      await Promise.all(fresh.map((note) => release(kv, clientId, note.id)));
      throw error;
    }
    // Nothing of this attempt was kept. A note of an earlier one still answers its issue.
    planted = fresh.map(() => ({ error: 'store-unavailable' }) as const);
  }

  let next = 0;
  const results = attributed.map((note, index) => {
    const issue = known[index];
    if (issue !== undefined) return { id: note.id, issue };
    const answer: BatchAnswer = held[index] ? (planted[next++] as BatchAnswer) : { error: 'store-unavailable' };

    return { id: note.id, ...answer };
  });
  await Promise.all(
    results.flatMap((result, index) => (held[index] && 'error' in result ? [release(kv, clientId, result.id)] : [])),
  );

  // WARNING: a `Kv` that does not take this write loses the ten minutes, not the note. The note is
  // kept and answered; only its trace is missing. Its hold is not given back, so a second attempt in
  // the next minute is answered « not kept » and plants nothing. After that minute, a widget that
  // sends the whole batch again would plant it twice: a widget sends again only the notes that were
  // answered as not kept. The memory `Kv` of this process does not refuse a write.
  await Promise.all(
    results.flatMap((result) =>
      'issue' in result
        ? [kv.set(sentKey(clientId, result.id), JSON.stringify(result.issue), SENT_TTL_MS).catch(() => undefined)]
        : [],
    ),
  );
  const kept = results.filter((result) => 'issue' in result);
  // FRU-237: the notes this request planted. One kept by an earlier attempt is in the index already.
  const workspace = route.client?.workspace;
  if (workspace !== undefined && clientId !== undefined) {
    // FRU-700: one browser for the whole batch, as one identity.
    const visitor = (await checks.visitorOf(request, route.policy, clientId))?.digest;
    const entries = attributed.flatMap((note, index) => {
      const result = results[index];
      const issue = result !== undefined && 'issue' in result ? result.issue : undefined;

      return held[index] && issue !== undefined
        ? [noteEntry(workspace, clientId, note, channel, target, issue, visitor)]
        : [];
    });
    await indexed(noteIndex, (index) => index.record(entries, Date.now()));
    // FRU-604: a member is told when each note is done. A batch offers a visitor no address: it asks
    // after one note sent, and the widget keeps a batch for a reader it may write for later.
    if (route.client?.notifyDone === true) await watchForDone(checks.done, entries, Date.now());
    // FRU-608: a batch is one send, so it starts the agent once, with every note of it that arrived.
    const arrived = attributed.flatMap((note, index) => {
      const result = results[index];

      return held[index] && result !== undefined && 'issue' in result && result.issue !== undefined
        ? [{ note, issue: result.issue }]
        : [];
    });
    await verifiedNotesArrived(config, workspace, route.client?.origins?.[0], clientId, arrived, channel);
  }
  await invalidatePages(
    kv,
    attributed.filter((_, index) => 'issue' in (results[index] as object)).map((note) => note.page.url),
  );

  // A guest gets no reference of the tracker (FRU-250).
  const answered = (await hidesTracker(request, config, route.policy))
    ? results.map((result) =>
        'issue' in result && result.issue !== undefined
          ? { ...result, issue: withoutTracker(result.issue, result.id) }
          : result,
      )
    : results;
  if (kept.length === 0 && gone !== undefined) {
    const help = await placeGoneHelpFor(request, config, checks, route, clientId, attributed[0]?.env?.locale);

    return placeGoneResponse(help, corsHeaders, { results: answered });
  }
  if (kept.length === 0) return json(502, { error: 'store-unavailable', results: answered }, corsHeaders);

  return json(kept.length === results.length ? 201 : 207, { results: answered }, corsHeaders);
}

/** The address of a session that the read gives, as `noteIssueSchema` takes it (FRU-618). */
const HTTPS = /^https:\/\/\S+$/u;

/**
 * The notes of a site an agent works on (FRU-618): the identifiers that a session of a routine names,
 * with the address of the newest session of each. `team`: the reader may see that address, a member
 * of the workspace who sees the tracker. A reviewer, a guest and a visitor are told only that an agent
 * works on it: the session is the team's, and they could not open it.
 *
 * WARNING: asked at each request, after the cache, as `mine`. The cached answer is shared by every
 * reader of the page, and the address is for a member only. A store that does not answer says
 * nothing: no line is better than a read that fails.
 */
async function agentsOf(
  request: Request,
  config: Served,
  accounts: AccountStore | undefined,
  workspace: string | undefined,
  site: string | undefined,
  checks: CallerChecks,
  policy: ClientPolicy,
  identifiers: readonly string[],
): Promise<{ sessions: Map<string, string>; team: boolean }> {
  const sessions = new Map<string, string>();
  if (accounts === undefined || workspace === undefined || site === undefined || identifiers.length === 0) {
    return { sessions, team: false };
  }
  try {
    // Newest first: the first session that names a note is its newest.
    for (const session of await accounts.agentSessionsOfSite(workspace, site, identifiers)) {
      for (const identifier of session.identifiers)
        if (!sessions.has(identifier)) sessions.set(identifier, session.url);
    }
  } catch (error) {
    console.error('[fruitback] the sessions of the agents of a site were not read', error);

    return { sessions, team: false };
  }
  if (sessions.size === 0) return { sessions, team: false };
  const team =
    (await checks.memberOf(request, config, workspace, site)) !== undefined &&
    (await checks.seesTracker(request, config, policy));

  return { sessions, team };
}

/**
 * Who may change the status of the notes of this read from their thread (FRU-718), with the rights of
 * `POST /feedback/<id>/status` (FRU-367): `every` note for a member whose role manages the sites, the
 * notes they left (`own`) for any other person whose session reads this site, and `none` for everybody
 * else: a visitor, a token of a site, a guest on a site not shared with them. Only where the store of
 * the site keeps statuses (the worker's own store, or an address), on a site with one place.
 *
 * Only where the thread offers the menu: the route reads the session again in the store, and decides.
 * So this reads none: `memberOf` checks the token and the reach, and a reader with no token costs no
 * query. A store that does not answer costs the menu, never the read.
 *
 * WARNING: asked at each request, after the cache, as `mine`.
 */
async function statusSetterOf(
  request: Request,
  config: Served,
  store: NoteStore,
  client: ClientConfig | undefined,
  site: string | undefined,
  checks: CallerChecks,
): Promise<'every' | 'own' | 'none'> {
  const workspace = client?.workspace;
  // `reachIn` of the served configuration, as `memberOf` reads it: the transport of a server hands the
  // read no store of the accounts (`context.accounts` is a seam of the tests).
  const { reachIn } = config;
  if (reachIn === undefined || workspace === undefined || site === undefined) return 'none';
  if ((client?.destinations?.length ?? 0) > 1) return 'none';
  try {
    const account = await checks.memberOf(request, config, workspace, site);
    if (account === undefined) return 'none';
    if (!(await takesStatuses(store, client))) return 'none';
    const reach = await reachIn(workspace, account);

    return reach !== undefined && can(reach.role, 'manage-sites') ? 'every' : 'own';
  } catch (error) {
    console.error(
      `[fruitback] who may change a status was not read: ${error instanceof Error ? error.message : String(error)}`,
    );

    return 'none';
  }
}

/**
 * What a visitor may do to the open notes of other visitors on this site (FRU-707), as the read offers
 * it: « On notes of others » of the site, on a site with one place whose store takes it. Nothing for a
 * member (a session), for a reader the worker does not know, and for a browser that has not confirmed
 * the address the site asks for (FRU-705). The routes decide again: this only says where to offer it.
 */
async function othersOffered(
  store: NoteStore,
  client: ClientConfig | undefined,
  policy: ClientPolicy,
  reader: { others?: Set<string>; by?: string; unconfirmed?: true },
  checks: CallerChecks,
): Promise<{ edit: boolean; withdraw: boolean; status: boolean }> {
  const none = { edit: false, withdraw: false, status: false };
  if (reader.others === undefined || reader.others.size === 0 || reader.unconfirmed === true) return none;
  if ((client?.destinations?.length ?? 0) > 1) return none;
  const may = (action: 'edit' | 'withdraw' | 'status') => checks.visitorMay(client, action, 'others');

  return {
    edit: may('edit') && (await takesEdits(store, client, policy)),
    withdraw: may('withdraw') && (await takesWithdrawals(store, client)),
    status: may('status') && (await takesStatuses(store, client)),
  };
}

/** The stages a connector gives some states (FRU-102), read at this request. None when it cannot say. */
async function exceptionsOf(accounts: AccountStore | undefined, connector: string): Promise<StageExceptions> {
  if (accounts === undefined) return {};
  try {
    return (await accounts.sealedKey(connector))?.settings.stages ?? {};
  } catch (error) {
    console.error(
      `[fruitback] the settings of a connector did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return {};
  }
}

/** Whether a site draws its tracker's states in the tracker's colours (FRU-368). Off when it cannot say. */
async function trackerColoursOf(
  accounts: AccountStore | undefined,
  workspace: string | undefined,
  site: string | undefined,
): Promise<boolean> {
  if (accounts === undefined || workspace === undefined || site === undefined) return false;
  try {
    return (await accounts.siteTrackerColours(workspace, site)) === true;
  } catch (error) {
    console.error(
      `[fruitback] the colours of a site did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return false;
  }
}

/** The rows of the statuses of a site of a workspace, or none: a site of the environment has no row. */
async function statusesOfSite(
  accounts: AccountStore | undefined,
  workspace: string | undefined,
  site: string | undefined,
): Promise<SiteStatus[]> {
  if (accounts === undefined || workspace === undefined || site === undefined) return [];
  try {
    return (await accounts.siteStatuses(workspace, site)) ?? [];
  } catch (error) {
    console.error(
      `[fruitback] the statuses of a site did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return [];
  }
}

/** What became of a held note a member approved (FRU-704). */
export type HeldSent =
  | { ok: true; issue: CreatedIssue }
  /** The site no longer takes notes, or holds none of this id: nothing is sent. */
  | { ok: false; reason: 'site-gone' }
  /** The place or its tracker refused or did not answer: the note waits again. */
  | { ok: false; reason: 'place-gone' | 'store-unavailable' | 'no-destination' };

/**
 * Sends a note that waited for a member to its place (FRU-704), as `postFeedback` would have sent it
 * at once: the first place of the site, its index row with the digest of the visitor's browser, the
 * place marked as working, the cache of its page dropped. The route of the console takes the note out
 * of the queue first, and puts it back when this answers a failure of the place.
 *
 * No e-mail of a note done is offered: that question is asked in the browser of the visitor, right
 * after the note, and the visitor left long ago. An agent is not started either, as for any note of
 * a visitor (`verifiedNotesArrived`).
 */
export async function sendHeldNote(
  seams: {
    store: NoteStore;
    kv: Kv;
    noteIndex: NoteIndex | undefined;
    accounts: AccountStore | undefined;
    route: ClientResolution;
  },
  held: { site: string; workspace: string; note: Note; visitor?: string },
): Promise<HeldSent> {
  const { store, kv, noteIndex, accounts, route } = seams;
  if (!route.ok || route.client === undefined || route.client.workspace !== held.workspace) {
    return { ok: false, reason: 'site-gone' };
  }
  const target = route.client;
  try {
    const { files: _files, ...issue } = await store.create(held.note, target, route.policy);
    await notePlaceWorks(accounts, held.site, target);
    await invalidatePages(kv, [held.note.page.url]);
    const entry = noteEntry(held.workspace, held.site, held.note, 'script', target, issue, held.visitor);
    await indexed(noteIndex, (index) => index.record([entry], Date.now()));

    return { ok: true, issue };
  } catch (error) {
    if (error instanceof PlaceUnavailable) {
      await notePlaceGone(accounts, held.site, target, error);

      return { ok: false, reason: 'place-gone' };
    }
    if (error instanceof NoDestination) return { ok: false, reason: 'no-destination' };
    if (error instanceof StoreError) return { ok: false, reason: 'store-unavailable' };
    throw error;
  }
}
