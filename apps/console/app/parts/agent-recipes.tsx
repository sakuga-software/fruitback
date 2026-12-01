import { type ReactNode, useEffect, useId, useState } from 'react';
import {
  API,
  type AgentMoment,
  type AgentTrigger,
  type Connector,
  type Site,
  type Workspace,
  agentTrigger,
  setAgentTrigger,
  workspaceAddress,
} from '../api';
import {
  type CalledKind,
  GITHUB_WORKFLOW,
  RECIPE_IDS,
  ROUTINE_PROMPT,
  type RecipeId,
  calledOf,
  connectorToCall,
  mcpAddress,
  replacedBy,
  trackerOf,
} from '../agent-recipes';
import { ConnectorLogo } from '../connector-logos';
import type { MarkedKind } from '../connector-marks';
import { msg, t } from '../i18n';
import { type Listed, known } from '../listed';
import { copyText, problemOf } from '../problems';
import { ReadProblem } from '../read-problem';
import { siteName } from '../site-address';
import { Button, Chip, Choice, Dialog, DialogFoot, LinkButton, Pick, Problem, Snippet } from '../ui';
import { useLocale } from '../use-locale';
import { AddRoutine, useCursorForm } from './connector-add';
import { KEY_PROBLEMS, KINDS, connectorName, repositoryOf, routineOf, shortHost } from './connector-parts';

/**
 * How a step names a connector a site calls: a routine by its trigger, a Cursor agent by its
 * repository, an address by its host.
 */
function calledName(each: Connector): string {
  let place = shortHost(each);
  if (each.kind === 'claude-routine') place = routineOf(each);
  if (each.kind === 'cursor-agent') place = repositoryOf(each);

  return `${connectorName(each)} · ${place}`;
}

/**
 * « Start an agent », a section of the screen « Connectors » after the catalogue (FRU-593, the board
 * `design/agent-recipes/`): a card for each recipe, and the recipe in a dialog, every step on one
 * page. A recipe with a connector (the Claude Code routine, FRU-594; a Cursor agent, FRU-596 and
 * FRU-770) connects it and turns the trigger of a site on (FRU-468) with the routes that exist. A recipe with no code (FRU-595) has no field: its
 * steps, what to copy, and the guide. No secret goes to Fruitback there.
 *
 * For an owner or an admin (decision 5 of `agents.md`): the screen draws it for them alone, and the
 * worker refuses each of its writes to anybody else.
 */

/** A card of the section: what the board draws for each recipe. */
type Recipe = {
  id: RecipeId;
  mark: MarkedKind;
  name: string;
  line: string;
  badge: string;
  /**
   * Its steps in `docs/agents.md`. Each names a heading of the guide in full, so `docs-site.test.ts`
   * finds it and fails when the heading changes.
   */
  guide: string;
};

const RECIPES: Readonly<Record<RecipeId, Recipe>> = {
  'claude-routine': {
    id: 'claude-routine',
    mark: 'claude-routine',
    name: msg('Claude Code'),
    line: msg('A note of a known person starts a Claude Code session that opens a pull request.'),
    // A research preview at Anthropic (agents.md, « The platforms »).
    badge: msg('Beta at the provider'),
    guide: 'https://fruitback.com/agents.html#start-a-claude-code-routine',
  },
  'cursor-agent': {
    id: 'cursor-agent',
    mark: 'cursor-agent',
    name: msg('Cursor'),
    line: msg('A note of a known person starts a Cursor Cloud Agent that opens a pull request.'),
    // The API of Cloud Agents is a public beta at Cursor (agents.md, « The platforms »).
    badge: msg('Beta at the provider'),
    guide: 'https://fruitback.com/agents.html#start-a-cursor-agent',
  },
  'linear-agent': {
    id: 'linear-agent',
    mark: 'linear',
    name: msg('An agent of Linear'),
    line: msg('Each note becomes a Linear issue. Delegate it to an agent your Linear workspace installed.'),
    badge: msg('No code'),
    guide: 'https://fruitback.com/agents.html#delegate-to-an-agent-of-linear',
  },
  'github-actions': {
    id: 'github-actions',
    mark: 'github',
    name: msg('Claude Code in GitHub Actions'),
    line: msg('Each note becomes a GitHub issue, and a workflow of your repository opens a pull request for it.'),
    badge: msg('No code'),
    guide: 'https://fruitback.com/agents.html#claude-code-in-github-actions-on-the-issue-of-a-note',
  },
};

