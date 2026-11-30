import {
  DEFAULT_NOTE_STAGE,
  type IssueText,
  type Note,
  type NoteComment,
  type NoteIssue,
  type NoteStage,
  STATUS_COLOR,
  buildIssueDescription,
  buildIssueLabels,
  buildIssueTitle,
  pageQueryTerm,
  parseNoteFromDescription,
  noteIssueSchema,
} from '@fruitback/shared';
import { z } from 'zod';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import {
  type PlaceDefaults,
  type PlaceOptions,
  type PlaceSetting,
  type TrackerPerson,
  MAX_OPTIONS,
  MAX_PEOPLE,
  askedSettings,
  createWithSettings,
  isReadLabel,
  placeDefaultsOf,
} from './destination-settings.ts';
import {
  type BatchAnswer,
  type BatchMemory,
  type CheckAnswer,
  type CreatedIssue,
  type CreatedWithFiles,
  EDITABLE_STAGES,
  type NewCheck,
  type NewEdit,
  type NewMove,
  type NewReply,
  type NewWithdrawal,
  type NoteIssueQuery,
  type NoteStore,
  PlaceUnavailable,
  StoreError,
} from './store.ts';
import { type StoreSpec, defineStore } from './store-config.ts';
import {
  checkText,
  editText,
  moveText,
  replyText,
  withEditedText,
  withMovedPlace,
  withdrawText,
} from './reply-text.ts';
import type { OutgoingFile } from './attachments.ts';

const LINEAR_GRAPHQL_ENDPOINT = 'https://api.linear.app/graphql';

/** Strawberry, so a Fruitback issue is recognisable at a glance in the Linear inbox. */
const FRUITBACK_LABEL_COLOR = '#E53935';

/**
 * This connector's own configuration, read once at boot and held by the store (FRU-29).
 *
 * It used to take the whole `WorkerConfig` per call, which is how `linearApiKey`, `linearTeamId` and
 * `linearProjectId` came to sit in the worker's validated config where every other module could see
 * them. A store's credentials are its own business.
 */
const linearConfigSchema = z.object({
  apiKey: z.string().min(1),
  teamId: z.string().min(1),
  projectId: z.string().min(1).optional(),
});

export type LinearConfig = z.infer<typeof linearConfigSchema>;

/** Where this connector puts a client's issues. Meaningless to a store that is not an issue tracker. */
export type LinearRouting = { teamId: string; projectId: string | undefined };

/**
 * A client's Linear routing, or the worker-wide default.
 *
 * The `?? config` fallback lives here rather than in `resolveClient` because falling back to *the
 * worker's team* is a rule about teams, and only this file knows what a team is.
 */
export function linearRoutingFor(config: LinearConfig, client: ClientConfig | undefined): LinearRouting {
  return { teamId: client?.teamId ?? config.teamId, projectId: client?.projectId ?? config.projectId };
}

/** Linear answered, and what it said is that this key is not one it accepts. */
export class LinearKeyRefused extends StoreError {}

/** Linear accepts the key, and the key does not have the rights for what was asked. */
export class LinearKeyForbidden extends StoreError {}

/** Linear refused an input of the call (`INPUT_ERROR`): an id that it does not find, for example. */
export class LinearInputRefused extends StoreError {}

/**
 * A write to the place of `routing`. If Linear refuses an input, this asks Linear whether the place
 * still exists. A place that does not exist is `PlaceUnavailable`. `INPUT_ERROR` alone does not say
 * which input Linear refused.
 */
async function writtenToPlace<T>(config: LinearConfig, routing: LinearRouting, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof LinearInputRefused)) throw error;
    // Only an answer for this one place that does not find it says the place is gone. A read that
    // fails, or that answers no entry for it, says nothing: the error stays `INPUT_ERROR`.
    const read = await readLinearPlaces(config.apiKey, [routing]).catch(() => undefined);
    if (read?.length === 1 && read[0] === undefined) throw new PlaceUnavailable(error.message);
    throw error;
  }
}

/**
 * How long a read of the console waits for Linear (FRU-501), as the calls of `linear-oauth.ts` do. A
 * write of a note has no limit: a write that Linear finishes after the worker gave up would be written
 * twice when the widget tries again.
 */
export const READ_TIMEOUT_MS = 10_000;

async function graphql<T>(
  config: LinearConfig,
  query: string,
  variables: Record<string, unknown>,
  timeoutMs?: number,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(LINEAR_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        // The value of the header as it goes: a personal API key raw, a token of OAuth with `Bearer`
        // in front (FRU-134). `linear-oauth.ts` builds the second.
        Authorization: config.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    });
  } catch {
    // A network failure is a store failure, so the widget keeps the note (FRU-34). A plain error
    // here reached the transport as a 500.
    throw new StoreError('Linear could not be reached');
  }

  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    errors?: { message: string; extensions?: { code?: unknown } }[];
  } | null;
  const message = payload?.errors?.map((error) => error.message).join('; ');

  // A key Linear does not accept, told apart from a Linear that is down (FRU-121): the first is for
  // the person who typed the key, the second is not their fault and not a reason to type it again.
  // Linear words a refusal as a status or as an error of the answer, so both are read.
  const refused =
    response.status === 401 ||
    payload?.errors?.some((error) => error.extensions?.code === 'AUTHENTICATION_ERROR') === true;
  if (refused) throw new LinearKeyRefused(message ?? `Linear responded ${response.status}`);
  // A key Linear knows and that may not do this: typing it again changes nothing.
  if (response.status === 403) throw new LinearKeyForbidden(message ?? 'Linear responded 403');

  if (!response.ok) {
    throw new StoreError(`Linear responded ${response.status}`);
  }
  // FRU-640, measured on 2026-11-19: a team or a project that does not exist, or a project of
  // another team, is `INPUT_ERROR` in an answer of status 200. A bad label is too.
  if (payload?.errors?.some((error) => error.extensions?.code === 'INPUT_ERROR') === true) {
    throw new LinearInputRefused(message ?? 'Linear refused the input');
  }
  if (message !== undefined && message !== '') {
    throw new StoreError(message);
  }
  if (!payload?.data) {
    throw new StoreError('Linear returned no data');
  }

  return payload.data;
}

const TEAM_LABELS_QUERY = `
  query FruitbackLabels($teamId: String!, $names: [String!]) {
    team(id: $teamId) {
      labels(filter: { name: { in: $names } }) {
        nodes { id name }
      }
    }
  }
`;

const CREATE_LABEL_MUTATION = `
  mutation FruitbackCreateLabel($input: IssueLabelCreateInput!) {
    issueLabelCreate(input: $input) {
      issueLabel { id name }
    }
  }
`;

const CREATE_ISSUE_MUTATION = `
  mutation FruitbackCreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
      issue { id identifier url }
    }
  }
`;

const CREATE_COMMENT_MUTATION = `
  mutation FruitbackCreateComment($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
      comment { id body createdAt user { name } }
    }
  }
`;

type CreateCommentResult = { commentCreate: { success: boolean; comment: CommentNode | null } };

/**
 * A reply under an issue (FRU-257), written with the key of the connector: Linear shows it as a
 * comment of the app, or of the owner of a personal key. `replyText` puts the name of the person in
 * the text. The scope `write` of OAuth and a personal key both allow it.
 */
export async function createReply(
  config: LinearConfig,
  issueId: string,
  reply: NewReply,
  locale?: string,
): Promise<NoteComment> {
  const created = await graphql<CreateCommentResult>(config, CREATE_COMMENT_MUTATION, {
    input: { issueId, body: replyText(reply, locale) },
  });
  const comment = created.commentCreate.comment;
  if (!created.commentCreate.success || comment === null) throw new StoreError('Linear refused the reply');

  return noteCommentOf(comment);
}

const ISSUE_STATE_QUERY = `
  query FruitbackIssueState($id: String!) {
    issue(id: $id) { id state { id name type } }
  }
`;

type IssueStateResult = { issue: { id: string; state: { id: string; name: string; type: string } | null } | null };

const DELETE_COMMENT_MUTATION = `
  mutation FruitbackDeleteComment($id: String!) {
    commentDelete(id: $id) { success }
  }
`;

type DeleteCommentResult = { commentDelete: { success: boolean } };

const UPDATE_COMMENT_MUTATION = `
  mutation FruitbackUpdateComment($id: String!, $input: CommentUpdateInput!) {
    commentUpdate(id: $id, input: $input) { success }
  }
`;

