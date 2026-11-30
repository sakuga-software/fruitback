import { useEffect, useState } from 'react';
import { type Member, ORGANIZATION, type TaskDefaults, type TaskDefaultsRead, UNREACHABLE, call } from '../api';
import { type AssignablePerson, assignablePeople } from '../assignable-people';
import { msg, t } from '../i18n';
import { writeProblemOf } from '../problems';
import { OWN, type StatusRow } from '../site-statuses';
import { STAGE_NAMES } from '../stages';
import { Button, Checks, Choice, Drawer, Problem } from '../ui';
import { useLocale } from '../use-locale';
import type { TaskLabel } from './task-menu';

const NONE = '';

/** What each default that can go is called in the sentence that says it is gone. */
const GONE: Record<TaskDefaultsRead['gone'][number], string> = {
  status: msg('The status was removed from the site, or hidden: new notes arrive in New.'),
  assignee: msg('The person left the workspace: new tasks arrive with nobody.'),
  labels: msg('A label was removed: new tasks arrive without it.'),
};

/** The words of a refusal of a save, by the error of the worker. */
const SAVE_PROBLEMS: Readonly<Record<string, string>> = {
  'status-changed': msg('This status was removed from the site. Choose another, then save.'),
  'status-hidden': msg('This status is hidden on the site. Choose another, then save.'),
  'not-member': msg('This person is no longer a member of the workspace. Choose another, then save.'),
  'unknown-label': msg('A label was removed since the list was read. Close the panel, then open it again.'),
  'tasks-off': msg('This server keeps no task: a note of this site has nowhere to go.'),
};

/** What the panel reads when it opens: the statuses of the site, the members and the labels. */
type Choices = { statuses: StatusRow[]; people: readonly AssignablePerson[]; labels: TaskLabel[] };

/**
 * The panel « Settings » of the row « Fruitback » (FRU-751): what a task arrives with when a note of
 * the site stays in Fruitback, its status, its assignee, its priority and its labels. A setting of the
 * site: Fruitback is not a connector. It reads the statuses of the site and the members and the labels
 * of the workspace when it opens, as « New task » reads them.
 *
 * - A default that no longer exists is said first, and kept in its list as « removed », so a save
 *   that does not change it is refused by the worker rather than taken back in silence.
 * - « Save » sends the four fields whole. A save that fails keeps what the person chose.
 */
