import { NOTE_STAGES, type Note } from '@fruitback/shared';
import type { AccountStore, ConnectorKind, ConnectorSettings } from './accounts.ts';
import { issueTextOf } from './destination-settings.ts';
import { createAll } from './batch.ts';
import type { ClientConfig, ClientPolicy } from './clients.ts';
import { type GithubApp, createGithubConnectorStore, openInstallation } from './github-connector.ts';
import { type StageExceptions, createLinearStore } from './linear.ts';
import { deliveryBody } from './rest-connector.ts';
import { type NoteEvent, noteEventBody } from './note-events.ts';
import { type LinearOAuth, linearAuthorization } from './linear-oauth.ts';
import { pluginOf } from './trackers/index.ts';
import { type PluginKind, isPluginKind } from './trackers/kinds.ts';
import type { TrackerApps } from './trackers/oauth.ts';
import { type Http, readTrackerCredential, trackerAccess } from './trackers/plugin.ts';
import { open } from './secrets.ts';
import {
  NoDestination,
  type NoteStore,
  type ReplyTarget,
  StoreError,
  captureDefault,
  findNote,
  takesAttachments,
  takesChecks,
  takesEdits,
  takesWithdrawals,
  takesStatuses,
  takesReplies,
} from './store.ts';

/**
 * The store of a request on a worker whose workspaces connect their own trackers (FRU-121).
 *
 * A site with no destination keeps its notes in the worker's own store, as before. A site with one
 * sends them through the connector of its workspace: the client entry `clientOf` made carries the
 * connector and the team, and the Linear store already routes by the team of the client.
 *
 * **A connector that cannot be used is a store that is down**, never a fall back to the worker's own
 * store: a note written there would be invisible to the team that reads its tracker. The widget keeps
 * the note and tries again (`502 store-unavailable`).
 */
type Kept = { connector: string; workspace: string; sealed: string; settings: ConnectorSettings };
type TrackerAccess = {
  accounts: AccountStore;
  secretsKey: string | undefined;
  now: () => number;
  oauth: LinearOAuth | undefined;
  githubApp: GithubApp | undefined;
  trackerApps: TrackerApps | undefined;
  trackerHttp: Http | undefined;
};

/**
 * The store of a connector of a plugin (FRU-621). The stage a site gives a state wins over the one
 * the plugin reads, for that site, as for GitHub (FRU-368). A plugin that has not shipped in this
 * build is a store that is down.
 */
async function pluginStore(
  kind: PluginKind,
  { connector, workspace, sealed }: Kept,
  { accounts, secretsKey, now, trackerApps, trackerHttp }: TrackerAccess,
): Promise<NoteStore> {
  const plugin = pluginOf(kind);
  if (plugin === undefined) throw new StoreError('This server cannot use a connector of this kind');
  const access = trackerAccess(plugin, connector, sealed, {
    accounts,
    secretsKey,
    client: trackerApps?.[kind],
    now,
    ...(trackerHttp === undefined ? {} : { http: trackerHttp }),
  });
  const base = plugin.store(access, { connector });
  const forSite = async (site: string | undefined): Promise<NoteStore> => {
    const own = await siteStages(accounts, workspace, site, connector);

    return own === undefined ? base : plugin.store(access, { connector, stages: own });
  };

  return {
    ...base,
    findForPage: async (query, client, policy) => (await forSite(query.clientId)).findForPage(query, client, policy),
  };
}

const TRACKERS: Record<
  Exclude<ConnectorKind, 'rest' | 'claude-routine' | 'cursor-agent' | PluginKind>,
  (kept: Kept, access: TrackerAccess) => Promise<NoteStore>
