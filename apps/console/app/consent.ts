import { API } from './transport.ts';

/**
 * The answer of a person to the banner of the funnel of Fruitback Cloud (FRU-758).
 *
 * Decided by Mathieu on 2026-11-28 (`docs/decisions/onboarding.md`, « The funnel, on the Cloud only »):
 *
 * - **The banner shows on the Cloud only**: when `GET /analytics` of the worker answers. A
 *   self-hosted worker answers `404`, and the console draws nothing.
 * - **The answer is a first-party cookie**, `fruitback_consent`, on `.fruitback.com` so that the
 *   landing, the setup and the console share it. It holds `granted` or `denied` and the day, and lasts
 *   180 days: the banner then asks again. It is the one cookie written before the consent, and it
 *   holds no identifier.
 * - **A signed-in person's answer is written on their account too** (`POST /console/me/analytics-consent`,
 *   FRU-755), so that the worker knows it. A click writes it; the cookie fills an account with no answer.
 * - Nothing of PostHog runs before « Accept »: no script, no cookie, no event (FRU-756 loads it).
 *
 * `docs/assets/consent.js` writes the same cookie on the landing: `consent-landing.test.ts` holds the
 * two to one format.
 */

export const CONSENT_COOKIE = 'fruitback_consent';

/** How long an answer is kept: then the banner asks again. */
export const CONSENT_DAYS = 180;

export type Consent = 'granted' | 'denied';

/** An answer, and the day it was given (`YYYY-MM-DD`, UTC). */
export type Answer = { consent: Consent; day: string };

/** The domain the cookie is shared on: `.fruitback.com` on the Cloud, none (this host only) elsewhere. */
export function cookieDomainOf(host: string): string | undefined {
  return host === 'fruitback.com' || host.endsWith('.fruitback.com') ? '.fruitback.com' : undefined;
}

/** The answer a `document.cookie` holds, or `undefined` for none, or a value this console does not know. */
export function readConsent(cookies: string): Answer | undefined {
  for (const part of cookies.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name !== CONSENT_COOKIE) continue;
    const found = /^(granted|denied)\.(\d{4}-\d{2}-\d{2})$/.exec(value.join('='));
    if (found !== null) return { consent: found[1] as Consent, day: found[2] as string };
  }

  return undefined;
}