/** The id of the title of the section. */
const TITLE = 'recipes-title';

type Props = {
  workspace: Workspace;
  /** The connectors of the workspace, as the screen read them. */
  connectors: readonly Connector[];
  sites: Listed<Site>;
  /** The worker can keep a secret (`FRUITBACK_SECRETS_KEY`): a routine can be connected. */
  available: boolean;
  /** How the screen connects a tracker, or why it cannot: the offer of its tile in the catalogue. */
  trackers: Readonly<Record<'linear' | 'github', { connect: () => void } | { why: string }>>;
  /** A routine was connected from a recipe: the screen reads its list again. */
  onAdded: () => void;
};

export function AgentRecipes(props: Props) {
  useLocale();
  const [open, setOpen] = useState<RecipeId | undefined>();
  const recipe = open === undefined ? undefined : RECIPES[open];

  return (
    <section aria-labelledby={TITLE} className="flex flex-col gap-[10px]" data-recipes>
      <div className="flex flex-col gap-[2px]">
        <h2 id={TITLE} className="text-body leading-auto font-semibold">
          {t('Start an agent')}
        </h2>
        <p className="max-w-[720px] text-hint text-muted">
          {t(
            'A recipe is a guided way to an agent of your team: the agent works on the notes, and opens a pull request for review. Fruitback calls no model.',
          )}
        </p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-[12px]">
        {RECIPE_IDS.map((id) => (
          <Card key={id} recipe={RECIPES[id]} onOpen={() => setOpen(id)} />
        ))}
      </ul>
      <Dialog
        open={recipe !== undefined}
        onClose={() => setOpen(undefined)}
        title={recipe === undefined ? '' : t(recipe.name)}
        closeLabel={t('Close')}
        framed
        className="sm:max-w-[760px]"
      >
        {recipe === undefined ? null : <Steps recipe={recipe} {...props} onClose={() => setOpen(undefined)} />}
      </Dialog>
    </section>
  );
}

/** A card: the logo, the name and its badge, one sentence, and « Open the recipe ». */
function Card({ recipe, onOpen }: { recipe: Recipe; onOpen: () => void }) {
  useLocale();

  return (
    <li
      className="flex min-w-0 flex-col gap-[12px] rounded-card border border-line bg-surface p-[16px]"
      data-recipe={recipe.id}
    >
      <span className="flex items-start gap-[12px]">
        <ConnectorLogo kind={recipe.mark} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-[8px] gap-y-[4px]">
            <span className="text-body leading-auto font-semibold">{t(recipe.name)}</span>
            <Chip>{t(recipe.badge)}</Chip>
          </span>
          <span className="mt-[2px] block text-hint leading-auto text-muted">{t(recipe.line)}</span>
        </span>
      </span>
      <div className="mt-auto">
        <Button tone="outline" onClick={onOpen} label={t('Open the recipe: {name}', { name: t(recipe.name) })}>
          {t('Open the recipe')}
        </Button>
      </div>
    </li>
  );
}

/** The steps of a recipe, numbered, on one page; the guide in its foot. */
function Steps({ recipe, onClose, ...props }: Props & { recipe: Recipe; onClose: () => void }) {
  useLocale();
  const tracker = trackerOf(recipe.id);

  return (
    <>
      <div className="flex flex-col gap-[4px] border-b border-line px-[20px] py-[12px]">
        <span className="flex flex-wrap items-center gap-[8px]">
          <ConnectorLogo kind={recipe.mark} size="row" />
          <Chip>{t(recipe.badge)}</Chip>
        </span>
        <p className="text-hint text-muted">{t(recipe.line)}</p>
      </div>
      <ol className="flex flex-col px-[20px]" data-steps>
        {tracker !== undefined ? <NoCodeSteps id={recipe.id} tracker={tracker} {...props} onClose={onClose} /> : null}
        {recipe.id === 'claude-routine' ? <RoutineSteps {...props} /> : null}
        {recipe.id === 'cursor-agent' ? <CursorSteps {...props} /> : null}
      </ol>
      {tracker === undefined ? null : (
        <p className="px-[20px] pb-[12px] text-hint text-muted">{t('No field here: no secret goes to Fruitback.')}</p>
      )}
      <DialogFoot>
        <LinkButton href={recipe.guide} newTab>
          {t('The whole recipe, in the guide')}
        </LinkButton>
      </DialogFoot>
    </>
  );
}

