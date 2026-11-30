import {
  DETAIL_LINES,
  FRUITBACK_LABEL,
  type DetailLine,
  type IssueText,
  MAX_TEMPLATE_DESCRIPTION,
  MAX_TEMPLATE_TITLE,
  NOTE_STAGES,
  type NoteStage,
  checkTemplate,
} from '@fruitback/shared';
import type { ConnectorKind } from './accounts.ts';
import { isOneOf } from './one-of.ts';

/**
 * The settings of a destination (FRU-743): what a note becomes when it arrives at a place. The model
 * is `docs/decisions/worker.md`, « The settings of a destination ».
 *
 * - They live in `connectors.settings`, beside `showComments` and `stages` (FRU-102). A setting of a
 *   place is kept under `places["<team>"]` or `places["<team>/<project>"]`, and every site that sends
 *   to that place shares it.
 * - A save is a patch. The worker merges it into the stored JSON in one transaction, and keeps every
 *   field the patch does not name, also a field that only a later worker knows.
 * - `refused` belongs to the worker. A setting that the tracker refused is kept there, by place, until
 *   the next save from the panel of that place. A request that names `refused` is refused.
 */

/** Each setting the panel of a place can show. `replies` is `showComments` (FRU-102). */
export const DESTINATION_SETTINGS = [
  'replies',
  'state',
  'template',
  'details',
  'capture',
  'assignee',
  'labels',
  'priority',
  'milestone',
] as const;
export type DestinationSetting = (typeof DESTINATION_SETTINGS)[number];

/**
 * What each kind takes, and what this worker applies. The two must be true at once: on `main`, a
 * control never shows without an effect (orchestrator, 2026-11-28). A setting joins a kind in the
 * change that applies it. The table « What each tool takes » of `worker.md` says what each tool can
 * take later. The console draws a section only for a setting of this list, and the worker refuses
 * every other one on save.
 */
export const CAPABILITIES: Readonly<Record<ConnectorKind, readonly DestinationSetting[]>> = {
  // FRU-744: the template and the details, for every tool that takes a description or a message.
  // FRU-745: the status of arrival of a Linear place. FRU-746: of a Jira project (a transition after
  // the create), a ClickUp list (a status) and an Asana project (a section). FRU-747: the assignee of
  // Linear, GitHub and GitLab. FRU-748: the assignee of Jira, ClickUp and Asana. FRU-749: the labels,
  // the priority and the milestone that each tool takes (« What each tool takes »). FRU-750: the
  // capture by default, for every tool that takes the files of a note: not GitHub.
  linear: ['replies', 'state', 'assignee', 'template', 'details', 'labels', 'priority', 'milestone', 'capture'],
  github: ['assignee', 'template', 'details', 'labels', 'milestone'],
  gitlab: ['assignee', 'template', 'details', 'labels', 'milestone', 'capture'],
  jira: ['state', 'assignee', 'template', 'details', 'labels', 'priority', 'capture'],
  clickup: ['state', 'assignee', 'template', 'details', 'labels', 'priority', 'capture'],
  asana: ['state', 'assignee', 'template', 'details', 'labels', 'capture'],
  slack: ['template', 'details', 'capture'],
  rest: ['capture'],
  'claude-routine': [],
  'cursor-agent': [],
};

export { DETAIL_LINES, type DetailLine, MAX_TEMPLATE_DESCRIPTION, MAX_TEMPLATE_TITLE };

/** The template and the boxes a store writes an issue with (FRU-744), or `undefined`: today's issue. */
export function issueTextOf(settings: DestinationSettings): IssueText | undefined {
  if (settings.template === undefined && settings.details === undefined) return undefined;

  return {
    ...(settings.template === undefined ? {} : { template: settings.template }),
    ...(settings.details === undefined ? {} : { details: settings.details }),
  };
}

/** The settings of one place. Each field is the id of a thing at the tracker. */
export const PLACE_SETTINGS = ['state', 'assignee', 'labels', 'priority', 'milestone'] as const;
export type PlaceSetting = (typeof PLACE_SETTINGS)[number];