type UpdateCommentResult = { commentUpdate: { success: boolean } };

/**
 * Takes the text out of a comment of an edit that must not count (FRU-605): deleted, or else written
 * again with no text, so that no read takes it after a reopen (round 6 of #866). `false`: Linear
 * refused both, and the comment holds the text still.
 */
async function retractEdit(config: LinearConfig, id: string, bare: string): Promise<boolean> {
  const deleted = await graphql<DeleteCommentResult>(config, DELETE_COMMENT_MUTATION, { id }).catch(() => undefined);
  if (deleted?.commentDelete.success === true) return true;
  const updated = await graphql<UpdateCommentResult>(config, UPDATE_COMMENT_MUTATION, {
    id,
    input: { body: bare },
  }).catch(() => undefined);

  return updated?.commentUpdate.success === true;
}

/**
 * The new text of a note by its author (FRU-605): a comment « Edited the note » with the new text in
 * it. The description of the issue is the team's, which they may have changed, and is never written
 * again. A read takes the text from the comment (`withEditedText`).
 *
 * Linear has no lock, so the stage is read again **after** the comment (review of #866). An issue
 * done or canceled by then had its move before that read: the comment is deleted, and the answer is
 * `not-open`. A move after that read comes after the comment too, and the read of the note keeps it,
 * as an edit of before (`completedAt`). So no edit that crossed a move stays, reopened or not.
 */
export async function createEdit(
  config: LinearConfig,
  issueId: string,
  edit: NewEdit,
  locale?: string,
  stages: StageExceptions = {},
): Promise<{ note: Note; comment: NoteComment } | 'not-open'> {
  const comment = await commentWhileOpen(config, issueId, editText(edit, locale, true), editText(edit, locale), stages);

  return comment === 'not-open' ? comment : { note: { ...edit.note, text: edit.text }, comment };
}

/**
 * A comment of the author that changes the note (FRU-605: an edit, a move), kept only while the issue
 * is open. Linear has no lock, so the stage is read again **after** the comment. An issue done or
 * canceled by then had its move before that read: the comment is taken back (`retractEdit`: deleted,
 * else written again as `bare`, which holds nothing a read takes), and the answer is `not-open`. A
 * stage that cannot be read takes it back too, and fails (`502`).
 */
async function commentWhileOpen(
  config: LinearConfig,
  issueId: string,
  body: string,
  bare: string,
  stages: StageExceptions,
): Promise<NoteComment | 'not-open'> {
  const created = await graphql<CreateCommentResult>(config, CREATE_COMMENT_MUTATION, { input: { issueId, body } });
  const comment = created.commentCreate.comment;
  if (!created.commentCreate.success || comment === null) throw new StoreError('Linear refused the comment');
  let open: boolean;
  try {
    const now = await graphql<IssueStateResult>(config, ISSUE_STATE_QUERY, { id: issueId });
    if (now.issue === null) throw new StoreError('Linear lost the issue after the comment');
    open = EDITABLE_STAGES.has(stageOf(now.issue.state, stages));
  } catch (error) {
    await retractEdit(config, comment.id, bare);
    throw error instanceof StoreError ? error : new StoreError('Linear did not say the stage after the comment');
  }
  if (!open) {
    if (!(await retractEdit(config, comment.id, bare))) throw new StoreError('Linear kept a comment of a note done');

    return 'not-open';
  }

  return noteCommentOf(comment);
}

/**
 * The new place of a note by its author (FRU-605): a comment « Moved the note » that names the
 * element, with the anchor and the viewport in it (`moveText(…, true)`). The description stays the
 * team's, and a read takes the place from the comment (`withMovedPlace`). Kept while open, as an edit.
 */
export async function createMove(
  config: LinearConfig,
  issueId: string,
  move: NewMove,
  locale?: string,
  stages: StageExceptions = {},
): Promise<{ note: Note; comment: NoteComment } | 'not-open'> {
  const comment = await commentWhileOpen(config, issueId, moveText(move, locale, true), moveText(move, locale), stages);

  return comment === 'not-open'
    ? comment
    : { note: { ...move.note, anchor: move.anchor, viewport: move.viewport }, comment };
}

/**
 * The states of the team of an issue, to reopen it (FRU-294). The team is the issue's own: the read
 * that found the note asked for the team of the client, so this is that team.
 */
const ISSUE_STATES_QUERY = `
  query FruitbackIssueStates($id: String!) {
    issue(id: $id) {
      id
      team { id states(first: 100) { nodes { id name type position } } }
    }
  }
`;

const REOPEN_ISSUE_MUTATION = `
  mutation FruitbackReopenIssue($id: String!, $input: IssueUpdateInput!) {
    issueUpdate(id: $id, input: $input) {
      success
      issue { id state { id name type } }
    }
  }
`;

type WorkflowStateNode = { id: string; name: string; type: string; position: number };
type IssueStatesResult = { issue: { id: string; team: { id: string; states: { nodes: WorkflowStateNode[] } } } | null };
type ReopenIssueResult = {
  issueUpdate: {
    success: boolean;
    issue: { id: string; state: { id: string; name: string; type: string } | null } | null;
  };
};

/** The types of state a reopened note goes to, the first that the team has. */
export const REOPEN_STATE_TYPES = ['triage', 'backlog', 'unstarted'] as const;

/**
 * The state a note goes back to with « Still wrong » (FRU-294): of the first type of
 * `REOPEN_STATE_TYPES` that the team has, the first of its board. `undefined` for a team with none.
 */
export function reopenStateOf(states: readonly WorkflowStateNode[]): WorkflowStateNode | undefined {
  for (const type of REOPEN_STATE_TYPES) {
    const [first] = states.filter((state) => state.type === type).sort((a, b) => a.position - b.position);
    if (first !== undefined) return first;
  }

  return undefined;
}

/**
 * A verdict under an issue (FRU-294). The reply is written first, then « Still wrong » moves the issue
 * to `reopenStateOf`. A move that fails leaves a « wrong » reply on an issue still done: the note reads
 * as not confirmed, and a second try writes the reply again and moves it. The other order left an
 * issue moved with no reply, which a second try refused as `409 not-done` (raised in review).
 * The scope `write` of OAuth and a personal key both allow the two calls.
 */
export async function createCheck(
  config: LinearConfig,
  issueId: string,
  check: NewCheck,
  locale: string | undefined,
  stages: StageExceptions = {},
): Promise<CheckAnswer | undefined> {
  const created = await graphql<CreateCommentResult>(config, CREATE_COMMENT_MUTATION, {
    input: { issueId, body: checkText(check, locale) },
  });
  const comment = created.commentCreate.comment;
  if (!created.commentCreate.success || comment === null) throw new StoreError('Linear refused the reply');
  if (check.verdict === 'fixed') return { comment: noteCommentOf(comment), stage: 'done' };

  const found = await graphql<IssueStatesResult>(config, ISSUE_STATES_QUERY, { id: issueId });
  if (found.issue === null) throw new StoreError('Linear lost the issue between the reply and its move');
  const state = reopenStateOf(found.issue.team.states.nodes);
  if (state === undefined) throw new StoreError('The team of this issue has no state to reopen it in');
  const moved = await graphql<ReopenIssueResult>(config, REOPEN_ISSUE_MUTATION, {
    id: issueId,
    input: { stateId: state.id },
  });
  if (!moved.issueUpdate.success) throw new StoreError('Linear refused to reopen the issue');

  return { comment: noteCommentOf(comment), stage: stageOf(moved.issueUpdate.issue?.state ?? state, stages) };
}

/** The state a withdrawn note goes to (FRU-605): the first of type `canceled` of the board. */
export function withdrawStateOf(states: readonly WorkflowStateNode[]): WorkflowStateNode | undefined {
  return states.filter((state) => state.type === 'canceled').sort((a, b) => a.position - b.position)[0];
}

/**
 * A withdrawal of its author (FRU-605): the state it goes to is read first (`withdrawStateOf`), and a
 * team with none fails with nothing written. Then the reply, then the move. A move that fails takes
 * the reply back, as far as Linear lets it: a new try does not pile replies up (review of #870).
 * Nothing of the note is deleted.
 *
 * As for an edit, the stage is read again after the reply: an issue the team marked done or closed
 * meanwhile keeps its state, the reply is deleted, and the answer is `not-open`.
 */
