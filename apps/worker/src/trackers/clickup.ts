import { createHash } from 'node:crypto';
import {
  FRUITBACK_LABEL,
  type Note,
  type NoteComment,
  type NoteIssue,
  type NoteStage,
  buildIssueDescription,
  buildIssueTitle,
  noteIssueSchema,
  parseNoteFromDescription,
} from '@fruitback/shared';
import { z } from 'zod';
import type { ClientConfig } from '../clients.ts';
import {
  MAX_OPTIONS,
  MAX_PEOPLE,
  type PlaceOptions,
  type TrackerPerson,
  askedSettings,
  createWithSettings,
  isReadLabel,
  placeDefaultsOf,
} from '../destination-settings.ts';
import type { StageExceptions } from '../linear.ts';
import { type FilesAnswer, type NoteStore, StoreError, type TrackerState } from '../store.ts';
import {
  type Http,
  type TrackerAccess,
  TrackerInputRefused,
  TrackerKeyForbidden,
  TrackerKeyRefused,
  type TrackerPlugin,
} from './plugin.ts';

/**
 * ClickUp, a connector of a plugin (FRU-625).
 *
 * **It connects by OAuth where the operator made a ClickUp app, else by a personal token.** ClickUp's
 * page on authentication says: « For apps or integrations that other people use, use the OAuth flow »,
 * and « Use a personal API token for individual or testing purposes ». So the card offers the consent
 * where `FRUITBACK_CLICKUP_OAUTH` is set, and a personal token for a team that runs its own server
 * with no app. Neither expires: ClickUp says that its access token « currently does not expire », and
 * that a personal token never does. Both are sealed like every key.
 *
 * A place is a list of ClickUp. A note is a task of the list, with the tags `fruitback` and the tag
 * of its page, which a read filters on; the note is in a code block of its Markdown description.
 */

const API = 'https://api.clickup.com/api';
const CONSENT = 'https://app.clickup.com/api';
const CALL_TIMEOUT_MS = 10_000;

/**
 * A token of OAuth of ClickUp does not expire, so the worker keeps it with an end a century away,
 * and never refreshes it. A safe date, not `MAX_SAFE_INTEGER`: no sum with it leaves the integers
 * (balanced review of #868).
 */
const CENTURY_MS = 100 * 365 * 24 * 60 * 60 * 1_000;

/** A list id of ClickUp: a number, written as a string. */
const LIST = /^[0-9]{1,20}$/;

/** The tasks of one answer of `GET /list/{id}/task`, and the pages a read asks for at most. */
const TASKS_PER_PAGE = 100;
const TASK_PAGES = 10;
/** The replies of a note that a read shows, the newest. */
const COMMENTS_PER_TASK = 50;
/** The tasks whose replies are read at once. */
const COMMENT_READS_AT_ONCE = 4;
/** The spaces a page of places walks, each with its folders and its lists. */
const SPACES_PER_PAGE = 5;

/**
 * The tag of the notes of one client on one page: ClickUp keeps a tag in lower case, and a read
 * filters on it. The client is in it, so that two sites that send to one list never share the tasks
 * of a read, nor its pages (balanced review of #868).
 */
export function pageTag(url: string, client: string | undefined): string {
  const named = JSON.stringify([client ?? '', url]);

  return `${FRUITBACK_LABEL}-page-${createHash('sha256').update(named).digest('hex').slice(0, 20)}`;
}

/** What the type of a status of ClickUp says, as the stage of a pin. */
export function clickupStage(type: string | undefined): NoteStage {
  if (type === 'custom') return 'progress';
  if (type === 'done' || type === 'closed') return 'done';

  return 'new';
}

export const CLICKUP_STAGES: readonly NoteStage[] = ['new', 'progress', 'done'];

/** The key of a status: its name, which ClickUp compares without case, in lower case. */
const statusKey = (name: string): string => name.trim().toLowerCase();