export type DestinationTemplate = { title?: string; description?: string };
export type DestinationDetails = Partial<Record<DetailLine, boolean>>;
export type DestinationCapture = { join: boolean; area: 'element' | 'window' };
export type PlaceSettings = {
  state?: string;
  assignee?: string;
  labels?: readonly string[];
  priority?: string;
  milestone?: string;
};

/**
 * A setting that the tracker refused for a place: the issue was created without it. `since` is the
 * first refusal, and `count` the issues that arrived without it since then.
 */
export type SettingRefusal = { setting: PlaceSetting; cause: string; since: string; count: number };

/** The fields of `connectors.settings` after `showComments` and `stages`. Each one is optional. */
export type DestinationSettings = {
  template?: DestinationTemplate;
  details?: DestinationDetails;
  capture?: DestinationCapture;
  places?: Readonly<Record<string, PlaceSettings>>;
  refused?: Readonly<Record<string, SettingRefusal>>;
};

/**
 * A person of a place, as the tracker lists the people an issue can be assigned to (FRU-747). `id` is
 * what the tracker takes to assign: the id of a Linear user, the login of GitHub, the id of a GitLab
 * user. `detail` tells two people of one name apart (`@login`).
 */
export type TrackerPerson = { id: string; name: string; detail?: string };

/** The most people a list of a place answers: past it, a person is not offered. */
export const MAX_PEOPLE = 1_000;

/**
 * The settings of the place of one creation, and how to say that the tracker refused one of them
 * (FRU-745, FRU-747). A store reads them from its policy with `placeDefaultsOf`.
 */
export type PlaceDefaults = {
  settings: PlaceSettings;
  refused: (setting: PlaceSetting, cause: string) => Promise<void>;
};

/**
 * The settings of the place `<team>[/<project>]` on the policy of a creation, or `undefined`: the
 * place has none, and the issue is today's. A refusal that cannot be kept is said in the log, and
 * costs the note nothing.
 */
export function placeDefaultsOf(
  policy: {
    places?: Readonly<Record<string, PlaceSettings>>;
    settingRefused?: (place: string, setting: PlaceSetting, cause: string) => Promise<void>;
  },
  teamId: string | undefined,
  projectId: string | undefined,
): PlaceDefaults | undefined {
  const key = placeKey(teamId, projectId);
  const settings = key === undefined ? undefined : policy.places?.[key];
  if (key === undefined || settings === undefined) return undefined;
  const told = policy.settingRefused;

  return {
    settings,
    refused: async (setting, cause) => {
      await told?.(key, setting, cause).catch((failure: unknown) => {
        console.error('[fruitback] the refusal of a setting was not kept', failure);
      });
    },
  };
}

/**
 * Creates an issue with the settings `asked`, in their order. When the tracker refuses the input
 * (`isRefusal`), it creates it again without the last setting, then without the one before, and so
 * on. The first creation that goes through blames the setting it left out last, with the words of the
 * refusal before it: the note is never lost for a setting. When the creation with no setting is
 * refused too, the place is refused: that error is thrown, and no setting is blamed.
 *
 * Two settings refused at once: the one left out first goes through unblamed, and is blamed at a
 * later note, once the other is changed. A refusal costs one more call to the tracker, which creates
 * nothing.
 */
export async function createWithSettings<T>(
  asked: readonly PlaceSetting[],
  create: (kept: readonly PlaceSetting[]) => Promise<T>,
  isRefusal: (error: unknown) => boolean,
  refused: PlaceDefaults['refused'] | undefined,
  /** The words of a refusal the destination shows. Absent: the message of the error. */
  causeOf: (error: unknown) => string = (error) => (error instanceof Error ? error.message : String(error)),
): Promise<T> {
  const kept = [...asked];
  let before: unknown;
  for (;;) {
    try {
      const created = await create(kept);
      const left = asked[kept.length];
      if (left !== undefined) await refused?.(left, causeOf(before));

      return created;
    } catch (error) {
      if (!isRefusal(error) || kept.length === 0) throw error;
      before = error;
      kept.pop();
    }
  }
}

/** The places that one connector keeps settings for. A request cannot grow the column past it. */
export const MAX_PLACES = 200;
export const MAX_LABELS = 10;
/** The cause of a refusal, as the tracker wrote it, cut to this length. */
export const MAX_REFUSAL_CAUSE = 300;

