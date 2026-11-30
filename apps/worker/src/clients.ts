import { z } from 'zod';
import { isExtensionOrigin } from './cors.ts';
import type { VisitorOthersRights, VisitorRight } from './accounts.ts';
import type { IssueText } from '@fruitback/shared';
import type { PlaceSetting, PlaceSettings } from './destination-settings.ts';
import { CLIENT_MAP_EMPTY, CLIENT_MAP_NOT_JSON, READ_CHOSEN_IN_CONSOLE_NOTICE, publicReadNotice } from './messages.ts';

/**
 * One worker, several client sites (FRU-15).
 *
 * Until now every note landed in the same team and the same project, whoever sent it, and a read
 * with no `client` parameter answered with **everything on that URL** — which on a shared worker is
 * one client reading another's feedback. This is the map that fixes both: a `clientId` decides where
 * an issue is created and what a read is allowed to see.
 *
 * Two things it is honest about.
 *
 * **`clientId` is still client-asserted.** The note says who it is, and nothing yet proves it —
 * FRU-9 is where a signed token makes that a claim worth trusting. So `origins` here is not
 * decoration: binding a client to the sites it may be embedded on turns "I am acme" into something
 * the worker can check against the browser's own `Origin`, which is the same trust level CORS
 * already gives and strictly more than nothing.
 *
 * **Configured or not, never both.** With no map, the worker behaves exactly as it did — one team,
 * one project, `client` optional on a read. With a map, `client` becomes required and an unknown one
 * is refused, because the fallback in a multi-tenant deployment is the leak.
 */

/**
 * `owner/repo`, as GitHub spells it.
 *
 * A repository named `.` or `..` is refused. The name goes into an API path, and `new URL` removes
 * those segments, so the request would reach another endpoint.
 */
export const REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/;

const clientSchema = z.object({
  /** Where this client's issues are created and read. Falls back to `LINEAR_TEAM_ID`. */
  teamId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  /** The GitHub repository for this client's issues (FRU-32). Falls back to `FRUITBACK_GITHUB_REPOSITORY`. */
  repository: z.string().regex(REPOSITORY_PATTERN).optional(),
  /**
   * The connector of a workspace this client's notes go through (FRU-121). Written by the accounts,
   * for a site that chose a destination. On a worker with no accounts nothing reads it.
   */
  connector: z.string().min(1).optional(),
  /**
   * Sites this client may be embedded on. When present, a request claiming this client from another
   * origin is refused. Cheap, and independent of whether the visitor is identified.
   */
  origins: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Shared with this client's site so it can mint identity tokens (FRU-9). Without one, this
   * client's reporters are always self-declared — a perfectly good mode, and the default.
   *
   * **Deliberately not inherited from `FRUITBACK_IDENTITY_SECRET`**, unlike `teamId` and
   * `projectId`. Those are routing; this is a signing key. One secret shared across tenants means a
   * compromised tenant can mint a *verified* identity on any other tenant's issues — the same
   * reasoning as the fallback team above, and the same answer: on a multi-tenant worker the default
   * is the leak.
   */
  identitySecret: z.string().min(32).optional(),
  /**
   * Show the team's Linear replies inside the pin (FRU-13). **On by default**, because closing that
   * loop is the point of the feature.
   *
   * Since FRU-40 this is an editorial switch again rather than an access control: under
   * `read: 'authenticated'` the reader is someone this worker checked, so the comments are already
   * only reaching people entitled to them. Under `read: 'public'` it is still the only thing standing
   * between an issue thread and anyone who can load the page.
   *
   * **The two are not coupled, and that is the decision** (FRU-46). `authenticated` is what team
   * mode runs on, and there the access question does not arise — but whether a reviewer should watch
   * the team talk about their note is editorial, and it stays the operator's. Forcing this on under
   * `authenticated` would change what a deployment already does, silently, to save a line of
   * documentation. See `docs/modes.md`.
   */
  showComments: z.boolean().optional(),
  /**
   * Who may read this client's pins (FRU-40).
   *
   * `public` is what this worker has always done: `GET /feedback?url=…&client=…` answers anyone who
   * can build the URL, so the notes, their authors and the team's replies are readable by every
   * visitor of the client's site — and by `curl`, which no amount of hiding in the widget changes.
   * Right for anonymous feedback on a public site, wrong for internal review.
   *
   * `authenticated` requires a valid identity token, the same HS256 JWT the write path takes, and
   * answers `401` without one. It needs this client's `identitySecret`; a client asking for it
   * without one is refused at boot rather than left permanently unreadable.
   *
   * Team mode is what `authenticated` was built for, and it does not require it: the relay works
   * against a `public` worker too, and buys a tidier page rather than a protected read. The
   * dependency runs the other way — `authenticated` is what makes team mode worth turning on.
   *
   * **This is the closest thing to a mode, and there is deliberately no `mode` field beside it**
   * (FRU-46). A client's mode is decided in the reviewer's browser — one field on the site's entry
   * in the extension — and the worker cannot observe it: an extension-mode read and a public-mode read
   * are the same anonymous `GET`. A field here would be a declaration nothing checks and nothing
   * enforces, and a switch that controls nothing is worse than no switch. What the worker can say is
   * what it actually decides, which is this one. The modes are named for a reader in
   * `docs/modes.md`, where the difference between them is a fact about the page rather than about
   * this map.
   */
  read: z.enum(['public', 'authenticated']).optional(),
  /**
   * The workspace this client belongs to (FRU-95).
   *
   * A session is opened for one workspace, and its access token says which. This client accepts such
   * a token only when that workspace is this one, so a session of workspace A reads and writes on the
   * sites of A and on no other. A client with no workspace accepts no session token.
   */
  workspace: z.string().min(1).optional(),
});

