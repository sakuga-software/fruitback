import { type KeyObject, createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import { REPOSITORY_PATTERN } from './clients.ts';
import {
  GithubResponseError,
  type InstallationToken,
  type TokenCache,
  accessTokenSchema,
  type IssueStoreOptions,
  createIssueStore,
  createTokenCache,
  githubFetch,
  signAppJwt,
} from './github.ts';
import {
  type PlaceOptions,
  type TrackerOption,
  type TrackerPerson,
  isReadLabel,
  MAX_OPTIONS,
  MAX_PEOPLE,
} from './destination-settings.ts';
import { open, seal } from './secrets.ts';
import { type NoteStore, StoreError } from './store.ts';

/**
 * The `github` connector of a workspace, on the Cloud (FRU-359, decision of Mathieu of 2026-10-21 on
 * FRU-188, option A).
 *
 * One public GitHub App of the worker (`FRUITBACK_GITHUB_CONNECTOR`). Each organisation of a client
 * installs it, and a connector keeps the id of that installation, sealed. The key of the App stays in
 * the environment: the database holds no key and no token.
 *
 * **A token reaches one repository.** Each token is asked for the repository of the destination only
 * (`repositories` of `POST /app/installations/{id}/access_tokens`), and the cache keys it by the
 * installation and the repository. GitHub says which repositories the token reaches, and a token that
 * does not name the repository of the destination is not used.
 *
 * The issues, the labels and the stages are the ones of the store `github` (`createIssueStore`).
 */

/** `FRUITBACK_GITHUB_CONNECTOR` and `FRUITBACK_GITHUB_CONNECTOR_PRIVATE_KEY`, as `env.ts` reads them. */
export type GithubConnectorConfig = {
  appId: string;
  clientId: string;
  clientSecret: string;
  privateKey: KeyObject;
};

/** `<app id>:<client id>:<client secret>`, or `undefined` for a value that is not three parts. */
export function parseGithubConnector(value: string): Omit<GithubConnectorConfig, 'privateKey'> | undefined {
  const parts = value.split(':').map((part) => part.trim());
  if (parts.length !== 3 || parts.some((part) => part === '')) return undefined;
  const [appId, clientId, clientSecret] = parts as [string, string, string];

  return /^[1-9][0-9]{0,19}$/.test(appId) ? { appId, clientId, clientSecret } : undefined;
}

/**
 * The repository of a destination, as GitHub names it, in lower case. GitHub compares the names
 * without case, so one repository has one destination. `undefined` for a value that is not one.
 *
 * Stricter than `REPOSITORY_PATTERN`: an owner of 39 characters at most, with no hyphen at its ends
 * and no two hyphens together, and a name of 100 characters at most.
 */
export function readGithubRepository(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const repository = value.trim().toLowerCase();

  return GITHUB_REPOSITORY.test(repository) && REPOSITORY_PATTERN.test(repository) ? repository : undefined;
}

const GITHUB_REPOSITORY = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}\/[a-z0-9._-]{1,100}$/;

/**
 * GitHub refuses the repository of a destination: the installation does not cover it, or no longer
 * has the permission. The connector needs attention (`key-lacks-access`).
 */
export class GithubRepositoryRefused extends StoreError {}

/** GitHub knows no such installation: the organisation removed the App. The connector needs a new one. */
export class GithubInstallationGone extends StoreError {}

/** An installation of the App that a person reaches, as `GET /user/installations` lists it (FRU-360). */
export type ReachedInstallation = { id: number; account: string };

/** A repository that an installation covers, as `GET /installation/repositories` lists it (FRU-361). */
export type ListedRepository = { fullName: string; private: boolean };