/** The line that writes an answer in `document.cookie`, for a page at `location`. */
export function consentCookie(consent: Consent, now: Date, location: Pick<Location, 'hostname' | 'protocol'>): string {
  const domain = cookieDomainOf(location.hostname);

  return [
    `${CONSENT_COOKIE}=${consent}.${now.toISOString().slice(0, 10)}`,
    `Max-Age=${CONSENT_DAYS * 86_400}`,
    'Path=/',
    'SameSite=Lax',
    ...(domain === undefined ? [] : [`Domain=${domain}`]),
    ...(location.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ');
}

/** The answer of this browser, or `undefined`. */
export function consentOfBrowser(): Answer | undefined {
  return typeof document === 'undefined' ? undefined : readConsent(document.cookie);
}

type Listener = (consent: Consent) => void;
const listeners = new Set<Listener>();
const reopeners = new Set<() => void>();

/** Tells `listener` each answer given in this page, « Cookie settings » included. Returns how to stop. */
export function onConsent(listener: Listener): () => void {
  listeners.add(listener);

  return () => void listeners.delete(listener);
}

/** Writes an answer in this browser, and tells the listeners. */
export function chooseConsent(consent: Consent, now = new Date()): void {
  document.cookie = consentCookie(consent, now, window.location);
  for (const listener of listeners) listener(consent);
}

/** « Cookie settings »: opens the banner again, with the answer this browser holds. */
export function reopenConsent(): void {
  for (const reopen of reopeners) reopen();
}

/** The banner listens here for « Cookie settings ». Returns how to stop. */
export function onReopen(reopen: () => void): () => void {
  reopeners.add(reopen);

  return () => void reopeners.delete(reopen);
}

/** Where the funnel sends, as `GET /analytics` of the worker answers it: the key and the host. */
export type Target = { key: string; host: string };

let asked: Promise<Target | undefined> | undefined;

/**
 * Whether this console asks for the consent: `GET /analytics` of its worker, asked once per page.
 * With no cookie: the key is public and the route takes none, and its CORS allows no credentials.
 * No answer, a `404` or a body this console does not read: `undefined`, and no banner.
 */
export function analyticsTarget(fetcher: typeof fetch = fetch): Promise<Target | undefined> {
  asked ??= fetcher(`${API}/analytics`, { credentials: 'omit' })
    .then(async (answer) => {
      // A body that is not read keeps the request open in Chromium: a page never reaches « network
      // idle », and the warm-up of the e2e waited 90 s for it (#1028). The body of a refusal is cancelled.
      if (!answer.ok) {
        await answer.body?.cancel();

        return undefined;
      }
      const body = (await answer.json()) as { key?: unknown; host?: unknown };

      return typeof body.key === 'string' && typeof body.host === 'string'
        ? { key: body.key, host: body.host }
        : undefined;
    })
    .catch(() => undefined);

  return asked;
}

/** Forgets the answer of `GET /analytics`: for a test. */
export function forgetAnalyticsTarget(): void {
  asked = undefined;
}

/**
 * `save`, one call at a time, in the order they were asked (finding b382b6 of Kentō): a write of the account that
 * `followConsent` started just before a click on the banner reaches the worker before the click's, so
 * the newer answer is the one the account keeps.
 */
export function oneAtATime<T>(save: (value: T) => Promise<boolean>): (value: T) => Promise<boolean> {
  let last: Promise<unknown> = Promise.resolve();

  return (value) => {
    const next = last.then(
      () => save(value),
      () => save(value),
    );
    last = next.catch(() => undefined);

    return next.catch(() => false);
  };
}

/**
 * The answer of this browser, written on the account of `GET /console/me` when the account holds none
 * yet (FRU-758): an answer given on the landing, before the sign-in. An account that holds an answer
 * keeps it: it may be newer than this cookie (a refusal given in another browser), and only a click on
 * the banner writes over it. With no answer in this browser, nothing is written: the banner asks.
 */
export function followConsent(
  account: { analyticsConsent?: unknown },
  save: (consent: Consent) => Promise<boolean>,
  answer: Answer | undefined = consentOfBrowser(),
): void {
  // A click of this page that no account heard yet is newer than any answer the account holds (finding 8e26a4 of Kentō).
  const click = unsaved;
  if (click !== undefined) {
    // The click stays pending until a write of it succeeds, or the account holds it: a write that
    // fails, or a `/console/me` that comes during the write, sends it again (findings 4f6c4b and
    // a3c77e of Kentō). A newer click replaces it.
    if (account.analyticsConsent === click) {
      unsaved = undefined;

      return;
    }
    void save(click).then((saved) => {
      if (saved && unsaved === click) unsaved = undefined;
    });

    return;
  }
  if (answer === undefined || account.analyticsConsent !== undefined) return;
  void save(answer.consent);
}

/** A click on the banner given before this page knew who is signed in, or `undefined`. */
let unsaved: Consent | undefined;

/**
 * A click on the banner. It stays pending until a write of it succeeds: the next `followConsent` writes
 * it, even over an answer the account holds. With a signed-in person, it is also written now. A click
 * always replaces an older pending click, so a stale click never writes over a newer answer (finding
 * 7c8ad3 of Kentō).
 */
export function sendClick(consent: Consent, signedIn: boolean, save: (consent: Consent) => Promise<boolean>): void {
  unsaved = consent;
  if (!signedIn) return;
  void save(consent).then((saved) => {
    if (saved && unsaved === consent) unsaved = undefined;
  });
}
