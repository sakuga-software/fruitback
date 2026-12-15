import { MAX_STATUSES, NOTE_STAGES } from '@fruitback/shared';
import { type AccountStore, type Destination, type Site, onlyOf } from './accounts.ts';
import { type AgentGrant, MAX_KEY_SITES } from './agent-keys.ts';
import { LIMITED, UNAVAILABLE, chargeAgentKey, logAgentWrite } from './agent-tools.ts';
import { type TrackerContext, readStatusBody, saveSiteStatus, statusSourceOf, visibilityOf } from './console-api.ts';
import { readSitePage, readableSite } from './console-sites.ts';
import type { Kv } from './kv.ts';
import type { McpTool, ToolAnswer } from './mcp.ts';
import type { NoteIndex, SiteNotes } from './notes-index.ts';
import { ADDS_PER_ACCOUNT, addableOrigin, chargeSiteAdd } from './session-site-add.ts';
import { placesWith, readPlace } from './session-site-settings.ts';
import { OWN_SOURCE, type SiteStatus } from './site-statuses.ts';
import { StoreError } from './store.ts';

/**
 * The tools of the sites of `/mcp` (FRU-780, `docs/decisions/agents.md`): a key with the right
 * `manageSites` lists, reads, creates and changes the sites of its workspace. It deletes none: that
 * stays in the console.
 *
 * - **The right holds only while the member of the key may manage the sites** (`manage-sites`, the
 *   owner and the admins), read again at each request by `grantOf`, as `write` is.
 * - **Each rule is the rule of the route that does the same for a person**, called and not copied:
 *   - the reads are those of the Sites screen (`console-sites.ts`);
 *   - a new site is checked as `POST /session/sites` checks the one of the extension: an origin over
 *     https or on the loopback, `members`, an existing site given back as it is, and the same hourly
 *     counter of its member;
 *   - a change is checked as the popup and the console check it: `visibilityOf`, `placesWith` (that
 *     is, `placeOf`) for the place, and `readStatusBody` with `statusSourceOf` for a status.
 * - **A site that the key creates is added to the sites of the key**, up to `MAX_KEY_SITES`. A site
 *   that exists already is never added: a key gains no site because it names an origin.
 * - **`update_site` changes the sites of the key only.** A key that reads no note of a site changes
 *   nothing on it.
 * - **Each write counts in the limit of its key, and goes in the log of its key.**
 */

export type SiteToolsContext = {
  grant: AgentGrant;
  accounts: Pick<
    AccountStore,
    | 'reach'
    | 'sitePage'
    | 'site'
    | 'sites'
    | 'addSite'
    | 'addAgentKeySite'
    | 'setSiteVisibility'
    | 'setDestinations'
    | 'putSiteStatus'
    | 'siteStatuses'
    | 'siteStatusNotes'
    | 'recordAgentWrite'
  >;
  kv: Kv;
  noteIndex: NoteIndex | undefined;
  /** What reads a tracker with the key of a connector, as the popup does for a place. */
  tracker: TrackerContext;
};

/** The names of the tools of the sites. */
export const SITE_TOOLS_NAMES = ['list_sites', 'get_site', 'create_site', 'update_site'] as const;

/** How many sites one answer of `list_sites` holds. */
export const SITES_LISTED = 50;

const NO_SITE = 'No site of this workspace has this id.';
const NOT_OF_KEY = 'No site of this key has this id. A key changes only the sites it names.';

const CREATE_ARGUMENTS = ['origin'];
const UPDATE_ARGUMENTS = ['id', 'visibility', 'destination', 'statuses'];

const PLACE_REFUSED = {
  'invalid-place': 'Invalid destination: a connector of this workspace, and a team or a repository it reaches.',
  'site-has-destinations': 'This site has two destinations or more: change them in the console, which shows them all.',
  'tracker-unavailable': 'The tracker of this destination did not answer. Try again later.',
} as const;

