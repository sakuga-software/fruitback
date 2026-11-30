import type { AccountStore, ConnectorTrouble } from './accounts.ts';
import { createAll } from './batch.ts';
import { GithubInstallationGone, GithubRepositoryRefused } from './github-connector.ts';
import { LinearKeyForbidden, LinearKeyRefused } from './linear.ts';
import { LinearConnectionEnded } from './linear-oauth.ts';
import { type NoteStore, findNote } from './store.ts';
import { TrackerConnectionEnded, TrackerKeyForbidden, TrackerKeyRefused } from './trackers/plugin.ts';

/**
 * Whether a connector works, as its tracker last said (FRU-102).
 *
 * A key that the tracker refuses was a `502` for the widget and nothing for anybody else: the error
 * was thrown, then lost, and the console said « Working » from a constant. Here the refusal is kept
 * on the connector, and the console says « Needs attention » with what to do.
 *
 * **Only a refusal is trouble.** A tracker that is down or slow answers `502` too, and it is not
 * kept: nobody of the workspace can do anything about it, and it ends alone.
 */
export function troubleOf(error: unknown): ConnectorTrouble | undefined {
  if (error instanceof LinearKeyRefused) return 'key-refused';
  if (error instanceof LinearKeyForbidden) return 'key-lacks-access';
  if (error instanceof LinearConnectionEnded) return 'connection-ended';
  // FRU-359: the installation of the App does not cover the repository, or the App was removed.
  if (error instanceof GithubRepositoryRefused) return 'key-lacks-access';
  if (error instanceof GithubInstallationGone) return 'connection-ended';
  // FRU-621: the connectors of a plugin say their refusals with the three errors of `trackers/plugin.ts`.
  if (error instanceof TrackerKeyRefused) return 'key-refused';
  if (error instanceof TrackerKeyForbidden) return 'key-lacks-access';
  if (error instanceof TrackerConnectionEnded) return 'connection-ended';

  return undefined;
}

/**
 * Keeps what a call to the tracker of a connector said. `error` absent: the tracker answered.
 *
 * WARNING: this never rejects. The call to the tracker is over when this runs, and its answer is the
 * one the caller gets. A note that was created and then answered with an error is sent again by the
 * widget, and kept twice.
 */
export async function noteConnectorCall(
  accounts: AccountStore,
  connector: string,
  error: unknown,
  now: () => number = Date.now,
): Promise<void> {
  const trouble = error === undefined ? undefined : troubleOf(error);
  // An error that is no refusal says nothing of the key: the state of the connector stays as it is.
  if (error !== undefined && trouble === undefined) return;

  try {
    await accounts.noteConnector(connector, trouble, now());
  } catch (failure) {
    console.error('[fruitback] the state of a connector was not kept', connector, failure);
  }
}

/**
 * The store of a request, with each call through a connector noted on that connector.
 *
 * A client with no connector uses the worker's own store, and nothing is noted for it. With no
 * accounts there is no connector at all, and the store is answered as it is.
 */
export function watchedStore(
  store: NoteStore,
  accounts: AccountStore | undefined,
  now: () => number = Date.now,
): NoteStore {
  if (accounts === undefined) return store;

  async function watched<T>(connector: string | undefined, call: () => Promise<T>): Promise<T> {
    if (connector === undefined) return call();

    let answer: T;
    try {
      answer = await call();
    } catch (error) {
      await noteConnectorCall(accounts as AccountStore, connector, error, now);
      throw error;
    }
    await noteConnectorCall(accounts as AccountStore, connector, undefined, now);

    return answer;
  }

  return {
    ...store,
    create: (note, client, policy, files) =>
      watched(client?.connector, () => store.create(note, client, policy, files)),
    // A batch is one call for the health of the connector: its answer is the one of the whole batch.
    createBatch: (notes, client, policy, memory) =>
      watched(client?.connector, () => createAll(store, notes, client, policy, memory)),
    findForPage: (query, client, policy) => watched(client?.connector, () => store.findForPage(query, client, policy)),
    findNote: (lookup, client, policy) => watched(client?.connector, () => findNote(store, lookup, client, policy)),
    ...(store.reply === undefined
      ? {}
      : {
          reply: (target, reply, client, policy) =>
            watched(client?.connector, () =>
              (store.reply as NonNullable<NoteStore['reply']>)(target, reply, client, policy),
            ),
        }),
    ...(store.check === undefined
      ? {}
      : {
          check: (target, check, client, policy) =>
            watched(client?.connector, () =>
              (store.check as NonNullable<NoteStore['check']>)(target, check, client, policy),
            ),
        }),
    ...(store.setStatus === undefined
      ? {}
      : {
          setStatus: (target, status, client, whileOpen) =>
            watched(client?.connector, () =>
              (store.setStatus as NonNullable<NoteStore['setStatus']>)(target, status, client, whileOpen),
            ),
        }),
    // FRU-605: an edit, a move and a withdrawal call the tracker too, and say as much of its key.
    ...(store.edit === undefined
      ? {}
      : {
          edit: (target, edit, client, policy) =>
            watched(client?.connector, () =>
              (store.edit as NonNullable<NoteStore['edit']>)(target, edit, client, policy),
            ),
        }),
    ...(store.move === undefined
      ? {}
      : {
          move: (target, move, client, policy) =>
            watched(client?.connector, () =>
              (store.move as NonNullable<NoteStore['move']>)(target, move, client, policy),
            ),
        }),
    ...(store.withdraw === undefined
      ? {}
      : {
          withdraw: (target, withdrawal, client, policy) =>
            watched(client?.connector, () =>
              (store.withdraw as NonNullable<NoteStore['withdraw']>)(target, withdrawal, client, policy),
            ),
        }),
    ...(store.statusesFor === undefined ? {} : { statusesFor: store.statusesFor }),
  };
}