export function TaskDefaultsPanel({
  base,
  workspace,
  site,
  read,
  onClose,
  onSaved,
}: {
  base: string;
  workspace: string;
  site: string;
  read: TaskDefaultsRead;
  onClose: () => void;
  onSaved: (read: TaskDefaultsRead) => void;
}) {
  useLocale();
  // `own:new` is the default itself, the first choice of the list.
  const [status, setStatus] = useState(
    read.defaults.status === undefined || read.defaults.status === 'own:new' ? NONE : read.defaults.status,
  );
  const [assignee, setAssignee] = useState(read.defaults.assignee ?? NONE);
  const [priority, setPriority] = useState(read.defaults.priority ?? NONE);
  const [labels, setLabels] = useState<string[]>(read.defaults.labels ?? []);
  const [choices, setChoices] = useState<Choices | 'loading' | 'failed'>('loading');
  const [reads, setReads] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  useEffect(() => {
    let current = true;
    setChoices('loading');
    void Promise.all([
      call<{ statuses: StatusRow[] }>('GET', `${base}/sites/${encodeURIComponent(site)}/statuses`),
      call<{ labels: TaskLabel[] }>('GET', `${base}/labels`),
      assignablePeople(({ limit, offset }) => {
        const query = new URLSearchParams({ organizationId: workspace, limit: String(limit), offset: String(offset) });

        return call<{ members: Member[]; total?: number }>('GET', `${ORGANIZATION}/list-members?${query}`);
      }),
    ]).then(([statuses, labelList, people]) => {
      if (!current) return;
      if (!statuses.ok || !labelList.ok || people === 'failed') return setChoices('failed');
      setChoices({
        statuses: statuses.data.statuses.filter((row) => row.source === OWN && !row.hidden),
        people,
        labels: labelList.data.labels,
      });
    });

    return () => {
      current = false;
    };
  }, [base, workspace, site, reads]);

  async function save() {
    setProblem(undefined);
    setSaving(true);
    const body: Record<keyof TaskDefaults, unknown> = {
      status: status === NONE ? null : status,
      assignee: assignee === NONE ? null : assignee,
      priority: priority === NONE ? null : priority,
      // The labels the list still has: one removed since is not sent back.
      labels: typeof choices === 'object' ? labels.filter((id) => choices.labels.some((one) => one.id === id)) : labels,
    };
    const saved = await call<TaskDefaultsRead>(
      'POST',
      `${base}/sites/${encodeURIComponent(site)}/task-defaults`,
      body,
    ).catch(() => UNREACHABLE);
    setSaving(false);
    if (saved.ok) {
      onSaved(saved.data);
      onClose();

      return;
    }
    setProblem(
      writeProblemOf(saved, SAVE_PROBLEMS[saved.error ?? ''] ?? msg('These settings did not change. Try again.')),
    );
  }

  const listed = typeof choices === 'object' ? choices : undefined;

  return (
    <Drawer open onClose={onClose} title={t('Fruitback')} closeLabel={t('Close')}>
      <div className="flex flex-col gap-[20px]" data-task-defaults={site}>
        <p className="text-small text-muted">
          {t('The notes of this site stay in Fruitback, as tasks of this workspace.')}
        </p>
        {read.gone.length === 0 ? null : (
          <div data-task-defaults-gone={read.gone.join(' ')}>
            <Problem>
              <strong className="block">{t('Action required')}</strong>
              {read.gone.map((each) => (
                <span key={each} className="block">
                  {t(GONE[each])}
                </span>
              ))}
            </Problem>
          </div>
        )}
        {choices === 'failed' ? (
          <div className="flex flex-col items-start gap-[8px]" data-task-defaults-failed>
            <Problem>
              {t('The statuses, the members or the labels did not load. The settings stay as they are.')}
            </Problem>
            <Button tone="outline" onClick={() => setReads((count) => count + 1)}>
              {t('Try again')}
            </Button>
          </div>
        ) : (
          <section className="flex flex-col gap-[12px]" data-settings-task>
            <h3 className="text-small leading-auto font-semibold">{t('When a task arrives')}</h3>
            <Choice
              label={t('Status')}
              value={status}
              onChange={setStatus}
              disabled={listed === undefined}
              options={[
                { value: NONE, label: t('New, the default') },
                // `new` is the built-in status of the first stage: the default above already says it.
                ...(listed?.statuses ?? [])
                  .filter((row) => row.key !== 'new')
                  .map((row) => ({
                    value: `own:${row.key}`,
                    // A built-in status has no name of its own: its stage says it.
                    label: row.name === null ? t(STAGE_NAMES[row.stage]) : `${row.name} → ${t(STAGE_NAMES[row.stage])}`,
                  })),
                // The status kept and removed or hidden since: said, to be changed.
                ...(listed !== undefined &&
                status !== NONE &&
                !listed.statuses.some((row) => `own:${row.key}` === status)
                  ? [{ value: status, label: t('A status removed from the site') }]
                  : []),
              ]}
              hint={t(
                'A status of another stage moves the note at once: a note that arrives in « Todo » is « To do », and leaves the new notes.',
              )}
            />
            <Choice
              label={t('Assignee')}
              value={assignee}
              onChange={setAssignee}
              disabled={listed === undefined}
              options={[
                { value: NONE, label: t('Nobody') },
                ...(listed?.people ?? []).map((person) => ({ value: person.id, label: person.name })),
                ...(listed !== undefined && assignee !== NONE && !listed.people.some((one) => one.id === assignee)
                  ? [{ value: assignee, label: t('A person who left the workspace') }]
                  : []),
              ]}
            />
            <Choice
              label={t('Priority')}
              value={priority}
              onChange={setPriority}
              options={[
                { value: NONE, label: t('No priority') },
                { value: 'urgent', label: t('Urgent') },
                { value: 'high', label: t('High') },
                { value: 'medium', label: t('Medium') },
                { value: 'low', label: t('Low') },
              ]}
            />
            {listed === undefined || listed.labels.length === 0 ? null : (
              <Checks
                label={t('Labels')}
                value={labels}
                onChange={setLabels}
                options={listed.labels.map((label) => ({ value: label.id, label: label.name }))}
              />
            )}
            {read.gone.includes('labels') ? (
              <p className="text-hint text-muted" data-task-defaults-labels-gone>
                {t('A label that was removed is taken off the defaults when you save.')}
              </p>
            ) : null}
          </section>
        )}
        <p className="text-hint text-muted">
          {t('A change applies to the notes that come after it. The tasks already kept do not change.')}
        </p>
        {problem === undefined ? null : <Problem>{t(problem)}</Problem>}
        <div className="flex flex-wrap justify-end gap-[8px]">
          <Button tone="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          {/* Only once the lists are read: a save from a panel that did not load would send what the
            person never saw (a finding of the review of FRU-751). */}
          <Button disabled={saving || listed === undefined} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
