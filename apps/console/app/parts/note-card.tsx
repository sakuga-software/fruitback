import { useState } from 'react';
import { type Stage } from '../stages';
import { type Answer, type Connector } from '../api';
import { ago } from '../ago';
import { IconLink, Problem } from '../ui';
import { t } from '../i18n';
import { useLocale } from '../use-locale';
import { NoteIcon } from '../note-icons';
import { type StatusChoice } from '../note-status';
import { type IndexedNote } from './notes-model';
import { NoteStatus, Place, excerptOf } from './note-parts';
import { TaskMarks } from './task-marks';
import { NoteText, useTaskMenu } from './task-menu';
import { SelectTask, useSelectRow } from './task-selection';
import { shownName } from '../person-name';

/**
 * A note on the board (FRU-436): what a row of the table says, one under the other.
 *
 * FRU-589: the card writes no status, as its column says it. Whoever may change the status gets the
 * drop of the table after the note: the select that is the way of the keyboard to another column.
 * FRU-588: the card writes no address. The page opens from the icon at its foot, its address in the
 * tooltip, as in the table.
 */
export function NoteCard({
  note,
  source,
  seesTracker,
  statuses,
  choose,
  onSaved,
}: {
  note: IndexedNote;
  source: Connector | undefined;
  seesTracker: boolean;
  statuses: readonly StatusChoice[] | undefined;
  choose: (status: string) => Promise<Answer<{ status: string; stage: Stage }>>;
  onSaved: () => void;
}) {
  useLocale();
  // A status the worker did not save: said under the note, the select keeps the choice.
  const [statusRefused, setStatusRefused] = useState<string | undefined>();
  // FRU-654: the menu of the task, on its button at the foot and on a right click of the card.
  const taskMenu = useTaskMenu(note);
  // FRU-656: its box before its text, and Shift and a click on the card for a range.
  const selectRow = useSelectRow(note);
  const opened = note.note ?? note.ref;
  const show = opened === undefined ? note.page.url : `${note.page.url}#fruitback-note=${encodeURIComponent(opened)}`;
  const visitor = note.author.kind === 'verified' || note.author.kind === 'anonymous';
  const who = visitor ? t('Visitor') : (shownName(note.author.name) ?? t('Somebody of the workspace'));
  // When `NoteStatus` draws a select. Any other status is only words, and the column says them.
  const settable = note.canSetStatus === true && note.status !== undefined && statuses !== undefined;

  return (
    <div
      className="flex flex-col gap-[8px]"
      onContextMenu={taskMenu.onContextMenu}
      onKeyDown={taskMenu.onKeyDown}
      {...selectRow}
    >
      <div>
        <div className="flex items-start gap-[8px] text-body">
          <SelectTask note={note} className="-my-[4px] -ml-[6px]" />
          {/* FRU-725: the text starts each line at the left, as the table does. A button centres it. */}
          <span className="line-clamp-3 min-w-0 flex-1 [overflow-wrap:anywhere] [&>button]:justify-start [&>button]:text-left">
            <NoteText note={note}>{excerptOf(note.excerpt)}</NoteText>
          </span>
          {/* At the right: the text of every card of a column starts at one edge, with a select or not. */}
          {settable ? (
            <span className="-my-[4px] flex h-[28px] w-[28px] flex-none items-center justify-center">
              {/* Keyed by the status read: a read again that says another status starts the select from it. */}
              <NoteStatus
                key={note.status ?? note.stage}
                note={note}
                statuses={statuses}
                choose={choose}
                onSaved={() => {
                  // `NoteStatus` clears the refusal before each try; a save clears it here too.
                  setStatusRefused(undefined);
                  onSaved();
                }}
                onRefused={setStatusRefused}
                bare
              />
            </span>
          ) : null}
        </div>
        <TaskMarks task={note.task} className="mt-[6px]" />
        {statusRefused === undefined ? null : (
          <span className="mt-[6px] block">
            <Problem>{t(statusRefused)}</Problem>
          </span>
        )}
        {taskMenu.problem === undefined ? null : (
          <span className="mt-[6px] block">
            <Problem>{t(taskMenu.problem)}</Problem>
          </span>
        )}
        {taskMenu.confirm === null ? null : <span className="mt-[8px] block">{taskMenu.confirm}</span>}
      </div>
      {seesTracker && note.place !== undefined ? (
        <div className="text-hint">
          <Place
            place={note.place}
            source={source}
            reference={note.ref}
            address={note.url}
            late={note.delivery !== undefined}
          />
          {note.delivery === undefined ? null : (
            <span className="font-semibold text-accent-strong">
              {note.delivery.state === 'gave-up'
                ? t('Not delivered: Fruitback stopped trying')
                : t('Not delivered yet')}
            </span>
          )}
        </div>
      ) : null}
      <div className="flex items-center gap-x-[12px] text-hint text-muted">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{who}</span>
        <span className="tabular-nums">{ago(note.createdAt)}</span>
        {/* FRU-588: the page of the note in a new tab, its address in the tooltip, as in the table. */}
        {/* FRU-657: a task written by hand has no page to show. */}
        {note.page.url === '' ? null : (
          <IconLink label={t('Show on the page')} href={show} tip={note.page.url}>
            <NoteIcon name="open" />
          </IconLink>
        )}
        {taskMenu.menu}
      </div>
    </div>
  );
}