export const clientMapSchema = z.record(z.string().min(1), clientSchema);

/**
 * One place the notes of a client can go (FRU-123). `id` is the name the widget of a member holds.
 */
export type ClientDestination = {
  id: string;
  connector: string;
  teamId?: string;
  projectId?: string;
  label?: string;
};

/**
 * `destinations` is not in the schema: the environment cannot write it. Only the accounts do, for a
 * site of a workspace, and the first one is also the `connector` and the team of the client.
 */
export type ClientConfig = z.infer<typeof clientSchema> & {
  destinations?: readonly ClientDestination[];
  /**
   * Who may write on this client (FRU-330): a note, a batch, a reply. Not in the schema either: only
   * a site of a workspace says it, from its `writers`. Absent: `public`, what a note always was.
   */
  write?: WriteAccess;
  /**
   * FRU-604: the site offers a visitor one e-mail when their note is done (`offersDoneNotice`). Only
   * a site of a workspace says it. Absent: no question, no token, no route, no message.
   */
  notifyDone?: true;
  /**
   * FRU-703: whether a visitor changes the text of a note of their own (`VisitorRight` of the
   * accounts). Only a site of a workspace where anybody writes says it. Absent: `never`.
   */
  visitorEdit?: VisitorRight;
  /** FRU-703: whether a visitor takes back a note of their own. Absent: `never`. */
  visitorDelete?: VisitorRight;
  /**
   * FRU-707: what a visitor does to an open note of another visitor (`VisitorOthersRights` of the
   * accounts). Only a site of a workspace where anybody writes, that holds the notes of its visitors and
   * opens one right at least, says it. Absent: nothing, on every note of another.
   */
  visitorOthers?: VisitorOthersRights;
  /**
   * FRU-704: the notes a visitor with no account leaves on this site in an hour, more than `0`. Only a
   * site of a workspace where anybody writes says it. Absent: no limit of the hour.
   */
  visitorNotesPerHour?: number;
  /**
   * FRU-704: a note of a visitor with no account waits for a member before it goes to its place
   * (`held-notes.ts`). Only a site of a workspace where anybody writes says it. Absent: it goes at once.
   */
  holdVisitorNotes?: true;
  /**
   * FRU-704: an edit or a deletion of a note keeps the version of before (`note-versions.ts`). Only a
   * site of a workspace where anybody writes says it. Absent: none is kept.
   */
  keepNoteVersions?: true;
  /**
   * FRU-706: how a visitor with no account is recognised. Only a site of a workspace where anybody
   * writes says it, and only such a site falls back on the key of the browser when a token is no
   * identity (`visitorOf` of `app.ts`). `signed` comes with the key of the site.
   */
  visitorIdentity?: 'browser' | 'signed' | 'email';
  /**
   * FRU-706: the key of the site, sealed with `FRUITBACK_SECRETS_KEY`, as the accounts keep it.
   * `app.ts` opens it into `identitySecret` for the request that names the site, and drops it.
   */
  sealedIdentityKey?: string;
};
export type ClientMap = Record<string, ClientConfig>;