/** The disc of a step: ink while it is to do, green once done, dashed while it waits for another. */
const STEP_MARKS = {
  now: 'border-control text-ink',
  done: 'border-done bg-done text-on-ink',
  later: 'border-dashed border-control text-muted',
} as const;

/**
 * A step: its number, or a check once it is done, its title, and what it holds. A step that waits for
 * another says so, and its number is dashed. A screen reader hears « done » after a title.
 */
function Step({
  n,
  state,
  title,
  children,
}: {
  n: number;
  state: 'now' | 'done' | 'later';
  title: string;
  children: ReactNode;
}) {
  useLocale();
  const mark = STEP_MARKS[state];

  return (
    <li
      className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-[12px] border-b border-line py-[14px] last:border-b-0"
      data-step={n}
      data-state={state}
    >
      <span
        aria-hidden="true"
        className={`flex size-[24px] items-center justify-center rounded-pill border text-hint font-bold ${mark}`}
      >
        {state === 'done' ? <Check /> : n}
      </span>
      <div className="flex min-w-0 flex-col gap-[8px]">
        <h3 className={`mt-[2px] text-body leading-auto font-semibold ${state === 'later' ? 'text-muted' : ''}`}>
          {title}
          {state === 'done' ? <span className="sr-only"> ({t('done')})</span> : null}
        </h3>
        {children}
      </div>
    </li>
  );
}

function Check() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[14px]">
      <path
        d="M5 12.5l4.5 4.5L19 7.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A text to copy and its button: a copy that the browser refuses says to select it by hand. */
function Copied({ label, button, text, refused }: { label: string; button: string; text: string; refused: string }) {
  useLocale();
  const [copied, setCopied] = useState<'no' | 'yes' | 'refused'>('no');

  return (
    <>
      <Snippet label={label}>{text}</Snippet>
      <div className="flex flex-wrap items-center gap-[8px]">
        <Button
          tone="outline"
          onClick={() => void copyText(text).then((taken) => setCopied(taken ? 'yes' : 'refused'))}
        >
          {copied === 'yes' ? t('Copied') : button}
        </Button>
      </div>
      {copied === 'refused' ? (
        <p role="alert" className="text-hint text-muted">
          {refused}
        </p>
      ) : null}
    </>
  );
}

/** What a step of the site says when the worker refuses its trigger, for each kind it calls. */
const TRIGGER_PROBLEMS: Readonly<Record<CalledKind, Readonly<Record<string, string>>>> = {
  'claude-routine': {
    'unknown-connector': msg('This routine is not in the workspace any more. Connect it again at step 3.'),
    forbidden: msg('Only an owner or an admin of the workspace starts an agent from a site.'),
  },
  'cursor-agent': {
    'unknown-connector': msg('This Cursor agent is not in the workspace any more. Connect it again at step 3.'),
    forbidden: msg('Only an owner or an admin of the workspace starts an agent from a site.'),
  },
};
const NOT_SAVED = msg('The trigger was not saved. Try again.');

/**
 * The four steps of the routine (FRU-594): its access to `/mcp`, its prompt, its Fire URL and its
 * token, then the site and the moment. The routine connected here, or one of the workspace, is what
 * the last step calls; the trigger of the site is the one of « Start an agent » of its page.
 */