function authorizationOf(credential: Awaited<ReturnType<TrackerAccess['credential']>>): string {
  // A personal token goes as it is; a token of OAuth with `Bearer`, as ClickUp's page shows each.
  return credential.via === 'token' ? credential.token : `Bearer ${credential.accessToken}`;
}

/**
 * ClickUp answered a status that is no refusal and no success: a ClickUp that is down, or a `400`.
 * `said`: the words of its answer (`err`), for the cause of a setting it refused (FRU-746).
 */
export class ClickupAnswered extends StoreError {
  readonly status: number;
  readonly said: string | undefined;

  constructor(status: number, said?: string) {
    super(`ClickUp responded ${status}`);
    this.status = status;
    this.said = said;
  }
}

/**
 * A call to ClickUp. `401` is a token that ClickUp refuses. `403` is a refusal of rights, and so is a
 * `404` on a list (`list: true`), which ClickUp answers for a list the token cannot reach. Anything
 * else is a ClickUp that is down.
 */
async function call(
  http: Http,
  authorization: string,
  path: string,
  init: RequestInit = {},
  { list = false }: { list?: boolean } = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await http(`${API}${path}`, {
      ...init,
      headers: { Accept: 'application/json', Authorization: authorization, ...init.headers },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new StoreError('ClickUp could not be reached');
  }
  if (response.status === 401) throw new TrackerKeyRefused('ClickUp refuses the token of this connector');
  if (response.status === 403 || (list && response.status === 404)) {
    throw new TrackerKeyForbidden(`ClickUp responded ${response.status} for this list`);
  }
  if (!response.ok) {
    const said = z.object({ err: z.string().min(1) }).safeParse(await response.json().catch(() => undefined));
    throw new ClickupAnswered(response.status, said.success ? said.data.err : undefined);
  }

  return response.json().catch(() => {
    throw new StoreError('ClickUp answered no JSON');
  });
}

async function clickup(access: TrackerAccess, path: string, init: RequestInit = {}, options = {}): Promise<unknown> {
  return call(access.http, authorizationOf(await access.credential()), path, init, options);
}

const teamsSchema = z.object({ teams: z.array(z.object({ id: z.string(), name: z.string() })) });
const userSchema = z.object({ user: z.object({ username: z.string().nullable().optional() }) });
const listSchema = z.object({
  id: z.string(),
  name: z.string(),
  folder: z.object({ id: z.string(), name: z.string(), hidden: z.boolean().optional() }).optional(),
  space: z.object({ id: z.string(), name: z.string() }).optional(),
  statuses: z
    .array(z.object({ status: z.string(), type: z.string().optional(), color: z.string().optional() }))
    .optional(),
});

const taskSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  url: z.string().optional(),
  markdown_description: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  date_updated: z.string().nullable().optional(),
  status: z.object({ status: z.string(), type: z.string().optional() }).optional(),
  tags: z.array(z.object({ name: z.string() })).optional(),
});

/** The teams of ClickUp (« Workspaces ») that the token reaches, for its label. */
async function teamsOf(http: Http, authorization: string): Promise<{ id: string; name: string }[]> {
  const parsed = teamsSchema.safeParse(await call(http, authorization, '/v2/team'));
  if (!parsed.success) throw new StoreError('ClickUp returned no Workspaces');

  return parsed.data.teams;
}

function labelOf(teams: readonly { name: string }[]): string {
  const [first] = teams;
  if (first === undefined) return 'ClickUp';

  return teams.length === 1 ? `ClickUp · ${first.name}` : `ClickUp · ${first.name} +${teams.length - 1}`;
}

/**
 * The tags of a note, made in the space of its list first: a read filters on them, so a task without
 * them would be lost to its page. A tag that exists already is no failure.
 */
