/**
 * The name of a person as the worker writes it (FRU-776), or `undefined` when there is none: the
 * caller then writes its own fallback, usually the address. An account can have a blank name (empty,
 * or only spaces), and `??` keeps it. A blank name is no name, as in the console (`shownName`, FRU-774).
 */
export function shownName(name: string | null | undefined): string | undefined {
  const trimmed = name?.trim();

  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}
