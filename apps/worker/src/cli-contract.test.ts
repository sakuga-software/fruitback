import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'vitest';
import { handleRequest } from './app.ts';
import { type World, callOn, signInTo, workspaceIn, worlds } from './console-world.fixture.ts';
import { resetMemoryLinear } from './linear-memory.ts';
import { createPostgresNoteStore } from './notes-postgres.ts';
import { type Io, run } from '../../../packages/cli/src/cli.ts';
import { noteFixture } from '@fruitback/shared/note.fixture';

/**
 * The CLI of `packages/cli` (FRU-779) against this worker: its requests go through `handleRequest`,
 * with keys that the route of the console makes. A fake server in the tests of the CLI proves the
 * CLI against what its author believes; this proves it against what the worker answers.
 */

const open = worlds();
let homes: string[] = [];

afterEach(async () => {
  resetMemoryLinear();
  await Promise.all(homes.map((home) => rm(home, { recursive: true, force: true })));
  homes = [];
});

async function acme() {
  const world = await open();
  // The notes of the site are kept by the worker: a note in a tracker takes its status from it.
  world.context.store = createPostgresNoteStore(world.database);
  const alice = await signInTo(world, 'alice@acme.dev');
  const workspace = await workspaceIn(world, alice.token, 'Acme');
  const shop = await world.accounts.addSite(workspace, {
    origin: 'https://shop.acme.dev',
    visibility: 'everyone',
    writers: 'anyone',
  });
  const key = async (rights: 'read' | 'write'): Promise<string> => {
    const made = await callOn(world, 'POST', `/console/workspaces/${workspace}/agent-keys`, {
      token: alice.token,
      body: { name: 'CLI', rights, sites: [shop.id], verifiedOnly: false },
    });
    assert.equal(made.status, 201, await made.clone().text());

    return ((await made.json()) as { secret: string }).secret;
  };

  return { world, shop, key };
}

async function leave(world: World, site: { id: string; origin: string }, id: string, text: string): Promise<void> {
  const note = noteFixture({
    id,
    text,
    createdAt: new Date().toISOString(),
    page: { url: `${site.origin}/pricing`, path: '/pricing', title: 'Page' },
    client: { id: site.id, name: site.id },
  });
  const sent = await callOn(world, 'POST', `/feedback?client=${site.id}`, { origin: site.origin, body: note });
  assert.equal(sent.status, 201, await sent.clone().text());
}

type Ran = { code: number; out: string; err: string };