async function ensureTags(access: TrackerAccess, space: string, tags: readonly string[]): Promise<void> {
  let refused = false;
  for (const name of tags) {
    try {
      await clickup(access, `/v2/space/${space}/tag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: { name } }),
      });
    } catch (error) {
      // ClickUp answers `400` for a tag of the space that exists. Any refusal of rights stops the note.
      if (error instanceof TrackerKeyRefused || error instanceof TrackerKeyForbidden) throw error;
      if (!(error instanceof ClickupAnswered) || error.status !== 400) throw error;
      refused = true;
    }
  }
  if (!refused) return;
  // A `400` can say something else than « it exists »: the tags of the space are read, and a note
  // whose tag is not there is not written, since no read would find it (balanced review of #868).
  const kept = z
    .object({ tags: z.array(z.object({ name: z.string() })) })
    .safeParse(await clickup(access, `/v2/space/${space}/tag`));
  const names = new Set(kept.success ? kept.data.tags.map((each) => each.name.toLowerCase()) : []);
  if (tags.some((name) => !names.has(name.toLowerCase()))) {
    throw new StoreError('ClickUp did not keep the tags of the note in the space of its list');
  }
}

const spaceTagsSchema = z.object({ tags: z.array(z.object({ name: z.string() })) });

/** The tags of a space, in lower case as ClickUp keeps them (`GET /space/{id}/tag`). */
async function spaceTagsOf(access: TrackerAccess, space: string): Promise<string[]> {
  const read = spaceTagsSchema.safeParse(await clickup(access, `/v2/space/${space}/tag`));
  if (!read.success) throw new StoreError('ClickUp returned no tags');

  return read.data.tags.map((each) => each.name.toLowerCase());
}

/** FRU-749: the priorities of ClickUp, by the number its API takes. */
export const CLICKUP_PRIORITIES = [
  { id: '1', name: 'Urgent' },
  { id: '2', name: 'High' },
  { id: '3', name: 'Normal' },
  { id: '4', name: 'Low' },
] as const;

/**
 * What a ClickUp list offers (FRU-749): the tags of its space, less the tags of the read, and the four
 * priorities (« Get Space Tags », read on 2026-11-30). A tag is its name, in lower case.
 */
async function optionsOf(access: TrackerAccess, place: string): Promise<PlaceOptions> {
  const list = await listOf(access, place);
  const tags = list.space === undefined ? [] : await spaceTagsOf(access, list.space.id);

  return {
    labels: tags
      .filter((name) => !isReadLabel(name))
      .slice(0, MAX_OPTIONS)
      .map((name) => ({ id: name, name })),
    priorities: CLICKUP_PRIORITIES.map((priority) => ({ ...priority })),
  };
}

/** A date of ClickUp, milliseconds as a string, as ISO; an empty string for one that is not a date. */
function dateOf(value: string | null | undefined): string {
  const moment = value === undefined || value === null || value.trim() === '' ? Number.NaN : Number(value);

  return Number.isFinite(moment) && Math.abs(moment) <= 8.64e15 ? new Date(moment).toISOString() : '';
}

async function listOf(access: TrackerAccess, list: string | undefined): Promise<z.infer<typeof listSchema>> {
  if (list === undefined || !LIST.test(list)) throw new StoreError('This destination names no ClickUp list');
  const parsed = listSchema.safeParse(await clickup(access, `/v2/list/${list}`, {}, { list: true }));
  if (!parsed.success) throw new StoreError('ClickUp returned no list');

  return parsed.data;
}

async function sendFiles(
  access: TrackerAccess,
  task: string,
  files: readonly { id: string; name: string; type: string; content: Uint8Array }[],
): Promise<FilesAnswer> {
  const sent: string[] = [];
  const lost: string[] = [];
  for (const file of files) {
    const form = new FormData();
    form.append('attachment', new Blob([new Uint8Array(file.content)], { type: file.type }), file.name);
    try {
      await clickup(access, `/v2/task/${task}/attachment`, { method: 'POST', body: form });
      sent.push(file.id);
    } catch (error) {
      console.error(
        `[fruitback] a file of a note did not reach ClickUp: ${error instanceof Error ? error.message : String(error)}`,
      );
      lost.push(file.id);
    }
  }

  return { sent, lost, waiting: [] };
}

const commentsSchema = z.object({
  comments: z.array(
    z.object({
      id: z.string(),
      comment_text: z.string().optional(),
      date: z.string().optional(),
      user: z.object({ username: z.string().nullable().optional() }).optional(),
    }),
  ),
});

async function commentsOf(access: TrackerAccess, task: string): Promise<NoteComment[]> {
  const parsed = commentsSchema.safeParse(await clickup(access, `/v2/task/${task}/comment`));
  if (!parsed.success) return [];

  // ClickUp lists the newest first; a thread reads oldest first.
  return parsed.data.comments
    .slice(0, COMMENTS_PER_TASK)
    .reverse()
    .map((comment) => ({
      id: comment.id,
      body: comment.comment_text ?? '',
      createdAt: dateOf(comment.date),
      ...(comment.user?.username ? { author: comment.user.username } : {}),
    }));
}

/**
 * Whether `value` is the id of a ClickUp user, as `assignees` takes it: digits that a JSON number holds
 * exactly. A longer one would reach ClickUp as another number (review of #1030).
 */
function isClickupUserId(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
}

const createdTaskSchema = z.object({
  id: z.string(),
  url: z.string().optional(),
  // FRU-748: who ClickUp assigned (« Create Task » answers `assignees`).
  assignees: z
    .array(z.object({ id: z.number() }))
    .nullable()
    .optional(),
});

const teamMembersSchema = z.object({
  teams: z.array(
    z.object({
      id: z.string(),
      members: z
        .array(z.object({ user: z.object({ id: z.number(), username: z.string().nullable().optional() }) }))
        .optional(),
    }),
  ),
});

/**
 * The people a task of `list` can be assigned to (FRU-748): the members of the Workspace that holds
 * the list, as « Get Teams » lists them. The documentation of « Create Task » says to take the ids of
 * `assignees` there. « Get List Members » would give only the people with an explicit access to the
 * list, not the ones of its space. A member who cannot reach the list is refused or left out at the
 * creation, and the destination says so. A member with no username is named by its id: Fruitback
 * reads no address. `MAX_PEOPLE` at most.
 */
async function listMembersOf(access: TrackerAccess, place: string): Promise<TrackerPerson[]> {
  const list = await listOf(access, place);
  if (list.space === undefined) throw new StoreError('ClickUp said no space of this list');
  const authorization = authorizationOf(await access.credential());
  const read = teamMembersSchema.safeParse(await call(access.http, authorization, '/v2/team'));
  if (!read.success) throw new StoreError('ClickUp returned no Workspaces');
  for (const team of read.data.teams) {
    const spaces = spacesSchema.safeParse(
      await call(access.http, authorization, `/v2/team/${team.id}/space?archived=false`),
    );
    if (!spaces.success) throw new StoreError('ClickUp returned no spaces');
    if (!spaces.data.spaces.some((space) => space.id === list.space?.id)) continue;

    return (team.members ?? [])
      .map(({ user }) => ({ id: String(user.id), name: user.username ?? String(user.id) }))
      .slice(0, MAX_PEOPLE);
  }

  return [];
}

function createClickupStore(
  access: TrackerAccess,
  { connector, stages = {} }: { connector: string; stages?: StageExceptions },
): NoteStore {
  return {
    name: 'clickup',
    stages: CLICKUP_STAGES,
    attachments: true,
    scope: (client) => `${connector}:${client?.teamId ?? ''}`,

    async create(note: Note, client: ClientConfig | undefined, policy, files = []) {
      const list = await listOf(access, client?.teamId);
      const tags = [FRUITBACK_LABEL, pageTag(note.page.url, note.client?.id)];
      // A list of no space would take tags that ClickUp drops: no read would find its task (review of #868).
      if (list.space === undefined) throw new StoreError('ClickUp said no space of this list');
      await ensureTags(access, list.space.id, tags);
      // FRU-748: the assignee of the place, the id of a ClickUp user, a number. A value that is no
      // number is not sent; a person ClickUp refuses (`400`) or leaves out leaves the task unassigned,
      // and the destination says so.
      const place = placeDefaultsOf(policy, client?.teamId, client?.projectId);
      // FRU-746: the status of arrival, by its name, as the list has it now.
      const wanted = place?.settings.state;
      const status =
        wanted === undefined ? undefined : (list.statuses ?? []).find((each) => statusKey(each.status) === wanted);
      const kept = place?.settings.assignee;
      const assignee = kept !== undefined && isClickupUserId(kept) ? Number(kept) : undefined;
      if (kept !== undefined && assignee === undefined) {
        await place?.refused('assignee', `${kept} is not the id of a ClickUp user`);
      }
      // FRU-749: the tags of the place, among the tags the space has now (ClickUp drops another one with
      // no error), and the priority, 1 to 4.
      const settings = place?.settings ?? {};
      const wantedTags = (settings.labels ?? []).filter((name) => !tags.includes(name));
      const present = wantedTags.length === 0 ? [] : await spaceTagsOf(access, list.space.id);
      const own = wantedTags.filter((name) => present.includes(name.toLowerCase()));
      let sent = false;
      const created = createdTaskSchema.safeParse(
        await createWithSettings(
          askedSettings(
            {
              ...settings,
              state: status === undefined ? undefined : settings.state,
              assignee: assignee === undefined ? undefined : settings.assignee,
              labels: own,
            },
            ['state', 'assignee', 'labels', 'priority'],
          ),
          (asked) => {
            sent = asked.includes('assignee');

            return clickup(
              access,
              `/v2/list/${list.id}/task`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: buildIssueTitle(note, { ...policy.issueText, maxLength: 250 }),
                  markdown_content: buildIssueDescription(note, {
                    ...policy.issueText,
                    ...(policy.locale === undefined ? {} : { locale: policy.locale }),
                  }),
                  tags: asked.includes('labels') ? [...tags, ...own] : tags,
                  ...(asked.includes('state') && status !== undefined ? { status: status.status } : {}),
                  ...(asked.includes('priority') ? { priority: Number(settings.priority) } : {}),
                  ...(sent ? { assignees: [assignee] } : {}),
                }),
              },
              { list: true },
            );
          },
          (error) => error instanceof ClickupAnswered && error.status === 400,
          place?.refused,
          (error) =>
            error instanceof ClickupAnswered && error.said !== undefined
              ? `${error.message}: ${error.said}`
              : String(error instanceof Error ? error.message : error),
        ),
      );
      // A person who cannot reach the list can be left out of a task that ClickUp still creates.
      const assigned = created.success ? created.data.assignees : undefined;
      if (sent && assigned != null && !assigned.some((each) => each.id === assignee)) {
        await place?.refused('assignee', `ClickUp did not assign the user ${kept}`);
      }
      // A status removed from the list since it was chosen: the task opened in the first one.
      if (wanted !== undefined && status === undefined) {
        await place?.refused('state', 'This status is no longer in the list');
      }
      const gone = wantedTags.filter((name) => !own.includes(name));
      if (gone.length > 0) await place?.refused('labels', `No longer in the space: ${gone.join(', ')}`);
      if (!created.success) throw new StoreError('ClickUp returned no task');
      const issue = {
        id: created.data.id,
        identifier: `#${created.data.id}`,
        url: created.data.url ?? `https://app.clickup.com/t/${created.data.id}`,
      };
      if (files.length === 0) return issue;

      return { ...issue, files: await sendFiles(access, created.data.id, files) };
    },

    async findForPage(query, client, policy) {
      const list = client?.teamId;
      if (list === undefined || !LIST.test(list)) throw new StoreError('This destination names no ClickUp list');
      const tag = pageTag(query.url, query.clientId);
      const rows: unknown[] = [];
      for (let page = 0; page < TASK_PAGES; page += 1) {
        const params = new URLSearchParams({
          include_markdown_description: 'true',
          include_closed: 'true',
          subtasks: 'true',
          order_by: 'created',
          page: String(page),
        });
        params.append('tags[]', tag);
        const answer = z
          .object({ tasks: z.array(z.unknown()), last_page: z.boolean().optional() })
          .safeParse(await clickup(access, `/v2/list/${list}/task?${params}`, {}, { list: true }));
        if (!answer.success) throw new StoreError('ClickUp returned no tasks');
        rows.push(...answer.data.tasks);
        // A full page leads to the next one, whatever `last_page` says or leaves out (review of #868).
        if (answer.data.last_page === true || answer.data.tasks.length < TASKS_PER_PAGE) break;
      }

      const matched = rows.flatMap((each) => {
        const task = taskSchema.safeParse(each);
        if (!task.success) return [];
        // The tag selects the tasks, and the note confirms the page and the client.
        if (!(task.data.tags ?? []).some((each) => each.name.toLowerCase() === tag)) return [];
        const parsed = parseNoteFromDescription(task.data.markdown_description ?? task.data.description ?? '');
        if (!parsed.ok || parsed.note.page.url !== query.url) return [];
        if (query.clientId && parsed.note.client?.id !== query.clientId) return [];

        return [{ task: task.data, note: parsed.note }];
      });

      const read: NoteIssue[] = [];
      for (let at = 0; at < matched.length; at += COMMENT_READS_AT_ONCE) {
        const batch = await Promise.all(
          matched.slice(at, at + COMMENT_READS_AT_ONCE).map(async ({ task, note }) => {
            const status = task.status;
            const key = status === undefined ? undefined : statusKey(status.status);
            const stage =
              key !== undefined && Object.hasOwn(stages, key) ? (stages[key] as NoteStage) : clickupStage(status?.type);
            const comments = policy.showComments ? await commentsOf(access, task.id) : undefined;

            return noteIssueSchema.safeParse({
              id: task.id,
              identifier: `#${task.id}`,
              url: task.url ?? `https://app.clickup.com/t/${task.id}`,
              title: task.name ?? '',
              stage,
              stateName: status?.status ?? '',
              ...(key === undefined ? {} : { status: `${connector}:${key}` }),
              updatedAt: dateOf(task.date_updated),
              ...(comments === undefined ? {} : { comments }),
              note,
            });
          }),
        );
        for (const each of batch) if (each.success) read.push(each.data);
      }

      return read;
    },

    // FRU-368: the statuses of the list, each with the stage of its type.
    async trackerStates(client): Promise<TrackerState[]> {
      const list = await listOf(access, client?.teamId);

      return (list.statuses ?? []).map((status) => ({
        id: statusKey(status.status),
        name: status.status,
        stage: clickupStage(status.type),
        ...(status.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(status.color) ? { color: status.color } : {}),
      }));
    },
  };
}

