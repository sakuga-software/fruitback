import { type KeyObject, createPrivateKey, sign, createHash } from 'node:crypto';
import {
  DEFAULT_NOTE_STAGE,
  FRUITBACK_LABEL,
  type Note,
  type NoteComment,
  type NoteIssue,
  type NoteStage,
  buildIssueDescription,
  buildIssueLabels,
  buildIssueTitle,
  clientLabelName,
  parseNoteFromDescription,
  noteIssueSchema,
} from '@fruitback/shared';
import { z } from 'zod';
import { type ClientConfig, type ClientPolicy, REPOSITORY_PATTERN } from './clients.ts';
import {
  checkText,
  editText,
  moveText,
  replyText,
  withEditedText,
  withMovedPlace,
  withdrawText,
} from './reply-text.ts';
import {
  type CreatedIssue,
  EDITABLE_STAGES,
  type NoteIssueQuery,
  type NoteStore,
  type ReplyTarget,
  StoreError,
  type TrackerState,
} from './store.ts';
import { type StoreSpec, defineStore } from './store-config.ts';
import { askedSettings, createWithSettings, placeDefaultsOf } from './destination-settings.ts';

/**
 * GitHub Issues, as a `NoteStore` (FRU-32).
 *
 * The worker signs in as a GitHub App, not with a personal token. A personal token does not expire
 * and reaches every repository of its owner. An installation token expires after one hour, and this
 * store asks for a token that reaches one repository only.
 *
 * GitHub has two issue states, so this store reports three stages and declares them in `stages`.
 */

const GITHUB_API = 'https://api.github.com';

/** Strawberry, like the Linear label. GitHub wants the hex value without `#`. */
const LABEL_COLOR = 'E53935';

/** A label name that GitHub keeps as written: lowercase, no comma, and 50 characters at most. */
const PLAIN_LABEL = /^[a-z0-9._:-]{1,50}$/;

/** The shape of a generated label. A plain name with this shape is hashed too. */
const HASHED_LABEL = /^fruitback:[0-9a-f]{32}$/;

/**
 * The name of a label on GitHub. The write and the read must both use it.
 *
 * GitHub compares label names without case, limits them to 50 characters, and splits the `labels`
 * query on commas. If `Acme` and `acme` used their own names, the two clients would share one label and
 * read each other's notes. So a name that is not a plain label becomes `fruitback:` and a hash of it.
 *
 * A client ID can be the 32 hex characters of another client's hash. That name is hashed as well, so
 * only the hash of a name can produce a label of that shape.
 */
export function githubLabelName(name: string): string {
  if (PLAIN_LABEL.test(name) && !HASHED_LABEL.test(name)) return name;

  return `${FRUITBACK_LABEL}:${createHash('sha256').update(name).digest('hex').slice(0, 32)}`;
}

/** GitHub refuses an app JWT whose `exp` is more than ten minutes ahead. */
const APP_JWT_LIFETIME_SECONDS = 9 * 60;

/** GitHub recommends this backdate of `iat`, because the two clocks can differ. */
const CLOCK_DRIFT_SECONDS = 60;

/** If a token has less time left than this, the store mints a new one before the call. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

/** The largest page GitHub gives, for a list and for a search. */
const ISSUES_PAGE_SIZE = 100;

/**
 * The pages of a search for the notes of one page (FRU-500). GitHub answers 1,000 results of a search
 * at most, so a page with more notes than that keeps its newest ones.
 */
const SEARCH_MAX_PAGES = 10;

/**
 * The words of a URL a search may hold. GitHub refuses a query whose words, out of its qualifiers,
 * pass 256 characters (documentation of « Searching issues and pull requests »). A longer URL is
 * searched by a prefix of it: the search finds more, and `matchPage` keeps the exact page.
 */
const SEARCH_PHRASE_MAX = 200;

/**
 * How long a read of GitHub may take (FRU-500). A GitHub that does not answer is then a failed read,
 * as when it is down, and not a request held open for ever. A write has no limit: a note GitHub makes
 * after the worker gave up would be made twice when the widget sends it again.
 */
export const READ_TIMEOUT_MS = 10_000;

/** Same cap as the Linear store. The thread keeps the newest comments. */
export const COMMENTS_PER_ISSUE = 20;

/**
 * Comment lists fetched at the same time. GitHub's secondary rate limit counts concurrent requests,
 * and a page with many pins must not open one request per pin at once.
 */
const COMMENT_FETCHES_AT_ONCE = 4;

/**
 * The RSA private key of a GitHub App, from the PEM of a variable, or `undefined` for a value that is
 * not one. The store `github` and the connector `github` (FRU-359) read their key with this.
 *
 * A `.env` file holds one line, so the PEM can arrive with its line breaks written as `\n`. A PEM
 * with real line breaks is read as it is.
 */
export function readRsaPrivateKey(pem: string): KeyObject | undefined {
  try {
    const key = createPrivateKey(pem.replace(/\\n/g, '\n'));

    return key.asymmetricKeyType === 'rsa' ? key : undefined;
  } catch {
    // The caller names the variable. The key itself must never reach a message.
    return undefined;
  }
}

