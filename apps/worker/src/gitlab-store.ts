import {
  FRUITBACK_LABEL,
  type Note,
  type NoteAttachment,
  type NoteComment,
  type NoteIssue,
  type NoteStage,
  buildIssueDescription,
  buildIssueLabels,
  buildIssueTitle,
  clientLabelName,
  noteIssueSchema,
  parseNoteFromDescription,
} from '@fruitback/shared';
import { z } from 'zod';
import type { OutgoingFile } from './attachments.ts';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import { COMMENTS_PER_ISSUE, githubLabelName, mapInBatches, searchPhrase } from './github.ts';
import {
  GITLAB_PROJECT_ID,
  type GitlabTarget,
  GitlabProjectRefused,
  GitlabResponseError,
  type Http,
  gitlabCall,
} from './gitlab-api.ts';
import { askedSettings, createWithSettings, placeDefaultsOf } from './destination-settings.ts';
import { type CreatedWithFiles, type NoteIssueQuery, type NoteStore, StoreError, type TrackerState } from './store.ts';

/**
 * The issues of a GitLab project, as a `NoteStore` (FRU-623). The project of a note is the `teamId`
 * of its destination: the number of the project, which a rename or a move does not change.
 *
 * It follows the store of GitHub (`github.ts`): the same labels, the same note in the description,
 * the same read of the newest issues then a search. What differs is GitLab's:
 *
 * - **The labels are made by the issue.** `labels` of « New issue » creates a label that does not
 *   exist, so there is no call per label. They are named by `githubLabelName`: GitLab splits the
 *   parameter on commas too.
 * - **The files go.** « Project markdown uploads » puts each file in the project, and its Markdown
 *   goes under the note in the description. A read gives them back by their address.
 * - **Two states**, `opened` and `closed`. GitLab says no reason for a close, so a closed issue is
 *   `done`: a site that wants another stage gives it in its statuses.
 */

/** The stages this store reports, in `NOTE_STAGES` order. */
export const GITLAB_STAGES: readonly NoteStage[] = ['new', 'done'];

/** The two states of an issue, by their name in the API, for the statuses of a site (FRU-368). */
export const GITLAB_STATES: readonly TrackerState[] = [
  { id: 'opened', name: 'Open', stage: 'new' },
  { id: 'closed', name: 'Closed', stage: 'done' },
];

/** The heading of the files of a note in the description. A read takes the links under it. */
export const FILES_HEADING = '#### Files';

const PAGE_SIZE = 100;
/** Ten pages of a search, as for GitHub: a page with more notes keeps its newest ones. */
const SEARCH_MAX_PAGES = 10;
/** The pages of the list of the issues of a site that are read before a search: 1,000 issues. */
const LIST_MAX_PAGES = 10;
const NOTES_AT_ONCE = 4;

/**
 * Whether `value` is the id of a GitLab user, as `assignee_ids` takes it: digits that a JSON number
 * holds exactly. A longer one would reach GitLab as another number (review of #1030).
 */
function isGitlabUserId(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
}

const createdSchema = z.object({
  id: z.number(),
  iid: z.number(),
  web_url: z.string().min(1),
  // FRU-749: the labels and the milestone GitLab set. It can leave out one it does not take, and answer `201`.
  labels: z.array(z.string()).optional(),
  milestone: z.object({ id: z.number() }).nullable().optional(),
  // FRU-747: who GitLab assigned. It can leave out a user it does not take, and answer `201`.
  assignees: z
    .array(z.object({ id: z.number() }))
    .nullable()
    .optional(),
});
const uploadSchema = z.object({ markdown: z.string().min(1) });
const issueSchema = z.object({
  id: z.number(),
  iid: z.number(),
  project_id: z.number().int().positive(),
  web_url: z.string().min(1),
  title: z.string(),
  description: z.string().nullable(),
  state: z.string(),
  updated_at: z.string(),
  user_notes_count: z.number(),
  labels: z.array(z.string()),
});
type IssueRow = z.infer<typeof issueSchema>;
const commentSchema = z.object({
  id: z.number(),
  body: z.string().nullable(),
  created_at: z.string(),
  system: z.boolean(),
  author: z.object({ username: z.string() }).nullable().optional(),
});

export type GitlabStoreOptions = {
  http: Http;
  /** The instance and the token, opened at each call: the store keeps no token between two. */
  target: () => Promise<GitlabTarget>;
  /** The connector the statuses are named by: `<connector>:opened`. */
  statusSource?: string;
  /** The stage a site gives a state, by its id, over the one of `GITLAB_STATES`. */
  stages?: Readonly<Record<string, NoteStage>>;
};

