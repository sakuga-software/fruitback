/**
 * The name of a person as the console shows it (FRU-774), or `undefined` when there is none to show.
 * An account can have an empty name, and `??` keeps an empty string: a blank name (empty, or only
 * spaces) is no name, so the caller shows its own fallback, never a sentence without a subject.
 */
export function shownName(name: string | null | undefined): string | undefined {
  const trimmed = name?.trim();

  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}