const githubConfigSchema = z.object({
  /** The App ID, or its client ID. GitHub accepts both as `iss`. */
  appId: z.string().min(1),
  privateKey: z.string().transform((pem, context) => {
    const key = readRsaPrivateKey(pem);
    if (key !== undefined) return key;
    context.addIssue({ code: 'custom', message: 'not an RSA private key' });

    return z.NEVER;
  }),
  repository: z.string().regex(REPOSITORY_PATTERN),
});

export type GithubConfig = z.infer<typeof githubConfigSchema>;

export type GithubStoreOptions = {
  /** For the tests. The token cache and the JWT read the clock from here. */
  now?: () => number;
};

/** The stages `stageForGithubIssue` can return, in `NOTE_STAGES` order. */
export const GITHUB_STAGES: readonly NoteStage[] = ['new', 'done', 'closed'];

/**
 * An issue's state and `state_reason`, projected onto the stage of the pin.
 *
 * An issue closed before GitHub added `state_reason` has no reason. Closed then meant done, so it is
 * `done`. A state this store does not know gets the contract's default, so the pin stays visible.
 */
export function stageForGithubIssue(state: string, stateReason: string | null | undefined): NoteStage {
  if (state === 'open') return 'new';
  if (state !== 'closed') return DEFAULT_NOTE_STAGE;

  return stateReason === 'not_planned' || stateReason === 'duplicate' ? 'closed' : 'done';
}

/**
 * The status of an issue, as its key among `GITHUB_STATES` (FRU-369): what `state` and `state_reason`
 * say. A close with no reason, from before GitHub had one, is `closed:completed`, as its stage is
 * `done`; an issue reopened is `open`. `undefined` for a state GitHub does not have today: its pin is
 * drawn by its stage, as before.
 */
export function githubStateKey(state: string, stateReason: string | null | undefined): string | undefined {
  if (state === 'open') return 'open';
  if (state !== 'closed') return undefined;

  return stateReason === 'not_planned' || stateReason === 'duplicate' ? `closed:${stateReason}` : 'closed:completed';
}

/**
 * The four statuses of a GitHub issue (FRU-369, decision 4: no label is a status). Their names are the
 * words of `stateNameFor`, and their stages the ones `stageForGithubIssue` gives; a site renames,
 * recolours or re-stages each one in its statuses, as any other.
 */
export const GITHUB_STATES: readonly TrackerState[] = (
  [
    ['open', 'open', null],
    ['closed:completed', 'closed', 'completed'],
    ['closed:not_planned', 'closed', 'not_planned'],
    ['closed:duplicate', 'closed', 'duplicate'],
  ] as const
).map(([id, state, reason]) => ({ id, name: stateNameFor(state, reason), stage: stageForGithubIssue(state, reason) }));

function stateNameFor(state: string, stateReason: string | null | undefined): string {
  if (state === 'open') return 'Open';
  if (state !== 'closed') return state;
  if (stateReason === 'not_planned') return 'Not planned';
  if (stateReason === 'duplicate') return 'Duplicate';

  return 'Closed';
}

/** A client's repository, or the worker's. */
export function repositoryFor(config: GithubConfig, client: ClientConfig | undefined): string {
  return client?.repository ?? config.repository;
}

/** An RS256 JWT that authenticates the App itself. It can only ask for an installation token. */
export function signAppJwt(appId: string, key: KeyObject, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const header = encodeJson({ alg: 'RS256', typ: 'JWT' });
  const payload = encodeJson({ iat: now - CLOCK_DRIFT_SECONDS, exp: now + APP_JWT_LIFETIME_SECONDS, iss: appId });
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), key).toString('base64url');

  return `${header}.${payload}.${signature}`;
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** A failed GitHub call. The message holds the status only, because `app.ts` sends it to the widget. */
export class GithubResponseError extends StoreError {
  readonly status: number;
  readonly payload: unknown;
  /**
   * GitHub answers a secondary rate limit with `403` and `retry-after`, or with `x-ratelimit-remaining: 0`
   * (the documentation of « Rate limits for the REST API »). That `403` is no refusal of access.
   */
  readonly rateLimited: boolean;

  constructor(status: number, payload: unknown, rateLimited = false) {
    super(`GitHub responded ${status}`);
    this.status = status;
    this.payload = payload;
    this.rateLimited = rateLimited;
  }
}

type GithubCall = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; token: string; body?: unknown };

/**
 * `api` is for the tests: a GitHub on a port of the machine. A `GET` gives up after `READ_TIMEOUT_MS`
 * with a `StoreError`; a write (`POST`, `PATCH`, `DELETE`) waits.
 */