export function createGitlabStore({ http, target, statusSource, stages = {} }: GitlabStoreOptions): NoteStore {
  function projectOf(client: ClientConfig | undefined): string {
    const project = client?.teamId;
    // The value comes from a row, and it goes into the path of each call.
    if (project === undefined || !GITLAB_PROJECT_ID.test(project)) {
      throw new StoreError('This destination names no GitLab project');
    }

    return project;
  }

  /** A call on the project. A `403` or a `404` is a project the token does not reach. */
  async function call(
    project: string,
    path: string,
    init?: Parameters<typeof gitlabCall>[3],
    answered?: Parameters<typeof gitlabCall>[4],
  ): Promise<unknown> {
    try {
      return await gitlabCall(http, await target(), `/projects/${project}${path}`, init, answered);
    } catch (error) {
      if (
        error instanceof GitlabResponseError &&
        !error.rateLimited &&
        (error.status === 403 || error.status === 404)
      ) {
        throw new GitlabProjectRefused(`GitLab responded ${error.status} for this project`);
      }
      throw error;
    }
  }

  /**
   * Puts each file in the project before the issue exists. A file that GitLab refuses throws: no
   * issue is written, the files stay in transit, and the widget sends the note again, as Linear does.
   */
  async function upload(project: string, files: readonly OutgoingFile[]): Promise<string[]> {
    const markdown: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(file.content)], { type: file.type }), file.name);
      const answer = uploadSchema.safeParse(await call(project, '/uploads', { method: 'POST', form }));
      if (!answer.success) throw new StoreError('GitLab returned no upload');
      markdown.push(answer.data.markdown);
    }

    return markdown;
  }

  async function comments(project: string, issue: IssueRow): Promise<NoteComment[]> {
    if (issue.user_notes_count === 0) return [];
    // Newest first, so one page holds the newest replies. The changes GitLab writes are left out.
    const params = new URLSearchParams({
      sort: 'desc',
      order_by: 'created_at',
      activity_filter: 'only_comments',
      per_page: String(COMMENTS_PER_ISSUE),
    });
    const answer = await call(project, `/issues/${issue.iid}/notes?${params}`);
    if (!Array.isArray(answer)) return [];

    return answer
      .flatMap((row) => {
        const comment = commentSchema.safeParse(row);

        return comment.success && !comment.data.system ? [comment.data] : [];
      })
      .reverse()
      .map((comment) => ({
        id: String(comment.id),
        body: comment.body ?? '',
        createdAt: comment.created_at,
        ...(comment.author?.username ? { author: comment.author.username } : {}),
      }));
  }

  /**
   * One page of issues, and whether GitLab says there is another: its `x-next-page` header, empty on
   * the last page. Absent (a proxy can drop it), a full page is taken to have a next one.
   */
  async function list(project: string, params: Record<string, string>): Promise<{ rows: unknown[]; more: boolean }> {
    let following: string | null = null;
    const answer = await call(
      project,
      `/issues?${new URLSearchParams({ ...params, per_page: String(PAGE_SIZE) })}`,
      {},
      (headers) => {
        following = headers.get('x-next-page');
      },
    );
    if (!Array.isArray(answer)) throw new StoreError('GitLab returned no list of issues');
    const more = following === null ? answer.length >= PAGE_SIZE : (following as string).trim() !== '';

    return { rows: answer, more };
  }

  /**
   * The issues with the labels of the page: every page of them, newest first, up to `LIST_MAX_PAGES`
   * (1,000 issues), so a note is found whatever its description holds. Past that, a search for the
   * address of the page reaches the older ones. GitLab's `search` reads the title and the
   * description, but a note whose address it does not match as written would be lost, so it is the
   * last resort and not the first (review of #865).
   */
  async function issuesOfPage(project: string, labels: string[], url: string): Promise<unknown[]> {
    const base = { labels: labels.join(','), scope: 'all', order_by: 'created_at', sort: 'desc' };
    const rows: unknown[] = [];
    for (let page = 1; page <= LIST_MAX_PAGES; page += 1) {
      let listed: { rows: unknown[]; more: boolean };
      try {
        listed = await list(project, { ...base, page: String(page) });
      } catch (error) {
        // A page refused for the rate after the first keeps the pages read, as for GitHub: the pins of
        // the newest notes are drawn, and the read cache spares the next readers (review of #865).
        if (page === 1 || !(error instanceof GitlabResponseError) || !error.rateLimited) throw error;
        console.error(`[fruitback] GitLab refused page ${page} of the issues of a page: older notes may be missing`);

        return rows;
      }
      rows.push(...listed.rows);
      // Exactly 1,000 issues fill the ten pages: GitLab says there is no more, and nothing is searched
      // (review of #865).
      if (!listed.more) return rows;
    }
    for (let page = 1; page <= SEARCH_MAX_PAGES; page += 1) {
      let found: { rows: unknown[]; more: boolean };
      try {
        found = await list(project, { ...base, search: searchPhrase(url), page: String(page) });
      } catch (error) {
        if (!(error instanceof GitlabResponseError) || !error.rateLimited) throw error;
        console.error('[fruitback] GitLab refused the search of a page: its older notes are not read');
        break;
      }
      rows.push(...found.rows);
      if (!found.more) break;
    }
    const seen = new Set<unknown>();

    return rows.filter((row) => {
      const id = (row as { id?: unknown } | null)?.id;
      if (seen.has(id)) return false;
      seen.add(id);

      return true;
    });
  }

  return {
    name: 'gitlab',
    stages: GITLAB_STAGES,
    scope: (client) => `${statusSource ?? 'gitlab'}:${projectOf(client)}`,
    attachments: true,

    async create(note: Note, client, policy: ClientPolicy, files: readonly OutgoingFile[] = []) {
      const project = projectOf(client);
      const uploaded = await upload(project, files);
      const labels = buildIssueLabels(note).map(githubLabelName);
      const description = buildIssueDescription(note, { ...policy.issueText, locale: policy.locale });
      // FRU-747: the assignee of the place, the id of a GitLab user. FRU-749: its labels, beside the
      // labels of the read, and its milestone. An input GitLab refuses creates the issue again without
      // the last setting, and the destination says so.
      const place = placeDefaultsOf(policy, client?.teamId, client?.projectId);
      const settings = place?.settings ?? {};
      const own = (settings.labels ?? []).filter((name) => !labels.includes(name));
      const kept = settings.assignee;
      // The id of a GitLab user is a number. Any other value is no person GitLab knows: it is not sent,
      // and the place says so (review of #1030).
      const assignee = kept !== undefined && isGitlabUserId(kept) ? kept : undefined;
      if (kept !== undefined && assignee === undefined) {
        await place?.refused('assignee', `${kept} is not the id of a GitLab user`);
      }
      let sent = false;
      let asked: readonly string[] = [];
      const created = createdSchema.safeParse(
        await createWithSettings(
          askedSettings({ ...settings, assignee, labels: own }, ['assignee', 'labels', 'milestone']),
          (kept) => {
            asked = kept;
            sent = kept.includes('assignee');

            return call(project, '/issues', {
              method: 'POST',
              json: {
                title: buildIssueTitle(note, policy.issueText),
                description:
                  uploaded.length === 0
                    ? description
                    : `${description}\n\n${FILES_HEADING}\n\n${uploaded.join('\n\n')}\n`,
                labels: (kept.includes('labels') ? [...labels, ...own] : labels).join(','),
                ...(sent ? { assignee_ids: [Number(assignee)] } : {}),
                ...(kept.includes('milestone') ? { milestone_id: Number(settings.milestone) } : {}),
              },
            });
          },
          // A milestone GitLab does not find can be a `404`, which reads as the project's. The same issue
          // with no setting tells them apart: a project that is gone refuses it too.
          (error) =>
            error instanceof GitlabProjectRefused ||
            (error instanceof GitlabResponseError &&
              !error.rateLimited &&
              (error.status === 400 || error.status === 422)),
          place?.refused,
        ),
      );
      // A user who is not a member of the project is left out, and GitLab answers `201`: the issue is
      // unassigned, which the destination says as a refusal.
      const assigned = created.success ? created.data.assignees : undefined;
      if (sent && assigned != null && !assigned.some((each) => String(each.id) === assignee)) {
        await place?.refused('assignee', `GitLab did not assign the user ${assignee}`);
      }
      if (!created.success) throw new StoreError('GitLab returned no issue');
      // GitLab leaves out a milestone it does not take, and a label a Guest sets: the place says it. A
      // milestone in the answer is set, whatever id it carries (a group milestone): only `null` is a drop
      // (review of #1034, #ea83f4).
      if (asked.includes('milestone') && created.data.milestone === null) {
        await place?.refused('milestone', `GitLab did not set the milestone ${settings.milestone}`);
      }
      const set = (created.data.labels ?? []).map((name) => name.toLowerCase());
      const dropped = asked.includes('labels') ? own.filter((name) => !set.includes(name.toLowerCase())) : [];
      if (created.data.labels !== undefined && dropped.length > 0) {
        await place?.refused('labels', `GitLab did not set ${dropped.join(', ')}`);
      }
      const answer: CreatedWithFiles = {
        id: String(created.data.id),
        identifier: `#${created.data.iid}`,
        url: created.data.web_url,
      };

      return files.length === 0
        ? answer
        : { ...answer, files: { sent: files.map((file) => file.id), lost: [], waiting: [] } };
    },

    ...(statusSource === undefined ? {} : { trackerStates: async () => [...GITLAB_STATES] }),

    async findForPage(query: NoteIssueQuery, client: ClientConfig | undefined, policy: ClientPolicy) {
      const project = projectOf(client);
      const instance = (await target()).url;
      const labels = (query.clientId ? [FRUITBACK_LABEL, clientLabelName(query.clientId)] : [FRUITBACK_LABEL]).map(
        githubLabelName,
      );
      const matched = (await issuesOfPage(project, labels, query.url)).flatMap((row) => {
        const match = matchPage(row, query.url, labels, query.clientId);

        return match === null ? [] : [match];
      });

      const issues = await mapInBatches(matched, NOTES_AT_ONCE, async ({ issue, note }) => {
        const known = GITLAB_STATES.find((state) => state.id === issue.state);
        const thread = policy.showComments ? await comments(project, issue) : undefined;
        const files = filesOf(issue, instance);

        return noteIssueSchema.safeParse({
          id: String(issue.id),
          identifier: `#${issue.iid}`,
          url: issue.web_url,
          title: issue.title,
          stage: Object.hasOwn(stages, issue.state) ? stages[issue.state] : (known?.stage ?? 'new'),
          stateName: known?.name ?? issue.state,
          ...(statusSource === undefined || known === undefined ? {} : { status: `${statusSource}:${known.id}` }),
          updatedAt: issue.updated_at,
          ...(thread === undefined ? {} : { comments: thread }),
          ...(files.length === 0 ? {} : { attachments: files }),
          note,
        });
      });

      return issues.flatMap((result): NoteIssue[] => (result.success ? [result.data] : []));
    },
  };
}