/** Who may read a client's pins. See `read` on the client, and `FRUITBACK_READ` for the fallback. */
export type ReadAccess = 'public' | 'authenticated';

/**
 * Who may write on a client (FRU-330). `authenticated`: a session of somebody who reads the site,
 * verified with the worker key. A token that a site signs is not one: it names nobody of the
 * workspace. `public`: anybody, and a note with no token is a claim.
 */
export type WriteAccess = 'public' | 'authenticated';

/** How a worker with no `FRUITBACK_CLIENTS` is named where a list names clients. */
const SINGLE_CLIENT = '<single client>';

/**
 * Clients that could never be read, because they ask for a verified reader and have no key to
 * verify one with.
 *
 * Computed here rather than checked per client, because the trap is **inheritance**: a client with
 * no `read` of its own takes the worker's `FRUITBACK_READ`, while `identitySecret` is deliberately
 * never inherited (one signing key across tenants lets a compromised tenant mint identities on
 * another's issues). So flipping the worker-wide default to `authenticated` can render a client
 * unreadable without that client's own entry changing at all — a permanent `401` that looks like a
 * bug in the widget. Named at boot instead.
 */
export function unreadableClients(options: {
  read: ReadAccess;
  clients: ClientMap | undefined;
  identitySecret: string | undefined;
  /** Whether this worker opens sessions. A client in a workspace is then read with a session token. */
  sessions?: boolean;
}): string[] {
  const { read, clients, identitySecret, sessions = false } = options;

  if (clients === undefined) {
    return read === 'authenticated' && identitySecret === undefined ? [SINGLE_CLIENT] : [];
  }

  return Object.entries(clients)
    .filter(
      ([, client]) =>
        (client.read ?? read) === 'authenticated' &&
        client.identitySecret === undefined &&
        !(sessions && client.workspace !== undefined && identitySecret !== undefined),
    )
    .map(([id]) => id);
}

/** The workspaces the clients of this map belong to, each once. */
export function workspacesOf(clients: ClientMap | undefined): string[] {
  return [...new Set(Object.values(clients ?? {}).flatMap((client) => client.workspace ?? []))];
}

/**
 * Clients whose pins anyone can read, for the boot log.
 *
 * `public` stays the default, so an upgrade never silently blanks a working deployment — but an
 * operator should not have to infer their own exposure from the absence of a field.
 */
export function openReadClients(options: { read: ReadAccess; clients: ClientMap | undefined }): string[] {
  const { read, clients } = options;

  if (clients === undefined) return read === 'public' ? [SINGLE_CLIENT] : [];

  return Object.entries(clients)
    .filter(([, client]) => (client.read ?? read) === 'public')
    .map(([id]) => id);
}

/**
 * What the boot log says about who reads the pins, or `undefined` when there is nothing to say.
 *
 * With accounts the clients are the sites of a file read on every request, and each site says who
 * reads it. The static configuration then holds no client, and reading it as « one client, public »
 * told the operator of the Cloud that every pin was open (FRU-116). It was false, and the advice
 * beside it, `FRUITBACK_READ`, does not apply to a site.
 */
export function readExposureNotice(options: {
  read: ReadAccess;
  clients: ClientMap | undefined;
  accounts: boolean;
}): string | undefined {
  if (options.accounts) {
    return READ_CHOSEN_IN_CONSOLE_NOTICE;
  }
  const open = openReadClients(options);
  if (open.length === 0) return undefined;

  return publicReadNotice(open);
}

export type ClientMapResult = { ok: true; clients: ClientMap | undefined } | { ok: false; reason: string };

/**
 * `FRUITBACK_CLIENTS` as JSON, e.g.
 * `{"acme":{"teamId":"team_1","projectId":"proj_1","origins":["https://acme.test"]}}`.
 *
 * Refused rather than ignored when malformed: a typo here silently reverts a multi-tenant worker to
 * pooling every client into one team, which is exactly the failure this file exists to prevent.
 */
