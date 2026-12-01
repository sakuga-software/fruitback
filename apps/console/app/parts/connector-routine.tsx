import { useCallback, useEffect, useState } from 'react';
import { type AgentSession, type Delivery, call } from '../api';
import { msg, t } from '../i18n';
import { writeProblemOf } from '../problems';
import { Button, LinkButton, Problem, SidePanel } from '../ui';
import { useLocale } from '../use-locale';
import { moment } from '../ago';
import { BlockTitle, Disconnect, KINDS, type PanelProps, repositoryOf, routineOf } from './connector-parts';
import { ReadProblem } from '../read-problem';

/** Where a team sets the routine up: the recipe of `docs/agents.md`. */
const ROUTINE_GUIDE = 'https://fruitback.com/agents.html#start-a-claude-code-routine';

/** Where a team sets a Cursor agent up: the recipe of `docs/agents.md` (FRU-596). */
const CURSOR_GUIDE = 'https://fruitback.com/agents.html#start-a-cursor-agent';

/**
 * Why a call did not start the agent: what the platform answered, or what stopped the request.
 * `answered` is the sentence of a status, which names the platform.
 */
function reasonOf(delivery: Delivery, answered: (status: number) => string): string {
  if (delivery.lastStatus !== undefined) return answered(delivery.lastStatus);
  if (delivery.lastError !== undefined) return t('No answer: {error}', { error: delivery.lastError });

  return t('Not sent yet');
}

/**
 * The words of the panel of a platform that a trigger calls (FRU-594, FRU-596). Each is a sentence
 * already translated, so the guard of the words reads each `msg` where it is written.
 */
type PlatformWords = {
  kind: 'claude-routine' | 'cursor-agent';
  detail: string;
  /** What to do when the platform refused its key or token (`key-refused`). */
  refused: string;
  /** What to do when the key may not start the agent (`key-lacks-access`). */
  lacks?: string;
  intro: string;
  guide: { href: string; label: string };
  title: string;
  none: string;
  started: string;
  open: string;
  failed: string;
  answered: (status: number) => string;
};

/**
 * The panel of a Claude Code routine (FRU-594): the sessions its calls started, each with its link,
 * and the calls that did not start it. A trigger of a site calls it (the page of the site, « Start an
 * agent »); no site sends its notes there.
 */
export function RoutinePanel(props: PanelProps) {
  useLocale();

  return (
    <PlatformPanel
      {...props}
      words={{
        kind: 'claude-routine',
        detail: t('Trigger {id}', { id: routineOf(props.connector) }),
        refused: t(
          'The routine refused its token. Generate a new token at claude.ai/code/routines, then connect the routine again.',
        ),
        intro: t(
          'The trigger of a site calls it when a note arrives. The call carries ids only: the routine reads the notes through the MCP server.',
        ),
        guide: { href: ROUTINE_GUIDE, label: t('Set up the routine') },
        title: t('Sessions'),
        none: t('No call started the routine yet.'),
        started: t('Session started'),
        open: t('Open the session'),
        failed: t('Calls that did not start it'),
        answered: (status) => t('The routine answered {status}', { status }),
      }}
    />
  );
}

/**
 * The panel of a Cursor agent (FRU-596): the agents its calls started, each with its link at
 * cursor.com, and the calls that did not start one. Fruitback does not follow the run: the API of
 * Cursor has no webhook at its end, and the link opens it.
 */
export function CursorPanel(props: PanelProps) {
  useLocale();

  return (
    <PlatformPanel
      {...props}
      words={{
        kind: 'cursor-agent',
        detail: t('Repository {name}', { name: repositoryOf(props.connector) }),
        refused: t('Cursor refused its API key. Make a new key in Cursor, then connect Cursor again.'),
        lacks: t(
          'The API key of Cursor may not start this agent: check its plan, its scope and that its account reads the repository.',
        ),
        intro: t(
          'The trigger of a site calls it when a note arrives. The call carries ids only, and a key that reads the notes of that call for one hour.',
        ),
        guide: { href: CURSOR_GUIDE, label: t('Set up the Cursor agent') },
        title: t('Agents'),
        none: t('No call started an agent yet.'),
        started: t('Agent started'),
        open: t('Open the agent'),
        failed: t('Calls that did not start one'),
        answered: (status) => t('Cursor answered {status}', { status }),
      }}
    />
  );
}

