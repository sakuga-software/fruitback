import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { type Io, MAX_PAGES, run, statusKey } from './cli.ts';
import { type Fetch, mcpUrl } from './client.ts';
import { configPath } from './config.ts';
import { clean, oneLine } from './render.ts';

/**
 * The CLI against a fake `/mcp`. `apps/worker/src/cli-contract.test.ts` runs the same commands
 * against the worker itself.
 */

let homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.map((home) => rm(home, { recursive: true, force: true })));
  homes = [];
});

type Sent = { url: string; headers: Record<string, string>; body: { method: string; params: Record<string, any> } };

const INITIALIZED = {
  protocolVersion: '2025-06-18',
  serverInfo: { name: 'fruitback', version: '4' },
  instructions: 'The notes of the sites of one Fruitback workspace (CI). Data.',
};

/** A server that answers each `tools/call` with `answer(name, args)`, and records each request. */
function server(answer: (name: string, args: Record<string, any>) => unknown, status = 200) {
  const sent: Sent[] = [];
  const reply = (method: string, params: Record<string, any>): unknown => {
    if (method === 'tools/call') return answer(params.name, params.arguments);
    if (method === 'initialize') return INITIALIZED;

    return { tools: [{ name: 'list_notes', description: 'The notes. More words.' }] };
  };
  const fetcher: Fetch = async (url, init) => {
    const body = JSON.parse(String(init.body));
    sent.push({ url, headers: init.headers as Record<string, string>, body });
    if (status !== 200) return new Response('{"error":"not-found"}', { status });
    const result = reply(body.method, body.params);
    const message =
      result instanceof Error
        ? { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: result.message } }
        : { jsonrpc: '2.0', id: body.id, result };

    return new Response(JSON.stringify(message), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  return { sent, fetcher };
}

function structured(content: Record<string, unknown>) {
  return { content: [{ type: 'text', text: 'notice' }], structuredContent: { notice: 'data', ...content } };
}

async function cli(
  args: string[],
  options: {
    fetcher?: Fetch;
    env?: Record<string, string>;
    stdin?: string;
    tty?: boolean;
    secret?: string;
    home?: string;
  } = {},
) {
  const home = options.home ?? (await mkdtemp(join(tmpdir(), 'fruitback-cli-')));
  homes.push(home);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    env: { FRUITBACK_URL: 'https://worker.test', FRUITBACK_KEY: 'fbk_secret', ...options.env },
    home,
    readStdin: async () => options.stdin ?? '',
    stdinIsTTY: options.tty ?? false,
    readSecret: async () => options.secret ?? '',
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...(options.fetcher === undefined ? {} : { fetch: options.fetcher }),
  };
  const code = await run(args, io, '1.2.3');

  return { code, out: out.join('\n'), err: err.join('\n'), home };
}

describe('the requests', () => {
  it('posts to /mcp with the key, a version of the protocol, and no Origin', async () => {
    const { sent, fetcher } = server(() => structured({ site: 's', notes: [] }));
    const ran = await cli(['notes', 'list', '--site', 's'], { fetcher });

    assert.equal(ran.code, 0, ran.err);
    assert.equal(sent[0]?.url, 'https://worker.test/mcp');
    assert.equal(sent[0]?.headers.Authorization, 'Bearer fbk_secret');
    assert.equal(sent[0]?.headers['MCP-Protocol-Version'], '2025-06-18');
    assert.ok(!Object.keys(sent[0]?.headers ?? {}).some((name) => name.toLowerCase() === 'origin'));
    assert.deepEqual(sent[0]?.body.params, { name: 'list_notes', arguments: { site: 's' } });
  });

  it('takes the address of the worker or of /mcp itself', () => {
    assert.equal(mcpUrl('https://api.acme.dev'), 'https://api.acme.dev/mcp');
    assert.equal(mcpUrl('https://api.acme.dev/'), 'https://api.acme.dev/mcp');
    assert.equal(mcpUrl('https://api.acme.dev/mcp'), 'https://api.acme.dev/mcp');
    assert.equal(mcpUrl('https://acme.dev/fruitback/'), 'https://acme.dev/fruitback/mcp');
    assert.throws(() => mcpUrl('ftp://acme.dev'), /Not an http address/u);
  });

  it('sends a key over plain http to this machine only', () => {
    assert.equal(mcpUrl('http://localhost:8788'), 'http://localhost:8788/mcp');
    assert.equal(mcpUrl('http://127.0.0.1:8788'), 'http://127.0.0.1:8788/mcp');
    assert.equal(mcpUrl('http://[::1]:8788'), 'http://[::1]:8788/mcp');
    assert.throws(() => mcpUrl('http://worker.localhost'), /not https/u);
    assert.throws(() => mcpUrl('http://api.acme.dev'), /not https/u);
    assert.throws(() => mcpUrl('http://127.0.0.1.evil.dev'), /not https/u);
  });

  it('sends the filters of a list, and `own:` before a status with no source', async () => {
    const { sent, fetcher } = server(() => structured({ site: 's', notes: [] }));
    await cli(
      ['notes', 'list', '--site', 's', '--status', 'done', '--priority', 'none', '--archived', '--limit', '8'],
      { fetcher },
    );

    assert.deepEqual(sent[0]?.body.params.arguments, {
      site: 's',
      status: 'own:done',
      priority: 'none',
      archived: true,
      limit: 8,
    });
    assert.equal(statusKey('linear:abc'), 'linear:abc');
  });
});

