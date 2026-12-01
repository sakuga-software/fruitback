import { type ReactNode, type Ref, useState } from 'react';
import type { Connector } from '../api';
import { isNewKind } from '../connector-news';
import { msg, t } from '../i18n';
import { Button, Field, Menu, ViewTab, folded } from '../ui';
import { useLocale } from '../use-locale';
import { ConnectorLogo } from '../connector-logos';
import type { LogoKind } from '../connector-logo-kinds.ts';
import { NoteIcon } from '../note-icons';
import { RailIcon } from '../rail-icons';
import { trackerOf } from '../trackers/index.ts';
import { isPluginKind } from '../trackers/plugin.ts';
import { KEY_PROBLEMS, KINDS } from './connector-parts';
import { Pill } from './connector-health';

/**
 * The catalogue « Add a connector » (FRU-690): a search, the groups of the segment, and a tile for
 * each kind, with its logo, one line of what a note becomes there, and its state. What a tile offers
 * and what opens under it (a form, a refusal) come from the screen, which holds the forms. The new
 * kinds are a group at the top, « New in Fruitback » (FRU-741).
 */

/** A group of the catalogue: the segment above the tiles (FRU-690). */
type Group = 'trackers' | 'agents' | 'developers';

/**
 * What a tile of the catalogue says before it is connected: what a note becomes there, in one line.
 * `since`: the day of the release that brought the kind (`YYYY-MM-DD`), which makes it new for a time
 * (`connector-news.ts`, FRU-741).
 */
export type Entry = { kind: LogoKind; name: string; short: string; group: Group; since?: string };

/**
 * The catalogue, in the order of the mockup of FRU-690. `name` is the name of the kind where it can
 * be connected, so a tile and a row say the same; `short` is the one line of the tile, and the long
 * sentence of the kind is its tooltip.
 */
const CATALOGUE: readonly Entry[] = [
  { kind: 'linear', name: KINDS.linear.name, short: msg('An issue in a team'), group: 'trackers' },
  { kind: 'jira', name: KINDS.jira.name, short: msg('An issue in a project'), group: 'trackers' },
  { kind: 'github', name: KINDS.github.name, short: msg('An issue in a repository'), group: 'trackers' },
  { kind: 'gitlab', name: KINDS.gitlab.name, short: msg('An issue in a project'), group: 'trackers' },
  { kind: 'asana', name: KINDS.asana.name, short: msg('A task in a project'), group: 'trackers' },
  { kind: 'clickup', name: KINDS.clickup.name, short: msg('A task in a list'), group: 'trackers' },
  { kind: 'trello', name: 'Trello', short: msg('A card on a board'), group: 'trackers' },
  { kind: 'notion', name: 'Notion', short: msg('A row in a database'), group: 'trackers' },
  { kind: 'slack', name: KINDS.slack.name, short: msg('A message in a channel'), group: 'trackers' },
  { kind: 'webhook', name: msg('Webhook'), short: msg('Tells any address when a note arrives'), group: 'developers' },
  { kind: 'rest', name: KINDS.rest.name, short: msg('A POST to your endpoint'), group: 'developers' },
  {
    kind: 'claude-routine',
    name: KINDS['claude-routine'].name,
    short: msg('A routine of your team starts'),
    group: 'agents',
    // v0.8.0.
    since: '2026-11-26',
  },
  {
    kind: 'cursor-agent',
    name: KINDS['cursor-agent'].name,
    short: msg('A Cloud Agent of Cursor starts'),
    group: 'agents',
    // FRU-596. No `since` yet: it is the day of the release that brings the kind (`connector-news.ts`),
    // and that release is not cut. It is written then, and the kind is new for 60 days from it.
  },
];

/** The long sentence of a kind that this console connects, for the tooltip of its tile. */
const DETAILS: Readonly<Partial<Record<LogoKind, string>>> = {
  linear: msg('An issue per note, in the team you choose.'),
  // FRU-331: the API of an issue of GitHub takes no file, so the files of a note do not go there.
  github: msg('An issue per note, in one repository. The files of a note do not go: GitHub takes none by its API.'),
  rest: msg('POST each note to your own endpoint, with an address of one hour for each of its files.'),
  'claude-routine': msg(
    'Starts a routine of your team when the trigger of a site calls it. The routine reads the notes through the MCP server.',
  ),
  'cursor-agent': msg(
    'Starts a Cloud Agent of Cursor on your repository when the trigger of a site calls it. It reads the notes of that call only, with a key that ends after one hour.',
  ),
  trello: msg('A card in the list you choose.'),
  notion: msg('A row in a database.'),
  webhook: msg('Tells Slack or any address when a note arrives.'),
};

