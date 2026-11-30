import assert from 'node:assert/strict';
import { type IncomingMessage, type ServerResponse, createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, describe, it } from 'vitest';
import { noteFixture } from '@fruitback/shared/note.fixture';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import {
  GITLAB_COM,
  GitlabResponseError,
  GitlabProjectRefused,
  GitlabTokenRefused,
  gitlabLabel,
  isAcceptableGitlabToken,
  listGitlabOptions,
  listGitlabProjects,
  parseGitlabUrl,
  readGitlabProject,
  readGitlabUser,
} from './gitlab-api.ts';
import { FILES_HEADING, GITLAB_STATES, createGitlabStore } from './gitlab-store.ts';
import { createGuardedFetch } from './guarded-fetch.ts';
import { StoreError } from './store.ts';
import { type World, callOn, signInTo, worlds } from './console-world.fixture.ts';
import { createPostgresNoteStore } from './notes-postgres.ts';
import { open } from './secrets.ts';
import { pluginOf, withoutTestPlugins } from './trackers/index.ts';
import { useGitlabHttpForTests } from './trackers/gitlab.ts';
import { readTrackerCredential } from './trackers/plugin.ts';

/**
 * The GitLab connector (FRU-623) against a GitLab on a port of this machine.
 *
 * The fake follows the REST API v4 as its documentation says it (read on 2026-11-08): `PRIVATE-TOKEN`,
 * `401 {"message":"401 Unauthorized"}` for a token unknown, expired or revoked, `404` for a project
 * the token does not reach, `labels` of « New issue » that creates a missing label and is ignored for
 * a Guest, `POST /uploads` that answers `markdown`, the notes newest first with `system`. The requests
 * go through the guarded `fetch` of the worker, opened to the loopback for this test only.
 */

type Seen = {
  method: string;
  path: string;
  query: URLSearchParams;
  token: string | undefined;
  body: string;
  /** The headers as the server read them: `host`, `content-type`, `content-length`. */
  headers: Record<string, string | string[] | undefined>;
  /** The bytes of the body the server read. */
  size: number;
};
type Issue = {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: string;
  labels: string[];
  assignees?: { id: number; username: string }[];
  web_url: string;
  updated_at: string;
  user_notes_count: number;
  milestone?: { id: number } | null;
};
type Comment = { id: number; body: string; created_at: string; system: boolean; author: { username: string } };

/** The role of a token on each project it reaches. 10 is Guest, 20 Reporter. */
type Token = { user: string; projects: Record<number, number> };