> = {
  async linear({ connector, workspace, sealed, settings }, { accounts, secretsKey, oauth, now }) {
    // A token of OAuth near its end is refreshed here.
    const apiKey = await linearAuthorization(connector, sealed, { accounts, secretsKey, oauth, now });
    // The team is the client's. This default is never read for a client that has a destination.
    const config = { apiKey, teamId: 'no-team', projectId: undefined };
    // The issues say their status as `<connector>:<state id>` (FRU-368). The states keep the
    // exceptions of the connector (FRU-102): they are what a site with no row of its own shows.
    const base = createLinearStore(config, settings.stages, connector);
    // FRU-368: the stage a site gives a state wins over the exception of the connector, for that site.
    const forSite = async (site: string | undefined): Promise<NoteStore> => {
      const own = await siteStages(accounts, workspace, site, connector);

      return own === undefined ? base : createLinearStore(config, { ...settings.stages, ...own }, connector);
    };

    return {
      ...base,
      findForPage: async (query, client, policy) => (await forSite(query.clientId)).findForPage(query, client, policy),
      check: async (target, check, client, policy) =>
        (await forSite(target.clientId)).check?.(target, check, client, policy),
    };
  },
  // FRU-359: the repository is the client's, and the token of the App reaches that repository only.
  async github({ connector, workspace, sealed }, { accounts, secretsKey, githubApp }) {
    if (githubApp === undefined) throw new StoreError('This worker has no GitHub App to reach a repository with');
    const installation = openInstallation(sealed, secretsKey);
    // FRU-369: the issues say their status as `<connector>:<key>`, one of the four of GITHUB_STATES.
    // FRU-382: what GitHub says of a repository when a note goes there, for the console's warning.
    const privacy = (repository: string, isPrivate: boolean) =>
      accounts.noteRepositoryPrivacy(connector, repository, isPrivate);
    const base = createGithubConnectorStore(githubApp, installation, { statusSource: connector, privacy });
    // The stage a site gives a status wins over the one GitHub's state gives, for that site.
    const forSite = async (site: string | undefined): Promise<NoteStore> => {
      const own = await siteStages(accounts, workspace, site, connector);

      return own === undefined
        ? base
        : createGithubConnectorStore(githubApp, installation, { statusSource: connector, stages: own, privacy });
    };

    return {
      ...base,
      findForPage: async (query, client, policy) => (await forSite(query.clientId)).findForPage(query, client, policy),
    };
  },
};

/**
 * The stages a site gives the states of a connector (FRU-368): the rows of its statuses whose source is
 * that connector. `undefined` for a site with none, or whose rows did not answer: the store then reads
 * with the exceptions of the connector, as before, and the read does not fail for a setting.
 */