export async function githubFetch(
  path: string,
  { method = 'GET', token, body }: GithubCall,
  api: string = GITHUB_API,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${api}${path}`, {
      ...(method === 'GET' ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : {}),
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        // GitHub refuses a request with no User-Agent.
        'User-Agent': 'fruitback-worker',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new StoreError('GitHub did not answer in time');
    }
    // A network failure is a store failure: the widget keeps the note and tries again.
    throw new StoreError('GitHub could not be reached');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const rateLimited =
      response.headers.get('retry-after') !== null || response.headers.get('x-ratelimit-remaining') === '0';
    throw new GithubResponseError(response.status, payload, rateLimited);
  }

  return payload;
}

const installationSchema = z.object({ id: z.number() });
export const accessTokenSchema = z.object({ token: z.string().min(1), expires_at: z.string() });

export type InstallationToken = { token: string; expiresAt: number };

/** The tokens of one store, by repository. */
export type TokenSource = { get(repository: string): Promise<string>; drop(repository: string, token: string): void };

/**
 * Installation tokens by key, shared by every request. A token is used until `TOKEN_REFRESH_MARGIN_MS`
 * before its end, and one mint at a time runs for a key.
 *
 * WARNING: the key must name everything the token reaches. A token of one repository that is served
 * under the key of another is a write in the wrong repository.
 */
export type TokenCache = {
  get(key: string, mint: () => Promise<InstallationToken>): Promise<string>;
  /** Forgets the token of `key` if it is still `token`. */
  drop(key: string, token: string): void;
};

export function createTokenCache(now: () => number): TokenCache {
  const tokens = new Map<string, Promise<InstallationToken>>();
  const issued = new WeakMap<Promise<InstallationToken>, string>();

  return {
    async get(key, mint) {
      for (;;) {
        const held = tokens.get(key);

        if (held === undefined) {
          const minting = mint();
          tokens.set(key, minting);
          // This handler runs before the callers that wait on the same promise. So a failed mint
          // leaves the map before any caller can see it, and the next request mints again.
          minting.then(
            (token) => issued.set(minting, token.token),
            () => {
              if (tokens.get(key) === minting) tokens.delete(key);
            },
          );

          return (await minting).token;
        }

        const token = await held;
        if (token.expiresAt - now() > TOKEN_REFRESH_MARGIN_MS) return token.token;
        if (tokens.get(key) === held) tokens.delete(key);
      }
    },
    drop(key, token) {
      // A 401 can arrive late, for a token that a newer mint replaced. It must not evict the new token.
      const held = tokens.get(key);
      if (held !== undefined && issued.get(held) === token) tokens.delete(key);
    },
  };
}

/**
 * One installation token per repository, shared by every request.
 *
 * The store finds the installation from the repository, so a client repository in another
 * organisation needs no more configuration. The App must be installed there.
 */
function createTokenSource(config: GithubConfig, now: () => number): TokenSource {
  const tokens = createTokenCache(now);

  async function mint(repository: string): Promise<InstallationToken> {
    const jwt = signAppJwt(config.appId, config.privateKey, now());
    const installation = installationSchema.safeParse(
      await githubFetch(`/repos/${repository}/installation`, { token: jwt }),
    );
    if (!installation.success) throw new StoreError('GitHub returned no installation');

    const issued = accessTokenSchema.safeParse(
      await githubFetch(`/app/installations/${installation.data.id}/access_tokens`, {
        method: 'POST',
        token: jwt,
        body: { repositories: [repository.split('/')[1]] },
      }),
    );
    const expiresAt = issued.success ? Date.parse(issued.data.expires_at) : Number.NaN;
    if (!issued.success || Number.isNaN(expiresAt)) throw new StoreError('GitHub returned no installation token');

    return { token: issued.data.token, expiresAt };
  }

  return {
    get: (repository) => tokens.get(repository, () => mint(repository)),
    drop: (repository, token) => tokens.drop(repository, token),
  };
}

const issueRowSchema = z.object({
  id: z.number(),
  number: z.number(),
  html_url: z.string().min(1),
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  state_reason: z.string().nullable().optional(),
  updated_at: z.string(),
  /** When the issue was closed, `null` while it is open (FRU-628): an edit written after it is not taken. */
  closed_at: z.string().nullable().optional(),
  comments: z.number(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  pull_request: z.unknown().optional(),
});

type IssueRow = z.infer<typeof issueRowSchema>;

function labelNames(issue: IssueRow): string[] {
  return issue.labels.map((label) => (typeof label === 'string' ? label : label.name));
}

export async function mapInBatches<T, R>(items: T[], size: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(map))));
  }

  return results;
}

const createdIssueSchema = z.object({
  id: z.number(),
  number: z.number(),
  html_url: z.string().min(1),
  // FRU-749: the labels GitHub set. It drops a label the App may not set, with no error.
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
  // FRU-747: who GitHub assigned. It drops an assignee it does not take, with no error.
  assignees: z
    .array(z.object({ login: z.string() }))
    .nullable()
    .optional(),
});

/** A `422` of GitHub, as its `errors` say it: « Validation Failed: assignees invalid ». */
function validationCause(error: unknown): string {
  if (!(error instanceof GithubResponseError)) return error instanceof Error ? error.message : String(error);
  const payload = z
    .object({
      message: z.string().optional(),
      errors: z.array(z.object({ field: z.string().optional(), code: z.string().optional() })).optional(),
    })
    .safeParse(error.payload);
  if (!payload.success) return error.message;
  const fields = (payload.data.errors ?? []).map((each) => [each.field, each.code].filter(Boolean).join(' '));

  return [payload.data.message ?? error.message, ...fields.filter((each) => each !== '')].join(': ');
}

const commentRowSchema = z.object({
  id: z.number(),
  body: z.string().nullable(),
  created_at: z.string(),
  user: z.object({ login: z.string() }).nullable(),
});

/**
 * Pages read after the last page that `count` predicts. `count` comes from the issue list, and a reply
 * can arrive after it. GitHub has no newest-first order for these comments.
 */
const COMMENT_PAGES_AFTER_COUNT = 2;

/** The pages that hold the newest `COMMENTS_PER_ISSUE` comments. GitHub sorts them oldest first. */
function commentPages(count: number): number[] {
  const last = Math.ceil(count / COMMENTS_PER_ISSUE);

  return count % COMMENTS_PER_ISSUE !== 0 && last > 1 ? [last - 1, last] : [last];
}

/**
 * Build a GitHub store. The configuration arrives validated by `createGithubStoreSpec`.
 *
 * **It takes no file of a note** (FRU-331): it has no `attachments`, so a site on it answers
 * `canAttach: false` and `409 attachments-not-taken`. The REST API of an issue takes text only
 * (`title`, `body`: documentation of « Create an issue », read on 2026-10-21), and has no route that
 * puts a file. The upload of the web interface of GitHub answers a browser with a cookie, not the
 * token of an App. The one way left is a commit of the file in the repository (`PUT /contents`),
 * which keeps it in the history of the code for ever, where nobody can delete it at the end of a
 * transit: refused. Not measured on a real repository: no App of a test repository is installed.
 */
export function createGithubStore(config: GithubConfig, options: GithubStoreOptions = {}): NoteStore {
  return createIssueStore({
    repositoryOf: (client) => repositoryFor(config, client),
    tokens: createTokenSource(config, options.now ?? Date.now),
  });
}

/**
 * What a store of GitHub issues needs, whoever holds the key: the store `github` of the worker, or the
 * connector `github` of a workspace (FRU-359).
 */
export type IssueStoreOptions = {
  /** The repository of the client. It throws a `StoreError` for a client that names none. */
  repositoryOf: (client: ClientConfig | undefined) => string;
  tokens: TokenSource;
  /** For the tests: a GitHub on a port of the machine. */
  api?: string;
  /**
   * The error to throw in place of a refusal of GitHub, or `undefined` to throw the refusal as it is.
   * The token of the call is dropped before this error is thrown.
   */
  refused?: (error: GithubResponseError) => StoreError | undefined;
  /**
   * The connector the issues are read through (FRU-369): each issue then says its status as
   * `<connector>:<key of GITHUB_STATES>`, and the store says the four states. The store of the worker's
   * own environment has none, and says neither.
   */
  statusSource?: string;
  /** The stage a site gives a status, by its key, over the one of `stageForGithubIssue` (FRU-369). */
  stages?: Readonly<Record<string, NoteStage>>;
  /**
   * FRU-382: told whether the repository is private, read with the token of the note once its issue
   * is made. A repository that turned public since its destination was written is then said in the
   * console. A read that fails is said in the log and costs the note nothing.
   */
  privacy?: (repository: string, isPrivate: boolean) => Promise<void>;
};

const repositoryPrivacySchema = z.object({ private: z.boolean() });

export function createIssueStore({
  repositoryOf,
  tokens,
  api,
  refused,
  statusSource,
  stages = {},
  privacy,
}: IssueStoreOptions): NoteStore {
  async function call(repository: string, path: string, init: Omit<GithubCall, 'token'> = {}): Promise<unknown> {
    const token = await tokens.get(repository);
    try {
      return await githubFetch(path, { ...init, token }, api);
    } catch (error) {
      if (!(error instanceof GithubResponseError)) throw error;
      // GitHub revoked the token before its expiry, for example because the App was uninstalled.
      // The next request mints a new one instead of failing until the expiry.
      if (error.status === 401) tokens.drop(repository, token);
      const instead = refused?.(error);
      if (instead === undefined) throw error;
      tokens.drop(repository, token);
      throw instead;
    }
  }

  /** What GitHub says of the repository now, told to `privacy`. Nothing of it stops the note. */
  async function notePrivacy(
    repository: string,
    privacy: (repository: string, isPrivate: boolean) => Promise<void>,
  ): Promise<void> {
    try {
      const token = await tokens.get(repository);
      const read = repositoryPrivacySchema.safeParse(await githubFetch(`/repos/${repository}`, { token }, api));
      if (!read.success) throw new StoreError('GitHub returned no repository');
      await privacy(repository, read.data.private);
    } catch (error) {
      console.error(
        `[fruitback] whether a repository is private was not read again: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * A read filters on the labels, so an issue without them is lost to the page. For that reason, a
   * failure here stops the write, and the widget keeps the note.
   */
  async function ensureLabel(repository: string, name: string): Promise<void> {
    try {
      await call(repository, `/repos/${repository}/labels`, { method: 'POST', body: { name, color: LABEL_COLOR } });
    } catch (error) {
      if (error instanceof GithubResponseError && error.status === 422 && isAlreadyExists(error.payload)) return;
      throw error;
    }
  }

  async function fetchComments(repository: string, number: number, count: number): Promise<NoteComment[]> {
    if (count === 0) return [];

    const rows: unknown[] = [];
    const pages = commentPages(count);
    const last = pages.at(-1) ?? 1;
    for (let page = pages[0] ?? 1; page <= last + COMMENT_PAGES_AFTER_COUNT; page += 1) {
      const params = new URLSearchParams({ per_page: String(COMMENTS_PER_ISSUE), page: String(page) });
      const answer = await call(repository, `/repos/${repository}/issues/${number}/comments?${params}`);
      const received = Array.isArray(answer) ? answer : [];
      rows.push(...received);
      if (page >= last && received.length < COMMENTS_PER_ISSUE) break;
    }

    return rows
      .flatMap((row) => {
        const comment = commentRowSchema.safeParse(row);

        return comment.success ? [comment.data] : [];
      })
      .sort((left, right) => left.created_at.localeCompare(right.created_at, 'en'))
      .slice(-COMMENTS_PER_ISSUE)
      .map(noteCommentOf);
  }

  /** The newest `ISSUES_PAGE_SIZE` issues that carry every label: one call. */
  async function newestIssues(repository: string, labels: string[]): Promise<unknown[]> {
    const params = new URLSearchParams({
      // An issue must carry every label in the list. Measured on cli/cli, 2026-09-14: `bug` gave
      // 100+ issues, `gh-codespace` 42, and `bug,gh-codespace` 22, each with both labels. The
      // client label is what keeps one client's pins off another client's site.
      labels: labels.join(','),
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: String(ISSUES_PAGE_SIZE),
    });
    const answer = await call(repository, `/repos/${repository}/issues?${params}`);
    if (!Array.isArray(answer)) throw new StoreError('GitHub returned no issue list');

    return answer;
  }

  /**
   * The issues whose body names `url`, among those that carry every label (FRU-500): the search of
   * GitHub, so the cost follows the notes of the page, not the issues of the site.
   *
   * Measured on cli/cli, 2026-10-30: a URL written only inside a fenced JSON block, as the note is,
   * is found by its exact phrase (issue 10695), and by a prefix of it; a URL one character off finds
   * nothing.
   */
  async function issuesNaming(repository: string, labels: string[], url: string): Promise<unknown[]> {
    const q = [
      `repo:${repository}`,
      'is:issue',
      ...labels.map((name) => `label:"${name}"`),
      `"${searchPhrase(url)}"`,
      'in:body',
    ].join(' ');
    const rows: unknown[] = [];
    let incomplete = false;
    for (let page = 1; page <= SEARCH_MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ q, per_page: String(ISSUES_PAGE_SIZE), page: String(page) });
      let read: unknown;
      try {
        read = await call(repository, `/search/issues?${params}`);
      } catch (error) {
        // A page refused for the rate after the first keeps the pages read (review of #772).
        if (page === 1 || !(error instanceof GithubResponseError) || !error.rateLimited) throw error;
        console.error(
          `[fruitback] GitHub refused page ${page} of the search of a page (${error.status}): older notes may be missing`,
        );

        return rows;
      }
      const answer = searchAnswerSchema.safeParse(read);
      if (!answer.success) throw new StoreError('GitHub returned no search');
      rows.push(...answer.data.items);
      incomplete ||= answer.data.incomplete_results === true;
      if (answer.data.items.length < ISSUES_PAGE_SIZE) {
        if (incomplete)
          console.error('[fruitback] GitHub said its search of a page is incomplete: older notes may be missing');

        return rows;
      }
    }
    // Ten full pages: GitHub answers no more than 1,000 results, so notes of the page may be cut.
    console.error(
      `[fruitback] the search of a page reached ${SEARCH_MAX_PAGES * ISSUES_PAGE_SIZE} results: older notes may be missing`,
    );

    return rows;
  }

  /**
   * The issues of the page: the newest ones in one list, which a new note reaches at once, and, when
   * the site has more than that list holds, a search for the page, which reaches the older ones
   * (FRU-500). Before, the store listed every issue of the site, ten calls at most, and lost the
   * pins past the 1,000th.
   *
   * GitHub counts searches apart: 30 a minute for a token (`GET /rate_limit`, `resources.search`,
   * measured 2026-10-30). A search it refuses keeps the newest notes, says so in the log, and the
   * page still draws them.
   */
  async function issuesOfPage(repository: string, labels: string[], url: string): Promise<unknown[]> {
    const newest = await newestIssues(repository, labels);
    if (newest.length < ISSUES_PAGE_SIZE) return newest;
    let older: unknown[];
    try {
      older = await issuesNaming(repository, labels, url);
    } catch (error) {
      if (!(error instanceof GithubResponseError) || !error.rateLimited) throw error;
      console.error(`[fruitback] GitHub refused the search of a page (${error.status}): its older notes are not read`);
      older = [];
    }
    const seen = new Set<unknown>();

    return [...newest, ...older].filter((row) => {
      const id = (row as { id?: unknown } | null)?.id;
      if (seen.has(id)) return false;
      seen.add(id);

      return true;
    });
  }

  /** The stage of an issue: the one its site gives its status (FRU-369), else `stageForGithubIssue`. */
  function stageOf(issue: Pick<IssueRow, 'state' | 'state_reason'>): NoteStage {
    const key = githubStateKey(issue.state, issue.state_reason);

    return key !== undefined && Object.hasOwn(stages, key)
      ? (stages[key] as NoteStage)
      : stageForGithubIssue(issue.state, issue.state_reason);
  }

  /**
   * The issue that a write goes to (FRU-628), read by its number, or `undefined` when this repository
   * holds no issue of that number with the `id` of the target: the route read the note there, so an
   * issue that is gone (`410`), another issue, or a pull request is no note of this client.
   *
   * GitHub writes under the number of an issue, and finds no issue by its `id`. The number comes from
   * the read of the route (`#12`), and the `id` must match: a write never goes to another issue.
   */
  async function issueOf(repository: string, target: ReplyTarget, identifier?: string): Promise<IssueRow | undefined> {
    const number = numberOf(target.identifier ?? identifier);
    if (number === undefined) throw new StoreError('GitHub writes under the number of an issue, and none was given');
    let read: unknown;
    try {
      read = await call(repository, `/repos/${repository}/issues/${number}`);
    } catch (error) {
      if (error instanceof GithubResponseError && error.status === 410) return undefined;
      throw error;
    }
    const issue = issueRowSchema.safeParse(read);
    if (!issue.success) throw new StoreError('GitHub returned no issue');

    return String(issue.data.id) === target.issue && issue.data.pull_request === undefined ? issue.data : undefined;
  }

  /** Writes a comment under an issue, and answers it as a read shows it. */
  async function postComment(repository: string, number: number, body: string): Promise<NoteComment> {
    const created = commentRowSchema.safeParse(
      await call(repository, `/repos/${repository}/issues/${number}/comments`, { method: 'POST', body: { body } }),
    );
    if (!created.success) throw new StoreError('GitHub returned no comment');

    return noteCommentOf(created.data);
  }

  /**
   * Takes back a comment that must not stay (review of #996): deleted, or else said in the log with
   * the issue and the comment, so that a person finds it. A new try of the author writes one more.
   */
  async function takeBack(
    repository: string,
    number: number,
    id: string,
    retract: () => Promise<boolean>,
  ): Promise<void> {
    if (await retract()) return;
    console.error(`[fruitback] GitHub kept comment ${id} of ${repository}#${number}, which should have gone`);
  }

  /** Deletes a comment. `false`: GitHub refused, and the comment stays. */
  async function deleteComment(repository: string, id: string): Promise<boolean> {
    try {
      await call(repository, `/repos/${repository}/issues/comments/${id}`, { method: 'DELETE' });

      return true;
    } catch {
      return false;
    }
  }

  /**
   * Takes the text out of a comment of an edit that must not count, as Linear does (`retractEdit`):
   * deleted, or else written again as `bare`, which holds nothing a read takes. `false`: GitHub refused
   * both, and the comment holds the text still.
   */
  async function retract(repository: string, id: string, bare: string): Promise<boolean> {
    if (await deleteComment(repository, id)) return true;
    try {
      await call(repository, `/repos/${repository}/issues/comments/${id}`, { method: 'PATCH', body: { body: bare } });

      return true;
    } catch {
      return false;
    }
  }

  /**
   * A comment of the author that changes the note (an edit, a move), kept only while the issue is
   * open, as `commentWhileOpen` of Linear. GitHub has no lock either, so the issue is read again
   * **after** the comment: an issue closed by then had its close before that read, the comment is
   * taken back, and the answer is `not-open`. A close after that read comes after the comment, and a
   * read keeps it, stopped at `closed_at`. A read of the issue that fails takes it back too, and fails.
   */
  async function commentWhileOpen(
    repository: string,
    issue: IssueRow,
    body: string,
    bare: string,
  ): Promise<NoteComment | 'not-open'> {
    if (!EDITABLE_STAGES.has(stageOf(issue))) return 'not-open';
    const comment = await postComment(repository, issue.number, body);
    let open: boolean;
    try {
      const now = issueRowSchema.safeParse(await call(repository, `/repos/${repository}/issues/${issue.number}`));
      if (!now.success) throw new StoreError('GitHub returned no issue after the comment');
      open = EDITABLE_STAGES.has(stageOf(now.data));
    } catch (error) {
      await takeBack(repository, issue.number, comment.id, () => retract(repository, comment.id, bare));
      throw error instanceof StoreError ? error : new StoreError('GitHub did not say the state after the comment');
    }
    if (!open) {
      if (!(await retract(repository, comment.id, bare))) throw new StoreError('GitHub kept a comment of a note done');

      return 'not-open';
    }

    return comment;
  }

  /** Sets the state of an issue, and answers the stage it has now. */
  async function setState(
    repository: string,
    number: number,
    state: { state: 'open'; state_reason: 'reopened' } | { state: 'closed'; state_reason: 'not_planned' },
  ): Promise<NoteStage> {
    const moved = issueRowSchema.safeParse(
      await call(repository, `/repos/${repository}/issues/${number}`, { method: 'PATCH', body: state }),
    );
    if (!moved.success) throw new StoreError('GitHub returned no issue after its change of state');

    return stageOf(moved.data);
  }

  return {
    name: 'github',
    stages: GITHUB_STAGES,
    scope: (client) => repositoryOf(client),

    async create(note: Note, client: ClientConfig | undefined, policy: ClientPolicy): Promise<CreatedIssue> {
      const repository = repositoryOf(client);
      const labels = buildIssueLabels(note).map(githubLabelName);

      for (const name of labels) await ensureLabel(repository, name);

      // FRU-747: the assignee of the place, a login. FRU-749: its labels, beside the labels of the read,
      // and its milestone. GitHub refuses a person or a milestone it does not know with `422`: the issue
      // is created again without the last setting, and the destination says so.
      const place = placeDefaultsOf(policy, client?.teamId, client?.projectId);
      const settings = place?.settings ?? {};
      const assignee = settings.assignee;
      const own = (settings.labels ?? []).filter((name) => !labels.includes(name));
      let sent = false;
      let kept: readonly string[] = [];
      const created = createdIssueSchema.safeParse(
        await createWithSettings(
          askedSettings({ ...settings, labels: own }, ['assignee', 'labels', 'milestone']),
          (asked) => {
            kept = asked;
            sent = asked.includes('assignee');

            return call(repository, `/repos/${repository}/issues`, {
              method: 'POST',
              body: {
                title: buildIssueTitle(note, policy.issueText),
                body: buildIssueDescription(note, { ...policy.issueText, locale: policy.locale }),
                labels: asked.includes('labels') ? [...labels, ...own] : labels,
                ...(sent ? { assignees: [assignee] } : {}),
                ...(asked.includes('milestone') ? { milestone: Number(settings.milestone) } : {}),
              },
            });
          },
          (error) => error instanceof GithubResponseError && error.status === 422 && !error.rateLimited,
          place?.refused,
          validationCause,
        ),
      );
      // GitHub drops an assignee the App may not set, and answers `201` (« Create an issue »): the issue
      // is unassigned, which the destination says as a refusal.
      const assigned = created.success ? created.data.assignees : undefined;
      if (sent && assigned != null && !assigned.some((each) => each.login.toLowerCase() === assignee?.toLowerCase())) {
        await place?.refused('assignee', `GitHub did not assign ${assignee}`);
      }
      if (!created.success) throw new StoreError('GitHub returned no issue');
      // GitHub drops a label the App may not set, and answers `201`: the destination says it.
      const set = (created.data.labels ?? []).map((label) =>
        (typeof label === 'string' ? label : label.name).toLowerCase(),
      );
      const dropped = kept.includes('labels') ? own.filter((name) => !set.includes(name.toLowerCase())) : [];
      if (created.data.labels !== undefined && dropped.length > 0) {
        await place?.refused('labels', `GitHub did not set ${dropped.join(', ')}`);
      }
      if (privacy !== undefined) await notePrivacy(repository, privacy);

      return { id: String(created.data.id), identifier: `#${created.data.number}`, url: created.data.html_url };
    },

    // FRU-369: the four states, for the statuses of a site that sends here. Read from no call to GitHub.
    ...(statusSource === undefined ? {} : { trackerStates: async () => [...GITHUB_STATES] }),

    async findForPage(query: NoteIssueQuery, client: ClientConfig | undefined, policy: ClientPolicy) {
      const repository = repositoryOf(client);
      const labels = (query.clientId ? [FRUITBACK_LABEL, clientLabelName(query.clientId)] : [FRUITBACK_LABEL]).map(
        githubLabelName,
      );

      const matched = (await issuesOfPage(repository, labels, query.url)).flatMap((row) => {
        const match = matchPage(row, query.url, labels, query.clientId);

        return match === null ? [] : [match];
      });

      // Comments are fetched only for the issues of this page, and only if the client shows them.
      const issues = await mapInBatches(matched, COMMENT_FETCHES_AT_ONCE, async ({ issue, note }) => {
        const key = githubStateKey(issue.state, issue.state_reason);
        const comments = policy.showComments
          ? await fetchComments(repository, issue.number, issue.comments)
          : undefined;

        const candidate = {
          id: String(issue.id),
          identifier: `#${issue.number}`,
          url: issue.html_url,
          title: issue.title,
          stage: stageOf(issue),
          stateName: stateNameFor(issue.state, issue.state_reason),
          ...(statusSource === undefined || key === undefined ? {} : { status: `${statusSource}:${key}` }),
          updatedAt: issue.updated_at,
          ...(comments === undefined ? {} : { comments }),
          note,
        };
        // FRU-628: the text and the place of the newest edit and move of its author, written before the
        // issue was closed, as for Linear. The body of the issue is the team's, and keeps the note sent.
        const until = issue.closed_at ?? undefined;

        return noteIssueSchema.safeParse(withMovedPlace(withEditedText(candidate, until), until));
      });

      return issues.flatMap((result): NoteIssue[] => (result.success ? [result.data] : []));
    },

    // FRU-628: GitHub keeps the replies, the verdicts, the edits, the moves and the withdrawals of a note
    // as comments of its issue, written with the token of the App: « Issues: Read and write ».
    async reply(target, reply, client, policy) {
      const repository = repositoryOf(client);
      const issue = await issueOf(repository, target);
      if (issue === undefined) return undefined;

      return postComment(repository, issue.number, replyText(reply, policy.locale));
    },

    /**
     * A verdict (FRU-294): the comment first, then « Still wrong » reopens the issue, in the order of
     * Linear. A reopen that fails leaves a « wrong » comment on an issue still closed: the note reads as
     * not confirmed, and a new try writes the comment again and reopens it.
     */
    async check(target, check, client, policy) {
      const repository = repositoryOf(client);
      const issue = await issueOf(repository, target);
      if (issue === undefined) return undefined;
      const comment = await postComment(repository, issue.number, checkText(check, policy.locale));
      if (check.verdict === 'fixed') return { comment, stage: stageOf(issue) };

      return { comment, stage: await setState(repository, issue.number, { state: 'open', state_reason: 'reopened' }) };
    },

    // FRU-628: the new text lives in a comment, as for Linear, and a read takes it from there.
    editsInReplies: true,
    async edit(target, edit, client, policy) {
      const repository = repositoryOf(client);
      const issue = await issueOf(repository, target, edit.identifier);
      if (issue === undefined) return undefined;
      const comment = await commentWhileOpen(
        repository,
        issue,
        editText(edit, policy.locale, true),
        editText(edit, policy.locale),
      );

      return comment === 'not-open' ? comment : { note: { ...edit.note, text: edit.text }, comment };
    },

    async move(target, move, client, policy) {
      const repository = repositoryOf(client);
      const issue = await issueOf(repository, target, move.identifier);
      if (issue === undefined) return undefined;
      const comment = await commentWhileOpen(
        repository,
        issue,
        moveText(move, policy.locale, true),
        moveText(move, policy.locale),
      );

      return comment === 'not-open'
        ? comment
        : { note: { ...move.note, anchor: move.anchor, viewport: move.viewport }, comment };
    },

    /**
     * A withdrawal (FRU-605, FRU-628): the comment, then the issue is closed as « not planned ». As for
     * an edit, the issue is read again after the comment: an issue the team closed meanwhile keeps its
     * state, the comment is deleted, and the answer is `not-open`. A close that GitHub refuses deletes
     * the comment too, so a new try does not pile comments up. Nothing of the note is deleted.
     */
    async withdraw(target, withdrawal, client, policy) {
      const repository = repositoryOf(client);
      const issue = await issueOf(repository, target, withdrawal.identifier);
      if (issue === undefined) return undefined;
      const text = withdrawText(withdrawal, policy.locale);
      const comment = await commentWhileOpen(repository, issue, text, text);
      if (comment === 'not-open') return comment;
      let stage: NoteStage;
      try {
        stage = await setState(repository, issue.number, { state: 'closed', state_reason: 'not_planned' });
      } catch (error) {
        await takeBack(repository, issue.number, comment.id, () => deleteComment(repository, comment.id));
        throw error instanceof StoreError ? error : new StoreError('GitHub did not close the issue');
      }

      return { comment, stage };
    },
  };
}