/**
 * The issue and its note, when the row is a note of this page. The labels are checked again, without
 * case, so the isolation of the clients does not rest on the query alone; the note confirms the page
 * and the client.
 */
function matchPage(
  row: unknown,
  url: string,
  labels: string[],
  clientId: string | undefined,
): { issue: IssueRow; note: Note } | null {
  const issue = issueSchema.safeParse(row);
  if (!issue.success) return null;
  const carried = issue.data.labels.map((name) => name.toLowerCase());
  if (!labels.every((name) => carried.includes(name.toLowerCase()))) return null;
  const parsed = parseNoteFromDescription(issue.data.description);
  if (!parsed.ok || parsed.note.page.url !== url) return null;
  if (clientId && parsed.note.client?.id !== clientId) return null;

  return { issue: issue.data, note: parsed.note };
}

/**
 * A file under `FILES_HEADING`: `/uploads/<secret>/<name>`. The secret is 32 hexadecimal characters
 * in the example of the documentation; any letters, digits, `-` and `_` are read, so a GitLab that
 * makes it longer or of another alphabet keeps its files (review of #865).
 */
const LINK = /!?\[([^\]\n]+)\]\((\/uploads\/[A-Za-z0-9_-]{1,128}\/[^)\s]+)\)/g;

/**
 * The files under `FILES_HEADING`. GitLab writes them as `/uploads/<secret>/<name>`, relative to the
 * project; they are read back at `full_path`, `/-/project/<id>/uploads/<secret>/<name>` of the
 * instance, as « Project markdown uploads » answers it: an address that a rename of the project does
 * not move (review of #865).
 */
function filesOf(issue: IssueRow, instance: string): NoteAttachment[] {
  const at = issue.description?.lastIndexOf(`\n${FILES_HEADING}\n`) ?? -1;
  if (at === -1) return [];

  return [...(issue.description as string).slice(at).matchAll(LINK)].map(([, name, path]) => ({
    name: name as string,
    url: `${instance}/-/project/${issue.project_id}${path as string}`,
  }));
}
