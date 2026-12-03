import type { NoteIssue, NoteReporter } from '@fruitback/shared';
import type { Auth } from './auth.ts';
import { type ClientConfig, type ClientMap, type ClientPolicy, type ClientResolution } from './clients.ts';
import type { AccountStore, Reach, Role } from './accounts.ts';
import { type AgentRequest, requestAgent } from './agent-triggers.ts';
import type { AttachmentStore } from './attachments.ts';
import type { ConnectStore } from './connect.ts';
import type { Funnel } from './analytics.ts';
import type { GithubApp } from './github-connector.ts';
import type { TxtResolver } from './domain-proof.ts';
import type { WorkerConfig } from './env.ts';
import type { IdentityResult } from './identity.ts';
import type { InstanceAdminReads } from './instance-admin.ts';
import type { Kv } from './kv.ts';
import { seen } from './last-seen.ts';
import { closedToOthers, isDemoSite } from './demo-site.ts';
import type { Mailer } from './mail.ts';
import type { DoneNoticeSeams, DoneNotices } from './done-notices.ts';
import type { HeldNotes } from './held-notes.ts';
import type { VisitorAddresses } from './visitor-addresses.ts';
import type { NoteVersions } from './note-versions.ts';
import type { DeletedNotes } from './deleted-notes.ts';
import type { Channel, NoteIndex } from './notes-index.ts';
import type { SessionIdentity, SessionStore } from './session.ts';
import type { Release } from './release.ts';
import type { ReplyAuthor, NoteStore } from './store.ts';
import type { VisitorAction, VisitorNoteOwner } from './visitor-key.ts';

/**
 * What one request of `app.ts` reads, out of `app.ts` so that each module of routes names it
 * (FRU-363): what the transport knows (`RequestContext`), the configuration as the request reads it
 * (`Served`), and a token as a route checks it (`Verified`).
 */

/** What the transport knows and the request itself cannot say. */
export type RequestContext = {
  /** Already resolved against the trusted proxy chain — see `resolveClientIp`. */
  clientIp: string;
  /**
   * The store, built **once by the transport** rather than per request.
   *
   * This began as `storeFor(config)` inside the two handlers, which was invisible for Linear and the
   * in-memory one, which are stateless closures. A store that holds a resource, as `postgres` holds
   * a pool, must not be built again on every call.
   *
   * Optional because `handleRequest` answers `/health` and the misconfigured diagnostic *before*
   * there is a validated config to build a store from, so the transport cannot always have one. When
   * it is absent the fallback builds one, which is also what a test driving this directly wants: a
   * fresh store per case.
   */
  store?: NoteStore;
  /** Same reason as `store`, for the sessions (FRU-42). A suite hands over a fresh store per case. */
  sessionStore?: SessionStore;
  /** Same reason, for the accounts, the workspaces and their sites (FRU-96). */
  accounts?: AccountStore;
  /** Same reason, for the requests of the extension that the console approves (FRU-238). */
  connectStore?: ConnectStore;
  /** What sends the sign-in links (FRU-98). A suite hands over one that keeps what it was given. */
  mailer?: Mailer;
  /** What asks the DNS for the proof of a domain (FRU-103). A suite hands over a double. */
  resolveTxt?: TxtResolver;
  /**
   * better-auth, for a worker that has it on (FRU-147). Absent, the handler takes the one instance of
   * the process (`authFor`), built when the server started. A suite hands over one on PGlite.
   */
  auth?: Auth | Promise<Auth>;
  /** Where the files of the notes wait for their tracker (FRU-331). A suite hands over one in memory. */
  attachments?: AttachmentStore;
  /**
   * Where the rate limiter and the read cache keep their state (FRU-49). When it is absent, the
   * handler uses `kvFor`, which gives the one instance of this process and never a new empty one.
   */
  kv?: Kv;
  /** The index of the notes (FRU-237). A suite hands over one on PGlite. */
  noteIndex?: NoteIndex;
  /** Who to tell when a note is done (FRU-604). A suite hands over one on PGlite. */
  doneNotices?: DoneNotices;
  /** The notes of visitors that wait for a member (FRU-704). A suite hands over one on PGlite. */
  heldNotes?: HeldNotes;
  /** The versions of the notes (FRU-704). A suite hands over one on PGlite. */
  noteVersions?: NoteVersions;
  /** The confirmed browsers of the sites (FRU-705). A suite hands over one on PGlite. */
  visitorAddresses?: VisitorAddresses;
  /** « Deleted notes » (FRU-704). A suite hands over one on PGlite. */
  deletedNotes?: DeletedNotes;
  /** What the administrator of the instance reads (FRU-261). A suite hands over one on PGlite. */
  instanceAdmin?: InstanceAdminReads;
  /**
   * The release to tell the administrator of the instance about (FRU-520). Absent: no question to
   * GitHub. The server builds one per process when `updateCheck` is on; a suite hands over a double.
   */
  latestRelease?: () => Promise<Release | undefined>;
  /**
   * The GitHub App of the connectors and its tokens (FRU-359). Absent, the one of the process for
   * `FRUITBACK_GITHUB_CONNECTOR`. A suite hands over one that calls a GitHub on a port of the machine.
   */
  githubApp?: GithubApp;
  /** What a plugin calls its service with (FRU-621). A test hands over a `fetch` to its own server. */
  trackerHttp?: typeof fetch;
  /**
   * The funnel of the Cloud (FRU-755). Absent, the one of the configuration: off without a key or
   * away from the Cloud. A suite hands over one that sends to a PostHog of its own.
   */
  funnel?: Funnel;
};

