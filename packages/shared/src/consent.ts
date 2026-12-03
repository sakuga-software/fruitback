/**
 * How long an answer to the banner of the funnel of Fruitback Cloud holds (FRU-758, FRU-772).
 *
 * The console keeps the answer in a cookie for this many days, and then asks again. The worker reads
 * the answer of the account with the same limit: an answer older than this is none, and no step of the
 * funnel names the person on it. One value for both, so the console never asks again for an answer
 * the worker still names a person on.
 *
 * `docs/assets/consent.js` of the landing cannot import this package: `consent-landing.test.ts` of
 * the console holds its cookie to the same lifetime.
 */
export const CONSENT_DAYS = 180;

/** `CONSENT_DAYS` in milliseconds. */
const CONSENT_MS = CONSENT_DAYS * 86_400_000;

/**
 * Whether an answer given at `at` (ms) still holds at `now` (ms): less than `CONSENT_DAYS` days old.
 * An answer of the future holds. An answer whose date is not a number (`NaN`) does not: its age is not known.
 */
export function consentHolds(at: number, now: number): boolean {
  return now - at < CONSENT_MS;
}
