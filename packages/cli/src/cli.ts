import { parseArgs, type ParseArgsConfig } from 'node:util';
import { CliError, type Client, type Fetch, createClient, mcpUrl } from './client.ts';
import { type Env, configPath, connectionOf, readStored, removeStored, writeStored } from './config.ts';
import { clean, noteDetail, noteRow, oneLine } from './render.ts';

/** What a run of the CLI reads and writes. `bin.ts` gives the real ones; the tests give fakes. */
export type Io = {
  env: Env;
  home: string;
  /** All of the standard input, when it is not a terminal. */
  readStdin(): Promise<string>;
  stdinIsTTY: boolean;
  /** One line typed in the terminal, not shown on the screen. */
  readSecret(prompt: string): Promise<string>;
  out(text: string): void;
  err(text: string): void;
  fetch?: Fetch;
};

export const USAGE = `Usage: fruitback <command> [options]

Read the notes of your Fruitback sites, reply to them and change their status, with an agent key.

  login --url <worker>          Keep the address of the worker and an agent key. The key is read
                                from the standard input, or typed with no echo.
  logout                        Forget them.
  whoami                        The worker, the workspace of the key and what the key can do.
  tools                         The tools of the MCP server that this key can use.

  notes list --site <id>        The notes and the tasks of a site, newest first.
      [--stage new|todo|progress|done|closed] [--status <key>] [--since <date>] [--q <words>]
      [--assignee <id>|none] [--priority low|medium|high|urgent|none] [--label <id>]
      [--due overdue|week|none] [--today YYYY-MM-DD] [--archived] [--limit 8-50]
      [--cursor <next>] [--all]
  notes show <id>               One note or task, with its replies.
  notes text --site <id> [--page <url>]
                                The notes of a page or of a site, as Markdown.
  notes reply <id> [<text>|-]   Reply to a note. With no text, or "-", the text is read from the
                                standard input.
  notes status <id> <status>    Set the status of a note that Fruitback keeps ("done" is "own:done").

  tasks choices                 The labels and the members, with their ids.
  tasks create --site <id> --title <title> [--text <text>|-] [--status <key>]
      [--assignee <id>] [--priority <p>] [--due-on YYYY-MM-DD] [--label <id>]...
  tasks update <id> [--status <key>] [--assignee <id>|none] [--priority <p>|none]
      [--due-on YYYY-MM-DD|none] [--label <id>]... [--no-labels]

Options for every command:
  --url <worker>   The worker for this run, in place of the one kept by login.
  --json           The answer of the worker as JSON, for a script or an agent.
  -h, --help       This text.
  -v, --version    The version of the CLI.

FRUITBACK_URL and FRUITBACK_KEY replace what login keeps. Make a key in the console: « Workspace
settings », then « Agents ».`;

const GLOBAL = {
  url: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const satisfies ParseArgsConfig['options'];

const LIST_FILTERS = [
  'stage',
  'status',
  'since',
  'q',
  'assignee',
  'priority',
  'label',
  'due',
  'today',
  'cursor',
] as const;

/** The most pages that `notes list --all` reads, so that a cursor that does not move cannot loop for ever. */
export const MAX_PAGES = 500;

export async function run(argv: readonly string[], io: Io, version: string): Promise<number> {
  try {
    return await dispatch(argv, io, version);
  } catch (error) {
    if (error instanceof CliError) {
      io.err(`fruitback: ${clean(error.message)}`);

      return error.code;
    }
    throw error;
  }
}

type Parsed = { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] };

function parse(argv: readonly string[], options: ParseArgsConfig['options']): Parsed {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: { ...GLOBAL, ...options },
      allowPositionals: true,
      strict: true,
    });

    return { values: values as Parsed['values'], positionals };
  } catch (error) {
    throw new CliError(`${(error as Error).message}\nRun \`fruitback --help\`.`, 2);
  }
}

