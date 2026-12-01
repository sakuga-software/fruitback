import { useEffect, useState } from 'react';
import {
  DETAIL_LINES,
  type DetailLine,
  MAX_TEMPLATE_DESCRIPTION,
  MAX_TEMPLATE_TITLE,
  TEMPLATE_VARIABLES,
  buildIssueTitle,
  checkTemplate,
  createNote,
  detailShown,
  issueProse,
} from '@fruitback/shared';
import {
  type Connector,
  type ConnectorSettings,
  type Destination,
  type SettingRefusal,
  UNREACHABLE,
  call,
  placeKey,
} from '../api';
import { moment } from '../ago';
import { msg, t } from '../i18n';
import { writeProblemOf } from '../problems';
import { Button, Callout, Checks, Choice, Drawer, Field, Problem, Radios, TextBox, Toggle } from '../ui';
import { STAGE_NAMES, type Stage } from '../stages';
import { useLocale } from '../use-locale';
import { KINDS, sourceLine } from './connector-parts';

/** What each setting the tracker can refuse is called in the sentence of the refusal. */
const REFUSED_SETTING: Record<SettingRefusal['setting'], string> = {
  state: msg('the status of arrival'),
  assignee: msg('the assignee'),
  labels: msg('the labels'),
  priority: msg('the priority'),
  milestone: msg('the milestone'),
};

/** What the panel says of a setting of the place the worker refused on save, by its error. */
const PLACE_REFUSED: Readonly<Record<string, string>> = {
  'unknown-state': msg('This status is no longer in the team. Choose another, then save.'),
  // FRU-747.
  'unknown-assignee': msg('This person can no longer be assigned here. Choose another, then save.'),
};

/** The words of each box of the details, and what its line says (frame B of the board). */
const DETAILS: Record<DetailLine, { label: string; detail: string }> = {
  element: { label: msg('Element'), detail: msg('The selector and the tag') },
  component: { label: msg('Component'), detail: msg('The component and its file, when the build gives them') },
  viewport: { label: msg('Viewport'), detail: msg('The size of the window') },
  browser: { label: msg('Browser'), detail: msg('Only when the site sends it (includeEnv)') },
  reporter: { label: msg('Reported by'), detail: msg('Who wrote the note') },
};

/**
 * A state a note can arrive in, as `GET …/connectors/<id>/states` answers it: a state of a team of
 * Linear (FRU-745), a status of a Jira project or of a ClickUp list, a section of an Asana project
 * (FRU-746). `teamId` is the team, or the place of a plugin.
 */
type TeamState = { id: string; name: string; teamId: string; stage: Stage };

/** The words of the status of arrival at each tool that takes one: Asana ranks a task in a section. */
type ArrivalWords = { label: string; removed: string; unknown: string; failed: string; hint?: string };
const STATUSES_FAILED = msg('The statuses of {tool} did not load. The status of arrival stays as it is.');
const ARRIVAL: Partial<Record<Connector['kind'], ArrivalWords>> = {
  linear: {
    label: msg('Status of arrival'),
    removed: msg('A status removed from the team'),
    unknown: msg('This status is no longer in the team. Choose another, then save.'),
    failed: STATUSES_FAILED,
  },
  jira: {
    label: msg('Status of arrival'),
    removed: msg('A status removed from the project'),
    unknown: msg('This status is no longer in the project. Choose another, then save.'),
    failed: STATUSES_FAILED,
    hint: msg(
      'Jira opens an issue in the first status of its workflow, then moves it to this one. A status that no transition leads to leaves it where it opens.',
    ),
  },
  clickup: {
    label: msg('Status of arrival'),
    removed: msg('A status removed from the list'),
    unknown: msg('This status is no longer in the list. Choose another, then save.'),
    failed: STATUSES_FAILED,
  },
  asana: {
    label: msg('Section of arrival'),
    removed: msg('A section removed from the project'),
    unknown: msg('This section is no longer in the project. Choose another, then save.'),
    failed: msg('The sections of {tool} did not load. The section of arrival stays as it is.'),
  },
};

