import { isOneOf } from './one-of.ts';
import {
  type AccountStore,
  type Destination,
  MAX_DESTINATIONS,
  type Site,
  VISIBILITIES,
  type Visibility,
  can,
} from './accounts.ts';
import { parseJsonObject, readBoundedBytes } from './bounded-body.ts';
import { type TrackerContext, UnknownPlace, offerOf, placeOf } from './console-api.ts';
import { isExtensionOrigin } from './cors.ts';
import type { Kv } from './kv.ts';
import { OAUTH_LABEL_PREFIX, linearTicket } from './linear-oauth.ts';
import { StoreError } from './store.ts';
import { type SourceFact, destinationField, sourceFactsOf } from './session-sites.ts';

/**
 * `POST /session/sites/settings`: the popup changes who sees the notes of a site and where they go,
 * on the screen that turns the site on (FRU-453). `GET /session/sites/places`: what a source of the
 * workspace offers to choose there, a provider, then a team, then a project (review of Mathieu).
 *
 * The second and third routes where the token of an extension is read for a write. They ask what
 * `POST /session/sites` asks, and read all of it at this call, never from the token:
 *
 * - a session of an **account**, read again in the store (in `session-routes.ts`);
 * - an `Origin` that is an extension's, or none;
 * - the **role** in the workspace named, read now: `manage-sites`, the role that changes the same
 *   two fields in the console. Not a member, or a suspended workspace, answers `404`;
 * - a site of that workspace, or `404`.
 *
 * **A place is checked as the console checks it** (`placeOf` of `console-api.ts`): a connector of the
 * workspace, a team or a repository its key reaches, and the label the tracker answers, never the
 * words of the body. The keys of the connectors are opened in the worker and never leave it: the
 * popup gets names and ids.
 *
 * The chosen place replaces the first, the default of the site; the other places stay after it.
 * `null` is « Fruitback »: no place. A site with two places or more is not emptied from here
 * (`409`), as the console's `/destination` refuses it.
 */
export const SESSION_SITE_SETTINGS_PATH = '/session/sites/settings';
export const SESSION_SITE_PLACES_PATH = '/session/sites/places';
export const SESSION_SOURCE_RECONNECT_PATH = '/session/sources/reconnect';

/** A body of this route is two ids, a word and one place. */
const MAX_BODY_BYTES = 2 * 1_024;

type Answer = { status: number; body: unknown };

export type SiteSettingsContext = {
  accounts: AccountStore;
  /** The account the access token names, already read again as a session of an account. */
  account: string;
  /** What reads a tracker with the key of a connector, as the console does. */
  tracker: TrackerContext;
};

/** The key of a place, whatever site it is of. */
function keyOf(place: { connector: string; teamId?: string; projectId?: string }): string {
  return [place.connector, place.teamId ?? '', place.projectId ?? ''].join('\n');
}

/** An id of a body: a short string, or absent. `null` when it is something else. */
function idOf(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;

  return typeof value === 'string' && value !== '' && value.length <= 200 ? value : null;
}

/** A place that a body names: a connector, and a team and a project at its tracker. */
export type AskedPlace = { connector: string; teamId?: string; projectId?: string };

/**
 * The place of a body: `null` is « Fruitback », no place; `undefined` is no change; `invalid` is
 * anything else than an object of short ids.
 */
export function readPlace(value: unknown): AskedPlace | null | undefined | 'invalid' {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object' || Array.isArray(value)) return 'invalid';
  const fields = value as Record<string, unknown>;
  const [connector, teamId, projectId] = [idOf(fields.connector), idOf(fields.teamId), idOf(fields.projectId)];
  if (connector === undefined || connector === null || teamId === null || projectId === null) return 'invalid';

  return {
    connector,
    ...(teamId === undefined ? {} : { teamId }),
    ...(projectId === undefined ? {} : { projectId }),
  };
}

/**
 * The places of a site after a change of its default place, checked by `placeOf` and not yet
 * written. The chosen place replaces the first; the other places stay after it. `null` empties the
 * list, but never the list of a site with two places or more.
 */
export async function placesWith(
  tracker: TrackerContext,
  workspace: string,
  site: Pick<Site, 'destinations'>,
  asked: AskedPlace | null,
): Promise<
  | { ok: true; places: Destination[] }
  | { ok: false; error: 'site-has-destinations' | 'invalid-place' | 'tracker-unavailable' }
