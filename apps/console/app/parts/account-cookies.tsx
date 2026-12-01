import { useEffect, useState } from 'react';
import { type Answer, analyticsTarget, consentOfBrowser, onConsent, reopenConsent } from '../consent';
import { t } from '../i18n';
import { Button } from '../ui';
import { useLocale } from '../use-locale';
import { SettingsCard } from './account-rows';

/**
 * « Cookie settings » of My account (FRU-758): the answer this browser gave the banner of the funnel,
 * and the way to change it. On the Cloud only: the card is drawn when the worker answers
 * `GET /analytics`, as the banner is.
 */
export function CookiesSection() {
  useLocale();
  const [shown, setShown] = useState(false);
  const [answer, setAnswer] = useState<Answer | undefined>(() => consentOfBrowser());

  useEffect(() => {
    let current = true;
    void analyticsTarget().then((target) => {
      if (current) setShown(target !== undefined);
    });
    const stop = onConsent(() => setAnswer(consentOfBrowser()));

    return () => {
      current = false;
      stop();
    };
  }, []);

  if (!shown) return null;

  const said = saidOf(answer);

  return (
    <SettingsCard
      id="cookies-title"
      title={t('Cookie settings')}
      actions={
        <Button tone="outline" onClick={reopenConsent}>
          {t('Change')}
        </Button>
      }
    >
      <p className="px-[16px] pb-[18px] text-small leading-auto text-muted" role="status">
        {said} {t('Fruitback Cloud measures how teams get started with PostHog in the EU, and only with your consent.')}
      </p>
    </SettingsCard>
  );
}

/** What the card says of the answer of this browser. */
function saidOf(answer: Answer | undefined): string {
  if (answer === undefined) return t('You have not answered yet.');

  return answer.consent === 'granted'
    ? t('You accepted the measure on {day}.', { day: answer.day })
    : t('You refused the measure on {day}.', { day: answer.day });
}