function text(values: Parsed['values'], name: string): string | undefined {
  const value = values[name];

  return typeof value === 'string' ? value : undefined;
}

function required(values: Parsed['values'], name: string): string {
  const value = text(values, name);
  if (value === undefined || value === '') throw new CliError(`--${name} is required.`, 2);

  return value;
}

function exactly(positionals: string[], count: number, usage: string): string[] {
  if (positionals.length !== count) throw new CliError(`Usage: fruitback ${usage}`, 2);

  return positionals;
}

/** `done` is `own:done`: a status that Fruitback keeps. A key with a source stays as it is. */
export function statusKey(value: string): string {
  return value.includes(':') ? value : `own:${value}`;
}

async function dispatch(argv: readonly string[], io: Io, version: string): Promise<number> {
  const [command, sub] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    io.out(USAGE);

    return command === undefined ? 2 : 0;
  }
  if (command === '--version' || command === '-v') {
    io.out(version);

    return 0;
  }
  const grouped = command === 'notes' || command === 'tasks';
  const rest = argv.slice(grouped ? 2 : 1);
  if (rest.includes('--help') || rest.includes('-h')) {
    io.out(USAGE);

    return 0;
  }
  const path = configPath(io.env, io.home);
  const output = (json: boolean, answer: unknown, human: () => string[]): number => {
    io.out(json ? JSON.stringify(answer, null, 2) : human().join('\n'));

    return 0;
  };
  const connect = async (values: Parsed['values']): Promise<Client> =>
    createClient(connectionOf(await readStored(path), io.env, text(values, 'url')), io.fetch);

  switch (grouped ? `${command} ${sub ?? ''}` : command) {
    case 'login': {
      const { values } = parse(rest, {});
      const stored = await readStored(path);
      const url = text(values, 'url') ?? io.env.FRUITBACK_URL ?? stored.url;
      if (url === undefined || url === '') throw new CliError('Usage: fruitback login --url https://<your worker>', 2);
      mcpUrl(url);
      // Never an argument: an argument stays in the history of the shell, and `ps` shows it.
      const key = (io.stdinIsTTY ? await io.readSecret('Agent key: ') : await io.readStdin()).trim();
      if (key === '') throw new CliError('No key. Paste the agent key that the console gave.', 2);
      const client = createClient({ url, key }, io.fetch);
      const server = await client.initialize();
      await writeStored(path, { url, key });
      io.out(`Signed in to ${clean(url)}. ${oneLine(server.instructions?.split('. ')[0] ?? '', 200)}`.trim());
      io.out(`The key is kept in ${path}, readable by you only.`);

      return 0;
    }
    case 'logout': {
      parse(rest, {});
      io.out((await removeStored(path)) ? `Removed ${path}.` : 'Nothing to forget.');

      return 0;
    }
    case 'whoami': {
      const { values } = parse(rest, {});
      const connection = connectionOf(await readStored(path), io.env, text(values, 'url'));
      const client = createClient(connection, io.fetch);
      const server = await client.initialize();
      const tools = await client.tools();

      return output(
        Boolean(values.json),
        { worker: mcpUrl(connection.url), ...server, tools: tools.map((tool) => tool.name) },
        () => [
          `Worker: ${mcpUrl(connection.url)}`,
          oneLine(server.instructions?.split('. ')[0] ?? '', 200),
          `Tools: ${tools.map((tool) => clean(tool.name)).join(', ')}`,
        ],
      );
    }
    case 'tools': {
      const { values } = parse(rest, {});
      const tools = await (await connect(values)).tools();

      return output(Boolean(values.json), tools, () =>
        tools.map((tool) => `${clean(tool.name).padEnd(16)}  ${oneLine(tool.description?.split('. ')[0], 100)}`),
      );
    }
    case 'notes list': {
      const options = Object.fromEntries(LIST_FILTERS.map((name) => [name, { type: 'string' }] as const));
      const { values, positionals } = parse(rest, {
        ...options,
        site: { type: 'string' },
        archived: { type: 'boolean' },
        limit: { type: 'string' },
        all: { type: 'boolean' },
      });
      exactly(positionals, 0, 'notes list --site <id>');
      const args: Record<string, unknown> = { site: required(values, 'site') };
      for (const name of LIST_FILTERS) {
        const value = text(values, name);
        if (value !== undefined) args[name] = name === 'status' ? statusKey(value) : value;
      }
      if (values.archived === true) args.archived = true;
      const limit = text(values, 'limit');
      if (limit !== undefined) {
        if (!/^\d+$/u.test(limit)) throw new CliError('--limit is a number from 8 to 50.', 2);
        args.limit = Number(limit);
      }
      const client = await connect(values);
      if (values.all !== true) {
        const answer = await client.call('list_notes', args);
        const notes = (answer.notes as Record<string, unknown>[] | undefined) ?? [];
        if (typeof answer.next === 'string' && values.json !== true) {
          io.err(`More notes wait: add --cursor ${clean(answer.next)}, or --all.`);
        }

        return output(Boolean(values.json), answer, () =>
          notes.length === 0 ? ['No note on this page of the list.'] : notes.map(noteRow),
        );
      }
      // A page can hold fewer notes than `limit`, or none, with more after it: only `next` says the end.
      const notes: Record<string, unknown>[] = [];
      let last: Record<string, unknown> = {};
      const seen = new Set<string>();
      for (let page = 0; ; page++) {
        if (page === MAX_PAGES) throw new CliError(`Stopped after ${MAX_PAGES} pages. Narrow the list with a filter.`);
        last = await client.call('list_notes', args);
        notes.push(...((last.notes as Record<string, unknown>[] | undefined) ?? []));
        if (typeof last.next !== 'string') break;
        if (seen.has(last.next)) throw new CliError('The worker gave the same cursor twice. Stopped.');
        seen.add(last.next);
        args.cursor = last.next;
      }
      const { next: _next, ...whole } = last;

      return output(Boolean(values.json), { ...whole, notes }, () =>
        notes.length === 0 ? ['No note.'] : notes.map(noteRow),
      );
    }
    case 'notes show': {
      const { values, positionals } = parse(rest, {});
      const [id] = exactly(positionals, 1, 'notes show <id>');
      const answer = await (await connect(values)).call('get_note', { id });

      return output(Boolean(values.json), answer, () => noteDetail(answer));
    }
    case 'notes text': {
      const { values, positionals } = parse(rest, { site: { type: 'string' }, page: { type: 'string' } });
      exactly(positionals, 0, 'notes text --site <id> [--page <url>]');
      const args: Record<string, unknown> = { site: required(values, 'site') };
      const page = text(values, 'page');
      if (page !== undefined) args.page = page;
      const answer = await (await connect(values)).call('notes_as_text', args);
      if (answer.truncated === true && values.json !== true) io.err('The site has more notes than the text holds.');

      return output(Boolean(values.json), answer, () => [clean(answer.text)]);
    }
    case 'notes reply': {
      const { values, positionals } = parse(rest, {});
      if (positionals.length === 0 || positionals.length > 2)
        throw new CliError('Usage: fruitback notes reply <id> [<text>|-]', 2);
      const [id, given] = positionals as [string, string | undefined];
      const body = (given === undefined || given === '-' ? await bodyFromStdin(io) : given).trim();
      if (body === '') throw new CliError('The reply is empty.', 2);
      const answer = await (await connect(values)).call('reply_to_note', { id, body });

      return output(Boolean(values.json), answer, () => [`Replied to ${clean(id)}.`]);
    }
    case 'notes status': {
      const { values, positionals } = parse(rest, {});
      const [id, status] = exactly(positionals, 2, 'notes status <id> <status>') as [string, string];
      const answer = await (await connect(values)).call('set_note_status', { id, status: statusKey(status) });

      return output(Boolean(values.json), answer, () => [
        `${clean(id)}: ${clean(answer.status)} (${clean(answer.stage)}).`,
      ]);
    }
    case 'tasks choices': {
      const { values, positionals } = parse(rest, {});
      exactly(positionals, 0, 'tasks choices');
      const answer = await (await connect(values)).call('task_choices', {});
      const rows = (list: unknown, label: (entry: Record<string, unknown>) => unknown): string[] =>
        Array.isArray(list)
          ? (list as Record<string, unknown>[]).map((entry) => `  ${clean(entry.id)}  ${oneLine(label(entry), 80)}`)
          : [];

      return output(Boolean(values.json), answer, () => [
        'Labels:',
        ...rows(answer.labels, (label) => label.name),
        'Members:',
        ...rows(answer.members, (member) => member.name ?? member.email),
      ]);
    }
    case 'tasks create': {
      const { values, positionals } = parse(rest, {
        site: { type: 'string' },
        title: { type: 'string' },
        text: { type: 'string' },
        status: { type: 'string' },
        assignee: { type: 'string' },
        priority: { type: 'string' },
        'due-on': { type: 'string' },
        label: { type: 'string', multiple: true },
      });
      exactly(positionals, 0, 'tasks create --site <id> --title <title>');
      const args: Record<string, unknown> = { site: required(values, 'site'), title: required(values, 'title') };
      const body = text(values, 'text');
      if (body !== undefined) args.text = body === '-' ? (await bodyFromStdin(io)).trim() : body;
      const status = text(values, 'status');
      if (status !== undefined) args.status = statusKey(status);
      for (const [flag, field] of [
        ['assignee', 'assignee'],
        ['priority', 'priority'],
        ['due-on', 'dueOn'],
      ] as const) {
        const value = text(values, flag);
        if (value !== undefined) args[field] = value;
      }
      if (Array.isArray(values.label)) args.labels = values.label;
      // Never sent again on a failure: the task can be written when the worker answers an error.
      const answer = await (await connect(values)).call('create_task', args);

      return output(Boolean(values.json), answer, () => [
        `Wrote the task ${clean(answer.identifier)} (${clean(answer.id)}), ${clean(answer.status)}.`,
      ]);
    }
    case 'tasks update': {
      const { values, positionals } = parse(rest, {
        status: { type: 'string' },
        assignee: { type: 'string' },
        priority: { type: 'string' },
        'due-on': { type: 'string' },
        label: { type: 'string', multiple: true },
        'no-labels': { type: 'boolean' },
      });
      const [id] = exactly(positionals, 1, 'tasks update <id> [options]');
      const args: Record<string, unknown> = { id };
      const status = text(values, 'status');
      if (status !== undefined) args.status = statusKey(status);
      for (const [flag, field] of [
        ['assignee', 'assignee'],
        ['priority', 'priority'],
        ['due-on', 'dueOn'],
      ] as const) {
        const value = text(values, flag);
        if (value !== undefined) args[field] = value === 'none' ? null : value;
      }
      if (Array.isArray(values.label) && values['no-labels'] === true)
        throw new CliError('Give --label or --no-labels, not both.', 2);
      if (Array.isArray(values.label)) args.labels = values.label;
      if (values['no-labels'] === true) args.labels = [];
      if (Object.keys(args).length === 1)
        throw new CliError('Nothing to change. Give --status, --assignee, --priority, --due-on or --label.', 2);
      const answer = await (await connect(values)).call('update_task', args);

      return output(Boolean(values.json), answer, () => [`Changed ${clean(answer.id)}.`]);
    }
    default:
      throw new CliError(
        `Unknown command: ${clean(argv.slice(0, grouped ? 2 : 1).join(' '))}\nRun \`fruitback --help\`.`,
        2,
      );
  }
}

async function bodyFromStdin(io: Io): Promise<string> {
  if (io.stdinIsTTY) throw new CliError('Give the text as an argument, or send it on the standard input.', 2);

  return io.readStdin();
}