const servers: { close(): void }[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

const PROJECTS: Record<number, string> = {
  42: 'acme/web',
  43: 'acme/api',
  77: 'other/secret',
  // Fifty projects of a group, exactly one page of the console's list.
  ...Object.fromEntries(Array.from({ length: 50 }, (_, index) => [500 + index, `big/project-${index}`])),
};

/**
 * The members of each project, with the ones of its groups (`GET /projects/:id/members/all`, FRU-747).
 * A blocked user is listed with its `state`. Project 43 has more than one page of 100.
 */
const MEMBERS: Record<number, { id: number; username: string; name: string; state: string }[]> = {
  42: [
    { id: 7, username: 'ana', name: 'Ana Lopez', state: 'active' },
    { id: 8, username: 'bo', name: 'Bo', state: 'active' },
    { id: 9, username: 'cy', name: 'Cy', state: 'blocked' },
  ],
  43: Array.from({ length: 130 }, (_, index) => ({
    id: 1000 + index,
    username: `dev${index}`,
    name: `Dev ${index}`,
    state: 'active',
  })),
};

async function fakeGitlab(tokens: Record<string, Token>) {
  const calls: Seen[] = [];
  const issues = new Map<number, Issue[]>();
  const comments = new Map<string, Comment[]>();
  let next = 1000;
  let refuse: number | undefined;
  /** A status for the requests it names, as GitLab limits a burst of reads. */
  let refuseWhen: ((url: URL) => number | undefined) | undefined;
  // A search of GitLab that matches nothing, as for an address it does not read as written.
  let searching = true;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://fake');
      const token = request.headers['private-token'] as string | undefined;
      const body = Buffer.concat(chunks).toString('latin1');
      const bytes = Buffer.concat(chunks).byteLength;
      calls.push({
        method: request.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
        token,
        body,
        headers: request.headers,
        size: bytes,
      });
      const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        response.end(JSON.stringify(value));
      };
      const refusedHere = refuseWhen?.(url);
      if (refusedHere !== undefined) return send(refusedHere, { message: `${refusedHere}` }, { 'Retry-After': '60' });
      if (refuse !== undefined)
        return send(refuse, { message: `${refuse}` }, refuse === 429 ? { 'Retry-After': '60' } : {});
      const held = token === undefined ? undefined : tokens[token];
      if (held === undefined) return send(401, { message: '401 Unauthorized' });
      const path = url.pathname.replace(/^\/gitlab\/api\/v4|^\/api\/v4/, '');
      if (path === '/user') return send(200, { id: 1, username: held.user });
      if (path === '/projects' && request.method === 'GET') {
        const min = Number(url.searchParams.get('min_access_level') ?? '0');
        const search = url.searchParams.get('search');
        const page = Number(url.searchParams.get('page') ?? '1');
        const size = Number(url.searchParams.get('per_page') ?? '20');
        const all = Object.entries(held.projects)
          .filter(([, role]) => role >= min)
          .map(([id]) => ({
            id: Number(id),
            path_with_namespace: PROJECTS[Number(id)],
            web_url: `${origin}/${PROJECTS[Number(id)]}`,
          }))
          .filter((project) => search === null || project.path_with_namespace?.includes(search));
        // `x-next-page` is the next page, or empty on the last one (« REST API », pagination).
        const next = page * size < all.length ? String(page + 1) : '';
        return send(200, all.slice((page - 1) * size, page * size), { 'x-next-page': next });
      }
      const project = /^\/projects\/(\d+)(\/.*)?$/.exec(path);
      if (project === null) return send(404, { message: '404 Not Found' });
      const id = Number(project[1]);
      const role = held.projects[id];
      if (role === undefined) return send(404, { message: '404 Project Not Found' });
      const rest = project[2] ?? '';
      if (rest === '')
        return send(200, { id, path_with_namespace: PROJECTS[id], web_url: `${origin}/${PROJECTS[id]}` });
      if (rest === '/uploads' && request.method === 'POST') {
        const name = /filename="([^"]+)"/.exec(body)?.[1] ?? 'file';
        // A secret of another shape than the 32 hexadecimal characters of the documentation (review of #865).
        const secret = 'Zq_9-'.repeat(13);
        const alt = name.replace(/\.[^.]+$/, '');
        return send(201, {
          id: 5,
          alt,
          url: `/uploads/${secret}/${name}`,
          full_path: `/-/project/${id}/uploads/${secret}/${name}`,
          markdown: `![${alt}](/uploads/${secret}/${name})`,
        });
      }
      if (rest === '/members/all' && request.method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? '1');
        const size = Number(url.searchParams.get('per_page') ?? '20');
        const all = MEMBERS[id] ?? [];
        return send(200, all.slice((page - 1) * size, page * size), {
          'x-next-page': page * size < all.length ? String(page + 1) : '',
        });
      }
      // FRU-749: the labels and the milestones of a project, one page each.
      if (rest === '/labels' && request.method === 'GET') {
        return send(200, [{ name: 'bug' }, { name: 'fruitback' }, { name: 'web' }], { 'x-next-page': '' });
      }
      if (rest === '/milestones' && request.method === 'GET') {
        return send(200, [{ id: 7, iid: 1, title: 'v1', state: 'active' }], { 'x-next-page': '' });
      }
      const list = issues.get(id) ?? [];
      if (rest === '/issues' && request.method === 'POST') {
        const asked = JSON.parse(body) as {
          title: string;
          description: string;
          labels: string;
          assignee_ids?: unknown[];
          milestone_id?: number;
        };
        if (asked.milestone_id !== undefined && asked.milestone_id !== 7) {
          return send(404, { message: '404 Milestone Not Found' });
        }
        // A value that is no user id is a `400` of the parameters (« REST API troubleshooting »). A user
        // who is not a member is left out of the issue, which is created all the same.
        // 404404: a user GitLab refuses as a parameter, for the test of that refusal.
        if ((asked.assignee_ids ?? []).some((each) => typeof each !== 'number' || each === 404404)) {
          return send(400, { error: 'assignee_ids is invalid' });
        }
        const assignees = (MEMBERS[id] ?? [])
          .filter((member) => member.state === 'active' && (asked.assignee_ids ?? []).includes(member.id))
          .map((member) => ({ id: member.id, username: member.username }));
        next += 1;
        const issue: Issue = {
          id: next,
          iid: list.length + 1,
          project_id: id,
          title: asked.title,
          description: asked.description,
          state: 'opened',
          // GitLab ignores the labels a Guest sets.
          labels: role >= 20 ? asked.labels.split(',') : [],
          assignees,
          web_url: `${origin}/${PROJECTS[id]}/-/issues/${list.length + 1}`,
          updated_at: '2026-11-08T10:00:00.000Z',
          user_notes_count: 0,
          milestone: asked.milestone_id === undefined ? null : { id: asked.milestone_id },
        };
        issues.set(id, [...list, issue]);
        return send(201, issue);
      }
      if (rest === '/issues' && request.method === 'GET') {
        const wanted = (url.searchParams.get('labels') ?? '').split(',').filter(Boolean);
        const search = url.searchParams.get('search');
        const page = Number(url.searchParams.get('page') ?? '1');
        const size = Number(url.searchParams.get('per_page') ?? '20');
        const found = [...list]
          .reverse()
          .filter((issue) => wanted.every((label) => issue.labels.includes(label)))
          .filter((issue) => search === null || (searching && `${issue.title} ${issue.description}`.includes(search)));
        return send(200, found.slice((page - 1) * size, page * size), {
          'x-next-page': page * size < found.length ? String(page + 1) : '',
        });
      }
      const notes = /^\/issues\/(\d+)\/notes$/.exec(rest);
      if (notes !== null && request.method === 'GET') {
        const all = [...(comments.get(`${id}#${notes[1]}`) ?? [])].sort((a, b) =>
          b.created_at.localeCompare(a.created_at),
        );
        return send(200, all.slice(0, Number(url.searchParams.get('per_page') ?? '20')));
      }
      send(404, { message: '404 Not Found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    calls,
    issues,
    comment(project: number, iid: number, comment: Comment) {
      const key = `${project}#${iid}`;
      comments.set(key, [...(comments.get(key) ?? []), comment]);
      const issue = issues.get(project)?.find((each) => each.iid === iid);
      if (issue !== undefined && !comment.system) issue.user_notes_count += 1;
    },
    refuseOnly(when: ((url: URL) => number | undefined) | undefined) {
      refuseWhen = when;
    },
    searchFinds(finds: boolean) {
      searching = finds;
    },
    refuse(status: number | undefined) {
      refuse = status;
    },
  };
}

/** The guarded `fetch` of the worker, opened to the loopback of the fake. */
const http = createGuardedFetch({ request: httpRequest as never, allows: () => true });