function RoutineSteps({ workspace, connectors, sites, available, onAdded }: Props) {
  useLocale();
  // The routine connected in this dialog: step 3 is done, and the last step calls it first.
  const [added, setAdded] = useState<Connector | undefined>();
  const [chosen, setChosen] = useState<string | undefined>();

  // The list the screen read may not hold the new routine yet: it is added here until it does.
  const all = withAdded(connectors, added);
  const routines = calledOf(all, 'claude-routine');

  // Step 3: the routine connected here; its form; or why this Fruitback cannot keep its token.
  let third: ReactNode = <p className="text-small text-muted">{t(KEY_PROBLEMS['connectors-unavailable'] ?? '')}</p>;
  if (added !== undefined)
    third = (
      <p role="status" className="text-small font-semibold text-done">
        {t('{name} is connected.', { name: calledName(added) })}
      </p>
    );
  else if (available)
    third = (
      <>
        <AddRoutine
          base={`/console/workspaces/${workspace.id}`}
          cancellable={false}
          onDone={(connector) => {
            if (connector === undefined) return;
            setAdded(connector);
            setChosen(connector.id);
            onAdded();
          }}
        />
        {routines.length > 0 ? (
          <p className="text-hint text-muted">{t('Or call a routine already connected, at step 4.')}</p>
        ) : null}
      </>
    );

  return (
    <>
      <Step n={1} state="now" title={t('Give the routine access to Fruitback')}>
        <p className="text-small">
          {t(
            'The routine reads the notes through the MCP server of Fruitback. Add it to the routine as a connector, with OAuth, or with an agent key.',
          )}
        </p>
        <Snippet label={t('Address of the MCP server')}>{mcpAddress(API)}</Snippet>
        <p>
          <LinkButton to={`/w/${workspaceAddress(workspace)}/settings/agents`}>{t('Make an agent key')}</LinkButton>
        </p>
      </Step>
      <Step n={2} state="now" title={t('Make the routine at claude.ai')}>
        <p className="text-small">
          {t(
            'At claude.ai/code/routines, make a routine with the repository to fix and this prompt. Then open Edit, Trigger, API: copy the Fire URL, and generate a token.',
          )}
        </p>
        <Copied
          label={t('Prompt of the routine')}
          button={t('Copy the prompt')}
          text={ROUTINE_PROMPT}
          refused={t('The browser refused the copy. Select the prompt above and copy it by hand.')}
        />
      </Step>
      <Step n={3} state={added === undefined ? 'now' : 'done'} title={t('Paste the Fire URL and the token')}>
        {third}
      </Step>
      <SiteStep
        n={4}
        kind="claude-routine"
        workspace={workspace}
        sites={sites}
        all={all}
        added={added?.id}
        chosen={chosen}
        onChoose={setChosen}
        first={t('Connect the routine first, at step 3.')}
        instead={(place) =>
          t('This site calls {place} today. Turning it on here calls the routine instead.', { place })
        }
      />
    </>
  );
}

/**
 * The four steps of Cursor (FRU-596, FRU-770): its API key, the repository and its branch, « Reply on
 * the notes » and « Connect », then the site and the moment. The fields of steps 1 and 2 belong to the
 * form of step 3, by its id: Enter in any of them connects, as in the tile of the catalogue. No agent
 * key to make: the worker gives each run a key of its own, which reads the notes of that call only.
 */