/** The App of the worker, and its tokens, for the life of the process. */
export type GithubApp = {
  /** A token of `installation` that reaches `repository` and no other repository. */
  token(installation: number, repository: string): Promise<string>;
  drop(installation: number, repository: string, token: string): void;
  /** The slug of the App, from `GET /app`. It is asked once for the process. */
  slug(): Promise<string>;
  /**
   * The user token for the `code` of a person who installed the App (FRU-360). `undefined`: GitHub
   * gave none. The client secret goes to this one call, and the caller keeps the token nowhere.
   */
  userToken(code: string, redirectUri: string): Promise<string | undefined>;
  /**
   * `installation` among the installations that the person of `userToken` reaches, every page read,
   * or `undefined` when it is not one of them. It throws a `StoreError` when GitHub does not answer.
   */
  reachedBy(userToken: string, installation: number): Promise<ReachedInstallation | undefined>;
  /**
   * The repositories that `installation` covers, for the person who chooses a destination (FRU-361),
   * `MAX_LISTED_REPOSITORIES` at most, and how many GitHub counts in all (FRU-500): past the list, the
   * console asks for one by its name (`repository`). The token of this list can read the metadata
   * only, and no cache keeps it: see `listingToken`.
   */
  repositories(installation: number): Promise<ListedRepositories>;
  /**
   * Whether `repository` is private, for a destination that is written (FRU-382), with a token that
   * reaches that repository alone and reads its metadata only. `undefined`: the installation does
   * not cover it. It throws a `StoreError` when GitHub does not answer.
   */
  repository(installation: number, repository: string): Promise<ListedRepository | undefined>;
  /** For the tests: a GitHub on a port of the machine. */
  readonly api?: string;
};

/** `web` is the host of `/login/oauth/access_token`: `github.com`, not the host of the API. */
export type GithubAppOptions = { now?: () => number; api?: string; web?: string };

const GITHUB_WEB = 'https://github.com';
const CALL_TIMEOUT_MS = 10_000;
/** The most that GitHub gives in one page. */
const PER_PAGE = 100;
/** 10,000 installations. A person who reaches more is not a case this worker serves. */
const MAX_PAGES = 100;

/**
 * The most repositories that the list of an installation answers: 10 pages of 100. A person who
 * installs the App on more chooses among the first ones that GitHub lists.
 */
export const MAX_LISTED_REPOSITORIES = 1_000;

/** The repositories listed, and the count GitHub gives for the installation, which can be larger. */
export type ListedRepositories = { repositories: ListedRepository[]; total: number };

/** The one permission of the token of the list. It can read the names of the repositories, and write nothing. */
const LISTING_PERMISSIONS = { metadata: 'read' } as const;

const appSchema = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,100}$/) });
const userTokenSchema = z.object({ access_token: z.string().min(1) });
const installationsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  installations: z.array(z.object({ id: z.number().int().positive(), account: z.object({ login: z.string() }) })),
});

const repositoriesSchema = z.object({
  total_count: z.number().int().nonnegative(),
  repositories: z.array(z.object({ full_name: z.string(), private: z.boolean() })),
});

const listingTokenSchema = accessTokenSchema.extend({
  permissions: z.record(z.string(), z.string()).optional(),
});

const repositorySchema = z.object({ full_name: z.string(), private: z.boolean() });

const tokenSchema = accessTokenSchema.extend({
  repositories: z.array(z.object({ full_name: z.string() })).optional(),
});

/** A refusal of the token, as the trouble it is. A rate limit and a `5xx` are not refusals. */
function refusalOfMint(error: unknown): StoreError | undefined {
  if (!(error instanceof GithubResponseError) || error.rateLimited) return undefined;
  if (error.status === 404) return new GithubInstallationGone('GitHub knows no such installation of the App');
  if (error.status === 403 || error.status === 422) {
    return new GithubRepositoryRefused('The installation of the GitHub App does not cover this repository');
  }

  return undefined;
}