/**
 * A label, a priority or a milestone of a place, as the tracker lists it (FRU-749). `id` is what the
 * tracker takes: the id of a Linear label, the name of a GitHub, GitLab or Jira label or a ClickUp tag,
 * the gid of an Asana tag, the number of a priority or of a GitHub milestone, the id of another one.
 */
export type TrackerOption = { id: string; name: string };

/** What a place offers for its labels, its priority and its milestone: only what its kind takes. */
export type PlaceOptions = { labels?: TrackerOption[]; priorities?: TrackerOption[]; milestones?: TrackerOption[] };

/** The most options of one list that a place answers: past it, an option is not offered. */
export const MAX_OPTIONS = 1_000;

/**
 * Whether a label is one of the read of Fruitback (`fruitback`, `fruitback:<client>`, and the label of
 * a page of Jira or the tag of a page of ClickUp and Asana). Those are on every issue already, and a
 * read finds the notes by them: they are never offered, nor kept as a setting.
 */
export function isReadLabel(name: string): boolean {
  const lower = name.toLowerCase();

  return (
    lower === FRUITBACK_LABEL || lower.startsWith(`${FRUITBACK_LABEL}:`) || lower.startsWith(`${FRUITBACK_LABEL}-page-`)
  );
}

/**
 * The settings of `asked` that a place keeps, in the order a creation leaves them out: the last one
 * first. `labels` is asked only when it holds a label.
 */
export function askedSettings(settings: PlaceSettings, order: readonly PlaceSetting[]): PlaceSetting[] {
  return order.filter((setting) =>
    setting === 'labels' ? (settings.labels?.length ?? 0) > 0 : settings[setting] !== undefined,
  );
}

/** A string of 1 to `max` characters with no control character: an id of a team, a state, a person. */
function printable(value: unknown, max: number): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return false;
  }

  return true;
}
/** A key of `places`: `<team>` or `<team>/<project>`, as the ids of a team and a project are. */
const placeKeyOk = (value: unknown): value is string => printable(value, 300);

/** An id of a state of a tracker, as a key of `stages` (FRU-102). */
const STATE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The key of a place in `places`: `<team>` or `<team>/<project>`. `undefined`: a place with no team. */
export function placeKey(teamId: string | undefined, projectId: string | undefined): string | undefined {
  if (teamId === undefined) return undefined;

  return projectId === undefined ? teamId : `${teamId}/${projectId}`;
}

/** What a save asks. `null` takes a field away. `place`: the panel of this place saved, and its refusal goes. */
export type SettingsPatch = {
  place?: string;
  showComments?: boolean;
  stages?: Readonly<Record<string, NoteStage>>;
  template?: DestinationTemplate | null;
  details?: DestinationDetails | null;
  capture?: DestinationCapture | null;
  places?: Readonly<Record<string, PlaceSettings | null>>;
};

export type PatchRefusal =
  | { error: 'invalid-settings' }
  | { error: 'setting-not-taken'; setting: DestinationSetting }
  /** FRU-744: a variable the list does not have, never left empty in silence. */
  | { error: 'unknown-variable'; field: 'title' | 'description'; variable: string };

const INVALID = { error: 'invalid-settings' } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function templateOf(value: unknown): DestinationTemplate | undefined {
  if (!isRecord(value) || !onlyKeys(value, ['title', 'description'])) return undefined;
  const { title, description } = value;
  if (title !== undefined && (typeof title !== 'string' || title.length > MAX_TEMPLATE_TITLE)) return undefined;
  if (description !== undefined && (typeof description !== 'string' || description.length > MAX_TEMPLATE_DESCRIPTION)) {
    return undefined;
  }

  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
}

function detailsOf(value: unknown): DestinationDetails | undefined {
  if (!isRecord(value) || !onlyKeys(value, DETAIL_LINES)) return undefined;
  if (Object.values(value).some((each) => typeof each !== 'boolean')) return undefined;

  return value as DestinationDetails;
}

function captureOf(value: unknown): DestinationCapture | undefined {
  if (!isRecord(value) || !onlyKeys(value, ['join', 'area'])) return undefined;
  if (typeof value.join !== 'boolean' || !isOneOf(value.area, ['element', 'window'] as const)) return undefined;

  return { join: value.join, area: value.area };
}