const TOKEN = 'glpat-reporter-0123456789abcdef';
const GUEST = 'glpat-guest-0123456789abcdefgh';
const GROUP = 'glgat-group-0123456789abcdefgh';
const POLICY: ClientPolicy = {
  showComments: true,
  identitySecret: undefined,
  read: 'public',
  write: 'public',
  locale: 'en',
};
const client = (teamId: string): ClientConfig => ({ id: 'acme', teamId }) as ClientConfig;
const note = noteFixture();
const query = { url: note.page.url, clientId: 'acme' };

describe('the GitLab connector against a fake GitLab (FRU-623)', async () => {
  const gitlab = await fakeGitlab({
    [TOKEN]: { user: 'project_42_bot', projects: { 42: 30, 43: 20 } },
    [GUEST]: { user: 'guest', projects: { 42: 10 } },
    [GROUP]: {
      user: 'group_bot',
      projects: Object.fromEntries(Array.from({ length: 50 }, (_, index) => [500 + index, 20])),
    },
  });
  const target = { url: gitlab.origin, token: TOKEN };
  const store = createGitlabStore({ http, target: async () => target, statusSource: 'con_gl' });

  it('a note becomes an issue of the project, with its labels, and comes back on its page', async () => {
    const created = await store.create(note, client('42'), POLICY);
    assert.equal(created.identifier, '#1');
    assert.match(created.url ?? '', /\/acme\/web\/-\/issues\/1$/);
    const posted = gitlab.calls.findLast(
      (call) => call.method === 'POST' && call.path === '/api/v4/projects/42/issues',
    );
    assert.equal(posted?.token, TOKEN);
    assert.equal(JSON.parse(posted?.body ?? '{}').labels, 'fruitback,fruitback:acme');

    const read = await store.findForPage(query, client('42'), POLICY);
    assert.equal(read.length, 1);
    assert.equal(read[0]?.stage, 'new');
    assert.equal(read[0]?.stateName, 'Open');
    assert.equal(read[0]?.status, 'con_gl:opened');
    assert.equal(read[0]?.note.id, note.id);
    assert.deepEqual(read[0]?.comments, []);
    const listed = gitlab.calls.findLast((call) => call.method === 'GET' && call.path === '/api/v4/projects/42/issues');
    assert.equal(listed?.query.get('labels'), 'fruitback,fruitback:acme');
  });

  it('a closed issue is done on the pin, and a site that gives the state another stage wins', async () => {
    const issue = gitlab.issues.get(42)?.[0];
    assert.ok(issue);
    issue.state = 'closed';
    assert.equal((await store.findForPage(query, client('42'), POLICY))[0]?.stage, 'done');
    const staged = createGitlabStore({
      http,
      target: async () => target,
      statusSource: 'con_gl',
      stages: { closed: 'closed' },
    });
    const read = await staged.findForPage(query, client('42'), POLICY);
    assert.equal(read[0]?.stage, 'closed');
    assert.equal(read[0]?.status, 'con_gl:closed');
    assert.deepEqual(await store.trackerStates?.(client('42')), [...GITLAB_STATES]);
    issue.state = 'opened';
  });

  it('the replies are the comments of the issue, oldest first, without the notes GitLab writes itself', async () => {
    gitlab.comment(42, 1, {
      id: 1,
      body: 'Fixed on staging.',
      created_at: '2026-11-08T11:00:00Z',
      system: false,
      author: { username: 'mia' },
    });
    gitlab.comment(42, 1, {
      id: 2,
      body: 'closed',
      created_at: '2026-11-08T11:30:00Z',
      system: true,
      author: { username: 'mia' },
    });
    gitlab.comment(42, 1, {
      id: 3,
      body: 'Thanks',
      created_at: '2026-11-08T12:00:00Z',
      system: false,
      author: { username: 'leo' },
    });
    const read = await store.findForPage(query, client('42'), POLICY);
    assert.deepEqual(
      read[0]?.comments?.map((comment) => [comment.author, comment.body]),
      [
        ['mia', 'Fixed on staging.'],
        ['leo', 'Thanks'],
      ],
    );
    const asked = gitlab.calls.findLast((call) => call.path.endsWith('/issues/1/notes'));
    assert.equal(asked?.query.get('sort'), 'desc');
    // A site that hides the replies asks GitLab for none.
    const before = gitlab.calls.length;
    await store.findForPage(query, client('42'), { ...POLICY, showComments: false });
    assert.equal(gitlab.calls.slice(before).filter((call) => call.path.endsWith('/notes')).length, 0);
  });

  it('the files of a note are uploaded to the project, written under the note, and read back', async () => {
    const files = [{ id: 'att_1', name: 'capture.png', type: 'image/png', content: new Uint8Array([137, 80, 78, 71]) }];
    const created = await store.create(noteFixture({ id: 'sd_files' }), client('42'), POLICY, files);
    assert.deepEqual(created.files, { sent: ['att_1'], lost: [], waiting: [] });
    const upload = gitlab.calls.findLast((call) => call.path === '/api/v4/projects/42/uploads');
    assert.match(upload?.body ?? '', /name="file"; filename="capture.png"/);
    // What the server read of the guarded fetch (review of #865): its host, the boundary of the form
    // in its type, and a length that is the length of the body it received.
    assert.equal(upload?.headers.host, new URL(gitlab.origin).host);
    const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(String(upload?.headers['content-type']))?.[1];
    assert.ok(
      boundary !== undefined && upload?.body.includes(`--${boundary}--`),
      String(upload?.headers['content-type']),
    );
    assert.equal(Number(upload?.headers['content-length']), upload?.size);
    assert.ok((upload?.size ?? 0) > 4);
    const issue = gitlab.issues.get(42)?.at(-1);
    assert.ok(issue?.description?.includes(`${FILES_HEADING}\n\n![capture](/uploads/`));
    const read = (await store.findForPage(query, client('42'), POLICY)).find((each) => each.note.id === 'sd_files');
    assert.deepEqual(read?.attachments, [
      { name: 'capture', url: `${gitlab.origin}/-/project/42/uploads/${'Zq_9-'.repeat(13)}/capture.png` },
    ]);
  });

  it('a file that GitLab refuses writes no issue: the note is sent again with it', async () => {
    const count = gitlab.issues.get(42)?.length;
    gitlab.refuse(413);
    await assert.rejects(
      store.create(note, client('42'), POLICY, [
        { id: 'att_2', name: 'big.bin', type: 'application/octet-stream', content: new Uint8Array(4) },
      ]),
      StoreError,
    );
    gitlab.refuse(undefined);
    assert.equal(gitlab.issues.get(42)?.length, count);
  });

  it('finds a note past the newest 100 issues of a site, whatever the search of GitLab matches (review of #865)', async () => {
    const issues = gitlab.issues.get(42) ?? [];
    const old = issues[0];
    assert.ok(old);
    // 150 newer issues of the same client, on another page: the note of this page is the oldest.
    const other = noteFixture({ id: 'sd_other', page: { ...note.page, url: 'https://preview.acme.test/other' } });
    for (let index = 0; index < 150; index += 1) await store.create(other, client('42'), POLICY);
    gitlab.searchFinds(false);
    const read = await store.findForPage(query, client('42'), POLICY);
    gitlab.searchFinds(true);
    assert.ok(
      read.some((each) => each.id === String(old.id)),
      'the oldest note is read from the second page',
    );
    const asked = gitlab.calls.filter((call) => call.path === '/api/v4/projects/42/issues' && call.method === 'GET');
    assert.deepEqual(
      asked.slice(-2).map((call) => [call.query.get('page'), call.query.get('search')]),
      [
        ['1', null],
        ['2', null],
      ],
    );
  });

  it('keeps the pages it read when GitLab limits the rate of the next one (review of #865)', async () => {
    gitlab.refuseOnly((url) => (url.searchParams.get('page') === '2' ? 429 : undefined));
    const read = await store.findForPage({ ...query, url: 'https://preview.acme.test/other' }, client('42'), {
      ...POLICY,
      showComments: false,
    });
    gitlab.refuseOnly(undefined);
    // The newest 100 of the 150 notes of that page, from page 1.
    assert.equal(read.length, 100);
    await assert.rejects(
      (async () => {
        gitlab.refuseOnly((url) =>
          url.pathname.endsWith('/issues') && url.searchParams.get('page') === '1' ? 429 : undefined,
        );
        try {
          await store.findForPage(query, client('42'), POLICY);
        } finally {
          gitlab.refuseOnly(undefined);
        }
      })(),
      GitlabResponseError,
    );
  });

  it('searches nothing when GitLab says the ten pages hold every issue of the site (review of #865)', async () => {
    const big = await fakeGitlab({ [TOKEN]: { user: 'bot', projects: { 42: 30 } } });
    const one = createGitlabStore({ http, target: async () => ({ url: big.origin, token: TOKEN }) });
    const rows = Array.from({ length: 1_000 }, (_, index) => ({
      id: 10_000 + index,
      iid: index + 1,
      project_id: 42,
      title: 'A note',
      description: null,
      state: 'opened',
      labels: ['fruitback', 'fruitback:acme'],
      web_url: `${big.origin}/acme/web/-/issues/${index + 1}`,
      updated_at: '2026-11-08T10:00:00.000Z',
      user_notes_count: 0,
    }));
    big.issues.set(42, rows);
    await one.findForPage(query, client('42'), POLICY);
    const listed = big.calls.filter((call) => call.path === '/api/v4/projects/42/issues');
    assert.equal(listed.length, 10);
    assert.equal(listed.filter((call) => call.query.get('search') !== null).length, 0);
  });

  it('lists the active members of a project, every page, for its assignee (FRU-747)', async () => {
    const plugin = pluginOf('gitlab');
    useGitlabHttpForTests(http);
    const access = {
      credential: async () => ({ via: 'token' as const, token: TOKEN, extra: { url: gitlab.origin } }),
      http: fetch,
      now: Date.now,
    };
    try {
      assert.deepEqual(await plugin?.people?.(access, '42'), [
        { id: '7', name: 'Ana Lopez', detail: '@ana' },
        { id: '8', name: 'Bo', detail: '@bo' },
      ]);
      const many = await plugin?.people?.(access, '43');
      assert.equal(many?.length, 130);
      assert.deepEqual(many?.at(-1), { id: '1129', name: 'Dev 129', detail: '@dev129' });
    } finally {
      useGitlabHttpForTests(undefined);
    }
  });

  it('assigns the issue to the person of its place, and says when GitLab leaves the person out (FRU-747)', async () => {
    const refusals: [string, string, string][] = [];
    const placed = (assignee: string): ClientPolicy => ({
      ...POLICY,
      places: { '42': { assignee } },
      settingRefused: async (place, setting, cause) => {
        refusals.push([place, setting, cause]);
      },
    });

    await store.create(note, client('42'), placed('8'));
    const sent = gitlab.calls.findLast((call) => call.method === 'POST' && call.path === '/api/v4/projects/42/issues');
    assert.deepEqual(JSON.parse(sent?.body ?? '{}').assignee_ids, [8]);
    assert.deepEqual(gitlab.issues.get(42)?.at(-1)?.assignees, [{ id: 8, username: 'bo' }]);
    assert.deepEqual(refusals, []);

    // A person who left the project: GitLab creates the issue unassigned, and answers `201`.
    const count = gitlab.issues.get(42)?.length ?? 0;
    await store.create(note, client('42'), placed('9'));
    assert.equal(gitlab.issues.get(42)?.length, count + 1, 'one issue, unassigned');
    assert.deepEqual(gitlab.issues.get(42)?.at(-1)?.assignees, []);
    assert.deepEqual(refusals, [['42', 'assignee', 'GitLab did not assign the user 9']]);

    // A value that is no id of a GitLab user is not sent (review of #1030): one issue, unassigned.
    const posts = () =>
      gitlab.calls.filter((call) => call.method === 'POST' && call.path === '/api/v4/projects/42/issues').length;
    const before = posts();
    await store.create(note, client('42'), placed('not-a-number'));
    assert.equal(posts(), before + 1, 'one creation, with no assignee');
    const unsent = gitlab.calls.findLast(
      (call) => call.method === 'POST' && call.path === '/api/v4/projects/42/issues',
    );
    assert.equal(JSON.parse(unsent?.body ?? '{}').assignee_ids, undefined);
    assert.deepEqual(refusals.at(-1), ['42', 'assignee', 'not-a-number is not the id of a GitLab user']);
    // Past 2^53 a JSON number is another number: such an id is not sent either.
    await store.create(note, client('42'), placed('9007199254740993'));
    assert.equal(posts(), before + 2);
    assert.deepEqual(refusals.at(-1), ['42', 'assignee', '9007199254740993 is not the id of a GitLab user']);

    // An input GitLab refuses: the same issue again without the assignee.
    await store.create(note, client('42'), placed('404404'));
    assert.equal(gitlab.issues.get(42)?.length, count + 4, 'one more issue, unassigned');
    assert.deepEqual(refusals.at(-1), ['42', 'assignee', 'GitLab responded 400']);
  });

  it('another client of the same project does not read these notes', async () => {
    assert.deepEqual(await store.findForPage({ ...query, clientId: 'other' }, client('42'), POLICY), []);
  });

  it('a project the token does not reach is a refusal of the project, for the health of the connector', async () => {
    await assert.rejects(store.create(note, client('77'), POLICY), GitlabProjectRefused);
    await assert.rejects(store.findForPage(query, client('77'), POLICY), GitlabProjectRefused);
  });

  it('a token GitLab refuses (unknown, expired or revoked: 401) is a refusal of the token', async () => {
    const revoked = createGitlabStore({
      http,
      target: async () => ({ ...target, token: 'glpat-revoked-0123456789abc' }),
    });
    await assert.rejects(revoked.create(note, client('42'), POLICY), GitlabTokenRefused);
    await assert.rejects(readGitlabUser(http, { ...target, token: 'glpat-revoked-0123456789abc' }), GitlabTokenRefused);
  });

  it('a GitLab that limits the rate, or is down, is no refusal: the widget keeps the note', async () => {
    for (const status of [429, 500, 503]) {
      gitlab.refuse(status);
      const error = await store.create(note, client('42'), POLICY).catch((thrown: unknown) => thrown);
      assert.ok(error instanceof StoreError, String(status));
      assert.ok(!(error instanceof GitlabProjectRefused) && !(error instanceof GitlabTokenRefused), String(status));
    }
    gitlab.refuse(undefined);
  });

  it('a destination names a project the token reaches as Reporter: a Guest token lists none', async () => {
    assert.equal(await readGitlabUser(http, target), 'project_42_bot');
    const listed = await listGitlabProjects(http, target);
    assert.deepEqual(
      listed.projects.map((project) => [project.id, project.path]),
      [
        ['42', 'acme/web'],
        ['43', 'acme/api'],
      ],
    );
    assert.equal(
      gitlab.calls.findLast((call) => call.path === '/api/v4/projects')?.query.get('min_access_level'),
      '20',
    );
    assert.deepEqual(
      (await listGitlabProjects(http, target, { search: 'api' })).projects.map((p) => p.id),
      ['43'],
    );
    assert.deepEqual((await listGitlabProjects(http, { ...target, token: GUEST })).projects, []);
    assert.equal((await readGitlabProject(http, target, '42'))?.path, 'acme/web');
    assert.equal(await readGitlabProject(http, target, '77'), undefined);
    assert.equal(await readGitlabProject(http, target, '../users'), undefined);
  });

  it('offers no next page after a full page that GitLab says is the last (review of #865)', async () => {
    const group = { ...target, token: GROUP };
    const first = await listGitlabProjects(http, group);
    assert.equal(first.projects.length, 50);
    assert.equal(first.next, undefined);
  });

  it('a self-managed instance under a path is called under that path', async () => {
    const under = { url: `${gitlab.origin}/gitlab`, token: TOKEN };
    assert.equal(await readGitlabUser(http, under), 'project_42_bot');
    assert.equal(gitlab.calls.at(-1)?.path, '/gitlab/api/v4/user');
  });
});