async function siteStages(
  accounts: AccountStore,
  workspace: string,
  site: string | undefined,
  connector: string,
): Promise<StageExceptions | undefined> {
  if (site === undefined) return undefined;
  try {
    const rows = ((await accounts.siteStatuses(workspace, site)) ?? []).filter((row) => row.source === connector);

    return rows.length === 0 ? undefined : Object.fromEntries(rows.map((row) => [row.key, row.stage]));
  } catch (error) {
    console.error(
      `[fruitback] the statuses of a site did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return undefined;
  }
}

/**
 * The store of a connector whose workspace does not show the replies of its tracker (FRU-102).
 *
 * The switch can only take the replies away: a worker that hides them everywhere still hides them.
 * It is applied to the policy each store reads, so a store keeps the promise of `showComments`: the
 * replies are not asked for, and not returned.
 */
function withSettings(
  store: NoteStore,
  settings: ConnectorSettings,
  settingRefused?: ClientPolicy['settingRefused'],
): NoteStore {
  const text = issueTextOf(settings);
  // FRU-744: the template and the boxes reach the store with the policy it already reads the locale
  // from. FRU-745: so do the settings of the places, and how to say that the tracker refused one.
  const worded =
    text === undefined && settings.places === undefined
      ? store
      : withPolicy(store, {
          ...(text === undefined ? {} : { issueText: text }),
          ...(settings.places === undefined ? {} : { places: settings.places }),
          ...(settingRefused === undefined ? {} : { settingRefused }),
        });
  // FRU-750: the capture the composer joins by default, said to the read of the page.
  const captured = settings.capture === undefined ? worded : { ...worded, capture: settings.capture };
  if (settings.showComments) return captured;
  return quietStore(captured);
}

/**
 * The store, with what its connector sets on the policy of each creation: the template and the boxes
 * (FRU-744), the settings of its places (FRU-745).
 */
function withPolicy(store: NoteStore, set: Pick<ClientPolicy, 'issueText' | 'places' | 'settingRefused'>): NoteStore {
  return {
    ...store,
    create: (note, client, policy, files) => store.create(note, client, { ...policy, ...set }, files),
  };
}

/** The store, with the replies of its tracker taken away (FRU-102). */
function quietStore(store: NoteStore): NoteStore {
  const quiet = <P extends { showComments: boolean }>(policy: P): P => ({ ...policy, showComments: false });
  // A reply that nobody reads back on the page is a reply lost for its author (FRU-257), and so is a
  // verdict, which is a reply (FRU-294).
  const { reply: _reply, check: _check, ...noReply } = store;

  return {
    ...noReply,
    create: (note, client, policy, files) => store.create(note, client, quiet(policy), files),
    ...(store.createBatch === undefined
      ? {}
      : {
          createBatch: (notes, client, policy) =>
            (store.createBatch as NonNullable<NoteStore['createBatch']>)(notes, client, quiet(policy)),
        }),
    findForPage: (query, client, policy) => store.findForPage(query, client, quiet(policy)),
    findNote: (lookup, client, policy) => findNote(store, lookup, client, quiet(policy)),
    // FRU-605: a tracker keeps the new text of an edit in a reply, which nobody reads here.
    editsFor: (client, policy) => takesEdits(store, client, quiet(policy)),
  };
}

/** `own` is the worker's own store: a connector that only receives keeps its notes there. */
export type ConnectorStores = (connector: string, workspace: string | undefined, own: NoteStore) => Promise<NoteStore>;

/**
 * The store of a site whose connector is an address that receives (FRU-122).
 *
 * It is the worker's own store, and each note that is kept is also put in the queue of deliveries.
 *
 * WARNING: the note is kept first, and a queue that refuses the row does not fail the request. The
 * note exists, and a failure here would make the widget send it again and keep it twice. The cost
 * is a note that is kept and never sent, which is logged.
 */
function receivingStore(
  own: NoteStore,
  accounts: AccountStore,
  connector: string,
  now: () => number,
  /** FRU-624: whether this note is sent. A note it does not take is kept, and goes nowhere else. */
  takes: (note: Note) => boolean = () => true,
): NoteStore {
  // A receiver takes no verdict (FRU-294), and no reply here: `createConnectorStores` gives an address
  // the reply of the own store back (FRU-660). An edit and a withdrawal are kept here, and the address
  // is told by `note.edited` and `note.withdrawn` (FRU-605).
  const { reply: _reply, check: _check, ...noReply } = own;
  /**
   * Queues what the author did to a note already sent (FRU-605), ids only. The site is the one the
   * route found the note in; with none, the id of the note could not be read back by `/mcp`, and
   * nothing is queued. As for a note, the change is kept first, and a queue that refuses the row is
   * logged: the author is answered, and a failure would make them do it twice.
   */
  const tell = async (
    event: NoteEvent,
    target: ReplyTarget,
    of: { note: Note; identifier: string },
    client: ClientConfig | undefined,
  ): Promise<void> => {
    const site = target.clientId ?? of.note.client?.id;
    if (site === undefined || site === '') {
      console.error(`[fruitback] ${event} was kept with no site, and not queued`, of.identifier);

      return;
    }
    try {
      await accounts.enqueueDelivery(
        connector,
        noteEventBody(event, {
          workspace: client?.workspace ?? '',
          site,
          ...(client?.origins?.[0] === undefined ? {} : { origin: client.origins[0] }),
          identifier: of.identifier,
          note: of.note.id,
          at: now(),
        }),
        now(),
        event,
      );
    } catch (error) {
      console.error(`[fruitback] ${event} was kept and not queued`, of.identifier, error);
    }
  };

  return {
    ...noReply,
    ...(own.edit === undefined
      ? {}
      : {
          async edit(target, edit, client, policy) {
            const answer = await (own.edit as NonNullable<NoteStore['edit']>)(target, edit, client, policy);
            if (typeof answer === 'object') await tell('note.edited', target, edit, client);

            return answer;
          },
        }),
    ...(own.move === undefined
      ? {}
      : {
          async move(target, move, client, policy) {
            const answer = await (own.move as NonNullable<NoteStore['move']>)(target, move, client, policy);
            if (typeof answer === 'object') await tell('note.moved', target, move, client);

            return answer;
          },
        }),
    ...(own.withdraw === undefined
      ? {}
      : {
          async withdraw(target, withdrawal, client, policy) {
            const answer = await (own.withdraw as NonNullable<NoteStore['withdraw']>)(
              target,
              withdrawal,
              client,
              policy,
            );
            if (typeof answer === 'object') await tell('note.withdrawn', target, withdrawal, client);

            return answer;
          },
        }),
    // FRU-331: the files of a note travel with its delivery, by the addresses of short life that each
    // attempt signs (`deliverDue`). The worker's own store takes none: the files never stay with it.
    attachments: true,
    async create(note, client, policy, files = []) {
      const created = await own.create(note, client, policy);
      const ids = files.map((file) => file.id);
      // The worker's own store keeps no file: a note that is not sent loses its files now.
      if (!takes(note))
        return files.length === 0 ? created : { ...created, files: { sent: [], lost: ids, waiting: [] } };
      try {
        await accounts.enqueueDelivery(
          connector,
          deliveryBody({
            workspace: client?.workspace ?? '',
            site: {
              id: note.client?.id ?? '',
              ...(client?.origins?.[0] === undefined ? {} : { origin: client.origins[0] }),
            },
            identifier: created.identifier,
            note,
            ...(files.length === 0
              ? {}
              : {
                  attachments: files.map((file) => ({
                    id: file.id,
                    name: file.name,
                    type: file.type,
                    size: file.content.byteLength,
                  })),
                }),
          }),
          now(),
        );
      } catch (error) {
        console.error('[fruitback] a note was kept and its delivery was not queued', created.identifier, error);

        // No delivery carries the files: they are lost, and the worker removes them now.
        return { ...created, files: { sent: [], lost: ids, waiting: [] } };
      }

      return { ...created, files: { sent: [], lost: [], waiting: ids } };
    },
  };
}

/**
 * The store of a connector, built for the request that asks for it, from the row as it is now.
 *
 * **Nothing is kept between two requests** (FRU-102). A map of the stores was here, and a map of
 * these maps in `app.ts`, by the object of the accounts. A request makes a new object of the
 * accounts, so the second map never found anything: each request built its store, and the comment
 * said the opposite. A cache that worked would hold the key of each tracker in the clear for the
 * life of the process, a connector that was removed included. The key is opened at each request, the
 * store of Linear holds no state, and a key that changes or a connector that goes is read at once.
 * A connector whose store costs something to build must bring its own cache, with a way out.
 *
 * WARNING: the workspace of the client is compared with the workspace of the connector. A site must
 * not write through the key of another team, whatever its row says.
 */
export function createConnectorStores(
  accounts: AccountStore,
  secretsKey: string | undefined,
  now: () => number = Date.now,
  oauth?: LinearOAuth,
  /**
   * Whether a delivery can carry the address of a file on this worker (FRU-331): it has a public
   * address and a key to sign with. Without them an address that receives takes no file.
   */
  {
    filesReachable = false,
    githubApp,
    trackerApps,
    trackerHttp,
  }: {
    filesReachable?: boolean;
    /** The GitHub App of the worker (FRU-359), for a `github` connector. It holds the tokens of the process. */
    githubApp?: GithubApp;
    /** The applications of OAuth of the plugins (FRU-621), to refresh a token with. */
    trackerApps?: TrackerApps;
    /** What a plugin calls its service with. A test hands over its own. */
    trackerHttp?: Http;
  } = {},
): ConnectorStores {
  return async (connector, workspace, own) => {
    const kept = await accounts.sealedKey(connector);
    if (kept === undefined || kept.workspaceId !== workspace)
      throw new StoreError('The connector of this site is gone');
    // FRU-624: a plugin that receives (Slack) keeps the note in the worker's own store, as an address
    // does. Its credential is opened for its setting only (which notes go); the key is for the loop.
    const receiver = isPluginKind(kept.kind) ? pluginOf(kept.kind)?.receiver : undefined;
    let takes: ((note: Note) => boolean) | undefined;
    if (receiver !== undefined) {
      // The setting is read from the credential, opened here with the key of the server. It is never
      // refreshed here: a receiver connects by a token.
      const plain = secretsKey === undefined ? undefined : open(kept.sealed, secretsKey);
      const credential = plain === undefined ? undefined : readTrackerCredential(plain);
      // WARNING: the note is kept whatever its credential says (review of #871). A setting that cannot
      // be read is the default of the plugin: for Slack, verified notes only, so a note of a visitor
      // is never queued for a channel that may have said « verified only ».
      takes = (note) => receiver.takes(note, credential ?? { via: 'token', token: '', extra: {} });
      // Only a credential that this key really does not open makes the connector need attention: it
      // must be connected again. A server with no key says nothing here, as a REST address does not.
      // Written once: a connector that already says it is not written again at each note (review of #871).
      if (secretsKey !== undefined && credential === undefined) {
        const said = (await accounts.connectors(workspace).catch(() => [])).find((each) => each.id === connector);
        if (said?.attention?.reason !== 'key-refused') {
          console.error('[fruitback] the credential of a connector that receives does not open', connector);
          await accounts.noteConnector(connector, 'key-refused', now()).catch((failure: unknown) => {
            console.error('[fruitback] the state of a connector was not kept', connector, failure);
          });
        }
      }
    }
    // Nothing is opened to keep a note and queue it: the key is for the loop that sends.
    if (kept.kind === 'rest' || takes !== undefined) {
      const told = receivingStore(own, accounts, connector, now, takes);
      // FRU-624: a plugin that receives (Slack) posted a copy of the note, and takes no edit and no
      // withdrawal of it: `note.edited` and `note.withdrawn` carry ids only, which a channel cannot
      // read, and the copy stays in the channel. The note keeps its text.
      const {
        edit: _edit,
        editsFor: _editsFor,
        withdraw: _withdraw,
        withdrawalsFor: _withdrawalsFor,
        ...noEdit
      } = told;
      // FRU-660: an address takes a reply, kept in the worker's own store, whose transaction queues
      // `note.replied` for it: the thread is read from the worker, and the address is told. A workspace
      // that hides the replies of this connector takes none (FRU-102). Slack takes none: a channel
      // keeps its copy, and cannot read an id.
      let receiving: NoteStore = noEdit;
      if (takes === undefined) {
        const replies = kept.settings.showComments && own.reply !== undefined;
        receiving = replies ? { ...told, reply: own.reply as NonNullable<NoteStore['reply']> } : told;
      }
      // FRU-750: the capture by default of an address or a channel, which takes files as links or posts.
      // Only where the files reach it: a store that takes no file says no capture (`NoteStore.capture`).
      if (filesReachable) {
        return kept.settings.capture === undefined ? receiving : { ...receiving, capture: kept.settings.capture };
      }
      // Takes no file, and never queues one: the route refuses files before it (`409`), and a call
      // that would still bring some sends the note alone, with no file said to wait (raised in review).
      const { attachments: _files, ...noFiles } = receiving;

      return { ...noFiles, create: (note, client, policy) => receiving.create(note, client, policy) };
    }

    // FRU-594: a routine is what a trigger calls, never where a note goes. The console offers it as
    // no destination, and a row that names it anyway keeps no note.
    if (kept.kind === 'claude-routine') throw new StoreError('A Claude Code routine is not a place for notes');
    // FRU-596: nor is a Cursor agent.
    if (kept.kind === 'cursor-agent') throw new StoreError('A Cursor agent is not a place for notes');

    const held = { connector, workspace, sealed: kept.sealed, settings: kept.settings };
    const reach = { accounts, secretsKey, now, oauth, githubApp, trackerApps, trackerHttp };
    const store = isPluginKind(kept.kind)
      ? await pluginStore(kept.kind, held, reach)
      : await TRACKERS[kept.kind](held, reach);

    // FRU-745: a setting the tracker refused is kept on the connector, for « Action required ».
    const refused: ClientPolicy['settingRefused'] = async (place, setting, cause) => {
      console.error(`[fruitback] the tracker refused the setting ${setting} of ${connector} ${place}: ${cause}`);
      await accounts.noteSettingRefused(connector, place, setting, cause, now());
    };

    return delivering(withSettings(store, kept.settings, refused), accounts, connector, now);
  };
}

/**
 * The store of a tracker, with each note it takes kept as the last delivery of its connector
 * (FRU-714). A tracker takes a note in the request, so its answer is the delivery: an address takes
 * its notes later, from the queue, and `settleDelivery` keeps that moment.
 *
 * WARNING: this never rejects for the moment. The note is in the tracker: a failure here would make
 * the widget send it again, and the tracker would keep it twice.
 */
function delivering(store: NoteStore, accounts: AccountStore, connector: string, now: () => number): NoteStore {
  const arrived = async (): Promise<void> => {
    await accounts.noteDelivered(connector, now()).catch((failure: unknown) => {
      console.error('[fruitback] the last delivery of a connector was not kept', connector, failure);
    });
  };

  return {
    ...store,
    async create(note, client, policy, files) {
      const created = await store.create(note, client, policy, files);
      await arrived();

      return created;
    },
    ...(store.createBatch === undefined
      ? {}
      : {
          async createBatch(notes, client, policy, memory) {
            const answer = await (store.createBatch as NonNullable<NoteStore['createBatch']>)(
              notes,
              client,
              policy,
              memory,
            );
            await arrived();

            return answer;
          },
        }),
  };
}

/**
 * The worker's own store for a client with no destination, the connector's store for the others.
 *
 * With `tasks: 'off'` (FRU-651), a client with no destination gets the own store read-only: its
 * notes of before stay readable, and a new note, a status, an edit or a reply is refused. A
 * connector that only receives still keeps its notes in the own store: `connectors` gets `base`.
 * No status changes for any client: a status is a task.
 */
export function createRoutedStore(
  base: NoteStore,
  connectors: ConnectorStores,
  options: { tasks?: 'on' | 'off' } = {},
): NoteStore {
  const withoutDestination = options.tasks === 'off' ? readOnly(base) : base;
  const pick = (client: ClientConfig | undefined): Promise<NoteStore> =>
    client?.connector === undefined
      ? Promise.resolve(withoutDestination)
      : connectors(client.connector, client.workspace, base);

  return {
    name: base.name,
    ...(base.stages === undefined ? {} : { stages: base.stages }),
    // The stages of the tracker that answers for the client: GitHub says three, Linear says five, and
    // the store of the worker can be either (FRU-188). `stages` above stays for a caller with no client.
    // A store with no `stages` reports every stage, so the answer is never left to the worker's own.
    stagesFor: async (client) => (await pick(client)).stages ?? NOTE_STAGES,
    // The connector is in the key: two sites of one team in two workspaces must not share an entry.
    scope: (client) =>
      client?.connector === undefined ? base.scope(client) : `${client.connector}:${client.teamId ?? ''}`,
    create: async (note, client, policy, files) => (await pick(client)).create(note, client, policy, files),
    // FRU-331: the store of the site says whether it takes files. The worker's own store takes none.
    attachmentsFor: async (client) => takesAttachments(await pick(client), client),
    // FRU-750: the capture by default of the store of the site. The worker's own store sets none.
    captureFor: async (client) => captureDefault(await pick(client), client),
    // The store of the client decides how a batch is written: under a parent, or one note at a time.
    createBatch: async (notes, client, policy, memory) => createAll(await pick(client), notes, client, policy, memory),
    findForPage: async (query, client, policy) => (await pick(client)).findForPage(query, client, policy),
    // FRU-499: one row in the worker's own store; the page, in a tracker that has no read by id.
    findNote: async (lookup, client, policy) => findNote(await pick(client), lookup, client, policy),
    ...(base.forget === undefined ? {} : { forget: base.forget }),
    repliesFor: async (client) => takesReplies(await pick(client), client),
    checksFor: async (client) => takesChecks(await pick(client), client),
    // FRU-367: only the worker's own store sets the status of a note; a tracker keeps its own.
    // FRU-651: a status is a task: none changes here when the worker keeps no task, receivers included.
    statusesFor: async (client) => options.tasks !== 'off' && takesStatuses(await pick(client), client),
    // FRU-475, FRU-605: the worker's own store, an address (with `note.edited`), Linear and GitHub (a reply).
    editsFor: async (client, policy) => takesEdits(await pick(client), client, policy),
    // FRU-605: the worker's own store, an address (with `note.withdrawn`), Linear (canceled), GitHub (not planned).
    withdrawalsFor: async (client) => takesWithdrawals(await pick(client), client),
    // FRU-368: the states of the tracker of the client, for the statuses of its site.
    trackerStatesFor: async (client) => {
      const store = await pick(client);

      return store.trackerStates === undefined ? undefined : store.trackerStates(client);
    },
    async reply(target, reply, client, policy) {
      const store = await pick(client);
      if (store.reply === undefined) throw new StoreError('The store of this site takes no reply');

      return store.reply(target, reply, client, policy);
    },
    async check(target, check, client, policy) {
      const store = await pick(client);
      if (store.check === undefined) throw new StoreError('The store of this site takes no verdict');

      return store.check(target, check, client, policy);
    },
    async setStatus(target, status, client, whileOpen) {
      if (options.tasks === 'off') throw new StoreError('This server keeps no task: no status changes here');
      const store = await pick(client);
      if (store.setStatus === undefined) throw new StoreError('The store of this site takes no status');

      return store.setStatus(target, status, client, whileOpen);
    },
    async edit(target, edit, client, policy) {
      const store = await pick(client);
      if (store.edit === undefined) throw new StoreError('The store of this site takes no edit');

      return store.edit(target, edit, client, policy);
    },
    async move(target, move, client, policy) {
      const store = await pick(client);
      if (store.move === undefined) throw new StoreError('The store of this site takes no move');

      return store.move(target, move, client, policy);
    },
    async withdraw(target, withdrawal, client, policy) {
      const store = await pick(client);
      if (store.withdraw === undefined) throw new StoreError('The store of this site takes no withdrawal');

      return store.withdraw(target, withdrawal, client, policy);
    },
  };
}

/** The own store with its reads only (FRU-651). A write that has no method here is not offered. */
function readOnly(base: NoteStore): NoteStore {
  return {
    name: base.name,
    ...(base.stages === undefined ? {} : { stages: base.stages }),
    scope: (client) => base.scope(client),
    create: async () => {
      throw new NoDestination('This site has no destination, and this server keeps no task');
    },
    findForPage: (query, client, policy) => base.findForPage(query, client, policy),
    ...(base.findNote === undefined ? {} : { findNote: base.findNote.bind(base) }),
  };
}
