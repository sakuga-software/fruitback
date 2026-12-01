import type { ConsoleApiContext, TrackerContext } from './console-api.ts';
import { json } from './http.ts';
import { readJsonObject } from './bounded-body.ts';
import {
  type Account,
  type AccountStore,
  type Action,
  type Connector,
  type ConnectorAttention,
  type ConnectorSettings,
  isAgentPlatform,
  workspaceName,
} from './accounts.ts';
import {
  CAPABILITIES,
  type DestinationSetting,
  type PlaceOptions,
  type TrackerPerson,
  placeKey,
  readSettingsPatch,
} from './destination-settings.ts';
import { noteConnectorCall } from './connector-health.ts';
import {
  type GithubApp,
  GithubInstallationGone,
  type ListedRepositories,
  listGithubAssignees,
  listGithubOptions,
  openInstallation,
  readGithubRepository,
} from './github-connector.ts';
import { githubAppTicket } from './github-app-flow.ts';
import {
  LinearKeyForbidden,
  LinearKeyRefused,
  MAX_TEAM_SEARCH,
  listLinearMembers,
  listLinearOptions,
  listLinearStates,
  readLinearTeams,
  readLinearViewer,
} from './linear.ts';
import { isAcceptableSecret, newSecret, parseTargetUrl, sealTarget, targetLabel } from './rest-connector.ts';
import { OAUTH_LABEL_PREFIX, linearAuthorization, linearTicket, revokeLinear } from './linear-oauth.ts';
import { isAcceptableToken, parseFireUrl, routineLabel, sealRoutine } from './claude-routine.ts';
import { cursorLabel, isAcceptableCursorKey, parseRepository, parseStartingRef, sealCursor } from './cursor-agent.ts';
import { seal } from './secrets.ts';
import { StoreError, type TrackerState } from './store.ts';
import { COMPLETED } from './trackers/asana.ts';
import { pluginOf } from './trackers/index.ts';
import { isPluginKind } from './trackers/kinds.ts';
import {
  accessOf,
  askPlugin,
  connectPlugin,
  disconnectPlugin,
  listPluginPlaces,
  pluginOffers,
  readOf,
  startPluginOAuth,
} from './trackers/routes.ts';

/**
 * FRU-746: the states a note can arrive in at a place of a plugin, as its tracker lists them now: the
 * statuses of a Jira project or of a ClickUp list, the sections of an Asana project. « Completed » of
 * Asana is no section. `undefined`: the kind takes no status of arrival.
 */
async function arrivalStates(
  context: ConsoleApiContext,
  connector: { id: string; kind: Connector['kind']; sealed: string },
  place: string,
): Promise<TrackerState[] | undefined> {
  const plugin = pluginOf(connector.kind);
  if (plugin === undefined || !CAPABILITIES[connector.kind].includes('state')) return undefined;
  const store = plugin.store(accessOf(context, plugin, connector.id, connector.sealed), { connector: connector.id });
  const read = store.trackerStates;
  if (read === undefined) return undefined;
  const states = await askPlugin(context, connector.id, () =>
    readOf(plugin, () => read({ teamId: place, connector: connector.id })),
  );

  return connector.kind === 'asana' ? states.filter((each) => each.id !== COMPLETED) : states;
}

/**
 * The connectors of a workspace in the console (FRU-507): list, add, name, remove, their deliveries,
 * their settings and states, and the teams or repositories to choose a destination from. Out of
 * `console-api.ts`, which checks the caller, the role and a suspended workspace before it calls
 * `handleConnectors`. `askLinear` and `listRepositories` serve the sites of `console-api.ts` too.
 */

const CONNECTORS_UNAVAILABLE = { error: 'connectors-unavailable' } as const;

/** Whether a workspace can connect Linear with OAuth here: the application, a key to seal with, an address. */
function linearOAuthReady(context: ConsoleApiContext): boolean {
  return context.linearOAuth !== undefined && context.secretsKey !== undefined && context.publicUrl !== undefined;
}

/** Whether a workspace can install the GitHub App here: the App, a key to seal with, an address, a Kv. */
function githubAppReady(context: ConsoleApiContext): boolean {
  return (
    context.githubApp !== undefined &&
    context.secretsKey !== undefined &&
    context.publicUrl !== undefined &&
    context.kv !== undefined
  );
}

function connectorView(connector: Connector): {
  id: string;
  kind: string;
  label: string;
  name?: string;
  createdAt: string;
  attention?: ConnectorAttention;
  settings: ConnectorSettings;
  capabilities: readonly DestinationSetting[];
} {
  return {
    id: connector.id,
    kind: connector.kind,
    label: connector.label,
    // Absent for a connector nobody named (FRU-404): the console then names it by its kind.
    ...(connector.name === undefined ? {} : { name: connector.name }),
    createdAt: connector.createdAt,
    settings: connector.settings,
    // FRU-743: what the panel « Settings » of each of its places can show. Empty: it has no panel.
    capabilities: CAPABILITIES[connector.kind],
    // Absent for a connector that works: the console draws « Needs attention » from this field only.
    ...(connector.attention === undefined ? {} : { attention: connector.attention }),
  };
}