export async function createWithdrawal(
  config: LinearConfig,
  issueId: string,
  withdrawal: NewWithdrawal,
  locale: string | undefined,
  stages: StageExceptions = {},
): Promise<{ comment: NoteComment; stage: NoteStage } | 'not-open'> {
  // The state it goes to, before anything is written: a team with none fails with nothing written,
  // and a new try does not add a reply each time (review of #870).
  const found = await graphql<IssueStatesResult>(config, ISSUE_STATES_QUERY, { id: issueId });
  if (found.issue === null) throw new StoreError('Linear did not find the issue to cancel');
  const state = withdrawStateOf(found.issue.team.states.nodes);
  if (state === undefined) throw new StoreError('The team of this issue has no canceled state');
  const created = await graphql<CreateCommentResult>(config, CREATE_COMMENT_MUTATION, {
    input: { issueId, body: withdrawText(withdrawal, locale) },
  });
  const comment = created.commentCreate.comment;
  if (!created.commentCreate.success || comment === null) throw new StoreError('Linear refused the reply');
  /** The reply goes when the issue does not move: as far as Linear lets it, and the error is the move's. */
  const takeBack = () =>
    graphql<DeleteCommentResult>(config, DELETE_COMMENT_MUTATION, { id: comment.id }).catch(() => undefined);
  let open: boolean;
  try {
    const now = await graphql<IssueStateResult>(config, ISSUE_STATE_QUERY, { id: issueId });
    if (now.issue === null) throw new StoreError('Linear lost the issue after the reply');
    open = EDITABLE_STAGES.has(stageOf(now.issue.state, stages));
  } catch (error) {
    await takeBack();
    throw error instanceof StoreError ? error : new StoreError('Linear did not say the stage after the reply');
  }
  if (!open) {
    const deleted = await takeBack();
    if (deleted?.commentDelete.success !== true) {
      throw new StoreError('Linear kept the reply of a withdrawal of a note done');
    }

    return 'not-open';
  }
  let moved: ReopenIssueResult;
  try {
    moved = await graphql<ReopenIssueResult>(config, REOPEN_ISSUE_MUTATION, {
      id: issueId,
      input: { stateId: state.id },
    });
    if (!moved.issueUpdate.success) throw new StoreError('Linear refused to cancel the issue');
  } catch (error) {
    await takeBack();
    throw error instanceof StoreError ? error : new StoreError('Linear did not cancel the issue');
  }

  return { comment: noteCommentOf(comment), stage: stageOf(moved.issueUpdate.issue?.state ?? state, stages) };
}

/**
 * The files of a note, in Linear (FRU-331): `fileUpload` gives an address to put the bytes at, and an
 * address of the asset; the worker puts the bytes there, then `attachmentCreate` adds the asset to the
 * issue. The subtitle marks the attachments that Fruitback made: a read shows those, and not the links
 * that the team or another integration added.
 *
 * Not measured on a real workspace (FRU-331): the shapes are the ones of the documentation of Linear
 * (« File upload », `fileUpload` and `attachmentCreate`), played against the double of `linear-stub.fixture.ts`.
 */
const FILE_UPLOAD_MUTATION = `
  mutation FruitbackFileUpload($contentType: String!, $filename: String!, $size: Int!) {
    fileUpload(contentType: $contentType, filename: $filename, size: $size) {
      success
      uploadFile { uploadUrl assetUrl headers { key value } }
    }
  }
`;

const CREATE_ATTACHMENT_MUTATION = `
  mutation FruitbackCreateAttachment($input: AttachmentCreateInput!) {
    attachmentCreate(input: $input) {
      success
      attachment { id url title }
    }
  }
`;

/** What marks an attachment of an issue as a file that Fruitback sent. */
export const ATTACHMENT_SUBTITLE = 'Fruitback';

type FileUploadResult = {
  fileUpload: {
    success: boolean;
    uploadFile: { uploadUrl: string; assetUrl: string; headers: { key: string; value: string }[] } | null;
  };
};
type CreateAttachmentResult = { attachmentCreate: { success: boolean } };

/** A file whose bytes Linear has, and that no issue names yet. */
type UploadedFile = { id: string; name: string; assetUrl: string };

/**
 * Puts the bytes of each file in the storage of Linear, before the issue exists. A file that Linear
 * does not take throws `StoreError`: no issue is written, the files stay in transit, and the widget
 * sends the note again. An asset that was put and is named by no issue stays in Linear, unread.
 */
async function uploadFiles(config: LinearConfig, files: readonly OutgoingFile[]): Promise<UploadedFile[]> {
  const uploaded: UploadedFile[] = [];
  for (const file of files) {
    const asked = await graphql<FileUploadResult>(config, FILE_UPLOAD_MUTATION, {
      contentType: file.type,
      filename: file.name,
      size: file.content.byteLength,
    });
    const target = asked.fileUpload.uploadFile;
    if (!asked.fileUpload.success || target === null) throw new StoreError('Linear refused to take a file');
    let address: URL;
    try {
      address = new URL(target.uploadUrl);
    } catch {
      throw new StoreError('Linear gave no address to put a file at');
    }
    // The bytes of a person go over https only, to the address Linear gave.
    if (address.protocol !== 'https:') throw new StoreError('Linear gave an address that is not https');

    let put: Response;
    try {
      put = await fetch(address, {
        method: 'PUT',
        headers: {
          'Content-Type': file.type,
          'Cache-Control': 'public, max-age=31536000',
          ...Object.fromEntries(target.headers.map(({ key, value }) => [key, value])),
        },
        body: file.content,
      });
    } catch {
      throw new StoreError('The storage of Linear could not be reached');
    }
    if (!put.ok) throw new StoreError(`The storage of Linear responded ${put.status}`);
    uploaded.push({ id: file.id, name: file.name, assetUrl: target.assetUrl });
  }

  return uploaded;
}

/**
 * Names each uploaded file on the issue. The issue exists: a file that Linear refuses here is lost,
 * never a throw, or the widget would send the note a second time.
 */
async function attachFiles(
  config: LinearConfig,
  issueId: string,
  uploaded: readonly UploadedFile[],
): Promise<{ sent: string[]; lost: string[]; waiting: string[] }> {
  const sent: string[] = [];
  const lost: string[] = [];
  for (const file of uploaded) {
    try {
      const created = await graphql<CreateAttachmentResult>(config, CREATE_ATTACHMENT_MUTATION, {
        input: { issueId, title: file.name, url: file.assetUrl, subtitle: ATTACHMENT_SUBTITLE },
      });
      if (created.attachmentCreate.success) {
        sent.push(file.id);
        continue;
      }
      console.error('[fruitback] Linear did not attach a file of a note', issueId);
      lost.push(file.id);
    } catch (error) {
      // Said in the log with the words of Linear: the widget is told how many were lost, not why.
      console.error(
        '[fruitback] Linear did not attach a file of a note',
        issueId,
        error instanceof StoreError ? error.message : error,
      );
      lost.push(file.id);
    }
  }

  return { sent, lost, waiting: [] };
}

type TeamLabelsResult = { team: { labels: { nodes: { id: string; name: string }[] } } | null };
type CreateLabelResult = { issueLabelCreate: { issueLabel: { id: string; name: string } | null } };
type CreateIssueResult = { issueCreate: { success: boolean; issue: CreatedIssue | null } };

/**
 * Resolve label names to ids, creating the ones that do not exist yet — a new client site must not
 * require a manual Linear setup step before its first feedback.
 *
 * A label that cannot be resolved is dropped rather than failing the request: losing a label is a
 * triage annoyance, losing the client's feedback is a bug.
 */
async function resolveLabelIds(config: LinearConfig, routing: LinearRouting, names: string[]): Promise<string[]> {
  const existing = await graphql<TeamLabelsResult>(config, TEAM_LABELS_QUERY, {
    teamId: routing.teamId,
    names,
  });

  const idsByName = new Map((existing.team?.labels.nodes ?? []).map((label) => [label.name, label.id]));
  const resolved: string[] = [];

  for (const name of names) {
    const known = idsByName.get(name);
    if (known !== undefined) {
      resolved.push(known);
      continue;
    }

    const created = await createLabel(config, routing, name);
    if (created !== null) resolved.push(created);
  }

  return resolved;
}

