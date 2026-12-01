import { CONSENT_DAYS, consentHolds } from '@fruitback/shared';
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
 *   180 days (`CONSENT_DAYS` of `@fruitback/shared`, which the worker reads too): the banner then asks
 *   again. It is the one cookie written before the consent, and it holds no identifier.
 * - **A signed-in person's answer is written on their account too** (`POST /console/me/analytics-consent`,
 *   FRU-755), so that the worker knows it. A click writes it; the cookie fills an account with no answer.
 * - **The more recent answer wins** (FRU-769), between the account and this browser, by the day each was
 *   given: a newer cookie goes to the account, and a newer answer of the account replaces the cookie.
 *   On the same day, or when the account holds no date, the account wins.
 * - Nothing of PostHog runs before « Accept »: no script, no cookie, no event (FRU-756 loads it).
 *
 * `docs/assets/consent.js` writes the same cookie on the landing: `consent-landing.test.ts` holds the
 * two to one format.
 */

export const CONSENT_COOKIE = 'fruitback_consent';

export type Consent = 'granted' | 'denied';

/** An answer, and the day it was given (`YYYY-MM-DD`, UTC). */
export type Answer = { consent: Consent; day: string };

/** An answer on its way to the account, and when it was given (ISO 8601). */
export type Sent = { consent: Consent; at: string };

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

/**
 * The line that writes an answer given at `given` in `document.cookie`, for a page at `location`. It
 * lasts what is left of its 180 days at `now`: all of them for a click, less for an answer of the account.
 */
export function consentCookie(
  consent: Consent,
  given: Date,
  location: Pick<Location, 'hostname' | 'protocol'>,
  now: Date = given,
): string {
  const domain = cookieDomainOf(location.hostname);
  const left = CONSENT_DAYS * 86_400 - Math.floor((now.getTime() - given.getTime()) / 1000);

  return [
    `${CONSENT_COOKIE}=${consent}.${dayOf(given)}`,
    `Max-Age=${Math.max(0, Math.min(left, CONSENT_DAYS * 86_400))}`,
    'Path=/',
    'SameSite=Lax',
    ...(domain === undefined ? [] : [`Domain=${domain}`]),
    ...(location.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ');
}

/** The day of an instant, `YYYY-MM-DD` in UTC: the day the cookie holds. */
function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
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

/**
 * Writes in this browser an answer the account holds (FRU-769): it was given at `given`, in another
 * browser or on another day, and is newer than the answer of this browser. Tells the listeners.
 */
export function keepConsent(consent: Consent, given: Date, now = new Date()): void {
  document.cookie = consentCookie(consent, given, window.location, now);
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
 * The answer the account holds, as `GET /console/me` gives it: the consent, and when it was given when
 * the account holds that date. An answer older than 180 days is none, as the cookie it was would be.
 */
function answerOfAccount(
  account: { analyticsConsent?: unknown; analyticsConsentAt?: unknown },
  now: Date,
): { consent: Consent; at?: Date } | undefined {
  const consent = account.analyticsConsent;
  if (consent !== 'granted' && consent !== 'denied') return undefined;
  const at = typeof account.analyticsConsentAt === 'string' ? new Date(account.analyticsConsentAt) : undefined;
  if (at === undefined || Number.isNaN(at.getTime())) return { consent };
  if (!consentHolds(at.getTime(), now.getTime())) return undefined;

  return { consent, at };
}

/** The answer of this browser, sent to the account with its day. */
function sentOf(answer: Answer): Sent {
  return { consent: answer.consent, at: `${answer.day}T00:00:00.000Z` };
}

/**
 * Keeps the more recent answer (FRU-769) between the account of `GET /console/me` and this browser, by
 * the day each was given:
 *
 * - A browser answer of a later day goes to the account, with its day: an answer given on the landing
 *   before the sign-in, or to an account that holds none.
 * - An answer of the account of a later day, or of the same day, replaces the cookie: a refusal given in
 *   another browser is not undone by an older « Accept » of this one (#8975de). An account that holds
 *   no date wins too.
 * - With no answer on either side, nothing is written: the banner asks.
 */
export function followConsent(
  account: { analyticsConsent?: unknown; analyticsConsentAt?: unknown },
  save: (answer: Sent) => Promise<boolean>,
  answer: Answer | undefined = consentOfBrowser(),
  keep: (consent: Consent, given: Date) => void = keepConsent,
  now: Date = new Date(),
): void {
  const held = answerOfAccount(account, now);
  // A click of this page is newer than an answer the account held before it (finding 8e26a4 of Kentō):
  // until the account holds it, each `/console/me` sends it again, so a write that failed, or a
  // `/console/me` read before the write landed, does not undo it (findings 4f6c4b and a3c77e). An
  // answer of the account given at the instant of the click or after it, the click's own write or one
  // of another browser, ends it: from there, the days decide, as for any answer (finding 2f760e).
  const click = lastClick;
  if (click !== undefined) {
    if (held?.at === undefined || held.at.getTime() < Date.parse(click.at)) {
      if (held?.consent !== click.consent) void save(click);

      return;
    }
    lastClick = undefined;
  }
  if (held === undefined) {
    if (answer !== undefined) void save(sentOf(answer));

    return;
  }
  const heldDay = held.at === undefined ? undefined : dayOf(held.at);
  if (answer !== undefined && heldDay !== undefined && answer.day > heldDay) {
    void save(sentOf(answer));

    return;
  }
  // The account wins. A browser that already holds its answer, of its day, keeps its cookie.
  if (answer?.consent === held.consent && (heldDay === undefined || answer.day === heldDay)) return;
  keep(held.consent, held.at ?? now);
}

/** The last click on the banner in this page, or `undefined`. A newer click replaces it (finding 7c8ad3 of Kentō). */
let lastClick: Sent | undefined;

/** Forgets the clicks of this page: for a test. */
export function forgetClicks(): void {
  lastClick = undefined;
}

/**
 * A click on the banner, at `now`. With a signed-in person, it is written on the account now; and at
 * each `/console/me` until the account holds it, since it is newer than what the account held.
 */
export function sendClick(
  consent: Consent,
  signedIn: boolean,
  save: (answer: Sent) => Promise<boolean>,
  now = new Date(),
): void {
  const click: Sent = { consent, at: now.toISOString() };
  lastClick = click;
  if (signedIn) void save(click);
}
