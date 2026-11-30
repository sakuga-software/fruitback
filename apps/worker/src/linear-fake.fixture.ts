import { createHash } from 'node:crypto';
/**
 * A fake Linear that keeps what it receives, for the bench of the extension (FRU-426).
 *
 * `linear.ts` runs as in production: its GraphQL calls and the PUT of each file reach `answer`
 * in place of the network. It keeps the issues, the bytes of each file and each attachment, and
 * gives them back to the read of the page, so a pin comes back after a reload.
 *
 * It differs from `linear-stub.fixture.ts`: the stub answers each test with canned data, and this fake
 * holds state for one process. `installLinearFake` puts it in front of `fetch`.
 */

export const LINEAR_FAKE_GRAPHQL = 'https://api.linear.app/graphql';
/** The address `fileUpload` gives for the bytes. It is https, because `linear.ts` refuses another scheme. */
export const LINEAR_FAKE_STORAGE = 'https://storage.linear.fake';
export const LINEAR_FAKE_TEAM = 'team_bench';
/** The organization of the fake: the callback of an OAuth connection refuses a viewer with no id. */
export const LINEAR_FAKE_ORGANIZATION = 'org_bench';
/** The routes of the OAuth of Linear that the worker calls (FRU-752): `linear-oauth.ts`. */
export const LINEAR_FAKE_TOKEN = 'https://api.linear.app/oauth/token';
export const LINEAR_FAKE_REVOKE = 'https://api.linear.app/oauth/revoke';

export type FakeFile = { uploadUrl: string; assetUrl: string; name: string; type: string; size: number };
export type FakePut = { url: string; type: string; bytes: number; sha256: string };
export type FakeAttachment = { issueId: string; title: string; url: string; subtitle: string | null };
export type FakeIssue = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  teamId: string;
  createdAt: string;
};

/** What the fake received, in order: what `GET /__dev/tracker` answers. */
export type TrackerReceived = {
  issues: FakeIssue[];
  uploads: FakeFile[];
  puts: FakePut[];
  attachments: FakeAttachment[];
};

const STATES = [
  { id: 'state_backlog', name: 'Backlog', type: 'backlog', color: '#bec2c8', position: 0 },
  { id: 'state_todo', name: 'Todo', type: 'unstarted', color: '#e2e2e2', position: 1 },
  { id: 'state_progress', name: 'In Progress', type: 'started', color: '#f2c94c', position: 2 },
  { id: 'state_done', name: 'Done', type: 'completed', color: '#5e6ad2', position: 3 },
];

export type LinearFake = {
  /** The answer of the fake, or `undefined` for a request that is not for Linear. */
  answer(url: string, init: RequestInit | undefined): Promise<Response> | undefined;
  received(): TrackerReceived;
  /**
   * A code of the consent (FRU-752), as Linear gives one after « Authorize »: bound to the PKCE
   * `challenge` of the authorize address. The token route takes it once, with the verifier of that
   * challenge only.
   */
  consent(challenge: string): string;
};

/**
 * `teams`: how many teams the fake has (FRU-753): `Bench`, then `Bench 2`… A connection that the
 * setup starts writes the team only when there is one.
 */
