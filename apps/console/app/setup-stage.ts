import {
  type Account,
  type Answer,
  type Invitation,
  type Me,
  type Site,
  type Visibility,
  type Workspace,
  type Writers,
  workspaceAddress,
} from './api.ts';
import { NAME_PROBLEMS, SITE_NOT_ADDED, SITE_PROBLEMS, WORKSPACE_NOT_CREATED, problemOf } from './problems.ts';
import { workspaceNameFrom } from './workspace-name.ts';

/**
 * Where the setup of a person is (FRU-239), decided from what the worker answers. No React and no
 * network here: the screen gives the calls (`SetupCalls`), and `setup-stage.test.ts` gives fakes.
 */

/**
 * The site of the setup. `fresh`: it was added in this visit, so nothing was noted on it yet.
 * `left`: a site that « Change » replaced and did not remove, which the Sites screen still lists.
 */
export type Added = { site: Site; fresh?: boolean; left?: Site };

export type Stage =
  | { kind: 'loading' }
  | { kind: 'email' }
  | { kind: 'sent'; email: string }
  /**
   * Signed in, and the workspace could not be made: the person tries again, with the name they like.
   * `problem`: what the worker said of the try that was made for them.
   */
  | { kind: 'unnamed'; account: Account; problem: string }
  /** The sites of the workspace could not be read. That is not « no site »: nothing is asked again. */
  | { kind: 'unread'; account: Account; workspace: Workspace }
  /**
   * `replaces`: the site that « Change » opened again, with its values in the form. `asked`: the
   * address that came with the visit (FRU-635), which the worker did not add, and what it said.
   */
  | { kind: 'site'; account: Account; workspace: Workspace; replaces?: Added; asked?: Asked }
  | ({ kind: 'install'; account: Account; workspace: Workspace } & Added)
  /** An invitation waits for this person: they came to join a workspace, not to make one. */
  | { kind: 'invited' }
  /**
   * Signed in, with no workspace, and the invitations could not be read: none is made until they
   * are, as this person may have come to join one.
   */
  | { kind: 'unchecked'; account: Account }
  /**
   * A member or a guest of a workspace with no site: only an owner or an admin adds one. The Sites
   * screen says so, as the front door sends them there too.
   */
  | { kind: 'waiting'; workspace: Workspace };

/** An address that came with the visit and was not added: the form opens on it, with the problem. */
export type Asked = { url: string; problem: string };

export type Made = { workspace: Workspace; problem?: undefined } | { workspace?: undefined; problem: string };

/** What the setup asks of the worker and of the browser. */
export type SetupCalls = {
  /** `GET /console/me`, quiet: a person who is not signed in is no notice. */
  me: () => Promise<Answer<Me>>;
  invitations: () => Promise<Answer<Invitation[]>>;
  /** The first site of the workspace, or none: one page of one site (FRU-497). */
  sites: (workspace: Workspace) => Promise<Answer<{ sites: Site[] }>>;
  /** One site by its id (FRU-497), with its notes. */
  site: (workspace: Workspace, site: string) => Promise<Answer<Site>>;
  createWorkspace: (name: string) => Promise<Answer<Workspace>>;
  /** Adds a site with the values of `NEW_SITE` (FRU-635): the address that came with the visit. */
  addSite: (workspace: Workspace, url: string) => Promise<Answer<Site>>;
  /** Runs `task` alone in every tab of the browser, when the browser has a lock. */
  alone: <T>(task: () => Promise<T>) => Promise<T>;
};

/**
 * What a site added by the setup is (FRU-610): seen by the members of the workspace, and noted by
 * them only. The setup asks no question of access: these are the safe answers, and the Sites screen
 * opens a site to every visitor. They are the defaults of the worker too, but they are sent, so a
 * worker that would default otherwise cannot open a new site behind the sentence of the setup.
 */
export const NEW_SITE: Readonly<{ visibility: Visibility; writers: Writers }> = {
  visibility: 'members',
  writers: 'members',
};

/** A way to put Fruitback on a site, as step 3 of the setup draws them: a card each. */
export type Way = 'extension' | 'script';

/**
 * The way step 3 recommends for a site (FRU-610). A site of members: the extension, as only members
 * see its notes and the extension needs nothing on the site. A site that every visitor sees: the
 * script tag, as a visitor has no extension.
 */
export function recommendedWay(site: Pick<Site, 'visibility'>): Way {
  return site.visibility === 'everyone' ? 'script' : 'extension';
}

/** Who changes the name of a workspace and adds a site: `can` of the worker says the same. */
export function manages(workspace: Workspace): boolean {
  return workspace.role === 'owner' || workspace.role === 'admin';
}