/**
 * The health of a connector in the list (FRU-714), for the table of the Connectors screen and the
 * count of the bar:
 *
 * - `failing`: its deliveries that did not arrive yet, tried again or given up. A tracker has none: it
 *   takes a note in the request, or refuses it there, and the widget keeps the text.
 * - `notes`: the notes that went to it. Absent when the index of the notes did not answer.
 * - `lastDeliveredAt`: when the last send to it arrived. Absent: none arrived yet.
 */
type ConnectorHealth = { failing: number; notes?: number; lastDeliveredAt?: string };

/**
 * The health of each connector of a workspace: two grouped reads, the deliveries that wait and the
 * notes by connector, beside the read of the list. `undefined`: the deliveries did not answer, and
 * the console then reads them by connector, as before. A note index that does not answer costs
 * `notes` only.
 */
async function healthOf(
  context: ConsoleApiContext,
  workspace: string,
): Promise<((connector: Connector) => ConnectorHealth) | undefined> {
  const [waiting, notes] = await Promise.all([
    context.accounts.waitingDeliveries(workspace).catch((error: unknown) => {
      console.error('[fruitback] the deliveries that wait did not answer', error);

      return undefined;
    }),
    context.noteIndex?.byConnector(workspace).catch((error: unknown) => {
      console.error('[fruitback] the index of the notes did not answer', error);

      return undefined;
    }),
  ]);
  if (waiting === undefined) return undefined;

  return (connector) => ({
    failing: waiting.get(connector.id) ?? 0,
    ...(notes === undefined ? {} : { notes: notes.get(connector.id) ?? 0 }),
    ...(connector.deliveredAt === undefined ? {} : { lastDeliveredAt: connector.deliveredAt }),
  });
}

/**
 * A call to the Linear of a connector, with its stored key. What Linear answers is noted on the
 * connector, as for a note (FRU-102): a refusal makes it « Needs attention », and an answer ends it.
 */
export async function askLinear<T>(
  context: TrackerContext,
  connector: string,
  sealed: string,
  ask: (authorization: string) => Promise<T>,
): Promise<T> {
  const moment = context.now;
  const clock = moment === undefined ? undefined : () => moment;
  try {
    // A key goes as it is. A token of OAuth near its end is refreshed first.
    const authorization = await linearAuthorization(connector, sealed, {
      accounts: context.accounts,
      secretsKey: context.secretsKey,
      oauth: context.linearOAuth,
    });
    const answer = await ask(authorization);
    await noteConnectorCall(context.accounts, connector, undefined, clock);

    return answer;
  } catch (error) {
    await noteConnectorCall(context.accounts, connector, error, clock);
    throw error;
  }
}

/**
 * The repositories of the installation of a `github` connector (FRU-361). An installation that GitHub
 * does not know makes the connector need attention, as a note does (FRU-359).
 *
 * A list that GitHub answers ends only a `connection-ended`: it says that the installation exists,
 * and nothing of the repository of each destination.
 */
export async function listRepositories(
  context: TrackerContext,
  workspace: string,
  connector: string,
  sealed: string,
): Promise<ListedRepositories> {
  const moment = context.now;
  const clock = moment === undefined ? undefined : () => moment;
  const app = context.githubApp as GithubApp;
  let repositories: ListedRepositories;
  try {
    repositories = await app.repositories(openInstallation(sealed, context.secretsKey));
  } catch (error) {
    await noteConnectorCall(context.accounts, connector, error, clock);
    throw error;
  }
  const held = await context.accounts.connectors(workspace);
  if (held.find((each) => each.id === connector)?.attention?.reason === 'connection-ended') {
    await noteConnectorCall(context.accounts, connector, undefined, clock);
  }

  return repositories;
}

/**
 * The place `key` of a connector, as a site of the workspace sends to it, or `undefined`: no site of
 * the workspace sends there through this connector (FRU-747). The tracker is asked about such a place
 * only: a workspace cannot read the people of a team or a repository it does not send to.
 */
async function sentPlace(
  accounts: Pick<AccountStore, 'sites'>,
  workspace: string,
  connector: string,
  key: string,
): Promise<{ teamId: string; projectId?: string } | undefined> {
  for (const site of await accounts.sites(workspace)) {
    for (const place of site.destinations) {
      if (place.connector !== connector || place.teamId === undefined) continue;
      if (placeKey(place.teamId, place.projectId) !== key) continue;
      // FRU-749: the project too, for the milestones of a Linear place.
      return { teamId: place.teamId, ...(place.projectId === undefined ? {} : { projectId: place.projectId }) };
    }
  }

  return undefined;
}