export function readClientMap(value: string | undefined): ClientMapResult {
  if (!value?.trim()) return { ok: true, clients: undefined };

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { ok: false, reason: CLIENT_MAP_NOT_JSON };
  }

  const result = clientMapSchema.safeParse(parsed);
  // A parse that fails has one issue at least, and the first one is the reason.
  if (!result.success) return { ok: false, reason: result.error.issues[0]!.message };
  if (Object.keys(result.data).length === 0) return { ok: false, reason: CLIENT_MAP_EMPTY };

  return { ok: true, clients: result.data };
}

/**
 * Per-client decisions the **worker** makes, whatever store is behind it (FRU-29).
 *
 * This is the half of the old `Routing` that was never about Linear: whether replies come back
 * (FRU-13), whose word an identity is (FRU-9), and who may read at all (FRU-40). The other half
 * — `teamId` and `projectId` — went to the Linear connector, where a team and a project mean
 * something. They meant nothing to SQLite, and the worker was reading `teamId` to build its cache
 * key, which is how the read path came to know that stores route by team.
 */
export type ClientPolicy = {
  /** Whether the read path returns the team's replies — see `showComments` on the client. */
  showComments: boolean;
  /** Set when this client can mint identity tokens (FRU-9). Absent means self-declared only. */
  identitySecret: string | undefined;
  /** Who may read this client's pins (FRU-40). `authenticated` answers 401 without a valid token. */
  read: ReadAccess;
  /** Who may write on this client (FRU-330). `authenticated` answers 401 without a session. */
  write: WriteAccess;
  /**
   * FRU-706: how a visitor with no account is recognised, on a site of a workspace where anybody
   * writes: `ClientConfig.visitorIdentity`. Absent anywhere else.
   */
  visitorIdentity?: 'browser' | 'signed' | 'email';
  /**
   * The language the issue description is written in (FRU-39), for the team that triages it.
   *
   * Worker-wide: it comes from `FRUITBACK_TEAM_LOCALE` and no client overrides it, because a
   * description is read where the issues are, not where the note was written.
   */
  locale: string;
  /**
   * FRU-744: the template and the boxes of the details of the connector the note goes to, which
   * `withSettings` (`connectors.ts`) gives. Absent: today's title and description.
   */
  issueText?: IssueText;
  /**
   * FRU-745: the settings of the places of the connector the note goes to, by `placeKey`, and what
   * the store calls when the tracker refused one: the issue is created without it, and the destination
   * says « Action required ». Both are given by `withSettings`; absent, today's issue.
   */
  places?: Readonly<Record<string, PlaceSettings>>;
  settingRefused?: (place: string, setting: PlaceSetting, cause: string) => Promise<void>;
  /**
   * How a session token reaches this client (FRU-95): the worker key that signs it, and the workspace
   * it must name. Absent on a client that belongs to no workspace, and on a worker with no sessions.
   *
   * On a worker that serves one client, `identitySecret` is already the worker key, and a session token
   * verifies through it whatever workspace it names: there is only one site to reach.
   */
  sessions?: {
    secret: string;
    workspace: string;
    /**
     * Whether an account reads this client now, read at each call: a member of `workspace` (FRU-238),
     * and for a guest, a site shared with them (FRU-250). A session of an account names no workspace,
     * and reaches this client only through this answer: absent, no such session reaches it. A session
     * of a workspace is asked it too when it is there: its `ws` says the workspace, not the site.
     */
    reaches?: (account: string) => Promise<boolean>;
  };
};

/**
 * What a request resolved to: the worker's decisions, and the client entry itself.
 *
 * The entry is handed on rather than picked apart because **each store reads its own fields from
 * it** — `teamId` and `projectId` for Linear, an `owner/repo` for GitHub, nothing for SQLite. That
 * keeps the worker from having to name any of them.
 */
export type ClientResolution =
  | { ok: true; policy: ClientPolicy; client: ClientConfig | undefined }
  /** The caller named nobody on a worker that serves several clients. */
  | { ok: false; reason: 'client-required' }
  | { ok: false; reason: 'unknown-client' }
  /** The client exists, but not on the site the request came from. */
  | { ok: false; reason: 'origin-not-allowed-for-client' };