/** The segment of the catalogue: every tile, or one group. */
const GROUPS: readonly { id: Group | 'all'; label: string }[] = [
  { id: 'all', label: msg('All kinds') },
  { id: 'trackers', label: msg('Trackers') },
  { id: 'agents', label: msg('Agents') },
  { id: 'developers', label: msg('Developers') },
];

/**
 * Under 560 px (FRU-727, the phone of the mockup): the search takes a line of its own, 44 px high and
 * in 16 px, and the groups the next one, which scrolls sideways rather than going on two lines.
 */
const NARROW_SEARCH =
  '@max-[560px]:max-w-none @max-[560px]:basis-full @max-[560px]:[&_input]:h-[44px] @max-[560px]:[&_input]:text-[16px]';
const NARROW_GROUPS =
  '@max-[560px]:ml-0 @max-[560px]:w-full @max-[560px]:overflow-x-auto @max-[560px]:[scrollbar-width:none] @max-[560px]:[&_button]:h-[44px]';

/**
 * A press of a finger reaches a control of 44 px (FRU-727): a button of a tile (24 px) takes presses 10 px
 * above and under its box, inside the 64 px of the tile.
 */
const TOUCH =
  'pointer-coarse:[&_button]:relative pointer-coarse:[&_button]:after:absolute pointer-coarse:[&_button]:after:-inset-y-[10px] pointer-coarse:[&_button]:after:inset-x-0';

/** The id of the title « Add a connector », which « New connector » scrolls to. */
export const ADD_TITLE = 'add-title';
/** The id of the title of the group of the new kinds (FRU-741). */
const NEWS_TITLE = 'news-title';

/**
 * FRU-690: tiles of 64 px, one at 390 px. FRU-727: no tile narrower than 260 px, so that its button
 * never squeezes its words: four in a row at 1440 px, two at 834 px. A tile whose form is open, or
 * that says why it did not connect, takes the whole row.
 */
const TILES = 'grid grid-flow-row-dense grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-[10px]';

/** The long sentence of a kind: its own, or the one of its plugin (FRU-621). */
function detailOf(kind: LogoKind): string {
  const own = DETAILS[kind];
  if (own !== undefined) return t(own);
  const tracker = isPluginKind(kind) ? trackerOf(kind) : undefined;

  return tracker === undefined ? '' : t(tracker.detail);
}

/** What a tile offers: a way to connect, a source that is not set up here, or one that comes later. */
export type Offer =
  | {
      state: 'connect';
      primary: () => void;
      /** The words of the button while the browser leaves for the service. */
      busy?: string | undefined;
      /** A second way: an API key or a token where the consent is the first one. */
      secondary?: { label: string; act: () => void };
    }
  | { state: 'unset'; why: string }
  | { state: 'soon' };