async function createLabel(config: LinearConfig, routing: LinearRouting, name: string): Promise<string | null> {
  try {
    const created = await graphql<CreateLabelResult>(config, CREATE_LABEL_MUTATION, {
      input: { name, teamId: routing.teamId, color: FRUITBACK_LABEL_COLOR },
    });

    return created.issueLabelCreate.issueLabel?.id ?? null;
  } catch {
    // Two concurrent first-feedbacks race here and one loses on the name uniqueness constraint.
    // The winner's label is what we wanted, so look it up again.
    const retry = await graphql<TeamLabelsResult>(config, TEAM_LABELS_QUERY, {
      teamId: routing.teamId,
      names: [name],
    }).catch(() => null);

    return retry?.team?.labels.nodes[0]?.id ?? null;
  }
}

/** Plant a note in Linear: one issue, readable title, round-trip-able description, labels applied. */
export async function createNoteIssue(
  config: LinearConfig,
  routing: LinearRouting,
  note: Note,
  /** The language the description's prose is written in (FRU-39). English when nothing says. */
  locale?: string,
  /** The issue of the batch this note belongs to (FRU-124): the note becomes one of its sub-issues. */
  parentId?: string,
  /** The files of the note in transit (FRU-331). Put in Linear before the issue is written. */
  files: readonly OutgoingFile[] = [],
  /** FRU-744: the template and the boxes of the destination. Absent: today's issue. */
  issueText: IssueText = {},
  /**
   * FRU-745, FRU-747, FRU-749: the settings of the place (the state, the assignee, the labels, the
   * priority, the milestone), and what to call when Linear refuses one. The issue is then created again
   * without it: the note is never lost for a setting.
   */
  place?: PlaceDefaults,
): Promise<CreatedWithFiles> {
  const uploaded = await uploadFiles(config, files);
  const labelIds = await resolveLabelIds(config, routing, buildIssueLabels(note));
  const input = {
    teamId: routing.teamId,
    projectId: routing.projectId,
    title: buildIssueTitle(note, issueText),
    description: buildIssueDescription(note, { ...issueText, ...(locale === undefined ? {} : { locale }) }),
    labelIds,
    ...(parentId === undefined ? {} : { parentId }),
  };
  const settings = place?.settings ?? {};
  // The labels of the place that the read does not hold. Only they are asked, as in the other stores:
  // to leave out a label of the read changes nothing, and costs one more create (review #244a8e).
  const own = (settings.labels ?? []).filter((id) => !labelIds.includes(id));
  // Each setting of the place, as a field of `IssueCreateInput`. The last one is left out first. The
  // labels of the place join the labels of the read, which stay: a read finds the notes by them.
  const fields: [PlaceSetting, string, unknown][] = [
    ['state', 'stateId', settings.state],
    ['assignee', 'assigneeId', settings.assignee],
    ['labels', 'labelIds', [...labelIds, ...own]],
    ['priority', 'priority', settings.priority === undefined ? undefined : Number(settings.priority)],
    ['milestone', 'projectMilestoneId', settings.milestone],
  ];
  const asked = askedSettings(
    { ...settings, labels: own },
    fields.map(([setting]) => setting),
  );

  // Linear refused the input: a setting, or the place. The same issue without the setting tells them
  // apart. It is created: the setting was refused, and the destination says so. It is refused with
  // no setting too: the place is, and `writtenToPlace` reads that error as it always did.
  const created = await createWithSettings(
    asked,
    (kept) =>
      graphql<CreateIssueResult>(config, CREATE_ISSUE_MUTATION, {
        input: {
          ...input,
          ...Object.fromEntries(
            fields.flatMap(([setting, field, value]) => (kept.includes(setting) ? [[field, value]] : [])),
          ),
        },
      }),
    (error) => error instanceof LinearInputRefused,
    place?.refused,
  );

  if (!created.issueCreate.success || created.issueCreate.issue === null) {
    throw new StoreError('Linear refused to create the issue');
  }
  const issue = created.issueCreate.issue;
  if (files.length === 0) return issue;

  return { ...issue, files: await attachFiles(config, issue.id, uploaded) };
}

/** The words of the parent of a batch, in the language of the team (FRU-39). */
const BATCH_WORDS: Record<'en' | 'fr', { title: (count: number, host: string) => string; lead: string }> = {
  en: {
    title: (count, host) => `${count} notes on ${host}`,
    lead: 'Sent together from Fruitback. Each note is a sub-issue, with its own state and its pin on the page.',
  },
  fr: {
    title: (count, host) => `${count} notes sur ${host}`,
    lead: 'Envoyées ensemble depuis Fruitback. Chaque note est un sous-ticket, avec son état et son pin sur la page.',
  },
};

/**
 * The parent of a batch (FRU-124): a title, a sentence and the list of the notes. **It holds no
 * note**: `parseNoteFromDescription` finds none in it, so no read draws it as a pin. Its state is the
 * team's business, and the widget never reads it.
 */
export function batchParent(notes: readonly Note[], locale?: string): { title: string; description: string } {
  const words = BATCH_WORDS[locale?.toLowerCase().startsWith('fr') ? 'fr' : 'en'];
  const hosts = [...new Set(notes.map((note) => new URL(note.page.url).host))];
  const list = notes.map((note) => `- ${buildIssueTitle(note)} (${note.page.url})`);

  return { title: words.title(notes.length, hosts.join(', ')), description: [words.lead, '', ...list].join('\n') };
}

/** Writes the parent of a batch, and answers its id. A parent that Linear refuses throws. */
async function createBatchParent(
  config: LinearConfig,
  routing: LinearRouting,
  notes: readonly Note[],
  locale?: string,
): Promise<string> {
  const parent = batchParent(notes, locale);
  const labelIds = await resolveLabelIds(config, routing, buildIssueLabels(notes[0] as Note));
  const created = await graphql<CreateIssueResult>(config, CREATE_ISSUE_MUTATION, {
    input: { teamId: routing.teamId, projectId: routing.projectId, ...parent, labelIds },
  });
  if (!created.issueCreate.success || created.issueCreate.issue === null) {
    throw new StoreError('Linear refused to create the issue of the batch');
  }

  return created.issueCreate.issue.id;
}

/**
 * What Linear answers to a sub-issue whose `parentId` names no issue: a parent deleted for good, or an
 * id that never existed. Measured on a real Linear on 2026-10-26 (FRU-195): HTTP 200, `INPUT_ERROR`.
 * A parent that is archived or in the trash still takes sub-issues.
 */
const PARENT_GONE = 'Entity not found in validateAccess: parentId';

/**
 * A batch in Linear (FRU-124): one parent issue, then one sub-issue for each note, in order. A
 * parent that Linear refuses throws, and nothing is written. A sub-issue that it refuses is answered
 * as such, and the next ones are still sent: each one is a note somebody wrote.
 *
 * **A parent whose sub-issues were all refused is kept, and used again** (FRU-195). The worker never
 * archives or changes an issue in the workspace of a team: it remembers the parent, and the next
 * attempt for the same notes writes its sub-issues under it and writes no second parent. The parent
 * is forgotten only when Linear says that it is gone (`PARENT_GONE`): a worker that held on to it
 * would refuse the notes for as long as it remembered. A rate limit or an outage keeps it.
 */
export async function createNoteBatch(
  config: LinearConfig,
  routing: LinearRouting,
  notes: readonly Note[],
  locale?: string,
  memory?: BatchMemory,
): Promise<BatchAnswer[]> {
  const remembered = await memory?.parent();
  const parentId = remembered ?? (await createBatchParent(config, routing, notes, locale));
  // Remembered before the sub-issues are sent: a request that dies in the loop below leaves a parent,
  // and the next attempt must find it. A parent that is used again is remembered for the notes of
  // this attempt too, which may not be the ones of the first.
  await memory?.keepParent(parentId);

  const answers: BatchAnswer[] = [];
  let parentGone = false;
  for (const note of notes) {
    try {
      answers.push({ issue: await createNoteIssue(config, routing, note, locale, parentId) });
    } catch (error) {
      if (error instanceof StoreError && error.message.includes(PARENT_GONE)) parentGone = true;
      // WARNING: nothing is thrown from here. The parent exists, and the notes before this one are
      // kept: an error that left this loop would answer `500`, lose their answers, and the next
      // attempt would write a second parent. An error that is not Linear's is said in the log.
      if (!(error instanceof StoreError)) console.error('[fruitback] a note of a batch failed', error);
      answers.push({ error: 'store-unavailable' });
    }
  }
  if (parentGone) await memory?.forgetParent();

  return answers;
}