export type ResolveClientOptions = {
  clients: ClientMap | undefined;
  clientId: string | undefined;
  /** The browser's `Origin`, or null for a request that is not one (curl, server-to-server). */
  origin: string | null;
  fallback: ClientPolicy;
  /** The key that signs session tokens, on a worker that opens sessions. */
  sessionSecret?: string;
  /**
   * Whether an account reads a site of a workspace, on a worker that keeps accounts: a member of it
   * (FRU-238), and a guest only on a site shared with them (FRU-250). `site` is the id of the client.
   */
  sessionReaches?: (workspace: string, site: string, account: string) => Promise<boolean>;
};

/**
 * One normalisation, and the normalised value is what flows on.
 *
 * Trimming only for the map lookup was not enough, and the way it failed is worth keeping in mind:
 * routing succeeded on a padded id while the **label** written to Linear kept the spaces, so a note
 * posted as `'  acme  '` landed in the right team under `fruitback:  acme  ` and the client's own
 * clean read — filtering on `fruitback:acme` — found nothing. Authorised at both ends, invisible in
 * between. The id has to be normalised before it is used for anything: the route, the label, and the
 * cache key alike.
 */
export function normalizeClientId(value: string | null | undefined): string | undefined {
  return value?.trim() || undefined;
}

export function resolveClient({
  clients,
  clientId,
  origin,
  fallback,
  sessionSecret,
  sessionReaches,
}: ResolveClientOptions): ClientResolution {
  // Single-tenant: the map is what turns this worker multi-client, and without it nothing changes.
  // `client: undefined` is what the store reads as "no per-client entry, use your own defaults".
  if (clients === undefined) return { ok: true, policy: fallback, client: undefined };

  // Normalised again here rather than trusted: this is the boundary, and a caller that forgets is
  // how the label and the route drifted apart in the first place.
  const id = normalizeClientId(clientId);
  if (id === undefined) return { ok: false, reason: 'client-required' };

  const client = clients[id];
  if (client === undefined) return { ok: false, reason: 'unknown-client' };

  // A request with no Origin is not a browser request, so there is nothing to check it against —
  // the same reasoning `resolveCors` applies, and the same limit: this binds a claim to a site, it
  // does not authenticate anyone. An extension origin is the same case: the relay calls from a
  // service worker whose id no operator can put in `origins` (FRU-57).
  if (
    client.origins !== undefined &&
    origin !== null &&
    !isExtensionOrigin(origin) &&
    !client.origins.includes(origin)
  ) {
    return { ok: false, reason: 'origin-not-allowed-for-client' };
  }

  return {
    ok: true,
    policy: {
      // No `?? fallback.identitySecret` — see the field's own note. A mapped client that wants
      // verified identities declares its own key.
      identitySecret: client.identitySecret,
      showComments: client.showComments ?? fallback.showComments,
      // Inherited, unlike `identitySecret`: this is a posture, not a key. `unreadableClients`
      // is what stops the inheritance from producing a client nobody can ever read.
      read: client.read ?? fallback.read,
      // Never inherited: only a site of a workspace closes its writes (FRU-330).
      write: client.write ?? 'public',
      ...(client.visitorIdentity === undefined ? {} : { visitorIdentity: client.visitorIdentity }),
      locale: fallback.locale,
      ...(sessionSecret !== undefined && client.workspace !== undefined
        ? {
            sessions: {
              secret: sessionSecret,
              workspace: client.workspace,
              ...(sessionReaches === undefined
                ? {}
                : { reaches: (account: string) => sessionReaches(client.workspace as string, id, account) }),
            },
          }
        : {}),
    },
    // `teamId` and `projectId` are not resolved here any more: falling back to the worker's team is
    // the Linear connector's rule, and it is the one that owns those fields now.
    client,
  };
}

/** Every origin any client may be embedded on — the allowlist a multi-tenant worker actually serves. */
export function originsFromClients(clients: ClientMap | undefined): string[] {
  return [...new Set(Object.values(clients ?? {}).flatMap((client) => client.origins ?? []))];
}