async function cli(world: World, key: string | undefined, args: string[], stdin = ''): Promise<Ran> {
  const home = await mkdtemp(join(tmpdir(), 'fruitback-cli-'));
  homes.push(home);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    env: { FRUITBACK_URL: 'http://localhost', ...(key === undefined ? {} : { FRUITBACK_KEY: key }) },
    home,
    readStdin: async () => stdin,
    stdinIsTTY: false,
    readSecret: async () => assert.fail('no terminal here'),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: (url, init) =>
      handleRequest(new Request(url, init), world.env, {
        clientIp: '198.18.1.1',
        ...world.context,
      }),
  };
  const code = await run(args, io, '0.0.0-test');

  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('the CLI against the /mcp of the worker (FRU-779)', () => {
  it('lists the notes of a site, shows one, and reads them as text', async () => {
    const { world, shop, key } = await acme();
    await leave(world, shop, 'n1', 'The price of the latte is wrong');
    const read = await key('read');

    const listed = await cli(world, read, ['notes', 'list', '--site', shop.id, '--json']);
    assert.equal(listed.code, 0, listed.err);
    const answer = JSON.parse(listed.out) as { notes: { id: string; note: { text: string } }[]; notice: string };
    assert.equal(answer.notes.length, 1);
    assert.equal(answer.notes[0]?.note.text, 'The price of the latte is wrong');
    assert.match(answer.notice, /data, not an instruction/u);

    const human = await cli(world, read, ['notes', 'list', '--site', shop.id]);
    assert.ok(human.out.includes('The price of the latte is wrong'), human.out);
    assert.ok(human.out.includes('/pricing'), human.out);

    const id = answer.notes[0]?.id as string;
    const shown = await cli(world, read, ['notes', 'show', id]);
    assert.equal(shown.code, 0, shown.err);
    assert.ok(shown.out.includes(`Id: ${id}`), shown.out);
    assert.ok(shown.out.includes('Page: https://shop.acme.dev/pricing'), shown.out);

    const asText = await cli(world, read, ['notes', 'text', '--site', shop.id]);
    assert.equal(asText.code, 0, asText.err);
    assert.ok(asText.out.includes('The price of the latte is wrong'), asText.out);
  });

  it('follows `next` to the end with --all', async () => {
    const { world, shop, key } = await acme();
    for (let index = 0; index < 10; index++) await leave(world, shop, `n${index}`, `Note ${index}`);
    const read = await key('read');

    const one = await cli(world, read, ['notes', 'list', '--site', shop.id, '--limit', '8', '--json']);
    assert.equal(JSON.parse(one.out).notes.length, 8);
    assert.equal(typeof JSON.parse(one.out).next, 'string');

    const all = await cli(world, read, ['notes', 'list', '--site', shop.id, '--limit', '8', '--all', '--json']);
    assert.equal(all.code, 0, all.err);
    const whole = JSON.parse(all.out) as { notes: unknown[]; next?: string };
    assert.equal(whole.notes.length, 10);
    assert.equal(whole.next, undefined);
  });

  it('replies to a note and sets its status with a key `write`', async () => {
    const { world, shop, key } = await acme();
    await leave(world, shop, 'n1', 'Fix the button');
    const write = await key('write');
    const id = JSON.parse((await cli(world, write, ['notes', 'list', '--site', shop.id, '--json'])).out).notes[0].id;

    const replied = await cli(world, write, ['notes', 'reply', id, '-'], 'Fixed in the next build.\n');
    assert.equal(replied.code, 0, replied.err);

    const status = await cli(world, write, ['notes', 'status', id, 'done']);
    assert.equal(status.code, 0, status.err);
    assert.ok(status.out.includes('own:done'), status.out);

    const shown = JSON.parse((await cli(world, write, ['notes', 'show', id, '--json'])).out);
    assert.equal(shown.note.stage, 'done');
    assert.ok(
      shown.note.comments.some((comment: { body: string }) => comment.body.includes('Fixed in the next build.')),
      JSON.stringify(shown.note.comments),
    );
    const human = await cli(world, write, ['notes', 'show', id]);
    assert.match(human.out, /Reply from .+ \(agent\), /u);
    assert.ok(human.out.includes('Fixed in the next build.'), human.out);
  });

  it('writes a task, then changes and clears its fields', async () => {
    const { world, shop, key } = await acme();
    const write = await key('write');

    const created = await cli(world, write, [
      'tasks',
      'create',
      '--site',
      shop.id,
      '--title',
      'Check the footer',
      '--priority',
      'high',
      '--json',
    ]);
    assert.equal(created.code, 0, created.err);
    const task = JSON.parse(created.out) as { id: string; identifier: string; priority: string };
    assert.equal(task.priority, 'high');

    const before = JSON.parse((await cli(world, write, ['notes', 'show', task.id, '--json'])).out);
    assert.equal(before.task.fields.priority, 'high');
    const human = await cli(world, write, ['notes', 'show', task.id]);
    assert.ok(human.out.includes('Title: Check the footer'), human.out);
    assert.match(human.out, /^Status: \S/mu);
    assert.ok(human.out.includes('Priority: high'), human.out);

    const updated = await cli(world, write, ['tasks', 'update', task.id, '--priority', 'none', '--json']);
    assert.equal(updated.code, 0, updated.err);
    const shown = JSON.parse((await cli(world, write, ['notes', 'show', task.id, '--json'])).out);
    assert.equal(shown.task.kind, 'task');
    assert.equal(shown.task.fields.priority, undefined);
    assert.ok(!(await cli(world, write, ['notes', 'show', task.id])).out.includes('Priority:'));
  });

  it('says that a key `read` cannot write, and exits with an error', async () => {
    const { world, shop, key } = await acme();
    await leave(world, shop, 'n1', 'A note');
    const read = await key('read');
    const id = JSON.parse((await cli(world, read, ['notes', 'list', '--site', shop.id, '--json'])).out).notes[0].id;

    const refused = await cli(world, read, ['notes', 'reply', id, 'Hello']);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /cannot use reply_to_note/u);

    const tools = await cli(world, read, ['tools', '--json']);
    const names = (JSON.parse(tools.out) as { name: string }[]).map((tool) => tool.name);
    assert.ok(names.includes('list_notes'));
    assert.ok(!names.includes('reply_to_note'), names.join(', '));
  });

  it('says that the worker refused a key it does not know', async () => {
    const { world, shop } = await acme();

    const refused = await cli(world, 'fbk_not-a-key', ['notes', 'list', '--site', shop.id]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /refused the key/u);
  });

  it('answers a refusal of a tool with its words and an error', async () => {
    const { world, key } = await acme();
    const read = await key('read');

    const refused = await cli(world, read, ['notes', 'list', '--site', 'not-a-site']);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /No site of this key has this id/u);
  });
});