/**
 * The configuration with the sites of every workspace as its clients.
 *
 * Nothing is read here (FRU-495). A request reads the one site it names (`clientNamed`), and asks
 * whether a site serves its origin (`servesOrigin`) only when that origin is not on
 * `ALLOWED_ORIGINS`. A site added a second ago is served now, and a site removed or suspended a
 * second ago is refused now, as when every request read every site.
 */
export function withSites(config: WorkerConfig, accounts: AccountStore): Served {
  return {
    ...config,
    // FRU-645: the demo site of the landing opens no right on the notes of others, whatever its row says:
    // the read hides them, and no route may act on one by its id (Kentō #d16cfa on #1062).
    clientNamed: async (site) => {
      const client = await accounts.client(site);

      return client !== undefined && isDemoSite(config, site) ? closedToOthers(client) : client;
    },
    servesOrigin: (origin) => accounts.servesOrigin(origin),
    roleIn: (workspace, account) => accounts.role(workspace, account),
    reachIn: (workspace, account) => accounts.reach(workspace, account),
    accountActive: async (account) => {
      const found = await accounts.account(account);

      return found !== undefined && found.suspended !== true;
    },
    seenIn: (workspace, account) => seen(accounts, workspace, account),
    suspendedIn: async (workspace) => (await accounts.suspension(workspace)) !== undefined,
    requestAgent: (request) => requestAgent(accounts, request, Date.now()),
  };
}

/**
 * The configuration as one request reads it: the sites of the accounts are its clients, each with
 * the places it can send to, and the role of a person in a workspace can be asked (FRU-123).
 */
export type Served = WorkerConfig & {
  clients?: ClientMap;
  /**
   * The site of an id as a client, on a worker with accounts (FRU-495): `routeFor` reads it in place
   * of `clients`. `undefined` for a site that does not exist or whose workspace is suspended.
   */
  clientNamed?: (site: string) => Promise<ClientConfig | undefined>;
  /** Whether a site serves this origin, on a worker with accounts (FRU-495): the CORS of the widget. */
  servesOrigin?: (origin: string) => Promise<boolean>;
  /** Absent on a worker with no accounts: nobody is a member of anything there. */
  roleIn?: (workspace: string, account: string) => Promise<Role | undefined>;
  /** The role and the sites of a person in a workspace (FRU-250). Absent on a worker with no accounts. */
  reachIn?: (workspace: string, account: string) => Promise<Reach | undefined>;
  /**
   * Whether an account is still there (FRU-238), and not suspended (FRU-281). Absent on a worker with
   * no accounts.
   */
  accountActive?: (account: string) => Promise<boolean>;
  /** That a member was seen in a workspace today (FRU-249). Absent on a worker with no accounts. */
  seenIn?: (workspace: string, account: string) => Promise<void>;
  /** Whether an administrator of the instance suspended a workspace (FRU-282). Absent on a worker with no accounts. */
  suspendedIn?: (workspace: string) => Promise<boolean>;
  /**
   * Queues the call of the trigger of a site that starts an agent (FRU-468), when it is on and waits
   * for this moment. It never rejects. Absent on a worker with no accounts.
   */
  requestAgent?: (request: AgentRequest) => Promise<boolean>;
};

/**
 * `session` is there only for a token the worker key verified, with the workspace of the client
 * (FRU-123). A site signs its own tokens and can write any claim in them, a workspace included: what
 * says that a caller is a person of the workspace is the key, never a claim.
 */
export type Verified = IdentityResult & { session?: true };