/** An id at a tracker: a state, a person, a label, a priority, a milestone. */
function trackerId(value: unknown): value is string {
  return printable(value, 128);
}

function placeSettingsOf(value: unknown): PlaceSettings | undefined {
  if (!isRecord(value) || !onlyKeys(value, PLACE_SETTINGS)) return undefined;
  const { labels, ...ids } = value;
  if (Object.values(ids).some((each) => !trackerId(each))) return undefined;
  if (labels !== undefined) {
    if (!Array.isArray(labels) || labels.length > MAX_LABELS || !labels.every(trackerId)) return undefined;
    if (new Set(labels).size !== labels.length) return undefined;
  }

  return value as PlaceSettings;
}

/**
 * The patch of a request for a connector of `kind`, or why it is refused.
 *
 * - A field that is not one of `SettingsPatch` is refused, `refused` with it: only the worker writes it.
 * - A setting the kind does not take, or that this worker does not apply, is `setting-not-taken`.
 * - `showComments` and `stages` are the settings of a Linear before FRU-743, read as before.
 */
export function readSettingsPatch(
  value: unknown,
  kind: ConnectorKind,
  takes: readonly DestinationSetting[] = CAPABILITIES[kind],
): { patch: SettingsPatch } | PatchRefusal {
  if (!isRecord(value)) return INVALID;
  const known = ['place', 'showComments', 'stages', 'template', 'details', 'capture', 'places'];
  if (!onlyKeys(value, known)) return INVALID;
  const notTaken = (setting: DestinationSetting) => ({ error: 'setting-not-taken', setting }) as const;
  const patch: { -readonly [K in keyof SettingsPatch]: SettingsPatch[K] } = {};

  if (value.place !== undefined) {
    if (!placeKeyOk(value.place)) return INVALID;
    patch.place = value.place;
  }
  if (value.showComments !== undefined) {
    if (typeof value.showComments !== 'boolean') return INVALID;
    if (!takes.includes('replies')) return notTaken('replies');
    patch.showComments = value.showComments;
  }
  if (value.stages !== undefined) {
    // The exceptions of FRU-102 live beside the replies of a Linear, and are read as they were.
    if (!takes.includes('replies')) return notTaken('replies');
    const stages = value.stages;
    if (!isRecord(stages) || Object.keys(stages).length > 200) return INVALID;
    for (const [state, stage] of Object.entries(stages)) {
      if (!STATE_ID.test(state) || !isOneOf(stage, NOTE_STAGES)) return INVALID;
    }
    patch.stages = stages as Record<string, NoteStage>;
  }
  for (const [field, read] of [
    ['template', templateOf],
    ['details', detailsOf],
    ['capture', captureOf],
  ] as const) {
    if (value[field] === undefined) continue;
    if (value[field] !== null && read(value[field]) === undefined) return INVALID;
    if (!takes.includes(field)) return notTaken(field);
    Object.assign(patch, { [field]: value[field] === null ? null : read(value[field]) });
  }
  // FRU-744: a template is checked as it is kept. A variable it does not know is said by its name.
  if (patch.template !== undefined && patch.template !== null) {
    for (const field of ['title', 'description'] as const) {
      const text = patch.template[field];
      if (text === undefined) continue;
      const problem = checkTemplate(text, field === 'title' ? MAX_TEMPLATE_TITLE : MAX_TEMPLATE_DESCRIPTION);
      if (problem?.problem === 'unknown-variable')
        return { error: 'unknown-variable', field, variable: problem.variable };
      if (problem !== undefined) return INVALID;
    }
  }
  if (value.places !== undefined) {
    const places = value.places;
    if (!isRecord(places) || Object.keys(places).length > MAX_PLACES) return INVALID;
    const kept: Record<string, PlaceSettings | null> = {};
    for (const [key, settings] of Object.entries(places)) {
      if (!placeKeyOk(key)) return INVALID;
      if (settings === null) {
        kept[key] = null;
        continue;
      }
      const read = placeSettingsOf(settings);
      if (read === undefined) return INVALID;
      const missing = PLACE_SETTINGS.find((setting) => read[setting] !== undefined && !takes.includes(setting));
      if (missing !== undefined) return notTaken(missing);
      kept[key] = read;
    }
    patch.places = kept;
  }

  return { patch };
}