export function createGithubApp(config: GithubConnectorConfig, options: GithubAppOptions = {}): GithubApp {
  const now = options.now ?? Date.now;
  const api = options.api;
  const tokens: TokenCache = createTokenCache(now);
  // WARNING: the key names the installation and the repository. See `TokenCache`.
  const keyOf = (installation: number, repository: string): string => `${installation}\n${repository.toLowerCase()}`;

  async function mint(installation: number, repository: string): Promise<InstallationToken> {
    const jwt = signAppJwt(config.appId, config.privateKey, now());
    const name = repository.split('/')[1] as string;
    let answer: unknown;
    try {
      answer = await githubFetch(
        `/app/installations/${installation}/access_tokens`,
        { method: 'POST', token: jwt, body: { repositories: [name] } },
        api,
      );
    } catch (error) {
      throw refusalOfMint(error) ?? error;
    }
    const issued = tokenSchema.safeParse(answer);
    const expiresAt = issued.success ? Date.parse(issued.data.expires_at) : Number.NaN;
    if (!issued.success || Number.isNaN(expiresAt)) throw new StoreError('GitHub returned no installation token');
    // The installation can belong to another owner, with a repository of the same name.
    const reached = (issued.data.repositories ?? []).map((each) => each.full_name.toLowerCase());
    if (reached.length !== 1 || reached[0] !== repository.toLowerCase()) {
      throw new GithubRepositoryRefused('The token of the GitHub App does not name this repository alone');
    }

    return { token: issued.data.token, expiresAt };
  }

  let slug: Promise<string> | undefined;
  async function askSlug(): Promise<string> {
    const parsed = appSchema.safeParse(
      await githubFetch('/app', { token: signAppJwt(config.appId, config.privateKey, now()) }, api),
    );
    if (!parsed.success) throw new StoreError('GitHub returned no slug for the App');

    return parsed.data.slug;
  }

  async function userToken(code: string, redirectUri: string): Promise<string | undefined> {
    const response = await fetch(`${options.web ?? GITHUB_WEB}/login/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }).catch(() => undefined);
    // GitHub answers a code it refuses with `200` and an `error` field.
    const parsed = response?.ok ? userTokenSchema.safeParse(await response.json().catch(() => null)) : undefined;

    return parsed?.success ? parsed.data.access_token : undefined;
  }

  async function reachedBy(token: string, installation: number): Promise<ReachedInstallation | undefined> {
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const parsed = installationsSchema.safeParse(
        await githubFetch(`/user/installations?per_page=${PER_PAGE}&page=${page}`, { token }, api),
      );
      if (!parsed.success) throw new StoreError('GitHub returned no list of installations');
      const found = parsed.data.installations.find((each) => each.id === installation);
      if (found !== undefined) return { id: found.id, account: found.account.login };
      seen += parsed.data.installations.length;
      // The count, not the size of a page: GitHub can give fewer than `per_page` before the end.
      if (parsed.data.installations.length === 0 || seen >= parsed.data.total_count) return undefined;
    }

    return undefined;
  }

  /**
   * A token of `installation` for the list of its repositories alone (FRU-361).
   *
   * WARNING: this token reaches every repository of the installation. So it asks for the metadata
   * only, it never goes into `tokens`, and only `repositories` uses it. A token that GitHub gives
   * with another permission is not used.
   */
  async function listingToken(installation: number): Promise<string> {
    let answer: unknown;
    try {
      answer = await githubFetch(
        `/app/installations/${installation}/access_tokens`,
        {
          method: 'POST',
          token: signAppJwt(config.appId, config.privateKey, now()),
          body: { permissions: LISTING_PERMISSIONS },
        },
        api,
      );
    } catch (error) {
      throw refusalOfMint(error) ?? error;
    }
    const issued = listingTokenSchema.safeParse(answer);
    if (!issued.success) throw new StoreError('GitHub returned no installation token');
    const granted = Object.entries(issued.data.permissions ?? LISTING_PERMISSIONS);
    if (granted.some(([name, level]) => name !== 'metadata' || level !== 'read')) {
      throw new StoreError('GitHub gave the token of the list more than the metadata');
    }

    return issued.data.token;
  }

  async function repositories(installation: number): Promise<ListedRepositories> {
    const token = await listingToken(installation);
    const listed: ListedRepository[] = [];
    let total = 0;
    for (let page = 1; listed.length < MAX_LISTED_REPOSITORIES; page += 1) {
      const parsed = repositoriesSchema.safeParse(
        await githubFetch(`/installation/repositories?per_page=${PER_PAGE}&page=${page}`, { token }, api),
      );
      if (!parsed.success) throw new StoreError('GitHub returned no list of repositories');
      for (const each of parsed.data.repositories) listed.push({ fullName: each.full_name, private: each.private });
      total = parsed.data.total_count;
      // The count, not the size of a page, as for the installations of a person.
      if (parsed.data.repositories.length === 0 || listed.length >= parsed.data.total_count) break;
    }
    const kept = listed.slice(0, MAX_LISTED_REPOSITORIES);

    return { repositories: kept, total: Math.max(total, kept.length) };
  }

  async function repository(installation: number, wanted: string): Promise<ListedRepository | undefined> {
    const name = wanted.split('/')[1] as string;
    let answer: unknown;
    try {
      answer = await githubFetch(
        `/app/installations/${installation}/access_tokens`,
        {
          method: 'POST',
          token: signAppJwt(config.appId, config.privateKey, now()),
          body: { repositories: [name], permissions: LISTING_PERMISSIONS },
        },
        api,
      );
    } catch (error) {
      const refusal = refusalOfMint(error);
      if (refusal instanceof GithubRepositoryRefused) return undefined;
      throw refusal ?? error;
    }
    const issued = listingTokenSchema.extend(tokenSchema.pick({ repositories: true }).shape).safeParse(answer);
    if (!issued.success) throw new StoreError('GitHub returned no installation token');
    const granted = Object.entries(issued.data.permissions ?? LISTING_PERMISSIONS);
    if (granted.some(([permission, level]) => permission !== 'metadata' || level !== 'read')) {
      throw new StoreError('GitHub gave the token of a repository more than the metadata');
    }
    // The installation can belong to another owner, with a repository of the same name.
    const reached = (issued.data.repositories ?? []).map((each) => each.full_name.toLowerCase());
    if (reached.length !== 1 || reached[0] !== wanted.toLowerCase()) return undefined;
    const read = repositorySchema.safeParse(await githubFetch(`/repos/${wanted}`, { token: issued.data.token }, api));
    if (!read.success || read.data.full_name.toLowerCase() !== wanted.toLowerCase()) {
      throw new StoreError('GitHub returned no repository');
    }

    return { fullName: read.data.full_name, private: read.data.private };
  }

  return {
    repository,
    token: (installation, repository) =>
      tokens.get(keyOf(installation, repository), () => mint(installation, repository)),
    drop: (installation, repository, token) => tokens.drop(keyOf(installation, repository), token),
    slug() {
      // A failure is not kept: the next start asks again.
      slug ??= askSlug().catch((error: unknown) => {
        slug = undefined;
        throw error;
      });

      return slug;
    },
    userToken,
    reachedBy,
    repositories,
    ...(api === undefined ? {} : { api }),
  };
}

const apps = new Map<string, GithubApp>();

/**
 * The one `GithubApp` of the process for this configuration. `readConfig` runs at each request, and
 * the tokens must outlive a request.
 */
export function githubAppFor(config: GithubConnectorConfig): GithubApp {
  const pem = config.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const key = createHash('sha256').update(`${config.appId}\n${pem}`).digest('hex');
  let app = apps.get(key);
  if (app === undefined) {
    app = createGithubApp(config);
    apps.set(key, app);
  }

  return app;
}

const INSTALLATION_ID = /^[1-9][0-9]{0,19}$/;

/** What a `github` connector keeps: the id of the installation, sealed, and nothing more. */
export function sealInstallation(installation: number, secretsKey: string): string {
  if (!Number.isSafeInteger(installation) || installation < 1) throw new RangeError('not an installation id');

  return seal(String(installation), secretsKey);
}

/**
 * What says that two connectors hold the same installation (FRU-360): an HMAC of its id, keyed by
 * `FRUITBACK_SECRETS_KEY`. The id stays sealed, and the column can still be unique.
 */
export function installationFingerprint(installation: number, secretsKey: string): string {
  return createHmac('sha256', secretsKey).update(`github-installation\n${installation}`).digest('hex');
}

/** The installation of a `github` connector. It throws a `StoreError` for a value that does not open. */
export function openInstallation(sealed: string, secretsKey: string | undefined): number {
  if (secretsKey === undefined) throw new StoreError('This worker has no key to open a connector with');
  const plain = open(sealed, secretsKey);
  if (plain === undefined || !INSTALLATION_ID.test(plain)) {
    throw new StoreError('The installation of this connector could not be opened');
  }

  return Number(plain);
}

/**
 * The store of a `github` connector. The repository of a note is the `teamId` of its destination.
 *
 * A client with no repository, or with one that is not `owner/name`, is a `StoreError`: there is no
 * repository by default. A refusal of a repository (`403`, `404`) is a `GithubRepositoryRefused`, and
 * the token of the call is dropped. A `422` on an issue call is a refusal of that note, not of the
 * connector: `ensureLabel` reads its own `422`.
 */
export function createGithubConnectorStore(
  app: GithubApp,
  installation: number,
  /**
   * FRU-369: the connector the statuses are named by, and the stages a site gives them. FRU-382: who
   * is told whether a repository is private, when a note goes there.
   */
  statuses: Pick<IssueStoreOptions, 'statusSource' | 'stages' | 'privacy'> = {},
): NoteStore {
  return createIssueStore({
    ...statuses,
    repositoryOf: (client) => {
      const repository = client?.teamId;
      // The value comes from a row. It goes into the path of each call, so it is checked again here.
      if (repository === undefined || readGithubRepository(repository) !== repository) {
        throw new StoreError('This destination names no GitHub repository');
      }

      return repository;
    },
    tokens: {
      get: (repository) => app.token(installation, repository),
      drop: (repository, token) => app.drop(installation, repository, token),
    },
    ...(app.api === undefined ? {} : { api: app.api }),
    refused: (error) =>
      !error.rateLimited && (error.status === 403 || error.status === 404)
        ? new GithubRepositoryRefused(`GitHub responded ${error.status} for this repository`)
        : undefined,
  });
}

const labelsSchema = z.array(z.object({ name: z.string().min(1) }));
const milestonesSchema = z.array(z.object({ number: z.number().int().positive(), title: z.string() }));

/**
 * What a repository offers (FRU-749): its labels by name, as `labels` of an issue takes them, less the
 * labels of the read, and its open milestones by number, as `milestone` takes it (« Labels »,
 * « Milestones » of the REST API, read on 2026-11-30). Every page, `MAX_OPTIONS` at most of each. The
 * token is the one a note of that repository uses. A repository the installation does not cover
 * (`403`, `404`) is a `GithubRepositoryRefused`.
 */
export async function listGithubOptions(
  app: GithubApp,
  installation: number,
  repository: string,
): Promise<PlaceOptions> {
  async function pages(path: string, read: (row: unknown[]) => TrackerOption[]): Promise<TrackerOption[]> {
    const options: TrackerOption[] = [];
    for (let page = 1; options.length < MAX_OPTIONS; page += 1) {
      const token = await app.token(installation, repository);
      let answer: unknown;
      try {
        answer = await githubFetch(
          `/repos/${repository}/${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams({ per_page: String(PER_PAGE), page: String(page) })}`,
          { token },
          app.api,
        );
      } catch (error) {
        if (!(error instanceof GithubResponseError) || error.rateLimited) throw error;
        if (error.status === 401) app.drop(installation, repository, token);
        if (error.status === 403 || error.status === 404) {
          app.drop(installation, repository, token);
          throw new GithubRepositoryRefused(`GitHub responded ${error.status} for this repository`);
        }
        throw error;
      }
      if (!Array.isArray(answer)) throw new StoreError('GitHub returned no list');
      options.push(...read(answer));
      if (answer.length < PER_PAGE) break;
    }

    return options.slice(0, MAX_OPTIONS);
  }

  const labels = await pages('labels', (rows) => {
    const read = labelsSchema.safeParse(rows);
    if (!read.success) throw new StoreError('GitHub returned no list of labels');

    return read.data.filter(({ name }) => !isReadLabel(name)).map(({ name }) => ({ id: name, name }));
  });
  const milestones = await pages('milestones?state=open', (rows) => {
    const read = milestonesSchema.safeParse(rows);
    if (!read.success) throw new StoreError('GitHub returned no list of milestones');

    return read.data.map(({ number, title }) => ({ id: String(number), name: title }));
  });

  return { labels, milestones };
}

const assigneesSchema = z.array(z.object({ login: z.string().min(1) }));

/**
 * The people an issue of `repository` can be assigned to (FRU-747), as `GET /repos/{owner}/{repo}/assignees`
 * lists them, every page, `MAX_PEOPLE` at most. The token is the one a note of that repository uses:
 * it reaches that repository alone. A repository the installation does not cover (`403`, `404`) is a
 * `GithubRepositoryRefused`. GitHub gives a login and no name: the login is both.
 */
export async function listGithubAssignees(
  app: GithubApp,
  installation: number,
  repository: string,
): Promise<TrackerPerson[]> {
  const people: TrackerPerson[] = [];
  for (let page = 1; people.length < MAX_PEOPLE; page += 1) {
    const token = await app.token(installation, repository);
    let answer: unknown;
    try {
      answer = await githubFetch(
        `/repos/${repository}/assignees?${new URLSearchParams({ per_page: String(PER_PAGE), page: String(page) })}`,
        { token },
        app.api,
      );
    } catch (error) {
      if (!(error instanceof GithubResponseError) || error.rateLimited) throw error;
      if (error.status === 401) app.drop(installation, repository, token);
      if (error.status === 403 || error.status === 404) {
        app.drop(installation, repository, token);
        throw new GithubRepositoryRefused(`GitHub responded ${error.status} for this repository`);
      }
      throw error;
    }
    const read = assigneesSchema.safeParse(answer);
    if (!read.success) throw new StoreError('GitHub returned no list of assignees');
    people.push(...read.data.map(({ login }) => ({ id: login, name: login })));
    if (read.data.length < PER_PAGE) break;
  }

  return people.slice(0, MAX_PEOPLE);
}