/** The tools where an issue opens with no status to choose: the panel says it in one line (frame C). */
const NO_ARRIVAL: readonly Connector['kind'][] = ['github', 'gitlab'];

/** A label, a priority or a milestone of a place, as `GET …/connectors/<id>/options` answers it (FRU-749). */
type TrackerOption = { id: string; name: string };
type PlaceOptions = { labels?: TrackerOption[]; priorities?: TrackerOption[]; milestones?: TrackerOption[] };

/** The most labels a place keeps, as the worker counts them (`MAX_LABELS`). */
const MAX_LABELS = 10;

/** ClickUp and Asana call their labels tags. */
const TAGS: readonly Connector['kind'][] = ['clickup', 'asana'];

/** The words of a refusal of a label, a priority or a milestone on save (FRU-749). */
const UNKNOWN_OPTION: Record<string, string> = {
  'unknown-label': msg('A label is no longer in the tool. Choose the labels again, then save.'),
  'unknown-priority': msg('This priority is no longer in the tool. Choose another, then save.'),
  'unknown-milestone': msg('This milestone is no longer open. Choose another, then save.'),
};

/** What the setting a tool refused is called, in the words of that tool. */
function refusedWords(setting: SettingRefusal['setting'], kind: Connector['kind']): string {
  // Asana ranks a task in a section: what it refused is the section of arrival (FRU-746).
  if (setting === 'state' && kind === 'asana') return msg('the section of arrival');
  // FRU-749: ClickUp and Asana call their labels tags.
  if (setting === 'labels' && TAGS.includes(kind)) return msg('the tags');

  return REFUSED_SETTING[setting];
}

/** A person of a place, as `GET …/connectors/<id>/people` answers it (FRU-747). */
type Person = { id: string; name: string; detail?: string };

/** The note of example of the preview: test data, as the board draws it. */
const EXAMPLE = createNote({
  id: 'sd_example',
  createdAt: '2026-11-28T09:00:00.000Z',
  text: 'The price wraps under the button on a narrow window.',
  page: { url: 'https://shop.acme.dev/cart', path: '/cart', title: 'Cart' },
  viewport: { width: 390, height: 844, dpr: 3 },
  anchor: { selector: '[data-testid="cart-total"]', tag: 'div', bounds: { xPct: 10, yPct: 40, wPct: 80, hPct: 6 } },
  source: { component: 'CartTotal', file: 'src/cart/total.tsx', line: 18 },
  reporter: { name: 'Ana', verified: true },
  client: { id: 'shop' },
  env: { userAgent: 'Mozilla/5.0 (iPhone)', platform: 'iPhone', locale: 'en-US' },
});

/** The length of a title at each tool, as the worker cuts it. */
function titleLength(kind: Connector['kind']): number {
  if (kind === 'jira' || kind === 'clickup' || kind === 'asana') return 250;

  return kind === 'slack' ? 150 : 80;
}

/** The words of the preview with the marks of Markdown taken away: what a person reads in the tracker. */
function readable(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$2');
}

/** The boxes ticked when nothing was set: every line of today, and no « Browser ». */
function boxesOf(details: ConnectorSettings['details']): DetailLine[] {
  return DETAIL_LINES.filter((line) => detailShown(details, line));
}

/**
 * The capture kept, `undefined` for the element joined: the composer of before, whatever the worker
 * stored for it (FRU-750, raised in review). A save that changes nothing then sends nothing.
 */
function keptCapture(capture: ConnectorSettings['capture']): ConnectorSettings['capture'] {
  return capture?.join === true && capture.area === 'element' ? undefined : capture;
}

/** Whether two settings are the same, absent and `null` alike: the panel sends a change only. */
function same(one: unknown, other: unknown): boolean {
  return JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
}