export function siteTools(context: SiteToolsContext): McpTool[] {
  if (!context.grant.manageSites) return [];

  return [
    {
      name: 'list_sites',
      description:
        'The sites of the workspace, by address: each with its visibility, its destinations, its notes by stage, and `inKey`, whether this key reads its notes.',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: 'Words to look for in the address.' },
          cursor: { type: 'string', description: 'The `next` of the answer before.' },
        },
        additionalProperties: false,
      },
      call: (args) => listSites(context, args),
    },
    {
      name: 'get_site',
      description:
        'One site of the workspace, by the `id` that list_sites gives: what list_sites says of it, and its statuses with the notes in each.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      call: (args) => getSite(context, args),
    },
    {
      name: 'create_site',
      description: `Adds a site to the workspace, that its members only see: an origin over https, or on localhost. A site of that origin that exists is given back as it is. A new site is added to the sites of this key, ${MAX_KEY_SITES} at most: \`inKey\` says if it was.`,
      inputSchema: {
        type: 'object',
        properties: { origin: { type: 'string', description: 'For example `https://staging.acme.dev`.' } },
        required: ['origin'],
        additionalProperties: false,
      },
      call: (args) => createSite(context, args),
    },
    {
      name: 'update_site',
      description:
        'Changes a site of this key: who sees its notes, where they go, and its statuses. A field left out does not change.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: `One of: ${context.grant.sites.join(', ')}` },
          visibility: {
            type: 'string',
            enum: ['members', 'everyone'],
            description: '`members`: the members of the workspace see the notes. `everyone`: every visitor sees them.',
          },
          destination: {
            type: ['object', 'null'],
            properties: {
              connector: { type: 'string' },
              teamId: { type: 'string', description: 'A team of Linear, or `owner/name` of a GitHub repository.' },
              projectId: { type: 'string' },
            },
            required: ['connector'],
            additionalProperties: false,
            description:
              'Where a note goes when nobody chose: it replaces the first destination. `null`: the notes stay in Fruitback.',
          },
          statuses: {
            type: 'array',
            maxItems: MAX_STATUSES,
            items: {
              type: 'object',
              properties: {
                source: { type: 'string', description: `\`${OWN_SOURCE}\`, or the id of a connector of the site.` },
                key: { type: 'string' },
                name: { type: ['string', 'null'] },
                stage: { type: 'string', enum: [...NOTE_STAGES] },
                color: { type: ['string', 'null'] },
                textColor: { type: ['string', 'null'] },
                position: { type: 'integer', minimum: 0 },
                hidden: { type: 'boolean' },
              },
              required: ['source', 'key', 'stage'],
            },
            description: 'Statuses to add, or to change when the site has one of that source and key.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      call: (args) => updateSite(context, args),
    },
  ];
}

async function guarded(work: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StoreError) return { ok: false, error: UNAVAILABLE };
    throw error;
  }
}

