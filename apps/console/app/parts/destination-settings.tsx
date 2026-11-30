import { useState } from 'react';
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
import { Button, Callout, Drawer, Problem, Toggle } from '../ui';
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
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  async function save() {
    setSaving(true);
    setProblem(undefined);
    // Only what the person changed, with the place: a setting of the connector is shared, and a value
    // read when the panel opened must not take back a change made elsewhere since (review of 1019).
    const body = {
      place: key,
      ...(takes.includes('replies') && showComments !== connector.settings.showComments ? { showComments } : {}),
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
    setProblem(writeProblemOf(saved, msg('These settings did not change. Try again.')));
  }

  return (
    <Drawer open onClose={onClose} title={name} closeLabel={t('Close')}>
      <div className="flex flex-col gap-[20px]" data-destination-settings={key}>
        <p className="text-small text-muted">{`${tool} · ${sourceLine(connector)}`}</p>
        {refusal === undefined ? null : (
          <div data-setting-refused={refusal.setting}>
            <Problem>
              <strong className="block">
                {t('{tool} refused {setting}', { tool, setting: t(REFUSED_SETTING[refusal.setting]) })}
              </strong>
              {refusal.cause}{' '}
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