> {
  if (asked === null) {
    return site.destinations.length > 1 ? { ok: false, error: 'site-has-destinations' } : { ok: true, places: [] };
  }
  let chosen: Destination | undefined;
  try {
    chosen = await placeOf(tracker, workspace, asked);
  } catch (error) {
    if (error instanceof UnknownPlace) return { ok: false, error: 'invalid-place' };
    if (error instanceof StoreError) return { ok: false, error: 'tracker-unavailable' };
    throw error;
  }
  // A connector of another workspace answers like a place that does not exist.
  if (chosen === undefined) return { ok: false, error: 'invalid-place' };
  const picked = chosen;
  // The default place is replaced, and the other places of the site stay after it: flipping the
  // list in the popup does not pile places up.
  const others = site.destinations.slice(1).filter((each) => keyOf(each) !== keyOf(picked));

  return { ok: true, places: [picked, ...others].slice(0, MAX_DESTINATIONS) };
}

/** The workspace named by a request, with the role read now: `manage-sites`, or an answer. */
async function managed(
  context: SiteSettingsContext,
  workspace: unknown,
): Promise<{ ok: true; workspace: string } | { ok: false; answer: Answer }> {
  if (typeof workspace !== 'string' || workspace === '' || workspace.length > 100) {
    return { ok: false, answer: { status: 400, body: { error: 'invalid-body' } } };
  }
  const role = await context.accounts.role(workspace, context.account);
  // A suspended workspace (FRU-282) answers as one that does not exist, as `POST /session/sites` does.
  if (role === undefined || (await context.accounts.suspension(workspace)) !== undefined) {
    return { ok: false, answer: { status: 404, body: { error: 'not-found' } } };
  }
  if (!can(role, 'manage-sites')) return { ok: false, answer: { status: 403, body: { error: 'forbidden', role } } };

  return { ok: true, workspace };
}

/**
 * `GET /session/sites/places?workspace=…&connector=…`: the teams of a Linear with their projects, the
 * repositories of a GitHub, or nothing to choose for an address (FRU-453). A tracker that does not
 * answer is `502`: the popup says so, and keeps what is chosen.
 */
export async function sourceOffer(request: Request, context: SiteSettingsContext): Promise<Answer> {
  const origin = request.headers.get('Origin');
  if (origin !== null && !isExtensionOrigin(origin)) return { status: 403, body: { error: 'origin-not-allowed' } };
  const query = new URL(request.url).searchParams;
  const allowed = await managed(context, query.get('workspace') ?? undefined);
  if (!allowed.ok) return allowed.answer;
  const connector = idOf(query.get('connector') ?? undefined);
  if (connector === undefined || connector === null) return { status: 400, body: { error: 'invalid-body' } };

  try {
    const offer = await offerOf(context.tracker, allowed.workspace, connector);

    return offer === undefined ? { status: 404, body: { error: 'not-found' } } : { status: 200, body: offer };
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;

    return { status: 502, body: { error: 'tracker-unavailable' } };
  }
}