export function Catalogue({
  connected,
  manages,
  available,
  adding,
  connectedKinds,
  offerOf,
  underOf,
  searchRef,
}: {
  /** The workspace has a connector: no sentence of an empty workspace. */
  connected: boolean;
  manages: boolean;
  /** The worker can keep a key. */
  available: boolean;
  /** The kind whose form is open in its tile. */
  adding: Connector['kind'] | undefined;
  /** The kinds of the connectors of the workspace, once for each connector: their tiles count them. */
  connectedKinds: readonly string[];
  offerOf: (entry: Entry) => Offer;
  /** What opens in a tile under its line; `[]` for nothing. */
  underOf: (kind: LogoKind) => ReactNode[];
  /** The search, which « New connector » and `?new` give focus to. */
  searchRef: Ref<HTMLInputElement>;
}) {
  useLocale();
  // The search and the segment of the catalogue.
  const [typed, setTyped] = useState('');
  const [group, setGroup] = useState<Group | 'all'>('all');
  const cannot = !manages || !available;
  // The tile whose form is open stays, whatever the search and the group: its form can hold the
  // secret of an address, shown once (raised in review).
  const countOf = (kind: LogoKind) => connectedKinds.filter((each) => each === kind).length;
  const shownEntries = CATALOGUE.filter(
    (entry) =>
      entry.kind === adding ||
      ((group === 'all' || entry.group === group) &&
        (typed.trim() === '' ||
          [t(entry.name), t(entry.short), detailOf(entry.kind)].some((words) =>
            folded(words).includes(folded(typed.trim())),
          ))),
  );
  // FRU-741: the new kinds go first, in a group of their own; the search and the segment apply to it.
  const now = Date.now();
  const news = shownEntries.filter((entry) => isNewKind(entry.since, countOf(entry.kind), now));
  const others = shownEntries.filter((entry) => !news.includes(entry));
  const tileOf = (entry: Entry) => {
    // FRU-727: a workspace can connect a kind more than once (two workspaces of Linear, two
    // addresses), and the tile counts them.
    const count = countOf(entry.kind);

    return (
      <Tile
        key={entry.kind}
        entry={entry}
        detail={detailOf(entry.kind)}
        offer={offerOf(entry)}
        connected={count}
        cannot={cannot}
        typing={adding === entry.kind}
        under={underOf(entry.kind)}
      />
    );
  };

  return (
    // FRU-727: the head and the tiles follow the width of the section, not the one of the window.
    <section aria-labelledby={ADD_TITLE} className="@container">
      <div className="mb-[10px] flex flex-wrap items-center gap-x-[12px] gap-y-[8px]">
        <h2 id={ADD_TITLE} className="text-body leading-auto font-semibold">
          {t('Add a connector')}
        </h2>
        {/*
         * The search grows up to 220 px, and the head goes to a second line where it has no room. Under
         * 560 px it takes the whole width, 44 px high, in 16 px: iOS zooms on a field in a smaller font.
         */}
        <div className={`max-w-[220px] min-w-[160px] flex-[1_1_160px] ${NARROW_SEARCH}`}>
          <Field
            label={t('Search trackers and tools')}
            labelHidden
            compact
            type="search"
            inputRef={searchRef}
            placeholder={t('Search trackers and tools')}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        <div
          role="group"
          aria-label={t('Kind of connector')}
          className={`ml-auto flex gap-[2px] ${TOUCH} ${NARROW_GROUPS}`}
        >
          {GROUPS.map((each) => (
            <ViewTab key={each.id} pressed={group === each.id} onChange={() => setGroup(each.id)}>
              {t(each.label)}
            </ViewTab>
          ))}
        </div>
      </div>
      {connected ? null : (
        <p className="mb-[10px] text-hint text-muted">{t('No tracker yet. The notes stay in Fruitback.')}</p>
      )}
      {manages ? null : <p className="mb-[10px] text-hint text-muted">{t('An owner or an admin adds a connector')}</p>}
      {available ? null : (
        <p className="mb-[10px] text-hint text-muted">{t(KEY_PROBLEMS['connectors-unavailable'] ?? '')}</p>
      )}
      {shownEntries.length === 0 ? (
        <p className="text-small text-muted" role="status">
          {t('No connector matches « {search} ».', { search: typed.trim() })}
        </p>
      ) : (
        <div className="flex flex-col gap-[16px]">
          {/*
           * FRU-741: the new kinds under their title, and nothing « new » in a tile: its name, its line
           * and its button keep their room. The group goes when it is empty.
           */}
          {news.length === 0 ? null : (
            <div className="flex flex-col gap-[8px]" data-news>
              <h3
                id={NEWS_TITLE}
                className="flex items-center gap-[6px] text-hint leading-auto font-semibold text-fresh"
              >
                <RailIcon name="news" small />
                {t('New in Fruitback')}
              </h3>
              <ul aria-labelledby={NEWS_TITLE} className={TILES}>
                {news.map(tileOf)}
              </ul>
            </div>
          )}
          {others.length === 0 ? null : <ul className={TILES}>{others.map(tileOf)}</ul>}
        </div>
      )}
    </section>
  );
}

/**
 * « Soon », for a kind that cannot be connected yet (FRU-741): a dashed button that does nothing, at
 * the place and the height of « Connect ». A screen reader hears the source with it.
 */
function Soon({ name }: { name: string }) {
  useLocale();

  return (
    <Button
      tone="outline"
      size="small"
      disabled
      className="border-dashed"
      label={t('{source}: soon', { source: name })}
    >
      {t('Soon')}
    </Button>
  );
}

/** « Connect », with the name of the source for a screen reader: twelve buttons would say the same word. */
function Connect({ name }: { name: string }) {
  useLocale();

  return (
    <>
      {t('Connect')}
      <span className="sr-only"> {name}</span>
    </>
  );
}

/**
 * « Add », for a kind already connected (FRU-727): a screen reader hears what it adds and how many
 * there are, « Add another Linear (2 connected) ».
 */
function addLabel(name: string, count: number): string {
  return count === 1
    ? t('Add another {source} (1 connected)', { source: name })
    : t('Add another {source} ({count} connected)', { source: name, count });
}

/**
 * The count of the connectors of a kind, on the top right corner of its logo (FRU-727): a green disc.
 * The button « Add » says the count to a screen reader; with no button, the words under it say it.
 */
function Count({ count, said }: { count: number; said: boolean }) {
  useLocale();

  return (
    <>
      <span
        aria-hidden="true"
        data-count
        className="absolute -top-[6px] -right-[6px] flex h-[16px] min-w-[16px] items-center justify-center rounded-pill bg-done px-[4px] text-[10px] leading-none font-bold text-on-ink tabular-nums ring-2 ring-surface"
      >
        {count}
      </span>
      {said ? null : (
        <span className="sr-only">{count === 1 ? t('1 connected') : t('{count} connected', { count })}</span>
      )}
    </>
  );
}