/**
 * What a place offers for its labels, its priority and its milestone, read from the tracker now
 * (FRU-749): Linear (the labels of its team, the priorities, the milestones of its project), GitHub
 * (the labels and the open milestones of the repository), and what the plugin of another kind lists.
 * `undefined`: this worker cannot ask.
 */
async function optionsOf(
  context: ConsoleApiContext,
  connector: string,
  kept: { kind: Connector['kind']; sealed: string },
  place: { teamId: string; projectId?: string },
): Promise<PlaceOptions | undefined> {
  if (context.secretsKey === undefined) return undefined;
  if (kept.kind === 'linear') {
    return askLinear(context, connector, kept.sealed, (authorization) =>
      listLinearOptions(authorization, place.teamId, place.projectId),
    );
  }
  if (kept.kind === 'github') {
    if (context.githubApp === undefined) return undefined;
    try {
      return await listGithubOptions(
        context.githubApp,
        openInstallation(kept.sealed, context.secretsKey),
        place.teamId,
      );
    } catch (error) {
      // A repository the installation no longer covers makes the connector need attention, as a note does.
      const moment = context.now;
      await noteConnectorCall(context.accounts, connector, error, moment === undefined ? undefined : () => moment);
      throw error;
    }
  }
  const plugin = pluginOf(kept.kind);
  const options = plugin?.options;
  if (plugin === undefined || options === undefined) return undefined;
  const access = accessOf(context, plugin, connector, kept.sealed);

  return askPlugin(context, connector, () => readOf(plugin, () => options.call(plugin, access, place.teamId)));
}

/** FRU-749: the first label, priority or milestone of `settings` that `options` does not list, as a refusal. */
function unknownOption(
  settings: { labels?: readonly string[]; priority?: string; milestone?: string },
  options: PlaceOptions,
): { error: string; [field: string]: string } | undefined {
  const has = (list: PlaceOptions['labels'], id: string) => (list ?? []).some((each) => each.id === id);
  const label = settings.labels?.find((id) => !has(options.labels, id));
  if (label !== undefined) return { error: 'unknown-label', label };
  if (settings.priority !== undefined && !has(options.priorities, settings.priority)) {
    return { error: 'unknown-priority', priority: settings.priority };
  }
  if (settings.milestone !== undefined && !has(options.milestones, settings.milestone)) {
    return { error: 'unknown-milestone', milestone: settings.milestone };
  }

  return undefined;
}

/**
 * The people an issue of the team or repository `teamId` can be assigned to, read from the tracker now
 * (FRU-747): the members of a Linear team, the assignable people of a GitHub repository, the members
 * of a GitLab project, and what the plugin of another kind lists. `undefined`: this worker cannot ask.
 */
async function peopleOf(
  context: ConsoleApiContext,
  connector: string,
  kept: { kind: Connector['kind']; sealed: string },
  teamId: string,
): Promise<TrackerPerson[] | undefined> {
  if (context.secretsKey === undefined) return undefined;
  if (kept.kind === 'linear') {
    return askLinear(context, connector, kept.sealed, (authorization) => listLinearMembers(authorization, teamId));
  }
  if (kept.kind === 'github') {
    if (context.githubApp === undefined) return undefined;
    try {
      return await listGithubAssignees(context.githubApp, openInstallation(kept.sealed, context.secretsKey), teamId);
    } catch (error) {
      // A repository the installation no longer covers makes the connector need attention, as a note does.
      const moment = context.now;
      await noteConnectorCall(context.accounts, connector, error, moment === undefined ? undefined : () => moment);
      throw error;
    }
  }
  const plugin = pluginOf(kept.kind);
  const people = plugin?.people;
  if (plugin === undefined || people === undefined) return undefined;
  const access = accessOf(context, plugin, connector, kept.sealed);

  return askPlugin(context, connector, () => readOf(plugin, () => people.call(plugin, access, teamId)));
}

/**
 * The routes of the connectors of a workspace, under its path in the console (FRU-507): out of
 * `handleConsoleApi`, which keeps the caller, the role and the guard of a suspended workspace, and
 * calls this after them. `undefined`: the path is no route of a connector.
 */