function CursorSteps({ workspace, connectors, sites, available, onAdded }: Props) {
  useLocale();
  const form = useId();
  // The Cursor agent connected in this dialog: steps 1 to 3 are done, and the last step calls it first.
  const [added, setAdded] = useState<Connector | undefined>();
  const [chosen, setChosen] = useState<string | undefined>();
  const cursor = useCursorForm(`/console/workspaces/${workspace.id}`, (connector) => {
    setAdded(connector);
    setChosen(connector.id);
    onAdded();
  });

  const all = withAdded(connectors, added);
  const agents = calledOf(all, 'cursor-agent');
  const state = added === undefined ? 'now' : 'done';
  // The fields, while there is something to connect and this Fruitback can keep a key.
  const open = added === undefined && available;

  return (
    <>
      <Step n={1} state={state} title={t('Make an API key in Cursor')}>
        <p className="text-small">
          {t(
            'Cursor starts each agent with this key. No agent key to make: Fruitback gives each run a key of its own, which reads the notes of that call only, for one hour.',
          )}
        </p>
        {open ? cursor.fields.apiKey(form) : null}
        {added === undefined && !available ? (
          <p className="text-small text-muted">{t(KEY_PROBLEMS['connectors-unavailable'] ?? '')}</p>
        ) : null}
      </Step>
      <Step n={2} state={state} title={t('Choose the repository and its branch')}>
        <p className="text-small">
          {t('The agent works on a copy of this repository in the cloud of Cursor, and opens a pull request there.')}
        </p>
        {open ? cursor.fields.repository(form) : null}
        {added === undefined ? null : (
          <p className="text-small">{t('Repository {name}', { name: repositoryOf(added) })}</p>
        )}
      </Step>
      <Step n={3} state={state} title={t('Choose if the agent replies, and connect')}>
        {added === undefined ? null : (
          <p role="status" className="text-small font-semibold text-done">
            {t('Cursor is connected to {repository}.', { repository: repositoryOf(added) })}
          </p>
        )}
        {open ? (
          <form
            id={form}
            onSubmit={(event) => void cursor.submit(event)}
            className="flex max-w-[520px] flex-col gap-[12px]"
          >
            {cursor.fields.reply()}
            {cursor.problem === undefined ? null : <Problem>{t(cursor.problem)}</Problem>}
            <div>
              <Button type="submit" size="panel" disabled={!cursor.ready}>
                {cursor.busy ? t('Checking…') : t('Connect')}
              </Button>
            </div>
          </form>
        ) : null}
        {open && agents.length > 0 ? (
          <p className="text-hint text-muted">{t('Or call a Cursor agent already connected, at step 4.')}</p>
        ) : null}
      </Step>
      <SiteStep
        n={4}
        kind="cursor-agent"
        workspace={workspace}
        sites={sites}
        all={all}
        added={added?.id}
        chosen={chosen}
        onChoose={setChosen}
        first={t('Connect Cursor first, at step 3.')}
        instead={(place) =>
          t('This site calls {place} today. Turning it on here calls the Cursor agent instead.', { place })
        }
      />
    </>
  );
}

/** The connectors the screen read, and the one a recipe just connected until that list holds it. */
function withAdded(connectors: readonly Connector[], added: Connector | undefined): readonly Connector[] {
  return added === undefined || connectors.some((each) => each.id === added.id) ? connectors : [...connectors, added];
}

/**
 * The last step of a recipe with a connector: the site and the moment, and « Turn on for this site ».
 * It waits for a connector of its kind, then for the sites. What the chosen site calls today is read
 * first: the step says what turning it on replaces, and stays shut while that read is not done.
 */
