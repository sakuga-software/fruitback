/**
 * When a kind of connector is new (FRU-741). The catalogue « Add a connector » shows the new kinds in
 * a group at its top, « New in Fruitback ». This module is the one place that decides it.
 */

/** A kind is new for this many days after the release that brought it. */
export const NEW_FOR_DAYS = 60;

const DAY = 24 * 60 * 60 * 1000;

/**
 * A kind is new from the day of the release that brought it (`since`, `YYYY-MM-DD`, UTC) for
 * `NEW_FOR_DAYS` days, while the workspace has no connector of it. A kind with no `since` is never new.
 * Once the workspace has connected one, the kind is not new to it any more.
 */
export function isNewKind(since: string | undefined, connected: number, now: number): boolean {
  if (since === undefined || connected > 0) return false;
  const released = Date.parse(`${since}T00:00:00Z`);
  if (Number.isNaN(released)) return false;
  const age = now - released;

  return age >= 0 && age < NEW_FOR_DAYS * DAY;
}