/**
 * A tile of the catalogue (FRU-690): the logo in its box of 36 px, the name, one line of what a note
 * becomes there, cut at its end, and the state at the right: « Connect », « Soon » (a dashed button that
 * does nothing, FRU-741), or « Not set up ».
 * A kind already connected (FRU-727) has its count on its logo, and « Add » to connect one more; a
 * person who cannot add one reads « Connected ». A tile that is open (its form, a refusal) takes the
 * whole row, and what opened is under its line.
 */
function Tile({
  entry,
  detail,
  offer,
  connected,
  cannot,
  typing,
  under,
}: {
  entry: Entry;
  detail: string;
  offer: Offer;
  /** How many connectors of its kind the workspace has. */
  connected: number;
  /**
   * The person cannot add a source here: a member, or a worker that cannot keep a key. The tile then
   * offers no button: a line above the tiles says why, and a disabled button would say nothing more.
   */
  cannot: boolean;
  /** Its form is open. */
  typing: boolean;
  /** What opened under its line, or nothing. */
  under: readonly ReactNode[];
}) {
  useLocale();
  const name = t(entry.name);
  const wide = under.length > 0;
  const why = offer.state === 'unset' ? offer.why : undefined;
  // « Add » takes the place of « Connected »: a workspace can connect a second one (FRU-727).
  const adds = connected > 0 && offer.state === 'connect' && !cannot && !typing;

  return (
    <li
      className={`flex min-w-0 flex-col rounded-card border border-line bg-surface px-[14px] ${wide ? 'col-span-full pb-[14px]' : ''}`}
      data-source={name}
      data-state={connected > 0 ? 'connected' : offer.state}
    >
      {/* At least 62 px and its 2 px of border: every tile has the height of the others. */}
      <div className="flex min-h-[62px] min-w-0 items-center gap-[12px]">
        <span className="relative flex-none">
          <ConnectorLogo kind={entry.kind} />
          {/* The label of « Add » says the count, except while it is busy (raised in review). */}
          {connected > 0 ? <Count count={connected} said={adds && offer.busy === undefined} /> : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-[4px]" title={detail === '' ? undefined : detail}>
          {/*
           * FRU-741: the name goes to a second line rather than being cut: a tile of 280 px keeps
           * « Claude Code routine » whole beside « Connect », and « Routine Claude Code » beside
           * « Connecter ». The tile keeps its 64 px: two lines and the line under them take 50 px.
           */}
          <span className="line-clamp-2 text-body leading-auto font-semibold" data-tile-name>
            {name}
          </span>
          {/* One line, cut at its end; the whole sentence is the tooltip. */}
          <span className="truncate text-hint leading-auto text-muted" data-tile-line>
            {why ?? t(entry.short)}
          </span>
        </span>
        <span className={`flex flex-none items-center gap-[4px] ${TOUCH}`}>
          {connected > 0 && !adds ? <Pill tone="done">{t('Connected')}</Pill> : null}
          {offer.state === 'soon' && connected === 0 ? <Soon name={name} /> : null}
          {offer.state === 'unset' && connected === 0 ? <Pill tone="neutral">{t('Not set up')}</Pill> : null}
          {/* A workspace can connect a second one: another workspace of Linear, another address. */}
          {adds ? (
            <Button
              tone="outline"
              size="small"
              // While the browser leaves for the service, the button says where it goes (raised in
              // review): a label would hide its words.
              {...(offer.busy === undefined ? { label: addLabel(name, connected) } : {})}
              disabled={offer.busy !== undefined}
              onClick={offer.primary}
            >
              {offer.busy ?? t('Add')}
            </Button>
          ) : null}
          {offer.state === 'connect' && !cannot && !typing && connected === 0 ? (
            <>
              <Button tone="outline" size="small" disabled={offer.busy !== undefined} onClick={offer.primary}>
                {offer.busy ?? <Connect name={name} />}
              </Button>
              {offer.secondary === undefined ? null : (
                <Menu
                  trigger="icon"
                  triggerLabel={t('Other ways to connect {source}', { source: name })}
                  triggerClassName="size-control-sm!"
                  items={[{ id: 'secondary', label: offer.secondary.label }]}
                  onAction={() => offer.secondary?.act()}
                >
                  <NoteIcon name="down" />
                </Menu>
              )}
            </>
          ) : null}
        </span>
      </div>
      {wide ? <div className="flex w-full flex-col gap-[10px]">{under}</div> : null}
    </li>
  );
}