const ISSUES_QUERY = `
  query FruitbackIssues(
    $filter: IssueFilter!
    $first: Int!
    $after: String
    $comments: Int!
    $attachments: Int!
    $attachmentFilter: AttachmentFilter!
  ) {
    issues(filter: $filter, first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        identifier
        url
        title
        updatedAt
        completedAt
        canceledAt
        description
        state { id name type }
        comments(first: $comments) {
          nodes { id body createdAt user { name } }
        }
        attachments(first: $attachments, filter: $attachmentFilter) {
          nodes { title url subtitle }
        }
      }
    }
  }
`;

/** Exported so the in-memory Linear can hand back the same shape and share the mapping below. */
export type IssueNode = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  updatedAt: string;
  /**
   * When the issue was marked done, or canceled (FRU-605): an edit of its author written after it is
   * not the text of the note. Absent from the in-memory Linear, and from a read of before.
   */
  completedAt?: string | null;
  canceledAt?: string | null;
  description: string | null;
  /** `id` is what a connector's exceptions name (FRU-102). The in-memory Linear has none. */
  state: { id?: string; name: string; type: string } | null;
  comments?: { nodes: CommentNode[] } | null;
  /**
   * The attachments of the issue (FRU-331). Linear sends only the ones marked `ATTACHMENT_SUBTITLE`
   * (FRU-348), and `attachmentsOf` keeps only those too.
   */
  attachments?: { nodes: { title: string; url: string; subtitle: string | null }[] } | null;
};

export type CommentNode = {
  id: string;
  body: string;
  createdAt: string;
  user: { name: string } | null;
};

type IssuesResult = {
  issues: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: IssueNode[] };
};

/** Linear caps a page at 250; 50 keeps a single-page answer the common case for one screen. */
const ISSUES_PAGE_SIZE = 50;

/** Spread, so "not asked for" stays absent rather than becoming an empty list that means "none". */
function optionalComments(comments: NoteComment[] | undefined): { comments?: NoteComment[] } {
  return comments === undefined ? {} : { comments };
}

/**
 * Comments fetched per issue (FRU-13).
 *
 * Bounded because this rides along with every read of every pin on a page: fifty issues with an
 * unbounded comment list is a payload nobody asked for and a Linear bill somebody pays. A thread
 * longer than this belongs in Linear, which the pin links to.
 */
export const COMMENTS_PER_ISSUE = 20;

/**
 * Attachments fetched per issue (FRU-348). Linear keeps only the ones that Fruitback made
 * (`ATTACHMENT_SUBTITLE`), so the links that the team or another integration added do not take the
 * places. Fruitback attaches files only when it creates the issue, at most `MAX_ATTACHMENTS_PER_NOTE`.
 * The margin keeps the files of older notes if that limit goes down. The bound keeps the read of a
 * page small, like `COMMENTS_PER_ISSUE`.
 */
export const ATTACHMENTS_PER_ISSUE = 50;

/** Linear filters the attachments of an issue by this, so it sends only the files of Fruitback. */
const FRUITBACK_ATTACHMENTS = { subtitle: { eq: ATTACHMENT_SUBTITLE } } as const;

/**
 * Stop walking after this many pages. A page with 500 pins is not a page the widget can render
 * anyway, and an unbounded loop turns one bad query into an outage of our own making.
 */
const ISSUES_MAX_PAGES = 10;

/**
 * The notes planted on one page, as the widget needs them to re-plant its pins.
 *
 * Linear filters by team and by `description contains <canonical url>`, so the workspace can hold
 * any number of issues without this walking them. **The client is read from the note, never from a
 * label** (FRU-138): a label is put on an issue when Linear allows it, and a team can refuse that to
 * the key or to the application. An issue found by its labels only was a note that Linear kept and
 * no page showed again.
 */
export async function fetchNoteIssues(
  config: LinearConfig,
  routing: LinearRouting,
  query: NoteIssueQuery,
  policy: ClientPolicy,
  stages: StageExceptions = {},
  statusSource?: string,
): Promise<NoteIssue[]> {
  const filter = buildNoteIssueFilter(routing, query);
  const found: NoteIssue[] = [];
  let after: string | null = null;

  for (let page = 0; page < ISSUES_MAX_PAGES; page += 1) {
    const result: IssuesResult = await graphql(config, ISSUES_QUERY, {
      filter,
      first: ISSUES_PAGE_SIZE,
      after,
      // One, not zero, when this client has replies turned off. `toNoteIssue` is what keeps the
      // promise — it drops them whatever comes back — so this number only decides how much is
      // fetched. `first: 0` may or may not be accepted by Linear, and a read that fails outright for
      // those clients would be a far worse bug than one wasted comment on the wire.
      comments: policy.showComments ? COMMENTS_PER_ISSUE : 1,
      attachments: ATTACHMENTS_PER_ISSUE,
      attachmentFilter: FRUITBACK_ATTACHMENTS,
    });

    for (const node of result.issues.nodes) {
      const issue = toNoteIssue(node, query.url, policy, stages, statusSource);
      // The write path stores the normalized client id in the note, so the two are equal for every
      // note of this client. A read that names no client gets every note of the page, as before.
      if (issue === null || (query.clientId !== undefined && issue.note.client?.id !== query.clientId)) continue;
      found.push(issue);
    }

    after = result.issues.pageInfo.hasNextPage ? result.issues.pageInfo.endCursor : null;
    if (after === null) break;
  }

  return found;
}

function buildNoteIssueFilter(routing: LinearRouting, { url, clientId }: NoteIssueQuery): Record<string, unknown> {
  return {
    // The API key can see the whole workspace; a note only ever lives on the team its client routes
    // to, which on a multi-tenant worker is what keeps one client's read off another's issues.
    team: { id: { eq: routing.teamId } },
    // No clause on the labels: see `fetchNoteIssues`. The page and the client are both looked for
    // in the description, where the note is written. The client narrows what Linear sends, so the
    // notes of another client of the team do not fill the pages this read walks. It is a substring,
    // like the page: `fetchNoteIssues` compares both exactly.
    and: [
      { description: { contains: pageQueryTerm(url) } },
      ...(clientId === undefined ? [] : [{ description: { contains: clientId } }]),
    ],
  };
}

/**
 * Oldest first, which is how a conversation reads.
 *
 * Linear returns comments newest-first by default and the widget renders what it is given, so the
 * order is settled here rather than in two places later.
 */
function toNoteComments(node: IssueNode): NoteComment[] | undefined {
  if (node.comments == null) return undefined;

  return node.comments.nodes
    .map(noteCommentOf)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt, 'en'));
}

function noteCommentOf(comment: CommentNode): NoteComment {
  return {
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    ...(comment.user?.name ? { author: comment.user.name } : {}),
  };
}

/**
 * Linear's workflow state types, projected onto the stage of the pin.
 *
 * This is the connector's half of the status story, and it lives here rather than in
 * `@fruitback/shared` because it is Linear's vocabulary (FRU-23). The contract owns `NoteStage`;
 * every connector owns the projection onto it. GitHub's projection gives three stages, not five: see
 * `stageForGithubIssue` in `github.ts` (FRU-32).
 */
export const LINEAR_STATE_TYPES = [
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  // Real state type on the SKG team ("Duplicate"), and absent from Linear's documented list.
  'duplicate',
] as const;
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];

const STAGE_BY_STATE_TYPE: Record<LinearStateType, NoteStage> = {
  triage: 'new',
  backlog: 'new',
  unstarted: 'todo',
  started: 'progress',
  completed: 'done',
  canceled: 'closed',
  duplicate: 'closed',
};

/** An unrecognised state colours the pin rather than hiding it — see `DEFAULT_NOTE_STAGE`. */
export function stageForLinearState(stateType: string): NoteStage {
  return STAGE_BY_STATE_TYPE[stateType as LinearStateType] ?? DEFAULT_NOTE_STAGE;
}

/**
 * The stages a connector gives to some states, by the **id** of the state (FRU-102). A state with no
 * entry takes the stage of its type.
 */
export type StageExceptions = Readonly<Record<string, NoteStage>>;

/**
 * The stage of a state: its exception, or the stage of its type. `Object.hasOwn`, so a state whose
 * id is `constructor` is not read from the prototype.
 */
function stageOf(state: IssueNode['state'], stages: StageExceptions): NoteStage {
  const id = state?.id;
  if (id !== undefined && Object.hasOwn(stages, id)) return stages[id] as NoteStage;

  return stageForLinearState(state?.type ?? '');
}