export async function setSessionSite(request: Request, context: SiteSettingsContext): Promise<Answer> {
  const origin = request.headers.get('Origin');
  if (origin !== null && !isExtensionOrigin(origin)) return { status: 403, body: { error: 'origin-not-allowed' } };

  const body = await bodyOf(request);
  if (body === undefined) return { status: 400, body: { error: 'invalid-body' } };
  const { site: siteId, visibility: askedVisibility, place: askedPlace } = body;
  if (typeof siteId !== 'string' || siteId === '' || siteId.length > 100) {
    return { status: 400, body: { error: 'invalid-body' } };
  }
  if (askedVisibility !== undefined && !isOneOf(askedVisibility, VISIBILITIES)) {
    return { status: 400, body: { error: 'invalid-visibility' } };
  }
  const visibility = askedVisibility as Visibility | undefined;
  const asked = readPlace(askedPlace);
  if (asked === 'invalid') return { status: 400, body: { error: 'invalid-place' } };
  if (visibility === undefined && asked === undefined) return { status: 400, body: { error: 'invalid-body' } };

  const allowed = await managed(context, body.workspace);
  if (!allowed.ok) return allowed.answer;
  const { workspace } = allowed;

  const site = await context.accounts.site(workspace, siteId);
  if (site === undefined) return { status: 404, body: { error: 'not-found' } };

  // Both are read before anything is written: a bad place changes no visibility.
  let places: Destination[] | undefined;
  if (asked !== undefined) {
    const placed = await placesWith(context.tracker, workspace, site, asked);
    if (!placed.ok && placed.error === 'site-has-destinations') {
      return { status: 409, body: { error: placed.error, count: site.destinations.length } };
    }
    if (!placed.ok) return { status: placed.error === 'invalid-place' ? 400 : 502, body: { error: placed.error } };
    places = placed.places;
  }

  // FRU-554: the kinds the answer names, read before anything is written. Read after, a store that
  // fails there would answer an error for a change already made. A read that fails names no kind and
  // blocks nothing: the label is what the answer said before FRU-554 (raised twice in review of #784).
  const kinds = await context.accounts
    .connectors(workspace)
    .then(sourceFactsOf)
    .catch(() => new Map<string, SourceFact>());
  // On the site read above only: a site removed since is not made again (raised in review).
  if (visibility !== undefined && !(await context.accounts.setSiteVisibility(workspace, site.id, visibility))) {
    return { status: 404, body: { error: 'not-found' } };
  }
  if (places !== undefined && !(await context.accounts.setDestinations(workspace, site.id, places))) {
    return { status: 404, body: { error: 'not-found' } };
  }

  const [first] = places ?? site.destinations;

  return {
    status: 200,
    body: {
      site: {
        id: site.id,
        origin: site.origin,
        visibility: visibility ?? site.visibility,
        workspace,
        ...destinationField(first, kinds),
      },
    },
  };
}

/** What a new consent for a Linear connector needs from the worker: the start of the flow at Linear. */
export type ReconnectContext = SiteSettingsContext & {
  kv: Kv;
  /** `undefined`: this worker has no Linear application, or no address or key for its flow. */
  publicUrl: string | undefined;
};

/**
 * `POST /session/sources/reconnect` with `{ workspace, connector }`: where the browser goes to give a
 * Linear connector made with OAuth a new pair of tokens, from the popup (FRU-633). The console starts
 * the same flow from the panel of the connector, with `…/connectors/<id>/reconnect`.
 *
 * The role is `manage-workspace`, the role of the console's route, read now. The ticket names the
 * account of the session and the connector, and the `state` is bound to the browser that opens it:
 * the tab of the popup. Linear sends that browser back to the panel of the connector in the console.
 */
export async function reconnectSource(request: Request, context: ReconnectContext): Promise<Answer> {
  const origin = request.headers.get('Origin');
  if (origin !== null && !isExtensionOrigin(origin)) return { status: 403, body: { error: 'origin-not-allowed' } };
  const body = await bodyOf(request);
  if (body === undefined) return { status: 400, body: { error: 'invalid-body' } };
  const { workspace, connector } = body;
  const id = idOf(connector);
  if (typeof workspace !== 'string' || workspace === '' || workspace.length > 100 || id === undefined || id === null) {
    return { status: 400, body: { error: 'invalid-body' } };
  }
  const role = await context.accounts.role(workspace, context.account);
  if (role === undefined || (await context.accounts.suspension(workspace)) !== undefined) {
    return { status: 404, body: { error: 'not-found' } };
  }
  if (!can(role, 'manage-workspace')) return { status: 403, body: { error: 'forbidden', role } };
  const held = (await context.accounts.connectors(workspace)).find((each) => each.id === id);
  if (held === undefined || held.kind !== 'linear' || !held.label.startsWith(OAUTH_LABEL_PREFIX)) {
    return { status: 404, body: { error: 'not-found' } };
  }
  if (context.publicUrl === undefined) return { status: 404, body: { error: 'connectors-unavailable' } };
  const url = await linearTicket(
    { kv: context.kv, publicUrl: context.publicUrl },
    { workspace, account: context.account, connector: id },
  );

  return { status: 201, body: { url } };
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  const bytes = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return undefined;
  return parseJsonObject(new TextDecoder().decode(bytes));
}