/** The number of an issue in its identifier (`#12`), or `undefined`. */
function numberOf(identifier: string | undefined): number | undefined {
  const match = /^#([1-9][0-9]{0,9})$/.exec(identifier ?? '');

  return match === null ? undefined : Number(match[1]);
}

/** A comment of GitHub, as a read gives it. */
function noteCommentOf(comment: z.infer<typeof commentRowSchema>): NoteComment {
  return {
    id: String(comment.id),
    body: comment.body ?? '',
    createdAt: comment.created_at,
    ...(comment.user?.login ? { author: comment.user.login } : {}),
  };
}

/**
 * The issue and its note, if the row is a note of this page.
 *
 * The list endpoint also returns pull requests. The label filter cannot tell a page apart from
 * another, so the note itself decides, as in the Linear store. The labels are checked again, without
 * case as GitHub compares them, so the client isolation does not rest on the query alone.
 */
function matchPage(
  row: unknown,
  canonicalUrl: string,
  labels: string[],
  clientId: string | undefined,
): { issue: IssueRow; note: Note } | null {
  const issue = issueRowSchema.safeParse(row);
  if (!issue.success || issue.data.pull_request !== undefined) return null;

  const carried = labelNames(issue.data).map((name) => name.toLowerCase());
  if (!labels.every((name) => carried.includes(name.toLowerCase()))) return null;

  const parsed = parseNoteFromDescription(issue.data.body);
  if (!parsed.ok || parsed.note.page.url !== canonicalUrl) return null;
  // The labels select the issues, and the note confirms the client. The write path stores the
  // normalized client ID in the note, so the two values are equal for every note of this client.
  if (clientId && parsed.note.client?.id !== clientId) return null;

  return { issue: issue.data, note: parsed.note };
}