function SiteStep({
  n,
  kind,
  workspace,
  sites,
  all,
  added,
  chosen,
  onChoose,
  first,
  instead,
}: {
  n: number;
  kind: CalledKind;
  workspace: Workspace;
  sites: Listed<Site>;
  /** The connectors of the workspace, the one just connected included. */
  all: readonly Connector[];
  added: string | undefined;
  chosen: string | undefined;
  onChoose: (id: string) => void;
  /** What the step says while the workspace has no connector of its kind. */
  first: string;
  /** What the step says when the site calls another connector today. */
  instead: (place: string) => string;
}) {
  useLocale();
  const address = workspaceAddress(workspace);
  const [site, setSite] = useState<string | undefined>();
  const [moment, setMoment] = useState<AgentMoment>('verified-note');
  // What the chosen site calls today, read when it is chosen: a trigger that this step would replace.
  const [today, setToday] = useState<AgentTrigger | null | 'loading' | 'failed'>('loading');
  // « Try again » of that read: each press reads it once more.
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [saved, setSaved] = useState<{ site: string; called: string } | undefined>();

  const called = calledOf(all, kind);
  const target = connectorToCall(all, kind, chosen, added);
  const listed = known(sites);
  const siteId = listed?.some((each) => each.id === site) ? site : listed?.[0]?.id;
  const placed = listed?.find((each) => each.id === siteId);

  useEffect(() => {
    if (siteId === undefined) return;
    let current = true;
    setToday('loading');
    void agentTrigger(workspace.id, siteId).then((answer) => {
      if (!current) return;
      // A worker of before FRU-468 has no such route: no trigger.
      setToday(answer.ok ? (answer.data?.trigger ?? null) : 'failed');
    });

    return () => {
      current = false;
    };
  }, [workspace.id, siteId, reads]);

  const replaced = target === undefined || typeof today === 'string' ? undefined : replacedBy(today, target);
  const replacedName = all.find((each) => each.id === replaced);

  async function turnOn() {
    // Until the trigger of the site is read, a press could replace what it calls without a word (review).
    if (busy || target === undefined || siteId === undefined || typeof today === 'string') return;
    setBusy(true);
    setProblem(undefined);
    setSaved(undefined);
    const answer = await setAgentTrigger(workspace.id, siteId, { connector: target, moment, enabled: true });
    setBusy(false);
    // What was chosen stays on the screen: a refusal clears nothing.
    if (!answer.ok) return setProblem(problemOf(answer, TRIGGER_PROBLEMS[kind], NOT_SAVED));
    setToday(answer.data.trigger);
    setSaved({ site: siteId, called: target });
  }

  const nameOf = (id: string | undefined) => {
    const each = all.find((one) => one.id === id);

    return each === undefined ? '' : calledName(each);
  };

  // The step waits for a connector, then for the sites.
  let state: 'now' | 'done' | 'later' = saved === undefined ? 'now' : 'done';
  let waiting: ReactNode = null;
  if (target === undefined) {
    state = 'later';
    waiting = <p className="text-small text-muted">{first}</p>;
  } else if (sites === 'failed')
    waiting = <p className="text-small text-muted">{t('The sites did not load. Close this recipe, and try again.')}</p>;
  else if (listed === undefined) waiting = <p className="text-small text-muted">{t('Loading…')}</p>;
  else if (listed.length === 0)
    waiting = (
      <p className="text-small text-muted">
        {t('The workspace has no site yet.')}{' '}
        <LinkButton space="inline" to={`/w/${address}/sites`}>
          {t('Add a site')}
        </LinkButton>
      </p>
    );

  return (
    <Step n={n} state={state} title={t('Choose the site and the moment')}>
      {waiting ?? (
        <>
          <div className="max-w-[520px]">
            <Choice
              label={t('Site')}
              value={siteId ?? ''}
              onChange={(value) => {
                setSite(value);
                setSaved(undefined);
              }}
              options={(listed ?? []).map((each) => ({ value: each.id, label: siteName(each.origin) }))}
            />
          </div>
          {called.length > 1 ? (
            <div className="max-w-[520px]">
              <Choice
                label={t('Call')}
                value={target ?? ''}
                onChange={(value) => {
                  onChoose(value);
                  setSaved(undefined);
                }}
                options={called.map((each) => ({ value: each.id, label: calledName(each) }))}
              />
            </div>
          ) : null}
          <div className="max-w-[520px]">
            <Pick
              label={t('When')}
              value={moment}
              onChange={(value) => {
                setMoment(value);
                setSaved(undefined);
              }}
              options={[
                {
                  value: 'verified-note',
                  label: t('A note of a known person arrives'),
                  detail: t(
                    'A member, or a reviewer your site identified. A note of a visitor starts nothing: anybody can write one.',
                  ),
                },
                {
                  value: 'moved-to-todo',
                  label: t('A person of the team moves a note to To do'),
                  detail: t(
                    'Only a note that Fruitback keeps: a note in a tracker takes its status there. An agent that sets a status starts nothing.',
                  ),
                },
              ]}
            />
          </div>
          {saved === undefined && replacedName !== undefined ? (
            <p className="text-small" data-replaces>
              {instead(calledName(replacedName))}
            </p>
          ) : null}
          {today === 'failed' ? (
            <div role="alert" className="flex flex-wrap items-center gap-[12px]">
              <p className="min-w-0 flex-1 text-small">
                {t('The trigger of this site did not load.')} <ReadProblem />
              </p>
              <Button tone="outline" onClick={() => setReads((count) => count + 1)}>
                {t('Try again')}
              </Button>
            </div>
          ) : null}
          {problem === undefined ? null : <Problem>{t(problem)}</Problem>}
          <div className="flex flex-wrap items-center gap-[12px]">
            <Button
              size="panel"
              disabled={busy || saved !== undefined || typeof today === 'string'}
              onClick={() => void turnOn()}
            >
              {busy ? t('Saving…') : t('Turn on for this site')}
            </Button>
            <p role="status" className="text-small font-semibold text-done">
              {saved === undefined || placed === undefined
                ? ''
                : t('On. {site} calls {routine}.', {
                    site: siteName(placed.origin),
                    routine: nameOf(saved.called),
                  })}
            </p>
          </div>
          {saved === undefined ? null : (
            <p className="text-small">
              <LinkButton space="inline" to={`/w/${address}/sites/${saved.site}/advanced#agent`}>
                {t('See it on the page of the site')}
              </LinkButton>
            </p>
          )}
        </>
      )}
    </Step>
  );
}