/** The checks of the caller that `app.ts` keeps, and that its modules of routes call. */
export type CallerChecks = {
  /** Who to tell when a note is done, and what writes to them (FRU-604). */
  done: DoneNoticeSeams;
  /** Which client a request belongs to, and what was decided for it: `routeFor` of `app.ts`. */
  routeFor: (request: Request, config: Served, clientId: string | undefined) => Promise<ClientResolution>;
  /** Who writes a reply, or why nobody may: `replyAuthorFor` of `app.ts`. */
  replyAuthorFor: (
    request: Request,
    policy: ClientPolicy,
    workspace: string | undefined,
    typed: string | undefined,
    accounts: AccountStore | undefined,
  ) => Promise<{ ok: true; author: ReplyAuthor; account: boolean } | { ok: false; status: number; reason: string }>;
  /** The answer to a write of a session of an account that ended: `endedSession` of `app.ts`. */
  endedSession: (
    stillWrites: () => Promise<boolean>,
    corsHeaders: Record<string, string>,
  ) => Promise<Response | undefined>;
  /** The person of a session still valid in the store: `sessionWrites` of `app.ts`. */
  sessionWrites: (request: Request, config: Served, context: RequestContext) => Promise<SessionIdentity | undefined>;
  /** The account that writes in a workspace for a site: `writerIn` of `app.ts`. */
  writerIn: (
    request: Request,
    config: Served,
    context: RequestContext,
    workspace: string,
    site: string | undefined,
  ) => Promise<string | undefined>;
  /** Whether the caller is a guest, who reads no reference of a tracker: `hidesTracker` of `app.ts`. */
  hidesTracker: (request: Request, config: Served, policy: ClientPolicy) => Promise<boolean>;
  /** The longest reply: `REPLY_LENGTH` of `reply-text.ts`, where the side panel of the extension reads it. */
  REPLY_LENGTH: number;
  /**
   * FRU-721: the widget read a page of this site: when it was seen there, and by which way
   * (`site-seen.ts`). Absent: a worker with no accounts, which keeps no site.
   */
  pageRead?: (
    request: Request,
    policy: ClientPolicy,
    site: string,
    workspace: string,
    origins: readonly string[],
  ) => Promise<void>;
  /** Whether this caller may read the pins of this client: `authorizeRead` of `app.ts`. */
  authorizeRead: (request: Request, policy: ClientPolicy) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Whether the worker would take a note of this caller on this client: `writesHere` of `app.ts`. */
  writesHere: (request: Request, policy: ClientPolicy) => Promise<boolean>;
  /**
   * The notes of `issues` that the reader of this request left, and whether the worker knows the
   * reader by the session of an account or by the key of their browser (FRU-700): `notesOfReader` of
   * `app.ts`.
   */
  notesOfReader: (
    request: Request,
    config: Served,
    policy: ClientPolicy,
    workspace: string | undefined,
    site: string | undefined,
    issues: readonly NoteIssue[],
    noteIndex: NoteIndex | undefined,
  ) => Promise<{
    notes: Set<string>;
    /** FRU-707: for a visitor, the open notes of other visitors. */
    others?: Set<string>;
    by?: 'account' | 'browser' | 'signed' | 'email';
    unconfirmed?: true;
  }>;
  /** The account of a session of the extension that reads `site` in `workspace` now: `memberOf` of `app.ts`. */
  memberOf: (
    request: Request,
    config: Served,
    workspace: string,
    site: string | undefined,
  ) => Promise<string | undefined>;
  /**
   * The visitor of this request on `site`, or `undefined` (FRU-700, FRU-706): the digest of the person
   * the site signed, or of the key of their browser, and which. `visitorOf` of `app.ts`, which alone
   * imports `visitorDigestOf` and `signedVisitorDigestOf`.
   */
  /** FRU-705: whether this worker confirms the address of a visitor (it sends e-mail, it keeps accounts). */
  asksEmail?: boolean;
  visitorOf: (
    request: Request,
    policy: ClientPolicy,
    site: string | undefined,
  ) => Promise<{ digest: string; by: 'browser' | 'signed' | 'email'; unconfirmed?: true } | undefined>;
  /**
   * Whether a visitor known by their browser may edit or withdraw a note of theirs on a site of this
   * policy (FRU-701, FRU-702), or edit, withdraw or put in a status the note of another visitor
   * (`others`, FRU-707): `visitorMay` of `visitor-key.ts`.
   */
  visitorMay: (
    client: Pick<ClientConfig, 'visitorEdit' | 'visitorDelete' | 'visitorOthers' | 'holdVisitorNotes'> | undefined,
    action: VisitorAction,
    whose?: VisitorNoteOwner,
  ) => boolean;
  /** Whether the caller is a person who may see the tracker of this client: `seesTracker` of `app.ts`. */
  seesTracker: (request: Request, config: Served, policy: ClientPolicy) => Promise<boolean>;
  /** Whether the worker would sign a note of this caller with an identity it verified: `signsNotes` of `app.ts`. */
  signsNotes: (request: Request, policy: ClientPolicy) => Promise<boolean>;
  /** The reporter to store, and whether the worker vouches for it: `attributionFor` of `app.ts`. */
  attributionFor: (
    request: Request,
    policy: ClientPolicy,
    claimed: NoteReporter | undefined,
  ) => Promise<
    | {
        ok: true;
        reporter: NoteReporter | undefined;
        channel: Channel;
        account: boolean;
        /** FRU-704: no token came, so nothing vouches for the caller: a visitor, counted by the hour. */
        visitor: boolean;
      }
    | { ok: false; error: 'invalid-identity' | 'identity-required'; reason: string }
  >;
  /** Where a member chose to send the note, or `null` for a place refused: `chosenPlace` of `app.ts`. */
  chosenPlace: (
    request: Request,
    config: Served,
    route: Extract<ClientResolution, { ok: true }>,
  ) => Promise<ClientConfig | undefined | null>;
};