const searchAnswerSchema = z.object({ items: z.array(z.unknown()), incomplete_results: z.boolean().optional() });

/** The words of `url` a search holds: the URL, or a prefix of it cut after a `/` (`SEARCH_PHRASE_MAX`). */
export function searchPhrase(url: string): string {
  // A quote or a backslash would end the phrase of the query.
  const plain = url.replace(/["\\]/g, ' ');
  if (plain.length <= SEARCH_PHRASE_MAX) return plain;
  const cut = plain.lastIndexOf('/', SEARCH_PHRASE_MAX);

  return plain.slice(0, cut > 'https://'.length ? cut : SEARCH_PHRASE_MAX);
}

function isAlreadyExists(payload: unknown): boolean {
  const errors = (payload as { errors?: { code?: unknown }[] } | null)?.errors;

  return Array.isArray(errors) && errors.some((error) => error?.code === 'already_exists');
}

/** GitHub as a selectable store: `FRUITBACK_STORE=github`. */
export function createGithubStoreSpec(): StoreSpec {
  return defineStore({
    provider: 'github',
    envNames: {
      appId: 'FRUITBACK_GITHUB_APP_ID',
      privateKey: 'FRUITBACK_GITHUB_PRIVATE_KEY',
      repository: 'FRUITBACK_GITHUB_REPOSITORY',
    },
    read: (env) => ({
      appId: env.FRUITBACK_GITHUB_APP_ID || undefined,
      privateKey: env.FRUITBACK_GITHUB_PRIVATE_KEY || undefined,
      repository: env.FRUITBACK_GITHUB_REPOSITORY || undefined,
    }),
    schema: githubConfigSchema,
    create: (options) => createGithubStore(options),
  });
}