/**
 * The steps of a recipe with no code (FRU-595): its tracker, then what to do at Linear or GitHub. No
 * field: nothing goes to Fruitback but the notes the tracker already receives.
 */
function NoCodeSteps({
  id,
  tracker,
  connectors,
  trackers,
  onClose,
}: Props & { id: RecipeId; tracker: 'linear' | 'github'; onClose: () => void }) {
  useLocale();
  const source = t(KINDS[tracker].name);
  const connected = connectors.some((each) => each.kind === tracker);
  const offer = trackers[tracker];

  return (
    <>
      <Step n={1} state={connected ? 'done' : 'now'} title={t('Send the notes of a site to {source}', { source })}>
        {connected ? (
          <p className="text-small">
            {t(
              '{source} is connected. Choose it where the notes of a site go: each note becomes an issue with the label fruitback.',
              { source },
            )}
          </p>
        ) : (
          <>
            <p className="text-small">
              {t(
                'Connect {source}, then choose it where the notes of a site go. Each note becomes an issue with the label fruitback.',
                { source },
              )}
            </p>
            {'why' in offer ? (
              <p className="text-small text-muted">{offer.why}</p>
            ) : (
              <div>
                <Button
                  tone="outline"
                  onClick={() => {
                    onClose();
                    offer.connect();
                  }}
                >
                  {t('Connect {source}', { source })}
                </Button>
              </div>
            )}
          </>
        )}
      </Step>
      {id === 'linear-agent' ? (
        <>
          <Step n={2} state="now" title={t('Install an agent in Linear')}>
            <p className="text-small">
              {t(
                'From the integrations of Linear. An agent is not a paid seat of Linear, but its provider may charge for it.',
              )}
            </p>
          </Step>
          <Step n={3} state="now" title={t('Delegate an issue to the agent')}>
            <p className="text-small">
              {t(
                'Assign the issue to the agent: Linear keeps a person as its owner, and the agent starts a session on it. A triage rule of Linear can do it for each issue with the label fruitback.',
              )}
            </p>
          </Step>
        </>
      ) : (
        <>
          <Step n={2} state="now" title={t('Install the Claude GitHub App')}>
            <p className="text-small">
              {t(
                'On the repository, then add the secret ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN for a Claude subscription.',
              )}
            </p>
            <p>
              <LinkButton href="https://github.com/apps/claude" newTab>
                {t('The Claude GitHub App')}
              </LinkButton>
            </p>
          </Step>
          <Step n={3} state="now" title={t('Add this workflow to the repository')}>
            <p className="text-small">
              {t(
                'In .github/workflows/fruitback-notes.yml. It runs on each issue with the label fruitback, and opens a pull request for review.',
              )}
            </p>
            <Copied
              label={t('The workflow')}
              button={t('Copy the workflow')}
              text={GITHUB_WORKFLOW}
              refused={t('The browser refused the copy. Select the workflow above and copy it by hand.')}
            />
            <p className="text-hint text-muted">
              {t(
                'fruitback-app[bot] is the App of Fruitback Cloud. On your own Fruitback, write the name of your App followed by [bot].',
              )}
            </p>
          </Step>
        </>
      )}
    </>
  );
}