/**
 * `routing` decides whether replies come back, and it decides here — the one function both the real
 * Linear and the in-memory one go through.
 *
 * Applied on this side rather than only through the query's `first:` argument, because `first: 0` is
 * an assumption about what Linear accepts, and the promise — a client that turned replies off never
 * has them returned — should not rest on a backend behaving a particular way. The query still asks
 * for none, so nothing is fetched only to be discarded.
 */
export function toNoteIssue(
  node: IssueNode,
  canonicalUrl: string,
  policy?: Pick<ClientPolicy, 'showComments'>,
  stages: StageExceptions = {},
  statusSource?: string,
): NoteIssue | null {
  const parsed = parseNoteFromDescription(node.description);
  // Someone edited the block away, or a newer Fruitback wrote it: a pin we cannot place is worse
  // than one we do not show.
  if (!parsed.ok) return null;

  // `description contains` is a substring match, so a query for `/pricing` also brings back the
  // notes of `/pricing?tab=annual`. The note itself is the authority on which page it belongs to.
  if (parsed.note.page.url !== canonicalUrl) return null;

  const candidate = {
    id: node.id,
    identifier: node.identifier,
    url: node.url,
    title: node.title,
    stage: stageOf(node.state, stages),
    stateName: node.state?.name ?? '',
    // FRU-368: the status of the issue is its state, named by the connector it was read through
    // (`<connector>:<state id>`), as the statuses of the read name it. A store of the worker's own
    // environment has no connector, and its issues say none.
    ...(statusSource === undefined || node.state?.id === undefined
      ? {}
      : { status: `${statusSource}:${node.state.id}` }),
    updatedAt: node.updatedAt,
    ...optionalComments(policy?.showComments === false ? undefined : toNoteComments(node)),
    ...attachmentsOf(node),
    note: parsed.note,
  };

  // Validated against the shared contract rather than trusted: this is the exact shape the widget
  // parses on the other side, and a field Linear stopped returning must not reach it as `undefined`.
  // FRU-605: the text of the newest edit of its author, written before the issue was done or canceled.
  // An edit that crossed a move to done (a tracker has no lock) is a reply, not the text of the note.
  // A move to done after the re-read of `createEdit` comes after the comment: the edit holds (#b7d262).
  // FRU-605: and its newest place, by the same rule.
  const result = noteIssueSchema.safeParse(
    withMovedPlace(withEditedText(candidate, closedAtOf(node)), closedAtOf(node)),
  );

  return result.success ? result.data : null;
}

/**
 * When the issue left the open stages (FRU-605): `completedAt` or `canceledAt`, the later of the two
 * when Linear keeps both (round 6 of #866). `undefined` for an issue that is open.
 */
export function closedAtOf(node: Pick<IssueNode, 'completedAt' | 'canceledAt'>): string | undefined {
  const dates = [node.completedAt, node.canceledAt].filter((each): each is string => typeof each === 'string');

  return dates.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
}

/** The files that Fruitback sent to this issue, by their name and the address Linear gave. */
function attachmentsOf(node: IssueNode): { attachments?: { name: string; url: string }[] } {
  const ours = (node.attachments?.nodes ?? []).filter((each) => each.subtitle === ATTACHMENT_SUBTITLE);

  return ours.length === 0 ? {} : { attachments: ours.map((each) => ({ name: each.title, url: each.url })) };
}

/**
 * Where a project stands (FRU-458): the name its workspace gave the status, and the kind Linear files
 * it under, `backlog`, `planned`, `started`, `paused`, `completed` or `canceled`.
 */
export type LinearProjectStatus = { name: string; type: string };
/** `color`: the one Linear draws the project with (FRU-459), when it is `#rrggbb`. */
export type LinearProject = { id: string; name: string; status?: LinearProjectStatus; color?: string };
/**
 * `private`: only its members see the team in Linear (FRU-458). `color`: the one Linear draws the team
 * with (FRU-459), when it is `#rrggbb`. Each is absent when Linear did not say.
 */
export type LinearTeam = {
  id: string;
  name: string;
  key: string;
  private?: boolean;
  color?: string;
  projects: LinearProject[];
};

/**
 * A page of 50 teams with 50 projects each, then the projects that are left, team by team (FRU-458).
 * Linear prices a query by the nodes it may return: a page of 100 teams with the status of 50
 * projects each would weigh twice as much as the query of before. `filter` holds the words a person
 * looks for (FRU-501): Linear compares them with the name of each team, with no case.
 */
