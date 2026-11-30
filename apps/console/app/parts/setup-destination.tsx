import { useEffect, useState } from 'react';
import {
  type Connector,
  type Destination,
  type Me,
  type Site,
  type Workspace,
  call,
  placesOf,
  setPlaces,
  workspaceAddress,
} from '../api';
import { msg, t } from '../i18n';
import { failureOf } from '../problems';
import { LinkButton, Pick, Problem } from '../ui';
import { useLocale } from '../use-locale';
import { GITHUB_RETURNS, LINEAR_RETURNS } from './connector-returns';

/**
 * « Where the notes go », at step 3 of the setup (FRU-753, decisions 2 and 3 of FRU-664 in
 * `docs/decisions/onboarding.md`): keep them in Fruitback, the choice of a first site, or send them
 * to Linear or to GitHub. A press on a tracker starts its connection there, for this site: the worker
 * sends the person back to the setup, and writes the place itself when the tracker answers one team
 * or one repository. With several, this block shows them in one list, and the choice writes it.
 *
 * Only the trackers that this Fruitback can connect in one move are drawn: Linear with OAuth, and the
 * GitHub App. A worker that keeps no notes (`FRUITBACK_TASKS=off`) has no « Keep them in Fruitback »,
 * and asks for a destination. A read that fails draws nothing: the setup goes on without the block,
 * and the site keeps its notes as before.
 */

type Kind = 'fruitback' | 'linear' | 'github';

/** What the worker said on the way back to the setup: `connected`, or the word of a failure. */
export type ConnectorReturn = { kind: 'linear' | 'github'; word: string; connector?: string };

/** The way back of a connection, read once from the address of the setup. */
export function connectorReturnOf(search: URLSearchParams): ConnectorReturn | undefined {
  const connector = search.get('connector') ?? undefined;
  const connected = search.get('connected');
  if (connected === 'linear' || connected === 'github') {
    return { kind: connected, word: 'connected', ...(connector === undefined ? {} : { connector }) };
  }
  for (const kind of ['linear', 'github'] as const) {
    const word = search.get(kind);
    if (word !== null && word !== '') return { kind, word };
  }

  return undefined;
}

/** The keys of the address that the way back adds, which the setup takes away once it read them. */
export const RETURN_KEYS = ['connected', 'connector', 'linear', 'github'] as const;

type Read = {
  connectors: Connector[];
  linear: boolean;
  github: boolean;
  /** `false`: the worker keeps no notes, so the site needs a destination. */
  tasks: boolean;
};

/** A place to choose, after a connection that reached several. */
type Option = { value: string; label: string; detail: string };

/** More places than this: the list stops, and the tab « Destinations » of the site has them all. */
const LISTED = 20;

const START_PROBLEM = msg('The connection did not start. Try again.');
const WRITE_PROBLEM = msg('Where the notes go was not saved. Try again.');