/**
 * The stored JSON after `patch`, or `too-many-places`. Every field that the patch does not name stays
 * as it is, also one this worker does not know. A field set to `null` goes.
 */
export function applySettingsPatch(
  stored: Readonly<Record<string, unknown>>,
  patch: SettingsPatch,
): Record<string, unknown> | 'too-many-places' {
  const next: Record<string, unknown> = { ...stored };
  for (const field of ['showComments', 'stages', 'template', 'details', 'capture'] as const) {
    if (!(field in patch)) continue;
    if (patch[field] === null) delete next[field];
    else next[field] = patch[field];
  }
  if (patch.places !== undefined) {
    const places: Record<string, unknown> = isRecord(stored.places) ? { ...stored.places } : {};
    for (const [key, settings] of Object.entries(patch.places)) {
      if (settings === null || Object.keys(settings).length === 0) delete places[key];
      else places[key] = settings;
    }
    if (Object.keys(places).length > MAX_PLACES) return 'too-many-places';
    if (Object.keys(places).length === 0) delete next.places;
    else next.places = places;
  }
  // A save from the panel of a place: the team saw the refusal, and it goes until the next one.
  if (patch.place !== undefined && isRecord(stored.refused) && patch.place in stored.refused) {
    const refused = { ...stored.refused };
    delete refused[patch.place];
    if (Object.keys(refused).length === 0) delete next.refused;
    else next.refused = refused;
  }

  return next;
}

/**
 * The stored JSON after the tracker refused `setting` for the place `place`. A refusal of the same
 * setting keeps its `since` and counts one more issue. It never grows past `MAX_PLACES` places.
 */
export function noteRefusal(
  stored: Readonly<Record<string, unknown>>,
  place: string,
  setting: PlaceSetting,
  cause: string,
  now: number,
): Record<string, unknown> {
  const refused: Record<string, unknown> = isRecord(stored.refused) ? { ...stored.refused } : {};
  const before = refusalOf(refused[place]);
  if (before === undefined && Object.keys(refused).length >= MAX_PLACES) return { ...stored };
  const same = before !== undefined && before.setting === setting;
  refused[place] = {
    setting,
    cause: cause.slice(0, MAX_REFUSAL_CAUSE),
    since: same ? before.since : new Date(now).toISOString(),
    count: same ? before.count + 1 : 1,
  } satisfies SettingRefusal;

  return { ...stored, refused };
}

function refusalOf(value: unknown): SettingRefusal | undefined {
  if (!isRecord(value)) return undefined;
  const { setting, cause, since, count } = value;
  if (!isOneOf(setting, PLACE_SETTINGS) || typeof cause !== 'string' || typeof since !== 'string') return undefined;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return undefined;
  if (Number.isNaN(Date.parse(since))) return undefined;

  return { setting, cause: cause.slice(0, MAX_REFUSAL_CAUSE), since, count };
}

/**
 * The settings of a destination that a row holds, field by field: a field that is not what this
 * worker writes reads as absent, and does not take the others with it.
 */
export function destinationSettingsOf(stored: Readonly<Record<string, unknown>>): DestinationSettings {
  const template = templateOf(stored.template);
  const details = detailsOf(stored.details);
  const capture = captureOf(stored.capture);
  const places = Object.entries(isRecord(stored.places) ? stored.places : {}).flatMap(([key, value]) => {
    const read = placeKeyOk(key) ? placeSettingsOf(value) : undefined;

    return read === undefined ? [] : [[key, read] as const];
  });
  const refused = Object.entries(isRecord(stored.refused) ? stored.refused : {}).flatMap(([key, value]) => {
    const read = placeKeyOk(key) ? refusalOf(value) : undefined;

    return read === undefined ? [] : [[key, read] as const];
  });

  return {
    ...(template === undefined ? {} : { template }),
    ...(details === undefined ? {} : { details }),
    ...(capture === undefined ? {} : { capture }),
    ...(places.length === 0 ? {} : { places: Object.fromEntries(places.slice(0, MAX_PLACES)) }),
    ...(refused.length === 0 ? {} : { refused: Object.fromEntries(refused.slice(0, MAX_PLACES)) }),
  };
}