// WARNING: Linear refuses a query whose complexity goes past its limit, with `400 Query too complex`.
// 50 teams with 50 projects each went past it. 20 projects a team cost about 4,700; the projects
// after the first 20 come from TEAM_PROJECTS_QUERY, one team at a time.
const TEAMS_QUERY = `
  query FruitbackTeams($after: String, $filter: TeamFilter) {
    teams(first: 50, after: $after, filter: $filter) {
      nodes {
        id name key private color
        projects(first: 20) { nodes { id name color status { name type } } pageInfo { hasNextPage endCursor } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const TEAM_PROJECTS_QUERY = `
  query FruitbackTeamProjects($team: String!, $after: String) {
    team(id: $team) {
      projects(first: 100, after: $after) {
        nodes { id name color status { name type } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

/** Who a key belongs to, and its workspace of Linear (FRU-501): what a new connector is named after. */
const VIEWER_QUERY = `
  query FruitbackViewer {
    viewer { name }
    organization { id name }
  }
`;

/**
 * Some teams, and some of their projects, by their ids (FRU-501): what the labels of the places of a
 * site need, in one call. A filter, and not `team(id:)`: Linear answers an id it does not know with
 * an error, and a filter with no node, which is how a place the key does not reach reads. Each
 * `first` is the number of ids asked: Linear prices a query by the nodes it may return (see the
 * warning above `TEAMS_QUERY`), and a site has 5 places at most.
 */
const PLACES_QUERY = `
  query FruitbackPlaces($teams: [ID!]!, $projects: [ID!]!, $teamCount: Int!, $projectCount: Int!) {
    organization { urlKey }
    teams(first: $teamCount, filter: { id: { in: $teams } }) {
      nodes { id name key projects(first: $projectCount, filter: { id: { in: $projects } }) { nodes { id name } } }
    }
  }
`;

/** As `PLACES_QUERY`, for places with no project. */
const TEAM_PLACES_QUERY = `
  query FruitbackPlaces($teams: [ID!]!, $teamCount: Int!) {
    organization { urlKey }
    teams(first: $teamCount, filter: { id: { in: $teams } }) { nodes { id name key } }
  }
`;

/** A key of a workspace or of a team of Linear, as it may stand in an address: no `/`, no `?`, no `.`. */
const URL_PART = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The page of a team at Linear (FRU-574): `https://linear.app/<workspace>/team/<KEY>/all`, from the
 * `urlKey` of the workspace and the `key` of the team that Linear answers. `undefined` when either is
 * missing or is not a plain key: the worker never writes an address it did not build from parts it checked.
 */
export function linearTeamUrl(urlKey: unknown, key: unknown): string | undefined {
  if (typeof urlKey !== 'string' || typeof key !== 'string') return undefined;
  if (!URL_PART.test(urlKey) || !URL_PART.test(key)) return undefined;

  return `https://linear.app/${urlKey}/team/${key}/all`;
}

/** How many pages a list reads at most: a key that reaches more is cut there, never read without end. */
const MAX_PAGES = 20;

/** The longest search of a team that is sent to Linear. */
export const MAX_TEAM_SEARCH = 100;

type PageInfo = { hasNextPage?: unknown; endCursor?: unknown };
type ProjectNode = {
  id?: unknown;
  name?: unknown;
  color?: unknown;
  status?: { name?: unknown; type?: unknown } | null;
};

/** A colour of Linear as `#rrggbb` in lower case, or nothing: anything else would reach a style. */
function colorOf(color: unknown): { color?: string } {
  return typeof color === 'string' && STATUS_COLOR.test(color) ? { color: color.toLowerCase() } : {};
}

/** The cursor of the next page, or `undefined` when there is none. */
function nextOf(page: PageInfo | undefined): string | undefined {
  return page?.hasNextPage === true && typeof page.endCursor === 'string' ? page.endCursor : undefined;
}

function projectsOf(nodes: ProjectNode[] | undefined): LinearProject[] {
  return (nodes ?? []).flatMap((project) => {
    if (typeof project.id !== 'string' || typeof project.name !== 'string') return [];
    const status = project.status;

    return [
      {
        id: project.id,
        name: project.name,
        ...(typeof status?.name === 'string' && typeof status.type === 'string'
          ? { status: { name: status.name, type: status.type } }
          : {}),
        ...colorOf(project.color),
      },
    ];
  });
}

/**
 * Who this key belongs to, and the name of its workspace of Linear (FRU-501): asked before a connector
 * is kept, so that a key or a token Linear refuses is never stored. Throws a `StoreError` for a key
 * Linear refuses.
 */
export async function readLinearViewer(
  apiKey: string,
): Promise<{ viewer: string; organization: string; organizationId: string }> {
  const data = await graphql<{ viewer?: { name?: unknown }; organization?: { id?: unknown; name?: unknown } }>(
    { apiKey, teamId: 'none' },
    VIEWER_QUERY,
    {},
    READ_TIMEOUT_MS,
  );

  return {
    viewer: typeof data.viewer?.name === 'string' ? data.viewer.name : '',
    // The workspace of Linear. A connector made with OAuth is named after it: its actor is the application.
    organization: typeof data.organization?.name === 'string' ? data.organization.name : '',
    // FRU-633: the connectors made with OAuth in one workspace of Linear share one pair of tokens.
    organizationId: typeof data.organization?.id === 'string' ? data.organization.id : '',
  };
}

/** A place of Linear as a destination names it: a team, and maybe one of its projects. */
export type LinearPlace = { teamId: string; projectId?: string | undefined };

/**
 * The names of these places (FRU-501), in their order: the name of the team and of the project of
 * each, or `undefined` for a place the key does not reach, or a team with no such project. One call to
 * Linear for them all, never the list of the teams. FRU-574: with the page of the team at Linear,
 * when Linear gives the keys that make it.
 */
export async function readLinearPlaces(
  apiKey: string,
  places: readonly LinearPlace[],
): Promise<({ team: string; project?: string; url?: string } | undefined)[]> {
  if (places.length === 0) return [];
  const teamIds = [...new Set(places.map((place) => place.teamId))];
  const projectIds = [...new Set(places.flatMap((place) => (place.projectId === undefined ? [] : [place.projectId])))];
  const data = await graphql<{
    organization?: { urlKey?: unknown };
    teams?: { nodes?: { id?: unknown; name?: unknown; key?: unknown; projects?: { nodes?: ProjectNode[] } }[] };
  }>(
    { apiKey, teamId: 'none' },
    projectIds.length === 0 ? TEAM_PLACES_QUERY : PLACES_QUERY,
    projectIds.length === 0
      ? { teams: teamIds, teamCount: teamIds.length }
      : { teams: teamIds, projects: projectIds, teamCount: teamIds.length, projectCount: projectIds.length },
    READ_TIMEOUT_MS,
  );
  const nodes = data.teams?.nodes ?? [];

  return places.map(({ teamId, projectId }) => {
    const team = nodes.find((node) => node.id === teamId);
    if (typeof team?.name !== 'string') return undefined;
    const url = linearTeamUrl(data.organization?.urlKey, team.key);
    const page = url === undefined ? {} : { url };
    if (projectId === undefined) return { team: team.name, ...page };
    const project = projectsOf(team.projects?.nodes).find((node) => node.id === projectId);

    return project === undefined ? undefined : { team: team.name, project: project.name, ...page };
  });
}

/**
 * One page of the teams this key reaches, each with every one of its projects (FRU-458), and the
 * cursor of the next page (FRU-501). `search`: only the teams whose name holds it, with no case, as
 * Linear compares them. Throws a `StoreError` for a key Linear refuses.
 */
export async function readLinearTeams(
  apiKey: string,
  { search, after }: { search?: string; after?: string } = {},
): Promise<{ teams: LinearTeam[]; next?: string }> {
  const data = await graphql<{
    teams?: {
      nodes?: {
        id?: unknown;
        name?: unknown;
        key?: unknown;
        private?: unknown;
        color?: unknown;
        projects?: { nodes?: ProjectNode[]; pageInfo?: PageInfo };
      }[];
      pageInfo?: PageInfo;
    };
  }>(
    { apiKey, teamId: 'none' },
    TEAMS_QUERY,
    {
      ...(after === undefined ? {} : { after }),
      ...(search === undefined || search === '' ? {} : { filter: { name: { containsIgnoreCase: search } } }),
    },
    READ_TIMEOUT_MS,
  );

  const teams: LinearTeam[] = [];
  /** The teams whose projects go on past the first page, and where. */
  const more: { team: LinearTeam; after: string }[] = [];
  for (const node of data.teams?.nodes ?? []) {
    if (typeof node.id !== 'string' || typeof node.name !== 'string') continue;
    const team: LinearTeam = {
      id: node.id,
      name: node.name,
      key: typeof node.key === 'string' ? node.key : '',
      ...(typeof node.private === 'boolean' ? { private: node.private } : {}),
      ...colorOf(node.color),
      projects: projectsOf(node.projects?.nodes),
    };
    teams.push(team);
    const next = nextOf(node.projects?.pageInfo);
    if (next !== undefined) more.push({ team, after: next });
  }

  for (const { team, after: first } of more) {
    let cursor: string | undefined = first;
    for (let page = 0; page < MAX_PAGES && cursor !== undefined; page += 1) {
      const read: { team?: { projects?: { nodes?: ProjectNode[]; pageInfo?: PageInfo } } } = await graphql(
        { apiKey, teamId: team.id },
        TEAM_PROJECTS_QUERY,
        { team: team.id, after: cursor },
        READ_TIMEOUT_MS,
      );
      team.projects.push(...projectsOf(read.team?.projects?.nodes));
      cursor = nextOf(read.team?.projects?.pageInfo);
    }
  }
  const next = nextOf(data.teams?.pageInfo);

  return { teams, ...(next === undefined ? {} : { next }) };
}

/**
 * Every team this key reaches, with every project (FRU-121, FRU-458): what the popup of the extension
 * offers for a destination, page after page. Throws a `StoreError` for a key Linear refuses.
 */
export async function listLinearTeams(apiKey: string): Promise<{ teams: LinearTeam[] }> {
  const teams: LinearTeam[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const read = await readLinearTeams(apiKey, after === undefined ? {} : { after });
    teams.push(...read.teams);
    after = read.next;
    if (after === undefined) break;
  }

  return { teams };
}

/**
 * A workflow state of a team, as the panel of a connector shows it (FRU-102). `color` is the one Linear
 * draws it with (FRU-368), when it is `#rrggbb`: anything else is dropped, as it would reach a style.
 */
export type LinearState = {
  id: string;
  name: string;
  type: string;
  teamId: string;
  team: string;
  stage: NoteStage;
  color?: string;
};

const STATES_QUERY = `
  query FruitbackStates($teams: [ID!], $after: String) {
    workflowStates(first: 250, after: $after, filter: { team: { id: { in: $teams } } }) {
      nodes { id name type color position team { id name } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

/**
 * The workflow states of these teams, each with the stage of its type: what the panel of a connector
 * offers to change. In the order of each team's board. Throws a `StoreError` for a key Linear refuses.
 */
export async function listLinearStates(apiKey: string, teamIds: readonly string[]): Promise<LinearState[]> {
  if (teamIds.length === 0) return [];
  type StateNode = {
    id?: unknown;
    name?: unknown;
    type?: unknown;
    color?: unknown;
    position?: unknown;
    team?: { id?: unknown; name?: unknown };
  };
  // Every page (FRU-501): past 250 states, a list cut at the first page lost the states of the last teams.
  const nodes: StateNode[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await graphql<{ workflowStates?: { nodes?: StateNode[]; pageInfo?: PageInfo } }>(
      { apiKey, teamId: 'none' },
      STATES_QUERY,
      { teams: [...teamIds], ...(after === undefined ? {} : { after }) },
      READ_TIMEOUT_MS,
    );
    nodes.push(...(data.workflowStates?.nodes ?? []));
    after = nextOf(data.workflowStates?.pageInfo);
    if (after === undefined) break;
  }

  const states = nodes.flatMap((node) => {
    const { id, name, type, color, position, team } = node;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof type !== 'string') return [];
    if (typeof team?.id !== 'string' || !teamIds.includes(team.id)) return [];

    return [
      {
        id,
        name,
        type,
        teamId: team.id,
        team: typeof team.name === 'string' ? team.name : '',
        stage: stageForLinearState(type),
        ...colorOf(color),
        position: typeof position === 'number' ? position : 0,
      },
    ];
  });

  return states
    .sort((a, b) => teamIds.indexOf(a.teamId) - teamIds.indexOf(b.teamId) || a.position - b.position)
    .map(({ position: _position, ...state }) => state);
}

const MEMBERS_QUERY = `
  query FruitbackMembers($team: String!, $after: String) {
    team(id: $team) {
      members(first: 250, after: $after) {
        nodes { id name displayName active }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

/**
 * The people an issue of `teamId` can be assigned to (FRU-747): the active members of the team, every
 * page, `MAX_PEOPLE` at most, in Linear's order. `detail` is the display name, when it differs from
 * the name. Throws a `StoreError` for a key Linear refuses, and `LinearInputRefused` for a team it
 * does not find.
 */
export async function listLinearMembers(apiKey: string, teamId: string): Promise<TrackerPerson[]> {
  type MemberNode = { id?: unknown; name?: unknown; displayName?: unknown; active?: unknown };
  const people: TrackerPerson[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES && people.length < MAX_PEOPLE; page += 1) {
    const data = await graphql<{ team?: { members?: { nodes?: MemberNode[]; pageInfo?: PageInfo } } }>(
      { apiKey, teamId },
      MEMBERS_QUERY,
      { team: teamId, ...(after === undefined ? {} : { after }) },
      READ_TIMEOUT_MS,
    );
    for (const { id, name, displayName, active } of data.team?.members?.nodes ?? []) {
      if (typeof id !== 'string' || typeof name !== 'string' || active === false) continue;
      const detail = typeof displayName === 'string' && displayName !== name ? { detail: `@${displayName}` } : {};
      people.push({ id, name, ...detail });
    }
    after = nextOf(data.team?.members?.pageInfo);
    if (after === undefined) break;
  }

  return people.slice(0, MAX_PEOPLE);
}

/** FRU-749: the priorities of Linear, by the number its API takes. 0, « No priority », is the default. */
export const LINEAR_PRIORITIES = [
  { id: '1', name: 'Urgent' },
  { id: '2', name: 'High' },
  { id: '3', name: 'Medium' },
  { id: '4', name: 'Low' },
] as const;

const LABELS_QUERY = `
  query FruitbackPlaceLabels($team: ID!, $after: String) {
    issueLabels(first: 250, after: $after, filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }) {
      nodes { id name isGroup }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const MILESTONES_QUERY = `
  query FruitbackPlaceMilestones($project: String!) {
    project(id: $project) {
      projectMilestones(first: 250) { nodes { id name } }
    }
  }
`;

/**
 * What a Linear place offers (FRU-749): the labels of its team and of the workspace, less the labels of
 * the read and the groups (a group is no label of an issue), the four priorities, and the milestones of
 * its project. A place with no project has no milestone. Throws a `StoreError` for a key Linear
 * refuses, and `LinearInputRefused` for a team or a project it does not find.
 */
export async function listLinearOptions(apiKey: string, teamId: string, projectId?: string): Promise<PlaceOptions> {
  type LabelNode = { id?: unknown; name?: unknown; isGroup?: unknown };
  const labels: { id: string; name: string }[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES && labels.length < MAX_OPTIONS; page += 1) {
    const data = await graphql<{ issueLabels?: { nodes?: LabelNode[]; pageInfo?: PageInfo } }>(
      { apiKey, teamId },
      LABELS_QUERY,
      { team: teamId, ...(after === undefined ? {} : { after }) },
      READ_TIMEOUT_MS,
    );
    for (const { id, name, isGroup } of data.issueLabels?.nodes ?? []) {
      if (typeof id !== 'string' || typeof name !== 'string' || isGroup === true || isReadLabel(name)) continue;
      labels.push({ id, name });
    }
    after = nextOf(data.issueLabels?.pageInfo);
    if (after === undefined) break;
  }
  let milestones: { id: string; name: string }[] = [];
  if (projectId !== undefined) {
    type MilestoneNode = { id?: unknown; name?: unknown };
    const data = await graphql<{ project?: { projectMilestones?: { nodes?: MilestoneNode[] } } }>(
      { apiKey, teamId },
      MILESTONES_QUERY,
      { project: projectId },
      READ_TIMEOUT_MS,
    );
    milestones = (data.project?.projectMilestones?.nodes ?? []).flatMap(({ id, name }) =>
      typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : [],
    );
  }

  return {
    labels: labels.slice(0, MAX_OPTIONS),
    priorities: LINEAR_PRIORITIES.map((priority) => ({ ...priority })),
    milestones: milestones.slice(0, MAX_OPTIONS),
  };
}

/**
 * Linear, as a `NoteStore` (FRU-29).
 *
 * Everything above already existed; this is the adapter that lets `app.ts` stop importing it by
 * name. Bound to its configuration at construction rather than handed the worker's config per call,
 * as a store that holds a connection, such as `postgres`, needs.
 */
export function createLinearStore(
  config: LinearConfig,
  stages: StageExceptions = {},
  /** The connector the store reads through (FRU-368): the source of the status of each issue. */
  statusSource?: string,
): NoteStore {
  return {
    name: 'linear',
    // The team, because that is what separates one tenant's issues from another's here. The worker
    // used to reach for `routing.teamId` itself, which meant the read cache knew how Linear routes.
    scope: (client) => linearRoutingFor(config, client).teamId,
    // FRU-331: the files of a note go to the issue.
    attachments: true,
    create: (note, client, policy, files) => {
      const routing = linearRoutingFor(config, client);
      return writtenToPlace(config, routing, () =>
        createNoteIssue(
          config,
          routing,
          note,
          policy.locale,
          undefined,
          files,
          policy.issueText,
          placeDefaultsOf(policy, routing.teamId, routing.projectId),
        ),
      );
    },
    createBatch: (notes, client, policy, memory) => {
      const routing = linearRoutingFor(config, client);
      return writtenToPlace(config, routing, () => createNoteBatch(config, routing, notes, policy.locale, memory));
    },
    findForPage: (query, client, policy) =>
      fetchNoteIssues(config, linearRoutingFor(config, client), query, policy, stages, statusSource),
    // FRU-368: the states of the team of the client, as Linear says them: the stage of their type. The
    // exceptions of the connector are applied by the read, at each request (`trackerSourcesOf`), so
    // what is kept of a team holds nothing that a change of the settings could leave behind.
    trackerStates: async (client) =>
      (await listLinearStates(config.apiKey, [linearRoutingFor(config, client).teamId])).map((state) => ({
        id: state.id,
        name: state.name,
        stage: state.stage,
        ...(state.color === undefined ? {} : { color: state.color }),
      })),
    reply: (target, reply, _client, policy) => createReply(config, target.issue, reply, policy.locale),
    check: (target, check, _client, policy) => createCheck(config, target.issue, check, policy.locale, stages),
    // FRU-605: a comment with the new text; the description stays the team's.
    editsInReplies: true,
    edit: (target, edit, _client, policy) => createEdit(config, target.issue, edit, policy.locale, stages),
    // FRU-605: a comment with the new place; the description stays the team's.
    move: (target, move, _client, policy) => createMove(config, target.issue, move, policy.locale, stages),
    // FRU-605: a reply, then the first canceled state of the team.
    withdraw: (target, withdrawal, _client, policy) =>
      createWithdrawal(config, target.issue, withdrawal, policy.locale, stages),
  };
}

/**
 * Linear as a selectable store (FRU-33): `FRUITBACK_STORE=linear`, which is also the default.
 *
 * The three variables are named **here** rather than in `env.ts`. They were in the worker's own
 * validated config, which meant every deployment was checked for a Linear key — including the ones
 * that will not have one. A store's credentials are its own business, and so is saying which
 * variable an operator forgot.
 */
export function createLinearStoreSpec(): StoreSpec {
  return defineStore({
    provider: 'linear',
    envNames: { apiKey: 'LINEAR_API_KEY', teamId: 'LINEAR_TEAM_ID', projectId: 'LINEAR_PROJECT_ID' },
    read: (env) => ({
      apiKey: env.LINEAR_API_KEY,
      teamId: env.LINEAR_TEAM_ID,
      // An empty string is an operator who left the line in their .env, not a project id.
      projectId: env.LINEAR_PROJECT_ID || undefined,
    }),
    schema: linearConfigSchema,
    create: createLinearStore,
  });
}