/**
 * Why a field of the template is refused: the sentence in English, translated where it is shown, so
 * that it follows a change of language.
 */
type FieldProblem = { field: 'title' | 'description'; sentence: string; variable?: string };

/** The refusal of a variable a template does not know. */
function unknownVariable(field: FieldProblem['field'], variable: string): FieldProblem {
  return { field, sentence: msg('« {variable} » is not a variable.'), variable: `{{${variable}}}` };
}

/** The words of a refusal of a field, in the language of the screen. */
function said(problem: FieldProblem): string {
  return t(problem.sentence, problem.variable === undefined ? {} : { variable: problem.variable });
}

/**
 * The panel « Settings » of a place where the notes of a site go (FRU-743): what an issue looks like
 * when it arrives there. The board is `design/destination-settings/` (frames A, B and F).
 *
 * - The settings of a place are shared by every site that sends there: the panel says it first.
 * - It shows only what the connector lists in `capabilities`: what the tool takes and the worker
 *   applies. A setting joins the list in the change that applies it.
 * - « Save » sends only the settings it shows, with the place: the worker keeps every other field,
 *   and ends the refusal of this place. A save that fails keeps what the person chose on the screen.
 */
export function DestinationSettings({
  base,
  connector,
  place,
  onClose,
  onSaved,
}: {
  base: string;
  connector: Connector & { settings: ConnectorSettings };
  place: Destination;
  onClose: () => void;
  /** The settings the worker kept, for the connector of the place. */
  onSaved: (settings: ConnectorSettings) => void;
}) {
  useLocale();
  const takes = connector.capabilities ?? [];
  const key = placeKey(place) ?? '';
  const tool = t(KINDS[connector.kind].name);
  const name = place.label ?? place.teamId ?? tool;
  const refusal = connector.settings.refused?.[key];
  const [showComments, setShowComments] = useState(connector.settings.showComments);
  // FRU-744: the template and the boxes, as the worker keeps them.
  const [title, setTitle] = useState(connector.settings.template?.title ?? '');
  const [description, setDescription] = useState(connector.settings.template?.description ?? '');
  const [boxes, setBoxes] = useState<DetailLine[]>(boxesOf(connector.settings.details));
  // FRU-750: the capture the composer of the extension joins by default. Absent: the element, as before.
  const [join, setJoin] = useState(connector.settings.capture?.join ?? true);
  const [area, setArea] = useState<'element' | 'window'>(connector.settings.capture?.area ?? 'element');
  const [fieldProblem, setFieldProblem] = useState<FieldProblem | undefined>();
  // FRU-745: the status of arrival, and the states of the team, read from Linear when the panel opens.
  const own = connector.settings.places?.[key] ?? {};
  const [state, setState] = useState(own.state ?? '');
  const [states, setStates] = useState<TeamState[] | 'loading' | 'failed'>('loading');
  /** How many times the states were asked: « Try again » asks once more (FRU-745, a finding of the review). */
  const [reads, setReads] = useState(0);
  const takesState = takes.includes('state');
  const arrival = ARRIVAL[connector.kind] ?? (ARRIVAL.linear as ArrivalWords);
  // FRU-747: the assignee, and the people of the place, read from the tracker when the panel opens.
  const takesAssignee = takes.includes('assignee');
  const [assignee, setAssignee] = useState(own.assignee ?? '');
  const [people, setPeople] = useState<Person[] | 'loading' | 'failed'>('loading');
  const [peopleReads, setPeopleReads] = useState(0);
  useEffect(() => {
    if (!takesAssignee || key === '') return;
    let current = true;
    setPeople('loading');
    void call<{ people: Person[] }>(
      'GET',
      `${base}/connectors/${connector.id}/people?place=${encodeURIComponent(key)}`,
    ).then((answer) => {
      if (current) setPeople(answer.ok ? answer.data.people : 'failed');
    });

    return () => {
      current = false;
    };
  }, [takesAssignee, base, connector.id, key, peopleReads]);
  useEffect(() => {
    if (!takesState) return;
    let current = true;
    setStates('loading');
    // A plugin reads the states of this place only (FRU-746); Linear reads the teams the sites send to.
    void call<{ states: TeamState[] }>(
      'GET',
      `${base}/connectors/${connector.id}/states?place=${encodeURIComponent(key)}`,
    ).then((answer) => {
      if (!current) return;
      setStates(answer.ok ? answer.data.states.filter((each) => each.teamId === place.teamId) : 'failed');
    });

    return () => {
      current = false;
    };
  }, [takesState, base, connector.id, key, place.teamId, reads]);
  const details = Object.fromEntries(DETAIL_LINES.map((line) => [line, boxes.includes(line)])) as Record<
    DetailLine,
    boolean
  >;
  const preview = {
    title: buildIssueTitle(EXAMPLE, {
      ...(title.trim() === '' ? {} : { template: { title } }),
      details,
      maxLength: titleLength(connector.kind),
    }),
    body: issueProse(EXAMPLE, { ...(description.trim() === '' ? {} : { template: { description } }), details })
      .filter((section) => section !== '')
      .map(readable),
  };
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  // A list that did not load keeps the value of before: nothing of it is sent.
  // FRU-749: the labels, the priority and the milestone of the place, and what the tool offers for them.
  const takesLabels = takes.includes('labels');
  const takesPriority = takes.includes('priority');
  const takesMilestone = takes.includes('milestone');
  const takesOptions = takesLabels || takesPriority || takesMilestone;
  const [labels, setLabels] = useState<string[]>([...(own.labels ?? [])]);
  const [priority, setPriority] = useState(own.priority ?? '');
  const [milestone, setMilestone] = useState(own.milestone ?? '');
  const [options, setOptions] = useState<PlaceOptions | 'loading' | 'failed'>('loading');
  const [optionReads, setOptionReads] = useState(0);
  useEffect(() => {
    if (!takesOptions) return;
    let current = true;
    setOptions('loading');
    void call<PlaceOptions>('GET', `${base}/connectors/${connector.id}/options?place=${encodeURIComponent(key)}`).then(
      (answer) => {
        if (current) setOptions(answer.ok ? answer.data : 'failed');
      },
    );

    return () => {
      current = false;
    };
  }, [takesOptions, base, connector.id, key, optionReads]);
  const loaded = typeof options === 'object';
  const tags = TAGS.includes(connector.kind);
  const stateChanged = takesState && Array.isArray(states) && state !== (own.state ?? '');
  const assigneeChanged = takesAssignee && Array.isArray(people) && assignee !== (own.assignee ?? '');
  // FRU-749: a list that did not load keeps the value of before: nothing of it is sent.
  const labelsChanged = takesLabels && loaded && !same(labels, own.labels ?? []);
  const priorityChanged = takesPriority && loaded && priority !== (own.priority ?? '');
  const milestoneChanged = takesMilestone && loaded && milestone !== (own.milestone ?? '');

  /**
   * The settings of this place to keep, or `null`: none, the default of the tool. The worker keeps a
   * place whole, so the settings this panel did not change go back as they are.
   */
  function placeToKeep(): Record<string, unknown> | null {
    const next: Record<string, unknown> = { ...own };
    for (const [field, value, changed] of [
      ['state', state, stateChanged],
      ['assignee', assignee, assigneeChanged],
      ['labels', labels, labelsChanged],
      ['priority', priority, priorityChanged],
      ['milestone', milestone, milestoneChanged],
    ] as const) {
      if (!changed) continue;
      if (value === '' || (Array.isArray(value) && value.length === 0)) delete next[field];
      else next[field] = value;
    }

    return Object.keys(next).length === 0 ? null : next;
  }

  /** The template to keep, or `null`: both fields empty, the issue of today. */
  function templateToKeep(): { title?: string; description?: string } | null {
    const kept = {
      ...(title.trim() === '' ? {} : { title }),
      ...(description.trim() === '' ? {} : { description }),
    };

    return Object.keys(kept).length === 0 ? null : kept;
  }

  /** The capture to keep, or `null`: the element joined, the composer of before, which needs no setting. */
  function captureToKeep(): { join: boolean; area: 'element' | 'window' } | null {
    return join && area === 'element' ? null : { join, area };
  }

  /** The boxes to keep, or `null`: the ones of today, which need no setting. */
  function detailsToKeep(): Record<DetailLine, boolean> | null {
    return DETAIL_LINES.every((line) => details[line] === detailShown(undefined, line)) ? null : details;
  }

  async function save() {
    setProblem(undefined);
    setFieldProblem(undefined);
    // A variable the list does not have is said here, before a request: the worker says the same.
    for (const [field, text, max] of [
      ['title', title, MAX_TEMPLATE_TITLE],
      ['description', description, MAX_TEMPLATE_DESCRIPTION],
    ] as const) {
      const checked = takes.includes('template') ? checkTemplate(text, max) : undefined;
      if (checked?.problem === 'unknown-variable') return setFieldProblem(unknownVariable(field, checked.variable));
      if (checked?.problem === 'fence') {
        return setFieldProblem({
          field,
          sentence: msg('A line cannot open a block of code: the block of the note comes after.'),
        });
      }
    }
    setSaving(true);
    // Only what the person changed, with the place: a setting of the connector is shared, and a value
    // read when the panel opened must not take back a change made elsewhere since (review of 1019).
    const template = templateToKeep();
    const kept = detailsToKeep();
    const body = {
      place: key,
      ...(takes.includes('replies') && showComments !== connector.settings.showComments ? { showComments } : {}),
      ...(takes.includes('template') && !same(template, connector.settings.template) ? { template } : {}),
      ...(takes.includes('details') && !same(kept, connector.settings.details) ? { details: kept } : {}),
      ...(takes.includes('capture') && !same(captureToKeep(), keptCapture(connector.settings.capture))
        ? { capture: captureToKeep() }
        : {}),
      ...(stateChanged || assigneeChanged || labelsChanged || priorityChanged || milestoneChanged
        ? { places: { [key]: placeToKeep() } }
        : {}),
    };
    // `call` answers a failure and does not reject: `UNREACHABLE` all the same if it ever does.
    const saved = await call<{ settings: ConnectorSettings }>(
      'POST',
      `${base}/connectors/${connector.id}/settings`,
      body,
    ).catch(() => UNREACHABLE);
    setSaving(false);
    if (saved.ok) {
      onSaved(saved.data.settings);
      onClose();

      return;
    }
    if (
      saved.error === 'unknown-variable' &&
      (saved.field === 'title' || saved.field === 'description') &&
      saved.variable !== undefined
    ) {
      setFieldProblem(unknownVariable(saved.field, saved.variable));

      return;
    }
    setProblem(
      writeProblemOf(
        saved,
        saved.error === 'unknown-state'
          ? arrival.unknown
          : (PLACE_REFUSED[saved.error ?? ''] ??
              UNKNOWN_OPTION[saved.error ?? ''] ??
              msg('These settings did not change. Try again.')),
      ),
    );
  }

  /** The status of arrival (FRU-745): a list of the states of the team, or why it did not load. */
  function stateField() {
    if (!takesState) return null;
    if (states === 'failed') {
      return (
        <div className="flex flex-col items-start gap-[8px]" data-states-failed>
          <Problem>{t(arrival.failed, { tool })}</Problem>
          <Button tone="outline" onClick={() => setReads((count) => count + 1)}>
            {t('Try again')}
          </Button>
        </div>
      );
    }

    return (
      <>
        <Choice
          label={t(arrival.label)}
          value={state}
          onChange={setState}
          disabled={states === 'loading'}
          options={[
            { value: '', label: t('The default of {tool}', { tool }) },
            ...(Array.isArray(states) ? states : []).map((each) => ({
              value: each.id,
              label: `${each.name} → ${t(STAGE_NAMES[each.stage])}`,
            })),
            // The state kept and removed from the team since: said, to be changed.
            ...(Array.isArray(states) && state !== '' && !states.some((each) => each.id === state)
              ? [{ value: state, label: t(arrival.removed) }]
              : []),
          ]}
          hint={t(
            'A status of another stage moves the note at once: a note that arrives in « Todo » is « To do », and leaves the new notes.',
          )}
        />
        {arrival.hint === undefined ? null : <p className="text-hint text-muted">{t(arrival.hint)}</p>}
      </>
    );
  }

  /** The assignee (FRU-747): a list of the people of the place, or why it did not load. */
  function assigneeField() {
    if (!takesAssignee) return null;
    if (people === 'failed') {
      return (
        <div className="flex flex-col items-start gap-[8px]" data-people-failed>
          <Problem>{t('The people of {tool} did not load. The assignee stays as it is.', { tool })}</Problem>
          <Button tone="outline" onClick={() => setPeopleReads((count) => count + 1)}>
            {t('Try again')}
          </Button>
        </div>
      );
    }

    return (
      <div data-settings-assignee>
        <Choice
          label={t('Assignee')}
          value={assignee}
          onChange={setAssignee}
          disabled={people === 'loading'}
          options={[
            { value: '', label: t('Nobody') },
            ...(Array.isArray(people) ? people : []).map((person) => ({
              value: person.id,
              label: person.detail === undefined ? person.name : `${person.name} · ${person.detail}`,
            })),
            // The person kept, and gone from the place since: said, to be changed.
            ...(Array.isArray(people) && assignee !== '' && !people.some((person) => person.id === assignee)
              ? [{ value: assignee, label: t('A person no longer in {tool}', { tool }) }]
              : []),
          ]}
        />
      </div>
    );
  }

  return (
    <Drawer open onClose={onClose} title={name} closeLabel={t('Close')}>
      <div className="flex flex-col gap-[20px]" data-destination-settings={key}>
        <p className="text-small text-muted">{`${tool} · ${sourceLine(connector)}`}</p>
        {refusal === undefined ? null : (
          <div data-setting-refused={refusal.setting}>
            <Problem>
              <strong className="block">
                {t('{tool} refused {setting}', {
                  tool,
                  setting: t(refusedWords(refusal.setting, connector.kind)),
                })}
              </strong>
              {refusal.cause}
              {/* The words of the tracker end with no stop, as Linear writes them: the sentence after needs one. */}
              {/[.!?…]$/.test(refusal.cause.trim()) ? ' ' : '. '}
              {refusal.count === 1
                ? t('Since {when}, one issue arrived without it. Change it, then save.', {
                    when: moment(refusal.since),
                  })
                : t('Since {when}, {count} issues arrived without it. Change it, then save.', {
                    when: moment(refusal.since),
                    count: refusal.count,
                  })}
            </Problem>
          </div>
        )}
        <Callout>
          <p className="text-small">
            {t(
              'Shared by every site that sends to {place}. A site that wants other settings sends to another team or project.',
              { place: name },
            )}
          </p>
        </Callout>
        {takesState || takesAssignee || NO_ARRIVAL.includes(connector.kind) ? (
          <section className="flex flex-col gap-[8px]" data-settings-state>
            <h3 className="text-small leading-auto font-semibold">{t('When an issue arrives')}</h3>
            {stateField()}
            {NO_ARRIVAL.includes(connector.kind) ? (
              <p className="text-hint text-muted" data-settings-no-state>
                {t('{tool} has no status to arrive in: an issue opens. The stage follows its state.', { tool })}
              </p>
            ) : null}
            {assigneeField()}
          </section>
        ) : null}
        {takesOptions ? (
          <section className="flex flex-col gap-[12px]" data-settings-options>
            {options === 'failed' ? (
              <div className="flex flex-col items-start gap-[8px]" data-options-failed>
                <Problem>
                  {t('The labels and the lists of {tool} did not load. These settings stay as they are.', { tool })}
                </Problem>
                <Button tone="outline" onClick={() => setOptionReads((count) => count + 1)}>
                  {t('Try again')}
                </Button>
              </div>
            ) : (
              <>
                {takesLabels ? (
                  <div className="flex flex-col gap-[6px]" data-settings-labels>
                    {loaded && (options.labels ?? []).length === 0 && labels.length === 0 ? (
                      <p className="text-hint text-muted">
                        {tags
                          ? t('{tool} has no tag to offer.', { tool })
                          : t('{tool} has no label to offer.', { tool })}
                      </p>
                    ) : (
                      <div className="max-h-[220px] overflow-y-auto">
                        <Checks
                          label={tags ? t('Tags') : t('Labels')}
                          value={labels}
                          onChange={(value) => setLabels(value.slice(0, MAX_LABELS))}
                          options={[
                            ...(loaded ? (options.labels ?? []) : []).map((each) => ({
                              value: each.id,
                              label: each.name,
                              disabled: labels.length >= MAX_LABELS && !labels.includes(each.id),
                            })),
                            // A label kept and gone from the tool since: said, to be unticked.
                            ...labels
                              .filter((id) => loaded && !(options.labels ?? []).some((each) => each.id === id))
                              .map((id) => ({
                                value: id,
                                label: tags ? t('A tag removed from the tool') : t('A label removed from the tool'),
                              })),
                          ]}
                          hint={
                            tags
                              ? t('Fruitback’s own tags stay beside them. {count} at most.', { count: MAX_LABELS })
                              : t('Fruitback’s own labels stay beside them. {count} at most.', { count: MAX_LABELS })
                          }
                        />
                      </div>
                    )}
                  </div>
                ) : null}
                {takesPriority ? (
                  <Choice
                    label={t('Priority')}
                    value={priority}
                    onChange={setPriority}
                    disabled={!loaded}
                    options={[
                      { value: '', label: t('No priority') },
                      ...(loaded ? (options.priorities ?? []) : []).map((each) => ({
                        value: each.id,
                        label: each.name,
                      })),
                      ...(loaded && priority !== '' && !(options.priorities ?? []).some((each) => each.id === priority)
                        ? [{ value: priority, label: t('A priority removed from the tool') }]
                        : []),
                    ]}
                  />
                ) : null}
                {takesMilestone && (!loaded || (options.milestones ?? []).length > 0 || milestone !== '') ? (
                  <Choice
                    label={t('Milestone')}
                    value={milestone}
                    onChange={setMilestone}
                    disabled={!loaded}
                    options={[
                      { value: '', label: t('No milestone') },
                      ...(loaded ? (options.milestones ?? []) : []).map((each) => ({
                        value: each.id,
                        label: each.name,
                      })),
                      ...(loaded &&
                      milestone !== '' &&
                      !(options.milestones ?? []).some((each) => each.id === milestone)
                        ? [{ value: milestone, label: t('A milestone no longer open') }]
                        : []),
                    ]}
                  />
                ) : null}
              </>
            )}
          </section>
        ) : null}
        {takes.includes('replies') ? (
          <section className="flex flex-col gap-[8px]">
            <h3 className="text-small leading-auto font-semibold">{t('Replies')}</h3>
            <Toggle
              label={t('Show Linear comments as replies')}
              hint={t('For every place of this connector.')}
              value={showComments}
              onChange={setShowComments}
            />
          </section>
        ) : null}
        {takes.includes('capture') ? (
          <section className="flex flex-col gap-[12px]" data-settings-capture>
            <h3 className="text-small leading-auto font-semibold">{t('Capture')}</h3>
            <Toggle
              label={t('Join a capture by default')}
              hint={t('The person can still remove it, or add a file.')}
              value={join}
              onChange={setJoin}
            />
            <Radios
              label={t('What it shows')}
              value={area}
              onChange={setArea}
              disabled={!join}
              options={[
                { value: 'element', label: t('The element') },
                { value: 'window', label: t('The visible window') },
              ]}
              hint={t('In the composer of the extension. The widget of a site joins one only when the site takes it.')}
            />
          </section>
        ) : null}
        {/* FRU-750: GitHub takes no file, so no capture: one line says why, in place of a control. */}
        {connector.kind === 'github' ? (
          <section className="flex flex-col gap-[8px]" data-settings-capture-none>
            <h3 className="text-small leading-auto font-semibold">{t('Capture')}</h3>
            <p className="text-hint text-muted">{t('GitHub takes no file: no capture is sent there.')}</p>
          </section>
        ) : null}
        {takes.includes('template') ? (
          <section className="flex flex-col gap-[12px]" data-settings-template>
            <h3 className="text-small leading-auto font-semibold">{t('Title and description')}</h3>
            <Field
              label={t('Title')}
              code
              value={title}
              maxLength={MAX_TEMPLATE_TITLE}
              placeholder="[{{site}}] {{note.first_line}}"
              onChange={(event) => setTitle(event.target.value)}
              {...(fieldProblem?.field === 'title' ? { error: said(fieldProblem) } : {})}
            />
            <TextBox
              label={t('Description')}
              value={description}
              maxLength={MAX_TEMPLATE_DESCRIPTION}
              rows={5}
              onChange={setDescription}
            />
            {fieldProblem?.field === 'description' ? (
              <p className="text-hint text-accent-strong" role="alert" data-template-problem>
                {said(fieldProblem)}
              </p>
            ) : null}
            <p className="text-hint text-muted">
              {t(
                'Variables: {variables}. An empty variable writes nothing, and a line left empty goes. Empty fields: the issue of today.',
                { variables: TEMPLATE_VARIABLES.map((name) => `{{${name}}}`).join(', ') },
              )}
            </p>
            <div
              className="flex flex-col gap-[8px] rounded-card border border-dashed border-line px-[14px] py-[12px] text-small"
              data-preview
            >
              <p className="text-hint text-muted">{t('Preview, with a note of example')}</p>
              <p className="font-semibold [overflow-wrap:anywhere]" data-preview-title>
                {preview.title}
              </p>
              {preview.body.map((section) => (
                <p key={section} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {section}
                </p>
              ))}
              <p className="text-hint text-muted">
                {t('Then the block of the note, always: Fruitback reads the note back from it.')}
              </p>
            </div>
          </section>
        ) : null}
        {takes.includes('details') ? (
          <section className="flex flex-col gap-[8px]" data-settings-details>
            <h3 className="text-small leading-auto font-semibold">{t('Details')}</h3>
            <Checks
              label={t('Technical details in the description')}
              value={boxes}
              onChange={(value) =>
                setBoxes(value.filter((each): each is DetailLine => (DETAIL_LINES as readonly string[]).includes(each)))
              }
              options={DETAIL_LINES.map((line) => ({
                value: line,
                label: t(DETAILS[line].label),
                detail: t(DETAILS[line].detail),
              }))}
            />
            <p className="text-hint text-muted">
              {description.trim() === ''
                ? t(
                    'An unticked box removes its line from the text your team reads. The block of the note keeps every field.',
                  )
                : t('With a template, an unticked box empties its variable. The block of the note keeps every field.')}
            </p>
          </section>
        ) : null}
        <p className="text-hint text-muted">
          {t('A change applies to the notes that come after it. The issues already sent do not change.')}
        </p>
        {problem === undefined ? null : <Problem>{t(problem)}</Problem>}
        <div className="flex flex-wrap justify-end gap-[8px]">
          <Button tone="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