/**
 * The first workspace of a person, named after their address.
 *
 * WARNING: one at a time, in every tab of the browser. The tab that waited for the link and the tab
 * of the link can both arrive here in the same second, and each would make a workspace. `alone` is
 * the lock of the browser (`navigator.locks`); the tab that gets it second reads `/console/me` again
 * and finds the workspace of the first.
 */
export function firstWorkspace(calls: SetupCalls, account: Account, name?: string): Promise<Made> {
  return calls.alone(async (): Promise<Made> => {
    const again = await calls.me();
    const made = again.ok ? again.data.workspaces[0] : undefined;
    if (made !== undefined) return { workspace: made };
    const created = await calls.createWorkspace(name ?? workspaceNameFrom(account.email));

    return created.ok
      ? { workspace: created.data }
      : { problem: problemOf(created, NAME_PROBLEMS, WORKSPACE_NOT_CREATED) };
  });
}

/**
 * The workspace that the page « Connect » makes before it connects a browser (FRU-754): the first one
 * of an account that has none, as the setup makes it, so the popup finds a workspace to add a site
 * to. The page « Connect » opens only for a sign-in that the extension started.
 *
 * An account that has a workspace by now gets it back, and nothing is made: the page read the request
 * before, and a press after an answer that failed finds the workspace that the first press made.
 *
 * `undefined`: nothing is made, and nothing is known. The setup rule applies: an invitation waits
 * (they came to join one), or the invitations could not be read (they may have). The browser is then
 * connected as before, and the page leads to the setup.
 */
export async function connectWorkspace(calls: SetupCalls, account: Account): Promise<Made | undefined> {
  const me = await calls.me();
  if (!me.ok) return undefined;
  const [held] = me.data.workspaces;
  if (held !== undefined) return { workspace: held };
  // A worker with no invitations at all answers 404: nobody can have been invited there.
  const invitations = await calls.invitations();
  if (!invitations.ok && invitations.status !== 404) return undefined;
  if (invitations.ok && invitations.data.length > 0) return undefined;

  return firstWorkspace(calls, account);
}

/**
 * Where the setup of this person is: read from the worker at each visit, so it resumes anywhere.
 * `signedIn` hears the account, for the language of the person. `known`: the address of a site that
 * came with the visit (FRU-635), added once the person is signed in.
 */
export async function resolveStage(
  calls: SetupCalls,
  signedIn: (me: Me) => void = () => {},
  known?: string,
): Promise<Stage> {
  const me = await calls.me();
  if (!me.ok) return { kind: 'email' };
  signedIn(me.data);
  const { account } = me.data;

  let workspace = me.data.workspaces[0];
  if (workspace === undefined) {
    // Somebody who was invited joins a workspace: none is made for them behind their back.
    // A worker with no invitations at all answers 404: nobody can have been invited there.
    const invitations = await calls.invitations();
    if (!invitations.ok && invitations.status !== 404) return { kind: 'unchecked', account };
    if (invitations.ok && invitations.data.length > 0) return { kind: 'invited' };
    const made = await firstWorkspace(calls, account);
    if (made.workspace === undefined) return { kind: 'unnamed', account, problem: made.problem };
    workspace = made.workspace;
  }

  return siteStage(calls, account, workspace, known);
}

/**
 * The step of a person who has a workspace: its first site, or the form that adds one.
 *
 * `known`: the address that came with the visit (`?site=`, FRU-635). It is added at once, with the
 * safe values of `NEW_SITE`, only to a workspace that has no site yet: the setup said the address
 * before the sign-in, and a workspace that has sites does not get one more behind its back. A refusal
 * opens the form on that address, with what the worker said.
 */
export async function siteStage(
  calls: SetupCalls,
  account: Account,
  workspace: Workspace,
  known?: string,
): Promise<Stage> {
  const listed = await calls.sites(workspace);
  if (!listed.ok) return { kind: 'unread', account, workspace };
  const site = listed.data.sites[0];
  if (site !== undefined) return { kind: 'install', account, workspace, site };
  if (!manages(workspace)) return { kind: 'waiting', workspace };
  if (known === undefined) return { kind: 'site', account, workspace };
  const added = await calls.addSite(workspace, known);
  if (added.ok) return { kind: 'install', account, workspace, site: added.data, fresh: true };

  return {
    kind: 'site',
    account,
    workspace,
    asked: { url: known, problem: problemOf(added, SITE_PROBLEMS, SITE_NOT_ADDED) },
  };
}

/**
 * Whether a first note reached the site (FRU-242, FRU-237): a count of the index above zero, or the
 * day of a last note. A worker of before says neither, and the setup then waits as it did.
 */
export function noted(site: Site): boolean {
  const counted = Object.values(site.notes ?? {}).reduce((sum, count) => sum + count, 0);

  return counted > 0 || site.lastNoteAt !== undefined;
}