export async function handleConnectors(
  rest: string,
  request: Request,
  {
    context,
    workspaceId,
    account,
    allowed,
    forbidden,
    headers,
  }: {
    context: ConsoleApiContext;
    workspaceId: string;
    account: Account;
    allowed: (action: Action) => boolean;
    forbidden: () => Response;
    headers: Record<string, string>;
  },
): Promise<Response | undefined> {
  if (rest === '/connectors') {
    if (request.method === 'GET') {
      if (!allowed('see-tracker')) return forbidden();
      // FRU-714: the health with the list, read at the same time. `see-tracker` reads every site of
      // the workspace, so a count of the whole workspace says nothing a guest may not know: a guest
      // is refused above.
      const [connectors, health] = await Promise.all([
        context.accounts.connectors(workspaceId as string),
        healthOf(context, workspaceId as string),
      ]);

      return json(
        200,
        {
          connectors: connectors.map((connector) => ({
            ...connectorView(connector),
            ...(health === undefined ? {} : { health: health(connector) }),
          })),
          available: context.secretsKey !== undefined,
          // The console offers « Connect with Linear » only where the worker can do it.
          linearOAuth: linearOAuthReady(context),
          // The console offers « Install the GitHub App » only where the worker can do it (FRU-360).
          githubApp: githubAppReady(context),
          // FRU-621: the connectors of a plugin this build has, and how each one connects here.
          trackers: pluginOffers(context),
        },
        headers,
      );
    }
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);

    const body = await readJsonObject(request);
    // FRU-621: a connector of a plugin, by the token a person typed.
    if (body !== undefined && isPluginKind(body.kind)) {
      return connectPlugin(body, workspaceId as string, context, headers, connectorView);
    }
    if (body?.kind === 'rest') {
      // FRU-122: an address that receives each note. Nothing is asked of it now: it is called when a
      // note is written, and the console shows a delivery that did not arrive.
      const url = parseTargetUrl(body.url);
      if (url === undefined) return json(400, { error: 'invalid-address' }, headers);
      const given = typeof body.secret === 'string' && body.secret !== '' ? body.secret : undefined;
      if (given !== undefined && !isAcceptableSecret(given)) return json(400, { error: 'invalid-secret' }, headers);
      const secret = given ?? newSecret();
      const connector = await context.accounts.addConnector(workspaceId as string, {
        kind: 'rest',
        label: targetLabel(url),
        sealed: sealTarget({ url, secret }, context.secretsKey),
      });

      // A secret the worker made is answered here, once. No route answers it again.
      return json(201, { ...connectorView(connector), ...(given === undefined ? { secret } : {}) }, headers);
    }
    if (body?.kind === 'claude-routine') {
      // FRU-594: the Fire URL and the token of a Claude Code routine. Only the `/fire` of a routine on
      // api.anthropic.com is taken, and the token is sealed and never answered again. Nothing is
      // asked of Anthropic now: a call would start a run. The first call says whether the token works.
      const url = parseFireUrl(body.url);
      if (url === undefined) return json(400, { error: 'invalid-fire-url' }, headers);
      const token = typeof body.token === 'string' ? body.token.trim() : undefined;
      if (!isAcceptableToken(token)) return json(400, { error: 'invalid-token' }, headers);
      const connector = await context.accounts.addConnector(workspaceId as string, {
        kind: 'claude-routine',
        label: routineLabel(url),
        sealed: sealRoutine({ url, token }, context.secretsKey),
      });

      return json(201, connectorView(connector), headers);
    }
    if (body?.kind === 'cursor-agent') {
      // FRU-596: an API key of Cursor, the repository and its branch. Nothing is asked of Cursor now:
      // a call would start an agent. The first call says whether the key works. The member who
      // connects it is kept with the key: the key of each run does no more than this member.
      const repository = parseRepository(body.repository);
      if (repository === undefined) return json(400, { error: 'invalid-repository' }, headers);
      const startingRef = parseStartingRef(body.startingRef);
      if (startingRef === undefined) return json(400, { error: 'invalid-starting-ref' }, headers);
      const cursorKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;
      if (!isAcceptableCursorKey(cursorKey)) return json(400, { error: 'invalid-api-key' }, headers);
      if (body.reply !== undefined && typeof body.reply !== 'boolean') {
        return json(400, { error: 'invalid-reply' }, headers);
      }
      const connector = await context.accounts.addConnector(workspaceId as string, {
        kind: 'cursor-agent',
        label: cursorLabel(repository),
        sealed: sealCursor(
          {
            apiKey: cursorKey,
            repository,
            ...(startingRef === null ? {} : { startingRef }),
            reply: body.reply === true,
            account: account.id,
          },
          context.secretsKey,
        ),
      });

      return json(201, connectorView(connector), headers);
    }
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    if (body?.kind !== 'linear' || apiKey === '') return json(400, { error: 'invalid-connector' }, headers);

    // Asked before anything is kept: a key the tracker refuses is never stored.
    let viewer: string;
    try {
      viewer = (await readLinearViewer(apiKey)).viewer;
    } catch (error) {
      // Only a refusal of the key is the person's to fix. A Linear that is down answers `502`, and
      // the key is not kept either way.
      if (error instanceof LinearKeyRefused) return json(400, { error: 'key-refused' }, headers);
      if (error instanceof LinearKeyForbidden) return json(400, { error: 'key-lacks-access' }, headers);
      if (error instanceof StoreError) return json(502, { error: 'store-unavailable' }, headers);
      throw error;
    }
    const connector = await context.accounts.addConnector(workspaceId as string, {
      kind: 'linear',
      label: viewer === '' ? 'Linear' : `Linear · ${viewer}`,
      sealed: seal(apiKey, context.secretsKey),
    });

    return json(201, connectorView(connector), headers);
  }

  // FRU-134: where the browser goes to connect Linear with OAuth. The console sends it there.
  if (rest === '/connectors/linear/oauth') {
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    if (!linearOAuthReady(context) || context.kv === undefined || context.publicUrl === undefined) {
      return json(404, CONNECTORS_UNAVAILABLE, headers);
    }
    const from = await setupSiteOf(request, workspaceId as string, context.accounts);
    if (from === 'unknown') return json(404, { error: 'site-not-found' }, headers);
    const url = await linearTicket(
      { kv: context.kv, publicUrl: context.publicUrl },
      { workspace: workspaceId as string, account: account.id, ...from },
    );

    return json(201, { url }, headers);
  }

  // FRU-633: where the browser goes to give a Linear connector made with OAuth a new pair of tokens. The
  // connector keeps its id, so its sites keep their places and it keeps its settings.
  const again = /^\/connectors\/([A-Za-z0-9_-]+)\/reconnect$/.exec(rest);
  if (again !== null) {
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    if (!linearOAuthReady(context) || context.kv === undefined || context.publicUrl === undefined) {
      return json(404, CONNECTORS_UNAVAILABLE, headers);
    }
    const id = again[1] as string;
    const held = (await context.accounts.connectors(workspaceId as string)).find((each) => each.id === id);
    if (held === undefined || held.kind !== 'linear' || !held.label.startsWith(OAUTH_LABEL_PREFIX)) {
      return json(404, { error: 'not-found' }, headers);
    }
    const url = await linearTicket(
      { kv: context.kv, publicUrl: context.publicUrl },
      { workspace: workspaceId as string, account: account.id, connector: id },
    );

    return json(201, { url }, headers);
  }

  // FRU-621: where the browser goes to connect the service of a plugin by OAuth.
  const viaPlugin = /^\/connectors\/([a-z]+)\/oauth$/.exec(rest);
  if (viaPlugin !== null && isPluginKind(viaPlugin[1])) {
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();

    return startPluginOAuth(viaPlugin[1], { workspace: workspaceId as string, account: account.id }, context, headers);
  }

  // FRU-621: the places of a connector of a plugin, for the person who chooses a destination.
  const placed = /^\/connectors\/([A-Za-z0-9_-]+)\/places$/.exec(rest);
  if (placed !== null) {
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-sites')) return forbidden();

    return listPluginPlaces(request, placed[1] as string, workspaceId as string, context, headers);
  }

  // FRU-360: where the browser goes to install the GitHub App. The console sends it there.
  if (rest === '/connectors/github/start') {
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    if (!githubAppReady(context) || context.kv === undefined || context.publicUrl === undefined) {
      return json(404, CONNECTORS_UNAVAILABLE, headers);
    }
    const from = await setupSiteOf(request, workspaceId as string, context.accounts);
    if (from === 'unknown') return json(404, { error: 'site-not-found' }, headers);
    const url = await githubAppTicket(
      { kv: context.kv, publicUrl: context.publicUrl },
      { workspace: workspaceId as string, account: account.id, ...from },
    );

    return json(201, { url }, headers);
  }

  // The deliveries of a receiving connector that did not arrive, and a new attempt (FRU-122).
  const late = /^\/connectors\/([A-Za-z0-9_-]+)\/deliveries(?:\/([A-Za-z0-9_-]+)\/retry)?$/.exec(rest);
  if (late !== null) {
    const id = late[1] as string;
    if (late[2] === undefined) {
      if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
      if (!allowed('see-tracker')) return forbidden();
      const kept = await context.accounts.sealedKey(id);
      if (kept === undefined || kept.workspaceId !== workspaceId) return json(404, { error: 'not-found' }, headers);

      const pending = await context.accounts.deliveries(workspaceId as string, id);
      // FRU-594: a routine says the sessions its calls started, beside the calls that did not arrive.
      // FRU-596: a Cursor connector says the agents its calls started, the same way.
      if (isAgentPlatform(kept.kind)) {
        return json(
          200,
          { deliveries: pending, sessions: await context.accounts.agentSessions(workspaceId as string, id) },
          headers,
        );
      }

      return json(200, { deliveries: pending }, headers);
    }
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-sites')) return forbidden();
    const due = await context.accounts.retryDelivery(workspaceId as string, id, late[2], context.now ?? Date.now());

    return due ? new Response(null, { status: 204, headers }) : json(404, { error: 'not-found' }, headers);
  }

  // What a workspace sets on a connector and its places (FRU-102, FRU-743), for every kind: each kind
  // takes the settings of `CAPABILITIES` and no other. The states are a Linear's only.
  const settingsPath = /^\/connectors\/([A-Za-z0-9_-]+)\/settings$/.exec(rest);
  if (settingsPath !== null) {
    const id = settingsPath[1] as string;
    if (request.method !== 'GET' && request.method !== 'POST') {
      return json(405, { error: 'method-not-allowed' }, headers);
    }
    if (!allowed('manage-workspace')) return forbidden();
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace answers like one that does not exist.
    if (kept === undefined || kept.workspaceId !== workspaceId) return json(404, { error: 'not-found' }, headers);
    const capabilities = CAPABILITIES[kept.kind];
    if (request.method === 'GET') return json(200, { settings: kept.settings, capabilities }, headers);

    const read = readSettingsPatch(await readJsonObject(request), kept.kind);
    if ('error' in read) return json(400, read, headers);
    // FRU-745: the state of a Linear place is one of the states of its team, read from Linear now: the
    // list the console offers is the list the worker accepts.
    const asked = Object.entries(read.patch.places ?? {}).flatMap(([place, settings]) =>
      settings?.state === undefined ? [] : [{ team: place.split('/')[0] as string, state: settings.state }],
    );
    if (kept.kind === 'linear' && asked.length > 0) {
      if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
      const states = await askLinear(context, id, kept.sealed, (authorization) =>
        listLinearStates(authorization, [...new Set(asked.map((each) => each.team))]),
      );
      const unknown = asked.find(
        (each) => !states.some((state) => state.id === each.state && state.teamId === each.team),
      );
      if (unknown !== undefined) return json(400, { error: 'unknown-state', state: unknown.state }, headers);
    }
    // FRU-746: the state of a place of Jira, ClickUp or Asana, against the place a site sends to under
    // that key, read now. A key no site sends to has no state to check, and is refused.
    if (isPluginKind(kept.kind) && asked.length > 0) {
      if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
      // Each team is read once, whatever the number of keys that name it (review of #1031, #9140cc).
      const statesOfTeam = new Map<string, ReturnType<typeof arrivalStates>>();
      for (const [key, settings] of Object.entries(read.patch.places ?? {})) {
        if (settings?.state === undefined) continue;
        const team = (await sentPlace(context.accounts, workspaceId as string, id, key))?.teamId;
        if (team !== undefined && !statesOfTeam.has(team)) {
          statesOfTeam.set(team, arrivalStates(context, { id, kind: kept.kind, sealed: kept.sealed }, team));
        }
        const states = team === undefined ? [] : await statesOfTeam.get(team);
        if (!states?.some((state) => state.id === settings.state)) {
          return json(400, { error: 'unknown-state', state: settings.state }, headers);
        }
      }
    }
    // FRU-747: the assignee of a place is one of the people the tracker lists for it now, as the panel
    // offers them. A place no site of the workspace sends to has nobody. Each team is asked once. A
    // tracker that does not answer throws its `StoreError`: the save is `502`, and keeps nothing.
    const listed = new Map<string, Promise<TrackerPerson[] | undefined>>();
    for (const [place, settings] of Object.entries(read.patch.places ?? {})) {
      const assignee = settings?.assignee;
      if (assignee === undefined) continue;
      const sent = await sentPlace(context.accounts, workspaceId as string, id, place);
      if (sent !== undefined && !listed.has(sent.teamId)) {
        listed.set(sent.teamId, peopleOf(context, id, kept, sent.teamId));
      }
      const people = sent === undefined ? [] : await listed.get(sent.teamId);
      if (people === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
      if (!people.some((person) => person.id === assignee)) {
        return json(400, { error: 'unknown-assignee', assignee }, headers);
      }
    }
    // FRU-749: the labels, the priority and the milestone of a place are among what the tracker lists
    // for it now, as the panel offers them. A place no site of the workspace sends to offers nothing.
    for (const [key, settings] of Object.entries(read.patch.places ?? {})) {
      if (settings === null) continue;
      if ((settings.labels?.length ?? 0) === 0 && settings.priority === undefined && settings.milestone === undefined) {
        continue;
      }
      const sent = await sentPlace(context.accounts, workspaceId as string, id, key);
      const options = sent === undefined ? {} : await optionsOf(context, id, kept, sent);
      if (options === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
      const unknown = unknownOption(settings, options);
      if (unknown !== undefined) return json(400, unknown, headers);
    }
    const set = await context.accounts.setConnectorSettings(workspaceId as string, id, read.patch);
    if (set === 'not-found') return json(404, { error: 'not-found' }, headers);
    if (set === 'too-many-places') return json(400, { error: 'too-many-places' }, headers);

    return json(200, { settings: set, capabilities }, headers);
  }

  // FRU-747: the people of one place of a connector, for its assignee: the list the panel offers is
  // the list the worker accepts on save.
  const peoplePath = /^\/connectors\/([A-Za-z0-9_-]+)\/people$/.exec(rest);
  if (peoplePath !== null) {
    const id = peoplePath[1] as string;
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace answers like one that does not exist, and so does one whose
    // kind takes no assignee.
    if (kept === undefined || kept.workspaceId !== workspaceId || !CAPABILITIES[kept.kind].includes('assignee')) {
      return json(404, { error: 'not-found' }, headers);
    }
    const key = new URL(request.url).searchParams.get('place') ?? '';
    const sent = key === '' ? undefined : await sentPlace(context.accounts, workspaceId as string, id, key);
    if (sent === undefined) return json(404, { error: 'not-found' }, headers);
    const people = await peopleOf(context, id, kept, sent.teamId);
    if (people === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);

    return json(200, { people }, headers);
  }

  // FRU-749: the labels, the priorities and the milestones of one place of a connector: the lists the
  // panel offers are the lists the worker accepts on save.
  const optionsPath = /^\/connectors\/([A-Za-z0-9_-]+)\/options$/.exec(rest);
  if (optionsPath !== null) {
    const id = optionsPath[1] as string;
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace answers like one that does not exist, and so does one whose
    // kind takes none of the three.
    const takes = kept === undefined ? [] : CAPABILITIES[kept.kind];
    if (
      kept === undefined ||
      kept.workspaceId !== workspaceId ||
      !takes.some((setting) => setting === 'labels' || setting === 'priority' || setting === 'milestone')
    ) {
      return json(404, { error: 'not-found' }, headers);
    }
    const key = new URL(request.url).searchParams.get('place') ?? '';
    const sent = key === '' ? undefined : await sentPlace(context.accounts, workspaceId as string, id, key);
    if (sent === undefined) return json(404, { error: 'not-found' }, headers);
    const options = await optionsOf(context, id, kept, sent);
    if (options === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);

    // Only the lists of what the kind takes: a Linear place with no project has no milestone to offer.
    return json(
      200,
      {
        ...(takes.includes('labels') ? { labels: options.labels ?? [] } : {}),
        ...(takes.includes('priority') ? { priorities: options.priorities ?? [] } : {}),
        ...(takes.includes('milestone') ? { milestones: options.milestones ?? [] } : {}),
      },
      headers,
    );
  }

  const tuned = /^\/connectors\/([A-Za-z0-9_-]+)\/states$/.exec(rest);
  if (tuned !== null) {
    const id = tuned[1] as string;
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-workspace')) return forbidden();
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace answers like one that does not exist, and so does one of a
    // kind with no status of arrival.
    if (kept === undefined || kept.workspaceId !== workspaceId || !CAPABILITIES[kept.kind].includes('state')) {
      return json(404, { error: 'not-found' }, headers);
    }
    if (kept.kind !== 'linear') {
      // FRU-746: the states of the one place of a plugin that `?place=<key>` names, among the places
      // the sites of this workspace send to: one read of the tracker, as the panel of a place asks.
      const asked = new URL(request.url).searchParams.get('place');
      if (asked === null) return json(400, { error: 'place-required' }, headers);
      if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
      const team = (await sentPlace(context.accounts, workspaceId as string, id, asked))?.teamId;
      const read =
        team === undefined ? [] : await arrivalStates(context, { id, kind: kept.kind, sealed: kept.sealed }, team);

      return json(
        200,
        { states: (read ?? []).map((state) => ({ ...state, teamId: team })), settings: kept.settings },
        headers,
      );
    }

    // The states of the teams the sites of this workspace send to through this connector: those are
    // the states a pin can have. A team nobody sends to is not asked.
    if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
    const teams = [
      ...new Set(
        (await context.accounts.sites(workspaceId as string)).flatMap((site) =>
          site.destinations.flatMap((place) =>
            place.connector === id && place.teamId !== undefined ? [place.teamId] : [],
          ),
        ),
      ),
    ];
    const states = await askLinear(context, id, kept.sealed, (authorization) => listLinearStates(authorization, teams));

    return json(200, { states, settings: kept.settings }, headers);
  }

  // FRU-361: the repositories of a `github` connector, for the person who chooses a destination.
  const listed = /^\/connectors\/([A-Za-z0-9_-]+)\/repositories$/.exec(rest);
  if (listed !== null) {
    const id = listed[1] as string;
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-sites')) return forbidden();
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace, or of another kind, answers like one that does not exist.
    if (kept === undefined || kept.workspaceId !== workspaceId || kept.kind !== 'github') {
      return json(404, { error: 'not-found' }, headers);
    }
    if (context.githubApp === undefined || context.secretsKey === undefined) {
      return json(404, CONNECTORS_UNAVAILABLE, headers);
    }

    // FRU-500: one repository by its name, for one past the list. `undefined`: the installation does
    // not cover it, or no such repository exists, which the console says the same way.
    const name = new URL(request.url).searchParams.get('name');
    if (name !== null) {
      const wanted = readGithubRepository(name);
      if (wanted === undefined) return json(400, { error: 'invalid-repository' }, headers);
      let found: Awaited<ReturnType<GithubApp['repository']>>;
      try {
        found = await (context.githubApp as GithubApp).repository(
          openInstallation(kept.sealed, context.secretsKey),
          wanted,
        );
      } catch (error) {
        // An installation that is gone makes the connector need attention, as the list does.
        const moment = context.now;
        await noteConnectorCall(context.accounts, id, error, moment === undefined ? undefined : () => moment);
        // The console says what to do about it, where a GitHub that is down is « try again ».
        if (error instanceof GithubInstallationGone) return json(502, { error: 'connection-ended' }, headers);
        throw error;
      }

      return found === undefined
        ? json(404, { error: 'repository-not-found' }, headers)
        : json(200, { repository: found }, headers);
    }

    return json(200, await listRepositories(context, workspaceId as string, id, kept.sealed), headers);
  }

  const connector = /^\/connectors\/([A-Za-z0-9_-]+)(\/teams)?$/.exec(rest);
  if (connector !== null) {
    const id = connector[1] as string;
    if (connector[2] === undefined && request.method === 'POST') {
      // FRU-404: the name a workspace gives its connector, so that two of one kind read apart. `null`
      // or an empty name takes it away. The rule of a name is the one of a workspace.
      if (!allowed('manage-workspace')) return forbidden();
      const given = (await readJsonObject(request))?.name;
      const cleared = given === null || (typeof given === 'string' && given.trim() === '');
      const name = cleared ? undefined : workspaceName(given);
      if (!cleared && name === undefined) return json(400, { error: 'invalid-name' }, headers);
      const renamed = await context.accounts.renameConnector(workspaceId as string, id, name);
      if (!renamed) return json(404, { error: 'not-found' }, headers);
      const kept = (await context.accounts.connectors(workspaceId as string)).find((each) => each.id === id);

      return kept === undefined ? json(404, { error: 'not-found' }, headers) : json(200, connectorView(kept), headers);
    }
    if (connector[2] === undefined) {
      if (request.method !== 'DELETE') return json(405, { error: 'method-not-allowed' }, headers);
      if (!allowed('manage-workspace')) return forbidden();
      // A token of OAuth is revoked at Linear after the connector goes, if no other connector holds
      // its pair (FRU-633). Linear's answer changes nothing: the connector goes.
      const leaving = await context.accounts.sealedKey(id);
      const removed = await context.accounts.removeConnector(workspaceId as string, id);
      if (removed && leaving?.kind === 'linear' && leaving.workspaceId === workspaceId) {
        await revokeLinear(leaving.sealed, context.secretsKey, context.accounts);
      }
      // FRU-621: the service of a plugin forgets its token, best effort, as Linear's.
      if (removed && leaving !== undefined && leaving.workspaceId === workspaceId && isPluginKind(leaving.kind)) {
        await disconnectPlugin(context, id, leaving.sealed, leaving.kind);
      }

      return removed ? new Response(null, { status: 204, headers }) : json(404, { error: 'not-found' }, headers);
    }

    // The teams the key reaches, for the person who chooses a destination: a page of them, and the
    // ones whose name holds `q` (FRU-501). `after` is the `next` of the page before.
    if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
    if (!allowed('manage-sites')) return forbidden();
    if (context.secretsKey === undefined) return json(404, CONNECTORS_UNAVAILABLE, headers);
    const kept = await context.accounts.sealedKey(id);
    // A connector of another workspace answers like one that does not exist.
    if (kept === undefined || kept.workspaceId !== workspaceId) return json(404, { error: 'not-found' }, headers);
    // An address that only receives has no team to choose.
    if (kept.kind !== 'linear') return json(404, { error: 'not-found' }, headers);
    // This read is a call to the tracker like a note is, so what Linear answers is noted too
    // (FRU-102): somebody who opens the panel of a connector that Linear refuses sees it at once.
    const asked = new URL(request.url).searchParams;
    const search = asked.get('q')?.trim() ?? '';
    const after = asked.get('after') ?? undefined;
    if (search.length > MAX_TEAM_SEARCH || (after !== undefined && (after === '' || after.length > 200))) {
      return json(400, { error: 'invalid-query' }, headers);
    }
    const page = await askLinear(context, id, kept.sealed, (authorization) =>
      readLinearTeams(authorization, {
        ...(search === '' ? {} : { search }),
        ...(after === undefined ? {} : { after }),
      }),
    );

    return json(200, page, headers);
  }

  return undefined;
}

/**
 * The site of the setup that starts a connection (FRU-753): `{ site }` in the body, a site of this
 * workspace. The connection becomes its destination at the callback, which checks it again. No body,
 * or no `site`: a connection of « Connectors », which changes no site. `unknown`: a site that is not
 * of this workspace, which starts nothing.
 */
async function setupSiteOf(
  request: Request,
  workspace: string,
  accounts: Pick<AccountStore, 'site'>,
): Promise<{ site?: string } | 'unknown'> {
  const site = (await readJsonObject(request))?.site;
  if (site === undefined) return {};
  if (typeof site !== 'string' || site === '') return 'unknown';

  return (await accounts.site(workspace, site)) === undefined ? 'unknown' : { site };
}
