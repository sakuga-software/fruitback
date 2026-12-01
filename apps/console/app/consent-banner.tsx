import { useEffect, useState } from 'react';
import { analyticsTarget, chooseConsent, consentOfBrowser, onConsent, onReopen, sendClick } from './consent';
import { saveConsent, signedIn } from './api';
import { t } from './i18n';
import { Button } from './ui';
import { useLocale } from './use-locale';

/** The page that says what the funnel measures, on the site of Fruitback. */
export const PRIVACY_PAGE = 'https://fruitback.com/privacy.html#the-funnel-of-fruitback-cloud-fru-755';

/**
 * The banner of the cookies of Fruitback Cloud (FRU-758), on every page of the console, the setup
 * included. It asks once, and again after 180 days, or when « Cookie settings » opens it.
 *
 * - It shows only when the worker answers `GET /analytics`: a self-hosted console draws nothing.
 * - « Refuse » and « Accept » are the same button, of the same size and the same weight, side by side:
 *   refusing is as easy as accepting. Refusing first, in the order of reading.
 * - It is a region of the page and not a dialog: the page stays usable, and the keyboard reaches the
 *   two buttons in the order of the page.
 */
export function ConsentBanner() {
  useLocale();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let current = true;
    // `again`: « Cookie settings » asked. Otherwise the banner asks only while this browser holds no
    // answer: the one of the account may have come in the meantime (FRU-769).
    const ask = (again: boolean) =>
      void analyticsTarget().then((target) => {
        if (current && target !== undefined && (again || consentOfBrowser() === undefined)) setOpen(true);
      });
    if (consentOfBrowser() === undefined) ask(false);
    const stopReopen = onReopen(() => ask(true));
    // An answer given here, or the one of the account written in this browser: nothing left to ask.
    const stopConsent = onConsent(() => setOpen(false));

    return () => {
      current = false;
      stopReopen();
      stopConsent();
    };
  }, []);

  if (!open) return null;

  const answer = (consent: 'granted' | 'denied') => {
    const now = new Date();
    chooseConsent(consent, now);
    setOpen(false);
    // The worker knows the answer of a signed-in person, and when: their steps name them, or nobody. A
    // click given before the page knows who is signed in goes to the account at the next `/console/me`
    // (finding 8e26a4 of Kentō).
    sendClick(consent, signedIn(), saveConsent, now);
  };

  return (
    <section
      aria-labelledby="consent-title"
      className="fixed inset-x-[16px] bottom-[16px] z-50 mx-auto flex max-w-[640px] flex-col gap-[12px] rounded-card border border-line bg-surface p-[16px] text-small leading-auto text-ink shadow-pop"
    >
      <h2 id="consent-title" className="text-body font-semibold">
        {t('Cookies on Fruitback Cloud')}
      </h2>
      <p className="text-muted">
        {t(
          'With your consent, Fruitback Cloud measures how teams get started, from the account to the first note, with PostHog in the EU. Nothing is loaded and no cookie of PostHog is set until you accept. Your notes, your pages and your visitors are never measured.',
        )}{' '}
        <a href={PRIVACY_PAGE} className="underline underline-offset-2" target="_blank" rel="noreferrer">
          {t('What is measured')}
        </a>
      </p>
      <div className="grid grid-cols-2 gap-[8px]">
        <Button tone="outline" wide onClick={() => answer('denied')}>
          {t('Refuse')}
        </Button>
        <Button tone="outline" wide onClick={() => answer('granted')}>
          {t('Accept')}
        </Button>
      </div>
    </section>
  );
}