const spacesSchema = z.object({ spaces: z.array(z.object({ id: z.string(), name: z.string() })) });
const foldersSchema = z.object({
  folders: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      lists: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
    }),
  ),
});
const listsSchema = z.object({ lists: z.array(z.object({ id: z.string(), name: z.string() })) });

/** The spaces of every Workspace the token reaches, in order: the walk of the places goes through them. */
async function spacesOf(access: TrackerAccess): Promise<{ id: string; name: string }[]> {
  const authorization = authorizationOf(await access.credential());
  const spaces: { id: string; name: string }[] = [];
  for (const team of await teamsOf(access.http, authorization)) {
    const parsed = spacesSchema.safeParse(
      await call(access.http, authorization, `/v2/team/${team.id}/space?archived=false`),
    );
    if (!parsed.success) throw new StoreError('ClickUp returned no spaces');
    spaces.push(...parsed.data.spaces);
  }

  return spaces;
}

export const plugin: TrackerPlugin = {
  kind: 'clickup',
  name: 'ClickUp',
  envNames: { oauth: 'FRUITBACK_CLICKUP_OAUTH' },
  async connect(body, { http }) {
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    // A personal token of ClickUp starts with `pk_`.
    if (!/^pk_[A-Za-z0-9_]{8,200}$/.test(token)) throw new TrackerInputRefused('invalid-token');
    const user = userSchema.safeParse(await call(http, token, '/v2/user'));
    if (!user.success) throw new StoreError('ClickUp returned no user');

    return { label: labelOf(await teamsOf(http, token)), token };
  },
  oauth: {
    authorize: ({ clientId, redirectUri, state }) =>
      `${CONSENT}?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state })}`,
    async exchange({ code, client }, http, now) {
      let response: Response;
      try {
        response = await http(`${API}/v2/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ client_id: client.clientId, client_secret: client.clientSecret, code }),
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
      } catch {
        return undefined;
      }
      if (!response.ok) return undefined;
      const parsed = z
        .object({ access_token: z.string().min(1) })
        .safeParse(await response.json().catch(() => undefined));

      // No refresh token, and no end: ClickUp says its token does not expire.
      return parsed.success
        ? { accessToken: parsed.data.access_token, refreshToken: '', expiresAt: now + CENTURY_MS }
        : undefined;
    },
    // A token that never ends is never refreshed. A worker that asks anyway has a token ClickUp ended.
    refresh: async () => 'ended',
    async identify(tokens, http) {
      const teams = await teamsOf(http, `Bearer ${tokens.accessToken}`).catch(() => undefined);
      if (teams === undefined || teams.length === 0) return undefined;

      return { label: labelOf(teams) };
    },
  },
  async places(access, { search, after }) {
    const spaces = await spacesOf(access);
    const from = after !== undefined && /^[0-9]{1,4}$/.test(after) ? Number(after) : 0;
    const wanted = search?.toLowerCase();
    const places: { id: string; name: string }[] = [];
    for (const space of spaces.slice(from, from + SPACES_PER_PAGE)) {
      const folders = foldersSchema.safeParse(await clickup(access, `/v2/space/${space.id}/folder?archived=false`));
      const loose = listsSchema.safeParse(await clickup(access, `/v2/space/${space.id}/list?archived=false`));
      if (!folders.success || !loose.success) throw new StoreError('ClickUp returned no lists');
      for (const list of loose.data.lists) places.push({ id: list.id, name: `${space.name} › ${list.name}` });
      for (const folder of folders.data.folders) {
        for (const list of folder.lists ?? []) {
          places.push({ id: list.id, name: `${space.name} › ${folder.name} › ${list.name}` });
        }
      }
    }
    const next = from + SPACES_PER_PAGE < spaces.length ? String(from + SPACES_PER_PAGE) : undefined;

    return {
      places: wanted === undefined ? places : places.filter((each) => each.name.toLowerCase().includes(wanted)),
      ...(next === undefined ? {} : { next }),
    };
  },
  readPlace: (value) => (typeof value === 'string' && LIST.test(value) ? value : undefined),
  // FRU-749: the tags of the space of the list, and the four priorities.
  options: (access, place) => optionsOf(access, place),
  async placeName(access, place) {
    try {
      const list = await listOf(access, place);
      const path = [list.space?.name, list.folder?.hidden === false ? list.folder.name : undefined, list.name];

      return { name: path.filter((each): each is string => each !== undefined).join(' › ') };
    } catch (error) {
      // A list that the token does not reach is no place of this connector.
      if (error instanceof TrackerKeyForbidden) return undefined;
      throw error;
    }
  },
  // FRU-748: the members of the Workspace of the list.
  people: listMembersOf,
  store: (access, options) => createClickupStore(access, options),
};