export function WhereNotesGo({
  workspace,
  site,
  returned,
}: {
  workspace: Workspace;
  site: Site;
  returned?: ConnectorReturn | undefined;
}) {
  useLocale();
  const base = `/console/workspaces/${workspace.id}`;
  const [read, setRead] = useState<Read | 'failed' | undefined>();
  const [places, setPlacesNow] = useState<readonly Destination[]>(() => placesOf(site));
  const [options, setOptions] = useState<{ connector: string; kind: 'linear' | 'github'; list: Option[] }>();
  const [busy, setBusy] = useState(false);
  // A choice written here answers the way back: the list it asked for does not open again (Kentō, finding 9f91c1).
  const [answered, setAnswered] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(() =>
    returned === undefined || returned.word === 'connected'
      ? undefined
      : ((returned.kind === 'linear' ? LINEAR_RETURNS : GITHUB_RETURNS)[returned.word] ??
        (returned.kind === 'linear' ? LINEAR_RETURNS.failed : GITHUB_RETURNS.failed)),
  );

  useEffect(() => {
    let live = true;
    void Promise.all([
      call<{ connectors: Connector[]; linearOAuth?: boolean; githubApp?: boolean }>(
        'GET',
        `${base}/connectors`,
        undefined,
        { quiet: true },
      ),
      call<Me & { tasks?: boolean }>('GET', '/console/me', undefined, { quiet: true }),
    ]).then(([connectors, me]) => {
      if (!live) return;
      if (!connectors.ok || !Array.isArray(connectors.data?.connectors)) return setRead('failed');
      setRead({
        connectors: connectors.data.connectors,
        linear: connectors.data.linearOAuth === true,
        github: connectors.data.githubApp === true,
        tasks: !(me.ok && me.data.tasks === false),
      });
    });

    return () => {
      live = false;
    };
  }, [base]);

  // Back from a connection that reached several teams or repositories: the list, to choose one.
  const pending =
    !answered &&
    returned?.word === 'connected' &&
    returned.connector !== undefined &&
    !places.some((place) => place.connector === returned.connector)
      ? returned
      : undefined;
  useEffect(() => {
    if (pending?.connector === undefined) return;
    const connector = pending.connector;
    let live = true;
    const listed =
      pending.kind === 'linear'
        ? call<{ teams: { id: string; name: string; key: string }[] }>(
            'GET',
            `${base}/connectors/${connector}/teams`,
            undefined,
            { quiet: true },
          ).then((answer) =>
            answer.ok
              ? answer.data.teams.map((team) => ({
                  value: team.id,
                  label: team.name,
                  detail: t('Team {key} of Linear', { key: team.key }),
                }))
              : undefined,
          )
        : call<{ repositories: { fullName: string; private: boolean }[] }>(
            'GET',
            `${base}/connectors/${connector}/repositories`,
            undefined,
            { quiet: true },
          ).then((answer) =>
            answer.ok
              ? answer.data.repositories.map((repository) => ({
                  value: repository.fullName,
                  label: repository.fullName,
                  detail: repository.private
                    ? t('A private repository')
                    : t('A public repository: its issues are public'),
                }))
              : undefined,
          );
    void listed.then((list) => {
      if (!live) return;
      if (list === undefined) return setProblem(failureOf({ status: 0 }));
      setOptions({ connector, kind: pending.kind, list });
    });

    return () => {
      live = false;
    };
  }, [base, pending?.connector, pending?.kind]);

  if (read === undefined) return null;
  // A read that failed draws no choice, but a way back that failed still says why (Kentō, finding
  // 2d7dd9): the person learns that nothing was connected.
  if (read === 'failed') {
    return problem === undefined ? null : (
      <div className="mt-6">
        <Problem>{t(problem)}</Problem>
      </div>
    );
  }
  const tools: Kind[] = [...(read.linear ? (['linear'] as const) : []), ...(read.github ? (['github'] as const) : [])];
  // Nothing to choose: no tracker to connect in one move, and the notes stay in Fruitback.
  if (tools.length === 0 && read.tasks) return null;

  const [first] = places;
  const firstKind = read.connectors.find((each) => each.id === first?.connector)?.kind;
  // A place of another kind (an address, a plugin) checks no card: it was chosen elsewhere.
  let chosen: Kind | '' = '';
  if (first === undefined) chosen = read.tasks ? 'fruitback' : '';
  else if (firstKind === 'linear' || firstKind === 'github') chosen = firstKind;
  // Back from a connection that reached several: its tracker is the choice, and the list says where.
  if (options !== undefined) chosen = options.kind;
  const placeLine = (kind: Kind) => {
    if (options?.kind === kind) return t('Choose the place below.');

    return chosen === kind && first?.label !== undefined
      ? t('Notes go to {place}.', { place: first.label })
      : undefined;
  };

  async function start(kind: 'linear' | 'github') {
    setBusy(true);
    setProblem(undefined);
    const path = kind === 'linear' ? `${base}/connectors/linear/oauth` : `${base}/connectors/github/start`;
    const started = await call<{ url: string }>('POST', path, { site: site.id }, { quiet: true });
    if (started.ok) return window.location.assign(started.data.url);
    setBusy(false);
    setProblem(START_PROBLEM);
  }

  async function write(next: readonly Destination[]) {
    if (read === undefined || read === 'failed') return;
    setBusy(true);
    setProblem(undefined);
    const written = await setPlaces(base, site, next, read.connectors);
    setBusy(false);
    if (!written.ok) return setProblem(WRITE_PROBLEM);
    setAnswered(true);
    setPlacesNow(next);
    setOptions(undefined);
  }

  const choose = (kind: Kind | '') => {
    if (busy || kind === '' || kind === chosen) return;
    if (kind === 'fruitback') return void write([]);
    void start(kind);
  };

  const cards = [
    ...(read.tasks
      ? [
          {
            value: 'fruitback' as Kind | '',
            label: t('Keep them in Fruitback'),
            detail: t('They wait in this workspace. Send them to a tracker later, if you like.'),
          },
        ]
      : []),
    ...(read.linear
      ? [
          {
            value: 'linear' as Kind | '',
            label: t('Send to Linear'),
            detail: placeLine('linear') ?? t('An issue in a team. Linear asks you to allow Fruitback.'),
          },
        ]
      : []),
    ...(read.github
      ? [
          {
            value: 'github' as Kind | '',
            label: t('Send to GitHub'),
            detail: placeLine('github') ?? t('An issue in a repository. GitHub asks you to install the App.'),
          },
        ]
      : []),
  ];

  return (
    <div className="mt-6 flex flex-col gap-3">
      <Pick label={t('Where the notes go')} value={chosen} onChange={choose} options={cards} />
      {read.tasks || first !== undefined ? null : (
        <p className="text-small text-muted">
          {t('This Fruitback keeps no notes itself: choose where they go before the first note.')}
        </p>
      )}
      {options === undefined ? null : (
        <OptionsOf
          kind={options.kind}
          list={options.list}
          site={site}
          workspace={workspace}
          onChoose={(value) => {
            const named = options.list.find((each) => each.value === value)?.label ?? value;
            // The label as the worker writes it (`labelled`): the next read of the site says the same.
            const label = `${options.kind === 'linear' ? 'Linear' : 'GitHub'} · ${named}`;
            void write([{ connector: options.connector, teamId: value, label }]);
          }}
        />
      )}
      {problem === undefined ? null : <Problem>{t(problem)}</Problem>}
    </div>
  );
}

/** One list of the teams, or of the repositories, that a connection reached: a press writes the place. */
function OptionsOf({
  kind,
  list,
  site,
  workspace,
  onChoose,
}: {
  kind: 'linear' | 'github';
  list: Option[];
  site: Site;
  workspace: Workspace;
  onChoose: (value: string) => void;
}) {
  useLocale();
  const shown = list.slice(0, LISTED);

  return (
    <div className="flex flex-col gap-2">
      <Pick
        label={kind === 'linear' ? t('Choose the team of Linear') : t('Choose the repository')}
        value=""
        onChange={onChoose}
        options={shown}
      />
      {list.length > LISTED ? (
        <p className="text-small text-muted">
          {list.length - LISTED === 1
            ? t('1 more is in the tab « Destinations » of the site.')
            : t('{count} more are in the tab « Destinations » of the site.', { count: list.length - LISTED })}{' '}
          <LinkButton space="inline" to={`/w/${workspaceAddress(workspace)}/sites/${site.id}/destinations`}>
            {t('Open it')}
          </LinkButton>
        </p>
      ) : null}
    </div>
  );
}