export function createLinearFake(options: { teams?: number } = {}): LinearFake {
  const teams = Array.from({ length: Math.max(1, options.teams ?? 1) }, (_, index) =>
    index === 0
      ? { id: LINEAR_FAKE_TEAM, name: 'Bench', key: 'BENCH', projects: { nodes: [] } }
      : {
          id: `${LINEAR_FAKE_TEAM}_${index + 1}`,
          name: `Bench ${index + 1}`,
          key: `BENCH${index + 1}`,
          projects: { nodes: [] },
        },
  );
  const issues: FakeIssue[] = [];
  const uploads: FakeFile[] = [];
  const puts: FakePut[] = [];
  const attachments: FakeAttachment[] = [];
  const labels = new Map<string, string>();
  let granted = 0;
  /** The codes of the consent that wait for their exchange, with their PKCE challenge: each is good once. */
  const codes = new Map<string, string>();
  /** The refresh tokens that still work: each is good once, then replaced, as in Linear. */
  const refreshTokens = new Set<string>();

  const graphql = (query: string, variables: Record<string, unknown>): unknown => {
    const operation = /Fruitback\w+/.exec(query)?.[0] ?? 'unknown';
    switch (operation) {
      case 'FruitbackLabels': {
        const names = (variables.names as string[] | undefined) ?? [];
        return {
          team: {
            labels: { nodes: names.filter((name) => labels.has(name)).map((name) => ({ id: labels.get(name), name })) },
          },
        };
      }
      case 'FruitbackCreateLabel': {
        const { name } = variables.input as { name: string };
        const id = `label_${labels.size + 1}`;
        labels.set(name, id);
        return { issueLabelCreate: { issueLabel: { id, name } } };
      }
      case 'FruitbackCreateIssue': {
        const input = variables.input as { teamId: string; title: string; description?: string };
        const number = issues.length + 1;
        const issue: FakeIssue = {
          id: `issue_${number}`,
          identifier: `BENCH-${number}`,
          url: `https://linear.app/bench/issue/BENCH-${number}`,
          title: input.title,
          description: input.description ?? '',
          teamId: input.teamId,
          createdAt: new Date().toISOString(),
        };
        issues.push(issue);
        return {
          issueCreate: { success: true, issue: { id: issue.id, identifier: issue.identifier, url: issue.url } },
        };
      }
      case 'FruitbackIssues':
        return {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: issues.map((issue) => ({
              id: issue.id,
              identifier: issue.identifier,
              url: issue.url,
              title: issue.title,
              updatedAt: issue.createdAt,
              description: issue.description,
              state: STATES[1],
              comments: { nodes: [] },
              attachments: {
                nodes: attachments
                  .filter((each) => each.issueId === issue.id)
                  .map(({ title, url, subtitle }) => ({ title, url, subtitle })),
              },
            })),
          },
        };
      case 'FruitbackFileUpload': {
        const number = uploads.length + 1;
        const name = String(variables.filename);
        const file: FakeFile = {
          uploadUrl: `${LINEAR_FAKE_STORAGE}/put/${number}`,
          assetUrl: `${LINEAR_FAKE_STORAGE}/asset/${number}/${encodeURIComponent(name)}`,
          name,
          type: String(variables.contentType),
          size: Number(variables.size),
        };
        uploads.push(file);
        return {
          fileUpload: {
            success: true,
            uploadFile: { uploadUrl: file.uploadUrl, assetUrl: file.assetUrl, headers: [] },
          },
        };
      }
      case 'FruitbackCreateAttachment': {
        const input = variables.input as FakeAttachment;
        attachments.push({
          issueId: input.issueId,
          title: input.title,
          url: input.url,
          subtitle: input.subtitle ?? null,
        });
        return { attachmentCreate: { success: true } };
      }
      case 'FruitbackViewer':
        return { viewer: { name: 'Bench' }, organization: { id: LINEAR_FAKE_ORGANIZATION, name: 'Bench' } };
      case 'FruitbackTeams':
      case 'FruitbackPlaces': {
        // A search, or the ids of the places of a site (FRU-501), as Linear filters them.
        const search = (variables.filter as { name?: { containsIgnoreCase?: string } } | undefined)?.name
          ?.containsIgnoreCase;
        const ids = variables.teams as string[] | undefined;
        const kept = teams.filter(
          (team) =>
            (search === undefined || team.name.toLowerCase().includes(search.toLowerCase())) &&
            (ids === undefined || ids.includes(team.id)),
        );
        return { teams: { nodes: kept, pageInfo: { hasNextPage: false, endCursor: null } } };
      }
      case 'FruitbackStates':
        return {
          workflowStates: {
            nodes: STATES.map((state) => ({ ...state, team: { id: LINEAR_FAKE_TEAM, name: 'Bench' } })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        };
      default:
        return undefined;
    }
  };

  return {
    answer(url, init) {
      if (url === LINEAR_FAKE_GRAPHQL) {
        const { query, variables } = JSON.parse(String(init?.body)) as {
          query: string;
          variables?: Record<string, unknown>;
        };
        const data = graphql(query, variables ?? {});
        const body =
          data === undefined ? { errors: [{ message: 'The fake Linear has no answer for this operation' }] } : { data };

        return Promise.resolve(Response.json(body));
      }
      if (url === LINEAR_FAKE_TOKEN && init?.method === 'POST') {
        // A code that the consent gave, once and with the verifier of its challenge, or a refresh token
        // that the fake issued and nobody used, gives a new pair of tokens, as Linear answers.
        const form = new URLSearchParams(String(init.body));
        const grant = form.get('grant_type');
        const code = form.get('code') ?? '';
        const refresh = form.get('refresh_token') ?? '';
        const proved =
          codes.get(code) !== undefined &&
          createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url') === codes.get(code);
        const usable =
          (grant === 'authorization_code' && proved) || (grant === 'refresh_token' && refreshTokens.has(refresh));
        if (!usable) return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
        codes.delete(code);
        refreshTokens.delete(refresh);
        granted += 1;
        refreshTokens.add(`lin_refresh_fake_${granted}`);

        return Promise.resolve(
          Response.json({
            access_token: `lin_oauth_fake_${granted}`,
            refresh_token: `lin_refresh_fake_${granted}`,
            token_type: 'Bearer',
            expires_in: 86_399,
            scope: 'read,write',
          }),
        );
      }
      if (url === LINEAR_FAKE_REVOKE && init?.method === 'POST')
        return Promise.resolve(new Response(null, { status: 200 }));
      if (url.startsWith(`${LINEAR_FAKE_STORAGE}/put/`) && init?.method === 'PUT') {
        return (async () => {
          const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
          const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
          const type = new Headers(init.headers).get('Content-Type') ?? '';
          puts.push({ url, type, bytes: bytes.byteLength, sha256: digest });

          return new Response(null, { status: 200 });
        })();
      }

      return undefined;
    },
    received: () => ({ issues: [...issues], uploads: [...uploads], puts: [...puts], attachments: [...attachments] }),
    consent: (challenge) => {
      const code = `lin_code_fake_${codes.size + granted + 1}`;
      codes.set(code, challenge);

      return code;
    },
  };
}

/**
 * Puts `fake` in front of the `fetch` of this process. A request for Linear goes to the fake; any
 * other request goes to the network as before.
 */
export function installLinearFake(fake: LinearFake): void {
  const network = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);

    return fake.answer(url, init) ?? network(input, init);
  };
}