/**
 * The site as the worker reads it now, to see whether its first note came: the same site by its id,
 * or `undefined` when it was not read or is gone.
 */
export async function siteNow(calls: SetupCalls, workspace: Workspace, site: Site): Promise<Site | undefined> {
  const read = await calls.site(workspace, site.id);

  return read.ok && read.data?.id === site.id ? read.data : undefined;
}

/** Where a stage sends the person, away from the setup: none for a stage the setup shows. */
export function leaveFor(stage: Stage): string | undefined {
  if (stage.kind === 'invited') return '/invitations';
  if (stage.kind === 'waiting') return `/w/${workspaceAddress(stage.workspace)}/sites`;

  return undefined;
}

/** The first note of the site, as the end of the setup shows it (FRU-610): what the index keeps of it. */
export type FirstNote = {
  /** Its first 64 characters: the index keeps no more of a text (FRU-237). */
  excerpt: string;
  page: { url: string; host: string; path: string };
  /** The id the widget gave it, which `#fruitback-note=` opens on its page (FRU-253). */
  note?: string;
  /** The element of the note (FRU-613). Absent from a worker or a row from before it. */
  selector?: string;
  component?: string;
};

/** The address of the list that holds the first note of a site: one page, with no count. */
export function firstNotePath(workspace: Workspace, site: Site): string {
  const query = new URLSearchParams({ site: site.id, limit: '8', counts: 'none' });

  return `/console/workspaces/${workspace.id}/notes?${query.toString()}`;
}

/**
 * The first note of the site, from one page of its list: the note created first, read by its
 * `createdAt` and not by its place in the page, so the order the worker gives does not matter. Only
 * when the page is the whole list: a page with a `next` holds a part of it, and the first note may
 * be in another page, so there is none to show (review of #834). The setup reads this list at its
 * first note, so a page of 8 holds them all unless notes came fast or the site was in use before.
 *
 * `undefined` too for a list that did not come, or a note that is not what the index answers. The
 * end of the setup is drawn without it then: a worker with no index (no database) answers `404`.
 */
export function firstNoteOf(answer: Answer<unknown>): FirstNote | undefined {
  if (!answer.ok) return undefined;
  const { notes, next } = (answer.data ?? {}) as { notes?: unknown; next?: unknown };
  if (!Array.isArray(notes) || next !== undefined || notes.length === 0) return undefined;
  const read = notes.map(indexedNote);
  // One note that does not read is a list that is not what the index answers: no guess.
  if (read.some((note) => note === undefined)) return undefined;
  const dated = read as { note: FirstNote; at: number }[];
  const first = dated.reduce((oldest, each) => (each.at < oldest.at ? each : oldest));

  return first.note;
}

/** A note of the list as the end shows it, with the moment it was created, or `undefined`. */
function indexedNote(entry: unknown): { note: FirstNote; at: number } | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const { excerpt, page, note, createdAt, selector, component } = entry as {
    excerpt?: unknown;
    page?: unknown;
    note?: unknown;
    createdAt?: unknown;
    selector?: unknown;
    component?: unknown;
  };
  if (typeof excerpt !== 'string' || typeof page !== 'object' || page === null) return undefined;
  const { url, host, path } = page as { url?: unknown; host?: unknown; path?: unknown };
  if (typeof url !== 'string' || typeof host !== 'string' || typeof path !== 'string') return undefined;
  const at = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
  if (Number.isNaN(at)) return undefined;

  return {
    note: {
      excerpt,
      page: { url, host, path },
      ...(typeof note === 'string' && note !== '' ? { note } : {}),
      // The element is shown when it is there, and its absence is no reason to show no note.
      ...(typeof selector === 'string' && selector !== '' ? { selector } : {}),
      ...(typeof component === 'string' && component !== '' ? { component } : {}),
    },
    at,
  };
}

/**
 * Where a link to the first note leads: its page, opened on the note when the worker gave its id.
 * `undefined` for a page that is not on the site: a console draws no link it did not check.
 */
export function firstNoteLink(first: FirstNote, site: Pick<Site, 'origin'>): string | undefined {
  let origin: string;
  try {
    origin = new URL(first.page.url).origin;
  } catch {
    return undefined;
  }
  if (origin !== site.origin) return undefined;

  return first.note === undefined
    ? first.page.url
    : `${first.page.url}#fruitback-note=${encodeURIComponent(first.note)}`;
}

/** The length of an excerpt of the index (`EXCERPT_LENGTH` of the worker), in characters. */
const EXCERPT_LENGTH = 64;

/** An excerpt as the list of the notes shows it: cut with « … » when the index cut it. */
export function excerptShown(excerpt: string): string {
  return [...excerpt].length >= EXCERPT_LENGTH ? `${excerpt.trimEnd()}…` : excerpt;
}