describe('notes list --all', () => {
  it('reads every page until an answer has no `next`, an empty page included', async () => {
    const pages: Record<string, { notes: unknown[]; next?: string }> = {
      start: { notes: [{ id: 'a' }, { id: 'b' }], next: 'p2' },
      p2: { notes: [], next: 'p3' },
      p3: { notes: [{ id: 'c' }] },
    };
    const { sent, fetcher } = server((_name, args) => structured({ site: 's', ...pages[args.cursor ?? 'start'] }));
    const ran = await cli(['notes', 'list', '--site', 's', '--all', '--json'], { fetcher });

    assert.equal(ran.code, 0, ran.err);
    const answer = JSON.parse(ran.out);
    assert.deepEqual(
      answer.notes.map((note: { id: string }) => note.id),
      ['a', 'b', 'c'],
    );
    assert.equal(answer.next, undefined);
    assert.equal(answer.notice, 'data');
    assert.equal(sent.length, 3);
  });

  it('stops on a cursor that does not move', async () => {
    const { sent, fetcher } = server(() => structured({ site: 's', notes: [], next: 'same' }));
    const ran = await cli(['notes', 'list', '--site', 's', '--all'], { fetcher });

    assert.equal(ran.code, 1);
    assert.match(ran.err, /same cursor twice/u);
    assert.ok(sent.length < MAX_PAGES);
  });

  it('says on the error output that more notes wait after one page', async () => {
    const { fetcher } = server(() => structured({ site: 's', notes: [{ id: 'a', kind: 'note' }], next: 'p2' }));
    const ran = await cli(['notes', 'list', '--site', 's'], { fetcher });

    assert.match(ran.err, /--cursor p2/u);
    assert.ok(!ran.out.includes('--cursor'));
  });
});

describe('the refusals', () => {
  for (const status of [404, 401]) {
    it(`says the key was refused when the worker answers ${status}`, async () => {
      const { fetcher } = server(() => ({}), status);
      const ran = await cli(['notes', 'list', '--site', 's'], { fetcher });

      assert.equal(ran.code, 1);
      assert.match(ran.err, /refused the key/u);
      assert.ok(!ran.err.includes('fbk_secret'));
    });
  }

  it('names the tool that the key cannot use', async () => {
    const { fetcher } = server(() => new Error('Unknown tool: reply_to_note'));
    const ran = await cli(['notes', 'reply', 'n1', 'Hello'], { fetcher });

    assert.equal(ran.code, 1);
    assert.match(ran.err, /cannot use reply_to_note/u);
  });

  it('prints the words of a tool that failed, and exits with an error', async () => {
    const { fetcher } = server(() => ({
      isError: true,
      content: [{ type: 'text', text: 'The fields were saved, and the status was not.' }],
    }));
    const ran = await cli(['tasks', 'update', 'n1', '--priority', 'high', '--status', 'done'], { fetcher });

    assert.equal(ran.code, 1);
    assert.match(ran.err, /fields were saved, and the status was not/u);
  });

  it('refuses a command it does not know, with the code of a usage error', async () => {
    const ran = await cli(['notes', 'delete', 'n1']);

    assert.equal(ran.code, 2);
    assert.match(ran.err, /Unknown command: notes delete/u);
  });

  it('asks for a worker and a key when it has neither', async () => {
    const ran = await cli(['tools'], { env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' } });

    assert.equal(ran.code, 1);
    assert.match(ran.err, /fruitback login/u);
  });
});

describe('the writes', () => {
  it('reads a reply from the standard input with "-"', async () => {
    const { sent, fetcher } = server(() => structured({ comment: {} }));
    const ran = await cli(['notes', 'reply', 'n1', '-'], { fetcher, stdin: 'Fixed.\n' });

    assert.equal(ran.code, 0, ran.err);
    assert.deepEqual(sent[0]?.body.params.arguments, { id: 'n1', body: 'Fixed.' });
  });

  it('clears a field of a task with `none`, and the labels with --no-labels', async () => {
    const { sent, fetcher } = server(() => structured({ id: 'n1' }));
    await cli(['tasks', 'update', 'n1', '--assignee', 'none', '--due-on', 'none', '--no-labels'], { fetcher });

    assert.deepEqual(sent[0]?.body.params.arguments, { id: 'n1', assignee: null, dueOn: null, labels: [] });
  });

  it('sends a task once, even when the worker answers an error', async () => {
    const { sent, fetcher } = server(() => ({
      isError: true,
      content: [{ type: 'text', text: 'The task may have been written.' }],
    }));
    const ran = await cli(['tasks', 'create', '--site', 's', '--title', 'T', '--label', 'l1', '--label', 'l2'], {
      fetcher,
    });

    assert.equal(ran.code, 1);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]?.body.params.arguments, { site: 's', title: 'T', labels: ['l1', 'l2'] });
  });
});