/** The panel of a platform that a trigger calls: what its calls started, and the calls that did not. */
function PlatformPanel({
  id,
  base,
  connector,
  manages,
  onChanged,
  onRemoved,
  words,
}: PanelProps & { words: PlatformWords }) {
  useLocale();
  const [read, setRead] = useState<{ deliveries: Delivery[]; sessions: AgentSession[] } | undefined | 'failed'>();
  const [problem, setProblem] = useState<string | undefined>();

  const load = useCallback(async () => {
    const listed = await call<{ deliveries: Delivery[]; sessions?: AgentSession[] }>(
      'GET',
      `${base}/connectors/${connector.id}/deliveries`,
    );
    // No list is not an empty list: a worker that did not answer must not read as « nothing started ».
    setRead(listed.ok ? { deliveries: listed.data.deliveries, sessions: listed.data.sessions ?? [] } : 'failed');
  }, [base, connector.id]);

  useEffect(() => void load(), [load]);

  async function retry(delivery: Delivery) {
    setProblem(undefined);
    const asked = await call('POST', `${base}/connectors/${connector.id}/deliveries/${delivery.id}/retry`);
    if (!asked.ok) setProblem(writeProblemOf(asked, msg('The new attempt was not started. Try again.')));
    await load();
    await onChanged();
  }

  async function disconnect() {
    const removed = await call('DELETE', `${base}/connectors/${connector.id}`);
    if (removed.ok) return onRemoved();
    setProblem(writeProblemOf(removed, msg('This connector is still connected. Try again.')));
  }

  const listed = typeof read === 'object' ? read : undefined;

  return (
    <SidePanel
      id={id}
      flush
      title={t(KINDS[words.kind].name)}
      detail={words.detail}
      {...(manages
        ? {
            foot: (
              <Disconnect
                label={t('Disconnect {source}', { source: t(KINDS[words.kind].name) })}
                confirmLabel={t('Disconnect {source}', {
                  source: words.kind === 'claude-routine' ? routineOf(connector) : repositoryOf(connector),
                })}
                consequence={t('The triggers that call it stop, and the calls that waited are not sent.')}
                onConfirm={() => void disconnect()}
              />
            ),
          }
        : {})}
    >
      {connector.attention?.reason === 'key-refused' ? <Problem>{words.refused}</Problem> : null}
      {connector.attention?.reason === 'key-lacks-access' && words.lacks !== undefined ? (
        <Problem>{words.lacks}</Problem>
      ) : null}
      {/* FRU-627: `/fire` answered 404. The token is no help: the trigger itself is gone. */}
      {connector.attention?.reason === 'routine-gone' ? (
        <Problem>
          {t(
            'Since {when}, claude.ai says that this routine or its API trigger is gone, and the calls do not start it. Add an API trigger to a routine at claude.ai/code/routines, connect it here and choose it on the sites, then disconnect this one.',
            { when: moment(connector.attention.since) },
          )}
        </Problem>
      ) : null}
      <p className="text-hint text-muted">
        {words.intro}{' '}
        <LinkButton space="inline" href={words.guide.href} newTab>
          {words.guide.label}
        </LinkButton>
      </p>

      {read === 'failed' ? (
        <p className="text-small text-muted">
          {t('This list did not load.')} <ReadProblem alone />
        </p>
      ) : null}

      <section className="flex flex-col gap-[8px]" data-sessions>
        <BlockTitle>{words.title}</BlockTitle>
        {listed?.sessions.length === 0 ? <p className="text-small text-muted">{words.none}</p> : null}
        <ul className="flex flex-col">
          {(listed?.sessions ?? []).map((session) => (
            <li key={session.id} className="border-b border-line py-[8px] text-small" data-session>
              <span className="block font-semibold">{words.started}</span>
              <span className="block text-hint text-muted">
                {session.identifiers.join(', ')} · {moment(session.startedAt)}
              </span>
              <LinkButton space="inline" href={session.url} newTab>
                {words.open}
              </LinkButton>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-[8px]" data-deliveries>
        <BlockTitle>{words.failed}</BlockTitle>
        {listed?.deliveries.length === 0 ? <p className="text-small text-muted">{t('Every call arrived.')}</p> : null}
        <ul className="flex flex-col">
          {(listed?.deliveries ?? []).map((delivery) => (
            <li key={delivery.id} className="border-b border-line py-[8px] text-small">
              <span className="block font-semibold">{reasonOf(delivery, words.answered)}</span>
              <span className="block text-hint text-muted">
                {t('Written {when}', { when: moment(delivery.createdAt) })} ·{' '}
                {delivery.attempts === 1 ? t('1 attempt') : t('{count} attempts', { count: delivery.attempts })}
              </span>
              <span className="block text-hint text-muted">
                {delivery.nextAt === undefined
                  ? t('Fruitback stopped trying.')
                  : t('Next attempt {when}', { when: moment(delivery.nextAt) })}
              </span>
              {manages ? (
                <Button tone="outline" size="small" className="mt-[8px]" onClick={() => void retry(delivery)}>
                  {t('Try now')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {problem === undefined ? null : <Problem>{t(problem)}</Problem>}
      </section>
    </SidePanel>
  );
}