/** The notes of each site by stage, or nothing when the index does not answer: said in the log. */
async function notesOf(
  context: SiteToolsContext,
  sites: readonly string[],
): Promise<Map<string, SiteNotes> | undefined> {
  if (context.noteIndex === undefined || sites.length === 0) return undefined;
  try {
    return await context.noteIndex.summary(context.grant.workspace, sites);
  } catch (error) {
    console.error(
      `[fruitback] the index of the notes did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );

    return undefined;
  }
}

/**
 * A site as an agent reads it. WARNING: never the whole `Site`, which holds the sealed key of its
 * visitors (`identityKey`).
 */
function siteView(context: SiteToolsContext, site: Site, notes: Map<string, SiteNotes> | undefined) {
  const counted = notes?.get(site.id);

  return {
    id: site.id,
    origin: site.origin,
    visibility: site.visibility,
    destination: placeView(site.destinations[0]),
    destinations: site.destinations.map(placeView),
    inKey: context.grant.sites.includes(site.id),
    ...(notes === undefined
      ? {}
      : { notes: counted?.notes ?? Object.fromEntries(NOTE_STAGES.map((stage) => [stage, 0])) }),
  };
}

function placeView(place: Destination | undefined) {
  if (place === undefined) return null;

  return {
    connector: place.connector,
    ...(place.teamId === undefined ? {} : { teamId: place.teamId }),
    ...(place.projectId === undefined ? {} : { projectId: place.projectId }),
    ...(place.label === undefined ? {} : { label: place.label }),
  };
}

function listSites(context: SiteToolsContext, args: Record<string, unknown>): Promise<ToolAnswer> {
  return guarded(async () => {
    const params = new URLSearchParams({ limit: String(SITES_LISTED) });
    if (args.cursor !== undefined) {
      if (typeof args.cursor !== 'string') return { ok: false, error: 'Invalid cursor.' };
      params.set('offset', args.cursor);
    }
    if (args.q !== undefined) {
      if (typeof args.q !== 'string') return { ok: false, error: 'Invalid q.' };
      params.set('q', args.q);
    }
    const page = readSitePage(params);
    if (page === undefined || !page.ok)
      return { ok: false, error: `Invalid ${page?.ok === false ? page.error.replace('invalid-', '') : 'page'}.` };
    const { workspace } = context.grant;
    const reach = await context.accounts.reach(workspace, context.grant.account);
    if (reach === undefined) return { ok: false, error: NO_SITE };
    const { sites, total } = await context.accounts.sitePage(workspace, {
      ...page.query,
      ...onlyOf(reach),
    });
    const notes = await notesOf(
      context,
      sites.map((site) => site.id),
    );
    const end = page.query.offset + sites.length;

    return {
      ok: true,
      content: {
        sites: sites.map((site) => siteView(context, site, notes)),
        total,
        ...(end < total ? { next: String(end) } : {}),
      },
    };
  });
}

function getSite(context: SiteToolsContext, args: Record<string, unknown>): Promise<ToolAnswer> {
  return guarded(async () => {
    if (typeof args.id !== 'string') return { ok: false, error: NO_SITE };
    const { workspace } = context.grant;
    const reach = await context.accounts.reach(workspace, context.grant.account);
    const site = reach === undefined ? undefined : await readableSite(context.accounts, workspace, reach, args.id);
    if (site === undefined) return { ok: false, error: NO_SITE };
    const [notes, listed, held] = await Promise.all([
      notesOf(context, [site.id]),
      context.accounts.siteStatuses(workspace, site.id),
      context.accounts.siteStatusNotes(workspace, site.id),
    ]);

    return {
      ok: true,
      content: { site: { ...siteView(context, site, notes), statuses: statusesView(listed ?? [], held ?? {}) } },
    };
  });
}

/**
 * The statuses of a site, as `GET …/statuses` of the console lists them, each with the notes of the
 * worker's store in it. A state of a tracker has its notes there, and no count here.
 */
function statusesView(listed: readonly SiteStatus[], held: Record<string, number>) {
  return listed.map((status) => ({
    status: `${status.source}:${status.key}`,
    name: status.name,
    stage: status.stage,
    hidden: status.hidden,
    ...(status.source === OWN_SOURCE ? { notes: held[status.key] ?? 0 } : {}),
  }));
}

/** An argument that the tool does not take is refused, never dropped: the agent would think it written. */
function unknownArgument(args: Record<string, unknown>, tool: string, taken: readonly string[]): string | undefined {
  const unknown = Object.keys(args).find((field) => !taken.includes(field));

  return unknown === undefined ? undefined : `Unknown argument: ${unknown}. ${tool} takes ${taken.join(', ')}.`;
}

function createSite(context: SiteToolsContext, args: Record<string, unknown>): Promise<ToolAnswer> {
  return guarded(async () => {
    const unknown = unknownArgument(args, 'create_site', CREATE_ARGUMENTS);
    if (unknown !== undefined) return { ok: false, error: unknown };
    const { workspace, account, key } = context.grant;
    // Counted before anything is read or written, a refused one too, as `POST /session/sites` counts.
    if (!(await chargeSiteAdd(context.kv, account))) {
      return {
        ok: false,
        error: `The member of this key added ${ADDS_PER_ACCOUNT} sites in the last hour. Try again later.`,
      };
    }
    const origin = typeof args.origin === 'string' ? addableOrigin(args.origin) : undefined;
    if (origin === undefined) {
      return { ok: false, error: 'Invalid origin: an address over https, or over http on localhost.' };
    }
    const existing = (await context.accounts.sites(workspace)).find((each) => each.origin === origin);
    if (existing !== undefined) {
      return { ok: true, content: { created: false, site: siteView(context, existing, undefined) } };
    }
    // Only a site written counts in the writes of the key: a site given back writes nothing.
    if (!(await chargeAgentKey(context.kv, key))) return { ok: false, error: LIMITED };
    const made = await context.accounts.addSite(workspace, { origin, visibility: 'members' });
    await logAgentWrite(context.accounts, workspace, {
      key,
      keyName: context.grant.name,
      site: made.id,
      note: '',
      action: 'site-create',
      at: Date.now(),
    });
    // The site is written: from here no error is answered, or the agent would create it again.
    const added = await context.accounts
      .addAgentKeySite(workspace, key, made.id, MAX_KEY_SITES)
      .catch(() => 'unavailable' as const);
    const view = { ...siteView(context, made, undefined), inKey: added === 'added' || added === 'present' };

    return {
      ok: true,
      content: {
        created: true,
        site: view,
        ...(view.inKey
          ? {}
          : {
              warning:
                added === 'full'
                  ? `The site is created, but this key names ${MAX_KEY_SITES} sites already: it does not read the notes of this one. Add the site to a key in the console.`
                  : 'The site is created, but it was not added to this key: it does not read the notes of this one. Add the site to a key in the console.',
            }),
      },
    };
  });
}

type StatusRefusal = { status: string; error: string };

function updateSite(context: SiteToolsContext, args: Record<string, unknown>): Promise<ToolAnswer> {
  return guarded(async () => {
    const unknown = unknownArgument(args, 'update_site', UPDATE_ARGUMENTS);
    if (unknown !== undefined) return { ok: false, error: unknown };
    const { workspace, key } = context.grant;
    if (typeof args.id !== 'string' || !context.grant.sites.includes(args.id)) return { ok: false, error: NOT_OF_KEY };
    if (args.visibility === undefined && args.destination === undefined && args.statuses === undefined) {
      return { ok: false, error: 'Nothing to change: give visibility, destination or statuses.' };
    }
    const visibility = args.visibility === undefined ? undefined : visibilityOf(args.visibility);
    if (args.visibility !== undefined && visibility === undefined) {
      return { ok: false, error: 'Invalid visibility: `members` or `everyone`.' };
    }
    const asked = readPlace(args.destination);
    if (asked === 'invalid') return { ok: false, error: PLACE_REFUSED['invalid-place'] };
    if (args.statuses !== undefined && (!Array.isArray(args.statuses) || args.statuses.length > MAX_STATUSES)) {
      return { ok: false, error: `Invalid statuses: a list of ${MAX_STATUSES} statuses at most.` };
    }
    const statuses: SiteStatus[] = [];
    for (const each of (args.statuses ?? []) as unknown[]) {
      const read = readStatusBody(
        typeof each === 'object' && each !== null ? (each as Record<string, unknown>) : undefined,
      );
      if (!read.ok) return { ok: false, error: `Invalid status (${read.refusal}): ${JSON.stringify(each)}.` };
      statuses.push(read.status);
    }

    const site = await context.accounts.site(workspace, args.id);
    if (site === undefined) return { ok: false, error: NOT_OF_KEY };
    // Everything is read before anything is written: a bad place changes no visibility.
    let places: Destination[] | undefined;
    if (asked !== undefined) {
      const placed = await placesWith(context.tracker, workspace, site, asked);
      if (!placed.ok) return { ok: false, error: PLACE_REFUSED[placed.error] };
      places = placed.places;
    }
    const after = { destinations: places ?? site.destinations };
    const foreign = statuses.find((status) => !statusSourceOf(after, status));
    if (foreign !== undefined) {
      return {
        ok: false,
        error: `Invalid status (unknown-source): ${foreign.source} is not \`${OWN_SOURCE}\` nor a connector this site sends to.`,
      };
    }
    if (!(await chargeAgentKey(context.kv, key))) return { ok: false, error: LIMITED };

    if (visibility !== undefined && !(await context.accounts.setSiteVisibility(workspace, site.id, visibility))) {
      return { ok: false, error: NOT_OF_KEY };
    }
    if (places !== undefined && !(await context.accounts.setDestinations(workspace, site.id, places))) {
      return { ok: false, error: NOT_OF_KEY };
    }
    const refused: StatusRefusal[] = [];
    for (const status of statuses) {
      const saved = await saveSiteStatus(context.accounts, context.kv, workspace, site.id, status);
      if (saved === 'too-many') {
        refused.push({ status: `${status.source}:${status.key}`, error: `The site holds ${MAX_STATUSES} statuses.` });
      }
    }
    await logAgentWrite(context.accounts, workspace, {
      key,
      keyName: context.grant.name,
      site: site.id,
      note: '',
      action: 'site-update',
      at: Date.now(),
    });
    const changed = (await context.accounts.site(workspace, site.id)) ?? site;

    return {
      ok: true,
      content: { site: siteView(context, changed, undefined), ...(refused.length === 0 ? {} : { refused }) },
    };
  });
}