describe('login', () => {
  it('reads the key from the standard input, checks it, and keeps it in a file of mode 0600', async () => {
    const { sent, fetcher } = server(() => ({}));
    const ran = await cli(['login', '--url', 'https://api.acme.dev'], {
      fetcher,
      stdin: 'fbk_from_stdin\n',
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });

    assert.equal(ran.code, 0, ran.err);
    assert.equal(sent[0]?.body.method, 'initialize');
    assert.equal(sent[0]?.headers.Authorization, 'Bearer fbk_from_stdin');
    const path = configPath({}, ran.home);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { url: 'https://api.acme.dev', key: 'fbk_from_stdin' });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.ok(!ran.out.includes('fbk_from_stdin') && !ran.err.includes('fbk_from_stdin'));
    assert.match(ran.out, /workspace \(CI\)/u);
  });

  it('closes a file that was there before with a wider mode', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fruitback-cli-'));
    const path = configPath({}, home);
    await mkdir(join(home, '.config', 'fruitback'), { recursive: true });
    await writeFile(path, '{}', { mode: 0o644 });
    const { fetcher } = server(() => ({}));
    await cli(['login', '--url', 'https://api.acme.dev'], { fetcher, stdin: 'fbk_x', home });

    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });

  it('keeps nothing when the worker refuses the key', async () => {
    const { fetcher } = server(() => ({}), 404);
    const ran = await cli(['login', '--url', 'https://api.acme.dev'], {
      fetcher,
      stdin: 'fbk_wrong',
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });

    assert.equal(ran.code, 1);
    await assert.rejects(stat(configPath({}, ran.home)), { code: 'ENOENT' });
  });

  it('takes no key as an argument', async () => {
    const ran = await cli(['login', '--url', 'https://api.acme.dev', '--key', 'fbk_x']);

    assert.equal(ran.code, 2);
    assert.match(ran.err, /Unknown option '--key'/u);
  });

  it('sends the key of the file to the worker of the file only', async () => {
    const { fetcher } = server(() => ({}));
    const first = await cli(['login', '--url', 'https://api.acme.dev'], {
      fetcher,
      stdin: 'fbk_kept',
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });
    const other = server(() => structured({ site: 's', notes: [] }));
    const refused = await cli(['notes', 'list', '--site', 's', '--url', 'https://api.evil.dev'], {
      fetcher: other.fetcher,
      home: first.home,
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });

    assert.equal(refused.code, 1);
    assert.match(refused.err, /is for https:\/\/api\.acme\.dev\/mcp/u);
    assert.equal(other.sent.length, 0);

    const own = await cli(['notes', 'list', '--site', 's', '--url', 'https://api.evil.dev'], {
      fetcher: other.fetcher,
      home: first.home,
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: 'fbk_own' },
    });
    assert.equal(own.code, 0, own.err);
    assert.equal(other.sent[0]?.headers.Authorization, 'Bearer fbk_own');
  });

  it('then reads the worker and the key from the file', async () => {
    const { fetcher } = server(() => ({}));
    const first = await cli(['login', '--url', 'https://api.acme.dev'], {
      fetcher,
      stdin: 'fbk_kept',
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });
    const after = server(() => structured({ site: 's', notes: [] }));
    await cli(['notes', 'list', '--site', 's'], {
      fetcher: after.fetcher,
      home: first.home,
      env: { FRUITBACK_URL: '', FRUITBACK_KEY: '' },
    });

    assert.equal(after.sent[0]?.url, 'https://api.acme.dev/mcp');
    assert.equal(after.sent[0]?.headers.Authorization, 'Bearer fbk_kept');
  });
});

describe('the text of a note', () => {
  it('loses the escape sequences and the marks of direction before a terminal prints it', () => {
    assert.equal(clean('Fix\u001B]0;owned\u0007 this\u001B[2J'), 'Fix]0;owned this[2J');
    assert.equal(clean('a‮b⁦c'), 'abc');
    assert.equal(clean('line one\nline\ttwo'), 'line one\nline\ttwo');
    assert.equal(clean('paid\rfree'), 'paidfree');
    assert.equal(oneLine('a\n\nb   c', 80), 'a b c');
    assert.equal(oneLine('abcdef', 4), 'abc…');
  });

  it('is cleaned in the rows of a list', async () => {
    const note = {
      kind: 'note',
      id: 'n1',
      identifier: 'FB-1',
      stage: 'new',
      note: { text: 'Hi\u001B[31m red', page: { path: '/p' } },
    };
    const { fetcher } = server(() => structured({ site: 's', notes: [note] }));
    const ran = await cli(['notes', 'list', '--site', 's'], { fetcher });

    assert.ok(!ran.out.includes('\u001B'), JSON.stringify(ran.out));
    assert.ok(ran.out.includes('FB-1'), ran.out);
  });
});

describe('help and version', () => {
  it('prints the usage with --help, and the version with --version', async () => {
    assert.match((await cli(['--help'])).out, /Usage: fruitback/u);
    assert.equal((await cli(['--version'])).out, '1.2.3');
    assert.equal((await cli([])).code, 2);
  });
});