describe('the address and the token of a GitLab connector (FRU-623)', () => {
  it('no address is gitlab.com; a self-managed one is https, public, and cut to its instance', () => {
    assert.equal(parseGitlabUrl(undefined), GITLAB_COM);
    assert.equal(parseGitlabUrl('  '), GITLAB_COM);
    assert.equal(parseGitlabUrl('https://gitlab.acme.dev/'), 'https://gitlab.acme.dev');
    assert.equal(parseGitlabUrl('https://acme.dev/gitlab/group/web/-/issues'), 'https://acme.dev/gitlab/group/web');
    assert.equal(parseGitlabUrl('https://gitlab.acme.dev/api/v4'), 'https://gitlab.acme.dev');
    for (const refused of [
      'http://gitlab.acme.dev',
      'https://127.0.0.1',
      'https://10.0.0.8',
      'https://localhost',
      'https://user:pass@gitlab.acme.dev',
      'https://gitlab.acme.dev/?x=1',
      'not an address',
      42,
    ]) {
      assert.equal(parseGitlabUrl(refused), undefined, String(refused));
    }
    assert.equal(gitlabLabel('https://gitlab.com'), 'GitLab · gitlab.com');
    assert.equal(gitlabLabel('https://acme.dev/gitlab'), 'GitLab · acme.dev/gitlab');
  });

  it('takes a token as GitLab gives one: printable, with no space', () => {
    assert.equal(isAcceptableGitlabToken('glpat-short'), false);
    assert.equal(isAcceptableGitlabToken('glpat-with a space-0123456789'), false);
    assert.equal(isAcceptableGitlabToken(TOKEN), true);
  });

  it('the guarded fetch follows no redirect, and fails one unless it is asked for as it is (review of #865)', async () => {
    const hops: string[] = [];
    const server = createServer((request, response) => {
      hops.push(request.url ?? '');
      if (request.url === '/elsewhere') return response.end('{}');
      response.writeHead(302, { Location: '/elsewhere' });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await assert.rejects(readGitlabUser(http, { url: origin, token: TOKEN }), StoreError);
    await assert.rejects(http(`${origin}/api/v4/user`, {}), TypeError);
    assert.equal((await http(`${origin}/api/v4/user`, { redirect: 'manual' })).status, 302);
    assert.deepEqual(hops, ['/api/v4/user', '/api/v4/user', '/api/v4/user']);
  });

  it('the guarded fetch fails an answer past its limit, and keeps none of it (review of #865)', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      // Three chunks of 1 KB, past a limit of 1.5 KB: the third arrives after the cut, if at all.
      for (let index = 0; index < 3; index += 1) response.write('x'.repeat(1_024));
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const small = createGuardedFetch({ request: httpRequest as never, allows: () => true, maxBytes: 1_536 });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await assert.rejects(small(`${origin}/`, {}), /too long/);
    assert.equal(
      (await createGuardedFetch({ request: httpRequest as never, allows: () => true })(`${origin}/`, {})).status,
      200,
    );
  });

  it('the guarded fetch asks for no compression, and reads a body a proxy compressed anyway (review of #865)', async () => {
    const asked: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      asked.push(request.headers['accept-encoding'] as string | undefined);
      response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      response.end(gzipSync(JSON.stringify({ username: 'behind_a_proxy' })));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal(await readGitlabUser(http, { url: origin, token: TOKEN }), 'behind_a_proxy');
    assert.deepEqual(asked, ['identity']);
    const answer = await http(`${origin}/api/v4/user`, {});
    assert.equal(answer.headers.get('content-encoding'), null);
    assert.equal(answer.headers.get('content-length'), null);
    // 8 MB of zeros, a few kilobytes on the wire, past the limit once unpacked: refused.
    const bomb = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip' });
      response.end(gzipSync(Buffer.alloc(8 * 1024 * 1024 + 1)));
    });
    await new Promise<void>((resolve) => bomb.listen(0, '127.0.0.1', resolve));
    servers.push(bomb);
    await assert.rejects(http(`http://127.0.0.1:${(bomb.address() as AddressInfo).port}/`, {}), TypeError);
  });

  it('the guarded fetch writes the headers of the connection itself, whatever the caller gives (review of #865)', async () => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server = createServer((request, response) => {
      seen.push(request.headers);
      request.resume();
      request.on('end', () => response.end('{}'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await http(`${origin}/`, {
      method: 'POST',
      headers: {
        'Content-Length': '999',
        'Transfer-Encoding': 'chunked',
        Host: 'internal.acme',
        Connection: 'upgrade',
      },
      body: 'four',
    });
    assert.equal(seen[0]?.host, new URL(origin).host);
    assert.equal(seen[0]?.['content-length'], '4');
    assert.equal(seen[0]?.['transfer-encoding'], undefined);
    assert.notEqual(seen[0]?.connection, 'upgrade');
  });

  it('the guarded fetch closes the socket of an answer it cuts, or a redirect it refuses (review of #865)', async () => {
    const closed: string[] = [];
    const server = createServer((request, response) => {
      request.socket.on('close', () => closed.push(request.url ?? ''));
      if (request.url === '/moved') {
        response.writeHead(302, { Location: '/elsewhere' });
        // The answer goes on, and never ends by itself.
        response.write('.');

        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      // An answer that never ends: only the client can end it.
      const timer = setInterval(() => response.write('x'.repeat(1_024)), 5);
      response.on('close', () => clearInterval(timer));
    });
    server.keepAliveTimeout = 60_000;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const small = createGuardedFetch({ request: httpRequest as never, allows: () => true, maxBytes: 4_096 });
    await assert.rejects(small(`${origin}/endless`, {}), /too long/);
    await assert.rejects(small(`${origin}/moved`, {}), /redirect/);
    // The server sees both sockets close, well before a caller's timeout.
    for (let wait = 0; wait < 50 && closed.length < 2; wait += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(closed.sort(), ['/endless', '/moved']);
  });

  it('the guarded fetch of the worker refuses the loopback by default', async () => {
    const gitlab = await fakeGitlab({ [TOKEN]: { user: 'bot', projects: {} } });
    const guarded = createGuardedFetch({ request: httpRequest as never });
    await assert.rejects(readGitlabUser(guarded, { url: gitlab.origin, token: TOKEN }), StoreError);
    await assert.rejects(
      readGitlabUser(guarded, { url: gitlab.origin.replace('127.0.0.1', 'localhost'), token: TOKEN }),
      StoreError,
    );
    assert.equal(gitlab.calls.length, 0);
  });
});

/**
 * The routes a browser calls, with the plugin of this build (`trackers/gitlab.ts`). The instance is
 * `https://gitlab.acme.test`: an https address with a name, as a person types it. The `http` of the
 * worker sends that name to the fake, on the loopback.
 */
const SECRETS_KEY = 'a-secret-that-opens-the-connectors-of-gitlab';
const SITE = 'https://staging.acme.dev';
const INSTANCE = 'https://gitlab.acme.test';
const opened = worlds();
afterEach(() => {
  withoutTestPlugins();
  useGitlabHttpForTests(undefined);
});

describe('a GitLab connector through the routes of the console (FRU-623)', async () => {
  const gitlab = await fakeGitlab({ [TOKEN]: { user: 'project_42_bot', projects: { 42: 30 } } });
  const toFake = (url: string | URL | Request, init?: RequestInit) =>
    http(String(url).replace(INSTANCE, gitlab.origin), init ?? {});

  async function setup() {
    useGitlabHttpForTests(toFake);
    const world = await opened({ env: { FRUITBACK_STORE: 'postgres', FRUITBACK_SECRETS_KEY: SECRETS_KEY } });
    const env: World = {
      ...world,
      context: {
        ...world.context,
        store: createPostgresNoteStore(world.database),
        // The worker's own `http` reaches nothing here: the plugin calls GitLab through its guard.
        trackerHttp: async () => {
          throw new TypeError('the plugin of GitLab called the http of the worker');
        },
      },
    };
    const { id, token } = await signInTo(env, 'owner@acme.dev');
    const workspace = await env.accounts.createWorkspace('Acme', id);
    const site = await env.accounts.addSite(workspace.id, { origin: SITE, visibility: 'everyone' });

    return { env, token, workspace, site, base: `/console/workspaces/${workspace.id}` };
  }
  const connect = (world: Awaited<ReturnType<typeof setup>>, body: Record<string, unknown>) =>
    callOn(world.env, 'POST', `${world.base}/connectors`, { token: world.token, body: { kind: 'gitlab', ...body } });

  it('calls GitLab through its guard, whatever http the worker hands it (review of #865)', async () => {
    useGitlabHttpForTests(undefined);
    const plugin = pluginOf('gitlab');
    // The worker's http would send the name of the instance to the fake. The guard resolves the name
    // itself, finds no address for a `.test` name, and nothing reaches the fake.
    const before = gitlab.calls.length;
    const refused = await plugin
      ?.connect?.({ url: INSTANCE, token: TOKEN }, { http: toFake as typeof fetch, now: Date.now })
      .catch((error: unknown) => error);
    assert.ok(refused instanceof StoreError, String(refused));
    assert.equal(gitlab.calls.length, before);
  });

  it('ships in this build, by a token', () => {
    assert.equal(pluginOf('gitlab')?.name, 'GitLab');
    assert.equal(pluginOf('gitlab')?.oauth, undefined);
  });

  it('refuses an address or a token before anything is kept, and keeps none that GitLab refuses', async () => {
    const world = await setup();
    for (const [body, error] of [
      [{ url: 'http://gitlab.acme.test', token: TOKEN }, 'invalid-address'],
      [{ url: 'https://10.1.2.3', token: TOKEN }, 'invalid-address'],
      [{ url: INSTANCE, token: 'short' }, 'invalid-token'],
      [{ url: INSTANCE, token: 'glpat-revoked-0123456789abc' }, 'key-refused'],
    ] as const) {
      const refused = await connect(world, body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.deepEqual(await refused.json(), { error });
    }
    assert.deepEqual(await world.env.accounts.connectors(world.workspace.id), []);
  });

  it('keeps the token sealed with its instance, lists the projects, and writes a note in the one a site chose', async () => {
    const world = await setup();
    const made = await connect(world, { url: `${INSTANCE}/`, token: TOKEN });
    assert.equal(made.status, 201, await made.clone().text());
    const connector = (await made.json()) as { id: string; label: string };
    assert.equal(connector.label, 'GitLab · gitlab.acme.test');
    const kept = await world.env.accounts.sealedKey(connector.id);
    assert.ok(!(kept?.sealed ?? '').includes(TOKEN));
    assert.deepEqual(readTrackerCredential(open(kept?.sealed as string, SECRETS_KEY) as string), {
      via: 'token',
      token: TOKEN,
      extra: { url: INSTANCE },
    });

    const places = await callOn(world.env, 'GET', `${world.base}/connectors/${connector.id}/places`, {
      token: world.token,
    });
    assert.equal(places.status, 200, await places.clone().text());
    assert.deepEqual(await places.json(), { places: [{ id: '42', name: 'acme/web' }] });

    const wrong = await callOn(world.env, 'POST', `${world.base}/sites/${world.site.id}/destination`, {
      token: world.token,
      body: { connector: connector.id, teamId: '../users' },
    });
    assert.equal(wrong.status, 400);
    const set = await callOn(world.env, 'POST', `${world.base}/sites/${world.site.id}/destination`, {
      token: world.token,
      body: { connector: connector.id, teamId: '42' },
    });
    assert.equal(set.status, 200, await set.clone().text());
    const [site] = await world.env.accounts.sites(world.workspace.id);
    assert.equal(site?.destinations[0]?.label, 'GitLab · acme/web');

    const base = noteFixture();
    const written = await callOn(world.env, 'POST', '/feedback', {
      origin: SITE,
      body: { ...base, page: { ...base.page, url: `${SITE}/pricing` }, client: { id: world.site.id } },
    });
    assert.equal(written.status, 201, await written.clone().text());
    const issue = gitlab.issues.get(42)?.at(-1);
    assert.deepEqual(issue?.labels, ['fruitback', `fruitback:${world.site.id}`]);
  });

  it('says on the connector a token that GitLab revoked, and a project it refuses', async () => {
    const world = await setup();
    const made = await connect(world, { url: INSTANCE, token: TOKEN });
    const { id } = (await made.json()) as { id: string };
    const attention = async () =>
      (await world.env.accounts.connectors(world.workspace.id)).find((each) => each.id === id)?.attention?.reason;
    // A project the token lost since the destination was written: the note is refused, and said.
    await world.env.accounts.setDestinations(world.workspace.id, world.site.id, [{ connector: id, teamId: '77' }]);
    const base = noteFixture();
    const refused = await callOn(world.env, 'POST', '/feedback', {
      origin: SITE,
      body: { ...base, page: { ...base.page, url: `${SITE}/pricing` }, client: { id: world.site.id } },
    });
    assert.equal(refused.status, 502);
    assert.equal(await attention(), 'key-lacks-access');

    gitlab.refuse(401);
    const revoked = await callOn(world.env, 'GET', `${world.base}/connectors/${id}/places`, { token: world.token });
    gitlab.refuse(undefined);
    assert.equal(revoked.status, 502);
    assert.equal(await attention(), 'key-refused');
  });

  it('lists the members of a project a site sends to, keeps one, and answers 502 for a project it lost (review of #1030)', async () => {
    const world = await setup();
    const made = await connect(world, { url: INSTANCE, token: TOKEN });
    const { id } = (await made.json()) as { id: string };
    await world.env.accounts.setDestinations(world.workspace.id, world.site.id, [
      { connector: id, teamId: '42' },
      { connector: id, teamId: '77' },
    ]);
    const people = (place: string) =>
      callOn(world.env, 'GET', `${world.base}/connectors/${id}/people?place=${place}`, { token: world.token });
    const save = (place: string, assignee: string) =>
      callOn(world.env, 'POST', `${world.base}/connectors/${id}/settings`, {
        token: world.token,
        body: { place, places: { [place]: { assignee } } },
      });

    const listed = await people('42');
    assert.equal(listed.status, 200, await listed.clone().text());
    assert.deepEqual(
      ((await listed.json()) as { people: { id: string }[] }).people.map((each) => each.id),
      ['7', '8'],
    );
    assert.deepEqual(await (await save('42', '9')).json(), { error: 'unknown-assignee', assignee: '9' });
    assert.equal((await save('42', '8')).status, 200);

    // Project 77: the token does not reach it, GitLab answers 404.
    assert.equal((await people('77')).status, 502);
    assert.equal((await save('77', '7')).status, 502);
    assert.deepEqual((await world.env.accounts.sealedKey(id))?.settings.places, { '42': { assignee: '8' } });
  });
});

describe('the labels and the milestone of a GitLab project (FRU-749)', async () => {
  const gitlab = await fakeGitlab({ [TOKEN]: { user: 'project_42_bot', projects: { 42: 30 } } });
  const target = { url: gitlab.origin, token: TOKEN };
  const store = createGitlabStore({ http, target: async () => target, statusSource: 'con_gl' });
  function policyWith(settings: { labels?: string[]; milestone?: string }) {
    const refused: { place: string; setting: string; cause: string }[] = [];
    const policy: ClientPolicy = {
      ...POLICY,
      places: { '42': settings },
      settingRefused: async (place, setting, cause) => {
        refused.push({ place, setting, cause });
      },
    };

    return { policy, refused };
  }
  const posted = () =>
    gitlab.calls
      .filter((call) => call.method === 'POST' && call.path === '/api/v4/projects/42/issues')
      .map((call) => JSON.parse(call.body) as { labels: string; milestone_id?: number })
      .map(({ labels, milestone_id }) => ({ labels, milestone_id }));

  it('offers the labels of the project, less the labels of the read, and its active milestones', async () => {
    assert.deepEqual(await listGitlabOptions(http, target, '42'), {
      labels: [
        { id: 'bug', name: 'bug' },
        { id: 'web', name: 'web' },
      ],
      milestones: [{ id: '7', name: 'v1' }],
    });
  });

  it('creates the issue with the labels of the place beside the labels of the read, and its milestone', async () => {
    gitlab.calls.length = 0;
    const { policy, refused } = policyWith({ labels: ['bug'], milestone: '7' });
    await store.create(note, client('42'), policy);

    assert.deepEqual(posted(), [{ labels: 'fruitback,fruitback:acme,bug', milestone_id: 7 }]);
    assert.deepEqual(refused, []);
  });

  it('reads a milestone in the answer as set, whatever its id, and a milestone of null as dropped (review of #1034)', async () => {
    const answered = (milestone: unknown): typeof http =>
      (async (input: Parameters<typeof http>[0], init?: Parameters<typeof http>[1]) => {
        const response = await http(input, init);
        if (init?.method !== 'POST' || !String(input).endsWith('/projects/42/issues')) return response;
        const body = (await response.json()) as Record<string, unknown>;

        return Response.json({ ...body, milestone }, { status: response.status });
      }) as typeof http;
    for (const [milestone, refusals] of [
      [{ id: 901, iid: 1, title: 'v1' }, []],
      [null, [{ place: '42', setting: 'milestone', cause: 'GitLab did not set the milestone 7' }]],
    ] as const) {
      const { policy, refused } = policyWith({ milestone: '7' });
      const told = createGitlabStore({ http: answered(milestone), target: async () => target, statusSource: 'con_gl' });
      await told.create(note, client('42'), policy);
      assert.deepEqual(refused, refusals);
    }
  });

  it('creates the issue again without a milestone GitLab does not find, and says so', async () => {
    gitlab.calls.length = 0;
    const { policy, refused } = policyWith({ labels: ['bug'], milestone: '8' });
    const created = await store.create(note, client('42'), policy);

    assert.ok(created.identifier.startsWith('#'), 'the note is not lost for a setting');
    assert.deepEqual(posted(), [
      { labels: 'fruitback,fruitback:acme,bug', milestone_id: 8 },
      { labels: 'fruitback,fruitback:acme,bug', milestone_id: undefined },
    ]);
    assert.deepEqual(refused, [{ place: '42', setting: 'milestone', cause: 'GitLab responded 404 for this project' }]);
  });
});
